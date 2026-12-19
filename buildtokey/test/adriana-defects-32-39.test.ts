// Adriana Ortega's Rentals testing feedback, Dec 18 2026, 12:35 PM ET —
// Defects #32–39 (question map item #17). Each block pins one defect's fix.
// Test env has NO mail transport configured (NOTIFY_WEBHOOK_URL unset), so
// the honest-delivery contract is what gets asserted: an invite email is
// attempted through core/notify, recorded in the outbox, and reported as
// queued — never as sent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';

const ADMIN = 'test-admin-key-0123456789';

test('Adriana defects #32–39 (Dec 18 2026)', async (t) => {
  delete process.env.NOTIFY_WEBHOOK_URL;
  const dir = mkdtempSync(join(tmpdir(), 'btk-adriana-'));
  const a = createApp({ dbPath: join(dir, 'buildtokey.db'), blobDir: join(dir, 'blobs'), adminKey: ADMIN });
  await new Promise<void>((r) => a.server.listen(0, r));
  const root = `http://127.0.0.1:${(a.server.address() as AddressInfo).port}`;
  const base = root + '/api/v1';
  const call = async (key: string | null, method: string, path: string, body?: unknown) => {
    const headers: Record<string, string> = {};
    if (key) headers.authorization = `Bearer ${key}`;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text(); let json: any = text; try { json = JSON.parse(text); } catch { /* raw */ }
    return { status: res.status, json };
  };
  const page = async (p: string) => { const r = await fetch(root + p); return { status: r.status, html: await r.text() }; };
  const ok = (r: { status: number; json: any }, msg = '') => { assert.ok(r.status < 300, `${msg} ${r.status} ${JSON.stringify(r.json)}`); return r.json; };
  const day = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

  try {
    let pmKey = '', pmSession = '', prop: any, unitId = '', lease: any;

    await t.test('setup: PM company, property, lease', async () => {
      const pm = ok(await call(null, 'POST', '/rentals/register', { company: 'Coastal Pointe Realty', contactName: 'Adriana Ortega', email: 'adriana@pm.demo', phone: '813-555-0100', password: 'adriana password 1', acceptTerms: true }));
      pmKey = pm.apiKey;
      const login = ok(await call(null, 'POST', '/auth/login', { email: 'adriana@pm.demo', password: 'adriana password 1' }));
      pmSession = login.sessionToken;
      prop = ok(await call(pmSession, 'POST', '/rentals/properties', { kind: 'single_family', name: 'Maple House', address: '12 Maple St', city: 'Tampa', zip: '33614', state: 'FL' }));
      unitId = prop.units[0].id;
      const start = new Date(); start.setUTCDate(1); const startOn = start.toISOString().slice(0, 10);
      lease = ok(await call(pmSession, 'POST', `/rentals/units/${unitId}/leases`, { residents: [{ name: 'Sam Cruz', email: 'sam@renter.demo' }], startOn, endOn: day(300), rentCents: 1800_00, dueDay: 1, depositCents: 1800_00, depositReceivedOn: day(-1), depositHolding: 'Separate account, Example Bank' }));
    });

    await t.test('#37 resident invite: creating it sends the email (queued honestly with no transport), delivery is readable, resend rotates the token', async () => {
      const inv = ok(await call(pmSession, 'POST', `/rentals/properties/${prop.id}/invites`, { email: 'sam@renter.demo', role: 'resident', leaseId: lease.id }));
      assert.ok(inv.token.startsWith('rinv_'));
      assert.ok(inv.delivery, 'the create response carries the delivery result');
      assert.equal(inv.delivery.delivered, false, 'no transport in the test env — never reported sent');
      assert.equal(inv.delivery.status, 'queued_no_transport');
      assert.match(inv.note, /has NOT left/, 'the manager is told plainly the mail has not left');
      const outbox: any = a.db.prepare("SELECT subject, body, status FROM notification_outbox WHERE channel = 'email' AND to_addr = 'sam@renter.demo' ORDER BY created_at DESC").get();
      assert.ok(outbox, 'the attempt is recorded in the outbox');
      assert.match(outbox.body, new RegExp(inv.token), 'the email carries the invite token');
      assert.equal(outbox.status, 'queued_no_transport');
      // The invites list shows the same delivery state (the manager can check later).
      const list = ok(await call(pmSession, 'GET', `/rentals/properties/${prop.id}/invites`));
      assert.equal(list.invites.length, 1);
      assert.equal(list.invites[0].delivery.status, 'queued_no_transport');
      assert.equal(list.invites[0].acceptedAt, null);
      // Resend rotates the token: the old one dies, the new one joins.
      const re = ok(await call(pmSession, 'POST', `/rentals/invites/${list.invites[0].id}/resend`, {}));
      assert.notEqual(re.token, inv.token);
      assert.equal(re.delivery.status, 'queued_no_transport');
      assert.equal((await call(null, 'POST', `/rentals/invites/${inv.token}/accept`, { name: 'Sam Cruz', password: 'resident password 1', acceptTerms: true })).status, 404, 'the rotated-out token no longer works');
      const joined = ok(await call(null, 'POST', `/rentals/invites/${re.token}/accept`, { name: 'Sam Cruz', password: 'resident password 1', acceptTerms: true }));
      assert.equal(joined.role, 'resident');
      const rme = ok(await call(joined.token, 'GET', '/rentals/me'));
      assert.equal(rme.leases.length, 1, 'the resident lands on the lease — the renter side is testable');
    });

    await t.test('#39 team invite: creating it sends the email, and the team list shows whether it left', async () => {
      const inv = ok(await call(pmKey, 'POST', '/rentals/team/invites', { email: 'naty@team.demo', role: 'manager_staff' }));
      assert.ok(inv.delivery, 'the create response carries the delivery result');
      assert.equal(inv.delivery.status, 'queued_no_transport');
      const outbox: any = a.db.prepare("SELECT body FROM notification_outbox WHERE channel = 'email' AND to_addr = 'naty@team.demo' ORDER BY created_at DESC").get();
      assert.ok(outbox && outbox.body.includes(inv.token), 'the team invite email carries the token');
      const team = ok(await call(pmKey, 'GET', '/rentals/team'));
      assert.equal(team.pendingInvites.length, 1);
      assert.equal(team.pendingInvites[0].email, 'naty@team.demo');
      assert.equal(team.pendingInvites[0].delivery.status, 'queued_no_transport', 'the owner can see the invite has not left yet');
      const joined = ok(await call(null, 'POST', `/rentals/team/invites/${inv.token}/accept`, { name: 'Naty', password: 'naty password 123', acceptTerms: true }));
      assert.ok(joined.token, 'the emailed token still joins');
    });

    await t.test('#33 + #36 lease money: charges, payments, balance and deposit are separate; a never-charged lease is not "paid"; the move-in balance can be posted and corrected', async () => {
      // Fresh lease, deposit received, no charges posted yet (the setup lease
      // already took a deposit_received entry at creation).
      const fresh = ok(await call(pmSession, 'GET', `/rentals/leases/${lease.id}`));
      assert.equal(fresh.depositHeldCents, 1800_00, 'the security deposit held shows on the lease');
      assert.equal(fresh.chargedCents, 0);
      assert.equal(fresh.balanceCents, 0);
      assert.equal(fresh.balanceState, 'no_charges', 'a $0 balance with nothing charged is NOT "paid" — Defect #36');
      // The manager posts the move-in charge by hand (Defect #36's missing edit path).
      const charged = ok(await call(pmSession, 'POST', `/rentals/leases/${lease.id}/charges`, { amountCents: 1800_00, memo: 'Move-in: first month rent' }));
      assert.equal(charged.balanceState, 'due');
      assert.equal(charged.balanceCents, 1800_00);
      assert.equal(charged.depositHeldCents, 1800_00, 'the deposit stays separate from the rent balance — Defect #33');
      // The rent roll distinguishes the four figures per unit.
      const roll = ok(await call(pmSession, 'GET', `/rentals/properties/${prop.id}/rent-roll`));
      const row = roll.units.find((u: any) => u.leaseId === lease.id);
      assert.equal(row.chargedCents, 1800_00); assert.equal(row.paymentsCents, 0); assert.equal(row.balanceCents, 1800_00); assert.equal(row.depositHeldCents, 1800_00);
      assert.equal(row.balanceState, 'due');
      // Pay it: only now is the lease "paid".
      const paid = ok(await call(pmSession, 'POST', `/rentals/leases/${lease.id}/payments`, { amountCents: 1800_00, method: 'check', reference: '1001' }));
      assert.equal(paid.balanceCents, 0);
      assert.equal(paid.balanceState, 'paid');
      assert.equal(paid.paymentsCents, 1800_00);
    });

    await t.test('#36 lease document: an existing signed lease file attaches to the lease record', async () => {
      const up = await fetch(base + '/files', { method: 'POST', headers: { authorization: `Bearer ${pmSession}`, 'content-type': 'application/pdf', 'x-file-name': 'sam-cruz-lease-docusign.pdf' }, body: Buffer.from('%PDF-1.4 signed lease (test bytes)') });
      const upJson: any = await up.json();
      assert.ok(up.status < 300 && upJson.sha256, `upload ${up.status} ${JSON.stringify(upJson)}`);
      const withDoc = ok(await call(pmSession, 'POST', `/rentals/leases/${lease.id}/document`, { sha256: upJson.sha256, name: 'sam-cruz-lease-docusign.pdf' }));
      assert.equal(withDoc.document.sha256, upJson.sha256);
      const read = ok(await call(pmSession, 'GET', `/rentals/leases/${lease.id}`));
      assert.equal(read.document.name, 'sam-cruz-lease-docusign.pdf', 'the lease opens from its record with its document on it');
      assert.equal((await call(pmSession, 'POST', `/rentals/leases/${lease.id}/document`, { sha256: 'f'.repeat(64) })).status, 404, 'a file the company does not hold cannot be attached');
    });

    await t.test('#34 + #35 listings and applications: description field, publication stated, and the applicant’s own Apply Now flow end to end', async () => {
      const p2 = ok(await call(pmSession, 'POST', '/rentals/properties', { kind: 'single_family', name: 'Oak Cottage', address: '9 Oak Ave', city: 'Tampa', state: 'FL' }));
      const u2 = p2.units[0].id;
      const listing = ok(await call(pmSession, 'POST', `/rentals/units/${u2}/listings`, { askingRentCents: 1500_00, availableOn: day(7), criteria: 'Income at least 3x the rent; no evictions in the last 5 years; the same for every applicant.', pets: 'Cats ok', description: 'Sunny 3-bed cottage, new kitchen, fenced yard, five minutes to the riverwalk.' }));
      assert.match(listing.description, /Sunny 3-bed cottage/, 'the manual description is stored — Defect #34');
      assert.match(listing.publication, /not syndicated/, 'where listings publish is stated on the listing — Defect #34');
      // The applicant applies herself — no account, consent required.
      assert.equal((await call(null, 'POST', `/rentals/listings/${listing.id}/apply`, { name: 'Pat Renter', email: 'pat@applicant.demo' })).status, 400, 'screening consent is required');
      const applied = ok(await call(null, 'POST', `/rentals/listings/${listing.id}/apply`, { name: 'Pat Renter', email: 'pat@applicant.demo', phone: '813-555-0119', screeningConsent: true, moveInOn: day(10), occupants: 2, documents: [{ kind: 'proof_of_income', name: 'paystub.pdf' }, { kind: 'photo_id', name: 'license.jpg' }] }));
      assert.equal(applied.status, 'submitted');
      assert.match(applied.criteriaShown, /same for every applicant/, 'the applicant is shown the written criteria');
      // It lands on the manager's desk with its declared documents.
      const desk = ok(await call(pmSession, 'GET', `/rentals/listings/${listing.id}/applications`));
      assert.equal(desk.applications.length, 1);
      const app1 = desk.applications[0];
      assert.equal(app1.applicant.email, 'pat@applicant.demo');
      assert.equal(app1.documents.length, 2);
      assert.equal(app1.documents[0].sha256, null, 'declared at apply time, file attached when received');
      // Under review → attach the received file → write to the applicant → decide.
      const underReview = ok(await call(pmSession, 'POST', `/rentals/applications/${app1.id}/status`, { status: 'under_review' }));
      assert.equal(underReview.review.status, 'under_review', 'the review step is tracked on the application record');
      const up = await fetch(base + '/files', { method: 'POST', headers: { authorization: `Bearer ${pmSession}`, 'content-type': 'application/pdf', 'x-file-name': 'pat-paystub.pdf' }, body: Buffer.from('%PDF-1.4 paystub (test bytes)') });
      const upJson: any = await up.json();
      const withDoc = ok(await call(pmSession, 'POST', `/rentals/applications/${app1.id}/documents`, { sha256: upJson.sha256, kind: 'proof_of_income', name: 'pat-paystub.pdf' }));
      assert.equal(withDoc.documents.find((d: any) => d.sha256 === upJson.sha256).kind, 'proof_of_income');
      const msg = ok(await call(pmSession, 'POST', `/rentals/applications/${app1.id}/messages`, { text: 'Thanks — we have your pay stub; one more form and you are complete.', deliver: 'email' }));
      assert.equal(msg.delivery.status, 'queued_no_transport', 'the applicant message is attempted and reported honestly');
      const decided = ok(await call(pmSession, 'POST', `/rentals/applications/${app1.id}/decision`, { decision: 'approved' }));
      assert.equal(decided.status, 'approved', 'a decision can be taken after review — Defect #35 flow complete');
      // A second applicant on the same property is independent (multiple applicants per property).
      const second = ok(await call(null, 'POST', `/rentals/listings/${listing.id}/apply`, { name: 'Jo Second', email: 'jo@applicant.demo', screeningConsent: true }));
      assert.notEqual(second.id, app1.id);
      const desk2 = ok(await call(pmSession, 'GET', `/rentals/listings/${listing.id}/applications`));
      assert.equal(desk2.applications.length, 2);
    });

    await t.test('desk + register pages carry the fixes (#32 map link, #37 join box, #38 open-lease, #33/#36 states)', async () => {
      const reg = await page('/rentals/register');
      assert.equal(reg.status, 200);
      assert.match(reg.html, /Have a resident or owner invite\?/, 'the emailed resident invite lands on a working join box — Defect #37');
      assert.match(reg.html, /resident-invite=/, 'the emailed link pre-fills the token');
      const desk = await page('/rentals/desk');
      assert.equal(desk.status, 200);
      assert.match(desk.html, /Verify on the map/, 'property rows link the address to its map — Defect #32');
      assert.match(desk.html, /City/, 'the property form has the city field — Defect #32');
      assert.match(desk.html, /Open lease/, 'leases and deadlines open the lease — Defects #36/#38');
      assert.match(desk.html, /No charges yet/, 'a never-charged lease is not shown as paid — Defect #36');
      assert.match(desk.html, /not syndicated to outside rental sites/, 'listing publication is stated in the desk — Defect #34');
      assert.match(desk.html, /Description — features, amenities/, 'the listing form has the description field — Defect #34');
      assert.match(desk.html, /Email delivery/, 'the team view shows whether an invite email left — Defect #39');
    });

    await t.test('#32 property: city and ZIP are stored, and the property carries a map link for address verification', async () => {
      assert.equal(prop.city, 'Tampa');
      assert.equal(prop.zip, '33614');
      assert.match(prop.mapUrl, /^https:\/\/www\.google\.com\/maps\/search\//, 'a Google Maps link for the full address');
      assert.match(decodeURIComponent(prop.mapUrl), /12 Maple St, Tampa, FL 33614/);
      const p2 = ok(await call(pmSession, 'POST', '/rentals/properties', { kind: 'single_family', name: 'No City House', address: '1 Nowhere Rd', state: 'FL' }));
      assert.equal(p2.city, null, 'city stays optional — older clients keep working');
    });
  } finally {
    await new Promise<void>((r) => a.server.close(() => r()));
  }
});
