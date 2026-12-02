// The Spine — typed contracts (Clean Flow, Miguel Dec 1 2026).
// One lot record. One ledger. Every module reads and writes the same record.
// These types are the contracts the event chains are built on; the persistent
// store lives in ./store.ts, the chains in ./chains.ts, the gates in ./gates.ts.
//
// Miguel's rulings recorded in these contracts (Dec 1, 9:43–9:44 PM):
//  1. CAP: the public /land check stays public; the cap is enforced inside
//     the signed-in build flow only (chains.ts intakeToLot).
//  2. ANCHOR FREEZE: at loan approval + lot purchase confirmation — never at
//     permit issuance, never at construction start (see LotRecord.anchorFreeze).
//  3. SOV DRAW CHECK: a draw line already settled pre-permit is rejected, and
//     in the permit phase only structural + civil/drainage engineering is
//     payable (see SettledPrePermit / DrawLineVerdict, chains.ts checkDrawLines).
//  4. STALL WATCH: 15 days no verified activity = issue, 20 = escalated,
//     30 = problem (see StallStatus).
//  5. THE APPROVED AMOUNT IS THE ONLY AMOUNT (Dec 1, ~11:38 PM): the loan
//     decision records approvedLoanCents; the anchor freeze stamps it as the
//     anchor's amount of record; closing refuses any commitment that differs
//     from it, in either direction. The loan is for construction only, and no
//     work starts unless the budget and the construction are approved.
//  Receipts are PORTAL-ONLY (ruling, Dec 1 9:44 PM): trade-message receipt
//  state lives in the platform portal/outbox — no SMS, no email channels
//  (gates.ts assertReceiptChannel). One record, our storage.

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

export type VerifiedFlag = 'mismatch' | 'lien' | 'code_enforcement' | 'stalled' | 'stalled_escalated' | 'stalled_problem' | 'inspection_blocked' | 'permit_blocked' | 'waiver_blocked';

// Stall watch (Miguel's ruling, Dec 1 9:44 PM): 15 days with no verified
// activity = an ISSUE (flag); 20 days = ESCALATED; 30 days = PROBLEM (hardest).
export type StallState = 'ok' | 'issue' | 'escalated' | 'problem';
export interface StallStatus { daysSinceVerified: number; state: StallState; evaluatedAt: string }

// A cost settled with the builder's/owner's own money BEFORE the permit
// (e.g., architecture paid upfront). Recorded on the lot with its source
// document; a draw line matching it can never be drawn again (ruling 3).
export interface SettledPrePermit {
  readonly lineKey: string;          // cost code or line key the payment settles
  readonly amountCents: number;
  readonly sourceDocument: string;
  readonly settledAt: string;
}

// One draw line's verdict under the SOV check (ruling 3).
export interface DrawLineVerdict {
  readonly lineId: string;
  readonly allowed: boolean;
  readonly reason: 'ok' | 'already_settled_pre_permit' | 'permit_phase_not_payable';
}

export interface VerifiedPct {
  readonly stage: string;            // the schedule task key this verifies
  readonly pct: number;              // 0-100, written ONLY by the spine verify service (23-proof's writer)
  readonly evidenceRefs: readonly string[];
  readonly flags: readonly VerifiedFlag[];
  readonly updatedAt: string;
}

// ---------- The other side of the fence (design, Dec 1 2026) ----------
// A sub is connected PER LOT, PER STAGE ASSIGNMENT. The assignment lives on
// the ONE lot record (never a second database); it is what grants the sub a
// window into that lot. Receipt state is the scheduling state machine
// (sent → received → accepted / declined / counter_proposed) and lives in
// the PORTAL ONLY (ruling 3). A stage is not "staffed" until the assigned
// sub has ACCEPTED in the portal. Revocation closes write access at once;
// the sub keeps read access to their own submissions and payment state.
export type AssignmentReceiptState = 'sent' | 'received' | 'accepted' | 'declined' | 'counter_proposed' | 'revoked';
export interface SubAssignment {
  readonly id: string;
  readonly lotId: LotId;
  readonly taskKey: string;          // the schedule stage/task this assignment staffs
  readonly vendorTenantId: string;   // the sub company's tenant (module 29 identity)
  readonly vendorAccountId: string | null; // the named human, when known
  readonly assignedBy: string;       // account id of the builder who assigned
  readonly assignedAt: string;
  receiptState: AssignmentReceiptState;
  receiptBy?: string | null;         // named human who last acted in the portal
  receiptAt?: string | null;
  declineReason?: string | null;     // free text on decline / counter-proposal
}

// The lot's GPS pin (written by Smart Land, module 01, via the builder-side
// route in module 42). Sub evidence is checked against this pin (§2.4).
export interface LotPin { readonly lat: number; readonly lon: number }

// One piece of evidence a sub submitted from their window (§2.4). It lives ON
// the lot record; it is stored even when it cannot count (no pin), and it
// NEVER writes a verified % — verification stays with 23 via verifyStage /
// the spine verify service alone. Outcome states mirror the design:
// received → in QC → matched / mismatch flagged; no_pin is terminal for
// counting purposes until the sub re-takes it at the job.
export type EvidencePinStatus = 'pinned' | 'no_pin' | 'mismatch';
export type EvidenceOutcome = 'received' | 'in_qc' | 'matched' | 'mismatch_flagged' | 'no_pin';
export interface SubEvidence {
  readonly id: string;
  readonly lotId: LotId;
  readonly assignmentId: string;
  readonly taskKey: string;
  readonly vendorTenantId: string;
  readonly kind: 'photo' | '360_capture' | 'walkthrough_video';
  readonly ref: string;              // content ref (sha256 / blob ref) of the upload
  readonly gps: { lat: number; lon: number } | null;
  readonly pinStatus: EvidencePinStatus;
  outcome: EvidenceOutcome;          // advances received → in_qc → matched / mismatch_flagged (bridge, 13→23)
  readonly distanceM: number | null; // from the lot pin, when both are known
  readonly submittedBy: string;      // the named human who submitted it
  readonly submittedAt: string;
  qcBy?: string | null;              // the named SECOND person who ran QC / the reference-set match (13→23)
  qcAt?: string | null;
  qcNote?: string | null;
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
  // Anchor freeze (Miguel's ruling, Dec 1 9:43 PM): the Lot Anchor Budget
  // freezes when the loan (land + construction) is APPROVED **and** the lot
  // purchase is CONFIRMED — both events, in either order. Permit issuance
  // freezes NO money; it fires only Day 0, the permitted-sq-ft lock, and the
  // reference-set lock.
  anchorFreeze?: { loanApprovedAt: string | null; lotPurchasedAt: string | null; approvedLoanCents: number | null };
  anchorFrozenAt?: string | null;    // set when BOTH anchorFreeze events exist
  anchorAmountCents?: number | null; // the anchor's amount of record, stamped at the freeze: the approved loan amount (Miguel's ruling, Dec 1 ~11:38 PM — the approved amount is the ONLY amount; everyone works from the same number)
  settledPrePermit?: SettledPrePermit[];
  assignments?: SubAssignment[];     // the other side of the fence: per-lot sub assignments (design, Dec 1 2026)
  pin?: LotPin | null;               // the lot's GPS pin (Smart Land, module 01) — sub evidence checks against it
  evidence?: SubEvidence[];          // sub-submitted evidence (§2.4) — stored on this record, never a second store
  stall?: StallStatus;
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
  | { type: 'billing_capped'; lotId: LotId; claimedPct: number; allowedPct: number }
  // The anchor-freeze pair (ruling 2): the freeze fires when both exist.
  | { type: 'loan_approved'; lotId: LotId; applicationId: string; approvedLoanCents: number }
  | { type: 'lot_purchased'; lotId: LotId; sourceDocument: string }
  | { type: 'anchor_frozen'; lotId: LotId; frozenAt: string; approvedLoanCents: number | null }
  // SOV draw check (ruling 3) + stall watch (ruling 4).
  | { type: 'draw_line_rejected'; lotId: LotId; lineId: string; reason: string }
  // The other side of the fence: assignment + its portal receipt state.
  | { type: 'assignment_created'; lotId: LotId; assignmentId: string; taskKey: string; vendorTenantId: string }
  | { type: 'assignment_receipt'; lotId: LotId; assignmentId: string; state: AssignmentReceiptState; by: string }
  // Sub evidence (§2.4): a submission is NOT verified activity — the stall
  // clock restarts on verification, never on an upload alone (design §2.8).
  | { type: 'lot_pin_set'; lotId: LotId; lat: number; lon: number }
  | { type: 'sub_evidence_submitted'; lotId: LotId; assignmentId: string; evidenceId: string; pinStatus: EvidencePinStatus; outcome: EvidenceOutcome }
  // The verification bridge (13→23): QC + reference-set match on pinned sub
  // evidence, then the ONE verified % writer. A bridge run is verified
  // activity (it writes a 'verified' event too); a QC step alone is not.
  | { type: 'sub_evidence_qc'; lotId: LotId; evidenceId: string; taskKey: string; outcome: EvidenceOutcome; by: string }
  | { type: 'stall_flagged'; lotId: LotId; daysSinceVerified: number; state: StallState };
