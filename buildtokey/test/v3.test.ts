// v3 (handoff G18–G26) + the free door, end to end.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { seedDemo } from '../src/demo.ts';
import { setPaymentProvider } from '../src/core/payments.ts';
import { setNotifier } from '../src/modules/31-field.ts';
import { stage3 } from './helpers/stage3.ts';

const ADMIN = 'test-admin-key-0123456789';
const V = '2026-11-29';

test('v3: vendors pay at the click, seals, energy, field, maintenance, outdoor, free door', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cph-v3-'));
  const a = createApp({ dbPath: join(dir, 'cph.db'), blobDir: join(dir, 'blobs'), adminKey: ADMIN });
  await new Promise<void>((r) => a.server.listen(0, r));
  const base = `http://127.0.0.1:${(a.server.address() as AddressInfo).port}/api/v1`;
  const call = async (key: string | null, method: string, path: string, body?: unknown, raw?: { data: Buffer; type: string; headers?: Record<string, string> }) => {
    const headers: Record<string, string> = {};
    if (key) headers.authorization = `Bearer ${key}`;
    let payload: any;
    if (raw) { headers['content-type'] = raw.type; Object.assign(headers, raw.headers ?? {}); payload = raw.data; }
    else if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    const res = await fetch(base + path, { method, headers, body: payload });
    const text = await res.text();
    let json: any = text; try { json = JSON.parse(text); } catch { /* raw */ }
    return { status: res.status, json };
  };
  const ok = (r: { status: number; json: any }, msg = '') => { assert.ok(r.status < 300, `${msg} ${r.status} ${JSON.stringify(r.json)}`); return r.json; };
  const agree = async (key: string, k = 'platform_terms') => ok(await call(key, 'POST', '/consents', { consentKey: k, version: V }));
  const upload = async (key: string, name: string, data: string) => ok(await call(key, 'POST', '/files', undefined, { data: Buffer.from(data), type: 'application/pdf', headers: { 'x-file-name': name } }));
  const charges: any[] = [], mail: any[] = [];

  try {
    const { ownerKey: O } = seedDemo(a.db);
    await agree(O);
    a.db.prepare("UPDATE parcels SET json = json_set(json, '$.lotDepthFt', 175) WHERE id = 'p-a'").run();
    a.db.prepare("UPDATE zoning_districts SET json = json_set(json, '$.setbacksFt.rear', 35) WHERE municipality_id = 'city-of-tampa' AND code = 'RS-60'").run();
    const eng = ok(await call(O, 'POST', '/accounts', { email: 'pe3@eng.demo', role: 'engineer', name: 'PE' }));
    await agree(eng.apiKey);

    // a signed project with a pool selected
    let pid = '', homeId = '';
    await t.test('G26 pool: no rules → no placement; bad spot fails; good spot passes; approval waits for it', async () => {
      const p = ok(await call(O, 'POST', '/projects', { budgetCents: 200_000_000, area: 'south-tampa', contact: { name: 'B', email: 'b@x.com', phone: '1' } }));
      pid = p.project.id;
      ok(await call(O, 'POST', `/projects/${pid}/select`, { parcelId: 'p-a' }));
      ok(await call(O, 'POST', `/projects/${pid}/select`, { planId: 'pl-1' }));
      ok(await call(O, 'POST', '/prices', { kind: 'plan', id: 'pl-1', priceCents: 60_000_000, specSheetRef: 'TEST' }));
      ok(await call(O, 'POST', '/prices', { kind: 'item', id: 'pool-entry', priceCents: 6_000_000, specSheetRef: 'TEST pool' }));
      ok(await call(O, 'POST', `/projects/${pid}/configure`, { category: 'pool', itemId: 'pool-entry', confirm: true }));
      ok(await call(O, 'POST', `/projects/${pid}/configure`, { category: 'stairs', itemId: 'stairs-regular', confirm: true }));
      ok(await call(O, 'POST', `/projects/${pid}/structure`, { system: 'stick_built' }));
      const pre = await call(O, 'POST', `/projects/${pid}/approve`, {});
      assert.equal(pre.status, 422);
      assert.match(JSON.stringify(pre.json), /pool/i);
      assert.equal((await call(O, 'POST', `/projects/${pid}/outdoor/check`, { pool: { widthFt: 12, lengthFt: 24, fromRearFt: 10, fromLeftFt: 10 } })).status, 409, 'no rules loaded → no source');
      const muni = ok(await call(O, 'GET', '/parcels/p-a/intel')).parcel.municipalityId;
      ok(await call(ADMIN, 'POST', '/admin/outdoor-rules', { municipalityId: muni, source: 'TEST pool rules', sourceAsOf: '2026-11-01', verified: true,
        rules: { poolSetbackFt: { front: 25, rear: 7, side: 7 }, poolToHouseMinFt: 5, seawallSetbackFt: 15, poolCountsTowardCoverage: false, deckCountsTowardCoverage: false, barrierCodeRef: 'FBC R4501.17', separatePoolPermit: true } }));
      const badSpot = ok(await call(O, 'POST', `/projects/${pid}/outdoor/check`, { pool: { widthFt: 12, lengthFt: 24, fromRearFt: 3, fromLeftFt: 2 }, waterfront: true, distanceToSeawallFt: 8 }));
      assert.equal(badSpot.pass, false);
      assert.ok(badSpot.reasons.some((r: string) => r.includes('rear')) && badSpot.reasons.some((r: string) => r.includes('seawall')));
      const good = ok(await call(O, 'POST', `/projects/${pid}/outdoor/check`, { pool: { widthFt: 12, lengthFt: 20, fromRearFt: 8, fromLeftFt: 10 }, deckSqFt: 300 }));
      assert.equal(good.pass, true, JSON.stringify(good.reasons));
      assert.ok(good.permitNotes.some((n: string) => n.includes('own permit')));
      const ap = ok(await call(O, 'POST', `/projects/${pid}/approve`, {}));
      homeId = ap.homeRecordId;
    });

    // ---------- vendors ----------
    let VK = '', vendorId = '', FK = '', filerId = '';
    await t.test('G18/G21 vendor network: listed + contract = preferred; no contract / no processor → no paid booking', async () => {
      const v = ok(await call(ADMIN, 'POST', '/admin/tenants', { name: 'Gulf Civil Engineering', kind: 'vendor', ownerEmail: 'civil@gulf.demo' }));
      VK = v.owner.apiKey; vendorId = v.tenantId; await agree(VK);
      ok(await call(VK, 'PUT', '/vendor/profile', { services: ['engineer_civil', 'maintenance_exterior'], areas: ['south-tampa'], licenses: [{ kind: 'PE', number: 'PE9', state: 'FL' }] }));
      assert.equal(ok(await call(O, 'GET', '/vendors?service=engineer_civil')).length, 0, 'not preferred until a contract is on file');
      const bk = ok(await call(O, 'POST', '/bookings', { vendorTenantId: vendorId, service: 'engineer_civil', projectId: pid, discipline: 'civil' }));
      ok(await call(VK, 'POST', `/bookings/${bk.id}/quote`, { amountCents: 250_000, scope: 'Drainage + site plan' }));
      assert.equal((await call(O, 'POST', `/bookings/${bk.id}/accept`, {})).status, 409, 'no contract → no paid booking');
      assert.equal((await call(VK, 'PUT', `/admin/vendors/${vendorId}/contract`, { royaltyBps: 1000, contractRef: 'x' })).status, 403, 'only the admin sets the rate');
      ok(await call(ADMIN, 'PUT', `/admin/vendors/${vendorId}/contract`, { royaltyBps: 1000, contractRef: 'TEST contract #1', payoutAccountRef: 'acct_test_civil' }));
      assert.equal(ok(await call(O, 'GET', '/vendors?service=engineer_civil')).length, 1);
      assert.equal((await call(O, 'POST', `/bookings/${bk.id}/accept`, {})).status, 503, 'processor not connected → nothing charged');
      setPaymentProvider({ name: 'test-processor', charge: async (r) => { charges.push(r); return { reference: `ch_${charges.length}`, status: 'succeeded' }; } });
      const paid = ok(await call(O, 'POST', `/bookings/${bk.id}/accept`, {}));
      assert.equal(paid.payment.platformFeeCents, 25_000, '10% royalty taken at the click');
      assert.equal(paid.payment.vendorCents, 225_000);
      assert.equal(charges[0].platformFeeCents, 25_000);
      assert.throws(() => a.db.prepare('UPDATE payment_splits SET platform_fee_cents = 0').run(), /append-only/);
      // the paid vendor sees the plans and seals civil
      ok(await call(VK, 'GET', `/bookings/${bk.id}/files`));
      const r = ok(await call(O, 'POST', `/projects/${pid}/seal-requests`, { discipline: 'civil', bookingId: bk.id }));
      const f = await upload(VK, 'civil-sealed.pdf', 'CIVIL SEALED');
      ok(await call(VK, 'POST', `/seal-requests/${r.id}/seal`, { licenseNumber: 'PE9', sealedSha256: f.sha256 }));
      const seals = ok(await call(O, 'GET', `/projects/${pid}/seals`));
      assert.ok(seals.sealed.includes('civil'));
      // permit filer route
      const fl = ok(await call(ADMIN, 'POST', '/admin/tenants', { name: 'Bay Permit Runners', kind: 'vendor', ownerEmail: 'f@bay.demo' }));
      FK = fl.owner.apiKey; filerId = fl.tenantId; await agree(FK);
      ok(await call(FK, 'PUT', '/vendor/profile', { services: ['permit_filer'] }));
      ok(await call(ADMIN, 'PUT', `/admin/vendors/${filerId}/contract`, { royaltyBps: 1500, contractRef: 'TEST filer', payoutAccountRef: 'acct_filer' }));
      const fb = ok(await call(O, 'POST', '/bookings', { vendorTenantId: filerId, service: 'permit_filer', projectId: pid }));
      ok(await call(O, 'PUT', `/projects/${pid}/permit-route`, { route: 'third_party_filer', bookingId: fb.id }));
      (globalThis as any).__filerBooking = fb.id;
    });

    await t.test('G18–G21: all seals + energy on real products + paid filer → submission; products lock after', async () => {
      ok(await call(O, 'POST', `/projects/${pid}/permit-package`, {}));
      for (const doc of ['site_plan', 'floor_plans', 'elevations', 'energy_calculations', 'product_approvals', 'pool_plan', 'pool_barrier_plan']) ok(await call(O, 'POST', `/projects/${pid}/permit-package/attach`, { doc, sha256: (await upload(O, `${doc}.pdf`, `v3 ${doc}`)).sha256 }));
      ok(await call(O, 'POST', `/projects/${pid}/permit-package/engineer`, { accountId: eng.id }));
      ok(await call(eng.apiKey, 'POST', `/projects/${pid}/permit-package/seal`, { licenseNumber: 'PE1', sealedSha256: undefined, sealedDesignSha256: (await upload(eng.apiKey, 'wind.pdf', 'v3 wind')).sha256 }));
      // a failing product: energy must fail and the energy seal is refused until it passes
      const s3 = await stage3({ call, admin: ADMIN, owner: O, engKey: eng.apiKey, engId: eng.id, pid, parcelId: 'p-a', tag: 'v3' });
      const leaky = ok(await call(s3.mkKey, 'POST', '/products', { category: 'windows', name: 'Single pane', specs: { uFactor: 1.1, shgc: 0.7 } }));
      ok(await call(O, 'PUT', `/projects/${pid}/products`, { category: 'windows', productId: leaky.id }));
      const fail = ok(await call(O, 'POST', `/projects/${pid}/energy-check`, { windowAreaSqFt: 400, doorAreaSqFt: 60 }));
      assert.equal(fail.pass, false);
      assert.ok(ok(await call(O, 'GET', `/projects/${pid}/seals`)).missing.includes('energy'), 'changing a product voids the energy seal');
      ok(await call(O, 'PUT', `/projects/${pid}/products`, { category: 'windows', productId: s3.productIds.windows }));
      assert.equal(ok(await call(O, 'POST', `/projects/${pid}/energy-check`, { windowAreaSqFt: 400, doorAreaSqFt: 60 })).pass, true);
      const req = ok(await call(O, 'GET', `/projects/${pid}/seals`)).requests.find((r: any) => r.discipline === 'energy');
      ok(await call(eng.apiKey, 'POST', `/seal-requests/${req.id}/seal`, { licenseNumber: 'PE1', sealedSha256: (await upload(eng.apiKey, 'energy2.pdf', 'energy v2')).sha256 }));
      assert.equal(ok(await call(O, 'GET', `/projects/${pid}/seals`)).missing.length, 0);
      assert.equal((await call(O, 'POST', `/projects/${pid}/permit-package/submitted`, { portalReference: 'P-9' })).status, 409, 'filer route chosen but not paid');
      const fb = (globalThis as any).__filerBooking;
      ok(await call(FK, 'POST', `/bookings/${fb}/quote`, { amountCents: 80_000, scope: 'File + track' }));
      ok(await call(O, 'POST', `/bookings/${fb}/accept`, {}));
      const sub = ok(await call(O, 'POST', `/projects/${pid}/permit-package/submitted`, { portalReference: 'P-9' }));
      assert.equal(sub.filedBy.route, 'third_party_filer');
      assert.equal((await call(O, 'PUT', `/projects/${pid}/products`, { category: 'windows', productId: leaky.id })).status, 409, 'products locked after submission');
      assert.equal((await call(O, 'POST', `/projects/${pid}/permit-package/decision`, { result: 'issued', permitNumber: 'BLD-V3' })).status, 409, 'separate pool permit number needed');
      ok(await call(O, 'POST', `/projects/${pid}/permit-package/decision`, { result: 'issued', permitNumber: 'BLD-V3', poolPermitNumber: 'POOL-V3' }));
      // G19 rebate on a paid bill that names the product
      ok(await call(ADMIN, 'PUT', `/admin/vendors/${s3.manufacturer.tenantId}/contract`, { royaltyBps: 0, rebateBps: 300, contractRef: 'TEST rebate', payoutAccountRef: null }));
      const bill = ok(await call(O, 'POST', `/projects/${pid}/bills`, { vendor: 'Window Co', costCode: 'WIN', invoiceNo: 'W1', amountCents: 1_000_000, invoiceDate: '2026-12-01', productId: s3.productIds.windows }));
      ok(await call(O, 'POST', `/bills/${bill.id}/approve`, {}));
      assert.equal(ok(await call(O, 'POST', `/bills/${bill.id}/pay`, { paidOn: '2026-12-02', method: 'ach', reference: 'A1' })).rebateAccrued.rebateCents, 30_000);
      const rev = ok(await call(ADMIN, 'GET', '/admin/revenue'));
      assert.equal(rev.royaltiesByKind.reduce((s: number, r: any) => s + r.platformFeeCents, 0), 25_000 + 12_000);
      assert.equal(rev.rebatesAccrued[0].rebateCents, 30_000);
    });

    // ---------- G22 ----------
    await t.test('G22 crews get due-tomorrow, moved and no-show messages; outbox when no provider', async () => {
      const tpl = ok(await call(O, 'POST', '/schedule-templates', { name: 'V3', tasks: [{ key: 'foundation', name: 'Foundation', durationDays: 5 }, { key: 'roof', name: 'Roof', durationDays: 3, dependsOn: ['foundation'] }] }));
      ok(await call(O, 'POST', `/projects/${pid}/schedule`, { templateId: tpl.id, startDate: '2027-01-04' }));
      ok(await call(O, 'PUT', `/projects/${pid}/schedule/tasks/roof/crew`, { name: 'Top Roofing', email: 'crew@roof.demo' }));
      let r = ok(await call(O, 'POST', `/projects/${pid}/schedule/notify-run`, { today: '2027-01-10' }));
      assert.ok(r.queued.some((q: any) => q.kind === 'due_tomorrow'), JSON.stringify(r));
      assert.equal(r.sent, 0); assert.ok(r.inPortal >= 1, 'portal-only (Miguel): the notice waits in the portal');
      // Portal-only means portal-only: even with an email provider plugged in, nothing leaves by email.
      setNotifier({ send: async (m) => { mail.push(m); return { reference: `m${mail.length}` }; } });
      ok(await call(O, 'POST', `/projects/${pid}/schedule/notify-run`, { today: '2027-01-10' }));
      assert.equal(mail.length, 0);
      // The receipt: confirmed in the portal by a named person, once.
      const notice = ok(await call(O, 'GET', '/outbox')).find((m: any) => m.kind === 'due_tomorrow');
      assert.equal(notice.status, 'in_portal'); assert.equal(notice.confirmed_by, null);
      assert.equal((await call(O, 'POST', `/outbox/${notice.id}/receipt`, {})).status, 400, 'a name is required');
      ok(await call(O, 'POST', `/outbox/${notice.id}/receipt`, { confirmedBy: 'Top Roofing — Luis' }));
      assert.equal((await call(O, 'POST', `/outbox/${notice.id}/receipt`, { confirmedBy: 'again' })).status, 409);
      assert.equal(ok(await call(O, 'GET', '/outbox')).find((m: any) => m.id === notice.id).confirmed_by, 'Top Roofing — Luis');
      // When Miguel turns email on, the same notices go out by email too.
      ok(await call(ADMIN, 'PUT', '/admin/brain/settings/receipt_channels', { value: 'portal,email', by: 'Miguel' }));
      ok(await call(O, 'POST', `/projects/${pid}/schedule/shift`, { workdays: 5, reason: '360 walk: roof sheathing missing', taskKey: 'foundation' }));
      r = ok(await call(O, 'POST', `/projects/${pid}/schedule/notify-run`, { today: '2027-01-11' }));
      assert.ok(r.queued.some((q: any) => q.kind === 'moved'));
      assert.ok(mail.some((m) => m.subject.startsWith('New date')));
      r = ok(await call(O, 'POST', `/projects/${pid}/schedule/notify-run`, { today: '2027-02-01' }));
      assert.ok(r.queued.some((q: any) => q.kind === 'no_show'));
      r = ok(await call(O, 'POST', `/projects/${pid}/schedule/notify-run`, { today: '2027-02-01' }));
      assert.equal(r.queued.length, 0, 'never the same message twice');
    });

    // ---------- G24 + G25 ----------
    let HK = '';
    await t.test('G24 warranty walks at closing and 11.5 months; G25 maintenance, wearing-out offers, care plan split at the click', async () => {
      const ho = ok(await call(O, 'POST', '/accounts', { email: 'owner3@home.demo', role: 'homeowner' }));
      HK = ho.apiKey; await agree(HK);
      ok(await call(O, 'POST', `/homes/${homeId}/owner`, { accountId: ho.id }));
      const walks = ok(await call(O, 'POST', `/homes/${homeId}/warranty-walks/schedule`, { closingDate: '2027-03-01' }));
      const fin = walks.find((w: any) => w.kind === 'final_warranty');
      assert.equal(fin.dueOn, '2028-01-31');
      const item = ok(await call(HK, 'POST', `/warranty-walks/${fin.id}/items`, { text: 'Hairline crack in garage slab' }));
      assert.equal((await call(O, 'POST', `/warranty-walks/${fin.id}/close`, {})).status, 409);
      ok(await call(O, 'POST', `/warranty-walks/${fin.id}/items/${item.id}/done`, { note: 'Sealed' }));
      ok(await call(O, 'POST', `/warranty-walks/${fin.id}/close`, {}));
      const rem = ok(await call(O, 'POST', '/warranty-walks/remind-run', { today: '2027-02-20' }));
      assert.ok(rem.queued.length >= 1, 'move-in walk reminder');

      assert.equal(ok(await call(O, 'POST', `/homes/${homeId}/products/import-from-project`, { installedOn: '2027-03-01' })).added, 4);
      assert.equal((await call(HK, 'POST', `/homes/${homeId}/products`, { category: 'roofing', name: 'Shingle roof', installedOn: '2027-03-01', lifeYears: 20 })).status, 400, 'life expectancy needs a source');
      ok(await call(HK, 'POST', `/homes/${homeId}/products`, { category: 'hvac', name: 'AC 3-ton', installedOn: '2027-03-01', lifeYears: 15, lifeSource: 'Maker spec sheet', maintenance: [{ task: 'Change filter', everyMonths: 3 }] }));
      const m = ok(await call(HK, 'GET', `/homes/${homeId}/maintenance?asOf=2027-06-15`));
      assert.ok(m.dueSoon.some((d: any) => d.task === 'Change filter' && d.overdue));
      const later = ok(await call(HK, 'GET', `/homes/${homeId}/maintenance?asOf=2048-01-01`));
      const win = later.wearingOut.find((w: any) => w.category === 'windows');
      assert.ok(win && win.offers.some((o: any) => o.vendorTenantId === vendorId), 'windows near end of life → preferred exterior companies offered');
      const ac = later.products.find((p: any) => p.name === 'AC 3-ton');
      ok(await call(HK, 'POST', `/homes/${homeId}/maintenance/done`, { homeProductId: ac.id, task: 'Change filter', doneOn: '2027-06-20' }));

      ok(await call(VK, 'POST', '/service-plans', { level: 'gold', services: ['maintenance_exterior'], priceCents: 39_900, termMonths: 12, includes: ['Pressure wash 2x', 'Re-caulk check'] }));
      ok(await call(VK, 'POST', '/service-plans', { level: 'diamond', services: ['maintenance_exterior'], priceCents: 129_900, termMonths: 12, includes: ['Pressure wash 4x', 'Re-caulk', 'Paint touch-up'] }));
      assert.equal((await call(VK, 'POST', '/service-plans', { level: 'gold', services: ['maintenance_pool'], priceCents: 1, termMonths: 12, includes: ['x'] })).status, 400, 'only services on the profile');
      const plans = ok(await call(HK, 'GET', `/homes/${homeId}/service-plans`));
      assert.deepEqual(plans.map((p: any) => p.level), ['gold', 'diamond']);
      assert.equal((await call(O, 'POST', `/homes/${homeId}/service-plans/${plans[0].id}/subscribe`, {})).status, 403, 'the homeowner chooses');
      const sub = ok(await call(HK, 'POST', `/homes/${homeId}/service-plans/${plans[0].id}/subscribe`, {}));
      assert.equal(sub.payment.platformFeeCents, 3_990);
      const ev = ok(await call(HK, 'GET', `/homes/${homeId}`)).events.map((e: any) => e.type);
      for (const ty of ['engineer_sealed', 'vendor_booked', 'product_recorded', 'maintenance_done', 'care_plan_started', 'warranty_walk_closed']) assert.ok(ev.includes(ty), ty);
    });

    // ---------- free door ----------
    await t.test('free door: closed by default; signup with terms; project limit; owner-builder keeps the home record free; export', async () => {
      const body = { kind: 'owner_builder', name: 'Ana Owner', email: 'ana@owner.demo', acceptTerms: V, ownerBuilderAttestation: true };
      assert.equal((await call(null, 'POST', '/public/signup', body)).status, 403);
      ok(await call(ADMIN, 'PUT', '/admin/free', { signupOpen: true, projectLimit: 1 }));
      assert.equal((await call(null, 'POST', '/public/signup', { ...body, acceptTerms: 'old' })).status, 400, 'terms in the same call');
      const s = ok(await call(null, 'POST', '/public/signup', { ...body, aggregateData: true }));
      assert.equal(s.tier, 'free');
      const K = s.apiKey;
      assert.equal(ok(await call(K, 'GET', '/library')).flatMap((g: any) => g.items).filter((i: any) => i.priceCents !== null).length, 0, 'free users start with zero prices too');
      ok(await call(K, 'POST', '/projects', { budgetCents: 50_000_000, area: 'south-tampa', contact: { name: 'Ana', email: 'ana@owner.demo', phone: '1' } }));
      const lim = await call(K, 'POST', '/projects', { budgetCents: 50_000_000, area: 'south-tampa', contact: { name: 'Ana', email: 'ana@owner.demo', phone: '1' } });
      assert.equal(lim.status, 402);
      assert.equal((await call(K, 'GET', '/homes')).status, 200, 'an owner-builder’s own home record is free');
      assert.equal((await call(K, 'GET', '/ledger/trial-balance')).status, 200, 'an owner-builder runs the back office for their own home');
      assert.equal((await call(K, 'GET', '/brain/benchmarks')).status, 402, 'Full-package tools stay paid');
      // a professional builder on the free plan designs freely, but signing a client is paid
      const pro = ok(await call(null, 'POST', '/public/signup', { kind: 'builder', name: 'Bob Pro', email: 'bob@pro.demo', company: 'Bob Homes', acceptTerms: V }));
      const bp = ok(await call(pro.apiKey, 'POST', '/projects', { budgetCents: 50_000_000, area: 'south-tampa', contact: { name: 'Client', email: 'c@x.com', phone: '1' } }));
      assert.equal((await call(pro.apiKey, 'POST', `/projects/${bp.project.id}/approve`, {})).status, 402);
      assert.equal((await call(pro.apiKey, 'GET', '/ledger/trial-balance')).status, 402);
      assert.equal((await call(null, 'POST', '/public/signup', { kind: 'owner_builder', name: 'X', email: 'x@ob.demo', acceptTerms: V })).status, 400, 'owner-builders confirm it is their own home');
      const code = (a.db.prepare("SELECT body FROM outbox WHERE kind = 'verify_email' AND to_addr = 'ana@owner.demo'").get() as any).body.split(': ').pop();
      ok(await call(null, 'POST', '/public/verify-email', { token: code }));
      const vs = ok(await call(null, 'POST', '/public/signup', { kind: 'vendor', name: 'Pat', email: 'pat@ac.demo', company: 'Cool Air', acceptTerms: V }));
      ok(await call(vs.apiKey, 'PUT', '/vendor/profile', { services: ['maintenance_hvac'] }));
      const g = ok(await call(ADMIN, 'GET', '/admin/growth'));
      assert.equal(g.builderTiers.free, 2); assert.equal(g.verifiedEmails, 1); assert.equal(g.aggregateDataOptIns, 1);
      const ex = ok(await call(K, 'GET', '/export'));
      assert.equal(ex.projects.length, 1);
      assert.equal(ex.accounts[0].email, 'ana@owner.demo');
      const hx = ok(await call(HK, 'GET', '/export'));
      assert.ok(hx.homes[0].events.length > 5 && hx.homes[0].products.length >= 5);
    });
  } finally {
    setPaymentProvider(null); setNotifier(null);
    a.server.closeAllConnections();
    await new Promise<void>((r) => a.server.close(() => r()));
  }
});
