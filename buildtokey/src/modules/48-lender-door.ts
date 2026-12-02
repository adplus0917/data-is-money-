// 48 — The lender's back door.
// (Kit module 45, renumbered in the v8 merge: 45 is reserved for the NetSuite branch's CFO plug.)
//
// The lender sees EVERY line item (Miguel, 2026-12-02): budget, paid up front, drawn, remaining,
// the inspector's verified %, and the Smart Path walk % next to it as evidence (never approval).
//
// Draw administration modeled on how a real construction lender runs its desk (Truly Investor
// Capital's draw rules, as shared by Miguel): each lender turns on its own conditions —
//   * payment current: the account must be current on the monthly payment before a draw is requested
//   * signed draw documents: funding waits for them; a clock runs from their receipt against the
//     lender's stated funding time (e.g. 5 business days)
//   * wire confirmation: funding records the lender's release reference → event draw.funded →
//     builder and homeowner are notified without anyone emailing.
// BuildToKey never lends and never holds funds; these are the LENDER's rules, set by the lender.

import { all, one, run } from '../core/db.ts';
import { App, HttpError, bad, need, now, requireFields } from '../core/http.ts';
import { channelEnabled, prepaidByLineFor } from './39-lend.ts';
import { walkProgress } from './52-walk.ts';
import { emit } from '../core/events.ts';

const requireChannel = () => { if (!channelEnabled()) throw new HttpError(403, 'channel_disabled'); };

export interface DrawConditions { paymentCurrentRequired: boolean; signedDocsRequired: boolean; fundingBusinessDays: number | null }
const DEFAULTS: DrawConditions = { paymentCurrentRequired: false, signedDocsRequired: false, fundingBusinessDays: null };

export function conditionsFor(db: any, lenderTenantId: string): DrawConditions {
  const r = one(db, 'SELECT json FROM lend_lenders WHERE tenant_id = ?', lenderTenantId);
  return { ...DEFAULTS, ...(r ? JSON.parse(r.json).drawConditions ?? {} : {}) };
}

/** Called by 39 before a draw is created. Throws when a lender condition is not met. */
export function preDrawChecks(db: any, loan: { lender_tenant_id: string; data: any }) {
  const k = conditionsFor(db, loan.lender_tenant_id);
  if (k.paymentCurrentRequired && loan.data.paymentStatus?.current !== true)
    throw new HttpError(409, 'draw_condition:payment_not_current — your lender requires the monthly payment to be current before a draw is requested');
}
/** Called by 39 before a draw is funded. */
export function preFundChecks(db: any, loan: { lender_tenant_id: string }, draw: { data: any }) {
  const k = conditionsFor(db, loan.lender_tenant_id);
  if (k.signedDocsRequired && !draw.data.signedDocsAt) throw new HttpError(409, 'draw_condition:signed_documents_missing — record the signed draw documents first');
}

/** Business days between two ISO instants (Mon–Fri, UTC). */
export function businessDaysBetween(fromIso: string, toIso: string): number {
  let n = 0; const d = new Date(fromIso); d.setUTCHours(0, 0, 0, 0); const end = new Date(toIso); end.setUTCHours(0, 0, 0, 0);
  while (d < end) { d.setUTCDate(d.getUTCDate() + 1); const w = d.getUTCDay(); if (w !== 0 && w !== 6) n++; }
  return n;
}
export function fundingClock(k: DrawConditions, draw: any, at = now()) {
  if (!draw.signedDocsAt) return { started: false, signedDocsAt: null, businessDaysElapsed: null, statedBusinessDays: k.fundingBusinessDays, overdue: false };
  const end = draw.fundedAt ?? at;
  const el = businessDaysBetween(draw.signedDocsAt, end);
  return { started: true, signedDocsAt: draw.signedDocsAt, fundedAt: draw.fundedAt ?? null, businessDaysElapsed: el, statedBusinessDays: k.fundingBusinessDays,
    overdue: k.fundingBusinessDays !== null && !draw.fundedAt && el > k.fundingBusinessDays };
}

function myLoan(c: any, id: string) {
  const r = need(one(c.db, 'SELECT * FROM lend_loans WHERE id = ? AND lender_tenant_id = ?', id, c.auth.tenantId), 'Loan');
  return { ...r, data: JSON.parse(r.json) };
}

/** Every line of a loan — the lender's view. Exported for the portal. */
export function loanLines(db: any, loan: { project_id: string; data: any }) {
  const d = loan.data;
  const walk = walkProgress(db, loan.project_id);
  const prepaidMap = prepaidByLineFor(db, loan.project_id, d); // live: the Spine's settled-pre-permit list + the loan's own snapshot
  return Object.keys(d.budget).map((lineId) => {
    const budget = d.budget[lineId]; const prepaid = prepaidMap[lineId] ?? 0; const drawn = d.drawnByLine?.[lineId] ?? 0;
    const taskKey = d.lineInfo?.[lineId]?.taskKey ?? null;
    return { lineId, description: d.lineInfo?.[lineId]?.description ?? lineId, taskKey, budgetCents: budget, prepaidCents: prepaid, drawnCents: drawn,
      remainingCents: budget - prepaid - drawn, verifiedPct: d.verifiedPct?.[lineId] ?? 0,
      walkPct: taskKey && walk.byTask[taskKey] ? walk.byTask[taskKey].pct : null };
  });
}

export function mount(app: App) {
  app.get('/lender/draw-conditions', ['lender'], (c) => { requireChannel(); return conditionsFor(c.db, c.auth.tenantId); });
  app.put('/lender/draw-conditions', ['lender'], (c) => {
    requireChannel();
    const r = need(one(c.db, 'SELECT json FROM lend_lenders WHERE tenant_id = ?', c.auth.tenantId), 'Lender profile');
    const k = { ...conditionsFor(c.db, c.auth.tenantId) };
    for (const f of ['paymentCurrentRequired', 'signedDocsRequired'] as const) if (c.body[f] !== undefined) { if (typeof c.body[f] !== 'boolean') throw bad(`${f} must be true or false`); k[f] = c.body[f]; }
    if (c.body.fundingBusinessDays !== undefined) {
      if (c.body.fundingBusinessDays !== null && !(Number.isInteger(c.body.fundingBusinessDays) && c.body.fundingBusinessDays >= 1 && c.body.fundingBusinessDays <= 30)) throw bad('fundingBusinessDays is 1–30, or null');
      k.fundingBusinessDays = c.body.fundingBusinessDays;
    }
    run(c.db, 'UPDATE lend_lenders SET json = ? WHERE tenant_id = ?', JSON.stringify({ ...JSON.parse(r.json), drawConditions: k }), c.auth.tenantId);
    return k;
  });

  app.post('/lender/loans/:id/payment-status', ['lender'], (c) => {
    requireChannel();
    if (typeof c.body.current !== 'boolean') throw bad('current must be true or false');
    const l = myLoan(c, c.params[0]);
    l.data.paymentStatus = { current: c.body.current, asOf: now(), by: c.auth.accountId };
    run(c.db, 'UPDATE lend_loans SET json = ? WHERE id = ?', JSON.stringify(l.data), l.id);
    run(c.db, 'INSERT INTO lend_audit (at, actor, action, entity, detail) VALUES (?,?,?,?,?)', now(), c.auth.tenantId, 'loan.payment_status', l.id, c.body.current ? 'current' : 'not current');
    return l.data.paymentStatus;
  });

  app.post('/lender/draws/:id/signed-docs', ['lender'], (c) => {
    requireChannel();
    const d = need(one(c.db, 'SELECT d.*, l.lender_tenant_id, l.project_id FROM lend_draws d JOIN lend_loans l ON l.id = d.loan_id WHERE d.id = ?', c.params[0]), 'Draw');
    if (d.lender_tenant_id !== c.auth.tenantId) throw new HttpError(404, 'Draw not found');
    const data = JSON.parse(d.json);
    if (data.signedDocsAt) throw new HttpError(409, 'Signed documents already recorded');
    if (c.body.vaultSha256 && !one(c.db, 'SELECT 1 FROM lend_vault WHERE loan_id = ? AND sha256 = ?', d.loan_id, c.body.vaultSha256)) throw bad('vaultSha256 is not in this loan’s vault');
    data.signedDocsAt = now(); data.signedDocsSha256 = c.body.vaultSha256 ?? null;
    run(c.db, 'UPDATE lend_draws SET json = ? WHERE id = ?', JSON.stringify(data), d.id);
    emit(c.db, d.project_id, 'draw.docs_signed', { drawId: d.id }, c.auth.accountId, 'lending');
    return { drawId: d.id, signedDocsAt: data.signedDocsAt, clock: fundingClock(conditionsFor(c.db, c.auth.tenantId), data) };
  });

  // The desk: every loan, every waiting draw, every clock.
  app.get('/lender/desk', ['lender'], (c) => {
    requireChannel();
    const k = conditionsFor(c.db, c.auth.tenantId);
    const loans = all(c.db, 'SELECT * FROM lend_loans WHERE lender_tenant_id = ? ORDER BY created_at', c.auth.tenantId).map((r) => ({ ...r, data: JSON.parse(r.json) }));
    return {
      conditions: k,
      loans: loans.map((l) => {
        const draws = all(c.db, 'SELECT id, state, json, created_at FROM lend_draws WHERE loan_id = ? ORDER BY created_at', l.id).map((d) => ({ id: d.id, state: d.state, createdAt: d.created_at, ...JSON.parse(d.json) }));
        const lines = loanLines(c.db, l);
        return { loanId: l.id, projectId: l.project_id, state: l.state, commitmentCents: l.data.commitmentCents, paymentStatus: l.data.paymentStatus ?? null,
          drawnCents: lines.reduce((s, x) => s + x.drawnCents, 0), remainingCents: lines.reduce((s, x) => s + x.remainingCents, 0),
          coOnFile: !!one(c.db, 'SELECT 1 FROM certificates_of_occupancy WHERE project_id = ?', l.project_id),
          waiting: draws.filter((d) => !['FUNDED', 'REJECTED'].includes(d.state)).map((d) => ({ drawId: d.id, state: d.state, amountCents: d.amountCents, violations: d.violations, clock: fundingClock(k, d) })) };
      }),
    };
  });
  app.get('/lender/loans/:id/lines', ['lender'], (c) => {
    requireChannel();
    const l = myLoan(c, c.params[0]);
    return { loanId: l.id, projectId: l.project_id, lines: loanLines(c.db, l), note: 'Walk % is Smart Path evidence from GPS-locked frames, not approval. A draw still needs the passed inspection.' };
  });
  app.get('/lender/draws/:id/clock', ['lender'], (c) => {
    requireChannel();
    const d = need(one(c.db, 'SELECT d.json, l.lender_tenant_id FROM lend_draws d JOIN lend_loans l ON l.id = d.loan_id WHERE d.id = ?', c.params[0]), 'Draw');
    if (d.lender_tenant_id !== c.auth.tenantId) throw new HttpError(404, 'Draw not found');
    return fundingClock(conditionsFor(c.db, c.auth.tenantId), JSON.parse(d.json));
  });
}
