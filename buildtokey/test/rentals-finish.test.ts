// 63/49 rentals — Dec 4 2026 finish pass: G-4 the hub's own admin back page
// (staff console in module 49: rentals-interest lead inbox + reply through the hub,
// portfolio oversight across companies, preview state), G-5 rent money posts into
// the Personal CFO journal (module 27, idempotent), G-6 the Home Record learns the
// rental happened (lease started/ended, repair completed, warranty sent/closed on
// the home's chain), G-7 the warranty round trip closes on READ (sync-on-read in
// the request list) as well as on the explicit sync call.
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

test('63/49 rentals — finish pass G-4..G-7', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'btk-rentfin-'));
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

  try {
    const { ownerKey: O } = seedDemo(a.db);
    ok(await call(O, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));

    // A BuildToKey-built home that becomes a rental (Home Record linked).
    a.db.prepare('INSERT INTO home_records (id, tenant_id, parcel_id, project_id, created_at) VALUES (?,?,?,?,?)').run('home_fin1', 'coastal-pointe', 'p-fin', null, new Date().toISOString());
    a.db.prepare('INSERT INTO warranty_programs (id, tenant_id, home_id, json, created_at) VALUES (?,?,?,?,?)').run('wp_fin1', 'coastal-pointe', 'home_fin1',
      JSON.stringify({ name: 'Builder 1-2-10', provider: 'Builder', startsOn: day(-100), coverages: [{ component: 'Systems (HVAC, plumbing, electrical)', years: 2, expiresOn: day(600) }] }), new Date().toISOString());
    const sf = ok(await call(O, 'POST', '/rentals/properties', { kind: 'single_family', name: 'Euclid Rental', address: '4422 W Euclid Ave, Tampa', state: 'FL', homeId: 'home_fin1', beds: 4, baths: 3 }));
    const unit = sf.units[0];
    const lease = ok(await call(O, 'POST', `/rentals/units/${unit.id}/leases`, { residents: [{ name: 'Ana Ruiz', email: 'ana@x.demo' }], startOn: day(-40), endOn: day(300), rentCents: 1500_00, dueDay: 1 }));

    await t.test('G-6: lease start lands on the Home Record chain', async () => {
      const home = ok(await call(O, 'GET', '/homes/home_fin1'));
      const ev = home.events.find((e: any) => e.type === 'rental_lease_started');
      assert.ok(ev, 'rental_lease_started is on the record');
      assert.equal(ev.data.leaseId, lease.id);
      assert.equal(ev.verified, true);
      assert.equal(home.chain.valid, true, 'the chain still verifies with the rental events on it');
    });

    await t.test('G-5: charges and payments post into the Personal CFO journal, once each', async () => {
      ok(await call(O, 'POST', '/rentals/charges/run', { asOf: day(0) }));
      ok(await call(O, 'POST', `/rentals/leases/${lease.id}/payments`, { amountCents: 1500_00, method: 'processor', reference: 'pi_fin1' }));
      const journal = ok(await call(O, 'GET', '/ledger/journal'));
      const charges = journal.filter((j: any) => j.ref_kind === 'rental_charge');
      const payments = journal.filter((j: any) => j.ref_kind === 'rental_payment');
      assert.ok(charges.length >= 2, 'the rent charge posted as a balanced pair (AR / Revenue)');
      assert.ok(payments.length >= 2, 'the payment posted as a balanced pair (Cash / AR)');
      assert.ok(charges.every((j: any) => String(j.ref_id).startsWith('rent_ledger:')));
      const tb = ok(await call(O, 'GET', '/ledger/trial-balance'));
      assert.equal(tb.balanced, true, 'the CFO books still balance with rent in them');
      const rev = tb.accounts.find((x: any) => x.account === 'Revenue');
      assert.ok(rev && rev.creditCents >= 1500_00, 'rent revenue is in the books');
      // Idempotent: running charges again for the same period posts nothing new anywhere.
      const before = ok(await call(O, 'GET', '/ledger/journal')).length;
      ok(await call(O, 'POST', '/rentals/charges/run', { asOf: day(0) }));
      assert.equal(ok(await call(O, 'GET', '/ledger/journal')).length, before, 'no duplicate journal entries');
      // Deposits never post as income.
      assert.equal(journal.filter((j: any) => j.ref_kind.startsWith('rental_') && /deposit/.test(j.ref_kind)).length, 0);
    });

    await t.test('G-4: the admin back page sees the leads, the portfolios, and replies through the hub', async () => {
      a.db.prepare('INSERT INTO leads (id, json, created_at) VALUES (?,?,?)').run('lead_fin1',
        JSON.stringify({ source: 'rentals', role: 'owner', name: 'Ana Owner', email: 'ana@x.demo', company: 'Bayshore LLC', units: 24 }), new Date().toISOString());
      assert.ok((await call(O, 'GET', '/admin/rentals')).status >= 400, 'the staff console is admin-only');
      const page = ok(await call(ADMIN, 'GET', '/admin/rentals'));
      assert.equal(page.hub, 'Property Management · AI Rentals');
      assert.ok('rentalsPublic' in page.preview && 'note' in page.preview, 'preview state is reported honestly');
      assert.ok(page.leads.some((l: any) => l.id === 'lead_fin1'), 'the rentals-interest lead is in the staff inbox');
      assert.ok(page.portfolios.some((p: any) => p.tenantId === 'coastal-pointe' && p.properties >= 1 && p.activeLeases >= 1), 'portfolio oversight across companies');
      assert.equal(page.totals.unansweredLeads, 1);
      const reply = ok(await call(ADMIN, 'POST', '/admin/rentals/leads/lead_fin1/reply', { text: 'Thanks — we will set up your portfolio this week.' }));
      assert.equal(reply.messages.length, 1);
      assert.equal(reply.messages[0].from, 'staff');
      assert.equal(reply.delivery, null, 'no delivery attempted unless asked');
      const after = ok(await call(ADMIN, 'GET', '/admin/rentals'));
      assert.equal(after.totals.unansweredLeads, 0, 'the reply is on the lead record');
    });

    await t.test('G-7 + G-6: the warranty round trip closes on read, and the Home Record learns it', async () => {
      const req = ok(await call(O, 'POST', `/rentals/units/${unit.id}/requests`, { category: 'hvac', description: 'Upstairs not cooling' }));
      assert.equal(req.warranty.covered, true);
      const sent = ok(await call(O, 'POST', `/rentals/requests/${req.id}/to-warranty`, {}));
      assert.equal(sent.status, 'sent_to_warranty');
      // The warranty desk closes its ticket; NOBODY calls warranty-sync.
      a.db.prepare("UPDATE warranty_tickets SET status = 'closed' WHERE id = ?").run(sent.warrantyTicketId);
      const list = ok(await call(O, 'GET', '/rentals/requests'));
      const mine = list.requests.find((r: any) => r.id === req.id);
      assert.equal(mine.status, 'completed', 'a plain list read closed the round trip');
      assert.equal(mine.warrantySync.ticketStatus, 'closed');
      assert.equal(mine.completed.costCents, null, 'warranty work is not a paid repair');
      const home = ok(await call(O, 'GET', '/homes/home_fin1'));
      const types = home.events.map((e: any) => e.type);
      assert.ok(types.includes('rental_warranty_sent'), 'the send is on the Home Record');
      assert.ok(types.includes('rental_warranty_closed'), 'the close is on the Home Record');
      assert.equal(home.chain.valid, true);
      // And the resident can still confirm the fix.
      assert.equal(ok(await call(O, 'POST', `/rentals/requests/${req.id}/confirm`, {})).status, 'confirmed');
    });

    await t.test('G-6: a completed paid repair and the lease end also land on the Home Record', async () => {
      const pl = ok(await call(ADMIN, 'POST', '/admin/tenants', { name: 'Pipe Right', kind: 'vendor', ownerEmail: 'plumb@x.demo' }));
      ok(await call(pl.owner.apiKey, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));
      ok(await call(pl.owner.apiKey, 'PUT', '/vendor/profile', { services: ['maintenance_plumbing'], areas: [], licenses: [] }));
      setPaymentProvider({ name: 'test', charge: async () => ({ reference: 'ch_fin', status: 'succeeded' }) });
      ok(await call(ADMIN, 'PUT', `/admin/vendors/${pl.tenantId}/contract`, { royaltyBps: 3333, contractRef: 'TEST', payoutAccountRef: 'acct_pl' }));
      const req = ok(await call(O, 'POST', `/rentals/units/${unit.id}/requests`, { category: 'plumbing', description: 'Kitchen sink leaking under the cabinet' }));
      ok(await call(O, 'POST', `/rentals/requests/${req.id}/assign`, { vendorTenantId: pl.tenantId, window: 'Today 2-5 PM', overrideWarranty: true, reason: 'Resident asked for a same-day paid visit; warranty claim already closed on the earlier ticket' }));
      ok(await call(pl.owner.apiKey, 'POST', `/rentals/requests/${req.id}/complete`, { note: 'Replaced the trap and supply line', amountCents: 300_00 }));
      ok(await call(O, 'POST', `/rentals/leases/${lease.id}/move-out`, { movedOutOn: day(1) }));
      const home = ok(await call(O, 'GET', '/homes/home_fin1'));
      const types = home.events.map((e: any) => e.type);
      assert.ok(types.includes('rental_repair_completed'), 'the repair is on the Home Record');
      assert.ok(types.includes('rental_lease_ended'), 'the lease end is on the Home Record');
      assert.equal(home.chain.valid, true);
    });
  } finally { a.server.close(); }
});
