// 03 — Plan Library + Fit Engine. Builder-owned plans; only plans the parcel
// legally holds are offered. Exterior style swaps on the same floor plan.

import { envelope, planFitsUnder } from '../core/envelope.ts';
import { run } from '../core/db.ts';
import { App, BUILDER_ROLES, bad, need, newId, requireFields } from '../core/http.ts';
import { loadCatalog, loadParcel, tenantSettings } from '../core/repo.ts';

const PLAN_FIELDS = ['name', 'elevations', 'sqFt', 'footprintSqFt', 'footprintWidthFt', 'footprintDepthFt', 'beds', 'bathsFull', 'bathsHalf', 'stories', 'heightFt', 'garageCars'];

export function mount(app: App) {
  app.post('/plans', BUILDER_ROLES, (c) => {
    requireFields(c.body, PLAN_FIELDS);
    if (!Array.isArray(c.body.elevations) || !c.body.elevations.length) throw bad('elevations must list at least one exterior style');
    const id = c.body.id ?? newId('plan');
    const { priceCents, specSheetRef, ...plan } = c.body;
    if (priceCents !== undefined && priceCents !== null) throw bad('Set plan prices through /prices so the source is recorded');
    run(c.db, 'INSERT INTO plans (id, tenant_id, json) VALUES (?,?,?)', id, c.auth.tenantId, JSON.stringify({ primaryOnMain: false, ...plan, id }));
    return { id };
  });

  app.get('/plans', BUILDER_ROLES, (c) => [...loadCatalog(c.db, c.auth.tenantId).plans.values()]);

  app.get('/plans/fit', 'any', (c) => {
    const parcelId = c.url.searchParams.get('parcelId') ?? '';
    const builder = c.url.searchParams.get('builderId') ?? c.auth.tenantId;
    const p = need(loadParcel(c.db, parcelId), 'Parcel');
    const env = envelope(p);
    const system = c.url.searchParams.get('system') ?? 'wood_panel';
    const rules = tenantSettings(c.db, builder).systemRules?.[system] ?? null;
    const rows = [...loadCatalog(c.db, builder).plans.values()].map((plan) => ({ plan, fit: planFitsUnder(plan, env, p, rules) }));
    return { envelope: env, system, systemRules: rules, fits: rows.filter((r) => r.fit.fits), doesNotFit: rows.filter((r) => !r.fit.fits) };
  });
}

export { PLAN_FIELDS };
