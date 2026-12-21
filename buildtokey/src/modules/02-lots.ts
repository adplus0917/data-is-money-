// 02 — Lot & Teardown Inventory. Budget-filtered, must-have filters.

import { envelope } from '../core/envelope.ts';
import type { App } from '../core/http.ts';
import { loadParcels } from '../core/repo.ts';

export function mount(app: App) {
  app.get('/lots', 'any', (c) => {
    const q = c.url.searchParams;
    const budget = q.get('budgetCents') ? Number(q.get('budgetCents')) : null;
    const want = (k: string) => q.get(k) === 'true';
    // Demo/sample parcels (the seeded South Tampa samples) are flagged on
    // every row, so any surface listing them labels them as samples in
    // plain sight — a real account must never mistake a sample lot for a
    // real listing (Andrea Zola, Dec 20 2026: "Show land in budget"
    // surfaced sample lots of unknown origin).
    const items = loadParcels(c.db, q.get('area') ?? undefined).map((p) => ({ parcel: p, envelope: envelope(p), demo: /DEMO/i.test(p.source ?? '') }));
    const shown = items
      .filter((x) => x.envelope.buildable)
      .filter((x) => budget === null || x.parcel.listPriceCents === null || x.parcel.listPriceCents < budget)
      .filter((x) => !want('pool') || x.envelope.poolFits)
      .filter((x) => !want('noHoa') || !x.parcel.hoaId)
      .filter((x) => !want('teardownOnly') || x.parcel.isTeardown)
      .filter((x) => !want('vacantOnly') || !x.parcel.isTeardown);
    const hidden = items.filter((x) => !shown.includes(x)).map((x) => ({
      id: x.parcel.id, demo: x.demo, reason: x.envelope.blockers[0] ?? (budget !== null && x.parcel.listPriceCents !== null && x.parcel.listPriceCents >= budget ? 'Land price is over budget' : 'Does not match your must-haves'),
    }));
    return { lots: shown, hidden };
  });
}
