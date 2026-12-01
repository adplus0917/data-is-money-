// Two gates every request passes after login:
//  1. Consent in the code — no use of the platform without accepted terms.
//  2. Tier enforcement on the server — Builder / Pro / Full (the subscription
//     prices themselves are Miguel's decision and live outside the code).

import { one, type DB } from './db.ts';
import { HttpError, type Auth } from './http.ts';

export const TERMS_VERSION = '2026-11-29';
// aggregate_data: opt-in to de-identified, aggregated data products (never identity, never a single home).
export const CONSENT_KEYS = ['platform_terms', 'brain_learning', 'photo_storage', 'home_record_sharing', 'aggregate_data'] as const;
export type ConsentKey = (typeof CONSENT_KEYS)[number];

// 'free' sits under Builder: same tools as Builder, with admin-set limits (projects, storage).
export const TIERS = ['free', 'builder', 'pro', 'full'] as const;
export type Tier = (typeof TIERS)[number];

const FREE_OF_CONSENT = [/^\/me$/, /^\/consents$/, /^\/health$/, /^\/public\//, /^\/export$/];

const TIER_RULES: Array<[RegExp, Tier]> = [
  // The back end starts at Builder: permitting and the engineer stage.
  [/^\/projects\/[^/]+\/(approve|permit-package.*|seal-requests|seals|products|energy-check|permit-route)$/, 'builder'],
  [/^\/agent/, 'full'],
  [/^\/projects\/[^/]+\/loans/, 'full'],
  [/^\/loans/, 'full'],
  [/^\/brain/, 'full'],
  [/^\/projects\/[^/]+\/(suggestions|handoff)$/, 'full'],
  [/^\/handoffs/, 'full'],
  [/^\/homes/, 'full'],
  [/^\/warranty/, 'full'],
  [/^\/projects\/[^/]+\/(liens.*|lien-waivers.*|watch|close-out)$/, 'full'],
  [/^\/(liens|lien-waivers)\//, 'full'],
  [/^\/brain\/benchmarks/, 'full'],
  [/^\/projects\/[^/]+\/(design\/.*|renders.*)$/, 'builder'],
  [/^\/lend\/(?!status$)/, 'full'],
  [/^\/projects\/[^/]+\/(schedule\/notify-run|schedule\/tasks\/[^/]+\/crew|site-orders|certificate-of-occupancy)$/, 'pro'],
  [/^\/(outbox|site-orders)/, 'pro'],
  [/^\/projects\/[^/]+\/(proofs|inspections.*|inspection-gate|inspection-templates.*|inspection-report|purchase-orders.*|bills|invoices|job-cost|ledger.*)$/, 'pro'],
  [/^\/(inspection-templates|purchase-orders|bills|invoices|ledger)/, 'pro'],
  [/^\/projects\/[^/]+\/(model|model\.obj|takeoff|systems|schedule.*|qc\/.*)$/, 'pro'],
  [/^\/(cost-items|schedule-templates|orders|marketplace|qc\/)/, 'pro'],
  [/^\/prices\/suggest-from-costs$/, 'pro'],
];

export function hasConsent(db: DB, accountId: string, key: ConsentKey): boolean {
  return !!one(db, 'SELECT 1 FROM consents WHERE account_id = ? AND consent_key = ? AND revoked_at IS NULL ORDER BY id DESC LIMIT 1', accountId, key);
}

export function tenantHasConsent(db: DB, tenantId: string, key: ConsentKey): boolean {
  return !!one(db, `SELECT 1 FROM consents c JOIN accounts a ON a.id = c.account_id
    WHERE c.tenant_id = ? AND c.consent_key = ? AND c.revoked_at IS NULL AND a.role IN ('builder_owner','sub','supplier','manufacturer','lender') LIMIT 1`, tenantId, key);
}

export function tierOf(db: DB, tenantId: string): Tier {
  const s = JSON.parse(one(db, 'SELECT settings_json FROM tenants WHERE id = ?', tenantId)?.settings_json ?? '{}');
  return TIERS.includes(s.tier) ? s.tier : 'builder';
}

export function gate(db: DB, auth: Auth, path: string) {
  if (auth.isAdmin) return;
  const p = path.replace(/^\/api\/v1/, '');
  if (!FREE_OF_CONSENT.some((re) => re.test(p)) && !hasConsent(db, auth.accountId, 'platform_terms')) {
    throw new HttpError(403, 'consent_required', { consentKey: 'platform_terms', version: TERMS_VERSION, accept: 'POST /api/v1/consents' });
  }
  if (auth.tenantKind !== 'builder') return;
  const need = TIER_RULES.find(([re]) => re.test(p))?.[1];
  if (!need) return;
  const have = tierOf(db, auth.tenantId);
  // The free door: an owner-builder's OWN home record, warranty and maintenance are free —
  // that record is why homeowners come. Professional builders get records for buyers in Full.
  // Role-based split (v4): an OWNER-BUILDER on the free plan builds their one own home end to end
  // (permit, seals, schedule, purchasing — every vendor they book pays the platform), and keeps its
  // Home Record. Lender and agent stay Full. A professional builder on 'free' has the front end only.
  if (have === 'free' && JSON.parse(one(db, 'SELECT settings_json FROM tenants WHERE id = ?', auth.tenantId)?.settings_json ?? '{}').ownerBuilder) {
    if (/^\/(homes|warranty)/.test(p) || need !== 'full') return;
  }
  if (TIERS.indexOf(have) < TIERS.indexOf(need)) {
    throw new HttpError(402, `This feature is in the ${need === 'pro' ? 'Pro' : 'Full'} package`, { tier: have, required: need });
  }
}
