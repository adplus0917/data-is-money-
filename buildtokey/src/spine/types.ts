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
//  4. STALL WATCH: 15 days no verified activity = issue, 30 = escalated,
//     45 = problem / looks abandoned (see StallStatus). Miguel's one ladder
//     everywhere (standardized Dec 2 2026; the code previously ran 15/20/30).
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

export type FundingType = 'personal' | 'loan' | 'spec'; // 'spec' = a spec house: built to sell later, no buyer, no funding cap (Miguel, Dec 20 2026)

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

// The resettable test workspace (Defect #26 — Tyler Kruse, Dec 11 2026: QA had
// no approved job to test against). ONE synthetic lot per builder tenant,
// flagged with this mark, seeded with an approved job (Anchor frozen, sub
// assignment accepted, PO on file). The mark carries the seeded snapshot:
// reset restores exactly that snapshot, so QA can break the job and put it
// back. A lot without this mark is a real job — reset refuses it, always.
// Defect #26, part 3: the synthetic rental + test-only operations that ride
// the synthetic QA lot. The rental is a labeled synthetic tenancy ON the same
// lot record (never a second database, never a real lease). Test
// notifications are LOGGED on the record with channel 'test_only' — nothing
// is ever sent. Test funding is recorded as test-only entries on the record
// with realMoney=false — it never posts to the real ledger and never moves
// a real dollar (Payments: test-mode only until Miguel picks a processor).
export interface TestRental {
  readonly synthetic: true;
  readonly label: string;
  readonly tenantName: string;        // synthetic QA tenant, not a real person
  readonly monthlyRentCents: number;   // the synthetic tenancy's own number
  readonly depositCents: number;
  readonly leaseStart: string;         // ISO date
  readonly leaseMonths: number;
  readonly status: 'active';
}
export interface TestNotification {
  readonly id: string;
  readonly kind: string;               // e.g. 'rent_reminder' | 'draw_update'
  readonly channel: 'test_only';       // the ONLY channel this facility accepts
  readonly recipientSeat: string;      // a QA seat name, never a real address
  readonly message: string;
  readonly sent: false;                // test-only: logged, never sent
  readonly recordedAt: string;
}
export interface TestFunding {
  readonly id: string;
  readonly label: string;
  readonly amountCents: number;
  readonly sourceDocument: string;     // every dollar names its source, even a test dollar
  readonly realMoney: false;           // test-only: never a ledger posting
  readonly recordedAt: string;
}

export interface TestWorkspaceMark {
  readonly synthetic: true;
  readonly version: number;
  readonly label: string;              // shown wherever the job appears: synthetic, not real
  seededAt: string;
  resetCount: number;
  lastResetAt: string | null;
  snapshot: Record<string, unknown>;   // the seeded lot fields (identity fields excluded)
}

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

// A per-payment lien waiver on a sub assignment (design §2.5). The sim proved
// the gate the hard way (runs 0005–0007, Dec 1): every PAID vendor needs an
// unconditional lien waiver on file, or every draw blocks. The request is
// attached to the payment it unlocks, so neither side can lose track of
// which waiver gates which dollar. The filed waiver lands on the lot record
// as a source document (the ledger's rule: every dollar names its source).
// Conditional-vs-unconditional sequencing by state law is Open Question 4
// for Miguel — until he rules, the strip requests ONE unconditional waiver
// per payment, exactly as the sim's gate enforces.
export type WaiverStatus = 'requested' | 'filed';
export interface SubWaiver {
  readonly id: string;
  readonly lotId: LotId;
  readonly assignmentId: string;
  readonly taskKey: string;
  readonly vendorTenantId: string;
  readonly paymentLabel: string;     // e.g. "Payment #3" — the payment this waiver covers
  readonly paymentCents: number;     // that payment's amount (the sub's own money — §4 own-slice)
  readonly period: string | null;    // the period the payment covers, when stated
  readonly drawLabel: string | null; // e.g. "Draw #4" — the draw this waiver unlocks
  readonly kind: 'unconditional';
  status: WaiverStatus;
  readonly requestedBy: string;      // account id of the builder who requested it
  readonly requestedAt: string;
  waiverRef?: string | null;         // source-document ref of the filed waiver
  filedBy?: string | null;           // the named human who filed it
  filedAt?: string | null;
}

// The sub's payment view against verified % (design §2.6/§2.7). The contract
// is the sub's OWN PO on this lot (26-purchasing): their amount, their scope,
// identified by cost-code NAME — never the job's budget, the Anchor, or
// another trade's money. A VPO (27) issued to them counts toward their total
// only once THEY accept it in the portal (receipt-class action, portal-only).
export interface SubContract {
  readonly id: string;
  readonly lotId: LotId;
  readonly assignmentId: string;
  readonly taskKey: string;
  readonly vendorTenantId: string;
  readonly poNumber: string;
  readonly scope: string;
  readonly costCodeName: string | null; // e.g. "Framing — Labor" (name only, §2.3)
  readonly amountCents: number;
  readonly setBy: string;
  readonly setAt: string;
}
export type VpoState = 'pending' | 'accepted' | 'declined';
export interface SubVpo {
  readonly id: string;
  readonly lotId: LotId;
  readonly assignmentId: string;
  readonly taskKey: string;
  readonly vendorTenantId: string;
  readonly label: string;
  readonly amountCents: number;     // signed: a VPO can add or remove money
  state: VpoState;
  readonly issuedBy: string;
  readonly issuedAt: string;
  receiptBy?: string | null;
  receiptAt?: string | null;
}
// One billing claim against the verified % (27-accounting). The cap is the
// spine's rule, same as chains.ts: billable = min(claimed, verified), and
// ZERO while any verified flag rides the stage. Claimed above billable is
// UNBILLABLE (verdict above_verified_cap) — recorded, never paid. A claim on
// a line already settled pre-permit is rejected forever (ruling 3).
export type BillingVerdict = 'billable' | 'above_verified_cap' | 'already_settled_pre_permit';
export interface SubBillingClaim {
  readonly id: string;
  readonly lotId: LotId;
  readonly assignmentId: string;
  readonly taskKey: string;
  readonly vendorTenantId: string;
  readonly claimedPct: number;
  readonly billablePct: number;
  readonly verdict: BillingVerdict;
  readonly lineKey: string | null;
  readonly claimedBy: string;        // the named human who claimed
  readonly claimedAt: string;
}
// A payment to the sub (27 ledger side, recorded here as the sub-slice
// projection source). Every payment names its source document — no dollar
// without one — and the paid total can never pass the billable cap.
export interface SubPayment {
  readonly id: string;
  readonly lotId: LotId;
  readonly assignmentId: string;
  readonly taskKey: string;
  readonly vendorTenantId: string;
  readonly amountCents: number;
  readonly sourceDocument: string;
  readonly drawLabel: string | null;
  readonly recordedBy: string;
  readonly recordedAt: string;
}
// The sub's slice of a draw (39-lend, §2.7): their amount and the draw's
// state — never the draw total, never other trades' slices. While Gate 1
// stands (lender channel OFF), a lender_review state is DISPLAYED as
// builder_review: the window never pretends a lender saw what it didn't.
export type DrawSliceState = 'submitted' | 'evidence_check' | 'inspection' | 'lender_review' | 'approved' | 'funded';
export interface SubDrawSlice {
  readonly assignmentId: string;
  readonly taskKey: string;
  readonly vendorTenantId: string;
  readonly drawLabel: string;
  readonly amountCents: number;
  readonly state: DrawSliceState;
  readonly updatedBy: string;
  readonly updatedAt: string;
}

// A builder-reported (claimed) % for a stage (design §3.3). It is NEVER the
// headline and never moves money or dates — verification (23) is what
// releases payment. The homeowner window shows it second, labeled, next to
// the verified % so the gap is visible, never smoothed.
export interface BuilderProgressClaim {
  readonly id: string;
  readonly lotId: LotId;
  readonly taskKey: string;
  readonly claimedPct: number;       // 0-100, builder-reported only
  readonly claimedBy: string;        // the named human who reported it
  readonly claimedAt: string;
}
// The completion estimate the homeowner plans around (§3.2). It changes ONLY
// through a recorded change (from → to + plain-words reason) on the event
// chain — no silent date changes, ever.
export interface CompletionEstimate {
  readonly currentDate: string;      // YYYY-MM-DD
  readonly updatedAt: string;
}

// ---------- Homeowner selections + homeowner VPOs (design §3.4) ----------
// A selection lives ON the lot record: name/category, the stage (taskKey) it
// belongs to, its status (selected → ordered → installed — status changes
// are builder-side writes, recorded with the named human who made them),
// and its price effect in cents AS RECORDED by the builder — the platform
// never invents a price (Gate 2). Selections price into the Selling Budget:
// the budget of record is the lot's 'selling' ledger generation plus the
// homeowner VPOs the homeowner has ACCEPTED (§3.4 variance flow).
export type SelectionStatus = 'selected' | 'ordered' | 'installed';
export interface HomeownerSelection {
  readonly id: string;
  readonly lotId: LotId;
  readonly name: string;
  readonly category: string;
  readonly taskKey: string;          // the stage this selection belongs to (stage lock reads verified % by this key)
  status: SelectionStatus;
  readonly priceEffectCents: number; // the builder's own recorded number — never platform-supplied
  readonly recordedBy: string;       // the named human who recorded the selection
  readonly recordedAt: string;
  statusBy?: string | null;          // the named human who last changed the status
  statusAt?: string | null;
}
// A selection change after the Anchor freeze is a Variance via a homeowner
// VPO (27, §3.4): the builder proposes (label, selection ref, signed price
// effect, and the resulting new Selling Budget total computed from the
// lot's existing budget data); it sits PENDING until the homeowner confirms
// in the portal — a receipt-class action (portal-only, ruling 3), named
// human, final on accept/decline, decline needs a reason. A pending VPO
// changes NO budget projection; an accepted one does.
export interface HomeownerVpo {
  readonly id: string;
  readonly lotId: LotId;
  readonly selectionId: string;
  readonly label: string;
  readonly amountCents: number;     // signed price effect of the change
  readonly baseSellingBudgetCents: number;  // the Selling Budget projection when proposed
  readonly newSellingBudgetCents: number;   // base + amountCents — shown BEFORE the homeowner confirms
  state: VpoState;
  readonly issuedBy: string;
  readonly issuedAt: string;
  receiptBy?: string | null;
  receiptAt?: string | null;
  declineReason?: string | null;
}

// ---------- Homeowner draw transparency (design §3.6) ----------
// A draw on the lot, recorded by the builder on the ONE lot record. Its
// lines are checked at record time by the SOV check (ruling 3, chains.ts
// checkDrawLines) and the verdicts are stored WITH the draw, so the
// homeowner sees every rejection and its reason on the line itself —
// a settled-pre-permit line (e.g. the $20K architecture line) can never be
// drawn twice, and the owner sees that, in plain words. The state chain is
// the draw desk's: submitted → evidence_check → inspection → lender_review
// → approved → funded. While Gate 1 stands (lender channel OFF) the
// homeowner window NEVER claims a lender state happened: lender_review is
// displayed as builder_review (the §2.7 honesty rule, mirrored).
export interface HomeownerDrawLine {
  readonly lineId: string;
  readonly lineKey: string | null;
  readonly description: string | null;
  readonly taskKey: string | null;   // the stage this line pays for — claimed vs verified % reads by this key
  readonly amountCents: number;
}
export interface HomeownerDraw {
  readonly id: string;
  readonly lotId: LotId;
  readonly label: string;            // e.g. "Draw #5"
  state: DrawSliceState;
  readonly lines: readonly HomeownerDrawLine[];
  readonly verdicts: readonly DrawLineVerdict[]; // the SOV verdict per line, frozen at record time
  readonly finalHoldback: boolean;   // this draw carries the final 5% — releasable only with the CO in hand
  override: { by: string; reasonCategory: string; at: string } | null; // the homeowner sees that it happened + the category, never the lender log (§3.6)
  readonly recordedBy: string;
  readonly recordedAt: string;
  stateBy?: string | null;
  stateAt?: string | null;
}
// The Certificate of Occupancy on the lot record: the single release
// condition for the final 5% holdback (spine drawCap rule, §3.6).
export interface CertificateOfOccupancy { readonly ref: string; readonly recordedBy: string; readonly recordedAt: string }

// ---------- After closing — the pivot to own (design §3.7/§3.8) ----------
// At closing the homeowner's window pivots from "build" to "own" — same
// sign-in, same lot record. The closing lands ON the lot record with the
// maintenance program's cadence data mirrored onto it at closing (the
// 9-system cadence shape of module 41's SERVICE_TEMPLATES, source named on
// the record) so the service calendar projects from this record alone.
// The warranty program is the Standard 1-2-10 (1 yr workmanship / 2 yr
// systems / 10 yr structural) drawn against the closing date, plus the two
// walks (move-in punch at closing; final walk at closing +12 months −30
// days) — all computed in the projection, never a second store.
export interface ServiceCadenceItem {
  readonly system: string;           // e.g. 'hvac' — one of the 9 preloaded systems
  readonly systemName: string;       // e.g. 'HVAC system'
  readonly task: string;             // e.g. 'Replace air filter'
  readonly everyMonths: number;      // the cadence from module 41's template
}
export interface LotClosing {
  readonly closingDate: string;      // YYYY-MM-DD — every post-closing date derives from this
  readonly recordedBy: string;       // the named human who recorded the closing
  readonly recordedAt: string;
  readonly serviceProgramSource: string; // where the cadence data came from (named, §3.7)
  readonly serviceCadence: readonly ServiceCadenceItem[]; // mirrored onto the record at closing
}

// A warranty/service claim on the lot record (§3.7, via 41's flow): the
// homeowner files → the coverage check runs FIRST (against the 1-2-10
// windows + the closing date) → the builder decides (a decision attempted
// before the check completes is rejected) → dispatch records a trade +
// price → the homeowner verifies completion → the claim closes. The
// marketplace split (SERVICE_ROYALTY_BPS = 3333 semantics: 1/3 platform /
// 2/3 vendor) is recorded ON the record at dispatch; the homeowner
// projection shows only the total price + the vendor's identity, never
// the split (§3.7/§4). Only the lot's bound homeowner files and verifies.
export type ClaimCoverageGroup = 'workmanship' | 'systems' | 'structural';
export type ClaimState = 'filed' | 'approved' | 'denied' | 'dispatched' | 'closed';
export interface ClaimCoverage {
  readonly covered: boolean;
  readonly group: ClaimCoverageGroup;
  readonly component: string;        // the 1-2-10 tier the claim was checked against
  readonly windowStartsOn: string;   // the closing date
  readonly windowEndsOn: string;     // closing + the tier's years
  readonly checkedBy: string;        // the named human who ran the check
  readonly checkedAt: string;
  readonly asOf: string;             // the date the check ran against
  readonly reason: string | null;    // plain words when not covered
}
export interface ClaimDispatch {
  readonly vendorTenantId: string;   // the dispatched trade (a vendor record, 29)
  readonly vendorName: string | null;
  readonly service: string;          // the trade service for the claim's category
  readonly priceCents: number;       // the FULL price the homeowner pays — the only price the homeowner sees
  readonly royaltyBps: number;       // SERVICE_ROYALTY_BPS semantics (3333) — record-side only, never in the homeowner projection
  readonly platformShareCents: number; // record-side only — never in the homeowner projection
  readonly vendorShareCents: number;   // record-side only — never in the homeowner projection
  readonly dispatchedBy: string;
  readonly dispatchedAt: string;
}
export interface HomeownerClaim {
  readonly id: string;
  readonly lotId: LotId;
  readonly category: string;
  readonly description: string;
  state: ClaimState;
  readonly filedBy: string;          // the named homeowner who filed it
  readonly filedAt: string;
  coverage?: ClaimCoverage | null;
  decision?: { decision: 'approved' | 'denied'; note: string | null; by: string; at: string } | null;
  dispatch?: ClaimDispatch | null;
  verification?: { verifiedBy: string; at: string; note: string | null } | null;
  closedAt?: string | null;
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
  waivers?: SubWaiver[];             // per-payment lien waivers (§2.5) — on this record, gating the draw they unlock
  contracts?: SubContract[];         // the sub's own PO per assignment (§2.3/§2.6) — their money only
  vpos?: SubVpo[];                   // change orders issued TO a sub (§2.3) — count only once the sub accepts
  billingClaims?: SubBillingClaim[]; // billing claims against the verified % (§2.6) — above the cap = unbillable
  subPayments?: SubPayment[];        // payments to a sub (§2.6) — each names its source document, total capped at billable
  drawSlices?: SubDrawSlice[];       // the sub's slice of a draw (§2.7) — own amount + state only, Gate 1 honest
  progressClaims?: BuilderProgressClaim[]; // builder-reported % per stage (§3.3) — labeled second, never the headline, never pays
  completionEstimate?: CompletionEstimate | null; // the homeowner's completion date (§3.2) — changes only as recorded events
  selections?: HomeownerSelection[];     // the homeowner's selections (§3.4) — builder-recorded price effects, status fed by builder-side writes
  homeownerVpos?: HomeownerVpo[];        // selection-change variances (§3.4) — count toward the Selling Budget only once the homeowner accepts in the portal
  homeownerDraws?: HomeownerDraw[];      // draws on this lot (§3.6) — lines carry their SOV verdicts; the homeowner reads the full draw, the sub only their slice (§2.7)
  coInHand?: CertificateOfOccupancy | null; // the CO — the final 5% holdback releases only with this on the record (§3.6)
  closing?: LotClosing | null;           // the closing (§3.7) — pivots the homeowner window build → own; service cadence mirrored here at closing
  claims?: HomeownerClaim[];             // warranty/service claims (§3.7) — coverage check first, homeowner verifies, split recorded but never shown to the homeowner
  testWorkspace?: TestWorkspaceMark | null; // Defect #26: present ONLY on the synthetic QA lot — reset refuses any lot without this mark
  testRental?: TestRental | null;           // Defect #26 part 3: the synthetic tenancy on the synthetic lot only
  testNotifications?: TestNotification[];   // Defect #26 part 3: test-only notification log (never sent)
  testFunding?: TestFunding[];              // Defect #26 part 3: test-only funding records (never ledger postings, never real money)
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
  // Back-end wiring (Dec 2 2026): a project opened for the customer whose
  // Welcome Hub intake already borned a lot record adopts THAT record (see
  // ensureLotForProject in store.ts) — one lot record, one ledger.
  | { type: 'lot_adopted'; lotId: LotId; projectId: string }
  // The other direction (Defect #42, Dec 20 2026): a wrongly accepted lot
  // is taken OFF the record — envelope unwound, the intake-sync project
  // (when still a draft) removed with it.
  | { type: 'lot_removed'; lotId: LotId; projectId: string | null }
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
  // Lien waivers (§2.5): a request is NOT verified activity and filing one
  // writes no verified % — a waiver only unblocks the draw it gates.
  | { type: 'waiver_requested'; lotId: LotId; waiverId: string; assignmentId: string; paymentLabel: string; drawLabel: string | null }
  | { type: 'waiver_filed'; lotId: LotId; waiverId: string; assignmentId: string; paymentLabel: string; by: string }
  // Payment view (§2.6/§2.7): contract/VPO/billing/payment/draw-slice events.
  // None of these is verified activity; none writes a verified %.
  | { type: 'sub_contract_set'; lotId: LotId; assignmentId: string; poNumber: string; amountCents: number }
  | { type: 'sub_vpo_issued'; lotId: LotId; vpoId: string; assignmentId: string; label: string; amountCents: number }
  | { type: 'sub_vpo_receipt'; lotId: LotId; vpoId: string; assignmentId: string; state: VpoState; by: string }
  | { type: 'sub_billing_claimed'; lotId: LotId; assignmentId: string; claimedPct: number; billablePct: number; verdict: BillingVerdict }
  | { type: 'sub_payment_recorded'; lotId: LotId; assignmentId: string; paymentId: string; amountCents: number; drawLabel: string | null }
  | { type: 'sub_draw_slice_set'; lotId: LotId; assignmentId: string; drawLabel: string; amountCents: number; state: DrawSliceState }
  // Homeowner progress (§3.2/§3.3): a builder claim is NOT verified activity
  // and writes no verified %; an estimate change is a timeline fact the
  // homeowner sees in plain words — it moves no schedule task by itself.
  | { type: 'builder_progress_claimed'; lotId: LotId; taskKey: string; claimedPct: number; by: string }
  | { type: 'completion_estimate_changed'; lotId: LotId; fromDate: string | null; toDate: string; reason: string | null }
  // Homeowner selections (§3.4): recording + status changes are builder-side
  // writes; a homeowner VPO is proposed by the builder and confirmed/declined
  // by the homeowner in the portal only. None of these writes a verified %.
  | { type: 'homeowner_selection_recorded'; lotId: LotId; selectionId: string; name: string; taskKey: string; priceEffectCents: number; by: string }
  | { type: 'homeowner_selection_status_changed'; lotId: LotId; selectionId: string; status: SelectionStatus; by: string }
  | { type: 'homeowner_vpo_proposed'; lotId: LotId; vpoId: string; selectionId: string; label: string; amountCents: number; newSellingBudgetCents: number }
  | { type: 'homeowner_vpo_receipt'; lotId: LotId; vpoId: string; selectionId: string; state: VpoState; by: string }
  // Homeowner draw transparency (§3.6): recording a draw, moving its state
  // and recording the CO write NO verified % — money states are not
  // verified activity; verification stays with 23 alone.
  | { type: 'homeowner_draw_recorded'; lotId: LotId; drawId: string; label: string; amountCents: number; allowedCents: number }
  | { type: 'homeowner_draw_state_changed'; lotId: LotId; drawId: string; label: string; state: DrawSliceState; by: string }
  | { type: 'co_recorded'; lotId: LotId; ref: string; by: string }
  // After closing (§3.7/§3.8): the closing, and the claim chain on the lot
  // record. None of these is verified activity; none writes a verified %.
  | { type: 'closing_recorded'; lotId: LotId; closingDate: string; by: string }
  | { type: 'claim_filed'; lotId: LotId; claimId: string; category: string; by: string }
  | { type: 'claim_coverage_checked'; lotId: LotId; claimId: string; covered: boolean; group: ClaimCoverageGroup; by: string }
  | { type: 'claim_decided'; lotId: LotId; claimId: string; decision: 'approved' | 'denied'; by: string }
  | { type: 'claim_dispatched'; lotId: LotId; claimId: string; vendorTenantId: string; priceCents: number; by: string }
  | { type: 'claim_verified'; lotId: LotId; claimId: string; by: string }
  | { type: 'claim_closed'; lotId: LotId; claimId: string; by: string }
  // Test workspace (Defect #26, Tyler Kruse): seeding/resetting the synthetic
  // QA job. Neither event is verified activity; neither writes a verified %.
  | { type: 'test_workspace_seeded'; lotId: LotId; by: string }
  | { type: 'test_workspace_reset'; lotId: LotId; resetCount: number; by: string }
  | { type: 'stall_flagged'; lotId: LotId; daysSinceVerified: number; state: StallState };
