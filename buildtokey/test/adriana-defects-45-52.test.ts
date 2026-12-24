// Adriana Ortega's Rentals testing feedback, Dec 23 2026, 11:04 AM ET —
// Defects #45–52 (question map, Rentals section). Each block pins one
// defect's fix. Test env has NO mail transport configured, so email is
// asserted through the outbox and the honest-delivery contract, as in the
// #32–39 batch. Defect #47 is pinned to Miguel's parked-payments decision:
// Zelle instructions + a resident report + a manager confirmation — a
// report alone never moves the balance, and no card processor exists.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';

const ADMIN = 'test-admin-key-0123456789';

test('Adriana defects #45–52 (Dec 23 2026)', async (t) => {
  delete process.env.NOTIFY_WEBHOOK_URL;
  const dir = mkdtempSync(join(tmpdir(), 'btk-adriana4552-'));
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
  const upload = async (key: string, name: string, bytes: string) => {
    const res = await fetch(base + '/files', { method: 'POST', headers: { authorization: `Bearer ${key}`, 'x-file-name': name, 'content-type': 'text/plain' }, body: bytes });
    const j: any = await res.json(); assert.ok(res.status < 300, `upload ${res.status} ${JSON.stringify(j)}`); return j;
  };
  const rawGet = async (key: string, path: string) => {
    const res = await fetch(base + path, { headers: { authorization: `Bearer ${key}` } });
    return { status: res.status, text: await res.text() };
  };
  const ok = (r: { status: number; json: any }, msg = '') => { assert.ok(r.status < 300, `${msg} ${r.status} ${JSON.stringify(r.json)}`); return r.json; };
  const day = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

  try {
    let pmSession = '', prop: any, unitId = '', lease: any, samKey = '', inviteToken = '';
    let prop2: any, patKey = '';

    await t.test('setup: PM company, two properties, two residents joined by invite', async () => {
      const pm = ok(await call(null, 'POST', '/rentals/register', { company: 'Coastal Pointe Realty', contactName: 'Adriana Ortega', email: 'adriana@pm.demo', phone: '813-555-0100', password: 'adriana password 1', acceptTerms: true }));
      assert.ok(pm.apiKey);
      pmSession = ok(await call(null, 'POST', '/auth/login', { email: 'adriana@pm.demo', password: 'adriana password 1' })).sessionToken;
      prop = ok(await call(pmSession, 'POST', '/rentals/properties', { kind: 'single_family', name: 'Maple House', address: '12 Maple St', city: 'Tampa', zip: '33614', state: 'FL' }));
      unitId = prop.units[0].id;
      const start = new Date(); start.setUTCDate(1); const startOn = start.toISOString().slice(0, 10);
      lease = ok(await call(pmSession, 'POST', `/rentals/units/${unitId}/leases`, { residents: [{ name: 'Sam Cruz', email: 'sam@renter.demo' }], startOn, endOn: day(300), rentCents: 1800_00, dueDay: 1, depositCents: 1800_00, depositReceivedOn: day(-1), depositHolding: 'Separate account, Example Bank' }));
      const inv = ok(await call(pmSession, 'POST', `/rentals/properties/${prop.id}/invites`, { email: 'sam@renter.demo', role: 'resident', leaseId: lease.id }));
      inviteToken = inv.token;
      samKey = ok(await call(null, 'POST', `/rentals/invites/${inviteToken}/accept`, { name: 'Sam Cruz', password: 'resident password 1', acceptTerms: true })).token;
      // A second property with its own resident — the scoping control for #49/#50.
      prop2 = ok(await call(pmSession, 'POST', '/rentals/properties', { kind: 'single_family', name: 'Oak House', address: '9 Oak Ave', city: 'Tampa', zip: '33614', state: 'FL' }));
      const lease2 = ok(await call(pmSession, 'POST', `/rentals/units/${prop2.units[0].id}/leases`, { residents: [{ name: 'Pat Reed', email: 'pat@renter.demo' }], startOn, rentCents: 1500_00, dueDay: 1 }));
      const inv2 = ok(await call(pmSession, 'POST', `/rentals/properties/${prop2.id}/invites`, { email: 'pat@renter.demo', role: 'resident', leaseId: lease2.id }));
      patKey = ok(await call(null, 'POST', `/rentals/invites/${inv2.token}/accept`, { name: 'Pat Reed', password: 'resident password 2', acceptTerms: true })).token;
    });

    await t.test('#45 the invitation email names the Join your home form, and the register page leads with it from an invite link', async () => {
      const outbox: any = a.db.prepare("SELECT body FROM notification_outbox WHERE channel = 'email' AND to_addr = 'sam@renter.demo' ORDER BY created_at DESC").get();
      assert.ok(outbox, 'the invite email was attempted');
      assert.match(outbox.body, /Join your home/, 'the email names the resident form');
      assert.match(outbox.body, /comes first|form FIRST/, 'the email tells the resident the form comes first');
      const reg = await page('/rentals/register');
      assert.equal(reg.status, 200);
      assert.match(reg.html, /id="resident-join"/, 'the resident section is its own block');
      assert.match(reg.html, /Join your home — Have a resident or owner invite\?/, 'the resident section leads with its own heading');
      assert.match(reg.html, /insertBefore\(rj/, 'an invite link moves the resident section to the top');
      assert.match(reg.html, /Join your home — you were invited as a resident or owner/, 'the page title becomes the resident join');
    });

    await t.test('#46 the resident can open and review the lease document; a stranger cannot', async () => {
      const up = await upload(pmSession, 'signed-lease.txt', 'SIGNED LEASE — Maple House, Sam Cruz, $1800/month');
      const attached = ok(await call(pmSession, 'POST', `/rentals/leases/${lease.id}/document`, { sha256: up.sha256, name: 'signed-lease.txt' }));
      assert.equal(attached.document.name, 'signed-lease.txt');
      const view = ok(await call(samKey, 'GET', `/rentals/leases/${lease.id}`));
      assert.equal(view.document.name, 'signed-lease.txt', 'the resident sees the document on their lease');
      assert.deepEqual(view.residents.map((r: any) => r.name), ['Sam Cruz'], 'and the lease terms: who is on it');
      assert.equal(view.depositHeldCents, 1800_00);
      const doc = await rawGet(samKey, `/rentals/leases/${lease.id}/document/content`);
      assert.equal(doc.status, 200, 'the resident opens the document itself');
      assert.match(doc.text, /SIGNED LEASE — Maple House/);
      const stranger = await rawGet(patKey, `/rentals/leases/${lease.id}/document/content`);
      assert.equal(stranger.status, 404, 'a resident of another property gets the same 404 as a lease they cannot see');
      assert.equal((await call(patKey, 'GET', `/rentals/leases/${lease.id}`)).status, 404);
    });

    await t.test('#47 pay rent, parked on Zelle: instructions, a resident report, and only the manager\u2019s confirmation moves the balance', async () => {
      const ins = ok(await call(pmSession, 'POST', `/rentals/properties/${prop.id}/payment-instructions`, { zelleHandle: 'rent@pm.demo', zelleName: 'Coastal Pointe Realty', note: 'Put your unit number in the memo.' }));
      assert.equal(ins.paymentInstructions.method, 'zelle');
      ok(await call(pmSession, 'POST', `/rentals/leases/${lease.id}/charges`, { amountCents: 1800_00, memo: 'Move-in: first month rent' }));
      const pay = ok(await call(samKey, 'GET', `/rentals/leases/${lease.id}/pay`));
      assert.equal(pay.instructions.zelleHandle, 'rent@pm.demo', 'the resident sees where to send rent');
      assert.equal(pay.balanceCents, 1800_00);
      const rep = ok(await call(samKey, 'POST', `/rentals/leases/${lease.id}/payments/report`, { amountCents: 1800_00, sentOn: day(0), reference: 'ZELLE-991' }));
      assert.equal(rep.report.status, 'reported');
      assert.equal(rep.balanceCents, 1800_00, 'a report alone never moves the balance — BuildToKey does not hold the money');
      assert.equal((await call(samKey, 'POST', `/rentals/leases/${lease.id}/payments/reports/${rep.report.id}/confirm`, {})).status, 403, 'a resident cannot confirm their own payment (on the lease, wrong seat — the codebase\u2019s 403)');
      const conf = ok(await call(pmSession, 'POST', `/rentals/leases/${lease.id}/payments/reports/${rep.report.id}/confirm`, {}));
      assert.equal(conf.report.status, 'confirmed');
      assert.equal(conf.balanceCents, 0, 'the confirmation posts the payment onto the ledger');
      const lv = ok(await call(pmSession, 'GET', `/rentals/leases/${lease.id}`));
      assert.ok(lv.ledger.some((x: any) => x.kind === 'payment' && x.memo === 'Payment (zelle)'), 'the ledger entry says how it was paid');
      assert.equal((await call(pmSession, 'POST', `/rentals/leases/${lease.id}/payments/reports/${rep.report.id}/confirm`, {})).status, 409, 'a confirmed report cannot be confirmed twice');
      const rep2 = ok(await call(samKey, 'POST', `/rentals/leases/${lease.id}/payments/report`, { amountCents: 50_00, reference: 'WRONG-AMOUNT' }));
      const rej = ok(await call(pmSession, 'POST', `/rentals/leases/${lease.id}/payments/reports/${rep2.report.id}/reject`, { reason: 'Amount does not match what arrived' }));
      assert.equal(rej.report.status, 'rejected');
      assert.equal(rej.balanceCents, 0, 'a rejected report never touches the ledger');
      // Miguel's rail rule (Dec 24 2026): bank rails only — a card method is
      // refused outright (chargebacks hand the money back), and the model
      // already carries the other bank rails the live link will plug into.
      const card = await call(pmSession, 'POST', `/rentals/properties/${prop.id}/payment-instructions`, { method: 'card', handle: 'x' });
      assert.equal(card.status, 400);
      assert.match(card.json.error, /Cards are not accepted/, 'the refusal says why');
      const ach = ok(await call(pmSession, 'POST', `/rentals/properties/${prop2.id}/payment-instructions`, { method: 'ach', handle: 'Coastal Pointe Realty — ACH instructions on file', name: 'Coastal Pointe Realty' }));
      assert.equal(ach.paymentInstructions.method, 'ach', 'ACH instructions store on the same record — the later rail link needs no rework');
    });

    await t.test('#48 the resident creates and updates their own profile', async () => {
      const before = ok(await call(samKey, 'GET', '/rentals/profile'));
      assert.equal(before.name, 'Sam Cruz');
      assert.deepEqual(before.vehicles, []);
      const saved = ok(await call(samKey, 'PUT', '/rentals/profile', { name: 'Sam Cruz', phone: '+1 813 555 0199', preferredContact: 'text',
        emergencyContact: { name: 'Ana Cruz', phone: '813-555-0110', relation: 'Sister' },
        vehicles: [{ make: 'Toyota', model: 'Camry', plate: 'FL-1234', color: 'Silver' }],
        pets: [{ kind: 'Dog', name: 'Rocky', breed: 'Lab', weight: '60 lb' }] }));
      assert.equal(saved.phone, '+18135550199');
      assert.equal(saved.emergencyContact.name, 'Ana Cruz');
      assert.equal(saved.vehicles[0].plate, 'FL-1234');
      assert.equal(saved.pets[0].name, 'Rocky');
      assert.equal(saved.preferredContact, 'text');
      const again = ok(await call(samKey, 'GET', '/rentals/profile'));
      assert.equal(again.emergencyContact.phone, '813-555-0110', 'the profile persists on the account');
      assert.equal((await call(samKey, 'PUT', '/rentals/profile', { preferredContact: 'pigeon' })).status, 400, 'a bad contact preference is refused');
    });

    await t.test('#49 announcements: the manager posts to one property; only its residents read them', async () => {
      const ann = ok(await call(pmSession, 'POST', `/rentals/properties/${prop.id}/announcements`, { title: 'Office closed for the holiday', body: 'Our office is closed Dec 25. Emergencies: call the maintenance line.', kind: 'announcement', expiresOn: day(10) }));
      assert.ok(ann.id.startsWith('ann_'));
      const mine = ok(await call(samKey, 'GET', `/rentals/properties/${prop.id}/announcements`));
      assert.equal(mine.announcements.length, 1);
      assert.equal(mine.announcements[0].title, 'Office closed for the holiday');
      assert.equal((await call(patKey, 'GET', `/rentals/properties/${prop.id}/announcements`)).status, 404, 'another property\u2019s resident cannot read them');
      const alert = ok(await call(pmSession, 'POST', `/rentals/properties/${prop.id}/announcements`, { title: 'Water shutoff Tuesday', body: 'Water off 9 AM–12 PM Tuesday for repairs.', kind: 'alert' }));
      assert.equal(alert.kind, 'alert');
      ok(await call(pmSession, 'DELETE', `/rentals/announcements/${ann.id}`));
      const after = ok(await call(samKey, 'GET', `/rentals/properties/${prop.id}/announcements`));
      assert.deepEqual(after.announcements.map((x: any) => x.id), [alert.id], 'a removed announcement is gone for residents');
    });

    await t.test('#50 HOA: the manager keeps it per property; a resident reads only their own property\u2019s HOA', async () => {
      const set = ok(await call(pmSession, 'POST', `/rentals/properties/${prop.id}/hoa`, { name: 'Maple Grove HOA', contactName: 'HOA Office', email: 'hoa@maplegrove.demo', phone: '813-555-0140', duesCents: 250_00, duesPeriod: 'monthly', rules: 'No parking on the grass.' }));
      assert.equal(set.hoa.name, 'Maple Grove HOA');
      const mine = ok(await call(samKey, 'GET', `/rentals/properties/${prop.id}/hoa`));
      assert.equal(mine.hoa.duesCents, 250_00);
      assert.match(mine.hoa.rules, /No parking/);
      assert.equal((await call(patKey, 'GET', `/rentals/properties/${prop.id}/hoa`)).status, 404, 'another property\u2019s resident cannot read this HOA');
      const none = ok(await call(patKey, 'GET', `/rentals/properties/${prop2.id}/hoa`));
      assert.equal(none.hoa, null, 'a property with no HOA posted says so plainly');
      const view = ok(await call(pmSession, 'GET', `/rentals/properties/${prop.id}`));
      assert.equal(view.hoa.name, 'Maple Grove HOA', 'the HOA rides on the property record the desk renders');
    });

    let reqId = '';
    await t.test('#51 the submission captures photos and availability, and the resident can add to both after sending', async () => {
      const photo = await upload(samKey, 'leak.jpg', 'JPEG-BYTES-LEAK');
      const created = ok(await call(samKey, 'POST', `/rentals/units/${unitId}/requests`, { category: 'plumbing', description: 'Kitchen sink leaking under the cabinet', photoShas: [photo.sha256], availability: 'Weekdays after 5 PM' }));
      reqId = created.id;
      assert.deepEqual(created.photos, [photo.sha256]);
      assert.equal(created.availability, 'Weekdays after 5 PM');
      const pmList = ok(await call(pmSession, 'GET', '/rentals/requests'));
      const seen = pmList.requests.find((r: any) => r.id === reqId);
      assert.equal(seen.availability, 'Weekdays after 5 PM', 'the manager sees when the resident can be home');
      assert.equal(seen.photos.length, 1, 'and the resident\u2019s photos');
      const photo2 = await upload(samKey, 'leak2.jpg', 'JPEG-BYTES-LEAK-2');
      const added = ok(await call(samKey, 'POST', `/rentals/requests/${reqId}/photos`, { photoShas: [photo2.sha256] }));
      assert.equal(added.photos.length, 2, 'photos can be added after submission');
      const moved = ok(await call(samKey, 'POST', `/rentals/requests/${reqId}/availability`, { availability: 'Saturday morning instead' }));
      assert.equal(moved.availability, 'Saturday morning instead', 'availability can be corrected');
    });

    await t.test('#52 the manager tracks the request end to end: status, schedule, internal notes (hidden from the resident), portal messages, close', async () => {
      const noted = ok(await call(pmSession, 'POST', `/rentals/requests/${reqId}/notes`, { text: 'Gate code 4417 — internal only' }));
      assert.equal(noted.tracking.internalNotes.length, 1, 'the manager\u2019s view carries the note');
      const resList = ok(await call(samKey, 'GET', '/rentals/requests'));
      const resSeen = resList.requests.find((r: any) => r.id === reqId);
      assert.ok(!JSON.stringify(resSeen).includes('Gate code'), 'the internal note never reaches the resident\u2019s view');
      assert.equal((await call(pmSession, 'POST', `/rentals/requests/${reqId}/track`, { status: 'scheduled' })).status, 400, 'scheduling needs the visit date');
      const sched = ok(await call(pmSession, 'POST', `/rentals/requests/${reqId}/track`, { status: 'scheduled', scheduledOn: day(3), window: '9 AM–12 PM' }));
      assert.equal(sched.trackingStatus, 'scheduled');
      assert.equal(sched.tracking.schedule.on, day(3));
      assert.equal(sched.tracking.history.length, 1, 'every tracking change is kept in the history');
      assert.equal((await call(pmSession, 'POST', `/rentals/requests/${reqId}/track`, { status: 'completed_closed' })).status, 409, 'a request is Completed/Closed only when the work is done or it is closed');
      const said = ok(await call(pmSession, 'POST', `/rentals/requests/${reqId}/messages`, { text: 'We will be there Saturday morning.' }));
      assert.equal(said.delivery, null, 'a portal message is recorded in the portal — no email is claimed');
      const back = ok(await call(samKey, 'POST', `/rentals/requests/${reqId}/messages`, { text: 'Saturday works, thank you.' }));
      assert.equal(back.tracking.messages.length, 2, 'the thread runs both ways through the portal');
      assert.deepEqual(back.tracking.messages.map((x: any) => x.from), ['manager', 'resident']);
      const prog = ok(await call(pmSession, 'POST', `/rentals/requests/${reqId}/track`, { status: 'in_progress' }));
      assert.equal(prog.trackingStatus, 'in_progress');
      const closed = ok(await call(pmSession, 'POST', `/rentals/requests/${reqId}/close`, { reason: 'Duplicate of the phone report' }));
      assert.equal(closed.status, 'cancelled');
      assert.equal(closed.trackingStatus, 'completed_closed', 'submission through completion is tracked to the end');
    });

    await t.test('the desk page carries the new resident and manager surfaces', async () => {
      const desk = await page('/rentals/desk');
      assert.equal(desk.status, 200);
      for (const marker of ['My profile', 'Pay rent', 'Community announcements', 'Homeowners association (HOA)', 'Manage requests', 'When can you be home', 'Announcements & HOA, per property'])
        assert.ok(desk.html.includes(marker), `the desk renders: ${marker}`);
    });
  } finally {
    a.server.close();
  }
});
