// 14 — Manufacturer / robot handoff. We manufacture nothing. An approved project
// is routed to a DBPR-certified partner that builds its structural system; the
// panel schedule is cut from our CAD model using the PARTNER's own panel rules.
// Referral fee lives in the partner contract — a slot here, never invented.

import { all, one, run } from '../core/db.ts';
import { App, BUILDER_ROLES, HttpError, bad, forbidden, need, newId, now, requireFields } from '../core/http.ts';
import { appendHomeEvent, homeForProject } from '../core/repo.ts';
import { modelForProject, type MassingModel } from './04-cad.ts';

export interface Panel { id: string; wallId: string; floor: number; sequence: number; lengthFt: number; heightFt: number; offsetFt: number }

export function panelize(model: MassingModel, maxPanelLengthFt: number): Panel[] {
  if (!(maxPanelLengthFt > 0)) throw bad('Manufacturer has no maxPanelLengthFt set');
  const panels: Panel[] = [];
  let seq = 0;
  for (const w of model.walls) {
    const n = Math.ceil(w.lengthFt / maxPanelLengthFt);
    const len = w.lengthFt / n; // equal panels, each within the partner's limit
    for (let i = 0; i < n; i++) panels.push({ id: `${w.id}-P${i + 1}`, wallId: w.id, floor: w.floor, sequence: ++seq, lengthFt: Math.round(len * 100) / 100, heightFt: w.heightFt, offsetFt: Math.round(i * len * 100) / 100 });
  }
  return panels;
}

const STATUSES = ['accepted', 'in_production', 'shipped', 'delivered', 'declined'];

export function mount(app: App) {
  app.post('/projects/:id/handoff', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['manufacturerId']);
    const m = modelForProject(c, c.params[0]);
    if (m.project.status !== 'approved') throw new HttpError(409, 'Only approved, production-ready projects are routed');
    if (!m.check.ok) throw new HttpError(409, 'Model fails the parcel code check', m.check.violations);
    const mfr = need(one(c.db, "SELECT id, name, settings_json FROM tenants WHERE id = ? AND kind = 'manufacturer'", c.body.manufacturerId), 'Manufacturer');
    const s = JSON.parse(mfr.settings_json);
    if (!s.dbprCertification) throw new HttpError(409, 'Manufacturer has no Florida DBPR certification on file');
    if (!(s.systems ?? []).includes(m.project.structuralSystem)) throw new HttpError(409, `${mfr.name} does not build ${m.project.structuralSystem}`);
    const pkg = {
      format: s.exportFormat ?? 'cph-panel-schedule-v1', manufacturer: { id: mfr.id, name: mfr.name, dbprCertification: s.dbprCertification },
      projectId: m.project.id, approvalSha256: m.project.approvalHash, structuralSystem: m.project.structuralSystem,
      model: { footprint: m.model.footprint, floors: m.model.floors, quantities: m.model.quantities },
      panels: panelize(m.model, Number(s.maxPanelLengthFt)),
      referral: { contractRef: s.referralContractRef ?? null, feeCents: null as number | null, note: 'Fee set by partner contract' },
      sealedDesignRequired: true,
    };
    const id = newId('ho');
    run(c.db, 'INSERT INTO mfr_handoffs (id, builder_tenant_id, manufacturer_tenant_id, project_id, json, status, updated_at) VALUES (?,?,?,?,?,?,?)', id, c.auth.tenantId, mfr.id, m.project.id, JSON.stringify(pkg), 'routed', now());
    const home = homeForProject(c.db, m.project.id);
    if (home) appendHomeEvent(c.db, home, 'manufacturer_routed', { manufacturer: mfr.name, panels: pkg.panels.length }, c.auth.accountId, true);
    return { id, status: 'routed', ...pkg };
  });

  app.get('/handoffs', [...BUILDER_ROLES, 'manufacturer'], (c) =>
    all(c.db, 'SELECT id, project_id, status, json, updated_at FROM mfr_handoffs WHERE builder_tenant_id = ? OR manufacturer_tenant_id = ?', c.auth.tenantId, c.auth.tenantId)
      .map((r) => ({ id: r.id, projectId: r.project_id, status: r.status, updatedAt: r.updated_at, package: JSON.parse(r.json) })));

  app.post('/handoffs/:id/status', ['manufacturer'], (c) => {
    const h = need(one(c.db, 'SELECT id, manufacturer_tenant_id, project_id FROM mfr_handoffs WHERE id = ?', c.params[0]), 'Handoff');
    if (h.manufacturer_tenant_id !== c.auth.tenantId) throw forbidden();
    if (!STATUSES.includes(c.body.status)) throw bad(`status must be one of ${STATUSES.join(', ')}`);
    run(c.db, 'UPDATE mfr_handoffs SET status = ?, updated_at = ? WHERE id = ?', c.body.status, now(), h.id);
    const home = homeForProject(c.db, h.project_id);
    if (home) appendHomeEvent(c.db, home, `manufacturer_${c.body.status}`, { shipDate: c.body.shipDate ?? null }, c.auth.accountId, true);
    return { id: h.id, status: c.body.status };
  });
}
