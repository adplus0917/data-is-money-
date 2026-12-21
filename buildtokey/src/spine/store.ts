// The Spine store — persistent lot records, the append-only ledger, and the
// append-only event log, on the platform's SQLite (node:sqlite, zero deps).
// The ledger and event tables refuse UPDATE/DELETE in the database itself
// (triggers in core/db.ts), so no app bug can rewrite history. The Anchor
// freeze lives here too: the first lot_anchor entry for a lot + cost code is
// final — later money for that line is 'revised', never a new anchor.

import { all, one, run } from '../core/db.ts';
import { HttpError, newId, now } from '../core/http.ts';
import type { AssignmentReceiptState, BuilderProgressClaim, ChainEvent, ClaimCoverageGroup, CompletionEstimate, DrawSliceState, CertificateOfOccupancy, DrawLineVerdict, HomeownerClaim, HomeownerDraw, HomeownerDrawLine, HomeownerSelection, HomeownerVpo, LedgerEntry, LotClosing, LotId, LotRecord, ReferenceSet, SelectionStatus, ServiceCadenceItem, StallStatus, SubAssignment, SubBillingClaim, SubContract, SubDrawSlice, SubEvidence, SubPayment, SubVpo, SubWaiver, VerifiedPct, VpoState } from './types.ts';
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
  if (!lot) return null;
  if (lot.projectId) {
    // The one exception (Defect #43 sync, Dec 21 2026): the lot may already
    // point at the DRAFT placeholder project the intake conversion opened
    // so the accepted lot shows in the Project Portal. That placeholder
    // exists only until a real project is opened for this customer — this
    // adoption replaces it, so the one-lot-record rule still holds: the
    // placeholder is deleted and THIS project works the intake-born lot.
    // Any other project already on the lot is a real claim: no adoption.
    const claim = one(db, 'SELECT json, status FROM projects WHERE id = ?', lot.projectId);
    let syncDraft = false;
    try { syncDraft = !!claim && claim.status === 'draft' && JSON.parse(claim.json)?.fromIntakeSync === true; } catch { syncDraft = false; }
    if (!syncDraft) return null;
    run(db, 'DELETE FROM project_members WHERE project_id = ?', lot.projectId);
    run(db, 'DELETE FROM projects WHERE id = ?', lot.projectId);
  }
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

// ---------- Homeowner selections + homeowner VPOs (design §3.4) ----------
// The Selling Budget of record for a lot: the 'selling' ledger generation
// (the builder's own numbers, posted with source documents) PLUS the price
// effects of homeowner VPOs the homeowner has ACCEPTED. A pending VPO is
// shown with its would-be total but moves NO projection until it is
// accepted; a declined VPO never moves it.
export function sellingBudgetBaseCents(db: DB, lot: LotRecord): number {
  return ledgerFor(db, lot.id).filter((e) => e.generation === 'selling').reduce((s, e) => s + e.amountCents, 0);
}
export function sellingBudgetProjectedCents(db: DB, lot: LotRecord): number {
  const accepted = (lot.homeownerVpos ?? []).filter((v) => v.state === 'accepted').reduce((s, v) => s + v.amountCents, 0);
  return sellingBudgetBaseCents(db, lot) + accepted;
}

// A selection's stage lock (§3.4): once the stage it belongs to is verified
// complete (verified % = 100 on the record), its selections lock.
export function selectionStageLocked(lot: LotRecord, s: HomeownerSelection): boolean {
  return (lot.verified?.[s.taskKey]?.pct ?? 0) >= 100;
}

export function recordHomeownerSelection(db: DB, lot: LotRecord, o: { name?: string; category?: string; taskKey?: string; priceEffectCents?: number }, actor: string, actorName: string): HomeownerSelection {
  if (!actorName?.trim()) throw new HttpError(400, 'spine: recording a selection must name the human recording it');
  if (!o.name?.trim()) throw new HttpError(400, 'spine: a selection needs its name');
  if (!o.category?.trim()) throw new HttpError(400, 'spine: a selection needs its category');
  if (!o.taskKey?.trim()) throw new HttpError(400, 'spine: a selection needs the stage it belongs to (taskKey)');
  if (!Number.isSafeInteger(o.priceEffectCents)) throw new HttpError(400, 'spine: a selection needs its price effect as recorded by the builder (priceEffectCents, whole cents) — the platform never supplies one');
  const s: HomeownerSelection = {
    id: newId('sel'), lotId: lot.id, name: String(o.name), category: String(o.category), taskKey: String(o.taskKey),
    status: 'selected', priceEffectCents: o.priceEffectCents as number,
    recordedBy: actorName, recordedAt: now(), statusBy: null, statusAt: null,
  };
  lot.selections = [...(lot.selections ?? []), s];
  saveLot(db, lot);
  appendEvent(db, { type: 'homeowner_selection_recorded', lotId: lot.id, selectionId: s.id, name: s.name, taskKey: s.taskKey, priceEffectCents: s.priceEffectCents, by: actorName }, actor);
  return s;
}

const SELECTION_STATUS_RANK: Record<SelectionStatus, number> = { selected: 0, ordered: 1, installed: 2 };
export function setHomeownerSelectionStatus(db: DB, lot: LotRecord, selectionId: string, o: { status?: string }, actor: string, actorName: string): HomeownerSelection {
  if (!actorName?.trim()) throw new HttpError(400, 'spine: a selection status change must name the human making it');
  if (o.status !== 'ordered' && o.status !== 'installed') throw new HttpError(400, "spine: a selection status change sets 'ordered' or 'installed' (a selection starts 'selected')");
  const s = (lot.selections ?? []).find((x) => x.id === selectionId);
  if (!s) throw new HttpError(404, 'spine: selection not found on this lot');
  if (SELECTION_STATUS_RANK[o.status as SelectionStatus] <= SELECTION_STATUS_RANK[s.status]) {
    throw new HttpError(409, `spine: this selection is already ${s.status} — its status only moves forward (selected → ordered → installed)`);
  }
  s.status = o.status as SelectionStatus; s.statusBy = actorName; s.statusAt = now();
  saveLot(db, lot);
  appendEvent(db, { type: 'homeowner_selection_status_changed', lotId: lot.id, selectionId: s.id, status: s.status, by: actorName }, actor);
  return s;
}

export function homeownerVpoDetail(db: DB, lot: LotRecord, v: HomeownerVpo) {
  return {
    vpoId: v.id, selectionId: v.selectionId, label: v.label, state: v.state,
    priceEffectCents: v.amountCents, amountCents: v.amountCents,
    baseSellingBudgetCents: v.baseSellingBudgetCents,
    newSellingBudgetCents: v.newSellingBudgetCents, // shown BEFORE confirming (§3.4)
    currentSellingBudgetCents: sellingBudgetProjectedCents(db, lot),
    issuedBy: v.issuedBy, issuedAt: v.issuedAt,
    receiptBy: v.receiptBy ?? null, receiptAt: v.receiptAt ?? null, declineReason: v.declineReason ?? null,
  };
}

// "My Selections" (§3.4): a read projection of the ONE lot record for the
// lot's homeowner (and builder/admin readers) — each selection with its
// status and its price effect as recorded, plus the Selling Budget
// projection (accepted VPOs only) and every homeowner VPO with the total
// it would produce, so the effect is visible before any confirmation.
export function homeownerSelectionsView(db: DB, lot: LotRecord) {
  return {
    lotId: lot.id, projectId: lot.projectId,
    sellingBudgetBaseCents: sellingBudgetBaseCents(db, lot),
    sellingBudgetCents: sellingBudgetProjectedCents(db, lot),
    selections: (lot.selections ?? []).map((s) => ({
      selectionId: s.id, name: s.name, category: s.category, taskKey: s.taskKey,
      status: s.status, priceEffectCents: s.priceEffectCents,
      recordedBy: s.recordedBy, recordedAt: s.recordedAt,
      statusBy: s.statusBy ?? null, statusAt: s.statusAt ?? null,
      stageVerifiedPct: lot.verified?.[s.taskKey]?.pct ?? null,
      locked: selectionStageLocked(lot, s),
    })),
    homeownerVpos: (lot.homeownerVpos ?? []).map((v) => homeownerVpoDetail(db, lot, v)),
  };
}

export function proposeHomeownerVpo(db: DB, lot: LotRecord, o: { selectionId?: string; label?: string; amountCents?: number }, actor: string): HomeownerVpo {
  if (!o.label?.trim()) throw new HttpError(400, 'spine: a homeowner VPO needs its label');
  if (!Number.isSafeInteger(o.amountCents) || (o.amountCents as number) === 0) throw new HttpError(400, 'spine: a homeowner VPO needs a non-zero price effect (amountCents, whole cents; negative removes money) — the builder’s own number, never a platform price');
  const s = (lot.selections ?? []).find((x) => x.id === o.selectionId);
  if (!s) throw new HttpError(404, 'spine: selection not found on this lot');
  // Stage lock (§3.4): a stage verified complete locks its selections. A
  // change from here is a new VPO + re-verification — this piece refuses
  // the proposal with the lock named, in plain words.
  if (selectionStageLocked(lot, s)) {
    throw new HttpError(409, `selection_locked — the '${s.taskKey}' stage is verified complete (100%), so its selections are locked. Changing '${s.name}' now needs a new VPO + re-verification of that stage.`);
  }
  const base = sellingBudgetProjectedCents(db, lot);
  const v: HomeownerVpo = {
    id: newId('hvpo'), lotId: lot.id, selectionId: s.id, label: String(o.label), amountCents: o.amountCents as number,
    baseSellingBudgetCents: base, newSellingBudgetCents: base + (o.amountCents as number),
    state: 'pending', issuedBy: actor, issuedAt: now(), receiptBy: null, receiptAt: null, declineReason: null,
  };
  lot.homeownerVpos = [...(lot.homeownerVpos ?? []), v];
  saveLot(db, lot);
  appendEvent(db, { type: 'homeowner_vpo_proposed', lotId: lot.id, vpoId: v.id, selectionId: s.id, label: v.label, amountCents: v.amountCents, newSellingBudgetCents: v.newSellingBudgetCents }, actor);
  return v;
}

export function respondHomeownerVpo(db: DB, lot: LotRecord, vpoId: string, o: { action?: string; channel?: string; reason?: string }, actor: string, actorName: string): HomeownerVpo {
  try { assertReceiptChannel(o.channel ?? 'portal'); } // ruling 3: portal only — a confirmation is a receipt-class action
  catch (e: any) { throw new HttpError(400, e.message); }
  if (!actorName?.trim()) throw new HttpError(400, 'spine: a homeowner VPO confirmation must name the human confirming it');
  if (o.action !== 'accept' && o.action !== 'decline') throw new HttpError(400, "spine: a homeowner VPO confirmation action must be 'accept' or 'decline'");
  if (o.action === 'decline' && !o.reason?.trim()) throw new HttpError(400, 'spine: declining a homeowner VPO needs the stated reason');
  const v = (lot.homeownerVpos ?? []).find((x) => x.id === vpoId);
  if (!v) throw new HttpError(404, 'spine: homeowner VPO not found on this lot');
  if (v.state !== 'pending') throw new HttpError(409, `spine: this homeowner VPO is already ${v.state} — the confirmation is final`);
  v.state = (o.action === 'accept' ? 'accepted' : 'declined') as VpoState;
  v.receiptBy = actorName; v.receiptAt = now();
  if (o.reason?.trim()) v.declineReason = String(o.reason);
  saveLot(db, lot);
  appendEvent(db, { type: 'homeowner_vpo_receipt', lotId: lot.id, vpoId: v.id, selectionId: v.selectionId, state: v.state, by: actorName }, actor);
  return v;
}

export function lotByHomeownerVpo(db: DB, vpoId: string): LotRecord | null {
  return all(db, 'SELECT * FROM spine_lots ORDER BY created_at').map(hydrate)
    .find((l) => (l.homeownerVpos ?? []).some((v) => v.id === vpoId)) ?? null;
}

// ---------- Homeowner draw transparency (design §3.6) ----------
// Draws live ON the lot record. The builder records a draw with its SOV
// lines; the SOV verdicts (computed by chains.ts checkDrawLines at the
// route, ruling 3) are frozen onto the draw so the homeowner's window can
// show every line with its verdict and plain-words reason. The state chain
// only moves forward. An override, when the builder records one, is shown
// to the homeowner as happened + reason category — the full name+reason
// log is the lender window's (§3.6), and the lender channel is OFF.
const DRAW_STATES: readonly DrawSliceState[] = ['submitted', 'evidence_check', 'inspection', 'lender_review', 'approved', 'funded'];
export function recordHomeownerDraw(db: DB, lot: LotRecord, o: { label?: string; lines?: Array<{ lineId?: string; lineKey?: string | null; description?: string | null; taskKey?: string | null; amountCents?: number }>; verdicts?: DrawLineVerdict[]; finalHoldback?: boolean; overrideReasonCategory?: string | null }, actor: string): HomeownerDraw {
  if (!o.label?.trim()) throw new HttpError(400, 'spine: a draw needs its label (e.g. "Draw #5")');
  if (!Array.isArray(o.lines) || !o.lines.length) throw new HttpError(400, 'spine: a draw needs at least one SOV line');
  if (!Array.isArray(o.verdicts) || o.verdicts.length !== o.lines.length) throw new HttpError(400, 'spine: every draw line needs its SOV verdict (checkDrawLines runs at record time)');
  const lines: HomeownerDrawLine[] = o.lines.map((l, i) => {
    if (!l.lineId?.trim()) throw new HttpError(400, 'spine: every draw line needs its lineId');
    if (!Number.isSafeInteger(l.amountCents) || (l.amountCents as number) <= 0) throw new HttpError(400, 'spine: every draw line needs its amount (amountCents, whole cents)');
    if (o.verdicts![i].lineId !== l.lineId) throw new HttpError(400, 'spine: SOV verdicts must line up with the draw lines, in order');
    return { lineId: String(l.lineId), lineKey: l.lineKey ? String(l.lineKey) : null, description: l.description ? String(l.description) : null, taskKey: l.taskKey ? String(l.taskKey) : null, amountCents: l.amountCents as number };
  });
  const d: HomeownerDraw = {
    id: newId('draw'), lotId: lot.id, label: String(o.label), state: 'submitted',
    lines, verdicts: o.verdicts, finalHoldback: o.finalHoldback === true,
    override: o.overrideReasonCategory?.trim() ? { by: actor, reasonCategory: String(o.overrideReasonCategory), at: now() } : null,
    recordedBy: actor, recordedAt: now(), stateBy: null, stateAt: null,
  };
  lot.homeownerDraws = [...(lot.homeownerDraws ?? []), d];
  saveLot(db, lot);
  const allowed = lines.reduce((sum, l, i) => sum + (o.verdicts![i].allowed ? l.amountCents : 0), 0);
  appendEvent(db, { type: 'homeowner_draw_recorded', lotId: lot.id, drawId: d.id, label: d.label, amountCents: lines.reduce((sum, l) => sum + l.amountCents, 0), allowedCents: allowed }, actor);
  return d;
}

export function setHomeownerDrawState(db: DB, lot: LotRecord, drawId: string, o: { state?: string }, actor: string): HomeownerDraw {
  if (!DRAW_STATES.includes(o.state as DrawSliceState)) throw new HttpError(400, `spine: a draw state must be one of ${DRAW_STATES.join(', ')}`);
  const d = (lot.homeownerDraws ?? []).find((x) => x.id === drawId);
  if (!d) throw new HttpError(404, 'spine: draw not found on this lot');
  if (DRAW_STATES.indexOf(o.state as DrawSliceState) <= DRAW_STATES.indexOf(d.state)) {
    throw new HttpError(409, `spine: this draw is already ${d.state} — its state only moves forward (${DRAW_STATES.join(' → ')})`);
  }
  // The final 5% releases only with the CO in hand (§3.6): a holdback draw
  // cannot reach funded until the CO is on the record.
  if (d.finalHoldback && o.state === 'funded' && !lot.coInHand) {
    throw new HttpError(409, 'co_required — the final 5% releases only with the Certificate of Occupancy in hand; this lot has no CO on record');
  }
  d.state = o.state as DrawSliceState; d.stateBy = actor; d.stateAt = now();
  saveLot(db, lot);
  appendEvent(db, { type: 'homeowner_draw_state_changed', lotId: lot.id, drawId: d.id, label: d.label, state: d.state, by: actor }, actor);
  return d;
}

export function recordCertificateOfOccupancy(db: DB, lot: LotRecord, o: { ref?: string }, actor: string): CertificateOfOccupancy {
  if (!o.ref?.trim()) throw new HttpError(400, 'spine: recording the CO needs its source-document ref');
  if (lot.coInHand) throw new HttpError(409, 'spine: the Certificate of Occupancy is already on this record');
  const co: CertificateOfOccupancy = { ref: String(o.ref), recordedBy: actor, recordedAt: now() };
  lot.coInHand = co;
  saveLot(db, lot);
  appendEvent(db, { type: 'co_recorded', lotId: lot.id, ref: co.ref, by: actor }, actor);
  return co;
}

export function lotByHomeownerDraw(db: DB, drawId: string): LotRecord | null {
  return all(db, 'SELECT * FROM spine_lots ORDER BY created_at').map(hydrate)
    .find((l) => (l.homeownerDraws ?? []).some((d) => d.id === drawId)) ?? null;
}

const DRAW_LINE_REASON_WORDS: Record<string, string> = {
  ok: 'Allowed — this line can be drawn.',
  already_settled_pre_permit: 'Already paid before the permit — this cost was settled upfront, so it can never be drawn again.',
  permit_phase_not_payable: 'Not payable in the permit phase — only structural and civil/drainage engineering is payable before the permit issues.',
};
// The homeowner's draw window (§3.6): EVERY draw on their lot with its full
// state chain and line-by-line SOV detail (rejections visible, with their
// reasons), claimed vs verified % per line's stage, the money picture
// (loan drawn vs loan amount, owner cash in, remaining to complete at the
// ETC level), the Anchor and every budget generation's drift from it in
// owner terms, and the final-5% holdback with its single release condition.
// Gate 1 honesty: while the lender channel is OFF, no state claims a
// lender saw anything — lender_review displays as builder_review and the
// window says the channel is off. No builder margin, no other lots (§4).
export function homeownerDrawsView(db: DB, lot: LotRecord) {
  const channelOff = gateLenderChannel() !== 'open';
  const entries = ledgerFor(db, lot.id);
  const genTotal = (g: string) => entries.filter((e) => e.generation === g).reduce((sum, e) => sum + e.amountCents, 0);
  const anchorTotal = genTotal('lot_anchor');
  const generations = (['model_estimate', 'lot_anchor', 'revised', 'selling', 'etc'] as const).map((g) => ({
    generation: g, totalCents: g === 'selling' ? sellingBudgetProjectedCents(db, lot) : genTotal(g),
    driftFromAnchorCents: lot.anchorFrozenAt ? (g === 'selling' ? sellingBudgetProjectedCents(db, lot) : genTotal(g)) - anchorTotal : null,
  }));
  const draws = (lot.homeownerDraws ?? []).map((d) => {
    const amountCents = d.lines.reduce((sum, l) => sum + l.amountCents, 0);
    const allowedCents = d.lines.reduce((sum, l, i) => sum + (d.verdicts[i]?.allowed ? l.amountCents : 0), 0);
    return {
      drawId: d.id, label: d.label, state: d.state,
      displayState: channelOff && d.state === 'lender_review' ? 'builder_review' : d.state,
      displayNote: channelOff && d.state === 'lender_review' ? 'Builder review — the lender channel is off, so no lender has reviewed this draw.' : null,
      amountCents, allowedCents, finalHoldback: d.finalHoldback,
      override: d.override ? { happened: true, reasonCategory: d.override.reasonCategory } : { happened: false, reasonCategory: null },
      lines: d.lines.map((l, i) => {
        const v = d.verdicts[i];
        const claims = (lot.progressClaims ?? []).filter((x) => x.taskKey === l.taskKey);
        return {
          lineId: l.lineId, lineKey: l.lineKey, description: l.description, taskKey: l.taskKey, amountCents: l.amountCents,
          allowed: v?.allowed ?? false, reason: v?.reason ?? 'ok', reasonWords: DRAW_LINE_REASON_WORDS[v?.reason ?? 'ok'],
          claimedPct: l.taskKey ? (claims[claims.length - 1]?.claimedPct ?? null) : null,
          verifiedPct: l.taskKey ? (lot.verified?.[l.taskKey]?.pct ?? null) : null,
        };
      }),
      recordedAt: d.recordedAt, stateAt: d.stateAt ?? null,
    };
  });
  const loanAmountCents = lot.anchorAmountCents ?? lot.cap?.amountCents ?? null;
  const loanDrawnCents = (lot.homeownerDraws ?? []).filter((d) => d.state === 'funded')
    .reduce((sum, d) => sum + d.lines.reduce((s2, l, i) => s2 + (d.verdicts[i]?.allowed ? l.amountCents : 0), 0), 0);
  const ownerCashInCents = (lot.settledPrePermit ?? []).reduce((sum, x) => sum + x.amountCents, 0);
  const holdbackCents = loanAmountCents !== null ? Math.round(loanAmountCents * 0.05) : null;
  return {
    lotId: lot.id, projectId: lot.projectId,
    lenderChannel: channelOff ? 'off' : 'on',
    lenderChannelNote: channelOff ? 'The lender channel is off — draw states stop at the platform\'s own review; nothing here claims a lender reviewed or approved a draw.' : null,
    draws,
    money: {
      loanAmountCents, loanDrawnCents,
      loanRemainingCents: loanAmountCents !== null ? loanAmountCents - loanDrawnCents : null,
      ownerCashInCents,
      remainingToCompleteCents: genTotal('etc') || null,
    },
    anchor: {
      frozen: Boolean(lot.anchorFrozenAt), frozenAt: lot.anchorFrozenAt ?? null,
      amountCents: lot.anchorAmountCents ?? null, totalCents: anchorTotal,
      note: 'The Anchor Budget froze when the loan was approved and the lot purchase was confirmed — it never restates.',
    },
    generations,
    finalHoldback: {
      holdbackCents, coInHand: Boolean(lot.coInHand), coRef: lot.coInHand?.ref ?? null,
      message: lot.coInHand
        ? 'Your Certificate of Occupancy is on record — the final 5% can release.'
        : 'Final 5% — releases when your Certificate of Occupancy is issued.',
    },
    // Which cap governs (Defect #22, Tyler Kruse, Dec 11 2026): the two
    // gates are separate and the window must say so, with the amounts.
    // (1) Every regular draw is capped line-by-line at verified % — that
    // cap governs each draw on its own. (2) The final 5% is not a second
    // percentage cap on regular draws: it is a fixed amount held back
    // from the loan total, so before the CO the effective ceiling for
    // regular draws is loan − holdback. The CO — and only the CO —
    // clears the gap. Worked on this lot's own numbers, never sample data.
    capExplanation: {
      regularDrawCap: 'verified_pct — each draw line is capped at the verified % for its stage; claimed % above verified % is not drawable.',
      preFinalCeilingCents: loanAmountCents !== null && holdbackCents !== null ? loanAmountCents - holdbackCents : null,
      amountHeldCents: holdbackCents,
      remainingBeforeHoldbackCents: loanAmountCents !== null && holdbackCents !== null
        ? Math.max(0, loanAmountCents - holdbackCents - loanDrawnCents) : null,
      governingNow: lot.coInHand
        ? 'The Certificate of Occupancy is on record, so the holdback no longer lowers the ceiling — draws are governed by the verified-% cap alone.'
        : 'Until the Certificate of Occupancy is recorded, regular draws are governed by BOTH the verified-% cap per line AND the pre-final ceiling (loan amount minus the final 5% held back). Recording the CO is the one thing that clears the gap.',
      clearsTheGap: 'Recording the Certificate of Occupancy on this lot record.',
    },
  };
}

// ---------- After closing: the pivot to own (design §3.7/§3.8) ----------
// The closing lands ON the lot record. With it, the homeowner window pivots
// build → own: the service calendar (the preloaded maintenance program),
// the 1-2-10 warranty windows + the two walks, and the claim chain all
// project from this one record and the closing date — no second store, no
// second warranty system (module 41's preload stays the builder-side back
// end; this is the spine lot record's own post-closing face of it).
const isYmd = (s: any) => /^\d{4}-\d{2}-\d{2}$/.test(String(s)) && !Number.isNaN(Date.parse(String(s)));
function addMonthsYmd(d: string, m: number) { const [y, mo, da] = d.split('-').map(Number); return new Date(Date.UTC(y, mo - 1 + m, da)).toISOString().slice(0, 10); }
function addYearsYmd(d: string, y: number) { return addMonthsYmd(d, y * 12); }
function addDaysYmd(d: string, n: number) { return new Date(Date.parse(d) + n * 86_400_000).toISOString().slice(0, 10); }

// The maintenance program's cadence, mirrored onto the lot record at
// closing: the 9-system shape of module 41's SERVICE_TEMPLATES (task +
// everyMonths per system), source named on the record. Module 41 keeps
// owning the builder-side preload (products, checklists, home calendar);
// the spine mirrors only the cadence the homeowner's calendar projects.
export const SERVICE_PROGRAM_SOURCE = 'Module 41 SERVICE_TEMPLATES — the preloaded maintenance program (9 systems), cadence mirrored onto the lot record at closing';
export const SERVICE_CADENCE: readonly ServiceCadenceItem[] = [
  { system: 'hvac', systemName: 'HVAC system', task: 'Replace air filter', everyMonths: 3 },
  { system: 'hvac', systemName: 'HVAC system', task: 'Spring AC tune-up', everyMonths: 12 },
  { system: 'hvac', systemName: 'HVAC system', task: 'Fall heating check', everyMonths: 12 },
  { system: 'plumbing', systemName: 'Plumbing system', task: 'Annual plumbing wellness check', everyMonths: 12 },
  { system: 'water_heater', systemName: 'Water heater', task: 'Flush water heater + inspect anode rod', everyMonths: 12 },
  { system: 'electrical', systemName: 'Electrical system', task: 'Panel + protection check', everyMonths: 12 },
  { system: 'electrical', systemName: 'Electrical system', task: 'Smoke + CO detector test', everyMonths: 6 },
  { system: 'roofing', systemName: 'Roof', task: 'Annual roof inspection', everyMonths: 12 },
  { system: 'roofing', systemName: 'Roof', task: 'Gutter + drainage clean', everyMonths: 6 },
  { system: 'pool', systemName: 'Pool equipment', task: 'Pool equipment check', everyMonths: 1 },
  { system: 'pest', systemName: 'Pest control', task: 'Quarterly pest barrier treatment', everyMonths: 3 },
  { system: 'water_systems', systemName: 'Water softener / filtration', task: 'Replace water filters', everyMonths: 6 },
  { system: 'water_systems', systemName: 'Water softener / filtration', task: 'Annual water system check', everyMonths: 12 },
  { system: 'general', systemName: 'Whole-home safety + envelope', task: 'Dryer vent cleaning', everyMonths: 12 },
  { system: 'general', systemName: 'Whole-home safety + envelope', task: 'Exterior caulk + envelope walk', everyMonths: 12 },
];

// The Standard 1-2-10 tiers (module 41's WARRANTY_PROGRAM_TEMPLATE shape).
const COVERAGE_TIERS: Record<ClaimCoverageGroup, { component: string; years: number }> = {
  workmanship: { component: 'Workmanship & materials', years: 1 },
  systems: { component: 'Systems (HVAC, plumbing, electrical)', years: 2 },
  structural: { component: 'Major structural', years: 10 },
};
// Category → coverage group / trade service, mirroring module 41's maps.
const claimCoverageGroup = (category: string): ClaimCoverageGroup =>
  ['hvac', 'plumbing', 'electrical', 'water_heater', 'water_systems'].includes(category) ? 'systems'
  : ['structure', 'structural', 'foundation', 'framing'].includes(category) ? 'structural' : 'workmanship';
const CLAIM_SERVICE_FOR_CATEGORY: Record<string, string> = {
  hvac: 'maintenance_hvac', plumbing: 'maintenance_plumbing', water_heater: 'maintenance_plumbing',
  electrical: 'maintenance_electrical', roofing: 'maintenance_roof', roof: 'maintenance_roof',
  pool: 'maintenance_pool', pool_equipment: 'maintenance_pool', pest: 'maintenance_pest',
  water_systems: 'maintenance_plumbing', windows: 'maintenance_exterior', exterior_doors: 'maintenance_exterior',
};
// The marketplace split for service work (module 41: SERVICE_ROYALTY_BPS).
export const CLAIM_ROYALTY_BPS = 3333;

export function recordClosing(db: DB, lot: LotRecord, o: { closingDate?: string }, actor: string, actorName: string): LotClosing {
  if (!actorName?.trim()) throw new HttpError(400, 'spine: recording a closing must name the human recording it');
  if (!isYmd(o.closingDate)) throw new HttpError(400, 'spine: a closing needs its date (closingDate, YYYY-MM-DD)');
  if (lot.closing) throw new HttpError(409, 'spine: this lot already has its closing on record — the closing date never restates');
  const closing: LotClosing = {
    closingDate: String(o.closingDate), recordedBy: actorName, recordedAt: now(),
    serviceProgramSource: SERVICE_PROGRAM_SOURCE, serviceCadence: SERVICE_CADENCE,
  };
  lot.closing = closing;
  saveLot(db, lot);
  appendEvent(db, { type: 'closing_recorded', lotId: lot.id, closingDate: closing.closingDate, by: actorName }, actor);
  return closing;
}

// The homeowner-facing claim projection (§3.7/§4): the FULL price the
// homeowner pays and the vendor's identity — the split recorded on the
// record (royaltyBps / platformShare / vendorShare) is NEVER in here.
export function homeownerClaimView(cl: HomeownerClaim) {
  return {
    claimId: cl.id, category: cl.category, description: cl.description, state: cl.state,
    filedBy: cl.filedBy, filedAt: cl.filedAt,
    coverage: cl.coverage ? {
      covered: cl.coverage.covered, group: cl.coverage.group, component: cl.coverage.component,
      windowStartsOn: cl.coverage.windowStartsOn, windowEndsOn: cl.coverage.windowEndsOn, reason: cl.coverage.reason,
    } : null,
    decision: cl.decision ?? null,
    dispatch: cl.dispatch ? {
      vendorTenantId: cl.dispatch.vendorTenantId, vendorName: cl.dispatch.vendorName,
      service: cl.dispatch.service, priceCents: cl.dispatch.priceCents, dispatchedAt: cl.dispatch.dispatchedAt,
    } : null,
    verification: cl.verification ?? null,
    closedAt: cl.closedAt ?? null,
  };
}

// The homeowner's post-closing window (§3.7): mode pivots on the closing —
// before it, 'build'; after it, 'own' with the service calendar (cadence
// items with due dates computed from the closing date), the 1-2-10
// coverage windows drawn against the closing date, the two walks as dated
// items, and the claims in the split-free projection.
export function homeownerOwnView(lot: LotRecord, fromDate?: string) {
  const closing = lot.closing ?? null;
  if (!closing) {
    return {
      lotId: lot.id, projectId: lot.projectId, mode: 'build' as const, closing: null,
      note: 'Your home is still being built — this window becomes your ownership window at closing.',
      serviceCalendar: [], warranty: null, claims: (lot.claims ?? []).map(homeownerClaimView),
    };
  }
  const from = isYmd(fromDate) ? String(fromDate) : closing.closingDate;
  const horizon = addMonthsYmd(from, 24);
  const serviceCalendar = closing.serviceCadence.flatMap((item) => {
    let due = addMonthsYmd(closing.closingDate, item.everyMonths);
    let guard = 0;
    while (due < from && guard++ < 240) due = addMonthsYmd(due, item.everyMonths);
    return due <= horizon ? [{
      date: due, kind: 'maintenance' as const, system: item.system, systemName: item.systemName,
      task: item.task, everyMonths: item.everyMonths, source: closing.serviceProgramSource,
    }] : [];
  }).sort((x, y) => x.date.localeCompare(y.date) || x.task.localeCompare(y.task));
  const yearOneEndsOn = addMonthsYmd(closing.closingDate, 12);
  const warranty = {
    program: 'Standard 1-2-10 builder warranty',
    coverages: (Object.keys(COVERAGE_TIERS) as ClaimCoverageGroup[]).map((group) => {
      const tier = COVERAGE_TIERS[group];
      const expiresOn = addYearsYmd(closing.closingDate, tier.years);
      return { group, component: tier.component, years: tier.years, startsOn: closing.closingDate, expiresOn, activeOn: from >= closing.closingDate && from < expiresOn };
    }),
    walks: [
      { kind: 'move_in_punch', name: 'Move-in walk-through + punch list', dueOn: closing.closingDate },
      { kind: 'final_warranty', name: 'Final warranty walk (11.5 months)', dueOn: addDaysYmd(yearOneEndsOn, -30), yearOneEndsOn },
    ],
  };
  return {
    lotId: lot.id, projectId: lot.projectId, mode: 'own' as const,
    closing: { closingDate: closing.closingDate, recordedBy: closing.recordedBy, recordedAt: closing.recordedAt, serviceProgramSource: closing.serviceProgramSource },
    note: null, serviceCalendar, warranty, claims: (lot.claims ?? []).map(homeownerClaimView),
  };
}

// ---------- Claims on the lot record (§3.7) ----------
export function fileClaim(db: DB, lot: LotRecord, o: { category?: string; description?: string }, actor: string, actorName: string): HomeownerClaim {
  if (!actorName?.trim()) throw new HttpError(400, 'spine: filing a claim must name the homeowner filing it');
  if (!o.category?.trim()) throw new HttpError(400, 'spine: a claim needs its category');
  if (!o.description?.trim()) throw new HttpError(400, 'spine: a claim needs its description in the homeowner’s words');
  if (!lot.closing) throw new HttpError(409, 'not_closed — claims open at closing, when the window pivots to own; this lot has no closing on record');
  const cl: HomeownerClaim = {
    id: newId('clm'), lotId: lot.id, category: String(o.category), description: String(o.description).slice(0, 2000),
    state: 'filed', filedBy: actorName, filedAt: now(), coverage: null, decision: null, dispatch: null, verification: null, closedAt: null,
  };
  lot.claims = [...(lot.claims ?? []), cl];
  saveLot(db, lot);
  appendEvent(db, { type: 'claim_filed', lotId: lot.id, claimId: cl.id, category: cl.category, by: actorName }, actor);
  return cl;
}

const claimOn = (lot: LotRecord, claimId: string): HomeownerClaim => {
  const cl = (lot.claims ?? []).find((x) => x.id === claimId);
  if (!cl) throw new HttpError(404, 'spine: claim not found on this lot');
  return cl;
};

// The coverage check runs FIRST (§3.7): against the claim's 1-2-10 tier
// window drawn from the closing date. Until it completes, no decision can
// be made — decideClaim refuses while coverage is null.
export function runClaimCoverageCheck(db: DB, lot: LotRecord, claimId: string, o: { asOf?: string }, actor: string, actorName: string): HomeownerClaim {
  if (!actorName?.trim()) throw new HttpError(400, 'spine: the coverage check must name the human running it');
  const cl = claimOn(lot, claimId);
  if (cl.state !== 'filed') throw new HttpError(409, `spine: this claim is already ${cl.state} — the coverage check runs once, first`);
  const closing = lot.closing!;
  const asOf = isYmd(o.asOf) ? String(o.asOf) : now().slice(0, 10);
  const group = claimCoverageGroup(cl.category);
  const tier = COVERAGE_TIERS[group];
  const windowEndsOn = addYearsYmd(closing.closingDate, tier.years);
  const covered = asOf >= closing.closingDate && asOf < windowEndsOn;
  cl.coverage = {
    covered, group, component: tier.component, windowStartsOn: closing.closingDate, windowEndsOn,
    checkedBy: actorName, checkedAt: now(), asOf,
    reason: covered ? null : `Filed ${asOf} — outside the ${tier.component} coverage window (${closing.closingDate} to ${windowEndsOn}).`,
  };
  saveLot(db, lot);
  appendEvent(db, { type: 'claim_coverage_checked', lotId: lot.id, claimId: cl.id, covered, group, by: actorName }, actor);
  return cl;
}

export function decideClaim(db: DB, lot: LotRecord, claimId: string, o: { decision?: string; note?: string | null }, actor: string, actorName: string): HomeownerClaim {
  if (!actorName?.trim()) throw new HttpError(400, 'spine: a claim decision must name the human deciding it');
  if (o.decision !== 'approved' && o.decision !== 'denied') throw new HttpError(400, "spine: a claim decision must be 'approved' or 'denied'");
  const cl = claimOn(lot, claimId);
  // Coverage check FIRST (§3.7): a decision attempted before the check
  // completes is rejected — the claim cannot be decided yet.
  if (!cl.coverage) throw new HttpError(409, 'coverage_check_required — the coverage check runs first; a claim cannot be decided before the check completes');
  if (cl.state !== 'filed') throw new HttpError(409, `spine: this claim is already ${cl.state} — the decision is final`);
  cl.decision = { decision: o.decision, note: o.note ? String(o.note).slice(0, 1000) : null, by: actorName, at: now() };
  cl.state = o.decision;
  saveLot(db, lot);
  appendEvent(db, { type: 'claim_decided', lotId: lot.id, claimId: cl.id, decision: o.decision, by: actorName }, actor);
  return cl;
}

export function dispatchClaim(db: DB, lot: LotRecord, claimId: string, o: { vendorTenantId?: string; priceCents?: number }, actor: string, actorName: string): HomeownerClaim {
  if (!actorName?.trim()) throw new HttpError(400, 'spine: a dispatch must name the human dispatching it');
  const cl = claimOn(lot, claimId);
  if (cl.state !== 'approved') throw new HttpError(409, `spine: only an approved claim can be dispatched — this claim is ${cl.state}`);
  if (!Number.isSafeInteger(o.priceCents) || (o.priceCents as number) <= 0) throw new HttpError(400, 'spine: a dispatch needs the agreed price (priceCents, whole cents) — the builder’s/trade’s number, never a platform price');
  const vendor = one(db, "SELECT name FROM tenants WHERE id = ? AND kind IN ('sub','vendor','supplier')", String(o.vendorTenantId ?? ''));
  if (!vendor) throw new HttpError(400, 'spine: no vendor record for that trade — dispatch goes to a plugged-in trade on file (29-vendors first)');
  const priceCents = o.priceCents as number;
  const platformShareCents = Math.round((priceCents * CLAIM_ROYALTY_BPS) / 10_000);
  cl.dispatch = {
    vendorTenantId: String(o.vendorTenantId), vendorName: vendor.name ?? null,
    service: CLAIM_SERVICE_FOR_CATEGORY[cl.category] ?? 'maintenance_general',
    priceCents, royaltyBps: CLAIM_ROYALTY_BPS, platformShareCents,
    vendorShareCents: priceCents - platformShareCents, dispatchedBy: actorName, dispatchedAt: now(),
  };
  cl.state = 'dispatched';
  saveLot(db, lot);
  appendEvent(db, { type: 'claim_dispatched', lotId: lot.id, claimId: cl.id, vendorTenantId: cl.dispatch.vendorTenantId, priceCents, by: actorName }, actor);
  return cl;
}

// The homeowner verifies completion — a confirmation-class action, so it
// goes through the portal-only receipt gate (ruling 3) — and ONLY that
// verification closes the claim. Nobody closes a claim on the owner's
// house but the owner (§3.7).
export function verifyClaim(db: DB, lot: LotRecord, claimId: string, o: { channel?: string; note?: string | null }, actor: string, actorName: string): HomeownerClaim {
  try { assertReceiptChannel(o.channel ?? 'portal'); }
  catch (e: any) { throw new HttpError(400, e.message); }
  if (!actorName?.trim()) throw new HttpError(400, 'spine: verifying a claim must name the homeowner verifying it');
  const cl = claimOn(lot, claimId);
  if (cl.state !== 'dispatched') throw new HttpError(409, `spine: a claim cannot close before the homeowner verifies the finished work — this claim is ${cl.state}, not out with a trade`);
  cl.verification = { verifiedBy: actorName, at: now(), note: o.note ? String(o.note).slice(0, 1000) : null };
  cl.state = 'closed'; cl.closedAt = now();
  saveLot(db, lot);
  appendEvent(db, { type: 'claim_verified', lotId: lot.id, claimId: cl.id, by: actorName }, actor);
  appendEvent(db, { type: 'claim_closed', lotId: lot.id, claimId: cl.id, by: actorName }, actor);
  return cl;
}

export function lotByClaim(db: DB, claimId: string): LotRecord | null {
  return all(db, 'SELECT * FROM spine_lots ORDER BY created_at').map(hydrate)
    .find((l) => (l.claims ?? []).some((cl) => cl.id === claimId)) ?? null;
}

// ---------- The Home Record lifetime view (design §3.8) ----------
// A read projection of the lot record's accumulated history — land,
// permit, verified build history, draws/payments, warranty claims and
// service — in owner language, chronological, built from the spine event
// chain + the record's own data. No new store: module 19's hash-chained
// home record stays its own surface; this is the homeowner's window onto
// what THIS lot record accumulated.
const HOME_RECORD_TITLES: Record<string, (e: any) => string> = {
  cap_set: () => 'Your budget was set from your proven money.',
  land_checked: () => 'Your lot was checked — zoning, flood zone and buildable size.',
  design_ready: () => 'Your plans and renderings were ready.',
  permit_issued: () => 'Your permit was issued — Day 0 of the build.',
  loan_approved: () => 'Your loan was approved.',
  lot_purchased: () => 'Your lot purchase was confirmed.',
  anchor_frozen: () => 'Your Anchor Budget froze — it never restates.',
  evidence_uploaded: () => 'Build evidence was uploaded at your lot.',
  sub_evidence_submitted: () => 'A trade uploaded evidence at your lot.',
  verified: (e) => `Verified progress: ${e.stage} reached ${e.pct}%.`,
  schedule_moved: () => 'Your schedule moved with verified progress.',
  homeowner_selection_recorded: (e) => `A selection was recorded: ${e.name}.`,
  homeowner_selection_status_changed: (e) => `A selection moved to ${e.status}.`,
  homeowner_vpo_proposed: (e) => `A selection change was proposed: ${e.label}.`,
  homeowner_vpo_receipt: (e) => `You answered a selection change: ${e.state}.`,
  homeowner_draw_recorded: (e) => `${e.label} was recorded on your home.`,
  homeowner_draw_state_changed: (e) => `${e.label} moved to ${e.state}.`,
  sub_payment_recorded: () => 'A payment to a trade was recorded against verified work.',
  co_recorded: () => 'Your Certificate of Occupancy was recorded.',
  closing_recorded: () => 'You closed on your home — from here, this record is your ownership history.',
  claim_filed: (e) => `You filed a warranty claim (${e.category}).`,
  claim_coverage_checked: (e) => e.covered ? 'Your claim passed its coverage check.' : 'Your claim was checked against its coverage window.',
  claim_decided: (e) => e.decision === 'approved' ? 'Your claim was approved.' : 'Your claim was decided.',
  claim_dispatched: () => 'A trade was dispatched for your claim.',
  claim_verified: () => 'You verified the claim work was complete.',
  claim_closed: () => 'Your claim was closed.',
};
export function homeownerHomeRecordView(db: DB, lot: LotRecord) {
  const entries = eventsFor(db, lot.id).map((e) => ({
    at: e.at, kind: e.type,
    title: HOME_RECORD_TITLES[e.type]?.(e) ?? e.type.replaceAll('_', ' '),
  }));
  const base = homeownerHeadlineView(lot);
  return {
    lotId: lot.id, projectId: lot.projectId,
    mode: lot.closing ? 'own' as const : 'build' as const,
    headlinePct: base.headlinePct, headlineLabel: 'Verified % complete',
    verifiedHistory: base.stages,
    entries,
    draws: (lot.homeownerDraws ?? []).map((d) => ({ label: d.label, state: d.state, amountCents: d.lines.reduce((s, l) => s + l.amountCents, 0) })),
    payments: (lot.subPayments ?? []).map((p) => ({ amountCents: p.amountCents, sourceDocument: p.sourceDocument, drawLabel: p.drawLabel, recordedAt: p.recordedAt })),
    claims: (lot.claims ?? []).map(homeownerClaimView),
    serviceCalendar: homeownerOwnView(lot).serviceCalendar,
    // The storage ladder (§3.8 / module 15), as data: the record starts on
    // the free tier. No tier is sold or priced here.
    storage: { tierLabel: '5 GB free', note: 'Your Home Record starts on the 5 GB free tier of the storage ladder.' },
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
