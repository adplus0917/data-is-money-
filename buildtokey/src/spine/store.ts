// The Spine store — persistent lot records, the append-only ledger, and the
// append-only event log, on the platform's SQLite (node:sqlite, zero deps).
// The ledger and event tables refuse UPDATE/DELETE in the database itself
// (triggers in core/db.ts), so no app bug can rewrite history. The Anchor
// freeze lives here too: the first lot_anchor entry for a lot + cost code is
// final — later money for that line is 'revised', never a new anchor.

import { all, one, run } from '../core/db.ts';
import { HttpError, newId, now } from '../core/http.ts';
import type { AssignmentReceiptState, BuilderProgressClaim, ChainEvent, CompletionEstimate, DrawSliceState, LedgerEntry, LotId, LotRecord, ReferenceSet, StallStatus, SubAssignment, SubBillingClaim, SubContract, SubDrawSlice, SubEvidence, SubPayment, SubVpo, SubWaiver, VerifiedPct, VpoState } from './types.ts';
import { assertReceiptChannel, gateLenderChannel } from './gates.ts';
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
  const existing = lotByProject(db, projectId);
  if (existing) return existing;
  return adoptIntakeLot(db, tenantId, projectId) ?? createLot(db, { tenantId, projectId });
}

// Back-end wiring (Miguel, Dec 2 2026): one homeowner entry carries through
// every plug. When a project is opened for the customer whose Welcome Hub
// intake already borned a lot record, the project ADOPTS that record —
// matched on the project's contact email against the lot-owning account's
// email — instead of starting a second lot record with a second ledger. The
// lot keeps its accountId (the homeowner's windows bind by account), its cap,
// its envelope and its whole event history; the adoption itself is written
// to the event log. A front-door household lot (born in the homeowner's own
// household tenant) is adopted across the tenant line: the record moves
// under the builder's tenant so the build stages can work it, and the
// homeowner keeps their window through their account. No match, no adoption
// — the project simply gets its own lot, exactly as before.
function adoptIntakeLot(db: DB, tenantId: string, projectId: string): LotRecord | null {
  const prow = one(db, 'SELECT json FROM projects WHERE id = ?', projectId);
  if (!prow) return null;
  let email = '';
  try { email = String(JSON.parse(prow.json)?.intake?.contact?.email ?? '').toLowerCase().trim(); } catch { return null; }
  if (!email) return null;
  const acct = one(db, 'SELECT id, tenant_id FROM accounts WHERE lower(email) = ?', email);
  if (!acct) return null;
  const lot = lotByAccount(db, acct.id);
  if (!lot || lot.projectId) return null;
  if (lot.tenantId !== tenantId) {
    // Cross-tenant adoption is only for a front-door household: the lot's
    // tenant must be a household tenant and the matched account must be the
    // account that owns the lot in that tenant.
    const t = one(db, 'SELECT kind FROM tenants WHERE id = ?', lot.tenantId);
    if (!t || t.kind !== 'household' || acct.tenant_id !== lot.tenantId) return null;
    run(db, 'UPDATE spine_lots SET tenant_id = ? WHERE id = ?', tenantId, lot.id);
  }
  const adopted: LotRecord = { ...lot, tenantId, projectId };
  saveLot(db, adopted);
  appendEvent(db, { type: 'lot_adopted', lotId: adopted.id, projectId }, 'spine');
  return adopted;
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

// ---------- Stall watch (ruling 4: 15 / 30 / 45 — Miguel's standardized ladder, Dec 2 2026) ----------
// Days with NO verified activity on the job: counted from the last spine
// verified/evidence event, else from Day 0 (permit issuance), else from the
// lot record's creation. 15 = issue, 30 = escalated, 45 = problem (looks abandoned).
export const stallStateFor = (days: number): StallStatus['state'] => days >= 45 ? 'problem' : days >= 30 ? 'escalated' : days >= 15 ? 'issue' : 'ok';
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
    waivers: (lot.waivers ?? []).filter((w) => w.assignmentId === a.id).map((w) => ({
      waiverId: w.id, paymentLabel: w.paymentLabel, paymentCents: w.paymentCents, period: w.period,
      drawLabel: w.drawLabel, kind: w.kind, status: w.status, requestedAt: w.requestedAt,
      waiverRef: w.waiverRef ?? null, filedBy: w.filedBy ?? null, filedAt: w.filedAt ?? null,
      // The consequence, in plain words, BEFORE it bites (§2.5): an unfiled
      // waiver blocks the draw it gates — the sub always sees that state.
      blockedMessage: w.status === 'requested'
        ? `${w.drawLabel ?? 'The next draw'} can't be released until your waiver for ${w.paymentLabel} is on file.`
        : null,
    })),
    payment: paymentViewFor(lot, a),
  }));
}

// ---------- Payment view against verified % (design §2.6/§2.7) ----------
// The sub's money, per assignment, projected from the ONE lot record: their
// PO total (contract + VPOs THEY accepted), their stage's verified % (the
// only % that pays), billed %, the billable cap, paid to date, their draw
// slice, and blocked-and-why — always named, never silent. The view carries
// NONE of: the job-wide verified %, other stages, the draw total, the loan
// balance, the CAP, the Anchor, or the builder's margin (§4).
const DRAW_SLICE_STATES: readonly DrawSliceState[] = ['submitted', 'evidence_check', 'inspection', 'lender_review', 'approved', 'funded'];

export function contractTotalFor(lot: LotRecord, assignmentId: string): { contract: SubContract | null; vpoAcceptedCents: number; totalCents: number | null } {
  const contract = (lot.contracts ?? []).find((x) => x.assignmentId === assignmentId) ?? null;
  if (!contract) return { contract: null, vpoAcceptedCents: 0, totalCents: null };
  const vpoAcceptedCents = (lot.vpos ?? []).filter((v) => v.assignmentId === assignmentId && v.state === 'accepted').reduce((s, v) => s + v.amountCents, 0);
  return { contract, vpoAcceptedCents, totalCents: contract.amountCents + vpoAcceptedCents };
}

// The billable cap, mirroring chains.ts verifyMovePay: min(claimed,
// verified), and ZERO while any verified flag rides the stage.
export function billablePctFor(lot: LotRecord, taskKey: string, claimedPct: number): number {
  const v = lot.verified?.[taskKey];
  if (!v) return 0;
  if ((v.flags ?? []).length) return 0;
  return Math.min(claimedPct, v.pct);
}

export function paymentViewFor(lot: LotRecord, a: SubAssignment) {
  const { contract, vpoAcceptedCents, totalCents } = contractTotalFor(lot, a.id);
  const verified = lot.verified?.[a.taskKey] ?? null;
  const verifiedPct = verified?.pct ?? null;
  const claims = (lot.billingClaims ?? []).filter((x) => x.assignmentId === a.id);
  const latest = claims[claims.length - 1] ?? null;
  const billedPct = latest?.claimedPct ?? null;
  const billablePct = latest ? latest.billablePct : (verifiedPct ?? 0);
  const billableCapCents = totalCents === null ? null : Math.floor((totalCents * billablePct) / 100);
  const payments = (lot.subPayments ?? []).filter((x) => x.assignmentId === a.id);
  const paidToDateCents = payments.reduce((s, p) => s + p.amountCents, 0);
  const slice = (lot.drawSlices ?? []).find((x) => x.assignmentId === a.id) ?? null;
  const channel = gateLenderChannel();
  // Gate 1 honesty (§2.7): with the lender channel OFF, a lender_review
  // state displays as builder_review — never pretend a lender saw it.
  const inDraw = slice ? {
    drawLabel: slice.drawLabel, amountCents: slice.amountCents, state: slice.state,
    displayState: channel === 'channel_disabled' && slice.state === 'lender_review' ? 'builder_review' : slice.state,
    lenderChannel: channel, updatedAt: slice.updatedAt,
  } : null;
  const blocked: Array<{ reason: string; message: string }> = [];
  for (const w of pendingWaivers(lot, a.vendorTenantId).filter((x) => x.assignmentId === a.id)) {
    blocked.push({ reason: 'waiver_missing', message: `${w.drawLabel ?? 'The next draw'} can't be released until your waiver for ${w.paymentLabel} is on file.` });
  }
  for (const f of verified?.flags ?? []) blocked.push({ reason: `verified_flag:${f}`, message: `This stage carries the ${f} flag — schedule moves and pay are held until it clears.` });
  if (lot.stall && lot.stall.state !== 'ok') blocked.push({ reason: `stall:${lot.stall.state}`, message: `No verified activity on this job in ${lot.stall.daysSinceVerified} days — flagged ${lot.stall.state}. Verified progress resumes the clock.` });
  return {
    poNumber: contract?.poNumber ?? null, scope: contract?.scope ?? null, costCodeName: contract?.costCodeName ?? null,
    contractCents: contract?.amountCents ?? null, vpoAcceptedCents, contractTotalCents: totalCents,
    vpos: (lot.vpos ?? []).filter((v) => v.assignmentId === a.id).map((v) => ({ vpoId: v.id, label: v.label, amountCents: v.amountCents, state: v.state, receiptBy: v.receiptBy ?? null })),
    verifiedPct, billedPct, billablePct,
    unbillablePct: billedPct === null ? null : Math.max(0, billedPct - billablePct),
    billableCapCents, paidToDateCents,
    payments: payments.map((p) => ({ paymentId: p.id, amountCents: p.amountCents, sourceDocument: p.sourceDocument, drawLabel: p.drawLabel, recordedAt: p.recordedAt })),
    inDraw, blocked,
  };
}

const acceptedAssignment = (lot: LotRecord, assignmentId: string): SubAssignment => {
  const a = (lot.assignments ?? []).find((x) => x.id === assignmentId);
  if (!a) throw new HttpError(404, 'spine: assignment not found on this lot');
  if (a.receiptState !== 'accepted') throw new HttpError(409, `spine: payment records ride an accepted assignment only — this assignment is ${a.receiptState}`);
  return a;
};

export function setSubContract(db: DB, lot: LotRecord, assignmentId: string, o: { poNumber?: string; scope?: string; costCodeName?: string | null; amountCents?: number }, actor: string): SubContract {
  const a = acceptedAssignment(lot, assignmentId);
  if (!o.poNumber?.trim()) throw new HttpError(400, 'spine: the sub contract needs its PO number (poNumber)');
  if (!o.scope?.trim()) throw new HttpError(400, 'spine: the sub contract needs its scope description');
  if (!Number.isSafeInteger(o.amountCents) || (o.amountCents as number) <= 0) throw new HttpError(400, 'spine: the sub contract needs its amount (amountCents, whole cents)');
  if ((lot.contracts ?? []).some((x) => x.assignmentId === a.id)) throw new HttpError(409, 'spine: this assignment already has its PO — changes ride VPOs the sub accepts, never a silent rewrite');
  const ct: SubContract = {
    id: newId('po'), lotId: lot.id, assignmentId: a.id, taskKey: a.taskKey, vendorTenantId: a.vendorTenantId,
    poNumber: String(o.poNumber), scope: String(o.scope), costCodeName: o.costCodeName ? String(o.costCodeName) : null,
    amountCents: o.amountCents as number, setBy: actor, setAt: now(),
  };
  lot.contracts = [...(lot.contracts ?? []), ct];
  saveLot(db, lot);
  appendEvent(db, { type: 'sub_contract_set', lotId: lot.id, assignmentId: a.id, poNumber: ct.poNumber, amountCents: ct.amountCents }, actor);
  return ct;
}

export function issueSubVpo(db: DB, lot: LotRecord, assignmentId: string, o: { label?: string; amountCents?: number }, actor: string): SubVpo {
  const a = acceptedAssignment(lot, assignmentId);
  if (!contractTotalFor(lot, a.id).contract) throw new HttpError(409, 'spine: a VPO rides an existing PO — set the sub contract first');
  if (!o.label?.trim()) throw new HttpError(400, 'spine: a VPO needs its label');
  if (!Number.isSafeInteger(o.amountCents) || (o.amountCents as number) === 0) throw new HttpError(400, 'spine: a VPO needs a non-zero amount (amountCents, whole cents; negative removes money)');
  const v: SubVpo = {
    id: newId('vpo'), lotId: lot.id, assignmentId: a.id, taskKey: a.taskKey, vendorTenantId: a.vendorTenantId,
    label: String(o.label), amountCents: o.amountCents as number, state: 'pending', issuedBy: actor, issuedAt: now(), receiptBy: null, receiptAt: null,
  };
  lot.vpos = [...(lot.vpos ?? []), v];
  saveLot(db, lot);
  appendEvent(db, { type: 'sub_vpo_issued', lotId: lot.id, vpoId: v.id, assignmentId: a.id, label: v.label, amountCents: v.amountCents }, actor);
  return v;
}

export function respondSubVpo(db: DB, lot: LotRecord, vpoId: string, o: { action?: string; channel?: string }, actor: string, actorName: string): SubVpo {
  try { assertReceiptChannel(o.channel ?? 'portal'); }
  catch (e: any) { throw new HttpError(400, e.message); }
  if (!actorName?.trim()) throw new HttpError(400, 'spine: a VPO receipt must name the human confirming it');
  if (o.action !== 'accept' && o.action !== 'decline') throw new HttpError(400, "spine: a VPO receipt action must be 'accept' or 'decline'");
  const v = (lot.vpos ?? []).find((x) => x.id === vpoId);
  if (!v) throw new HttpError(404, 'spine: VPO not found on this lot');
  if (v.state !== 'pending') throw new HttpError(409, `spine: this VPO is already ${v.state} — the receipt state is final`);
  v.state = (o.action === 'accept' ? 'accepted' : 'declined') as VpoState;
  v.receiptBy = actorName; v.receiptAt = now();
  saveLot(db, lot);
  appendEvent(db, { type: 'sub_vpo_receipt', lotId: lot.id, vpoId: v.id, assignmentId: v.assignmentId, state: v.state, by: actorName }, actor);
  return v;
}

export function lotByVpo(db: DB, vpoId: string): LotRecord | null {
  return all(db, 'SELECT * FROM spine_lots ORDER BY created_at').map(hydrate)
    .find((l) => (l.vpos ?? []).some((v) => v.id === vpoId)) ?? null;
}

export function recordSubBilling(db: DB, lot: LotRecord, assignmentId: string, o: { claimedPct?: number; lineKey?: string | null }, actor: string, actorName: string): SubBillingClaim {
  const a = acceptedAssignment(lot, assignmentId);
  if (!actorName?.trim()) throw new HttpError(400, 'spine: a billing claim must name the human claiming it');
  const claimed = o.claimedPct;
  if (typeof claimed !== 'number' || !Number.isFinite(claimed) || claimed < 0 || claimed > 100) throw new HttpError(400, 'spine: claimedPct must be a number between 0 and 100');
  // SOV check (ruling 3): a line already settled pre-permit can never be
  // billed again — rejected forever, with the reason on the claim itself.
  const settled = (lot.settledPrePermit ?? []).map((s) => s.lineKey.toLowerCase()).filter((k) => k.length >= 3);
  const lk = o.lineKey ? String(o.lineKey).toLowerCase() : null;
  const isSettled = !!lk && settled.some((sk) => sk === lk || sk.includes(lk) || lk.includes(sk));
  let billablePct = billablePctFor(lot, a.taskKey, claimed);
  let verdict: SubBillingClaim['verdict'] = claimed > billablePct ? 'above_verified_cap' : 'billable';
  if (isSettled) { billablePct = 0; verdict = 'already_settled_pre_permit'; }
  const claim: SubBillingClaim = {
    id: newId('bil'), lotId: lot.id, assignmentId: a.id, taskKey: a.taskKey, vendorTenantId: a.vendorTenantId,
    claimedPct: claimed, billablePct, verdict, lineKey: o.lineKey ? String(o.lineKey) : null, claimedBy: actorName, claimedAt: now(),
  };
  lot.billingClaims = [...(lot.billingClaims ?? []), claim];
  saveLot(db, lot);
  appendEvent(db, { type: 'sub_billing_claimed', lotId: lot.id, assignmentId: a.id, claimedPct: claimed, billablePct, verdict }, actor);
  return claim;
}

export function recordSubPayment(db: DB, lot: LotRecord, assignmentId: string, o: { amountCents?: number; sourceDocument?: string; drawLabel?: string | null }, actor: string): SubPayment {
  const a = acceptedAssignment(lot, assignmentId);
  if (!o.sourceDocument?.trim()) throw new HttpError(400, 'spine: every payment names its source document — no dollar without one');
  if (!Number.isSafeInteger(o.amountCents) || (o.amountCents as number) <= 0) throw new HttpError(400, 'spine: a payment needs its amount (amountCents, whole cents)');
  const { totalCents } = contractTotalFor(lot, a.id);
  if (totalCents === null) throw new HttpError(409, 'spine: no PO on this assignment yet — payments ride the sub contract');
  const verifiedPct = lot.verified?.[a.taskKey]?.pct ?? 0;
  const capPct = (lot.verified?.[a.taskKey]?.flags ?? []).length ? 0 : verifiedPct;
  const capCents = Math.floor((totalCents * capPct) / 100);
  const paid = (lot.subPayments ?? []).filter((p) => p.assignmentId === a.id).reduce((s, p) => s + p.amountCents, 0);
  if (paid + (o.amountCents as number) > capCents) throw new HttpError(409, `above_verified_cap — paid to date plus this payment passes the billable cap (${capCents} cents at ${capPct}% verified of the sub's contract). Claimed above verified % is unbillable, not flagged-and-paid.`);
  const p: SubPayment = {
    id: newId('pay'), lotId: lot.id, assignmentId: a.id, taskKey: a.taskKey, vendorTenantId: a.vendorTenantId,
    amountCents: o.amountCents as number, sourceDocument: String(o.sourceDocument), drawLabel: o.drawLabel ? String(o.drawLabel) : null,
    recordedBy: actor, recordedAt: now(),
  };
  lot.subPayments = [...(lot.subPayments ?? []), p];
  saveLot(db, lot);
  appendEvent(db, { type: 'sub_payment_recorded', lotId: lot.id, assignmentId: a.id, paymentId: p.id, amountCents: p.amountCents, drawLabel: p.drawLabel }, actor);
  return p;
}

export function setSubDrawSlice(db: DB, lot: LotRecord, assignmentId: string, o: { drawLabel?: string; amountCents?: number; state?: string }, actor: string): SubDrawSlice {
  const a = acceptedAssignment(lot, assignmentId);
  if (!o.drawLabel?.trim()) throw new HttpError(400, 'spine: a draw slice needs its draw label');
  if (!Number.isSafeInteger(o.amountCents) || (o.amountCents as number) <= 0) throw new HttpError(400, 'spine: a draw slice needs its amount (amountCents, whole cents)');
  if (!DRAW_SLICE_STATES.includes(o.state as DrawSliceState)) throw new HttpError(400, `spine: draw slice state must be one of ${DRAW_SLICE_STATES.join(', ')}`);
  const slice: SubDrawSlice = {
    assignmentId: a.id, taskKey: a.taskKey, vendorTenantId: a.vendorTenantId, drawLabel: String(o.drawLabel),
    amountCents: o.amountCents as number, state: o.state as DrawSliceState, updatedBy: actor, updatedAt: now(),
  };
  lot.drawSlices = [...(lot.drawSlices ?? []).filter((x) => x.assignmentId !== a.id), slice];
  saveLot(db, lot);
  appendEvent(db, { type: 'sub_draw_slice_set', lotId: lot.id, assignmentId: a.id, drawLabel: slice.drawLabel, amountCents: slice.amountCents, state: slice.state }, actor);
  return slice;
}

// ---------- Lien waivers — the sub's documents strip (design §2.5) ----------
// Every PAID vendor needs an unconditional lien waiver on file, or every
// draw blocks (sim runs 0005–0007, Dec 1). The builder requests the waiver
// for a specific payment on an ACCEPTED assignment; the request names the
// draw it unlocks. The assigned sub files it (upload/sign = a source-document
// ref on the lot record). Filing is final; a second filing is refused. A
// waiver is the sub's OWN money paperwork: another vendor cannot see or
// file it, and filing one writes no verified % and moves no money.
export function requestWaiver(db: DB, lot: LotRecord, assignmentId: string, o: { paymentLabel?: string; paymentCents?: number; period?: string | null; drawLabel?: string | null }, actor: string): SubWaiver {
  if (!o.paymentLabel?.trim()) throw new HttpError(400, 'spine: a waiver request must name the payment it covers (paymentLabel)');
  if (!Number.isSafeInteger(o.paymentCents) || (o.paymentCents as number) <= 0) throw new HttpError(400, 'spine: a waiver request needs the payment amount (paymentCents, whole cents)');
  const a = (lot.assignments ?? []).find((x) => x.id === assignmentId);
  if (!a) throw new HttpError(404, 'spine: assignment not found on this lot');
  if (a.receiptState !== 'accepted') throw new HttpError(409, `spine: a waiver can be requested only on an accepted assignment — this assignment is ${a.receiptState}`);
  const dup = (lot.waivers ?? []).find((w) => w.assignmentId === a.id && w.paymentLabel === String(o.paymentLabel) && w.status === 'requested');
  if (dup) throw new HttpError(409, 'spine: a waiver for that payment is already requested and still unfiled on this assignment');
  const w: SubWaiver = {
    id: newId('wvr'), lotId: lot.id, assignmentId: a.id, taskKey: a.taskKey, vendorTenantId: a.vendorTenantId,
    paymentLabel: String(o.paymentLabel), paymentCents: o.paymentCents as number,
    period: o.period ? String(o.period) : null, drawLabel: o.drawLabel ? String(o.drawLabel) : null,
    kind: 'unconditional', status: 'requested', requestedBy: actor, requestedAt: now(),
    waiverRef: null, filedBy: null, filedAt: null,
  };
  lot.waivers = [...(lot.waivers ?? []), w];
  saveLot(db, lot);
  appendEvent(db, { type: 'waiver_requested', lotId: lot.id, waiverId: w.id, assignmentId: a.id, paymentLabel: w.paymentLabel, drawLabel: w.drawLabel }, actor);
  return w;
}

export function fileWaiver(db: DB, lot: LotRecord, waiverId: string, o: { ref?: string }, actor: string, actorName: string): SubWaiver {
  if (!actorName?.trim()) throw new HttpError(400, 'spine: filing a waiver must name the human filing it');
  if (!o.ref?.trim()) throw new HttpError(400, 'spine: filing a waiver needs its source document (the signed waiver ref)');
  const w = (lot.waivers ?? []).find((x) => x.id === waiverId);
  if (!w) throw new HttpError(404, 'spine: waiver request not found on this lot');
  if (w.status === 'filed') throw new HttpError(409, 'spine: this waiver is already on file — a filed waiver is final');
  w.status = 'filed'; w.waiverRef = String(o.ref); w.filedBy = actorName; w.filedAt = now();
  saveLot(db, lot);
  appendEvent(db, { type: 'waiver_filed', lotId: lot.id, waiverId: w.id, assignmentId: w.assignmentId, paymentLabel: w.paymentLabel, by: actorName }, actor);
  return w;
}

export function lotByWaiver(db: DB, waiverId: string): LotRecord | null {
  return all(db, 'SELECT * FROM spine_lots ORDER BY created_at').map(hydrate)
    .find((l) => (l.waivers ?? []).some((w) => w.id === waiverId)) ?? null;
}

// The draw-gate read (§2.5): the unfiled waiver requests gating a vendor's
// payments on this lot. Empty = nothing of theirs is waiver-blocked.
export function pendingWaivers(lot: LotRecord, vendorTenantId: string): SubWaiver[] {
  return (lot.waivers ?? []).filter((w) => w.vendorTenantId === vendorTenantId && w.status === 'requested');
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

// ---------- Homeowner progress: claimed % + estimate (design §3.2/§3.3) ----------
// A builder claim records what the builder REPORTS for a stage. It never
// writes a verified %, never moves a date, never releases a dollar — the
// homeowner window (§3.3) shows it second, labeled, beside the verified %.
export function recordBuilderProgressClaim(db: DB, lot: LotRecord, o: { taskKey?: string; claimedPct?: number }, actor: string, actorName: string): BuilderProgressClaim {
  const taskKey = String(o.taskKey ?? '').trim();
  if (!taskKey) throw new HttpError(400, 'spine: a progress claim needs its stage (taskKey)');
  const claimed = o.claimedPct;
  if (typeof claimed !== 'number' || !Number.isFinite(claimed) || claimed < 0 || claimed > 100) throw new HttpError(400, 'spine: claimedPct must be a number between 0 and 100');
  const claim: BuilderProgressClaim = { id: newId('claim'), lotId: lot.id, taskKey, claimedPct: claimed, claimedBy: actorName, claimedAt: now() };
  lot.progressClaims = [...(lot.progressClaims ?? []), claim];
  saveLot(db, lot);
  appendEvent(db, { type: 'builder_progress_claimed', lotId: lot.id, taskKey, claimedPct: claimed, by: actorName }, actor);
  return claim;
}

// The completion estimate (§3.2): the FIRST set records the starting date;
// every later change must carry a plain-words reason and lands on the chain
// as from → to, so the homeowner's timeline can say exactly what moved and
// why. Setting the same date again is refused — a non-change is not a change.
export function recordCompletionEstimate(db: DB, lot: LotRecord, o: { date?: string; reason?: string | null }, actor: string): CompletionEstimate {
  const date = String(o.date ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) throw new HttpError(400, 'spine: the completion estimate needs a date (YYYY-MM-DD)');
  const prev = lot.completionEstimate?.currentDate ?? null;
  if (prev === date) throw new HttpError(409, 'spine: that date is already the completion estimate — no change to record');
  const reason = o.reason ? String(o.reason).slice(0, 300) : null;
  if (prev !== null && !reason) throw new HttpError(400, 'spine: a completion-estimate change needs its reason in plain words — no silent date changes (design §3.2)');
  const est: CompletionEstimate = { currentDate: date, updatedAt: now() };
  lot.completionEstimate = est;
  saveLot(db, lot);
  appendEvent(db, { type: 'completion_estimate_changed', lotId: lot.id, fromDate: prev, toDate: date, reason }, actor);
  return est;
}

const fmtDate = (isoDate: string) => {
  const d = new Date(`${isoDate}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? isoDate : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
};

// The homeowner progress window (design §3.1/§3.2/§3.3): a projection of the
// ONE lot record. Headline = verified % (23), always. Per stage: the
// reference (the locked set's plans + renderings) beside the latest reviewed
// evidence (then vs now), the builder's claimed % shown second and labeled,
// the flags in plain words, and the timeline — Day 0 plus every recorded
// completion-estimate change with its reason. No ledger internals, no CAP
// amount, no Anchor, no margin, no other lots (§4).
export function homeownerProgressView(lot: LotRecord, events: Array<ChainEvent & { actor: string; at: string }>) {
  const base = homeownerHeadlineView(lot);
  const stageKeys = new Set<string>([
    ...Object.keys(lot.verified ?? {}),
    ...(lot.progressClaims ?? []).map((x) => x.taskKey),
    ...(lot.evidence ?? []).map((x) => x.taskKey),
  ]);
  const stages = [...stageKeys].map((taskKey) => {
    const v = lot.verified?.[taskKey] ?? null;
    const claims = (lot.progressClaims ?? []).filter((x) => x.taskKey === taskKey);
    const latestClaim = claims[claims.length - 1] ?? null;
    const reviewed = (lot.evidence ?? []).filter((e) => e.taskKey === taskKey && (e.outcome === 'matched' || e.outcome === 'mismatch_flagged'));
    const latest = reviewed[reviewed.length - 1] ?? null;
    const verdict = !v ? 'Not verified yet — verification is what moves this stage.'
      : latest?.outcome === 'mismatch_flagged' ? `Flagged: ${latest.qcNote ?? 'the latest evidence does not match the design'} — your builder has been notified, before this gets covered up.`
      : latest?.outcome === 'matched' ? 'Built the same way it was designed — verified.'
      : 'Verified against the locked reference set.';
    return {
      stage: taskKey,
      verifiedPct: v?.pct ?? null,                       // the headline number (§3.3)
      claimedPct: latestClaim?.claimedPct ?? null,       // second, labeled — never the headline
      claimedBy: latestClaim?.claimedBy ?? null,
      claimedLabel: latestClaim ? 'Builder reports' : null,
      gapPct: latestClaim && v ? latestClaim.claimedPct - v.pct : null,
      verificationNote: latestClaim ? 'Verification is what releases payment.' : null,
      flags: v ? [...v.flags] : [],
      reference: lot.referenceSet ? { locked: true, plansRef: lot.referenceSet.plansRef, renderingsRef: lot.referenceSet.renderingsRef, permitPackageRef: lot.referenceSet.permitPackageRef, lockedAt: lot.referenceSet.lockedAt } : { locked: false, plansRef: null, renderingsRef: null, permitPackageRef: null, lockedAt: null },
      latestEvidence: latest ? { ref: latest.ref, kind: latest.kind, outcome: latest.outcome, qcNote: latest.qcNote ?? null, qcBy: latest.qcBy ?? null, submittedAt: latest.submittedAt } : null,
      verdict,
      updatedAt: v?.updatedAt ?? null,
    };
  });
  const changes = events.filter((e): e is Extract<ChainEvent, { type: 'completion_estimate_changed' }> & { actor: string; at: string } => e.type === 'completion_estimate_changed')
    .map((e) => ({
      fromDate: e.fromDate, toDate: e.toDate, reason: e.reason, at: e.at,
      message: e.fromDate === null
        ? `Your completion estimate is ${fmtDate(e.toDate)}${e.reason ? ` — ${e.reason}` : ''}.`
        : `Your completion estimate moved from ${fmtDate(e.fromDate)} to ${fmtDate(e.toDate)} — ${e.reason ?? 'no reason recorded'}.`,
    }));
  const stall = lot.stall && lot.stall.state !== 'ok'
    ? { state: lot.stall.state, daysSinceVerified: lot.stall.daysSinceVerified, message: `No verified work in ${lot.stall.daysSinceVerified} days — ${lot.stall.state === 'issue' ? 'flagged' : lot.stall.state}.` }
    : { state: 'ok' as const, daysSinceVerified: lot.stall?.daysSinceVerified ?? 0, message: null };
  return {
    lotId: base.lotId, projectId: base.projectId, headlinePct: base.headlinePct, headlineLabel: 'Verified % complete',
    stages, stall,
    timeline: { dayZero: lot.dayZero ?? null, completionEstimate: lot.completionEstimate?.currentDate ?? null, changes },
  };
}

// ---------- Verified % (single writer) ----------
// ONLY the spine verify service (chains.ts, acting as 23-proof) may write a
// VerifiedPct. Nothing else in the platform writes verified progress — the
// schedule, the draw cap and the billing cap all READ this one number.
export function writeVerified(db: DB, lot: LotRecord, v: VerifiedPct): LotRecord {
  lot.verified = { ...lot.verified, [v.stage]: v };
  return saveLot(db, lot);
}
