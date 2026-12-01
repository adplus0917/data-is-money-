// Smart Lend — the lender channel (module 22's channel half).
// TypeScript port of Smart Lend v0.1 (Python/FastAPI reference, 28/28 tests);
// the logic, gates and messages are ported faithfully, including the tests
// that prove them (test/smartlend.test.ts).
//
// THE FLAG SHIPS OFF. The lender channel does not exist for anyone — lender,
// borrower, or public — until two things happen outside this code: counsel
// clears the channel design, and Miguel approves a pilot lender. Only then
// does an operator set LENDER_CHANNEL_ENABLED=1 in the deployment
// environment. Nothing in this file sets it, defaults it on, or works
// around it. While the flag is off, every /api/v1/lend/* endpoint except
// /status refuses with channel_disabled, and the service layer refuses too.
//
// Money belongs to the lender. Every number here is the lender's own
// configuration, a record the platform verified, or arithmetic over the two.
// The platform never invents a rate, a fee, or an approval — and it never
// guesses a project's progress: verified progress % is an INPUT from the
// Build verification module, never something computed from draws.
// Funding here means "the lender approved release through its own rails" —
// disbursement happens lender->borrower, never through the platform.
//
// PILOT-PHASE LENDER PACKAGE SPEC (Miguel, Dec 1 2026) — recorded behavior
// for the pilot-phase lender package view; the channel stays OFF and none
// of this is a live lender feature yet:
//  (a) The lender's package view OPENS with the land: land cost + the
//      uploaded land contract and documents from the customer's intake.
//      Implemented now: IntakeDesk.packageSections() assembles the package
//      in the fixed order land -> design -> permits -> takeoff -> borrower,
//      with the land section first carrying land_cost + land_documents.
//  (b) After Design, the package carries the FULL takeoff, piece by piece,
//      with two presentations: a simplified $/sq ft figure AND a schedule
//      of values split by living-space sq ft vs under-roof sq ft.
//      Implemented now as the pure takeoffPresentations() function over
//      intake inputs (living/under-roof sq ft come from the design/permit
//      record); a missing sq-ft input yields null — never an invented rate.
//  (c) The $/sq ft source is a lender-side CHOICE on the loan:
//      price_source = 'builder' | 'market_ai' (field on the product config
//      and the loan terms). The market_ai value is an INPUT supplied by the
//      market module; this module never invents it — when market_ai is
//      chosen and no market input was supplied, the effective rate is null.

import { createHash } from 'node:crypto';
import { HttpError, type App } from '../../core/http.ts';

// ------------------------------------------------------------------ config
export const LEND_ENV_VAR = 'LENDER_CHANNEL_ENABLED';

export class ChannelDisabled extends Error {
  code = 'channel_disabled';
  constructor() {
    super('lender channel is disabled — counsel gate and Miguel\'s pilot approval are required before it can be enabled');
  }
}

export function channelEnabled(): boolean {
  return (process.env[LEND_ENV_VAR] ?? '0').trim() === '1';
}

export function requireChannel(): void {
  if (!channelEnabled()) throw new ChannelDisabled();
}

// Error taxonomy mirroring the Python package: DrawError -> 400,
// PermissionDenied -> 403, plain Error (ValueError) -> 400, NotFound -> 404.
export class PermissionDenied extends Error {}
export class NotFound extends Error {}

const r2 = (n: number) => Math.round(n * 100) / 100;
const DAY_MS = 86_400_000;
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

// ------------------------------------------------------------------ audit
// Append-only audit log. The lender's gates can be bent — it is their
// money — but never silently. Every override requires a named lender
// officer and a written reason, and it lands here before it takes effect.
// Entries are handed out as copies; the log itself only ever grows.
export interface AuditEntry {
  seq: number;
  at: string;
  actor: string;
  action: string;
  entity: string;
  detail: string;
  officer: string | null;
  reason: string | null;
}

export class AuditLog {
  private _entries: AuditEntry[] = [];

  private _append(actor: string, action: string, entity: string, detail = '', officer: string | null = null, reason: string | null = null): AuditEntry {
    const entry: AuditEntry = {
      seq: this._entries.length + 1,
      at: new Date().toISOString(),
      actor, action, entity, detail, officer, reason,
    };
    this._entries.push(entry);
    return entry;
  }

  record(actor: string, action: string, entity: string, detail = ''): AuditEntry {
    return this._append(actor, action, entity, detail);
  }

  recordOverride(actor: string, action: string, entity: string, officer: string, reason: string, detail = ''): AuditEntry {
    if (!officer || !officer.trim()) throw new Error('a gate override requires a named lender officer');
    if (!reason || !reason.trim()) throw new Error('a gate override requires a written reason');
    return this._append(actor, action, entity, detail, officer, reason);
  }

  get entries(): AuditEntry[] {
    return [...this._entries]; // copy — append-only from outside
  }

  overrides(): AuditEntry[] {
    return this._entries.filter((e) => e.officer !== null);
  }
}

// ------------------------------------------------------------------ models
export type LenderStatus = 'APPLIED' | 'UNDER_REVIEW' | 'APPROVED_TEST' | 'ACTIVE' | 'SUSPENDED';
export type CapitalType = 'balance_sheet' | 'fund' | 'correspondent';
export type ProductType = 'fix_and_flip' | 'ground_up' | 'bridge' | 'build_to_rent' | 'dscr';
export type InspectionMode = 'field' | 'virtual' | 'both';
export type DecisionState = 'RECEIVED' | 'IN_REVIEW' | 'TERM_SHEET_ISSUED' | 'APPROVED' | 'DECLINED' | 'CLOSED' | 'PAID_OFF';
export type DrawState = 'DRAFT' | 'SUBMITTED' | 'EVIDENCE_CHECK' | 'INSPECTION' | 'LENDER_REVIEW' | 'APPROVED' | 'FUNDED' | 'REJECTED';

export interface BudgetLine {
  line_id: string;
  description: string;
  amount: number;
  permitted_sqft_share?: number | null;
}

export interface EvidencePack {
  walk360_ref: string | null;
  gps_media_refs: string[];
  invoice_refs: string[];
  lien_waiver_refs: string[];
}

export const emptyEvidence = (): EvidencePack => ({ walk360_ref: null, gps_media_refs: [], invoice_refs: [], lien_waiver_refs: [] });

export function evidenceMissing(pack: EvidencePack): string[] {
  const missing: string[] = [];
  if (!pack.walk360_ref) missing.push('walk360');
  if (!pack.gps_media_refs?.length) missing.push('gps_media');
  if (!pack.invoice_refs?.length) missing.push('invoices');
  if (!pack.lien_waiver_refs?.length) missing.push('lien_waivers');
  return missing;
}

// ------------------------------------------------------------------ lenders
// Status ladder: APPLIED -> UNDER_REVIEW -> APPROVED_TEST -> ACTIVE.
// Only a BuildToKey admin can move a lender to ACTIVE, and only with the
// counsel gate explicitly cleared — both are checked in code, not in policy.
export const ADMIN_ROLE = 'buildtokey_admin';

export interface Lender {
  id: string;
  legal_name: string;
  nmls_id: string | null;
  licenses: Record<string, string>; // state -> license no.
  footprint_states: string[];
  capital_type: CapitalType;
  servicing_model: string; // or the named third-party servicer
  contacts: Record<string, string>; // credit / draw_desk / servicing
  status: LenderStatus;
}

export const newLender = (o: Partial<Lender> & { id: string; legal_name: string }): Lender => ({
  nmls_id: null, licenses: {}, footprint_states: [], capital_type: 'balance_sheet',
  servicing_model: 'in-house', contacts: {}, status: 'APPLIED', ...o,
});

export class LenderRegistry {
  private _lenders = new Map<string, Lender>();
  private _audit: AuditLog;
  constructor(audit: AuditLog) { this._audit = audit; }

  apply(lender: Lender): Lender {
    requireChannel();
    if (this._lenders.has(lender.id)) throw new Error(`lender ${lender.id} already registered`);
    lender.status = 'APPLIED';
    this._lenders.set(lender.id, lender);
    this._audit.record(lender.id, 'lender.apply', lender.id, lender.legal_name);
    return lender;
  }

  get(lenderId: string): Lender {
    const l = this._lenders.get(lenderId);
    if (!l) throw new NotFound(`'${lenderId}'`);
    return l;
  }

  beginReview(lenderId: string): Lender {
    requireChannel();
    const lender = this.get(lenderId);
    if (lender.status !== 'APPLIED') throw new Error(`cannot review a lender in state ${lender.status}`);
    lender.status = 'UNDER_REVIEW';
    this._audit.record('buildtokey', 'lender.review_started', lenderId);
    return lender;
  }

  approveTest(lenderId: string): Lender {
    // Approved for TEST MODE only. Test mode is not lending.
    requireChannel();
    const lender = this.get(lenderId);
    if (lender.status !== 'UNDER_REVIEW') throw new Error(`cannot test-approve a lender in state ${lender.status}`);
    const missing = lender.footprint_states.filter((s) => !(s in lender.licenses));
    if (missing.length) throw new Error(`licenses not on file for footprint states: ${missing.join(', ')}`);
    lender.status = 'APPROVED_TEST';
    this._audit.record('buildtokey', 'lender.approved_test', lenderId);
    return lender;
  }

  activate(lenderId: string, actorRole: string, counselCleared: boolean): Lender {
    // The last gate in the system. Admin-only, counsel-gated.
    requireChannel();
    if (actorRole !== ADMIN_ROLE) throw new PermissionDenied('only a BuildToKey admin can activate a lender');
    if (!counselCleared) {
      throw new PermissionDenied('counsel gate not cleared — the channel design must be reviewed before any lender goes ACTIVE');
    }
    const lender = this.get(lenderId);
    if (lender.status !== 'APPROVED_TEST') throw new Error(`cannot activate a lender in state ${lender.status}`);
    lender.status = 'ACTIVE';
    this._audit.record(actorRole, 'lender.activated', lenderId, 'counsel gate cleared; admin activation');
    return lender;
  }
}

// ------------------------------------------------------------------ products
// Loan product configuration — owned by the lender. The lender sets its own
// states, leverage caps, experience tiers and fees. The platform enforces
// STRUCTURE, never pricing: a product cannot publish without its fee
// schedule and required-document list — the platform never invents numbers.
export interface ExperienceTier {
  min_completed_projects: number;
  max_ltc_pct: number;
  max_ltarv_pct: number;
}

// Pilot-phase spec (c): the $/sq ft source is a lender-side choice — the
// builder-entered price, or the AI market-area average supplied as an
// input by the market module.
export type PriceSource = 'builder' | 'market_ai';

export interface LoanProduct {
  id: string;
  lender_id: string;
  name: string;
  product_type: ProductType;
  price_source: PriceSource;
  states: string[];
  min_loan: number;
  max_loan: number;
  max_ltc_pct: number;
  max_ltarv_pct: number;
  experience_tiers: ExperienceTier[];
  term_months: number[];
  interest_only: boolean;
  holdback_cap_pct: number; // pre-final draws cap (Kiavi pattern ~90%)
  draw_fee: number | null;
  inspection_fee: number | null;
  required_docs: string[];
  inspection_mode: InspectionMode;
  quick_draw_allowed: boolean;
  published: boolean;
}

export const newProduct = (o: Partial<LoanProduct> & { id: string; lender_id: string; name: string; product_type: ProductType }): LoanProduct => ({
  states: [], min_loan: 0, max_loan: 0, max_ltc_pct: 0, max_ltarv_pct: 0,
  experience_tiers: [], term_months: [], interest_only: true, holdback_cap_pct: 90,
  draw_fee: null, inspection_fee: null, required_docs: [], inspection_mode: 'both',
  quick_draw_allowed: false, published: false, price_source: 'builder', ...o,
});

export function publishViolations(product: LoanProduct): string[] {
  const v: string[] = [];
  if (product.draw_fee === null || product.inspection_fee === null) v.push('fee_schedule_incomplete: publish the lender\'s draw and inspection fees');
  if (!product.required_docs.length) v.push('required_docs_missing: the per-draw document checklist cannot be empty');
  if (!product.states.length) v.push('states_missing: a product must name the states it lends in');
  if (product.max_loan <= 0 || product.max_ltc_pct <= 0) v.push('leverage_missing: max loan and max LTC must be set by the lender');
  return v;
}

export class ProductCatalog {
  private _products = new Map<string, LoanProduct>();
  private _audit: AuditLog;
  constructor(audit: AuditLog) { this._audit = audit; }

  add(product: LoanProduct): LoanProduct {
    requireChannel();
    this._products.set(product.id, product);
    return product;
  }

  get(productId: string): LoanProduct {
    const p = this._products.get(productId);
    if (!p) throw new NotFound(`'${productId}'`);
    return p;
  }

  publish(productId: string): LoanProduct {
    requireChannel();
    const product = this.get(productId);
    const violations = publishViolations(product);
    if (violations.length) throw new Error('product cannot publish: ' + violations.join('; '));
    product.published = true;
    this._audit.record(product.lender_id, 'product.published', productId, product.name);
    return product;
  }

  // Best tier the borrower's verified record qualifies for, if any.
  tierFor(product: LoanProduct, completedProjects: number): ExperienceTier | null {
    const eligible = product.experience_tiers.filter((t) => completedProjects >= t.min_completed_projects);
    if (!eligible.length) return null;
    return eligible.reduce((a, b) => (b.min_completed_projects > a.min_completed_projects ? b : a));
  }
}

// ------------------------------------------------------------------ intake
// Application intake fed by the project record — the front-door
// differentiator. The borrower starts from a BuildToKey project, not a
// blank form: one click assembles land verdict + plans + permits + takeoff
// from records the platform already verified, and the lender sees a
// completeness score instead of chasing documents.
export interface LandVerdict {
  parcel_id: string;
  address?: string | null;
  zoning?: string | null;
  flood_zone?: string | null;
  lot_sqft?: number | null;
  permitted_sqft?: number | null; // the sq-ft lock draws against
  coverage_tier?: string | null; // A / B / C / D / UNZONED
  // Pilot-phase spec (a): the package's land section carries the land cost
  // and the uploaded land contract + documents — both are intake INPUTS.
  land_cost?: number | null;
  land_documents?: string[];
}

export interface PermitPackage {
  permit_numbers: string[];
  status?: string | null;
  sealed_docs: string[];
  certificate_of_occupancy: boolean;
}

export interface TakeoffRef {
  budget_lines: BudgetLine[];
  total: number;
}

export interface BorrowerProfile {
  entity_name: string;
  entity_docs: string[];
  completed_projects: number; // verified on-platform history feeds lender tiers
  platform_project_ids: string[];
}

export interface ProjectRecord {
  project_id: string;
  land: LandVerdict | null;
  design_model_version: string | null;
  permits: PermitPackage | null;
  takeoff: TakeoffRef | null;
  borrower: BorrowerProfile | null;
  // Pilot-phase spec (b): sq-ft inputs from the design/permit record, used
  // by the takeoff's two presentations. Inputs only — never derived here.
  living_sqft?: number | null;
  under_roof_sqft?: number | null;
}

// Completeness weights: land and permits carry the feasibility step.
export const SECTION_WEIGHTS: Record<string, number> = { land: 25, design: 15, permits: 25, takeoff: 20, borrower: 15 };

export function scoreRecord(record: ProjectRecord): [number, string[]] {
  const missing: string[] = [];
  let score = 0;
  if (record.land && record.land.permitted_sqft) score += SECTION_WEIGHTS.land;
  else missing.push('land_verdict');
  if (record.design_model_version) score += SECTION_WEIGHTS.design;
  else missing.push('design_model');
  if (record.permits && record.permits.permit_numbers.length) score += SECTION_WEIGHTS.permits;
  else missing.push('permit_package');
  if (record.takeoff && record.takeoff.budget_lines.length) score += SECTION_WEIGHTS.takeoff;
  else missing.push('takeoff_budget');
  if (record.borrower && record.borrower.entity_docs.length) score += SECTION_WEIGHTS.borrower;
  else missing.push('borrower_entity_docs');
  return [score, missing];
}

// Pilot-phase spec (b): the FULL takeoff, piece by piece, in two
// presentations — a simplified $/sq ft figure AND a schedule of values
// split by living-space sq ft vs under-roof sq ft. Pure arithmetic over
// inputs: a missing sq-ft input yields null rates, never an invented one.
export interface TakeoffPresentations {
  total: number;
  simplified_per_sqft: number | null; // total / living sq ft
  schedule_of_values: Array<{
    line_id: string;
    description: string;
    amount: number;
    per_living_sqft: number | null;
    per_under_roof_sqft: number | null;
  }>;
}

export function takeoffPresentations(takeoff: TakeoffRef, livingSqft?: number | null, underRoofSqft?: number | null): TakeoffPresentations {
  const per = (amount: number, sqft?: number | null) => (sqft && sqft > 0 ? r2(amount / sqft) : null);
  return {
    total: takeoff.total,
    simplified_per_sqft: per(takeoff.total, livingSqft),
    schedule_of_values: takeoff.budget_lines.map((l) => ({
      line_id: l.line_id,
      description: l.description,
      amount: l.amount,
      per_living_sqft: per(l.amount, livingSqft),
      per_under_roof_sqft: per(l.amount, underRoofSqft),
    })),
  };
}

// Pilot-phase spec (a): one section of the lender's package view. The
// assembly order is the contract — land first, then design, permits, the
// full takeoff, and the borrower.
export interface PackageSection {
  key: 'land' | 'design' | 'permits' | 'takeoff' | 'borrower';
  title: string;
  land_cost?: number | null;
  land_documents?: string[];
  land?: LandVerdict | null;
  design_model_version?: string | null;
  permits?: PermitPackage | null;
  takeoff?: TakeoffRef | null;
  presentations?: TakeoffPresentations | null;
  borrower?: BorrowerProfile | null;
}

export interface Application {
  id: string;
  lender_id: string;
  product_id: string;
  project_id: string;
  record: ProjectRecord;
  completeness_score: number;
  missing: string[];
  state: DecisionState;
  decline_reason: string | null;
  history: Array<Record<string, unknown>>;
}

// Legal decision-state transitions. DECLINED is reachable from any open
// state and always requires a reason — no black box.
const TRANSITIONS: Record<DecisionState, DecisionState[]> = {
  RECEIVED: ['IN_REVIEW', 'DECLINED'],
  IN_REVIEW: ['TERM_SHEET_ISSUED', 'DECLINED'],
  TERM_SHEET_ISSUED: ['APPROVED', 'DECLINED'],
  APPROVED: ['CLOSED'],
  CLOSED: ['PAID_OFF'],
  DECLINED: [],
  PAID_OFF: [],
};

export class IntakeDesk {
  private _apps = new Map<string, Application>();
  private _audit: AuditLog;
  constructor(audit: AuditLog) { this._audit = audit; }

  submit(appId: string, lenderId: string, productId: string, record: ProjectRecord): Application {
    requireChannel();
    const [score, missing] = scoreRecord(record);
    const app: Application = {
      id: appId, lender_id: lenderId, product_id: productId,
      project_id: record.project_id, record,
      completeness_score: score, missing, state: 'RECEIVED', decline_reason: null,
      history: [{ state: 'RECEIVED', at: new Date().toISOString() }],
    };
    this._apps.set(appId, app);
    this._audit.record(record.borrower ? record.borrower.entity_name : 'borrower',
      'application.submitted', appId,
      `completeness ${Math.trunc(score)}; missing: ${missing.length ? missing.join(', ') : 'none'}`);
    return app;
  }

  get(appId: string): Application {
    const a = this._apps.get(appId);
    if (!a) throw new NotFound(`'${appId}'`);
    return a;
  }

  // Pilot-phase spec (a)+(b): assemble the lender's package view from the
  // record-fed intake. The package OPENS with the land — land cost + the
  // uploaded land contract and documents — then Design, Permits, the full
  // takeoff with its two presentations, and the borrower.
  packageSections(appId: string): PackageSection[] {
    const r = this.get(appId).record;
    return [
      {
        key: 'land', title: 'Land',
        land_cost: r.land?.land_cost ?? null,
        land_documents: r.land?.land_documents ?? [],
        land: r.land,
      },
      { key: 'design', title: 'Design', design_model_version: r.design_model_version },
      { key: 'permits', title: 'Permits', permits: r.permits },
      {
        key: 'takeoff', title: 'Takeoff', takeoff: r.takeoff,
        presentations: r.takeoff ? takeoffPresentations(r.takeoff, r.living_sqft, r.under_roof_sqft) : null,
      },
      { key: 'borrower', title: 'Borrower', borrower: r.borrower },
    ];
  }

  decide(appId: string, newState: DecisionState, reason: string | null = null): Application {
    requireChannel();
    const app = this.get(appId);
    if (!TRANSITIONS[app.state].includes(newState)) {
      throw new Error(`illegal decision transition ${app.state} -> ${newState}`);
    }
    if (newState === 'DECLINED' && !(reason && reason.trim())) {
      throw new Error('a decline requires a reason — the borrower sees it');
    }
    app.state = newState;
    if (newState === 'DECLINED') app.decline_reason = reason;
    app.history.push({ state: newState, at: new Date().toISOString(), reason });
    this._audit.record(app.lender_id, `application.${newState.toLowerCase()}`, appId, reason ?? '');
    return app;
  }
}

// ------------------------------------------------------------------ draws
// The draw engine — draws tied to verified work. The core of the tab, and
// the piece none of the top-10 lender systems has.
//
// Rules encoded here, not written in a policy doc:
//   1. An incomplete evidence pack cannot fund.
//   2. A line cannot be drawn beyond its locked budget, and cumulative draws
//      on a line are capped by VERIFIED completion — front-end loading is
//      arithmetically impossible, not just discouraged.
//   3. Pre-final draws are capped at the product's holdback cap (~90%).
//   4. THE HARD GATE: the final 5% of the holdback releases ONLY with the
//      Certificate of Occupancy on file. This gate is NOT overridable.
//   5. Other gates may be overridden by the lender (their money) only with
//      a named officer + written reason, written to the audit log first.
//
// Money never moves through this code. Funding here means "the lender
// approved release through its own rails" — BuildToKey records the approval
// and the evidence; disbursement happens lender->borrower, never through
// the platform (the Groundfloor segregation lesson).
export class DrawError extends Error {}

export const EPS = 0.01;
export const FINAL_HOLDBACK_PCT = 95.0; // cumulative ceiling until the CO is on file

export interface DrawLineRequest {
  line_id: string;
  pct_complete_claimed: number; // CUMULATIVE % claimed after this draw
}

export interface DrawRequest {
  id: string;
  loan_id: string;
  lines: DrawLineRequest[];
  evidence: EvidencePack;
  is_final: boolean;
  state: DrawState;
  amount: number;
  violations: string[];
  overridden: boolean;
  inspection_required: boolean;
  inspection_done: boolean;
  reject_reason: string | null;
}

// Pilot-phase spec (c): the $/sq ft source is a lender-side choice ON THE
// LOAN. Both candidate values are inputs — the builder-entered price, or
// the market-area average supplied by the market module. This module never
// invents either one.
export interface LoanTerms {
  price_source: PriceSource;
  builder_price_per_sqft?: number | null;
  market_ai_price_per_sqft?: number | null; // input from the market module
}

export class LoanDrawEngine {
  budget = new Map<string, number>();
  holdback: number;
  drawnByLine = new Map<string, number>();
  // Verified completion % per line — an INPUT from inspections / the Build
  // verification module. Never derived from draw amounts.
  verifiedPct = new Map<string, number>();
  coOnFile = false;
  draws = new Map<string, DrawRequest>();
  private _audit: AuditLog;

  loanId: string;
  holdbackCapPct: number;

  terms: LoanTerms | null;

  constructor(
    loanId: string,
    budgetLines: BudgetLine[],
    holdbackCapPct = 90.0,
    audit?: AuditLog,
    terms: LoanTerms | null = null,
  ) {
    this.loanId = loanId;
    this.holdbackCapPct = holdbackCapPct;
    this.terms = terms;
    for (const l of budgetLines) {
      this.budget.set(l.line_id, Number(l.amount));
      this.drawnByLine.set(l.line_id, 0);
      this.verifiedPct.set(l.line_id, 0);
    }
    this.holdback = r2([...this.budget.values()].reduce((a, b) => a + b, 0));
    this._audit = audit ?? new AuditLog();
  }

  get totalDrawn(): number {
    return r2([...this.drawnByLine.values()].reduce((a, b) => a + b, 0));
  }

  // The loan's effective $/sq ft per its price_source choice. market_ai
  // with no market input supplied resolves to null — never invented here.
  effectivePricePerSqft(): number | null {
    if (!this.terms) return null;
    if (this.terms.price_source === 'market_ai') return this.terms.market_ai_price_per_sqft ?? null;
    return this.terms.builder_price_per_sqft ?? null;
  }

  recordVerified(lineId: string, pct: number): void {
    if (!this.budget.has(lineId)) throw new NotFound(`unknown budget line ${lineId}`);
    this.verifiedPct.set(lineId, Math.max(0, Math.min(100, pct)));
  }

  setCoOnFile(present: boolean): void {
    this.coOnFile = present;
  }

  submitDraw(drawId: string, lines: DrawLineRequest[], evidence: EvidencePack,
    isFinal = false, inspectionRequired = false): DrawRequest {
    requireChannel();
    const violations: string[] = [];
    for (const m of evidenceMissing(evidence)) violations.push(`evidence_incomplete:${m}`);
    let amount = 0;
    for (const req of lines) {
      if (!this.budget.has(req.line_id)) {
        violations.push(`unknown_line:${req.line_id}`);
        continue;
      }
      const budget = this.budget.get(req.line_id)!;
      const claimedCum = r2((req.pct_complete_claimed / 100) * budget);
      if (claimedCum > budget + EPS) violations.push(`exceeds_budget_line:${req.line_id}`);
      const verifiedCap = r2((this.verifiedPct.get(req.line_id)! / 100) * budget);
      if (claimedCum > verifiedCap + EPS) violations.push(`exceeds_verified_completion:${req.line_id}`);
      amount += Math.max(0, claimedCum - this.drawnByLine.get(req.line_id)!);
    }
    amount = r2(amount);
    const cumulativeAfter = r2(this.totalDrawn + amount);
    if (!isFinal && cumulativeAfter > (this.holdbackCapPct / 100) * this.holdback + EPS) {
      violations.push('holdback_cap_exceeded');
    }
    if (cumulativeAfter > (FINAL_HOLDBACK_PCT / 100) * this.holdback + EPS && !this.coOnFile) {
      violations.push('final_5pct_requires_co'); // HARD GATE — see approve()
    }
    const draw: DrawRequest = {
      id: drawId, loan_id: this.loanId, lines, evidence,
      is_final: isFinal, state: 'SUBMITTED', amount,
      violations, overridden: false, inspection_required: inspectionRequired,
      inspection_done: false, reject_reason: null,
    };
    this.draws.set(drawId, draw);
    this._audit.record('borrower', 'draw.submitted', drawId,
      `amount ${amount}; violations: ${violations.length ? violations.join(', ') : 'none'}`);
    return draw;
  }

  getDraw(drawId: string): DrawRequest {
    const d = this.draws.get(drawId);
    if (!d) throw new NotFound(`'${drawId}'`);
    return d;
  }

  beginEvidenceCheck(drawId: string): DrawRequest {
    const draw = this.getDraw(drawId);
    if (draw.state !== 'SUBMITTED') throw new DrawError(`cannot evidence-check a draw in state ${draw.state}`);
    draw.state = draw.inspection_required ? 'INSPECTION' : 'LENDER_REVIEW';
    return draw;
  }

  markInspectionDone(drawId: string): DrawRequest {
    const draw = this.getDraw(drawId);
    if (draw.state !== 'INSPECTION') throw new DrawError(`draw ${drawId} is not awaiting inspection`);
    draw.inspection_done = true;
    // The inspector's verified % supersedes the submission-time check:
    // prune verified-completion violations the inspection has resolved.
    const remaining: string[] = [];
    for (const v of draw.violations) {
      if (v.startsWith('exceeds_verified_completion:')) {
        const lineId = v.split(':').slice(1).join(':');
        const req = draw.lines.find((r) => r.line_id === lineId);
        if (req) {
          const claimed = r2((req.pct_complete_claimed / 100) * this.budget.get(lineId)!);
          const cap = r2((this.verifiedPct.get(lineId)! / 100) * this.budget.get(lineId)!);
          if (claimed <= cap + EPS) continue; // resolved by the inspection
        }
      }
      remaining.push(v);
    }
    draw.violations = remaining;
    draw.state = 'LENDER_REVIEW';
    return draw;
  }

  approve(drawId: string, officer: string, overrideReason: string | null = null): DrawRequest {
    // Lender approval. Gate violations block funding unless overridden by a
    // named officer with a written reason — except the CO gate, which no
    // override can open.
    requireChannel();
    const draw = this.getDraw(drawId);
    if (draw.state !== 'LENDER_REVIEW') throw new DrawError(`cannot approve a draw in state ${draw.state}`);
    if (draw.violations.includes('final_5pct_requires_co')) {
      throw new DrawError('final 5% of the holdback releases only with the Certificate of Occupancy on file — this gate cannot be overridden');
    }
    if (draw.violations.length) {
      if (!overrideReason) {
        throw new DrawError(`draw has gate violations ${draw.violations.join(', ')}; funding it requires a named officer + written override reason`);
      }
      this._audit.recordOverride(officer, 'draw.gate_override', drawId, officer, overrideReason,
        `violations overridden: ${draw.violations.join(', ')}`);
      draw.overridden = true;
    }
    draw.state = 'APPROVED';
    this._audit.record(officer, 'draw.approved', drawId, `amount ${draw.amount}`);
    return draw;
  }

  fund(drawId: string): DrawRequest {
    // Record the lender's release (their rails, their money).
    requireChannel();
    const draw = this.getDraw(drawId);
    if (draw.state !== 'APPROVED') throw new DrawError(`cannot fund a draw in state ${draw.state}`);
    for (const req of draw.lines) {
      const claimedCum = r2((req.pct_complete_claimed / 100) * this.budget.get(req.line_id)!);
      this.drawnByLine.set(req.line_id, Math.max(this.drawnByLine.get(req.line_id)!, claimedCum));
    }
    draw.state = 'FUNDED';
    this._audit.record('lender', 'draw.funded', drawId, `amount ${draw.amount}; cumulative ${this.totalDrawn}`);
    return draw;
  }

  reject(drawId: string, reason: string): DrawRequest {
    const draw = this.getDraw(drawId);
    if (draw.state === 'FUNDED' || draw.state === 'REJECTED') {
      throw new DrawError(`cannot reject a draw in state ${draw.state}`);
    }
    if (!reason || !reason.trim()) throw new Error('a rejection requires a reason');
    draw.state = 'REJECTED';
    draw.reject_reason = reason;
    this._audit.record('lender', 'draw.rejected', drawId, reason);
    return draw;
  }
}

// ------------------------------------------------------------------ inspections
// Ordered from the draw request; FIELD sends a third-party inspector,
// VIRTUAL rests on the platform evidence pack (360 walk + GPS-stamped
// media). Either way, the inspector's reported completion % is what unlocks
// the draw — the borrower's claim never does.
export interface Inspection {
  id: string;
  loan_id: string;
  draw_id: string;
  mode: InspectionMode;
  status: string; // ORDERED -> COMPLETED | FAILED
  report_ref: string | null;
  verified_pct_by_line: Record<string, number>;
}

export class InspectionDesk {
  private _inspections = new Map<string, Inspection>();
  private _engines: Map<string, LoanDrawEngine>;
  private _audit: AuditLog;
  constructor(engines: Map<string, LoanDrawEngine>, audit: AuditLog) {
    this._engines = engines;
    this._audit = audit;
  }

  order(inspectionId: string, loanId: string, drawId: string, mode: InspectionMode): Inspection {
    requireChannel();
    const engine = this._engines.get(loanId);
    if (!engine) throw new NotFound(`'${loanId}'`);
    const draw = engine.getDraw(drawId);
    // Move the draw into INSPECTION via the evidence-check step.
    if (draw.state === 'SUBMITTED') {
      draw.inspection_required = true;
      engine.beginEvidenceCheck(drawId);
    }
    if (draw.state !== 'INSPECTION') {
      throw new Error(`draw ${drawId} is not awaiting inspection (state ${draw.state})`);
    }
    const insp: Inspection = {
      id: inspectionId, loan_id: loanId, draw_id: drawId, mode,
      status: 'ORDERED', report_ref: null, verified_pct_by_line: {},
    };
    this._inspections.set(inspectionId, insp);
    this._audit.record('lender', 'inspection.ordered', inspectionId, `draw ${drawId}; mode ${mode}`);
    return insp;
  }

  complete(inspectionId: string, verifiedPctByLine: Record<string, number>, reportRef: string): Inspection {
    // The inspector reports ACTUAL completion per line. Those numbers —
    // not the borrower's claim — become the verified caps in the engine.
    requireChannel();
    const insp = this.get(inspectionId);
    const engine = this._engines.get(insp.loan_id)!;
    for (const [lineId, pct] of Object.entries(verifiedPctByLine)) engine.recordVerified(lineId, pct);
    insp.verified_pct_by_line = { ...verifiedPctByLine };
    insp.report_ref = reportRef;
    insp.status = 'COMPLETED';
    engine.markInspectionDone(insp.draw_id);
    this._audit.record('inspector', 'inspection.completed', inspectionId,
      `report ${reportRef}; verified ${JSON.stringify(verifiedPctByLine)}`);
    return insp;
  }

  get(inspectionId: string): Inspection {
    const i = this._inspections.get(inspectionId);
    if (!i) throw new NotFound(`'${inspectionId}'`);
    return i;
  }
}

// ------------------------------------------------------------------ vault
// Per-loan document vault. Seeded at intake, appended at every step, never
// edited in place — a correction is a new version. Every document carries
// uploader, timestamp, and a content hash. Insurance certificates carry an
// expiry, and an insurance lapse surfaces here before it pauses draws.
export interface VaultDoc {
  id: string;
  loan_id: string;
  name: string;
  doc_type: string; // application | permit | insurance_cert | inspection_report | lien_waiver | co | payoff ...
  version: number;
  sha256: string;
  uploaded_by: string;
  uploaded_at: string;
  expires_on: string | null; // YYYY-MM-DD
}

export class LoanVault {
  private _docs: VaultDoc[] = [];
  private _seq = 0;

  add(loanId: string, name: string, docType: string, content: Buffer | string,
    uploadedBy: string, expiresOn: string | null = null): VaultDoc {
    this._seq += 1;
    const version = 1 + this._docs.filter((d) => d.loan_id === loanId && d.name === name).length;
    const doc: VaultDoc = {
      id: `doc-${this._seq}`, loan_id: loanId, name, doc_type: docType,
      version, sha256: createHash('sha256').update(content).digest('hex'),
      uploaded_by: uploadedBy, uploaded_at: new Date().toISOString(),
      expires_on: expiresOn,
    };
    this._docs.push(doc);
    return doc;
  }

  documents(loanId: string): VaultDoc[] {
    return this._docs.filter((d) => d.loan_id === loanId);
  }

  insuranceAlerts(asOf: string, withinDays = 30): VaultDoc[] {
    // Insurance certs expired or expiring within the window, all loans.
    const horizon = addDays(asOf, withinDays);
    return this._docs.filter((d) =>
      d.doc_type === 'insurance_cert' && d.expires_on !== null && d.expires_on <= horizon);
  }
}

// ------------------------------------------------------------------ servicing
// Servicing and payoff views. Arithmetic only: the interest rate is the
// LENDER's number, passed in from the loan terms. Interest accrues on drawn
// funds only. The platform keeps the ledger view; payments themselves move
// on the lender's rails.
export interface Payment {
  at: string;
  amount: number;
  kind: string; // interest | principal | fee
}

export interface ExtensionRequest {
  months: number;
  state: string; // REQUESTED -> APPROVED | DENIED
  reason: string | null;
}

export class ServicingView {
  payments: Payment[] = [];
  extensions: ExtensionRequest[] = [];

  loanId: string;
  commitment: number;
  annualRatePct: number; // the lender's rate — display/math only
  maturityDate: string; // YYYY-MM-DD
  private _engine: LoanDrawEngine;
  private _audit: AuditLog;

  constructor(
    loanId: string,
    commitment: number,
    annualRatePct: number,
    maturityDate: string,
    engine: LoanDrawEngine,
    audit: AuditLog,
  ) {
    this.loanId = loanId;
    this.commitment = commitment;
    this.annualRatePct = annualRatePct;
    this.maturityDate = maturityDate;
    this._engine = engine;
    this._audit = audit;
  }

  get drawn(): number {
    return this._engine.totalDrawn;
  }

  get remainingHoldback(): number {
    return r2(this._engine.holdback - this._engine.totalDrawn);
  }

  accruedInterest(days: number): number {
    // Simple interest on drawn funds only. Undrawn money accrues nothing.
    return r2((this.drawn * this.annualRatePct / 100) * days / 365);
  }

  recordPayment(at: string, amount: number, kind = 'interest'): Payment {
    requireChannel();
    const payment: Payment = { at, amount, kind };
    this.payments.push(payment);
    this._audit.record('servicing', 'payment.recorded', this.loanId, `${kind} ${amount} on ${at}`);
    return payment;
  }

  daysToMaturity(asOf: string): number {
    return daysBetween(asOf, this.maturityDate);
  }

  maturityAlert(asOf: string): string | null {
    // The tightest countdown threshold crossed: '90' / '60' / '30'.
    const days = this.daysToMaturity(asOf);
    for (const threshold of [30, 60, 90]) {
      if (days <= threshold) return String(threshold);
    }
    return null;
  }

  payoffQuote(asOf: string, daysAccrued: number, fees = 0) {
    // Payoff = drawn principal + interest accrued on it + lender fees.
    // The lender issues the binding figure; this is the tab's model of it.
    const interest = this.accruedInterest(daysAccrued);
    const total = r2(this.drawn + interest + fees);
    return {
      loan_id: this.loanId, as_of: asOf,
      principal_drawn: this.drawn, accrued_interest: interest,
      fees, total,
    };
  }

  requestExtension(months: number): ExtensionRequest {
    requireChannel();
    const ext: ExtensionRequest = { months, state: 'REQUESTED', reason: null };
    this.extensions.push(ext);
    this._audit.record('borrower', 'extension.requested', this.loanId, `${months} months`);
    return ext;
  }

  decideExtension(index: number, approve: boolean, reason: string | null = null): ExtensionRequest {
    requireChannel();
    const ext = this.extensions[index];
    if (!ext) throw new NotFound(`extension ${index}`);
    ext.state = approve ? 'APPROVED' : 'DENIED';
    ext.reason = reason;
    this._audit.record('lender', `extension.${ext.state.toLowerCase()}`, this.loanId, reason ?? '');
    return ext;
  }
}

// ------------------------------------------------------------------ portfolio
// Lender portfolio dashboard. The headline feature: each loan's VERIFIED
// PROGRESS % displayed next to its DRAWN %. Verified progress is an input
// from the Build verification module — this module never derives progress
// from draw amounts, because a loan can be 80% drawn and 30% built, and
// that divergence is exactly what the lender needs to see.
export interface LoanHealth {
  loan_id: string;
  lender_id: string;
  committed: number;
  drawn: number;
  verified_progress_pct: number; // INPUT from Build verification. Never computed here.
  status: string;
  maturity_date: string | null;
}

export const drawnPct = (l: LoanHealth): number =>
  (l.committed <= 0 ? 0 : r2((l.drawn / l.committed) * 100));

export class Portfolio {
  private _loans = new Map<string, LoanHealth>();
  divergenceThresholdPts: number;
  constructor(divergenceThresholdPts = 10.0) { this.divergenceThresholdPts = divergenceThresholdPts; }

  add(health: LoanHealth): LoanHealth {
    this._loans.set(health.loan_id, health);
    return health;
  }

  private _flags(loan: LoanHealth): string[] {
    const flags: string[] = [];
    const gap = r2(drawnPct(loan) - loan.verified_progress_pct);
    if (gap > this.divergenceThresholdPts) flags.push('drawn_ahead_of_progress');
    else if (gap < -this.divergenceThresholdPts) flags.push('progress_ahead_of_draws');
    return flags;
  }

  forLender(lenderId: string) {
    const loans = [...this._loans.values()].filter((l) => l.lender_id === lenderId);
    const rows = loans.map((l) => ({
      loan_id: l.loan_id, status: l.status,
      committed: l.committed, drawn: l.drawn,
      drawn_pct: drawnPct(l),
      verified_progress_pct: l.verified_progress_pct,
      flags: this._flags(l),
    }));
    return {
      lender_id: lenderId,
      loan_count: rows.length,
      total_committed: r2(loans.reduce((a, l) => a + l.committed, 0)),
      total_drawn: r2(loans.reduce((a, l) => a + l.drawn, 0)),
      flagged: rows.filter((r) => r.flags.length).length,
      loans: rows,
    };
  }
}

// ------------------------------------------------------------------ facade
// Wiring the lender channel together over in-memory stores (the reference
// implementation's v0.1 posture; the shapes do not change when persisted).
export class SmartLend {
  audit = new AuditLog();
  lenders = new LenderRegistry(this.audit);
  products = new ProductCatalog(this.audit);
  intake = new IntakeDesk(this.audit);
  vault = new LoanVault();
  portfolio = new Portfolio();
  engines = new Map<string, LoanDrawEngine>();
  inspections = new InspectionDesk(this.engines, this.audit);

  openLoan(loanId: string, budgetLines: BudgetLine[], holdbackCapPct = 90.0): LoanDrawEngine {
    // At closing, the approved budget locks and becomes the draw ledger.
    const engine = new LoanDrawEngine(loanId, budgetLines, holdbackCapPct, this.audit);
    this.engines.set(loanId, engine);
    return engine;
  }
}

// ------------------------------------------------------------------ HTTP
// Every lender endpoint sits behind the channel flag. While the flag is
// off, the only thing this API says is the status endpoint's
// channel_enabled: false — the tab does not exist. (The reference API
// carries no auth of its own; the platform adds its normal auth in front
// when the channel is enabled for a pilot.)
function translate(e: unknown): never {
  if (e instanceof ChannelDisabled) throw new HttpError(403, 'channel_disabled');
  if (e instanceof PermissionDenied) throw new HttpError(403, e.message);
  if (e instanceof NotFound) throw new HttpError(404, e.message);
  if (e instanceof DrawError) throw new HttpError(400, e.message);
  if (e instanceof Error) throw new HttpError(400, e.message);
  throw e;
}

export function mountLenderChannel(app: App) {
  const svc = new SmartLend();
  const guarded = (h: (c: any) => unknown) => (c: any) => {
    try {
      requireChannel();
      return h(c);
    } catch (e) {
      translate(e);
    }
  };
  const engineFor = (loanId: string): LoanDrawEngine => {
    const e = svc.engines.get(loanId);
    if (!e) throw new NotFound(`'${loanId}'`);
    return e;
  };

  // -- status: always available, even (especially) while gated off ------
  app.get('/lend/status', 'public', () => ({
    channel_enabled: channelEnabled(),
    note: 'BuildToKey is the platform, never the lender. The channel opens only after counsel clears it and Miguel approves a pilot.',
  }));

  // -- lenders -----------------------------------------------------------
  app.post('/lend/lenders', 'public', guarded((c) => svc.lenders.apply(newLender(c.body))));

  app.post('/lend/lenders/:id/activate', 'public', guarded((c) => {
    const cleared = String(c.headers['x-counsel-cleared'] ?? '').toLowerCase();
    return svc.lenders.activate(c.params[0], String(c.headers['x-actor-role'] ?? ''),
      cleared === 'true' || cleared === '1');
  }));

  // -- products ----------------------------------------------------------
  app.post('/lend/products', 'public', guarded((c) => svc.products.add(newProduct(c.body))));

  app.post('/lend/products/:id/publish', 'public', guarded((c) => svc.products.publish(c.params[0])));

  // -- intake --------------------------------------------------------------
  app.post('/lend/applications', 'public', guarded((c) => {
    const record: ProjectRecord = {
      project_id: c.body.record?.project_id,
      land: c.body.record?.land ?? null,
      design_model_version: c.body.record?.design_model_version ?? null,
      permits: c.body.record?.permits ?? null,
      takeoff: c.body.record?.takeoff ?? null,
      borrower: c.body.record?.borrower ?? null,
    };
    return svc.intake.submit(c.body.app_id, c.body.lender_id, c.body.product_id, record);
  }));

  app.post('/lend/applications/:id/decision', 'public', guarded((c) =>
    svc.intake.decide(c.params[0], c.body.state, c.body.reason ?? null)));

  // -- loans and draws -----------------------------------------------------
  app.post('/lend/loans', 'public', guarded((c) => {
    const lines: BudgetLine[] = (c.body.budget_lines ?? []).map((l: any) => ({
      line_id: l.line_id, description: l.description, amount: l.amount,
      permitted_sqft_share: l.permitted_sqft_share ?? null,
    }));
    const engine = svc.openLoan(c.body.loan_id, lines, c.body.holdback_cap_pct ?? 90.0);
    return { loan_id: engine.loanId, holdback: engine.holdback };
  }));

  app.post('/lend/loans/:id/draws', 'public', guarded((c) => {
    const engine = engineFor(c.params[0]);
    const ev = c.body.evidence ?? {};
    const evidence: EvidencePack = {
      walk360_ref: ev.walk360_ref ?? null,
      gps_media_refs: ev.gps_media_refs ?? [],
      invoice_refs: ev.invoice_refs ?? [],
      lien_waiver_refs: ev.lien_waiver_refs ?? [],
    };
    return engine.submitDraw(c.body.draw_id, c.body.lines ?? [], evidence,
      c.body.is_final ?? false, c.body.inspection_required ?? false);
  }));

  app.post('/lend/loans/:id/draws/:drawId/approve', 'public', guarded((c) => {
    const engine = engineFor(c.params[0]);
    engine.beginEvidenceCheck(c.params[1]);
    return engine.approve(c.params[1], c.body.officer, c.body.override_reason ?? null);
  }));

  app.post('/lend/loans/:id/draws/:drawId/fund', 'public', guarded((c) =>
    engineFor(c.params[0]).fund(c.params[1])));

  // -- portfolio -----------------------------------------------------------
  app.get('/lend/lenders/:id/portfolio', 'public', guarded((c) => svc.portfolio.forLender(c.params[0])));
}
