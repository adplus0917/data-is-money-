// The event chains as real services (Clean Flow, Miguel Dec 1 2026).
// INTAKE→LOT and BUILD→VERIFY→MOVE→PAY, wired to the existing modules:
//   40-home-intake (the cap) · 01-land (the envelope, via the intake's stored
//   report) · 23-proof (GPS-locked evidence) · 13-helmet (QC items) ·
//   24-inspections (the gate) · 25-liens (the watch) · 11-schedule (auto-move)
//   · 39-lend (verified % on the loan record) · 27-accounting (billing cap).
// The verify loop runs as ONE transaction: evidence → verified % → schedule
// move → draw cap → billing cap, or nothing moves at all.

import { all, one, run, tx } from '../core/db.ts';
import { HttpError, newId, now } from '../core/http.ts';
import { loadProject, saveProject } from '../core/repo.ts';
import { capCents, clearIntakeLand, evaluateMatch, isSpec, rangeById, type HomeIntake } from '../modules/40-home-intake.ts';
import { setTaskVerifiedProgress, scheduleOf } from '../modules/11-schedule.ts';
import { inspectionGate } from '../modules/24-inspections.ts';
import { watch } from '../modules/25-liens.ts';
import { appendEvent, createLot, ensureLotForProject, evaluateStall, getLot, lockReferenceSet, lotByAccount, saveLot, writeVerified } from './store.ts';
import { requireUserCostPerSqFt } from './gates.ts';
import type { Cap, DrawLineVerdict, Envelope, LotRecord, ReferenceSet, VerifiedFlag, VerifiedPct } from './types.ts';

type Ctx = any;

// ---------------- INTAKE → LOT ----------------
// The cap set at the Welcome Hub door is written into the lot record; Smart
// Land's build-flow answer is consumed with the cap applied. The PUBLIC /land
// check stays public (Miguel's front door) — this chain is the signed-in
// build flow, and it refuses to run without a cap.
export function intakeToLot(c: Ctx) {
  const row = one(c.db, 'SELECT json FROM home_intakes WHERE account_id = ?', c.auth.accountId);
  if (!row) throw new HttpError(400, 'Start the Welcome Hub intake first — the lot record is born at the door');
  const i = JSON.parse(row.json) as HomeIntake;
  const lot = lotByAccount(c.db, c.auth.accountId) ?? createLot(c.db, { tenantId: c.auth.tenantId, accountId: c.auth.accountId });
  const waiting = (i.timeline === '60d' || i.timeline === '90d') && i.startChoice === 'wait';
  const spec = isSpec(i);
  lot.intake = {
    side: i.ownsLand === false ? 2 : 1,
    budgetRange: i.budgetRangeId,
    fundingType: spec ? 'spec' : i.payment === 'loan' ? 'loan' : 'personal',
    timing: (i.timeline ? Number(i.timeline.slice(0, 2)) : 30) as 30 | 60 | 90,
    waiting,
    constructionBudgetCents: i.side2?.constructionBudgetCents ?? null,
    landBudgetCents: i.side2?.landBudgetCents ?? null,
    zipOrAddress: i.side2?.zip ?? i.landQuery ?? null,
    costPerSqFtCents: i.side2?.costPerSqFtCents ?? null,
  };
  if (waiting) {
    lot.stage = 'intake';
    saveLot(c.db, lot);
    return { lot, waiting: true, cap: null, envelope: lot.envelope ?? null, note: 'WAIT — the intake is saved and nothing runs until they choose Start now.' };
  }
  // The cap gate is a BUYER-project gate. A spec house has no buyer and no
  // cap — it converts with cap null and is never stopped here (Defect #40).
  const capAmt = capCents(i);
  if (capAmt === null && !spec) {
    saveLot(c.db, lot);
    const options = evaluateMatch(i).options.join('|');
    throw new HttpError(409, i.payment === 'loan'
      ? `stop_gate:no_lender — no pre-approval letter on file, so there is no cap and nothing downstream runs. The intake waits; the platform does not route them to a lender. Ways forward: ${options}.`
      : `stop_gate:no_proof — no proven money on file, so there is no cap and nothing downstream runs. Ways forward: ${options}.`);
  }
  const cap: Cap | null = capAmt === null ? null : {
    amountCents: capAmt,
    source: i.payment === 'loan' ? 'pre_approval_letter' : 'proof_of_funds',
    setAt: now(),
    documentRef: (i.payment === 'loan' ? i.preApprovals[0]?.sha256 : undefined) ?? i.proofs[0]?.sha256 ?? '',
  };
  const capChanged = cap !== null && (lot.cap?.amountCents !== cap.amountCents || lot.cap?.documentRef !== cap.documentRef);
  if (cap) lot.cap = cap;
  // The envelope from the intake's own Smart Land run (Side 1 stores the
  // report on the intake). Fields are read defensively: the report is a
  // presentation object, and what it does not carry stays null — never guessed.
  const r: any = i.landReport;
  if (r && r.found !== false) {
    const physicalMax = r.maxBuildableSqFt ?? r.envelope?.maxSqFt ?? null;
    let cappedMaxSqFt: number | null = null;
    if (lot.intake.costPerSqFtCents && cap) {
      const per = requireUserCostPerSqFt(lot.intake.costPerSqFtCents);
      const byMoney = Math.floor(cap.amountCents / per);
      cappedMaxSqFt = physicalMax === null ? byMoney : Math.min(physicalMax, byMoney);
    }
    const env: Envelope = {
      jurisdiction: r.municipalityId ?? r.jurisdiction ?? null,
      zoningCode: r.zoningCode ?? null,
      citation: r.citation ?? null,
      maxSqFt: physicalMax,
      cappedMaxSqFt,
      lotAreaSqFt: r.lotAreaSqFt ?? null,
      floodZone: r.floodZone ?? null,
    };
    const envChanged = JSON.stringify(lot.envelope ?? null) !== JSON.stringify(env);
    lot.envelope = env;
    lot.stage = 'land';
    saveLot(c.db, lot);
    if (cap && capChanged) appendEvent(c.db, { type: 'cap_set', lotId: lot.id, cap }, c.auth.accountId);
    if (envChanged) appendEvent(c.db, { type: 'land_checked', lotId: lot.id, envelope: env }, c.auth.accountId);
  } else {
    saveLot(c.db, lot);
    if (cap && capChanged) appendEvent(c.db, { type: 'cap_set', lotId: lot.id, cap }, c.auth.accountId);
  }
  // Record → portal sync (Defect #43, Andrea Zola, Dec 20 2026 — "I
  // ACCEPTED MY BROTHERS HOUSE AND IT DOESNT SHOW THE PROJECT IN THE
  // PROJECT PORTAL"): accepting a lot used to create ONLY this spine lot
  // record, and the Project Portal lists register projects — so the
  // accepted lot never appeared there. Now the conversion also opens the
  // draft project on the same record: the lot links to it, the account
  // is a member of it, and /me/projects + the portal read it at once —
  // no sign-in detour, no second copy of the project.
  let projectId: string | null = lot.projectId ?? null;
  if (!projectId && (i.landReport?.found || i.side2?.pickedParcelId)) {
    projectId = syncIntakeProject(c, i, lot.tenantId);
    if (projectId) {
      const linked = { ...lot, projectId };
      saveLot(c.db, linked);
      appendEvent(c.db, { type: 'lot_adopted', lotId: lot.id, projectId }, c.auth.accountId);
      return { lot: linked, waiting: false, cap: linked.cap, envelope: linked.envelope ?? null, projectId, spec };
    }
  }
  return { lot, waiting: false, cap: lot.cap, envelope: lot.envelope ?? null, projectId, spec };
}

// Opens the register project an accepted intake lot belongs to (Defect
// #43 sync). Marked fromIntakeSync so the lot-removal path can tell a
// project THIS conversion opened (safe to unwind while still a draft)
// from a project a person opened themselves (never touched).
function syncIntakeProject(c: Ctx, i: HomeIntake, tenantId: string): string | null {
  const r: any = i.landReport ?? {};
  const acct = one(c.db, 'SELECT name, email FROM accounts WHERE id = ?', c.auth.accountId);
  const range = i.budgetRangeId ? rangeById(i.budgetRangeId) : null;
  const budgetCents = capCents(i) ?? i.desiredBuildCents
    ?? i.side2?.combinedBudgetCents ?? ((i.side2?.landBudgetCents ?? 0) + (i.side2?.constructionBudgetCents ?? 0) || null)
    ?? range?.loCents ?? 0;
  // The parcel link: Side 2's pick IS a parcels-table id; Side 1's county
  // folio maps to the imported parcel id when that parcel was imported.
  let parcelId: string | null = i.side2?.pickedParcelId ?? null;
  if (!parcelId && r.parcel?.folio && r.state && r.county) {
    const guess = `${String(r.state).toLowerCase()}-${r.county}-${r.parcel.folio}`.replace(/[^a-z0-9-]/gi, '');
    if (one(c.db, 'SELECT 1 FROM parcels WHERE id = ?', guess)) parcelId = guess;
  }
  const picked = i.side2?.pickedParcelId ? i.side2.results?.find((x) => x.parcelId === i.side2.pickedParcelId) : null;
  const address = r.parcel?.address ?? picked?.address ?? i.landQuery ?? null;
  const project: any = {
    id: newId('prj'), builderId: tenantId,
    name: address ?? (isSpec(i) ? 'Spec house' : 'New project'),
    fromIntakeSync: true,
    intake: {
      intent: i.ownsLand ? 'build_on_my_land' : 'new_construction', ownsLand: !!i.ownsLand,
      timeline: i.timeline ?? '', financing: isSpec(i) ? 'not_sure' : i.payment === 'cash' ? 'cash' : 'not_sure',
      homeFor: '', builtBefore: false, projectKind: i.projectKind,
      budgetCents, area: i.side2?.zip ?? r.county ?? '',
      contact: { name: acct?.name ?? '', email: acct?.email ?? '', phone: '' },
    },
    parcelId, planId: null, elevation: null, structuralSystem: 'wood_panel', selections: {},
    status: 'draft', approvedRegister: null, approvedAt: null, approvalHash: null,
  };
  saveProject(c.db, project);
  const role = c.auth.role === 'homeowner' ? 'homeowner' : 'builder';
  run(c.db, `INSERT INTO project_members (project_id, account_id, role, invited_by, since) VALUES (?,?,?,?,?)
    ON CONFLICT(project_id, account_id) DO UPDATE SET role = excluded.role, removed_at = NULL`,
    project.id, c.auth.accountId, role, c.auth.accountId, now());
  return project.id;
}

// Take a wrongly accepted lot OFF the record (Defect #42): the envelope
// unwinds, the intake's land side clears, and the draft project the
// intake sync opened (still a draft, still marked) is removed with it —
// a project a person opened themselves, or one that has been approved,
// is never deleted here; it is only unlinked.
export function removeIntakeLot(c: Ctx) {
  const lot = lotByAccount(c.db, c.auth.accountId);
  let removedProjectId: string | null = null;
  let unlinkedProjectId: string | null = null;
  if (lot) {
    if (lot.projectId) {
      const prow = one(c.db, 'SELECT json, status FROM projects WHERE id = ?', lot.projectId);
      const pj = prow ? JSON.parse(prow.json) : null;
      if (pj?.fromIntakeSync && prow.status === 'draft') {
        run(c.db, 'DELETE FROM project_members WHERE project_id = ?', lot.projectId);
        run(c.db, 'DELETE FROM projects WHERE id = ?', lot.projectId);
        removedProjectId = lot.projectId;
      } else {
        unlinkedProjectId = lot.projectId;
      }
    }
    const unlinked = { ...lot, projectId: null, envelope: undefined, stage: 'intake' as const };
    saveLot(c.db, unlinked);
    appendEvent(c.db, { type: 'lot_removed', lotId: lot.id, projectId: removedProjectId ?? unlinkedProjectId }, c.auth.accountId);
  }
  clearIntakeLand(c.db, c.auth.accountId);
  return { removed: true, lotId: lot?.id ?? null, removedProjectId, unlinkedProjectId };
}

// ---------------- Reference set lock (permit issuance) ----------------
// Called by module 09 the moment a permit is recorded ISSUED — and available
// as a backfill for projects permitted before the spine existed. Locking is
// once-ever: a second lock returns the existing set, it never rewrites it.
export function lockReferenceSetForProject(db: any, tenantId: string, projectId: string, actor: string) {
  const lot = ensureLotForProject(db, tenantId, projectId);
  if (lot.referenceSet) return { lot, alreadyLocked: true };
  const model = one(db, "SELECT version FROM design_models WHERE project_id = ? AND status = 'CURRENT' ORDER BY version DESC LIMIT 1", projectId);
  const render = one(db, 'SELECT id FROM render_jobs WHERE project_id = ? ORDER BY created_at DESC LIMIT 1', projectId);
  const ref: ReferenceSet = {
    permitPackageRef: `permit-package:${projectId}`,
    plansRef: model ? `design-model:v${model.version}` : 'plans:on-file',
    renderingsRef: render ? `render-job:${render.id}` : 'renderings:on-file',
    lockedAt: now(),
  };
  const dayZero = now().slice(0, 10);
  tx(db, () => {
    lockReferenceSet(db, lot, ref);
    lot.dayZero = dayZero;
    lot.stage = 'permit';
    saveLot(db, lot);
    appendEvent(db, { type: 'permit_issued', lotId: lot.id, permittedSqFt: lot.permittedSqFt ?? null, dayZero, referenceSet: ref }, actor);
  });
  return { lot, alreadyLocked: false };
}

// ---------------- SOV DRAW CHECK (ruling 3) ----------------
// Every draw line is checked against the Schedule of Values record on the
// lot: (1) a line whose cost was already settled pre-permit (paid upfront,
// e.g. architecture) is REJECTED — it can never be drawn again; (2) in the
// permit phase (permit not yet issued), the only payable design/engineering
// lines are structural and civil/drainage engineering.
export function checkDrawLines(db: any, lot: LotRecord, lines: Array<{ lineId: string; lineKey?: string | null; description?: string | null; amountCents: number }>): DrawLineVerdict[] {
  void db;
  const permitPhase = !lot.referenceSet;
  const settledKeys = (lot.settledPrePermit ?? []).map((s) => s.lineKey.toLowerCase()).filter((k) => k.length >= 3);
  const matches = (keys: string[], target: string) => keys.some((k) => k === target || k.includes(target) || target.includes(k));
  return lines.map((l) => {
    const keys = [l.lineKey, l.description, l.lineId].filter(Boolean).map((s) => String(s).toLowerCase());
    if (settledKeys.some((sk) => matches(keys, sk))) return { lineId: l.lineId, allowed: false, reason: 'already_settled_pre_permit' as const };
    if (permitPhase) {
      const text = keys.join(' ');
      const isDesignOrEngineering = /architect|engineer|engineering|design/.test(text);
      if (isDesignOrEngineering && !/structural|civil|drainage/.test(text)) {
        return { lineId: l.lineId, allowed: false, reason: 'permit_phase_not_payable' as const };
      }
    }
    return { lineId: l.lineId, allowed: true, reason: 'ok' as const };
  });
}

// ---------------- BUILD → VERIFY → MOVE → PAY ----------------
// One transaction. Evidence must be GPS-locked proof on THIS task (module 23
// locks a photo to the lot pin and the permit — no pin, no evidence, and this
// service refuses to run without it). Verified % comes from the QC checklist
// (module 13): approved items over total items for the task. Flags from QC,
// the inspection gate (24) and the watch (25) block the move and zero the pay.
export function verifyMovePay(c: Ctx, projectId: string, body: { taskKey: string; requestedDrawCents?: number; claimedBillingPct?: number; drawLines?: Array<{ lineId: string; lineKey?: string | null; description?: string | null; amountCents: number }> }) {
  const p = loadProject(c.db, c.auth, projectId);
  if (p.status !== 'approved') throw new HttpError(409, 'Verification runs on signed (approved) projects');
  const taskKey = String(body?.taskKey ?? '');
  if (!taskKey) throw new HttpError(400, 'taskKey is required — verified progress is per schedule task');
  const lot = ensureLotForProject(c.db, c.auth.tenantId, projectId);
  // Nothing verifies before the permit issues: verification runs against the
  // reference set locked at issuance (schema contract §4). Projects permitted
  // before the spine existed backfill via the lock route in module 42.
  if (!lot.referenceSet) throw new HttpError(409, 'reference_set_not_locked — the reference set locks at permit issuance; nothing verifies against an unlocked set');

  const proofs = all(c.db, 'SELECT sha256, status, json FROM proofs WHERE project_id = ? AND tenant_id = ?', projectId, c.auth.tenantId)
    .map((r) => ({ sha256: r.sha256, status: r.status, ...JSON.parse(r.json) }))
    .filter((x: any) => x.status === 'locked' && x.taskKey === taskKey);
  if (!proofs.length) {
    throw new HttpError(409, 'no_locked_evidence — a GPS-locked proof on this task is required before anything can be verified, moved or paid. Photos without the lot pin are not evidence.');
  }

  const items = all(c.db, 'SELECT status, json FROM qc_items WHERE project_id = ? AND tenant_id = ?', projectId, c.auth.tenantId)
    .map((r) => ({ status: r.status, ...JSON.parse(r.json) }))
    .filter((x: any) => x.taskKey === taskKey);
  const total = items.length;
  const approved = items.filter((x: any) => x.status === 'approved').length;
  const pct = total > 0 ? Math.round((approved / total) * 100) : 0;

  const flags: VerifiedFlag[] = [];
  if (items.some((x: any) => x.status === 'flagged')) flags.push('mismatch');
  // The inspection gate applies when the job HAS a municipal checklist
  // (module 24's own rule: a required inspection for this task that has not
  // passed blocks). No checklist loaded yet is a setup state, not a failed
  // inspection — it is reported in the result notes, not as a flag.
  const hasChecklist = one(c.db, 'SELECT 1 FROM project_inspections WHERE project_id = ? LIMIT 1', projectId);
  if (hasChecklist) {
    const gate = inspectionGate(c.db, projectId, [taskKey]);
    if (gate.blocking.length) flags.push('inspection_blocked');
  }
  for (const f of watch(c.db, projectId, c.auth.tenantId, [taskKey])) {
    if (f.severity !== 'block') continue;
    if (f.area === 'lien') flags.push('lien');
    else if (f.area === 'permit') flags.push('permit_blocked');
    else if (f.area === 'waiver') flags.push('waiver_blocked');
    else if (f.area === 'inspection' && hasChecklist) flags.push('inspection_blocked');
  }
  const sched = scheduleOf(c, projectId);
  const task = sched?.tasks.find((t) => t.key === taskKey);
  const today = now().slice(0, 10);
  // Stall watch (ruling 4): days with no verified activity BEFORE this run —
  // 15 = issue, 30 = escalated, 45 = problem. An incomplete task on a stalled
  // job carries the tier flags; this run's own evidence restarts the clock.
  const preStall = evaluateStall(c.db, lot);
  if (preStall.state !== 'ok' && pct < 100) {
    flags.push('stalled');
    if (preStall.state === 'escalated') flags.push('stalled_escalated');
    if (preStall.state === 'problem') flags.push('stalled_problem');
  }
  const uniqFlags = [...new Set(flags)];

  // SOV draw check (ruling 3): per-line verdicts before any cap math.
  const drawVerdicts: DrawLineVerdict[] | null = body.drawLines?.length ? checkDrawLines(c.db, lot, body.drawLines) : null;

  const vp: VerifiedPct = {
    stage: taskKey, pct, evidenceRefs: proofs.map((x: any) => x.sha256), flags: uniqFlags, updatedAt: now(),
  };

  let move: { moved: boolean; finishedNow: boolean; finish: string | null; reason: string } = { moved: false, finishedNow: false, finish: task?.finish ?? null, reason: '' };
  let drawCap: { requestedCents: number; allowedCents: number } | null = null;
  let billingCap: { claimedPct: number; allowedPct: number; unbillable: boolean } | null = null;

  tx(c.db, () => {
    if (preStall.state !== 'ok') appendEvent(c.db, { type: 'stall_flagged', lotId: lot.id, daysSinceVerified: preStall.daysSinceVerified, state: preStall.state }, c.auth.accountId);
    if (drawVerdicts) for (const v of drawVerdicts) {
      if (!v.allowed) appendEvent(c.db, { type: 'draw_line_rejected', lotId: lot.id, lineId: v.lineId, reason: v.reason }, c.auth.accountId);
    }
    for (const pr of proofs) {
      appendEvent(c.db, { type: 'evidence_uploaded', lotId: lot.id, stage: taskKey, gpsPin: pr.stamp?.lat != null ? `${pr.stamp.lat},${pr.stamp.lon}` : 'locked', ref: pr.sha256 }, c.auth.accountId);
    }
    writeVerified(c.db, lot, vp);
    appendEvent(c.db, { type: 'verified', lotId: lot.id, stage: taskKey, pct, flags: uniqFlags }, c.auth.accountId);
    if (lot.stage !== 'warranty' && lot.stage !== 'record') lot.stage = 'verify';
    saveLot(c.db, lot);

    if (uniqFlags.length) {
      move = { moved: false, finishedNow: false, finish: task?.finish ?? null, reason: `flags:${uniqFlags.join(',')}` };
    } else if (sched) {
      const r = setTaskVerifiedProgress(c, projectId, taskKey, pct, today);
      move = { moved: r.finishedNow, finishedNow: r.finishedNow, finish: r.schedule.finish, reason: r.finishedNow ? `verified:${pct}%` : `progress:${pct}%` };
      if (r.finishedNow) appendEvent(c.db, { type: 'schedule_moved', lotId: lot.id, from: taskKey, to: 'next' }, c.auth.accountId);
    } else {
      move = { moved: false, finishedNow: false, finish: null, reason: 'no_schedule' };
    }

    const linesTotal = body.drawLines?.length ? body.drawLines.reduce((s, l) => s + Math.max(0, Math.floor(Number(l.amountCents) || 0)), 0) : null;
    const allowedLineCents = drawVerdicts && body.drawLines ? body.drawLines.reduce((s, l, i) => s + (drawVerdicts[i].allowed ? Math.max(0, Math.floor(Number(l.amountCents) || 0)) : 0), 0) : null;
    if ((body.requestedDrawCents !== undefined && body.requestedDrawCents !== null) || linesTotal !== null) {
      const requested = Math.max(0, Math.floor(Number(body.requestedDrawCents ?? linesTotal)));
      const base = allowedLineCents !== null ? Math.min(requested, allowedLineCents) : requested;
      const allowed = uniqFlags.length ? 0 : Math.floor((base * pct) / 100);
      drawCap = { requestedCents: requested, allowedCents: allowed };
      appendEvent(c.db, { type: 'draw_capped', lotId: lot.id, requestedCents: requested, allowedCents: allowed }, c.auth.accountId);
      // The same verified number lands on the loan record (module 39 reads
      // verifiedPct per budget line; lines name their schedule task).
      const loan = one(c.db, 'SELECT id, json FROM lend_loans WHERE project_id = ? ORDER BY created_at DESC LIMIT 1', projectId);
      if (loan) {
        const d = JSON.parse(loan.json);
        let touched = false;
        for (const [lineId, info] of Object.entries<any>(d.lineInfo ?? {})) {
          if (info?.taskKey === taskKey && d.verifiedPct) { d.verifiedPct[lineId] = Math.max(d.verifiedPct[lineId] ?? 0, pct); touched = true; }
        }
        if (touched) run(c.db, 'UPDATE lend_loans SET json = ? WHERE id = ?', JSON.stringify(d), loan.id);
      }
    }

    if (body.claimedBillingPct !== undefined && body.claimedBillingPct !== null) {
      const claimed = Math.max(0, Math.min(100, Number(body.claimedBillingPct)));
      const allowedPct = uniqFlags.length ? 0 : Math.min(claimed, pct);
      billingCap = { claimedPct: claimed, allowedPct, unbillable: claimed > allowedPct };
      appendEvent(c.db, { type: 'billing_capped', lotId: lot.id, claimedPct: claimed, allowedPct }, c.auth.accountId);
    }
  });

  // This run IS verified activity — the stall clock restarts from it.
  evaluateStall(c.db, lot);
  saveLot(c.db, lot);

  return {
    lotId: lot.id, taskKey, verified: vp,
    stallBeforeRun: preStall,
    drawLines: drawVerdicts,
    qc: { total, approved },
    notes: [
      ...(total === 0 ? ['no_qc_checklist_for_task — verified % is 0 until the checklist for this task exists and items are approved'] : []),
      ...(hasChecklist ? [] : ['no_inspection_checklist — no municipal inspection list is loaded on this project yet']),
    ],
    move, drawCap, billingCap,
  };
}

// ---------------- THE VERIFICATION BRIDGE (other side, §2.4: 31→13→23) ----------------
// Pinned sub evidence (piece 2) enters the SAME verify loop: 13 QC +
// reference-set match (store.ts begin/reviewSubEvidence) → this service,
// acting as 23, writes the verified % — the ONLY writer (writeVerified).
// Verified % for the task = matched pinned submissions / all pinned
// submissions for that task. Unreviewed pinned evidence (received / in_qc)
// blocks the run: nothing verifies on half-checked proof. A mismatch_flagged
// submission rides the verified record as the 'mismatch' flag, which — like
// every flag in verifyMovePay — blocks the schedule move. The schedule
// auto-moves from the verified % only when a schedule with that task exists
// on the project; otherwise the % still lands on the lot record (the number
// the sub's My Jobs and the homeowner headline both read).
export function verifyFromSubEvidence(c: Ctx, lotId: string, body: { taskKey: string }) {
  const taskKey = String(body?.taskKey ?? '');
  if (!taskKey) throw new HttpError(400, 'taskKey is required — verified progress is per schedule task');
  const lot = getLot(c.db, lotId);
  if (!lot || (!c.auth.isAdmin && lot.tenantId !== c.auth.tenantId)) throw new HttpError(404, 'Lot record not found');
  if (!lot.referenceSet) throw new HttpError(409, 'reference_set_not_locked — the reference set locks at permit issuance; sub evidence matches against that set and nothing verifies against an unlocked set');
  const pinned = (lot.evidence ?? []).filter((e) => e.taskKey === taskKey && e.pinStatus === 'pinned');
  if (!pinned.length) throw new HttpError(409, 'no_pinned_sub_evidence — no GPS-pinned sub submission on this task. Uploads without the lot pin are not evidence and can never verify.');
  const pending = pinned.filter((e) => e.outcome === 'received' || e.outcome === 'in_qc');
  if (pending.length) throw new HttpError(409, `qc_pending — ${pending.length} pinned submission(s) on this task have not completed QC / the reference-set match yet`);
  const matched = pinned.filter((e) => e.outcome === 'matched');
  const mismatched = pinned.filter((e) => e.outcome === 'mismatch_flagged');
  const pct = Math.round((matched.length / pinned.length) * 100);
  const flags: VerifiedFlag[] = mismatched.length ? ['mismatch'] : [];
  const vp: VerifiedPct = { stage: taskKey, pct, evidenceRefs: matched.map((e) => e.ref), flags, updatedAt: now() };
  let move: { moved: boolean; finishedNow: boolean; finish: string | null; reason: string } = { moved: false, finishedNow: false, finish: null, reason: 'no_schedule' };
  tx(c.db, () => {
    writeVerified(c.db, lot, vp);
    appendEvent(c.db, { type: 'verified', lotId: lot.id, stage: taskKey, pct, flags }, c.auth.accountId);
    if (lot.stage !== 'warranty' && lot.stage !== 'record') lot.stage = 'verify';
    saveLot(c.db, lot);
    if (flags.length) {
      move = { moved: false, finishedNow: false, finish: null, reason: `flags:${flags.join(',')}` };
    } else if (lot.projectId) {
      const sched = scheduleOf(c, lot.projectId);
      const task = sched?.tasks.find((t) => t.key === taskKey);
      if (sched && task) {
        const r = setTaskVerifiedProgress(c, lot.projectId, taskKey, pct, now().slice(0, 10));
        move = { moved: r.finishedNow, finishedNow: r.finishedNow, finish: r.schedule.finish, reason: r.finishedNow ? `verified:${pct}%` : `progress:${pct}%` };
        if (r.finishedNow) appendEvent(c.db, { type: 'schedule_moved', lotId: lot.id, from: taskKey, to: 'next' }, c.auth.accountId);
      }
    }
  });
  evaluateStall(c.db, lot);
  saveLot(c.db, lot);
  return { lotId: lot.id, taskKey, verified: vp, bridge: { pinned: pinned.length, matched: matched.length, mismatched: mismatched.length }, move };
}
