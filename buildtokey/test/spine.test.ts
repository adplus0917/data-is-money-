// 42 — The Spine (Clean Flow, Miguel Dec 1 2026): one lot record, one ledger,
// the two event chains as real services, and the seven gates failing loudly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { seedDemo } from '../src/demo.ts';
import { openDb } from '../src/core/db.ts';
import { jpegWithExif } from './helpers/jpeg.ts';
import { stage3 } from './helpers/stage3.ts';
import { addSettledPrePermit, appendEvent, createLot, ensureLotForProject, evaluateStall, eventsFor, getLot, ledgerFor, lockReferenceSet, postLedger, recordLoanApproved, recordLotPurchased, saveLot, stallStateFor } from '../src/spine/store.ts';
import { checkDrawLines, lockReferenceSetForProject } from '../src/spine/chains.ts';
import {
  GateError, LIVE_MODULE_IDS, assertIssuesBoxAbsent, assertModuleSetComplete, assertNotProtectedSection,
  assertPublicHomeUnchanged, assertReceiptChannel, gateLenderChannel, regridEnabled, requireUserCostPerSqFt,
} from '../src/spine/gates.ts';
import { renderSite } from '../src/modules/28-site.ts';

const ADMIN = 'test-admin-key-0123456789';
const V = '2026-11-29';
const LOT = { lat: 27.9301, lon: -82.5102 };

async function boot() {
  const dir = mkdtempSync(join(tmpdir(), 'cph-spine-'));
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
  const agree = async (key: string) => ok(await call(key, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));
  return { a, call, ok, agree, close: () => a.server.close() };
}

// ---------- spine persistence ----------
test('spine store: lot + ledger + events survive a reopen; anchor freezes; history cannot be rewritten', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cph-spine-store-'));
  const path = join(dir, 'spine.db');
  const db = openDb(path);
  const lot = createLot(db, { tenantId: 't1', accountId: 'acc-1' });
  postLedger(db, 't1', { lotId: lot.id, costCode: { major: '03', minor: 'concrete' }, generation: 'model_estimate', bucket: 'base', amountCents: 500_000, sourceDocument: 'estimate:v1' });
  const anchor = postLedger(db, 't1', { lotId: lot.id, costCode: { major: '03', minor: 'concrete' }, generation: 'lot_anchor', bucket: 'base', amountCents: 480_000, sourceDocument: 'anchor:at-signing' });
  assert.equal(anchor.immutable, true, 'the Anchor posts immutable');
  appendEvent(db, { type: 'cap_set', lotId: lot.id, cap: { amountCents: 1000, source: 'proof_of_funds', setAt: '2026-12-01T00:00:00Z', documentRef: 'sha:x' } }, 'tester');
  db.close();

  const db2 = openDb(path);
  const back = getLot(db2, lot.id);
  assert.ok(back && back.accountId === 'acc-1', 'the lot record persists');
  assert.equal(ledgerFor(db2, lot.id).length, 2, 'the ledger persists');
  assert.equal(eventsFor(db2, lot.id).length, 1, 'the event log persists');
  assert.throws(() => postLedger(db2, 't1', { lotId: lot.id, costCode: { major: '03', minor: 'concrete' }, generation: 'lot_anchor', bucket: 'base', amountCents: 1, sourceDocument: 'anchor:again' }), /frozen/, 'the Anchor never moves');
  assert.throws(() => postLedger(db2, 't1', { lotId: lot.id, costCode: { major: '03', minor: 'concrete' }, generation: 'revised', bucket: 'base', amountCents: 1, sourceDocument: '' }), /source document/, 'no dollar without a source document');
  assert.throws(() => db2.prepare('UPDATE spine_ledger SET amount_cents = 1').run(), /append-only/);
  assert.throws(() => db2.prepare('DELETE FROM spine_events').run(), /append-only/);
  const ref = { permitPackageRef: 'permit-package:p1', plansRef: 'design-model:v1', renderingsRef: 'renderings:on-file', lockedAt: '2026-12-01T00:00:00Z' };
  lockReferenceSet(db2, back!, ref);
  assert.throws(() => lockReferenceSet(db2, getLot(db2, lot.id)!, ref), /already locked/, 'the reference set locks once, at issuance, never after');
  db2.close();
});

// ---------- chain 1: INTAKE → LOT ----------
test('chain INTAKE→LOT: the cap is written into the lot record; no cap = stop; WAIT = saved, nothing runs', async (t) => {
  const s = await boot();
  t.after(() => s.close());
  const { ownerKey: O } = seedDemo(s.a.db);
  await s.agree(O);
  const mkHomeowner = async (email: string) => {
    const ho = s.ok(await s.call(O, 'POST', '/accounts', { email, role: 'homeowner' }));
    await s.agree(ho.apiKey);
    return ho.apiKey as string;
  };

  // Side 2, personal funds, fully proven → the cap lands on the lot record.
  const HK = await mkHomeowner('spine-side2@home.demo');
  s.ok(await s.call(HK, 'POST', '/home-intake', { ownsLand: false }));
  s.ok(await s.call(HK, 'POST', '/home-intake', { timeline: '30d' }));
  s.ok(await s.call(HK, 'POST', '/home-intake', { budgetRangeId: '750-1000' }));
  s.ok(await s.call(HK, 'POST', '/home-intake', { payment: 'cash' }));
  s.ok(await s.call(HK, 'POST', '/home-intake/side2-budgets', { landBudgetCents: 200_000_00, constructionBudgetCents: 800_000_00 }));
  const up = s.ok(await s.call(HK, 'POST', '/files', undefined, { data: Buffer.from('proof of funds'), type: 'application/pdf', headers: { 'x-file-name': 'pof.pdf' } }));
  s.ok(await s.call(HK, 'POST', '/home-intake/proof', { sha256: up.sha256, fileName: 'pof.pdf', amountCents: 1_000_000_00 }));
  s.ok(await s.call(HK, 'POST', '/home-intake/zip', { zip: '33614' }));

  const r = s.ok(await s.call(HK, 'POST', '/spine/intake-to-lot', {}));
  assert.equal(r.waiting, false);
  assert.equal(r.cap.amountCents, 1_000_000_00, 'the cap is the proven money');
  assert.equal(r.cap.source, 'proof_of_funds');
  assert.equal(r.lot.intake.side, 2);
  assert.equal(r.lot.intake.constructionBudgetCents, 800_000_00, 'the split budgets carry into the lot record');
  const view = s.ok(await s.call(HK, 'GET', `/spine/lots/${r.lot.id}`));
  assert.equal(view.events[0].type, 'cap_set', 'the chain event is on the append-only log');
  assert.equal(view.lot.cap.amountCents, 1_000_000_00);

  // The ledger write path on the same lot: anchor posts, freezes, and a
  // dollar without a source document is refused.
  const e1 = s.ok(await s.call(O, 'POST', `/spine/lots/${r.lot.id}/ledger`, { costCode: { major: '03', minor: 'concrete' }, generation: 'lot_anchor', bucket: 'base', amountCents: 480_000, sourceDocument: 'anchor:at-signing' }));
  assert.equal(e1.immutable, true);
  assert.equal((await s.call(O, 'POST', `/spine/lots/${r.lot.id}/ledger`, { costCode: { major: '03', minor: 'concrete' }, generation: 'lot_anchor', bucket: 'base', amountCents: 1, sourceDocument: 'anchor:again' })).status, 409, 'anchor frozen');
  assert.equal((await s.call(O, 'POST', `/spine/lots/${r.lot.id}/ledger`, { costCode: { major: '03', minor: 'concrete' }, generation: 'revised', bucket: 'base', amountCents: 1 })).status, 400, 'source document required');

  // Loan + needs a lender + no letter → the chain stops, exactly like the door.
  const LK = await mkHomeowner('spine-loan@home.demo');
  s.ok(await s.call(LK, 'POST', '/home-intake', { ownsLand: true }));
  s.ok(await s.call(LK, 'POST', '/home-intake', { timeline: '30d' }));
  s.ok(await s.call(LK, 'POST', '/home-intake', { budgetRangeId: '400-750' }));
  s.ok(await s.call(LK, 'POST', '/home-intake', { payment: 'loan' }));
  s.ok(await s.call(LK, 'POST', '/home-intake', { lenderStatus: 'needs_lender' }));
  const stop = await s.call(LK, 'POST', '/spine/intake-to-lot', {});
  assert.equal(stop.status, 409);
  assert.match(String(stop.json.error), /stop_gate/, 'no cap, nothing downstream runs');

  // WAIT: the intake is saved on a lot record and nothing runs.
  const WK = await mkHomeowner('spine-wait@home.demo');
  s.ok(await s.call(WK, 'POST', '/home-intake', { ownsLand: true }));
  s.ok(await s.call(WK, 'POST', '/home-intake', { timeline: '60d' }));
  s.ok(await s.call(WK, 'POST', '/home-intake', { startChoice: 'wait' }));
  const w = s.ok(await s.call(WK, 'POST', '/spine/intake-to-lot', {}));
  assert.equal(w.waiting, true);
  assert.equal(w.cap, null);
  assert.equal(w.lot.stage, 'intake');
});

// ---------- chain 2: BUILD → VERIFY → MOVE → PAY ----------
test('chain BUILD→VERIFY→MOVE→PAY: GPS-locked evidence verifies, the schedule moves, draw + billing cap at the verified %; a lien blocks the pay', async (t) => {
  const s = await boot();
  t.after(() => s.close());
  const { ownerKey: O } = seedDemo(s.a.db);
  await s.agree(O); await s.ok(await s.call(O, 'POST', '/consents', { consentKey: 'brain_learning', version: V }));
  s.a.db.prepare(`UPDATE parcels SET json = json_set(json, '$.centroid', json(?)) WHERE id = 'p-a'`).run(JSON.stringify(LOT));
  const staff = s.ok(await s.call(O, 'POST', '/accounts', { email: 'spine-staff@cp.demo', role: 'builder_staff' })).apiKey;
  await s.agree(staff);
  const eng = s.ok(await s.call(O, 'POST', '/accounts', { email: 'spine-pe@eng.demo', role: 'engineer', name: 'PE' }));
  await s.agree(eng.apiKey);

  const p = s.ok(await s.call(O, 'POST', '/projects', { budgetCents: 100_000_000, area: 'south-tampa', contact: { name: 'Buyer', email: 'b@x.com', phone: '1' } }));
  const pid = p.project.id;
  s.ok(await s.call(O, 'POST', `/projects/${pid}/select`, { parcelId: 'p-a' }));
  s.ok(await s.call(O, 'POST', `/projects/${pid}/select`, { planId: 'pl-1' }));
  s.ok(await s.call(O, 'POST', `/projects/${pid}/configure`, { category: 'stairs', itemId: 'stairs-regular', confirm: true }));
  s.ok(await s.call(O, 'POST', '/prices', { kind: 'plan', id: 'pl-1', priceCents: 60_000_000, specSheetRef: 'TEST spec' }));
  s.ok(await s.call(O, 'POST', `/projects/${pid}/structure`, { system: 'stick_built' }));
  s.ok(await s.call(O, 'POST', `/projects/${pid}/approve`, {}));
  const upload = async (key: string, name: string, data: string) => s.ok(await s.call(key, 'POST', '/files', undefined, { data: Buffer.from(data), type: 'application/pdf', headers: { 'x-file-name': name } }));
  s.ok(await s.call(O, 'POST', `/projects/${pid}/design/assemble`, {}));
  s.ok(await s.call(O, 'POST', `/projects/${pid}/permit-package`, {}));
  for (const doc of ['site_plan', 'floor_plans', 'elevations', 'energy_calculations', 'product_approvals']) {
    s.ok(await s.call(O, 'POST', `/projects/${pid}/permit-package/attach`, { doc, sha256: (await upload(O, `${doc}.pdf`, `S ${doc}`)).sha256 }));
  }
  s.ok(await s.call(O, 'POST', `/projects/${pid}/permit-package/engineer`, { accountId: eng.id }));
  s.ok(await s.call(eng.apiKey, 'POST', `/projects/${pid}/permit-package/seal`, { licenseNumber: 'PE1', sealedDesignSha256: (await upload(eng.apiKey, 'w.pdf', 'S wind')).sha256 }));
  await stage3({ call: s.call, admin: ADMIN, owner: O, engKey: eng.apiKey, engId: eng.id, pid, parcelId: 'p-a', tag: 'spine' });
  s.ok(await s.call(O, 'POST', `/projects/${pid}/permit-package/submitted`, { portalReference: 'P-1' }));
  assert.equal(s.ok(await s.call(O, 'POST', `/projects/${pid}/permit-package/decision`, { result: 'issued', permitNumber: 'BLD-SPINE' })).status, 'issued');

  // Permit issuance locked the reference set on the lot record (module 09 hook).
  const spine0 = s.ok(await s.call(O, 'GET', `/projects/${pid}/spine`));
  assert.ok(spine0.lot.referenceSet?.lockedAt, 'reference set locked at issuance');
  assert.ok(spine0.lot.dayZero, 'Day 0 set at issuance');
  assert.ok(spine0.events.some((e: any) => e.type === 'permit_issued'));

  const tpl = s.ok(await s.call(O, 'POST', '/schedule-templates', { name: 'Spine', tasks: [
    { key: 'foundation', name: 'Foundation', durationDays: 5 }, { key: 'structure', name: 'Framing', durationDays: 10, dependsOn: ['foundation'] }] }));
  s.ok(await s.call(O, 'POST', `/projects/${pid}/schedule`, { templateId: tpl.id, startDate: '2026-12-07' }));

  const photo = (salt: string) => jpegWithExif({ lat: LOT.lat, lon: LOT.lon, gpsUtc: new Date().toISOString(), salt });
  const sendPhoto = (task: string, salt: string) => s.call(O, 'POST', `/projects/${pid}/proofs`, undefined,
    { data: photo(salt), type: 'image/jpeg', headers: { 'x-capture-kind': 'photo', 'x-task-key': task, 'x-file-name': 'p.jpg' } });

  // No locked evidence on the task → the loop refuses to run at all.
  const noEv = await s.call(O, 'POST', `/projects/${pid}/spine/verify-move-pay`, { taskKey: 'structure' });
  assert.equal(noEv.status, 409);
  assert.match(String(noEv.json.error), /no_locked_evidence/);

  const locked = s.ok(await sendPhoto('foundation', 'spine-foundation'));
  assert.equal(locked.status, 'locked', JSON.stringify(locked.reasons));

  // QC: every foundation item checked with the locked photo, approved by a second person.
  const list = s.ok(await s.call(O, 'POST', `/projects/${pid}/qc/checklist`, {}));
  const fItems = list.filter((i: any) => i.taskKey === 'foundation');
  assert.ok(fItems.length > 0, 'the checklist carries foundation items');
  for (const it of fItems) {
    s.ok(await s.call(O, 'POST', `/qc/items/${it.id}/check`, { photoSha256: locked.sha256 }));
    s.ok(await s.call(staff, 'POST', `/qc/items/${it.id}/approve`, {}));
  }

  const v = s.ok(await s.call(O, 'POST', `/projects/${pid}/spine/verify-move-pay`, { taskKey: 'foundation', requestedDrawCents: 2_000_000, claimedBillingPct: 90 }));
  assert.equal(v.verified.pct, 100, 'all foundation items approved from locked evidence');
  assert.deepEqual(v.verified.flags, []);
  assert.equal(v.move.finishedNow, true, 'verified 100% finishes the task and re-times the plan');
  assert.equal(v.drawCap.allowedCents, 2_000_000, 'the draw is allowed up to the verified %');
  assert.equal(v.billingCap.allowedPct, 90);
  const sched = s.ok(await s.call(O, 'GET', `/projects/${pid}/schedule`));
  assert.equal(sched.tasks.find((x: any) => x.key === 'foundation').percent, 100);
  const spine1 = s.ok(await s.call(O, 'GET', `/projects/${pid}/spine`));
  assert.equal(spine1.lot.verified.foundation.pct, 100, 'the verified % lives on the one lot record');
  for (const type of ['evidence_uploaded', 'verified', 'schedule_moved', 'draw_capped', 'billing_capped']) {
    assert.ok(spine1.events.some((e: any) => e.type === type), `event ${type} on the chain`);
  }

  // A lien lands → the same loop now flags it and the pay goes to zero.
  s.ok(await s.call(O, 'POST', `/projects/${pid}/liens`, { claimant: 'Test Lien Co', recordedOn: '2026-12-01', instrumentRef: 'INST-1', amountCents: 1000 }));
  const v2 = s.ok(await s.call(O, 'POST', `/projects/${pid}/spine/verify-move-pay`, { taskKey: 'foundation', requestedDrawCents: 500_000, claimedBillingPct: 50 }));
  assert.ok(v2.verified.flags.includes('lien'), 'the watch flag rides the verified record');
  assert.equal(v2.move.moved, false, 'flags block the move');
  assert.equal(v2.drawCap.allowedCents, 0, 'flags zero the draw');
  assert.equal(v2.billingCap.allowedPct, 0, 'flags zero the billing');
});

// ---------- the seven gates ----------
test('the seven gates fail loudly', async (t) => {
  // Gate 1 — lender channel: off means channel_disabled, on the wire too.
  assert.equal(gateLenderChannel({}), 'channel_disabled');
  assert.equal(gateLenderChannel({ SMARTLEND_CHANNEL_ENABLED: '1' }), 'open');
  const s = await boot();
  t.after(() => s.close());
  const { ownerKey: O } = seedDemo(s.a.db);
  await s.agree(O);
  const lend = await s.call(O, 'POST', '/lend/applications', { projectId: 'x' });
  assert.equal(lend.status, 403);
  assert.equal(lend.json.error, 'channel_disabled');

  // Gate 2 — no platform pricing: sq-ft math needs a USER-supplied number.
  assert.throws(() => requireUserCostPerSqFt(null), (e: any) => e instanceof GateError && e.gate === 'no_platform_pricing');
  assert.throws(() => requireUserCostPerSqFt(undefined), /no_platform_pricing/);
  assert.equal(requireUserCostPerSqFt(30_000), 30_000);

  // Gate 3 — engineers'/manufacturers' sections are not the spine's to write.
  assert.throws(() => assertNotProtectedSection('06'), /protected_section/);
  assert.throws(() => assertNotProtectedSection('14'), /protected_section/);
  assert.equal(assertNotProtectedSection('11'), true);

  // Gate 4 — the public first page is byte-locked.
  assertPublicHomeUnchanged(renderSite(s.a.db, 'public', 'home'));
  assert.throws(() => assertPublicHomeUnchanged(renderSite(s.a.db, 'public', 'home') + '<!-- drift -->'), /public_page_changed/);

  // Gate 5 — Issues Box (38) stays out of the live module set.
  assert.equal(assertIssuesBoxAbsent(LIVE_MODULE_IDS), true);
  assert.throws(() => assertIssuesBoxAbsent(['38']), /issues_box_held/);

  // Gate 6 — Regrid is Miguel's purchase decision: no token, no parcels, no faking.
  assert.equal(regridEnabled({}), false);
  assert.equal(regridEnabled({ REGRID_TOKEN: 'tok' }), true);

  // Gate 7 — deploy guard: a module set missing a live module fails loudly.
  assert.equal(assertModuleSetComplete(LIVE_MODULE_IDS, LIVE_MODULE_IDS), true);
  assert.throws(() => assertModuleSetComplete(['01', '02'], LIVE_MODULE_IDS), /deploy_guard/);
});

// ---------- Miguel's rulings, Dec 1 9:43–9:44 PM ----------
test('ruling 2: the Anchor freezes at loan approval + lot purchase — either order — and permit issuance freezes NO money', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cph-spine-anchor-'));
  const db = openDb(join(dir, 'a.db'));
  // Purchase first, approval second.
  const lot1 = ensureLotForProject(db, 't1', 'proj-1');
  recordLotPurchased(db, lot1, 'deed:DOC-1', 'tester');
  assert.equal(getLot(db, lot1.id)?.anchorFrozenAt ?? null, null, 'one event alone does not freeze');
  recordLoanApproved(db, getLot(db, lot1.id)!, 'app-1', 'tester', 40_000_000);
  const frozen1 = getLot(db, lot1.id)!;
  assert.ok(frozen1.anchorFrozenAt, 'both events present → frozen');
  assert.deepEqual(eventsFor(db, lot1.id).map((e) => e.type), ['lot_purchased', 'loan_approved', 'anchor_frozen']);
  // Ruling 5 (Dec 1, ~11:38 PM): the freeze stamps the approved amount as the
  // anchor's amount of record — the same number on the lot, in the freeze
  // record, and in both events.
  assert.equal(frozen1.anchorAmountCents, 40_000_000, 'the anchor amount of record is the approved loan amount');
  assert.equal(frozen1.anchorFreeze?.approvedLoanCents, 40_000_000);
  const ev1 = eventsFor(db, lot1.id);
  assert.equal((ev1.find((e) => e.type === 'loan_approved') as any).approvedLoanCents, 40_000_000);
  assert.equal((ev1.find((e) => e.type === 'anchor_frozen') as any).approvedLoanCents, 40_000_000);
  // Approval first, purchase second.
  const lot2 = ensureLotForProject(db, 't1', 'proj-2');
  recordLoanApproved(db, lot2, 'app-2', 'tester', 45_000_000);
  assert.equal(getLot(db, lot2.id)?.anchorFrozenAt ?? null, null);
  assert.equal(getLot(db, lot2.id)?.anchorAmountCents ?? null, null, 'no amount of record before the freeze');
  recordLotPurchased(db, getLot(db, lot2.id)!, 'closing:DOC-2', 'tester');
  assert.ok(getLot(db, lot2.id)?.anchorFrozenAt, 'either order freezes');
  assert.equal(getLot(db, lot2.id)?.anchorAmountCents, 45_000_000, 'either order stamps the same approved amount');
  // An approval without the amount is refused at the store too.
  const lotAmt = ensureLotForProject(db, 't1', 'proj-amt');
  assert.throws(() => recordLoanApproved(db, lotAmt, 'app-x', 'tester', 0), /approved amount/);
  assert.throws(() => recordLoanApproved(db, lotAmt, 'app-x', 'tester', Number.NaN), /approved amount/);
  // Permit issuance fires Day 0 + the reference-set lock — and no money event.
  const lot3 = ensureLotForProject(db, 't1', 'proj-3');
  lockReferenceSetForProject(db, 't1', 'proj-3', 'tester');
  const afterPermit = getLot(db, lot3.id)!;
  assert.ok(afterPermit.referenceSet && afterPermit.dayZero, 'issuance locked the set and set Day 0');
  assert.equal(afterPermit.anchorFrozenAt ?? null, null, 'issuance does NOT freeze money');
  assert.ok(!eventsFor(db, lot3.id).some((e) => e.type === 'anchor_frozen'));
  db.close();
});

test('ruling 2 over HTTP: the lot-purchase route completes the freeze pair', async (t) => {
  const s = await boot();
  t.after(() => s.close());
  const { ownerKey: O } = seedDemo(s.a.db);
  await s.agree(O);
  const p = s.ok(await s.call(O, 'POST', '/projects', { budgetCents: 50_000_000, area: 'south-tampa', contact: { name: 'B', email: 'b@x.com', phone: '1' } }));
  const lot = ensureLotForProject(s.a.db, 'coastal-pointe', p.project.id);
  recordLoanApproved(s.a.db, lot, 'app-http', 'tester', 50_000_000);
  const r = s.ok(await s.call(O, 'POST', `/projects/${p.project.id}/spine/lot-purchase`, { sourceDocument: 'deed:DOC-9' }));
  assert.ok(r.lot.anchorFrozenAt, 'approval (recorded) + purchase (this route) → frozen');
  assert.equal(r.lot.anchorAmountCents, 50_000_000, 'the freeze stamps the approved amount as the amount of record');
  assert.equal((await s.call(O, 'POST', `/projects/${p.project.id}/spine/lot-purchase`, {})).status, 400, 'the confirmation names its source document');
});

test('ruling 3: SOV draw check — settled pre-permit never draws again; permit phase pays structural + civil/drainage only', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cph-spine-sov-'));
  const db = openDb(join(dir, 's.db'));
  const lot = ensureLotForProject(db, 't1', 'proj-sov');
  addSettledPrePermit(db, lot, { lineKey: 'architecture', amountCents: 2_500_000, sourceDocument: 'wire:ARCH-2026-11-15' });
  const lines = [
    { lineId: 'l-arch', description: 'Architecture', amountCents: 2_500_000 },
    { lineId: 'l-struct', description: 'Structural engineering', amountCents: 900_000 },
    { lineId: 'l-civil', description: 'Civil / drainage engineering', amountCents: 700_000 },
    { lineId: 'l-mech', description: 'Mechanical engineering', amountCents: 500_000 },
    { lineId: 'l-frame', description: 'Framing lumber', amountCents: 5_000_000 },
  ];
  const v = checkDrawLines(db, getLot(db, lot.id)!, lines);
  const by = Object.fromEntries(v.map((x) => [x.lineId, x]));
  assert.equal(by['l-arch'].allowed, false); assert.equal(by['l-arch'].reason, 'already_settled_pre_permit', 'paid upfront = never drawn again');
  assert.equal(by['l-struct'].allowed, true, 'structural engineering is payable in the permit phase');
  assert.equal(by['l-civil'].allowed, true, 'civil/drainage engineering is payable in the permit phase');
  assert.equal(by['l-mech'].allowed, false); assert.equal(by['l-mech'].reason, 'permit_phase_not_payable');
  assert.equal(by['l-frame'].allowed, true, 'the phase rule restricts design/engineering lines, not the whole draw');
  // After issuance the phase rule lifts — the settled rule never does.
  lockReferenceSetForProject(db, 't1', 'proj-sov', 'tester');
  const v2 = checkDrawLines(db, getLot(db, lot.id)!, lines);
  const by2 = Object.fromEntries(v2.map((x) => [x.lineId, x]));
  assert.equal(by2['l-mech'].allowed, true, 'post-permit, other engineering can draw');
  assert.equal(by2['l-arch'].allowed, false, 'settled pre-permit stays rejected forever');
  db.close();
});

test('ruling 4: stall watch — 15 days flags, 30 escalates, 45 is the problem state', () => {
  assert.equal(stallStateFor(0), 'ok');
  assert.equal(stallStateFor(14), 'ok');
  assert.equal(stallStateFor(15), 'issue');
  assert.equal(stallStateFor(19), 'issue');
  assert.equal(stallStateFor(29), 'issue');
  assert.equal(stallStateFor(30), 'escalated');
  assert.equal(stallStateFor(44), 'escalated');
  assert.equal(stallStateFor(45), 'problem');
  assert.equal(stallStateFor(90), 'problem');
  const dir = mkdtempSync(join(tmpdir(), 'cph-spine-stall-'));
  const db = openDb(join(dir, 'st.db'));
  const lot = ensureLotForProject(db, 't1', 'proj-stall');
  lot.dayZero = '2026-11-10';
  saveLot(db, lot);
  const at = (d: string) => evaluateStall(db, getLot(db, lot.id)!, `${d}T12:00:00.000Z`);
  assert.equal(at('2026-11-24').state, 'ok', '14 days since Day 0, no verified activity yet');
  assert.equal(at('2026-11-25').state, 'issue', '15 days');
  assert.equal(at('2026-11-30').state, 'issue', '20 days — still the first step on the 15/30/45 ladder');
  assert.equal(at('2026-12-10').state, 'escalated', '30 days');
  assert.equal(at('2026-12-25').state, 'problem', '45 days — looks abandoned');
  // A verified event restarts the clock.
  appendEvent(db, { type: 'verified', lotId: lot.id, stage: 'foundation', pct: 40, flags: [] }, 'tester');
  const fresh = evaluateStall(db, getLot(db, lot.id)!);
  assert.equal(fresh.daysSinceVerified, 0);
  assert.equal(fresh.state, 'ok');
  db.close();
});

test('ruling: receipts are PORTAL-ONLY — no SMS, no email receipt channels', () => {
  assert.equal(assertReceiptChannel('portal'), 'portal');
  assert.throws(() => assertReceiptChannel('sms'), /receipts_portal_only/);
  assert.throws(() => assertReceiptChannel('email'), /receipts_portal_only/);
});
