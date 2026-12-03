// 61 — Build operations: bids, daily logs, RFIs, submittals, drawing versions and the supplier side
// of purchase orders. Each rule the module promises has a test here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { seedDemo } from '../src/demo.ts';

const ADMIN = 'test-admin-key-0123456789';
const V = '2026-11-29';

async function boot() {
  const dir = mkdtempSync(join(tmpdir(), 'btk-build-'));
  const a = createApp({ dbPath: join(dir, 'buildtokey.db'), blobDir: join(dir, 'blobs'), adminKey: ADMIN });
  await new Promise<void>((r) => a.server.listen(0, r));
  const base = `http://127.0.0.1:${(a.server.address() as AddressInfo).port}/api/v1`;
  const call = async (key: string | null, method: string, path: string, body?: unknown, raw?: Buffer) => {
    const headers: Record<string, string> = {};
    if (key) headers.authorization = `Bearer ${key}`;
    if (raw) headers['content-type'] = 'application/pdf'; else if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(base + path, { method, headers, body: (raw as any) ?? (body === undefined ? undefined : JSON.stringify(body)) });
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


test('61 build operations', async (t) => {
  const s = await boot();
  const { a, call, ok, O, pid } = s;
  const file = async (key: string, text: string) => ok(await call(key, 'POST', '/files', undefined, Buffer.from(text))).sha256 as string;
  const inbox = async (key: string) => ok(await call(key, 'GET', '/me/inbox')).items.map((i: any) => i.title);
  const today = new Date().toISOString().slice(0, 10);
  const plus = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
  try {
    const frame = await s.invite('framer@trades.demo', 'sub', { company: 'Bay Framing' });
    const frame2 = await s.invite('frame2@trades.demo', 'sub', { company: 'Gulf Framing' });
    const owner = await s.invite('owner@home.demo', 'homeowner');

    await t.test('bids: only subs on the job are invited; each sees only its own bid; the builder compares and awards', async () => {
      assert.equal((await call(O, 'POST', `/projects/${pid}/bid-packages`, { trade: 'Framing', scope: 'Frame the house', dueOn: plus(7), subAccountIds: ['acct_nobody'] })).status, 409, 'not on the project');
      assert.equal((await call(frame.token, 'POST', `/projects/${pid}/bid-packages`, { trade: 'x', scope: 'x', dueOn: plus(7), subAccountIds: [frame.accountId] })).status, 403, 'a sub does not send bid packages');
      const pk = ok(await call(O, 'POST', `/projects/${pid}/bid-packages`, { trade: 'Framing', scope: 'Frame walls, floors and roof per plans', dueOn: plus(7), subAccountIds: [frame.accountId, frame2.accountId] }));
      assert.equal(pk.bids.length, 2);
      assert.ok((await inbox(frame.token)).includes('You are invited to bid'));
      const b1 = pk.bids.find((b: any) => b.subAccountId === frame.accountId), b2 = pk.bids.find((b: any) => b.subAccountId === frame2.accountId);
      assert.equal((await call(frame2.token, 'POST', `/bids/${b1.id}/submit`, { amountCents: 1 })).status, 404, 'one sub cannot touch another’s bid');
      ok(await call(frame.token, 'POST', `/bids/${b1.id}/submit`, { amountCents: 42_000_00, inclusions: 'Labor and nails', exclusions: 'Lumber', durationDays: 15 }));
      ok(await call(frame2.token, 'POST', `/bids/${b2.id}/submit`, { amountCents: 39_500_00, inclusions: 'Labor', exclusions: 'Lumber, trusses' }));
      const seen = ok(await call(frame.token, 'GET', `/projects/${pid}/bid-packages`)).packages[0];
      assert.equal(seen.bids.length, 1, 'a sub sees its own bid only');
      assert.ok(!JSON.stringify(seen).includes('3950000'), 'never another company’s price');
      assert.equal((await call(owner.token, 'GET', `/projects/${pid}/bid-packages`)).status, 403, 'the homeowner never sees bids');
      assert.equal((await call(frame.token, 'GET', `/bid-packages/${pk.id}/compare`)).status, 403);
      const cmp = ok(await call(O, 'GET', `/bid-packages/${pk.id}/compare`));
      assert.deepEqual(cmp.bids.map((b: any) => b.amountCents), [39_500_00, 42_000_00], 'lowest first');
      assert.equal(cmp.spreadCents, 2_500_00);
      assert.match(cmp.note, /builder decides/);
      const aw = ok(await call(O, 'POST', `/bid-packages/${pk.id}/award`, { bidId: b1.id, note: 'Includes the schedule we need' }));
      assert.equal(aw.status, 'awarded');
      assert.deepEqual(aw.bids.map((b: any) => b.status).sort(), ['awarded', 'lost']);
      assert.ok((await inbox(frame.token)).includes('Your bid was awarded'));
      assert.ok((await inbox(frame2.token)).includes('A bid package was awarded to another company'));
      assert.equal((await call(frame2.token, 'POST', `/bids/${b2.id}/submit`, { amountCents: 1_00 })).status, 409, 'closed once awarded');
    });

    await t.test('daily logs: one per day, never ahead of the day, locked once submitted; photos count only as locked proof', async () => {
      assert.equal((await call(O, 'PUT', `/projects/${pid}/daily-logs/${plus(1)}`, { work: 'x' })).status, 400, 'no logs for tomorrow');
      assert.equal((await call(frame.token, 'PUT', `/projects/${pid}/daily-logs/${today}`, { work: 'x' })).status, 403);
      const locked = s.lockProof();
      ok(await call(O, 'PUT', `/projects/${pid}/daily-logs/${today}`, { weather: 'Sunny', tempF: 84, crews: [{ trade: 'Framing', company: 'Bay Framing', workers: 6, hours: 8 }], work: 'Second-floor walls stood', photoShas: [locked, 'f'.repeat(64)] }));
      const sub = ok(await call(O, 'POST', `/projects/${pid}/daily-logs/${today}/submit`, {}));
      assert.equal(sub.status, 'submitted');
      assert.equal(sub.workers, 6);
      assert.deepEqual(sub.photoProof.map((p: any) => p.locked), [true, false], 'a photo not locked to the lot does not count');
      assert.equal((await call(O, 'PUT', `/projects/${pid}/daily-logs/${today}`, { work: 'changed' })).status, 409);
      assert.throws(() => a.db.prepare("UPDATE daily_logs SET json = '{}' WHERE project_id = ?").run(pid), /locked/, 'the database itself refuses');
      assert.ok((await inbox(owner.token)).includes('Today’s job log is in'));
      const hv = ok(await call(owner.token, 'GET', `/projects/${pid}/daily-logs`));
      assert.equal(hv.logs.length, 1);
    });

    await t.test('RFIs: numbered, ball in court, official answer, closed by the builder; subs see only their own', async () => {
      const r1 = ok(await call(frame.token, 'POST', `/projects/${pid}/rfis`, { subject: 'Header size at garage', question: 'Plans show 2-2x12; engineer letter says LVL. Which one?', drawingSheet: 'S-2', dueOn: plus(3), scheduleImpact: 'possible' }));
      assert.equal(r1.label, 'RFI-001');
      assert.equal(r1.ballInCourt, 'builder');
      assert.ok((await inbox(O)).includes('New RFI'));
      const r2 = ok(await call(O, 'POST', `/projects/${pid}/rfis`, { subject: 'Window rough opening', question: 'Confirm RO for W3', assignedTo: frame2.accountId }));
      assert.equal(r2.label, 'RFI-002');
      assert.equal(ok(await call(frame.token, 'GET', `/projects/${pid}/rfis`)).rfis.length, 1, 'a sub sees the RFIs it is party to');
      assert.equal((await call(frame2.token, 'POST', `/rfis/${r1.id}/responses`, { text: 'x' })).status, 404);
      assert.equal((await call(frame.token, 'POST', `/rfis/${r1.id}/responses`, { text: 'Still need this', official: true })).status, 403, 'the asker does not answer officially');
      assert.equal((await call(O, 'POST', `/rfis/${r1.id}/close`, {})).status, 409, 'closes only after the answer');
      const ans = ok(await call(O, 'POST', `/rfis/${r1.id}/responses`, { text: 'Use the LVL per the engineer letter dated 11/20.', official: true }));
      assert.equal(ans.status, 'answered');
      assert.equal(ans.ballInCourt, frame.accountId, 'the ball goes back to the asker');
      assert.ok((await inbox(frame.token)).includes('RFI answered'));
      assert.equal(ok(await call(O, 'POST', `/rfis/${r1.id}/close`, {})).status, 'closed');
    });

    await t.test('submittals: review decisions, notes required unless approved, revisions kept', async () => {
      const doc = await file(frame.token, 'truss package rev 0');
      const sb = ok(await call(frame.token, 'POST', `/projects/${pid}/submittals`, { title: 'Roof truss package', type: 'shop_drawing', specSection: '06 17 53', docShas: [doc] }));
      assert.equal(sb.label, 'SUB-001 rev 0');
      assert.ok((await inbox(O)).includes('Submittal waiting for review'));
      assert.equal((await call(frame.token, 'POST', `/submittals/${sb.id}/review`, { decision: 'approved' })).status, 403);
      assert.equal((await call(O, 'POST', `/submittals/${sb.id}/review`, { decision: 'revise_resubmit' })).status, 400, 'say what to change');
      ok(await call(O, 'POST', `/submittals/${sb.id}/review`, { decision: 'revise_resubmit', notes: 'Girder truss at grid C needs the engineer stamp' }));
      assert.ok((await inbox(frame.token)).includes('Your submittal was reviewed'));
      const doc2 = await file(frame.token, 'truss package rev 1 stamped');
      const r1 = ok(await call(frame.token, 'POST', `/submittals/${sb.id}/resubmit`, { docShas: [doc2] }));
      assert.equal(r1.label, 'SUB-001 rev 1');
      assert.equal(r1.history.length, 2, 'the first revision and its review are kept');
      assert.equal(ok(await call(O, 'POST', `/submittals/${sb.id}/review`, { decision: 'approved' })).status, 'approved');
      assert.equal(ok(await call(frame2.token, 'GET', `/projects/${pid}/submittals`)).submittals.length, 0, 'another sub does not see it');
    });

    await t.test('drawings: a new revision supersedes the old; nothing is edited or deleted', async () => {
      const a1 = await file(O, 'A-101 rev 0'), a2 = await file(O, 'A-101 rev 1');
      ok(await call(O, 'POST', `/projects/${pid}/drawings`, { sheet: 'a-101', title: 'First floor plan', discipline: 'Architectural', sha256: a1 }));
      assert.equal((await call(O, 'POST', `/projects/${pid}/drawings`, { sheet: 'A-101', title: 'First floor plan', sha256: a1 })).status, 409, 'same file is not a new revision');
      const r1 = ok(await call(O, 'POST', `/projects/${pid}/drawings`, { sheet: 'A-101', title: 'First floor plan', sha256: a2, note: 'Kitchen island moved' }));
      assert.equal(r1.revision, 1);
      const cur = ok(await call(frame.token, 'GET', `/projects/${pid}/drawings`)).drawings;
      assert.deepEqual(cur.map((d: any) => [d.sheet, d.revision]), [['A-101', 1]], 'everyone on the job sees the current set');
      assert.equal(ok(await call(O, 'GET', `/projects/${pid}/drawings?history=1`)).drawings.length, 2);
      assert.throws(() => a.db.prepare("UPDATE drawings SET sha256 = 'x' WHERE project_id = ?").run(pid), /append-only/);
      assert.throws(() => a.db.prepare('DELETE FROM drawings WHERE project_id = ?').run(pid), /kept/);
      assert.equal((await call(frame.token, 'POST', `/projects/${pid}/drawings`, { sheet: 'A-102', title: 'x', sha256: a1 })).status, 403);
      assert.ok((await inbox(frame.token)).includes('New drawing revision issued'));
    });

    await t.test('supplier side: confirm with a date (late is flagged), ship, deliver; the builder still receives', async () => {
      const sup = ok(await call(ADMIN, 'POST', '/admin/tenants', { name: 'Gulf Lumber Supply', kind: 'supplier', ownerEmail: 'orders@gulflumber.demo' }));
      ok(await call(sup.owner.apiKey, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));
      const po = { takeoffId: 'tk_x', vendor: null, marketplaceOrderId: null, line: { code: 'FR-LBR', name: 'Framing lumber package', unit: 'ea', qty: 1, unitCostCents: 18_000_00, totalCents: 18_000_00, taskKey: 'framing', neededBy: plus(10), receivedQty: 0 }, events: [] };
      a.db.prepare('INSERT INTO purchase_orders (id, tenant_id, project_id, json, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?)').run('po_t1', 'coastal-pointe', pid, JSON.stringify(po), 'sent', new Date().toISOString(), new Date().toISOString());
      assert.equal(ok(await call(sup.owner.apiKey, 'GET', '/supplier/orders')).orders.length, 0, 'a supplier sees only orders set to it');
      assert.equal((await call(frame.token, 'PUT', '/purchase-orders/po_t1/supplier', { supplierTenantId: sup.tenantId })).status, 403);
      ok(await call(O, 'PUT', '/purchase-orders/po_t1/supplier', { supplierTenantId: sup.tenantId }));
      const list = ok(await call(sup.owner.apiKey, 'GET', '/supplier/orders')).orders;
      assert.equal(list[0].item, 'Framing lumber package');
      assert.equal((await call(frame.token, 'GET', '/supplier/orders')).status, 403);
      const other = ok(await call(ADMIN, 'POST', '/admin/tenants', { name: 'Other Supply', kind: 'supplier', ownerEmail: 'orders@other.demo' }));
      ok(await call(other.owner.apiKey, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));
      assert.equal((await call(other.owner.apiKey, 'POST', '/supplier/orders/po_t1/confirm', { deliveryOn: plus(9) })).status, 404, 'another supplier cannot touch this order');
      assert.equal(ok(await call(other.owner.apiKey, 'GET', '/supplier/orders')).orders.length, 0);
      const conf = ok(await call(sup.owner.apiKey, 'POST', '/supplier/orders/po_t1/confirm', { deliveryOn: plus(12) }));
      assert.equal(conf.status, 'acknowledged');
      assert.equal(conf.delivery.lateDays, 2, 'promised two days after it is needed');
      assert.ok((await inbox(O)).includes('A delivery is promised after the date it is needed'));
      ok(await call(sup.owner.apiKey, 'POST', '/supplier/orders/po_t1/ship', { trackingRef: 'TRK-1' }));
      const del = ok(await call(sup.owner.apiKey, 'POST', '/supplier/orders/po_t1/delivered', { note: 'Dropped at the front of the lot' }));
      assert.ok(del.delivery.deliveredAt);
      assert.equal(del.status, 'acknowledged', 'delivered is the supplier’s word; the builder receives the quantity');
      const desk = ok(await call(O, 'GET', `/projects/${pid}/build-desk`));
      assert.equal(desk.deliveriesLate, 1);
      assert.equal(desk.drawingsCurrent, 1);
      assert.equal(desk.lastDailyLog, today);
    });
  } finally { await s.close(); }
});
