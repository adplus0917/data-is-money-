// 37 — Smart Design: the nationwide design + permitting engine (ported from smartdesign v0.1).
//
// Land's verdict IS the design brief. Design engines are PLUGGED, not built (our own massing
// engine is built in; Higharc / Revit-APS / Snaptrude sit behind one adapter seam). What we
// own is the part nobody sells: cited CODE PACKS + PERMIT-WORKFLOW PACKS per jurisdiction,
// grown by demand through the factory (extract → grounding check → named licensed reviewer).
//
// Honesty rules, in code:
//   * Only VERIFIED, cited records produce a limit; everything else is NO_SOURCE.
//   * Check results are item-by-item PASS / FAIL / NO_SOURCE / NEEDS_REVIEW. No roll-up
//     verdict, no "code compliant" stamp, certification is always null. Nothing is sealed here.
//   * ONE versioned model per house. A change versions it up; older renders become SUPERSEDED.
//   * AI walkthrough video is marketing-only in the data itself.
//   * A finish renders honestly only with a SKU + render material + the builder's own price.

import { all, one, run, tx } from '../core/db.ts';
import { App, BUILDER_ROLES, HttpError, bad, need, newId, now, requireFields, sha256 } from '../core/http.ts';
import { catalogFor, loadProject } from '../core/repo.ts';
import { modelForProject } from './04-cad.ts';

export const REQUIREMENT_KEYS = ['code_edition', 'design_wind_speed_mph', 'wind_exposure', 'energy_code', 'flood_design', 'product_approval', 'snow_load_psf', 'seismic_design_category'] as const;
export const RENDER_TIERS = ['LIVE_PREVIEW', 'PRODUCTION', 'HERO', 'AI_WALKTHROUGH'] as const;
const TIER_ENGINES: Record<string, string> = { LIVE_PREVIEW: 'enscape/d5-live', PRODUCTION: 'd5/twinmotion/blender-eevee', HERO: 'vray/blender-cycles', AI_WALKTHROUGH: 'blender-camera+higgsfield-seedance' };
const MARKETING_ONLY = new Set(['AI_WALKTHROUGH']);
const CREDENTIALS = ['PE', 'RA', 'plans_examiner'];
const NOT_A_CERTIFICATION = 'Item-by-item results with citations. This is not a certification of code compliance, and nothing in it is sealed. The seal belongs to a licensed engineer in the seal plug.';

// ---------- engine adapters (plugged, not built) ----------
export interface EngineModel {
  engine: string; engineModelRef: string;
  heightFt: number | null; stories: number | null; footprintSqFt: number | null;
  lotCoveragePct: number | null; imperviousPct: number | null;
  setbacksFt: { front?: number; side?: number; rear?: number };
  designWindSpeedMph: number | null; codeEditionUsed: string | null; ifcSha256: string | null;
}
export interface DesignEngineAdapter { name: string; defaultCodeEdition: string | null; assemble(brief: any): Promise<EngineModel> }
const engines = new Map<string, DesignEngineAdapter>();
export const registerDesignEngine = (a: DesignEngineAdapter) => engines.set(a.name, a);
export const clearDesignEngines = () => engines.clear();
// Named engines awaiting partner terms — listed so the UI can say "not connected", never faked.
const KNOWN_ENGINES = ['higharc', 'revit_aps', 'snaptrude'];

// ---------- render worker seam ----------
export type RenderWorker = (spec: any) => Promise<{ outputs: string[] }>;
let renderWorker: RenderWorker | null = null;
export const setRenderWorker = (w: RenderWorker | null) => { renderWorker = w; };

// ---------- code packs ----------
type Rec = { id: number; jurisdiction_id: string; kind: string; key: string; status: string; data: any };
function packRow(db: any, jid: string) { const r = one(db, 'SELECT json FROM code_packs WHERE jurisdiction_id = ?', jid); return r ? { jurisdictionId: jid, ...JSON.parse(r.json) } : null; }
function liveRecords(db: any, jid: string): Rec[] {
  return all(db, 'SELECT id, jurisdiction_id, kind, key, status, json FROM code_records WHERE jurisdiction_id = ? AND valid_to IS NULL ORDER BY id', jid).map((r) => ({ ...r, data: JSON.parse(r.json) }));
}
const usable = (r: Rec) => r.status === 'VERIFIED' && !!r.data.citation?.reviewer;

/** Most specific first: municipality → its parent (county) → state. */
export function packChain(db: any, jurisdictionId: string, stateId: string) {
  const out: any[] = [], seen = new Set<string>();
  let cur = packRow(db, jurisdictionId);
  while (cur && !seen.has(cur.jurisdictionId)) { out.push(cur); seen.add(cur.jurisdictionId); cur = cur.parentId ? packRow(db, cur.parentId) : null; }
  const st = packRow(db, stateId);
  if (st && !seen.has(st.jurisdictionId)) out.push(st);
  return out.map((p) => ({ ...p, records: liveRecords(db, p.jurisdictionId) }));
}
function findRequirement(chain: any[], key: string): Rec | null {
  for (const p of chain) { const r = p.records.find((x: Rec) => x.kind === 'requirement' && x.key === key && usable(x)); if (r) return r; }
  return null;
}
const srcOf = (r: Rec) => ({ name: r.data.citation.document, section: r.data.citation.section, url: r.data.citation.url, retrieved: r.data.citation.retrieved, reviewer: r.data.citation.reviewer });

/** The factory's automatic grounding check: section label and value must be printed in the source. */
export function groundingCheck(rec: { section?: string; value?: unknown }, sourceText: string): { ok: boolean; why: string } {
  const section = String(rec.section ?? '');
  if (!section || !sourceText.includes(section)) return { ok: false, why: `section "${section}" is not printed in the source` };
  const v = rec.value;
  if (typeof v === 'number') {
    const nums = new Set((sourceText.match(/\d[\d,]*\.?\d*/g) ?? []).map((t) => Number(t.replace(/,/g, ''))));
    if (!nums.has(v)) return { ok: false, why: `value ${v} is not printed in the source` };
  } else if (typeof v === 'string' && v && !sourceText.toLowerCase().includes(v.toLowerCase())) return { ok: false, why: `value "${v}" is not printed in the source` };
  return { ok: true, why: 'grounded' };
}

// ---------- the brief: Land's verdict as gates ----------
export function designBrief(db: any, auth: any, projectId: string) {
  const p = loadProject(db, auth, projectId);
  const cat = catalogFor(db, p);
  const parcel: any = p.parcelId ? cat.parcels.get(p.parcelId) : null;
  if (!parcel) throw bad('Pick land first');
  const pv = one(db, 'SELECT verified_at FROM parcels WHERE id = ?', parcel.id);
  // A gate is usable only when the parcel record is verified and the source is not demo data.
  const verified = !!pv?.verified_at && !/DEMO/i.test(parcel.source ?? '');
  const g = (key: string, value: any, unit: string | null) => ({ key, value, unit, status: verified && value !== null && value !== undefined ? 'VERIFIED' : 'NO_SOURCE', source: { name: parcel.source, asOf: parcel.sourceAsOf } });
  const lotSqFt = parcel.lotWidthFt * parcel.lotDepthFt;
  const gates = [
    g('setback_front_ft', parcel.setbacksFt?.front, 'ft'), g('setback_side_ft', parcel.setbacksFt?.side, 'ft'), g('setback_rear_ft', parcel.setbacksFt?.rear, 'ft'),
    g('max_height_ft', parcel.maxHeightFt, 'ft'), g('max_lot_coverage_pct', parcel.maxCoveragePct, '%'), g('max_impervious_pct', null, '%'),
    g('buildable_envelope_sqft', Math.floor((lotSqFt * parcel.maxCoveragePct) / 100), 'sqft'),
  ];
  const stateId = String(parcel.state ?? one(db, "SELECT json_extract(json, '$.state') AS s FROM parcels WHERE id = ?", parcel.id)?.s ?? '').toLowerCase() || null;
  const chain = packChain(db, parcel.municipalityId, stateId ?? '');
  const local = chain[0]?.jurisdictionId === parcel.municipalityId ? chain[0] : null;
  const state = stateId ? chain.find((x) => x.jurisdictionId === stateId) ?? null : null;
  const hasReq = (pk: any) => pk?.records.some((r: Rec) => r.kind === 'requirement' && usable(r));
  const hasFlow = (pk: any) => pk?.records.some((r: Rec) => r.kind === 'workflow_step' && usable(r));
  const engineEdition = [...engines.values()].map((e) => e.defaultCodeEdition).find(Boolean) ?? null;
  const tier = local && hasReq(local) && hasFlow(local) ? 'A' : hasReq(state) ? 'B' : engineEdition ? 'C' : 'D';
  const missing: string[] = [];
  if (!verified) missing.push('Land gates are not verified for this parcel (demo or unverified source) — gate checks say no source');
  if (!hasReq(local) && !hasReq(state)) missing.push(`No verified code pack for ${parcel.municipalityId}${stateId ? ` or ${stateId}` : ''}`);
  if (!chain.some(hasFlow)) missing.push(`No verified permit-workflow pack for ${parcel.municipalityId}`);
  if (tier !== 'A') {
    for (const kind of ['code', 'permit_workflow']) {
      if (kind === 'code' && hasReq(local)) continue;
      if (kind === 'permit_workflow' && chain.some(hasFlow)) continue;
      run(db, 'INSERT OR IGNORE INTO design_coverage (jurisdiction_id, pack_kind, project_id, at) VALUES (?,?,?,?)', parcel.municipalityId, kind, p.id, now());
    }
  }
  return { projectId: p.id, jurisdictionId: parcel.municipalityId, stateId, designTier: tier, gates, floodZone: parcel.floodZone, lotSqFt,
    codePackStatus: hasReq(local) ? 'verified' : hasReq(state) ? 'state_only' : chain.length ? 'unverified' : 'none',
    permitWorkflowStatus: chain.some(hasFlow) ? 'verified' : chain.length ? 'unverified' : 'none', missing, chain, project: p, parcel };
}

// ---------- the built-in engine: our massing model, reporting what it actually built ----------
function massingReport(b: any): EngineModel {
  {
    const m = b.massing.model, lot = b.lotSqFt;
    const fp = m.footprint;
    return { engine: 'buildtokey-massing', engineModelRef: `massing:${b.projectId}:${b.massing.plan.id}`,
      heightFt: b.massing.plan.heightFt, stories: b.massing.plan.stories, footprintSqFt: m.quantities.footprintSqFt,
      lotCoveragePct: Math.round((m.quantities.footprintSqFt / lot) * 1000) / 10, imperviousPct: null,
      setbacksFt: { front: fp.y0, side: Math.min(fp.x0, m.lot.widthFt - fp.x1), rear: m.lot.depthFt - fp.y1 },
      designWindSpeedMph: null, codeEditionUsed: null, ifcSha256: null };
  }
}
const massingEngine: DesignEngineAdapter = { name: 'buildtokey-massing', defaultCodeEdition: null, assemble: async (b: any) => massingReport(b) };

/** Make sure a model version exists (built-in engine) — used by the agent and the Issues Box. */
export function ensureModel(db: any, auth: any, projectId: string) {
  const m = currentModel(db, projectId);
  if (m) return m.version;
  const b = designBrief(db, auth, projectId);
  const rep = massingReport({ projectId, lotSqFt: b.lotSqFt, massing: modelForProject({ db, auth }, projectId) });
  return registerModel(db, projectId, rep, b.project.selections ?? {}).version;
}

function currentModel(db: any, projectId: string) {
  const r = one(db, "SELECT version, json FROM design_models WHERE project_id = ? AND status = 'CURRENT'", projectId);
  return r ? { version: r.version, ...JSON.parse(r.json) } : null;
}
function selectionsHash(sel: Record<string, string>) { return sha256(JSON.stringify(Object.fromEntries(Object.entries(sel).sort()))).slice(0, 16); }

/** Register a new model version: the old one becomes SUPERSEDED, its renders too. */
export function registerModel(db: any, projectId: string, m: EngineModel, selections: Record<string, string>) {
  return tx(db, () => {
    const prev = one(db, 'SELECT MAX(version) AS v FROM design_models WHERE project_id = ?', projectId)?.v ?? 0;
    run(db, "UPDATE design_models SET status = 'SUPERSEDED' WHERE project_id = ? AND status = 'CURRENT'", projectId);
    const version = prev + 1;
    run(db, 'INSERT INTO design_models (project_id, version, json, status, created_at) VALUES (?,?,?,?,?)', projectId, version,
      JSON.stringify({ ...m, selections, selectionsHash: selectionsHash(selections), gltf: `models://${projectId}/v${version}.gltf` }), 'CURRENT', now());
    const superseded = supersedeRenders(db, projectId, version);
    return { version, superseded };
  });
}
function supersedeRenders(db: any, projectId: string, beforeVersion: number) {
  let n = 0;
  for (const r of all(db, "SELECT id, json FROM render_jobs WHERE project_id = ? AND status IN ('QUEUED','DONE','queued')", projectId)) {
    const d = JSON.parse(r.json);
    if ((d.modelVersion ?? 0) < beforeVersion) { run(db, "UPDATE render_jobs SET status = 'SUPERSEDED' WHERE id = ?", r.id); n++; }
  }
  return n;
}

export async function assemble(db: any, auth: any, projectId: string, engineName = 'buildtokey-massing') {
  const b = designBrief(db, auth, projectId);
  const eng = engineName === 'buildtokey-massing' ? massingEngine : engines.get(engineName);
  if (!eng) throw new HttpError(409, KNOWN_ENGINES.includes(engineName) ? `${engineName} is not connected yet — no model is made up` : 'Unknown design engine');
  const massing = modelForProject({ db, auth }, projectId);
  const m = await eng.assemble({ ...b, chain: undefined, project: undefined, massing });
  const reg = registerModel(db, projectId, m, b.project.selections ?? {});
  return { modelVersion: reg.version, supersededRenders: reg.superseded, engine: m.engine, reported: m, designTier: b.designTier };
}

// ---------- the checker ----------
export function checkModel(db: any, auth: any, projectId: string) {
  const b = designBrief(db, auth, projectId);
  const m = currentModel(db, projectId);
  if (!m) throw new HttpError(409, 'Assemble a design first — nothing to check');
  const items: any[] = [];
  const gate = (k: string) => b.gates.find((x) => x.key === k)!;
  const maxCheck = (gk: string, measured: number | null, label: string) => {
    const gt = gate(gk);
    if (gt.status !== 'VERIFIED') return items.push({ key: label, outcome: 'NO_SOURCE', message: `Land returned no verified ${gk} for this parcel — the design is not checked against an unsourced number` });
    if (measured === null || measured === undefined) return items.push({ key: label, outcome: 'NO_SOURCE', limit: gt.value, unit: gt.unit, source: gt.source, message: 'The design engine did not report this dimension — nothing to check' });
    const ok = measured <= Number(gt.value);
    items.push({ key: label, outcome: ok ? 'PASS' : 'FAIL', measured, limit: gt.value, unit: gt.unit, source: gt.source, message: ok ? null : `Model exceeds the verified land gate for ${gk}` });
  };
  maxCheck('max_height_ft', m.heightFt, 'height_vs_gate');
  maxCheck('max_lot_coverage_pct', m.lotCoveragePct, 'coverage_vs_gate');
  maxCheck('max_impervious_pct', m.imperviousPct, 'impervious_vs_gate');
  if (m.footprintSqFt !== null) maxCheck('buildable_envelope_sqft', m.footprintSqFt, 'footprint_vs_envelope');
  for (const side of ['front', 'side', 'rear'] as const) {
    const gt = gate(`setback_${side}_ft`), measured = m.setbacksFt?.[side];
    if (gt.status !== 'VERIFIED') items.push({ key: `setback_${side}`, outcome: 'NO_SOURCE', message: `Land returned no verified setback_${side}_ft — not checked` });
    else if (measured === undefined || measured === null) items.push({ key: `setback_${side}`, outcome: 'NO_SOURCE', limit: gt.value, unit: 'ft', source: gt.source, message: 'Engine did not report the placed setback' });
    else { const ok = measured >= Number(gt.value) - 1e-9; items.push({ key: `setback_${side}`, outcome: ok ? 'PASS' : 'FAIL', measured, limit: gt.value, unit: 'ft', source: gt.source, message: ok ? null : 'Placed setback is inside the verified minimum' }); }
  }
  // model vs code pack
  const wind = findRequirement(b.chain, 'design_wind_speed_mph');
  if (wind) {
    if (m.designWindSpeedMph === null) items.push({ key: 'design_wind_speed', outcome: 'NO_SOURCE', limit: wind.data.value, unit: 'mph', source: srcOf(wind), message: 'Engine did not report the design wind speed it used — structural values are confirmed by the engineer of record' });
    else { const ok = m.designWindSpeedMph >= Number(wind.data.value); items.push({ key: 'design_wind_speed', outcome: ok ? 'PASS' : 'FAIL', measured: m.designWindSpeedMph, limit: wind.data.value, unit: 'mph', source: srcOf(wind), message: ok ? null : 'Engine designed below the cited required wind speed' }); }
  }
  const ed = findRequirement(b.chain, 'code_edition');
  if (ed) {
    if (!m.codeEditionUsed) items.push({ key: 'code_edition', outcome: 'NO_SOURCE', limit: ed.data.value, source: srcOf(ed), message: 'Engine did not state the code edition it worked in' });
    else { const a = String(ed.data.value).toLowerCase(), u = m.codeEditionUsed.toLowerCase(); const match = a.includes(u) || u.includes(a);
      items.push({ key: 'code_edition', outcome: match ? 'PASS' : 'NEEDS_REVIEW', measured: m.codeEditionUsed, limit: ed.data.value, source: srcOf(ed), message: match ? null : 'Engine worked in a different edition than the cited adopted code — a person confirms which amendments apply' }); }
  }
  const seen = new Set(['design_wind_speed_mph', 'code_edition']);
  for (const pk of b.chain) for (const r of pk.records) {
    if (r.kind !== 'requirement' || !usable(r) || seen.has(r.key)) continue;
    seen.add(r.key);
    items.push({ key: r.key, outcome: 'NO_SOURCE', limit: r.data.value, unit: r.data.unit ?? null, source: srcOf(r), message: 'Cited requirement on file; it can’t be measured from the engine’s report — confirmed in plans review' });
  }
  // permit workflow from the most specific pack with usable steps
  const flowPack = b.chain.find((pk: any) => pk.records.some((r: Rec) => r.kind === 'workflow_step' && usable(r)));
  if (flowPack) {
    for (const s of flowPack.records.filter((r: Rec) => r.kind === 'workflow_step' && usable(r))) {
      let msg = s.data.description;
      if (s.data.requiresSeal) msg += ` — requires a seal by ${s.data.sealBy ?? 'a licensed professional'}; the seal is applied in the seal plug by that professional, never by this system`;
      if (s.data.requiredForms?.length) msg += ` — forms: ${s.data.requiredForms.join(', ')}`;
      items.push({ key: `permit.${s.key}`, outcome: 'NEEDS_REVIEW', message: msg, source: srcOf(s) });
    }
  } else items.push({ key: 'permit.workflow', outcome: 'NO_SOURCE', message: 'No verified permit-workflow pack for this municipality yet — the submittal checklist must be confirmed with the jurisdiction' });
  const report = { projectId: b.projectId, jurisdictionId: b.jurisdictionId, modelVersion: m.version, designTier: b.designTier, items,
    warnings: b.designTier === 'C' || b.designTier === 'D' ? [`Design coverage gap queued: ${b.jurisdictionId} (tier ${b.designTier})`] : [],
    certification: null, note: NOT_A_CERTIFICATION, at: now() };
  run(db, 'INSERT INTO design_checks (project_id, model_version, json, at) VALUES (?,?,?,?)', b.projectId, m.version, JSON.stringify(report), now());
  return report;
}

// ---------- render queue ----------
export function submitRender(db: any, tenantId: string, projectId: string, tier: string, note = '') {
  if (!(RENDER_TIERS as readonly string[]).includes(tier)) throw bad(`tier must be ${RENDER_TIERS.join(', ')}`);
  const m = currentModel(db, projectId);
  if (!m) throw new HttpError(409, 'Assemble a design first — a render is always of a model version');
  // finishes with no SKU / render material can't be rendered honestly — say which
  const proj = one(db, 'SELECT json FROM projects WHERE id = ?', projectId);
  const sel = JSON.parse(proj.json).selections ?? {};
  const lib = new Map(all(db, 'SELECT id, json FROM library_items WHERE tenant_id = ?', tenantId).map((r) => [r.id, JSON.parse(r.json)]));
  const missingMaterials = Object.entries(sel).filter(([, id]) => { const it: any = lib.get(id as string); return !it?.material?.sku || !it?.material?.renderMaterial; }).map(([k]) => k);
  const id = newId('rnd');
  const job = { tier, modelVersion: m.version, selectionsHash: m.selectionsHash, engine: TIER_ENGINES[tier], marketingOnly: MARKETING_ONLY.has(tier),
    note: MARKETING_ONLY.has(tier) ? 'AI walkthrough video is a marketing artifact — never a permit or lender document' : (note || null), missingMaterials, outputs: [] as string[] };
  run(db, 'INSERT INTO render_jobs (id, tenant_id, project_id, json, status, created_at) VALUES (?,?,?,?,?,?)', id, tenantId, projectId, JSON.stringify(job), 'QUEUED', now());
  return { id, status: 'QUEUED', ...job };
}
export function blenderJobSpec(job: any, projectId: string) {
  const engine = job.tier === 'HERO' ? 'CYCLES' : 'BLENDER_EEVEE_NEXT';
  const out = `renders/${projectId}/v${job.modelVersion}/${job.tier.toLowerCase()}-${job.id}`;
  return { jobId: job.id, modelVersion: job.modelVersion, selectionsHash: job.selectionsHash, engine, outputPrefix: out, marketingOnly: job.marketingOnly,
    command: ['blender', '-b', `models://${projectId}/v${job.modelVersion}.blend`, '--python', 'render_job.py', '--', '--output', out, '--engine', engine] };
}

/** The selection loop: a finish changes → the model versions up → old renders SUPERSEDED → re-render queued. */
export function onSelectionChanged(db: any, tenantId: string, projectId: string) {
  const m = currentModel(db, projectId);
  if (!m) return null; // no design yet: nothing to version
  const sel = JSON.parse(one(db, 'SELECT json FROM projects WHERE id = ?', projectId).json).selections ?? {};
  if (selectionsHash(sel) === m.selectionsHash) return null;
  const { version: _v, ...rest } = m;
  const reg = registerModel(db, projectId, rest, sel);
  const job = submitRender(db, tenantId, projectId, 'PRODUCTION', 'Re-render after a finish change');
  return { modelVersion: reg.version, supersededRenders: reg.superseded, renderJobId: job.id };
}

export function mount(app: App) {
  // ----- factory: code packs (admin) -----
  app.put('/admin/code-packs/:jid', 'admin', (c) => {
    requireFields(c.body, ['name', 'level']);
    if (!['state', 'county', 'municipal'].includes(c.body.level)) throw bad('level must be state, county or municipal');
    const d = { name: String(c.body.name).slice(0, 120), level: c.body.level, parentId: c.body.parentId ?? null, codeUrl: c.body.codeUrl ?? null };
    run(c.db, 'INSERT INTO code_packs (jurisdiction_id, json, updated_at) VALUES (?,?,?) ON CONFLICT(jurisdiction_id) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at', c.params[0], JSON.stringify(d), now());
    return { jurisdictionId: c.params[0], ...d };
  });
  // Extracted records arrive with the source text; anything not printed in it is rejected before a person sees it.
  app.post('/admin/code-packs/:jid/records', 'admin', (c) => {
    requireFields(c.body, ['records', 'sourceText', 'document', 'url']);
    need(packRow(c.db, c.params[0]), 'Code pack');
    const accepted: any[] = [], rejected: any[] = [];
    for (const r of c.body.records as any[]) {
      const kind = r.kind === 'workflow_step' ? 'workflow_step' : 'requirement';
      if (kind === 'requirement' && !(REQUIREMENT_KEYS as readonly string[]).includes(r.key)) { rejected.push({ ...r, why: `unknown requirement key ${r.key}` }); continue; }
      const gc = groundingCheck({ section: r.section, value: kind === 'requirement' ? r.value : undefined }, String(c.body.sourceText));
      if (!gc.ok) { rejected.push({ ...r, why: gc.why }); continue; }
      const data = kind === 'requirement'
        ? { value: r.value, unit: r.unit ?? null, citation: { document: c.body.document, section: r.section, url: c.body.url, retrieved: now().slice(0, 10) }, quote: String(r.quote ?? '').slice(0, 300) }
        : { description: String(r.description ?? '').slice(0, 500), requiredForms: (r.requiredForms ?? []).map(String).slice(0, 20), requiresSeal: !!r.requiresSeal, sealBy: r.sealBy ?? null,
            feeNote: r.feeNote ?? null, typicalTimeline: r.typicalTimeline ?? null, citation: { document: c.body.document, section: r.section, url: c.body.url, retrieved: now().slice(0, 10) } };
      const res = run(c.db, 'INSERT INTO code_records (jurisdiction_id, kind, key, status, json, valid_from, created_at) VALUES (?,?,?,?,?,?,?)', c.params[0], kind, String(r.key ?? r.step), 'UNVERIFIED', JSON.stringify(data), now(), now());
      accepted.push({ id: Number(res.lastInsertRowid), kind, key: r.key ?? r.step });
    }
    return { accepted, rejected, note: 'Accepted records are UNVERIFIED until a licensed reviewer signs them off' };
  });
  // Human sign-off: a named, credentialed reviewer. Signing closes the previous record for the same key.
  app.post('/admin/code-packs/:jid/verify', 'admin', (c) => {
    requireFields(c.body, ['reviewer', 'credential', 'recordIds']);
    if (!String(c.body.reviewer).trim()) throw bad('A sign-off needs a named reviewer');
    if (!CREDENTIALS.includes(c.body.credential)) throw bad('Code packs are signed by a licensed design professional (PE / RA) or a senior plans examiner');
    const out: number[] = [];
    tx(c.db, () => {
      for (const id of c.body.recordIds as number[]) {
        const r = need(one(c.db, "SELECT * FROM code_records WHERE id = ? AND jurisdiction_id = ? AND status = 'UNVERIFIED' AND valid_to IS NULL", id, c.params[0]), 'Unverified record');
        const d = JSON.parse(r.json);
        d.citation.reviewer = `${String(c.body.reviewer).trim()}, ${c.body.credential}`;
        d.citation.signedAt = now();
        run(c.db, "UPDATE code_records SET valid_to = ? WHERE jurisdiction_id = ? AND kind = ? AND key = ? AND valid_to IS NULL", now(), r.jurisdiction_id, r.kind, r.key);
        const res = run(c.db, 'INSERT INTO code_records (jurisdiction_id, kind, key, status, json, valid_from, created_at) VALUES (?,?,?,?,?,?,?)', r.jurisdiction_id, r.kind, r.key, 'VERIFIED', JSON.stringify(d), now(), now());
        out.push(Number(res.lastInsertRowid));
      }
    });
    return { verified: out.length, recordIds: out };
  });
  app.get('/code-packs/:jid', 'any', (c) => {
    const p = need(packRow(c.db, c.params[0]), 'Code pack');
    return { ...p, records: liveRecords(c.db, c.params[0]).map((r) => ({ id: r.id, kind: r.kind, key: r.key, status: r.status, ...r.data })) };
  });
  app.get('/admin/design/coverage', 'admin', (c) => all(c.db, 'SELECT jurisdiction_id, pack_kind, COUNT(*) AS projects FROM design_coverage GROUP BY jurisdiction_id, pack_kind ORDER BY projects DESC LIMIT 50')
    .map((r) => ({ jurisdictionId: r.jurisdiction_id, packKind: r.pack_kind, projects: Number(r.projects) })));

  // ----- engines -----
  app.get('/design/engines', BUILDER_ROLES, () => [
    { name: 'buildtokey-massing', connected: true, note: 'Built-in massing model; reports height, footprint, coverage and placed setbacks — not wind speed or code edition' },
    ...KNOWN_ENGINES.map((n) => ({ name: n, connected: engines.has(n), defaultCodeEdition: engines.get(n)?.defaultCodeEdition ?? null })),
  ]);

  // ----- project design flow -----
  app.get('/projects/:id/design/brief', BUILDER_ROLES, (c) => { const { chain, project, parcel, ...b } = designBrief(c.db, c.auth, c.params[0]); return b; });
  app.post('/projects/:id/design/assemble', BUILDER_ROLES, async (c) => assemble(c.db, c.auth, c.params[0], c.body.engine ?? 'buildtokey-massing'));
  app.post('/projects/:id/design/check', BUILDER_ROLES, (c) => checkModel(c.db, c.auth, c.params[0]));
  app.get('/projects/:id/design/models', BUILDER_ROLES, (c) => { loadProject(c.db, c.auth, c.params[0]); return all(c.db, 'SELECT version, status, json, created_at FROM design_models WHERE project_id = ? ORDER BY version', c.params[0]).map((r) => ({ version: r.version, status: r.status, createdAt: r.created_at, ...JSON.parse(r.json) })); });

  // ----- renders -----
  app.post('/projects/:id/renders', BUILDER_ROLES, (c) => { const p = loadProject(c.db, c.auth, c.params[0]); return submitRender(c.db, c.auth.tenantId, p.id, c.body.tier ?? 'PRODUCTION', String(c.body.note ?? '').slice(0, 300)); });
  app.get('/projects/:id/renders', [...BUILDER_ROLES, 'homeowner'], (c) => {
    const pid = c.auth.role === 'homeowner' ? need(one(c.db, 'SELECT project_id FROM home_records WHERE project_id = ? AND owner_account_id = ?', c.params[0], c.auth.accountId), 'Project').project_id : loadProject(c.db, c.auth, c.params[0]).id;
    return all(c.db, 'SELECT id, status, json, created_at FROM render_jobs WHERE project_id = ? ORDER BY created_at DESC', pid).map((r) => ({ id: r.id, status: r.status, createdAt: r.created_at, ...JSON.parse(r.json) }));
  });
  // Work the oldest queued job: the render worker if one is connected, otherwise the simulator (outputs clearly namespaced).
  app.post('/projects/:id/renders/run', BUILDER_ROLES, async (c) => {
    const p = loadProject(c.db, c.auth, c.params[0]);
    const r = one(c.db, "SELECT id, json FROM render_jobs WHERE project_id = ? AND status = 'QUEUED' ORDER BY created_at LIMIT 1", p.id);
    if (!r) return { worked: null };
    const job = { id: r.id, ...JSON.parse(r.json) };
    run(c.db, "UPDATE render_jobs SET status = 'RUNNING' WHERE id = ?", r.id);
    try {
      const spec = blenderJobSpec(job, p.id);
      const res = renderWorker ? await renderWorker(spec) : { outputs: [`simulated://${spec.outputPrefix}.${job.tier === 'AI_WALKTHROUGH' ? 'mp4' : 'png'}`] };
      job.outputs = res.outputs; job.simulated = !renderWorker;
      const { id: _id, ...store } = job;
      run(c.db, "UPDATE render_jobs SET status = 'DONE', json = ? WHERE id = ?", JSON.stringify(store), r.id);
      return { worked: { ...job, status: 'DONE' } };
    } catch (e: any) { run(c.db, "UPDATE render_jobs SET status = 'FAILED' WHERE id = ?", r.id); throw new HttpError(502, `Render worker failed: ${String(e.message).slice(0, 200)}`); }
  });
  app.get('/renders/:id/blender-spec', BUILDER_ROLES, (c) => {
    const r = need(one(c.db, 'SELECT id, project_id, json FROM render_jobs WHERE id = ? AND tenant_id = ?', c.params[0], c.auth.tenantId), 'Render job');
    return blenderJobSpec({ id: r.id, ...JSON.parse(r.json) }, r.project_id);
  });

  // ----- material library: a finish = the builder's item + SKU + render material (price stays the builder's) -----
  app.put('/library/:id/material', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['sku', 'renderMaterial']);
    const r = need(one(c.db, 'SELECT json FROM library_items WHERE id = ? AND tenant_id = ?', c.params[0], c.auth.tenantId), 'Library item');
    const d = JSON.parse(r.json);
    d.material = { sku: String(c.body.sku).slice(0, 60), renderMaterial: String(c.body.renderMaterial).slice(0, 200), supplier: c.body.supplier ? String(c.body.supplier).slice(0, 80) : null };
    run(c.db, 'UPDATE library_items SET json = ? WHERE id = ? AND tenant_id = ?', JSON.stringify(d), c.params[0], c.auth.tenantId);
    return { id: c.params[0], material: d.material };
  });
}
