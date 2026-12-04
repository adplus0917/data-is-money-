// 09 — Permit package. The platform assembles; a licensed engineer of record
// seals the structural/wind design (Florida: no architect needed for 1–2 family,
// but structure needs a PE); the builder files in the municipality's portal and
// records the result here.
// G13: the city's back-and-forth — review comments, corrections (a changed sealed
//      document needs the engineer's re-seal), and resubmittal cycles until the
//      permit is issued or rejected; a rejection can be corrected and resubmitted.
// G14: per-municipality document checklists + portal info are platform data with a
//      source (verified by a person, never invented); a PortalAdapter seam submits
//      straight to a city portal where one is connected; otherwise the builder files
//      in the city's portal and records the reference here.

import { all, one, run } from '../core/db.ts';
import { App, BUILDER_ROLES, HttpError, bad, forbidden, need, newId, now, requireFields } from '../core/http.ts';
import { appendHomeEvent, assertTenantHasBlob, homeForProject, loadProject, observe, tenantSettings } from '../core/repo.ts';
import { modelForProject } from './04-cad.ts';
import { permitRoute, sealStatus } from './29-vendors.ts';
import { outdoorRules } from './33-outdoor.ts';
import { lockReferenceSetForProject } from '../spine/chains.ts';
import { lotByProject, stallStateFor } from '../spine/store.ts';

// Generic starting checklist; each builder can override per municipality in settings.permitChecklist.
export const DEFAULT_DOCS = ['site_plan', 'floor_plans', 'elevations', 'structural_wind_design', 'energy_calculations', 'product_approvals'];
const SEALED_DOCS = ['structural_wind_design'];

type Status = 'blocked' | 'assembling' | 'ready_for_seal' | 'sealed' | 'submitted' | 'corrections_requested' | 'issued' | 'rejected';
interface Comment { id: string; text: string; discipline: string; cityRef: string | null; status: 'open' | 'resolved'; resolution: string | null; replacedDoc: string | null; resolvedAt: string | null }
interface Cycle { n: number; submittedAt: string; portalReference: string; via: 'manual' | 'portal'; comments: Comment[]; outcome: null | 'issued' | 'rejected' | 'corrections' }

export interface PortalAdapter {
  municipalityId: string;
  submit(pkg: { projectId: string; documents: Record<string, string | null>; cycle: number }): Promise<{ reference: string }>;
}
const portals = new Map<string, PortalAdapter>();
export const registerPortal = (a: PortalAdapter) => portals.set(a.municipalityId, a);
export const clearPortals = () => portals.clear();
interface Pkg {
  projectId: string; municipalityId: string; status: Status; approvalSha256: string;
  codeCheck: unknown; siteSummary: unknown; structuralSystem: string;
  required: Record<string, { sha256: string | null; attachedAt: string | null }>;
  engineerAccountId: string | null; seal: { licenseNumber: string; sealSha256: string; at: string } | null;
  portalReference: string | null; permitNumber: string | null; history: Array<{ at: string; status: Status; by: string }>;
  checklistSource?: 'builder' | 'municipal' | 'municipal_unverified' | 'generic'; portal?: { name: string; url: string } | null;
  cycles?: Cycle[]; needsReseal?: boolean;
}

const load = (c: any, projectId: string): Pkg => {
  loadProject(c.db, c.auth.role === 'engineer' ? { ...c.auth, isAdmin: false } : c.auth, projectId);
  const r = one(c.db, 'SELECT json FROM permit_packages WHERE project_id = ? AND tenant_id = ?', projectId, c.auth.tenantId);
  return JSON.parse(need(r, 'Permit package').json);
};
const save = (c: any, p: Pkg) => run(c.db, 'UPDATE permit_packages SET json = ?, updated_at = ? WHERE project_id = ?', JSON.stringify(p), now(), p.projectId);
const step = (p: Pkg, s: Status, by: string) => { p.status = s; p.history.push({ at: now(), status: s, by }); };
const docsReady = (p: Pkg) => Object.entries(p.required).every(([k, v]) => SEALED_DOCS.includes(k) || v.sha256);

// ---------- Permitting desk + hub admin (page-by-page build, Permitting pass, Dec 3 2026) ----------
// The desk view of a package: everything the Smart Path page and the
// Permitting admin read — checklist progress with its source, the seal gate
// (module 29's sealStatus: no seals, no package), the customer's chosen
// route, the city back-and-forth, and the stall watch. Stall rule (standing,
// Miguel Dec 2 2026): a package that stops moving is flagged at 15 days,
// escalated at 30, a problem at 45 — the spine's stallStateFor states,
// computed on the package's own history. A terminal package (issued /
// rejected) never stalls. Issuance effects (Day 0, locked permitted sq ft,
// the locked reference set) are read off the spine lot the decision hook
// locked — the permit itself moves no money and fires no draw.
const TERMINAL_STATES: Status[] = ['issued', 'rejected'];
const daysSince = (iso: string) => Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 86_400_000));

export function permitPackageView(db: any, row: { project_id: string; tenant_id: string; updated_at: string }, p: Pkg) {
  const docEntries = Object.entries(p.required);
  const missingDocs = docEntries.filter(([, v]) => !v.sha256).map(([k]) => k);
  const seals = sealStatus(db, p.projectId);
  let route: unknown = null;
  try { route = permitRoute(db, p.projectId); } catch { route = null; }
  const cyc = p.cycles?.length ? p.cycles[p.cycles.length - 1] : null;
  const lastStep = p.history.length ? p.history[p.history.length - 1] : null;
  const daysInStatus = lastStep ? daysSince(lastStep.at) : daysSince(row.updated_at);
  const terminal = TERMINAL_STATES.includes(p.status);
  const lot = lotByProject(db, p.projectId);
  return {
    projectId: p.projectId, tenantId: row.tenant_id, municipalityId: p.municipalityId, status: p.status,
    checklistSource: p.checklistSource ?? 'generic', portal: p.portal ?? null,
    documents: { required: docEntries.length, attached: docEntries.length - missingDocs.length, missing: missingDocs },
    seals: { required: seals.required, sealed: seals.sealed, missing: seals.missing },
    engineerAssigned: !!p.engineerAccountId, needsReseal: !!p.needsReseal,
    route, cycles: p.cycles?.length ?? 0, openComments: cyc ? cyc.comments.filter((x) => x.status === 'open').length : 0,
    portalReference: p.portalReference, permitNumber: p.permitNumber,
    pool: (p as any).pool ? { separatePermit: !!(p as any).pool.separatePermit, permitNumber: (p as any).pool.permitNumber ?? null } : null,
    lastStep, daysInStatus,
    stall: terminal ? null : { days: daysInStatus, state: stallStateFor(daysInStatus) },
    dayZero: lot?.dayZero ?? null, permittedSqFt: lot?.permittedSqFt ?? null,
    referenceLocked: !!lot?.referenceSet,
    updatedAt: row.updated_at,
  };
}

const deskRows = (c: any) => {
  if (c.auth.isAdmin) return all(c.db, 'SELECT pp.project_id, pp.tenant_id, pp.json, pp.updated_at, t.name AS builder_name FROM permit_packages pp LEFT JOIN tenants t ON t.id = pp.tenant_id ORDER BY pp.updated_at DESC LIMIT 500');
  if (BUILDER_ROLES.includes(c.auth.role)) return all(c.db, 'SELECT pp.project_id, pp.tenant_id, pp.json, pp.updated_at FROM permit_packages pp WHERE pp.tenant_id = ? ORDER BY pp.updated_at DESC LIMIT 500', c.auth.tenantId);
  if (c.auth.role === 'engineer') return all(c.db, "SELECT pp.project_id, pp.tenant_id, pp.json, pp.updated_at FROM permit_packages pp WHERE json_extract(pp.json, '$.engineerAccountId') = ? ORDER BY pp.updated_at DESC LIMIT 500", c.auth.accountId);
  // Homeowner: the packages on projects whose Home Record belongs to them.
  return all(c.db, 'SELECT pp.project_id, pp.tenant_id, pp.json, pp.updated_at FROM permit_packages pp JOIN home_records hr ON hr.project_id = pp.project_id WHERE hr.owner_account_id = ? ORDER BY pp.updated_at DESC LIMIT 500', c.auth.accountId);
};

// ---------- Permitting agent read + answers (AGENT TOOLS — PERMITTING, Dec 4, 2026) ----------
// The agent's one read over this desk: the caller's packages, each through
// permitPackageView (checklist progress + source, missing documents, the
// seal gate, open city comments, the 15/30/45 stall watch), plus the
// jurisdiction checklists with their sources — the same rows the desk and
// the public lookup serve. Nothing is estimated and no figure is invented:
// a jurisdiction with no loaded checklist gets the generic starting list,
// labeled generic.
export function permitChecklists(db: any) {
  return all(db, 'SELECT municipality_id, json, source, source_as_of, verified_at FROM municipal_permit_checklists ORDER BY municipality_id')
    .map((r) => ({ municipalityId: r.municipality_id, ...JSON.parse(r.json), source: r.source, sourceAsOf: r.source_as_of, verified: !!r.verified_at, portalConnected: portals.has(r.municipality_id) }));
}

export function permitDeskRead(db: any, auth: any): { packages: any[]; checklists: any[] } {
  let rows: any[];
  if (auth.isAdmin) rows = all(db, 'SELECT pp.project_id, pp.tenant_id, pp.json, pp.updated_at, t.name AS builder_name FROM permit_packages pp LEFT JOIN tenants t ON t.id = pp.tenant_id ORDER BY pp.updated_at DESC LIMIT 500');
  else if (BUILDER_ROLES.includes(auth.role)) rows = all(db, 'SELECT pp.project_id, pp.tenant_id, pp.json, pp.updated_at FROM permit_packages pp WHERE pp.tenant_id = ? ORDER BY pp.updated_at DESC LIMIT 500', auth.tenantId);
  else if (auth.role === 'engineer') rows = all(db, "SELECT pp.project_id, pp.tenant_id, pp.json, pp.updated_at FROM permit_packages pp WHERE json_extract(pp.json, '$.engineerAccountId') = ? ORDER BY pp.updated_at DESC LIMIT 500", auth.accountId);
  else rows = all(db, 'SELECT pp.project_id, pp.tenant_id, pp.json, pp.updated_at FROM permit_packages pp JOIN home_records hr ON hr.project_id = pp.project_id WHERE hr.owner_account_id = ? ORDER BY pp.updated_at DESC LIMIT 500', auth.accountId);
  return {
    packages: rows.map((r) => { const v = permitPackageView(db, r, JSON.parse(r.json)); return r.builder_name ? { ...v, builder: r.builder_name } : v; }),
    checklists: permitChecklists(db),
  };
}

export const humanDoc = (d: string) => String(d).replace(/_/g, ' ');

export function findPermitChecklist(db: any, text: string) {
  const t = ` ${String(text).toLowerCase()} `;
  const lists = permitChecklists(db);
  return lists.find((cl: any) => cl.municipalityId.toLowerCase().split(/[^a-z]+/).filter((w: string) => w.length >= 4 && !['city', 'county', 'town', 'village'].includes(w)).some((w: string) => t.includes(w))) ?? null;
}

export function permitJurisdictionAnswer(db: any, text: string): string {
  const cl = findPermitChecklist(db, text);
  if (cl) {
    const docs = (cl.documents as string[]).map(humanDoc).join(', ');
    return `For ${cl.municipalityId}, the permit package requires: ${docs}. That checklist is platform data with a source — ${cl.source} (as of ${cl.sourceAsOf})${cl.verified ? ', verified by a person' : ', NOT yet verified by a person — it says so rather than guessing'}${cl.portal ? `; the city portal on record is ${cl.portal.name ?? cl.portal.url}` : ''}${cl.portalConnected ? ', and a portal connection is live for this city' : ', and no portal connection is claimed for this city — the builder files in the city portal and records the reference here'}.`;
  }
  const lists = permitChecklists(db);
  const names = lists.map((x: any) => x.municipalityId).join(', ');
  return `No jurisdiction checklist loaded here matches that place yet, so I will not invent its requirements. The platform's generic starting checklist — the list a package assembles from until the jurisdiction's own list is loaded with its source — is: ${DEFAULT_DOCS.map(humanDoc).join(', ')} (the structural wind design is the sealed document).${lists.length ? ` Jurisdiction checklists loaded so far: ${names} — name one of those and I will read its real list.` : ' No jurisdiction checklists are loaded yet.'}`;
}

export function permitDeskAnswer(read: ReturnType<typeof permitDeskRead>): string {
  if (!read.packages.length) {
    return `Permitting desk — no permit packages on your record yet. ${read.checklists.length ? `Jurisdiction checklists loaded: ${read.checklists.map((x: any) => x.municipalityId).join(', ')} — ask me what one of them requires.` : 'No jurisdiction checklists are loaded yet — ask me what a city requires and I will show the generic starting checklist, labeled as generic.'} When a project is approved, its package assembles here from the jurisdiction's own checklist, and I name exactly what it still needs.`;
  }
  const parts = [`Permitting desk — ${read.packages.length} package${read.packages.length === 1 ? '' : 's'} on your record.`];
  for (const p of read.packages) {
    const missing = p.documents.missing.map(humanDoc);
    parts.push(`${p.municipalityId} package (${p.status.replace(/_/g, ' ')}): ${p.documents.attached} of ${p.documents.required} documents attached${missing.length ? ` — missing: ${missing.join(', ')}` : ', nothing missing'}; seals ${p.seals.sealed} of ${p.seals.required}${p.seals.missing.length ? ` — seals missing: ${p.seals.missing.join(', ')}` : ''}${p.engineerAssigned ? '' : '; no engineer of record assigned yet'}${p.openComments ? `; ${p.openComments} open city comment${p.openComments === 1 ? '' : 's'}` : ''}${p.stall ? `; ${p.daysInStatus} day${p.daysInStatus === 1 ? '' : 's'} in this status${p.stall.state !== 'ok' ? ` — stall watch: ${p.stall.state}` : ''}` : ''}${p.permitNumber ? `; permit ${p.permitNumber}` : ''}.`);
  }
  parts.push('Ask me to post a message on a package ("post a message: …") and I will propose it first; it lands on the permit record only when you confirm.');
  return parts.join(' ');
}

export function permitBrainAnswer(db: any, text: string): string {
  return `I'm the Permitting agent, and the desk I read is real: module 09's permit packages — each assembled from its jurisdiction's own checklist, with the documents attached and missing, the engineer seal gate, open city comments and the 15/30/45-day stall watch. ${permitJurisdictionAnswer(db, text)} For what is missing on YOUR package: this chat is signed out, so it cannot see your packages — and I will not invent missing items I cannot see. Sign in and ask me here: signed in, I read your real packages and name exactly which documents and seals are missing, and a message I draft for the permit record is proposed first and posts only when you confirm it.`;
}

export function parsePermitMessage(text: string): { message: string } | null {
  const t = String(text);
  if (!/\b(message|note)\b/i.test(t)) return null;
  const m = t.match(/\b(?:message|note)\b\s*(?:to the team|for the team|on the record)?\s*[:\-—]\s*(.+)$/is) || t.match(/\bpost (?:a )?(?:message|note)\b\s+(?:saying\s+)?(.+)$/is);
  return { message: m ? m[1].trim().slice(0, 4000) : '' };
}

export function resolvePermitPackage(read: ReturnType<typeof permitDeskRead>, projectId: string | null, text: string): any | null {
  if (projectId) return read.packages.find((p) => p.projectId === projectId) ?? null;
  const t = ` ${String(text).toLowerCase()} `;
  const named = read.packages.filter((p) => p.municipalityId.toLowerCase().split(/[^a-z]+/).filter((w: string) => w.length >= 4).some((w: string) => t.includes(w)));
  if (named.length === 1) return named[0];
  return read.packages.length === 1 ? read.packages[0] : null;
}

export function mount(app: App) {
  app.post('/projects/:id/permit-package', BUILDER_ROLES, (c) => {
    const m = modelForProject(c, c.params[0]);
    if (m.project.status !== 'approved') throw new HttpError(409, 'Signed projects only — approve first');
    if (one(c.db, 'SELECT 1 FROM permit_packages WHERE project_id = ?', m.project.id)) throw new HttpError(409, 'Package already exists');
    const own: string[] | undefined = tenantSettings(c.db, c.auth.tenantId).permitChecklist?.[m.parcel.municipalityId];
    const muni = one(c.db, 'SELECT json, verified_at FROM municipal_permit_checklists WHERE municipality_id = ?', m.parcel.municipalityId);
    const muniData = muni ? JSON.parse(muni.json) : null;
    const docs: string[] = own ?? muniData?.documents ?? DEFAULT_DOCS;
    const checklistSource = own ? 'builder' : muniData ? (muni.verified_at ? 'municipal' : 'municipal_unverified') : 'generic';
    // A pool on the signed price sheet brings its own permit items. They come from the
    // municipality's loaded pool rules (module 33) — no rules, no package (nothing assumed).
    let pool: any = null;
    if (m.project.approvedRegister?.lines.some((l: any) => l.category === 'pool')) {
      const rules = outdoorRules(c.db, m.parcel.municipalityId);
      if (!rules) throw new HttpError(409, `The signed design has a pool, but no pool rules are loaded for ${m.parcel.municipalityId} — the pool permit items can't be listed`);
      const poolDocs: string[] = rules.poolDocuments?.length ? rules.poolDocuments : ['pool_plan', 'pool_barrier_plan'];
      for (const d of poolDocs) if (!docs.includes(d)) docs.push(d);
      pool = { separatePermit: rules.separatePoolPermit, barrierCodeRef: rules.barrierCodeRef, documents: poolDocs, rulesSource: rules.source, permitNumber: null };
    }
    const pkg: Pkg = {
      projectId: m.project.id, municipalityId: m.parcel.municipalityId, status: 'assembling', approvalSha256: m.project.approvalHash!,
      codeCheck: m.check, siteSummary: { lot: m.model.lot, buildableArea: m.model.buildableArea, footprint: m.model.footprint, floodZone: m.parcel.floodZone, baseFloodElevationFt: m.parcel.baseFloodElevationFt, finishedFloorElevationFt: m.model.finishedFloorElevationFt },
      structuralSystem: m.project.structuralSystem,
      required: Object.fromEntries(docs.map((d) => [d, { sha256: null, attachedAt: null }])),
      engineerAccountId: null, seal: null, portalReference: null, permitNumber: null, history: [],
      checklistSource, portal: muniData?.portal ?? null, cycles: [], needsReseal: false,
    };
    if (pool) (pkg as any).pool = pool;
    step(pkg, m.check.ok ? 'assembling' : 'blocked', c.auth.accountId);
    run(c.db, 'INSERT INTO permit_packages (id, tenant_id, project_id, json, updated_at) VALUES (?,?,?,?,?)', `pp_${m.project.id}`, c.auth.tenantId, m.project.id, JSON.stringify(pkg), now());
    return pkg;
  });

  app.get('/projects/:id/permit-package', [...BUILDER_ROLES, 'engineer'], (c) => load(c, c.params[0]));

  app.post('/projects/:id/permit-package/attach', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['doc', 'sha256']);
    const p = load(c, c.params[0]);
    if (!(c.body.doc in p.required)) throw bad(`Unknown document ${c.body.doc}`);
    if (['sealed', 'submitted', 'issued', 'corrections_requested'].includes(p.status)) throw new HttpError(409, p.status === 'corrections_requested' ? 'During corrections, replace documents by resolving the city comment' : 'Package is sealed — reopen through a change order');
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
    const reseal = p.status === 'corrections_requested' && p.needsReseal;
    if (p.status !== 'ready_for_seal' && !reseal) throw new HttpError(409, `Package is ${p.status}, not ready for seal`);
    assertTenantHasBlob(c.db, c.auth.tenantId, c.body.sealedDesignSha256);
    for (const d of SEALED_DOCS) if (d in p.required) p.required[d] = { sha256: c.body.sealedDesignSha256, attachedAt: now() };
    p.seal = { licenseNumber: String(c.body.licenseNumber), sealSha256: c.body.sealedDesignSha256, at: now() };
    if (reseal) { p.needsReseal = false; p.history.push({ at: now(), status: p.status, by: c.auth.accountId }); }
    else step(p, 'sealed', c.auth.accountId);
    save(c, p);
    return p;
  });

  app.post('/projects/:id/permit-package/submitted', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['portalReference']);
    const p = load(c, c.params[0]);
    if (p.status !== 'sealed') throw new HttpError(409, 'Seal before submitting');
    const seals = sealStatus(c.db, p.projectId);
    if (seals.missing.length) throw new HttpError(409, `Engineer seals missing: ${seals.missing.join(', ')} — no seals, no permit package`, seals.missing);
    const route = permitRoute(c.db, p.projectId);
    if (route.route !== 'self') {
      const b = one(c.db, 'SELECT status FROM bookings WHERE id = ?', route.bookingId);
      if (!b || !['paid', 'completed'].includes(b.status)) throw new HttpError(409, 'The permit filer booking is not paid yet');
    }
    p.portalReference = String(c.body.portalReference);
    p.cycles = [{ n: 1, submittedAt: now(), portalReference: p.portalReference, via: 'manual', comments: [], outcome: null }];
    (p as any).filedBy = route.route === 'self' ? 'customer' : { route: route.route, bookingId: route.bookingId };
    step(p, 'submitted', c.auth.accountId);
    save(c, p);
    const home = homeForProject(c.db, p.projectId);
    if (home) appendHomeEvent(c.db, home, 'permit_submitted', { municipalityId: p.municipalityId, portalReference: p.portalReference }, c.auth.accountId, true);
    return p;
  });

  app.post('/projects/:id/permit-package/decision', BUILDER_ROLES, (c) => {
    const p = load(c, c.params[0]);
    if (p.status !== 'submitted') throw new HttpError(409, 'Record a decision only after submission');
    const cyc = p.cycles?.[p.cycles.length - 1];
    if (c.body.result === 'issued') {
      requireFields(c.body, ['permitNumber']);
      if (cyc?.comments.some((x) => x.status === 'open')) throw new HttpError(409, 'City comments are still open on this cycle');
      const pl = (p as any).pool;
      if (pl?.separatePermit && !c.body.poolPermitNumber && !pl.permitNumber) throw new HttpError(409, 'This city issues the pool permit separately — record poolPermitNumber too');
      if (pl && c.body.poolPermitNumber) pl.permitNumber = String(c.body.poolPermitNumber);
      p.permitNumber = String(c.body.permitNumber); if (cyc) cyc.outcome = 'issued'; step(p, 'issued', c.auth.accountId);
    }
    else if (c.body.result === 'rejected') {
      requireFields(c.body, ['reasonCode']);
      if (cyc) cyc.outcome = 'rejected';
      step(p, 'rejected', c.auth.accountId);
      observe(c.db, c.auth.tenantId, 'permit_reject', null, { municipality: p.municipalityId.slice(0, 40), reasonCode: String(c.body.reasonCode).slice(0, 40) });
    } else throw bad('result must be issued or rejected');
    save(c, p);
    const home = homeForProject(c.db, p.projectId);
    if (home) appendHomeEvent(c.db, home, `permit_${p.status}`, { permitNumber: p.permitNumber, reasonCode: c.body.reasonCode ?? null }, c.auth.accountId, true);
    if (c.body.result === 'issued') {
      // Clean Flow: permit ISSUED locks the spine ReferenceSet and sets Day 0
      // on the lot record. Locking is once-ever; an already-locked lot is left
      // exactly as it is and issuance stands either way.
      try { lockReferenceSetForProject(c.db, c.auth.tenantId, p.projectId, c.auth.accountId); } catch { /* already locked */ }
    }
    return p;
  });

  // ---------- G13: city review comments → corrections → resubmittal ----------
  app.post('/projects/:id/permit-package/comments', BUILDER_ROLES, (c) => {
    if (!Array.isArray(c.body.comments) || !c.body.comments.length) throw bad('comments must list the city review comments');
    const p = load(c, c.params[0]);
    if (!['submitted', 'rejected', 'corrections_requested'].includes(p.status)) throw new HttpError(409, 'City comments come after submission');
    const cyc = p.cycles![p.cycles!.length - 1];
    for (const x of c.body.comments) {
      if (!x?.text) throw bad('each comment needs text');
      cyc.comments.push({ id: `c${cyc.n}-${cyc.comments.length + 1}`, text: String(x.text).slice(0, 2000), discipline: String(x.discipline ?? 'general').slice(0, 40), cityRef: x.cityRef ?? null, status: 'open', resolution: null, replacedDoc: null, resolvedAt: null });
    }
    if (p.status !== 'rejected') cyc.outcome = 'corrections';
    step(p, 'corrections_requested', c.auth.accountId);
    save(c, p);
    const home = homeForProject(c.db, p.projectId);
    if (home) appendHomeEvent(c.db, home, 'permit_comments_received', { cycle: cyc.n, count: c.body.comments.length }, c.auth.accountId, true);
    return p;
  });

  app.post('/projects/:id/permit-package/comments/:cid/resolve', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['resolution']);
    const p = load(c, c.params[0]);
    if (p.status !== 'corrections_requested') throw new HttpError(409, 'Nothing to correct right now');
    const cm = p.cycles![p.cycles!.length - 1].comments.find((x) => x.id === c.params[1]);
    if (!cm) throw new HttpError(404, 'Comment not found on the current cycle');
    if (cm.status === 'resolved') throw new HttpError(409, 'Already resolved');
    if (c.body.doc) {
      if (!(c.body.doc in p.required)) throw bad(`Unknown document ${c.body.doc}`);
      requireFields(c.body, ['sha256']);
      assertTenantHasBlob(c.db, c.auth.tenantId, c.body.sha256);
      p.required[c.body.doc] = { sha256: c.body.sha256, attachedAt: now() };
      cm.replacedDoc = c.body.doc;
      if (SEALED_DOCS.includes(c.body.doc)) { p.seal = null; p.needsReseal = true; } // a changed structural design needs the engineer again
    }
    cm.status = 'resolved'; cm.resolution = String(c.body.resolution).slice(0, 2000); cm.resolvedAt = now();
    save(c, p);
    return p;
  });

  app.post('/projects/:id/permit-package/resubmit', BUILDER_ROLES, async (c) => {
    const p = load(c, c.params[0]);
    if (p.status !== 'corrections_requested') throw new HttpError(409, 'Resubmit after recording and resolving the city comments');
    const cyc = p.cycles![p.cycles!.length - 1];
    if (cyc.comments.some((x) => x.status === 'open')) throw new HttpError(409, 'Resolve every city comment before resubmitting');
    if (p.needsReseal || !p.seal) throw new HttpError(409, 'The structural design changed — the engineer of record must re-seal it first');
    let reference = c.body.portalReference ? String(c.body.portalReference) : null, via: 'manual' | 'portal' = 'manual';
    const adapter = portals.get(p.municipalityId);
    if (!reference && adapter) { reference = (await adapter.submit({ projectId: p.projectId, documents: Object.fromEntries(Object.entries(p.required).map(([k, v]) => [k, v.sha256])), cycle: cyc.n + 1 })).reference; via = 'portal'; }
    if (!reference) throw bad('portalReference is required (no portal connection for this city)');
    p.cycles!.push({ n: cyc.n + 1, submittedAt: now(), portalReference: reference, via, comments: [], outcome: null });
    p.portalReference = reference;
    step(p, 'submitted', c.auth.accountId);
    save(c, p);
    const home = homeForProject(c.db, p.projectId);
    if (home) appendHomeEvent(c.db, home, 'permit_resubmitted', { cycle: cyc.n + 1, portalReference: reference, via }, c.auth.accountId, true);
    return p;
  });

  // Direct portal submission where a city connection exists (first submission).
  app.post('/projects/:id/permit-package/submit-portal', BUILDER_ROLES, async (c) => {
    const p = load(c, c.params[0]);
    const adapter = portals.get(p.municipalityId);
    if (!adapter) throw new HttpError(501, `No portal connection for ${p.municipalityId} yet${p.portal ? ` — file at ${p.portal.url} and record the reference` : ''}`);
    if (p.status !== 'sealed') throw new HttpError(409, 'Seal before submitting');
    const { reference } = await adapter.submit({ projectId: p.projectId, documents: Object.fromEntries(Object.entries(p.required).map(([k, v]) => [k, v.sha256])), cycle: 1 });
    p.portalReference = reference;
    p.cycles = [{ n: 1, submittedAt: now(), portalReference: reference, via: 'portal', comments: [], outcome: null }];
    step(p, 'submitted', c.auth.accountId);
    save(c, p);
    return p;
  });

  // ---------- G14: per-municipality checklists (platform data, with source) ----------
  app.post('/admin/municipal-permit-checklists', 'admin', (c) => {
    requireFields(c.body, ['municipalityId', 'documents', 'source', 'sourceAsOf']);
    if (!Array.isArray(c.body.documents) || !c.body.documents.length) throw bad('documents must list the required documents');
    const docs = c.body.documents.map((d: any) => String(d).toLowerCase().replace(/[^a-z0-9_]/g, '_'));
    if (!docs.includes('structural_wind_design')) docs.push('structural_wind_design');
    run(c.db, 'INSERT OR REPLACE INTO municipal_permit_checklists (municipality_id, json, source, source_as_of, verified_at) VALUES (?,?,?,?,?)',
      c.body.municipalityId, JSON.stringify({ documents: docs, portal: c.body.portal ?? null }), c.body.source, c.body.sourceAsOf, c.body.verified ? now() : null);
    return { municipalityId: c.body.municipalityId, documents: docs, verified: !!c.body.verified };
  });
  app.get('/municipal-permit-checklists', 'any', (c) =>
    all(c.db, 'SELECT municipality_id, json, source, source_as_of, verified_at FROM municipal_permit_checklists ORDER BY municipality_id')
      .map((r) => ({ municipalityId: r.municipality_id, ...JSON.parse(r.json), source: r.source, sourceAsOf: r.source_as_of, verified: !!r.verified_at, portalConnected: portals.has(r.municipality_id) })));
// ---------- Permitting desk + hub admin (Dec 3 2026) ----------
  // The Smart Path working panel and the Permitting admin back page read the
  // same aggregate: every package the caller may see, each with checklist
  // progress + source, the seal gate, the chosen route, open city comments
  // and the 15/30/45 stall watch. Jurisdiction checklists ride along so the
  // admin sees checklist state (and its source) beside the queue.
  const checklistView = (db: any) => permitChecklists(db);

  // The signed-out half of the Smart Path working panel: the jurisdiction
  // checklist lookup. Every list carries its source and its verified state —
  // a list nobody has verified says so, and no portal connection is claimed
  // where none exists.
  app.get('/public/permit-checklists', 'public', (c) => ({ checklists: checklistView(c.db) }));

  app.get('/permitting/desk', 'any', (c) => ({
    packages: deskRows(c).map((r) => { const v = permitPackageView(c.db, r, JSON.parse(r.json)); return r.builder_name ? { ...v, builder: r.builder_name } : v; }),
    checklists: checklistView(c.db),
  }));

  // The hub admin: platform staff see every tenant's packages in one queue —
  // status, jurisdiction + checklist source, seal gating, stall flags.
  app.get('/admin/permitting/queue', 'admin', (c) => ({
    packages: all(c.db, 'SELECT pp.project_id, pp.tenant_id, pp.json, pp.updated_at, t.name AS builder_name, p.status AS project_status FROM permit_packages pp LEFT JOIN tenants t ON t.id = pp.tenant_id LEFT JOIN projects p ON p.id = pp.project_id ORDER BY pp.updated_at DESC LIMIT 500')
      .map((r) => ({ ...permitPackageView(c.db, r, JSON.parse(r.json)), builder: r.builder_name ?? null, projectStatus: r.project_status ?? null })),
    checklists: checklistView(c.db),
  }));

  // Talking to the customer through the hub: one message thread per project,
  // on the permit record. Staff (the builder's roles), the platform admin,
  // and the homeowner who owns the project's Home Record read and post.
  const threadAccess = (c: any, projectId: string): string => {
    if (c.auth.isAdmin) { need(one(c.db, 'SELECT 1 FROM projects WHERE id = ?', projectId), 'Project'); return 'admin'; }
    if (BUILDER_ROLES.includes(c.auth.role)) { loadProject(c.db, c.auth, projectId); return c.auth.role; }
    const homeId = homeForProject(c.db, projectId);
    const home = homeId ? one(c.db, 'SELECT owner_account_id FROM home_records WHERE id = ?', homeId) : null;
    if (home && home.owner_account_id === c.auth.accountId) return 'homeowner';
    throw forbidden();
  };
  const readPermitThread = (db: any, projectId: string) =>
    all(db, 'SELECT account_id AS accountId, role, text, at FROM permit_messages WHERE project_id = ? ORDER BY id', projectId);
  const postPermitMessage = (c: any, projectId: string, role: string) => {
    requireFields(c.body, ['text']);
    const text = String(c.body.text).slice(0, 4000);
    if (!text.trim()) throw bad('text is required');
    run(c.db, 'INSERT INTO permit_messages (project_id, tenant_id, account_id, role, text, at) VALUES (?,?,?,?,?,?)',
      projectId, c.auth.tenantId ?? '', c.auth.accountId, role, text, now());
    const homeId = homeForProject(c.db, projectId);
    if (homeId) appendHomeEvent(c.db, homeId, 'permit_message', { from: role }, c.auth.accountId, true);
    return { projectId, messages: readPermitThread(c.db, projectId) };
  };
  app.get('/projects/:id/permit-messages', 'any', (c) => { threadAccess(c, c.params[0]); return { projectId: c.params[0], messages: readPermitThread(c.db, c.params[0]) }; });
  app.post('/projects/:id/permit-messages', 'any', (c) => postPermitMessage(c, c.params[0], threadAccess(c, c.params[0])));
  app.get('/admin/permitting/projects/:id/messages', 'admin', (c) => ({ projectId: c.params[0], messages: readPermitThread(c.db, c.params[0]) }));
  app.post('/admin/permitting/projects/:id/messages', 'admin', (c) => { need(one(c.db, 'SELECT 1 FROM projects WHERE id = ?', c.params[0]), 'Project'); return postPermitMessage(c, c.params[0], 'admin'); });

  // ---------- Permitting agent (AGENT TOOLS — PERMITTING, Dec 4, 2026) ----------
  // The signed-in Permitting chat runs over the SAME desk this module
  // serves: permitDeskRead (the caller's packages through permitPackageView
  // + the jurisdiction checklists with their sources). A message for the
  // permit record is propose -> confirm only: the command stores a PENDING
  // proposal and posts NOTHING; only the confirm route posts it, through
  // postPermitMessage — the one thread path the desk itself uses; second
  // confirm 409.
  app.post('/permitting/agent/command', 'any', (c) => {
    const text = String(c.body?.text ?? c.body?.question ?? '').slice(0, 500);
    if (!text.trim()) throw bad('Say what you need from the Permitting desk');
    const read = permitDeskRead(c.db, c.auth);
    const msg = parsePermitMessage(text);
    if (msg) {
      if (!msg.message) return { reply: 'What should the message say? Give me the words after "post a message:" and I will propose it for your confirmation. Nothing has been posted.', needsConfirmation: false, desk: read };
      const pkg = resolvePermitPackage(read, c.body?.projectId ? String(c.body.projectId) : null, text);
      if (!pkg) return { reply: read.packages.length > 1 ? `Which package should this message land on? Your desk holds ${read.packages.length} packages — name the jurisdiction (or open the package) and I will propose it for that one. Nothing has been posted.` : 'There is no permit package on your record to post this on yet. Nothing has been posted.', needsConfirmation: false, desk: read };
      threadAccess(c, pkg.projectId);
      const id = newId('prop');
      run(c.db, 'INSERT INTO agent_proposals (id, tenant_id, account_id, project_id, json, status, created_at) VALUES (?,?,?,?,?,?,?)', id, c.auth.tenantId ?? '', c.auth.accountId, pkg.projectId, JSON.stringify({ kind: 'permit_thread_message', projectId: pkg.projectId, message: msg.message }), 'pending', now());
      return { reply: `Proposed only — nothing has been posted: a message on the ${pkg.municipalityId} permit record (${pkg.status.replace(/_/g, ' ')}) saying: "${msg.message}". Confirm and it posts to the permit thread through the same path the desk uses — the team and the homeowner on the record see it there.`, proposalId: id, needsConfirmation: true, sent: false, desk: read };
    }
    if (/\b(require|checklist|jurisdiction|city|municipal)/i.test(text)) {
      const named = findPermitChecklist(c.db, text);
      const base = permitDeskAnswer(read);
      return { reply: named ? `${permitJurisdictionAnswer(c.db, text)} ${base}` : `${base} ${permitJurisdictionAnswer(c.db, text)}`, needsConfirmation: false, desk: read };
    }
    return { reply: permitDeskAnswer(read), needsConfirmation: false, desk: read };
  });

  app.post('/permitting/agent/proposals/:id/confirm', 'any', (c) => {
    const row = need(one(c.db, 'SELECT * FROM agent_proposals WHERE id = ?', c.params[0]), 'Proposal');
    if ((row.tenant_id ?? '') !== (c.auth.tenantId ?? '') || row.account_id !== c.auth.accountId) throw new HttpError(404, 'Proposal not found');
    const d = JSON.parse(row.json);
    if (d.kind !== 'permit_thread_message') throw bad('That proposal is not a Permitting message');
    if (row.status !== 'pending') throw new HttpError(409, 'That proposal is already settled — no double post');
    const role = threadAccess(c, d.projectId);
    const posted = postPermitMessage({ ...c, body: { text: d.message } }, d.projectId, role);
    run(c.db, "UPDATE agent_proposals SET status = 'confirmed' WHERE id = ?", row.id);
    return { confirmed: true, projectId: d.projectId, messages: posted.messages, next: `Posted on the permit record — the message is on the thread now, and the home record carries it too.` };
  });
}
