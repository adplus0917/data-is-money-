import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSettings } from '../src/settings.js';
import { balance, earnFor, status, tierForSpend, addMonths } from '../src/loyalty/engine.js';
import { LoyaltyService } from '../src/loyalty/service.js';
import { MemoryStore } from '../src/store/memory.js';
import { Mailer } from '../src/mailer.js';
import type { Booking, LedgerEntry } from '../src/types.js';

process.env.NODE_ENV = 'test';
const s = loadSettings();
const L = s.loyalty;
const thisYear = new Date().getUTCFullYear();
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
const bk = (over: Partial<Booking>): Booking => ({ id: 1, createdAt: '', inquiryId: 1, customerId: 1, supplier: 'alg_vax', customerTotalUsd: 5000,
  horizonMarginUsd: 500, registeredInResortProgram: false, status: 'traveled', travelEndDate: `${thisYear}-01-10`, creditAppliedUsd: 0, ...over });

test('tiers by completed spend; status held through the next year', () => {
  assert.equal(tierForSpend(0, L.tiers).id, 'explorer');
  assert.equal(tierForSpend(10_000, L.tiers).id, 'voyager');
  assert.equal(tierForSpend(49_999, L.tiers).id, 'navigator');
  assert.equal(tierForSpend(50_000, L.tiers).id, 'horizon');
  const today = `${thisYear}-03-01`;
  const st = status([bk({ customerTotalUsd: 30_000, travelEndDate: `${thisYear - 1}-08-01` })], L, today);
  assert.equal(st.tier.id, 'navigator');
  assert.equal(st.heldFromLastYear, true);
  assert.equal(st.spendThisYear, 0);
  // Confirmed (not yet traveled) and cancelled trips do not count.
  const st2 = status([bk({ status: 'confirmed', customerTotalUsd: 60_000 }), bk({ status: 'cancelled', customerTotalUsd: 60_000 })], L, today);
  assert.equal(st2.tier.id, 'explorer');
  assert.equal(st2.next!.remainingUsd, 10_000);
});

test('credit = tier % of what the customer paid, capped by share of Horizon margin', () => {
  const explorer = L.tiers[0], navigator = L.tiers[2];
  assert.equal(earnFor(bk({}), explorer, L).amountUsd, 50);                              // 1% of 5,000
  assert.equal(earnFor(bk({}), navigator, L).amountUsd, 100);                            // 2%
  assert.equal(earnFor(bk({ horizonMarginUsd: 200 }), navigator, L).amountUsd, 70);      // capped at 35% of 200
  assert.equal(earnFor(bk({ creditAppliedUsd: 1000 }), explorer, L).amountUsd, 40);      // on the 4,000 actually paid
  assert.equal(earnFor(bk({ supplier: 'royal_caribbean' }), navigator, L).amountUsd, 0); // no-rebate cruise line
});

test('balance uses oldest credit first and drops expired credit', () => {
  const e = (id: number, createdAt: string, kind: LedgerEntry['kind'], amountUsd: number, expiresAt?: string): LedgerEntry =>
    ({ id, createdAt: createdAt + 'T12:00:00Z', customerId: 1, kind, amountUsd, expiresAt: expiresAt ?? null, note: '', actor: 't' });
  const ledger = [
    e(1, '2025-01-01', 'earn', 100, '2026-06-30'),
    e(2, '2025-06-01', 'earn', 50, '2027-06-01'),
    e(3, '2026-01-01', 'redeem', -80),
    e(4, '2026-02-01', 'escape', 1200, '2027-02-01'),
    e(5, '2026-03-01', 'escape_used', -1000),
  ];
  const b = balance(ledger, '2026-12-07');
  assert.equal(b.creditUsd, 50);   // 20 left of lot 1 expired on 2026-06-30
  assert.equal(b.escapeUsd, 200);
  assert.equal(balance(ledger, '2026-05-01').creditUsd, 70);
  assert.ok(balance(ledger, '2027-04-15').expiringSoon.some(x => x.pool === 'credit' && x.amountUsd === 50));
  assert.equal(addMonths('2026-01-31', 1), '2026-02-28');
});

async function setup() {
  const store = new MemoryStore();
  const svc = new LoyaltyService(store, s, new Mailer(store, { NODE_ENV: 'test' }));
  return { store, svc };
}
async function trip(store: MemoryStore, svc: LoyaltyService, customerId: number, total: number, margin: number, end = daysAgo(3), extra: Record<string, unknown> = {}) {
  const inq = await store.createInquiry({ service: 'package', name: 'x', email: 'x@x.com', language: 'en', adults: 2, children: 0, flexibility: 'exact', customerId });
  return svc.book({ inquiryId: inq.id, customerId, supplier: 'alg_vax', product: 'Moon Palace Cancun', customerTotalUsd: total, horizonMarginUsd: margin,
    registeredInResortProgram: true, travelEndDate: end, ...extra } as any, 'olga');
}

test('completed trip posts credit once; cannot post before the trip ends', async () => {
  const { store, svc } = await setup();
  const c = await svc.customerFor({ email: 'Ana@Example.com', name: 'Ana', language: 'en', source: 'inquiry' });
  assert.equal(c.email, 'ana@example.com');
  const id = await trip(store, svc, c.id, 6000, 600);
  const r = await svc.markTraveled(id, 'olga');
  assert.equal(r.posted[0].amountUsd, 60);
  await assert.rejects(() => svc.markTraveled(id, 'olga'), /already/);
  const future = await trip(store, svc, c.id, 3000, 300, new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10));
  await assert.rejects(() => svc.markTraveled(future, 'olga'), /not ended yet/);
  const sum = (await svc.summary(c.id))!;
  assert.equal(sum.balance.creditUsd, 60);
  assert.equal(sum.status.spendThisYear, 6000);
  assert.ok((await store.listOutbox()).some(m => m.to === 'ana@example.com' && /Welcome home/.test(m.subject)));
});

test('reaching Horizon status grants Escape for Two once a year', async () => {
  const { store, svc } = await setup();
  const c = await svc.customerFor({ email: 'big@x.com', name: 'Big', language: 'en', source: 'inquiry' });
  const a = await trip(store, svc, c.id, 30_000, 2700, `${thisYear}-01-05` < daysAgo(1) ? `${thisYear}-01-05` : daysAgo(2));
  await svc.markTraveled(a, 'olga');
  assert.equal((await svc.summary(c.id))!.balance.escapeUsd, 0);
  const b = await trip(store, svc, c.id, 25_000, 2200, daysAgo(1));
  const r = await svc.markTraveled(b, 'olga');
  assert.ok(r.posted.some(p => p.kind === 'escape' && p.amountUsd === 1200));
  const c2 = await trip(store, svc, c.id, 5_000, 450, daysAgo(1));
  const r2 = await svc.markTraveled(c2, 'olga');
  assert.ok(!r2.posted.some(p => p.kind === 'escape'), 'only once per year');
  const sum = (await svc.summary(c.id))!;
  assert.equal(sum.status.tier.id, 'horizon');
  assert.equal(sum.balance.escapeUsd, 1200);
});

test('using credit on a booking, cancelling gives it back; credit blocked on no-rebate cruise lines', async () => {
  const { store, svc } = await setup();
  const c = await svc.customerFor({ email: 'r@x.com', name: 'R', language: 'en', source: 'inquiry' });
  await svc.adjust(c.id, 200, 'Goodwill after delay', 'olga');
  await assert.rejects(() => svc.adjust(c.id, 500, 'too big', 'olga'), /Miguel/);
  await assert.rejects(() => trip(store, svc, c.id, 3000, 300, daysAgo(1), { creditAppliedUsd: 250 }), /only \$200/);
  await assert.rejects(() => trip(store, svc, c.id, 3000, 300, daysAgo(1), { creditAppliedUsd: 100, supplier: 'royal_caribbean' }), /cruise line/);
  const id = await trip(store, svc, c.id, 3000, 300, daysAgo(1), { creditAppliedUsd: 150 });
  assert.equal((await svc.summary(c.id))!.balance.creditUsd, 50);
  await svc.cancel(id);
  assert.equal((await svc.summary(c.id))!.balance.creditUsd, 200);
});

test('referral: both get credit when the referred customer completes a first trip', async () => {
  const { store, svc } = await setup();
  const ana = await svc.customerFor({ email: 'ana@x.com', name: 'Ana', language: 'en', source: 'inquiry' });
  const luis = await svc.customerFor({ email: 'luis@x.com', name: 'Luis', language: 'es', source: 'inquiry', referralCode: ana.referralCode });
  assert.equal(luis.referredBy, ana.id);
  const t1 = await trip(store, svc, luis.id, 4000, 400);
  await svc.markTraveled(t1, 'jennifer');
  assert.equal((await svc.summary(ana.id))!.balance.creditUsd, 100);
  assert.equal((await svc.summary(luis.id))!.balance.creditUsd, 100 + 40);
  const t2 = await trip(store, svc, luis.id, 4000, 400);
  await svc.markTraveled(t2, 'jennifer');
  assert.equal((await svc.summary(ana.id))!.balance.creditUsd, 100, 'referral pays once');
  // An existing customer cannot be re-pointed to a referrer.
  const again = await svc.customerFor({ email: 'ana@x.com', name: 'Ana', language: 'en', source: 'inquiry', referralCode: luis.referralCode });
  assert.equal(again.referredBy, null);
});

test('reminders: anniversary, expiring credit, close to next tier', async () => {
  const { store, svc } = await setup();
  const c = await svc.customerFor({ email: 'y@x.com', name: 'Yolanda', language: 'en', source: 'inquiry' });
  const t = await trip(store, svc, c.id, 8500, 800, daysAgo(340));
  await svc.markTraveled(t, 'olga');
  const today = new Date().toISOString().slice(0, 10);
  store.pushLedger({ id: 99, createdAt: daysAgo(700) + 'T00:00:00Z', customerId: c.id, kind: 'adjust', amountUsd: 40, expiresAt: new Date(Date.now() + 20 * 86_400_000).toISOString().slice(0, 10), note: 'old', actor: 't' });
  const kinds = (await svc.reminders(today)).filter(r => r.customerId === c.id).map(r => r.kind);
  assert.ok(kinds.includes('anniversary'), kinds.join());
  assert.ok(kinds.includes('expiring'), kinds.join());
  if (new Date(daysAgo(340)).getUTCFullYear() === new Date().getUTCFullYear()) assert.ok(kinds.includes('near_tier'), kinds.join());
});
