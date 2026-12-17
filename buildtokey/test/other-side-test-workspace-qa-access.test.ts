// Defect #26, part 2: the QA role-access package on the synthetic job.
// The package names Tyler's seats (builder, ABC X, field supervisor,
// rentals/management, accounting) plus homeowner + sub, maps each to a REAL
// platform role (no invented roles — rentals/accounting ride builder_staff,
// and the package says so), and excludes the lender seat by name (Gate 1).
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

const ADMIN = 'test-admin-key-0123456789';
const V = '2026-11-29';

async function boot() {
  const dir = mkdtempSync(join(tmpdir(), 'cph-qaaccess-'));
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

test('defect #26 part 2: QA role-access package — named seats on real roles, windows verified, lender excluded (Gate 1)', async (t) => {
  const s = await boot(); t.after(() => { s.close(); delete process.env.BTK_TEST_WORKSPACE; });
  const demo: any = seedDemo(s.a.db);
  const O: string = demo.ownerKey;
  const tenantId: string = demo.tenantId ?? demo.builderId ?? 'coastal-pointe';
  await s.agree(O);
  run(s.a.db, 'INSERT INTO tenants (id, name, kind, settings_json, created_at) VALUES (?,?,?,?,?)', 'framing-co', 'Framing Co', 'sub', '{}', '2026-12-01T00:00:00.000Z');
  const framer = createAccount(s.a.db, 'framing-co', 'frank@framing.demo', 'Frank Framer', 'sub'); await s.agree(framer.apiKey);
  const ho = s.ok(await s.call(O, 'POST', '/accounts', { email: 'qa@home.demo', role: 'homeowner', name: 'Quinn Homeowner' }));
  await s.agree(ho.apiKey);
  // A builder_staff seat (the ABC X / field / rentals / accounting mapping) on the builder tenant.
  const staff = createAccount(s.a.db, tenantId, 'staff@qa.demo', 'Sam Staff', 'builder_staff'); await s.agree(staff.apiKey);

  // Gate OFF: the package refuses too.
  delete process.env.BTK_TEST_WORKSPACE;
  const off = await s.call(O, 'GET', '/spine/test-workspace/qa-access');
  assert.equal(off.status, 403); assert.match(JSON.stringify(off.json), /test_workspace_disabled/);

  process.env.BTK_TEST_WORKSPACE = '1';
  const seeded = s.ok(await s.call(O, 'POST', '/spine/test-workspace/seed', { vendorTenantId: 'framing-co', vendorAccountId: framer.id, vendorName: 'Frank Framer', homeownerAccountId: ho.id }), 'seed');

  const pkg = s.ok(await s.call(O, 'GET', '/spine/test-workspace/qa-access'), 'qa-access');
  assert.equal(pkg.lotId, seeded.lot.id);
  assert.equal(pkg.synthetic, true);
  const seats = Object.fromEntries(pkg.seats.map((x: any) => [x.seat, x]));
  for (const k of ['builder', 'abc_x', 'field_supervisor', 'rentals_management', 'accounting', 'homeowner', 'sub']) assert.ok(seats[k], `missing seat ${k}`);
  assert.equal(seats.builder.role, 'builder_owner');
  assert.equal(seats.homeowner.role, 'homeowner');
  assert.equal(seats.sub.role, 'sub');
  // Honest mapping: no invented rentals/accounting roles.
  assert.equal(seats.rentals_management.role, 'builder_staff');
  assert.match(seats.rentals_management.window, /no separate rentals role exists/);
  assert.equal(seats.accounting.role, 'builder_staff');
  assert.ok(seats.sub.cannotSee.includes('anchor'), 'sub seat must never see the Anchor');
  assert.ok(seats.homeowner.cannotSee.includes('builder_margin'), 'homeowner seat must never see builder margin');
  // Gate 1: lender excluded by name, no lender seat in the package.
  assert.equal(pkg.lender.status, 'excluded');
  assert.match(pkg.lender.reason, /Gate 1/);
  assert.ok(!pkg.seats.some((x: any) => x.role === 'lender'), 'no lender role may appear in the package');

  // The windows are real, not just described: staff reads the same lot,
  // homeowner reads their headline on it, sub reads My Jobs — one record.
  const staffLot = s.ok(await s.call(staff.apiKey, 'GET', '/spine/test-workspace'), 'staff workspace read');
  assert.equal(staffLot.lot.id, seeded.lot.id);
  const head = s.ok(await s.call(ho.apiKey, 'GET', `/spine/lots/${seeded.lot.id}/home-headline`), 'homeowner headline');
  assert.equal(head.headlinePct ?? 0, 0);
  const jobs = s.ok(await s.call(framer.apiKey, 'GET', '/spine/my-jobs')).jobs;
  assert.ok(jobs.some((j: any) => j.lotId === seeded.lot.id), 'sub My Jobs shows the synthetic job');

  // The package itself is builder-side only: homeowner and sub get refused.
  assert.ok((await s.call(ho.apiKey, 'GET', '/spine/test-workspace/qa-access')).status >= 400);
  assert.ok((await s.call(framer.apiKey, 'GET', '/spine/test-workspace/qa-access')).status >= 400);
});
