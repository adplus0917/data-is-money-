// 44 — Warranty review 2 (best-package merge): the builder's stallDays ladder
// is a validated setting, GET /warranty/stalls is read-only (only the POST
// scan writes flags), coverage-ending notices fire once at 90 and 30 days,
// and the trades list flags the trade actually dispatched. Restores the
// coverage named in the Dec 3 comparison (warranty-best-comparison-2026-12-03.md).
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

test('44 warranty review 2: stall ladder setting, read-only stalls, renewal notices, dispatched flag', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'btk-review2-'));
  const a = createApp({ dbPath: join(dir, 'buildtokey.db'), blobDir: join(dir, 'blobs'), adminKey: ADMIN });
  await new Promise<void>((r) => a.server.listen(0, r));
  const base = `http://127.0.0.1:${(a.server.address() as AddressInfo).port}/api/v1`;
  const call = async (key: string | null, method: string, path: string, body?: unknown) => {
    const headers: Record<string, string> = {};
    if (key) headers.authorization = `Bearer ${key}`;
    let payload: any;
    if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    const res = await fetch(base + path, { method, headers, body: payload });
    const text = await res.text();
    let json: any = text; try { json = JSON.parse(text); } catch { /* raw */ }
    return { status: res.status, json };
  };
  const ok = (r: { status: number; json: any }, msg = '') => { assert.ok(r.status < 300, `${msg} ${r.status} ${JSON.stringify(r.json)}`); return r.json; };
  const agree = async (key: string) => ok(await call(key, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));
  const events = async (key: string, homeId: string) => ok(await call(key, 'GET', `/homes/${homeId}`)).events.map((e: any) => e.type);

  try {
    const { ownerKey: O } = seedDemo(a.db);
    await agree(O);
    const p = ok(await call(O, 'POST', '/projects', { budgetCents: 100_000_000, area: 'south-tampa', contact: { name: 'Buyer', email: 'b@x.com', phone: '1' } }));
    const pid = p.project.id;
    ok(await call(O, 'POST', `/projects/${pid}/select`, { parcelId: 'p-a' }));
    ok(await call(O, 'POST', `/projects/${pid}/select`, { planId: 'pl-1' }));
    ok(await call(O, 'POST', `/projects/${pid}/configure`, { category: 'stairs', itemId: 'stairs-regular', confirm: true }));
    ok(await call(O, 'POST', '/prices', { kind: 'plan', id: 'pl-1', priceCents: 60_000_000, specSheetRef: 'TEST spec' }));
    ok(await call(O, 'POST', `/projects/${pid}/structure`, { system: 'stick_built' }));
    const homeId = ok(await call(O, 'POST', `/projects/${pid}/approve`, {})).homeRecordId;
    const ho = ok(await call(O, 'POST', '/accounts', { email: 'buyer@home.demo', role: 'homeowner' }));
    await agree(ho.apiKey);
    ok(await call(O, 'POST', `/homes/${homeId}/owner`, { accountId: ho.id }));
    ok(await call(O, 'POST', `/homes/${homeId}/service-program/preload`, { closingDate: '2026-06-01' }));

    const mkVendor = async (name: string, email: string, services: string[]) => {
      const v = ok(await call(ADMIN, 'POST', '/admin/tenants', { name, kind: 'vendor', ownerEmail: email }));
      await agree(v.owner.apiKey);
      ok(await call(v.owner.apiKey, 'PUT', '/vendor/profile', { services, areas: [], licenses: [] }));
      ok(await call(ADMIN, 'PUT', `/admin/vendors/${v.tenantId}/contract`, { royaltyBps: 3333, contractRef: 'TEST service contract', payoutAccountRef: 'acct_x' }));
      return v;
    };
    const hv = await mkVendor('Cool Air Pros', 'hvac@x.demo', ['maintenance_hvac']);
    const pl = await mkVendor('Plumb Only Co', 'plumb@x.demo', ['maintenance_hvac']);

    await t.test('stallDays: a validated builder setting, not a hard-coded ladder', async () => {
      const got = ok(await call(O, 'GET', '/warranty/config'));
      assert.deepEqual(got.config.stallDays, [15, 30, 45], 'the default ladder is 15/30/45');
      assert.equal((await call(O, 'PUT', '/warranty/config', { stallDays: [30, 15, 45] })).status, 400, 'a non-rising ladder is refused');
      assert.equal((await call(O, 'PUT', '/warranty/config', { stallDays: [10, 20] })).status, 400, 'the ladder takes exactly three rungs');
      const put = ok(await call(O, 'PUT', '/warranty/config', { stallDays: [10, 20, 40] }));
      assert.deepEqual(put.config.stallDays, [10, 20, 40], 'a valid ladder round-trips');
      ok(await call(O, 'PUT', '/warranty/config', { stallDays: [15, 30, 45] }));
    });

    await t.test('GET /warranty/stalls only reads — the POST scan writes the flags', async () => {
      const tk = ok(await call(ho.apiKey, 'POST', `/homes/${homeId}/warranty-tickets`, { category: 'general', description: 'Idle claim for the stall rule' }));
      const created = String(tk.createdAt).slice(0, 10);
      const plus = (d: string, n: number) => new Date(Date.parse(d) + n * 86_400_000).toISOString().slice(0, 10);
      const read = ok(await call(O, 'GET', `/warranty/stalls?asOf=${plus(created, 40)}`));
      assert.ok(read.flags.find((f: any) => f.ticketId === tk.id), 'the read still reports the stalled claim');
      assert.ok(!(await events(O, homeId)).includes('stall_flag'), 'a read writes no stall_flag event');
      const scan = ok(await call(O, 'POST', '/warranty/stalls/scan', { asOf: plus(created, 40) }));
      assert.ok(scan.flags.find((f: any) => f.ticketId === tk.id), 'the scan flags the same claim');
      assert.ok((await events(O, homeId)).includes('stall_flag'), 'the scan writes the flag to the record');
    });

    await t.test('coverage-ending notices: due inside 90 days, sent once per mark', async () => {
      // Workmanship coverage on this home ends 2027-06-01 (closing 2026-06-01).
      const early = ok(await call(O, 'GET', '/warranty/renewal-notices?asOf=2027-01-01'));
      assert.equal(early.due.length, 0, 'nothing is due five months out');
      const due = ok(await call(O, 'GET', '/warranty/renewal-notices?asOf=2027-03-10'));
      assert.ok(due.due.some((x: any) => x.homeId === homeId && x.mark === 90), 'the 90-day notice is due');
      const sent = ok(await call(O, 'POST', '/warranty/renewal-notices/send', { asOf: '2027-03-10' }));
      assert.equal(sent.sent, true);
      assert.ok((await events(O, homeId)).includes('coverage_ending_notice'), 'the sent notice is a Home Record event');
      const again = ok(await call(O, 'GET', '/warranty/renewal-notices?asOf=2027-03-11'));
      assert.ok(!again.due.some((x: any) => x.homeId === homeId && x.mark === 90), 'the 90-day notice is not due twice');
      const at30 = ok(await call(O, 'GET', '/warranty/renewal-notices?asOf=2027-05-10'));
      assert.ok(at30.due.some((x: any) => x.homeId === homeId && x.mark === 30), 'the 30-day notice comes due on its own mark');
    });

    await t.test('trades list: only the dispatched trade is flagged dispatched', async () => {
      const tk = ok(await call(ho.apiKey, 'POST', `/homes/${homeId}/warranty-tickets`, { category: 'hvac', description: 'AC warm' }));
      ok(await call(O, 'POST', `/warranty-tickets/${tk.id}/decision`, { decision: 'approved' }));
      ok(await call(O, 'POST', `/warranty-tickets/${tk.id}/dispatch`, { vendorTenantId: hv.tenantId }));
      const list = ok(await call(O, 'GET', `/warranty-tickets/${tk.id}/trades`));
      const flagged = list.trades.filter((x: any) => x.dispatched);
      assert.equal(flagged.length, 1, 'exactly one trade is flagged');
      assert.equal(flagged[0].tenantId, hv.tenantId, 'the flag sits on the dispatched trade');
      assert.ok(list.trades.every((x: any) => x.preferred === undefined), 'no trade is labelled preferred');
      assert.ok(list.trades.some((x: any) => x.tenantId === pl.tenantId && !x.dispatched), 'the other trade is listed unflagged');
    });
  } finally {
    a.server.close();
  }
});
