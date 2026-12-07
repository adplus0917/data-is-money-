import type { FlexResult, PricedOption, TripRequest } from '../types.js';
import type { Settings } from '../settings.js';
import type { SearchService } from './search.js';
import type { History } from './history.js';
import { addDays, daysBetween, weekday, weekdayName } from './dates.js';
import { NEARBY_AIRPORTS } from '../connectors/suppliers.js';

const MAX_PROBES = Number(process.env.FLEX_MAX_PROBES ?? 31);

/**
 * The best-day engine (master plan, page 15):
 *  1. Exact first - always shown, the anchor.
 *  2. Shift the window +/-3 or +/-7 days (or the whole month), same nights and room type.
 *  3. Test the known levers: midweek, the shoulder weeks either side, nearby departure airports.
 *  4. Compare complete trip totals only.
 *  5. Show the trade plainly. Never move a date silently - the customer chooses.
 */
export async function flexibleSearch(req: TripRequest, svc: SearchService, s: Settings, history: History, source: string, inquiryId?: number): Promise<FlexResult> {
  const exact = await svc.search(req, source, inquiryId);
  const bestExact = exact.options[0];
  const result: FlexResult = { exact: exact.options, bestExact, allFlexible: [], searchedDates: [req.departDate], anySample: exact.options.some(o => o.isSample) };
  if (req.flexibility === 'exact') return result;

  const today = new Date().toISOString().slice(0, 10);
  const dates = await candidateDates(req, s, history);
  const probes: TripRequest[] = dates.filter(d => d >= addDays(today, 2) && d !== req.departDate).map(d => ({ ...req, departDate: d }));

  // Nearby airports, on the asked date.
  for (const alt of (req.origin && req.kind !== 'stay' && req.kind !== 'cruise' ? NEARBY_AIRPORTS[req.origin] ?? [] : [])) {
    probes.push({ ...req, origin: alt });
  }

  const flexOptions: PricedOption[] = [];
  for (const p of probes.slice(0, MAX_PROBES)) {
    const r = await svc.search(p, source, inquiryId);
    result.searchedDates.push(p.departDate);
    for (const o of r.options) flexOptions.push(Object.assign(o, { _origin: p.origin }));
  }
  flexOptions.sort((a, b) => a.customerTotalUsd - b.customerTotalUsd);
  result.allFlexible = flexOptions;
  result.anySample ||= flexOptions.some(o => o.isSample);

  // Same trip only: a flexible option is compared with the exact-date price of the SAME product
  // (same resort / ship / route, same nights). A cheaper different resort is not a date saving.
  const exactByProduct = new Map<string, number>();
  for (const o of exact.options) {
    const cur = exactByProduct.get(o.product);
    if (cur === undefined || o.customerTotalUsd < cur) exactByProduct.set(o.product, o.customerTotalUsd);
  }
  let best: PricedOption | undefined; let bestSaving = 0;
  for (const o of flexOptions) {
    const anchor = exactByProduct.get(o.product);
    if (anchor === undefined) continue;
    const saving = Math.round((anchor - o.customerTotalUsd) * 100) / 100;
    if (saving > bestSaving) { best = o; bestSaving = saving; }
  }
  if (best && bestSaving >= s.flexibleDates.minSavingToShowUsd) {
    result.bestFlexible = best;
    result.flexibleSavingUsd = bestSaving;
    result.flexibleAnchorUsd = exactByProduct.get(best.product);
    result.flexibleChange = describeChange(req, best, (best as any)._origin);
  }
  result.searchedDates = [...new Set(result.searchedDates)].sort();
  return result;
}

async function candidateDates(req: TripRequest, s: Settings, history: History): Promise<string[]> {
  const set = new Set<string>();
  if (req.flexibility === 'month') {
    const [y, m] = req.departDate.split('-').map(Number);
    const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
    for (let d = 1; d <= days; d++) set.add(`${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
  } else {
    const w = Number(req.flexibility);
    for (let i = -w; i <= w; i++) set.add(addDays(req.departDate, i));
    if (s.flexibleDates.testShoulderWeeks && w < 7) { set.add(addDays(req.departDate, -7)); set.add(addDays(req.departDate, 7)); }
  }
  if (s.flexibleDates.testMidweek) {
    // Nearest Tuesday and Wednesday to the asked date.
    for (const target of [2, 3]) {
      let diff = target - weekday(req.departDate);
      if (diff > 3) diff -= 7; if (diff < -3) diff += 7;
      set.add(addDays(req.departDate, diff));
    }
  }
  // History says where the cheap days have sat - check those cells first.
  const order = await history.cheapDaysFirst(req, [...set]);
  return order;
}

function fmt(date: string) {
  return new Date(date + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

export function describeChange(req: TripRequest, best: PricedOption, origin?: string): string {
  const parts: string[] = [];
  const shift = daysBetween(req.departDate, best.departDate);
  if (shift !== 0) {
    const ret = addDays(best.departDate, best.nights);
    parts.push(`Leave ${weekdayName(best.departDate)} ${fmt(best.departDate)} instead of ${weekdayName(req.departDate)} ${fmt(req.departDate)} ` +
      `(${Math.abs(shift)} day${Math.abs(shift) === 1 ? '' : 's'} ${shift < 0 ? 'earlier' : 'later'}), back ${fmt(ret)}`);
  }
  if (origin && origin !== req.origin) parts.push(`fly from ${origin} instead of ${req.origin}`);
  if (best.product) parts.push(`${best.product}, same ${best.nights} nights`);
  return parts.join('; ');
}
