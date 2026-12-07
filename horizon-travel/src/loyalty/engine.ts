import type { Booking, LedgerEntry } from '../types.js';
import type { LoyaltySettings, TierDef } from '../settings.js';

/**
 * Horizon Circle - pure rules, no database. Everything here is unit-tested.
 *
 * Status: completed (traveled) trips in a calendar year, by the date the trip ended.
 *         You keep the higher of this year's and last year's status.
 * Credit: posted after a trip is completed, as a % of what the customer paid, and never more than
 *         maxShareOfMarginPct of what Horizon actually earned on that booking - so the program pays for itself.
 */

const r2 = (n: number) => Math.round(n * 100) / 100;

export function qualifyingSpend(bookings: Booking[], year: number): number {
  return r2(bookings
    .filter(b => b.status === 'traveled' && b.travelEndDate && Number(b.travelEndDate.slice(0, 4)) === year)
    .reduce((sum, b) => sum + b.customerTotalUsd, 0));
}

export function tierForSpend(spend: number, tiers: TierDef[]): TierDef {
  let t = tiers[0];
  for (const x of tiers) if (spend >= x.minSpendUsd) t = x;
  return t;
}

export interface Status {
  tier: TierDef;
  spendThisYear: number;
  spendLastYear: number;
  heldFromLastYear: boolean;
  next?: { tier: TierDef; remainingUsd: number; progressPct: number };
}

export function status(bookings: Booking[], s: LoyaltySettings, today: string): Status {
  const year = Number(today.slice(0, 4));
  const spendThisYear = qualifyingSpend(bookings, year);
  const spendLastYear = qualifyingSpend(bookings, year - 1);
  const now = tierForSpend(spendThisYear, s.tiers);
  const held = tierForSpend(spendLastYear, s.tiers);
  const tier = held.minSpendUsd > now.minSpendUsd ? held : now;
  const idx = s.tiers.findIndex(t => t.id === now.id);
  const nextTier = s.tiers[idx + 1];
  return {
    tier, spendThisYear, spendLastYear, heldFromLastYear: tier.id !== now.id,
    next: nextTier ? {
      tier: nextTier,
      remainingUsd: r2(nextTier.minSpendUsd - spendThisYear),
      progressPct: Math.min(100, Math.round((spendThisYear / nextTier.minSpendUsd) * 100)),
    } : undefined,
  };
}

export function blockedSupplier(supplier: string, s: LoyaltySettings): boolean {
  return s.noCreditEarnOrRedeemSuppliers.some(x => supplier.split('+').includes(x));
}

/** Credit earned on one completed booking at the given tier. */
export function earnFor(b: Booking, tier: TierDef, s: LoyaltySettings): { amountUsd: number; reason: string } {
  if (blockedSupplier(b.supplier, s)) return { amountUsd: 0, reason: 'This cruise line does not allow travel credit; the trip still counts toward status.' };
  const paid = Math.max(0, b.customerTotalUsd - b.creditAppliedUsd);
  const byPct = paid * tier.creditPct / 100;
  const cap = Math.max(0, b.horizonMarginUsd) * s.maxShareOfMarginPct / 100;
  const amount = r2(Math.min(byPct, cap));
  return {
    amountUsd: amount,
    reason: byPct > cap ? `${tier.creditPct}% (${tier.name}), limited by the program cap on this trip` : `${tier.creditPct}% of $${paid.toLocaleString('en-US', { maximumFractionDigits: 0 })} (${tier.name})`,
  };
}

export function addMonths(date: string, months: number): string {
  const d = new Date(date + 'T00:00:00Z');
  const day = d.getUTCDate();
  d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d.toISOString().slice(0, 10);
}

export interface Balance {
  creditUsd: number;              // travel credit available today
  escapeUsd: number;              // Escape for Two available today
  expiringSoon: { amountUsd: number; expiresAt: string; pool: 'credit' | 'escape' }[];
}

const CREDIT_IN = new Set(['earn', 'referral', 'adjust']);

/**
 * Balance with expiry: credits are used oldest first; whatever is left of a credit after its
 * expiry date is gone. Negative adjustments are treated as uses.
 */
export function balance(ledger: LedgerEntry[], today: string, soonDays = 60): Balance {
  const sorted = [...ledger].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id - b.id);
  const pools: Record<'credit' | 'escape', { left: number; expiresAt: string | null }[]> = { credit: [], escape: [] };
  for (const e of sorted) {
    const pool = e.kind === 'escape' || e.kind === 'escape_used' ? 'escape' : 'credit';
    const at = e.createdAt.slice(0, 10);
    if ((CREDIT_IN.has(e.kind) || e.kind === 'escape') && e.amountUsd > 0) {
      pools[pool].push({ left: e.amountUsd, expiresAt: e.expiresAt ?? null });
      continue;
    }
    // A use: take from the oldest lots still valid on the day of use.
    let need = Math.abs(e.amountUsd);
    for (const lot of pools[pool]) {
      if (need <= 0) break;
      if (lot.expiresAt && lot.expiresAt < at) continue;
      const take = Math.min(lot.left, need);
      lot.left = r2(lot.left - take); need = r2(need - take);
    }
  }
  const live = (p: 'credit' | 'escape') => pools[p].filter(l => l.left > 0 && (!l.expiresAt || l.expiresAt >= today));
  const soonLimit = new Date(Date.parse(today + 'T00:00:00Z') + soonDays * 86_400_000).toISOString().slice(0, 10);
  const expiringSoon = (['credit', 'escape'] as const).flatMap(p => live(p)
    .filter(l => l.expiresAt && l.expiresAt <= soonLimit).map(l => ({ amountUsd: l.left, expiresAt: l.expiresAt!, pool: p })));
  return {
    creditUsd: r2(live('credit').reduce((s, l) => s + l.left, 0)),
    escapeUsd: r2(live('escape').reduce((s, l) => s + l.left, 0)),
    expiringSoon,
  };
}
