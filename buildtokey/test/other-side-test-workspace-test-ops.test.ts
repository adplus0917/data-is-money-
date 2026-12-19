// The other side of the fence — Defect #26, part 3: the synthetic rental +
// test-only notifications/funding on the synthetic QA lot (Tyler Kruse,
// Dec 11 2026). The rental gives the rentals/management QA seat a tenancy to
// walk on the SAME lot record. Notifications are logged test-only — a real
// channel (email/sms/push) is refused, nothing is ever sent. Funding is
// recorded test-only with realMoney:false and a named source document — it
// never posts to the lot's ledger and never moves real money. Reset
// restores the seeded rental and clears both test logs exactly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { seedDemo } from '../src/demo.ts';
import { run } from '../src/core/db.ts';
import { createAccount } from '../src/modules/08-accounts.ts';
import { getLot, ledgerFor } from '../src/spine/store.ts';
import { TEST_WORKSPACE_RENTAL } from '../src/spine/test-workspace.ts';

const ADMIN = 'test-admin-key-0123456789';
const V = '2026-11-29';

async function boot() {
  const dir = mkdtempSync(join(tmpdir(), 'cph-testops-'));
  const a = createApp({ dbPath: join(dir, 'cph.db'), blobDir: join(dir, 'blobs'), adminKey: ADMIN });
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
  return { a, call, ok, agree, close: () => a.server.close() };
}

test('defect #26 part 3: synthetic rental seeded on the one lot; test-only notifications refuse real channels and never send; test-only funding never touches the ledger; reset restores rental + empty logs', async (t) => {
  const s = await boot(); t.after(() => { s.close(); delete process.env.BTK_TEST_WORKSPACE; });
  const { ownerKey: O } = seedDemo(s.a.db);
  await s.agree(O);
  run(s.a.db, 'INSERT INTO tenants (id, name, kind, settings_json, created_at) VALUES (?,?,?,?,?)', 'framing-co', 'Framing Co', 'sub', '{}', '2026-12-01T00:00:00.000Z');
  const framer = createAccount(s.a.db, 'framing-co', 'frank@framing.demo', 'Frank Framer', 'sub'); await s.agree(framer.apiKey);
  const ho = s.ok(await s.call(O, 'POST', '/accounts', { email: 'qa@home.demo', role: 'homeowner', name: 'Quinn Homeowner' }));
  await s.agree(ho.apiKey);

  // Gate OFF: the part-3 routes refuse like the rest of the facility.
  delete process.env.BTK_TEST_WORKSPACE;
  const off = await s.call(O, 'GET', '/spine/test-workspace/rental');
  assert.equal(off.status, 403);
  assert.match(JSON.stringify(off.json), /test_workspace_disabled/);

  process.env.BTK_TEST_WORKSPACE = '1';
  const seeded = s.ok(await s.call(O, 'POST', '/spine/test-workspace/seed', { vendorTenantId: 'framing-co', vendorAccountId: framer.id, vendorName: 'Frank Framer', homeownerAccountId: ho.id }), 'seed');
  const lotId = seeded.lot.id;
  const fp1 = seeded.fingerprint;

  // The synthetic rental is on the SAME lot record, labeled synthetic.
  const rental = s.ok(await s.call(O, 'GET', '/spine/test-workspace/rental'), 'rental');
  assert.equal(rental.lotId, lotId);
  assert.equal(rental.rental.synthetic, true);
  assert.match(rental.rental.label, /SYNTHETIC TEST TENANCY/);
  assert.equal(rental.rental.monthlyRentCents, TEST_WORKSPACE_RENTAL.monthlyRentCents);
  assert.equal(rental.rental.status, 'active');
  assert.equal(getLot(s.a.db, lotId)!.testRental!.tenantName, TEST_WORKSPACE_RENTAL.tenantName);

  // Builder-side only: sub and homeowner cannot read the rental/test-ops.
  assert.ok((await s.call(framer.apiKey, 'GET', '/spine/test-workspace/rental')).status >= 400);
  assert.ok((await s.call(ho.apiKey, 'GET', '/spine/test-workspace/test-ops')).status >= 400);

  // Notifications: a real channel is refused by name; test-only logs, never sends.
  for (const ch of ['email', 'sms', 'push']) {
    const badCh = await s.call(O, 'POST', '/spine/test-workspace/test-notifications', { kind: 'rent_reminder', channel: ch, recipientSeat: 'rentals_management', message: 'Rent due (test)' });
    assert.equal(badCh.status, 400, `channel ${ch} must be refused`);
    assert.match(JSON.stringify(badCh.json), /test_notification_real_channel_refused/);
  }
  const n1 = s.ok(await s.call(O, 'POST', '/spine/test-workspace/test-notifications', { kind: 'rent_reminder', recipientSeat: 'rentals_management', message: 'Rent due (test)' }), 'notif').notification;
  assert.equal(n1.channel, 'test_only');
  assert.equal(n1.sent, false);

  // Funding: source document required; entries are test-only, ledger untouched.
  const ledgerBefore = ledgerFor(s.a.db, lotId).length;
  const noDoc = await s.call(O, 'POST', '/spine/test-workspace/test-funding', { label: 'QA draw rehearsal', amountCents: 500_000, sourceDocument: ' ' });
  assert.equal(noDoc.status, 400);
  const f1 = s.ok(await s.call(O, 'POST', '/spine/test-workspace/test-funding', { label: 'QA draw rehearsal', amountCents: 500_000, sourceDocument: 'test-workspace:funding-source-1' }), 'funding').funding;
  assert.equal(f1.realMoney, false);
  assert.equal(ledgerFor(s.a.db, lotId).length, ledgerBefore, 'test funding must never post to the real ledger');

  const ops = s.ok(await s.call(O, 'GET', '/spine/test-workspace/test-ops'), 'ops');
  assert.equal(ops.notifications.length, 1);
  assert.equal(ops.fundingTotalCents, 500_000);
  assert.equal(ops.realMoneyMovedCents, 0);
  assert.equal(ops.rental.monthlyRentCents, TEST_WORKSPACE_RENTAL.monthlyRentCents);

  // Reset: rental restored, both test logs cleared, seeded fingerprint exact.
  const reset = s.ok(await s.call(O, 'POST', '/spine/test-workspace/reset'), 'reset');
  assert.equal(reset.fingerprint, fp1, 'reset must reproduce the seeded state incl. rental + empty test logs');
  const after = getLot(s.a.db, lotId)!;
  assert.equal(after.testRental!.monthlyRentCents, TEST_WORKSPACE_RENTAL.monthlyRentCents);
  assert.deepEqual(after.testNotifications, []);
  assert.deepEqual(after.testFunding, []);
});
