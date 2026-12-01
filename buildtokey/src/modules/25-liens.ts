// 25 — Permit + lien watch (G5). Before ANY draw, and on demand by the agent,
// the project is checked against the outside world:
//   permit — issued? rejected? city comments still open?
//   liens — any open lien on the property (recorded by builder, lender, title, or a
//           county records search where one is connected)
//   inspections — any failed, or any required inspection overdue for work done
//   lien waivers — every vendor that has been paid has an unconditional waiver
//                  covering what they were paid
// drawGates() is what module 22 enforces: no clean gates, no draw, no pay.

import { all, one, run } from '../core/db.ts';
import { App, BUILDER_ROLES, HttpError, bad, cents, forbidden, need, newId, now, requireFields } from '../core/http.ts';
import { appendHomeEvent, assertTenantHasBlob, homeForProject, loadProject, catalogFor } from '../core/repo.ts';
import { inspectionGate } from './24-inspections.ts';
import { fieldFlags } from './31-field.ts';
import { scheduleOf } from './11-schedule.ts';

export interface LienRecordsProvider {
  /** County official-records search for liens recorded against a parcel. */
  search(state: string, county: string, parcelApn: string): Promise<Array<{ claimant: string; amountCents: number | null; recordedOn: string; instrumentRef: string }>>;
}
let lienProvider: LienRecordsProvider | null = null;
export const setLienProvider = (p: LienRecordsProvider | null) => { lienProvider = p; };

// Access: the builder's own team, or a lender with a loan on this project.
function access(c: any, projectId: string): { tenantId: string; isLender: boolean } {
  if (c.auth.role === 'lender') {
    const l = one(c.db, 'SELECT builder_tenant_id FROM loans WHERE project_id = ? AND lender_tenant_id = ?', projectId, c.auth.tenantId);
    if (!l) throw new HttpError(404, 'Project not found');
    return { tenantId: l.builder_tenant_id, isLender: true };
  }
  loadProject(c.db, c.auth, projectId);
  return { tenantId: c.auth.tenantId, isLender: false };
}

export interface Flag { severity: 'block' | 'warn'; area: 'permit' | 'lien' | 'inspection' | 'waiver' | 'research' | 'site_order' | 'co'; message: string }

export function watch(db: any, projectId: string, builderTenantId: string, drawTaskKeys: string[] | null = null, finalDraw = false): Flag[] {
  const flags: Flag[] = [...fieldFlags(db, projectId, finalDraw)];
  const pk = one(db, 'SELECT json FROM permit_packages WHERE project_id = ?', projectId);
  const permit = pk ? JSON.parse(pk.json) : null;
  if (!permit) flags.push({ severity: 'block', area: 'permit', message: 'No permit package on this project' });
  else {
    if (permit.status === 'rejected') flags.push({ severity: 'block', area: 'permit', message: `Permit rejected${permit.history?.length ? '' : ''} — corrections and resubmittal needed` });
    else if (permit.status !== 'issued') flags.push({ severity: 'block', area: 'permit', message: `Permit not issued yet (status: ${permit.status})` });
    const open = (permit.cycles ?? []).flatMap((cy: any) => cy.comments ?? []).filter((x: any) => x.status === 'open');
    if (open.length) flags.push({ severity: 'warn', area: 'permit', message: `${open.length} city review comment(s) still open` });
  }
  for (const l of all(db, "SELECT json FROM liens WHERE project_id = ? AND status = 'open'", projectId).map((r) => JSON.parse(r.json))) {
    flags.push({ severity: 'block', area: 'lien', message: `Open lien: ${l.claimant}${l.amountCents != null ? ` $${(l.amountCents / 100).toLocaleString('en-US')}` : ''} (${l.instrumentRef})` });
  }
  const insp = all(db, 'SELECT code, status, json FROM project_inspections WHERE project_id = ?', projectId).map((r) => ({ code: r.code, status: r.status, ...JSON.parse(r.json) }));
  for (const i of insp.filter((x) => x.status === 'failed')) flags.push({ severity: 'block', area: 'inspection', message: `Failed inspection: ${i.name}` });
  const sched = scheduleOf({ db, auth: { tenantId: builderTenantId } }, projectId);
  if (sched) {
    const today = now().slice(0, 10);
    for (const i of insp.filter((x) => x.required && x.status === 'pending')) {
      const due = i.taskKeys.map((k: string) => sched.tasks.find((t) => t.key === k)).filter(Boolean).some((t: any) => t.actualFinish || (t.finish && t.finish < today));
      if (due) flags.push({ severity: 'warn', area: 'inspection', message: `Inspection overdue for finished work: ${i.name}` });
    }
  }
  if (drawTaskKeys) {
    const g = inspectionGate(db, projectId, drawTaskKeys);
    for (const b of g.blocking) flags.push({ severity: 'block', area: 'inspection', message: b });
  }
  // Waivers: every vendor paid must have unconditional waivers covering what they were paid.
  const paid = new Map<string, number>();
  for (const b of all(db, "SELECT json FROM bills WHERE project_id = ? AND status = 'paid'", projectId).map((r) => JSON.parse(r.json))) paid.set(b.vendor, (paid.get(b.vendor) ?? 0) + b.amountCents);
  const waived = new Map<string, number>();
  for (const w of all(db, 'SELECT json FROM lien_waivers WHERE project_id = ?', projectId).map((r) => JSON.parse(r.json))) {
    if (w.type === 'unconditional') waived.set(w.vendor, Math.max(waived.get(w.vendor) ?? 0, w.amountCents));
  }
  for (const [vendor, amt] of paid) {
    if ((waived.get(vendor) ?? 0) < amt) flags.push({ severity: 'block', area: 'waiver', message: `No unconditional lien waiver from ${vendor} covering $${(amt / 100).toLocaleString('en-US')} paid` });
  }
  if (!lienProvider) flags.push({ severity: 'warn', area: 'research', message: 'No county lien records search connected here — liens come from builder, lender or title reports' });
  return flags;
}

export function drawGates(db: any, projectId: string, builderTenantId: string, taskKeys: string[], finalDraw = false) {
  const flags = watch(db, projectId, builderTenantId, taskKeys, finalDraw);
  return { ok: !flags.some((f) => f.severity === 'block'), flags };
}

export function mount(app: App) {
  app.post('/projects/:id/liens', [...BUILDER_ROLES, 'lender'], (c) => {
    requireFields(c.body, ['claimant', 'recordedOn', 'instrumentRef']);
    const a = access(c, c.params[0]);
    const id = newId('lien');
    const l = { claimant: String(c.body.claimant).slice(0, 200), amountCents: c.body.amountCents == null ? null : cents(c.body.amountCents, 'amountCents'), recordedOn: String(c.body.recordedOn),
      instrumentRef: String(c.body.instrumentRef), source: a.isLender ? 'lender' : String(c.body.source ?? 'builder'), recordedBy: c.auth.accountId, release: null };
    run(c.db, 'INSERT INTO liens (id, tenant_id, project_id, json, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?)', id, a.tenantId, c.params[0], JSON.stringify(l), 'open', now(), now());
    const home = homeForProject(c.db, c.params[0]);
    if (home) appendHomeEvent(c.db, home, 'lien_recorded', { claimant: l.claimant, amountCents: l.amountCents, instrumentRef: l.instrumentRef }, c.auth.accountId, true);
    return { id, status: 'open', ...l };
  });

  app.post('/liens/:id/release', [...BUILDER_ROLES, 'lender'], (c) => {
    requireFields(c.body, ['releaseRef', 'releasedOn']);
    const r = need(one(c.db, 'SELECT project_id, json, status FROM liens WHERE id = ?', c.params[0]), 'Lien');
    access(c, r.project_id);
    if (r.status !== 'open') throw new HttpError(409, 'Lien already released');
    const l = { ...JSON.parse(r.json), release: { ref: String(c.body.releaseRef), on: String(c.body.releasedOn), by: c.auth.accountId } };
    run(c.db, "UPDATE liens SET status = 'released', json = ?, updated_at = ? WHERE id = ?", JSON.stringify(l), now(), c.params[0]);
    const home = homeForProject(c.db, r.project_id);
    if (home) appendHomeEvent(c.db, home, 'lien_released', { claimant: l.claimant, releaseRef: l.release.ref }, c.auth.accountId, true);
    return { id: c.params[0], status: 'released' };
  });

  app.post('/projects/:id/lien-waivers', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['vendor', 'type', 'throughDate', 'amountCents', 'docSha256']);
    loadProject(c.db, c.auth, c.params[0]);
    if (!['conditional', 'unconditional'].includes(c.body.type)) throw bad('type must be conditional or unconditional');
    assertTenantHasBlob(c.db, c.auth.tenantId, c.body.docSha256);
    const id = newId('lw');
    const w = { vendor: String(c.body.vendor).slice(0, 120), type: c.body.type, throughDate: String(c.body.throughDate), amountCents: cents(c.body.amountCents, 'amountCents'), docSha256: c.body.docSha256 };
    run(c.db, 'INSERT INTO lien_waivers (id, tenant_id, project_id, json, created_at) VALUES (?,?,?,?,?)', id, c.auth.tenantId, c.params[0], JSON.stringify(w), now());
    return { id, ...w };
  });

  app.get('/projects/:id/liens', [...BUILDER_ROLES, 'lender'], (c) => {
    access(c, c.params[0]);
    return all(c.db, 'SELECT id, status, json FROM liens WHERE project_id = ? ORDER BY created_at', c.params[0]).map((r) => ({ id: r.id, status: r.status, ...JSON.parse(r.json) }));
  });

  // The watch: builder or linked lender, any time. Also the agent's tool.
  app.get('/projects/:id/watch', [...BUILDER_ROLES, 'lender'], (c) => {
    const a = access(c, c.params[0]);
    const flags = watch(c.db, c.params[0], a.tenantId);
    return { projectId: c.params[0], checkedAt: now(), blocking: flags.filter((f) => f.severity === 'block').length, flags };
  });

  // Research: pull recorded liens from the county's official records where connected.
  app.post('/projects/:id/liens/research', BUILDER_ROLES, async (c) => {
    const p = loadProject(c.db, c.auth, c.params[0]);
    if (!lienProvider) throw new HttpError(501, 'No county lien records search is connected for this place yet');
    const parcel: any = catalogFor(c.db, p).parcels.get(p.parcelId ?? '');
    if (!parcel) throw bad('Pick land first');
    const intel = parcel.intel ?? null;
    const found = await lienProvider.search(intel?.state ?? 'FL', intel?.county ?? '', parcel.apn);
    let added = 0;
    for (const f of found) {
      if (one(c.db, "SELECT 1 FROM liens WHERE project_id = ? AND json_extract(json,'$.instrumentRef') = ?", p.id, f.instrumentRef)) continue;
      run(c.db, 'INSERT INTO liens (id, tenant_id, project_id, json, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?)', newId('lien'), c.auth.tenantId, p.id,
        JSON.stringify({ ...f, source: 'county_records', recordedBy: 'research', release: null }), 'open', now(), now());
      added++;
    }
    return { searched: true, found: found.length, added };
  });

  void forbidden;
}
