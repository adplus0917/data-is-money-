// 06 — Structural system choice: wood panels, concrete panels or steel.
// The pick routes takeoff cost codes and manufacturer matching. Code path and
// structural design are the engineer of record's call — not asserted here.

import { all } from '../core/db.ts';
import { App, BUILDER_ROLES, HttpError, bad } from '../core/http.ts';
import { appendHomeEvent, catalogFor, homeForProject, loadProject, saveProject, tenantSettings } from '../core/repo.ts';
import { envelope, planFitsUnder } from '../core/envelope.ts';
import { buildMassing } from './04-cad.ts';
import { computeTakeoff, loadCosts } from './10-takeoff.ts';
import { panelize } from './14-manufacturer.ts';
import { registerFor } from '../core/register.ts';
import type { StructuralSystem } from '../core/types.ts';

export const SYSTEMS: Record<StructuralSystem, { name: string; costCodePrefix: string }> = {
  stick_built: { name: 'Build it yourself (stick-built)', costCodePrefix: 'STICK' },
  wood_panel: { name: 'Wood panels', costCodePrefix: 'WOOD' },
  concrete_panel: { name: 'Concrete panels', costCodePrefix: 'CONC' },
  steel: { name: 'Steel panels / framing', costCodePrefix: 'STEEL' },
};

export function manufacturersFor(db: any, system: StructuralSystem) {
  return all(db, "SELECT id, name, settings_json FROM tenants WHERE kind = 'manufacturer'")
    .map((t) => ({ id: t.id, name: t.name, s: JSON.parse(t.settings_json) }))
    .filter((t) => (t.s.systems ?? []).includes(system) && t.s.dbprCertification)
    .map((t) => ({ id: t.id, name: t.name, dbprCertification: t.s.dbprCertification }));
}

export function mount(app: App) {
  app.get('/structural-systems', 'any', (c) =>
    Object.entries(SYSTEMS).map(([id, s]) => ({ id, ...s, certifiedManufacturers: manufacturersFor(c.db, id as StructuralSystem) })));
  app.get('/projects/:id/systems', BUILDER_ROLES, (c) => compareSystems(c, c.params[0]));

  // G15: the design INDICATES a path (the permit drawings depend on it); the branch is
  // COMMITTED only after the permit is issued. Committing a different path than the one
  // permitted needs a change order — the drawings and the price change with it.
  app.post('/projects/:id/build-path/commit', BUILDER_ROLES, (c) => {
    const p = loadProject(c.db, c.auth, c.params[0]);
    const path = (c.body.path ?? p.structuralSystem) as StructuralSystem;
    if (!(path in SYSTEMS)) throw bad('path must be stick_built, wood_panel, concrete_panel or steel');
    if (p.status !== 'approved') throw new HttpError(409, 'Commit the build path on the signed project');
    const pk = all(c.db, 'SELECT json FROM permit_packages WHERE project_id = ?', p.id)[0];
    const permit = pk ? JSON.parse(pk.json) : null;
    if (!permit || permit.status !== 'issued') throw new HttpError(409, 'The build path is committed after the permit is issued');
    if (path !== p.structuralSystem) throw new HttpError(409, `The permit was drawn for ${SYSTEMS[p.structuralSystem].name}. Switching to ${SYSTEMS[path].name} needs a change order (new drawings, new price).`);
    if (all(c.db, 'SELECT 1 FROM build_path_commits WHERE project_id = ?', p.id).length) throw new HttpError(409, 'Build path already committed');
    const makers = manufacturersFor(c.db, path);
    if (path !== 'stick_built' && !makers.length) throw new HttpError(409, `No certified ${SYSTEMS[path].name.toLowerCase()} manufacturer is connected yet`);
    c.db.prepare('INSERT INTO build_path_commits (project_id, tenant_id, path, committed_at, committed_by) VALUES (?,?,?,?,?)').run(p.id, c.auth.tenantId, path, new Date().toISOString(), c.auth.accountId);
    const home = homeForProject(c.db, p.id);
    if (home) appendHomeEvent(c.db, home, 'build_path_committed', { path, permitNumber: permit.permitNumber }, c.auth.accountId, true);
    return { path, name: SYSTEMS[path].name, permitNumber: permit.permitNumber, next: path === 'stick_built' ? 'Run the full takeoff — every material line becomes a purchase order' : 'Route the production package to a certified manufacturer', manufacturers: makers };
  });
  app.post('/projects/:id/structure', BUILDER_ROLES, (c) => {
    const p = loadProject(c.db, c.auth, c.params[0]);
    if (p.status !== 'draft') throw new HttpError(409, 'R7: approved project is frozen — open a change order');
    if (!(c.body.system in SYSTEMS)) throw bad('system must be stick_built, wood_panel, concrete_panel or steel');
    if (p.planId && p.parcelId) {
      const cat = catalogFor(c.db, p);
      const parcel = cat.parcels.get(p.parcelId)!, plan = cat.plans.get(p.planId)!;
      const fit = planFitsUnder(plan, envelope(parcel), parcel, tenantSettings(c.db, p.builderId).systemRules?.[c.body.system]);
      if (!fit.fits) throw new HttpError(422, `This house does not fit the lot as ${SYSTEMS[c.body.system as StructuralSystem].name}`, fit.reasons);
    }
    const next: any = { ...p, structuralSystem: c.body.system as StructuralSystem };
    // Per-path pricing (builder's choice): the chosen path becomes a priced register line.
    if (tenantSettings(c.db, p.builderId).pricePerPath) next.selections = { ...p.selections, build_path: `build_path-${c.body.system}` };
    saveProject(c.db, next);
    return { structuralSystem: next.structuralSystem };
  });
}

// One design, priced and built multiple structural ways (patent candidate 5):
// the same design re-tested, re-taken-off and re-panelized under each system's rules.
export function compareSystems(c: any, projectId: string) {
  const p = loadProject(c.db, c.auth, projectId);
  if (!p.parcelId || !p.planId) throw bad('Pick land and a house first');
  const cat = catalogFor(c.db, p);
  const parcel = cat.parcels.get(p.parcelId)!, plan = cat.plans.get(p.planId)!;
  const settings = tenantSettings(c.db, p.builderId);
  const reg = p.approvedRegister ?? registerFor(p, cat);
  return (Object.keys(SYSTEMS) as StructuralSystem[]).map((system) => {
    const rules = settings.systemRules?.[system] ?? null;
    const fit = planFitsUnder(plan, envelope(parcel), parcel, rules);
    const model = buildMassing(plan, parcel, p.elevation, system, settings.freeboardFt?.[parcel.municipalityId] ?? null);
    const takeoff = computeTakeoff(model, reg.lines, loadCosts(c.db, p.builderId), settings.margin ?? null);
    const makers = manufacturersFor(c.db, system).map((m) => {
      const s = JSON.parse(all(c.db, 'SELECT settings_json FROM tenants WHERE id = ?', m.id)[0].settings_json);
      return { ...m, panels: s.maxPanelLengthFt ? panelize(model, Number(s.maxPanelLengthFt)).length : null };
    });
    return { system, name: SYSTEMS[system].name, current: p.structuralSystem === system, systemRules: rules, fits: fit.fits, fitReasons: fit.reasons,
      buildCostCents: takeoff.costCents, pendingCostCodes: takeoff.pendingCostCodes, grossMarginPct: takeoff.grossMarginPct, manufacturers: makers };
  });
}
