// Miguel's ruling (Dec 1 2026, ~11:38 PM): the approved loan amount is recorded
// at the decision and is the ONLY amount — "if the loan amount is one loan
// amount it should not be more. It should be only the construction. No work is
// started unless we have the budget and the construction approved."
// Proven here end to end:
//   1. An APPROVED decision without approvedLoanCents is refused; with it, the
//      amount is recorded on the application and on the spine lot record.
//   2. The anchor freeze stamps that amount as the anchor's amount of record.
//   3. Closing refuses a commitment that differs from the approved amount in
//      EITHER direction, and succeeds at exactly the approved amount.
//   4. No work starts and no draw moves before approval: closing an
//      unapproved application is refused (so no loan, hence no draws, can
//      exist), and the platform's work-start surfaces (schedule, purchasing,
//      verify→move→pay, invoices) all refuse an unsigned project.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { seedDemo } from '../src/demo.ts';
import { stage3 } from './helpers/stage3.ts';
const ADMIN = 'test-admin-key-0123456789';
const V = '2026-11-29';
const LOT = { lat: 27.9301, lon: -82.5102 };
const APPROVED = 42_500_000;

async function boot() {
  const dir = mkdtempSync(join(tmpdir(), 'cph-approved-amt-'));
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
  const close = async () => { a.server.closeAllConnections(); await new Promise<void>((r) => a.server.close(() => r())); };
  return { a, call, ok, upload, O, close };
}

// The Smart Lend fixture path (same as v72-pieces): lender ladder + one
// published product + a project that reaches permit + takeoff, and its
// application walked to TERM_SHEET_ISSUED.
async function closableApplication(s: Awaited<ReturnType<typeof boot>>) {
  const { a, call, ok, upload, O } = s;
  const lender = ok(await call(ADMIN, 'POST', '/admin/tenants', { name: 'Bay Hard Money', kind: 'lender', ownerEmail: 'desk@bayhm.demo' }));
  const LK = lender.owner.apiKey; const LT = lender.tenantId;
  ok(await call(LK, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));
  ok(await call(LK, 'POST', '/lend/lender/apply', { legalName: 'Bay Hard Money LLC', nmlsId: '123', licenses: { FL: 'FL-LIC-9' }, footprintStates: ['FL'] }));
  ok(await call(ADMIN, 'POST', `/admin/lend/lenders/${LT}/review`, {}));
  ok(await call(ADMIN, 'POST', `/admin/lend/lenders/${LT}/approve-test`, {}));
  const prod = ok(await call(LK, 'POST', '/lend/products', { name: 'Ground-up 12', productType: 'ground_up', states: ['FL'], maxLoanCents: 200_000_000, maxLtcPct: 85, holdbackCapPct: 90, inspectionMode: 'both',
    maxLtarvPct: 70, termMonths: [12], pricerEnabled: true, experienceTiers: [{ minCompletedProjects: 0, maxLtcPct: 75, maxLtarvPct: 65, rateBps: 1150, originationBps: 200 }] }));
  a.db.prepare("UPDATE lend_products SET json = json_set(json, '$.drawFeeCents', 25000, '$.inspectionFeeCents', 17500, '$.requiredDocs', json('[\"invoice\",\"lien_waiver\"]')) WHERE id = ?").run(prod.id);
  ok(await call(LK, 'POST', `/lend/products/${prod.id}/publish`, {}));
  ok(await call(ADMIN, 'PUT', '/admin/lend/test-pilots/coastal-pointe', { enabled: true }));

  const p = ok(await call(O, 'POST', '/projects', { budgetCents: 100_000_000, area: 'south-tampa', contact: { name: 'B', email: 'b@x.com', phone: '1' } }));
  const pid = p.project.id;
  ok(await call(O, 'POST', `/projects/${pid}/select`, { parcelId: 'p-a' }));
  ok(await call(O, 'POST', `/projects/${pid}/select`, { planId: 'pl-1' }));
  const eng = ok(await call(O, 'POST', '/accounts', { email: 'pe-amt@eng.demo', role: 'engineer', name: 'PE' }));
  ok(await call(eng.apiKey, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));
  a.db.prepare(`UPDATE parcels SET json = json_set(json, '$.centroid', json(?)) WHERE id = 'p-a'`).run(JSON.stringify(LOT));
  ok(await call(O, 'POST', '/prices', { kind: 'plan', id: 'pl-1', priceCents: 60_000_000, specSheetRef: 'TEST' }));
  ok(await call(O, 'POST', `/projects/${pid}/configure`, { category: 'stairs', itemId: 'stairs-regular', confirm: true }));
  ok(await call(O, 'POST', `/projects/${pid}/structure`, { system: 'stick_built' }));
  ok(await call(O, 'POST', `/projects/${pid}/approve`, {}));
  ok(await call(O, 'POST', `/projects/${pid}/design/assemble`, {}));
  ok(await call(O, 'POST', `/projects/${pid}/permit-package`, {}));
  for (const doc of ['site_plan', 'floor_plans', 'elevations', 'energy_calculations', 'product_approvals']) ok(await call(O, 'POST', `/projects/${pid}/permit-package/attach`, { doc, sha256: (await upload(O, `${doc}.pdf`, `A ${doc}`)).sha256 }));
  ok(await call(O, 'POST', `/projects/${pid}/permit-package/engineer`, { accountId: eng.id }));
  ok(await call(eng.apiKey, 'POST', `/projects/${pid}/permit-package/seal`, { licenseNumber: 'PE1', sealedDesignSha256: (await upload(eng.apiKey, 'w.pdf', 'A wind')).sha256 }));
  await stage3({ call, admin: ADMIN, owner: O, engKey: eng.apiKey, engId: eng.id, pid, parcelId: 'p-a', tag: 'amt' });
  ok(await call(O, 'POST', `/projects/${pid}/permit-package/submitted`, { portalReference: 'P-AMT' }));
  ok(await call(O, 'POST', `/projects/${pid}/permit-package/decision`, { result: 'issued', permitNumber: 'BLD-AMT' }));
  ok(await call(O, 'POST', '/cost-items', { id: 'c-shell', code: 'SHELL', name: 'Shell', unit: 'sqft_conditioned', taskKey: 'structure' }));
  ok(await call(O, 'POST', '/prices', { kind: 'cost', id: 'c-shell', priceCents: 10_000, specSheetRef: 'TEST' }));
  a.db.prepare("DELETE FROM cost_items WHERE tenant_id = 'coastal-pointe' AND id <> 'c-shell'").run();
  ok(await call(O, 'POST', `/projects/${pid}/takeoff`, {}));
  ok(await call(O, 'PUT', '/lend/borrower-docs', { sha256s: [(await upload(O, 'articles.pdf', 'ARTICLES OF ORG')).sha256] }));
  const app = ok(await call(O, 'POST', '/lend/applications', { productId: prod.id, projectId: pid }));
  assert.equal(app.completenessScore, 100, JSON.stringify(app.missing));
  for (const st of ['IN_REVIEW', 'TERM_SHEET_ISSUED']) ok(await call(LK, 'POST', `/lend/applications/${app.id}/decision`, { state: st }));
  return { LK, pid, appId: app.id };
}

test('the approved amount is the only amount: recorded at the decision, stamped on the anchor, matched exactly at closing', async () => {
  process.env.SMARTLEND_CHANNEL_ENABLED = '1';
  const s = await boot();
  const { a, call, ok, O } = s;
  try {
    const { LK, pid, appId } = await closableApplication(s);
    const closeBody = (commitmentCents: number) => ({ commitmentCents, annualRateBps: 1200, maturityDate: '2027-12-31' });

    // (4) Before approval there is no loan and no draw path: closing an
    // application that has not been APPROVED is refused outright.
    const earlyClose = await call(LK, 'POST', `/lend/applications/${appId}/close`, closeBody(APPROVED));
    assert.equal(earlyClose.status, 409, JSON.stringify(earlyClose.json));
    assert.match(String(earlyClose.json.error ?? earlyClose.json), /APPROVED/);
    assert.equal(ok(await call(O, 'GET', '/lend/loans')).length, 0, 'no loan exists before approval — nothing can be drawn');

    // (1) An approval without the amount is refused — missing, zero,
    // negative and fractional all refuse, and the application does not move.
    for (const body of [{ state: 'APPROVED' }, { state: 'APPROVED', approvedLoanCents: 0 }, { state: 'APPROVED', approvedLoanCents: -5 }, { state: 'APPROVED', approvedLoanCents: 1.5 }]) {
      const r = await call(LK, 'POST', `/lend/applications/${appId}/decision`, body);
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.match(String(r.json.error ?? ''), /approvedLoanCents is required/);
    }
    let appNow = ok(await call(LK, 'GET', '/lend/applications')).find((x: any) => x.id === appId);
    assert.equal(appNow.state, 'TERM_SHEET_ISSUED', 'a refused approval leaves the application where it was');
    assert.equal(appNow.approvedLoanCents ?? null, null, 'no amount is on record yet');

    // (1) With the amount, the approval records it — on the application and
    // on the spine lot record, where it waits for the freeze.
    const dec = ok(await call(LK, 'POST', `/lend/applications/${appId}/decision`, { state: 'APPROVED', approvedLoanCents: APPROVED }));
    assert.equal(dec.approvedLoanCents, APPROVED);
    appNow = ok(await call(LK, 'GET', '/lend/applications')).find((x: any) => x.id === appId);
    assert.equal(appNow.approvedLoanCents, APPROVED, 'the application carries the approved amount of record');
    let spine = ok(await call(O, 'GET', `/projects/${pid}/spine`));
    assert.equal(spine.lot.anchorFreeze.approvedLoanCents, APPROVED, 'the lot record carries the approved amount');
    assert.equal(spine.lot.anchorFrozenAt ?? null, null, 'approval alone still does not freeze the anchor');
    assert.equal(spine.lot.anchorAmountCents ?? null, null, 'no amount of record before the freeze');

    // (2) The lot purchase completes the pair: the freeze stamps the
    // approved amount as the anchor's amount of record, in the lot record
    // and in both events.
    ok(await call(O, 'POST', `/projects/${pid}/spine/lot-purchase`, { sourceDocument: 'deed:AMT-1' }));
    spine = ok(await call(O, 'GET', `/projects/${pid}/spine`));
    assert.ok(spine.lot.anchorFrozenAt, 'approval + purchase → frozen');
    assert.equal(spine.lot.anchorAmountCents, APPROVED, 'the anchor amount of record is the approved amount');
    const loanApprovedEv = spine.events.find((e: any) => e.type === 'loan_approved');
    const frozenEv = spine.events.find((e: any) => e.type === 'anchor_frozen');
    assert.equal(loanApprovedEv.approvedLoanCents, APPROVED);
    assert.equal(frozenEv.approvedLoanCents, APPROVED);

    // (3) Closing at any other amount is refused — less and more alike —
    // and a refused closing creates no loan and does not move the application.
    for (const wrong of [APPROVED - 100, APPROVED + 100]) {
      const r = await call(LK, 'POST', `/lend/applications/${appId}/close`, closeBody(wrong));
      assert.equal(r.status, 409, `commitment ${wrong}`);
      assert.match(String(r.json.error ?? ''), /does not match the approved amount/, String(r.json.error ?? ''));
    }
    assert.equal((a.db.prepare('SELECT COUNT(*) AS n FROM lend_loans WHERE application_id = ?').get(appId) as any).n, 0, 'refused closings create no loan');
    appNow = ok(await call(LK, 'GET', '/lend/applications')).find((x: any) => x.id === appId);
    assert.equal(appNow.state, 'APPROVED', 'the application is still simply approved');

    // (3) At exactly the approved amount, closing succeeds and the loan
    // itself carries the one number everyone works from.
    const loan = ok(await call(LK, 'POST', `/lend/applications/${appId}/close`, closeBody(APPROVED)));
    assert.equal(loan.approvedLoanCents, APPROVED);
    const loanJson = JSON.parse((a.db.prepare('SELECT json, state FROM lend_loans WHERE id = ?').get(loan.loanId) as any).json);
    assert.equal(loanJson.commitmentCents, APPROVED);
    assert.equal(loanJson.approvedLoanCents, APPROVED, 'commitment and approved amount are the same number on the loan');
    assert.equal((a.db.prepare('SELECT state FROM lend_loans WHERE id = ?').get(loan.loanId) as any).state, 'ACTIVE');
  } finally { s.close(); delete process.env.SMARTLEND_CHANNEL_ENABLED; }
});

test('no work starts before the project is approved: schedule, purchasing, verify→move→pay and invoices all refuse an unsigned project', async () => {
  const s = await boot();
  const { call, ok, O } = s;
  try {
    // A created project that has NOT been through approval (not signed).
    const p = ok(await call(O, 'POST', '/projects', { budgetCents: 50_000_000, area: 'south-tampa', contact: { name: 'B', email: 'b@x.com', phone: '1' } }));
    const pid = p.project.id;

    const sched = await call(O, 'POST', `/projects/${pid}/schedule`, { startDate: '2027-01-05' });
    assert.equal(sched.status, 409, JSON.stringify(sched.json));
    assert.match(String(sched.json.error ?? ''), /starts before signing/);

    const po = await call(O, 'POST', `/projects/${pid}/purchase-orders/generate`, {});
    assert.equal(po.status, 409, JSON.stringify(po.json));
    assert.match(String(po.json.error ?? ''), /Purchasing starts after the buyer signs/);

    const vmp = await call(O, 'POST', `/projects/${pid}/spine/verify-move-pay`, { taskKey: 'structure' });
    assert.equal(vmp.status, 409, JSON.stringify(vmp.json));
    assert.match(String(vmp.json.error ?? ''), /signed \(approved\) projects/);

    const inv = await call(O, 'POST', `/projects/${pid}/invoices`, { description: 'Draw 1', amountCents: 100_000, billTo: 'lender' });
    assert.equal(inv.status, 409, JSON.stringify(inv.json));
    assert.match(String(inv.json.error ?? ''), /signed contract/);
  } finally { s.close(); }
});
