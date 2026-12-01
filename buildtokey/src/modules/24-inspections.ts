// 24 — Municipal inspection gate (G4) + the builder's own inspection checklists (G7).
//
// G4: each municipality's required inspections are loaded in advance (platform
// data with its source, verified by a person — never invented). A project gets
// that list at permit time. An inspection closes only by:
//   passed (with the city's record reference) · a not-required LETTER uploaded by
//   the builder · a private-provider report (their own upload slot).
// THE GATE IS ABSOLUTE: a draw cannot be issued while any required inspection for
// its stages is open or failed (module 22 calls inspectionGate()).
// A CityRecordsProvider seam lets a city's own inspection records confirm passes
// automatically where a city publishes them.
//
// G7: a builder uploads THEIR OWN stage-by-stage checklists (JSON or CSV). They
// become QC checklist items on a project, and the inspection report is built from
// them — the builder's checklist, filled with the project's evidence.

import { all, one, run, tx } from '../core/db.ts';
import { App, BUILDER_ROLES, HttpError, RawResponse, bad, need, newId, now, requireFields } from '../core/http.ts';
import { appendHomeEvent, assertTenantHasBlob, homeForProject, loadProject, catalogFor } from '../core/repo.ts';
import { isLockedProof } from './23-proof.ts';

export interface MunicipalInspection { code: string; name: string; taskKeys: string[]; required: boolean }
type Status = 'pending' | 'passed' | 'failed' | 'not_required';

export interface CityRecordsProvider {
  municipalityId: string;
  /** Look the inspection up in the city's own records; null = not found there. */
  check(permitNumber: string, code: string): Promise<{ passed: boolean; reference: string; date: string } | null>;
}
const cityProviders = new Map<string, CityRecordsProvider>();
export const registerCityRecords = (p: CityRecordsProvider) => cityProviders.set(p.municipalityId, p);
export const clearCityRecords = () => cityProviders.clear();

function municipalityOf(c: any, projectId: string): { project: any; municipalityId: string } {
  const p = loadProject(c.db, c.auth, projectId);
  if (!p.parcelId) throw bad('Pick land first');
  const parcel = catalogFor(c.db, p).parcels.get(p.parcelId);
  if (!parcel) throw new HttpError(404, 'Parcel not found');
  return { project: p, municipalityId: parcel.municipalityId };
}

function rows(db: any, projectId: string) {
  return all(db, 'SELECT code, status, json, updated_at FROM project_inspections WHERE project_id = ? ORDER BY rowid', projectId)
    .map((r) => ({ code: r.code, status: r.status as Status, updatedAt: r.updated_at, ...JSON.parse(r.json) }));
}

function setStatus(c: any, projectId: string, code: string, status: Status, patch: object, event: object) {
  const r = need(one(c.db, 'SELECT json FROM project_inspections WHERE project_id = ? AND code = ? AND tenant_id = ?', projectId, code, c.auth.tenantId), 'Inspection');
  const j = { ...JSON.parse(r.json), ...patch };
  run(c.db, 'UPDATE project_inspections SET status = ?, json = ?, updated_at = ? WHERE project_id = ? AND code = ?', status, JSON.stringify(j), now(), projectId, code);
  run(c.db, 'INSERT INTO inspection_events (project_id, code, json, at) VALUES (?,?,?,?)', projectId, code, JSON.stringify({ status, by: c.auth.accountId, ...event }), now());
  const home = homeForProject(c.db, projectId);
  if (home) appendHomeEvent(c.db, home, `inspection_${status}`, { code, name: j.name, ...event }, c.auth.accountId, true);
  return { code, status, ...j };
}

/** The draw gate: every REQUIRED inspection tied to these schedule tasks must be passed or closed by letter. */
export function inspectionGate(db: any, projectId: string, taskKeys: string[]): { ok: boolean; blocking: string[] } {
  const list = rows(db, projectId);
  if (!list.length) return { ok: false, blocking: ['No municipal inspection checklist on this project — load the municipality’s list and initialize it'] };
  const blocking = list
    .filter((i) => i.required && i.taskKeys.some((k: string) => taskKeys.includes(k)))
    .filter((i) => i.status !== 'passed' && i.status !== 'not_required')
    .map((i) => `${i.name} — ${i.status === 'failed' ? 'FAILED' : 'not passed yet'}`);
  return { ok: blocking.length === 0, blocking };
}

function parseTemplate(body: any, raw: Buffer | null) {
  // JSON: { name, stages: [{ stage, taskKeys: [...], items: ['...'] }] }
  // CSV:  stage,taskKey,item   (one item per line; header optional)
  if (raw) {
    const lines = raw.toString('utf8').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const stages = new Map<string, { stage: string; taskKeys: Set<string>; items: string[] }>();
    for (const [i, line] of lines.entries()) {
      const cells = line.match(/("([^"]|"")*"|[^,]*)(,|$)/g)!.map((x) => x.replace(/,$/, '').replace(/^"|"$/g, '').replace(/""/g, '"').trim());
      if (i === 0 && /^stage$/i.test(cells[0])) continue;
      const [stage, taskKey, item] = cells;
      if (!stage || !item) throw bad(`CSV line ${i + 1}: needs stage,taskKey,item`);
      const s = stages.get(stage) ?? { stage, taskKeys: new Set<string>(), items: [] };
      if (taskKey) s.taskKeys.add(taskKey);
      s.items.push(item.slice(0, 300));
      stages.set(stage, s);
    }
    return { stages: [...stages.values()].map((s) => ({ stage: s.stage, taskKeys: [...s.taskKeys], items: s.items })) };
  }
  if (!Array.isArray(body.stages) || !body.stages.length) throw bad('stages must list at least one stage');
  return { stages: body.stages.map((s: any, i: number) => {
    if (!s.stage || !Array.isArray(s.items) || !s.items.length) throw bad(`stage ${i + 1} needs a name and items`);
    return { stage: String(s.stage), taskKeys: (s.taskKeys ?? []).map(String), items: s.items.map((x: any) => String(x).slice(0, 300)) };
  }) };
}

export function mount(app: App) {
  // ---------- G4: municipal lists (platform data, with source) ----------
  app.post('/admin/municipal-inspections', 'admin', (c) => {
    requireFields(c.body, ['municipalityId', 'inspections', 'source', 'sourceAsOf']);
    const list: MunicipalInspection[] = c.body.inspections.map((i: any, n: number) => {
      if (!i.code || !i.name || !Array.isArray(i.taskKeys)) throw bad(`inspection ${n + 1} needs code, name, taskKeys`);
      return { code: String(i.code), name: String(i.name), taskKeys: i.taskKeys.map(String), required: i.required !== false };
    });
    run(c.db, 'INSERT OR REPLACE INTO municipal_inspections (municipality_id, json, source, source_as_of, verified_at) VALUES (?,?,?,?,?)',
      c.body.municipalityId, JSON.stringify(list), c.body.source, c.body.sourceAsOf, c.body.verified ? now() : null);
    return { municipalityId: c.body.municipalityId, inspections: list.length, verified: !!c.body.verified };
  });
  app.get('/municipal-inspections/:id', 'any', (c) => {
    const r = need(one(c.db, 'SELECT json, source, source_as_of, verified_at FROM municipal_inspections WHERE municipality_id = ?', c.params[0]), 'Inspection list for this municipality');
    return { municipalityId: c.params[0], inspections: JSON.parse(r.json), source: r.source, sourceAsOf: r.source_as_of, verified: !!r.verified_at };
  });

  app.post('/projects/:id/inspections/init', BUILDER_ROLES, (c) => {
    const { project, municipalityId } = municipalityOf(c, c.params[0]);
    if (project.status !== 'approved') throw new HttpError(409, 'Inspections attach to a signed project');
    const r = one(c.db, 'SELECT json, source FROM municipal_inspections WHERE municipality_id = ?', municipalityId);
    if (!r) throw new HttpError(409, `No inspection checklist for ${municipalityId} yet — the platform admin loads it from that city’s rules`);
    return tx(c.db, () => {
      for (const i of JSON.parse(r.json) as MunicipalInspection[]) {
        run(c.db, 'INSERT OR IGNORE INTO project_inspections (project_id, code, tenant_id, json, status, updated_at) VALUES (?,?,?,?,?,?)',
          project.id, i.code, c.auth.tenantId, JSON.stringify({ ...i, source: r.source, verification: null }), 'pending', now());
      }
      return rows(c.db, project.id);
    });
  });

  app.get('/projects/:id/inspections', [...BUILDER_ROLES, 'engineer'], (c) => { loadProject(c.db, c.auth, c.params[0]); return rows(c.db, c.params[0]); });

  // Passed / failed, with the city's own record reference.
  app.post('/projects/:id/inspections/:code/result', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['result', 'cityRecordRef', 'inspectedOn']);
    loadProject(c.db, c.auth, c.params[0]);
    if (!['passed', 'failed'].includes(c.body.result)) throw bad('result must be passed or failed');
    if (c.body.reportSha256) assertTenantHasBlob(c.db, c.auth.tenantId, c.body.reportSha256);
    return setStatus(c, c.params[0], c.params[1], c.body.result,
      { cityRecordRef: String(c.body.cityRecordRef), inspectedOn: String(c.body.inspectedOn), reportSha256: c.body.reportSha256 ?? null, verification: 'builder_reported' },
      { cityRecordRef: String(c.body.cityRecordRef), inspectedOn: String(c.body.inspectedOn) });
  });

  // The not-required path: closed by a LETTER, never skipped silently.
  app.post('/projects/:id/inspections/:code/not-required', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['letterSha256']);
    loadProject(c.db, c.auth, c.params[0]);
    assertTenantHasBlob(c.db, c.auth.tenantId, c.body.letterSha256);
    return setStatus(c, c.params[0], c.params[1], 'not_required', { letterSha256: c.body.letterSha256, verification: 'builder_letter' }, { letterSha256: c.body.letterSha256 });
  });

  // Private-provider inspectors: their own slot, same project record the lender sees.
  app.post('/projects/:id/inspections/:code/private-provider', [...BUILDER_ROLES, 'engineer'], (c) => {
    requireFields(c.body, ['providerName', 'licenseNumber', 'reportSha256', 'result', 'inspectedOn']);
    loadProject(c.db, c.auth, c.params[0]);
    if (!['passed', 'failed'].includes(c.body.result)) throw bad('result must be passed or failed');
    assertTenantHasBlob(c.db, c.auth.tenantId, c.body.reportSha256);
    return setStatus(c, c.params[0], c.params[1], c.body.result,
      { privateProvider: { name: String(c.body.providerName), license: String(c.body.licenseNumber) }, reportSha256: c.body.reportSha256, inspectedOn: String(c.body.inspectedOn), verification: 'private_provider_report' },
      { privateProvider: String(c.body.providerName), reportSha256: c.body.reportSha256 });
  });

  // Confirm against the city's own records where a city publishes them.
  app.post('/projects/:id/inspections/:code/verify', BUILDER_ROLES, async (c) => {
    const { project, municipalityId } = municipalityOf(c, c.params[0]);
    const prov = cityProviders.get(municipalityId);
    if (!prov) throw new HttpError(501, `No connection to ${municipalityId}’s inspection records yet — the result stays “builder reported”`);
    const pk = one(c.db, 'SELECT json FROM permit_packages WHERE project_id = ?', project.id);
    const permitNumber = pk ? JSON.parse(pk.json).permitNumber : null;
    if (!permitNumber) throw new HttpError(409, 'No issued permit number to look up');
    const found = await prov.check(permitNumber, c.params[1]);
    if (!found) throw new HttpError(404, 'Not found in the city’s records');
    return setStatus(c, project.id, c.params[1], found.passed ? 'passed' : 'failed', { cityRecordRef: found.reference, inspectedOn: found.date, verification: 'city_record' }, { cityRecordRef: found.reference, verifiedAgainstCity: true });
  });

  app.get('/projects/:id/inspection-gate', [...BUILDER_ROLES, 'lender'], (c) => {
    if (c.auth.role !== 'lender') loadProject(c.db, c.auth, c.params[0]);
    else if (!one(c.db, 'SELECT 1 FROM loans WHERE project_id = ? AND lender_tenant_id = ?', c.params[0], c.auth.tenantId)) throw new HttpError(404, 'Project not found');
    const keys = String(c.url.searchParams.get('taskKeys') ?? '').split(',').filter(Boolean);
    return inspectionGate(c.db, c.params[0], keys);
  });

  // ---------- G7: the builder's own checklists ----------
  app.post('/inspection-templates', BUILDER_ROLES, (c) => {
    const parsed = parseTemplate(c.body, c.raw);
    const name = String(c.raw ? (c.headers['x-template-name'] ?? 'Uploaded checklist') : (c.body.name ?? 'Checklist'));
    const id = c.body?.id ?? newId('itpl');
    run(c.db, 'INSERT OR REPLACE INTO inspection_templates (id, tenant_id, json, created_at) VALUES (?,?,?,?)', id, c.auth.tenantId, JSON.stringify({ name, ...parsed }), now());
    return { id, name, stages: parsed.stages.length, items: parsed.stages.reduce((n: number, s: any) => n + s.items.length, 0) };
  });
  app.get('/inspection-templates', BUILDER_ROLES, (c) =>
    all(c.db, 'SELECT id, json FROM inspection_templates WHERE tenant_id = ?', c.auth.tenantId).map((r) => ({ id: r.id, ...JSON.parse(r.json) })));

  // Put the builder's checklist on a project as QC items (alongside the register-generated ones).
  app.post('/projects/:id/inspection-templates/:tid/apply', BUILDER_ROLES, (c) => {
    const p = loadProject(c.db, c.auth, c.params[0]);
    if (p.status !== 'approved') throw new HttpError(409, 'Checklists apply to a signed project');
    const t = JSON.parse(need(one(c.db, 'SELECT json FROM inspection_templates WHERE id = ? AND tenant_id = ?', c.params[1], c.auth.tenantId), 'Template').json);
    if (one(c.db, "SELECT 1 FROM qc_items WHERE project_id = ? AND json_extract(json,'$.templateId') = ?", p.id, c.params[1])) throw new HttpError(409, 'This checklist is already on the project');
    let n = 0;
    tx(c.db, () => {
      for (const s of t.stages) for (const item of s.items) {
        run(c.db, 'INSERT INTO qc_items (id, tenant_id, project_id, json, status) VALUES (?,?,?,?,?)', newId('qci'), c.auth.tenantId, p.id,
          JSON.stringify({ label: item, source: 'builder_checklist', templateId: c.params[1], stage: s.stage, category: null, taskKey: s.taskKeys[0] ?? null, createdAt: now() }), 'open');
        n++;
      }
    });
    return { added: n };
  });

  // The inspection report, built from the builder's own checklist + the project's evidence.
  app.get('/projects/:id/inspection-report', BUILDER_ROLES, (c) => {
    const p = loadProject(c.db, c.auth, c.params[0]);
    const tid = c.url.searchParams.get('templateId');
    const t = tid ? JSON.parse(need(one(c.db, 'SELECT json FROM inspection_templates WHERE id = ? AND tenant_id = ?', tid, c.auth.tenantId), 'Template').json) : null;
    const qc = all(c.db, 'SELECT status, json FROM qc_items WHERE project_id = ? AND tenant_id = ?', p.id, c.auth.tenantId).map((r) => ({ status: r.status, ...JSON.parse(r.json) }));
    const muni = rows(c.db, p.id);
    const stages = (t?.stages ?? [{ stage: 'All work', taskKeys: [], items: [] }]).map((s: any) => {
      const items = qc.filter((q) => (tid ? q.templateId === tid && q.stage === s.stage : true)).map((q) => ({
        item: q.label, status: q.status, proof: q.photoSha256 ? (isLockedProof(c.db, p.id, q.photoSha256) ? 'locked photo' : 'photo (not locked)') : 'none', note: q.note ?? q.reasonCode ?? '',
      }));
      const inspections = muni.filter((i) => i.taskKeys.some((k: string) => s.taskKeys.includes(k))).map((i) => ({ inspection: i.name, status: i.status, cityRecordRef: i.cityRecordRef ?? null, verification: i.verification }));
      return { stage: s.stage, done: items.filter((i: any) => i.status === 'approved').length, total: items.length, items, inspections };
    });
    const md = [`# Inspection report — ${p.intake?.contact?.name ?? p.id}`, `Checklist: ${t?.name ?? 'all items'} · Generated ${now().slice(0, 16).replace('T', ' ')} UTC`, '',
      ...stages.flatMap((s: any) => [`## ${s.stage} — ${s.done}/${s.total} approved`, ...s.items.map((i: any) => `- [${i.status === 'approved' ? 'x' : ' '}] ${i.item} — ${i.status}; proof: ${i.proof}${i.note ? `; ${i.note}` : ''}`),
        ...s.inspections.map((i: any) => `- City inspection: ${i.inspection} — ${i.status}${i.cityRecordRef ? ` (ref ${i.cityRecordRef})` : ''}`), ''])].join('\n');
    if (c.url.searchParams.get('format') === 'md') return new RawResponse('text/markdown; charset=utf-8', md);
    return { projectId: p.id, template: t?.name ?? null, stages, markdown: md };
  });
}
