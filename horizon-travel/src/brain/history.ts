import type { TripRequest } from '../types.js';
import type { ObservationRow, Store } from '../store/index.js';
import type { Settings } from '../settings.js';

const MIN_OBS_FOR_ADVICE = Number(process.env.HISTORY_MIN_OBS ?? 30);

export function median(xs: number[]): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** ISO week number (1-53) of a YYYY-MM-DD date. */
export function isoWeek(date: string): number {
  const d = new Date(date + 'T00:00:00Z');
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return Math.ceil(((d.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
}

/**
 * The historical price map. "Learning" in version 1 is disciplined recording plus statistics -
 * medians by week, weekday and lead time - auditable and explainable to a customer.
 * Sample prices are excluded: only real supplier returns build the map.
 */
export class History {
  constructor(private store: Store, private settings: Settings) {}

  private async real(f: { destination: string; origin?: string; product?: string }): Promise<ObservationRow[]> {
    return (await this.store.observations(f)).filter(o => !o.isSample);
  }

  /** Departure week x day-of-week grid of median per-night customer totals. */
  async heatmap(f: { destination: string; origin?: string; product?: string }) {
    const rows = await this.real(f);
    const cells = new Map<string, number[]>();
    for (const r of rows) {
      const k = `${isoWeek(r.departDate)}|${r.departWeekday}`;
      (cells.get(k) ?? cells.set(k, []).get(k)!).push(r.customerTotalUsd / Math.max(1, r.nights));
    }
    const out = [...cells.entries()].map(([k, v]) => {
      const [week, weekday] = k.split('|').map(Number);
      return { week, weekday, medianPerNightUsd: Math.round(median(v)), count: v.length };
    });
    return { observations: rows.length, enoughData: rows.length >= MIN_OBS_FOR_ADVICE, cells: out };
  }

  /** Typical price at 90 / 60 / 30 / 14 days out. */
  async leadTimeCurve(f: { destination: string; origin?: string; product?: string }) {
    const rows = await this.real(f);
    const buckets = [
      { label: '90+ days', min: 90, max: Infinity }, { label: '60-89 days', min: 60, max: 89 },
      { label: '30-59 days', min: 30, max: 59 }, { label: '14-29 days', min: 14, max: 29 }, { label: 'under 14 days', min: 0, max: 13 },
    ];
    const curve = buckets.map(b => {
      const xs = rows.filter(r => r.daysBeforeDeparture >= b.min && r.daysBeforeDeparture <= b.max).map(r => r.customerTotalUsd / Math.max(1, r.nights));
      return { bucket: b.label, medianPerNightUsd: xs.length ? Math.round(median(xs)) : null, count: xs.length };
    });
    const enoughData = rows.length >= MIN_OBS_FOR_ADVICE;
    let advice: string | null = null;
    if (enoughData) {
      const early = curve[0].medianPerNightUsd ?? curve[1].medianPerNightUsd;
      const late = curve[3].medianPerNightUsd ?? curve[4].medianPerNightUsd;
      if (early && late) advice = early < late
        ? `For this destination, booking early has usually beaten waiting in Horizon's own data (${rows.length} prices recorded).`
        : `For this destination, waiting has not usually cost more in Horizon's own data (${rows.length} prices recorded).`;
    }
    return { observations: rows.length, enoughData, curve, advice, publicAllowed: enoughData && this.settings.publicClaims.showHistoricalAdvice };
  }

  /** Order candidate dates so historically cheap cells are priced first. With no history, nearest-first. */
  async cheapDaysFirst(req: TripRequest, dates: string[]): Promise<string[]> {
    const hm = await this.heatmap({ destination: req.destination, origin: req.origin });
    const nearest = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(req.departDate)) - Math.abs(Date.parse(b) - Date.parse(req.departDate));
    if (!hm.enoughData) return [...dates].sort(nearest);
    const score = new Map(hm.cells.map(c => [`${c.week}|${c.weekday}`, c.medianPerNightUsd]));
    const val = (d: string) => score.get(`${isoWeek(d)}|${new Date(d + 'T00:00:00Z').getUTCDay()}`) ?? Infinity;
    return [...dates].sort((a, b) => (val(a) - val(b)) || nearest(a, b));
  }
}
