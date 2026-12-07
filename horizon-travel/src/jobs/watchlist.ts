import type { Settings } from '../settings.js';
import type { Store } from '../store/index.js';
import type { SearchService } from '../brain/search.js';
import { addDays } from '../brain/dates.js';
import { DESTINATIONS } from '../connectors/suppliers.js';

const LEAD_TIMES = [14, 30, 60, 90];
const DROP_ALERT_PCT = Number(process.env.PRICE_DROP_ALERT_PCT ?? 5);

/**
 * Re-price the routes and resorts Horizon sells most, so the price map stays fresh even in weeks
 * with no customer search for them. Run daily (near departures) - see README for the cron line.
 * Then flag price drops to the advisor who owns an open inquiry for that destination.
 */
export async function runWatchList(svc: SearchService, store: Store, s: Settings, today = new Date().toISOString().slice(0, 10)) {
  const summary: { label: string; departDate: string; options: number; errors: number }[] = [];
  const lastBest = new Map<string, number>();

  for (const w of s.watchList) {
    for (const lead of LEAD_TIMES) {
      const departDate = addDays(today, lead);
      const req = { kind: w.kind, origin: w.origin, destination: w.destination, departDate, nights: 7, adults: 2, children: 0,
        flexibility: 'exact' as const, international: DESTINATIONS[w.destination]?.international ?? true };

      // Previous real (non-sample) best for each product on this exact date, before this run records new prices.
      const before = (await store.observations({ destination: w.destination, origin: w.origin }))
        .filter(o => !o.isSample && o.departDate === departDate);
      for (const o of before) {
        const k = `${o.product}|${departDate}`;
        lastBest.set(k, Math.min(lastBest.get(k) ?? Infinity, o.customerTotalUsd));
      }

      const r = await svc.search(req, 'watchlist');
      summary.push({ label: w.label, departDate, options: r.options.length, errors: r.errors.length });

      for (const o of r.options.filter(o => !o.isSample)) {
        const prev = lastBest.get(`${o.product}|${departDate}`);
        if (prev && o.customerTotalUsd < prev * (1 - DROP_ALERT_PCT / 100)) {
          const open = (await store.listInquiries()).filter(i => i.status !== 'booked' && i.status !== 'closed' && i.destination === w.destination);
          const msg = `Price drop: ${o.product} ${departDate} now $${o.customerTotalUsd.toFixed(0)} (was $${prev.toFixed(0)}) via ${o.supplierName}`;
          if (!open.length) await store.addAlert({ message: msg });
          for (const i of open) await store.addAlert({ advisorId: i.advisorId ?? null, inquiryId: i.id, message: `${msg} - ${i.reference}` });
        }
      }
    }
  }
  return summary;
}
