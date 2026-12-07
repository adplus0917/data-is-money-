import type { PricedOption, SupplierQuote, TripRequest } from '../types.js';
import type { Settings } from '../settings.js';

const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Apply Horizon's rules to one supplier quote: commission, net-air markup, fees.
 * The customer total is everything they pay; Horizon margin is commission + markup + fees.
 */
export function price(q: SupplierQuote, req: TripRequest, s: Settings): PricedOption {
  const pax = req.adults + req.children;
  let customerAir = q.airUsd;
  let markupUsd = 0;

  // Standalone consolidator air: sell net + markup (floor/ceiling), never above the published fare.
  if (q.netAirUsd !== undefined) {
    const raw = q.netAirUsd * (s.airMarkup.percent / 100);
    markupUsd = Math.min(Math.max(raw, s.airMarkup.floorUsd), s.airMarkup.ceilingUsd);
    customerAir = Math.min(q.netAirUsd + markupUsd, q.airUsd);
    markupUsd = customerAir - q.netAirUsd;
  }

  const isStandaloneAir = q.netAirUsd !== undefined;
  const ticketFee = isStandaloneAir ? pax * (req.international ? s.fees.ticketingInternationalUsd : s.fees.ticketingDomesticUsd) : 0;
  const feesUsd = ticketFee + s.fees.planningFeeUsd;

  const commissionUsd = q.landUsd * q.landCommissionRate + (isStandaloneAir ? 0 : q.airUsd * q.airCommissionRate);
  const customerTotalUsd = customerAir + q.landUsd + q.transfersUsd + q.taxesUsd + feesUsd;

  return {
    ...q,
    commissionUsd: r2(commissionUsd),
    markupUsd: r2(markupUsd),
    feesUsd: r2(feesUsd),
    customerTotalUsd: r2(customerTotalUsd),
    horizonMarginUsd: r2(commissionUsd + markupUsd + feesUsd),
    needsAdvisorReview: !!q.premiumCabin && s.airMarkup.premiumCabinsNeedAdvisorReview,
  };
}

/**
 * Build the "book it direct" version of a package: resort booked through the brand's advisor program
 * plus the cheapest consolidator ticket, plus transfers. This is the master plan's two-way check made automatic.
 */
export function directCombos(landQuotes: PricedOption[], airQuotes: PricedOption[], req: TripRequest, s: Settings): PricedOption[] {
  if (!airQuotes.length) return [];
  const air = [...airQuotes].sort((a, b) => a.customerTotalUsd - b.customerTotalUsd)[0];
  const pax = req.adults + req.children;
  return landQuotes.filter(l => l.channel === 'resort_direct').map(l => {
    const transfersUsd = r2(pax * 40); // private/shared transfer booked separately - sample assumption until a transfer supplier is chosen
    const customerTotalUsd = r2(l.customerTotalUsd + air.customerTotalUsd + transfersUsd - s.fees.planningFeeUsd); // planning fee once
    return {
      ...l,
      supplier: `${l.supplier}+${air.supplier}`,
      supplierName: `${l.supplierName} + ${air.supplierName} air`,
      isSample: l.isSample || air.isSample,
      airUsd: r2(air.customerTotalUsd - air.taxesUsd - air.feesUsd),
      netAirUsd: air.netAirUsd,
      transfersUsd,
      taxesUsd: r2(l.taxesUsd + air.taxesUsd),
      supplierTotalUsd: r2(l.supplierTotalUsd + air.supplierTotalUsd + transfersUsd),
      markupUsd: air.markupUsd,
      feesUsd: r2(l.feesUsd + air.feesUsd - s.fees.planningFeeUsd),
      commissionUsd: l.commissionUsd,
      customerTotalUsd,
      horizonMarginUsd: r2(l.commissionUsd + air.markupUsd + l.feesUsd + air.feesUsd - s.fees.planningFeeUsd),
      included: ['Round-trip economy air', ...l.included, 'Airport transfers'],
      notIncluded: ['Checked bags (airline fee)', ...l.notIncluded.filter(x => x !== 'Flights' && x !== 'Airport transfers')],
    };
  });
}

/** Remove duplicates: same supplier, product, date, room - keep the cheapest. */
export function dedupe(options: PricedOption[]): PricedOption[] {
  const best = new Map<string, PricedOption>();
  for (const o of options) {
    const k = [o.supplier, o.product, o.departDate, o.roomOrFare ?? '', o.nights].join('|');
    const cur = best.get(k);
    if (!cur || o.customerTotalUsd < cur.customerTotalUsd) best.set(k, o);
  }
  return [...best.values()];
}

/**
 * Rank by what the customer pays first. Only when two totals are within the tolerance does
 * Horizon's margin break the tie. A higher-margin option that costs the customer more is ranked
 * lower and says why.
 */
export function rank(options: PricedOption[], s: Settings): PricedOption[] {
  const tol = s.channelPreference.customerTotalToleranceUsd;
  const sorted = [...options].sort((a, b) => {
    const d = a.customerTotalUsd - b.customerTotalUsd;
    if (Math.abs(d) <= tol) return b.horizonMarginUsd - a.horizonMarginUsd;
    return d;
  });
  // Explain, per product, why a higher-paying channel ranked below a cheaper one.
  const cheapestByProduct = new Map<string, PricedOption>();
  for (const o of sorted) {
    const first = cheapestByProduct.get(o.product);
    if (!first) { cheapestByProduct.set(o.product, o); continue; }
    if (o.horizonMarginUsd > first.horizonMarginUsd) {
      o.rankNote = `Pays Horizon $${(o.horizonMarginUsd - first.horizonMarginUsd).toFixed(0)} more than ${first.supplierName}, but costs the customer $${(o.customerTotalUsd - first.customerTotalUsd).toFixed(0)} more - customer total wins.`;
    }
  }
  return sorted;
}
