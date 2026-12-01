// 10 — Takeoff + margin engine (core IP). Quantities come from our own CAD
// model; unit costs come from the builder's cost book (each with its spec sheet).
// Margin is checked against the builder's own 30% definition. A miss flags the
// BUILDER — the buyer's approved total never changes without a new approval.

import { all, run } from '../core/db.ts';
import { App, BUILDER_ROLES, HttpError, bad, newId, now, requireFields } from '../core/http.ts';
import { loadProject, observe, tenantSettings } from '../core/repo.ts';
import type { RegisterLine } from '../core/types.ts';
import { modelForProject, type MassingModel } from './04-cad.ts';

export const UNITS = ['sqft_conditioned', 'sqft_footprint', 'sqft_ext_wall', 'sqft_roof', 'lf_perimeter', 'sqft_foundation', 'each_project', 'per_option'] as const;
export type Unit = (typeof UNITS)[number];

export interface CostItem { id: string; code: string; name: string; unit: Unit; system: string | null; libraryItemId: string | null; costCentsPerUnit: number | null; specSheetRef: string | null }

export interface MarginSettings { basis: 'gross_margin' | 'markup' | null; targetPct: number; mode: 'target' | 'floor' }

export function quantityFor(unit: Unit, q: MassingModel['quantities']): number {
  switch (unit) {
    case 'sqft_conditioned': return q.conditionedSqFt;
    case 'sqft_footprint': return q.footprintSqFt;
    case 'sqft_ext_wall': return q.exteriorWallSqFt;
    case 'sqft_roof': return q.roofProjectedSqFt;
    case 'lf_perimeter': return q.perimeterLf;
    case 'sqft_foundation': return q.foundationSqFt;
    case 'each_project': return 1;
    default: return 0;
  }
}

export function computeTakeoff(model: MassingModel, registerLines: RegisterLine[], costs: CostItem[], margin: MarginSettings | null) {
  const system = model.structuralSystem;
  const picked = new Set(registerLines.filter((l) => l.itemId).map((l) => l.itemId));
  const lines = costs
    .filter((ci) => !ci.system || ci.system === system)
    .filter((ci) => ci.unit !== 'per_option' || (ci.libraryItemId && picked.has(ci.libraryItemId)))
    .map((ci) => {
      const qty = ci.unit === 'per_option' ? 1 : quantityFor(ci.unit, model.quantities);
      return { code: ci.code, name: ci.name, unit: ci.unit, qty, unitCostCents: ci.costCentsPerUnit, specSheetRef: ci.specSheetRef,
        totalCents: ci.costCentsPerUnit === null ? null : Math.round(qty * ci.costCentsPerUnit) };
    });
  const pending = lines.filter((l) => l.totalCents === null).map((l) => l.code);
  const empty = lines.length === 0;
  const costCents = pending.length || empty ? null : lines.reduce((s, l) => s + (l.totalCents ?? 0), 0);
  // Revenue the builder earns on the build = approved total minus land and demolition (pass-through).
  const revenueCents = registerLines.filter((l) => l.kind !== 'land' && l.kind !== 'demolition').reduce((s, l) => s + (l.priceCents ?? 0), 0);
  let grossMarginPct: number | null = null, markupPct: number | null = null;
  if (costCents !== null && revenueCents > 0) {
    grossMarginPct = round2(((revenueCents - costCents) / revenueCents) * 100);
    markupPct = costCents > 0 ? round2(((revenueCents - costCents) / costCents) * 100) : null;
  }
  let result: { meets: boolean | null; reason: string };
  if (empty) result = { meets: null, reason: 'Your cost book is empty — add cost items to run the takeoff' };
  else if (costCents === null) result = { meets: null, reason: `Costs pending from cost book: ${pending.join(', ')}` };
  else if (!margin || margin.basis === null) result = { meets: null, reason: 'The 30% definition (gross margin vs markup) is not set — both are shown' };
  else {
    const achieved = margin.basis === 'gross_margin' ? grossMarginPct : markupPct;
    const meets = achieved !== null && achieved >= margin.targetPct;
    result = { meets, reason: meets ? `${margin.basis} ${achieved}% meets the ${margin.targetPct}% ${margin.mode}` : `${margin.basis} ${achieved}% is under the ${margin.targetPct}% ${margin.mode} — builder-side flag; buyer price unchanged` };
  }
  return { system, lines, pendingCostCodes: pending, costCents, revenueCents, grossMarginPct, markupPct, margin, ...result, quantities: model.quantities };
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function loadCosts(db: any, tenantId: string): CostItem[] {
  return all(db, 'SELECT id, code, json, cost_cents_per_unit, spec_sheet_ref FROM cost_items WHERE tenant_id = ?', tenantId)
    .map((r) => ({ ...JSON.parse(r.json), id: r.id, code: r.code, costCentsPerUnit: r.cost_cents_per_unit, specSheetRef: r.spec_sheet_ref }));
}

export function mount(app: App) {
  app.post('/cost-items', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['code', 'name', 'unit']);
    if (!UNITS.includes(c.body.unit)) throw bad(`unit must be one of ${UNITS.join(', ')}`);
    if (c.body.unit === 'per_option' && !c.body.libraryItemId) throw bad('per_option costs need libraryItemId');
    const id = c.body.id ?? newId('cost');
    run(c.db, 'INSERT INTO cost_items (id, tenant_id, code, json) VALUES (?,?,?,?)', id, c.auth.tenantId, c.body.code,
      JSON.stringify({ name: c.body.name, unit: c.body.unit, system: c.body.system ?? null, libraryItemId: c.body.libraryItemId ?? null, taskKey: c.body.taskKey ?? null }));
    return { id };
  });
  app.get('/cost-items', BUILDER_ROLES, (c) => loadCosts(c.db, c.auth.tenantId));

  app.post('/projects/:id/takeoff', BUILDER_ROLES, (c) => {
    const m = modelForProject(c, c.params[0]);
    if (m.project.status !== 'approved') throw new HttpError(409, 'Takeoff runs on the approved (frozen) register');
    const margin: MarginSettings | null = tenantSettings(c.db, c.auth.tenantId).margin ?? null;
    const t = computeTakeoff(m.model, m.project.approvedRegister!.lines, loadCosts(c.db, c.auth.tenantId), margin);
    const id = newId('tko');
    run(c.db, 'INSERT INTO takeoffs (id, tenant_id, project_id, json, created_at) VALUES (?,?,?,?,?)', id, c.auth.tenantId, m.project.id, JSON.stringify(t), now());
    if (t.meets === false) observe(c.db, c.auth.tenantId, 'takeoff_miss', loadProject(c.db, c.auth, c.params[0]).intake.area, { system: t.system, basis: margin?.basis ?? null });
    return { id, ...t };
  });
}
