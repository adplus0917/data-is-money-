// 61 — Build operations: the pieces a builder's job site runs on that the platform did not have yet.
//
// Miguel, Dec 3 2026: the Build page "like the top builder platforms", with the
// back end. Most of it already existed (schedule 11, takeoff 10, purchasing 26, accounting 27,
// permit 09, inspections 24, liens 25, proof 23, field 31, work orders 56, walk 57, spine 42).
// This module adds what was missing, on the same project, roles and event log:
//
//   BIDS          a bid package goes to invited subs only; each sub sees only its own bid; the
//                 builder compares and awards; nobody else's price is ever shown to a sub.
//   DAILY LOGS    one log per job per day: weather, crews, work, delays, visitors, safety, photos.
//                 Submitted = locked by the database. Photos count only if they are locked proof (23).
//   RFIs          numbered questions with a ball-in-court, a due date and an official answer.
//   SUBMITTALS    numbered product approvals: approved / approved as noted / revise and resubmit /
//                 rejected, with every revision kept.
//   DRAWINGS      sheet revisions: a new revision supersedes the old one; nothing is edited or deleted.
//   SUPPLIERS     the supplier side of a purchase order (supplier-portal pattern): the supplier confirms the
//                 order with a delivery date, ships, and marks it delivered; the builder still
//                 receives the quantity in module 26. A promise later than "needed by" is flagged.
//
// Rules held: subs join only by builder invite (they must already be project members to be invited
// to bid); homeowners never see bids, prices or costs; the platform never sets a price -- bids are
// the subs' own numbers and the builder decides; agents never award or approve anything.

import { all, one, run, tx } from '../core/db.ts';
import { App, BUILDER_ROLES, HttpError, bad, forbidden, need, newId, now, requireFields } from '../core/http.ts';
import { assertTenantHasBlob } from '../core/repo.ts';
import { shiftSchedule } from './11-schedule.ts';
import { accountsWithRole, requireRole, roleOn } from '../core/members.ts';
import { emit } from '../core/events.ts';
import { isLockedProof } from './23-proof.ts';

const isDate = (s: unknown) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
const today = () => now().slice(0, 10);
const txt = (v: unknown, n: number) => (v == null ? null : String(v).slice(0, n));
const builderOf = (db: any, projectId: string) => need(one(db, 'SELECT tenant_id FROM projects WHERE id = ?', projectId), 'Project').tenant_id as string;
const shas = (c: any, list: unknown, max = 20) => (Array.isArray(list) ? list.slice(0, max) : []).map((s) => { const sha = String(s); assertTenantHasBlob(c.db, c.auth.tenantId, sha); return sha; });
const nextNumber = (db: any, table: 'rfis' | 'submittals', projectId: string) => Number(one(db, `SELECT COALESCE(MAX(number), 0) + 1 AS n FROM ${table} WHERE project_id = ?`, projectId).n);
const label = (prefix: string, n: number) => `${prefix}-${String(n).padStart(3, '0')}`;

// ============================== BIDS ==============================

function bidView(r: any) { return { id: r.id, packageId: r.package_id, subAccountId: r.sub_account_id, status: r.status, updatedAt: r.updated_at, ...JSON.parse(r.json) }; }

function packageView(db: any, r: any, role: string, me: string) {
  const d = JSON.parse(r.json);
  const bids = all(db, `SELECT b.*, a.name AS sub_name, t.name AS sub_company FROM bids b JOIN accounts a ON a.id = b.sub_account_id JOIN tenants t ON t.id = a.tenant_id
    WHERE b.package_id = ? ORDER BY b.created_at`, r.id).map((x: any) => ({ ...bidView(x), subName: x.sub_name || null, subCompany: x.sub_company || null }));
  // A sub sees the package and ITS OWN bid only -- never another company's price.
  return { id: r.id, projectId: r.project_id, status: r.status, createdAt: r.created_at, ...d, bids: role === 'sub' ? bids.filter((b) => b.subAccountId === me) : bids };
}

// ============================== SUPPLIER ==============================

function loadPoAny(db: any, id: string) {
  const r = need(one(db, 'SELECT id, tenant_id, project_id, status, json FROM purchase_orders WHERE id = ?', id), 'Purchase order');
  return { ...r, po: JSON.parse(r.json) };
}
function savePo(db: any, id: string, status: string, po: any) { run(db, 'UPDATE purchase_orders SET status = ?, json = ?, updated_at = ? WHERE id = ?', status, JSON.stringify(po), now(), id); }
function supplierView(r: any) {
  const po = r.po ?? JSON.parse(r.json);
  // What the supplier needs to fill the order: the line, the quantity, the date it is needed, the job.
  return { id: r.id, projectId: r.project_id, status: r.status, item: po.line.name, code: po.line.code, qty: po.line.qty, unit: po.line.unit,
    unitCostCents: po.line.unitCostCents, totalCents: po.line.totalCents, neededBy: po.line.neededBy, receivedQty: po.line.receivedQty, delivery: po.delivery ?? null };
}
function supplierOrder(c: any, id: string) {
  const x = loadPoAny(c.db, id);
  if (!x.po.supplierTenantId || x.po.supplierTenantId !== c.auth.tenantId) throw new HttpError(404, 'Purchase order not found');
  return x;
}

export function mount(app: App) {
  // ---------- Bids ----------
  app.post('/projects/:id/bid-packages', 'any', (c) => {
    requireRole(c.db, c.auth, c.params[0], ['builder']);
    requireFields(c.body, ['trade', 'scope', 'dueOn', 'subAccountIds']);
    if (!isDate(c.body.dueOn)) throw bad('dueOn must be YYYY-MM-DD');
    const invited: string[] = [...new Set<string>((Array.isArray(c.body.subAccountIds) ? c.body.subAccountIds : []).map(String))];
    if (!invited.length) throw bad('Invite at least one sub');
    // Subs join only by the builder's invite: a bid goes only to a sub already on this project.
    const members = new Set(accountsWithRole(c.db, c.params[0], 'sub'));
    const outside = invited.filter((a) => !members.has(a));
    if (outside.length) throw new HttpError(409, 'Invite the sub to the project first — bids go only to subs on the job');
    const id = newId('bpk');
    const d = { trade: txt(c.body.trade, 60), scope: txt(c.body.scope, 4000), dueOn: c.body.dueOn, lineCodes: (c.body.lineCodes ?? []).map(String).slice(0, 100),
      docs: shas(c, c.body.docShas), createdBy: c.auth.accountId };
    tx(c.db, () => {
      run(c.db, 'INSERT INTO bid_packages (id, project_id, tenant_id, json, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?)', id, c.params[0], builderOf(c.db, c.params[0]), JSON.stringify(d), 'open', now(), now());
      for (const a of invited) {
        const bid = newId('bid');
        run(c.db, 'INSERT INTO bids (id, package_id, project_id, sub_account_id, json, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)', bid, id, c.params[0], a, JSON.stringify({ revisions: [] }), 'invited', now(), now());
        emit(c.db, c.params[0], 'build.bid_invited', { packageId: id, bidId: bid, subAccountId: a, trade: d.trade, dueOn: d.dueOn }, c.auth.accountId, 'build');
      }
    });
    return packageView(c.db, one(c.db, 'SELECT * FROM bid_packages WHERE id = ?', id), 'builder', c.auth.accountId);
  });

  app.get('/projects/:id/bid-packages', 'any', (c) => {
    const role = requireRole(c.db, c.auth, c.params[0], ['builder', 'sub']);
    const rows = all(c.db, 'SELECT * FROM bid_packages WHERE project_id = ? ORDER BY created_at DESC', c.params[0]);
    const mine = role === 'sub' ? rows.filter((r) => one(c.db, 'SELECT 1 FROM bids WHERE package_id = ? AND sub_account_id = ?', r.id, c.auth.accountId)) : rows;
    return { packages: mine.map((r) => packageView(c.db, r, role, c.auth.accountId)) };
  });

  const myBid = (c: any) => {
    const b = need(one(c.db, 'SELECT * FROM bids WHERE id = ?', c.params[0]), 'Bid');
    if (b.sub_account_id !== c.auth.accountId) throw new HttpError(404, 'Bid not found');
    const pk = one(c.db, 'SELECT * FROM bid_packages WHERE id = ?', b.package_id);
    if (pk.status !== 'open') throw new HttpError(409, `This bid package is ${pk.status}`);
    return { b, pk, d: JSON.parse(b.json), pd: JSON.parse(pk.json) };
  };

  app.post('/bids/:id/submit', 'any', (c) => {
    requireFields(c.body, ['amountCents']);
    const { b, pd, d } = myBid(c);
    if (!['invited', 'submitted'].includes(b.status)) throw new HttpError(409, `This bid is ${b.status}`);
    if (!Number.isSafeInteger(c.body.amountCents) || c.body.amountCents <= 0) throw bad('amountCents must be whole cents above zero');
    const rev = { amountCents: c.body.amountCents, inclusions: txt(c.body.inclusions, 2000), exclusions: txt(c.body.exclusions, 2000),
      startOn: isDate(c.body.startOn) ? c.body.startOn : null, durationDays: Number.isInteger(c.body.durationDays) && c.body.durationDays > 0 ? c.body.durationDays : null,
      docs: shas(c, c.body.docShas), at: now(), late: today() > pd.dueOn };
    d.revisions.push(rev);
    Object.assign(d, { amountCents: rev.amountCents, inclusions: rev.inclusions, exclusions: rev.exclusions, startOn: rev.startOn, durationDays: rev.durationDays, late: rev.late });
    run(c.db, 'UPDATE bids SET json = ?, status = ?, updated_at = ? WHERE id = ?', JSON.stringify(d), 'submitted', now(), b.id);
    emit(c.db, b.project_id, 'build.bid_submitted', { packageId: b.package_id, bidId: b.id, subAccountId: b.sub_account_id, late: rev.late }, c.auth.accountId, 'build');
    return bidView(one(c.db, 'SELECT * FROM bids WHERE id = ?', b.id));
  });

  app.post('/bids/:id/decline', 'any', (c) => {
    const { b, d } = myBid(c);
    if (b.status !== 'invited') throw new HttpError(409, `This bid is ${b.status}`);
    d.declined = { at: now(), reason: txt(c.body?.reason, 300) };
    run(c.db, 'UPDATE bids SET json = ?, status = ?, updated_at = ? WHERE id = ?', JSON.stringify(d), 'declined', now(), b.id);
    return bidView(one(c.db, 'SELECT * FROM bids WHERE id = ?', b.id));
  });

  // The builder's side-by-side: the bids in, lowest first, with the spread. A comparison, never a pick.
  app.get('/bid-packages/:id/compare', 'any', (c) => {
    const pk = need(one(c.db, 'SELECT * FROM bid_packages WHERE id = ?', c.params[0]), 'Bid package');
    requireRole(c.db, c.auth, pk.project_id, ['builder']);
    const bids = all(c.db, "SELECT * FROM bids WHERE package_id = ? AND status IN ('submitted','awarded','lost')", pk.id).map(bidView).sort((a, b) => a.amountCents - b.amountCents);
    const amts = bids.map((b) => b.amountCents);
    return { packageId: pk.id, received: bids.length, invited: Number(one(c.db, 'SELECT COUNT(*) AS n FROM bids WHERE package_id = ?', pk.id).n), bids,
      lowCents: amts[0] ?? null, highCents: amts.at(-1) ?? null, spreadCents: amts.length ? amts.at(-1)! - amts[0] : null,
      note: 'Lowest first. Check each bid’s inclusions and exclusions before comparing totals — the builder decides; nothing here picks a winner.' };
  });

  app.post('/bid-packages/:id/award', 'any', (c) => {
    requireFields(c.body, ['bidId']);
    const pk = need(one(c.db, 'SELECT * FROM bid_packages WHERE id = ?', c.params[0]), 'Bid package');
    requireRole(c.db, c.auth, pk.project_id, ['builder']);
    if (pk.status !== 'open') throw new HttpError(409, `This bid package is ${pk.status}`);
    const win = need(one(c.db, 'SELECT * FROM bids WHERE id = ? AND package_id = ?', c.body.bidId, pk.id), 'Bid');
    if (win.status !== 'submitted') throw new HttpError(409, 'Award a submitted bid');
    const pd = JSON.parse(pk.json);
    pd.award = { bidId: win.id, subAccountId: win.sub_account_id, amountCents: JSON.parse(win.json).amountCents, by: c.auth.accountId, at: now(), note: txt(c.body.note, 500) };
    tx(c.db, () => {
      run(c.db, 'UPDATE bid_packages SET json = ?, status = ?, updated_at = ? WHERE id = ?', JSON.stringify(pd), 'awarded', now(), pk.id);
      run(c.db, "UPDATE bids SET status = 'awarded', updated_at = ? WHERE id = ?", now(), win.id);
      for (const o of all(c.db, "SELECT id, sub_account_id, status FROM bids WHERE package_id = ? AND id <> ?", pk.id, win.id)) {
        if (o.status === 'submitted' || o.status === 'invited') run(c.db, "UPDATE bids SET status = 'lost', updated_at = ? WHERE id = ?", now(), o.id);
        emit(c.db, pk.project_id, 'build.bid_not_awarded', { packageId: pk.id, bidId: o.id, subAccountId: o.sub_account_id, trade: pd.trade }, c.auth.accountId, 'build');
      }
      emit(c.db, pk.project_id, 'build.bid_awarded', { packageId: pk.id, bidId: win.id, subAccountId: win.sub_account_id, trade: pd.trade }, c.auth.accountId, 'build');
    });
    return packageView(c.db, one(c.db, 'SELECT * FROM bid_packages WHERE id = ?', pk.id), 'builder', c.auth.accountId);
  });

  // ---------- Daily logs ----------
  const logView = (r: any) => ({ id: r.id, projectId: r.project_id, date: r.log_date, status: r.status, createdBy: r.created_by, submittedAt: r.submitted_at, ...JSON.parse(r.json) });

  app.put('/projects/:id/daily-logs/:date', 'any', (c) => {
    requireRole(c.db, c.auth, c.params[0], ['builder']);
    const date = c.params[1];
    if (!isDate(date)) throw bad('The date is YYYY-MM-DD');
    if (date > today()) throw bad('A daily log is written on or after its day, not before');
    const prev = one(c.db, 'SELECT * FROM daily_logs WHERE project_id = ? AND log_date = ?', c.params[0], date);
    if (prev?.status === 'submitted') throw new HttpError(409, 'That day’s log is submitted and locked');
    const crews = (Array.isArray(c.body.crews) ? c.body.crews : []).slice(0, 40).map((x: any) => {
      const workers = Number(x?.workers), hours = Number(x?.hours ?? 0);
      if (!x?.trade || !Number.isInteger(workers) || workers < 0) throw bad('Each crew needs a trade and a whole number of workers');
      return { trade: txt(x.trade, 60), company: txt(x.company, 120), workers, hours: Number.isFinite(hours) && hours >= 0 ? hours : 0 };
    });
    const d = { weather: txt(c.body.weather, 120), tempF: Number.isFinite(c.body.tempF) ? Math.round(c.body.tempF) : null, crews,
      work: txt(c.body.work, 4000), delays: txt(c.body.delays, 2000), visitors: txt(c.body.visitors, 1000), safety: txt(c.body.safety, 2000),
      photos: (Array.isArray(c.body.photoShas) ? c.body.photoShas : []).slice(0, 40).map(String) };
    if (prev) run(c.db, 'UPDATE daily_logs SET json = ? WHERE id = ?', JSON.stringify(d), prev.id);
    else run(c.db, 'INSERT INTO daily_logs (id, project_id, tenant_id, log_date, json, status, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)', newId('dlg'), c.params[0], builderOf(c.db, c.params[0]), date, JSON.stringify(d), 'draft', c.auth.accountId, now());
    return logView(one(c.db, 'SELECT * FROM daily_logs WHERE project_id = ? AND log_date = ?', c.params[0], date));
  });

  app.post('/projects/:id/daily-logs/:date/submit', 'any', (c) => {
    requireRole(c.db, c.auth, c.params[0], ['builder']);
    const r = need(one(c.db, 'SELECT * FROM daily_logs WHERE project_id = ? AND log_date = ?', c.params[0], c.params[1]), 'Daily log');
    if (r.status === 'submitted') throw new HttpError(409, 'Already submitted');
    const d = JSON.parse(r.json);
    if (!d.work && !d.crews.length && !d.delays) throw bad('Say what happened on site — work, crews or delays');
    // A photo counts as proof only if module 23 locked it to this lot and permit.
    d.photoProof = d.photos.map((sha: string) => ({ sha256: sha, locked: isLockedProof(c.db, c.params[0], sha) }));
    d.workers = d.crews.reduce((n: number, x: any) => n + x.workers, 0);
    run(c.db, 'UPDATE daily_logs SET json = ?, status = ?, submitted_at = ? WHERE id = ?', JSON.stringify(d), 'submitted', now(), r.id);
    emit(c.db, c.params[0], 'build.dailylog_submitted', { date: r.log_date, workers: d.workers, crews: d.crews.length, photos: d.photos.length, lockedPhotos: d.photoProof.filter((p: any) => p.locked).length, delays: !!d.delays }, c.auth.accountId, 'build');
    return logView(one(c.db, 'SELECT * FROM daily_logs WHERE id = ?', r.id));
  });

  app.get('/projects/:id/daily-logs', 'any', (c) => {
    const role = requireRole(c.db, c.auth, c.params[0], ['builder', 'lender', 'homeowner']);
    // The builder sees drafts too; the lender and homeowner see the submitted record of each day.
    const rows = all(c.db, `SELECT * FROM daily_logs WHERE project_id = ? ${role === 'builder' || role === 'admin' ? '' : "AND status = 'submitted'"} ORDER BY log_date DESC LIMIT 400`, c.params[0]);
    return { logs: rows.map(logView) };
  });

  // ---------- RFIs ----------
  const rfiView = (r: any) => { const d = JSON.parse(r.json); return { id: r.id, projectId: r.project_id, number: r.number, label: label('RFI', r.number), status: r.status, ballInCourt: r.ball_in_court, dueOn: r.due_on, createdAt: r.created_at, updatedAt: r.updated_at, ...d, overdue: r.status === 'open' && !!r.due_on && r.due_on < today() }; };
  const rfiFor = (c: any) => {
    const r = need(one(c.db, 'SELECT * FROM rfis WHERE id = ?', c.params[0]), 'RFI');
    const role = requireRole(c.db, c.auth, r.project_id, ['builder', 'sub']);
    const d = JSON.parse(r.json);
    if (role === 'sub' && !d.parties.includes(c.auth.accountId)) throw new HttpError(404, 'RFI not found');
    return { r, d, role };
  };

  app.post('/projects/:id/rfis', 'any', (c) => {
    requireRole(c.db, c.auth, c.params[0], ['builder', 'sub']);
    requireFields(c.body, ['subject', 'question']);
    const assignee = c.body.assignedTo ? String(c.body.assignedTo) : null;
    if (assignee && !roleOn(c.db, { isAdmin: false, accountId: assignee, ...one(c.db, 'SELECT tenant_id AS tenantId, role FROM accounts WHERE id = ?', assignee) } as any, c.params[0])) throw new HttpError(409, 'The person who answers must be on this project');
    if (c.body.dueOn && !isDate(c.body.dueOn)) throw bad('dueOn must be YYYY-MM-DD');
    const impact = (v: unknown) => (['none', 'possible', 'yes'].includes(String(v)) ? String(v) : 'unknown');
    const number = nextNumber(c.db, 'rfis', c.params[0]);
    const d = { subject: txt(c.body.subject, 200), question: txt(c.body.question, 4000), drawingSheet: txt(c.body.drawingSheet, 40), specSection: txt(c.body.specSection, 40),
      costImpact: impact(c.body.costImpact), scheduleImpact: impact(c.body.scheduleImpact), attachments: shas(c, c.body.docShas),
      createdBy: c.auth.accountId, assignedTo: assignee, parties: [...new Set([c.auth.accountId, assignee].filter(Boolean))], responses: [] as any[], answer: null as any };
    const id = newId('rfi');
    run(c.db, 'INSERT INTO rfis (id, project_id, tenant_id, number, json, status, ball_in_court, due_on, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      id, c.params[0], builderOf(c.db, c.params[0]), number, JSON.stringify(d), 'open', assignee ?? 'builder', c.body.dueOn ?? null, now(), now());
    emit(c.db, c.params[0], 'build.rfi_opened', { rfiId: id, number, subject: d.subject, parties: d.parties, by: c.auth.accountId }, c.auth.accountId, 'build');
    return rfiView(one(c.db, 'SELECT * FROM rfis WHERE id = ?', id));
  });

  app.get('/projects/:id/rfis', 'any', (c) => {
    const role = requireRole(c.db, c.auth, c.params[0], ['builder', 'sub']);
    const list = all(c.db, 'SELECT * FROM rfis WHERE project_id = ? ORDER BY number DESC', c.params[0]).map(rfiView);
    return { rfis: role === 'sub' ? list.filter((x) => x.parties.includes(c.auth.accountId)) : list };
  });

  app.post('/rfis/:id/responses', 'any', (c) => {
    requireFields(c.body, ['text']);
    const { r, d, role } = rfiFor(c);
    if (r.status === 'closed') throw new HttpError(409, 'This RFI is closed');
    const official = !!c.body.official;
    // The official answer comes from the builder or the person the RFI was put to.
    if (official && !(role === 'builder' || role === 'admin' || d.assignedTo === c.auth.accountId)) throw forbidden();
    const resp = { by: c.auth.accountId, at: now(), text: txt(c.body.text, 4000), attachments: shas(c, c.body.docShas), official };
    d.responses.push(resp);
    if (!d.parties.includes(c.auth.accountId)) d.parties.push(c.auth.accountId);
    let status = r.status, ball = r.ball_in_court;
    if (official) { d.answer = resp; status = 'answered'; ball = d.createdBy; }
    run(c.db, 'UPDATE rfis SET json = ?, status = ?, ball_in_court = ?, updated_at = ? WHERE id = ?', JSON.stringify(d), status, ball, now(), r.id);
    if (official) emit(c.db, r.project_id, 'build.rfi_answered', { rfiId: r.id, number: r.number, parties: d.parties, by: c.auth.accountId }, c.auth.accountId, 'build');
    return rfiView(one(c.db, 'SELECT * FROM rfis WHERE id = ?', r.id));
  });

  app.post('/rfis/:id/close', 'any', (c) => {
    const { r, role } = rfiFor(c);
    if (role !== 'builder' && role !== 'admin') throw forbidden();
    if (r.status !== 'answered') throw new HttpError(409, 'An RFI closes after its official answer');
    run(c.db, "UPDATE rfis SET status = 'closed', ball_in_court = NULL, updated_at = ? WHERE id = ?", now(), r.id);
    return rfiView(one(c.db, 'SELECT * FROM rfis WHERE id = ?', r.id));
  });

  // ---------- Submittals ----------
  const SUB_TYPES = ['product_data', 'shop_drawing', 'sample', 'certificate', 'warranty', 'other'];
  const DECISIONS = ['approved', 'approved_as_noted', 'revise_resubmit', 'rejected'];
  const subView = (r: any) => ({ id: r.id, projectId: r.project_id, number: r.number, label: `${label('SUB', r.number)} rev ${r.revision}`, revision: r.revision, status: r.status, submittedBy: r.submitted_by, updatedAt: r.updated_at, ...JSON.parse(r.json) });
  const subFor = (c: any) => {
    const r = need(one(c.db, 'SELECT * FROM submittals WHERE id = ?', c.params[0]), 'Submittal');
    const role = requireRole(c.db, c.auth, r.project_id, ['builder', 'sub']);
    if (role === 'sub' && r.submitted_by !== c.auth.accountId) throw new HttpError(404, 'Submittal not found');
    return { r, d: JSON.parse(r.json), role };
  };

  app.post('/projects/:id/submittals', 'any', (c) => {
    requireRole(c.db, c.auth, c.params[0], ['builder', 'sub']);
    requireFields(c.body, ['title', 'type', 'docShas']);
    if (!SUB_TYPES.includes(c.body.type)) throw bad(`type is one of ${SUB_TYPES.join(', ')}`);
    const docs = shas(c, c.body.docShas);
    if (!docs.length) throw bad('Attach the product data or drawing being submitted');
    if (c.body.requiredBy && !isDate(c.body.requiredBy)) throw bad('requiredBy must be YYYY-MM-DD');
    const number = nextNumber(c.db, 'submittals', c.params[0]);
    const d = { title: txt(c.body.title, 200), type: c.body.type, specSection: txt(c.body.specSection, 40), requiredBy: c.body.requiredBy ?? null,
      parties: [c.auth.accountId], history: [{ revision: 0, docs, submittedAt: now(), note: txt(c.body.note, 1000) }], docs };
    const id = newId('sbm');
    run(c.db, 'INSERT INTO submittals (id, project_id, tenant_id, number, revision, json, status, submitted_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      id, c.params[0], builderOf(c.db, c.params[0]), number, 0, JSON.stringify(d), 'submitted', c.auth.accountId, now(), now());
    emit(c.db, c.params[0], 'build.submittal_submitted', { submittalId: id, number, title: d.title, parties: d.parties, by: c.auth.accountId }, c.auth.accountId, 'build');
    return subView(one(c.db, 'SELECT * FROM submittals WHERE id = ?', id));
  });

  app.get('/projects/:id/submittals', 'any', (c) => {
    const role = requireRole(c.db, c.auth, c.params[0], ['builder', 'sub']);
    const list = all(c.db, 'SELECT * FROM submittals WHERE project_id = ? ORDER BY number DESC', c.params[0]);
    return { submittals: (role === 'sub' ? list.filter((r) => r.submitted_by === c.auth.accountId) : list).map(subView) };
  });

  app.post('/submittals/:id/review', 'any', (c) => {
    requireFields(c.body, ['decision']);
    const { r, d, role } = subFor(c);
    if (role !== 'builder' && role !== 'admin') throw forbidden();
    if (r.status !== 'submitted') throw new HttpError(409, `This submittal is ${r.status}`);
    if (!DECISIONS.includes(c.body.decision)) throw bad(`decision is one of ${DECISIONS.join(', ')}`);
    if (c.body.decision !== 'approved' && !c.body.notes) throw bad('Say what to change — notes are required unless it is approved as is');
    d.history.at(-1).review = { decision: c.body.decision, notes: txt(c.body.notes, 2000), by: c.auth.accountId, at: now() };
    run(c.db, 'UPDATE submittals SET json = ?, status = ?, updated_at = ? WHERE id = ?', JSON.stringify(d), c.body.decision, now(), r.id);
    emit(c.db, r.project_id, 'build.submittal_reviewed', { submittalId: r.id, number: r.number, decision: c.body.decision, parties: d.parties, by: c.auth.accountId }, c.auth.accountId, 'build');
    return subView(one(c.db, 'SELECT * FROM submittals WHERE id = ?', r.id));
  });

  app.post('/submittals/:id/resubmit', 'any', (c) => {
    requireFields(c.body, ['docShas']);
    const { r, d } = subFor(c);
    if (r.submitted_by !== c.auth.accountId) throw forbidden();
    if (!['revise_resubmit', 'rejected'].includes(r.status)) throw new HttpError(409, `A ${r.status} submittal is not resubmitted`);
    const docs = shas(c, c.body.docShas);
    if (!docs.length) throw bad('Attach the revised documents');
    const revision = r.revision + 1;
    d.history.push({ revision, docs, submittedAt: now(), note: txt(c.body.note, 1000) });
    d.docs = docs;
    run(c.db, 'UPDATE submittals SET json = ?, status = ?, revision = ?, updated_at = ? WHERE id = ?', JSON.stringify(d), 'submitted', revision, now(), r.id);
    emit(c.db, r.project_id, 'build.submittal_submitted', { submittalId: r.id, number: r.number, revision, title: d.title, parties: d.parties, by: c.auth.accountId }, c.auth.accountId, 'build');
    return subView(one(c.db, 'SELECT * FROM submittals WHERE id = ?', r.id));
  });

  // ---------- Drawings ----------
  const drawView = (r: any) => ({ id: r.id, sheet: r.sheet, revision: r.revision, status: r.status, sha256: r.sha256, issuedBy: r.issued_by, issuedAt: r.issued_at, ...JSON.parse(r.json) });

  app.post('/projects/:id/drawings', 'any', (c) => {
    requireRole(c.db, c.auth, c.params[0], ['builder']);
    requireFields(c.body, ['sheet', 'title', 'sha256']);
    const sheet = String(c.body.sheet).trim().toUpperCase().slice(0, 20);
    if (!/^[A-Z0-9][A-Z0-9.\-]*$/.test(sheet)) throw bad('Sheet number like A-101 or S1.2');
    assertTenantHasBlob(c.db, c.auth.tenantId, String(c.body.sha256));
    const prev = one(c.db, "SELECT * FROM drawings WHERE project_id = ? AND sheet = ? AND status = 'current'", c.params[0], sheet);
    if (prev?.sha256 === String(c.body.sha256)) throw new HttpError(409, 'That file is already the current revision of this sheet');
    const revision = prev ? prev.revision + 1 : 0;
    const d = { title: txt(c.body.title, 120), discipline: txt(c.body.discipline, 30), note: txt(c.body.note, 500) };
    const id = newId('dwg');
    tx(c.db, () => {
      if (prev) run(c.db, "UPDATE drawings SET status = 'superseded' WHERE id = ?", prev.id);
      run(c.db, 'INSERT INTO drawings (id, project_id, tenant_id, sheet, revision, json, sha256, status, issued_by, issued_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
        id, c.params[0], builderOf(c.db, c.params[0]), sheet, revision, JSON.stringify(d), String(c.body.sha256), 'current', c.auth.accountId, now());
    });
    emit(c.db, c.params[0], 'build.drawing_issued', { sheet, revision, title: d.title }, c.auth.accountId, 'build');
    return drawView(one(c.db, 'SELECT * FROM drawings WHERE id = ?', id));
  });

  app.get('/projects/:id/drawings', 'any', (c) => {
    requireRole(c.db, c.auth, c.params[0]);
    const history = c.url.searchParams.get('history') === '1';
    const rows = all(c.db, `SELECT * FROM drawings WHERE project_id = ? ${history ? '' : "AND status = 'current'"} ORDER BY sheet, revision DESC`, c.params[0]);
    return { drawings: rows.map(drawView) };
  });

  // ---------- Supplier side of purchase orders ----------
  app.put('/purchase-orders/:id/supplier', 'any', (c) => {
    requireFields(c.body, ['supplierTenantId']);
    const x = loadPoAny(c.db, c.params[0]);
    requireRole(c.db, c.auth, x.project_id, ['builder']);
    if (!['draft', 'sent'].includes(x.status)) throw new HttpError(409, `The supplier is set before the order is confirmed — this PO is ${x.status}`);
    const t = need(one(c.db, "SELECT id, name FROM tenants WHERE id = ? AND kind = 'supplier'", String(c.body.supplierTenantId)), 'Supplier');
    x.po.supplierTenantId = t.id;
    x.po.vendor = x.po.vendor ?? { name: t.name, listingId: null };
    x.po.events.push({ at: now(), status: x.status, by: c.auth.accountId, note: `Supplier set: ${t.name}` });
    savePo(c.db, x.id, x.status, x.po);
    return { id: x.id, supplierTenantId: t.id, supplier: t.name };
  });

  app.get('/supplier/orders', 'any', (c) => {
    if (c.auth.tenantKind !== 'supplier') throw forbidden();
    const rows = all(c.db, "SELECT id, project_id, status, json FROM purchase_orders WHERE json_extract(json,'$.supplierTenantId') = ? AND status <> 'draft' ORDER BY json_extract(json,'$.line.neededBy'), created_at", c.auth.tenantId);
    return { orders: rows.map(supplierView) };
  });

  app.post('/supplier/orders/:id/confirm', 'any', (c) => {
    requireFields(c.body, ['deliveryOn']);
    const x = supplierOrder(c, c.params[0]);
    if (x.status !== 'sent') throw new HttpError(409, `This order is ${x.status}`);
    if (!isDate(c.body.deliveryOn)) throw bad('deliveryOn must be YYYY-MM-DD');
    const neededBy = x.po.line.neededBy;
    const lateDays = neededBy && c.body.deliveryOn > neededBy ? Math.round((Date.parse(c.body.deliveryOn) - Date.parse(neededBy)) / 864e5) : 0;
    x.po.delivery = { promisedOn: c.body.deliveryOn, confirmedAt: now(), confirmedBy: c.auth.accountId, lateDays, note: txt(c.body.note, 500) };
    x.po.events.push({ at: now(), status: 'acknowledged', by: c.auth.accountId, note: `Supplier confirmed — delivery ${c.body.deliveryOn}${lateDays ? ` (${lateDays} days after needed-by)` : ''}` });
    savePo(c.db, x.id, 'acknowledged', x.po);
    emit(c.db, x.project_id, lateDays ? 'build.delivery_late' : 'build.delivery_confirmed', { poId: x.id, item: x.po.line.name, deliveryOn: c.body.deliveryOn, neededBy, lateDays }, c.auth.accountId, 'build');
    return supplierView({ ...x, status: 'acknowledged' });
  });

  app.post('/supplier/orders/:id/ship', 'any', (c) => {
    const x = supplierOrder(c, c.params[0]);
    if (!['acknowledged', 'partially_received'].includes(x.status)) throw new HttpError(409, 'Confirm the order before shipping it');
    if (c.body.deliveryOn && !isDate(c.body.deliveryOn)) throw bad('deliveryOn must be YYYY-MM-DD');
    x.po.delivery = { ...x.po.delivery, shippedAt: now(), trackingRef: txt(c.body.trackingRef, 80), ...(c.body.deliveryOn ? { promisedOn: c.body.deliveryOn } : {}) };
    x.po.events.push({ at: now(), status: x.status, by: c.auth.accountId, note: 'Supplier shipped' });
    savePo(c.db, x.id, x.status, x.po);
    return supplierView(x);
  });

  app.post('/supplier/orders/:id/delivered', 'any', (c) => {
    const x = supplierOrder(c, c.params[0]);
    if (!['acknowledged', 'partially_received'].includes(x.status)) throw new HttpError(409, 'Confirm the order before marking it delivered');
    const photo = c.body.photoSha256 ? String(c.body.photoSha256) : null;
    if (photo) assertTenantHasBlob(c.db, c.auth.tenantId, photo);
    x.po.delivery = { ...x.po.delivery, deliveredAt: now(), deliveredBy: c.auth.accountId, photoSha256: photo, note: txt(c.body.note, 500) };
    x.po.events.push({ at: now(), status: x.status, by: c.auth.accountId, note: 'Supplier marked delivered — the builder receives the quantity' });
    savePo(c.db, x.id, x.status, x.po);
    emit(c.db, x.project_id, 'build.delivery_made', { poId: x.id, item: x.po.line.name }, c.auth.accountId, 'build');
    return supplierView(x);
  });

  // ---------- Build board agent (AGENT TOOLS — BUILD, Dec 4, 2026) ----------
  // The signed-in Build chat runs over the SAME records the /build board
  // itself aggregates (work orders 51, purchase orders 26, bills 27, Brain
  // stall findings): job search, the four-lane activity counts and the
  // stall alerts are read live by buildBoardRead — one read, no copy. A
  // schedule shift is propose -> confirm only: the command stores a
  // PENDING proposal and moves nothing; only the confirm route calls
  // module 11's shiftSchedule.
  app.post('/build/agent/command', 'any', (c) => {
    if (!c.auth.isAdmin && !(BUILDER_ROLES as string[]).includes(c.auth.role)) throw forbidden();
    const text = String(c.body?.text ?? c.body?.question ?? '').slice(0, 500);
    if (!text.trim()) throw bad('Say what you need on the board');
    const read = buildBoardRead(c.db, c.auth);
    const shift = parseBuildShift(text);
    if (shift) {
      const job = resolveBoardJob(read, c.body?.projectId ? String(c.body.projectId) : null, text);
      if (!job) return { reply: read.jobs.length > 1 ? `Which job should move? Your board has ${read.jobs.length} jobs — name the job (or open it on the board) and I will propose the shift for that one. Nothing has moved.` : 'There is no job on your board to shift yet — a schedule shift needs a job with a schedule. Nothing has moved.', board: read, needsConfirmation: false };
      const id = newId('prop');
      run(c.db, 'INSERT INTO agent_proposals (id, tenant_id, account_id, project_id, json, status, created_at) VALUES (?,?,?,?,?,?,?)', id, c.auth.tenantId, c.auth.accountId, job.id, JSON.stringify({ kind: 'build_schedule_shift', projectId: job.id, workdays: shift.workdays, reason: shift.reason }), 'pending', now());
      return { reply: `Proposed only — nothing has moved: shift ${job.label}'s schedule by ${shift.workdays} workdays (${shift.reason}). Confirm and module 11 moves the schedule on the record; every hub sees the new dates.`, proposalId: id, needsConfirmation: true, sent: false, board: read };
    }
    const q = extractJobSearch(text);
    return { reply: buildBoardAnswer(read, q), board: read, needsConfirmation: false };
  });

  app.post('/build/agent/proposals/:id/confirm', 'any', (c) => {
    if (!c.auth.isAdmin && !(BUILDER_ROLES as string[]).includes(c.auth.role)) throw forbidden();
    const row = need(one(c.db, 'SELECT * FROM agent_proposals WHERE id = ?', c.params[0]), 'Proposal');
    if (row.tenant_id !== c.auth.tenantId || row.account_id !== c.auth.accountId) throw new HttpError(404, 'Proposal not found');
    const d = JSON.parse(row.json);
    if (d.kind !== 'build_schedule_shift') throw bad('That proposal is not a Build schedule shift');
    if (row.status !== 'pending') throw new HttpError(409, 'That proposal is already settled — no double shift');
    const r = shiftSchedule(c, d.projectId, d.workdays, String(d.reason ?? 'Build agent command'));
    run(c.db, "UPDATE agent_proposals SET status = 'confirmed' WHERE id = ?", row.id);
    return { confirmed: true, projectId: d.projectId, task: r.taskName, shiftedWorkdays: r.shiftedWorkdays, finishBefore: r.finishBefore, finishAfter: r.finishAfter, next: `Schedule moved: "${r.task}" shifted ${r.shiftedWorkdays} workdays — finish ${r.finishBefore} → ${r.finishAfter}.` };
  });

  // ---------- One read for the Build desk: what is waiting on whom ----------
  app.get('/projects/:id/build-desk', 'any', (c) => {
    const role = requireRole(c.db, c.auth, c.params[0], ['builder']);
    const pid = c.params[0];
    const n = (sql: string, ...a: unknown[]) => Number(one(c.db, sql, ...a).n);
    return { projectId: pid, role,
      bidsOpen: n("SELECT COUNT(*) AS n FROM bid_packages WHERE project_id = ? AND status = 'open'", pid),
      bidsToReview: n("SELECT COUNT(*) AS n FROM bids b JOIN bid_packages p ON p.id = b.package_id WHERE b.project_id = ? AND b.status = 'submitted' AND p.status = 'open'", pid),
      rfisOpen: n("SELECT COUNT(*) AS n FROM rfis WHERE project_id = ? AND status = 'open'", pid),
      rfisOverdue: n("SELECT COUNT(*) AS n FROM rfis WHERE project_id = ? AND status = 'open' AND due_on < ?", pid, today()),
      submittalsToReview: n("SELECT COUNT(*) AS n FROM submittals WHERE project_id = ? AND status = 'submitted'", pid),
      drawingsCurrent: n("SELECT COUNT(*) AS n FROM drawings WHERE project_id = ? AND status = 'current'", pid),
      lastDailyLog: one(c.db, "SELECT log_date FROM daily_logs WHERE project_id = ? AND status = 'submitted' ORDER BY log_date DESC LIMIT 1", pid)?.log_date ?? null,
      deliveriesLate: n("SELECT COUNT(*) AS n FROM purchase_orders WHERE project_id = ? AND json_extract(json,'$.delivery.lateDays') > 0 AND status IN ('acknowledged','partially_received')", pid),
      purchaseOrdersOpen: n("SELECT COUNT(*) AS n FROM purchase_orders WHERE project_id = ? AND status IN ('sent','acknowledged','partially_received')", pid) };
  });
}

// ==================== Build board read (AGENT TOOLS — BUILD) ====================
// The server-side twin of the /build board's own aggregation: the board in
// 28-site counts work orders, purchase orders and bills into four lanes
// (Received -> To Do -> Pending Approval -> Complete) and reads the stall
// watch off the Brain's open findings (job_stalled / job_escalated /
// job_critical at Miguel's 15/30/45-day ladder). This read counts the SAME
// tables with the SAME lane rules, so the chat's numbers reconcile with
// the board's by construction. Counts are always the length of the list
// they name — nothing is estimated, and a job the caller cannot see is
// never counted.

export interface BuildBoardJob {
  id: string; label: string; status: string; parcelId: string | null;
  counts: { received: number; todo: number; pending: number; complete: number; late: number; cancelled: number };
  stalls: Array<{ kind: string; quietDays: number | null }>;
}

const LANE_OF: Record<string, string> = {
  wo_issued: 'received', wo_accepted: 'todo', wo_scheduled: 'todo', wo_completed: 'complete', wo_cancelled: 'complete',
  po_draft: 'received', po_sent: 'received', po_acknowledged: 'todo', po_partially_received: 'todo', po_received: 'complete', po_cancelled: 'complete',
  bill_open: 'pending', bill_approved: 'todo', bill_paid: 'complete',
};

export function buildBoardRead(db: any, auth: any): { jobs: BuildBoardJob[]; totals: BuildBoardJob['counts'] & { jobs: number }; stalls: { stalled: number; escalated: number; critical: number } } {
  const t = today();
  const rows = auth.isAdmin
    ? all(db, 'SELECT id, status, json FROM projects ORDER BY updated_at DESC LIMIT 200')
    : all(db, 'SELECT id, status, json FROM projects WHERE tenant_id = ? ORDER BY updated_at DESC LIMIT 200', auth.tenantId);
  const findings = all(db, "SELECT kind, subject, detail_json FROM agent_findings WHERE status = 'open' AND kind IN ('job_stalled','job_escalated','job_critical')");
  const stallsByJob = new Map<string, Array<{ kind: string; quietDays: number | null }>>();
  for (const f of findings) {
    let quiet: number | null = null;
    try { const d = JSON.parse(f.detail_json); if (Number.isFinite(d?.quietDays)) quiet = d.quietDays; } catch { /* detail stays null */ }
    const list = stallsByJob.get(f.subject) ?? []; list.push({ kind: f.kind, quietDays: quiet }); stallsByJob.set(f.subject, list);
  }
  const jobs: BuildBoardJob[] = rows.map((r: any) => {
    const p = JSON.parse(r.json);
    const counts = { received: 0, todo: 0, pending: 0, complete: 0, late: 0, cancelled: 0 };
    const bump = (lane: string | undefined, due: string | null, cancelled = false) => {
      if (!lane) return;
      (counts as any)[lane]++;
      if (cancelled) counts.cancelled++;
      if (lane === 'todo' && due && due < t) counts.late++;
    };
    for (const w of all(db, 'SELECT status, json FROM work_orders WHERE project_id = ?', r.id)) {
      const d = JSON.parse(w.json); bump(LANE_OF[`wo_${w.status}`], d.dueDate ?? d.scheduledFor ?? null, w.status === 'cancelled');
    }
    for (const po of all(db, 'SELECT status, json FROM purchase_orders WHERE project_id = ?', r.id)) {
      const d = JSON.parse(po.json); bump(LANE_OF[`po_${po.status}`], d.line?.neededBy ?? d.neededBy ?? null, po.status === 'cancelled');
    }
    for (const b of all(db, 'SELECT status, json FROM bills WHERE project_id = ?', r.id)) {
      const d = JSON.parse(b.json); bump(LANE_OF[`bill_${b.status}`], d.dueDate ?? null, false);
    }
    return { id: r.id, label: p.intake?.contact?.name || `Job ${String(r.id).slice(-6)}`, status: r.status, parcelId: p.parcelId ?? null, counts, stalls: stallsByJob.get(r.id) ?? [] };
  });
  const totals = { received: 0, todo: 0, pending: 0, complete: 0, late: 0, cancelled: 0, jobs: jobs.length };
  const stalls = { stalled: 0, escalated: 0, critical: 0 };
  for (const j of jobs) {
    for (const k of ['received', 'todo', 'pending', 'complete', 'late', 'cancelled'] as const) totals[k] += j.counts[k];
    for (const s of j.stalls) { if (s.kind === 'job_stalled') stalls.stalled++; else if (s.kind === 'job_escalated') stalls.escalated++; else if (s.kind === 'job_critical') stalls.critical++; }
  }
  return { jobs, totals, stalls };
}

const laneLine = (c: BuildBoardJob['counts']) => `${c.received} received, ${c.todo} to do, ${c.pending} pending approval, ${c.complete} complete${c.late ? `, ${c.late} late` : ''}${c.cancelled ? `, ${c.cancelled} cancelled` : ''}`;

export function buildBoardAnswer(read: ReturnType<typeof buildBoardRead>, search?: string | null): string {
  const t = read.totals;
  const parts = [`Build board — ${t.jobs} job${t.jobs === 1 ? '' : 's'} on your record. Current activity across all jobs: ${laneLine(t)}.`];
  const stalledJobs = read.jobs.filter((j) => j.stalls.length);
  if (stalledJobs.length) {
    parts.push(`Stall watch (15/30/45 days): ${read.stalls.stalled} stalled, ${read.stalls.escalated} escalated, ${read.stalls.critical} critical. Stalled jobs: ${stalledJobs.map((j) => `${j.label} (${j.stalls.map((s) => `${s.kind.replace('job_', '')}${s.quietDays != null ? `, quiet ${s.quietDays} days` : ''}`).join('; ')})`).join(' · ')}.`);
  } else parts.push('Stall watch (15/30/45 days): no jobs are stalled — no open stall findings on your record.');
  if (search) {
    const q = search.toLowerCase();
    const hits = read.jobs.filter((j) => `${j.label} ${j.id} ${j.parcelId ?? ''} ${j.status}`.toLowerCase().includes(q));
    parts.push(hits.length ? `Jobs matching "${search}": ${hits.map((j) => `${j.label} — ${j.status}${j.parcelId ? `, parcel ${j.parcelId}` : ''}: ${laneLine(j.counts)}`).join(' · ')}.` : `No job on your board matches "${search}" — I searched the jobs on your record and found none, so here is the whole board instead.`);
  }
  parts.push('Ask me to shift a schedule ("shift the schedule by 5 workdays — rain") and I will propose it first; nothing moves until you confirm.');
  return parts.join(' ');
}

export function extractJobSearch(text: string): string | null {
  const m = String(text).match(/\b(?:search|find|look up|show me|open)\s+(?:for\s+|the\s+job\s+|job\s+)?(.{2,60})$/i);
  if (!m) return null;
  const q = m[1].replace(/[?.\s]+$/, '').trim();
  if (!q || /^(jobs|the board|stall|activity|counts)/i.test(q)) return null;
  return q;
}

export function parseBuildShift(text: string): { workdays: number; reason: string } | null {
  const t = String(text).toLowerCase();
  const num: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5 };
  let m = t.match(/\b(?:shift|move|push|delay)\b[^.]*?\b(\d+|a|an|one|two|three|four|five)\s+(workdays?|days?|weeks?)\b/);
  let numWord: string | undefined, unit: string | undefined;
  if (m) { numWord = m[1]; unit = m[2]; }
  else { const m2 = t.match(/\b(behind|ahead)\b[^.]*?\b(\d+|a|an|one|two|three|four|five)\s+(workdays?|days?|weeks?)\b/); if (m2) { numWord = m2[2]; unit = m2[3]; } }
  if (!numWord || !unit) return null;
  const n = Number(numWord) || num[numWord] || 1;
  const days = /week/.test(unit) ? n * 5 : n;
  const backwards = /\bbehind\b|\bdelay/.test(t) || !/\bahead\b|\bearlier\b/.test(t);
  return { workdays: backwards ? days : -days, reason: String(text).slice(0, 200) };
}

export function resolveBoardJob(read: ReturnType<typeof buildBoardRead>, projectId: string | null, text: string): BuildBoardJob | null {
  if (projectId) return read.jobs.find((j) => j.id === projectId) ?? null;
  const t = String(text).toLowerCase();
  const named = read.jobs.filter((j) => t.includes(j.label.toLowerCase()) || (j.parcelId && t.includes(String(j.parcelId).toLowerCase())));
  if (named.length === 1) return named[0];
  return read.jobs.length === 1 ? read.jobs[0] : null;
}
