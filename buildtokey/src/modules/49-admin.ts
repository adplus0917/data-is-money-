// 49 — The admin desk: see everything.
// (Kit module 46, renumbered in the v8 merge.)
// Every project with its members and stage, the whole event log, every override (officer + reason),
// every open draw and work order, and who is waiting on what. Admin can also add a member by hand
// (for support), which is itself written to the event log.

import { all, one, run } from '../core/db.ts';
import { App, bad, need, now, requireFields } from '../core/http.ts';
import { emit } from '../core/events.ts';
import { journey } from './47-portals.ts';

export function mount(app: App) {
  app.get('/admin/overview', 'admin', (c) => {
    const count = (sql: string, ...a: any[]) => one(c.db, sql, ...a).n as number;
    const byKey = (sql: string) => Object.fromEntries(all(c.db, sql).map((r) => [r.k, r.n]));
    return {
      tenants: byKey('SELECT kind AS k, COUNT(*) AS n FROM tenants GROUP BY kind'),
      accounts: byKey('SELECT role AS k, COUNT(*) AS n FROM accounts GROUP BY role'),
      projects: byKey('SELECT status AS k, COUNT(*) AS n FROM projects GROUP BY status'),
      members: byKey('SELECT role AS k, COUNT(*) AS n FROM project_members WHERE removed_at IS NULL GROUP BY role'),
      loans: byKey('SELECT state AS k, COUNT(*) AS n FROM lend_loans GROUP BY state'),
      draws: byKey('SELECT state AS k, COUNT(*) AS n FROM lend_draws GROUP BY state'),
      workOrders: byKey('SELECT status AS k, COUNT(*) AS n FROM work_orders GROUP BY status'),
      punch: byKey('SELECT status AS k, COUNT(*) AS n FROM punch_items GROUP BY status'),
      warranty: byKey('SELECT status AS k, COUNT(*) AS n FROM warranty_tickets GROUP BY status'),
      overrides: count('SELECT COUNT(*) AS n FROM lend_audit WHERE officer IS NOT NULL'),
      openFindings: count("SELECT COUNT(*) AS n FROM agent_findings WHERE status = 'open'"),
      events: { total: count('SELECT COUNT(*) AS n FROM project_events'), last24h: count('SELECT COUNT(*) AS n FROM project_events WHERE at > ?', new Date(Date.now() - 864e5).toISOString()) },
      pendingInvites: count('SELECT COUNT(*) AS n FROM invites WHERE accepted_at IS NULL AND expires_at > ?', now()),
      lenderChannel: String(process.env.SMARTLEND_CHANNEL_ENABLED ?? '0') === '1' ? 'on' : 'off (counsel gate)',
      walkRecognition: String(process.env.CP_WALK_RECOGNITION ?? '0') === '1' ? 'on' : 'on hold (FTO review)',
    };
  });

  app.get('/admin/projects', 'admin', (c) => all(c.db, 'SELECT p.id, p.status, p.tenant_id, t.name AS builder, p.updated_at FROM projects p JOIN tenants t ON t.id = p.tenant_id ORDER BY p.updated_at DESC LIMIT 500')
    .map((p) => ({
      projectId: p.id, status: p.status, builder: p.builder, builderTenantId: p.tenant_id, updatedAt: p.updated_at, stage: journey(c.db, p.id).current,
      members: all(c.db, 'SELECT m.role, a.email FROM project_members m JOIN accounts a ON a.id = m.account_id WHERE m.project_id = ? AND m.removed_at IS NULL', p.id),
      lenders: all(c.db, 'SELECT DISTINCT t.name FROM lend_loans l JOIN tenants t ON t.id = l.lender_tenant_id WHERE l.project_id = ?', p.id).map((r) => r.name),
      lastEvent: one(c.db, 'SELECT type, at FROM project_events WHERE project_id = ? ORDER BY id DESC LIMIT 1', p.id) ?? null,
    })));

  app.get('/admin/events', 'admin', (c) => {
    const q = c.url.searchParams;
    const where: string[] = []; const args: any[] = [];
    if (q.get('project')) { where.push('project_id = ?'); args.push(q.get('project')); }
    if (q.get('type')) { where.push('type LIKE ?'); args.push(q.get('type')!.replace(/\*$/, '%')); }
    if (q.get('since')) { where.push('id > ?'); args.push(Number(q.get('since')) || 0); }
    const limit = Math.min(Number(q.get('limit') ?? 200) || 200, 2000);
    return all(c.db, `SELECT id, project_id, type, payload_json, actor, source, at FROM project_events ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT ?`, ...args, limit)
      .map((e) => ({ id: e.id, projectId: e.project_id, type: e.type, payload: JSON.parse(e.payload_json), actor: e.actor, source: e.source, at: e.at }));
  });

  app.get('/admin/overrides', 'admin', (c) => all(c.db, 'SELECT at, actor, action, entity, detail, officer, reason FROM lend_audit WHERE officer IS NOT NULL ORDER BY id DESC'));
  app.get('/admin/draws', 'admin', (c) => all(c.db, `SELECT d.id, d.state, d.json, d.created_at, l.project_id, t.name AS lender FROM lend_draws d JOIN lend_loans l ON l.id = d.loan_id JOIN tenants t ON t.id = l.lender_tenant_id
    WHERE d.state NOT IN ('FUNDED','REJECTED') ORDER BY d.created_at`).map((d) => { const j = JSON.parse(d.json); return { drawId: d.id, state: d.state, projectId: d.project_id, lender: d.lender, amountCents: j.amountCents, violations: j.violations, signedDocsAt: j.signedDocsAt ?? null, createdAt: d.created_at }; }));
  app.get('/admin/work-orders', 'admin', (c) => all(c.db, "SELECT w.id, w.project_id, w.kind, w.status, w.json, a.email AS sub FROM work_orders w JOIN accounts a ON a.id = w.sub_account_id WHERE w.status NOT IN ('completed','cancelled') ORDER BY w.updated_at")
    .map((w) => ({ id: w.id, projectId: w.project_id, kind: w.kind, status: w.status, sub: w.sub, title: JSON.parse(w.json).title })));

  app.post('/admin/projects/:id/members', 'admin', (c) => {
    requireFields(c.body, ['accountId', 'role', 'reason']);
    if (!['homeowner', 'builder', 'sub', 'lender', 'viewer'].includes(c.body.role)) throw bad('role must be homeowner, builder, sub, lender or viewer');
    need(one(c.db, 'SELECT 1 FROM projects WHERE id = ?', c.params[0]), 'Project');
    need(one(c.db, 'SELECT 1 FROM accounts WHERE id = ?', c.body.accountId), 'Account');
    run(c.db, `INSERT INTO project_members (project_id, account_id, role, invited_by, since) VALUES (?,?,?,?,?)
      ON CONFLICT(project_id, account_id) DO UPDATE SET role = excluded.role, removed_at = NULL`, c.params[0], c.body.accountId, c.body.role, 'platform_admin', now());
    emit(c.db, c.params[0], 'member.added_by_admin', { accountId: c.body.accountId, role: c.body.role, reason: String(c.body.reason).slice(0, 500) }, 'platform_admin', 'admin');
    return { added: true };
  });
}
