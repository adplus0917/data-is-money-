import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { createApp } from '../src/app.js';
import { MemoryStore } from '../src/store/memory.js';
import { addDays } from '../src/brain/dates.js';

process.env.DESK_TOKENS = 'olga:olga-test-token-123456,jennifer:jen-test-token-1234567';
let server: Server; let base = ''; let store: MemoryStore;
const future = (n: number) => addDays(new Date().toISOString().slice(0, 10), n);
const desk = { 'content-type': 'application/json', authorization: 'Bearer olga-test-token-123456' };
const json = { 'content-type': 'application/json' };
const auth = (token: string) => ({ 'content-type': 'application/json', authorization: 'Bearer ' + token });

async function register(name: string, email: string, referralCode?: string) {
  const r = await fetch(`${base}/api/circle/register`, { method: 'POST', headers: json, body: JSON.stringify({ name, email, password: 'traveler-pass-1', referralCode }) });
  assert.equal(r.status, 201, await r.clone().text().catch(() => ''));
  return r.json();
}
async function credit(customerId: number, amountUsd: number) {
  const r = await fetch(`${base}/api/desk/customers/${customerId}/credit`, { method: 'POST', headers: desk, body: JSON.stringify({ amountUsd }) });
  assert.equal(r.status, 201, await r.clone().text().catch(() => ''));
  return r.json();
}

before(async () => {
  store = new MemoryStore();
  const app = await createApp({ store });
  await new Promise<void>(r => { server = app.http.listen(0, () => r()); });
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
after(() => server.close());

test('circle: register, duplicate email rejected, login works, bad password rejected', async () => {
  const a = await register('Ana Referrer', 'ana.circle@example.com');
  assert.equal(a.summary.tier.id, 'member');
  assert.equal(a.summary.pointsBalance, 0);
  assert.match(a.summary.customer.referralCode, /^ANAREF-/);
  const dup = await fetch(`${base}/api/circle/register`, { method: 'POST', headers: json, body: JSON.stringify({ name: 'Ana Two', email: 'ANA.CIRCLE@example.com', password: 'traveler-pass-1' }) });
  assert.equal(dup.status, 400);
  const bad = await fetch(`${base}/api/circle/login`, { method: 'POST', headers: json, body: JSON.stringify({ email: 'ana.circle@example.com', password: 'wrong-password' }) });
  assert.equal(bad.status, 400);
  const ok = await fetch(`${base}/api/circle/login`, { method: 'POST', headers: json, body: JSON.stringify({ email: 'ana.circle@example.com', password: 'traveler-pass-1' }) });
  assert.equal(ok.status, 200);
  const noAuth = await fetch(`${base}/api/circle/me`);
  assert.equal(noAuth.status, 401);
});

test('circle: tier math - earn at the tier held before each booking, progress to next tier', async () => {
  const a = await register('Tier Tester', 'tier@example.com');
  const id = a.summary.customer.id; const tok = auth(a.token);
  let c = await credit(id, 4000);
  assert.equal(c.pointsEarned, 4000); // Member 1 pt/$
  c = await credit(id, 6000);
  assert.equal(c.pointsEarned, 6000); // still Member rate - tier is read before the booking
  let me = await (await fetch(`${base}/api/circle/me`, { headers: tok })).json();
  assert.equal(me.tier.id, 'silver'); // $10,000 rolling spend reached
  assert.equal(me.pointsBalance, 10000);
  assert.equal(me.creditUsd, 100);
  assert.equal(me.next.name, 'Gold');
  assert.equal(me.next.gapUsd, 15000);
  c = await credit(id, 100);
  assert.equal(c.pointsEarned, 125); // Silver 1.25 pts/$
  me = await (await fetch(`${base}/api/circle/me`, { headers: tok })).json();
  assert.equal(me.rollingSpendUsd, 10100);
  assert.equal(me.next.gapUsd, 14900);
});

test('circle: referral bonus pays BOTH sides once, on the referred customer first booking', async () => {
  const a = await register('Ref Source', 'refsrc@example.com');
  const code = a.summary.customer.referralCode;
  const b = await register('Ref Friend', 'reffriend@example.com', code);
  const badRef = await fetch(`${base}/api/circle/register`, { method: 'POST', headers: json, body: JSON.stringify({ name: 'X', email: 'x1@example.com', password: 'traveler-pass-1', referralCode: 'NOPE-000000' }) });
  assert.equal(badRef.status, 400);
  await credit(b.summary.customer.id, 500);
  const bMe = await (await fetch(`${base}/api/circle/me`, { headers: auth(b.token) })).json();
  assert.equal(bMe.pointsBalance, 500 + 10000); // trip points + $100 referral credit
  const aMe = await (await fetch(`${base}/api/circle/me`, { headers: auth(a.token) })).json();
  assert.equal(aMe.pointsBalance, 10000);
  await credit(b.summary.customer.id, 500); // second booking: no second bonus
  const bMe2 = await (await fetch(`${base}/api/circle/me`, { headers: auth(b.token) })).json();
  assert.equal(bMe2.pointsBalance, 500 + 10000 + 500);
});

test('circle: Gold anniversary credit fires once when Gold is reached', async () => {
  const g = await register('Gold Getter', 'gold@example.com');
  const c = await credit(g.summary.customer.id, 25000);
  assert.equal(c.pointsEarned, 25000);
  const me = await (await fetch(`${base}/api/circle/me`, { headers: auth(g.token) })).json();
  assert.equal(me.tier.id, 'gold');
  assert.equal(me.pointsBalance, 25000 + 25000); // trip points + $250 anniversary credit
  await credit(g.summary.customer.id, 100);
  const me2 = await (await fetch(`${base}/api/circle/me`, { headers: auth(g.token) })).json();
  assert.equal(me2.pointsBalance, 50000 + 150); // Gold rate 1.5 on $100, no second anniversary credit
});

test('circle: points expire 24 months after earning', async () => {
  const e = await register('Expiry Tester', 'expiry@example.com');
  const id = e.summary.customer.id;
  await store.addLedgerCredit({ customerId: id, kind: 'earn', points: 700, spendUsd: 700, expiresAt: new Date(Date.now() - 86400000).toISOString() });
  await store.addLedgerCredit({ customerId: id, kind: 'earn', points: 300, spendUsd: 300, expiresAt: new Date(Date.now() + 30 * 86400000).toISOString() });
  const me = await (await fetch(`${base}/api/circle/me`, { headers: auth(e.token) })).json();
  assert.equal(me.pointsBalance, 300);
  const ledger = await (await fetch(`${base}/api/circle/ledger`, { headers: auth(e.token) })).json();
  assert.ok(ledger.some((l: any) => l.kind === 'expire' && l.points === -700));
});

test('circle: desk adjust redeems oldest points first and refuses overdraft', async () => {
  const u = await register('Adjust Tester', 'adjust@example.com');
  const id = u.summary.customer.id;
  await credit(id, 1000);
  const r = await fetch(`${base}/api/desk/customers/${id}/adjust`, { method: 'POST', headers: desk, body: JSON.stringify({ points: -400, kind: 'redeem', note: 'Applied to booking' }) });
  assert.equal(r.status, 201);
  assert.equal((await r.json()).pointsBalance, 600);
  const over = await fetch(`${base}/api/desk/customers/${id}/adjust`, { method: 'POST', headers: desk, body: JSON.stringify({ points: -99999 }) });
  assert.equal(over.status, 400);
});

test('circle: saved searches save, list and delete; CRM shows tier, gap and dormancy', async () => {
  const u = await register('Saver Tester', 'saver@example.com');
  const tok = auth(u.token);
  const s = await fetch(`${base}/api/circle/searches`, { method: 'POST', headers: tok, body: JSON.stringify({ kind: 'package', origin: 'TPA', destination: 'PUJ', departDate: future(60), nights: 7, adults: 2 }) });
  assert.equal(s.status, 201);
  const saved = await s.json();
  const list = await (await fetch(`${base}/api/circle/searches`, { headers: tok })).json();
  assert.equal(list.length, 1);
  assert.equal(list[0].params.destination, 'PUJ');
  const del = await fetch(`${base}/api/circle/searches/${saved.id}`, { method: 'DELETE', headers: tok });
  assert.equal(del.status, 200);
  assert.equal((await (await fetch(`${base}/api/circle/searches`, { headers: tok })).json()).length, 0);

  await credit(u.summary.customer.id, 12000);
  const crm = await (await fetch(`${base}/api/desk/customers`, { headers: desk })).json();
  const row = crm.find((c: any) => c.email === 'saver@example.com');
  assert.ok(row, 'customer appears in CRM');
  assert.equal(row.tierId, 'silver');
  assert.equal(row.pointsBalance, 12000);
  assert.equal(row.nextTierName, 'Gold');
  assert.equal(row.nextTierGapUsd, 13000);
  assert.equal(row.dormant12mo, false);
});

test('circle: program endpoint publishes the tiers and the free-trip Circle reward', async () => {
  const p = await (await fetch(`${base}/api/circle/program`)).json();
  assert.equal(p.pointsPerCreditDollar, 100);
  assert.equal(p.referralBonusUsd, 100);
  const circle = p.tiers.find((t: any) => t.id === 'circle');
  assert.equal(circle.pointsPerDollar, 2);
  assert.ok(circle.benefits.some((b: string) => /free trip for two/i.test(b)));
});
