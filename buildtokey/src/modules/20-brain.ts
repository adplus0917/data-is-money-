// 20 — The Brain. Learns from every job, but only through anonymized
// observations (no tenant, account, project or parcel ids — the table has no
// such columns). Any group smaller than K is suppressed so no single builder
// or buyer can be picked out. Per-buyer style learning uses that buyer's OWN
// project data, inside their builder's tenant.

import { all, one, run } from '../core/db.ts';
import { App, BUILDER_ROLES, HttpError, now } from '../core/http.ts';
import { catalogFor, loadProject, observe } from '../core/repo.ts';
import { jobCost } from './27-accounting.ts';
import type { Level } from '../core/types.ts';

export const K = 5;

export function styleLevels(db: any, style: string, area: string | null) {
  const rows = all(db, `SELECT json_extract(payload_json,'$.category') AS category, json_extract(payload_json,'$.level') AS level, COUNT(*) AS n
    FROM brain_observations WHERE kind = 'design_choice' AND json_extract(payload_json,'$.style') = ? ${area ? 'AND area = ?' : ''}
    GROUP BY category, level`, ...(area ? [style, area] : [style]));
  const out: Record<string, { total: number; levels: Record<string, number> } | { suppressed: true }> = {};
  const byCat: Record<string, Array<{ level: string; n: number }>> = {};
  for (const r of rows) (byCat[r.category] ??= []).push({ level: r.level, n: Number(r.n) });
  for (const [cat, list] of Object.entries(byCat)) {
    const total = list.reduce((s, x) => s + x.n, 0);
    out[cat] = total < K ? { suppressed: true } : { total, levels: Object.fromEntries(list.map((x) => [x.level, Math.round((x.n / total) * 100)])) };
  }
  return out;
}

export function mount(app: App) {
  app.get('/brain/styles', 'any', (c) => {
    const style = c.url.searchParams.get('style');
    if (!style) return { error: 'style is required' };
    return { style, k: K, categories: styleLevels(c.db, style, c.url.searchParams.get('area')) };
  });

  // ---------- G9: Cost per sq ft from finished jobs ----------
  // Close-out freezes the builder's own actual cost per sq ft (from paid/billed costs in the ledger).
  // The Brain receives only an anonymous band (area + structure + a $5/sq ft bucket) — no ids, no amounts.
  app.post('/projects/:id/close-out', ['builder_owner'], (c) => {
    const p = loadProject(c.db, c.auth, c.params[0]);
    if (p.status !== 'approved') throw new HttpError(409, 'Only an approved job can be closed out');
    if (one(c.db, 'SELECT 1 FROM job_closeouts WHERE project_id = ?', p.id)) throw new HttpError(409, 'Job already closed out');
    const plan = p.planId ? catalogFor(c.db, p).plans.get(p.planId) : null;
    if (!plan?.sqFt) throw new HttpError(422, 'The job needs a plan with its square footage');
    const jc = jobCost(c, p.id);
    const open = one(c.db, "SELECT COUNT(*) AS n FROM bills WHERE project_id = ? AND status IN ('open','approved')", p.id).n;
    if (!jc.totals.billedCents) throw new HttpError(422, 'No costs are booked on this job yet');
    if (open && !c.body.acceptOpenBills) throw new HttpError(409, `${open} bill(s) are not paid yet — pay them or send acceptOpenBills: true`);
    const costPerSqFtCents = Math.round(jc.totals.billedCents / plan.sqFt);
    const data = { sqFt: plan.sqFt, structuralSystem: p.structuralSystem, area: p.intake.area, actualCostCents: jc.totals.billedCents, budgetCents: jc.totals.budgetCents, costPerSqFtCents, contractCents: jc.revenue.contractCents };
    run(c.db, 'INSERT INTO job_closeouts (project_id, tenant_id, json, created_at) VALUES (?,?,?,?)', p.id, c.auth.tenantId, JSON.stringify(data), now());
    const learned = observe(c.db, c.auth.tenantId, 'cost_per_sqft', p.intake.area, { structure: p.structuralSystem, band: Math.floor(costPerSqFtCents / 500) * 5 });
    return { ...data, sharedWithBrain: learned ? 'anonymous band only' : 'not shared (no learning consent)' };
  });
  // The builder's own history (exact) next to the anonymous market (banded, K-suppressed).
  app.get('/brain/benchmarks', BUILDER_ROLES, (c) => {
    const mine = all(c.db, 'SELECT json FROM job_closeouts WHERE tenant_id = ?', c.auth.tenantId).map((r) => JSON.parse(r.json));
    const byKey = (rows: any[]) => {
      const g: Record<string, number[]> = {};
      for (const r of rows) (g[r.structuralSystem] ??= []).push(r.costPerSqFtCents);
      return Object.fromEntries(Object.entries(g).map(([k, v]) => [k, { jobs: v.length, avgCentsPerSqFt: Math.round(v.reduce((a, b) => a + b, 0) / v.length), lowCents: Math.min(...v), highCents: Math.max(...v) }]));
    };
    const area = c.url.searchParams.get('area');
    const rows = all(c.db, `SELECT json_extract(payload_json,'$.structure') AS s, json_extract(payload_json,'$.band') AS b, COUNT(*) AS n FROM brain_observations WHERE kind = 'cost_per_sqft' ${area ? 'AND area = ?' : ''} GROUP BY s, b`, ...(area ? [area] : []));
    const market: Record<string, any> = {};
    const tot: Record<string, number> = {};
    for (const r of rows) tot[r.s] = (tot[r.s] ?? 0) + Number(r.n);
    for (const r of rows) {
      if (tot[r.s] < K) { market[r.s] = { suppressed: true, why: `Fewer than ${K} finished jobs` }; continue; }
      (market[r.s] ??= { jobs: tot[r.s], bands: [] as any[] }).bands.push({ dollarsPerSqFt: `${r.b}–${Number(r.b) + 5}`, share: Math.round((Number(r.n) / tot[r.s]) * 100) });
    }
    return { yours: byKey(mine), market, area, k: K, note: 'Benchmarks inform pricing; they never set a price.' };
  });

  app.get('/brain/summary', 'any', (c) => {
    const rows = all(c.db, 'SELECT kind, COUNT(*) AS n FROM brain_observations GROUP BY kind');
    return Object.fromEntries(rows.map((r) => [r.kind, Number(r.n) < K ? `<${K}` : Number(r.n)]));
  });

  // Suggested level per remaining category: first this buyer's own pattern, then the crowd for their style.
  app.get('/projects/:id/suggestions', BUILDER_ROLES, (c) => {
    const p = loadProject(c.db, c.auth, c.params[0]);
    const cat = catalogFor(c.db, p);
    const mine = Object.values(p.selections).map((id) => cat.library.get(id)?.level).filter(Boolean) as Level[];
    const counts: Record<string, number> = {};
    for (const l of mine) counts[l] = (counts[l] ?? 0) + 1;
    const ownLevel = mine.length >= 2 ? (Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0] as Level) : null;
    const crowd = p.elevation ? styleLevels(c.db, p.elevation, p.intake.area) : {};
    const remaining = [...new Set([...cat.library.values()].map((i) => i.category))].filter((k) => !p.selections[k]);
    return {
      buyerPattern: ownLevel, style: p.elevation,
      suggestions: remaining.map((category) => {
        const cr = crowd[category] as any;
        const crowdTop = cr && !cr.suppressed ? Object.entries(cr.levels as Record<string, number>).sort((a, b) => b[1] - a[1])[0][0] : null;
        const level = ownLevel ?? crowdTop;
        const item = level ? [...cat.library.values()].find((i) => i.category === category && i.level === level) : undefined;
        return { category, suggestedLevel: level, itemId: item?.id ?? null, why: ownLevel ? 'Matches the level you have been picking' : crowdTop ? `Most ${p.elevation} buyers pick this level` : 'Not enough data yet' };
      }),
    };
  });
}
