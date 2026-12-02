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
import { appendEvent, createLot, eventsFor, getLot, ledgerFor, lockReferenceSet, postLedger } from '../src/spine/store.ts';
import {
  GateError, LIVE_MODULE_IDS, assertIssuesBoxAbsent, assertModuleSetComplete, assertNotProtectedSection,
  assertPublicHomeUnchanged, gateLenderChannel, regridEnabled, requireUserCostPerSqFt,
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
