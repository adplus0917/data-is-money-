// 39 — Smart Lend: the lender's whole working day in one tab (ported from smartlend v0.1).
//
// THE CHANNEL SHIPS GATED OFF. SMARTLEND_CHANNEL_ENABLED defaults to off; while off, every
// lender-channel route refuses with channel_disabled (403). It opens only after counsel clears
// the channel design and Miguel approves a pilot lender. Nothing in this code turns it on.
//
// Rules in code, not policy:
//  1. BuildToKey never lends, never quotes a rate as its own, never holds funds. "Funding" here
//     means the lender recorded a release on ITS rails. No table holds loan money.
//  2. The final 5% is a hard gate: cumulative draws cannot pass 95% of the FUNDABLE holdback
//     (the locked budget minus lines paid up front) until the Certificate of Occupancy is on
//     file — and no officer override opens it.
//  3. Every other gate can be overridden by the lender (their money) only by a named officer with
//     a written reason, written to the append-only audit FIRST. The database refuses an audit
//     row with an officer and no reason.
//  4. Verified progress % is an INPUT (inspections), never derived from draws.
//  5. The approved amount is the ONLY amount (Miguel, Dec 1 ~11:38 PM): an
//     APPROVED decision must record approvedLoanCents, the spine anchor
//     stamps it as its amount of record at the freeze, and closing refuses
//     any commitment that differs from it — either direction. The loan is
//     for construction only, and no loan exists (so no draw can move) until
//     the budget is locked at a closing that matched the approved amount.
//
// Built on the platform instead of beside it: the application is assembled from the verified
// project record (land, design model version, permit + seals, takeoff, track record), and a draw's
// evidence pack is pulled from the platform itself — locked GPS photos, 360 captures, bills, lien
// waivers — plus the platform's own draw gates (inspections, liens, stop-work, CO).
// Module 22 stays as the builder-side draw package for lenders who are NOT on the platform.

import { all, one, run, tx } from '../core/db.ts';
import { App, BUILDER_ROLES, HttpError, bad, forbidden, need, newId, now, requireFields } from '../core/http.ts';
import { appendHomeEvent, assertTenantHasBlob, catalogFor, homeForProject, loadProject, tenantSettings } from '../core/repo.ts';
import { drawGates } from './25-liens.ts';
import { sealStatus, shareBlob } from './29-vendors.ts';
import { ensureLotForProject, lotByProject, recordLoanApproved } from '../spine/store.ts';
import { conditionsFor, fundingClock, preDrawChecks, preFundChecks } from './48-lender-door.ts'; // v8: each lender's own draw conditions
import { emit } from '../core/events.ts';

const FINAL_HOLDBACK_PCT = 95;
const PRODUCT_TYPES = ['fix_and_flip', 'ground_up', 'bridge', 'build_to_rent', 'dscr'];
const INSPECTION_MODES = ['field', 'virtual', 'both'];
const WEIGHTS = { land: 25, design: 15, permits: 25, takeoff: 20, borrower: 15 };
const TRANSITIONS: Record<string, string[]> = { RECEIVED: ['IN_REVIEW', 'DECLINED'], IN_REVIEW: ['TERM_SHEET_ISSUED', 'DECLINED'], TERM_SHEET_ISSUED: ['APPROVED', 'DECLINED'], APPROVED: ['CLOSED'], CLOSED: ['PAID_OFF'], DECLINED: [], PAID_OFF: [] };

export const channelEnabled = () => String(process.env.SMARTLEND_CHANNEL_ENABLED ?? '0').trim() === '1';
function requireChannel() { if (!channelEnabled()) throw new HttpError(403, 'channel_disabled'); }

function audit(db: any, actor: string, action: string, entity: string, detail = '', officer: string | null = null, reason: string | null = null) {
  run(db, 'INSERT INTO lend_audit (at, actor, action, entity, detail, officer, reason) VALUES (?,?,?,?,?,?,?)', now(), actor, action, entity, String(detail).slice(0, 1000), officer, reason);
}
const lenderRow = (db: any, tenantId: string) => { const r = one(db, 'SELECT json, status FROM lend_lenders WHERE tenant_id = ?', tenantId); return r ? { ...JSON.parse(r.json), status: r.status } : null; };
const officerName = (db: any, accountId: string) => { const a = one(db, 'SELECT name, email FROM accounts WHERE id = ?', accountId); return a?.name || a?.email || accountId; };

function loadLoan(c: any, id: string) {
  const r = need(one(c.db, 'SELECT * FROM lend_loans WHERE id = ?', id), 'Loan');
  const isLender = c.auth.role === 'lender' && r.lender_tenant_id === c.auth.tenantId;
  const isBorrower = BUILDER_ROLES.includes(c.auth.role) && r.builder_tenant_id === c.auth.tenantId;
  if (!isLender && !isBorrower) throw new HttpError(404, 'Loan not found');
  return { ...r, data: JSON.parse(r.json), isLender, isBorrower };
}
const saveLoan = (db: any, l: any) => run(db, 'UPDATE lend_loans SET json = ?, state = ? WHERE id = ?', JSON.stringify(l.data), l.state, l.id);
const drawnTotal = (l: any) => Object.values(l.data.drawnByLine as Record<string, number>).reduce((s, x) => s + x, 0);

// ---------- prepaid: what was paid up front is never funded again ----------
// Live's record of prepaid money is the spine lot's settled-pre-permit list (ruling 3),
// matched to loan lines the same way the spine's draw check and the Brain's draw auditor
// match them (line id, description or task key). A loan may also carry prepaidByLine in
// its own record (snapshotted at closing); the larger of the two governs per line.
export function prepaidByLineFor(db: any, projectId: string, d: any): Record<string, number> {
  const settled = (lotByProject(db, projectId)?.settledPrePermit ?? []) as Array<{ lineKey: string; amountCents: number }>;
  const out: Record<string, number> = {};
  for (const [lineId, budget] of Object.entries(d.budget ?? {}) as Array<[string, number]>) {
    const info = d.lineInfo?.[lineId] ?? {};
    const keys = [lineId, info.description ?? '', info.taskKey ?? ''].map((s) => String(s).toLowerCase());
    const fromSettled = settled
      .filter((s) => { const sk = String(s.lineKey).toLowerCase(); return sk.length >= 3 && keys.some((k) => k === sk || k.includes(sk) || sk.includes(k)); })
      .reduce((sum, s) => sum + Number(s.amountCents), 0);
    const prepaid = Math.min(budget, Math.max(fromSettled, Number(d.prepaidByLine?.[lineId] ?? 0)));
    if (prepaid > 0) out[lineId] = prepaid;
  }
  return out;
}
// What the loan actually funds: the locked budget minus every line paid up front. The holdback
// cap and the "last 5% waits for the CO" gate are measured on THIS, never on the gross budget —
// otherwise a prepaid line would let the final dollars out without a CO. (The fundable() fix
// from the v7.2 package, Dec 1 2026 second integration; live reads prepaid from the spine lot
// record — its settled-pre-permit record of truth — not from a second anchor table.)
const fundable = (d: any, prepaid: Record<string, number>) => d.holdbackCents - Object.values(prepaid).reduce((s, x) => s + x, 0);

// ---------- intake: the application assembled from the verified project record ----------
function assembleRecord(db: any, auth: any, projectId: string) {
  const p = loadProject(db, auth, projectId);
  const cat = catalogFor(db, p);
  const parcel: any = p.parcelId ? cat.parcels.get(p.parcelId) : null;
  const plan: any = p.planId ? cat.plans.get(p.planId) : null;
  const pv = parcel ? one(db, 'SELECT verified_at FROM parcels WHERE id = ?', parcel.id) : null;
  const pk = one(db, 'SELECT json FROM permit_packages WHERE project_id = ?', p.id);
  const permit = pk ? JSON.parse(pk.json) : null;
  const issued = permit?.status === 'issued';
  const model = one(db, "SELECT version FROM design_models WHERE project_id = ? AND status = 'CURRENT'", p.id);
  const tk = one(db, 'SELECT json FROM takeoffs WHERE project_id = ? ORDER BY created_at DESC LIMIT 1', p.id);
  const takeoff = tk ? JSON.parse(tk.json) : null;
  const taskOf = new Map(all(db, 'SELECT code, json FROM cost_items WHERE tenant_id = ?', p.builderId).map((r) => [r.code, JSON.parse(r.json).taskKey ?? null]));
  const budgetLines = takeoff && takeoff.costCents !== null ? takeoff.lines.map((l: any) => ({ lineId: l.code, description: l.name, amountCents: l.totalCents, taskKey: taskOf.get(l.code) ?? null })) : [];
  const docs = tenantSettings(db, p.builderId).entityDocs ?? [];
  const completed = one(db, 'SELECT COUNT(*) AS n FROM certificates_of_occupancy co JOIN projects pr ON pr.id = co.project_id WHERE pr.tenant_id = ?', p.builderId).n;
  const record = {
    projectId: p.id,
    land: parcel ? { parcelId: parcel.id, address: parcel.address, zoning: parcel.zoning, floodZone: parcel.floodZone, lotSqFt: parcel.lotWidthFt * parcel.lotDepthFt,
      verified: !!pv?.verified_at && !/DEMO/i.test(parcel.source ?? ''), source: parcel.source,
      // the sq-ft lock draws are measured against: the permitted house, only once the permit is issued
      permittedSqFt: issued && plan ? plan.sqFt : null } : null,
    designModelVersion: model?.version ?? null,
    permits: permit ? { permitNumber: permit.permitNumber ?? null, status: permit.status, sealsOnFile: sealStatus(db, p.id).sealed,
      certificateOfOccupancy: !!one(db, 'SELECT 1 FROM certificates_of_occupancy WHERE project_id = ?', p.id) } : null,
    takeoff: budgetLines.length ? { budgetLines, totalCents: budgetLines.reduce((s: number, l: any) => s + l.amountCents, 0) } : null,
    borrower: { entityName: one(db, 'SELECT name FROM tenants WHERE id = ?', p.builderId).name, entityDocs: docs, completedProjects: Number(completed) },
  };
  let score = 0; const missing: string[] = [];
  if (record.land?.permittedSqFt) score += WEIGHTS.land; else missing.push('land_verdict (verified parcel + permitted sq ft after the permit issues)');
  if (record.land && !record.land.verified) missing.push('land_source_unverified');
  if (record.designModelVersion) score += WEIGHTS.design; else missing.push('design_model');
  if (record.permits?.permitNumber) score += WEIGHTS.permits; else missing.push('permit_package');
  if (record.takeoff) score += WEIGHTS.takeoff; else missing.push('takeoff_budget (every cost line priced)');
  if (docs.length) score += WEIGHTS.borrower; else missing.push('borrower_entity_docs');
  return { record, score, missing };
}

/** Best experience tier the borrower's verified on-platform record qualifies for. */
function tierFor(product: any, completed: number) {
  const ok = (product.experienceTiers ?? []).filter((t: any) => completed >= t.minCompletedProjects);
  return ok.length ? ok.reduce((a: any, b: any) => (b.minCompletedProjects > a.minCompletedProjects ? b : a)) : null;
}


// ---------- Lending agent: ONE read, shared by the desk route and chat ----------
// The /lend/agent read, extracted from the route (Dec 3, 2026): the chat
// never runs a second, weaker read — it explains this one.
export const LENDING_FIRST_QUESTION = 'What kind of real estate investment are you considering?';
export function firstQuestionAnswer(): string {
  const opts = LENDING_INTENTS.map((i) => `${i.label} (routes to ${i.programTypes.length ? i.programTypes.join(', ') : 'an agent walk-through'})`).join('; ');
  return `The first question is: "${LENDING_FIRST_QUESTION}" Your answers: ${opts}. Answer it on this page and it routes your file to the loan type that fits — recording an answer is not an application and moves no money.`;
}
export function lendingAgentRead(db: any, auth: any, projectId: string) {
  const p = loadProject(db, auth, projectId);
  const { record, score, missing } = assembleRecord(db, auth, p.id);
  const intentEv = one(db, "SELECT payload_json, at FROM project_events WHERE project_id = ? AND type = 'lending.intent_recorded' ORDER BY id DESC LIMIT 1", p.id);
  const rawIntent = intentEv ? JSON.parse(intentEv.payload_json) : null;
  const intent = rawIntent ? { key: rawIntent.intent, label: rawIntent.label, programTypes: rawIntent.programTypes, at: intentEv.at } : null;
  const applications = all(db, 'SELECT id, state, created_at FROM lend_applications WHERE project_id = ? ORDER BY created_at', p.id)
    .map((a) => ({ applicationId: a.id, state: a.state, stall: stallFor(a.created_at) }));
  const loans = all(db, 'SELECT id, state, json, created_at FROM lend_loans WHERE project_id = ? ORDER BY created_at', p.id).map((r) => {
    const d = JSON.parse(r.json);
    const drawn = drawnTotal({ data: d });
    const verifiedWeighted = Object.entries(d.budget as Record<string, number>).reduce((s, [k, b]) => s + (b * (d.verifiedPct[k] ?? 0)) / 100, 0);
    const openDraws = all(db, "SELECT id, state, json, created_at FROM lend_draws WHERE loan_id = ? AND state NOT IN ('FUNDED','REJECTED') ORDER BY created_at", r.id)
      .map((dr) => ({ drawId: dr.id, state: dr.state, amountCents: JSON.parse(dr.json).amountCents ?? null, stall: stallFor(dr.created_at) }));
    return { loanId: r.id, state: r.state, commitmentCents: d.commitmentCents, drawnCents: drawn,
      drawnPct: d.holdbackCents > 0 ? Math.round((drawn / d.holdbackCents) * 1000) / 10 : 0,
      verifiedPct: d.holdbackCents > 0 ? Math.round((verifiedWeighted / d.holdbackCents) * 1000) / 10 : 0,
      permittedSqFt: d.permittedSqFt ?? null, maturityDate: d.maturityDate, openDraws };
  });
  const flags: string[] = [];
  if (!intent) flags.push('no_intent_recorded: the first question has not been answered on this record yet');
  for (const a of applications) if (a.stall.level !== 'ok' && !['CLOSED', 'PAID_OFF', 'DECLINED'].includes(a.state)) flags.push(`application_${a.stall.level}:${a.applicationId}`);
  for (const l of loans) for (const dr of l.openDraws) if (dr.stall.level !== 'ok') flags.push(`draw_${dr.stall.level}:${dr.drawId}`);
  for (const l of loans) if (l.drawnPct > l.verifiedPct) flags.push(`drawn_ahead_of_verified:${l.loanId}`);
  return { projectId: p.id, intent, recordScore: score, recordMissing: missing, land: record.land, applications, loans, flags,
    note: 'The lending agent reads the record and explains it — which loan type the recorded intent points at, what the file still needs, where a draw stands against verified work. It proposes; the lender decides. BuildToKey never lends and never holds funds.' };
}

// The real read in plain words for the chat: the first question, the
// recorded intent, the file's completeness and its REAL missing items —
// never an item the read does not carry.
export function lendingAgentAnswer(read: any): string {
  const parts = [firstQuestionAnswer()];
  if (read.intent) parts.push(`On your file, the first question is already answered: "${read.intent.label}" — routes to ${read.intent.programTypes?.length ? read.intent.programTypes.join(', ') : 'an agent walk-through'}.`);
  else parts.push('On your file, the first question has not been answered yet — answer it and the file routes to its loan type.');
  parts.push(`Your file's record score is ${read.recordScore} of 100.`);
  if (read.recordMissing?.length) parts.push(`Missing from your file: ${read.recordMissing.join('; ')}.`);
  else parts.push('Nothing is missing from your file — the assembled record is complete.');
  for (const l of read.loans ?? []) parts.push(`Loan ${l.loanId}: ${l.state}, drawn ${l.drawnPct}% against ${l.verifiedPct}% verified work.`);
  const otherFlags = (read.flags ?? []).filter((f: string) => !f.startsWith('no_intent_recorded'));
  if (otherFlags.length) parts.push(`Flags on the file: ${otherFlags.join('; ')}.`);
  parts.push('BuildToKey never lends and never holds funds — the agent reads the record and explains it; the lender decides.');
  return parts.join(' ');
}

export function mount(app: App) {
  // Status answers even (especially) while gated off.
  // channel_enabled is the snake_case alias the /app test-mode shell has read
  // since the first lender tab shipped; both spellings answer, same value.
  app.get('/lend/status', 'any', () => ({ channelEnabled: channelEnabled(), channel_enabled: channelEnabled(), note: 'BuildToKey is the platform, never the lender. The channel opens only after counsel clears it and Miguel approves a pilot.' }));

  // ---------- lender onboarding: APPLIED → UNDER_REVIEW → APPROVED_TEST → ACTIVE ----------
  app.post('/lend/lender/apply', ['lender'], (c) => {
    requireChannel();
    requireFields(c.body, ['legalName']);
    if (lenderRow(c.db, c.auth.tenantId)) throw new HttpError(409, 'Already applied');
    const d = { legalName: String(c.body.legalName).slice(0, 160), nmlsId: c.body.nmlsId ?? null,
      licenses: Object.fromEntries(Object.entries(c.body.licenses ?? {}).map(([k, v]) => [String(k).toUpperCase().slice(0, 2), String(v).slice(0, 40)])),
      footprintStates: (c.body.footprintStates ?? []).map((s: string) => String(s).toUpperCase().slice(0, 2)),
      capitalType: ['balance_sheet', 'fund', 'correspondent'].includes(c.body.capitalType) ? c.body.capitalType : 'balance_sheet',
      servicingModel: String(c.body.servicingModel ?? 'in-house').slice(0, 80), contacts: c.body.contacts ?? {}, divergenceThresholdPts: 10, counselReviewRef: null };
    run(c.db, 'INSERT INTO lend_lenders (tenant_id, json, status, created_at) VALUES (?,?,?,?)', c.auth.tenantId, JSON.stringify(d), 'APPLIED', now());
    audit(c.db, c.auth.tenantId, 'lender.apply', c.auth.tenantId, d.legalName);
    return { ...d, status: 'APPLIED' };
  });
  app.get('/lend/lender', ['lender'], (c) => need(lenderRow(c.db, c.auth.tenantId), 'Lender profile'));
  app.put('/lend/lender/settings', ['lender'], (c) => {
    requireChannel();
    const r = need(one(c.db, 'SELECT json FROM lend_lenders WHERE tenant_id = ?', c.auth.tenantId), 'Lender profile');
    const d = JSON.parse(r.json);
    if (c.body.divergenceThresholdPts !== undefined) { if (!(Number.isFinite(c.body.divergenceThresholdPts) && c.body.divergenceThresholdPts > 0 && c.body.divergenceThresholdPts <= 100)) throw bad('divergenceThresholdPts must be 1–100'); d.divergenceThresholdPts = c.body.divergenceThresholdPts; }
    run(c.db, 'UPDATE lend_lenders SET json = ? WHERE tenant_id = ?', JSON.stringify(d), c.auth.tenantId);
    return d;
  });
  const step = (from: string, to: string, extra?: (d: any, c: any) => void) => (c: any) => {
    requireChannel();
    const r = need(one(c.db, 'SELECT json, status FROM lend_lenders WHERE tenant_id = ?', c.params[0]), 'Lender');
    if (r.status !== from) throw new HttpError(409, `Lender is ${r.status}`);
    const d = JSON.parse(r.json);
    extra?.(d, c);
    run(c.db, 'UPDATE lend_lenders SET status = ?, json = ? WHERE tenant_id = ?', to, JSON.stringify(d), c.params[0]);
    audit(c.db, 'buildtokey', `lender.${to.toLowerCase()}`, c.params[0], to === 'ACTIVE' ? `counsel review ${d.counselReviewRef}` : '');
    return { tenantId: c.params[0], status: to };
  };
  app.post('/admin/lend/lenders/:id/review', 'admin', step('APPLIED', 'UNDER_REVIEW'));
  app.post('/admin/lend/lenders/:id/approve-test', 'admin', step('UNDER_REVIEW', 'APPROVED_TEST', (d) => {
    const missing = d.footprintStates.filter((s: string) => !d.licenses[s]);
    if (missing.length) throw bad(`Licenses not on file for footprint states: ${missing.join(', ')}`);
  }));
  // The last gate in the system: admin-only, and only with the counsel review recorded.
  app.post('/admin/lend/lenders/:id/activate', 'admin', step('APPROVED_TEST', 'ACTIVE', (d, c) => {
    if (!String(c.body.counselReviewRef ?? '').trim()) throw new HttpError(403, 'Counsel gate not cleared — record the counsel review before any lender goes ACTIVE');
    d.counselReviewRef = String(c.body.counselReviewRef).slice(0, 200);
  }));
  // Test mode = demo only: an APPROVED_TEST lender works only with builders the admin names as pilots.
  app.put('/admin/lend/test-pilots/:tenantId', 'admin', (c) => {
    requireChannel();
    const t = need(one(c.db, "SELECT settings_json FROM tenants WHERE id = ? AND kind = 'builder'", c.params[0]), 'Builder');
    const s = JSON.parse(t.settings_json); s.lendTestPilot = !!c.body.enabled;
    run(c.db, 'UPDATE tenants SET settings_json = ? WHERE id = ?', JSON.stringify(s), c.params[0]);
    return { tenantId: c.params[0], lendTestPilot: s.lendTestPilot };
  });

  // ---------- products: the lender's own; the platform enforces structure, never pricing ----------
  app.post('/lend/products', ['lender'], (c) => {
    requireChannel();
    requireFields(c.body, ['name', 'productType']);
    need(lenderRow(c.db, c.auth.tenantId), 'Lender profile');
    if (!PRODUCT_TYPES.includes(c.body.productType)) throw bad(`productType must be ${PRODUCT_TYPES.join(', ')}`);
    const cents = (v: any, k: string) => (v === null || v === undefined ? null : Number.isSafeInteger(v) && v >= 0 ? v : (() => { throw bad(`${k} must be whole cents`); })());
    const pct = (v: any, k: string, def: number) => (v === undefined ? def : Number.isFinite(v) && v >= 0 && v <= 100 ? v : (() => { throw bad(`${k} must be 0–100`); })());
    const d = { name: String(c.body.name).slice(0, 80), productType: c.body.productType, states: (c.body.states ?? []).map((s: string) => String(s).toUpperCase().slice(0, 2)),
      minLoanCents: cents(c.body.minLoanCents, 'minLoanCents') ?? 0, maxLoanCents: cents(c.body.maxLoanCents, 'maxLoanCents') ?? 0,
      maxLtcPct: pct(c.body.maxLtcPct, 'maxLtcPct', 0), maxLtarvPct: pct(c.body.maxLtarvPct, 'maxLtarvPct', 0),
      // The lender's own pricing matrix: each verified-experience tier carries the lender's leverage, rate and points.
      experienceTiers: (c.body.experienceTiers ?? []).map((t: any) => ({ minCompletedProjects: Math.max(0, Math.floor(Number(t.minCompletedProjects) || 0)), maxLtcPct: pct(t.maxLtcPct, 'tier.maxLtcPct', 0), maxLtarvPct: pct(t.maxLtarvPct, 'tier.maxLtarvPct', 0),
        rateBps: t.rateBps === undefined ? null : Number.isInteger(t.rateBps) && t.rateBps >= 0 ? t.rateBps : (() => { throw bad('tier.rateBps must be whole basis points'); })(),
        originationBps: t.originationBps === undefined ? null : Number.isInteger(t.originationBps) && t.originationBps >= 0 ? t.originationBps : (() => { throw bad('tier.originationBps must be whole basis points'); })() })),
      maxLtpPct: c.body.maxLtpPct === undefined ? null : pct(c.body.maxLtpPct, 'maxLtpPct', 0), pricerEnabled: !!c.body.pricerEnabled,
      termMonths: (c.body.termMonths ?? []).filter((n: any) => Number.isInteger(n) && n > 0), interestOnly: c.body.interestOnly !== false,
      holdbackCapPct: pct(c.body.holdbackCapPct, 'holdbackCapPct', 90), drawFeeCents: cents(c.body.drawFeeCents, 'drawFeeCents'), inspectionFeeCents: cents(c.body.inspectionFeeCents, 'inspectionFeeCents'),
      requiredDocs: (c.body.requiredDocs ?? []).map(String).slice(0, 30), inspectionMode: INSPECTION_MODES.includes(c.body.inspectionMode) ? c.body.inspectionMode : 'both', quickDrawAllowed: !!c.body.quickDrawAllowed };
    const id = newId('lprod');
    run(c.db, 'INSERT INTO lend_products (id, lender_tenant_id, json, published, created_at) VALUES (?,?,?,0,?)', id, c.auth.tenantId, JSON.stringify(d), now());
    return { id, ...d, published: false };
  });
  app.post('/lend/products/:id/publish', ['lender'], (c) => {
    requireChannel();
    const r = need(one(c.db, 'SELECT json FROM lend_products WHERE id = ? AND lender_tenant_id = ?', c.params[0], c.auth.tenantId), 'Product');
    const d = JSON.parse(r.json), v: string[] = [];
    if (d.drawFeeCents === null || d.inspectionFeeCents === null) v.push("fee_schedule_incomplete: publish the lender's draw and inspection fees");
    if (!d.requiredDocs.length) v.push('required_docs_missing: the per-draw document checklist cannot be empty');
    if (!d.states.length) v.push('states_missing: a product must name the states it lends in');
    if (d.maxLoanCents <= 0 || d.maxLtcPct <= 0) v.push('leverage_missing: max loan and max LTC must be set by the lender');
    if (d.pricerEnabled && (!d.experienceTiers.length || d.experienceTiers.some((t: any) => t.rateBps === null || t.originationBps === null || !t.maxLtcPct || !t.maxLtarvPct)))
      v.push('pricer_incomplete: an instant-pricing product needs the lender’s rate, points, LTC and LTARV on every tier');
    if (v.length) throw bad(`Product cannot publish: ${v.join('; ')}`);
    run(c.db, 'UPDATE lend_products SET published = 1 WHERE id = ?', c.params[0]);
    audit(c.db, c.auth.tenantId, 'product.published', c.params[0], d.name);
    return { id: c.params[0], published: true };
  });
  // What a borrower sees: published products of ACTIVE lenders (and, in test mode, of APPROVED_TEST
  // lenders for pilot builders) — the lender's own numbers, labeled with the lender's name.
  app.get('/lend/products', [...BUILDER_ROLES, 'lender'], (c) => {
    requireChannel();
    if (c.auth.role === 'lender') return all(c.db, 'SELECT id, json, published FROM lend_products WHERE lender_tenant_id = ?', c.auth.tenantId).map((r) => ({ id: r.id, published: !!r.published, ...JSON.parse(r.json) }));
    const pilot = !!tenantSettings(c.db, c.auth.tenantId).lendTestPilot;
    const completed = one(c.db, 'SELECT COUNT(*) AS n FROM certificates_of_occupancy co JOIN projects pr ON pr.id = co.project_id WHERE pr.tenant_id = ?', c.auth.tenantId).n;
    return all(c.db, "SELECT p.id, p.json, p.lender_tenant_id, l.status, t.name FROM lend_products p JOIN lend_lenders l ON l.tenant_id = p.lender_tenant_id JOIN tenants t ON t.id = p.lender_tenant_id WHERE p.published = 1")
      .filter((r) => r.status === 'ACTIVE' || (r.status === 'APPROVED_TEST' && pilot))
      .map((r) => { const d = JSON.parse(r.json); return { id: r.id, lender: r.name, lenderTenantId: r.lender_tenant_id, testMode: r.status !== 'ACTIVE', ...d,
        fees: d.drawFeeCents === null ? 'fees quoted per loan' : { drawFeeCents: d.drawFeeCents, inspectionFeeCents: d.inspectionFeeCents }, yourTier: tierFor(d, Number(completed)) }; });
  });

  // ---------- applications: "Send to lender" — one click, no re-collecting ----------
  app.post('/lend/applications', BUILDER_ROLES, (c) => {
    requireChannel();
    requireFields(c.body, ['productId', 'projectId']);
    const pr = need(one(c.db, 'SELECT p.lender_tenant_id, p.json, l.status FROM lend_products p JOIN lend_lenders l ON l.tenant_id = p.lender_tenant_id WHERE p.id = ? AND p.published = 1', c.body.productId), 'Product');
    if (pr.status !== 'ACTIVE' && !(pr.status === 'APPROVED_TEST' && tenantSettings(c.db, c.auth.tenantId).lendTestPilot)) throw new HttpError(403, 'This lender is not active');
    const { record, score, missing } = assembleRecord(c.db, c.auth, c.body.projectId);
    const id = newId('lapp');
    const d = { record, completenessScore: score, missing, history: [{ state: 'RECEIVED', at: now() }], declineReason: null };
    run(c.db, 'INSERT INTO lend_applications (id, lender_tenant_id, product_id, project_id, builder_tenant_id, json, state, created_at) VALUES (?,?,?,?,?,?,?,?)', id, pr.lender_tenant_id, c.body.productId, c.body.projectId, c.auth.tenantId, JSON.stringify(d), 'RECEIVED', now());
    audit(c.db, record.borrower.entityName, 'application.submitted', id, `completeness ${score}; missing: ${missing.join(', ') || 'none'}`);
    return { id, state: 'RECEIVED', completenessScore: score, missing };
  });
  app.get('/lend/applications', [...BUILDER_ROLES, 'lender'], (c) => {
    requireChannel();
    const rows = c.auth.role === 'lender' ? all(c.db, 'SELECT * FROM lend_applications WHERE lender_tenant_id = ? ORDER BY created_at DESC', c.auth.tenantId)
      : all(c.db, 'SELECT * FROM lend_applications WHERE builder_tenant_id = ? ORDER BY created_at DESC', c.auth.tenantId);
    return rows.map((r) => ({ id: r.id, state: r.state, projectId: r.project_id, productId: r.product_id, ...JSON.parse(r.json) }));
  });
  // Decision states are visible to the borrower; a decline always carries its reason.
  app.post('/lend/applications/:id/decision', ['lender'], (c) => {
    requireChannel();
    requireFields(c.body, ['state']);
    const r = need(one(c.db, 'SELECT * FROM lend_applications WHERE id = ? AND lender_tenant_id = ?', c.params[0], c.auth.tenantId), 'Application');
    if (!(TRANSITIONS[r.state] ?? []).includes(c.body.state) || c.body.state === 'CLOSED') throw bad(`Illegal decision transition ${r.state} → ${c.body.state}`);
    const reason = c.body.reason ? String(c.body.reason).slice(0, 1000) : null;
    if (c.body.state === 'DECLINED' && !reason?.trim()) throw bad('A decline requires a reason — the borrower sees it');
    // Miguel's ruling (Dec 1, ~11:38 PM): the approved amount is recorded AT
    // the decision and is the ONLY amount — an approval without the amount is
    // refused, and closing must match this number exactly. The loan is for
    // construction only; everyone works from this one number.
    let approvedLoanCents: number | null = null;
    if (c.body.state === 'APPROVED') {
      if (!Number.isSafeInteger(c.body.approvedLoanCents) || c.body.approvedLoanCents <= 0)
        throw bad('approvedLoanCents is required on an approval — the approved amount is recorded at the decision, and closing must match it exactly');
      approvedLoanCents = c.body.approvedLoanCents;
    }
    const d = JSON.parse(r.json);
    d.history.push({ state: c.body.state, at: now(), reason, by: officerName(c.db, c.auth.accountId), ...(approvedLoanCents !== null ? { approvedLoanCents } : {}) });
    if (c.body.state === 'DECLINED') d.declineReason = reason;
    if (approvedLoanCents !== null) d.approvedLoanCents = approvedLoanCents;
    run(c.db, 'UPDATE lend_applications SET state = ?, json = ? WHERE id = ?', c.body.state, JSON.stringify(d), r.id);
    audit(c.db, c.auth.tenantId, `application.${c.body.state.toLowerCase()}`, r.id, approvedLoanCents !== null ? `approved amount ${approvedLoanCents}` : (reason ?? ''));
    if (c.body.state === 'APPROVED') {
      // Spine (Miguel's ruling, Dec 1 9:43 PM): loan approval is one half of
      // the anchor freeze — the Lot Anchor Budget freezes when the loan is
      // approved AND the lot purchase is confirmed. Recorded on the lot
      // record here, with the approved amount; the freeze stamps when the
      // second event lands and makes that amount the anchor's amount of record.
      try { recordLoanApproved(c.db, ensureLotForProject(c.db, r.builder_tenant_id, r.project_id), r.id, c.auth.accountId, approvedLoanCents!); } catch { /* the decision stands either way */ }
    }
    return { id: r.id, state: c.body.state, ...(approvedLoanCents !== null ? { approvedLoanCents } : {}) };
  });

  // ---------- closing: the approved budget LOCKS and becomes the draw ledger ----------
  app.post('/lend/applications/:id/close', ['lender'], (c) => {
    requireChannel();
    requireFields(c.body, ['commitmentCents', 'annualRateBps', 'maturityDate']);
    const r = need(one(c.db, 'SELECT * FROM lend_applications WHERE id = ? AND lender_tenant_id = ?', c.params[0], c.auth.tenantId), 'Application');
    if (r.state !== 'APPROVED') throw new HttpError(409, 'Close an APPROVED application');
    const a = JSON.parse(r.json);
    if (!a.record.takeoff) throw new HttpError(409, 'No locked budget: the takeoff budget must be complete to close');
    if (!Number.isSafeInteger(c.body.commitmentCents) || c.body.commitmentCents <= 0) throw bad('commitmentCents must be whole cents');
    // Miguel's ruling (Dec 1, ~11:38 PM): the approved amount is the ONLY
    // amount. Closing refuses any commitment that differs from the amount
    // recorded at the APPROVED decision — more or less, either direction.
    // An approval recorded before amounts existed carries no number, and
    // with no number of record there is nothing closing may match, so it
    // cannot close: the approval must be re-recorded with its amount.
    if (!Number.isSafeInteger(a.approvedLoanCents) || a.approvedLoanCents <= 0)
      throw new HttpError(409, 'No approved amount on record for this application — the approval must record approvedLoanCents before the loan can close');
    if (c.body.commitmentCents !== a.approvedLoanCents)
      throw new HttpError(409, `Commitment ${c.body.commitmentCents} does not match the approved amount ${a.approvedLoanCents} — the approved amount is the only amount, and closing refuses any other`);
    if (!Number.isInteger(c.body.annualRateBps) || c.body.annualRateBps < 0) throw bad("annualRateBps is the lender's rate in basis points");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(c.body.maturityDate))) throw bad('maturityDate must be YYYY-MM-DD');
    const product = JSON.parse(one(c.db, 'SELECT json FROM lend_products WHERE id = ?', r.product_id).json);
    const lines = a.record.takeoff.budgetLines;
    const id = newId('loan');
    const d = { applicationId: r.id, budget: Object.fromEntries(lines.map((l: any) => [l.lineId, l.amountCents])), lineInfo: Object.fromEntries(lines.map((l: any) => [l.lineId, { description: l.description, taskKey: l.taskKey }])),
      holdbackCents: a.record.takeoff.totalCents, holdbackCapPct: product.holdbackCapPct, permittedSqFt: a.record.land?.permittedSqFt ?? null, inspectionMode: product.inspectionMode,
      drawnByLine: Object.fromEntries(lines.map((l: any) => [l.lineId, 0])), verifiedPct: Object.fromEntries(lines.map((l: any) => [l.lineId, 0])), prepaidByLine: {} as Record<string, number>,
      commitmentCents: c.body.commitmentCents, approvedLoanCents: a.approvedLoanCents, annualRateBps: c.body.annualRateBps, maturityDate: c.body.maturityDate, payments: [], extensions: [], payoffRequests: [], lastFundedAt: null, closedAt: now(),
      drawFeeCents: product.drawFeeCents ?? null, inspectionFeeCents: product.inspectionFeeCents ?? null, quickDraw: !!product.quickDrawAllowed, lenderName: one(c.db, 'SELECT name FROM tenants WHERE id = ?', r.lender_tenant_id).name };
    // Snapshot what was already paid up front (the lot's settled-pre-permit record, ruling 3)
    // onto the loan, so the database's prepaid_never_drawn trigger guards those lines from
    // day one. Draws re-read the lot record, so settlements recorded later count too.
    d.prepaidByLine = prepaidByLineFor(c.db, r.project_id, d);
    tx(c.db, () => {
      run(c.db, 'INSERT INTO lend_loans (id, application_id, lender_tenant_id, builder_tenant_id, project_id, json, state, created_at) VALUES (?,?,?,?,?,?,?,?)', id, r.id, r.lender_tenant_id, r.builder_tenant_id, r.project_id, JSON.stringify(d), 'ACTIVE', now());
      a.history.push({ state: 'CLOSED', at: now() });
      run(c.db, "UPDATE lend_applications SET state = 'CLOSED', json = ? WHERE id = ?", JSON.stringify(a), r.id);
    });
    audit(c.db, c.auth.tenantId, 'loan.closed', id, `holdback ${d.holdbackCents}; budget locked; commitment matches the approved amount ${a.approvedLoanCents}`);
    return { loanId: id, holdbackCents: d.holdbackCents, fundableCents: fundable(d, d.prepaidByLine), approvedLoanCents: a.approvedLoanCents, budget: d.budget };
  });

  // ---------- draws: tied to verified work ----------
  const computeDraw = (c: any, l: any) => {
    requireFields(c.body, ['lines']);
    const since = l.data.lastFundedAt ?? l.data.closedAt;
    // The evidence pack comes from the platform's own records — the borrower doesn't upload it again.
    const proofs = all(c.db, 'SELECT sha256, status, json FROM proofs WHERE project_id = ? AND created_at > ?', l.project_id, since).map((r) => ({ ...JSON.parse(r.json), sha256: r.sha256, status: r.status }));
    const evidence = {
      walk360: proofs.filter((p) => p.kind === '360_capture').map((p) => p.sha256),
      gpsMedia: proofs.filter((p) => p.status === 'locked').map((p) => p.sha256),
      invoices: all(c.db, 'SELECT id FROM bills WHERE project_id = ? AND created_at > ?', l.project_id, since).map((r) => r.id),
      lienWaivers: all(c.db, 'SELECT id FROM lien_waivers WHERE project_id = ? AND created_at > ?', l.project_id, since).map((r) => r.id),
    };
    const violations: string[] = [];
    if (!evidence.walk360.length) violations.push('evidence_incomplete:walk360');
    if (!evidence.gpsMedia.length) violations.push('evidence_incomplete:gps_media');
    if (!evidence.invoices.length) violations.push('evidence_incomplete:invoices');
    if (!evidence.lienWaivers.length) violations.push('evidence_incomplete:lien_waivers');
    let amount = 0;
    const prepaid = prepaidByLineFor(c.db, l.project_id, l.data);
    const lines = (c.body.lines as any[]).map((x) => ({ lineId: String(x.lineId), pctComplete: Number(x.pctComplete) }));
    for (const x of lines) {
      const budget = l.data.budget[x.lineId];
      if (budget === undefined) { violations.push(`unknown_line:${x.lineId}`); continue; }
      if (!(x.pctComplete >= 0 && x.pctComplete <= 100)) throw bad('pctComplete must be 0–100 (cumulative)');
      const claimed = Math.round((x.pctComplete / 100) * budget);
      if (claimed > budget) violations.push(`exceeds_budget_line:${x.lineId}`);
      if (claimed > Math.round((l.data.verifiedPct[x.lineId] / 100) * budget)) violations.push(`exceeds_verified_completion:${x.lineId}`);
      // Schedule of values: what was paid up front (e.g. architect, engineer) is never drawn again.
      const pp = prepaid[x.lineId] ?? 0;
      if (pp > 0 && claimed > budget - pp) violations.push(`prepaid_line:${x.lineId}`);
      amount += Math.max(0, claimed - l.data.drawnByLine[x.lineId]);
    }
    const after = drawnTotal(l) + amount;
    const isFinal = !!c.body.isFinal;
    if (!isFinal && after > Math.round((l.data.holdbackCapPct / 100) * fundable(l.data, prepaid))) violations.push('holdback_cap_exceeded');
    const coOnFile = !!one(c.db, 'SELECT 1 FROM certificates_of_occupancy WHERE project_id = ?', l.project_id);
    if (after > Math.round((FINAL_HOLDBACK_PCT / 100) * fundable(l.data, prepaid)) && !coOnFile) violations.push('final_5pct_requires_co'); // HARD GATE
    // The platform's own gates: municipal inspections, open liens, stop-work orders, unpaid-waiver flags.
    const taskKeys = [...new Set(lines.map((x) => l.data.lineInfo[x.lineId]?.taskKey).filter(Boolean))] as string[];
    for (const f of drawGates(c.db, l.project_id, l.builder_tenant_id, taskKeys, false).flags.filter((f: any) => f.severity === 'block')) violations.push(`platform:${f.message}`);
    const inspectionRequired = c.body.inspectionRequired ?? l.data.inspectionMode !== 'virtual';
    // The lender's per-draw fee is shown BEFORE submission and comes off the disbursement.
    const feeCents = l.data.drawFeeCents ?? null;
    return { lines, evidence, isFinal, amountCents: amount, feeCents, netCents: feeCents === null ? null : Math.max(0, amount - feeCents), violations, inspectionRequired: !!inspectionRequired, inspectionDone: false, overridden: false, rejectReason: null };
  };
  const openDraw = (c: any) => {
    const l = loadLoan(c, c.params[0]);
    if (!l.isBorrower) throw forbidden();
    if (l.state !== 'ACTIVE') throw new HttpError(409, `Loan is ${l.state}`);
    return l;
  };
  // What the borrower sees before pressing submit: amount, the lender's fee, net, and every check.
  app.post('/lend/loans/:id/draws/preview', BUILDER_ROLES, (c) => { requireChannel(); return computeDraw(c, openDraw(c)); });
  app.post('/lend/loans/:id/draws', BUILDER_ROLES, (c) => {
    requireChannel();
    const l = openDraw(c);
    preDrawChecks(c.db, l); // e.g. "payment must be current before a draw is requested"
    if (one(c.db, "SELECT 1 FROM lend_draws WHERE loan_id = ? AND state NOT IN ('FUNDED','REJECTED')", l.id)) throw new HttpError(409, 'A draw is already open on this loan');
    const d: any = computeDraw(c, l);
    const id = newId('ldraw');
    d.submittedAt = now();
    // Quick draw (the lender's opt-in per product): every evidence check and gate clean → approved for release
    // on the verified amount, no manual review queue. Funding still happens on the lender's rails.
    const quick = l.data.quickDraw && d.violations.length === 0 && !d.inspectionRequired;
    d.quickDraw = quick;
    run(c.db, 'INSERT INTO lend_draws (id, loan_id, json, state, created_at) VALUES (?,?,?,?,?)', id, l.id, JSON.stringify(d), quick ? 'APPROVED' : 'SUBMITTED', now());
    audit(c.db, 'borrower', 'draw.submitted', id, `amount ${d.amountCents}; violations: ${d.violations.join(', ') || 'none'}`);
    if (quick) audit(c.db, 'platform', 'draw.quick_approved', id, 'lender quick-draw opt-in; every check passed');
    return { id, state: quick ? 'APPROVED' : 'SUBMITTED', ...d };
  });
  const loadDraw = (c: any) => {
    const r = need(one(c.db, 'SELECT * FROM lend_draws WHERE id = ?', c.params[0]), 'Draw');
    const l = loadLoan(c, r.loan_id);
    return { draw: { ...r, data: JSON.parse(r.json) }, loan: l };
  };
  const saveDraw = (c: any, dr: any) => run(c.db, 'UPDATE lend_draws SET state = ?, json = ? WHERE id = ?', dr.state, JSON.stringify(dr.data), dr.id);
  app.get('/lend/loans/:id/draws', [...BUILDER_ROLES, 'lender'], (c) => { requireChannel(); const l = loadLoan(c, c.params[0]); return all(c.db, 'SELECT id, state, json, created_at FROM lend_draws WHERE loan_id = ? ORDER BY created_at', l.id).map((r) => ({ id: r.id, state: r.state, createdAt: r.created_at, ...JSON.parse(r.json) })); });
  app.post('/lend/draws/:id/evidence-check', ['lender'], (c) => {
    requireChannel();
    const { draw, loan } = loadDraw(c);
    if (!loan.isLender) throw forbidden();
    if (draw.state !== 'SUBMITTED') throw new HttpError(409, `Draw is ${draw.state}`);
    draw.state = draw.data.inspectionRequired ? 'INSPECTION' : 'LENDER_REVIEW';
    saveDraw(c, draw);
    return { id: draw.id, state: draw.state };
  });
  // Inspections: the inspector's ACTUAL completion % per line — never the borrower's claim — sets the caps.
  app.post('/lend/draws/:id/inspections', ['lender'], (c) => {
    requireChannel();
    const { draw, loan } = loadDraw(c);
    if (!loan.isLender) throw forbidden();
    if (draw.state === 'SUBMITTED') { draw.data.inspectionRequired = true; draw.state = 'INSPECTION'; saveDraw(c, draw); }
    if (draw.state !== 'INSPECTION') throw new HttpError(409, `Draw is ${draw.state}, not awaiting inspection`);
    const mode = INSPECTION_MODES.includes(c.body.mode) ? c.body.mode : loan.data.inspectionMode;
    const id = newId('linsp');
    run(c.db, 'INSERT INTO lend_inspections (id, loan_id, draw_id, json, status, created_at) VALUES (?,?,?,?,?,?)', id, loan.id, draw.id, JSON.stringify({ mode, verifiedPctByLine: {}, reportSha256: null }), 'ORDERED', now());
    audit(c.db, c.auth.tenantId, 'inspection.ordered', id, `draw ${draw.id}; mode ${mode}`);
    return { id, mode, status: 'ORDERED' };
  });
  app.post('/lend/inspections/:id/complete', ['lender'], (c) => {
    requireChannel();
    requireFields(c.body, ['verifiedPctByLine', 'reportSha256']);
    const ins = need(one(c.db, 'SELECT * FROM lend_inspections WHERE id = ?', c.params[0]), 'Inspection');
    const loan = loadLoan(c, ins.loan_id);
    if (!loan.isLender) throw forbidden();
    if (ins.status !== 'ORDERED') throw new HttpError(409, 'Inspection already completed');
    assertTenantHasBlob(c.db, c.auth.tenantId, c.body.reportSha256);
    for (const [line, pct] of Object.entries(c.body.verifiedPctByLine as Record<string, number>)) {
      if (loan.data.budget[line] === undefined) throw bad(`Unknown budget line ${line}`);
      loan.data.verifiedPct[line] = Math.max(0, Math.min(100, Number(pct)));
    }
    saveLoan(c.db, loan);
    const dr = { ...one(c.db, 'SELECT * FROM lend_draws WHERE id = ?', ins.draw_id) } as any;
    dr.data = JSON.parse(dr.json);
    // Violations the inspection resolved drop off; everything else stays.
    dr.data.violations = dr.data.violations.filter((v: string) => {
      if (!v.startsWith('exceeds_verified_completion:')) return true;
      const line = v.split(':')[1], req = dr.data.lines.find((x: any) => x.lineId === line);
      const budget = loan.data.budget[line];
      return Math.round((req.pctComplete / 100) * budget) > Math.round((loan.data.verifiedPct[line] / 100) * budget);
    });
    dr.data.inspectionDone = true; dr.state = 'LENDER_REVIEW';
    run(c.db, 'UPDATE lend_draws SET state = ?, json = ? WHERE id = ?', dr.state, JSON.stringify(dr.data), dr.id);
    run(c.db, "UPDATE lend_inspections SET status = 'COMPLETED', json = ? WHERE id = ?", JSON.stringify({ ...JSON.parse(ins.json), verifiedPctByLine: c.body.verifiedPctByLine, reportSha256: c.body.reportSha256 }), ins.id);
    audit(c.db, 'inspector', 'inspection.completed', ins.id, `verified ${JSON.stringify(c.body.verifiedPctByLine)}`);
    return { id: ins.id, status: 'COMPLETED', drawState: dr.state, remainingViolations: dr.data.violations };
  });
  // Approval: violations block unless a NAMED officer overrides with a written reason — except the CO gate.
  app.post('/lend/draws/:id/approve', ['lender'], (c) => {
    requireChannel();
    const { draw, loan } = loadDraw(c);
    if (!loan.isLender) throw forbidden();
    if (draw.state !== 'LENDER_REVIEW') throw new HttpError(409, `Cannot approve a draw in state ${draw.state}`);
    if (draw.data.violations.includes('final_5pct_requires_co')) throw new HttpError(409, 'The final 5% of the holdback releases only with the Certificate of Occupancy on file — this gate cannot be overridden');
    const officer = officerName(c.db, c.auth.accountId);
    if (draw.data.violations.length) {
      const reason = String(c.body.overrideReason ?? '').trim();
      if (!reason) throw new HttpError(409, `Draw has gate violations (${draw.data.violations.join(', ')}); funding it needs a named officer and a written override reason`);
      audit(c.db, officer, 'draw.gate_override', draw.id, `violations overridden: ${draw.data.violations.join(', ')}`, officer, reason); // written FIRST
      draw.data.overridden = true;
    }
    draw.state = 'APPROVED';
    saveDraw(c, draw);
    audit(c.db, officer, 'draw.approved', draw.id, `amount ${draw.data.amountCents}`);
    return { id: draw.id, state: 'APPROVED', overridden: draw.data.overridden };
  });
  // Funding = the lender recorded the release on ITS rails (their reference). No money moves here.
  app.post('/lend/draws/:id/fund', ['lender'], (c) => {
    requireChannel();
    requireFields(c.body, ['releaseRef']);
    const { draw, loan } = loadDraw(c);
    if (!loan.isLender) throw forbidden();
    if (draw.state !== 'APPROVED') throw new HttpError(409, `Cannot fund a draw in state ${draw.state}`);
    preFundChecks(c.db, loan, draw); // e.g. "signed draw documents first"
    for (const x of draw.data.lines) loan.data.drawnByLine[x.lineId] = Math.max(loan.data.drawnByLine[x.lineId], Math.round((x.pctComplete / 100) * loan.data.budget[x.lineId]));
    loan.data.lastFundedAt = now();
    draw.state = 'FUNDED'; draw.data.releaseRef = String(c.body.releaseRef).slice(0, 80); draw.data.fundedAt = now();
    saveLoan(c.db, loan); saveDraw(c, draw);
    audit(c.db, c.auth.tenantId, 'draw.funded', draw.id, `amount ${draw.data.amountCents}; cumulative ${drawnTotal(loan)}; lender release ${draw.data.releaseRef}`);
    return { id: draw.id, state: 'FUNDED', drawnCents: drawnTotal(loan) };
  });
  app.post('/lend/draws/:id/reject', ['lender'], (c) => {
    requireChannel();
    const { draw, loan } = loadDraw(c);
    if (!loan.isLender) throw forbidden();
    if (['FUNDED', 'REJECTED'].includes(draw.state)) throw new HttpError(409, `Cannot reject a draw in state ${draw.state}`);
    const reason = String(c.body.reason ?? '').trim();
    if (!reason) throw bad('A rejection requires a reason');
    draw.state = 'REJECTED'; draw.data.rejectReason = reason;
    saveDraw(c, draw);
    audit(c.db, c.auth.tenantId, 'draw.rejected', draw.id, reason);
    return { id: draw.id, state: 'REJECTED' };
  });

  // ---------- instant pricing front door (the lender's own matrix, in the lender's name) ----------
  // The borrower brings the deal numbers; the platform fills what it already knows (land price, the priced
  // construction budget, the VERIFIED completed-project count). The ARV is the borrower's own number — the
  // platform never estimates it. Every figure is the LENDER's terms, labeled with the lender's name.
  app.post('/lend/quote', BUILDER_ROLES, (c) => {
    requireChannel();
    let purchase = c.body.purchaseCents ?? null, construction = c.body.constructionCents ?? null, prefilled: string[] = [];
    if (c.body.projectId) {
      const p = loadProject(c.db, c.auth, c.body.projectId);
      const parcel: any = p.parcelId ? catalogFor(c.db, p).parcels.get(p.parcelId) : null;
      if (purchase === null && parcel?.listPriceCents != null) { purchase = parcel.listPriceCents; prefilled.push('purchase price from the land record'); }
      const tk = one(c.db, 'SELECT json FROM takeoffs WHERE project_id = ? ORDER BY created_at DESC LIMIT 1', p.id);
      const cost = tk ? JSON.parse(tk.json).costCents : null;
      if (construction === null && cost != null) { construction = cost; prefilled.push('construction budget from your priced takeoff'); }
    }
    const arv = c.body.arvCents;
    for (const [k, v] of [['purchaseCents', purchase], ['constructionCents', construction], ['arvCents', arv]] as const)
      if (!Number.isSafeInteger(v) || (v as number) < 0) throw bad(`${k} is needed (whole cents)${k === 'arvCents' ? ' — your after-repair value; the platform never estimates it' : ''}`);
    const term = Number.isInteger(c.body.termMonths) ? c.body.termMonths : null;
    const completed = Number(one(c.db, 'SELECT COUNT(*) AS n FROM certificates_of_occupancy co JOIN projects pr ON pr.id = co.project_id WHERE pr.tenant_id = ?', c.auth.tenantId).n);
    const pilot = !!tenantSettings(c.db, c.auth.tenantId).lendTestPilot;
    const total = purchase + construction;
    const offers = all(c.db, 'SELECT p.id, p.json, t.name, l.status FROM lend_products p JOIN lend_lenders l ON l.tenant_id = p.lender_tenant_id JOIN tenants t ON t.id = p.lender_tenant_id WHERE p.published = 1')
      .filter((r) => r.status === 'ACTIVE' || (r.status === 'APPROVED_TEST' && pilot))
      .map((r) => {
        const d = JSON.parse(r.json);
        const base = { productId: r.id, lender: r.name, product: d.name, productType: d.productType, testMode: r.status !== 'ACTIVE' };
        if (!d.pricerEnabled) return { ...base, eligible: null, note: `${r.name} prices this product per loan — send the application for terms` };
        const tier = tierFor(d, completed);
        if (!tier) return { ...base, eligible: false, note: 'Your verified completed projects are below this product’s first tier' };
        const months = term && d.termMonths.includes(term) ? term : Math.max(...(d.termMonths.length ? d.termMonths : [12]));
        const byLtc = Math.floor(total * tier.maxLtcPct / 100), byArv = Math.floor(arv * tier.maxLtarvPct / 100);
        const loan = Math.min(byLtc, byArv, d.maxLoanCents);
        if (loan < d.minLoanCents || loan <= 0) return { ...base, eligible: false, note: 'This deal is below the lender’s minimum loan' };
        const limitedBy = loan === d.maxLoanCents ? 'max loan' : loan === byArv ? 'loan-to-ARV' : 'loan-to-cost';
        const holdback = Math.min(construction, loan);
        let initial = loan - holdback;
        if (d.maxLtpPct !== null) initial = Math.min(initial, Math.floor(purchase * d.maxLtpPct / 100));
        const points = Math.round(loan * tier.originationBps / 10_000);
        const monthlyIfFullyDrawn = Math.round(loan * tier.rateBps / 10_000 / 12);
        const cashToClose = Math.max(0, purchase - initial) + points;
        const carry = monthlyIfFullyDrawn * months;
        return { ...base, eligible: true, tier: { minCompletedProjects: tier.minCompletedProjects, yourCompletedProjects: completed },
          loanAmountCents: loan, limitedBy, initialAdvanceCents: initial, rehabHoldbackCents: holdback, ltcPct: Math.round(loan / total * 1000) / 10, ltarvPct: arv ? Math.round(loan / arv * 1000) / 10 : null,
          rateBps: tier.rateBps, originationBps: tier.originationBps, pointsCents: points, termMonths: months, interestOnly: d.interestOnly,
          monthlyInterestIfFullyDrawnCents: monthlyIfFullyDrawn, cashToCloseCents: cashToClose,
          drawFeeCents: d.drawFeeCents, inspectionFeeCents: d.inspectionFeeCents,
          estProfitCents: arv - total - points - carry, profitNote: 'Before selling costs; interest shown as if fully drawn for the whole term (worst case)',
          cashToCloseNote: 'Down payment on the purchase + the lender’s points. Title, insurance and closing costs are not included.' };
      })
      .sort((a: any, b: any) => (b.eligible === true ? 1 : 0) - (a.eligible === true ? 1 : 0) || (a.cashToCloseCents ?? 9e15) - (b.cashToCloseCents ?? 9e15));
    const id = newId('lq');
    const quote = { id, at: now(), inputs: { purchaseCents: purchase, constructionCents: construction, arvCents: arv, termMonths: term, projectId: c.body.projectId ?? null }, prefilled, verifiedCompletedProjects: completed, offers,
      note: 'Indicative terms from each lender’s own published pricing — not a commitment, approval or rate lock. BuildToKey is not the lender and quotes no rate of its own.' };
    run(c.db, 'INSERT INTO lend_quotes (id, tenant_id, json, created_at) VALUES (?,?,?,?)', id, c.auth.tenantId, JSON.stringify(quote), now());
    return quote;
  });
  app.get('/lend/quotes/:id', BUILDER_ROLES, (c) => { requireChannel(); return JSON.parse(need(one(c.db, 'SELECT json FROM lend_quotes WHERE id = ? AND tenant_id = ?', c.params[0], c.auth.tenantId), 'Quote').json); });

  // ---------- the borrower portal + the lender's pipeline ----------
  const loanSummary = (db: any, r: any) => {
    const d = JSON.parse(r.json), drawn = drawnTotal({ data: d });
    const draws = all(db, 'SELECT id, state, json, created_at FROM lend_draws WHERE loan_id = ? ORDER BY created_at', r.id).map((x) => { const j = JSON.parse(x.json); return { id: x.id, state: x.state, createdAt: x.created_at, amountCents: j.amountCents, feeCents: j.feeCents, violations: j.violations, quickDraw: !!j.quickDraw, evidence: { photos: j.evidence.gpsMedia.length, walk360: j.evidence.walk360.length, invoices: j.evidence.invoices.length, lienWaivers: j.evidence.lienWaivers.length }, lines: j.lines }; });
    const verified = d.holdbackCents > 0 ? Math.round((Object.entries(d.budget as Record<string, number>).reduce((s, [k, b]) => s + b * d.verifiedPct[k] / 100, 0) / d.holdbackCents) * 1000) / 10 : 0;
    const toMat = Math.round((Date.parse(d.maturityDate) - Date.now()) / 86_400_000);
    const p = one(db, "SELECT json_extract(json, '$.intake.contact.name') AS n FROM projects WHERE id = ?", r.project_id);
    const fund = fundable(d, prepaidByLineFor(db, r.project_id, d));
    return { loanId: r.id, state: r.state, projectId: r.project_id, project: p?.n ?? null, lender: d.lenderName ?? null, holdbackCents: d.holdbackCents, fundableCents: fund, drawnCents: drawn, remainingCents: fund - drawn,
      drawnPct: d.holdbackCents ? Math.round(drawn / d.holdbackCents * 1000) / 10 : 0, verifiedProgressPct: verified, annualRateBps: d.annualRateBps, maturityDate: d.maturityDate, daysToMaturity: toMat,
      maturityAlert: [30, 60, 90].find((t) => toMat <= t) ?? null, drawFeeCents: d.drawFeeCents ?? null, inspectionFeeCents: d.inspectionFeeCents ?? null, quickDraw: !!d.quickDraw,
      lines: Object.entries(d.budget as Record<string, number>).map(([k, b]) => ({ lineId: k, description: d.lineInfo[k]?.description ?? k, budgetCents: b, drawnCents: d.drawnByLine[k], verifiedPct: d.verifiedPct[k] })),
      draws, payments: d.payments, extensions: d.extensions, payoffRequests: d.payoffRequests ?? [] };
  };
  app.get('/lend/loans', [...BUILDER_ROLES, 'lender'], (c) => {
    requireChannel();
    const rows = c.auth.role === 'lender' ? all(c.db, 'SELECT * FROM lend_loans WHERE lender_tenant_id = ? ORDER BY created_at DESC', c.auth.tenantId) : all(c.db, 'SELECT * FROM lend_loans WHERE builder_tenant_id = ? ORDER BY created_at DESC', c.auth.tenantId);
    return rows.map((r) => loanSummary(c.db, r));
  });
  app.post('/lend/loans/:id/payoff-request', BUILDER_ROLES, (c) => {
    requireChannel();
    const l = loadLoan(c, c.params[0]);
    if (!l.isBorrower) throw forbidden();
    (l.data.payoffRequests ??= []).push({ at: now(), payoffDate: /^\d{4}-\d{2}-\d{2}$/.test(String(c.body.payoffDate ?? '')) ? c.body.payoffDate : null, status: 'REQUESTED' });
    saveLoan(c.db, l);
    audit(c.db, 'borrower', 'payoff.requested', l.id, c.body.payoffDate ?? '');
    return { requested: true, note: `${l.data.lenderName ?? 'The lender'} issues the binding payoff statement` };
  });
  app.get('/lend/pipeline', ['lender'], (c) => {
    requireChannel();
    const apps = all(c.db, 'SELECT id, state, project_id, json, created_at FROM lend_applications WHERE lender_tenant_id = ? ORDER BY created_at DESC', c.auth.tenantId).map((r) => { const d = JSON.parse(r.json); return { id: r.id, state: r.state, projectId: r.project_id, createdAt: r.created_at, borrower: d.record.borrower.entityName, address: d.record.land?.address ?? null, completenessScore: d.completenessScore, missing: d.missing, budgetCents: d.record.takeoff?.totalCents ?? null, declineReason: d.declineReason }; });
    const loans = all(c.db, 'SELECT * FROM lend_loans WHERE lender_tenant_id = ?', c.auth.tenantId).map((r) => loanSummary(c.db, r));
    const open = loans.flatMap((l) => l.draws.filter((d: any) => !['FUNDED', 'REJECTED'].includes(d.state)).map((d: any) => ({ ...d, loanId: l.loanId, project: l.project, ageHours: Math.round((Date.now() - Date.parse(d.createdAt)) / 3_600_000) })));
    const funded = all(c.db, "SELECT d.json FROM lend_draws d JOIN lend_loans l ON l.id = d.loan_id WHERE l.lender_tenant_id = ? AND d.state = 'FUNDED'", c.auth.tenantId).map((r) => JSON.parse(r.json)).filter((d) => d.submittedAt && d.fundedAt);
    const turn = funded.length ? Math.round(funded.reduce((s, d) => s + (Date.parse(d.fundedAt) - Date.parse(d.submittedAt)), 0) / funded.length / 3_600_000 * 10) / 10 : null;
    const active = loans.filter((l) => l.state === 'ACTIVE');
    return { stages: Object.fromEntries(['RECEIVED', 'IN_REVIEW', 'TERM_SHEET_ISSUED', 'APPROVED', 'CLOSED', 'DECLINED', 'PAID_OFF'].map((s) => [s, apps.filter((a) => a.state === s).length])), applications: apps,
      drawQueue: open.sort((a, b) => b.ageHours - a.ageHours), avgDrawTurnaroundHours: turn,
      maturityWall: { d30: active.filter((l) => l.daysToMaturity <= 30).length, d60: active.filter((l) => l.daysToMaturity > 30 && l.daysToMaturity <= 60).length, d90: active.filter((l) => l.daysToMaturity > 60 && l.daysToMaturity <= 90).length },
      payoffRequests: loans.flatMap((l) => l.payoffRequests.filter((p: any) => p.status === 'REQUESTED').map((p: any) => ({ loanId: l.loanId, project: l.project, ...p }))) };
  });

  // ---------- vault: versioned, hashed, never edited; insurance expiry surfaces early ----------
  app.post('/lend/loans/:id/vault', [...BUILDER_ROLES, 'lender'], (c) => {
    requireChannel();
    requireFields(c.body, ['name', 'docType', 'sha256']);
    const l = loadLoan(c, c.params[0]);
    assertTenantHasBlob(c.db, c.auth.tenantId, c.body.sha256);
    shareBlob(c.db, c.body.sha256, c.auth.tenantId, l.isLender ? l.builder_tenant_id : l.lender_tenant_id);
    const version = one(c.db, 'SELECT COUNT(*) AS n FROM lend_vault WHERE loan_id = ? AND name = ?', l.id, c.body.name).n + 1;
    if (c.body.expiresOn && !/^\d{4}-\d{2}-\d{2}$/.test(c.body.expiresOn)) throw bad('expiresOn must be YYYY-MM-DD');
    run(c.db, 'INSERT INTO lend_vault (loan_id, name, doc_type, version, sha256, uploaded_by, expires_on, at) VALUES (?,?,?,?,?,?,?,?)', l.id, String(c.body.name).slice(0, 120), String(c.body.docType).slice(0, 40), version, c.body.sha256, c.auth.accountId, c.body.expiresOn ?? null, now());
    return { name: c.body.name, version, sha256: c.body.sha256 };
  });
  app.get('/lend/loans/:id/vault', [...BUILDER_ROLES, 'lender'], (c) => { requireChannel(); const l = loadLoan(c, c.params[0]); return all(c.db, 'SELECT name, doc_type, version, sha256, uploaded_by, expires_on, at FROM lend_vault WHERE loan_id = ? ORDER BY id', l.id); });
  app.get('/lend/insurance-alerts', ['lender'], (c) => {
    requireChannel();
    const asOf = (c.url.searchParams.get('asOf') ?? now()).slice(0, 10), days = Number(c.url.searchParams.get('withinDays') ?? 30);
    const horizon = new Date(Date.parse(asOf + 'T00:00:00Z') + days * 86_400_000).toISOString().slice(0, 10);
    return all(c.db, "SELECT v.loan_id, v.name, v.version, v.expires_on FROM lend_vault v JOIN lend_loans l ON l.id = v.loan_id WHERE l.lender_tenant_id = ? AND v.doc_type = 'insurance_cert' AND v.expires_on IS NOT NULL AND v.expires_on <= ?", c.auth.tenantId, horizon);
  });

  // ---------- servicing: arithmetic on the lender's own rate; interest on DRAWN funds only ----------
  const servicing = (db: any, l: any, asOf: string, days: number, feesCents = 0) => {
    const drawn = drawnTotal(l);
    const interest = Math.round((drawn * l.data.annualRateBps / 10_000) * days / 365);
    const toMaturity = Math.round((Date.parse(l.data.maturityDate) - Date.parse(asOf)) / 86_400_000);
    // Defect #25 (Tyler Kruse, Dec 11): the product lists an inspection fee, but the payoff
    // sample never said whether it was paid, waived or excluded. State it, never guess it:
    // the loan record carries the lender's per-inspection fee (copied from the product at
    // closing), and this platform never collects that fee — not at a draw (only the draw fee
    // comes off a disbursement) and not in this payoff total. So the disposition is EXCLUDED:
    // $0 of it is inside totalCents, named here so nobody has to infer it from silence.
    const inspectionFeeCents = Number.isSafeInteger(l.data.inspectionFeeCents) ? l.data.inspectionFeeCents : null;
    const completedInspections = one(db, "SELECT COUNT(*) AS n FROM lend_inspections WHERE loan_id = ? AND status = 'COMPLETED'", l.id)?.n ?? 0;
    const inspectionFee = inspectionFeeCents === null
      ? { feeCentsPerInspection: null, completedInspections, disposition: 'not_recorded_on_loan', includedInPayoffCents: 0,
          explanation: 'No inspection fee is recorded on this loan, so none is included in this payoff total. The lender issues the binding payoff statement.' }
      : { feeCentsPerInspection: inspectionFeeCents, completedInspections, disposition: 'excluded_from_payoff_total', includedInPayoffCents: 0,
          explanation: `The lender's inspection fee of ${inspectionFeeCents} cents per inspection is EXCLUDED from this payoff total: $0 of it is included, it was not collected through this platform at any draw, and it is not waived by this statement — if the lender charges it, that happens on the lender's own statement, outside this total.` };
    return { loanId: l.id, asOf, drawnCents: drawn, remainingHoldbackCents: fundable(l.data, prepaidByLineFor(db, l.project_id, l.data)) - drawn, accruedInterestCents: interest, daysAccrued: days,
      payoff: { principalDrawnCents: drawn, accruedInterestCents: interest, feesCents, totalCents: drawn + interest + feesCents, inspectionFee, note: 'The lender issues the binding payoff figure; this is the model of it' },
      daysToMaturity: toMaturity, maturityAlert: [30, 60, 90].find((t) => toMaturity <= t) ?? null };
  };
  app.get('/lend/loans/:id/servicing', [...BUILDER_ROLES, 'lender'], (c) => {
    requireChannel();
    const l = loadLoan(c, c.params[0]);
    const fees = Number(c.url.searchParams.get('feesCents') ?? 0);
    return { ...servicing(c.db, l, (c.url.searchParams.get('asOf') ?? now()).slice(0, 10), Number(c.url.searchParams.get('days') ?? 30), Number.isSafeInteger(fees) ? fees : 0), payments: l.data.payments, extensions: l.data.extensions, state: l.state };
  });
  app.post('/lend/loans/:id/payments', ['lender'], (c) => {
    requireChannel();
    requireFields(c.body, ['amountCents', 'at']);
    const l = loadLoan(c, c.params[0]);
    if (!l.isLender) throw forbidden();
    if (!Number.isSafeInteger(c.body.amountCents) || c.body.amountCents <= 0) throw bad('amountCents must be whole cents');
    l.data.payments.push({ at: c.body.at, amountCents: c.body.amountCents, kind: ['interest', 'principal', 'fee'].includes(c.body.kind) ? c.body.kind : 'interest', ref: c.body.ref ?? null });
    saveLoan(c.db, l);
    audit(c.db, 'servicing', 'payment.recorded', l.id, `${c.body.kind ?? 'interest'} ${c.body.amountCents} on ${c.body.at}`);
    return { recorded: true, payments: l.data.payments.length };
  });
  app.post('/lend/loans/:id/extensions', BUILDER_ROLES, (c) => {
    requireChannel();
    const l = loadLoan(c, c.params[0]);
    if (!l.isBorrower) throw forbidden();
    if (!Number.isInteger(c.body.months) || c.body.months < 1 || c.body.months > 24) throw bad('months must be 1–24');
    l.data.extensions.push({ months: c.body.months, state: 'REQUESTED', reason: null, at: now() });
    saveLoan(c.db, l);
    audit(c.db, 'borrower', 'extension.requested', l.id, `${c.body.months} months`);
    return { index: l.data.extensions.length - 1, state: 'REQUESTED' };
  });
  app.post('/lend/loans/:id/extensions/:n/decide', ['lender'], (c) => {
    requireChannel();
    const l = loadLoan(c, c.params[0]);
    if (!l.isLender) throw forbidden();
    const ext = l.data.extensions[Number(c.params[1])];
    if (!ext || ext.state !== 'REQUESTED') throw new HttpError(409, 'No open extension request there');
    ext.state = c.body.approve ? 'APPROVED' : 'DENIED'; ext.reason = c.body.reason ?? null;
    if (c.body.approve && /^\d{4}-\d{2}-\d{2}$/.test(String(c.body.newMaturityDate ?? ''))) l.data.maturityDate = c.body.newMaturityDate;
    saveLoan(c.db, l);
    audit(c.db, c.auth.tenantId, `extension.${ext.state.toLowerCase()}`, l.id, ext.reason ?? '');
    return ext;
  });
  // Payoff: the loan seals to PAID_OFF and its file folds into the home's lifetime record.
  app.post('/lend/loans/:id/paid-off', ['lender'], (c) => {
    requireChannel();
    requireFields(c.body, ['payoffRef']);
    const l = loadLoan(c, c.params[0]);
    if (!l.isLender) throw forbidden();
    if (l.state !== 'ACTIVE') throw new HttpError(409, `Loan is ${l.state}`);
    l.state = 'PAID_OFF'; l.data.paidOff = { at: now(), payoffRef: String(c.body.payoffRef).slice(0, 80) };
    saveLoan(c.db, l);
    run(c.db, "UPDATE lend_applications SET state = 'PAID_OFF' WHERE id = ?", l.application_id);
    audit(c.db, c.auth.tenantId, 'loan.paid_off', l.id, l.data.paidOff.payoffRef);
    const home = homeForProject(c.db, l.project_id);
    if (home) appendHomeEvent(c.db, home, 'construction_loan_paid_off', { draws: one(c.db, "SELECT COUNT(*) AS n FROM lend_draws WHERE loan_id = ? AND state = 'FUNDED'", l.id).n, drawnCents: drawnTotal(l), vaultDocs: one(c.db, 'SELECT COUNT(*) AS n FROM lend_vault WHERE loan_id = ?', l.id).n }, c.auth.accountId, true);
    return { loanId: l.id, state: 'PAID_OFF' };
  });

  // ---------- portfolio: verified progress % next to drawn % — the divergence is the product ----------
  app.get('/lend/portfolio', ['lender'], (c) => {
    requireChannel();
    const lender = need(lenderRow(c.db, c.auth.tenantId), 'Lender profile');
    const loans = all(c.db, 'SELECT id, project_id, state, json FROM lend_loans WHERE lender_tenant_id = ?', c.auth.tenantId).map((r) => {
      const d = JSON.parse(r.json), drawn = drawnTotal({ data: d });
      const drawnPct = d.holdbackCents > 0 ? Math.round((drawn / d.holdbackCents) * 1000) / 10 : 0;
      // weighted by the budget; the inputs are the inspectors' verified percentages
      const verifiedPct = d.holdbackCents > 0 ? Math.round((Object.entries(d.budget as Record<string, number>).reduce((s, [k, b]) => s + b * d.verifiedPct[k] / 100, 0) / d.holdbackCents) * 1000) / 10 : 0;
      const gap = drawnPct - verifiedPct, flags: string[] = [];
      if (gap > lender.divergenceThresholdPts) flags.push('drawn_ahead_of_progress'); else if (gap < -lender.divergenceThresholdPts) flags.push('progress_ahead_of_draws');
      return { loanId: r.id, state: r.state, committedCents: d.commitmentCents, holdbackCents: d.holdbackCents, drawnCents: drawn, drawnPct, verifiedProgressPct: verifiedPct, flags, maturityDate: d.maturityDate };
    });
    return { loanCount: loans.length, totalCommittedCents: loans.reduce((s, l) => s + l.committedCents, 0), totalDrawnCents: loans.reduce((s, l) => s + l.drawnCents, 0), flagged: loans.filter((l) => l.flags.length).length, loans,
      overrides: all(c.db, "SELECT at, officer, reason, entity FROM lend_audit WHERE officer IS NOT NULL AND entity IN (SELECT d.id FROM lend_draws d JOIN lend_loans l ON l.id = d.loan_id WHERE l.lender_tenant_id = ?) ORDER BY id DESC", c.auth.tenantId) };
  });
  app.get('/lend/audit', ['lender'], (c) => { requireChannel(); return all(c.db, 'SELECT * FROM lend_audit WHERE actor = ? OR entity IN (SELECT id FROM lend_loans WHERE lender_tenant_id = ?) OR entity IN (SELECT d.id FROM lend_draws d JOIN lend_loans l ON l.id = d.loan_id WHERE l.lender_tenant_id = ?) ORDER BY id', c.auth.tenantId, c.auth.tenantId, c.auth.tenantId); });
  app.put('/lend/borrower-docs', ['builder_owner'], (c) => {
    requireChannel();
    const shas = (c.body.sha256s ?? []).map(String).slice(0, 20);
    for (const s of shas) assertTenantHasBlob(c.db, c.auth.tenantId, s);
    const t = one(c.db, 'SELECT settings_json FROM tenants WHERE id = ?', c.auth.tenantId);
    const st = JSON.parse(t.settings_json); st.entityDocs = shas;
    run(c.db, 'UPDATE tenants SET settings_json = ? WHERE id = ?', JSON.stringify(st), c.auth.tenantId);
    return { entityDocs: shas.length };
  });

  // ---------- The Lending Hub (Miguel, Dec 2 2026, ~11:55 PM: "No, the
  // lending hub" — the page after Warranty). Four pieces on this module's
  // existing machinery, none of them a loan action, so NONE of them sits
  // behind the channel gate: the gate still refuses every application,
  // product and draw while it is off (the routes above keep their
  // requireChannel). What opens here is the hub around the loans:
  //   1. THE FIRST QUESTION (Kiavi's step 1, our words): one question,
  //      four answers, and the answer is recorded on the project record
  //      and routed to the loan types it points at.
  //   2. THE DIRECTORY (the HardMoneyHome pattern): the lenders actually
  //      registered on the platform, public-safe fields only.
  //   3. THE PAGE'S AI AGENT: a read of the project's lending record —
  //      the recorded intent, how complete the assembled record is, the
  //      draw picture against verified work, and stall flags on the
  //      standing 15 / 30 / 45-day rule. It proposes and explains; the
  //      lender decides, exactly like Warranty Coverage.
  //   4. THE HUB'S OWN ADMIN BACK PAGE (Miguel's per-hub admin rule,
  //      Dec 2 ~11:52 PM): the paperwork queue, the document checklist
  //      per loan, draw review with the verified-% evidence, per-lender
  //      rule settings read-out, and the borrower message thread that
  //      runs THROUGH the hub — staff work the loan from here.

  // ---------- 1. the first question ----------
  app.get('/lend/first-question', 'public', () => ({
    question: 'What kind of real estate investment are you considering?',
    options: LENDING_INTENTS.map((i) => ({ key: i.key, label: i.label, programTypes: i.programTypes })),
    channelEnabled: channelEnabled(),
    note: 'One question first — the answer routes you to the right loan type. Recording an answer is not an application and moves no money.',
  }));

  app.post('/lend/first-question', 'any', (c) => {
    requireFields(c.body, ['projectId', 'intent']);
    const intent = LENDING_INTENTS.find((i) => i.key === String(c.body.intent));
    if (!intent) throw bad(`intent must be one of: ${LENDING_INTENTS.map((i) => i.key).join(', ')}`);
    const p = loadProject(c.db, c.auth, String(c.body.projectId));
    const payload = { intent: intent.key, label: intent.label, programTypes: intent.programTypes };
    emit(c.db, p.id, 'lending.intent_recorded', payload, c.auth.accountId, 'lending-hub');
    const homeId = homeForProject(c.db, p.id);
    if (homeId) appendHomeEvent(c.db, homeId, 'lending.intent_recorded', payload, c.auth.accountId, false);
    return { recorded: true, ...payload, nextStep: intent.nextStep, channelEnabled: channelEnabled() };
  });

  // ---------- 2. the directory ----------
  app.get('/lend/directory', 'public', (c) => {
    // The directory lists every lender company on the platform: a company
    // that registered appears as REGISTERED with the states it declared;
    // once its onboarding application exists, its real status replaces
    // that. Nothing here is invented — an empty directory says so.
    const rows = all(c.db, `SELECT t.id, t.name, t.settings_json, t.created_at, l.status AS onboard_status, l.json AS onboard_json
      FROM tenants t LEFT JOIN lend_lenders l ON l.tenant_id = t.id WHERE t.kind = 'lender' ORDER BY t.name`);
    const lenders = rows.map((r) => {
      const reg = (JSON.parse(r.settings_json ?? '{}').lenderRegistration ?? {}) as any;
      const onboard = r.onboard_json ? JSON.parse(r.onboard_json) : null;
      // Defect #24 (Tyler Kruse, Dec 11 2026): a registered directory entry
      // is NOT an active lender. directoryKind says which one this row is:
      // only an onboarding status of ACTIVE makes an active lender; every
      // other row (no application yet, APPLIED, UNDER_REVIEW, APPROVED_TEST,
      // SUSPENDED) is a registered directory entry only.
      const isActiveLender = r.onboard_status === 'ACTIVE';
      return { name: r.name, status: r.onboard_status ?? 'REGISTERED',
        directoryKind: isActiveLender ? 'active_lender' : 'registered_directory_entry', isActiveLender,
        directoryLabel: isActiveLender ? 'Active lender' : 'Registered directory entry — not an active lender',
        states: onboard?.footprintStates ?? reg.states ?? [], registeredAt: r.created_at,
        productsPublished: one(c.db, 'SELECT COUNT(*) AS n FROM lend_products WHERE lender_tenant_id = ? AND published = 1', r.id)?.n ?? 0 };
    });
    return { lenders, channelEnabled: channelEnabled(), note: 'Lenders registered on the platform. A registered directory entry is not an active lender — only a lender whose onboarding status is ACTIVE is an active lender. Each lender prices its own products — the platform never quotes a rate.' };
  });

  // ---------- 2b. the five decisions, readable ----------
  app.get('/lend/config', 'public', () => ({ switches: lendingSwitches(), channelEnabled: channelEnabled(),
    note: 'Five decisions from the lending roadmap, still Miguel’s to rule: the name, programs at launch, lender names shown or signed-in only, the home-page tile target, and the team preview. What is reported here is the live switch state — defaults are recommendations, not rulings.' }));

  // ---------- 2c. get started while the channel is closed: the list ----------
  // His landing's start pattern, kept: role, name, email, program, state,
  // note — stored as a lead marked lending. No account, no application, no
  // credit questions. While the site is private AND the team preview is
  // off, the door is closed (403), matching the rest of the public surface.
  app.post('/public/lending-interest', 'public', (c) => {
    if (process.env.CP_SITE_MODE !== 'public' && process.env.CP_LENDING_PREVIEW !== '1') throw new HttpError(403, 'Lending interest opens with the site');
    leadRateLimit(String(c.headers['x-forwarded-for'] ?? 'local').split(',')[0]);
    requireFields(c.body, ['name', 'email', 'role']);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(c.body.email))) throw bad('Enter a valid email');
    const roles = ['builder', 'homeowner', 'lender', 'other'];
    if (!roles.includes(String(c.body.role))) throw bad('role must be one of: ' + roles.join(', '));
    const programs = ['ground_up', 'fix_and_flip', 'bridge', 'build_to_rent', 'dscr', 'not_sure'];
    const program = c.body.program ? String(c.body.program) : null;
    if (program && !programs.includes(program)) throw bad('program must be one of: ' + programs.join(', '));
    const id = newId('lead');
    run(c.db, 'INSERT INTO leads (id, json, created_at) VALUES (?,?,?)', id, JSON.stringify({
      source: 'lending', role: String(c.body.role), name: String(c.body.name).slice(0, 120),
      email: String(c.body.email).slice(0, 200).toLowerCase(), company: String(c.body.company ?? '').slice(0, 200),
      program, state: c.body.state ? String(c.body.state).slice(0, 2).toUpperCase() : null,
      note: String(c.body.note ?? '').slice(0, 2000), channelOpen: channelEnabled(),
    }), now());
    return { received: true, leadId: id, next: channelEnabled() ? 'The lending team has your note — watch your email.' : 'You are on the list — lending opens after its legal review, and the list hears first.' };
  });

  // ---------- 3. the page's AI agent ----------
  app.get('/lend/agent/:projectId', 'any', (c) => lendingAgentRead(c.db, c.auth, c.params[0]));

  // ---------- 3b. the Lending chat command (signed-in shell) ----------
  // The shell's signed-in Lending talk runs on the SAME read as the desk
  // agent above (lendingAgentRead) — one engine, no copy. Read questions
  // answer from the real file; joining the waitlist is propose -> confirm:
  // the command stores a PENDING proposal and writes NO lead; only
  // POST /lend/agent/proposals/:id/confirm writes the lending lead.
  app.post('/lend/agent/command', 'any', (c) => {
    requireFields(c.body, ['text']);
    const text = String(c.body.text).slice(0, 4000);
    const t = text.toLowerCase();
    if (/\b(join|get on|sign up for|add me to)\b[^.]*\b(list|waitlist)\b|\bwaitlist\b/.test(t)) {
      const projectId = c.body.projectId ? String(c.body.projectId) : '';
      const id = newId('prop');
      run(c.db, 'INSERT INTO agent_proposals (id, tenant_id, account_id, project_id, json, status, created_at) VALUES (?,?,?,?,?,?,?)',
        id, c.auth.tenantId, c.auth.accountId, projectId, JSON.stringify({ kind: 'lending_waitlist', program: c.body.program ? String(c.body.program).slice(0, 40) : null }), 'pending', now());
      return { reply: 'I can put you on the lending list — review, then confirm. Nothing has been sent or saved yet.', proposalId: id, needsConfirmation: true, sent: false };
    }
    let projectId = c.body.projectId ? String(c.body.projectId) : '';
    if (!projectId) {
      const rows = all(c.db, 'SELECT id FROM projects WHERE tenant_id = ? ORDER BY updated_at DESC LIMIT 2', c.auth.tenantId);
      if (rows.length === 1) projectId = rows[0].id;
      else if (!rows.length) return { reply: `${firstQuestionAnswer()} You have no project file on this record yet, so there are no file items to name — start a project and the Lending agent will read its real missing items here.`, sent: false, noFile: true };
      else return { reply: `${firstQuestionAnswer()} You have more than one project file — name the project and I will read that file's real missing items. Nothing was guessed.`, sent: false, needsProject: true };
    }
    const read = lendingAgentRead(c.db, c.auth, projectId);
    return { reply: lendingAgentAnswer(read), read, sent: false };
  });

  app.post('/lend/agent/proposals/:id/confirm', 'any', (c) => {
    const pr = need(one(c.db, 'SELECT * FROM agent_proposals WHERE id = ?', c.params[0]), 'Proposal');
    if (pr.tenant_id !== c.auth.tenantId) throw forbidden();
    if (pr.status !== 'pending') throw new HttpError(409, `Proposal is ${pr.status}`);
    const d = JSON.parse(pr.json);
    if (d.kind !== 'lending_waitlist') throw bad('That proposal is not a lending waitlist join');
    const acct = one(c.db, 'SELECT name, email FROM accounts WHERE id = ?', c.auth.accountId);
    const id = newId('lead');
    run(c.db, 'INSERT INTO leads (id, json, created_at) VALUES (?,?,?)', id, JSON.stringify({
      source: 'lending', role: (BUILDER_ROLES as string[]).includes(c.auth.role) ? 'builder' : c.auth.role,
      name: String(c.body.name ?? acct?.name ?? '').slice(0, 120), email: String(c.body.email ?? acct?.email ?? '').toLowerCase().slice(0, 200),
      company: String(c.body.company ?? '').slice(0, 200), program: d.program ?? null, state: null,
      note: 'Joined from the Lending agent chat (propose -> confirm).', channelOpen: channelEnabled(),
    }), now());
    run(c.db, "UPDATE agent_proposals SET status = 'confirmed' WHERE id = ?", pr.id);
    return { confirmed: true, sent: true, leadId: id, next: channelEnabled() ? 'The lending team has your note — watch your email.' : 'You are on the list — lending opens after its legal review, and the list hears first.' };
  });


  // ---------- the hub thread: talk to the customer through the hub ----------
  const threadAccess = (c: any, projectId: string) => {
    if (c.auth.isAdmin) return 'admin';
    try { loadProject(c.db, c.auth, projectId); return BUILDER_ROLES.includes(c.auth.role) ? 'borrower' : 'member'; } catch { /* not a project member */ }
    if (c.auth.role === 'lender' && one(c.db, 'SELECT 1 FROM lend_loans WHERE project_id = ? AND lender_tenant_id = ?', projectId, c.auth.tenantId)) return 'lender';
    if (c.auth.role === 'lender' && one(c.db, 'SELECT 1 FROM lend_applications WHERE project_id = ? AND lender_tenant_id = ?', projectId, c.auth.tenantId)) return 'lender';
    throw new HttpError(404, 'Project not found');
  };
  const readThread = (db: any, projectId: string) => all(db, "SELECT id, payload_json, actor, at FROM project_events WHERE project_id = ? AND type = 'lending.message' ORDER BY id", projectId)
    .map((e) => { const p = JSON.parse(e.payload_json); return { id: e.id, from: p.from, text: p.text, loanId: p.loanId ?? null, actor: e.actor, at: e.at }; });
  const postMessage = (c: any, projectId: string, from: string) => {
    requireFields(c.body, ['text']);
    const text = String(c.body.text).trim().slice(0, 4000);
    if (!text) throw bad('text is required');
    const payload = { from, text, loanId: c.body.loanId ? String(c.body.loanId) : null };
    emit(c.db, projectId, 'lending.message', payload, c.auth.accountId, 'lending-hub');
    const homeId = homeForProject(c.db, projectId);
    if (homeId) appendHomeEvent(c.db, homeId, 'lending.message', payload, c.auth.accountId, false);
    return { posted: true, ...payload };
  };
  app.get('/lend/projects/:id/thread', 'any', (c) => { threadAccess(c, c.params[0]); return { projectId: c.params[0], messages: readThread(c.db, c.params[0]) }; });
  app.post('/lend/projects/:id/messages', 'any', (c) => postMessage(c, c.params[0], threadAccess(c, c.params[0])));
  app.get('/admin/lending/projects/:id/thread', 'admin', (c) => ({ projectId: c.params[0], messages: readThread(c.db, c.params[0]) }));
  app.post('/admin/lending/projects/:id/messages', 'admin', (c) => { need(one(c.db, 'SELECT 1 FROM projects WHERE id = ?', c.params[0]), 'Project'); return postMessage(c, c.params[0], 'admin'); });

  // ---------- 4. the hub's own admin back page ----------
  app.get('/admin/lending/queue', 'admin', (c) => {
    const lenders = all(c.db, `SELECT l.tenant_id, t.name, l.status, l.created_at FROM lend_lenders l JOIN tenants t ON t.id = l.tenant_id ORDER BY l.created_at`)
      .map((r) => ({ lenderTenantId: r.tenant_id, name: r.name, status: r.status, since: r.created_at, stall: stallFor(r.created_at) }));
    const applications = all(c.db, `SELECT a.id, a.state, a.project_id, a.created_at, lt.name AS lender, bt.name AS builder FROM lend_applications a
      JOIN tenants lt ON lt.id = a.lender_tenant_id JOIN tenants bt ON bt.id = a.builder_tenant_id ORDER BY a.created_at`)
      .map((r) => ({ applicationId: r.id, state: r.state, projectId: r.project_id, lender: r.lender, builder: r.builder, since: r.created_at, stall: stallFor(r.created_at) }));
    const loans = all(c.db, `SELECT l.id, l.state, l.project_id, l.json, l.created_at, lt.name AS lender FROM lend_loans l JOIN tenants lt ON lt.id = l.lender_tenant_id ORDER BY l.created_at`)
      .map((r) => { const d = JSON.parse(r.json); return { loanId: r.id, state: r.state, projectId: r.project_id, lender: r.lender, commitmentCents: d.commitmentCents, drawnCents: drawnTotal({ data: d }), since: r.created_at }; });
    const drawsOpen = all(c.db, `SELECT d.id, d.state, d.json, d.created_at, l.project_id FROM lend_draws d JOIN lend_loans l ON l.id = d.loan_id
      WHERE d.state NOT IN ('FUNDED','REJECTED') ORDER BY d.created_at`)
      .map((r) => { const j = JSON.parse(r.json); return { drawId: r.id, state: r.state, projectId: r.project_id, amountCents: j.amountCents ?? null, violations: j.violations ?? [], signedDocsAt: j.signedDocsAt ?? null, since: r.created_at, stall: stallFor(r.created_at) }; });
    return { channelEnabled: channelEnabled(), lenders, applications, loans, drawsOpen,
      counts: { lenders: lenders.length, applicationsOpen: applications.filter((a) => !['CLOSED', 'PAID_OFF', 'DECLINED'].includes(a.state)).length, loans: loans.length, drawsOpen: drawsOpen.length,
        stalled: [...applications, ...drawsOpen].filter((x: any) => x.stall.level !== 'ok').length } };
  });

  app.get('/admin/lending/loans/:id/checklist', 'admin', (c) => {
    const loan = need(one(c.db, 'SELECT * FROM lend_loans WHERE id = ?', c.params[0]), 'Loan');
    const d = JSON.parse(loan.json);
    const appRow = one(c.db, 'SELECT product_id FROM lend_applications WHERE id = ?', loan.application_id);
    const product = appRow ? JSON.parse(one(c.db, 'SELECT json FROM lend_products WHERE id = ?', appRow.product_id).json) : null;
    const vault = all(c.db, 'SELECT name, doc_type, version, sha256, uploaded_by, expires_on, at FROM lend_vault WHERE loan_id = ? ORDER BY id', loan.id);
    const closingDocs = ['commitment_letter', 'note', 'mortgage', 'title_policy', 'insurance_certificate', 'certificate_of_occupancy'].map((docType) => {
      const hits = vault.filter((v) => v.doc_type === docType);
      return { docType, present: hits.length > 0, versions: hits.length, latestAt: hits.length ? hits[hits.length - 1].at : null, expiresOn: hits.length ? hits[hits.length - 1].expires_on : null };
    });
    const drawDocs = ((product?.requiredDocs ?? []) as string[]).map((name) => {
      const hits = vault.filter((v) => v.name === name || v.doc_type === name);
      return { name, present: hits.length > 0, versions: hits.length };
    });
    return { loanId: loan.id, projectId: loan.project_id, state: loan.state, lenderTenantId: loan.lender_tenant_id,
      closingDocs, drawDocs, vault,
      missing: [...closingDocs.filter((x) => !x.present).map((x) => x.docType), ...drawDocs.filter((x) => !x.present).map((x) => x.name)],
      note: 'The checklist reads the loan vault only — a document counts when it is in the vault, never because someone said it was sent.' };
  });

  app.get('/admin/lending/loans/:id/draws', 'admin', (c) => {
    const loan = need(one(c.db, 'SELECT * FROM lend_loans WHERE id = ?', c.params[0]), 'Loan');
    const d = JSON.parse(loan.json);
    const cond = conditionsFor(c.db, loan.lender_tenant_id);
    const draws = all(c.db, 'SELECT id, state, json, created_at FROM lend_draws WHERE loan_id = ? ORDER BY created_at', loan.id).map((r) => {
      const j = JSON.parse(r.json);
      // The verified-% evidence the draw stands on: the lines it claims,
      // each against the loan's inspector-verified percentage for that line.
      const evidence = (j.lines ?? []).map((x: any) => ({ lineId: x.lineId, claimedPct: x.pctComplete, verifiedPct: d.verifiedPct[x.lineId] ?? 0, budgetCents: d.budget[x.lineId] ?? null, drawnCents: d.drawnByLine[x.lineId] ?? 0 }));
      return { drawId: r.id, state: r.state, amountCents: j.amountCents ?? null, netCents: j.netCents ?? null, violations: j.violations ?? [], signedDocsAt: j.signedDocsAt ?? null, evidence, fundingClock: fundingClock(cond, j), since: r.created_at, stall: stallFor(r.created_at) };
    });
    return { loanId: loan.id, projectId: loan.project_id, state: loan.state, conditions: cond, draws };
  });

  app.get('/admin/lending/lenders/:id/conditions', 'admin', (c) => {
    need(one(c.db, 'SELECT 1 FROM tenants WHERE id = ? AND kind = ?', c.params[0], 'lender'), 'Lender');
    return { lenderTenantId: c.params[0], conditions: conditionsFor(c.db, c.params[0]), note: 'Per-lender draw conditions are the lender’s own settings (module 48) — the admin page reads them; it does not rewrite another lender’s rules.' };
  });
}

// The first question (Miguel, Dec 2 2026: Kiavi's step 1 goes on our page —
// one question, four answers, the answer routes the borrower and is recorded
// on the project record). Program types use module 39's own vocabulary.
export const LENDING_INTENTS = [
  { key: 'bridge_fix_flip', label: 'Bridge / Fix and Flip / Fix to Rent', programTypes: ['bridge', 'fix_and_flip'],
    nextStep: 'Your lane is the short-term programs — Bridge and Fix & Flip. The loan types are listed at the bottom of this page; the record you build here is the file a lender reads.' },
  { key: 'new_construction', label: 'New Construction', programTypes: ['ground_up'],
    nextStep: 'Your lane is Ground-Up Construction — BuildToKey’s home turf: land, design, permit and build on one record, with draws against verified work.' },
  { key: 'rental_individual', label: 'Rental — Individual (1 property, 1 loan)', programTypes: ['dscr', 'build_to_rent'],
    nextStep: 'Your lane is the rental programs — DSCR Rental for the finished property, Build-to-Rent when the rental is built first. Both are listed at the bottom of this page.' },
  { key: 'not_sure', label: 'I’m not sure yet', programTypes: [] as string[],
    nextStep: 'No wrong answer — the lending agent walks the record with you: what the project is decides the loan type, and the agent shows its working.' },
];

// Miguel's five open decisions from his own lending roadmap (Dec 3 2026) —
// he has NOT ruled on them yet, so each is a switch read from the
// environment, defaulting to Atlas's recommendation where a default is
// safe. The two that touch locked surfaces stay conservative in code no
// matter what: the home-page tile is byte-locked (homeTile is reported,
// never applied from here), and a private site stays locked unless the
// preview is explicitly switched on (patent-privacy rule + the byte-pin
// gate). Flipping any of them is Miguel's word plus one env change.
export function lendingSwitches() {
  return {
    name: process.env.CP_LENDING_NAME || 'BuildToKey Lending', // rec: keep the name
    programs: process.env.CP_LENDING_PROGRAMS || 'all', // rec: all five ('core' = ground-up + build-to-rent only)
    lenderNames: process.env.CP_LENDING_LENDER_NAMES || 'shown', // rec: shown ('signed-in' hides the directory until sign-in)
    homeTile: process.env.CP_LENDING_HOME_TILE || '/lending', // rec: /lending — REPORTED ONLY: the home page is byte-locked; applying this needs Miguel's explicit go
    preview: process.env.CP_LENDING_PREVIEW === '1' ? 'on' : 'off', // rec: on — set CP_LENDING_PREVIEW=1 where the team reviews while the site is private
  };
}

const leadHits = new Map<string, number[]>();
function leadRateLimit(ip: string) {
  const t = Date.now();
  const arr = (leadHits.get(ip) ?? []).filter((x) => t - x < 60000);
  if (arr.length >= 5) throw new HttpError(429, 'Too many notes in a minute — try again shortly');
  arr.push(t); leadHits.set(ip, arr);
}

// Stall flags on the platform's standing rule: 15 days flags, 30 stalls,
// 45 reads abandoned — the same clock the Warranty desk and the Brain use.
export function stallFor(iso: string) {
  const days = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 864e5));
  return { days, level: days >= 45 ? 'stall_45' : days >= 30 ? 'stall_30' : days >= 15 ? 'flag_15' : 'ok' };
}
