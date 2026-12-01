// 33 — Outdoor living + the pool / waterfront rule layer (G26).
// Pool setbacks are NOT house setbacks; pool + deck often count toward lot coverage or
// impervious limits; waterfront lots add a seawall distance. These rules are platform data
// per municipality, with their source — never assumed. A pool, outdoor kitchen or VIP outdoor
// design can be priced in the design studio like anything else, but the project cannot be
// approved with a pool until the placement passes this check (Stage 1 governs Stage 2).

import { one, run } from '../core/db.ts';
import { App, BUILDER_ROLES, HttpError, bad, now, requireFields } from '../core/http.ts';
import { catalogFor, loadProject } from '../core/repo.ts';

const num = (v: any) => (v === null || v === undefined ? null : Number(v));

export function outdoorRules(db: any, municipalityId: string) {
  const r = one(db, 'SELECT json, source, source_as_of, verified_at FROM outdoor_rules WHERE municipality_id = ?', municipalityId);
  return r ? { ...JSON.parse(r.json), source: r.source, sourceAsOf: r.source_as_of, verified: !!r.verified_at } : null;
}

/** Latest passing pool check for a project, if any (used by approval). */
export function poolCleared(db: any, projectId: string) {
  const r = one(db, 'SELECT json FROM outdoor_checks WHERE project_id = ? ORDER BY id DESC LIMIT 1', projectId);
  const d = r ? JSON.parse(r.json) : null;
  return !!(d?.pass && d.pool);
}

export function mount(app: App) {
  app.post('/admin/outdoor-rules', 'admin', (c) => {
    requireFields(c.body, ['municipalityId', 'rules', 'source', 'sourceAsOf']);
    const r = c.body.rules;
    const sb = r.poolSetbackFt ?? {};
    for (const k of ['front', 'rear', 'side']) if (!(Number.isFinite(sb[k]) && sb[k] >= 0)) throw bad(`poolSetbackFt.${k} is required (from the code)`);
    const rules = {
      poolSetbackFt: { front: sb.front, rear: sb.rear, side: sb.side },
      poolToHouseMinFt: num(r.poolToHouseMinFt),
      seawallSetbackFt: num(r.seawallSetbackFt),
      poolCountsTowardCoverage: !!r.poolCountsTowardCoverage, deckCountsTowardCoverage: !!r.deckCountsTowardCoverage,
      imperviousMaxPct: num(r.imperviousMaxPct),
      barrierCodeRef: r.barrierCodeRef ? String(r.barrierCodeRef).slice(0, 120) : null,
      separatePoolPermit: !!r.separatePoolPermit,
      poolDocuments: Array.isArray(r.poolDocuments) ? r.poolDocuments.map((d: any) => String(d).replace(/[^a-z0-9_]/gi, '_').slice(0, 40)).slice(0, 12) : null,
      coastalStepsRef: r.coastalStepsRef ? String(r.coastalStepsRef).slice(0, 200) : null,
    };
    run(c.db, 'INSERT INTO outdoor_rules (municipality_id, json, source, source_as_of, verified_at) VALUES (?,?,?,?,?) ON CONFLICT(municipality_id) DO UPDATE SET json = excluded.json, source = excluded.source, source_as_of = excluded.source_as_of, verified_at = excluded.verified_at',
      c.body.municipalityId, JSON.stringify(rules), String(c.body.source), String(c.body.sourceAsOf), c.body.verified ? now() : null);
    return { municipalityId: c.body.municipalityId, ...rules };
  });

  // Where can the pool go? Positions are measured from the lot lines (rectangular lot, phase 1).
  app.post('/projects/:id/outdoor/check', BUILDER_ROLES, (c) => {
    const p = loadProject(c.db, c.auth, c.params[0]);
    const cat = catalogFor(c.db, p);
    const parcel = p.parcelId ? cat.parcels.get(p.parcelId) : null;
    const plan = p.planId ? cat.plans.get(p.planId) : null;
    if (!parcel || !plan) throw bad('Pick land and a house first');
    const rules = outdoorRules(c.db, parcel.municipalityId);
    if (!rules) throw new HttpError(409, `No pool / outdoor rules loaded for ${parcel.municipalityId} — no source, so nothing is placed`);
    const reasons: string[] = [], ok: string[] = [];
    const lotArea = parcel.lotWidthFt * parcel.lotDepthFt;
    const pool = c.body.pool ?? null;
    let poolArea = 0;
    if (pool) {
      for (const k of ['widthFt', 'lengthFt', 'fromRearFt', 'fromLeftFt']) if (!(Number.isFinite(pool[k]) && pool[k] >= 0)) throw bad(`pool.${k} is required`);
      poolArea = pool.widthFt * pool.lengthFt;
      const fromRight = parcel.lotWidthFt - pool.fromLeftFt - pool.widthFt;
      const fromFront = parcel.lotDepthFt - pool.fromRearFt - pool.lengthFt;
      const houseRear = Number.isFinite(c.body.houseRearLineFt) ? c.body.houseRearLineFt : parcel.setbacksFt.front + plan.footprintDepthFt;
      const gapToHouse = fromFront - houseRear;
      if (fromRight < 0 || fromFront < 0) reasons.push('The pool runs off the lot.');
      if (pool.fromRearFt < rules.poolSetbackFt.rear) reasons.push(`Pool is ${pool.fromRearFt} ft from the rear line; the code needs ${rules.poolSetbackFt.rear} ft.`);
      if (Math.min(pool.fromLeftFt, fromRight) < rules.poolSetbackFt.side) reasons.push(`Pool is ${Math.min(pool.fromLeftFt, fromRight)} ft from a side line; the code needs ${rules.poolSetbackFt.side} ft.`);
      if (fromFront < rules.poolSetbackFt.front) reasons.push(`Pool is ${fromFront} ft from the front line; the code needs ${rules.poolSetbackFt.front} ft.`);
      if (gapToHouse < 0) reasons.push('The pool overlaps the house.');
      else if (rules.poolToHouseMinFt != null && gapToHouse < rules.poolToHouseMinFt) reasons.push(`Pool is ${gapToHouse} ft from the house; the code needs ${rules.poolToHouseMinFt} ft.`);
      if (rules.seawallSetbackFt != null) {
        if (c.body.waterfront === true && !Number.isFinite(c.body.distanceToSeawallFt)) reasons.push('Waterfront lot: give the pool’s distance to the seawall.');
        else if (c.body.waterfront === true && c.body.distanceToSeawallFt < rules.seawallSetbackFt) reasons.push(`Pool is ${c.body.distanceToSeawallFt} ft from the seawall; the code needs ${rules.seawallSetbackFt} ft.`);
      }
      if (!reasons.length) ok.push(`Pool fits: ${pool.fromRearFt} ft from the rear, ${Math.min(pool.fromLeftFt, fromRight)} ft from the sides, ${gapToHouse} ft from the house.`);
    }
    const deck = Math.max(0, Number(c.body.deckSqFt ?? 0)), kitchen = Math.max(0, Number(c.body.outdoorKitchenSqFt ?? 0));
    const covered = plan.footprintSqFt + (rules.poolCountsTowardCoverage ? poolArea : 0) + (rules.deckCountsTowardCoverage ? deck + kitchen : 0);
    const coverageCap = Math.floor((lotArea * parcel.maxCoveragePct) / 100);
    if (covered > coverageCap) reasons.push(`Lot coverage would be ${covered.toLocaleString()} sq ft; the limit is ${coverageCap.toLocaleString()} sq ft (${parcel.maxCoveragePct}%).`);
    else ok.push(`Lot coverage ${covered.toLocaleString()} of ${coverageCap.toLocaleString()} sq ft.`);
    if (rules.imperviousMaxPct != null) {
      const imp = plan.footprintSqFt + poolArea + deck + kitchen + Math.max(0, Number(c.body.drivewaySqFt ?? 0));
      const cap = Math.floor((lotArea * rules.imperviousMaxPct) / 100);
      if (imp > cap) reasons.push(`Impervious area ${imp.toLocaleString()} sq ft is over the ${cap.toLocaleString()} sq ft limit.`);
    }
    const permitNotes = [rules.separatePoolPermit ? 'The pool needs its own permit in this municipality.' : null, rules.barrierCodeRef ? `Pool barrier / fence: ${rules.barrierCodeRef}.` : null, c.body.waterfront && rules.coastalStepsRef ? `Coastal steps: ${rules.coastalStepsRef}.` : null].filter(Boolean);
    const result = { pass: reasons.length === 0, pool: !!pool, reasons, ok, permitNotes, rulesSource: rules.source, rulesVerified: rules.verified, input: { pool, deckSqFt: deck, outdoorKitchenSqFt: kitchen, waterfront: !!c.body.waterfront }, at: now() };
    run(c.db, 'INSERT INTO outdoor_checks (project_id, json, at) VALUES (?,?,?)', p.id, JSON.stringify(result), now());
    return result;
  });
}
