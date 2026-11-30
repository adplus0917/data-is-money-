// 02 — Lot & Teardown Inventory. Budget-filtered, must-have filters.

import { envelope } from '../core/envelope.ts';
import type { App } from '../core/http.ts';
import { loadParcels } from '../core/repo.ts';

export function mount(app: App) {
  app.get('/lots', 'any', (c) => {
    const q = c.url.searchParams;
    const budget = q.get('budgetCents') ? Number(q.get('budgetCents')) : null;
    const want = (k: string) => q.get(k) === 'true';
    const items = loadParcels(c.db, q.get('area') ?? undefined).map((p) => ({ parcel: p, envelope: envelope(p) }));
    const shown = items
      .filter((x) => x.envelope.buildable)
      .filter((x) => budget === null || x.parcel.listPriceCents === null || x.parcel.listPriceCents < budget)
      .filter((x) => !want('pool') || x.envelope.poolFits)
      .filter((x) => !want('noHoa') || !x.parcel.hoaId)
      .filter((x) => !want('teardownOnly') || x.parcel.isTeardown)
      .filter((x) => !want('vacantOnly') || !x.parcel.isTeardown);
    const hidden = items.filter((x) => !shown.includes(x)).map((x) => ({
      id: x.parcel.id, reason: x.envelope.blockers[0] ?? (budget !== null && x.parcel.listPriceCents !== null && x.parcel.listPriceCents >= budget ? 'Land price is over budget' : 'Does not match your must-haves'),
    }));
    return { lots: shown, hidden };
  });
}
