import type { SupplierQuote, TripRequest } from '../types.js';
import type { Connector } from './index.js';
import { RESORTS, type SupplierDef } from './suppliers.js';
import { weekday } from '../brain/dates.js';

/**
 * Sample prices for building and testing before any supplier account exists.
 * Deterministic (same inputs -> same price) so tests are stable. Every quote is isSample: true,
 * and the website labels it "sample pricing - confirmed by your advisor within one business day".
 * These numbers are NOT market data and must never be stored as if they were.
 */
export class SampleConnector implements Connector {
  mode = 'sample' as const;
  constructor(public def: SupplierDef) {}

  async search(req: TripRequest): Promise<SupplierQuote[]> {
    const pax = req.adults + req.children;
    const base = { supplier: this.def.id, supplierName: this.def.name, channel: this.def.channel, isSample: true,
      departDate: req.departDate, nights: req.nights, landCommissionRate: this.def.landCommissionRate, airCommissionRate: this.def.airCommissionRate };

    if (this.def.channel === 'consolidator') {
      if (!req.origin) return [];
      const published = round(airFare(req) * pax * jitter(this.def.id, req.origin, req.departDate, 0.06));
      const net = round(published * (1 - 0.08 - hash01(this.def.id + req.departDate) * 0.07)); // 8-15% below published
      const taxes = round(pax * 68);
      return [{ ...base, product: `Round trip ${req.origin} - ${req.destination}`, roomOrFare: 'Economy', airUsd: published, landUsd: 0,
        transfersUsd: 0, taxesUsd: taxes, supplierTotalUsd: published + taxes, netAirUsd: net,
        included: ['Round-trip economy air', 'Taxes and airline fees', 'Personal item'],
        notIncluded: ['Checked bags (airline fee)', 'Seat selection', 'Hotel', 'Transfers'] }];
    }

    if (this.def.channel === 'cruise_line') {
      const perPerson = 95 * req.nights * season(req.departDate) * jitter(this.def.id, req.destination, req.departDate, 0.1);
      const land = round(perPerson * pax);
      const taxes = round(pax * 140);
      return [{ ...base, product: `${this.def.name.split(' (')[0]} ${req.nights}-night Caribbean cruise`, roomOrFare: 'Balcony stateroom',
        airUsd: 0, landUsd: land, transfersUsd: 0, taxesUsd: taxes, supplierTotalUsd: land + taxes,
        included: ['Stateroom', 'Main dining and buffet', 'Entertainment', 'Port taxes and fees'],
        notIncluded: ['Gratuities', 'Specialty dining', 'Drink package', 'Shore excursions', 'Flights to the port'] }];
    }

    const resorts = RESORTS.filter(r => r.destination === req.destination &&
      (this.def.channel === 'resort_direct' ? r.brand === this.def.id : r.packagers.includes(this.def.id)));
    const out: SupplierQuote[] = [];
    for (const r of resorts) {
      const nightly = r.baseNightlyPerPerson * season(req.departDate) * jitter(this.def.id, r.name, req.departDate, 0.08);
      const land = round(nightly * req.nights * Math.max(2, req.adults) + nightly * 0.5 * req.nights * req.children);
      const withAir = req.kind === 'package' && this.def.channel === 'packager' && !!req.origin;
      const air = withAir ? round(airFare(req) * pax * 0.9 * jitter(this.def.id, 'air', req.departDate, 0.05)) : 0; // bulk air
      const transfers = this.def.channel === 'packager' ? round(pax * 32) : 0;
      const taxes = round(land * 0.06 + (withAir ? pax * 68 : 0));
      out.push({ ...base, product: r.name, roomOrFare: 'Deluxe room, all-inclusive', airUsd: air, landUsd: land, transfersUsd: transfers,
        taxesUsd: taxes, supplierTotalUsd: air + land + transfers + taxes,
        included: [...(withAir ? ['Round-trip air'] : []), `${req.nights} nights all-inclusive`, 'All meals and drinks', ...(transfers ? ['Airport transfers'] : []), 'Taxes and resort fees'],
        notIncluded: [...(withAir ? ['Checked bags (airline fee)'] : ['Flights']), ...(transfers ? [] : ['Airport transfers']), 'Travel insurance', 'Spa and excursions'] });
    }
    return out;
  }
}

function round(n: number) { return Math.round(n * 100) / 100; }

/** Rough per-person round-trip sample fare, cheaper midweek. */
function airFare(req: TripRequest) {
  const wd = weekday(req.departDate);
  const dow = wd === 2 || wd === 3 ? 0.86 : wd === 5 || wd === 0 ? 1.12 : 1;
  return 380 * season(req.departDate) * dow * jitter('air', req.origin ?? '', req.departDate, 0.04);
}

/** Seasonality multiplier for the sample curve. */
function season(date: string) {
  const [, m, d] = date.split('-').map(Number);
  if ((m === 12 && d >= 18) || (m === 1 && d <= 4)) return 1.45;
  if (m === 3 || (m === 4 && d <= 15)) return 1.3;
  if (m === 2) return 1.15;
  if (m >= 6 && m <= 10) return 0.82;
  return 1;
}

function hash01(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return ((h >>> 0) % 10000) / 10000;
}
function jitter(a: string, b: string, c: string, spread: number) { return 1 - spread + hash01(`${a}|${b}|${c}`) * spread * 2; }
