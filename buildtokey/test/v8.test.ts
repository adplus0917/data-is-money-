// v8 (merged onto live main @ 723f766, v8 merge Dec 2 2026) — the back end that ties it together: people sign-in (module 08's, unified), invite-only subs, per-project roles,
// the event log (taps on the existing hubs), the five portals, the lender's back door (Truly-style
// draw conditions + funding clock), work orders, the Smart Path walk (recognition on hold), warranty
// on the build's workflow, intake + Welcome Hub, and the admin desk that sees everything.
//
// Fixtures: where a step needs state that takes a whole pipeline to reach (a closed loan, a locked
// GPS proof after an issued permit), the test inserts the row directly. The pipelines themselves
// are covered by v3–v5; here we test what v8 adds on top of them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { seedDemo } from '../src/demo.ts';
import { businessDaysBetween } from '../src/modules/48-lender-door.ts';
import { appendEvent, createLot } from '../src/spine/store.ts';

const ADMIN = 'test-admin-key-0123456789';
const V = '2026-11-29';

async function boot() {
  const dir = mkdtempSync(join(tmpdir(), 'btk-v8-'));
  const a = createApp({ dbPath: join(dir, 'buildtokey.db'), blobDir: join(dir, 'blobs'), adminKey: ADMIN });
  await new Promise<void>((r) => a.server.listen(0, r));
  const base = `http://127.0.0.1:${(a.server.address() as AddressInfo).port}/api/v1`;
  const call = async (key: string | null, method: string, path: string, body?: unknown) => {
    const headers: Record<string, string> = {};
    if (key) headers.authorization = `Bearer ${key}`;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text(); let json: any = text; try { json = JSON.parse(text); } catch { /* raw */ }
    return { status: res.status, json };
  };
  const ok = (r: { status: number; json: any }, msg = '') => { assert.ok(r.status < 300, `${msg} ${r.status} ${JSON.stringify(r.json)}`); return r.json; };
  const { ownerKey: O } = seedDemo(a.db);
  ok(await call(O, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));
  ok(await call(ADMIN, 'PUT', '/admin/tenants/coastal-pointe/tier', { tier: 'full' }));
  const p = ok(await call(O, 'POST', '/projects', { budgetCents: 100_000_000, area: 'south-tampa', contact: { name: 'Buyer', email: 'b@x.com', phone: '1' } }));
  const pid = p.project.id;
  ok(await call(O, 'POST', `/projects/${pid}/select`, { parcelId: 'p-a' }));
  const homeId = 'home_v8';
  a.db.prepare('INSERT INTO home_records (id, tenant_id, parcel_id, project_id, created_at) VALUES (?,?,?,?,?)').run(homeId, 'coastal-pointe', 'p-a', pid, new Date().toISOString());
  let n = 0;
  const lockProof = () => { const sha = `sha_v8_${++n}`.padEnd(64, '0'); a.db.prepare("INSERT INTO proofs (id, tenant_id, project_id, sha256, status, json, created_at) VALUES (?,?,?,?, 'locked', ?, ?)").run(`prf_v8_${n}`, 'coastal-pointe', pid, sha, JSON.stringify({ kind: '360_capture' }), new Date().toISOString()); return sha; };
  const invite = async (email: string, role: string, extra: any = {}) => {
    const inv = ok(await call(O, 'POST', `/projects/${pid}/invites`, { email, role, ...extra }));
    const acc = ok(await call(null, 'POST', `/invites/${inv.token}/accept`, { name: email.split('@')[0], password: 'correct horse battery', acceptTerms: true }));
    return { token: acc.token as string, accountId: acc.accountId as string, inviteToken: inv.token as string };
  };
  const close = async () => { a.server.closeAllConnections(); await new Promise<void>((r) => a.server.close(() => r())); };
  return { a, call, ok, O, pid, homeId, lockProof, invite, close };
}

test('v8: people, portals, lender back door, events, work orders, walk, warranty, intake, admin', async (t) => {
  const prev = process.env.SMARTLEND_CHANNEL_ENABLED;
  process.env.SMARTLEND_CHANNEL_ENABLED = '1';
  const s = await boot();
  const { a, call, ok, O, pid, homeId } = s;
  try {
    let SUB = '', SUB_ID = '', HOME = '', HOME_ID = '', SUB2 = '', SUB2_ID = '';

    await t.test('subs join by builder invite only; terms accepted at join; sessions sign people in and out', async () => {
      const inv = ok(await call(O, 'POST', `/projects/${pid}/invites`, { email: 'framer@trades.demo', role: 'sub', company: 'Bay Framing' }));
      const info = ok(await call(null, 'GET', `/invites/${inv.token}`));
      assert.equal(info.role, 'sub'); assert.equal(info.company, 'Bay Framing');
      assert.equal((await call(null, 'POST', `/invites/${inv.token}/accept`, { password: 'correct horse battery' })).status, 400, 'terms must be accepted');
      const acc = ok(await call(null, 'POST', `/invites/${inv.token}/accept`, { name: 'Framer', password: 'correct horse battery', acceptTerms: true }));
      SUB = acc.token; SUB_ID = acc.accountId;
      assert.equal((await call(null, 'POST', `/invites/${inv.token}/accept`, { password: 'x', acceptTerms: true })).status, 409, 'an invite is used once');
      const mine = ok(await call(SUB, 'GET', '/me/projects'));
      assert.deepEqual(mine.map((x: any) => [x.projectId, x.role]), [[pid, 'sub']]);
      assert.equal((await call(SUB, 'POST', `/projects/${pid}/invites`, { email: 'x@y.demo', role: 'sub' })).status, 403, 'a sub cannot invite');
      assert.equal((await call(null, 'POST', '/auth/login', { email: 'framer@trades.demo', password: 'wrong password!' })).status, 401);
      const login = ok(await call(null, 'POST', '/auth/login', { email: 'framer@trades.demo', password: 'correct horse battery' }));
      // One sign-in: module 08's — the session comes back as `sessionToken`.
      ok(await call(login.sessionToken, 'POST', '/auth/logout', {}));
      assert.equal((await call(login.sessionToken, 'GET', '/me/projects')).status, 401, 'signed out');
      assert.equal((await call(O, 'POST', `/projects/${pid}/invites`, { email: 'nobody@bank.demo', role: 'lender' })).status, 400, 'lenders come through the lender ladder');
      const h = await s.invite('owner@family.demo', 'homeowner'); HOME = h.token; HOME_ID = h.accountId;
      assert.equal(a.db.prepare('SELECT owner_account_id FROM home_records WHERE id = ?').get(homeId)!.owner_account_id, HOME_ID, 'homeowner invite sets the Home Record owner');
      const s2 = await s.invite('plumber@trades.demo', 'sub', { company: 'Gulf Plumbing' }); SUB2 = s2.token; SUB2_ID = s2.accountId;
    });

    let LK = '', loanId = '';
    await t.test('lender back door: every line item for the lender, totals only for the homeowner, nothing for the sub', async () => {
      const lender = ok(await call(ADMIN, 'POST', '/admin/tenants', { name: 'Truly-style Capital', kind: 'lender', ownerEmail: 'draws@lender.demo' }));
      LK = lender.owner.apiKey; const LT = lender.tenantId;
      ok(await call(LK, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));
      const ts = new Date().toISOString();
      a.db.prepare("INSERT INTO lend_lenders (tenant_id, json, status, created_at) VALUES (?, '{}', 'ACTIVE', ?)").run(LT, ts);
      a.db.prepare("INSERT INTO lend_applications (id, lender_tenant_id, product_id, project_id, builder_tenant_id, json, state, created_at) VALUES ('app_v8', ?, 'prod_x', ?, 'coastal-pointe', '{}', 'RECEIVED', ?)").run(LT, pid, ts);
      a.db.prepare("UPDATE lend_applications SET state = 'APPROVED' WHERE id = 'app_v8'").run();
      loanId = 'loan_v8';
      const d = { budget: { FRAME: 10_000_000, ELEC: 5_000_000, ARCH: 2_000_000 }, lineInfo: { FRAME: { description: 'Framing', taskKey: 'framing' }, ELEC: { description: 'Electrical rough-in', taskKey: 'electrical' }, ARCH: { description: 'Architecture', taskKey: null } },
        holdbackCents: 17_000_000, holdbackCapPct: 90, drawnByLine: { FRAME: 0, ELEC: 0, ARCH: 0 }, verifiedPct: { FRAME: 50, ELEC: 0, ARCH: 0 }, prepaidByLine: { ARCH: 2_000_000 },
        commitmentCents: 15_000_000, annualRateBps: 1200, maturityDate: '2027-12-31', payments: [], extensions: [], payoffRequests: [], lastFundedAt: null, closedAt: ts, inspectionMode: 'virtual', drawFeeCents: null, quickDraw: false, lenderName: 'Truly-style Capital' };
      a.db.prepare("INSERT INTO lend_loans (id, application_id, lender_tenant_id, builder_tenant_id, project_id, json, state, created_at) VALUES (?, 'app_v8', ?, 'coastal-pointe', ?, ?, 'ACTIVE', ?)").run(loanId, LT, pid, JSON.stringify(d), ts);
      const lv = ok(await call(LK, 'GET', `/portal/projects/${pid}`));
      assert.equal(lv.myRole, 'lender');
      const arch = lv.loans[0].lines.find((l: any) => l.lineId === 'ARCH');
      assert.equal(arch.prepaidCents, 2_000_000); assert.equal(arch.remainingCents, 0, 'prepaid architecture is never drawn again');
      assert.equal(ok(await call(LK, 'GET', `/lender/loans/${loanId}/lines`)).lines.length, 3);
      const hv = ok(await call(HOME, 'GET', `/portal/projects/${pid}/budget`));
      assert.equal(hv.view, 'totals'); assert.ok(!JSON.stringify(hv).includes('FRAME'), 'homeowner never sees line items');
      assert.ok(!('loans' in ok(await call(HOME, 'GET', `/portal/projects/${pid}`))));
      assert.equal((await call(SUB, 'GET', `/portal/projects/${pid}/budget`)).status, 403);
      const sv = ok(await call(SUB, 'GET', `/portal/projects/${pid}`));
      assert.deepEqual(Object.keys(sv).sort(), ['journey', 'lot', 'myRole', 'projectId', 'workOrders'].sort(), 'the sub sees its work orders and nothing else');
      const ev = ok(await call(LK, 'GET', `/portal/projects/${pid}/events`));
      assert.ok(ev.some((e: any) => e.type === 'loan.approved'), 'the tap on lend_applications wrote loan.approved');
    });

    await t.test('lender conditions: payment current before a draw; signed documents before funding; clock vs stated days; wire → everyone told', async () => {
      ok(await call(LK, 'PUT', '/lender/draw-conditions', { paymentCurrentRequired: true, signedDocsRequired: true, fundingBusinessDays: 5 }));
      const blocked = await call(O, 'POST', `/lend/loans/${loanId}/draws`, { lines: [{ lineId: 'FRAME', pctComplete: 40 }] });
      assert.equal(blocked.status, 409); assert.match(blocked.json.error, /payment_not_current/);
      ok(await call(LK, 'POST', `/lender/loans/${loanId}/payment-status`, { current: true }));
      const dr = ok(await call(O, 'POST', `/lend/loans/${loanId}/draws`, { lines: [{ lineId: 'FRAME', pctComplete: 40 }] }));
      assert.ok(ok(await call(LK, 'GET', '/me/inbox')).items.some((i: any) => i.title === 'Draw requested'), 'the lender hears about the draw without an email');
      a.db.prepare("UPDATE lend_draws SET state = 'APPROVED' WHERE id = ?").run(dr.id);
      const nofund = await call(LK, 'POST', `/lend/draws/${dr.id}/fund`, { releaseRef: 'WIRE-1' });
      assert.equal(nofund.status, 409); assert.match(nofund.json.error, /signed_documents_missing/);
      const sd = ok(await call(LK, 'POST', `/lender/draws/${dr.id}/signed-docs`, {}));
      assert.equal(sd.clock.started, true); assert.equal(sd.clock.statedBusinessDays, 5);
      ok(await call(LK, 'POST', `/lend/draws/${dr.id}/fund`, { releaseRef: 'WIRE-1' }));
      assert.ok(ok(await call(HOME, 'GET', '/me/inbox')).items.some((i: any) => i.title.startsWith('Draw funded')), 'the homeowner sees the money land');
      assert.ok(ok(await call(O, 'GET', '/me/inbox')).items.some((i: any) => i.title.startsWith('Draw funded')));
      const desk = ok(await call(LK, 'GET', '/lender/desk'));
      assert.equal(desk.loans[0].waiting.length, 0); assert.equal(desk.conditions.fundingBusinessDays, 5);
      assert.equal(businessDaysBetween('2026-12-04T15:00:00Z', '2026-12-11T09:00:00Z'), 5, 'Fri → next Fri = 5 business days');
    });

    await t.test('work orders: trades only from the project; done = photos locked to the lot', async () => {
      const stranger = ok(await call(ADMIN, 'POST', '/admin/tenants', { name: 'Random Sub', kind: 'sub', ownerEmail: 'rand@sub.demo' }));
      assert.equal((await call(O, 'POST', `/projects/${pid}/work-orders`, { subAccountId: stranger.owner.id, title: 'Frame walls' })).status, 409, 'not invited → no work order');
      const wo = ok(await call(O, 'POST', `/projects/${pid}/work-orders`, { subAccountId: SUB_ID, title: 'Frame walls', taskKey: 'framing', dueDate: '2026-12-20' }));
      assert.ok(ok(await call(SUB, 'GET', '/me/inbox')).items.some((i: any) => i.title === 'New work order'));
      assert.equal(ok(await call(SUB, 'GET', '/me/work-orders')).length, 1);
      assert.equal((await call(SUB2, 'POST', `/work-orders/${wo.id}/accept`, {})).status, 404, 'another trade cannot touch it');
      ok(await call(SUB, 'POST', `/work-orders/${wo.id}/accept`, {}));
      assert.equal((await call(SUB, 'POST', `/work-orders/${wo.id}/complete`, { proofSha256s: ['f'.repeat(64)] })).status, 409, 'an unlocked photo is not proof');
      ok(await call(SUB, 'POST', `/work-orders/${wo.id}/complete`, { proofSha256s: [s.lockProof()] }));
      ok(await call(SUB, 'POST', `/work-orders/${wo.id}/invoice`, { amountCents: 450_000, number: 'BF-101' }));
      const fp = await call(SUB, 'POST', `/projects/${pid}/field-photos`, undefined);
      assert.equal(fp.status, 400, 'field photos go through the same proof lock (raw photo body)');
    });

    await t.test('Smart Path walk: frames must be locked to the lot; missing → draft punch → builder confirms → trade fixes; recognition on hold', async () => {
      assert.equal((await call(O, 'POST', `/projects/${pid}/walks`, { frameSha256s: ['e'.repeat(64)] })).status, 409);
      const f1 = s.lockProof(), f2 = s.lockProof();
      const w = ok(await call(O, 'POST', `/projects/${pid}/walks`, { frameSha256s: [f1, f2] }));
      assert.equal((await call(O, 'POST', `/walks/${w.walkId}/recognize`, {})).status, 403, 'automated recognition waits for the FTO review');
      const r = ok(await call(O, 'POST', `/walks/${w.walkId}/findings`, { findings: [
        { room: 'Kitchen', element: 'Stud wall A', taskKey: 'framing', status: 'verified', frameSha256: f1 },
        { room: 'Kitchen', element: 'Stud wall B', taskKey: 'framing', status: 'verified', frameSha256: f1 },
        { room: 'Bedroom 2', element: 'Outlet box run', taskKey: 'electrical', status: 'missing', frameSha256: f2 },
      ] }));
      assert.equal(r.draftPunchItems, 1);
      assert.equal(ok(await call(LK, 'GET', `/projects/${pid}/punch-items`)).length, 0, 'drafts stay with the builder');
      const prog = ok(await call(LK, 'GET', `/projects/${pid}/walk-progress`));
      assert.equal(prog.byTask.framing.pct, 100); assert.equal(prog.byTask.electrical.pct, 0);
      const lines = ok(await call(LK, 'GET', `/lender/loans/${loanId}/lines`)).lines;
      assert.equal(lines.find((l: any) => l.lineId === 'FRAME').walkPct, 100, 'walk % sits next to the inspector % for the lender');
      const punch = ok(await call(O, 'GET', `/projects/${pid}/punch-items`))[0];
      assert.equal((await call(O, 'POST', `/punch-items/${punch.id}/assign`, { subAccountId: SUB2_ID })).status, 409, 'confirm first');
      ok(await call(O, 'POST', `/punch-items/${punch.id}/confirm`, {}));
      const asg = ok(await call(O, 'POST', `/punch-items/${punch.id}/assign`, { subAccountId: SUB2_ID }));
      ok(await call(SUB2, 'POST', `/work-orders/${asg.workOrderId}/accept`, {}));
      ok(await call(SUB2, 'POST', `/work-orders/${asg.workOrderId}/complete`, { proofSha256s: [s.lockProof()] }));
      assert.equal(ok(await call(O, 'GET', `/projects/${pid}/punch-items`))[0].status, 'fixed');
      assert.throws(() => a.db.prepare('DELETE FROM walk_elements').run(), /append-only/);
    });

    await t.test('warranty on live module 41 talks through the event log; visits book on the dispatch and a cancelled slot backfills', async () => {
      const tk1 = ok(await call(HOME, 'POST', `/homes/${homeId}/warranty-tickets`, { category: 'hvac', description: 'AC not cooling upstairs' }));
      const tk2 = ok(await call(HOME, 'POST', `/homes/${homeId}/warranty-tickets`, { category: 'hvac', description: 'Thermostat blank' }));
      assert.ok(ok(await call(O, 'GET', '/me/inbox')).items.some((i: any) => i.title === 'Warranty request filed'), 'tap on warranty_tickets told the builder');
      const hv = ok(await call(ADMIN, 'POST', '/admin/tenants', { name: 'Cool Air Pros', kind: 'vendor', ownerEmail: 'hvac@x.demo' }));
      ok(await call(hv.owner.apiKey, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));
      ok(await call(hv.owner.apiKey, 'PUT', '/vendor/profile', { services: ['maintenance_hvac'], areas: [], licenses: [] }));
      for (const tk of [tk1, tk2]) {
        ok(await call(O, 'POST', `/warranty-tickets/${tk.id}/coverage-check`, {}));
        ok(await call(O, 'POST', `/warranty-tickets/${tk.id}/decision`, { decision: 'approved', note: 'Goodwill' }));
        ok(await call(O, 'POST', `/warranty-tickets/${tk.id}/dispatch`, { vendorTenantId: hv.tenantId }));
      }
      assert.ok(ok(await call(HOME, 'GET', '/me/inbox')).items.some((i: any) => i.title === 'Warranty request sent to a trade'));
      assert.equal((await call(SUB, 'POST', `/warranty-tickets/${tk1.id}/visit`, { date: '2027-01-05' })).status, 403, 'only the dispatched trade, the builder or the homeowner books');
      ok(await call(hv.owner.apiKey, 'POST', `/warranty-tickets/${tk1.id}/visit`, { date: '2027-01-05' }));
      assert.ok(ok(await call(HOME, 'GET', '/me/inbox')).items.some((i: any) => i.title === 'Warranty visit scheduled'));
      const cx = ok(await call(hv.owner.apiKey, 'POST', `/warranty-tickets/${tk1.id}/visit/cancel`, { reason: 'Truck down' }));
      assert.equal(cx.slotOfferedTo, tk2.id, 'the freed slot goes to the same trade’s next dispatched claim');
      ok(await call(HOME, 'POST', `/warranty-tickets/${tk2.id}/verify-completion`, { note: 'Working' }));
      ok(await call(O, 'POST', `/warranty-tickets/${tk2.id}/close`, { resolution: 'Thermostat replaced; homeowner verified' }));
      const types = ok(await call(HOME, 'GET', `/portal/projects/${pid}/events`)).map((e: any) => e.type);
      for (const ty of ['warranty.claim_filed', 'warranty.coverage_checked', 'warranty.approved', 'warranty.dispatched', 'warranty.visit_scheduled', 'warranty.slot_backfilled', 'warranty.completed', 'warranty.closed']) assert.ok(types.includes(ty), ty);
    });

    await t.test('the Spine talks too: its lot events land in the one project log with the roadmap names', async () => {
      const lot = createLot(a.db, { tenantId: 'coastal-pointe', projectId: pid });
      appendEvent(a.db, { type: 'stall_flagged', lotId: lot.id, daysSinceVerified: 16, state: 'stalled' } as any, 'brain');
      appendEvent(a.db, { type: 'anchor_frozen', lotId: lot.id, frozenAt: new Date().toISOString(), approvedLoanCents: 15_000_000 } as any, 'system');
      const lt = ok(await call(LK, 'GET', `/portal/projects/${pid}/events`)).map((e: any) => e.type);
      assert.ok(lt.includes('stall.flagged') && lt.includes('budget.frozen'));
      assert.ok(ok(await call(LK, 'GET', '/me/inbox')).items.some((i: any) => i.title === 'Job flagged as stalled'), 'the lender hears about a stalled job');
      assert.ok(!ok(await call(SUB, 'GET', `/portal/projects/${pid}/events`)).some((e: any) => e.type === 'stall.flagged'), 'subs see only their own work');
    });

    await t.test('intake carries what a visitor typed into the Welcome Hub', async () => {
      const it = ok(await call(null, 'POST', '/intake', { kind: 'land', data: { address: '4422 W Euclid Ave, Tampa' } }));
      assert.equal((await call(HOME, 'POST', `/intake/${it.intakeId}/claim`, { claimToken: 'clm_wrong' })).status, 404);
      ok(await call(HOME, 'POST', `/intake/${it.intakeId}/claim`, { claimToken: it.claimToken }));
      const w = ok(await call(HOME, 'GET', '/welcome'));
      assert.equal(w.intake[0].data.address, '4422 W Euclid Ave, Tampa');
      assert.equal(w.projects[0].role, 'homeowner'); assert.ok(w.projects[0].nextStep);
    });

    await t.test('admin sees everything; nobody else can; the event log cannot be rewritten', async () => {
      const o = ok(await call(ADMIN, 'GET', '/admin/overview'));
      assert.ok(o.members.sub >= 2); assert.equal(o.lenderChannel, 'on'); assert.match(o.walkRecognition, /hold/);
      assert.ok(ok(await call(ADMIN, 'GET', '/admin/events?type=draw.*')).some((e: any) => e.type === 'draw.funded'));
      const pr = ok(await call(ADMIN, 'GET', '/admin/projects')).find((x: any) => x.projectId === pid);
      assert.ok(pr.members.length >= 3); assert.deepEqual(pr.lenders, ['Truly-style Capital']);
      assert.equal((await call(O, 'GET', '/admin/overview')).status, 403);
      assert.equal((await call(LK, 'GET', '/admin/events')).status, 403);
      assert.throws(() => a.db.prepare("UPDATE project_events SET type = 'x'").run(), /append-only/);
      assert.throws(() => a.db.prepare('DELETE FROM project_events').run(), /append-only/);
      ok(await call(ADMIN, 'POST', `/admin/projects/${pid}/members`, { accountId: s.a.db.prepare("SELECT id FROM accounts WHERE email = 'rand@sub.demo'").get()!.id, role: 'viewer', reason: 'Support check' }));
    });
  } finally {
    await s.close();
    if (prev === undefined) delete process.env.SMARTLEND_CHANNEL_ENABLED; else process.env.SMARTLEND_CHANNEL_ENABLED = prev;
  }
});

test('v8: with the lender channel off, the back door is closed too', async () => {
  const prev = process.env.SMARTLEND_CHANNEL_ENABLED;
  delete process.env.SMARTLEND_CHANNEL_ENABLED;
  const s = await boot();
  try {
    const lender = s.ok(await s.call(ADMIN, 'POST', '/admin/tenants', { name: 'Closed Lender', kind: 'lender', ownerEmail: 'closed@lender.demo' }));
    s.ok(await s.call(lender.owner.apiKey, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));
    for (const p of ['/lender/desk', '/lender/draw-conditions']) assert.equal((await s.call(lender.owner.apiKey, 'GET', p)).status, 403, p);
  } finally { await s.close(); if (prev !== undefined) process.env.SMARTLEND_CHANNEL_ENABLED = prev; }
});

test('BuildToKey name: an old cph.db is moved to buildtokey.db on first boot, data kept, nothing overwritten', async () => {
  const { resolveDbPath } = await import('../src/core/db-path.ts');
  const { openDb } = await import('../src/core/db.ts');
  const { existsSync } = await import('node:fs');
  const dir = mkdtempSync(join(tmpdir(), 'btk-dbname-'));
  const old = openDb(join(dir, 'cph.db'));
  old.prepare("INSERT INTO tenants (id, name, kind, settings_json, created_at) VALUES ('t1','Keep me','builder','{}','2026-12-02')").run();
  old.close();
  const p = resolveDbPath(join(dir, 'buildtokey.db'));
  assert.ok(existsSync(p) && !existsSync(join(dir, 'cph.db')));
  const db = openDb(p);
  assert.equal((db.prepare("SELECT name FROM tenants WHERE id = 't1'").get() as any).name, 'Keep me');
  db.close();
  assert.equal(resolveDbPath(p), p, 'a second boot changes nothing');
});
