// 22 — Lender draw verification + lender channel (roadmap Candidate 7).
// A builder links an APPROVED project to a lender's loan. Each draw is verified
// from the platform's own evidence — the frozen register, the live schedule with
// its delay reasons, and photo-proved QC items approved by a second person —
// instead of a third-party inspector visit. The lender sees only what the
// builder linked, and decides each draw; packages are sealed once issued.
//
// LEGAL GATE: the channel is OFF for every builder until the platform admin
// records a counsel review (RESPA / affiliated-business, state lending law,
// reliance liability). Nothing here makes the platform a condition of any loan.

import { all, one, run } from '../core/db.ts';
import { App, HttpError, RawResponse, bad, cents, forbidden, need, newId, now, requireFields, sha256 } from '../core/http.ts';
import { appendHomeEvent, homeForProject, loadProject, readBlob, tenantSettings } from '../core/repo.ts';
import { scheduleOf } from './11-schedule.ts';
import { isLockedProof } from './23-proof.ts';
import { drawGates } from './25-liens.ts';

// final: the last draw (retainage) — it does not move without the Certificate of Occupancy (G23).
interface DrawLine { name: string; taskKeys: string[]; amountCents: number | null; final?: boolean }
interface LoanData { loanNumber: string; borrowerAuthorizationRef: string; draws: DrawLine[] }

function loanFor(c: any, id: string) {
  const l = need(one(c.db, 'SELECT id, builder_tenant_id, lender_tenant_id, project_id, json, created_at FROM loans WHERE id = ?', id), 'Loan');
  const isBuilder = !c.auth.isAdmin && l.builder_tenant_id === c.auth.tenantId && ['builder_owner', 'builder_staff'].includes(c.auth.role);
  const isLender = !c.auth.isAdmin && l.lender_tenant_id === c.auth.tenantId && c.auth.role === 'lender';
  if (!c.auth.isAdmin && !isBuilder && !isLender) throw new HttpError(404, 'Loan not found');
  return { ...l, data: JSON.parse(l.json) as LoanData, isBuilder, isLender };
}

// Evidence for one draw, computed from the platform's own records. Nothing is entered by hand here.
export function drawEvidence(c: any, loan: any, drawNo: number) {
  const draw: DrawLine | undefined = loan.data.draws[drawNo - 1];
  if (!draw) throw bad(`Draw ${drawNo} does not exist on this loan`);
  const builderCtx = { db: c.db, auth: { ...c.auth, tenantId: loan.builder_tenant_id, isAdmin: true } };
  const project = loadProject(c.db, builderCtx.auth, loan.project_id);
  const sched = scheduleOf(builderCtx, loan.project_id);
  const tasks = draw.taskKeys.map((k) => {
    const t = sched?.tasks.find((x) => x.key === k);
    return t
      ? { key: k, name: t.name, plannedFinish: t.finish, actualFinish: t.actualFinish, percent: t.percent, delays: t.delayLog.map((d) => ({ workdays: d.days, reason: d.reason, at: d.at })) }
      : { key: k, name: k, plannedFinish: null, actualFinish: null, percent: 0, delays: [], note: 'Task not in the schedule' };
  });
  const items = all(c.db, 'SELECT id, status, json FROM qc_items WHERE project_id = ? AND tenant_id = ?', loan.project_id, loan.builder_tenant_id)
    .map((r) => ({ id: r.id, status: r.status, ...JSON.parse(r.json) }))
    .filter((i: any) => draw.taskKeys.includes(i.taskKey));
  // Only work proved by a photo LOCKED to this lot and permit counts (G3).
  const approved = items.filter((i: any) => i.status === 'approved' && isLockedProof(c.db, loan.project_id, i.photoSha256));
  const approvedUnlocked = items.filter((i: any) => i.status === 'approved' && !isLockedProof(c.db, loan.project_id, i.photoSha256));
  const permit = one(c.db, 'SELECT json FROM permit_packages WHERE project_id = ?', loan.project_id);
  return {
    loanNumber: loan.data.loanNumber, drawNo, drawName: draw.name, amountCents: draw.amountCents,
    approvedRegister: { sha256: project.approvalHash, totalCents: project.approvedRegister?.totalCents ?? null },
    tasks,
    evidence: {
      checklistItems: items.length,
      verifiedItems: approved.length,
      percentVerified: items.length ? Math.round((approved.length / items.length) * 100) : null,
      verified: approved.map((i: any) => ({ item: i.label, photoSha256: i.photoSha256, approvedAt: i.approvedAt })),
      flagged: items.filter((i: any) => i.status === 'flagged').map((i: any) => ({ item: i.label, reason: i.reasonCode })),
      approvedWithoutLockedProof: approvedUnlocked.map((i: any) => i.label),
      open: items.filter((i: any) => i.status === 'open' || i.status === 'checked').map((i: any) => i.label),
    },
    permit: permit ? (({ status, permitNumber }) => ({ status, permitNumber }))(JSON.parse(permit.json)) : { status: 'none' },
    // No passed inspection, no permit, an open lien or a missing waiver → no draw (G4, G5).
    gates: drawGates(c.db, loan.project_id, loan.builder_tenant_id, draw.taskKeys, !!draw.final),
    method: 'Verified from the platform record: approved price sheet, schedule, and checklist items approved by a second person with a photo locked by GPS and time to this lot and permit. Not an inspection report.',
  };
}

export function mount(app: App) {
  // The /api/v1/lend/* channel is module 39 (Smart Lend, from cph-platform-v6,
  // merged Dec 1 2026) — it replaced the module-22 channel port, which could
  // not coexist with it (same route prefix, different flag and schema). The
  // port is preserved in git history at de4fd4b. Module 39 ships gated off
  // behind SMARTLEND_CHANNEL_ENABLED.

  // Counsel gate — only the platform admin can open the channel for a builder, with a reference to the review.
  app.put('/admin/tenants/:id/lender-channel', 'admin', (c) => {
    requireFields(c.body, ['enabled']);
    if (c.body.enabled && !String(c.body.counselReviewRef ?? '').trim()) throw bad('counselReviewRef is required to open the lender channel');
    const t = need(one(c.db, "SELECT settings_json FROM tenants WHERE id = ? AND kind = 'builder'", c.params[0]), 'Builder tenant');
    const s = { ...JSON.parse(t.settings_json), lenderChannel: c.body.enabled ? { enabled: true, counselReviewRef: String(c.body.counselReviewRef), at: now() } : { enabled: false } };
    run(c.db, 'UPDATE tenants SET settings_json = ? WHERE id = ?', JSON.stringify(s), c.params[0]);
    return { tenantId: c.params[0], lenderChannel: s.lenderChannel };
  });

  app.get('/lenders', ['builder_owner', 'builder_staff'], (c) => all(c.db, "SELECT id, name FROM tenants WHERE kind = 'lender' ORDER BY name"));

  app.post('/projects/:id/loans', ['builder_owner'], (c) => {
    if (!tenantSettings(c.db, c.auth.tenantId).lenderChannel?.enabled) throw new HttpError(403, 'The lender channel is off until counsel review is recorded');
    requireFields(c.body, ['lenderTenantId', 'loanNumber', 'borrowerAuthorizationRef', 'draws']);
    const p = loadProject(c.db, c.auth, c.params[0]);
    if (p.status !== 'approved') throw new HttpError(409, 'Only an approved, frozen project can be linked to a loan');
    need(one(c.db, "SELECT 1 FROM tenants WHERE id = ? AND kind = 'lender'", c.body.lenderTenantId), 'Lender');
    if (!Array.isArray(c.body.draws) || !c.body.draws.length) throw bad('draws must list at least one draw');
    const draws: DrawLine[] = c.body.draws.map((d: any, i: number) => {
      if (!d?.name || !Array.isArray(d.taskKeys) || !d.taskKeys.length) throw bad(`Draw ${i + 1} needs a name and schedule taskKeys`);
      return { name: String(d.name), taskKeys: d.taskKeys.map(String), amountCents: d.amountCents == null ? null : cents(d.amountCents, `draws[${i}].amountCents`), final: d.final === true || i === c.body.draws.length - 1 };
    });
    const id = newId('loan');
    const data: LoanData = { loanNumber: String(c.body.loanNumber), borrowerAuthorizationRef: String(c.body.borrowerAuthorizationRef), draws };
    run(c.db, 'INSERT INTO loans (id, builder_tenant_id, lender_tenant_id, project_id, json, created_at) VALUES (?,?,?,?,?,?)', id, c.auth.tenantId, c.body.lenderTenantId, p.id, JSON.stringify(data), now());
    const home = homeForProject(c.db, p.id);
    if (home) appendHomeEvent(c.db, home, 'loan_linked', { loanId: id, lenderTenantId: c.body.lenderTenantId, draws: draws.length }, c.auth.accountId, true);
    return { id, ...data };
  });

  app.get('/loans', ['builder_owner', 'builder_staff', 'lender'], (c) =>
    all(c.db, 'SELECT id, builder_tenant_id, lender_tenant_id, project_id, json, created_at FROM loans WHERE builder_tenant_id = ? OR lender_tenant_id = ? ORDER BY created_at DESC', c.auth.tenantId, c.auth.tenantId)
      .map((l) => ({ id: l.id, projectId: l.project_id, createdAt: l.created_at, ...JSON.parse(l.json),
        packages: all(c.db, 'SELECT draw_no, sha256, issued_at, decision, decided_at FROM draw_packages WHERE loan_id = ? ORDER BY issued_at', l.id) })));

  // Live preview for either side; nothing is written.
  app.get('/loans/:id/draws/:n/evidence', ['builder_owner', 'builder_staff', 'lender'], (c) => drawEvidence(c, loanFor(c, c.params[0]), Number(c.params[1])));

  // The builder issues a draw package: sealed, fingerprinted, recorded in the Home Record.
  app.post('/loans/:id/draws/:n/issue', ['builder_owner', 'builder_staff'], (c) => {
    const loan = loanFor(c, c.params[0]);
    if (!loan.isBuilder) throw forbidden();
    const n = Number(c.params[1]);
    const pending = one(c.db, 'SELECT 1 FROM draw_packages WHERE loan_id = ? AND draw_no = ? AND decision IS NULL', loan.id, n);
    if (pending) throw new HttpError(409, 'A package for this draw is waiting for the lender');
    const ev = drawEvidence(c, loan, n);
    if (!ev.gates.ok) throw new HttpError(409, 'Draw blocked — no pass, no draw, no pay', ev.gates.flags.filter((f) => f.severity === 'block').map((f) => f.message));
    const body = JSON.stringify(ev);
    const hash = sha256(body);
    const id = newId('draw');
    run(c.db, 'INSERT INTO draw_packages (id, loan_id, draw_no, json, sha256, issued_at, issued_by) VALUES (?,?,?,?,?,?,?)', id, loan.id, n, body, hash, now(), c.auth.accountId);
    const home = homeForProject(c.db, loan.project_id);
    if (home) appendHomeEvent(c.db, home, 'draw_package_issued', { loanId: loan.id, drawNo: n, sha256: hash, percentVerified: ev.evidence.percentVerified }, c.auth.accountId, true);
    return { id, sha256: hash, package: ev };
  });

  // The lender decides. The decision is part of the sealed record.
  app.post('/loans/:id/draws/:n/decision', ['lender'], (c) => {
    requireFields(c.body, ['decision']);
    if (!['approved', 'returned'].includes(c.body.decision)) throw bad('decision must be approved or returned');
    const loan = loanFor(c, c.params[0]);
    if (!loan.isLender) throw forbidden();
    const pkg = need(one(c.db, 'SELECT id, sha256 FROM draw_packages WHERE loan_id = ? AND draw_no = ? AND decision IS NULL ORDER BY issued_at DESC LIMIT 1', loan.id, Number(c.params[1])), 'Package waiting for a decision');
    run(c.db, 'UPDATE draw_packages SET decision = ?, decision_note = ?, decided_at = ?, decided_by = ? WHERE id = ?', c.body.decision, String(c.body.note ?? '').slice(0, 2000), now(), c.auth.accountId, pkg.id);
    const home = homeForProject(c.db, loan.project_id);
    if (home) appendHomeEvent(c.db, home, 'draw_decision', { loanId: loan.id, drawNo: Number(c.params[1]), decision: c.body.decision, packageSha256: pkg.sha256 }, c.auth.accountId, true);
    return { packageId: pkg.id, decision: c.body.decision };
  });

  // Proof photos: a lender can open only the photos named in a package issued to them.
  app.get('/loans/:id/proofs/:sha', ['builder_owner', 'builder_staff', 'lender'], (c) => {
    const loan = loanFor(c, c.params[0]);
    const pk = all(c.db, 'SELECT json FROM draw_packages WHERE loan_id = ?', loan.id);
    const named = pk.some((p) => JSON.parse(p.json).evidence.verified.some((v: any) => v.photoSha256 === c.params[1]));
    if (!named) throw new HttpError(404, 'Not part of any issued package');
    const ct = one(c.db, 'SELECT content_type FROM storage_objects WHERE sha256 = ? AND tenant_id = ?', c.params[1], loan.builder_tenant_id)?.content_type ?? 'application/octet-stream';
    return new RawResponse(ct, readBlob(c.blobDir, c.params[1]));
  });
}
