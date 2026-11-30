// 04 — CAD core, our own engine (v0: parametric massing on the real lot).
// Per Miguel's ruling we build our own engine. v0 produces a geometric model
// of the house placed on the parcel, checks it against the parcel's legal
// envelope, and exports OBJ for any 3D viewer. Later versions add rooms,
// openings, MEP and structure from the plan's own drawing data.
// Nothing here invents engineering values: floor heights come from the plan,
// freeboard comes from the municipality setting (null = flagged, not guessed).

import { buildableRect, envelope, planFits } from '../core/envelope.ts';
import { App, BUILDER_ROLES, RawResponse, bad, need } from '../core/http.ts';
import { catalogFor, loadProject, tenantSettings } from '../core/repo.ts';
import type { Parcel, Plan, StructuralSystem } from '../core/types.ts';

export interface Vec2 { x: number; y: number }
export interface Wall { id: string; floor: number; start: Vec2; end: Vec2; lengthFt: number; heightFt: number; exterior: boolean }
export interface Floor { level: number; baseElevationFt: number; heightFt: number; grossAreaSqFt: number }
export interface MassingModel {
  engine: 'cph-massing'; version: 1;
  units: 'ft'; origin: 'front-left lot corner; x along street, y into the lot';
  parcelId: string; planId: string; elevation: string | null; structuralSystem: StructuralSystem;
  lot: { widthFt: number; depthFt: number };
  buildableArea: { x0: number; y0: number; x1: number; y1: number };
  footprint: { x0: number; y0: number; x1: number; y1: number; widthFt: number; depthFt: number; rotated: boolean };
  finishedFloorElevationFt: number | null;
  floors: Floor[];
  walls: Wall[];
  quantities: {
    footprintSqFt: number; conditionedSqFt: number; perimeterLf: number;
    exteriorWallSqFt: number; roofProjectedSqFt: number; foundationSqFt: number; storyCount: number;
  };
}

export function buildMassing(plan: Plan, parcel: Parcel, elevation: string | null, system: StructuralSystem, freeboardFt: number | null): MassingModel {
  const r = buildableRect(parcel);
  const sb = parcel.setbacksFt;
  let w = plan.footprintWidthFt, d = plan.footprintDepthFt, rotated = false;
  if (w > r.w && d <= r.w) { [w, d] = [d, w]; rotated = true; }
  const x0 = sb.side + Math.max(0, (r.w - w) / 2);
  const y0 = sb.front;
  const fp = { x0, y0, x1: x0 + w, y1: y0 + d, widthFt: w, depthFt: d, rotated };
  const floorH = plan.heightFt / plan.stories; // from plan data; roof volume not modeled in v0
  const ffe = parcel.baseFloodElevationFt !== null && freeboardFt !== null ? parcel.baseFloodElevationFt + freeboardFt : null;
  const floors: Floor[] = [];
  const walls: Wall[] = [];
  const corners: Vec2[] = [{ x: fp.x0, y: fp.y0 }, { x: fp.x1, y: fp.y0 }, { x: fp.x1, y: fp.y1 }, { x: fp.x0, y: fp.y1 }];
  const perFloorArea = plan.sqFt / plan.stories;
  for (let i = 0; i < plan.stories; i++) {
    floors.push({ level: i + 1, baseElevationFt: i * floorH, heightFt: floorH, grossAreaSqFt: Math.round(perFloorArea) });
    for (let k = 0; k < 4; k++) {
      const a = corners[k], b = corners[(k + 1) % 4];
      walls.push({ id: `F${i + 1}-W${k + 1}`, floor: i + 1, start: a, end: b, lengthFt: Math.hypot(b.x - a.x, b.y - a.y), heightFt: floorH, exterior: true });
    }
  }
  const perimeter = 2 * (w + d);
  return {
    engine: 'cph-massing', version: 1, units: 'ft', origin: 'front-left lot corner; x along street, y into the lot',
    parcelId: parcel.id, planId: plan.id, elevation, structuralSystem: system,
    lot: { widthFt: parcel.lotWidthFt, depthFt: parcel.lotDepthFt },
    buildableArea: { x0: sb.side, y0: sb.front, x1: sb.side + r.w, y1: sb.front + r.d },
    footprint: fp, finishedFloorElevationFt: ffe, floors, walls,
    quantities: {
      footprintSqFt: w * d, conditionedSqFt: plan.sqFt, perimeterLf: perimeter,
      exteriorWallSqFt: Math.round(perimeter * floorH * plan.stories), roofProjectedSqFt: w * d,
      foundationSqFt: plan.footprintSqFt, storyCount: plan.stories,
    },
  };
}

export interface CodeCheck { ok: boolean; violations: string[]; warnings: string[]; checked: string[] }

export function codeCheck(m: MassingModel, plan: Plan, parcel: Parcel): CodeCheck {
  const env = envelope(parcel);
  const fit = planFits(plan, env, parcel);
  const violations = [...env.blockers, ...fit.reasons];
  const warnings: string[] = [];
  const b = m.buildableArea, f = m.footprint;
  if (f.x0 < b.x0 || f.y0 < b.y0 || f.x1 > b.x1 || f.y1 > b.y1) violations.push('Footprint crosses a setback line.');
  if (m.elevation && !fit.allowedElevations.includes(m.elevation)) violations.push(`Exterior style "${m.elevation}" is not allowed on this parcel.`);
  if (parcel.baseFloodElevationFt !== null && m.finishedFloorElevationFt === null) warnings.push('Flood freeboard for this municipality is not encoded — finished floor elevation must be set by the engineer of record.');
  warnings.push('v0 checks the parcel envelope only. Building-code structure, wind and energy compliance are confirmed by the engineer of record.');
  return {
    ok: violations.length === 0, violations: [...new Set(violations)], warnings,
    checked: ['zoning use', 'setbacks', 'lot coverage', 'floor-area ratio', 'stories', 'height', 'footprint shape', 'HOA styles', 'flood elevation (flag)'],
  };
}

export function toObj(m: MassingModel): string {
  const lines = ['# CPH massing model v1 — units ft, Y up', `o house_${m.planId}`];
  let v = 0;
  const base = m.finishedFloorElevationFt ?? 0;
  for (const fl of m.floors) {
    const z0 = base + fl.baseElevationFt, z1 = z0 + fl.heightFt;
    const { x0, y0, x1, y1 } = m.footprint;
    for (const [x, z] of [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]) lines.push(`v ${x} ${z0} ${z}`);
    for (const [x, z] of [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]) lines.push(`v ${x} ${z1} ${z}`);
    const o = v + 1;
    lines.push(`g floor_${fl.level}`,
      `f ${o} ${o + 1} ${o + 2} ${o + 3}`, `f ${o + 4} ${o + 7} ${o + 6} ${o + 5}`,
      `f ${o} ${o + 4} ${o + 5} ${o + 1}`, `f ${o + 1} ${o + 5} ${o + 6} ${o + 2}`,
      `f ${o + 2} ${o + 6} ${o + 7} ${o + 3}`, `f ${o + 3} ${o + 7} ${o + 4} ${o}`);
    v += 8;
  }
  lines.push('o lot', `v 0 0 0`, `v ${m.lot.widthFt} 0 0`, `v ${m.lot.widthFt} 0 ${m.lot.depthFt}`, `v 0 0 ${m.lot.depthFt}`, `f ${v + 1} ${v + 2} ${v + 3} ${v + 4}`);
  return lines.join('\n') + '\n';
}

export function modelForProject(c: { db: any; auth: any }, projectId: string) {
  const p = loadProject(c.db, c.auth, projectId);
  if (!p.parcelId || !p.planId) throw bad('Pick land and a house first');
  const cat = catalogFor(c.db, p);
  const parcel = need(cat.parcels.get(p.parcelId), 'Parcel');
  const plan = need(cat.plans.get(p.planId), 'Plan');
  const fb = tenantSettings(c.db, p.builderId).freeboardFt?.[parcel.municipalityId] ?? null;
  const model = buildMassing(plan, parcel, p.elevation, p.structuralSystem, fb);
  return { project: p, parcel, plan, model, check: codeCheck(model, plan, parcel) };
}

export function mount(app: App) {
  app.get('/projects/:id/model', BUILDER_ROLES, (c) => { const r = modelForProject(c, c.params[0]); return { model: r.model, codeCheck: r.check }; });
  app.get('/projects/:id/model.obj', BUILDER_ROLES, (c) => new RawResponse('model/obj', toObj(modelForProject(c, c.params[0]).model)));
}
