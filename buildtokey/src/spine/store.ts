// The Spine store — persistent lot records, the append-only ledger, and the
// append-only event log, on the platform's SQLite (node:sqlite, zero deps).
// The ledger and event tables refuse UPDATE/DELETE in the database itself
// (triggers in core/db.ts), so no app bug can rewrite history. The Anchor
// freeze lives here too: the first lot_anchor entry for a lot + cost code is
// final — later money for that line is 'revised', never a new anchor.

import { all, one, run } from '../core/db.ts';
import { HttpError, newId, now } from '../core/http.ts';
import type { ChainEvent, LedgerEntry, LotId, LotRecord, ReferenceSet, VerifiedPct } from './types.ts';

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

// ---------- Anchor freeze (loan close, Miguel's ruling Dec 1 9:43 PM) ----------
// The Lot Anchor Budget freezes when the loan (land + construction) is
// approved AND the lot purchase is confirmed — module 39's close stamps this.
// Permit issuance freezes NO money. Once stamped, anchor lines never move
// (postLedger refuses a second anchor for a frozen line regardless).
export function freezeAnchorAtLoanClose(db: DB, lot: LotRecord): LotRecord {
  if (!lot.anchorFrozenAt) { lot.anchorFrozenAt = now(); saveLot(db, lot); }
  return lot;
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
