// 40 — Homeowner intake: the Welcome Hub homeowner journey (Miguel, Dec 1 2026).
//
// The 30-day path, has-a-lot side, in Miguel's corrected order: the budget and
// funding questions come BEFORE Smart Land, and everything the homeowner
// answers is saved on the intake and CARRIES FORWARD to the land check —
// "you have to keep that information; it goes with you to the land."
//
//   Q1  Do you already have the lot, or are you looking for a lot to build?
//   Q2  When? — this build covers "next 30 days" only; the 90-day, 3-month
//       and 6-month paths are separate designs and are NOT built here, and
//       neither is Side 2 (looking for a lot).
//   Q-A Do you have a budget? → What is your budget? — a range picker
//       (screening bands). The picked range is stored on the intake.
//   Q-B How do you want to pay? — TWO choices only: Cash / Loan.
//   Cash: upload proof of funds; the proven amount must cover the picked
//       range's floor (a short proof is flagged in plain words, never a
//       hard block on the record). Then Smart Land runs WITH the carried
//       data attached, and the match applies the CASH CAP: the lot may hold
//       more, but paying cash the build is capped at the proven amount.
//   STOP GATE (Miguel, Dec 1 2026, 8:39 PM): when the desired build exceeds
//       the proven cash, the flow STOPS — no builder matching — with exactly
//       three ways forward: (1) raise more capital, (2) show another
//       proof-of-funds letter (proofs add up), (3) ask for a loan (switches
//       the intake to the loan path). The stop clears only when added proof
//       covers the desired build, or the loan path is chosen.
//   Loan: the choice is recorded and a continuation screen shows. The loan
//       sub-flow is designed separately — NO pre-qualification, NO lender
//       routing, and the lender channel stays OFF (hard gate).
//
// No platform pricing anywhere: every number compared here is the
// homeowner's own (their picked range, their proof, their desired build).

import { one, run } from '../core/db.ts';
import { App, bad, cents, newId, now } from '../core/http.ts';
import { lookup } from './01-land.ts';
import { parcelReport } from './28-site.ts';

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

export interface Proof { sha256: string; fileName: string; amountCents: number; uploadedAt: string }

export interface HomeIntake {
  id: string;
  ownsLand: boolean | null;
  timeline: '30d' | null;
  budgetRangeId: string | null;
  payment: 'cash' | 'loan' | null;
  proofs: Proof[];
  landQuery: string | null;
  landReport: any | null;
  desiredBuildCents: number | null;
  status: 'in_progress' | 'loan_path' | 'stopped_shortfall' | 'ready_for_match';
  createdAt: string;
  updatedAt: string;
}

export const proofTotalCents = (i: Pick<HomeIntake, 'proofs'>) => i.proofs.reduce((s, p) => s + p.amountCents, 0);

// Does the proven cash cover the floor of the range the homeowner picked?
// A short proof is a plain flag on the record, never a hard block.
export function proofCoverage(i: Pick<HomeIntake, 'proofs' | 'budgetRangeId'>) {
  const range = i.budgetRangeId ? rangeById(i.budgetRangeId) : null;
  const totalCents = proofTotalCents(i);
  if (!range) return { totalCents, range: null, floorCents: null, covered: null as boolean | null, shortByCents: null as number | null };
  const shortByCents = Math.max(0, range.loCents - totalCents);
  return { totalCents, range, floorCents: range.loCents, covered: shortByCents === 0, shortByCents };
}

// The STOP gate: desired build vs proven cash (all the homeowner's own
// numbers). Fires only on the cash path with a desired build set.
export function evaluateCashMatch(i: Pick<HomeIntake, 'payment' | 'proofs' | 'desiredBuildCents'>) {
  const totalCents = proofTotalCents(i);
  const desiredCents = i.desiredBuildCents ?? null;
  const stopped = i.payment === 'cash' && desiredCents !== null && desiredCents > totalCents;
  return {
    stopped,
    desiredCents,
    provenCashCents: totalCents,
    shortfallCents: stopped ? desiredCents - totalCents : 0,
    // Exactly Miguel's three ways forward when the stop fires.
    options: stopped ? ['raise_capital', 'more_proof', 'loan'] : [],
  };
}

export function intakeStatus(i: HomeIntake): HomeIntake['status'] {
  if (i.payment === 'loan') return 'loan_path';
  if (evaluateCashMatch(i).stopped) return 'stopped_shortfall';
  if (i.payment === 'cash' && i.landReport && i.desiredBuildCents !== null) return 'ready_for_match';
  return 'in_progress';
}

function load(c: { db: any; auth: any }): HomeIntake | null {
  const row = one(c.db, 'SELECT json FROM home_intakes WHERE account_id = ?', c.auth.accountId);
  return row ? JSON.parse(row.json) : null;
}

function save(c: { db: any; auth: any }, i: HomeIntake) {
  i.status = intakeStatus(i);
  i.updatedAt = now();
  run(c.db, 'INSERT INTO home_intakes (id, tenant_id, account_id, json, updated_at) VALUES (?,?,?,?,?) ON CONFLICT(account_id) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at',
    i.id, c.auth.tenantId, c.auth.accountId, JSON.stringify(i), i.updatedAt);
  return i;
}

function fresh(c: { db: any; auth: any }): HomeIntake {
  return {
    id: newId('intake'), ownsLand: null, timeline: null, budgetRangeId: null, payment: null,
    proofs: [], landQuery: null, landReport: null, desiredBuildCents: null,
    status: 'in_progress', createdAt: now(), updatedAt: now(),
  };
}

// The carried record + the match evaluation, returned with every step so the
// land check and the match always travel with the homeowner's own answers.
function present(i: HomeIntake) {
  return { intake: i, carried: { budgetRange: i.budgetRangeId ? rangeById(i.budgetRangeId) : null, payment: i.payment, proof: proofCoverage(i) }, match: evaluateCashMatch(i) };
}

const HOMEOWNER = ['homeowner'] as const;

export function mount(app: App) {
  app.get('/home-intake', [...HOMEOWNER], (c) => {
    const i = load(c);
    return i ? present(i) : { intake: null, carried: null, match: null };
  });

  // Save the answers, step by step. Each field is validated on its own; the
  // record keeps everything answered so far (the carry-forward rule).
  app.post('/home-intake', [...HOMEOWNER], (c) => {
    const b = c.body ?? {};
    const i = load(c) ?? fresh(c);
    if (b.ownsLand !== undefined) {
      if (typeof b.ownsLand !== 'boolean') throw bad('ownsLand must be true or false');
      i.ownsLand = b.ownsLand;
    }
    if (b.timeline !== undefined) {
      if (b.timeline !== '30d') throw bad('Only the 30-day path is open in this step');
      i.timeline = b.timeline;
    }
    if (b.budgetRangeId !== undefined) {
      if (!rangeById(b.budgetRangeId)) throw bad(`budgetRangeId must be one of: ${BUDGET_RANGES.map((r) => r.id).join(', ')}`);
      i.budgetRangeId = b.budgetRangeId;
    }
    if (b.payment !== undefined) {
      if (!['cash', 'loan'].includes(b.payment)) throw bad('payment must be cash or loan');
      i.payment = b.payment;
    }
    if (b.desiredBuildCents !== undefined) {
      i.desiredBuildCents = b.desiredBuildCents === null ? null : cents(b.desiredBuildCents, 'desiredBuildCents');
    }
    return present(save(c, i));
  });

  // Proof of funds: the file itself goes through /files (storage, module 15);
  // here the homeowner states the amount the letter shows. Proofs ADD UP —
  // a second letter is one of the three ways past the stop gate.
  app.post('/home-intake/proof', [...HOMEOWNER], (c) => {
    const b = c.body ?? {};
    if (typeof b.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(b.sha256)) throw bad('Upload the proof-of-funds file first, then record it here');
    assertOwnBlob(c, b.sha256);
    const amountCents = cents(b.amountCents, 'amountCents');
    if (amountCents <= 0) throw bad('Enter the amount the letter shows');
    const i = load(c) ?? fresh(c);
    if (i.payment !== 'cash') throw bad('Proof of funds belongs to the cash path — pick Cash first');
    i.proofs = [...i.proofs.filter((p) => p.sha256 !== b.sha256), { sha256: b.sha256, fileName: String(b.fileName ?? 'proof-of-funds').slice(0, 200), amountCents, uploadedAt: now() }];
    return present(save(c, i));
  });

  // Smart Land, with the carried intake attached. Same lookup + cited report
  // as the public parcel check; the report is stored on the intake so the
  // match step compares against THIS lot.
  app.post('/home-intake/land-check', [...HOMEOWNER], async (c) => {
    const i = load(c);
    if (!i?.ownsLand) throw bad('This path is for homeowners who already have their lot');
    if (!i.budgetRangeId) throw bad('Answer the budget question first — it goes with you to the land');
    if (!i.payment) throw bad('Answer how you want to pay first — it goes with you to the land');
    const q = String(c.body?.query ?? c.body?.address ?? c.body?.folio ?? '').trim().slice(0, 120);
    if (!q) throw bad('Enter the lot address or the folio / parcel number');
    const state = String(c.body?.state ?? 'FL').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 2) || 'FL';
    const county = String(c.body?.county ?? 'hillsborough').toLowerCase().replace(/[^a-z-]/g, '') || 'hillsborough';
    const digits = q.replace(/[\s-]/g, '');
    const isFolio = /^[0-9]+$/.test(digits) && digits.length >= 3 && !/[a-zA-Z]/.test(q);
    try {
      const intel = await lookup(c.db, isFolio ? { state, county, parcelId: digits } : { state, county, address: q });
      i.landQuery = q;
      i.landReport = parcelReport(c.db, intel);
    } catch (e: any) {
      if (e?.status === 404) { i.landQuery = q; i.landReport = { found: false, message: 'No parcel matched that in the county records the live check covers today (Hillsborough County). Check the address, or try the folio / parcel number. Nothing was guessed.' }; }
      else throw e;
    }
    return { ...present(save(c, i)), report: i.landReport };
  });
}

// The blob must belong to the homeowner's tenant (uploaded via /files).
function assertOwnBlob(c: { db: any; auth: any }, sha256: string) {
  const row = one(c.db, 'SELECT 1 AS ok FROM storage_objects WHERE sha256 = ? AND tenant_id = ?', sha256, c.auth.tenantId);
  if (!row) throw bad('That file is not in your uploads — upload the proof-of-funds file first');
}
