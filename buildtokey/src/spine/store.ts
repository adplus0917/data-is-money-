// The Spine store — persistent lot records, the append-only ledger, and the
// append-only event log, on the platform's SQLite (node:sqlite, zero deps).
// The ledger and event tables refuse UPDATE/DELETE in the database itself
// (triggers in core/db.ts), so no app bug can rewrite history. The Anchor
// freeze lives here too: the first lot_anchor entry for a lot + cost code is
// final — later money for that line is 'revised', never a new anchor.

import { all, one, run } from '../core/db.ts';
import { HttpError, newId, now } from '../core/http.ts';
import type { ChainEvent, LedgerEntry, LotId, LotRecord, ReferenceSet, StallStatus, VerifiedPct } from './types.ts';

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

// ---------- Verified % (single writer) ----------
// ONLY the spine verify service (chains.ts, acting as 23-proof) may write a
// VerifiedPct. Nothing else in the platform writes verified progress — the
// schedule, the draw cap and the billing cap all READ this one number.
export function writeVerified(db: DB, lot: LotRecord, v: VerifiedPct): LotRecord {
  lot.verified = { ...lot.verified, [v.stage]: v };
  return saveLot(db, lot);
}
