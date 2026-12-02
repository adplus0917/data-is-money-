// 51 — Work orders, field photos for the trades, and warranty visits.
// (Kit module 48, renumbered in the v8 merge.)
//
// ONE work-order shape for build tasks and punch items, so the builder and the subs learn one thing.
// A sub must be a member of the project — subs join by builder invite only (Miguel, Dec 2 2026).
// Done = photos locked to THIS lot by the proof module (GPS inside the lot, after the permit).
//
// Warranty: live module 41 already runs the claim (intake → coverage check → decision → dispatch to a
// plugged-in trade at the one-third split → homeowner verifies → close), and its status changes are
// events through the schema-v8 taps. This module adds the piece the roadmap names on top of it:
// VISITS — the dispatched trade books a date, and a cancelled visit's slot is offered to the same
// trade's next dispatched request ON THE SAME PROJECT that has no date yet (slot backfilled).
// (The kit offered the slot platform-wide per trade; the v8 merge scopes it per project — a
// freed slot belongs to the job it was booked on.)

import { all, one, run, tx } from '../core/db.ts';
import { App, HttpError, bad, need, newId, now, requireFields } from '../core/http.ts';
import { roleOn, requireRole } from '../core/members.ts';
import { emit } from '../core/events.ts';
import { homeAccess } from './19-home-record.ts';
import { KINDS, lockProof } from './23-proof.ts';

const isDate = (s: unknown) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);

function assertSubOnProject(db: any, projectId: string, subAccountId: string) {
  if (!one(db, "SELECT 1 FROM project_members WHERE project_id = ? AND account_id = ? AND role = 'sub' AND removed_at IS NULL", projectId, subAccountId))
    throw new HttpError(409, 'That trade is not on this project — invite them first (subs join by builder invite only)');
}
function createWorkOrder(db: any, o: { projectId: string; kind: 'build' | 'punch'; refId: string | null; subAccountId: string; title: string; taskKey?: string | null; dueDate?: string | null; by: string }) {
  const id = newId('wo');
  run(db, 'INSERT INTO work_orders (id, project_id, kind, ref_id, sub_account_id, json, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)', id, o.projectId, o.kind, o.refId, o.subAccountId,
    JSON.stringify({ title: o.title.slice(0, 200), taskKey: o.taskKey ?? null, dueDate: o.dueDate ?? null, scheduledFor: null, proofs: [], invoice: null, issuedBy: o.by, history: [{ status: 'issued', at: now(), by: o.by }] }), 'issued', now(), now());
  return id;
}
const loadWo = (db: any, id: string) => { const w = need(one(db, 'SELECT * FROM work_orders WHERE id = ?', id), 'Work order'); return { ...w, data: JSON.parse(w.json) }; };
const saveWo = (db: any, w: any, status: string, by: string) => {
  w.data.history.push({ status, at: now(), by });
  run(db, 'UPDATE work_orders SET status = ?, json = ?, updated_at = ? WHERE id = ?', status, JSON.stringify(w.data), now(), w.id);
};

// ---------- warranty visits on live's dispatched tickets ----------
function dispatchedTicket(c: any) {
  const t = need(one(c.db, 'SELECT t.*, h.project_id, h.tenant_id AS builder_tenant_id FROM warranty_tickets t JOIN home_records h ON h.id = t.home_id WHERE t.id = ?', c.params[0]), 'Ticket');
  const data = JSON.parse(t.json);
  const isTrade = !!data.dispatch && data.dispatch.vendorTenantId === c.auth.tenantId;
  if (!isTrade) homeAccess(c.db, c.auth, t.home_id); // builder, homeowner or admin; anyone else: refused
  if (t.status !== 'dispatched') throw new HttpError(409, 'Visits are booked on a dispatched claim');
  return { ...t, data, isTrade };
}
const projectOrHome = (t: any) => t.project_id ?? `home:${t.home_id}`;
const saveTicketJson = (db: any, t: any) => run(db, 'UPDATE warranty_tickets SET json = ?, updated_at = ? WHERE id = ?', JSON.stringify(t.data), now(), t.id);

export function mount(app: App) {
  // ---------- Smart Camera for the trades ----------
  // A sub on the project sends field photos through the SAME proof lock as the builder. The proof is
  // the project's record (it belongs to the builder's tenant); uploadedBy is the sub.
  app.post('/projects/:id/field-photos', 'any', (c) => {
    requireRole(c.db, c.auth, c.params[0], ['builder', 'sub']);
    if (!c.raw?.length) throw bad('Send the photo as the raw request body');
    const kind = String(c.headers['x-capture-kind'] ?? 'photo');
    if (!(KINDS as readonly string[]).includes(kind)) throw bad(`x-capture-kind must be one of ${KINDS.join(', ')}`);
    const owner = one(c.db, 'SELECT tenant_id FROM projects WHERE id = ?', c.params[0]).tenant_id;
    const scoped = { ...c, auth: { ...c.auth, tenantId: owner } };
    return lockProof(scoped, c.params[0], c.raw, String(c.headers['content-type'] ?? 'application/octet-stream'), kind,
      c.headers['x-task-key'] ? String(c.headers['x-task-key']) : null, String(c.headers['x-file-name'] ?? 'field-photo'));
  });

  // ---------- work orders ----------
  app.post('/projects/:id/work-orders', 'any', (c) => {
    requireRole(c.db, c.auth, c.params[0], ['builder']);
    requireFields(c.body, ['subAccountId', 'title']);
    if (c.body.dueDate && !isDate(c.body.dueDate)) throw bad('dueDate is YYYY-MM-DD');
    assertSubOnProject(c.db, c.params[0], c.body.subAccountId);
    const id = createWorkOrder(c.db, { projectId: c.params[0], kind: 'build', refId: null, subAccountId: c.body.subAccountId, title: String(c.body.title), taskKey: c.body.taskKey, dueDate: c.body.dueDate, by: c.auth.accountId });
    return { id, status: 'issued' };
  });
  app.get('/projects/:id/work-orders', 'any', (c) => {
    const role = requireRole(c.db, c.auth, c.params[0], ['builder', 'sub']);
    const rows = all(c.db, `SELECT * FROM work_orders WHERE project_id = ? ${role === 'sub' ? 'AND sub_account_id = ?' : ''} ORDER BY created_at`, ...(role === 'sub' ? [c.params[0], c.auth.accountId] : [c.params[0]]));
    return rows.map((w) => ({ id: w.id, kind: w.kind, refId: w.ref_id, subAccountId: w.sub_account_id, status: w.status, ...JSON.parse(w.json) }));
  });
  // The sub's day: every work order across every builder they work for.
  app.get('/me/work-orders', 'any', (c) => all(c.db, "SELECT * FROM work_orders WHERE sub_account_id = ? AND status <> 'cancelled' ORDER BY updated_at DESC", c.auth.accountId)
    .map((w) => ({ id: w.id, projectId: w.project_id, kind: w.kind, status: w.status, ...JSON.parse(w.json) })));

  const mine = (c: any) => {
    const w = loadWo(c.db, c.params[0]);
    if (w.sub_account_id !== c.auth.accountId && !c.auth.isAdmin) throw new HttpError(404, 'Work order not found');
    return w;
  };
  app.post('/work-orders/:id/accept', 'any', (c) => {
    const w = mine(c);
    if (w.status !== 'issued') throw new HttpError(409, `Work order is ${w.status}`);
    saveWo(c.db, w, 'accepted', c.auth.accountId);
    return { id: w.id, status: 'accepted' };
  });
  app.post('/work-orders/:id/schedule', 'any', (c) => {
    const w = mine(c);
    if (!isDate(c.body.date)) throw bad('date is YYYY-MM-DD');
    if (!['accepted', 'scheduled'].includes(w.status)) throw new HttpError(409, `Accept the work order first (it is ${w.status})`);
    w.data.scheduledFor = c.body.date;
    saveWo(c.db, w, 'scheduled', c.auth.accountId);
    return { id: w.id, status: 'scheduled', date: c.body.date };
  });
  app.post('/work-orders/:id/cancel', 'any', (c) => {
    const w = loadWo(c.db, c.params[0]);
    const role = roleOn(c.db, c.auth, w.project_id);
    if (w.sub_account_id !== c.auth.accountId && role !== 'builder' && role !== 'admin') throw new HttpError(404, 'Work order not found');
    requireFields(c.body, ['reason']);
    if (['completed', 'cancelled'].includes(w.status)) throw new HttpError(409, `Work order is ${w.status}`);
    w.data.cancelReason = String(c.body.reason).slice(0, 500);
    saveWo(c.db, w, 'cancelled', c.auth.accountId);
    return { id: w.id, status: 'cancelled' };
  });
  app.post('/work-orders/:id/complete', 'any', (c) => {
    const w = mine(c);
    if (!['accepted', 'scheduled'].includes(w.status)) throw new HttpError(409, `Work order is ${w.status}`);
    const shas = c.body.proofSha256s;
    if (!Array.isArray(shas) || !shas.length) throw bad('proofSha256s: photos locked to this lot');
    for (const s of shas) if (!one(c.db, "SELECT 1 FROM proofs WHERE project_id = ? AND sha256 = ? AND status = 'locked'", w.project_id, s))
      throw new HttpError(409, 'Every completion photo must be locked to this lot (GPS) first');
    w.data.proofs = shas; w.data.completedAt = now();
    tx(c.db, () => {
      saveWo(c.db, w, 'completed', c.auth.accountId);
      if (w.kind === 'punch' && w.ref_id) run(c.db, "UPDATE punch_items SET status = 'fixed', updated_at = ? WHERE id = ?", now(), w.ref_id);
    });
    return { id: w.id, status: 'completed' };
  });
  app.post('/work-orders/:id/invoice', 'any', (c) => {
    const w = mine(c);
    if (!Number.isSafeInteger(c.body.amountCents) || c.body.amountCents <= 0) throw bad('amountCents: whole cents');
    if (w.data.invoice) throw new HttpError(409, 'Already invoiced');
    w.data.invoice = { amountCents: c.body.amountCents, number: String(c.body.number ?? '').slice(0, 60), at: now() };
    run(c.db, 'UPDATE work_orders SET json = ?, updated_at = ? WHERE id = ?', JSON.stringify(w.data), now(), w.id);
    emit(c.db, w.project_id, 'workorder.invoiced', { workOrderId: w.id, subAccountId: w.sub_account_id, amountCents: c.body.amountCents }, c.auth.accountId, 'build');
    return { id: w.id, invoice: w.data.invoice };
  });

  // ---------- punch → work order ----------
  app.post('/punch-items/:id/assign', 'any', (c) => {
    const p = need(one(c.db, 'SELECT * FROM punch_items WHERE id = ?', c.params[0]), 'Punch item');
    requireRole(c.db, c.auth, p.project_id, ['builder']);
    requireFields(c.body, ['subAccountId']);
    if (p.status !== 'open') throw new HttpError(409, p.status === 'draft' ? 'Confirm the punch item before assigning it' : `Punch item is ${p.status}`);
    assertSubOnProject(c.db, p.project_id, c.body.subAccountId);
    const d = JSON.parse(p.json);
    const id = createWorkOrder(c.db, { projectId: p.project_id, kind: 'punch', refId: p.id, subAccountId: c.body.subAccountId, title: `Punch: ${d.element} (${d.room})`, taskKey: d.taskKey, by: c.auth.accountId });
    run(c.db, "UPDATE punch_items SET status = 'assigned', updated_at = ? WHERE id = ?", now(), p.id);
    return { punchId: p.id, workOrderId: id };
  });

  // ---------- warranty visits (on top of live module 41's dispatch) ----------
  app.post('/warranty-tickets/:id/visit', 'any', (c) => {
    const t = dispatchedTicket(c);
    if (!isDate(c.body.date)) throw bad('date is YYYY-MM-DD');
    t.data.visit = { date: c.body.date, bookedBy: c.auth.accountId, at: now() }; t.data.offeredSlot = null;
    saveTicketJson(c.db, t);
    emit(c.db, projectOrHome(t), 'warranty.visit_scheduled', { ticketId: t.id, date: c.body.date }, c.auth.accountId, 'warranty');
    return { ticketId: t.id, visit: t.data.visit };
  });
  app.post('/warranty-tickets/:id/visit/cancel', 'any', (c) => {
    const t = dispatchedTicket(c);
    requireFields(c.body, ['reason']);
    if (!t.data.visit) throw new HttpError(409, 'No visit is booked');
    const slot = t.data.visit.date;
    t.data.visitHistory = [...(t.data.visitHistory ?? []), { ...t.data.visit, cancelledAt: now(), reason: String(c.body.reason).slice(0, 500) }];
    t.data.visit = null;
    let offeredTo: string | null = null;
    tx(c.db, () => {
      saveTicketJson(c.db, t);
      // The same trade's next dispatched claim on this project with no visit yet gets the freed
      // slot offered. Project = the ticket's Home Record project; a home with no project scopes
      // to its own record.
      const vendor = t.data.dispatch.vendorTenantId;
      const next = all(c.db, `SELECT tk.id, tk.json FROM warranty_tickets tk JOIN home_records h ON h.id = tk.home_id
        WHERE tk.status = 'dispatched' AND tk.id <> ? AND ${t.project_id ? 'h.project_id = ?' : 'tk.home_id = ?'} ORDER BY tk.updated_at`, t.id, t.project_id ?? t.home_id)
        .find((r) => { const j = JSON.parse(r.json); return j.dispatch?.vendorTenantId === vendor && !j.visit; });
      if (next) {
        const j = JSON.parse(next.json); j.offeredSlot = { date: slot, at: now() };
        run(c.db, 'UPDATE warranty_tickets SET json = ?, updated_at = ? WHERE id = ?', JSON.stringify(j), now(), next.id);
        const h = one(c.db, 'SELECT h.project_id, h.id FROM warranty_tickets t JOIN home_records h ON h.id = t.home_id WHERE t.id = ?', next.id);
        emit(c.db, h.project_id ?? `home:${h.id}`, 'warranty.slot_backfilled', { ticketId: next.id, date: slot }, 'system', 'warranty');
        offeredTo = next.id;
      }
    });
    return { ticketId: t.id, cancelled: slot, slotOfferedTo: offeredTo };
  });
}
