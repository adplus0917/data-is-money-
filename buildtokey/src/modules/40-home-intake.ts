// 40 — Homeowner intake: the Welcome Hub homeowner journey (Miguel, Dec 1 2026).
//
// Has-a-lot side. Timing paths: next 30 / 60 / 90 days (the 120-day path was
// cut by Miguel, Dec 1 2026, 8:43 PM — the set is 30/60/90 only). The 30-day
// path starts at once; the 60- and 90-day paths open with Miguel's
// no-pressure choice — start now or wait — and a WAIT saves the intake in a
// waiting state and ends politely (no funding steps, no Smart Land).
//
// In Miguel's corrected order the budget and funding questions come BEFORE
// Smart Land, and everything answered is saved on the intake and CARRIES
// FORWARD to the land check — "you have to keep that information; it goes
// with you to the land."
//
//   Q1  Do you already have the lot, or are you looking for a lot to build?
//   Q2  When? 30 / 60 / 90 days (60/90: start now, or wait?)
//   Q-A Do you have a budget? → What is your budget? — a range picker
//       (screening bands). The picked range is stored on the intake.
//   Q-B How do you want to pay? — TWO choices only: Cash / Loan.
//   Cash: upload proof of funds; the proven amount must cover the picked
//       range's floor (a short proof is flagged in plain words, never a
//       hard block on the record). The proven cash is the CAP that carries
//       into Smart Land.
//   Loan: "Do you have a lender, or do you need a lender?"
//       Has a lender → upload the pre-approval letter and capture the
//         PRE-APPROVED AMOUNT — coded exactly like cash: that amount is the
//         cap that carries into Smart Land ("up to only whatever the
//         pre-approved letter is"). Cash proven on top adds to the cap.
//       Needs a lender → HARD STOP (Miguel's rule: "you cannot do nothing
//         until they get the proof from the lender and get the pre-approved
//         letter"). No Smart Land, no match, no builder. The intake waits,
//         saved, and resumes at the letter upload when they return with
//         one. The platform never routes them to a lender and the lender
//         channel stays OFF (hard gate).
//   STOP GATE at the match: when the desired build exceeds the cap, the
//       flow STOPS — no builder matching — with three ways forward.
//       Cash: (1) raise more capital, (2) show another proof-of-funds
//       letter (proofs add up), (3) ask for a loan.
//       Loan: (1) get the pre-approval increased with their lender,
//       (2) add cash / proof of funds, (3) reduce the build.
//
// No platform pricing anywhere: every number compared here is the
// homeowner's own (their picked range, their proof, their letter, their
// desired build).

import { one, run } from '../core/db.ts';
import { App, bad, cents, newId, now } from '../core/http.ts';
import { envelope } from '../core/envelope.ts';
import { loadParcels } from '../core/repo.ts';
import { lookup } from './01-land.ts';
import { folioCandidates, parcelReport, runAddressSuggest, siteConfig } from './28-site.ts';
import { addressCandidates, censusByAddress } from './land-providers/registry.ts';

// Roles that use the front-entry intake: homeowners AND builders (Miguel,
// Dec 1 ~9:02 PM: the builder front entry uses the same steps as the
// homeowner).
const INTAKE_ROLES = ['homeowner', 'builder_owner', 'builder_staff'] as const;

// ---- Side 2 (looking for a lot) — Miguel, Dec 1 ~8:49-9:02 PM ----
// The Welcome page front entry is TABS: "Yes, I already have a lot" /
// "No, I'm looking for a lot"; inside each side, personal funds vs loan
// are tabs too. On Side 2 the word is PERSONAL FUNDS, never "cash".
// Personal funds order: construction budget and land budget asked
// SEPARATELY (or one combined budget incl. land), carried together —
// BEFORE proof of funds. Proof of funds is a HARD STOP on this side:
// no proof (or no pre-approval letter on the loan side) = cannot
// continue. Then: desired area by zip, then the top-three lot search.
// THE MATH: total proven money − lot cost = construction money;
// construction money / the homeowner's own cost-per-sq-ft = buildable
// sq ft. The variants and the lot the user picks are stored.
// Loan side: "Do you have a pre-approved bank letter, or do you need
// one?" NEED → stop and show the platform's THREE PREFERRED LENDING
// VENDORS (configurable list, placeholders until Miguel fills them) and
// redirect there. HAVE → still ask land + construction budgets
// separately and validate the split against the letter; if no land fits
// the land budget, they must shift money between land and construction
// before continuing.
export interface LotVariant {
  parcelId: string; address: string; area: string;
  listPriceCents: number; maxHomeSqFt: number;
  constructionMoneyCents: number; buildableSqFt: number | null;
  upsideSqFtPer10k: number; // largest home per $10,000 of land cost
}
export interface Side2 {
  constructionBudgetCents: number | null;
  landBudgetCents: number | null;
  combinedBudgetCents: number | null;
  zip: string | null;
  costPerSqFtCents: number | null; // the homeowner's OWN planning number — never a platform price
  searchAsked: boolean;
  results: LotVariant[];
  pickedParcelId: string | null;
}
export const emptySide2 = (): Side2 => ({ constructionBudgetCents: null, landBudgetCents: null, combinedBudgetCents: null, zip: null, costPerSqFtCents: null, searchAsked: false, results: [], pickedParcelId: null });

export const PLACEHOLDER_LENDERS = [
  { name: 'Preferred Lender 1 — PLACEHOLDER (to be named)', note: 'Placeholder entry — Miguel to fill in the real lender.', url: '', placeholder: true },
  { name: 'Preferred Lender 2 — PLACEHOLDER (to be named)', note: 'Placeholder entry — Miguel to fill in the real lender.', url: '', placeholder: true },
  { name: 'Preferred Lender 3 — PLACEHOLDER (to be named)', note: 'Placeholder entry — Miguel to fill in the real lender.', url: '', placeholder: true },
];
// Configurable: platform settings (platform_settings key 'site', field
// preferredLenders) override the placeholders when Miguel fills them in.
export function preferredLenders(db: any) {
  try { const cfg = siteConfig(db); if (Array.isArray(cfg.preferredLenders) && cfg.preferredLenders.length) return cfg.preferredLenders; } catch { /* placeholders */ }
  return PLACEHOLDER_LENDERS;
}

export interface BudgetRange { id: string; label: string; loCents: number; hiCents: number | null }

export const BUDGET_RANGES: BudgetRange[] = [
  { id: '100-400', label: '$100K – $400K', loCents: 100_000_00, hiCents: 400_000_00 },
  { id: '400-750', label: '$400K – $750K', loCents: 400_000_00, hiCents: 750_000_00 },
  { id: '750-1000', label: '$750K – $1M', loCents: 750_000_00, hiCents: 1_000_000_00 },
  { id: '1000-2000', label: '$1M – $2M', loCents: 1_000_000_00, hiCents: 2_000_000_00 },
  { id: '2000-4000', label: '$2M – $4M', loCents: 2_000_000_00, hiCents: 4_000_000_00 },
  { id: '4000-8000', label: '$4M – $8M', loCents: 4_000_000_00, hiCents: 8_000_000_00 },
  { id: '8000-plus', label: 'Over $8M', loCents: 8_000_000_00, hiCents: null },
];

export const rangeById = (id: unknown): BudgetRange | null => BUDGET_RANGES.find((r) => r.id === id) ?? null;

export const TIMINGS = ['30d', '60d', '90d'] as const;
export type Timing = (typeof TIMINGS)[number];

export interface Proof { sha256: string; fileName: string; amountCents: number; uploadedAt: string }

export interface HomeIntake {
  id: string;
  // The kind of project (Miguel, Dec 20 2026): 'presale' is built for a
  // buyer — the funding gates (proof of funds / pre-approval letter) are
  // that buyer's money story. 'spec' is a SPEC HOUSE: built to be sold at
  // a later stage, no buyer yet, so NO funding gate applies — no letter,
  // no proof, no cap — and the flow must never trap a spec project at the
  // funding step (Defect #40; Andrea's Alex house is the live case).
  projectKind: 'presale' | 'spec';
  ownsLand: boolean | null;
  timeline: Timing | null;
  startChoice: 'now' | 'wait' | null;
  budgetRangeId: string | null;
  payment: 'cash' | 'loan' | null;
  lenderStatus: 'has_lender' | 'needs_lender' | null;
  proofs: Proof[];
  preApprovals: Proof[];
  landQuery: string | null;
  landReport: any | null;
  // When a lot check misses, the county's own near matches ride here so
  // the lot step offers a pick-list instead of a dead end (Defect #41).
  landCandidates: Array<{ folio: string; address: string }> | null;
  desiredBuildCents: number | null;
  side2: Side2;
  status: 'in_progress' | 'waiting_to_start' | 'loan_path' | 'waiting_preapproval' | 'lender_redirect' | 'lots_found' | 'lot_picked' | 'stopped_shortfall' | 'ready_for_match';
  createdAt: string;
  updatedAt: string;
}

export const proofTotalCents = (i: Pick<HomeIntake, 'proofs'>) => i.proofs.reduce((s, p) => s + p.amountCents, 0);
export const preApprovalTotalCents = (i: Pick<HomeIntake, 'preApprovals'>) => i.preApprovals.reduce((s, p) => s + p.amountCents, 0);

// The cap that carries into Smart Land, from the homeowner's own documents:
// cash → proven cash. Loan → the pre-approved amount (plus any cash they
// prove on top). Needs a lender with no letter yet → no cap: hard stop.
// A SPEC house has no buyer and therefore no cap at all — null here means
// "no cap applies", and the match + the spine treat spec accordingly.
export function capCents(i: Pick<HomeIntake, 'payment' | 'proofs' | 'preApprovals'> & { projectKind?: HomeIntake['projectKind'] }): number | null {
  if (i.projectKind === 'spec') return null;
  if (i.payment === 'cash') return proofTotalCents(i);
  if (i.payment === 'loan') {
    const letter = preApprovalTotalCents(i);
    return letter > 0 ? letter + proofTotalCents(i) : null;
  }
  return null;
}

export const isSpec = (i: { projectKind?: HomeIntake['projectKind'] }) => i.projectKind === 'spec';

// Does the proven cash cover the floor of the range the homeowner picked?
// A short proof is a plain flag on the record, never a hard block.
export function proofCoverage(i: Pick<HomeIntake, 'proofs' | 'budgetRangeId'>) {
  const range = i.budgetRangeId ? rangeById(i.budgetRangeId) : null;
  const totalCents = proofTotalCents(i);
  if (!range) return { totalCents, range: null, floorCents: null, covered: null as boolean | null, shortByCents: null as number | null };
  const shortByCents = Math.max(0, range.loCents - totalCents);
  return { totalCents, range, floorCents: range.loCents, covered: shortByCents === 0, shortByCents };
}

// The STOP gate: desired build vs the cap (all the homeowner's own numbers).
// A spec house is never stopped here: there is no buyer's cap to exceed.
export function evaluateMatch(i: Pick<HomeIntake, 'payment' | 'lenderStatus' | 'proofs' | 'preApprovals' | 'desiredBuildCents'> & { projectKind?: HomeIntake['projectKind'] }) {
  const cap = capCents(i);
  const desiredCents = i.desiredBuildCents ?? null;
  const stopped = !isSpec(i) && cap !== null && desiredCents !== null && desiredCents > cap;
  return {
    stopped,
    spec: isSpec(i),
    desiredCents,
    capCents: cap,
    provenCashCents: proofTotalCents(i),
    preApprovedCents: preApprovalTotalCents(i),
    shortfallCents: stopped && cap !== null && desiredCents !== null ? desiredCents - cap : 0,
    // Miguel's three ways forward, per branch.
    options: !stopped ? [] : i.payment === 'loan'
      ? ['increase_preapproval', 'add_proof', 'reduce_build']
      : ['raise_capital', 'more_proof', 'loan'],
  };
}

// Back-compat name for the cash-branch evaluation.
export const evaluateCashMatch = (i: Pick<HomeIntake, 'payment' | 'proofs' | 'desiredBuildCents'>) =>
  evaluateMatch({ ...i, lenderStatus: null, preApprovals: [], projectKind: 'presale' });

export function intakeStatus(i: HomeIntake): HomeIntake['status'] {
  // Side 2 states come first — they are their own branch of the journey.
  if (i.ownsLand === false) {
    if (i.payment === 'loan' && i.lenderStatus === 'needs_lender' && preApprovalTotalCents(i) === 0) return 'lender_redirect';
    if (i.side2?.pickedParcelId) return 'lot_picked';
    if (i.side2?.results?.length) return 'lots_found';
    return 'in_progress';
  }
  if ((i.timeline === '60d' || i.timeline === '90d') && i.startChoice === 'wait') return 'waiting_to_start';
  // Spec: no funding states at all — a checked lot is a ready project.
  if (isSpec(i)) return i.landReport?.found ? 'ready_for_match' : 'in_progress';
  if (i.payment === 'loan' && preApprovalTotalCents(i) === 0) return i.lenderStatus === 'needs_lender' ? 'waiting_preapproval' : 'loan_path';
  if (evaluateMatch(i).stopped) return 'stopped_shortfall';
  if ((i.payment === 'cash' || i.payment === 'loan') && i.landReport && i.desiredBuildCents !== null && capCents(i) !== null) return 'ready_for_match';
  return 'in_progress';
}

function load(c: { db: any; auth: any }): HomeIntake | null {
  const row = one(c.db, 'SELECT json FROM home_intakes WHERE account_id = ?', c.auth.accountId);
  if (!row) return null;
  const i = JSON.parse(row.json);
  // Records saved before the loan branch existed lack the new fields.
  i.lenderStatus ??= null; i.preApprovals ??= []; i.startChoice ??= null;
  // Records saved before the spec-house path existed are buyer projects.
  i.projectKind ??= 'presale'; i.landCandidates ??= null;
  // Records saved before Side 2 existed lack the side2 block.
  i.side2 = { ...emptySide2(), ...(i.side2 ?? {}) };
  return i;
}

function save(c: { db: any; auth: any }, i: HomeIntake) {
  i.status = intakeStatus(i);
  i.updatedAt = now();
  run(c.db, 'INSERT INTO home_intakes (id, tenant_id, account_id, json, updated_at) VALUES (?,?,?,?,?) ON CONFLICT(account_id) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at',
    i.id, c.auth.tenantId, c.auth.accountId, JSON.stringify(i), i.updatedAt);
  return i;
}

function fresh(): HomeIntake {
  return {
    id: newId('intake'), projectKind: 'presale', ownsLand: null, timeline: null, startChoice: null, budgetRangeId: null,
    payment: null, lenderStatus: null, proofs: [], preApprovals: [], landQuery: null, landReport: null, landCandidates: null,
    desiredBuildCents: null, side2: emptySide2(), status: 'in_progress', createdAt: now(), updatedAt: now(),
  };
}

// Side 2 split check: the land + construction budgets (or the combined
// budget) against the money actually proven / pre-approved.
export function side2SplitCheck(i: HomeIntake) {
  const s = i.side2;
  const splitSum = (s.landBudgetCents ?? 0) + (s.constructionBudgetCents ?? 0);
  const splitTotalCents = s.combinedBudgetCents ?? (splitSum > 0 ? splitSum : null);
  const letterCents = preApprovalTotalCents(i);
  const overLetter = i.payment === 'loan' && letterCents > 0 && splitTotalCents !== null && splitTotalCents > letterCents;
  return {
    splitTotalCents, letterCents, overLetter,
    message: overLetter ? 'Your land and construction budgets add up to more than your pre-approval letter. Shift money between land and construction, or bring a higher letter, before continuing.' : null,
  };
}

// The carried record + the match evaluation, returned with every step so the
// land check and the match always travel with the homeowner's own answers.
function present(i: HomeIntake) {
  return {
    intake: i,
    carried: {
      projectKind: i.projectKind,
      budgetRange: i.budgetRangeId ? rangeById(i.budgetRangeId) : null,
      payment: i.payment, lenderStatus: i.lenderStatus,
      proof: proofCoverage(i),
      preApproval: { totalCents: preApprovalTotalCents(i), count: i.preApprovals.length },
      capCents: capCents(i),
    },
    match: evaluateMatch(i),
    side2Check: i.ownsLand === false ? side2SplitCheck(i) : null,
  };
}

export function mount(app: App) {
  app.get('/home-intake', [...INTAKE_ROLES], (c) => {
    const i = load(c);
    return i ? present(i) : { intake: null, carried: null, match: null };
  });

  // Save the answers, step by step. Each field is validated on its own; the
  // record keeps everything answered so far (the carry-forward rule).
  app.post('/home-intake', [...INTAKE_ROLES], (c) => {
    const b = c.body ?? {};
    const i = load(c) ?? fresh();
    if (b.projectKind !== undefined) {
      if (!['presale', 'spec'].includes(b.projectKind)) throw bad('projectKind must be presale or spec');
      // Switching kind never deletes anything: proofs, letters, budgets and
      // the lot check stay on the record (Defect #40 — the funding trap was
      // a one-way door; both directions are open now, data preserved).
      i.projectKind = b.projectKind;
    }
    if (b.ownsLand !== undefined) {
      if (typeof b.ownsLand !== 'boolean') throw bad('ownsLand must be true or false');
      i.ownsLand = b.ownsLand;
    }
    if (b.timeline !== undefined) {
      if (!TIMINGS.includes(b.timeline)) throw bad('timeline must be 30d, 60d or 90d');
      i.timeline = b.timeline;
      if (b.timeline === '30d') i.startChoice = 'now';
    }
    if (b.startChoice !== undefined) {
      if (!['now', 'wait'].includes(b.startChoice)) throw bad('startChoice must be now or wait');
      i.startChoice = b.startChoice;
    }
    if (b.budgetRangeId !== undefined) {
      if (!rangeById(b.budgetRangeId)) throw bad(`budgetRangeId must be one of: ${BUDGET_RANGES.map((r) => r.id).join(', ')}`);
      i.budgetRangeId = b.budgetRangeId;
    }
    if (b.payment !== undefined) {
      if (!['cash', 'loan'].includes(b.payment)) throw bad('payment must be cash or loan');
      i.payment = b.payment;
    }
    if (b.lenderStatus !== undefined) {
      if (!['has_lender', 'needs_lender'].includes(b.lenderStatus)) throw bad('lenderStatus must be has_lender or needs_lender');
      i.lenderStatus = b.lenderStatus;
    }
    if (b.desiredBuildCents !== undefined) {
      i.desiredBuildCents = b.desiredBuildCents === null ? null : cents(b.desiredBuildCents, 'desiredBuildCents');
    }
    return present(save(c, i));
  });

  // Proof of funds (cash branch — and cash added on top of a loan): the file
  // itself goes through /files (storage, module 15); here the homeowner
  // states the amount the letter shows. Letters ADD UP.
  app.post('/home-intake/proof', [...INTAKE_ROLES], (c) => {
    const b = c.body ?? {};
    const amountCents = recordLetter(c, b, 'proof-of-funds');
    const i = load(c) ?? fresh();
    if (!i.payment) throw bad('Answer how you want to pay first');
    i.proofs = [...i.proofs.filter((p) => p.sha256 !== b.sha256), { sha256: b.sha256, fileName: String(b.fileName ?? 'proof-of-funds').slice(0, 200), amountCents, uploadedAt: now() }];
    return present(save(c, i));
  });

  // Pre-approval letter (loan branch): coded exactly like proof of funds —
  // the letter's amount is the cap that carries into Smart Land. Uploading a
  // letter is also how a needs-a-lender intake resumes from its hard stop.
  app.post('/home-intake/preapproval', [...INTAKE_ROLES], (c) => {
    const b = c.body ?? {};
    const amountCents = recordLetter(c, b, 'pre-approval letter');
    const i = load(c) ?? fresh();
    if (i.payment !== 'loan') throw bad('A pre-approval letter belongs to the loan path — pick Loan first');
    i.preApprovals = [...i.preApprovals.filter((p) => p.sha256 !== b.sha256), { sha256: b.sha256, fileName: String(b.fileName ?? 'pre-approval').slice(0, 200), amountCents, uploadedAt: now() }];
    return present(save(c, i));
  });

  // Smart Land, with the carried intake attached. Same lookup + cited report
  // as the public parcel check; the report is stored on the intake so the
  // match step compares against THIS lot.
  //
  // Defect #41 (Andrea Zola, Dec 20 2026 — "I ADDED THE ADDRESS AND ALSO
  // THE PARCEL AND IT STILL DIDN'T FIND IT"): this handler used to run a
  // bare county lookup with the county hardcoded to Hillsborough and no
  // Census resolution, so an address the county writes differently — or
  // any address outside Hillsborough — dead-ended. It now runs the SAME
  // machinery as the public check (CARD 2026-12-20-1632): the Census
  // Geocoder resolves the typed address to its real county + point, the
  // point asks the parcel layer directly, and a miss answers with the
  // county's own near matches as a pick-list (stored on the intake as
  // landCandidates) instead of a dead end. A hand-entered lot
  // (/home-intake/manual-lot) is the final backstop: never hard-blocked.
  app.post('/home-intake/land-check', [...INTAKE_ROLES], async (c) => {
    // Builders check lots for their projects — the homeowner funnel gates
    // (owns-land, budget, payment, pre-approval letter) are the homeowner's
    // path and must not block a builder putting a lot on a job's record
    // (Steven Salazar, Dec 10 2026: "make it my land" errored for a builder
    // and bounced him to the Welcome hub). Homeowner behavior is unchanged.
    // A SPEC house skips the funding gates for every role: no buyer, no
    // letter, no proof — the lot is the next step, full stop.
    const isBuilder = c.auth.role === 'builder_owner' || c.auth.role === 'builder_staff';
    const i = load(c) ?? fresh();
    if (!isBuilder && !isSpec(i)) {
      if (!i?.ownsLand) throw bad('This path is for homeowners who already have their lot');
      if ((i.timeline === '60d' || i.timeline === '90d') && i.startChoice !== 'now') throw bad('This intake is waiting — choose Start now to continue');
      if (!i.budgetRangeId) throw bad('Answer the budget question first — it goes with you to the land');
      if (!i.payment) throw bad('Answer how you want to pay first — it goes with you to the land');
      // Miguel's hard stop: no letter, no land check. The platform waits.
      if (i.payment === 'loan' && preApprovalTotalCents(i) === 0) throw bad('You cannot continue until you have the pre-approval letter from a lender — upload it and the path resumes here');
    }
    const q = String(c.body?.query ?? c.body?.address ?? c.body?.folio ?? '').trim().slice(0, 120);
    if (!q) throw bad('Enter the lot address or the folio / parcel number');
    let state = String(c.body?.state ?? 'FL').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 2) || 'FL';
    let county = String(c.body?.county ?? 'hillsborough').toLowerCase().replace(/[^a-z-]/g, '') || 'hillsborough';
    const digits = q.replace(/[\s-]/g, '');
    const isFolio = /^[0-9]+$/.test(digits) && digits.length >= 3 && !/[a-zA-Z]/.test(q);
    i.landQuery = q;
    if (isFolio) {
      try {
        const intel = await lookup(c.db, { state, county, parcelId: digits });
        i.landReport = parcelReport(c.db, intel);
        i.landCandidates = null;
      } catch (e: any) {
        if (e?.status !== 404) throw e;
        if (/No parcel source/i.test(e.message)) {
          i.landReport = { found: false, covered: false, message: `Parcel records for ${county} County are not loaded yet, so this parcel cannot be checked yet. Nothing was guessed — you can enter the lot by hand below and it goes on your record flagged pending verification.` };
          i.landCandidates = null;
        } else {
          // An exact miss on a full or partial folio: offer the parcels
          // that start with it — the public check's own candidate query.
          const cands = await folioCandidates(c.db, state, county, digits).catch(() => []);
          i.landCandidates = cands.length ? cands : null;
          i.landReport = cands.length
            ? { found: false, candidates: cands, message: `More than one parcel starts with ${digits} — pick yours below:` }
            : { found: false, message: 'No parcel matched that folio in the county records the live check covers. Check the number, or try the street address — or enter the lot by hand below and keep moving.' };
          if (cands.length === 1) {
            const intel = await lookup(c.db, { state, county, parcelId: cands[0].folio });
            i.landReport = parcelReport(c.db, intel);
            i.landCandidates = null;
          }
        }
      }
      return { ...present(save(c, i)), report: i.landReport };
    }
    // Address: resolve it to its real county before searching anything —
    // the Census point is what makes the county's own address format
    // irrelevant (the public check's Dec 20 machinery, now here too).
    let census: Awaited<ReturnType<typeof censusByAddress>> = null;
    try { census = await censusByAddress(q); } catch { census = null; }
    if (census) { state = census.state; county = census.county; }
    try {
      const intel = await lookup(c.db, { state, county, address: q, point: census?.point ?? null, census });
      i.landReport = parcelReport(c.db, intel);
      i.landCandidates = null;
    } catch (e: any) {
      if (e?.status !== 404) throw e;
      const name = census?.countyName ?? `${county} County`;
      if (/No parcel source/i.test(e.message)) {
        i.landReport = { found: false, covered: false, county: name, message: `That address is in ${name}. Parcel records for that county are not loaded yet, so this parcel cannot be checked yet. Nothing was guessed — you can enter the lot by hand below and it goes on your record flagged pending verification.` };
        i.landCandidates = null;
      } else {
        const near = await addressCandidates(c.db, { state, county, address: q, limit: 6 }).catch(() => []);
        i.landCandidates = near.length ? near : null;
        i.landReport = near.length
          ? { found: false, covered: true, candidates: near, message: `That exact address is not in the ${name} record as typed — is it one of these?` }
          : { found: false, covered: true, message: `No parcel matched that address in the ${name} records the live check covers. Check the address, or try the folio / parcel number — or enter the lot by hand below and keep moving. Nothing was guessed.` };
      }
    }
    return { ...present(save(c, i)), report: i.landReport };
  });

  // Address type-ahead for the signed-in lot step — the same suggestions
  // as the public box (CARD 2026-12-20-1632), behind sign-in so the lot
  // step works the same in every site mode (the public endpoint opens at
  // public launch; a signed-in user adding a project cannot wait for that).
  app.post('/home-intake/address-suggest', [...INTAKE_ROLES], async (c) => runAddressSuggest(c.db, { ...(c.body ?? {}), query: c.body?.query ?? c.body?.q ?? '' }));

  // Manual lot entry — the never-blocked backstop (Defect #41): when the
  // county check cannot find a lot, the user types the address and the
  // parcel/folio by hand and KEEPS MOVING. The lot goes on the record
  // flagged "pending verification" in plain words everywhere it shows;
  // nothing about it is treated as county-verified.
  app.post('/home-intake/manual-lot', [...INTAKE_ROLES], (c) => {
    const i = load(c) ?? fresh();
    const address = String(c.body?.address ?? '').trim().slice(0, 200);
    const folio = String(c.body?.folio ?? '').trim().slice(0, 60);
    if (address.length < 6) throw bad('Enter the lot address');
    if (folio.length < 3) throw bad('Enter the parcel / folio number');
    i.landQuery = address;
    i.landCandidates = null;
    i.landReport = {
      found: true, manual: true, verification: 'pending', matchedBy: 'manual',
      state: 'FL', county: null,
      parcel: { folio, address, municipalityId: null, owner: null },
      facts: [
        { label: 'Address on record', value: address, note: 'Entered by hand — the county check has not confirmed this address.' },
        { label: 'Parcel (folio)', value: folio, note: 'Entered by hand — pending verification.' },
        { label: 'Verification', value: 'Pending verification', note: 'This lot was entered by hand because the county check could not find it. It stays flagged until the county record confirms it.' },
      ],
      buildable: null,
      verdict: ['Entered by hand and flagged pending verification — the county check could not confirm this lot, so no zoning, flood or buildable figures are quoted for it. Nothing was guessed.'],
      map: null, coverageTier: 'D', smartLand: null, completeness: null, fetchedAt: now(), utilities: null,
    };
    return { ...present(save(c, i)), report: i.landReport };
  });

  // Take the lot OFF the record (Defect #42 — a wrongly accepted lot must
  // be removable): clears the check, its candidates and any hand entry.
  // The spine lot record itself is unwound by POST /spine/intake-lot/remove.
  app.post('/home-intake/clear-lot', [...INTAKE_ROLES], (c) => {
    const i = load(c) ?? fresh();
    i.landReport = null; i.landQuery = null; i.landCandidates = null;
    if (i.side2) i.side2.pickedParcelId = null;
    return present(save(c, i));
  });

  // ---- Side 2 routes (looking for a lot) ----

  // The platform's three preferred lending vendors (configurable list).
  app.get('/home-intake/preferred-lenders', [...INTAKE_ROLES], (c) => ({ lenders: preferredLenders(c.db) }));

  const side2OrBad = (c: { db: any; auth: any }): HomeIntake => {
    const i = load(c);
    if (!i || i.ownsLand !== false) throw bad('This step is for the looking-for-a-lot side — answer "No, I\'m looking for a lot" first');
    if (!i.payment) throw bad('Answer first: personal funds, or a loan?');
    return i;
  };
  // Miguel's Side 2 HARD STOP: no proof of funds (personal funds) or no
  // pre-approval letter (loan) = the flow cannot continue.
  const fundsProvenOrStop = (i: HomeIntake) => {
    if (i.payment === 'cash' && i.proofs.length === 0) throw bad('Please upload proof of funds first — you cannot continue without it.');
    if (i.payment === 'loan' && i.preApprovals.length === 0) {
      if (i.lenderStatus === 'needs_lender') throw bad('You need a pre-approved bank letter first — see the preferred lending vendors, get the letter, and this path resumes here.');
      throw bad('Please upload your pre-approval letter first — you cannot continue without it.');
    }
  };

  // Budgets, asked BEFORE any proof on the personal-funds side:
  // construction and land separately (carried together), or one combined
  // budget including the land. On the loan side the letter comes first,
  // then the same split — validated against the letter amount.
  app.post('/home-intake/side2-budgets', [...INTAKE_ROLES], (c) => {
    const b = c.body ?? {};
    const i = side2OrBad(c);
    if (i.payment === 'loan') {
      if (i.lenderStatus === 'needs_lender' && i.preApprovals.length === 0) throw bad('You need a pre-approved bank letter first — see the preferred lending vendors, get the letter, and this path resumes here.');
      if (i.preApprovals.length === 0) throw bad('Upload your pre-approval letter first, then set the land and construction budgets');
    }
    const hasCombined = b.combinedBudgetCents !== undefined && b.combinedBudgetCents !== null;
    const hasSplit = b.landBudgetCents !== undefined || b.constructionBudgetCents !== undefined;
    if (hasCombined && hasSplit) throw bad('Give either one combined budget (land included) or the land and construction budgets separately — not both');
    if (hasCombined) {
      i.side2.combinedBudgetCents = cents(b.combinedBudgetCents, 'combinedBudgetCents');
      i.side2.landBudgetCents = null; i.side2.constructionBudgetCents = null;
    } else if (hasSplit) {
      if (b.landBudgetCents === undefined || b.constructionBudgetCents === undefined) throw bad('Give both budgets: one for the land, one for construction');
      i.side2.landBudgetCents = cents(b.landBudgetCents, 'landBudgetCents');
      i.side2.constructionBudgetCents = cents(b.constructionBudgetCents, 'constructionBudgetCents');
      i.side2.combinedBudgetCents = null;
    } else throw bad('Enter your budget for construction and your budget for the land (or one combined budget)');
    i.side2.results = []; i.side2.pickedParcelId = null; // budgets changed — old search no longer fits
    return present(save(c, i));
  });

  // Desired area, by zip — only after the money is proven (hard stop).
  app.post('/home-intake/zip', [...INTAKE_ROLES], (c) => {
    const i = side2OrBad(c);
    fundsProvenOrStop(i);
    const zip = String(c.body?.zip ?? '').trim();
    if (!/^\d{5}$/.test(zip)) throw bad('Enter the 5-digit zip code of the area you desire');
    i.side2.zip = zip;
    return present(save(c, i));
  });

  // "Do you want me to do a search for the top three lots in the area?"
  // YES → the search: lots that FIT the money, ranked lowest cost first
  // with the biggest buildable upside shown per lot. THE MATH per lot:
  // total proven money − lot cost = construction money; construction
  // money / the homeowner's own cost-per-sq-ft = buildable sq ft.
  app.post('/home-intake/lot-search', [...INTAKE_ROLES], (c) => {
    const i = side2OrBad(c);
    fundsProvenOrStop(i);
    if (!i.side2.zip) throw bad('Tell us the area first — enter the zip code you desire');
    if (i.side2.combinedBudgetCents === null && (i.side2.landBudgetCents === null || i.side2.constructionBudgetCents === null)) throw bad('Set your budgets first — one for the land, one for construction (or one combined budget)');
    if (c.body?.costPerSqFtCents !== undefined && c.body.costPerSqFtCents !== null) i.side2.costPerSqFtCents = cents(c.body.costPerSqFtCents, 'costPerSqFtCents');
    const totalMoney = i.payment === 'loan' ? preApprovalTotalCents(i) + proofTotalCents(i) : proofTotalCents(i);
    const landCap = Math.min(i.side2.combinedBudgetCents ?? i.side2.landBudgetCents ?? totalMoney, totalMoney);
    const candidates = loadParcels(c.db)
      .map((p) => ({ p, env: envelope(p) }))
      .filter((x) => x.env.buildable && x.p.listPriceCents !== null && (x.p.listPriceCents as number) <= landCap)
      .sort((a, b) => (a.p.listPriceCents as number) - (b.p.listPriceCents as number) || (b.env.maxTotalSqFt / (b.p.listPriceCents as number)) - (a.env.maxTotalSqFt / (a.p.listPriceCents as number)));
    const results: LotVariant[] = candidates.slice(0, 3).map(({ p, env }) => {
      const price = p.listPriceCents as number;
      let constructionMoney = totalMoney - price;
      if (i.side2.constructionBudgetCents !== null) constructionMoney = Math.min(constructionMoney, i.side2.constructionBudgetCents);
      return {
        parcelId: p.id, address: p.address, area: p.area, listPriceCents: price,
        maxHomeSqFt: env.maxTotalSqFt, constructionMoneyCents: constructionMoney,
        buildableSqFt: i.side2.costPerSqFtCents ? Math.floor(constructionMoney / i.side2.costPerSqFtCents) : null,
        upsideSqFtPer10k: Math.round((env.maxTotalSqFt / (price / 1_000_000)) * 10) / 10,
      };
    });
    i.side2.searchAsked = true;
    i.side2.results = results;
    i.side2.pickedParcelId = null;
    const noLandFits = results.length === 0;
    return {
      ...present(save(c, i)), results, noLandFits,
      message: noLandFits
        ? (i.payment === 'loan'
          ? 'No land fits your land budget. You will need to shift money between your land and construction budgets before continuing.'
          : 'No land fits your land budget right now. You can raise the land budget (shifting money from construction) or widen the area.')
        : null,
    };
  });

  // The user picks one of the variants — the pick (the "model") is stored
  // on the intake with its math.
  app.post('/home-intake/pick-lot', [...INTAKE_ROLES], (c) => {
    const i = side2OrBad(c);
    const parcelId = String(c.body?.parcelId ?? '');
    const picked = i.side2.results.find((r) => r.parcelId === parcelId);
    if (!picked) throw bad('Pick one of the lots from your top-three search results');
    i.side2.pickedParcelId = parcelId;
    return { ...present(save(c, i)), picked };
  });
}

// The spine's lot-removal path (POST /spine/intake-lot/remove) unwinds the
// intake's land side through here so the record's status is recomputed by
// the same code that owns it — never a second writer of intake state.
export function clearIntakeLand(db: any, accountId: string): boolean {
  const row = one(db, 'SELECT json FROM home_intakes WHERE account_id = ?', accountId);
  if (!row) return false;
  const i = JSON.parse(row.json) as HomeIntake;
  i.lenderStatus ??= null; i.preApprovals ??= []; i.startChoice ??= null;
  i.projectKind ??= 'presale'; i.landCandidates ??= null;
  i.side2 = { ...emptySide2(), ...(i.side2 ?? {}) };
  i.landReport = null; i.landQuery = null; i.landCandidates = null;
  i.side2.pickedParcelId = null;
  i.status = intakeStatus(i);
  i.updatedAt = now();
  run(db, 'UPDATE home_intakes SET json = ?, updated_at = ? WHERE account_id = ?', JSON.stringify(i), i.updatedAt, accountId);
  return true;
}

// Shared letter recording: the blob must already be in the homeowner's own
// uploads (via /files), and the stated amount must be a real number.
function recordLetter(c: { db: any; auth: any }, b: any, what: string): number {
  if (typeof b.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(b.sha256)) throw bad(`Upload the ${what} file first, then record it here`);
  const row = one(c.db, 'SELECT 1 AS ok FROM storage_objects WHERE sha256 = ? AND tenant_id = ?', b.sha256, c.auth.tenantId);
  if (!row) throw bad(`That file is not in your uploads — upload the ${what} file first`);
  const amountCents = cents(b.amountCents, 'amountCents');
  if (amountCents <= 0) throw bad('Enter the amount the letter shows');
  return amountCents;
}
