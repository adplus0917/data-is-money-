// 44 — Warranty & Service Desk: Intake / Coverage / Service Desk on the Home
// Record. Coverage at creation, the explained recommendation (deny = care
// path), troubleshooting as a service note, the visit chain as law,
// cancellation backfill + rebook-first, stalls on 15/30/45, the final walk
// and Year-1 Closeout, configuration defaults, Brain proposals only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { seedDemo } from '../src/demo.ts';
import { setPaymentProvider } from '../src/core/payments.ts';
import { jpegWithExif } from '../src/testkit/jpeg.ts';

const ADMIN = 'test-admin-key-0123456789';
const V = '2026-11-29';

test('44 warranty & service desk: intake, coverage, visits, backfill, closeout', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'btk-desk-'));
  const a = createApp({ dbPath: join(dir, 'buildtokey.db'), blobDir: join(dir, 'blobs'), adminKey: ADMIN });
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
  const agree = async (key: string) => ok(await call(key, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));
  const events = async (key: string, homeId: string) => ok(await call(key, 'GET', `/homes/${homeId}`)).events.map((e: any) => e.type);
  const findProduct = (node: any, name: string): any => {
    if (!node || typeof node !== 'object') return null;
    if (node.name === name && node.id) return node;
    for (const v of Object.values(node)) { const hit = findProduct(v, name); if (hit) return hit; }
    return null;
  };

  try {
    const { ownerKey: O } = seedDemo(a.db);
    // The demo lot gets a map position, as a county import gives it, so completion photos can be GPS-locked.
    const LOT = { lat: 27.9378, lon: -82.5136 };
    { const r: any = a.db.prepare("SELECT json FROM parcels WHERE id = 'p-a'").get(); const j = JSON.parse(r.json); j.centroid = LOT; a.db.prepare("UPDATE parcels SET json = ? WHERE id = 'p-a'").run(JSON.stringify(j)); }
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
    const maint = ok(await call(O, 'GET', `/homes/${homeId}/maintenance?asOf=2026-08-15`));
    const hvacProduct = findProduct(maint, 'HVAC system');
    assert.ok(hvacProduct?.id, 'the preloaded HVAC product is on the record');

    // an HVAC trade, contracted at the standing third
    const hv = ok(await call(ADMIN, 'POST', '/admin/tenants', { name: 'Cool Air Pros', kind: 'vendor', ownerEmail: 'hvac@x.demo' }));
    await agree(hv.owner.apiKey);
    ok(await call(hv.owner.apiKey, 'PUT', '/vendor/profile', { services: ['maintenance_hvac', 'maintenance_plumbing'], areas: [], licenses: [] }));
    ok(await call(ADMIN, 'PUT', `/admin/vendors/${hv.tenantId}/contract`, { royaltyBps: 3333, contractRef: 'TEST service contract — one third', payoutAccountRef: 'acct_hvac' }));
    setPaymentProvider({ name: 'test-processor', charge: async () => ({ reference: 'ch_1', status: 'succeeded' }) });

    await t.test('configuration: builder-decides-everything by default, and it round-trips', async () => {
      const got = ok(await call(O, 'GET', '/warranty/config'));
      assert.equal(got.config.autoApproveBelowCents, null, 'no auto-approval threshold by default');
      assert.equal(got.config.extendedCoverageOffers, false);
      assert.equal(got.config.peerCostVisibleToHomeowner, false);
      assert.equal(got.config.coverageTier, 'self_administered');
      assert.equal((await call(ho.apiKey, 'GET', '/warranty/config')).status, 403, 'configuration is the builder’s');
      const put = ok(await call(O, 'PUT', '/warranty/config', { emergency: { enabled: true, responseHours: 4, categories: ['plumbing'] } }));
      assert.equal(put.config.emergency.enabled, true);
      assert.equal(put.config.emergency.responseHours, 4);
    });

    await t.test('photo intake: the product comes from the record, coverage answers at creation', async () => {
      const up = ok(await call(ho.apiKey, 'POST', '/files', undefined, { data: Buffer.from('photo of the air handler'), type: 'image/jpeg', headers: { 'x-file-name': 'ac.jpg' } }));
      const tk = ok(await call(ho.apiKey, 'POST', `/homes/${homeId}/warranty-claims`, { category: 'hvac', description: 'AC not cooling upstairs', productId: hvacProduct.id, photos: [{ sha256: up.sha256, name: 'ac.jpg' }] }));
      assert.equal(tk.product?.name, 'HVAC system', 'the product was identified from the Home Record');
      assert.equal(tk.photos.length, 1);
      assert.ok(tk.troubleshooting.steps.length >= 3, 'guided troubleshooting rides on the claim');
      assert.equal(tk.intakeCoverage.verdict, 'covered', 'Coverage answered at creation — before any dispatch');
      assert.match(tk.intakeCoverage.explanation, /Covered/);
      const types = await events(O, homeId);
      assert.ok(types.includes('coverage_check'), 'the at-creation check is a Home Record event (§5.4)');
    });

    await t.test('manufacturer overlap: the maker on the record is named in the recommendation', async () => {
      ok(await call(O, 'POST', `/homes/${homeId}/warranty-registrations`, { equipment: 'HVAC system', manufacturerName: 'CoolMaker', serial: 'CM-123' }));
      const tk = ok(await call(ho.apiKey, 'POST', `/homes/${homeId}/warranty-tickets`, { category: 'hvac', description: 'Fan runs, no cold air', productId: hvacProduct.id }));
      assert.equal(tk.product?.manufacturer, 'CoolMaker');
      assert.equal(tk.product?.serial, 'CM-123');
      const rec = ok(await call(O, 'POST', `/warranty-tickets/${tk.id}/coverage-recommendation`, {}));
      assert.equal(rec.recommendation.manufacturer?.manufacturer, 'CoolMaker');
      assert.match(rec.recommendation.explanation, /CoolMaker/);
      // close it out via troubleshooting so later suspect checks stay clean
      const done = ok(await call(ho.apiKey, 'POST', `/warranty-tickets/${tk.id}/troubleshoot`, { outcome: 'resolved', note: 'Filter was clogged solid' }));
      assert.equal(done.status, 'closed');
      assert.match(done.resolution, /guided troubleshooting/);
      assert.ok((await events(O, homeId)).includes('troubleshooting_resolved'));
    });

    await t.test('suspect check: a second open claim for the same system needs a look', async () => {
      const first = ok(await call(ho.apiKey, 'POST', `/homes/${homeId}/warranty-tickets`, { category: 'plumbing', description: 'Kitchen sink leaking' }));
      assert.equal(first.intakeCoverage.verdict, 'covered');
      const second = ok(await call(ho.apiKey, 'POST', `/homes/${homeId}/warranty-tickets`, { category: 'plumbing', description: 'Kitchen sink still leaking' }));
      assert.equal(second.intakeCoverage.verdict, 'needs_look', 'a duplicate-looking claim is flagged at intake');
      assert.ok(second.recommendation.suspect?.ticketId === first.id);
      ok(await call(ho.apiKey, 'POST', `/warranty-tickets/${second.id}/troubleshoot`, { outcome: 'resolved', note: 'Same leak — duplicate of the first claim' }));
    });

    await t.test('a denial is a care path: paid service always, extended offer only by configuration', async () => {
      const tk = ok(await call(ho.apiKey, 'POST', `/homes/${homeId}/warranty-tickets`, { category: 'roofing', description: 'Shingle tab lifted' }));
      const rec = ok(await call(O, 'POST', `/warranty-tickets/${tk.id}/coverage-recommendation`, { asOf: '2028-01-01' }));
      assert.equal(rec.recommendation.verdict, 'deny');
      assert.equal(rec.recommendation.carePath.paidService.offered, true, 'the paid-service door is always offered');
      assert.equal(rec.recommendation.carePath.paidService.royaltyBps, 3333, 'under the standing one-third mechanics already in code');
      assert.equal(rec.recommendation.carePath.extendedCoverageOffer, null, 'no extended-coverage offer by default — Miguel has not ruled it in');
      ok(await call(O, 'PUT', '/warranty/config', { extendedCoverageOffers: true }));
      const rec2 = ok(await call(O, 'POST', `/warranty-tickets/${tk.id}/coverage-recommendation`, { asOf: '2028-01-01' }));
      assert.equal(rec2.recommendation.carePath.extendedCoverageOffer.offered, true);
      assert.ok(!/\$\s?\d/.test(JSON.stringify(rec2.recommendation.carePath)), 'the offer states no price');
      ok(await call(O, 'PUT', '/warranty/config', { extendedCoverageOffers: false }));
      const types = await events(O, homeId);
      assert.ok(types.includes('adjudication_recommendation'), 'the recommendation is a Home Record event (§5.4)');
    });

    // Three paid dispatches build the peer band; the fourth claim reads it.
    let chainTicket = '';
    const paidClaim = async (desc: string, cents: number) => {
      const tk = ok(await call(ho.apiKey, 'POST', `/homes/${homeId}/warranty-tickets`, { category: 'hvac', description: desc }));
      ok(await call(O, 'POST', `/warranty-tickets/${tk.id}/decision`, { decision: 'approved' }));
      ok(await call(O, 'POST', `/warranty-tickets/${tk.id}/dispatch`, { vendorTenantId: hv.tenantId, amountCents: cents }));
      return tk;
    };
    await t.test('peer-cost band: the builder sees it, the homeowner does not (default configuration)', async () => {
      await paidClaim('Paid repair one', 200_00);
      await paidClaim('Paid repair two', 300_00);
      await paidClaim('Paid repair three', 400_00);
      const tk = ok(await call(ho.apiKey, 'POST', `/homes/${homeId}/warranty-tickets`, { category: 'hvac', description: 'Compressor short-cycling' }));
      const builderRec = ok(await call(O, 'POST', `/warranty-tickets/${tk.id}/coverage-recommendation`, {}));
      assert.ok(builderRec.recommendation.peerBand?.samples >= 3, 'the band exists builder-side');
      assert.equal(builderRec.recommendation.peerBand.medianCents, 300_00);
      const ownerView = ok(await call(ho.apiKey, 'GET', `/warranty-tickets/${tk.id}`));
      assert.equal(ownerView.recommendation.peerBand, null, 'peer costs stay builder-side by default');
      // leave this claim approved + dispatched for the chain test below
      ok(await call(O, 'POST', `/warranty-tickets/${tk.id}/decision`, { decision: 'approved' }));
      ok(await call(O, 'POST', `/warranty-tickets/${tk.id}/dispatch`, { vendorTenantId: hv.tenantId }));
      chainTicket = tk.id;
    });

    await t.test('the visit chain is law: booked → reminder → on my way → working → evidence → verified → review', async () => {
      const tkId = chainTicket;
      const visit = ok(await call(O, 'POST', `/warranty-tickets/${tkId}/visits`, { windowStart: '2030-12-10T09:00', windowEnd: '2030-12-10T12:00' }));
      assert.equal(visit.status, 'booked');
      const reminded = ok(await call(hv.owner.apiKey, 'POST', `/warranty-visits/${visit.id}/remind`, {}));
      assert.ok(reminded.steps.reminder, 'the day-before reminder is a chain step');
      const omw = ok(await call(hv.owner.apiKey, 'POST', `/warranty-visits/${visit.id}/on-my-way`, {}));
      assert.ok(omw.steps.onMyWay);
      ok(await call(hv.owner.apiKey, 'POST', `/warranty-visits/${visit.id}/start`, {}));
      // A photo with no GPS does not close the visit; one taken at the lot does.
      const plain = ok(await call(hv.owner.apiKey, 'POST', '/files', undefined, { data: Buffer.from('fixed unit photo'), type: 'image/jpeg', headers: { 'x-file-name': 'fixed.jpg' } }));
      assert.equal((await call(hv.owner.apiKey, 'POST', `/warranty-visits/${visit.id}/complete`, { evidenceSha256: [plain.sha256] })).status, 409, 'evidence must be GPS-locked to the lot');
      const ev = ok(await call(hv.owner.apiKey, 'POST', '/files', undefined, { data: jpegWithExif({ lat: LOT.lat + 0.0002, lon: LOT.lon, gpsUtc: '2030-12-10T10:30:00Z', salt: 'fixed' }), type: 'image/jpeg', headers: { 'x-file-name': 'fixed.jpg' } }));
      const done = ok(await call(hv.owner.apiKey, 'POST', `/warranty-visits/${visit.id}/complete`, { evidenceSha256: [ev.sha256], note: 'Contactor replaced' }));
      assert.equal(done.status, 'awaiting_verification');
      assert.equal((await call(ho.apiKey, 'POST', `/warranty-visits/${visit.id}/review`, { rating: 5 })).status, 409, 'no review before the homeowner verifies');
      assert.equal((await call(O, 'POST', `/warranty-visits/${visit.id}/review`, { rating: 5 })).status, 403, 'the review is the homeowner’s step, never the builder’s');
      const ver = ok(await call(ho.apiKey, 'POST', `/warranty-visits/${visit.id}/verify`, { note: 'Cooling again' }));
      assert.equal(ver.status, 'verified');
      const ticket = ok(await call(O, 'GET', `/warranty-tickets/${tkId}`));
      assert.equal(ticket.status, 'completed', 'owner verification completes the claim');
      const rev = ok(await call(ho.apiKey, 'POST', `/warranty-visits/${visit.id}/review`, { rating: 5, text: 'Fast and clean' }));
      assert.equal(rev.status, 'closed');
      const types = await events(O, homeId);
      for (const ty of ['dispatch_assigned', 'visit_completed', 'owner_verified']) assert.ok(types.includes(ty), `missing ${ty}`);
    });

    await t.test('cancellation: the displaced homeowner is rebooked first, the freed slot backfills', async () => {
      const mk = async (desc: string) => {
        const tk = ok(await call(ho.apiKey, 'POST', `/homes/${homeId}/warranty-tickets`, { category: 'hvac', description: desc }));
        ok(await call(O, 'POST', `/warranty-tickets/${tk.id}/decision`, { decision: 'approved' }));
        ok(await call(O, 'POST', `/warranty-tickets/${tk.id}/dispatch`, { vendorTenantId: hv.tenantId }));
        return tk;
      };
      const aTk = await mk('Claim A — visit to be cancelled');
      const bTk = await mk('Claim B — waiting for a slot');
      const queue0 = ok(await call(O, 'GET', '/warranty/waiting-queue'));
      assert.ok(queue0.queue.some((q: any) => q.ticketId === bTk.id), 'B waits in the queue');
      const aVisit = ok(await call(O, 'POST', `/warranty-tickets/${aTk.id}/visits`, { windowStart: '2030-12-12T09:00', windowEnd: '2030-12-12T12:00' }));
      // The next waiting claim is the head of the queue that is not A — the
      // paid repairs from the band test are dispatched and still waiting.
      const expected = queue0.queue.find((q: any) => q.ticketId !== aTk.id);
      const res = ok(await call(O, 'POST', `/warranty-visits/${aVisit.id}/cancel`, { reason: 'Homeowner travelling', rebookWindow: { start: '2030-12-15T09:00', end: '2030-12-15T12:00' } }));
      assert.equal(res.visit.status, 'cancelled');
      assert.equal(res.rebooked?.windowStart, '2030-12-15T09:00', 'the displaced homeowner is rebooked first');
      assert.equal(res.rebooked?.rebookedFromVisitId, aVisit.id);
      assert.equal(res.backfilled?.ticketId, expected.ticketId, 'the freed slot backfills to the next waiting claim');
      assert.equal(res.backfilled?.windowStart, '2030-12-12T09:00', 'into the freed window');
      const types = await events(O, homeId);
      assert.ok(types.indexOf('visit_rebooked') < types.indexOf('visit_backfilled'), 'rebook is written before the backfill');
      assert.ok(types.includes('visit_backfilled'));

      // Without a rebook window, the displaced claim heads the waiting queue.
      const cTk = await mk('Claim C — cancelled without a window');
      const cVisit = ok(await call(O, 'POST', `/warranty-tickets/${cTk.id}/visits`, { windowStart: '2030-12-13T09:00', windowEnd: '2030-12-13T12:00' }));
      const res2 = ok(await call(ho.apiKey, 'POST', `/warranty-visits/${cVisit.id}/cancel`, { reason: 'Gate code changed' }));
      assert.equal(res2.rebooked, null);
      const queue = ok(await call(O, 'GET', '/warranty/waiting-queue'));
      assert.equal(queue.queue[0].ticketId, cTk.id, 'the displaced homeowner stands first in the queue');
      assert.equal(queue.queue[0].rebookFirst, true);
    });

    await t.test('stall scan: a claim left alone crosses the 15/30/45 rule', async () => {
      const tk = ok(await call(ho.apiKey, 'POST', `/homes/${homeId}/warranty-tickets`, { category: 'general', description: 'Squeaky door hinge' }));
      const created = String(tk.createdAt).slice(0, 10);
      const plus = (d: string, n: number) => new Date(Date.parse(d) + n * 86_400_000).toISOString().slice(0, 10);
      const scan = ok(await call(O, 'POST', '/warranty/stalls/scan', { asOf: plus(created, 40) }));
      const flag = scan.flags.find((f: any) => f.ticketId === tk.id);
      assert.ok(flag, 'the idle claim is flagged');
      assert.equal(flag.level, 'problem', '40 days idle = the 30-day problem level');
      const scan2 = ok(await call(O, 'POST', '/warranty/stalls/scan', { asOf: plus(created, 50) }));
      assert.equal(scan2.flags.find((f: any) => f.ticketId === tk.id).level, 'abandoned_risk');
      assert.ok((await events(O, homeId)).includes('stall_flag'));
    });

    await t.test('the final walk and the Year-1 Closeout gather the year', async () => {
      const sched = ok(await call(O, 'POST', `/homes/${homeId}/final-walk/schedule`, {}));
      assert.equal(sched.dueOn, '2027-05-02', 'the final walk sits 30 days before year one ends');
      const done = ok(await call(O, 'POST', `/homes/${homeId}/final-walk/complete`, { note: 'Walked with the homeowner' }));
      assert.equal(done.status, 'completed');
      const pkg = ok(await call(ho.apiKey, 'GET', `/homes/${homeId}/year1-closeout`));
      assert.equal(pkg.yearOneEndsOn, '2027-06-01');
      assert.ok(pkg.claims.length >= 5, 'every claim of the year is in the package');
      assert.equal(pkg.finalWalk.status, 'completed');
      const gen = ok(await call(O, 'POST', `/homes/${homeId}/year1-closeout/generate`, {}));
      assert.ok(gen.sha256, 'the closeout package is filed into the Home Record');
      const types = await events(O, homeId);
      for (const ty of ['final_walk_scheduled', 'final_walk_completed', 'year1_closeout']) assert.ok(types.includes(ty), `missing ${ty}`);
    });

    await t.test('the desk aggregate + the Brain fleet layer: proposals only', async () => {
      const desk = ok(await call(O, 'GET', `/homes/${homeId}/warranty-desk`));
      assert.deepEqual(desk.agents, ['Intake', 'Coverage', 'Service Desk']);
      assert.ok(desk.claims.length >= 5);
      assert.ok(desk.claims.every((x: any) => x.intakeCoverage), 'every claim carries its at-creation coverage answer');
      const clusters = ok(await call(O, 'GET', '/brain/warranty-clusters'));
      assert.match(clusters.note, /never decides/);
      assert.ok(Array.isArray(clusters.proposals));
    });
  } finally { a.server.close(); setPaymentProvider(null); }
});

test('44 screenshot pass: SLA board, skill-matched trades, coverage card, renewals, package pick', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'btk-desk2-'));
  const a = createApp({ dbPath: join(dir, 'buildtokey.db'), blobDir: join(dir, 'blobs'), adminKey: ADMIN });
  await new Promise<void>((r) => a.server.listen(0, r));
  const base = `http://127.0.0.1:${(a.server.address() as AddressInfo).port}/api/v1`;
  const call = async (key: string | null, method: string, path: string, body?: unknown) => {
    const headers: Record<string, string> = {};
    if (key) headers.authorization = `Bearer ${key}`;
    const res = await fetch(base + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, ...(body !== undefined ? { headers: { ...headers, 'content-type': 'application/json' } } : {}) });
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
    const ho = ok(await call(O, 'POST', '/accounts', { email: 'buyer2@home.demo', role: 'homeowner' }));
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
    const hvacCo = await mkVendor('Cool Air Pros', 'hvac2@x.demo', ['maintenance_hvac']);
    await mkVendor('Plumb Only Co', 'plumb@x.demo', ['maintenance_plumbing']);

    await t.test('the desk carries the coverage card, both package families, and builder-only renewals', async () => {
      const ownerDesk = ok(await call(ho.apiKey, 'GET', `/homes/${homeId}/warranty-desk`));
      assert.ok(ownerDesk.program, 'the homeowner sees their own coverage card');
      assert.ok(ownerDesk.program.coverages.some((x: any) => x.expiresOn === '2027-06-01'), 'the 1-year workmanship expiry is on the card');
      assert.equal(ownerDesk.packages.length, 4, 'two families: the included 1-2-10 + three partner plans');
      assert.equal(ownerDesk.packages.filter((x: any) => x.family === 'included').length, 1);
      assert.equal(ownerDesk.packages.filter((x: any) => x.family === 'partner').length, 3);
      assert.ok(ownerDesk.packages.every((x: any) => x.priceCents === null), 'no price lives in any package — Miguel sets prices');
      assert.equal(ownerDesk.partner.name, null, 'the partner slot is a placeholder until Miguel signs one');
      assert.equal(ownerDesk.packagePick, null);
      assert.equal(ownerDesk.packageStats.totalPicks, 0);
      assert.equal(ownerDesk.packageStats.popularKey, null, 'no plan is called MOST POPULAR before real picks say so');
      assert.equal(ownerDesk.renewals, undefined, 'the renewals worklist is builder-side');
      const builderDesk = ok(await call(O, 'GET', `/homes/${homeId}/warranty-desk`));
      assert.ok(Array.isArray(builderDesk.renewals), 'the builder gets the renewals worklist');
      assert.ok(builderDesk.renewals.some((x: any) => x.kind === 'coverage_expiry' && x.date === '2027-06-01'), 'the workmanship expiry is on the renewals list');
    });

    await t.test('the package pick: homeowner only, partner plans only, recorded on the record', async () => {
      assert.equal((await call(O, 'POST', `/homes/${homeId}/warranty-package`, { packageKey: 'plan_everything' })).status, 403, 'the builder cannot pick for the homeowner');
      assert.equal((await call(ho.apiKey, 'POST', `/homes/${homeId}/warranty-package`, { packageKey: 'builder_1210' })).status, 400, 'the included 1-2-10 is not pickable — it comes with the home');
      assert.equal((await call(ho.apiKey, 'POST', `/homes/${homeId}/warranty-package`, { packageKey: 'nope' })).status, 400);
      const r = ok(await call(ho.apiKey, 'POST', `/homes/${homeId}/warranty-package`, { packageKey: 'plan_everything' }));
      assert.equal(r.pick.packageName, 'Everything');
      assert.equal(r.pick.term, 'annual');
      assert.equal(r.pick.priceCents, null, 'the pick records no price and moves no money');
      assert.equal(r.pick.status, 'interest', 'no partner is signed: the pick is interest only');
      assert.equal(r.pick.coverageActive, false);
      assert.equal(r.pick.termEndsOn, null, 'no term dates — nothing was bought, so nothing is covered');
      assert.match(r.pick.note, /not covered/);
      assert.ok((await events(O, homeId)).includes('warranty_package_picked'), 'the pick is a Home Record event');
      const desk = ok(await call(ho.apiKey, 'GET', `/homes/${homeId}/warranty-desk`));
      assert.equal(desk.packagePick.packageKey, 'plan_everything', 'the desk shows the pick back');
      assert.equal(desk.packageStats.totalPicks, 1);
      assert.equal(desk.packageStats.popularKey, null, 'one pick is not enough to call a plan MOST POPULAR');
    });

    await t.test('the warranty agent: repeat patterns, renewal timing, and it never decides', async () => {
      ok(await call(ho.apiKey, 'POST', `/homes/${homeId}/warranty-tickets`, { category: 'hvac', description: 'AC warm' }));
      ok(await call(ho.apiKey, 'POST', `/homes/${homeId}/warranty-tickets`, { category: 'hvac', description: 'AC warm a second time' }));
      const ag = ok(await call(ho.apiKey, 'GET', `/homes/${homeId}/warranty-agent`));
      assert.match(ag.agent.decides, /never/);
      const rep = ag.watch.find((w: any) => w.kind === 'repeat_issue' && w.category === 'hvac');
      assert.ok(rep && rep.claims >= 2, 'two HVAC claims read as a repeat pattern, stated as its count');
      assert.equal(ag.renewalsSoon.length, 0, 'no coverage ends inside 90 days of today');
      const ag2 = ok(await call(ho.apiKey, 'GET', `/homes/${homeId}/warranty-agent?asOf=2027-05-15`));
      assert.ok(ag2.renewalsSoon.some((r: any) => r.expiresOn === '2027-06-01'), 'the workmanship expiry enters the 90-day window');
      assert.match(ag.learning, /proposals only/);
    });

    await t.test('skill-matched trades: only trades offering the claim’s service, builder only', async () => {
      const tk = ok(await call(ho.apiKey, 'POST', `/homes/${homeId}/warranty-tickets`, { category: 'hvac', description: 'AC warm again' }));
      assert.equal((await call(ho.apiKey, 'GET', `/warranty-tickets/${tk.id}/trades`)).status, 403, 'the trade list is the builder’s dispatch tool');
      const tr = ok(await call(O, 'GET', `/warranty-tickets/${tk.id}/trades`));
      assert.equal(tr.service, 'maintenance_hvac');
      assert.deepEqual(tr.trades.map((x: any) => x.tenantId), [hvacCo.tenantId], 'the HVAC trade matches; the plumbing-only trade is not offered');
    });

    await t.test('the SLA board: stage clocks on the standing rule + measured first-decision time', async () => {
      assert.equal((await call(ho.apiKey, 'GET', '/warranty/sla')).status, 403, 'the SLA board is builder-side');
      const tk = ok(await call(ho.apiKey, 'POST', `/homes/${homeId}/warranty-tickets`, { category: 'plumbing', description: 'Drip under the sink' }));
      const sla = ok(await call(O, 'GET', '/warranty/sla'));
      const row = sla.rows.find((x: any) => x.ticketId === tk.id);
      assert.ok(row, 'the open claim is on the board');
      assert.equal(row.what, 'claim waiting for a decision');
      assert.equal(row.level, 'on_track');
      assert.match(sla.rule, /15 days flag/);
      ok(await call(O, 'POST', `/warranty-tickets/${tk.id}/decision`, { decision: 'approved' }));
      const sla2 = ok(await call(O, 'GET', '/warranty/sla'));
      assert.ok(sla2.summary.decided >= 1, 'the decision is counted');
      assert.ok(typeof sla2.summary.medianFirstDecisionHours === 'number', 'first-decision time is measured from the records');
      const row2 = sla2.rows.find((x: any) => x.ticketId === tk.id);
      assert.equal(row2.what, 'approved claim never dispatched', 'the clock moves to the next stage');
    });
  } finally { a.server.close(); }
});
