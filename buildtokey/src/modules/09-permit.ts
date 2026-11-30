// 09 — Permit package. The platform assembles; a licensed engineer of record
// seals the structural/wind design (Florida: no architect needed for 1–2 family,
// but structure needs a PE); the builder files in the municipality's portal and
// records the result here.

import { one, run } from '../core/db.ts';
import { App, BUILDER_ROLES, HttpError, bad, forbidden, need, now, requireFields } from '../core/http.ts';
import { appendHomeEvent, assertTenantHasBlob, homeForProject, loadProject, observe, tenantSettings } from '../core/repo.ts';
import { modelForProject } from './04-cad.ts';

// Generic starting checklist; each builder can override per municipality in settings.permitChecklist.
export const DEFAULT_DOCS = ['site_plan', 'floor_plans', 'elevations', 'structural_wind_design', 'energy_calculations', 'product_approvals'];
const SEALED_DOCS = ['structural_wind_design'];

type Status = 'blocked' | 'assembling' | 'ready_for_seal' | 'sealed' | 'submitted' | 'issued' | 'rejected';
interface Pkg {
  projectId: string; municipalityId: string; status: Status; approvalSha256: string;
  codeCheck: unknown; siteSummary: unknown; structuralSystem: string;
  required: Record<string, { sha256: string | null; attachedAt: string | null }>;
  engineerAccountId: string | null; seal: { licenseNumber: string; sealSha256: string; at: string } | null;
  portalReference: string | null; permitNumber: string | null; history: Array<{ at: string; status: Status; by: string }>;
}

const load = (c: any, projectId: string): Pkg => {
  loadProject(c.db, c.auth.role === 'engineer' ? { ...c.auth, isAdmin: false } : c.auth, projectId);
  const r = one(c.db, 'SELECT json FROM permit_packages WHERE project_id = ? AND tenant_id = ?', projectId, c.auth.tenantId);
  return JSON.parse(need(r, 'Permit package').json);
};
const save = (c: any, p: Pkg) => run(c.db, 'UPDATE permit_packages SET json = ?, updated_at = ? WHERE project_id = ?', JSON.stringify(p), now(), p.projectId);
const step = (p: Pkg, s: Status, by: string) => { p.status = s; p.history.push({ at: now(), status: s, by }); };
const docsReady = (p: Pkg) => Object.entries(p.required).every(([k, v]) => SEALED_DOCS.includes(k) || v.sha256);

export function mount(app: App) {
  app.post('/projects/:id/permit-package', BUILDER_ROLES, (c) => {
    const m = modelForProject(c, c.params[0]);
    if (m.project.status !== 'approved') throw new HttpError(409, 'Signed projects only — approve first');
    if (one(c.db, 'SELECT 1 FROM permit_packages WHERE project_id = ?', m.project.id)) throw new HttpError(409, 'Package already exists');
    const docs: string[] = tenantSettings(c.db, c.auth.tenantId).permitChecklist?.[m.parcel.municipalityId] ?? DEFAULT_DOCS;
    const pkg: Pkg = {
      projectId: m.project.id, municipalityId: m.parcel.municipalityId, status: 'assembling', approvalSha256: m.project.approvalHash!,
      codeCheck: m.check, siteSummary: { lot: m.model.lot, buildableArea: m.model.buildableArea, footprint: m.model.footprint, floodZone: m.parcel.floodZone, baseFloodElevationFt: m.parcel.baseFloodElevationFt, finishedFloorElevationFt: m.model.finishedFloorElevationFt },
      structuralSystem: m.project.structuralSystem,
      required: Object.fromEntries(docs.map((d) => [d, { sha256: null, attachedAt: null }])),
      engineerAccountId: null, seal: null, portalReference: null, permitNumber: null, history: [],
    };
    step(pkg, m.check.ok ? 'assembling' : 'blocked', c.auth.accountId);
    run(c.db, 'INSERT INTO permit_packages (id, tenant_id, project_id, json, updated_at) VALUES (?,?,?,?,?)', `pp_${m.project.id}`, c.auth.tenantId, m.project.id, JSON.stringify(pkg), now());
    return pkg;
  });

  app.get('/projects/:id/permit-package', [...BUILDER_ROLES, 'engineer'], (c) => load(c, c.params[0]));

  app.post('/projects/:id/permit-package/attach', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['doc', 'sha256']);
    const p = load(c, c.params[0]);
    if (!(c.body.doc in p.required)) throw bad(`Unknown document ${c.body.doc}`);
    if (['sealed', 'submitted', 'issued'].includes(p.status)) throw new HttpError(409, 'Package is sealed — reopen through a change order');
    assertTenantHasBlob(c.db, c.auth.tenantId, c.body.sha256);
    p.required[c.body.doc] = { sha256: c.body.sha256, attachedAt: now() };
    if (p.status === 'assembling' && docsReady(p) && p.engineerAccountId) step(p, 'ready_for_seal', c.auth.accountId);
    save(c, p);
    return p;
  });

  app.post('/projects/:id/permit-package/engineer', BUILDER_ROLES, (c) => {
    const p = load(c, c.params[0]);
    const eng = one(c.db, "SELECT id FROM accounts WHERE id = ? AND tenant_id = ? AND role = 'engineer'", c.body.accountId, c.auth.tenantId);
    if (!eng) throw bad('accountId must be an engineer account in your tenant');
    p.engineerAccountId = eng.id;
    if (p.status === 'assembling' && docsReady(p)) step(p, 'ready_for_seal', c.auth.accountId);
    save(c, p);
    return p;
  });

  // Only the assigned engineer can seal, and only with the sealed design attached.
  app.post('/projects/:id/permit-package/seal', ['engineer'], (c) => {
    requireFields(c.body, ['licenseNumber', 'sealedDesignSha256']);
    const p = load(c, c.params[0]);
    if (p.engineerAccountId !== c.auth.accountId) throw forbidden();
    if (p.status !== 'ready_for_seal') throw new HttpError(409, `Package is ${p.status}, not ready for seal`);
    assertTenantHasBlob(c.db, c.auth.tenantId, c.body.sealedDesignSha256);
    for (const d of SEALED_DOCS) if (d in p.required) p.required[d] = { sha256: c.body.sealedDesignSha256, attachedAt: now() };
    p.seal = { licenseNumber: String(c.body.licenseNumber), sealSha256: c.body.sealedDesignSha256, at: now() };
    step(p, 'sealed', c.auth.accountId);
    save(c, p);
    return p;
  });

  app.post('/projects/:id/permit-package/submitted', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['portalReference']);
    const p = load(c, c.params[0]);
    if (p.status !== 'sealed') throw new HttpError(409, 'Seal before submitting');
    p.portalReference = String(c.body.portalReference);
    step(p, 'submitted', c.auth.accountId);
    save(c, p);
    const home = homeForProject(c.db, p.projectId);
    if (home) appendHomeEvent(c.db, home, 'permit_submitted', { municipalityId: p.municipalityId, portalReference: p.portalReference }, c.auth.accountId, true);
    return p;
  });

  app.post('/projects/:id/permit-package/decision', BUILDER_ROLES, (c) => {
    const p = load(c, c.params[0]);
    if (p.status !== 'submitted') throw new HttpError(409, 'Record a decision only after submission');
    if (c.body.result === 'issued') { requireFields(c.body, ['permitNumber']); p.permitNumber = String(c.body.permitNumber); step(p, 'issued', c.auth.accountId); }
    else if (c.body.result === 'rejected') {
      requireFields(c.body, ['reasonCode']);
      step(p, 'rejected', c.auth.accountId);
      observe(c.db, c.auth.tenantId, 'permit_reject', null, { municipality: p.municipalityId.slice(0, 40), reasonCode: String(c.body.reasonCode).slice(0, 40) });
    } else throw bad('result must be issued or rejected');
    save(c, p);
    const home = homeForProject(c.db, p.projectId);
    if (home) appendHomeEvent(c.db, home, `permit_${p.status}`, { permitNumber: p.permitNumber, reasonCode: c.body.reasonCode ?? null }, c.auth.accountId, true);
    return p;
  });
}
