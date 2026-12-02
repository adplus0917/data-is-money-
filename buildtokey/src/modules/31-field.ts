// 31 — Field operations: who is on which task and automatic messages to them (G22),
// stop-work / code-enforcement orders and the Certificate of Occupancy (G23), and the
// scheduled warranty walks (G24).
//
// Messages go through a Notifier seam (email/SMS provider plugged in at startup). With
// none connected, messages wait in the outbox and the builder sees them — nothing is lost.

import { all, one, run } from '../core/db.ts';
import { App, BUILDER_ROLES, HttpError, bad, forbidden, need, newId, now, requireFields } from '../core/http.ts';
import { appendHomeEvent, assertTenantHasBlob, homeForProject, loadProject } from '../core/repo.ts';
import { scheduleOf } from './11-schedule.ts';
import { homeAccess } from './19-home-record.ts';

export interface Notifier { send(m: { to: string; subject: string; body: string }): Promise<{ reference: string }> }
let notifier: Notifier | null = null;
export const setNotifier = (n: Notifier | null) => { notifier = n; };

export function queueMessage(db: any, tenantId: string, projectId: string | null, kind: string, to: string, subject: string, body: string, dedupe: string) {
  if (one(db, 'SELECT 1 FROM outbox WHERE dedupe_key = ?', dedupe)) return false;
  run(db, 'INSERT INTO outbox (id, tenant_id, project_id, kind, to_addr, subject, body, dedupe_key, status, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)', newId('msg'), tenantId, projectId, kind, to, subject.slice(0, 200), body.slice(0, 4000), dedupe, 'queued', now());
  return true;
}
// Where notices go is Miguel's setting (Brain desk: receipt_channels). "portal" = they stay in the
// portal and are never sent by text or email, even if a provider is plugged in. (Ported from the
// v7.2 package, Dec 1 2026 second integration. The spine's assertReceiptChannel hard gate in the
// verify → move → pay loop is unchanged and still throws for any non-portal channel there.)
export function receiptChannels(db: any): string[] {
  return String(one(db, "SELECT value FROM brain_settings WHERE key = 'receipt_channels'")?.value ?? 'portal').split(',').map((x) => x.trim());
}
export async function flushOutbox(db: any, tenantId: string) {
  const ch = receiptChannels(db);
  if (!ch.includes('email') && !ch.includes('text')) {
    const n = run(db, "UPDATE outbox SET status = 'in_portal' WHERE tenant_id = ? AND status = 'queued'", tenantId).changes;
    return { sent: 0, inPortal: Number(n), note: 'Receipts are portal-only: notices wait in the portal for a named person to confirm' };
  }
  if (!notifier) return { sent: 0, waiting: one(db, "SELECT COUNT(*) AS n FROM outbox WHERE tenant_id = ? AND status = 'queued'", tenantId).n, note: 'No email/SMS provider connected — messages wait in the outbox' };
  let sent = 0;
  for (const m of all(db, "SELECT id, to_addr, subject, body FROM outbox WHERE tenant_id = ? AND status = 'queued' ORDER BY created_at LIMIT 200", tenantId)) {
    try { const r = await notifier.send({ to: m.to_addr, subject: m.subject, body: m.body }); run(db, "UPDATE outbox SET status = 'sent', provider_ref = ?, sent_at = ? WHERE id = ?", r.reference, now(), m.id); sent++; }
    catch (e: any) { run(db, "UPDATE outbox SET status = 'failed', error = ? WHERE id = ?", String(e.message).slice(0, 300), m.id); }
  }
  return { sent };
}

const addDays = (d: string, n: number) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86_400_000).toISOString().slice(0, 10);
function addMonths(d: string, m: number) { const [y, mo, da] = d.split('-').map(Number); return new Date(Date.UTC(y, mo - 1 + m, da)).toISOString().slice(0, 10); }
const SITE_ORDER_TYPES = ['stop_work', 'code_enforcement', 'penalty'] as const;

export function mount(app: App) {
  // ---------- G22: crew on each task + automatic messages ----------
  app.put('/projects/:id/schedule/tasks/:key/crew', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['name', 'email']);
    const p = loadProject(c.db, c.auth, c.params[0]);
    const s = need(scheduleOf(c, p.id), 'Schedule');
    if (!s.tasks.some((t) => t.key === c.params[1])) throw bad('No such task in the schedule');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(c.body.email))) throw bad('Enter a valid email');
    run(c.db, 'INSERT INTO task_crews (project_id, task_key, json) VALUES (?,?,?) ON CONFLICT(project_id, task_key) DO UPDATE SET json = excluded.json', p.id, c.params[1],
      JSON.stringify({ name: String(c.body.name).slice(0, 120), email: String(c.body.email).toLowerCase(), phone: String(c.body.phone ?? '').slice(0, 30), vendorTenantId: c.body.vendorTenantId ?? null }));
    return { taskKey: c.params[1], crew: c.body.name };
  });

  // Run daily (a scheduled job calls this). Compares the live schedule with what each crew was last told:
  // due tomorrow · didn't show (start passed, no actual start) · your date moved (e.g. a walk found the roof late).
  app.post('/projects/:id/schedule/notify-run', BUILDER_ROLES, async (c) => {
    const p = loadProject(c.db, c.auth, c.params[0]);
    const s = need(scheduleOf(c, p.id), 'Schedule');
    const today = String(c.body.today ?? now().slice(0, 10));
    const tomorrow = addDays(today, 1);
    const queued: any[] = [];
    for (const r of all(c.db, 'SELECT task_key, json, last_told_start FROM task_crews WHERE project_id = ?', p.id)) {
      const crew = JSON.parse(r.json), t = s.tasks.find((x) => x.key === r.task_key);
      if (!t?.start) continue;
      const q = (kind: string, subject: string, body: string) => { if (queueMessage(c.db, c.auth.tenantId, p.id, kind, crew.email, subject, body, `${p.id}:${t.key}:${kind}:${kind === 'moved' ? t.start : today}`)) queued.push({ task: t.key, kind, to: crew.email }); };
      if (r.last_told_start && r.last_told_start !== t.start && !t.actualStart) q('moved', `New date: ${t.name}`, `Hi ${crew.name}, the start for "${t.name}" moved from ${r.last_told_start} to ${t.start}.`);
      if (t.start === tomorrow && !t.actualStart) q('due_tomorrow', `Tomorrow: ${t.name}`, `Hi ${crew.name}, you are scheduled to start "${t.name}" tomorrow (${t.start}). Reply if anything changes.`);
      if (t.start < today && !t.actualStart) q('no_show', `Missed start: ${t.name}`, `Hi ${crew.name}, "${t.name}" was scheduled to start ${t.start} and has not started. Please tell us why and when you will be on site.`);
      run(c.db, 'UPDATE task_crews SET last_told_start = ? WHERE project_id = ? AND task_key = ?', t.start, p.id, t.key);
    }
    const flushed = await flushOutbox(c.db, c.auth.tenantId);
    return { today, queued, ...flushed };
  });
  app.get('/outbox', BUILDER_ROLES, (c) => all(c.db, `SELECT o.id, o.project_id, o.kind, o.to_addr, o.subject, o.status, o.created_at, o.sent_at, r.confirmed_by, r.confirmed_at
    FROM outbox o LEFT JOIN message_receipts r ON r.msg_id = o.id WHERE o.tenant_id = ? ORDER BY o.created_at DESC LIMIT 200`, c.auth.tenantId));
  // The receipt: the crew (or the staff member who reached them) confirms by name, in the portal.
  app.post('/outbox/:id/receipt', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['confirmedBy']);
    const m = need(one(c.db, 'SELECT id FROM outbox WHERE id = ? AND tenant_id = ?', c.params[0], c.auth.tenantId), 'Message');
    if (one(c.db, 'SELECT 1 FROM message_receipts WHERE msg_id = ?', m.id)) throw new HttpError(409, 'Already confirmed');
    run(c.db, 'INSERT INTO message_receipts (msg_id, confirmed_by, via, confirmed_at) VALUES (?,?,?,?)', m.id, String(c.body.confirmedBy).slice(0, 120), 'portal', now());
    return { id: m.id, confirmedBy: c.body.confirmedBy, via: 'portal' };
  });

  // ---------- G23: stop-work / code enforcement / penalties, and the CO ----------
  app.post('/projects/:id/site-orders', [...BUILDER_ROLES, 'lender'], (c) => {
    requireFields(c.body, ['type', 'reference', 'issuedOn']);
    if (!(SITE_ORDER_TYPES as readonly string[]).includes(c.body.type)) throw bad(`type must be ${SITE_ORDER_TYPES.join(', ')}`);
    const projectId = projectFor(c, c.params[0]);
    const id = newId('so');
    run(c.db, 'INSERT INTO site_orders (id, project_id, json, status, created_at) VALUES (?,?,?,?,?)', id, projectId,
      JSON.stringify({ type: c.body.type, reference: String(c.body.reference).slice(0, 80), issuedOn: c.body.issuedOn, note: String(c.body.note ?? '').slice(0, 500), by: c.auth.accountId }), 'open', now());
    const home = homeForProject(c.db, projectId);
    if (home) appendHomeEvent(c.db, home, 'site_order', { type: c.body.type, reference: c.body.reference }, c.auth.accountId, true);
    return { id, status: 'open' };
  });
  app.post('/site-orders/:id/clear', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['clearedRef', 'clearedOn']);
    const r = need(one(c.db, 'SELECT project_id, json, status FROM site_orders WHERE id = ?', c.params[0]), 'Order');
    loadProject(c.db, c.auth, r.project_id);
    if (r.status !== 'open') throw new HttpError(409, 'Already cleared');
    const d = { ...JSON.parse(r.json), clearedRef: String(c.body.clearedRef).slice(0, 80), clearedOn: c.body.clearedOn, documentSha256: c.body.documentSha256 ?? null };
    if (d.documentSha256) assertTenantHasBlob(c.db, c.auth.tenantId, d.documentSha256);
    run(c.db, "UPDATE site_orders SET status = 'cleared', json = ? WHERE id = ?", JSON.stringify(d), c.params[0]);
    return { id: c.params[0], status: 'cleared' };
  });

  app.post('/projects/:id/certificate-of-occupancy', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['coNumber', 'issuedOn', 'documentSha256']);
    const p = loadProject(c.db, c.auth, c.params[0]);
    assertTenantHasBlob(c.db, c.auth.tenantId, c.body.documentSha256);
    if (one(c.db, 'SELECT 1 FROM certificates_of_occupancy WHERE project_id = ?', p.id)) throw new HttpError(409, 'CO already recorded');
    run(c.db, 'INSERT INTO certificates_of_occupancy (project_id, json, recorded_at) VALUES (?,?,?)', p.id,
      JSON.stringify({ coNumber: String(c.body.coNumber).slice(0, 60), issuedOn: c.body.issuedOn, documentSha256: c.body.documentSha256, by: c.auth.accountId }), now());
    const home = homeForProject(c.db, p.id);
    if (home) appendHomeEvent(c.db, home, 'certificate_of_occupancy', { coNumber: c.body.coNumber, issuedOn: c.body.issuedOn, sha256: c.body.documentSha256 }, c.auth.accountId, true);
    return { projectId: p.id, coNumber: c.body.coNumber };
  });

  // ---------- G24: warranty walks ----------
  // Move-in punch walk at closing, and the final warranty walk at 11.5 months (30 days before year one ends).
  app.post('/homes/:id/warranty-walks/schedule', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['closingDate']);
    const { home, isBuilder } = homeAccess(c.db, c.auth, c.params[0]);
    if (!isBuilder) throw forbidden();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(c.body.closingDate))) throw bad('closingDate must be YYYY-MM-DD');
    if (one(c.db, 'SELECT 1 FROM warranty_walks WHERE home_id = ?', home.id)) throw new HttpError(409, 'Walks already scheduled');
    const yearEnd = addMonths(c.body.closingDate, 12);
    const walks = [
      { kind: 'move_in_punch', dueOn: c.body.closingDate, name: 'Move-in walk-through + punch list' },
      { kind: 'final_warranty', dueOn: addDays(yearEnd, -30), name: 'Final warranty walk (11.5 months)' },
    ];
    for (const w of walks) run(c.db, 'INSERT INTO warranty_walks (id, home_id, tenant_id, kind, json, status) VALUES (?,?,?,?,?,?)', newId('ww'), home.id, home.tenant_id, w.kind, JSON.stringify({ ...w, items: [], yearOneEndsOn: yearEnd }), 'scheduled');
    appendHomeEvent(c.db, home.id, 'warranty_walks_scheduled', { closingDate: c.body.closingDate, finalWalkOn: walks[1].dueOn, yearOneEndsOn: yearEnd }, c.auth.accountId, true);
    return walksOf(c.db, home.id);
  });
  app.get('/homes/:id/warranty-walks', 'any', (c) => walksOf(c.db, homeAccess(c.db, c.auth, c.params[0]).home.id));
  app.post('/warranty-walks/:id/items', 'any', (c) => {
    requireFields(c.body, ['text']);
    const w = walk(c);
    if (w.status === 'closed') throw new HttpError(409, 'Walk is closed');
    w.data.items.push({ id: `i${w.data.items.length + 1}`, text: String(c.body.text).slice(0, 500), photoSha256: c.body.photoSha256 ?? null, status: 'open', addedBy: c.auth.accountId, addedAt: now() });
    run(c.db, "UPDATE warranty_walks SET json = ?, status = 'open' WHERE id = ?", JSON.stringify(w.data), w.id);
    return w.data.items.at(-1);
  });
  app.post('/warranty-walks/:id/items/:item/done', BUILDER_ROLES, (c) => {
    const w = walk(c);
    const it = w.data.items.find((x: any) => x.id === c.params[1]);
    if (!it) throw new HttpError(404, 'Item not found');
    it.status = 'done'; it.doneAt = now(); it.note = String(c.body.note ?? '').slice(0, 500);
    run(c.db, 'UPDATE warranty_walks SET json = ? WHERE id = ?', JSON.stringify(w.data), w.id);
    return it;
  });
  app.post('/warranty-walks/:id/close', BUILDER_ROLES, (c) => {
    const w = walk(c);
    const open = w.data.items.filter((x: any) => x.status !== 'done');
    if (open.length) throw new HttpError(409, `${open.length} item(s) still open`);
    run(c.db, "UPDATE warranty_walks SET status = 'closed' WHERE id = ?", w.id);
    appendHomeEvent(c.db, w.home_id, 'warranty_walk_closed', { kind: w.kind, items: w.data.items.length }, c.auth.accountId, true);
    return { id: w.id, status: 'closed' };
  });
  // Daily: remind about walks coming up (14 days ahead) through the outbox.
  app.post('/warranty-walks/remind-run', BUILDER_ROLES, async (c) => {
    const today = String(c.body.today ?? now().slice(0, 10)), horizon = addDays(today, 14);
    const queued: any[] = [];
    for (const r of all(c.db, "SELECT w.id, w.home_id, w.kind, w.json, h.owner_account_id FROM warranty_walks w JOIN home_records h ON h.id = w.home_id WHERE w.tenant_id = ? AND w.status <> 'closed'", c.auth.tenantId)) {
      const d = JSON.parse(r.json);
      if (d.dueOn > horizon || d.dueOn < today) continue;
      const owner = r.owner_account_id ? one(c.db, 'SELECT email FROM accounts WHERE id = ?', r.owner_account_id) : null;
      if (owner && queueMessage(c.db, c.auth.tenantId, null, 'warranty_walk', owner.email, `${d.name} — ${d.dueOn}`, `Your ${d.name.toLowerCase()} is due ${d.dueOn}. List anything that needs attention in your home record before the walk.`, `ww:${r.id}`)) queued.push({ walkId: r.id, to: owner.email });
    }
    return { queued, ...(await flushOutbox(c.db, c.auth.tenantId)) };
  });
}

function projectFor(c: any, projectId: string) {
  if (c.auth.role === 'lender') {
    if (!one(c.db, 'SELECT 1 FROM loans WHERE project_id = ? AND lender_tenant_id = ?', projectId, c.auth.tenantId)) throw new HttpError(404, 'Project not found');
    return projectId;
  }
  return loadProject(c.db, c.auth, projectId).id;
}
function walksOf(db: any, homeId: string) {
  return all(db, 'SELECT id, kind, json, status FROM warranty_walks WHERE home_id = ? ORDER BY kind DESC', homeId).map((r) => ({ id: r.id, kind: r.kind, status: r.status, ...JSON.parse(r.json) }));
}
function walk(c: any) {
  const r = need(one(c.db, 'SELECT * FROM warranty_walks WHERE id = ?', c.params[0]), 'Walk');
  const { isBuilder, isOwner } = homeAccess(c.db, c.auth, r.home_id);
  if (!isBuilder && !isOwner) throw forbidden();
  return { ...r, data: JSON.parse(r.json) };
}

/** Flags for the draw gate (module 25 watch): open site orders; CO for a final draw. */
export function fieldFlags(db: any, projectId: string, finalDraw: boolean) {
  const flags: Array<{ severity: 'block' | 'warn'; area: any; message: string }> = [];
  for (const r of all(db, "SELECT json FROM site_orders WHERE project_id = ? AND status = 'open'", projectId)) {
    const d = JSON.parse(r.json);
    flags.push({ severity: 'block', area: 'site_order', message: `Open ${d.type.replace('_', '-')} order ${d.reference}` });
  }
  if (finalDraw && !one(db, 'SELECT 1 FROM certificates_of_occupancy WHERE project_id = ?', projectId)) {
    flags.push({ severity: 'block', area: 'co', message: 'Final draw: no Certificate of Occupancy on record — the last payment waits for the CO' });
  }
  return flags;
}
