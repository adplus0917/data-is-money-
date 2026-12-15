// The other side of the fence — piece 9: AFTER CLOSING — THE PIVOT TO OWN
// (other-side-design.md §3.7/§3.8). The builder records the closing on the
// ONE spine lot record → the homeowner window pivots build → own; the
// service calendar projects the preloaded maintenance program's cadence
// (module 41's 9-system shape, mirrored onto the record at closing, source
// named) with due dates from the closing date; the warranty projection
// draws the Standard 1-2-10 windows against the closing date plus the two
// walks (move-in punch at closing, final walk at closing +12 months −30
// days). Claims run on the lot record: coverage check FIRST (a decision
// before it is rejected), builder decision, dispatch recording trade +
// price with the 1/3–2/3 split ON the record but NEVER in the homeowner
// projection, and only the bound homeowner's verification closes a claim.
// The Home Record lifetime view is a read projection of the accumulated
// history in owner language.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { seedDemo } from '../src/demo.ts';
import { run } from '../src/core/db.ts';
import { createAccount } from '../src/modules/08-accounts.ts';
import { getLot, saveLot } from '../src/spine/store.ts';

const ADMIN = 'test-admin-key-0123456789';
const V = '2026-11-29';

async function boot() {
  const dir = mkdtempSync(join(tmpdir(), 'cph-otherside-closing-'));
  const a = createApp({ dbPath: join(dir, 'cph.db'), blobDir: join(dir, 'blobs'), adminKey: ADMIN });
  await new Promise<void>((r) => a.server.listen(0, r));
  const base = `http://127.0.0.1:${(a.server.address() as AddressInfo).port}/api/v1`;
  const call = async (key: string | null, method: string, path: string, body?: unknown) => {
    const headers: Record<string, string> = {};
    if (key) headers.authorization = `Bearer ${key}`;
    let payload: any;
    if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    const res = await fetch(base + path, { method, headers, body: payload });
    const text = await res.text();
    let json: any = text; try { json = JSON.parse(text); } catch { /* raw */ }
    return { status: res.status, json };
  };
  const ok = (r: { status: number; json: any }, msg = '') => { assert.ok(r.status < 300, `${msg} ${r.status} ${JSON.stringify(r.json)}`); return r.json; };
  const agree = async (key: string) => ok(await call(key, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));
  return { a, call, ok, agree, close: () => a.server.close() };
}

test('other side, piece 9: closing pivots the homeowner window to own — service calendar, 1-2-10 windows, walks, claims with the split hidden, home record view', async (t) => {
  const s = await boot(); t.after(() => s.close());
  const { ownerKey: O } = seedDemo(s.a.db);
  await s.agree(O);
  run(s.a.db, 'INSERT INTO tenants (id, name, kind, settings_json, created_at) VALUES (?,?,?,?,?)', 'hvac-co', 'HVAC Co', 'sub', '{}', '2026-12-01T00:00:00.000Z');
  const hvac = createAccount(s.a.db, 'hvac-co', 'hank@hvac.demo', 'Hank HVAC', 'sub'); await s.agree(hvac.apiKey);
  const ho = s.ok(await s.call(O, 'POST', '/accounts', { email: 'own@home.demo', role: 'homeowner', name: 'Harriet Homeowner' }));
  await s.agree(ho.apiKey);
  const stranger = s.ok(await s.call(O, 'POST', '/accounts', { email: 'own-stranger@home.demo', role: 'homeowner', name: 'Sam Stranger' }));
  await s.agree(stranger.apiKey);

  const pid = s.ok(await s.call(O, 'POST', '/projects', { budgetCents: 100_000_000, area: 'south-tampa', contact: { name: 'Buyer', email: 'b@x.com', phone: '1' } })).project.id;
  const lotId = s.ok(await s.call(O, 'GET', `/projects/${pid}/spine`)).lot.id;
  const lot0 = getLot(s.a.db, lotId)!; (lot0 as any).accountId = ho.id; saveLot(s.a.db, lot0);

  // --- Before closing: the window is in build mode, claims cannot open ---
  const before = s.ok(await s.call(ho.apiKey, 'GET', `/spine/lots/${lotId}/home-own`));
  assert.equal(before.mode, 'build', 'the window did not start in build mode');
  assert.equal(before.closing, null);
  assert.equal(before.warranty, null);
  const earlyClaim = await s.call(ho.apiKey, 'POST', `/spine/lots/${lotId}/claims`, { category: 'hvac', description: 'Too soon', filedBy: 'Harriet Homeowner' });
  assert.equal(earlyClaim.status, 409, 'a claim opened before closing');
  assert.match(JSON.stringify(earlyClaim.json), /not_closed/);

  // --- The closing lands on the lot record (builder-side write) ---
  const closing = s.ok(await s.call(O, 'POST', `/spine/lots/${lotId}/closing`, { closingDate: '2026-06-15', recordedBy: 'Builder Bob' })).closing;
  assert.equal(closing.closingDate, '2026-06-15');
  assert.match(closing.serviceProgramSource, /SERVICE_TEMPLATES/, 'the cadence source is not named on the record');
  assert.equal(closing.serviceCadence.length, 15, 'the mirrored cadence is not the 9-system program shape');
  assert.equal((await s.call(O, 'POST', `/spine/lots/${lotId}/closing`, { closingDate: '2026-06-16', recordedBy: 'Builder Bob' })).status, 409, 'a second closing restated the date');

  // --- The pivot is visible in the homeowner projection ---
  const own = s.ok(await s.call(ho.apiKey, 'GET', `/spine/lots/${lotId}/home-own`));
  assert.equal(own.mode, 'own', 'the window did not pivot to own at closing');
  assert.equal(own.closing.closingDate, '2026-06-15');
  const pool = own.serviceCalendar.find((x: any) => x.task === 'Pool equipment check');
  assert.equal(pool.date, '2026-07-15', 'monthly pool cadence not computed from the closing date');
  const filter = own.serviceCalendar.find((x: any) => x.task === 'Replace air filter');
  assert.equal(filter.date, '2026-09-15', 'quarterly HVAC filter cadence not computed from the closing date');
  assert.match(filter.source, /SERVICE_TEMPLATES/);
  const cov = Object.fromEntries(own.warranty.coverages.map((x: any) => [x.group, x]));
  assert.equal(cov.workmanship.expiresOn, '2027-06-15', '1-year workmanship window wrong');
  assert.equal(cov.systems.expiresOn, '2028-06-15', '2-year systems window wrong');
  assert.equal(cov.structural.expiresOn, '2036-06-15', '10-year structural window wrong');
  const walks = Object.fromEntries(own.warranty.walks.map((x: any) => [x.kind, x]));
  assert.equal(walks.move_in_punch.dueOn, '2026-06-15', 'move-in punch walk is not at closing');
  assert.equal(walks.final_warranty.dueOn, '2027-05-16', 'final walk is not closing +12 months −30 days');
  assert.equal((await s.call(stranger.apiKey, 'GET', `/spine/lots/${lotId}/home-own`)).status, 404, 'a stranger homeowner read the own window');
  assert.ok((await s.call(hvac.apiKey, 'GET', `/spine/lots/${lotId}/home-own`)).status >= 400, 'a sub read the homeowner own window');

  // --- Claim 1: the full chain, coverage check FIRST ---
  const claim = s.ok(await s.call(ho.apiKey, 'POST', `/spine/lots/${lotId}/claims`, { category: 'hvac', description: 'AC not cooling the upstairs', filedBy: 'Harriet Homeowner' })).claim;
  assert.equal(claim.state, 'filed');
  assert.equal((await s.call(stranger.apiKey, 'POST', `/spine/lots/${lotId}/claims`, { category: 'hvac', description: 'Not my house', filedBy: 'Sam Stranger' })).status, 404, 'a stranger homeowner filed a claim');
  assert.ok((await s.call(hvac.apiKey, 'POST', `/spine/lots/${lotId}/claims`, { category: 'hvac', description: 'Sub filing', filedBy: 'Hank HVAC' })).status >= 400, 'a sub filed a claim — subs get no claim window');
  const earlyDecision = await s.call(O, 'POST', `/spine/claims/${claim.claimId}/decision`, { decision: 'approved', decidedBy: 'Builder Bob' });
  assert.equal(earlyDecision.status, 409, 'a decision was recorded before the coverage check');
  assert.match(JSON.stringify(earlyDecision.json), /coverage_check_required/, 'the refusal does not name the coverage-check-first rule');
  const checked = s.ok(await s.call(O, 'POST', `/spine/claims/${claim.claimId}/coverage-check`, { checkedBy: 'Builder Bob', asOf: '2026-08-01' })).claim;
  assert.equal(checked.coverage.covered, true);
  assert.equal(checked.coverage.group, 'systems');
  assert.equal(checked.coverage.windowEndsOn, '2028-06-15');
  s.ok(await s.call(O, 'POST', `/spine/claims/${claim.claimId}/decision`, { decision: 'approved', decidedBy: 'Builder Bob' }));
  // No close before homeowner verification: verify attempt pre-dispatch = 409.
  assert.equal((await s.call(ho.apiKey, 'POST', `/spine/claims/${claim.claimId}/verify`, { verifiedBy: 'Harriet Homeowner' })).status, 409, 'a claim verified/closed before dispatch');
  const dispatched = s.ok(await s.call(O, 'POST', `/spine/claims/${claim.claimId}/dispatch`, { vendorTenantId: 'hvac-co', priceCents: 90_000, dispatchedBy: 'Builder Bob' })).claim;
  assert.equal(dispatched.state, 'dispatched');
  // The split IS on the record (builder side): 1/3 platform / 2/3 vendor of $900.
  assert.equal(dispatched.dispatch.royaltyBps, 3333);
  assert.equal(dispatched.dispatch.platformShareCents, 29_997, 'platform third wrong on the record');
  assert.equal(dispatched.dispatch.vendorShareCents, 60_003, 'vendor two-thirds wrong on the record');
  // …and NEVER in the homeowner projection: full price + vendor identity only.
  const ownAfter = s.ok(await s.call(ho.apiKey, 'GET', `/spine/lots/${lotId}/home-own`));
  const hc = ownAfter.claims.find((x: any) => x.claimId === claim.claimId);
  assert.equal(hc.dispatch.priceCents, 90_000, 'the homeowner does not see the full price they pay');
  assert.equal(hc.dispatch.vendorName, 'HVAC Co');
  const hcJson = JSON.stringify(ownAfter.claims);
  assert.ok(!hcJson.includes('platformShare') && !hcJson.includes('vendorShare') && !hcJson.includes('royaltyBps') && !hcJson.includes('29997') && !hcJson.includes('60003'), 'the split leaked into the homeowner projection');
  // Only the bound homeowner verifies: builder and stranger get 404; SMS is refused portal-only.
  assert.equal((await s.call(O, 'POST', `/spine/claims/${claim.claimId}/verify`, { verifiedBy: 'Builder Bob' })).status, 404, 'the builder closed the claim — only the homeowner verifies');
  assert.equal((await s.call(stranger.apiKey, 'POST', `/spine/claims/${claim.claimId}/verify`, { verifiedBy: 'Sam Stranger' })).status, 404, 'a stranger homeowner verified the claim');
  const sms = await s.call(ho.apiKey, 'POST', `/spine/claims/${claim.claimId}/verify`, { verifiedBy: 'Harriet Homeowner', channel: 'sms' });
  assert.equal(sms.status, 400, 'an SMS verification was accepted');
  assert.match(JSON.stringify(sms.json), /receipts_portal_only/);
  const verified = s.ok(await s.call(ho.apiKey, 'POST', `/spine/claims/${claim.claimId}/verify`, { verifiedBy: 'Harriet Homeowner', note: 'Upstairs is cold again' })).claim;
  assert.equal(verified.state, 'closed', 'homeowner verification did not close the claim');
  assert.ok(verified.closedAt);

  // --- Claim 2: outside its coverage window → checked not-covered, denied ---
  const claim2 = s.ok(await s.call(ho.apiKey, 'POST', `/spine/lots/${lotId}/claims`, { category: 'paint', description: 'Exterior paint peeling', filedBy: 'Harriet Homeowner' })).claim;
  const checked2 = s.ok(await s.call(O, 'POST', `/spine/claims/${claim2.claimId}/coverage-check`, { checkedBy: 'Builder Bob', asOf: '2028-01-05' })).claim;
  assert.equal(checked2.coverage.group, 'workmanship');
  assert.equal(checked2.coverage.covered, false, 'a claim filed after the 1-year window shows covered');
  assert.match(checked2.coverage.reason, /outside the .* coverage window/);
  const denied = s.ok(await s.call(O, 'POST', `/spine/claims/${claim2.claimId}/decision`, { decision: 'denied', note: 'Outside the workmanship window', decidedBy: 'Builder Bob' })).claim;
  assert.equal(denied.state, 'denied');
  assert.equal((await s.call(O, 'POST', `/spine/claims/${claim2.claimId}/dispatch`, { vendorTenantId: 'hvac-co', priceCents: 10_000, dispatchedBy: 'Builder Bob' })).status, 409, 'a denied claim was dispatched');

  // --- The Home Record lifetime view (§3.8): owner language, chronological ---
  const record = s.ok(await s.call(ho.apiKey, 'GET', `/spine/lots/${lotId}/home-record-view`));
  assert.equal(record.mode, 'own');
  assert.equal(record.storage.tierLabel, '5 GB free');
  const titles = record.entries.map((e: any) => e.title);
  assert.ok(titles.some((x: string) => x.includes('You closed on your home')), 'the closing is missing from the lifetime view');
  assert.ok(titles.some((x: string) => x.includes('You filed a warranty claim (hvac)')), 'the claim is missing from the lifetime view');
  assert.ok(titles.some((x: string) => x === 'Your claim was closed.'), 'the claim closing is missing from the lifetime view');
  assert.equal(record.claims.length, 2);
  assert.ok(!JSON.stringify(record.claims).includes('platformShare'), 'the split leaked into the home record view');
  assert.equal((await s.call(stranger.apiKey, 'GET', `/spine/lots/${lotId}/home-record-view`)).status, 404, 'a stranger homeowner read the lifetime view');

  // No closing/claim action wrote a verified % — only 23 may verify.
  const spine = s.ok(await s.call(O, 'GET', `/projects/${pid}/spine`));
  assert.equal(spine.events.filter((e: any) => e.type === 'verified').length, 0, 'a closing/claim action wrote a verified %');
  assert.equal(spine.events.filter((e: any) => e.type === 'closing_recorded').length, 1);
  assert.equal(spine.events.filter((e: any) => e.type === 'claim_filed').length, 2);
  assert.equal(spine.events.filter((e: any) => e.type === 'claim_coverage_checked').length, 2);
  assert.equal(spine.events.filter((e: any) => e.type === 'claim_closed').length, 1);
  const lotFinal = getLot(s.a.db, lotId)!;
  assert.equal(lotFinal.claims?.length, 2, 'claims are not on the one lot record');
  assert.equal(lotFinal.closing?.closingDate, '2026-06-15');
});
