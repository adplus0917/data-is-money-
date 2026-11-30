// Systems 1 + 3: buildable envelope and plan fit.
// Phase 1 uses rectangular lots. The same function signature is kept when the
// geometry moves to PostGIS polygons (ST_Buffer per edge) in Phase 2.

import type { BuildableEnvelope, Parcel, Plan } from './types.ts';

// Builder-configurable: minimum rear-yard depth that holds a pool zone.
// This is a builder setting, not a code value — Coastal Pointe sets it.
export interface EnvelopeSettings {
  minPoolZoneDepthFt: number;
  minPoolZoneWidthFt: number;
}

export const DEFAULT_SETTINGS: EnvelopeSettings = {
  minPoolZoneDepthFt: 30,
  minPoolZoneWidthFt: 20,
};

export function envelope(p: Parcel, s: EnvelopeSettings = DEFAULT_SETTINGS): BuildableEnvelope {
  const reasons: string[] = [];
  const blockers: string[] = [];
  const lotArea = p.lotWidthFt * p.lotDepthFt;

  // P2.1 zoning
  if (!p.singleFamilyAllowed) blockers.push(`Zoning ${p.zoning} does not allow a single-family home.`);
  // P2.7 sewer / septic
  if (p.sewer === 'septic_infeasible') blockers.push('No public sewer and the lot cannot fit a septic system.');
  if (p.sewer === 'unknown') reasons.push('Sewer service not confirmed yet — we verify before you sign.');
  if (p.water === 'unknown') reasons.push('Water service not confirmed yet — we verify before you sign.');
  // P2.12 teardown
  if (p.isTeardown && p.demolishable === false) blockers.push('The existing house cannot be demolished (historic or legal hold).');

  // P2.3 setbacks -> rectangle
  const bw = Math.max(0, p.lotWidthFt - 2 * p.setbacksFt.side);
  const bd = Math.max(0, p.lotDepthFt - p.setbacksFt.front - p.setbacksFt.rear);
  const setbackRect = Math.max(0, bw * bd - p.easementsSqFt);
  reasons.push(
    `Setbacks (front ${p.setbacksFt.front} ft, rear ${p.setbacksFt.rear} ft, sides ${p.setbacksFt.side} ft) leave a ${bw} × ${bd} ft building area.`,
  );
  if (p.easementsSqFt > 0) reasons.push(`Easements remove ${p.easementsSqFt.toLocaleString()} sq ft from that area.`);

  // P2.5 lot coverage
  const coverageCap = Math.floor((lotArea * p.maxCoveragePct) / 100);
  const maxFootprintSqFt = Math.min(setbackRect, coverageCap);
  if (coverageCap < setbackRect) reasons.push(`Lot coverage is capped at ${p.maxCoveragePct}%, so the house footprint can be up to ${coverageCap.toLocaleString()} sq ft.`);
  else reasons.push(`The house footprint can be up to ${maxFootprintSqFt.toLocaleString()} sq ft.`);

  // P2.4 stories / height
  const maxStories = p.maxStories;
  reasons.push(`Up to ${maxStories} ${maxStories === 1 ? 'story' : 'stories'} and ${p.maxHeightFt} ft tall.`);

  // P2.5 FAR
  let maxTotalSqFt = maxFootprintSqFt * maxStories;
  if (p.maxFar !== null) {
    const farCap = Math.floor(lotArea * p.maxFar);
    if (farCap < maxTotalSqFt) {
      maxTotalSqFt = farCap;
      reasons.push(`Floor-area ratio ${p.maxFar} caps total living area at ${farCap.toLocaleString()} sq ft.`);
    }
  }
  reasons.push(`Largest home this lot legally holds: about ${maxTotalSqFt.toLocaleString()} sq ft.`);

  // P2.6 water
  if (p.water === 'well_required') reasons.push('No public water here — a well is required and is priced in the base build.');
  // P2.8 flood
  if (/^(A|AE|AH|AO|V|VE)/.test(p.floodZone)) {
    reasons.push(
      `Flood zone ${p.floodZone}: flood insurance is required` +
        (p.baseFloodElevationFt !== null ? ` and the finished floor must sit above ${p.baseFloodElevationFt} ft elevation (included in base build, not an upgrade).` : '.'),
    );
  } else if (/^unknown$/i.test(p.floodZone)) reasons.push('Flood zone not confirmed yet — we check it before you sign.');
  else reasons.push(`Flood zone ${p.floodZone}: not a high-risk flood zone.`);
  // P2.9 HOA
  if (p.hoaAllowedStyles) reasons.push(`HOA rules allow these styles: ${p.hoaAllowedStyles.join(', ')}.`);
  // P2.10 info
  reasons.push(`Future land use: ${p.futureLandUse} (information only).`);

  // Pool fit: rear yard depth beyond the house + full buildable width
  const rearYardFt = p.setbacksFt.rear;
  const poolFits = rearYardFt >= s.minPoolZoneDepthFt && bw >= s.minPoolZoneWidthFt;
  reasons.push(poolFits ? 'There is room for a pool in the back yard.' : 'The back yard is too shallow for a pool at the standard size.');

  return {
    parcelId: p.id,
    buildable: blockers.length === 0 && maxFootprintSqFt > 0,
    maxFootprintSqFt,
    maxTotalSqFt,
    maxStories,
    maxHeightFt: p.maxHeightFt,
    poolFits,
    rearYardFt,
    allowedStyles: p.hoaAllowedStyles,
    reasons,
    blockers,
  };
}

// Setback rectangle dims, used for the footprint-shape check.
export function buildableRect(p: Parcel): { w: number; d: number } {
  return {
    w: Math.max(0, p.lotWidthFt - 2 * p.setbacksFt.side),
    d: Math.max(0, p.lotDepthFt - p.setbacksFt.front - p.setbacksFt.rear),
  };
}

export interface FitResult {
  fits: boolean;
  reasons: string[];
  allowedElevations: string[];
}

export function planFits(plan: Plan, env: BuildableEnvelope, parcel: Parcel): FitResult {
  const reasons: string[] = [];
  if (!env.buildable) reasons.push('This lot is not buildable.');
  if (plan.footprintSqFt > env.maxFootprintSqFt) reasons.push(`Footprint ${plan.footprintSqFt} sq ft is over the ${env.maxFootprintSqFt} sq ft limit.`);
  if (plan.sqFt > env.maxTotalSqFt) reasons.push(`${plan.sqFt} sq ft is over the ${env.maxTotalSqFt} sq ft this lot allows.`);
  if (plan.stories > env.maxStories) reasons.push(`${plan.stories} stories is over the ${env.maxStories}-story limit.`);
  if (plan.heightFt > env.maxHeightFt) reasons.push(`${plan.heightFt} ft tall is over the ${env.maxHeightFt} ft limit.`);
  // Shape check: area alone is not enough — the rectangle must physically fit (either orientation).
  const r = buildableRect(parcel);
  const shapeOk =
    (plan.footprintWidthFt <= r.w && plan.footprintDepthFt <= r.d) ||
    (plan.footprintDepthFt <= r.w && plan.footprintWidthFt <= r.d);
  if (!shapeOk) reasons.push(`The ${plan.footprintWidthFt} × ${plan.footprintDepthFt} ft footprint does not fit the ${r.w} × ${r.d} ft building area.`);

  const allowedElevations = env.allowedStyles
    ? plan.elevations.filter((e) => env.allowedStyles!.includes(e))
    : plan.elevations.slice();
  if (allowedElevations.length === 0) reasons.push('None of this plan’s exterior styles are allowed by the HOA.');

  return { fits: reasons.length === 0, reasons, allowedElevations };
}

// Structural-system rule switching (patent candidate 3): the same plan is
// re-tested under each system's own rules. Values are set by the builder or
// engineer per system — null means "no extra rule", never a guessed number.
export interface SystemRules {
  exteriorWallThicknessIn: number | null; // grows the outside footprint
  maxStories: number | null;
}

export function planUnderSystem(plan: Plan, rules: SystemRules | null | undefined): Plan {
  if (!rules || !rules.exteriorWallThicknessIn) return plan;
  const addFt = (2 * rules.exteriorWallThicknessIn) / 12;
  const w = round2(plan.footprintWidthFt + addFt), d = round2(plan.footprintDepthFt + addFt);
  return { ...plan, footprintWidthFt: w, footprintDepthFt: d, footprintSqFt: Math.ceil(w * d) };
}

export function planFitsUnder(plan: Plan, env: BuildableEnvelope, parcel: Parcel, rules: SystemRules | null | undefined): FitResult {
  const r = planFits(planUnderSystem(plan, rules), env, parcel);
  if (rules?.maxStories != null && plan.stories > rules.maxStories) {
    r.reasons.push(`This structural system is limited to ${rules.maxStories} ${rules.maxStories === 1 ? 'story' : 'stories'} by its rules.`);
    r.fits = false;
  }
  return r;
}

const round2 = (n: number) => Math.round(n * 100) / 100;
