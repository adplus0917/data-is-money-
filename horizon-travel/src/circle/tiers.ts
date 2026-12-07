import type { CircleSettings, CircleTier } from '../settings.js';

/** Tier held at a given rolling 12-month booked spend. Tiers are sorted low -> high in settings. */
export function tierForSpend(s: CircleSettings, rollingSpendUsd: number): CircleTier {
  let held = s.tiers[0];
  for (const t of s.tiers) if (rollingSpendUsd >= t.minRollingSpendUsd) held = t;
  return held;
}

/** The next tier above the one held, and the spend still needed to reach it (null at the top). */
export function nextTier(s: CircleSettings, rollingSpendUsd: number): { tier: CircleTier; gapUsd: number } | null {
  const held = tierForSpend(s, rollingSpendUsd);
  const idx = s.tiers.findIndex(t => t.id === held.id);
  const next = s.tiers[idx + 1];
  return next ? { tier: next, gapUsd: Math.max(0, next.minRollingSpendUsd - rollingSpendUsd) } : null;
}

/** Points a booking earns: spend x the multiplier of the tier held BEFORE this booking. */
export function pointsForSpend(tier: CircleTier, spendUsd: number): number {
  return Math.floor(spendUsd * tier.pointsPerDollar);
}

export function addMonths(isoDate: string, months: number): string {
  const d = new Date(isoDate);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.toISOString();
}
