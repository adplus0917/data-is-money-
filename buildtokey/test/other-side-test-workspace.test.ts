// The other side of the fence — Defect #26, part 1: the resettable test
// workspace (Tyler Kruse, Dec 11 2026). One synthetic approved job on the ONE
// spine lot record; QA can walk it (sub accepts already done at seed →
// evidence → QC → bridge verified %), then reset restores the seeded state
// exactly (same fingerprint). Hard guards: the facility is OFF without
// BTK_TEST_WORKSPACE=1, and reset refuses any lot that is not the synthetic
// workspace lot — a real job can never be reset.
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
import { getLot } from '../src/spine/store.ts';
import { resetTestWorkspace, TEST_WORKSPACE_NUMBERS } from '../src/spine/test-workspace.ts';

const ADMIN = 'test-admin-key-0123456789';
const V = '2026-11-29';
const PIN = { lat: TEST_WORKSPACE_NUMBERS.pin.lat, lon: TEST_WORKSPACE_NUMBERS.pin.lon };

async function boot() {
  const dir = mkdtempSync(join(tmpdir(), 'cph-testws-'));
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

test('defect #26 part 1: resettable test workspace — gated off by default, seeded approved job, walk it, reset restores it exactly, real lots untouchable', async (t) => {
  const s = await boot(); t.after(() => { s.close(); delete process.env.BTK_TEST_WORKSPACE; });
  const { ownerKey: O } = seedDemo(s.a.db);
  await s.agree(O);
  run(s.a.db, 'INSERT INTO tenants (id, name, kind, settings_json, created_at) VALUES (?,?,?,?,?)', 'framing-co', 'Framing Co', 'sub', '{}', '2026-12-01T00:00:00.000Z');
  const framer = createAccount(s.a.db, 'framing-co', 'frank@framing.demo', 'Frank Framer', 'sub'); await s.agree(framer.apiKey);
  const ho = s.ok(await s.call(O, 'POST', '/accounts', { email: 'qa@home.demo', role: 'homeowner', name: 'Quinn Homeowner' }));
  await s.agree(ho.apiKey);

  // Gate: with the facility OFF, seeding refuses — nothing is created.
  delete process.env.BTK_TEST_WORKSPACE;
  const off = await s.call(O, 'POST', '/spine/test-workspace/seed', { vendorTenantId: 'framing-co', vendorAccountId: framer.id, vendorName: 'Frank Framer', homeownerAccountId: ho.id });
  assert.equal(off.status, 403);
  assert.match(JSON.stringify(off.json), /test_workspace_disabled/);
  assert.equal((await s.call(O, 'GET', '/spine/test-workspace')).status, 404);

  // Seed the approved synthetic job.
  process.env.BTK_TEST_WORKSPACE = '1';
  const seeded = s.ok(await s.call(O, 'POST', '/spine/test-workspace/seed', { vendorTenantId: 'framing-co', vendorAccountId: framer.id, vendorName: 'Frank Framer', homeownerAccountId: ho.id }), 'seed');
  assert.equal(seeded.created, true);
  const lot = seeded.lot;
  assert.equal(lot.testWorkspace.synthetic, true);
  assert.match(lot.testWorkspace.label, /SYNTHETIC TEST JOB/);
  // The Anchor froze the Miguel way: approved amount recorded at the decision.
  assert.ok(lot.anchorFrozenAt, 'anchor must be frozen on the seeded job');
  assert.equal(lot.anchorAmountCents, TEST_WORKSPACE_NUMBERS.approvedLoanCents);
  assert.equal(lot.cap.amountCents, TEST_WORKSPACE_NUMBERS.capCents);
  assert.ok(lot.referenceSet, 'reference set locked at seed');
  const asg = lot.assignments[0];
  assert.equal(asg.receiptState, 'accepted', 'the seeded job is staffed — the sub accepted in the portal at seed');
  assert.equal(lot.contracts[0].amountCents, TEST_WORKSPACE_NUMBERS.contractCents);
  assert.equal(lot.contracts[0].poNumber, 'PO-TEST-1001');
  const fp1 = seeded.fingerprint;

  // Seeding again is idempotent — same lot, same fingerprint, no duplicate.
  const again = s.ok(await s.call(O, 'POST', '/spine/test-workspace/seed', { vendorTenantId: 'framing-co', vendorAccountId: framer.id, vendorName: 'Frank Framer', homeownerAccountId: ho.id }), 'seed again');
  assert.equal(again.created, false);
  assert.equal(again.lot.id, lot.id);
  assert.equal(again.fingerprint, fp1);

  // The three role windows read the SAME record.
  const jobs = s.ok(await s.call(framer.apiKey, 'GET', '/spine/my-jobs')).jobs;
  const mine = jobs.find((j: any) => j.lotId === lot.id);
  assert.ok(mine, 'sub window shows the synthetic job');
  assert.equal(mine.verifiedPct ?? 0, 0);
  const head0 = s.ok(await s.call(ho.apiKey, 'GET', `/spine/lots/${lot.id}/home-headline`));
  assert.equal(head0.headlinePct ?? 0, 0, 'homeowner headline starts at verified 0');

  // Walk it like QA would: pinned evidence → QC by a second person → bridge.
  const ev = s.ok(await s.call(framer.apiKey, 'POST', `/spine/assignments/${asg.id}/evidence`, { ref: 'sha:qa-walk-1', submittedBy: 'Frank Framer', kind: '360_capture', gps: PIN }), 'evidence').evidence;
  s.ok(await s.call(O, 'POST', `/spine/evidence/${ev.id}/qc-start`, { reviewedBy: 'Inspector Irene' }));
  s.ok(await s.call(O, 'POST', `/spine/evidence/${ev.id}/qc-review`, { verdict: 'matched', reviewedBy: 'Inspector Irene' }));
  const v = s.ok(await s.call(O, 'POST', `/spine/lots/${lot.id}/verify-from-sub-evidence`, { taskKey: 'structure' }), 'verify');
  assert.equal(v.verified.pct, 100);
  const head1 = s.ok(await s.call(ho.apiKey, 'GET', `/spine/lots/${lot.id}/home-headline`));
  assert.equal(head1.headlinePct, 100, 'homeowner sees the verified % move on the workspace job');

  // Reset: the job returns to the seeded state, exactly (same fingerprint).
  const reset = s.ok(await s.call(O, 'POST', '/spine/test-workspace/reset'), 'reset');
  assert.equal(reset.fingerprint, fp1, 'reset must reproduce the seeded state exactly');
  const after = getLot(s.a.db, lot.id)!;
  assert.deepEqual(after.verified, {}, 'verified % is gone after reset');
  assert.equal((after.evidence ?? []).length, 0, 'evidence is gone after reset');
  assert.equal(after.testWorkspace!.resetCount, 1);
  const headR = s.ok(await s.call(ho.apiKey, 'GET', `/spine/lots/${lot.id}/home-headline`));
  assert.equal(headR.headlinePct ?? 0, 0);

  // A second walk + second reset lands on the same fingerprint again.
  const ev2 = s.ok(await s.call(framer.apiKey, 'POST', `/spine/assignments/${asg.id}/evidence`, { ref: 'sha:qa-walk-2', submittedBy: 'Frank Framer', kind: '360_capture', gps: PIN }), 'evidence 2').evidence;
  s.ok(await s.call(O, 'POST', `/spine/evidence/${ev2.id}/qc-start`, { reviewedBy: 'Inspector Irene' }));
  s.ok(await s.call(O, 'POST', `/spine/evidence/${ev2.id}/qc-review`, { verdict: 'matched', reviewedBy: 'Inspector Irene' }));
  s.ok(await s.call(O, 'POST', `/spine/lots/${lot.id}/verify-from-sub-evidence`, { taskKey: 'structure' }), 'verify 2');
  const reset2 = s.ok(await s.call(O, 'POST', '/spine/test-workspace/reset'), 'reset 2');
  assert.equal(reset2.fingerprint, fp1);
  assert.equal(reset2.lot.testWorkspace.resetCount, 2);

  // Safety: a REAL lot (ordinary project) can never be reset by this code.
  const pid = s.ok(await s.call(O, 'POST', '/projects', { budgetCents: 50_000_000, area: 'south-tampa', contact: { name: 'Real Buyer', email: 'r@x.com', phone: '1' } })).project.id;
  const realLotId = s.ok(await s.call(O, 'GET', `/projects/${pid}/spine`)).lot.id;
  assert.throws(() => resetTestWorkspace(s.a.db, realLotId, 'qa'), /not_a_test_workspace/);
  assert.ok(getLot(s.a.db, realLotId), 'the real lot is untouched');
});
