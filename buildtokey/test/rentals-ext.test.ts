// 63 rentals — Dec 3 2026 completion pass: the lead's working life (status, tours, message thread,
// conversion), the renewal answer and its staged rent, notice to vacate, inspections with photo
// evidence, Florida's pay-or-vacate notice (Fla. Stat. 83.56), the warranty round trip closing
// back onto the request, the portfolio statement, and the admin tenant guard.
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

test('63 rentals — completion pass', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'btk-rentx-'));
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
  const biz = (d: string, n: number) => { let cur = d, left = n; while (left > 0) { cur = new Date(Date.parse(cur) + 864e5).toISOString().slice(0, 10); const wd = new Date(`${cur}T12:00:00Z`).getUTCDay(); if (wd !== 0 && wd !== 6) left--; } return cur; };

  try {
    const { ownerKey: O } = seedDemo(a.db);
    ok(await call(O, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));
    const mf = ok(await call(O, 'POST', '/rentals/properties', { kind: 'multifamily', name: 'Bayshore Flats', address: '100 Bayshore Blvd, Tampa', state: 'FL',
      units: ['101', '102', '103'].map((label) => ({ label, beds: 2, baths: 2, sqft: 980 })) }));
    const u101 = mf.units.find((u: any) => u.label === '101');
    const u102 = mf.units.find((u: any) => u.label === '102');
    const u103 = mf.units.find((u: any) => u.label === '103');
    const listing = ok(await call(O, 'POST', `/rentals/units/${u101.id}/listings`, { title: 'Bayshore Flats 101', askingRentCents: 2150_00, availableOn: day(10),
      criteria: 'Income at least 3x the rent; no evictions in 5 years; screening with consent.' }));

    await t.test('admin guard: an admin creating for a company must name the company', async () => {
      assert.equal((await call(ADMIN, 'POST', '/rentals/properties', { kind: 'single_family', name: 'x', address: 'x', state: 'FL' })).status, 400);
    });

    await t.test('the lead’s working life: status, a bookable tour, the thread, conversion with consent', async () => {
      const lead = ok(await call(O, 'POST', `/rentals/listings/${listing.id}/leads`, { name: 'Pat Lee', email: 'pat@x.demo', message: 'Interested' }));
      assert.equal(lead.status, 'new');
      const m1 = ok(await call(O, 'POST', `/rentals/leads/${lead.id}/messages`, { text: 'Thanks for asking — tours run Saturday.' }));
      assert.equal(m1.status, 'contacted', 'a first reply moves the lead to contacted');
      assert.equal(m1.delivery, null, 'no delivery attempted unless asked');
      assert.equal(m1.messages.length, 2);
      const t1 = ok(await call(O, 'POST', `/rentals/leads/${lead.id}/tour`, { on: day(3), note: '11 AM' }));
      assert.equal(t1.status, 'touring'); assert.equal(t1.tour.status, 'booked'); assert.equal(t1.tour.on, day(3));
      const t2 = ok(await call(O, 'POST', `/rentals/leads/${lead.id}/tour`, { cancel: true }));
      assert.equal(t2.tour.status, 'cancelled');
      assert.equal((await call(O, 'POST', `/rentals/leads/${lead.id}/convert`, {})).status, 400, 'conversion still needs the applicant’s consent');
      const conv = ok(await call(O, 'POST', `/rentals/leads/${lead.id}/convert`, { screeningConsent: true }));
      const apps = ok(await call(O, 'GET', `/rentals/listings/${listing.id}/applications`));
      assert.equal(apps.applications.length, 1);
      assert.equal(apps.applications[0].id, conv.applicationId);
      assert.equal(conv.lead.status, 'applied');
      const lost = ok(await call(O, 'POST', `/rentals/leads/${lead.id}/status`, { status: 'lost', lostReason: 'Took another unit' }));
      assert.equal(lost.lostReason, 'Took another unit');
    });

    let lease: any, residentKey = '';
    await t.test('renewal: the resident accepts, the lease extends, and the new rent posts from the renewal term', async () => {
      lease = ok(await call(O, 'POST', `/rentals/units/${u102.id}/leases`, { residents: [{ name: 'Ana Ruiz', email: 'ana@x.demo' }], startOn: day(-40), endOn: day(20), rentCents: 1000_00, dueDay: 1 }));
      const inv = ok(await call(O, 'POST', `/rentals/properties/${mf.id}/invites`, { email: 'ana@x.demo', role: 'resident', leaseId: lease.id }));
      residentKey = ok(await call(null, 'POST', `/rentals/invites/${inv.token}/accept`, { name: 'Ana Ruiz', password: 'resident password 2', acceptTerms: true })).token;
      assert.equal((await call(residentKey, 'POST', `/rentals/leases/${lease.id}/renewal/respond`, { accept: true })).status, 409, 'nothing on offer yet');
      ok(await call(O, 'POST', `/rentals/leases/${lease.id}/renewal`, { newEndOn: day(400), newRentCents: 1200_00 }));
      const acc = ok(await call(residentKey, 'POST', `/rentals/leases/${lease.id}/renewal/respond`, { accept: true }));
      assert.equal(acc.endOn, day(400));
      assert.equal(acc.renewal.status, 'accepted');
      const period = day(21).slice(0, 7);
      ok(await call(O, 'POST', '/rentals/charges/run', { asOf: `${period}-02` }));
      const full = ok(await call(O, 'GET', `/rentals/leases/${lease.id}`));
      const ch = full.ledger.find((x: any) => x.kind === 'charge' && x.period === period);
      assert.ok(ch, 'a charge posted for the renewal period');
      assert.equal(ch.amountCents, 1200_00, 'the owner’s renewed rent, not the old one');
      // A decline is recorded just as plainly.
      const l3 = ok(await call(O, 'POST', `/rentals/units/${u103.id}/leases`, { residents: [{ name: 'Bo Chen' }], startOn: day(-10), endOn: day(50), rentCents: 900_00, dueDay: 1 }));
      ok(await call(O, 'POST', `/rentals/leases/${l3.id}/renewal`, { newEndOn: day(410), newRentCents: 950_00 }));
      const dec = ok(await call(O, 'POST', `/rentals/leases/${l3.id}/renewal/respond`, { accept: false }));
      assert.equal(dec.renewal.status, 'declined');
      assert.equal(dec.endOn, day(50), 'a decline leaves the end date alone');
    });

    await t.test('notice to vacate moves the unit to notice; inspections keep the condition evidence', async () => {
      const n = ok(await call(residentKey, 'POST', `/rentals/leases/${lease.id}/notice`, { moveOutOn: day(30), reason: 'Moving for work' }));
      assert.equal(n.notice.moveOutOn, day(30));
      const pv = ok(await call(O, 'GET', `/rentals/properties/${mf.id}`));
      assert.equal(pv.units.find((u: any) => u.label === '102').status, 'notice');
      assert.equal(pv.occupied, 2, 'a unit on notice still counts as occupied');
      assert.equal((await call(O, 'POST', `/rentals/leases/${lease.id}/inspections`, { kind: 'move_in', items: [{ label: 'Kitchen', condition: 'worn' }] })).status, 400);
      const insp = ok(await call(O, 'POST', `/rentals/leases/${lease.id}/inspections`, { kind: 'move_in', on: day(-40), items: [{ label: 'Kitchen counters', condition: 'good' }, { label: 'Bedroom 2 carpet', condition: 'fair', note: 'Light wear by the door' }] }));
      assert.equal(insp.inspection.items.length, 2);
      const full = ok(await call(O, 'GET', `/rentals/leases/${lease.id}`));
      assert.equal(full.inspections.length, 1);
    });

    await t.test('pay-or-vacate (Florida): three business days, on the deadlines list; no balance or no rule, no notice', async () => {
      // Lease on 102 now carries the renewal-term balance from the renewal test; serve the notice on it.
      const bal = ok(await call(O, 'GET', `/rentals/leases/${lease.id}`)).balanceCents;
      assert.ok(bal > 0);
      const served = ok(await call(O, 'POST', `/rentals/leases/${lease.id}/notices`, { kind: 'pay_or_vacate', servedOn: today, method: 'hand_delivered' }));
      assert.equal(served.notice.amountCents, bal);
      assert.equal(served.notice.payOrVacateBy, biz(today, 3), 'three business days, weekends excluded');
      assert.match(served.notice.citation, /83\.56/);
      const dl = ok(await call(O, 'GET', '/rentals/deadlines')).deadlines;
      assert.ok(dl.some((x: any) => x.kind === 'pay_or_vacate' && x.leaseId === lease.id));
      // A state with no rule loaded: nothing is generated.
      const ga = ok(await call(O, 'POST', '/rentals/properties', { kind: 'single_family', name: 'Peachtree House', address: '1 Peachtree St, Atlanta', state: 'GA', beds: 3, baths: 2 }));
      const gl = ok(await call(O, 'POST', `/rentals/units/${ga.units[0].id}/leases`, { residents: [{ name: 'Cal Dee' }], startOn: day(-40), rentCents: 800_00, dueDay: 1 }));
      ok(await call(O, 'POST', '/rentals/charges/run', {}));
      assert.ok(ok(await call(O, 'GET', `/rentals/leases/${gl.id}`)).balanceCents > 0);
      assert.equal((await call(O, 'POST', `/rentals/leases/${gl.id}/notices`, { kind: 'pay_or_vacate' })).status, 409);
    });

    await t.test('the warranty round trip closes back onto the request', async () => {
      a.db.prepare('INSERT INTO home_records (id, tenant_id, parcel_id, project_id, created_at) VALUES (?,?,?,?,?)').run('home_x1', 'coastal-pointe', 'p-x', null, new Date().toISOString());
      a.db.prepare('INSERT INTO warranty_programs (id, tenant_id, home_id, json, created_at) VALUES (?,?,?,?,?)').run('wp_x1', 'coastal-pointe', 'home_x1',
        JSON.stringify({ name: 'Builder 1-2-10', provider: 'Builder', startsOn: day(-100), coverages: [{ component: 'Systems (HVAC, plumbing, electrical)', years: 2, expiresOn: day(600) }] }), new Date().toISOString());
      const sf = ok(await call(O, 'POST', '/rentals/properties', { kind: 'single_family', name: '4422 W Euclid', address: '4422 W Euclid Ave, Tampa', state: 'FL', homeId: 'home_x1', beds: 5, baths: 4 }));
      const req = ok(await call(O, 'POST', `/rentals/units/${sf.units[0].id}/requests`, { category: 'hvac', description: 'Upstairs not cooling' }));
      assert.equal(req.warranty.covered, true);
      const sent = ok(await call(O, 'POST', `/rentals/requests/${req.id}/to-warranty`, {}));
      // The warranty desk finishes its work (its own routes own the ticket; here the desk's close is simulated at the record).
      a.db.prepare("UPDATE warranty_tickets SET status = 'closed' WHERE id = ?").run(sent.warrantyTicketId);
      const synced = ok(await call(O, 'POST', `/rentals/requests/${req.id}/warranty-sync`, {}));
      assert.equal(synced.status, 'completed');
      assert.equal(synced.warrantySync.ticketStatus, 'closed');
      assert.equal(synced.completed.costCents, null, 'warranty work is not a paid repair');
      assert.equal(ok(await call(O, 'POST', `/rentals/requests/${req.id}/confirm`, {})).status, 'confirmed');
    });

    await t.test('the portfolio statement rolls every property into one read', async () => {
      const month = today.slice(0, 7);
      const ps = ok(await call(O, 'GET', `/rentals/portfolio/statement?month=${month}`));
      assert.ok(ps.properties.some((p: any) => p.propertyId === mf.id));
      const single = ok(await call(O, 'GET', `/rentals/properties/${mf.id}/statement?month=${month}`));
      const row = ps.properties.find((p: any) => p.propertyId === mf.id);
      assert.equal(row.chargedCents, single.chargedCents);
      assert.equal(row.collectedCents, single.collectedCents);
      assert.match(ps.note, /Personal CFO/);
    });
  } finally { a.server.close(); }
});
