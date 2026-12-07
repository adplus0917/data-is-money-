import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { Settings } from '../settings.js';
import type { Store } from '../store/index.js';
import type { CrmCustomer, Customer } from '../types.js';
import { addMonths, nextTier, pointsForSpend, tierForSpend } from './tiers.js';

// ---- passwords & sessions (same bearer-token pattern as the desk) ----
export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${scryptSync(password, salt, 64).toString('hex')}`;
}
export function verifyPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(':');
  if (!salt || !hash) return false;
  const calc = scryptSync(password, salt, 64);
  const want = Buffer.from(hash, 'hex');
  return calc.length === want.length && timingSafeEqual(calc, want);
}
export function newSession(): { token: string; tokenHash: string } {
  const token = randomBytes(32).toString('hex');
  return { token, tokenHash: createHash('sha256').update(token).digest('hex') };
}
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export function newReferralCode(name: string): string {
  const base = name.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 6) || 'HTG';
  return `${base}-${randomBytes(3).toString('hex').toUpperCase()}`;
}

export interface AccountSummary {
  customer: Customer;
  pointsBalance: number;
  creditUsd: number;
  rollingSpendUsd: number;
  tier: { id: string; name: string; pointsPerDollar: number; benefits: string[] };
  next: { name: string; gapUsd: number } | null;
  pointsExpiringSoon: number;
  lastTripAt?: string | null;
}

/** Expire old points first, then read a fresh summary. Every read of points goes through here. */
export async function accountSummary(store: Store, settings: Settings, customer: Customer, now = new Date()): Promise<AccountSummary> {
  const nowIso = now.toISOString();
  await store.expirePoints(customer.id, nowIso);
  const st = await store.circleStats(customer.id, nowIso);
  const tier = tierForSpend(settings.circle, st.rollingSpendUsd);
  const next = nextTier(settings.circle, st.rollingSpendUsd);
  return {
    customer, pointsBalance: st.pointsBalance,
    creditUsd: Math.round(st.pointsBalance * settings.circle.pointValueUsd * 100) / 100,
    rollingSpendUsd: st.rollingSpendUsd,
    tier: { id: tier.id, name: tier.name, pointsPerDollar: tier.pointsPerDollar, benefits: tier.benefits },
    next: next ? { name: next.tier.name, gapUsd: Math.round(next.gapUsd * 100) / 100 } : null,
    pointsExpiringSoon: st.pointsExpiringSoon, lastTripAt: st.lastTripAt,
  };
}

/**
 * Credit a booked trip to a customer: earn points at the tier held BEFORE this booking,
 * then fire the one-time referral bonus (both sides) and the yearly Gold anniversary credit.
 */
export async function creditBooking(store: Store, settings: Settings, e: {
  customerId: number; amountUsd: number; bookingId?: number; note?: string;
}, now = new Date()): Promise<{ pointsEarned: number; tierBefore: string; referralPaid: boolean }> {
  const nowIso = now.toISOString();
  const customer = await store.getCustomerById(e.customerId);
  if (!customer) throw new Error('unknown customer');
  await store.expirePoints(customer.id, nowIso);
  const before = await store.circleStats(customer.id, nowIso);
  const tierBefore = tierForSpend(settings.circle, before.rollingSpendUsd);
  const points = pointsForSpend(tierBefore, e.amountUsd);
  const expiresAt = addMonths(nowIso, settings.circle.expiryMonths);
  await store.addLedgerCredit({
    customerId: customer.id, kind: 'earn', points, spendUsd: e.amountUsd, bookingId: e.bookingId,
    note: e.note ?? `Booked trip - ${tierBefore.name} rate ${tierBefore.pointsPerDollar} pts/$`, expiresAt,
  });

  // Referral bonus: the first time a referred customer books, BOTH sides get the bonus.
  let referralPaid = false;
  if (customer.referredBy && !(await store.hasLedgerKind(customer.id, 'referral'))) {
    const bonus = settings.circle.referralBonusPoints;
    await store.addLedgerCredit({ customerId: customer.id, kind: 'referral', points: bonus, note: 'Referral bonus - welcome trip booked', expiresAt });
    await store.addLedgerCredit({ customerId: customer.referredBy, kind: 'referral', points: bonus, note: `Referral bonus - ${customer.name} booked a first trip`, expiresAt });
    await store.addCustomerAlert(customer.id, `Referral bonus: ${bonus.toLocaleString()} points ($${(bonus * settings.circle.pointValueUsd).toFixed(0)} credit) added to your account.`);
    await store.addCustomerAlert(customer.referredBy, `Referral bonus: ${bonus.toLocaleString()} points added - ${customer.name} booked a first trip. Thank you!`);
    referralPaid = true;
  }

  // Gold anniversary credit: once per 12 months while Gold (or Circle) is held after a booking.
  const after = await store.circleStats(customer.id, nowIso);
  const tierAfter = tierForSpend(settings.circle, after.rollingSpendUsd);
  if (tierAfter.minRollingSpendUsd >= 25000) {
    const lastBonus = await store.lastLedgerKindAt(customer.id, 'bonus');
    const yearAgo = new Date(now); yearAgo.setUTCFullYear(yearAgo.getUTCFullYear() - 1);
    if (!lastBonus || lastBonus < yearAgo.toISOString()) {
      await store.addLedgerCredit({
        customerId: customer.id, kind: 'bonus', points: settings.circle.goldAnniversaryCreditPoints,
        note: `${tierAfter.name} anniversary credit`, expiresAt,
      });
      await store.addCustomerAlert(customer.id, `Anniversary credit: ${settings.circle.goldAnniversaryCreditPoints.toLocaleString()} points ($250) added - thank you for traveling with Horizon.`);
    }
  }
  return { pointsEarned: points, tierBefore: tierBefore.name, referralPaid };
}

/** The desk CRM list: tier, points, gaps, expiring points and dormancy for every customer. */
export async function buildCrm(store: Store, settings: Settings, now = new Date()): Promise<CrmCustomer[]> {
  const nowIso = now.toISOString();
  const yearAgo = new Date(now); yearAgo.setUTCFullYear(yearAgo.getUTCFullYear() - 1);
  const out: CrmCustomer[] = [];
  for (const c of await store.listCustomers()) {
    const s = await accountSummary(store, settings, c, now);
    out.push({
      ...c, rollingSpendUsd: s.rollingSpendUsd, tierId: s.tier.id, tierName: s.tier.name,
      pointsBalance: s.pointsBalance, pointsExpiringSoon: s.pointsExpiringSoon,
      nextTierName: s.next?.name ?? null, nextTierGapUsd: s.next?.gapUsd ?? null,
      lastTripAt: s.lastTripAt ?? null,
      dormant12mo: s.lastTripAt ? s.lastTripAt < yearAgo.toISOString() : c.createdAt < yearAgo.toISOString(),
    });
  }
  return out;
}
