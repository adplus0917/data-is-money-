// The Spine store — persistent lot records, the append-only ledger, and the
// append-only event log, on the platform's SQLite (node:sqlite, zero deps).
// The ledger and event tables refuse UPDATE/DELETE in the database itself
// (triggers in core/db.ts), so no app bug can rewrite history. The Anchor
// freeze lives here too: the first lot_anchor entry for a lot + cost code is
// final — later money for that line is 'revised', never a new anchor.

import { all, one, run } from '../core/db.ts';
import { HttpError, newId, now } from '../core/http.ts';
import type { AssignmentReceiptState, ChainEvent, LedgerEntry, LotId, LotRecord, ReferenceSet, StallStatus, SubAssignment, SubEvidence, VerifiedPct } from './types.ts';
import { assertReceiptChannel } from './gates.ts';
import { distanceMeters } from '../core/exif.ts';

type DB = any;

const strip = (lot: LotRecord) => {
  const { tenantId: _t, projectId: _p, accountId: _a, ...rest } = lot as any;
  return rest;
};
const hydrate = (r: any): LotRecord => ({ ...JSON.parse(r.json), id: r.id, tenantId: r.tenant_id, projectId: r.project_id, accountId: r.account_id });

export function createLot(db: DB, o: { tenantId: string; projectId?: string | null; accountId?: string | null }): LotRecord {
  const lot: LotRecord = {
    id: newId('lot') as LotId, tenantId: o.tenantId, projectId: o.projectId ?? null, accountId: o.accountId ?? null,
    createdAt: now(), intake: null, verified: {}, stage: 'intake', flags: [],
  };
  run(db, 'INSERT INTO spine_lots (id, tenant_id, project_id, account_id, json, created_at, updated_at) VALUES (?,?,?,?,?,?,?)',
    lot.id, lot.tenantId, lot.projectId, lot.accountId, JSON.stringify(strip(lot)), lot.createdAt, lot.createdAt);
  return lot;
}

export function getLot(db: DB, id: string): LotRecord | null {
  const r = one(db, 'SELECT * FROM spine_lots WHERE id = ?', id);
  return r ? hydrate(r) : null;
}
export function lotByProject(db: DB, projectId: string): LotRecord | null {
  const r = one(db, 'SELECT * FROM spine_lots WHERE project_id = ? ORDER BY created_at LIMIT 1', projectId);
  return r ? hydrate(r) : null;
}
export function lotByAssignment(db: DB, assignmentId: string): LotRecord | null {
  return all(db, 'SELECT * FROM spine_lots ORDER BY created_at').map(hydrate)
    .find((l) => (l.assignments ?? []).some((a) => a.id === assignmentId)) ?? null;
}
export function lotsByTenant(db: DB, tenantId: string): LotRecord[] {
  return all(db, 'SELECT * FROM spine_lots WHERE tenant_id = ? ORDER BY created_at', tenantId).map(hydrate);
}
export function lotsByVendor(db: DB, vendorTenantId: string): LotRecord[] {
  return all(db, 'SELECT * FROM spine_lots ORDER BY created_at').map(hydrate)
    .filter((l) => (l.assignments ?? []).some((a) => a.vendorTenantId === vendorTenantId));
}
export function lotByAccount(db: DB, accountId: string): LotRecord | null {
  const r = one(db, 'SELECT * FROM spine_lots WHERE account_id = ? ORDER BY created_at LIMIT 1', accountId);
  return r ? hydrate(r) : null;
}

export function saveLot(db: DB, lot: LotRecord): LotRecord {
  run(db, 'UPDATE spine_lots SET project_id = ?, account_id = ?, json = ?, updated_at = ? WHERE id = ?',
    lot.projectId, lot.accountId, JSON.stringify(strip(lot)), now(), lot.id);
  return lot;
}

export function ensureLotForProject(db: DB, tenantId: string, projectId: string): LotRecord {
  return lotByProject(db, projectId) ?? createLot(db, { tenantId, projectId });
}

// ---------- Event log (append-only) ----------
export function appendEvent(db: DB, e: ChainEvent, actor: string) {
  run(db, 'INSERT INTO spine_events (lot_id, type, json, actor, at) VALUES (?,?,?,?,?)', e.lotId, e.type, JSON.stringify(e), actor, now());
}
export function eventsFor(db: DB, lotId: string): Array<ChainEvent & { actor: string; at: string }> {
  return all(db, 'SELECT type, json, actor, at FROM spine_events WHERE lot_id = ? ORDER BY id', lotId)
    .map((r) => ({ ...JSON.parse(r.json), actor: r.actor, at: r.at }));
}

// ---------- Ledger (append-only; Anchor freezes) ----------
export function postLedger(db: DB, tenantId: string, e: Omit<LedgerEntry, 'id' | 'postedAt' | 'immutable'> & { immutable?: boolean }): LedgerEntry {
  if (!e.sourceDocument || !String(e.sourceDocument).trim()) {
    throw new HttpError(400, 'spine_ledger: every dollar needs a source document');
  }
  if (!Number.isSafeInteger(e.amountCents)) throw new HttpError(400, 'spine_ledger: amountCents must be whole cents');
  if (e.generation === 'lot_anchor') {
    const prior = one(db, "SELECT 1 FROM spine_ledger WHERE lot_id = ? AND cost_major = ? AND cost_minor = ? AND generation = 'lot_anchor'", e.lotId, e.costCode.major, e.costCode.minor);
    if (prior) throw new HttpError(409, 'spine_ledger: the Lot Anchor is frozen — post later money for this line as generation=revised');
  }
  const entry: LedgerEntry = {
    ...e, id: newId('sled'), postedAt: now(),
    immutable: e.immutable ?? (e.generation === 'lot_anchor' || e.generation === 'selling'),
  };
  run(db, 'INSERT INTO spine_ledger (id, lot_id, tenant_id, cost_major, cost_minor, generation, bucket, amount_cents, source_document, immutable, json, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
    entry.id, entry.lotId, tenantId, entry.costCode.major, entry.costCode.minor, entry.generation, entry.bucket,
    entry.amountCents, entry.sourceDocument, entry.immutable ? 1 : 0, JSON.stringify(entry), entry.postedAt);
  return entry;
}
export function ledgerFor(db: DB, lotId: string): LedgerEntry[] {
  return all(db, 'SELECT json FROM spine_ledger WHERE lot_id = ? ORDER BY created_at, id', lotId).map((r) => JSON.parse(r.json));
}

// ---------- Anchor freeze (Miguel's ruling, Dec 1 9:43 PM) ----------
// The Lot Anchor Budget freezes when the loan (land + construction) is
// APPROVED **and** the lot purchase is CONFIRMED — the two events, in either
// order. The loan typically covers 85–90% LTC; the balance is owner/builder
// cash already in. Permit issuance freezes NO money, and neither does
// construction start. Module 39's approval records loan_approved; the lot
// purchase confirmation is recorded through module 42. When both exist, the
// freeze stamps anchorFrozenAt and logs anchor_frozen — after that, anchor
// lines never move (postLedger refuses a second anchor regardless).
// The freeze also stamps the anchor's amount of record (anchorAmountCents):
// the approved loan amount from the decision (ruling 5, Dec 1 ~11:38 PM).
// First approval wins, like the timestamps — the anchor never restates.
function maybeFreezeAnchor(db: DB, lot: LotRecord, actor: string): LotRecord {
  const f = lot.anchorFreeze;
  if (f?.loanApprovedAt && f?.lotPurchasedAt && !lot.anchorFrozenAt) {
    lot.anchorFrozenAt = now();
    // The anchor's amount of record is the approved loan amount (ruling 5):
    // stamped once, at the freeze, from the decision that approved the loan.
    lot.anchorAmountCents = f.approvedLoanCents ?? null;
    saveLot(db, lot);
    appendEvent(db, { type: 'anchor_frozen', lotId: lot.id, frozenAt: lot.anchorFrozenAt, approvedLoanCents: lot.anchorAmountCents }, actor);
  }
  return lot;
}
export function recordLoanApproved(db: DB, lot: LotRecord, applicationId: string, actor: string, approvedLoanCents: number): LotRecord {
  // Ruling 5 (Miguel, Dec 1 ~11:38 PM): the approved amount is recorded AT
  // the decision and is the only amount — closing must match it exactly.
  // An approval without the amount is not an approval.
  if (!Number.isSafeInteger(approvedLoanCents) || approvedLoanCents <= 0) throw new HttpError(400, 'spine: a loan approval must record the approved amount (approvedLoanCents, whole cents)');
  lot.anchorFreeze = { loanApprovedAt: lot.anchorFreeze?.loanApprovedAt ?? now(), lotPurchasedAt: lot.anchorFreeze?.lotPurchasedAt ?? null, approvedLoanCents: lot.anchorFreeze?.approvedLoanCents ?? approvedLoanCents };
  saveLot(db, lot);
  appendEvent(db, { type: 'loan_approved', lotId: lot.id, applicationId, approvedLoanCents }, actor);
  return maybeFreezeAnchor(db, lot, actor);
}
export function recordLotPurchased(db: DB, lot: LotRecord, sourceDocument: string, actor: string): LotRecord {
  if (!sourceDocument || !String(sourceDocument).trim()) throw new HttpError(400, 'spine: a lot purchase confirmation needs its source document (deed / closing reference)');
  lot.anchorFreeze = { loanApprovedAt: lot.anchorFreeze?.loanApprovedAt ?? null, lotPurchasedAt: lot.anchorFreeze?.lotPurchasedAt ?? now(), approvedLoanCents: lot.anchorFreeze?.approvedLoanCents ?? null };
  saveLot(db, lot);
  appendEvent(db, { type: 'lot_purchased', lotId: lot.id, sourceDocument }, actor);
  return maybeFreezeAnchor(db, lot, actor);
}

// ---------- Settled pre-permit (SOV draw check, ruling 3) ----------
// Costs the owner/builder already paid upfront before the permit (e.g.,
// architecture) are recorded here with their source document. A draw line
// matching one can never be drawn again — checkDrawLines (chains.ts) rejects.
export function addSettledPrePermit(db: DB, lot: LotRecord, e: { lineKey: string; amountCents: number; sourceDocument: string }): LotRecord {
  if (!e.sourceDocument || !String(e.sourceDocument).trim()) throw new HttpError(400, 'spine: a settled pre-permit cost needs its source document');
  if (!Number.isSafeInteger(e.amountCents) || e.amountCents < 0) throw new HttpError(400, 'spine: amountCents must be whole cents');
  lot.settledPrePermit = [...(lot.settledPrePermit ?? []), { lineKey: String(e.lineKey), amountCents: e.amountCents, sourceDocument: String(e.sourceDocument), settledAt: now() }];
  return saveLot(db, lot);
}

// ---------- Stall watch (ruling 4: 15 / 20 / 30) ----------
// Days with NO verified activity on the job: counted from the last spine
// verified/evidence event, else from Day 0 (permit issuance), else from the
// lot record's creation. 15 = issue, 20 = escalated, 30 = problem.
export const stallStateFor = (days: number): StallStatus['state'] => days >= 30 ? 'problem' : days >= 20 ? 'escalated' : days >= 15 ? 'issue' : 'ok';
export function evaluateStall(db: DB, lot: LotRecord, atIso: string = now()): StallStatus {
  const last = one(db, "SELECT at FROM spine_events WHERE lot_id = ? AND type IN ('verified','evidence_uploaded') ORDER BY id DESC LIMIT 1", lot.id);
  const since = last?.at ?? (lot.dayZero ? `${lot.dayZero}T00:00:00.000Z` : lot.createdAt);
  const days = Math.max(0, Math.floor((Date.parse(atIso) - Date.parse(since)) / 86_400_000));
  const stall: StallStatus = { daysSinceVerified: days, state: stallStateFor(days), evaluatedAt: atIso };
  lot.stall = stall;
  return stall;
}

// ---------- Reference set (locked at permit issuance, never after) ----------
export function lockReferenceSet(db: DB, lot: LotRecord, ref: ReferenceSet): LotRecord {
  if (lot.referenceSet) throw new HttpError(409, 'spine: the reference set is already locked for this lot — it never changes after permit issuance');
  lot.referenceSet = ref;
  return saveLot(db, lot);
}

// ---------- Sub assignments — the other side of the fence ----------
// Design of record (other-side-design.md §1.2/§2.1/§2.2): the builder assigns
// a stage to a vendor tenant ON the lot record; the assignment is the sub's
// only window into the lot. Receipt actions are portal-only (ruling 3) and
// must name the human acting. A stage counts as staffed only on 'accepted'.
export function createAssignment(db: DB, lot: LotRecord, o: { taskKey: string; vendorTenantId: string; vendorAccountId?: string | null }, actor: string): SubAssignment {
  if (!o.taskKey?.trim()) throw new HttpError(400, 'spine: an assignment needs its stage (taskKey)');
  if (!o.vendorTenantId?.trim()) throw new HttpError(400, 'spine: an assignment needs the vendor (vendorTenantId)');
  const vendor = one(db, "SELECT 1 FROM tenants WHERE id = ? AND kind IN ('sub','vendor','supplier')", o.vendorTenantId);
  if (!vendor) throw new HttpError(400, 'spine: no vendor record for that tenant — a vendor with no record cannot be assigned (29-vendors first)');
  const dup = (lot.assignments ?? []).find((a) => a.taskKey === o.taskKey && a.vendorTenantId === o.vendorTenantId && !['declined', 'revoked'].includes(a.receiptState));
  if (dup) throw new HttpError(409, 'spine: that vendor already holds a live assignment for this stage on this lot');
  const a: SubAssignment = {
    id: newId('asg'), lotId: lot.id, taskKey: String(o.taskKey), vendorTenantId: String(o.vendorTenantId),
    vendorAccountId: o.vendorAccountId ?? null, assignedBy: actor, assignedAt: now(), receiptState: 'sent',
    receiptBy: null, receiptAt: null, declineReason: null,
  };
  lot.assignments = [...(lot.assignments ?? []), a];
  saveLot(db, lot);
  appendEvent(db, { type: 'assignment_created', lotId: lot.id, assignmentId: a.id, taskKey: a.taskKey, vendorTenantId: a.vendorTenantId }, actor);
  return a;
}

const RECEIPT_ACTIONS: Record<string, AssignmentReceiptState> = { acknowledge: 'received', accept: 'accepted', decline: 'declined', counter: 'counter_proposed' };
export function respondAssignment(db: DB, lot: LotRecord, assignmentId: string, o: { action: string; channel?: string; reason?: string }, actor: string, actorName: string): SubAssignment {
  try { assertReceiptChannel(o.channel ?? 'portal'); } // ruling 3: portal only
  catch (e: any) { throw new HttpError(400, e.message); } // GateError → HTTP surface, gate name preserved
  const next = RECEIPT_ACTIONS[o.action];
  if (!next) throw new HttpError(400, `spine: receipt action must be one of ${Object.keys(RECEIPT_ACTIONS).join(', ')}`);
  if (!actorName?.trim()) throw new HttpError(400, 'spine: a receipt must name the human confirming it');
  const a = (lot.assignments ?? []).find((x) => x.id === assignmentId);
  if (!a) throw new HttpError(404, 'spine: assignment not found on this lot');
  if (a.receiptState === 'revoked') throw new HttpError(409, 'spine: this assignment was revoked — it can no longer be acted on');
  if (['accepted', 'declined'].includes(a.receiptState)) throw new HttpError(409, `spine: this assignment is already ${a.receiptState} — the receipt state is final`);
  if ((next === 'declined' || next === 'counter_proposed') && !o.reason?.trim()) throw new HttpError(400, 'spine: a decline / counter-proposal needs the stated reason — it returns to the builder queue');
  a.receiptState = next; a.receiptBy = actorName; a.receiptAt = now();
  if (o.reason?.trim()) a.declineReason = String(o.reason);
  saveLot(db, lot);
  appendEvent(db, { type: 'assignment_receipt', lotId: lot.id, assignmentId: a.id, state: next, by: actorName }, actor);
  return a;
}

export function revokeAssignment(db: DB, lot: LotRecord, assignmentId: string, actor: string): SubAssignment {
  const a = (lot.assignments ?? []).find((x) => x.id === assignmentId);
  if (!a) throw new HttpError(404, 'spine: assignment not found on this lot');
  if (a.receiptState === 'revoked') throw new HttpError(409, 'spine: this assignment is already revoked');
  a.receiptState = 'revoked'; a.receiptAt = now();
  saveLot(db, lot);
  appendEvent(db, { type: 'assignment_receipt', lotId: lot.id, assignmentId: a.id, state: 'revoked', by: actor }, actor);
  return a;
}

// The sub's own-slice projection (§4 permissions matrix): their assignments
// only — stage, state, the lot's address/pin identity and their stage's
// verified %. Never the CAP, the Anchor, the ledger, or other trades.
export function subJobView(lot: LotRecord, vendorTenantId: string) {
  return (lot.assignments ?? []).filter((a) => a.vendorTenantId === vendorTenantId).map((a) => ({
    assignmentId: a.id, lotId: lot.id, projectId: lot.projectId, taskKey: a.taskKey,
    receiptState: a.receiptState, assignedAt: a.assignedAt, receiptBy: a.receiptBy ?? null, receiptAt: a.receiptAt ?? null,
    declineReason: a.declineReason ?? null, staffed: a.receiptState === 'accepted',
    verifiedPct: lot.verified?.[a.taskKey]?.pct ?? null,
    stallState: lot.stall?.state ?? 'ok',
    evidence: (lot.evidence ?? []).filter((e) => e.assignmentId === a.id).map((e) => ({
      evidenceId: e.id, kind: e.kind, ref: e.ref, pinStatus: e.pinStatus, outcome: e.outcome,
      distanceM: e.distanceM, submittedBy: e.submittedBy, submittedAt: e.submittedAt,
      qcBy: e.qcBy ?? null, qcNote: e.qcNote ?? null,
    })),
  }));
}

// ---------- Lot pin + sub evidence (design §2.4) ----------
// The GPS pinpoint rule: every upload must carry GPS pinned to the lot.
// No matching pin = not evidence — the upload is still stored on the record,
// flagged no_pin / mismatch, and it can never feed verification. A sub can
// submit evidence; a sub can NEVER write a verified % (writeVerified below
// is the only writer, acting for 23-proof).
export const EVIDENCE_PIN_RADIUS_M = 100; // same platform default as 23-proof's photo lock
const EVIDENCE_KINDS = ['photo', '360_capture', 'walkthrough_video'] as const;

const validGps = (g: any): g is { lat: number; lon: number } =>
  !!g && Number.isFinite(g.lat) && Number.isFinite(g.lon) && g.lat >= -90 && g.lat <= 90 && g.lon >= -180 && g.lon <= 180;

export function setLotPin(db: DB, lot: LotRecord, pin: { lat: number; lon: number }, actor: string): LotRecord {
  if (!validGps(pin)) throw new HttpError(400, 'spine: a lot pin needs a valid lat/lon');
  lot.pin = { lat: pin.lat, lon: pin.lon };
  saveLot(db, lot);
  appendEvent(db, { type: 'lot_pin_set', lotId: lot.id, lat: pin.lat, lon: pin.lon }, actor);
  return lot;
}

export function submitSubEvidence(db: DB, lot: LotRecord, assignmentId: string, o: { kind?: string; ref?: string; gps?: { lat: number; lon: number } | null }, actor: string, actorName: string): SubEvidence {
  if (!actorName?.trim()) throw new HttpError(400, 'spine: an evidence submission must name the human submitting it');
  if (!o.ref?.trim()) throw new HttpError(400, 'spine: an evidence submission needs its content ref (the uploaded file reference)');
  const kind = (o.kind ?? 'photo') as SubEvidence['kind'];
  if (!(EVIDENCE_KINDS as readonly string[]).includes(kind)) throw new HttpError(400, `spine: evidence kind must be one of ${EVIDENCE_KINDS.join(', ')}`);
  const a = (lot.assignments ?? []).find((x) => x.id === assignmentId);
  if (!a) throw new HttpError(404, 'spine: assignment not found on this lot');
  if (a.receiptState !== 'accepted') throw new HttpError(409, `spine: evidence can be submitted only on an accepted assignment — this assignment is ${a.receiptState}. Accept it in the portal first.`);
  const gps = validGps(o.gps) ? { lat: o.gps!.lat, lon: o.gps!.lon } : null;
  let pinStatus: SubEvidence['pinStatus']; let outcome: SubEvidence['outcome']; let distanceM: number | null = null;
  if (!gps) { pinStatus = 'no_pin'; outcome = 'no_pin'; }
  else if (!lot.pin) { pinStatus = 'no_pin'; outcome = 'no_pin'; }
  else {
    distanceM = Math.round(distanceMeters(gps, lot.pin));
    if (distanceM > EVIDENCE_PIN_RADIUS_M) { pinStatus = 'mismatch'; outcome = 'mismatch_flagged'; }
    else { pinStatus = 'pinned'; outcome = 'received'; }
  }
  const ev: SubEvidence = {
    id: newId('evd'), lotId: lot.id, assignmentId: a.id, taskKey: a.taskKey, vendorTenantId: a.vendorTenantId,
    kind, ref: String(o.ref), gps, pinStatus, outcome, distanceM, submittedBy: actorName, submittedAt: now(),
  };
  lot.evidence = [...(lot.evidence ?? []), ev];
  saveLot(db, lot);
  appendEvent(db, { type: 'sub_evidence_submitted', lotId: lot.id, assignmentId: a.id, evidenceId: ev.id, pinStatus, outcome }, actor);
  return ev;
}

export function lotByEvidence(db: DB, evidenceId: string): LotRecord | null {
  return all(db, 'SELECT * FROM spine_lots ORDER BY created_at').map(hydrate)
    .find((l) => (l.evidence ?? []).some((e) => e.id === evidenceId)) ?? null;
}

// ---------- The verification bridge: sub evidence → 13 QC → 23 verifies ----------
// Design §2.4: after upload, 13-helmet runs QC and 23-proof matches the
// submission against the reference set (locked by 09 at permit issuance).
// Only PINNED evidence can enter QC. QC is a second-person act (module 13's
// rule: the submitter never approves their own work). The QC outcome is
// matched / mismatch_flagged — a mismatch surfaces BEFORE walls close.
// QC alone still writes NO verified %: only verifyFromSubEvidence
// (chains.ts, acting as 23) writes it, via writeVerified below.
export function beginSubEvidenceQc(db: DB, lot: LotRecord, evidenceId: string, actor: string, reviewerName: string): SubEvidence {
  if (!reviewerName?.trim()) throw new HttpError(400, 'spine: QC must name the human running it');
  const ev = (lot.evidence ?? []).find((e) => e.id === evidenceId);
  if (!ev) throw new HttpError(404, 'spine: evidence not found on this lot');
  if (ev.pinStatus !== 'pinned') throw new HttpError(409, `spine: only pinned evidence can enter QC — this submission is ${ev.pinStatus} and can never count as proof`);
  if (ev.outcome !== 'received') throw new HttpError(409, `spine: this submission is already ${ev.outcome} — QC starts from received`);
  ev.outcome = 'in_qc'; ev.qcBy = reviewerName; ev.qcAt = now();
  saveLot(db, lot);
  appendEvent(db, { type: 'sub_evidence_qc', lotId: lot.id, evidenceId: ev.id, taskKey: ev.taskKey, outcome: 'in_qc', by: reviewerName }, actor);
  return ev;
}

export function reviewSubEvidence(db: DB, lot: LotRecord, evidenceId: string, o: { verdict?: string; note?: string }, actor: string, reviewerName: string): SubEvidence {
  if (!reviewerName?.trim()) throw new HttpError(400, 'spine: the QC / reference-set match must name the human deciding it');
  if (o.verdict !== 'matched' && o.verdict !== 'mismatch') throw new HttpError(400, "spine: verdict must be 'matched' or 'mismatch'");
  const ev = (lot.evidence ?? []).find((e) => e.id === evidenceId);
  if (!ev) throw new HttpError(404, 'spine: evidence not found on this lot');
  if (ev.pinStatus !== 'pinned') throw new HttpError(409, `spine: only pinned evidence can be matched — this submission is ${ev.pinStatus}`);
  if (ev.outcome !== 'in_qc') throw new HttpError(409, `spine: this submission must be in QC before it can be matched — it is ${ev.outcome}. Start QC first.`);
  if (reviewerName.trim() === ev.submittedBy.trim()) throw new HttpError(403, 'spine: a second person runs QC — the submitter cannot match their own evidence (module 13 rule)');
  ev.outcome = o.verdict === 'matched' ? 'matched' : 'mismatch_flagged';
  ev.qcBy = reviewerName; ev.qcAt = now(); ev.qcNote = o.note ? String(o.note).slice(0, 300) : null;
  saveLot(db, lot);
  appendEvent(db, { type: 'sub_evidence_qc', lotId: lot.id, evidenceId: ev.id, taskKey: ev.taskKey, outcome: ev.outcome, by: reviewerName }, actor);
  return ev;
}

// The homeowner headline projection (design §3.1/§3.3): verified % is the
// ONLY headline number. Per-stage verified %, the flags riding it, nothing
// else — no claimed % headline, no ledger, no margin, no other lots.
export function homeownerHeadlineView(lot: LotRecord) {
  const stages = Object.values(lot.verified ?? {}).map((v) => ({ stage: v.stage, pct: v.pct, flags: [...v.flags], updatedAt: v.updatedAt }));
  const headlinePct = stages.length ? Math.round(stages.reduce((s, x) => s + x.pct, 0) / stages.length) : null;
  return { lotId: lot.id, projectId: lot.projectId, headlinePct, stages, stallState: lot.stall?.state ?? 'ok' };
}

// ---------- Verified % (single writer) ----------
// ONLY the spine verify service (chains.ts, acting as 23-proof) may write a
// VerifiedPct. Nothing else in the platform writes verified progress — the
// schedule, the draw cap and the billing cap all READ this one number.
export function writeVerified(db: DB, lot: LotRecord, v: VerifiedPct): LotRecord {
  lot.verified = { ...lot.verified, [v.stage]: v };
  return saveLot(db, lot);
}
