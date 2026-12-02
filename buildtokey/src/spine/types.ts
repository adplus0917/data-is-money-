// The Spine — typed contracts (Clean Flow, Miguel Dec 1 2026).
// One lot record. One ledger. Every module reads and writes the same record.
// These types are the contracts the event chains are built on; the persistent
// store lives in ./store.ts, the chains in ./chains.ts, the gates in ./gates.ts.

export type LotId = string & { readonly __brand: 'LotId' };
export type Stage = 'intake' | 'land' | 'design' | 'permit' | 'build'
  | 'verify' | 'lend' | 'cfo' | 'warranty' | 'record';

export type FundingType = 'personal' | 'loan';

export interface Cap {
  readonly amountCents: number;      // proven money — the hard ceiling
  readonly source: 'proof_of_funds' | 'pre_approval_letter';
  readonly setAt: string;            // ISO timestamp
  readonly documentRef: string;      // upload sha256 of the letter / proof
}

export interface IntakeSnapshot {
  readonly side: 1 | 2;              // has lot / looking for lot
  readonly budgetRange: string | null;
  readonly fundingType: FundingType;
  readonly timing: 30 | 60 | 90;
  readonly waiting: boolean;         // WAIT state = intake saved, nothing runs
  readonly constructionBudgetCents?: number | null;
  readonly landBudgetCents?: number | null;
  readonly zipOrAddress?: string | null;
  readonly costPerSqFtCents?: number | null; // the homeowner's OWN planning number — never a platform price
}

export interface Envelope {
  readonly jurisdiction: string | null;
  readonly zoningCode: string | null;
  readonly citation: string | null;
  readonly maxSqFt: number | null;          // physical envelope from Smart Land
  readonly cappedMaxSqFt: number | null;    // after the Cap, when a user-supplied $/sq ft exists
  readonly lotAreaSqFt: number | null;      // from the parcel polygon, never the county area field
  readonly floodZone: string | null;
}

export interface ReferenceSet {
  readonly permitPackageRef: string;
  readonly plansRef: string;
  readonly renderingsRef: string;
  readonly lockedAt: string;         // written at permit ISSUED, never after
}

export type VerifiedFlag = 'mismatch' | 'lien' | 'code_enforcement' | 'stalled' | 'inspection_blocked' | 'permit_blocked' | 'waiver_blocked';

export interface VerifiedPct {
  readonly stage: string;            // the schedule task key this verifies
  readonly pct: number;              // 0-100, written ONLY by the spine verify service (23-proof's writer)
  readonly evidenceRefs: readonly string[];
  readonly flags: readonly VerifiedFlag[];
  readonly updatedAt: string;
}

export interface LotRecord {
  readonly id: LotId;
  readonly tenantId: string;
  readonly projectId: string | null;
  readonly accountId: string | null;
  readonly createdAt: string;
  intake: IntakeSnapshot | null;
  cap?: Cap;
  envelope?: Envelope;
  referenceSet?: ReferenceSet;
  verified: Record<string, VerifiedPct>;
  permittedSqFt?: number | null;     // LOCKED at issuance
  dayZero?: string;                  // permit issued date (YYYY-MM-DD)
  anchorFrozenAt?: string | null;    // written by the LOAN-CLOSE event (Miguel's ruling, Dec 1 9:43 PM) — never by permit issuance
  stage: Stage;
  flags: string[];
}

// One entry per dollar. Never blended. Every dollar names its source document.
export type BudgetGeneration =
  | 'model_estimate' | 'lot_anchor' | 'revised' | 'selling' | 'etc';

export interface LedgerEntry {
  readonly id: string;
  readonly lotId: LotId;
  readonly costCode: { major: string; minor: string };
  readonly generation: BudgetGeneration;
  readonly bucket: 'base' | 'option' | 'variance';  // never blended
  readonly amountCents: number;
  readonly sourceDocument: string;   // invoice | PO | payment ref — REQUIRED, no dollar without one
  readonly postedAt: string;
  readonly immutable: boolean;       // lot_anchor + selling = true
}

export type ChainEvent =
  | { type: 'cap_set'; lotId: LotId; cap: Cap }
  | { type: 'land_checked'; lotId: LotId; envelope: Envelope }
  | { type: 'design_ready'; lotId: LotId; plansRef: string; renderingsRef: string }
  | { type: 'permit_issued'; lotId: LotId; permittedSqFt: number | null; dayZero: string; referenceSet: ReferenceSet }
  | { type: 'evidence_uploaded'; lotId: LotId; stage: string; gpsPin: string; ref: string }
  | { type: 'verified'; lotId: LotId; stage: string; pct: number; flags: readonly string[] }
  | { type: 'schedule_moved'; lotId: LotId; from: string; to: string }
  | { type: 'draw_capped'; lotId: LotId; requestedCents: number; allowedCents: number }
  | { type: 'billing_capped'; lotId: LotId; claimedPct: number; allowedPct: number };
