// 39 — The Lending Hub (Miguel, Dec 2 2026, ~11:43–11:55 PM): Kiavi's first
// question on our page, the lender directory, the page's own AI agent, and
// the hub's own admin back page (per-hub admin rule) — paperwork queue,
// document checklist per loan, draw review with verified-% evidence,
// per-lender conditions, and the borrower thread through the hub.
// None of it is a loan action: the channel gate still refuses every
// application while it is off.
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
  const dir = mkdtempSync(join(tmpdir(), 'cph-lendhub-'));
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

test('Lending Hub with the channel OFF: first question, directory, agent, thread, admin gate', async (t) => {
  delete process.env.SMARTLEND_CHANNEL_ENABLED;
  const { a, call, ok, O, close } = await boot();
  try {
    const p = ok(await call(O, 'POST', '/projects', { budgetCents: 100_000_000, area: 'south-tampa', contact: { name: 'B', email: 'b@x.com', phone: '1' } }));
    const pid = p.project.id;

    await t.test('the first question is public, four answers, our wording', async () => {
      const q = ok(await call(null, 'GET', '/lend/first-question'));
      assert.equal(q.question, 'What kind of real estate investment are you considering?');
      assert.deepEqual(q.options.map((o: any) => o.key), ['bridge_fix_flip', 'new_construction', 'rental_individual', 'not_sure']);
      assert.equal(q.options[2].label, 'Rental — Individual (1 property, 1 loan)');
      assert.equal(q.channelEnabled, false);
    });

    await t.test('the answer is recorded on the project record and routed', async () => {
      assert.equal((await call(O, 'POST', '/lend/first-question', { projectId: pid, intent: 'crypto' })).status, 400);
      const r = ok(await call(O, 'POST', '/lend/first-question', { projectId: pid, intent: 'new_construction' }));
      assert.equal(r.recorded, true);
      assert.deepEqual(r.programTypes, ['ground_up']);
      assert.match(r.nextStep, /Ground-Up Construction/);
      const ev = ok(await call(ADMIN, 'GET', `/admin/events?project=${pid}&type=lending.intent*`));
      assert.ok(ev.some((e: any) => e.type === 'lending.intent_recorded' && e.payload.intent === 'new_construction'), 'the intent event is on the record');
    });

    await t.test('the agent reads the record back — intent, score, gaps, flags', async () => {
      const a = ok(await call(O, 'GET', `/lend/agent/${pid}`));
      assert.equal(a.intent.key, 'new_construction');
      assert.equal(typeof a.recordScore, 'number');
      assert.ok(Array.isArray(a.recordMissing) && a.recordMissing.length > 0, 'an unfinished file lists its gaps honestly');
      assert.ok(Array.isArray(a.flags));
      assert.match(a.note, /never lends/);
    });

    await t.test('the directory lists a lender the moment it registers — nothing invented', async () => {
      const empty = ok(await call(null, 'GET', '/lend/directory'));
      assert.ok(!empty.lenders.some((l: any) => l.name === 'Hub Capital LLC'), 'not there before it registers');
      const reg = ok(await call(null, 'POST', '/lender/register', { legalName: 'Hub Capital LLC', contactName: 'Hal Hub', email: 'hal@hubcap.demo', phone: '+18135550101', states: ['FL'] }));
      assert.match(reg.apiKey, /^cpk_[0-9a-f]{48}$/);
      const dir = ok(await call(null, 'GET', '/lend/directory'));
      const hub = dir.lenders.find((l: any) => l.name === 'Hub Capital LLC');
      assert.ok(hub, 'registered lender appears in the public directory');
      assert.equal(hub.status, 'REGISTERED');
      assert.deepEqual(hub.states, ['FL']);
      // and the channel gate still refuses the application itself
      ok(await call(reg.apiKey, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));
      const apply = await call(reg.apiKey, 'POST', '/lend/lender/apply', { legalName: 'Hub Capital LLC' });
      assert.equal(apply.status, 403);
      assert.equal(apply.json.error, 'channel_disabled');
    });

    await t.test('the thread runs through the hub — borrower and admin, nobody else', async () => {
      const posted = ok(await call(O, 'POST', `/lend/projects/${pid}/messages`, { text: 'Which loan fits a ground-up build on my lot?' }));
      assert.equal(posted.from, 'borrower');
      const reply = ok(await call(ADMIN, 'POST', `/admin/lending/projects/${pid}/messages`, { text: 'Ground-Up — your intent is already on the record.' }));
      assert.equal(reply.from, 'admin');
      const thread = ok(await call(O, 'GET', `/lend/projects/${pid}/thread`));
      assert.equal(thread.messages.length, 2);
      assert.equal(thread.messages[1].from, 'admin');
      const outsider = ok(await call(null, 'POST', '/lender/register', { legalName: 'Outsider Capital LLC', contactName: 'Oz', email: 'oz@outsider.demo', phone: '+18135550102', states: [] }));
      ok(await call(outsider.apiKey, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));
      assert.equal((await call(outsider.apiKey, 'GET', `/lend/projects/${pid}/thread`)).status, 404, 'a stranger lender cannot read the thread');
    });

    await t.test('the admin back page is admin-only and answers with the gate off', async () => {
      assert.equal((await call(O, 'GET', '/admin/lending/queue')).status, 403);
      const q = ok(await call(ADMIN, 'GET', '/admin/lending/queue'));
      assert.equal(q.channelEnabled, false);
      assert.ok(q.counts && Array.isArray(q.lenders) && Array.isArray(q.applications) && Array.isArray(q.loans) && Array.isArray(q.drawsOpen));
      assert.equal((await call(ADMIN, 'GET', '/admin/lending/loans/nope/checklist')).status, 404);
    });

    await t.test('the five decisions read as switches — defaults are the recommendations, not rulings', async () => {
      const cfg = ok(await call(null, 'GET', '/lend/config'));
      assert.equal(cfg.switches.name, 'BuildToKey Lending');
      assert.equal(cfg.switches.programs, 'all');
      assert.equal(cfg.switches.lenderNames, 'shown');
      assert.equal(cfg.switches.homeTile, '/lending');
      assert.equal(cfg.switches.preview, 'off', 'code default keeps a private site locked until the preview is deliberately switched on');
      assert.equal(cfg.channelEnabled, false);
    });

    await t.test('get started while closed stores a lending lead — validated, no account, no application', async () => {
      assert.equal((await call(null, 'POST', '/public/lending-interest', { name: 'Ana', email: 'ana@x.com', role: 'builder' })).status, 403, 'private site with the preview off: the door is closed');
      process.env.CP_LENDING_PREVIEW = '1';
      try {
        assert.equal((await call(null, 'POST', '/public/lending-interest', { name: 'Ana', email: 'bad', role: 'builder' })).status, 400);
        assert.equal((await call(null, 'POST', '/public/lending-interest', { name: 'Ana', email: 'ana@x.com', role: 'banker' })).status, 400);
        assert.equal((await call(null, 'POST', '/public/lending-interest', { name: 'Ana', email: 'ana@x.com', role: 'builder', program: 'payday' })).status, 400);
        const lead = ok(await call(null, 'POST', '/public/lending-interest', { name: 'Ana', email: 'Ana@X.com', role: 'builder', program: 'ground_up', state: 'fl' }));
        assert.match(lead.next, /on the list/);
        const row = a.db.prepare("SELECT json FROM leads WHERE json_extract(json,'$.source') = 'lending'").get() as any;
        const j = JSON.parse(row.json);
        assert.deepEqual([j.role, j.email, j.program, j.state, j.channelOpen], ['builder', 'ana@x.com', 'ground_up', 'FL', false]);
      } finally { delete process.env.CP_LENDING_PREVIEW; }
    });
  } finally { await close(); }
});

test('Lending Hub admin on a live loan: checklist reads the vault, draw review shows verified evidence', async (t) => {
  const { a, call, ok, upload, O, close } = await boot();
  try {
    const lender = ok(await call(ADMIN, 'POST', '/admin/tenants', { name: 'Bay Hard Money', kind: 'lender', ownerEmail: 'desk@bayhm.demo' }));
    const LK = lender.owner.apiKey; const LT = lender.tenantId;
    ok(await call(LK, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));
    process.env.SMARTLEND_CHANNEL_ENABLED = '1';
    ok(await call(LK, 'POST', '/lend/lender/apply', { legalName: 'Bay Hard Money LLC', nmlsId: '123', licenses: {}, footprintStates: ['FL'] }));
    ok(await call(ADMIN, 'POST', `/admin/lend/lenders/${LT}/review`, {}));
    a.db.prepare("UPDATE lend_lenders SET json = json_set(json, '$.licenses.FL', 'FL-LIC-9') WHERE tenant_id = ?").run(LT);
    ok(await call(ADMIN, 'POST', `/admin/lend/lenders/${LT}/approve-test`, {}));
    const prod = ok(await call(LK, 'POST', '/lend/products', { name: 'Ground-up 12', productType: 'ground_up', states: ['FL'], maxLoanCents: 200_000_000, maxLtcPct: 85, holdbackCapPct: 90, inspectionMode: 'both',
      maxLtarvPct: 70, termMonths: [12], pricerEnabled: true,
      experienceTiers: [{ minCompletedProjects: 0, maxLtcPct: 75, maxLtarvPct: 65, rateBps: 1150, originationBps: 200 }] }));
    a.db.prepare("UPDATE lend_products SET json = json_set(json, '$.drawFeeCents', 25000, '$.inspectionFeeCents', 17500, '$.requiredDocs', json('[\"invoice\",\"lien_waiver\"]')) WHERE id = ?").run(prod.id);
    ok(await call(LK, 'POST', `/lend/products/${prod.id}/publish`, {}));
    ok(await call(ADMIN, 'PUT', '/admin/lend/test-pilots/coastal-pointe', { enabled: true }));

    // a project carried to a closed loan, the smartlend-v6 way
    const p = ok(await call(O, 'POST', '/projects', { budgetCents: 100_000_000, area: 'south-tampa', contact: { name: 'B', email: 'b@x.com', phone: '1' } }));
    const pid = p.project.id;
    ok(await call(O, 'POST', `/projects/${pid}/select`, { parcelId: 'p-a' }));
    ok(await call(O, 'POST', `/projects/${pid}/select`, { planId: 'pl-1' }));
    const eng = ok(await call(O, 'POST', '/accounts', { email: 'pe-hub@eng.demo', role: 'engineer', name: 'PE' }));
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
    await stage3({ call, admin: ADMIN, owner: O, engKey: eng.apiKey, engId: eng.id, pid, parcelId: 'p-a', tag: 'hub' });
    ok(await call(O, 'POST', `/projects/${pid}/permit-package/submitted`, { portalReference: 'P-L' }));
    ok(await call(O, 'POST', `/projects/${pid}/permit-package/decision`, { result: 'issued', permitNumber: 'BLD-H1' }));
    ok(await call(O, 'POST', '/cost-items', { id: 'c-shell', code: 'SHELL', name: 'Shell', unit: 'sqft_conditioned', taskKey: 'structure' }));
    ok(await call(O, 'POST', '/prices', { kind: 'cost', id: 'c-shell', priceCents: 10_000, specSheetRef: 'TEST' }));
    a.db.prepare("DELETE FROM cost_items WHERE tenant_id = 'coastal-pointe' AND id <> 'c-shell'").run();
    ok(await call(O, 'POST', `/projects/${pid}/takeoff`, {}));
    ok(await call(O, 'PUT', '/lend/borrower-docs', { sha256s: [(await upload(O, 'articles.pdf', 'ARTICLES OF ORG')).sha256] }));
    const appFull = ok(await call(O, 'POST', '/lend/applications', { productId: prod.id, projectId: pid }));
    for (const s of ['IN_REVIEW', 'TERM_SHEET_ISSUED']) ok(await call(LK, 'POST', `/lend/applications/${appFull.id}/decision`, { state: s }));
    ok(await call(LK, 'POST', `/lend/applications/${appFull.id}/decision`, { state: 'APPROVED', approvedLoanCents: 50_000_000 }));
    const loan = ok(await call(LK, 'POST', `/lend/applications/${appFull.id}/close`, { commitmentCents: 50_000_000, annualRateBps: 1200, maturityDate: '2027-12-31' }));
    const loanId = loan.loanId;

    await t.test('checklist: the vault is the only truth — empty vault, everything missing', async () => {
      const ck = ok(await call(ADMIN, 'GET', `/admin/lending/loans/${loanId}/checklist`));
      assert.ok(ck.missing.includes('note') && ck.missing.includes('mortgage'), JSON.stringify(ck.missing));
      assert.deepEqual(ck.drawDocs.map((d: any) => d.name), ['invoice', 'lien_waiver']);
      assert.ok(ck.drawDocs.every((d: any) => !d.present));
      const up = await upload(O, 'note.pdf', 'THE NOTE');
      ok(await call(O, 'POST', `/lend/loans/${loanId}/vault`, { name: 'Promissory note', docType: 'note', sha256: up.sha256 }));
      const ck2 = ok(await call(ADMIN, 'GET', `/admin/lending/loans/${loanId}/checklist`));
      assert.ok(!ck2.missing.includes('note'), 'the note counts once it is in the vault');
      assert.ok(ck2.missing.includes('mortgage'), 'the rest is still honestly missing');
    });

    await t.test('draw review: claimed vs verified, per line, with the lender conditions', async () => {
      const d = ok(await call(O, 'POST', `/lend/loans/${loanId}/draws`, { lines: [{ lineId: 'SHELL', pctComplete: 40 }] }));
      const review = ok(await call(ADMIN, 'GET', `/admin/lending/loans/${loanId}/draws`));
      assert.equal(review.draws.length, 1);
      assert.equal(review.draws[0].drawId, d.id ?? review.draws[0].drawId);
      const ev = review.draws[0].evidence.find((x: any) => x.lineId === 'SHELL');
      assert.equal(ev.claimedPct, 40);
      assert.equal(ev.verifiedPct, 0, 'nothing verified yet — the review shows the gap, not a pass');
      assert.ok(review.draws[0].violations.includes('exceeds_verified_completion:SHELL'));
      assert.ok('fundingBusinessDays' in review.conditions);
    });

    await t.test('queue + conditions + agent all see the same loan', async () => {
      const q = ok(await call(ADMIN, 'GET', '/admin/lending/queue'));
      assert.equal(q.channelEnabled, true);
      assert.ok(q.loans.some((l: any) => l.loanId === loanId));
      assert.equal(q.counts.drawsOpen, 1);
      const cond = ok(await call(ADMIN, 'GET', `/admin/lending/lenders/${LT}/conditions`));
      assert.ok('signedDocsRequired' in cond.conditions);
      const agent = ok(await call(O, 'GET', `/lend/agent/${pid}`));
      assert.ok(agent.loans.some((l: any) => l.loanId === loanId && l.drawnPct === 0 && l.verifiedPct === 0));
    });
  } finally { delete process.env.SMARTLEND_CHANNEL_ENABLED; await close(); }
});
