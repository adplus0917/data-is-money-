// v7.2 pieces ported in the second integration (Dec 1 2026): the fundable() fix and the
// prepaid_line draw check in module 39. Miguel's list, item 1 + item 2: if the platform
// records prepaid lines, the holdback cap and the "last 5% waits for the CO" gate must be
// measured on budget-minus-prepaid — never on the gross budget — and a draw line that was
// already paid up front is refused in the draw calculation itself (the database trigger
// prepaid_never_drawn, proven in brain.test.ts, is the backstop, not the only check).
// Live's prepaid record is the spine lot's settled-pre-permit list (ruling 3).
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

async function boot() {
  const dir = mkdtempSync(join(tmpdir(), 'cph-v72-'));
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

test('v7.2 pieces: prepaid lines shrink the fundable base — caps and the CO gate measure on it; prepaid_line refused in the draw calc', async () => {
  process.env.SMARTLEND_CHANNEL_ENABLED = '1';
  const { a, call, ok, upload, O, close } = await boot();
  try {
    // lender ladder (test mode + pilot builder), one published product, 90% holdback cap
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

    // a project that reaches permit + takeoff on the platform (the Smart Lend fixture path)
    const p = ok(await call(O, 'POST', '/projects', { budgetCents: 100_000_000, area: 'south-tampa', contact: { name: 'B', email: 'b@x.com', phone: '1' } }));
    const pid = p.project.id;
    ok(await call(O, 'POST', `/projects/${pid}/select`, { parcelId: 'p-a' }));
    ok(await call(O, 'POST', `/projects/${pid}/select`, { planId: 'pl-1' }));
    const eng = ok(await call(O, 'POST', '/accounts', { email: 'pe72@eng.demo', role: 'engineer', name: 'PE' }));
    ok(await call(eng.apiKey, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));
    a.db.prepare(`UPDATE parcels SET json = json_set(json, '$.centroid', json(?)) WHERE id = 'p-a'`).run(JSON.stringify(LOT));
    ok(await call(O, 'POST', '/prices', { kind: 'plan', id: 'pl-1', priceCents: 60_000_000, specSheetRef: 'TEST' }));
    ok(await call(O, 'POST', `/projects/${pid}/configure`, { category: 'stairs', itemId: 'stairs-regular', confirm: true }));
    ok(await call(O, 'POST', `/projects/${pid}/structure`, { system: 'stick_built' }));
    ok(await call(O, 'POST', `/projects/${pid}/approve`, {}));
    ok(await call(O, 'POST', `/projects/${pid}/design/assemble`, {}));
    ok(await call(O, 'POST', `/projects/${pid}/permit-package`, {}));
    for (const doc of ['site_plan', 'floor_plans', 'elevations', 'energy_calculations', 'product_approvals']) ok(await call(O, 'POST', `/projects/${pid}/permit-package/attach`, { doc, sha256: (await upload(O, `${doc}.pdf`, `L ${doc}`)).sha256 }));
    ok(await call(O, 'POST', `/projects/${pid}/permit-package/engineer`, { accountId: eng.id }));
    ok(await call(eng.apiKey, 'POST', `/projects/${pid}/permit-package/seal`, { licenseNumber: 'PE1', sealedDesignSha256: (await upload(eng.apiKey, 'w.pdf', 'L wind')).sha256 }));
    await stage3({ call, admin: ADMIN, owner: O, engKey: eng.apiKey, engId: eng.id, pid, parcelId: 'p-a', tag: 'v72' });
    ok(await call(O, 'POST', `/projects/${pid}/permit-package/submitted`, { portalReference: 'P-72' }));
    ok(await call(O, 'POST', `/projects/${pid}/permit-package/decision`, { result: 'issued', permitNumber: 'BLD-72' }));
    ok(await call(O, 'POST', '/cost-items', { id: 'c-shell', code: 'SHELL', name: 'Shell', unit: 'sqft_conditioned', taskKey: 'structure' }));
    ok(await call(O, 'POST', '/prices', { kind: 'cost', id: 'c-shell', priceCents: 10_000, specSheetRef: 'TEST' }));
    a.db.prepare("DELETE FROM cost_items WHERE tenant_id = 'coastal-pointe' AND id <> 'c-shell'").run();
    ok(await call(O, 'POST', `/projects/${pid}/takeoff`, {}));
    ok(await call(O, 'PUT', '/lend/borrower-docs', { sha256s: [(await upload(O, 'articles.pdf', 'ARTICLES OF ORG')).sha256] }));
    const app = ok(await call(O, 'POST', '/lend/applications', { productId: prod.id, projectId: pid }));
    assert.equal(app.completenessScore, 100, JSON.stringify(app.missing));
    const total = ok(await call(LK, 'GET', '/lend/applications')).find((x: any) => x.id === app.id).record.takeoff.totalCents;
    assert.ok(total > 0);

    // 20% of the SHELL line was paid up front — recorded on the lot BEFORE closing (ruling 3)
    const prepaid = Math.round(total * 0.2);
    const lot = ok(await call(O, 'GET', `/projects/${pid}/spine`)).lot;
    ok(await call(O, 'POST', `/spine/lots/${lot.id}/settled-pre-permit`, { lineKey: 'SHELL', amountCents: prepaid, sourceDocument: 'closing:stmt-1' }));

    for (const s of ['IN_REVIEW', 'TERM_SHEET_ISSUED']) ok(await call(LK, 'POST', `/lend/applications/${app.id}/decision`, { state: s }));
    ok(await call(LK, 'POST', `/lend/applications/${app.id}/decision`, { state: 'APPROVED', approvedLoanCents: 50_000_000 }));
    const loan = ok(await call(LK, 'POST', `/lend/applications/${app.id}/close`, { commitmentCents: 50_000_000, annualRateBps: 1200, maturityDate: '2027-12-31' }));
    assert.equal(loan.holdbackCents, total);
    assert.equal(loan.fundableCents, total - prepaid, 'the close reports the fundable base: budget minus prepaid');
    const loanJson = JSON.parse((a.db.prepare('SELECT json FROM lend_loans WHERE id = ?').get(loan.loanId) as any).json);
    assert.equal(loanJson.prepaidByLine.SHELL, prepaid, 'prepaid is snapshotted onto the loan at closing, so the DB trigger guards it');

    // servicing measures what remains on the fundable base too
    const svc = ok(await call(LK, 'GET', `/lend/loans/${loan.loanId}/servicing`));
    assert.equal(svc.remainingHoldbackCents, total - prepaid);

    // A 90% claim on the only line: on the GROSS budget none of the three gates below
    // would fire (90% ≤ 90% cap; 90% ≤ 95% CO line; 90% ≤ 100% of the line). On the
    // fundable base all three must fire — that is the bug the simulator found.
    const pv = ok(await call(O, 'POST', `/lend/loans/${loan.loanId}/draws/preview`, { lines: [{ lineId: 'SHELL', pctComplete: 90 }] }));
    assert.ok(pv.violations.includes('prepaid_line:SHELL'), JSON.stringify(pv.violations));
    assert.ok(pv.violations.includes('holdback_cap_exceeded'), JSON.stringify(pv.violations));
    assert.ok(pv.violations.includes('final_5pct_requires_co'), JSON.stringify(pv.violations));

    // A claim inside the fundable share of the line (70% < 80% fundable) trips none of them.
    const pv2 = ok(await call(O, 'POST', `/lend/loans/${loan.loanId}/draws/preview`, { lines: [{ lineId: 'SHELL', pctComplete: 70 }] }));
    assert.ok(!pv2.violations.includes('prepaid_line:SHELL'), JSON.stringify(pv2.violations));
    assert.ok(!pv2.violations.includes('holdback_cap_exceeded'), JSON.stringify(pv2.violations));
    assert.ok(!pv2.violations.includes('final_5pct_requires_co'), JSON.stringify(pv2.violations));
  } finally { close(); delete process.env.SMARTLEND_CHANNEL_ENABLED; }
});
