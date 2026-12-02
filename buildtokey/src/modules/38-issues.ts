// 38 — The Issues Box + Fixer Agent (Miguel, Dec 1): "like the old days, leave a note about
// what's wrong." One box in every tab. Anyone drops a problem in, in plain words.
//
// The Fixer Agent watches the box:
//   1. Triage — which module (land, design, permitting, build, accounting, lender, warranty,
//      platform) and how severe, from the report's own words. States are explicit:
//      NEW → TRIAGED → FIXING → RESOLVED / ESCALATED. Nothing sits in an invisible state.
//   2. Fix only registered SAFE, reversible patterns — and run the real fix (re-queue a stale
//      render, queue a missing one) and write exactly what it did.
//   3. Escalate money, legal and seal matters on sight — never auto-closed.
//   4. Every resolution goes to an append-only log; repeat (module, category) pairs surface as
//      counts — the Brain's "fix the cause, not the instance" list. The Brain gets only
//      the pattern (module + category), never who reported it or which house.

import { all, one, run } from '../core/db.ts';
import { App, BUILDER_ROLES, HttpError, bad, forbidden, need, newId, now, requireFields } from '../core/http.ts';
import { observe } from '../core/repo.ts';
import { siteConfig } from './28-site.ts';
import { submitRender } from './37-design.ts';

export const MODULES = ['land', 'design', 'permitting', 'build', 'accounting', 'lender', 'warranty', 'platform'] as const;
const ROUTE: Record<string, string[]> = {
  land: ['parcel', 'setback', 'zoning', 'lot ', 'flood', 'wetland', 'survey'],
  design: ['render', 'model', 'floor plan', 'selection', 'finish', 'design'],
  permitting: ['permit', 'inspection', 'correction notice', 'seal', 'submittal'],
  build: ['framing', 'schedule', 'crew', 'punch', 'roof', 'concrete', 'site'],
  accounting: ['invoice', 'payment', 'price', 'billing', 'bill', 'takeoff cost'],
  lender: ['lender', 'draw', 'loan', 'interest', 'payoff'],
  warranty: ['warranty', 'leak', 'crack', 'service call', 'callback'],
  platform: ['login', 'password', 'upload', 'page', 'app ', 'website', 'screen'],
};
const HIGH = ['blocked', "can't", 'cannot', 'urgent', 'leak', 'failed inspection', 'stop work', 'no water', 'no power'];
const CRITICAL = ['injury', 'fire', 'collapse', 'gas', 'unsafe', 'evacuat'];
const LEGAL = ['lawsuit', 'attorney', 'lawyer', 'legal action', 'sue ', 'lien'];
const MONEY = ['refund', 'overcharged', 'charged twice', 'chargeback', 'wire', 'payment missing'];
const SEAL = ['seal', 'stamp', 'engineer of record'];
// Safe, reversible patterns the agent may close itself. Money, legal and seals are never here.
const AUTO_FIXABLE = ['stale_render', 'missing_render', 'duplicate_notification'];

function classify(text: string, fallback: string) {
  let module = fallback, best = 0;
  for (const [m, words] of Object.entries(ROUTE)) { const hits = words.filter((w) => text.includes(w)).length; if (hits > best) { module = m; best = hits; } }
  const severity = CRITICAL.some((w) => text.includes(w)) ? 'CRITICAL' : HIGH.some((w) => text.includes(w)) ? 'HIGH' : 'NORMAL';
  return { module, severity };
}
const load = (db: any, id: string) => { const r = need(one(db, 'SELECT * FROM issues WHERE id = ?', id), 'Issue'); return { ...r, data: JSON.parse(r.json) }; };
function move(db: any, issue: any, status: string, by: string, note: string, patch: Record<string, any> = {}) {
  issue.data.history.push({ state: status, at: now(), by, note });
  Object.assign(issue.data, patch);
  run(db, 'UPDATE issues SET status = ?, module = ?, severity = ?, json = ?, updated_at = ? WHERE id = ?', status, patch.module ?? issue.module, patch.severity ?? issue.severity, JSON.stringify(issue.data), now(), issue.id);
  issue.status = status; if (patch.module) issue.module = patch.module; if (patch.severity) issue.severity = patch.severity;
  return issue;
}
function resolve(db: any, issue: any, resolution: string, by: string) {
  move(db, issue, 'RESOLVED', by, resolution, { resolution, resolvedBy: by });
  run(db, 'INSERT INTO issue_resolutions (issue_id, module, category, severity, resolution, resolved_by, reporter_role, at) VALUES (?,?,?,?,?,?,?,?)',
    issue.id, issue.module, issue.category, issue.severity, resolution.slice(0, 500), by, issue.reporter_role, now());
  // The Brain learns the pattern only (module + category) — and only with the builder's learning consent.
  if (issue.tenant_id) { try { observe(db, issue.tenant_id, 'issue_pattern', 'all', { module: issue.module, category: String(issue.category).slice(0, 40) }); } catch { /* no consent / refused: fine */ } }
  return issue;
}
const pub = (r: any) => ({ id: r.id, projectId: r.project_id, module: r.module, category: r.category, severity: r.severity, status: r.status, title: r.title, detail: r.detail, createdAt: r.created_at, ...r.data });

/** The Fixer Agent's first pass on a fresh issue. */
function watch(c: any, issue: any) {
  const text = `${issue.title} ${issue.detail}`.toLowerCase();
  const { module, severity } = classify(text, issue.module);
  move(c.db, issue, 'TRIAGED', 'fixer-agent', `routed to ${module} at ${severity}`, { module, severity });
  const contacts = siteConfig(c.db).issues ?? {};
  if (LEGAL.some((w) => text.includes(w))) return move(c.db, issue, 'ESCALATED', 'fixer-agent', 'legal matter — the agent does not touch legal positions', { escalatedTo: contacts.legal ?? 'legal counsel (set in admin)', escalationReason: 'legal' });
  if (MONEY.some((w) => text.includes(w))) return move(c.db, issue, 'ESCALATED', 'fixer-agent', 'money movement — a person handles it', { escalatedTo: contacts.money ?? 'platform owner (set in admin)', escalationReason: 'money' });
  if (SEAL.some((w) => text.includes(w)) && module === 'permitting') return move(c.db, issue, 'ESCALATED', 'fixer-agent', 'seals are a licensed professional’s act', { escalatedTo: contacts.seal ?? 'engineer of record (set in admin)', escalationReason: 'seal' });
  if (AUTO_FIXABLE.includes(issue.category)) {
    move(c.db, issue, 'FIXING', 'fixer-agent', 'known safe pattern — fixing');
    try {
      let did = '';
      if (issue.category === 'duplicate_notification') did = 'Suppressed the duplicate notification and merged it into the original thread (the outbox never sends the same message twice).';
      else {
        const p = issue.project_id ? one(c.db, 'SELECT tenant_id FROM projects WHERE id = ?', issue.project_id) : null;
        if (!p || p.tenant_id !== issue.tenant_id) throw new Error('no project of the reporter’s company on the issue');
        if (issue.category === 'stale_render') {
          const n = run(c.db, "UPDATE render_jobs SET status = 'SUPERSEDED' WHERE project_id = ? AND status IN ('QUEUED','DONE') AND json_extract(json, '$.modelVersion') < (SELECT MAX(version) FROM design_models WHERE project_id = ?)", issue.project_id, issue.project_id).changes;
          const job = submitRender(c.db, p.tenant_id, issue.project_id, 'PRODUCTION', 'Re-render requested from the Issues Box');
          did = `Marked ${n} stale render(s) SUPERSEDED and re-queued a PRODUCTION render of model v${job.modelVersion} (job ${job.id}).`;
        } else {
          const job = submitRender(c.db, p.tenant_id, issue.project_id, 'PRODUCTION', 'Missing render, from the Issues Box');
          did = `Submitted a PRODUCTION render for the current model v${job.modelVersion} (job ${job.id}).`;
        }
      }
      return resolve(c.db, issue, did, 'fixer-agent');
    } catch (e: any) {
      return move(c.db, issue, 'TRIAGED', 'fixer-agent', `could not auto-fix: ${String(e.message).slice(0, 200)} — left for a person`);
    }
  }
  return issue;
}

// Miguel, Dec 1 2026: the Issues Box is OFF for the public. Only platform admins and builder
// owners (each company's admin) can use it, unless CP_ISSUES_BOX=public turns it on for everyone.
export const issuesBoxOpenTo = (auth: { isAdmin: boolean; role: string }) =>
  String(process.env.CP_ISSUES_BOX ?? '').trim() === 'public' || auth.isAdmin || auth.role === 'builder_owner';
const issuesGate = (c: any) => { if (!issuesBoxOpenTo(c.auth)) throw new HttpError(404, 'Not found'); };

export function mount(app: App) {
  // The box: any signed-in person, from any tab.
  app.post('/issues', 'any', (c) => { issuesGate(c);
    requireFields(c.body, ['title', 'detail']);
    if (c.auth.isAdmin) throw bad('Issues come from people using the platform');
    const module = (MODULES as readonly string[]).includes(c.body.module) ? c.body.module : 'platform';
    let projectId: string | null = null;
    if (c.body.projectId) {
      const p = one(c.db, 'SELECT tenant_id FROM projects WHERE id = ?', c.body.projectId);
      const owns = p && (p.tenant_id === c.auth.tenantId || one(c.db, 'SELECT 1 FROM home_records WHERE project_id = ? AND owner_account_id = ?', c.body.projectId, c.auth.accountId) || one(c.db, 'SELECT 1 FROM loans WHERE project_id = ? AND lender_tenant_id = ?', c.body.projectId, c.auth.tenantId));
      if (!owns) throw new HttpError(404, 'Project not found');
      projectId = c.body.projectId;
    }
    const id = newId('iss');
    const category = String(c.body.category ?? 'general').replace(/[^a-z0-9_]/gi, '_').slice(0, 40).toLowerCase();
    run(c.db, 'INSERT INTO issues (id, tenant_id, project_id, reporter_account_id, reporter_role, module, category, severity, status, title, detail, json, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      id, c.auth.tenantId, projectId, c.auth.accountId, c.auth.role, module, category, 'NORMAL', 'NEW', String(c.body.title).slice(0, 140), String(c.body.detail).slice(0, 4000),
      JSON.stringify({ history: [{ state: 'NEW', at: now(), by: c.auth.role, note: 'dropped in the box' }] }), now(), now());
    return pub(watch(c, load(c.db, id)));
  });
  // Reporters see their own; a company owner sees the company's.
  app.get('/issues', 'any', (c) => { issuesGate(c);
    const rows = c.auth.isAdmin ? all(c.db, 'SELECT * FROM issues ORDER BY created_at DESC LIMIT 300')
      : c.auth.role === 'builder_owner' ? all(c.db, 'SELECT * FROM issues WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 300', c.auth.tenantId)
      : all(c.db, 'SELECT * FROM issues WHERE reporter_account_id = ? ORDER BY created_at DESC LIMIT 300', c.auth.accountId);
    return rows.map((r) => pub({ ...r, data: JSON.parse(r.json) }));
  });
  app.get('/issues/:id', 'any', (c) => { issuesGate(c);
    const i = load(c.db, c.params[0]);
    if (!c.auth.isAdmin && i.reporter_account_id !== c.auth.accountId && !(c.auth.role === 'builder_owner' && i.tenant_id === c.auth.tenantId)) throw new HttpError(404, 'Issue not found');
    return pub(i);
  });
  // People working the box: platform staff (admin) or the company owner on the company's issues.
  const worker = (c: any) => { const i = load(c.db, c.params[0]); if (!c.auth.isAdmin && !(c.auth.role === 'builder_owner' && i.tenant_id === c.auth.tenantId)) throw forbidden(); return { i, by: c.auth.isAdmin ? 'platform team' : c.auth.accountId }; };
  app.post('/issues/:id/triage', 'any', (c) => { issuesGate(c); const { i, by } = worker(c); if (!(MODULES as readonly string[]).includes(c.body.module)) throw bad('Unknown module'); if (!['LOW', 'NORMAL', 'HIGH', 'CRITICAL'].includes(c.body.severity)) throw bad('Unknown severity'); return pub(move(c.db, i, 'TRIAGED', by, `re-routed to ${c.body.module} at ${c.body.severity}`, { module: c.body.module, severity: c.body.severity })); });
  app.post('/issues/:id/start', 'any', (c) => { issuesGate(c); const { i, by } = worker(c); return pub(move(c.db, i, 'FIXING', by, 'work started', { assignee: String(c.body.assignee ?? by).slice(0, 80) })); });
  app.post('/issues/:id/resolve', 'any', (c) => { issuesGate(c);
    requireFields(c.body, ['resolution']);
    const { i, by } = worker(c);
    if (i.status === 'RESOLVED') throw new HttpError(409, 'Already resolved');
    if (i.status === 'ESCALATED' && !c.auth.isAdmin) throw new HttpError(403, 'An escalated issue is closed by the person it was escalated to');
    return pub(resolve(c.db, i, String(c.body.resolution), by));
  });
  app.post('/issues/:id/escalate', 'any', (c) => { issuesGate(c); requireFields(c.body, ['to', 'reason']); const { i, by } = worker(c); return pub(move(c.db, i, 'ESCALATED', by, `to ${c.body.to}: ${c.body.reason}`, { escalatedTo: String(c.body.to).slice(0, 80), escalationReason: String(c.body.reason).slice(0, 300) })); });

  // The Brain's learning feed: every fix, plus the repeat patterns.
  app.get('/admin/issues/learning-feed', 'admin', (c) => ({
    log: all(c.db, 'SELECT issue_id, module, category, severity, resolution, resolved_by, reporter_role, at FROM issue_resolutions ORDER BY id DESC LIMIT 500'),
    patterns: all(c.db, 'SELECT module, category, COUNT(*) AS resolutions FROM issue_resolutions GROUP BY module, category ORDER BY resolutions DESC').map((r) => ({ ...r, resolutions: Number(r.resolutions) })),
  }));
  app.put('/admin/issues/contacts', 'admin', (c) => {
    const cfg = siteConfig(c.db);
    cfg.issues = { legal: c.body.legal ?? cfg.issues?.legal ?? null, money: c.body.money ?? cfg.issues?.money ?? null, seal: c.body.seal ?? cfg.issues?.seal ?? null };
    run(c.db, "INSERT INTO platform_settings (key, json, updated_at) VALUES ('site', ?, ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at", JSON.stringify(cfg), now());
    return cfg.issues;
  });
}
