import type { PricedOption, SupplierQuote, TripRequest } from '../types.js';
import type { Settings } from '../settings.js';
import type { Store } from '../store/index.js';
import type { Connector } from '../connectors/index.js';
import { dedupe, directCombos, price, rank } from './rank.js';
import { seasonTags } from './dates.js';

const TIMEOUT_MS = Number(process.env.SUPPLIER_TIMEOUT_MS ?? 8000);

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    p.then(v => { clearTimeout(t); resolve(v); }, e => { clearTimeout(t); reject(e); });
  });
}

export interface SearchOutcome { options: PricedOption[]; errors: { supplier: string; error: string }[] }

/**
 * The Brain's fan-out: one request -> every connector that sells this kind of trip, in parallel.
 * Every return is priced, recorded in the price warehouse, deduplicated and ranked.
 */
export class SearchService {
  constructor(private connectors: Connector[], private store: Store, private settings: Settings) {}

  async search(req: TripRequest, source: string, inquiryId?: number): Promise<SearchOutcome> {
    const errors: SearchOutcome['errors'] = [];
    const wantsAir = req.kind === 'package' || req.kind === 'flight';
    const relevant = this.connectors.filter(c =>
      c.def.kinds.includes(req.kind) || (req.kind === 'package' && c.def.channel === 'consolidator'));

    const results = await Promise.all(relevant.map(async c => {
      try {
        // Consolidators get a flight-shaped request even inside a package search.
        const r = c.def.channel === 'consolidator' ? { ...req, kind: 'flight' as const } : req;
        return { c, quotes: await withTimeout(c.search(r), TIMEOUT_MS, c.def.name) };
      } catch (e) {
        errors.push({ supplier: c.def.id, error: (e as Error).message });
        return { c, quotes: [] as SupplierQuote[] };
      }
    }));

    const priced = results.flatMap(({ quotes }) => quotes.map(q => price(q, q.netAirUsd !== undefined ? { ...req, kind: 'flight' } : req, this.settings)));
    let options: PricedOption[];
    if (req.kind === 'package') {
      const air = priced.filter(o => o.channel === 'consolidator');
      const land = priced.filter(o => o.channel !== 'consolidator');
      options = [...land.filter(o => o.channel === 'packager'), ...(wantsAir ? directCombos(land, air, req, this.settings) : [])];
    } else {
      options = priced;
    }

    const searchId = await this.store.recordSearch(req, source, inquiryId);
    const tags = seasonTags(req.departDate);
    // Record everything that came back, including the standalone air that fed the combos.
    for (const o of priced) o.observationId = await this.store.recordObservation(searchId, req, o, tags);
    for (const o of options) if (o.observationId === undefined) o.observationId = await this.store.recordObservation(searchId, req, o, tags);

    return { options: rank(dedupe(options), this.settings), errors };
  }

  /** An advisor typed a price from a supplier portal that has no API. Same pricing, same warehouse. */
  async recordPortalPrice(req: TripRequest, q: SupplierQuote, advisorId: string, inquiryId?: number): Promise<PricedOption> {
    const o = price({ ...q, isSample: false, enteredBy: advisorId }, req, this.settings);
    const searchId = await this.store.recordSearch(req, 'desk', inquiryId);
    o.observationId = await this.store.recordObservation(searchId, req, o, seasonTags(req.departDate));
    return o;
  }
}
