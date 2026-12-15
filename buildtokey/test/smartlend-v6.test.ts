// Smart Lend (module 39) — the lender build from cph-platform-v6, merged Dec 1 2026.
// Suite extracted verbatim from the v6 package's test/v5.test.ts (its Smart Lend
// parent test + 5 subtests), with the package's own boot harness. The channel flag
// is toggled per test — and the OFF state is tested first, on purpose.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { seedDemo } from '../src/demo.ts';
import { jpegWithExif } from './helpers/jpeg.ts';
import { stage3 } from './helpers/stage3.ts';
const ADMIN = 'test-admin-key-0123456789';
const V = '2026-11-29';
const LOT = { lat: 27.9301, lon: -82.5102 };
const FBC = 'Florida Building Code, Residential, 8th Edition (2023). Sec. R301.2.1 Wind design criteria: ultimate design wind speed 140 mph for this area. Submittal checklist item 4: Signed and sealed structural plans by a Florida PE.';

async function boot() {
  const dir = mkdtempSync(join(tmpdir(), 'cph-v5-'));
  const a = createApp({ dbPath: join(dir, 'cph.db'), blobDir: join(dir, 'blobs'), adminKey: ADMIN });
  await new Promise<void>((r) => a.server.listen(0, r));
  const base = `http://127.0.0.1:${(a.server.address() as AddressInfo).port}/api/v1`;
  const call = async (key: string | null, method: string, path: string, body?: unknown, raw?: { data: Buffer; type: string; headers?: Record<string, string> }) => {
    const headers: Record<string, string> = {};
    if (key) headers.authorization = `Bearer ${key}`;
    let payload: any;
    if (raw) { headers['content-type'] = raw.type; Object.assign(headers, raw.headers ?? {}); payload = raw.data; }
    else if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    const res = await fetch(base + path, { method, headers, body: payload });
    const text = await res.text();
    let json: any = text; try { json = JSON.parse(text); } catch { /* raw */ }
    return { status: res.status, json };
  };
  const ok = (r: { status: number; json: any }, msg = '') => { assert.ok(r.status < 300, `${msg} ${r.status} ${JSON.stringify(r.json)}`); return r.json; };
  const upload = async (key: string, name: string, data: string) => ok(await call(key, 'POST', '/files', undefined, { data: Buffer.from(data), type: 'application/pdf', headers: { 'x-file-name': name } }));
  const { ownerKey: O } = seedDemo(a.db);
  ok(await call(O, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));
  const project = async () => {
    const p = ok(await call(O, 'POST', '/projects', { budgetCents: 100_000_000, area: 'south-tampa', contact: { name: 'B', email: 'b@x.com', phone: '1' } }));
    const pid = p.project.id;
    ok(await call(O, 'POST', `/projects/${pid}/select`, { parcelId: 'p-a' }));
    ok(await call(O, 'POST', `/projects/${pid}/select`, { planId: 'pl-1' }));
    return pid;
  };
  const close = async () => { a.server.closeAllConnections(); await new Promise<void>((r) => a.server.close(() => r())); };
  return { a, call, ok, upload, O, project, close };
}


test('Smart Lend: gated off; lender ladder; record-fed intake; draws on verified work; CO hard gate; servicing; portfolio', async (t) => {
  delete process.env.SMARTLEND_CHANNEL_ENABLED;
  const { a, call, ok, upload, O, project, close } = await boot();
  try {
    const lender = ok(await call(ADMIN, 'POST', '/admin/tenants', { name: 'Bay Hard Money', kind: 'lender', ownerEmail: 'desk@bayhm.demo' }));
    const LK = lender.owner.apiKey; const LT = lender.tenantId;
    ok(await call(LK, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));

    await t.test('off by default: status says so; every lender route refuses with channel_disabled', async () => {
      assert.equal(ok(await call(O, 'GET', '/lend/status')).channelEnabled, false);
      const r = await call(LK, 'POST', '/lend/lender/apply', { legalName: 'Bay Hard Money LLC' });
      assert.equal(r.status, 403); assert.match(JSON.stringify(r.json), /channel_disabled/);
      process.env.SMARTLEND_CHANNEL_ENABLED = '1';
    });

    let productId = '';
    await t.test('ladder: licenses for every footprint state; ACTIVE only by admin with counsel review; products need fees + docs', async () => {
      ok(await call(LK, 'POST', '/lend/lender/apply', { legalName: 'Bay Hard Money LLC', nmlsId: '123', licenses: {}, footprintStates: ['FL'] }));
      ok(await call(ADMIN, 'POST', `/admin/lend/lenders/${LT}/review`, {}));
      assert.equal((await call(ADMIN, 'POST', `/admin/lend/lenders/${LT}/approve-test`, {})).status, 400, 'no FL license on file');
      a.db.prepare("UPDATE lend_lenders SET json = json_set(json, '$.licenses.FL', 'FL-LIC-9') WHERE tenant_id = ?").run(LT);
      ok(await call(ADMIN, 'POST', `/admin/lend/lenders/${LT}/approve-test`, {}));
      assert.equal((await call(LK, 'POST', `/admin/lend/lenders/${LT}/activate`, { counselReviewRef: 'x' })).status, 403, 'admin only');
      const p = ok(await call(LK, 'POST', '/lend/products', { name: 'Ground-up 12', productType: 'ground_up', states: ['FL'], maxLoanCents: 200_000_000, maxLtcPct: 85, holdbackCapPct: 90, inspectionMode: 'both',
        maxLtarvPct: 70, termMonths: [12], pricerEnabled: true,
        experienceTiers: [{ minCompletedProjects: 0, maxLtcPct: 75, maxLtarvPct: 65, rateBps: 1150, originationBps: 200 }, { minCompletedProjects: 3, maxLtcPct: 85, maxLtarvPct: 70, rateBps: 1050, originationBps: 150 }] }));
      productId = p.id;
      const pub = await call(LK, 'POST', `/lend/products/${p.id}/publish`, {});
      assert.equal(pub.status, 400); assert.match(JSON.stringify(pub.json), /fee_schedule_incomplete.*required_docs_missing/);
      a.db.prepare("UPDATE lend_products SET json = json_set(json, '$.drawFeeCents', 25000, '$.inspectionFeeCents', 17500, '$.requiredDocs', json('[\"invoice\",\"lien_waiver\"]')) WHERE id = ?").run(p.id);
      ok(await call(LK, 'POST', `/lend/products/${p.id}/publish`, {}));
      assert.equal(ok(await call(O, 'GET', '/lend/products')).length, 0, 'test-mode lender is invisible to non-pilot builders');
      ok(await call(ADMIN, 'PUT', '/admin/lend/test-pilots/coastal-pointe', { enabled: true }));
      const seen = ok(await call(O, 'GET', '/lend/products'));
      assert.equal(seen[0].testMode, true); assert.equal(seen[0].yourTier.minCompletedProjects, 0);
    });

    // a project that reaches permit + takeoff on the platform
    const pid = await project();
    const eng = ok(await call(O, 'POST', '/accounts', { email: 'pe5@eng.demo', role: 'engineer', name: 'PE' }));
    ok(await call(eng.apiKey, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));
    a.db.prepare(`UPDATE parcels SET json = json_set(json, '$.centroid', json(?)) WHERE id = 'p-a'`).run(JSON.stringify(LOT));
    let appId = '', loanId = '';
    await t.test('intake: assembled from the record, scored, gaps listed; decline needs a reason; close locks the budget', async () => {
      ok(await call(O, 'POST', '/prices', { kind: 'plan', id: 'pl-1', priceCents: 60_000_000, specSheetRef: 'TEST' }));
      ok(await call(O, 'POST', `/projects/${pid}/configure`, { category: 'stairs', itemId: 'stairs-regular', confirm: true }));
      ok(await call(O, 'POST', `/projects/${pid}/structure`, { system: 'stick_built' }));
      ok(await call(O, 'POST', `/projects/${pid}/approve`, {}));
      const early = ok(await call(O, 'POST', '/lend/applications', { productId, projectId: pid }));
      assert.ok(early.completenessScore < 100 && early.missing.some((m: string) => m.startsWith('permit_package')), 'absence scored, never papered over');
      assert.equal((await call(LK, 'POST', `/lend/applications/${early.id}/decision`, { state: 'DECLINED' })).status, 400);
      ok(await call(LK, 'POST', `/lend/applications/${early.id}/decision`, { state: 'DECLINED', reason: 'Permit not issued yet' }));
      // finish the record: design model, permit with seals, priced takeoff, entity docs
      ok(await call(O, 'POST', `/projects/${pid}/design/assemble`, {}));
      ok(await call(O, 'POST', `/projects/${pid}/permit-package`, {}));
      for (const doc of ['site_plan', 'floor_plans', 'elevations', 'energy_calculations', 'product_approvals']) ok(await call(O, 'POST', `/projects/${pid}/permit-package/attach`, { doc, sha256: (await upload(O, `${doc}.pdf`, `L ${doc}`)).sha256 }));
      ok(await call(O, 'POST', `/projects/${pid}/permit-package/engineer`, { accountId: eng.id }));
      ok(await call(eng.apiKey, 'POST', `/projects/${pid}/permit-package/seal`, { licenseNumber: 'PE1', sealedDesignSha256: (await upload(eng.apiKey, 'w.pdf', 'L wind')).sha256 }));
      await stage3({ call, admin: ADMIN, owner: O, engKey: eng.apiKey, engId: eng.id, pid, parcelId: 'p-a', tag: 'lend' });
      ok(await call(O, 'POST', `/projects/${pid}/permit-package/submitted`, { portalReference: 'P-L' }));
      ok(await call(O, 'POST', `/projects/${pid}/permit-package/decision`, { result: 'issued', permitNumber: 'BLD-L1' }));
      ok(await call(O, 'POST', '/cost-items', { id: 'c-shell', code: 'SHELL', name: 'Shell', unit: 'sqft_conditioned', taskKey: 'structure' }));
      ok(await call(O, 'POST', '/prices', { kind: 'cost', id: 'c-shell', priceCents: 10_000, specSheetRef: 'TEST' }));
      a.db.prepare("DELETE FROM cost_items WHERE tenant_id = 'coastal-pointe' AND id <> 'c-shell'").run();
      ok(await call(O, 'POST', `/projects/${pid}/takeoff`, {}));
      ok(await call(O, 'PUT', '/lend/borrower-docs', { sha256s: [(await upload(O, 'articles.pdf', 'ARTICLES OF ORG')).sha256] }));
      const full = ok(await call(O, 'POST', '/lend/applications', { productId, projectId: pid }));
      assert.equal(full.completenessScore, 100, JSON.stringify(full.missing));
      appId = full.id;
      // instant terms from the LENDER's matrix; the platform fills land price + priced budget; ARV is the borrower's
      assert.equal((await call(O, 'POST', '/lend/quote', { projectId: pid })).status, 400, 'no ARV → no terms (never estimated)');
      const q = ok(await call(O, 'POST', '/lend/quote', { projectId: pid, purchaseCents: 20_000_000, arvCents: 120_000_000 }));
      const o = q.offers[0];
      assert.equal(o.eligible, true); assert.equal(o.lender, 'Bay Hard Money'); assert.equal(o.rateBps, 1150, 'tier 0: no completed projects yet');
      const total = 20_000_000 + q.inputs.constructionCents;
      assert.equal(o.loanAmountCents, Math.min(Math.floor(total * 0.75), Math.floor(120_000_000 * 0.65), 200_000_000));
      assert.equal(o.pointsCents, Math.round(o.loanAmountCents * 0.02));
      assert.equal(o.cashToCloseCents, Math.max(0, 20_000_000 - o.initialAdvanceCents) + o.pointsCents);
      assert.ok(q.prefilled.some((x: string) => x.includes('takeoff')));
      assert.match(q.note, /not a commitment/);
      assert.equal((await call(LK, 'POST', `/lend/applications/${appId}/decision`, { state: 'APPROVED' })).status, 400, 'no skipping states');
      for (const s of ['IN_REVIEW', 'TERM_SHEET_ISSUED']) ok(await call(LK, 'POST', `/lend/applications/${appId}/decision`, { state: s }));
      // The approved amount is recorded at the decision (Miguel, Dec 1 ~11:38 PM): no amount, no approval.
      assert.equal((await call(LK, 'POST', `/lend/applications/${appId}/decision`, { state: 'APPROVED' })).status, 400, 'an approval must record the approved amount');
      ok(await call(LK, 'POST', `/lend/applications/${appId}/decision`, { state: 'APPROVED', approvedLoanCents: 50_000_000 }));
      const loan = ok(await call(LK, 'POST', `/lend/applications/${appId}/close`, { commitmentCents: 50_000_000, annualRateBps: 1200, maturityDate: '2027-12-31' }));
      loanId = loan.loanId;
      assert.ok(loan.holdbackCents > 0 && loan.budget.SHELL === loan.holdbackCents);
    });

    let holdback = 0;
    await t.test('draws: evidence from the platform; beyond verified completion blocked; inspection unlocks; overrides need a named officer + reason', async () => {
      holdback = ok(await call(LK, 'GET', `/lend/loans/${loanId}/servicing`)).remainingHoldbackCents;
      let d = ok(await call(O, 'POST', `/lend/loans/${loanId}/draws`, { lines: [{ lineId: 'SHELL', pctComplete: 40 }] }));
      assert.ok(d.violations.includes('evidence_incomplete:gps_media') && d.violations.includes('exceeds_verified_completion:SHELL'));
      ok(await call(LK, 'POST', `/lend/draws/${d.id}/reject`, { reason: 'No evidence yet' }));
      // evidence lands the normal way: a locked GPS photo, a 360 capture, a bill, a waiver
      const photo = jpegWithExif({ lat: LOT.lat, lon: LOT.lon, gpsUtc: new Date().toISOString(), salt: 'lend' });
      assert.equal(ok(await call(O, 'POST', `/projects/${pid}/proofs`, undefined, { data: photo, type: 'image/jpeg', headers: { 'x-capture-kind': 'photo', 'x-task-key': 'structure', 'x-file-name': 'p.jpg' } })).status, 'locked');
      ok(await call(O, 'POST', `/projects/${pid}/proofs`, undefined, { data: Buffer.from('360-walk-bytes'), type: 'video/mp4', headers: { 'x-capture-kind': '360_capture', 'x-task-key': 'structure', 'x-file-name': 'w.mp4' } }));
      ok(await call(O, 'POST', `/projects/${pid}/bills`, { vendor: 'Framer', costCode: 'SHELL', invoiceNo: 'F1', amountCents: 1_000_000, invoiceDate: '2027-01-10' }));
      ok(await call(O, 'POST', `/projects/${pid}/lien-waivers`, { vendor: 'Framer', type: 'conditional', throughDate: '2027-01-10', amountCents: 1_000_000, docSha256: (await upload(O, 'cw.pdf', 'COND WAIVER')).sha256 }));
      const muni = ok(await call(O, 'GET', '/parcels/p-a/intel')).parcel.municipalityId;
      ok(await call(ADMIN, 'POST', '/admin/municipal-inspections', { municipalityId: muni, source: 'TEST city list', sourceAsOf: '2026-11-01', verified: true, inspections: [{ code: 'frame', name: 'Framing', taskKeys: ['structure'] }] }));
      ok(await call(O, 'POST', `/projects/${pid}/inspections/init`, {}));
      ok(await call(O, 'POST', `/projects/${pid}/inspections/frame/result`, { result: 'passed', cityRecordRef: 'CITY-F1', inspectedOn: '2027-01-12' }));
      const pv = ok(await call(O, 'POST', `/lend/loans/${loanId}/draws/preview`, { lines: [{ lineId: 'SHELL', pctComplete: 40 }] }));
      assert.equal(pv.feeCents, 25_000, 'the lender’s draw fee shows before submission'); assert.equal(pv.netCents, pv.amountCents - 25_000);
      d = ok(await call(O, 'POST', `/lend/loans/${loanId}/draws`, { lines: [{ lineId: 'SHELL', pctComplete: 40 }] }));
      assert.deepEqual(d.violations, ['exceeds_verified_completion:SHELL'], JSON.stringify(d.violations));
      const pipe = ok(await call(LK, 'GET', '/lend/pipeline'));
      assert.equal(pipe.drawQueue.length, 1); assert.equal(pipe.stages.CLOSED, 1);
      assert.equal(d.evidence.gpsMedia.length, 1); assert.equal(d.evidence.walk360.length, 1);
      ok(await call(LK, 'POST', `/lend/draws/${d.id}/evidence-check`, {}));
      const ins = ok(await call(LK, 'POST', `/lend/draws/${d.id}/inspections`, { mode: 'field' }));
      const rep = await upload(LK, 'insp.pdf', 'INSPECTOR REPORT');
      const done = ok(await call(LK, 'POST', `/lend/inspections/${ins.id}/complete`, { verifiedPctByLine: { SHELL: 35 }, reportSha256: rep.sha256 }));
      assert.deepEqual(done.remainingViolations, ['exceeds_verified_completion:SHELL'], 'inspector found 35%, claim was 40%');
      assert.equal((await call(LK, 'POST', `/lend/draws/${d.id}/approve`, {})).status, 409);
      assert.throws(() => a.db.prepare("INSERT INTO lend_audit (at, actor, action, entity, officer, reason) VALUES ('now','x','draw.gate_override','x','Officer',' ')").run(), /CHECK/);
      ok(await call(LK, 'POST', `/lend/draws/${d.id}/approve`, { overrideReason: 'Framing visibly at 40% on the site visit photos; inspector report dated earlier' }));
      ok(await call(LK, 'POST', `/lend/draws/${d.id}/fund`, { releaseRef: 'WIRE-001' }));
      assert.ok(ok(await call(LK, 'GET', '/lend/pipeline')).avgDrawTurnaroundHours !== null);
      const pf = ok(await call(LK, 'GET', '/lend/portfolio'));
      assert.equal(pf.loans[0].drawnPct, 40); assert.equal(pf.loans[0].verifiedProgressPct, 35);
      assert.equal(pf.overrides.length, 1);
      assert.throws(() => a.db.prepare('DELETE FROM lend_audit').run(), /append-only/);
    });

    await t.test('the final 5% waits for the CO — no override opens it; holdback cap; servicing on drawn only; payoff folds into the record', async () => {
      // inspector verifies 100%, borrower asks for everything
      let d = ok(await call(O, 'POST', `/lend/loans/${loanId}/draws`, { lines: [{ lineId: 'SHELL', pctComplete: 100 }], isFinal: true }));
      ok(await call(LK, 'POST', `/lend/draws/${d.id}/evidence-check`, {}));
      const ins = ok(await call(LK, 'POST', `/lend/draws/${d.id}/inspections`, {}));
      ok(await call(LK, 'POST', `/lend/inspections/${ins.id}/complete`, { verifiedPctByLine: { SHELL: 100 }, reportSha256: (await upload(LK, 'i2.pdf', 'R2')).sha256 }));
      const hard = await call(LK, 'POST', `/lend/draws/${d.id}/approve`, { overrideReason: 'Officer says go' });
      assert.equal(hard.status, 409); assert.match(JSON.stringify(hard.json), /cannot be overridden/);
      ok(await call(LK, 'POST', `/lend/draws/${d.id}/reject`, { reason: 'Waiting for the CO' }));
      // 90% cap on a non-final draw
      d = ok(await call(O, 'POST', `/lend/loans/${loanId}/draws`, { lines: [{ lineId: 'SHELL', pctComplete: 93 }] }));
      assert.ok(d.violations.includes('holdback_cap_exceeded'));
      ok(await call(LK, 'POST', `/lend/draws/${d.id}/reject`, { reason: 'Over the 90% cap' }));
      // the CO lands → the final draw can go
      ok(await call(O, 'POST', `/projects/${pid}/certificate-of-occupancy`, { coNumber: 'CO-L', issuedOn: '2027-06-01', documentSha256: (await upload(O, 'co.pdf', 'CO L')).sha256 }));
      // quick draw (the lender's opt-in): fresh evidence + every gate clean → approved without the review queue
      a.db.prepare("UPDATE lend_loans SET json = json_set(json, '$.quickDraw', json('true')) WHERE id = ?").run(loanId);
      const photo2 = jpegWithExif({ lat: LOT.lat, lon: LOT.lon, gpsUtc: new Date().toISOString(), salt: 'lend-final' });
      ok(await call(O, 'POST', `/projects/${pid}/proofs`, undefined, { data: photo2, type: 'image/jpeg', headers: { 'x-capture-kind': 'photo', 'x-task-key': 'structure', 'x-file-name': 'p2.jpg' } }));
      ok(await call(O, 'POST', `/projects/${pid}/proofs`, undefined, { data: Buffer.from('360-final'), type: 'video/mp4', headers: { 'x-capture-kind': '360_capture', 'x-task-key': 'structure', 'x-file-name': 'w2.mp4' } }));
      ok(await call(O, 'POST', `/projects/${pid}/bills`, { vendor: 'Framer', costCode: 'SHELL', invoiceNo: 'F2', amountCents: 500_000, invoiceDate: '2027-06-02' }));
      ok(await call(O, 'POST', `/projects/${pid}/lien-waivers`, { vendor: 'Framer', type: 'conditional', throughDate: '2027-06-02', amountCents: 500_000, docSha256: (await upload(O, 'cw2.pdf', 'COND WAIVER 2')).sha256 }));
      d = ok(await call(O, 'POST', `/lend/loans/${loanId}/draws`, { lines: [{ lineId: 'SHELL', pctComplete: 100 }], isFinal: true, inspectionRequired: false }));
      assert.deepEqual(d.violations, [], JSON.stringify(d.violations));
      assert.equal(d.state, 'APPROVED'); assert.equal(d.quickDraw, true);
      ok(await call(LK, 'POST', `/lend/draws/${d.id}/fund`, { releaseRef: 'WIRE-002' }));
      const s = ok(await call(LK, 'GET', `/lend/loans/${loanId}/servicing?asOf=2027-11-15&days=30`));
      assert.equal(s.drawnCents, holdback);
      assert.equal(s.accruedInterestCents, Math.round((holdback * 1200 / 10_000) * 30 / 365), 'interest on drawn funds only, at the lender’s rate');
      assert.equal(s.maturityAlert, 60);
      // Defect #25: the payoff must explain the product's $175 inspection fee, not omit it.
      assert.equal(s.payoff.inspectionFee.feeCentsPerInspection, 17500, 'the loan must carry the product inspection fee recorded at closing');
      assert.equal(s.payoff.inspectionFee.disposition, 'excluded_from_payoff_total');
      assert.equal(s.payoff.inspectionFee.includedInPayoffCents, 0, 'no inspection fee is invented into the payoff total');
      assert.equal(s.payoff.totalCents, s.payoff.principalDrawnCents + s.payoff.accruedInterestCents + s.payoff.feesCents, 'payoff total unchanged by the explanation');
      assert.match(s.payoff.inspectionFee.explanation, /EXCLUDED/);
      const cert = await upload(O, 'ins.pdf', 'BUILDERS RISK');
      ok(await call(O, 'POST', `/lend/loans/${loanId}/vault`, { name: 'Builders risk', docType: 'insurance_cert', sha256: cert.sha256, expiresOn: '2027-11-30' }));
      ok(await call(O, 'POST', `/lend/loans/${loanId}/vault`, { name: 'Builders risk', docType: 'insurance_cert', sha256: (await upload(O, 'ins2.pdf', 'BUILDERS RISK v2')).sha256, expiresOn: '2028-11-30' }));
      assert.equal(ok(await call(LK, 'GET', `/lend/loans/${loanId}/vault`)).filter((v: any) => v.name === 'Builders risk').length, 2, 'a correction is a new version');
      assert.equal(ok(await call(LK, 'GET', '/lend/insurance-alerts?asOf=2027-11-15&withinDays=30')).length, 1);
      const ext = ok(await call(O, 'POST', `/lend/loans/${loanId}/extensions`, { months: 3 }));
      ok(await call(LK, 'POST', `/lend/loans/${loanId}/extensions/${ext.index}/decide`, { approve: true, newMaturityDate: '2028-03-31' }));
      ok(await call(O, 'POST', `/lend/loans/${loanId}/payoff-request`, { payoffDate: '2027-12-01' }));
      assert.equal(ok(await call(LK, 'GET', '/lend/pipeline')).payoffRequests.length, 1);
      const mine = ok(await call(O, 'GET', '/lend/loans'));
      assert.equal(mine[0].drawnCents, holdback); assert.equal(mine[0].lender, 'Bay Hard Money');
      ok(await call(LK, 'POST', `/lend/loans/${loanId}/paid-off`, { payoffRef: 'PAYOFF-1' }));
      const home = a.db.prepare('SELECT id FROM home_records WHERE project_id = ?').get(pid) as any;
      const ev = a.db.prepare("SELECT type FROM home_events WHERE home_id = ? AND type = 'construction_loan_paid_off'").all(home.id);
      assert.equal(ev.length, 1, 'the loan becomes part of the house’s history');
      assert.ok(!a.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND (name LIKE '%escrow%' OR name LIKE '%funds%')").all().length, 'no table holds loan funds');
    });
  } finally { delete process.env.SMARTLEND_CHANNEL_ENABLED; await close(); }
});
