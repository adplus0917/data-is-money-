// 41 — Warranty & Service preload: the preloaded templates, one-click home preload,
// the service calendar, and the claim flow (coverage → decision → dispatch at the
// one-third split → homeowner verification → close).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { seedDemo } from '../src/demo.ts';
import { setPaymentProvider } from '../src/core/payments.ts';

const ADMIN = 'test-admin-key-0123456789';

test('41 warranty & service preload: templates, calendar, claim flow, one-third split', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cph-ws-'));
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
  const agree = async (key: string) => ok(await call(key, 'POST', '/consents', { consentKey: 'platform_terms', version: '2026-11-29' }));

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

    await t.test('the preloaded catalog: 9 systems, the 1-2-10 template, the one-third royalty', async () => {
      const cat = ok(await call(O, 'GET', '/service-templates'));
      assert.equal(cat.templates.length, 9);
      assert.deepEqual(cat.templates.map((x: any) => x.key), ['hvac', 'plumbing', 'water_heater', 'electrical', 'roofing', 'pool', 'pest', 'water_systems', 'general']);
      const hvac = cat.templates[0];
      assert.ok(hvac.tasks.some((x: any) => x.task === 'Spring AC tune-up' && x.everyMonths === 12 && x.checklist.length >= 5), 'HVAC runs on the spring/fall cadence with a checklist');
      assert.ok(hvac.tasks.some((x: any) => x.task === 'Replace air filter' && x.everyMonths === 3), 'filters quarterly');
      assert.deepEqual(cat.warrantyProgram.coverages.map((x: any) => x.years), [1, 2, 10], 'the standard 1-2-10 shape');
      assert.equal(cat.serviceRoyaltyBps, 3333, "Miguel's rule: the platform takes a third of service work");
      assert.ok(!JSON.stringify(cat).match(/\$\s?\d/), 'no public pricing anywhere in the catalog');
    });

    await t.test('preload: products, the warranty program, both walks — and it is idempotent', async () => {
      const r = ok(await call(O, 'POST', `/homes/${homeId}/service-program/preload`, { closingDate: '2026-06-01' }));
      assert.equal(r.productsAdded.length, 9);
      assert.deepEqual(r.program.coverages.map((x: any) => x.expiresOn), ['2027-06-01', '2028-06-01', '2036-06-01']);
      const fin = r.walks.find((x: any) => x.kind === 'final_warranty');
      assert.equal(fin.dueOn, '2027-05-02', 'final walk 30 days before year one ends (11.5 months)');
      assert.ok(r.walks.some((x: any) => x.kind === 'move_in_punch' && x.dueOn === '2026-06-01'));
      assert.ok(r.calendar.some((x: any) => x.kind === 'maintenance' && x.title === 'Replace air filter' && x.date === '2026-09-01'));
      const again = ok(await call(O, 'POST', `/homes/${homeId}/service-program/preload`, { closingDate: '2026-06-01' }));
      assert.equal(again.productsAdded.length, 0, 're-running adds nothing twice');
      assert.equal(again.program, null);
      assert.equal(again.walks.length, 2);
      const maint = ok(await call(O, 'GET', `/homes/${homeId}/maintenance?asOf=2026-08-15`));
      assert.ok(maint.dueSoon.some((x: any) => x.task === 'Replace air filter'), 'the maintenance engine sees the preloaded cadence');
      assert.equal((await call(ho.apiKey, 'POST', `/homes/${homeId}/service-program/preload`, { closingDate: '2026-06-01' })).status, 403, 'builders preload; homeowners play');
    });

    await t.test('the service calendar lines up visits, the final walk and coverage expiries', async () => {
      const cal = ok(await call(ho.apiKey, 'GET', `/homes/${homeId}/service-calendar?from=2026-06-01&months=12`));
      assert.ok(cal.items.some((x: any) => x.kind === 'warranty_walk' && x.date === '2027-05-02'));
      assert.ok(cal.items.some((x: any) => x.kind === 'coverage_expiry' && x.date === '2027-06-01' && /Workmanship/.test(x.title)));
      assert.ok(cal.items.some((x: any) => x.kind === 'maintenance' && x.title === 'Quarterly pest barrier treatment'));
      const dates = cal.items.map((x: any) => x.date);
      assert.deepEqual(dates, [...dates].sort(), 'sorted by date');
    });

    await t.test('claim flow: coverage check → approval → dispatch at the third → verified → closed', async () => {
      const tk = ok(await call(ho.apiKey, 'POST', `/homes/${homeId}/warranty-tickets`, { category: 'hvac', description: 'AC not cooling upstairs' }));
      // Module 44 (Miguel, Dec 2 2026): the Coverage check fires AT CLAIM
      // CREATION — so the decision gate module 41 enforces is already
      // satisfied by the intake check, and its verdict rides on the claim.
      assert.equal(tk.intakeCoverage?.verdict, 'covered', 'coverage ran at creation, before any dispatch');
      assert.equal(tk.coverage?.covered, true, 'the at-creation check is the coverage record of the claim');
      const chk = ok(await call(ho.apiKey, 'POST', `/warranty-tickets/${tk.id}/coverage-check`, { asOf: '2026-09-01' }));
      assert.equal(chk.coverage.covered, true);
      assert.match(chk.coverage.component, /Systems/);
      assert.equal(chk.coverage.expiresOn, '2028-06-01', 'systems coverage runs two years');
      ok(await call(O, 'POST', `/warranty-tickets/${tk.id}/decision`, { decision: 'approved', note: 'Covered — sending the HVAC trade' }));

      // a trade that does not do HVAC cannot take the job
      const wrong = ok(await call(ADMIN, 'POST', '/admin/tenants', { name: 'Pool Only Co', kind: 'vendor', ownerEmail: 'pool@x.demo' }));
      await agree(wrong.owner.apiKey);
      ok(await call(wrong.owner.apiKey, 'PUT', '/vendor/profile', { services: ['maintenance_pool'], areas: [], licenses: [] }));
      assert.equal((await call(O, 'POST', `/warranty-tickets/${tk.id}/dispatch`, { vendorTenantId: wrong.tenantId })).status, 400);

      const hv = ok(await call(ADMIN, 'POST', '/admin/tenants', { name: 'Cool Air Pros', kind: 'vendor', ownerEmail: 'hvac@x.demo' }));
      await agree(hv.owner.apiKey);
      ok(await call(hv.owner.apiKey, 'PUT', '/vendor/profile', { services: ['maintenance_hvac'], areas: [], licenses: [] }));
      ok(await call(ADMIN, 'PUT', `/admin/vendors/${hv.tenantId}/contract`, { royaltyBps: 3333, contractRef: 'TEST service contract — one third', payoutAccountRef: 'acct_hvac' }));
      const charges: any[] = [];
      setPaymentProvider({ name: 'test-processor', charge: async (r: any) => { charges.push(r); return { reference: 'ch_1', status: 'succeeded' }; } });
      const disp = ok(await call(O, 'POST', `/warranty-tickets/${tk.id}/dispatch`, { vendorTenantId: hv.tenantId, amountCents: 300_00 }));
      assert.equal(disp.status, 'dispatched');
      assert.equal(disp.dispatch.payment.platformFeeCents, 99_99, 'a third of $300, taken at the click');
      assert.equal(disp.dispatch.payment.vendorCents, 200_01);
      assert.equal(charges[0].platformFeeCents, 99_99);

      const ver = ok(await call(ho.apiKey, 'POST', `/warranty-tickets/${tk.id}/verify-completion`, { note: 'Cooling again — verified at the thermostat' }));
      assert.equal(ver.status, 'completed');
      const closed = ok(await call(O, 'POST', `/warranty-tickets/${tk.id}/close`, { resolution: 'Compressor contactor replaced; homeowner verified' }));
      assert.equal(closed.status, 'closed');
      const types = ok(await call(O, 'GET', `/homes/${homeId}`)).events.map((e: any) => e.type);
      for (const ty of ['warranty_program_added', 'warranty_walks_scheduled', 'warranty_coverage_checked', 'warranty_decision', 'warranty_dispatched', 'warranty_completed']) assert.ok(types.includes(ty), `missing ${ty}`);
    });

    await t.test('an out-of-coverage claim is answered honestly and can be denied', async () => {
      const tk = ok(await call(ho.apiKey, 'POST', `/homes/${homeId}/warranty-tickets`, { category: 'roofing', description: 'Shingle tab lifted' }));
      const chk = ok(await call(O, 'POST', `/warranty-tickets/${tk.id}/coverage-check`, { asOf: '2028-01-01' }));
      assert.equal(chk.coverage.covered, false, 'workmanship cover ended 2027-06-01 — the roof covering is not structural');
      assert.match(chk.coverage.reason, /No active workmanship coverage/);
      const dec = ok(await call(O, 'POST', `/warranty-tickets/${tk.id}/decision`, { decision: 'denied', note: 'Outside the warranty term' }));
      assert.equal(dec.status, 'denied');
      assert.equal((await call(O, 'POST', `/warranty-tickets/${tk.id}/dispatch`, { vendorTenantId: 'x' })).status, 409, 'a denied claim goes nowhere');
    });
  } finally { a.server.close(); setPaymentProvider(null); }
});
