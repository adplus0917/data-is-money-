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
  circle: CircleSettings;
}

export interface CircleTier {
  id: 'member' | 'silver' | 'gold' | 'circle';
  name: string;
  minRollingSpendUsd: number;   // rolling 12-month booked spend needed to hold the tier
  pointsPerDollar: number;
  benefits: string[];
}

export interface CircleSettings {
  pointValueUsd: number;         // 100 points = $1 of travel credit -> 0.01
  expiryMonths: number;          // points expire this many months after earning
  referralBonusPoints: number;   // to EACH side when a referred customer books (10000 = $100)
  goldAnniversaryCreditPoints: number; // granted once per 12 months while Gold is held (25000 = $250)
  tiers: CircleTier[];
}

export function loadSettings(path = process.env.SETTINGS_FILE ?? join(process.cwd(), 'config', 'settings.json')): Settings {
  const raw = JSON.parse(readFileSync(path, 'utf8'));
  const s = raw as Settings;
  if (s.airMarkup.floorUsd > s.airMarkup.ceilingUsd) throw new Error('settings: airMarkup.floorUsd is above ceilingUsd');
  if (!s.advisors?.length) throw new Error('settings: at least one advisor is required');
  return s;
}
