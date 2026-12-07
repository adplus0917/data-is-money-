import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { createApp } from '../src/app.js';
import { MemoryStore } from '../src/store/memory.js';
import { addDays } from '../src/brain/dates.js';

process.env.NODE_ENV = 'test';
process.env.DESK_TOKENS = 'olga:olga-test-token-123456,jennifer:jen-test-token-1234567';
let server: Server; let base = '';
const future = (n: number) => addDays(new Date().toISOString().slice(0, 10), n);
const desk = { 'content-type': 'application/json', authorization: 'Bearer olga-test-token-123456' };
const json = { 'content-type': 'application/json' };

before(async () => {
  const app = await createApp({ store: new MemoryStore() });
  await new Promise<void>(r => { server = app.http.listen(0, () => r()); });
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
after(() => server.close());

test('inquiry gets a reference number and lands on the desk as new', async () => {
  const r = await fetch(`${base}/api/inquiries`, { method: 'POST', headers: json, body: JSON.stringify({ name: 'Ana Perez', email: 'ana@example.com', service: 'package', destination: 'Punta Cana', departDate: future(40), returnDate: future(47) }) });
  assert.equal(r.status, 201);
  const { reference } = await r.json();
  assert.match(reference, /^HTG-\d{4}-0001$/);
  const list = await (await fetch(`${base}/api/desk/inquiries?status=new`, { headers: desk })).json();
  assert.equal(list[0].reference, reference);
  const upd = await fetch(`${base}/api/desk/inquiries/${list[0].id}`, { method: 'PATCH', headers: desk, body: JSON.stringify({ status: 'quoted', advisorId: 'olga' }) });
  assert.equal((await upd.json()).status, 'quoted');
  const detail = await (await fetch(`${base}/api/desk/inquiries/${list[0].id}`, { headers: desk })).json();
  assert.equal(detail.events.length, 3);
});

test('bad inquiry is a 400 with a plain message', async () => {
  const r = await fetch(`${base}/api/inquiries`, { method: 'POST', headers: json, body: JSON.stringify({ name: 'x', email: 'not-an-email' }) });
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /email/);
});

test('desk requires a login', async () => {
  assert.equal((await fetch(`${base}/api/desk/inquiries`)).status, 401);
  assert.equal((await fetch(`${base}/api/desk/inquiries`, { headers: { authorization: 'Bearer wrong-token-wrong-token' } })).status, 401);
});

test('public search never exposes net fares, commission or margin', async () => {
  const r = await fetch(`${base}/api/search`, { method: 'POST', headers: json, body: JSON.stringify({ kind: 'package', origin: 'TPA', destination: 'PUJ', departDate: future(70), nights: 7, adults: 2, flexibility: '3' }) });
  assert.equal(r.status, 200);
  const text = await r.text();
  for (const secret of ['netAirUsd', 'commissionUsd', 'horizonMarginUsd', 'markupUsd', 'landCommissionRate', 'supplierName']) assert.ok(!text.includes(secret), secret);
  const body = JSON.parse(text);
  assert.ok(body.exact.length > 0);
  assert.equal(body.anySample, true);
  assert.match(body.sampleNotice, /Sample pricing/);
  for (const o of body.exact) {
    const b = o.breakdown;
    assert.ok(Math.abs(b.airUsd + b.stayUsd + b.transfersUsd + b.taxesUsd + b.feesUsd - o.totalUsd) < 0.02, 'breakdown adds up to total');
  }
});

test('desk search shows margin; portal price is recorded as real', async () => {
  const r = await (await fetch(`${base}/api/desk/search`, { method: 'POST', headers: desk, body: JSON.stringify({ kind: 'flight', origin: 'MIA', destination: 'CUN', departDate: future(50), nights: 5, adults: 2 }) })).json();
  assert.ok(r.exact[0].horizonMarginUsd > 0);
  const p = await fetch(`${base}/api/desk/portal-price`, { method: 'POST', headers: desk, body: JSON.stringify({ supplier: 'vacation_express', kind: 'package', origin: 'TPA', destination: 'CUN', departDate: future(50), nights: 7, product: 'Moon Palace Cancun', airUsd: 700, landUsd: 3100, transfersUsd: 60, taxesUsd: 250 }) });
  assert.equal(p.status, 201);
  const o = await p.json();
  assert.equal(o.isSample, false);
  assert.equal(o.enteredBy, 'olga');
  assert.equal(o.customerTotalUsd, 4110);
});

test('founding travelers list de-duplicates by email', async () => {
  const body = JSON.stringify({ name: 'Luis', email: 'Luis@Example.com' });
  assert.equal((await fetch(`${base}/api/founding-travelers`, { method: 'POST', headers: json, body })).status, 201);
  const again = await (await fetch(`${base}/api/founding-travelers`, { method: 'POST', headers: json, body })).json();
  assert.equal(again.alreadyOnList, true);
});

test('suppliers list shows each connector mode', async () => {
  const r = await (await fetch(`${base}/api/desk/suppliers`, { headers: desk })).json();
  assert.equal(r.suppliers.find((x: any) => x.id === 'alg_vax').mode, 'sample');
  assert.equal(r.suppliers.find((x: any) => x.id === 'pleasant').mode, 'off');
});

test('customer sign-in by email link, account page data, no margins exposed', async () => {
  // Inquiry creates the customer (CRM) automatically.
  await fetch(`${base}/api/inquiries`, { method: 'POST', headers: json, body: JSON.stringify({ name: 'Maria Lopez', email: 'maria@example.com', service: 'cruise' }) });
  const r = await (await fetch(`${base}/api/login`, { method: 'POST', headers: json, body: JSON.stringify({ email: 'maria@example.com' }) })).json();
  assert.match(r.message, /If this email/);
  // Unknown email gets the identical answer.
  const u = await (await fetch(`${base}/api/login`, { method: 'POST', headers: json, body: JSON.stringify({ email: 'nobody@example.com' }) })).json();
  assert.equal(u.message, r.message);
  // Take the link from the outbox (what the email would carry).
  const out = await (await fetch(`${base}/api/desk/outbox`, { headers: desk })).json();
  const mail = out.messages.find((m: any) => m.to === 'maria@example.com' && /sign-in/.test(m.subject));
  const link = new URL(mail.body.match(/https?:\/\/\S+/)[0]);
  const v = await fetch(`${base}${link.pathname}${link.search}`, { redirect: 'manual' });
  assert.equal(v.status, 302);
  assert.equal(v.headers.get('location'), '/account');
  const cookie = v.headers.get('set-cookie')!.split(';')[0];
  // Link works once only.
  const again = await fetch(`${base}${link.pathname}${link.search}`, { redirect: 'manual' });
  assert.equal(again.headers.get('location'), '/account?expired=1');
  const acct = await fetch(`${base}/api/account`, { headers: { cookie } });
  assert.equal(acct.status, 200);
  const text = await acct.text();
  assert.ok(!/margin|notes|tags/i.test(text), 'no desk-only fields');
  const a = JSON.parse(text);
  assert.equal(a.customer.email, 'maria@example.com');
  assert.equal(a.status.tier.id, 'explorer');
  assert.match(a.referralLink, /\?ref=HZ/);
  assert.equal(a.requests.length, 1);
  // Edit birthday; bad format refused.
  assert.equal((await fetch(`${base}/api/account`, { method: 'PATCH', headers: { ...json, cookie }, body: JSON.stringify({ birthday: '13-40' }) })).status, 400);
  assert.equal((await fetch(`${base}/api/account`, { method: 'PATCH', headers: { ...json, cookie }, body: JSON.stringify({ birthday: '07-14' }) })).status, 200);
  // Forged cookie rejected.
  assert.equal((await fetch(`${base}/api/account`, { headers: { cookie: cookie.replace(/=\d+\./, '=1.') } })).status, 401);
  // Cross-site write blocked.
  assert.equal((await fetch(`${base}/api/account`, { method: 'PATCH', headers: { ...json, cookie, origin: 'https://evil.example' }, body: '{}' })).status, 403);
});

test('desk CRM: book with dates, mark traveled, customer list shows tier and credit', async () => {
  const list = await (await fetch(`${base}/api/desk/inquiries`, { headers: desk })).json();
  const inq = list.find((i: any) => i.email === 'maria@example.com');
  const end = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
  const b = await (await fetch(`${base}/api/desk/bookings`, { method: 'POST', headers: desk, body: JSON.stringify({ inquiryId: inq.id, supplier: 'vacation_express', product: 'Riu Palace Punta Cana', customerTotalUsd: 4200, horizonMarginUsd: 420, travelStartDate: end, travelEndDate: end }) })).json();
  const t = await (await fetch(`${base}/api/desk/bookings/${b.id}/traveled`, { method: 'POST', headers: desk, body: '{}' })).json();
  assert.equal(t.posted[0].amountUsd, 42);
  const customers = await (await fetch(`${base}/api/desk/customers?q=maria`, { headers: desk })).json();
  assert.equal(customers[0].creditUsd, 42);
  assert.equal(customers[0].trips, 1);
  assert.equal(customers[0].tier, 'Explorer');
  assert.equal((await fetch(`${base}/api/desk/customers/${customers[0].id}/credit`, { method: 'POST', headers: desk, body: JSON.stringify({ amountUsd: 1000, note: 'x' }) })).status, 400);
});
