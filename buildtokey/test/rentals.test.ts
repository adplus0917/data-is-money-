// 63 — Rentals: properties and units, leasing with fair-housing guards, leases and the append-only
// rent ledger, Florida deposit deadlines, residents and owners, maintenance that asks the builder's
// warranty first, the rent roll for a DSCR lender, the owner statement, and the agent (proposals only).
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
const V = '2026-11-29';

test('63 rentals', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'btk-rent-'));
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
  const day = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
  const today = day(0);

  try {
    const { ownerKey: O } = seedDemo(a.db);
    ok(await call(O, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));
    let mf: any, unit101: any, listing: any, lease: any, residentKey = '', ownerKey = '';

    await t.test('properties: a building with units, a house as one unit; only the manager’s company creates them', async () => {
      mf = ok(await call(O, 'POST', '/rentals/properties', { kind: 'multifamily', name: 'Bayshore Flats', address: '100 Bayshore Blvd, Tampa', state: 'FL',
        units: ['101', '102', '103', '104', '105'].map((label) => ({ label, beds: 2, baths: 2, sqft: 980 })) }));
      assert.equal(mf.unitCount, 5);
      assert.equal(mf.occupancyPct, 0);
      unit101 = mf.units.find((u: any) => u.label === '101');
      const ho = ok(await call(O, 'POST', '/accounts', { email: 'someone@home.demo', role: 'homeowner' }));
      ok(await call(ho.apiKey, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));
      assert.equal((await call(ho.apiKey, 'POST', '/rentals/properties', { kind: 'single_family', name: 'x', address: 'x', state: 'FL' })).status, 403);
      assert.equal((await call(O, 'POST', '/rentals/properties', { kind: 'single_family', name: 'x', address: 'x', state: 'Florida' })).status, 400);
    });

    await t.test('leasing: criteria written first; the reply drafter answers from facts and declines fair-housing traps; a denial cites the criterion', async () => {
      assert.equal((await call(O, 'POST', `/rentals/units/${unit101.id}/listings`, { askingRentCents: 2150_00, availableOn: today, criteria: 'ok' })).status, 400, 'criteria must be written out');
      listing = ok(await call(O, 'POST', `/rentals/units/${unit101.id}/listings`, { title: 'Bayshore Flats 101', askingRentCents: 2150_00, availableOn: day(10), pets: 'Cats and dogs under 40 lb',
        criteria: 'Income at least 3x the rent; no evictions in 5 years; screening with consent.' }));
      const d1 = ok(await call(O, 'POST', `/rentals/listings/${listing.id}/reply-draft`, { question: 'How much is the rent and do you allow dogs?' }));
      assert.match(d1.draft, /\$2,150/); assert.match(d1.draft, /Cats and dogs/); assert.equal(d1.sent, false);
      const d2 = ok(await call(O, 'POST', `/rentals/listings/${listing.id}/reply-draft`, { question: 'Is it a safe neighborhood? What kind of people live there, lots of families with kids?' }));
      assert.equal(d2.guarded, true); assert.match(d2.draft, /fair housing/); assert.doesNotMatch(d2.draft, /safe|families/i, 'never answers who lives nearby');
      ok(await call(O, 'POST', `/rentals/listings/${listing.id}/leads`, { name: 'Pat Lee', email: 'pat@x.demo', message: 'Interested' }));
      assert.equal((await call(O, 'POST', `/rentals/listings/${listing.id}/applications`, { name: 'Pat Lee', email: 'pat@x.demo', screeningConsent: false })).status, 400, 'no screening without consent');
      const ap = ok(await call(O, 'POST', `/rentals/listings/${listing.id}/applications`, { name: 'Pat Lee', email: 'pat@x.demo', screeningConsent: true }));
      ok(await call(O, 'POST', `/rentals/applications/${ap.id}/screening`, { provider: 'Outside screening co.', reference: 'SCR-1', result: 'does_not_meet' }));
      assert.equal((await call(O, 'POST', `/rentals/applications/${ap.id}/decision`, { decision: 'denied' })).status, 400, 'name the criterion');
      assert.equal((await call(O, 'POST', `/rentals/applications/${ap.id}/decision`, { decision: 'denied', criterion: 'Income at least 3x the rent' })).status, 409, 'adverse-action notice first');
      const den = ok(await call(O, 'POST', `/rentals/applications/${ap.id}/decision`, { decision: 'denied', criterion: 'Income at least 3x the rent', adverseActionNoticeSent: true }));
      assert.equal(den.status, 'denied');
      const ap2 = ok(await call(O, 'POST', `/rentals/listings/${listing.id}/applications`, { name: 'Sam Cruz', email: 'sam@x.demo', screeningConsent: true }));
      assert.equal(ok(await call(O, 'POST', `/rentals/applications/${ap2.id}/decision`, { decision: 'approved' })).status, 'approved');
    });

    await t.test('lease and ledger: rent posts once a period, the late fee only after the grace days, the ledger cannot be edited', async () => {
      const start = new Date(); start.setUTCDate(1); const startOn = start.toISOString().slice(0, 10);
      lease = ok(await call(O, 'POST', `/rentals/units/${unit101.id}/leases`, { residents: [{ name: 'Sam Cruz', email: 'sam@x.demo' }], startOn, endOn: day(60), rentCents: 2150_00, dueDay: 1,
        lateFee: { graceDays: 5, amountCents: 50_00 }, depositCents: 2150_00, depositReceivedOn: day(-1), depositHolding: 'Separate non-interest account, Example Bank, Tampa' }));
      assert.equal(lease.depositHeldCents, 2150_00);
      assert.equal((await call(O, 'POST', `/rentals/units/${unit101.id}/leases`, { residents: [{ name: 'x' }], startOn, rentCents: 1, dueDay: 1 })).status, 409, 'one active lease per unit');
      const period = startOn.slice(0, 7);
      const r1 = ok(await call(O, 'POST', '/rentals/charges/run', { asOf: `${period}-02` }));
      assert.equal(r1.posted.filter((x: any) => x.leaseId === lease.id && x.kind === 'charge').length, 1);
      assert.equal(ok(await call(O, 'POST', '/rentals/charges/run', { asOf: `${period}-03` })).posted.filter((x: any) => x.leaseId === lease.id).length, 0, 'once per period');
      assert.equal(ok(await call(O, 'POST', '/rentals/charges/run', { asOf: `${period}-06` })).posted.filter((x: any) => x.kind === 'late_fee').length, 0, 'inside the 5 grace days');
      assert.equal(ok(await call(O, 'POST', '/rentals/charges/run', { asOf: `${period}-07` })).posted.filter((x: any) => x.kind === 'late_fee').length, 1);
      let l = ok(await call(O, 'GET', `/rentals/leases/${lease.id}`));
      assert.equal(l.balanceCents, 2200_00);
      ok(await call(O, 'POST', `/rentals/leases/${lease.id}/payments`, { amountCents: 2200_00, method: 'processor', reference: 'pi_123' }));
      l = ok(await call(O, 'GET', `/rentals/leases/${lease.id}`));
      assert.equal(l.balanceCents, 0);
      assert.throws(() => a.db.prepare('UPDATE rent_ledger SET amount_cents = 1').run(), /append-only/);
      assert.throws(() => a.db.prepare('DELETE FROM rent_ledger').run(), /append-only/);
      const mf2 = ok(await call(O, 'GET', `/rentals/properties/${mf.id}`));
      assert.equal(mf2.occupied, 1); assert.equal(mf2.occupancyPct, 20);
    });

    await t.test('residents and owners join by invite; a resident sees only their own lease', async () => {
      assert.equal((await call(O, 'POST', `/rentals/properties/${mf.id}/invites`, { email: 'sam@x.demo', role: 'resident' })).status, 400, 'a resident invite names the lease');
      const inv = ok(await call(O, 'POST', `/rentals/properties/${mf.id}/invites`, { email: 'sam@x.demo', role: 'resident', leaseId: lease.id }));
      assert.equal((await call(null, 'POST', `/rentals/invites/${inv.token}/accept`, { password: 'resident password 1' })).status, 400, 'terms');
      residentKey = ok(await call(null, 'POST', `/rentals/invites/${inv.token}/accept`, { name: 'Sam Cruz', password: 'resident password 1', acceptTerms: true })).token;
      const me = ok(await call(residentKey, 'GET', '/rentals/me'));
      assert.equal(me.leases.length, 1); assert.equal(me.leases[0].id, lease.id);
      assert.equal((await call(residentKey, 'GET', `/rentals/properties/${mf.id}/rent-roll`)).status, 403, 'a resident does not see the rent roll');
      const oinv = ok(await call(O, 'POST', `/rentals/properties/${mf.id}/invites`, { email: 'owner@bayshore.demo', role: 'owner' }));
      ownerKey = ok(await call(null, 'POST', `/rentals/invites/${oinv.token}/accept`, { name: 'Bayshore Owner LLC', password: 'owner password 12', acceptTerms: true })).token;
      const rr = ok(await call(ownerKey, 'GET', `/rentals/properties/${mf.id}/rent-roll`));
      assert.equal(rr.monthlyInPlaceRentCents, 2150_00);
      assert.match(rr.note, /DSCR lender/);
      assert.equal((await call(ownerKey, 'POST', `/rentals/leases/${lease.id}/payments`, { amountCents: 1, method: 'cash' })).status, 403, 'the owner reads; the manager posts');
    });

    await t.test('maintenance: emergency words flagged; the trade must offer the service; the repair is paid at the click; the resident confirms', async () => {
      const req = ok(await call(residentKey, 'POST', `/rentals/units/${unit101.id}/requests`, { category: 'plumbing', description: 'Water heater burst — flooding the closet' }));
      assert.equal(req.triage.urgency, 'emergency');
      assert.equal(req.warranty, null, 'not a BuildToKey-built house: no builder warranty to ask');
      const pl = ok(await call(ADMIN, 'POST', '/admin/tenants', { name: 'Pipe Right', kind: 'vendor', ownerEmail: 'plumb@x.demo' }));
      ok(await call(pl.owner.apiKey, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));
      ok(await call(pl.owner.apiKey, 'PUT', '/vendor/profile', { services: ['maintenance_plumbing'], areas: [], licenses: [] }));
      ok(await call(ADMIN, 'PUT', `/admin/vendors/${pl.tenantId}/contract`, { royaltyBps: 3333, contractRef: 'TEST', payoutAccountRef: 'acct_pl' }));
      const pool = ok(await call(ADMIN, 'POST', '/admin/tenants', { name: 'Pool Co', kind: 'vendor', ownerEmail: 'pool@x.demo' }));
      ok(await call(pool.owner.apiKey, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));
      ok(await call(pool.owner.apiKey, 'PUT', '/vendor/profile', { services: ['maintenance_pool'], areas: [], licenses: [] }));
      const tr = ok(await call(O, 'GET', `/rentals/requests/${req.id}/trades`));
      assert.deepEqual(tr.trades.map((x: any) => x.tenantId), [pl.tenantId]);
      assert.equal((await call(O, 'POST', `/rentals/requests/${req.id}/assign`, { vendorTenantId: pool.tenantId })).status, 400);
      ok(await call(O, 'POST', `/rentals/requests/${req.id}/assign`, { vendorTenantId: pl.tenantId, window: 'Today 2–5 PM' }));
      setPaymentProvider({ name: 'test', charge: async () => ({ reference: 'ch_r', status: 'succeeded' }) });
      assert.equal((await call(pool.owner.apiKey, 'POST', `/rentals/requests/${req.id}/complete`, {})).status, 404, 'another trade cannot close it');
      const done = ok(await call(pl.owner.apiKey, 'POST', `/rentals/requests/${req.id}/complete`, { note: 'Replaced the T&P valve and supply line', amountCents: 450_00 }));
      assert.equal(done.completed.payment.platformFeeCents, 149_99, 'the standing third, at the click');
      assert.equal(ok(await call(residentKey, 'POST', `/rentals/requests/${req.id}/confirm`, {})).status, 'confirmed');
      const st = ok(await call(ownerKey, 'GET', `/rentals/properties/${mf.id}/statement?month=${today.slice(0, 7)}`));
      assert.equal(st.repairCents, 450_00);
      assert.equal(st.collectedCents, 2200_00);
      assert.match(st.note, /never holds/);
    });

    await t.test('a house built on BuildToKey: repairs ask the builder’s warranty first', async () => {
      a.db.prepare('INSERT INTO home_records (id, tenant_id, parcel_id, project_id, created_at) VALUES (?,?,?,?,?)').run('home_r1', 'coastal-pointe', 'p-a', null, new Date().toISOString());
      a.db.prepare('INSERT INTO warranty_programs (id, tenant_id, home_id, json, created_at) VALUES (?,?,?,?,?)').run('wp_r1', 'coastal-pointe', 'home_r1',
        JSON.stringify({ name: 'Builder 1-2-10', provider: 'Builder', startsOn: day(-100), coverages: [{ component: 'Systems (HVAC, plumbing, electrical)', years: 2, expiresOn: day(600) }] }), new Date().toISOString());
      const sf = ok(await call(O, 'POST', '/rentals/properties', { kind: 'single_family', name: '4422 W Euclid', address: '4422 W Euclid Ave, Tampa', state: 'FL', homeId: 'home_r1', beds: 5, baths: 4 }));
      assert.equal(sf.unitCount, 1);
      const req = ok(await call(O, 'POST', `/rentals/units/${sf.units[0].id}/requests`, { category: 'hvac', description: 'Upstairs not cooling' }));
      assert.equal(req.warranty.covered, true);
      const v = ok(await call(ADMIN, 'POST', '/admin/tenants', { name: 'Cool Air', kind: 'vendor', ownerEmail: 'cool@x.demo' }));
      ok(await call(v.owner.apiKey, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));
      ok(await call(v.owner.apiKey, 'PUT', '/vendor/profile', { services: ['maintenance_hvac'], areas: [], licenses: [] }));
      assert.equal((await call(O, 'POST', `/rentals/requests/${req.id}/assign`, { vendorTenantId: v.tenantId })).status, 409, 'covered work goes to the warranty first');
      const sent = ok(await call(O, 'POST', `/rentals/requests/${req.id}/to-warranty`, {}));
      assert.equal(sent.status, 'sent_to_warranty');
      const tk = a.db.prepare('SELECT json FROM warranty_tickets WHERE id = ?').get(sent.warrantyTicketId) as any;
      assert.equal(JSON.parse(tk.json).intakeCoverage.verdict, 'covered', 'the warranty desk answered coverage at intake');
    });

    await t.test('deposits (Florida): holding notice for 5+ units; move-out deadlines; claim by certified mail inside 30 days; the objection window holds the settlement', async () => {
      let dl = ok(await call(O, 'GET', '/rentals/deadlines')).deadlines;
      assert.ok(dl.some((x: any) => x.kind === 'deposit_holding_notice' && x.leaseId === lease.id), 'the written holding notice is due');
      ok(await call(O, 'POST', `/rentals/leases/${lease.id}/deposit-holding-notice`, { sentOn: today }));
      dl = ok(await call(O, 'GET', '/rentals/deadlines')).deadlines;
      assert.ok(!dl.some((x: any) => x.kind === 'deposit_holding_notice' && x.leaseId === lease.id));
      assert.ok(dl.some((x: any) => x.kind === 'lease_ending' && x.leaseId === lease.id));
      const mo = ok(await call(O, 'POST', `/rentals/leases/${lease.id}/move-out`, { movedOutOn: today, forwardingAddress: '9 New St' }));
      assert.equal(mo.depositDeadlines.returnIfNoClaimBy, day(15));
      assert.equal(mo.depositDeadlines.claimNoticeBy, day(30));
      assert.match(mo.depositDeadlines.citation, /83\.49/);
      assert.equal((await call(O, 'POST', `/rentals/leases/${lease.id}/deposit/claim`, { amountCents: 300_00, reasons: 'Carpet replaced', noticeOn: today, noticeMethod: 'email' })).status, 400, 'certified mail in Florida');
      assert.equal((await call(O, 'POST', `/rentals/leases/${lease.id}/deposit/claim`, { amountCents: 300_00, reasons: 'Carpet replaced', noticeOn: day(31), noticeMethod: 'certified_mail' })).status, 409, 'a late claim is not recorded');
      ok(await call(O, 'POST', `/rentals/leases/${lease.id}/deposit/claim`, { amountCents: 300_00, reasons: 'Carpet replaced in bedroom 2', noticeOn: today, noticeMethod: 'certified_mail' }));
      assert.equal((await call(O, 'POST', `/rentals/leases/${lease.id}/deposit/settle`, {})).status, 409, 'the resident may still object');
      const s = ok(await call(O, 'POST', `/rentals/leases/${lease.id}/deposit/settle`, { tenantAgreed: true }));
      assert.equal(s.depositHeldCents, 0, 'claim kept, balance returned');
    });

    await t.test('the agent: reminders drafted, deadlines and vacancies flagged, never a rent number, never sends', async () => {
      const u2 = mf.units.find((u: any) => u.label === '102');
      const l2 = ok(await call(O, 'POST', `/rentals/units/${u2.id}/leases`, { residents: [{ name: 'Ana Ruiz' }], startOn: day(-40), endOn: day(45), rentCents: 2050_00, dueDay: 1 }));
      const inv2 = ok(await call(O, 'POST', `/rentals/properties/${mf.id}/invites`, { email: 'ana@x.demo', role: 'resident', leaseId: l2.id }));
      const ana = ok(await call(null, 'POST', `/rentals/invites/${inv2.token}/accept`, { name: 'Ana Ruiz', password: 'resident password 2', acceptTerms: true })).token;
      assert.equal((await call(ana, 'GET', `/rentals/leases/${lease.id}`)).status, 404, 'one resident never opens another resident’s lease');
      assert.equal(ok(await call(ana, 'GET', `/rentals/leases/${l2.id}`)).id, l2.id);
      ok(await call(O, 'POST', '/rentals/charges/run', {}));
      const ag = ok(await call(O, 'GET', '/rentals/agent'));
      const rem = ag.proposals.find((p: any) => p.kind === 'rent_reminder' && p.leaseId === l2.id);
      assert.ok(rem, 'an unpaid balance gets a drafted reminder'); assert.match(rem.sends, /person/);
      const end = ag.proposals.find((p: any) => p.kind === 'lease_ending' && p.leaseId === l2.id);
      assert.ok(end); assert.match(end.note, /no number is proposed/);
      assert.ok(ag.proposals.some((p: any) => p.kind === 'vacancy' && p.unit === '103' && p.listed === false));
      assert.match(ag.agent.decides, /never/);
      assert.equal((await call(residentKey, 'GET', '/rentals/agent')).status, 403);
    });
  } finally { a.server.close(); setPaymentProvider(null); }
});
