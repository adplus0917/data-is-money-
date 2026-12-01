// Smart Lend — the lender channel, ported from Smart Lend v0.1's Python
// suite (28 tests). No network, no real integrations: payments, credit and
// e-sign do not exist in this module. The channel flag is toggled per test
// — and the OFF state is tested first, on purpose.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import {
  AuditLog, ChannelDisabled, DrawError, InspectionDesk, IntakeDesk,
  LenderRegistry, LoanDrawEngine, LoanVault, Portfolio, ProductCatalog,
  ServicingView, emptyEvidence, newLender, newProduct, takeoffPresentations,
  type BudgetLine, type EvidencePack, type LoanHealth, type ProjectRecord,
} from '../src/modules/smartlend/channel.ts';

const BUDGET: BudgetLine[] = [
  { line_id: 'framing', description: 'Framing', amount: 60000 },
  { line_id: 'roofing', description: 'Roofing', amount: 40000 },
]; // holdback 100,000

const fullEvidence = (): EvidencePack => ({
  walk360_ref: 'walk-1', gps_media_refs: ['gps-1'],
  invoice_refs: ['inv-1'], lien_waiver_refs: ['lw-1'],
});

const ON = () => { process.env.LENDER_CHANNEL_ENABLED = '1'; };
const OFF = () => { delete process.env.LENDER_CHANNEL_ENABLED; };

function makeEngine(audit = new AuditLog()) {
  const eng = new LoanDrawEngine('loan-1', BUDGET, 90.0, audit);
  eng.recordVerified('framing', 100);
  eng.recordVerified('roofing', 100);
  return eng;
}

function fundDraw(eng: LoanDrawEngine, drawId: string, lines: Array<{ line_id: string; pct_complete_claimed: number }>, isFinal = false) {
  eng.submitDraw(drawId, lines, fullEvidence(), isFinal);
  eng.beginEvidenceCheck(drawId);
  eng.approve(drawId, 'Officer One');
  return eng.fund(drawId);
}

// ---------------------------------------------------------------- the flag
test('channel: off by default — registry and engine refuse', () => {
  OFF();
  const registry = new LenderRegistry(new AuditLog());
  assert.throws(() => registry.apply(newLender({ id: 'l1', legal_name: 'Shut Capital' })),
    (e: any) => e instanceof ChannelDisabled && e.code === 'channel_disabled');
  const eng = new LoanDrawEngine('loan-x', BUDGET);
  assert.throws(() => eng.submitDraw('d1', [], fullEvidence()), ChannelDisabled);
});

async function boot() {
  const dir = mkdtempSync(join(tmpdir(), 'cph-lend-'));
  const a = createApp({ dbPath: join(dir, 'cph.db'), blobDir: join(dir, 'blobs'), adminKey: 'test-admin-key-0123456789' });
  await new Promise<void>((r) => a.server.listen(0, r));
  const base = `http://127.0.0.1:${(a.server.address() as AddressInfo).port}/api/v1`;
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, {
      method,
      headers: body !== undefined ? { 'content-type': 'application/json' } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, json: await res.json() as any };
  };
  return { ...a, call };
}

test('channel: API refuses while off, status still answers', async () => {
  OFF();
  const s = await boot();
  try {
    const status = await s.call('GET', '/lend/status');
    assert.equal(status.status, 200);
    assert.equal(status.json.channel_enabled, false);
    const resp = await s.call('POST', '/lend/lenders', { id: 'l1', legal_name: 'Shut Capital' });
    assert.equal(resp.status, 403);
    assert.equal(resp.json.error, 'channel_disabled');
  } finally { s.server.close(); }
});

test('channel: API works when enabled', async () => {
  ON();
  const s = await boot();
  try {
    assert.equal((await s.call('GET', '/lend/status')).json.channel_enabled, true);
    const resp = await s.call('POST', '/lend/lenders', {
      id: 'l1', legal_name: 'Test Capital LLC',
      licenses: { FL: 'LIC-1' }, footprint_states: ['FL'],
    });
    assert.equal(resp.status, 201);
    assert.equal(resp.json.status, 'APPLIED');
    assert.equal((await s.call('GET', '/lend/lenders/l1/portfolio')).status, 200);
  } finally { s.server.close(); OFF(); }
});

// ---------------------------------------------------------------- lenders
const makeLender = (over: Record<string, unknown> = {}) => newLender({
  id: 'l1', legal_name: 'Test Capital LLC',
  licenses: { FL: 'LIC-1' }, footprint_states: ['FL'], ...over,
});

test('lenders: activation requires the admin role', () => {
  ON();
  const reg = new LenderRegistry(new AuditLog());
  reg.apply(makeLender());
  reg.beginReview('l1');
  reg.approveTest('l1');
  assert.throws(() => reg.activate('l1', 'lender_admin', true), /only a BuildToKey admin/);
});

test('lenders: activation requires the counsel gate', () => {
  ON();
  const reg = new LenderRegistry(new AuditLog());
  reg.apply(makeLender());
  reg.beginReview('l1');
  reg.approveTest('l1');
  assert.throws(() => reg.activate('l1', 'buildtokey_admin', false), /counsel gate not cleared/);
  const lender = reg.activate('l1', 'buildtokey_admin', true);
  assert.equal(lender.status, 'ACTIVE');
});

test('lenders: test approval requires licenses on file', () => {
  ON();
  const reg = new LenderRegistry(new AuditLog());
  reg.apply(makeLender({ licenses: {} }));
  reg.beginReview('l1');
  assert.throws(() => reg.approveTest('l1'), /licenses/);
});

// ---------------------------------------------------------------- products
const makeProduct = (over: Record<string, unknown> = {}) => newProduct({
  id: 'p1', lender_id: 'l1', name: 'Ground-Up FL', product_type: 'ground_up',
  states: ['FL'], min_loan: 100000, max_loan: 5000000, max_ltc_pct: 90, max_ltarv_pct: 75,
  draw_fee: 250, inspection_fee: 175, required_docs: ['invoices', 'lien_waivers'],
  inspection_mode: 'both', ...over,
});

test('products: cannot publish without the fee schedule', () => {
  ON();
  const cat = new ProductCatalog(new AuditLog());
  cat.add(makeProduct({ draw_fee: null }));
  assert.throws(() => cat.publish('p1'), /fee_schedule_incomplete/);
});

test('products: cannot publish without required docs; a complete product publishes', () => {
  ON();
  const cat = new ProductCatalog(new AuditLog());
  cat.add(makeProduct({ required_docs: [] }));
  assert.throws(() => cat.publish('p1'), /required_docs_missing/);
  const cat2 = new ProductCatalog(new AuditLog());
  cat2.add(makeProduct());
  assert.equal(cat2.publish('p1').published, true);
});

test('products: experience tier ladder', () => {
  ON();
  const cat = new ProductCatalog(new AuditLog());
  const product = makeProduct({
    experience_tiers: [
      { min_completed_projects: 0, max_ltc_pct: 80, max_ltarv_pct: 65 },
      { min_completed_projects: 3, max_ltc_pct: 85, max_ltarv_pct: 70 },
      { min_completed_projects: 10, max_ltc_pct: 90, max_ltarv_pct: 75 },
    ],
  });
  assert.equal(cat.tierFor(product, 0)?.max_ltc_pct, 80);
  assert.equal(cat.tierFor(product, 5)?.max_ltc_pct, 85);
  assert.equal(cat.tierFor(product, 12)?.max_ltc_pct, 90);
  assert.equal(cat.tierFor(makeProduct(), 99), null); // no ladder configured
});

// ---------------------------------------------------------------- intake
const fullRecord = (): ProjectRecord => ({
  project_id: 'proj-1',
  land: { parcel_id: '0026923068', zoning: 'AR', flood_zone: 'X', lot_sqft: 42209, permitted_sqft: 3200, coverage_tier: 'A' },
  design_model_version: 'v7',
  permits: { permit_numbers: ['BLD-2026-001'], status: 'issued', sealed_docs: ['plans-sealed.pdf'], certificate_of_occupancy: false },
  takeoff: { budget_lines: BUDGET, total: 100000 },
  borrower: { entity_name: 'Coastal Pointe Homes', entity_docs: ['articles.pdf'], completed_projects: 14, platform_project_ids: [] },
});

test('intake: a full record scores 100 with nothing missing', () => {
  ON();
  const desk = new IntakeDesk(new AuditLog());
  const app = desk.submit('a1', 'l1', 'p1', fullRecord());
  assert.equal(app.completeness_score, 100);
  assert.deepEqual(app.missing, []);
  assert.equal(app.state, 'RECEIVED');
});

test('intake: a partial record is scored, not hidden', () => {
  ON();
  const desk = new IntakeDesk(new AuditLog());
  const record: ProjectRecord = {
    project_id: 'proj-2',
    land: { parcel_id: 'x', permitted_sqft: 2000 },
    design_model_version: null, permits: null, takeoff: null, borrower: null,
  };
  const app = desk.submit('a2', 'l1', 'p1', record);
  assert.equal(app.completeness_score, 25);
  assert.ok(app.missing.includes('permit_package'));
  assert.ok(app.missing.includes('takeoff_budget'));
});

test('intake: a decline requires a reason', () => {
  ON();
  const desk = new IntakeDesk(new AuditLog());
  desk.submit('a1', 'l1', 'p1', fullRecord());
  desk.decide('a1', 'IN_REVIEW');
  assert.throws(() => desk.decide('a1', 'DECLINED'), /decline requires a reason/);
  const app = desk.decide('a1', 'DECLINED', 'outside footprint appetite');
  assert.equal(app.state, 'DECLINED');
  assert.equal(app.decline_reason, 'outside footprint appetite');
});

test('intake: an illegal decision transition is rejected', () => {
  ON();
  const desk = new IntakeDesk(new AuditLog());
  desk.submit('a1', 'l1', 'p1', fullRecord());
  assert.throws(() => desk.decide('a1', 'APPROVED'), /illegal decision transition/);
});

// ---------------------------------------------------------------- draws
test('draws: happy path through the state machine', () => {
  ON();
  const engine = makeEngine();
  const draw = fundDraw(engine, 'd1', [{ line_id: 'framing', pct_complete_claimed: 50 }]);
  assert.equal(draw.state, 'FUNDED');
  assert.equal(draw.amount, 30000);
  assert.equal(engine.totalDrawn, 30000);
});

test('draws: funding before approval is blocked', () => {
  ON();
  const engine = makeEngine();
  engine.submitDraw('d1', [{ line_id: 'framing', pct_complete_claimed: 50 }], fullEvidence());
  assert.throws(() => engine.fund('d1'), (e: any) => e instanceof DrawError && /cannot fund/.test(e.message));
});

test('draws: an incomplete evidence pack cannot fund without an override — and the override is audited', () => {
  ON();
  const audit = new AuditLog();
  const engine = makeEngine(audit);
  const draw = engine.submitDraw('d1', [{ line_id: 'framing', pct_complete_claimed: 50 }], emptyEvidence());
  assert.ok(draw.violations.includes('evidence_incomplete:walk360'));
  assert.ok(draw.violations.includes('evidence_incomplete:lien_waivers'));
  engine.beginEvidenceCheck('d1');
  assert.throws(() => engine.approve('d1', 'Officer One'), /override/);
  const approved = engine.approve('d1', 'Officer One', 'docs verified by phone with GC');
  assert.equal(approved.overridden, true);
  assert.ok(audit.overrides().length > 0, 'the override must be in the audit log');
  assert.equal(audit.overrides()[0].officer, 'Officer One');
});

test('draws: beyond verified completion is blocked', () => {
  ON();
  const engine = makeEngine();
  engine.recordVerified('framing', 50); // only half the framing is verified done
  const draw = engine.submitDraw('d1', [{ line_id: 'framing', pct_complete_claimed: 80 }], fullEvidence());
  assert.ok(draw.violations.includes('exceeds_verified_completion:framing'));
});

test('draws: beyond the budget line is blocked', () => {
  ON();
  const engine = makeEngine();
  const draw = engine.submitDraw('d1', [{ line_id: 'roofing', pct_complete_claimed: 120 }], fullEvidence());
  assert.ok(draw.violations.includes('exceeds_budget_line:roofing'));
});

test('draws: the pre-final holdback cap holds', () => {
  ON();
  const engine = makeEngine();
  const draw = engine.submitDraw('d1', [
    { line_id: 'framing', pct_complete_claimed: 100 },
    { line_id: 'roofing', pct_complete_claimed: 100 },
  ], fullEvidence(), false);
  assert.ok(draw.violations.includes('holdback_cap_exceeded')); // 100% > 90% pre-final cap
});

test('draws: THE HARD GATE — the final 5% cannot be overridden without the CO', () => {
  ON();
  const engine = makeEngine();
  fundDraw(engine, 'd1', [
    { line_id: 'framing', pct_complete_claimed: 100 },
    { line_id: 'roofing', pct_complete_claimed: 75 },
  ]);
  assert.equal(engine.totalDrawn, 90000);
  const draw = engine.submitDraw('d2', [{ line_id: 'roofing', pct_complete_claimed: 100 }], fullEvidence(), true);
  assert.ok(draw.violations.includes('final_5pct_requires_co')); // 100,000 > 95% with no CO
  engine.beginEvidenceCheck('d2');
  assert.throws(
    () => engine.approve('d2', 'Officer One', 'borrower is a long-time client'),
    (e: any) => e instanceof DrawError && /Certificate of Occupancy/.test(e.message),
  );
});

test('draws: the final draw releases with the CO on file', () => {
  ON();
  const engine = makeEngine();
  fundDraw(engine, 'd1', [
    { line_id: 'framing', pct_complete_claimed: 100 },
    { line_id: 'roofing', pct_complete_claimed: 75 },
  ]);
  engine.setCoOnFile(true);
  const draw = fundDraw(engine, 'd2', [{ line_id: 'roofing', pct_complete_claimed: 100 }], true);
  assert.deepEqual(draw.violations, []);
  assert.equal(engine.totalDrawn, 100000);
});

// ---------------------------------------------------------------- inspections
test('inspections: the workflow unlocks the draw — the inspector’s numbers, not the claim', () => {
  ON();
  const audit = new AuditLog();
  const eng = new LoanDrawEngine('loan-1', BUDGET, 90.0, audit); // nothing verified yet
  const desk = new InspectionDesk(new Map([['loan-1', eng]]), audit);
  const draw = eng.submitDraw('d1', [{ line_id: 'framing', pct_complete_claimed: 50 }], fullEvidence(), false, true);
  assert.ok(draw.violations.includes('exceeds_verified_completion:framing')); // unverified at submit
  desk.order('i1', 'loan-1', 'd1', 'virtual');
  assert.equal(eng.getDraw('d1').state, 'INSPECTION');
  assert.throws(() => eng.approve('d1', 'Officer One'), /cannot approve/);
  desk.complete('i1', { framing: 50 }, 'insp-report-1');
  const after = eng.getDraw('d1');
  assert.equal(after.state, 'LENDER_REVIEW');
  assert.deepEqual(after.violations, []); // the inspection resolved the verification gap
  eng.approve('d1', 'Officer One');
  assert.equal(eng.fund('d1').state, 'FUNDED');
  assert.equal(eng.totalDrawn, 30000);
});

// ---------------------------------------------------------------- vault
test('vault: versions and hashes', () => {
  const vault = new LoanVault();
  const d1 = vault.add('loan-1', 'policy.pdf', 'insurance_cert', 'policy-v1', 'borrower', '2026-12-20');
  const d2 = vault.add('loan-1', 'policy.pdf', 'insurance_cert', 'policy-v2', 'borrower', '2027-12-20');
  assert.deepEqual([d1.version, d2.version], [1, 2]);
  assert.notEqual(d1.sha256, d2.sha256);
});

test('vault: insurance expiry alerts', () => {
  const vault = new LoanVault();
  vault.add('loan-1', 'policy.pdf', 'insurance_cert', 'x', 'borrower', '2026-12-20');
  vault.add('loan-2', 'policy.pdf', 'insurance_cert', 'y', 'borrower', '2027-06-01');
  const alerts = vault.insuranceAlerts('2026-12-01', 30);
  assert.deepEqual(alerts.map((d) => d.loan_id), ['loan-1']);
});

// ---------------------------------------------------------------- servicing
test('servicing: interest accrues on drawn funds only; payoff adds up', () => {
  ON();
  const eng = new LoanDrawEngine('loan-1', BUDGET, 90.0, new AuditLog());
  eng.recordVerified('framing', 100);
  eng.submitDraw('d1', [{ line_id: 'framing', pct_complete_claimed: 50 }], fullEvidence());
  eng.beginEvidenceCheck('d1');
  eng.approve('d1', 'Officer One');
  eng.fund('d1'); // 30,000 drawn of a 200,000 commitment
  const svc = new ServicingView('loan-1', 200000, 10.0, '2027-06-01', eng, new AuditLog());
  assert.equal(svc.drawn, 30000);
  assert.equal(svc.accruedInterest(365), 3000); // on 30k drawn, NOT on 200k committed
  const quote = svc.payoffQuote('2027-01-01', 365, 250);
  assert.equal(quote.total, 33250);
  assert.equal(svc.remainingHoldback, 70000);
});

test('servicing: maturity countdown alerts', () => {
  const eng = new LoanDrawEngine('loan-1', BUDGET, 90.0, new AuditLog());
  const svc = new ServicingView('loan-1', 100000, 9.0, '2027-06-01', eng, new AuditLog());
  assert.equal(svc.maturityAlert('2027-01-01'), null); // 151 days out
  assert.equal(svc.maturityAlert('2027-03-15'), '90'); // 78 days
  assert.equal(svc.maturityAlert('2027-05-15'), '30'); // 17 days
});

// ---------------------------------------------------------------- portfolio
test('portfolio: verified progress is an input, never derived from draws', () => {
  const pf = new Portfolio(10.0);
  const a: LoanHealth = { loan_id: 'A', lender_id: 'l1', committed: 100000, drawn: 80000, verified_progress_pct: 30, status: 'ACTIVE', maturity_date: null };
  const b: LoanHealth = { loan_id: 'B', lender_id: 'l1', committed: 100000, drawn: 0, verified_progress_pct: 55, status: 'ACTIVE', maturity_date: null };
  pf.add(a);
  pf.add(b);
  const view = pf.forLender('l1');
  const rows = Object.fromEntries(view.loans.map((r) => [r.loan_id, r]));
  assert.equal(rows.A.drawn_pct, 80);
  assert.equal(rows.A.verified_progress_pct, 30);
  assert.ok(rows.A.flags.includes('drawn_ahead_of_progress'));
  // Loan B: nothing drawn, 55% built — progress shown as given, not as 0.
  assert.equal(rows.B.drawn_pct, 0);
  assert.equal(rows.B.verified_progress_pct, 55);
  assert.equal(view.total_drawn, 80000);
  assert.equal(view.flagged, 2);
});

// ---------------------------------------------------------------- audit
test('audit: an override requires a named officer and a written reason; the log is append-only', () => {
  const log = new AuditLog();
  assert.throws(() => log.recordOverride('op', 'draw.gate_override', 'd1', '', 'because'), /named lender officer/);
  assert.throws(() => log.recordOverride('op', 'draw.gate_override', 'd1', 'Officer One', ''), /written reason/);
  const entry = log.recordOverride('op', 'draw.gate_override', 'd1', 'Officer One', 'verified by phone');
  assert.equal(entry.officer, 'Officer One');
  const handedOut = log.entries;
  handedOut.push(entry); // mutating the copy must not touch the log
  assert.equal(log.entries.length, 1);
});

// ------------------------------------------- pilot-phase package spec (Dec 1)
test('package: sections assemble land-first with cost + documents; takeoff carries both presentations', () => {
  ON();
  const desk = new IntakeDesk(new AuditLog());
  const rec = fullRecord();
  rec.land = { ...rec.land!, land_cost: 185000, land_documents: ['land-contract.pdf', 'survey.pdf'] };
  rec.living_sqft = 2000;
  rec.under_roof_sqft = 2500;
  desk.submit('a1', 'l1', 'p1', rec);
  const sections = desk.packageSections('a1');
  assert.deepEqual(sections.map((s) => s.key), ['land', 'design', 'permits', 'takeoff', 'borrower']);
  assert.equal(sections[0].land_cost, 185000);
  assert.deepEqual(sections[0].land_documents, ['land-contract.pdf', 'survey.pdf']);
  const pres = sections[3].presentations!;
  assert.equal(pres.total, 100000);
  assert.equal(pres.simplified_per_sqft, 50); // 100000 / 2000 living sq ft
  const framing = pres.schedule_of_values.find((l) => l.line_id === 'framing')!;
  assert.equal(framing.per_living_sqft, 30); // 60000 / 2000
  assert.equal(framing.per_under_roof_sqft, 24); // 60000 / 2500
});

test('package: missing sq-ft inputs yield null rates — never invented', () => {
  const pres = takeoffPresentations({ budget_lines: BUDGET, total: 100000 });
  assert.equal(pres.simplified_per_sqft, null);
  assert.equal(pres.schedule_of_values[0].per_living_sqft, null);
  assert.equal(pres.schedule_of_values[0].per_under_roof_sqft, null);
});

test('price_source: builder by default; market_ai uses the supplied market input only', () => {
  const p = newProduct({ id: 'p1', lender_id: 'l1', name: 'GUC', product_type: 'ground_up' });
  assert.equal(p.price_source, 'builder');
  const builderLoan = new LoanDrawEngine('loan-b', BUDGET, 90, new AuditLog(), { price_source: 'builder', builder_price_per_sqft: 240 });
  assert.equal(builderLoan.effectivePricePerSqft(), 240);
  const marketLoan = new LoanDrawEngine('loan-m', BUDGET, 90, new AuditLog(), { price_source: 'market_ai', market_ai_price_per_sqft: 212.5 });
  assert.equal(marketLoan.effectivePricePerSqft(), 212.5);
  const noInput = new LoanDrawEngine('loan-n', BUDGET, 90, new AuditLog(), { price_source: 'market_ai' });
  assert.equal(noInput.effectivePricePerSqft(), null); // never invented
});
