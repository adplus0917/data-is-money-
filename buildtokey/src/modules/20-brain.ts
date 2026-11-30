// 20 — The Brain. Learns from every job, but only through anonymized
// observations (no tenant, account, project or parcel ids — the table has no
// such columns). Any group smaller than K is suppressed so no single builder
// or buyer can be picked out. Per-buyer style learning uses that buyer's OWN
// project data, inside their builder's tenant.

import { all } from '../core/db.ts';
import { App, BUILDER_ROLES } from '../core/http.ts';
import { catalogFor, loadProject } from '../core/repo.ts';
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
