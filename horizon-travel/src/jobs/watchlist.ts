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
  await checkSavedSearches(svc, store);
  return summary;
}

/**
 * Horizon Circle come-back hook: re-price every customer's saved Deal Finder search.
 * Only real (non-sample) prices set a baseline or trigger an alert - the same rule the
 * watch list uses. A drop of DROP_ALERT_PCT or more against the last alerted/baseline
 * price writes an alert into the customer's account (the email outbox record) and a
 * desk alert so Olga and Jennifer can follow up personally.
 */
export async function checkSavedSearches(svc: SearchService, store: Store, today = new Date().toISOString().slice(0, 10)) {
  const checked: { savedSearchId: number; bestUsd?: number; alerted: boolean }[] = [];
  for (const s of await store.listSavedSearches()) {
    if (s.params.departDate < today) continue; // trip already left; nothing to re-price
    const r = await svc.search({ ...s.params, flexibility: 'exact' }, 'watchlist');
    const best = r.options.filter(o => !o.isSample).sort((a, b) => a.customerTotalUsd - b.customerTotalUsd)[0];
    const nowIso = new Date().toISOString();
    if (!best) { await store.updateSavedSearch(s.id, { lastCheckedAt: nowIso }); checked.push({ savedSearchId: s.id, alerted: false }); continue; }
    const baseline = s.lastAlertedUsd ?? s.lastBestUsd ?? null;
    let alerted = false;
    if (baseline !== null && best.customerTotalUsd < baseline * (1 - DROP_ALERT_PCT / 100)) {
      const msg = `Price drop on your saved trip: ${best.product} to ${s.params.destination} on ${s.params.departDate} is now $${best.customerTotalUsd.toFixed(0)} (was $${baseline.toFixed(0)}). Ask Olga or Jennifer to book it before it moves.`;
      await store.addCustomerAlert(s.customerId, msg);
      await store.addAlert({ message: `Circle price drop: customer #${s.customerId} saved search ${s.params.origin ?? ''}->${s.params.destination} ${s.params.departDate} now $${best.customerTotalUsd.toFixed(0)} (was $${baseline.toFixed(0)})` });
      await store.updateSavedSearch(s.id, { lastBestUsd: best.customerTotalUsd, lastAlertedUsd: best.customerTotalUsd, lastCheckedAt: nowIso });
      alerted = true;
    } else {
      await store.updateSavedSearch(s.id, {
        lastBestUsd: s.lastBestUsd === null || s.lastBestUsd === undefined ? best.customerTotalUsd : Math.min(s.lastBestUsd, best.customerTotalUsd),
        lastCheckedAt: nowIso,
      });
    }
    checked.push({ savedSearchId: s.id, bestUsd: best.customerTotalUsd, alerted });
  }
  return checked;
}
