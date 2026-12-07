import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface Settings {
  company: { name: string; state: string; opening: string; email: string; phone: string };
  advisors: { id: string; name: string; languages: string[]; specialties: string[] }[];
  serviceStandard: { replyWithinBusinessHours: number; preDepartureReview: boolean; dayOfTravelContact: boolean };
  fees: { ticketingDomesticUsd: number; ticketingInternationalUsd: number; planningFeeUsd: number };
  airMarkup: { percent: number; floorUsd: number; ceilingUsd: number; premiumCabinsNeedAdvisorReview: boolean };
  channelPreference: { customerTotalToleranceUsd: number };
  flexibleDates: { minSavingToShowUsd: number; testMidweek: boolean; testShoulderWeeks: boolean };
  publicClaims: { showHistoricalAdvice: boolean };
  watchList: { kind: 'package' | 'flight'; origin: string; destination: string; label: string }[];
  loyalty: LoyaltySettings;
  account: { loginLinkMinutes: number; sessionDays: number };
}

export interface TierDef {
  id: string; name: string; minSpendUsd: number; creditPct: number;
  waiveTicketingFees: boolean; escapeForTwoUsd: number; perks: string[]; perksEs?: string[];
}
export interface LoyaltySettings {
  programName: string;
  tiers: TierDef[];
  maxShareOfMarginPct: number;
  creditExpiresMonths: number;
  escapeExpiresMonths: number;
  referralCreditUsd: number;
  maxManualAdjustUsd: number;
  noCreditEarnOrRedeemSuppliers: string[];
}

export function loadSettings(path = process.env.SETTINGS_FILE ?? join(process.cwd(), 'config', 'settings.json')): Settings {
  const raw = JSON.parse(readFileSync(path, 'utf8'));
  const s = raw as Settings;
  if (s.airMarkup.floorUsd > s.airMarkup.ceilingUsd) throw new Error('settings: airMarkup.floorUsd is above ceilingUsd');
  if (!s.advisors?.length) throw new Error('settings: at least one advisor is required');
  const t = s.loyalty?.tiers ?? [];
  if (!t.length || t[0].minSpendUsd !== 0) throw new Error('settings: loyalty.tiers must start with a tier at minSpendUsd 0');
  for (let i = 1; i < t.length; i++) if (t[i].minSpendUsd <= t[i - 1].minSpendUsd) throw new Error('settings: loyalty.tiers must go up in minSpendUsd');
  return s;
}
