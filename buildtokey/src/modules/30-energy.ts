// 30 — Energy pre-check on the ACTUAL called-out products (G20).
// The jurisdiction's limits are platform data with a source (loaded by the admin from the
// adopted energy code — never typed from memory). The check compares the house built with
// the chosen windows / doors / assemblies against the same house at the code limits
// (total U×A, plus the window SHGC cap). It is a PRE-CHECK: the energy engineer runs and
// seals the official calculation; this tells everyone early whether the products work.

import { all, one, run } from '../core/db.ts';
import { App, BUILDER_ROLES, HttpError, bad, need, now, requireFields } from '../core/http.ts';
import { catalogFor, loadProject } from '../core/repo.ts';
import { modelForProject } from './04-cad.ts';
import { productsHash, projectProducts } from './29-vendors.ts';

const LIMIT_KEYS = ['fenestrationMaxU', 'fenestrationMaxShgc', 'doorMaxU', 'wallMinR', 'ceilingMinR', 'floorMinR'] as const;
const uOf = (s: any) => (s?.uFactor != null ? s.uFactor : s?.rValue ? 1 / s.rValue : null);

export function mount(app: App) {
  app.post('/admin/energy-limits', 'admin', (c) => {
    requireFields(c.body, ['jurisdiction', 'limits', 'source', 'sourceAsOf']);
    const limits: Record<string, number | null> = {};
    for (const k of LIMIT_KEYS) {
      const v = c.body.limits[k];
      if (v === undefined || v === null) { limits[k] = null; continue; }
      if (!(Number.isFinite(v) && v > 0)) throw bad(`${k} must be a positive number`);
      limits[k] = v;
    }
    run(c.db, 'INSERT INTO energy_limits (jurisdiction, json, source, source_as_of, verified_at) VALUES (?,?,?,?,?) ON CONFLICT(jurisdiction) DO UPDATE SET json = excluded.json, source = excluded.source, source_as_of = excluded.source_as_of, verified_at = excluded.verified_at',
      String(c.body.jurisdiction), JSON.stringify(limits), String(c.body.source), String(c.body.sourceAsOf), c.body.verified ? now() : null);
    return { jurisdiction: c.body.jurisdiction, limits, verified: !!c.body.verified };
  });

  app.post('/projects/:id/energy-check', BUILDER_ROLES, (c) => {
    const p = loadProject(c.db, c.auth, c.params[0]);
    const parcel = p.parcelId ? catalogFor(c.db, p).parcels.get(p.parcelId) as any : null;
    if (!parcel) throw bad('Pick land first');
    // most specific limits win: municipality, then state
    const places = [parcel.municipalityId, parcel.state].filter(Boolean);
    const lim = all(c.db, `SELECT jurisdiction, json, source, source_as_of FROM energy_limits WHERE jurisdiction IN (${places.map(() => '?').join(',')})`, ...places)
      .sort((x, y) => places.indexOf(x.jurisdiction) - places.indexOf(y.jurisdiction))[0];
    if (!lim) throw new HttpError(409, `No energy code limits loaded for ${parcel.municipalityId} — nothing is assumed`);
    const L = JSON.parse(lim.json);
    const prods = Object.fromEntries(projectProducts(c.db, p.id).map((x) => [x.category, x]));
    const need1 = ['windows', 'exterior_doors', 'wall_assembly', 'ceiling_assembly'];
    const missing = need1.filter((k) => !prods[k]);
    const q = modelForProject(c, p.id).model.quantities;
    const plan = p.planId ? catalogFor(c.db, p).plans.get(p.planId) as any : null;
    const windowSqFt = Number(c.body.windowAreaSqFt ?? plan?.windowAreaSqFt ?? NaN), doorSqFt = Number(c.body.doorAreaSqFt ?? plan?.doorAreaSqFt ?? NaN);
    if (!Number.isFinite(windowSqFt) || !Number.isFinite(doorSqFt)) throw bad('Window and exterior door areas are needed (from the plan or windowAreaSqFt / doorAreaSqFt) — they are never assumed');
    if (missing.length) return { pass: false, missing, reasons: [`Call out the actual products first: ${missing.join(', ')}`] };

    const wallNet = Math.max(0, q.exteriorWallSqFt - windowSqFt - doorSqFt);
    const parts = [
      { part: 'windows', area: windowSqFt, u: uOf(prods.windows.specs), refU: L.fenestrationMaxU },
      { part: 'exterior_doors', area: doorSqFt, u: uOf(prods.exterior_doors.specs), refU: L.doorMaxU ?? L.fenestrationMaxU },
      { part: 'walls', area: wallNet, u: uOf(prods.wall_assembly.specs), refU: L.wallMinR ? 1 / L.wallMinR : null },
      { part: 'ceiling', area: q.roofProjectedSqFt, u: uOf(prods.ceiling_assembly.specs), refU: L.ceilingMinR ? 1 / L.ceilingMinR : null },
      ...(prods.floor_assembly && L.floorMinR ? [{ part: 'floor', area: q.foundationSqFt, u: uOf(prods.floor_assembly.specs), refU: 1 / L.floorMinR }] : []),
    ];
    const noLimit = parts.filter((x) => x.refU == null).map((x) => x.part);
    if (noLimit.length) return { pass: false, missing: [], reasons: [`The loaded code limits have no value for ${noLimit.join(', ')} — load them from the adopted code`] };
    const proposedUA = parts.reduce((s, x) => s + x.area * x.u!, 0), referenceUA = parts.reduce((s, x) => s + x.area * x.refU!, 0);
    const reasons: string[] = [];
    const shgc = prods.windows.specs.shgc;
    if (L.fenestrationMaxShgc != null && (shgc == null || shgc > L.fenestrationMaxShgc)) reasons.push(`Window SHGC ${shgc ?? 'not rated'} is over the ${L.fenestrationMaxShgc} limit`);
    if (proposedUA > referenceUA) reasons.push(`Envelope U×A ${proposedUA.toFixed(1)} is over the code house ${referenceUA.toFixed(1)}`);
    const result = {
      pass: reasons.length === 0, jurisdiction: lim.jurisdiction, source: lim.source, sourceAsOf: lim.source_as_of,
      proposedUA: Math.round(proposedUA * 10) / 10, referenceUA: Math.round(referenceUA * 10) / 10,
      parts: parts.map((x) => ({ part: x.part, areaSqFt: Math.round(x.area), u: Math.round(x.u! * 1000) / 1000, codeU: Math.round(x.refU! * 1000) / 1000 })),
      products: Object.values(prods).map((x: any) => ({ category: x.category, name: x.name, productId: x.productId })),
      reasons: reasons.length ? reasons : ['Products meet the loaded limits — the energy engineer runs and seals the official calculation'],
      productsHash: productsHash(c.db, p.id), kind: 'pre-check', at: now(),
    };
    run(c.db, 'INSERT INTO energy_runs (project_id, json, at) VALUES (?,?,?)', p.id, JSON.stringify(result), now());
    return result;
  });
  app.get('/projects/:id/energy-check', [...BUILDER_ROLES, 'engineer'], (c) => {
    loadProject(c.db, c.auth, c.params[0]);
    return all(c.db, 'SELECT json FROM energy_runs WHERE project_id = ? ORDER BY id DESC LIMIT 5', c.params[0]).map((r) => JSON.parse(r.json));
  });
}
