// The other side of the fence — piece 8: HOMEOWNER DRAW TRANSPARENCY
// (other-side-design.md §3.6). The homeowner bound to the lot reads EVERY
// draw on their lot: full state chain, line-by-line SOV detail with the
// settled-pre-permit rejections visible with their reasons, claimed vs
// verified % per line stage, the money picture (loan drawn vs loan amount,
// owner cash in, remaining to complete), the frozen Anchor and every
// budget generation's drift from it, and the final-5% holdback whose only
// release condition is the CO in hand. Gate 1 honesty: while the lender
// channel is OFF, a lender_review state displays as builder_review and the
// window says no lender reviewed anything.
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
import { getLot, recordLoanApproved, saveLot } from '../src/spine/store.ts';

const ADMIN = 'test-admin-key-0123456789';
const V = '2026-11-29';

async function boot() {
  const dir = mkdtempSync(join(tmpdir(), 'cph-otherside-draws-'));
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

test('other side, piece 8: homeowner draw transparency — full draws, SOV rejections visible, Gate 1 honesty, Anchor/generations, final 5% needs the CO', async (t) => {
  const s = await boot(); t.after(() => s.close());
  const { ownerKey: O } = seedDemo(s.a.db);
  await s.agree(O);
  run(s.a.db, 'INSERT INTO tenants (id, name, kind, settings_json, created_at) VALUES (?,?,?,?,?)', 'frame-co', 'Framing Co', 'sub', '{}', '2026-12-01T00:00:00.000Z');
  const framer = createAccount(s.a.db, 'frame-co', 'frank@framing.demo', 'Frank Framer', 'sub'); await s.agree(framer.apiKey);
  const ho = s.ok(await s.call(O, 'POST', '/accounts', { email: 'draw@home.demo', role: 'homeowner', name: 'Harriet Homeowner' }));
  await s.agree(ho.apiKey);
  const stranger = s.ok(await s.call(O, 'POST', '/accounts', { email: 'draw-stranger@home.demo', role: 'homeowner', name: 'Sam Stranger' }));
  await s.agree(stranger.apiKey);

  const pid = s.ok(await s.call(O, 'POST', '/projects', { budgetCents: 100_000_000, area: 'south-tampa', contact: { name: 'Buyer', email: 'b@x.com', phone: '1' } })).project.id;
  const lotId = s.ok(await s.call(O, 'GET', `/projects/${pid}/spine`)).lot.id;
  const lot0 = getLot(s.a.db, lotId)!; (lot0 as any).accountId = ho.id; saveLot(s.a.db, lot0);

  // Anchor freeze (ruling 2): loan approved (approved amount recorded at
  // decision) + lot purchase confirmed → the Anchor freezes at $850,000.
  recordLoanApproved(s.a.db, getLot(s.a.db, lotId)!, 'loan-app-1', 'builder-owner', 85_000_000);
  s.ok(await s.call(O, 'POST', `/projects/${pid}/spine/lot-purchase`, { sourceDocument: 'closing-disclosure:v1' }));
  const frozen = getLot(s.a.db, lotId)!;
  assert.ok(frozen.anchorFrozenAt, 'anchor did not freeze at loan approval + lot purchase');
  assert.equal(frozen.anchorAmountCents, 85_000_000);

  // Budget generations on the one ledger (every dollar names its source).
  s.ok(await s.call(O, 'POST', `/spine/lots/${lotId}/ledger`, { costCode: { major: '01', minor: 'total' }, generation: 'lot_anchor', bucket: 'base', amountCents: 85_000_000, sourceDocument: 'anchor-budget:v1' }));
  s.ok(await s.call(O, 'POST', `/spine/lots/${lotId}/ledger`, { costCode: { major: '09', minor: 'finishes' }, generation: 'selling', bucket: 'base', amountCents: 88_000_000, sourceDocument: 'selling-budget:v1' }));
  s.ok(await s.call(O, 'POST', `/spine/lots/${lotId}/ledger`, { costCode: { major: '01', minor: 'etc' }, generation: 'etc', bucket: 'base', amountCents: 30_000_000, sourceDocument: 'etc-report:v1' }));

  // The $20K architecture line was settled upfront before the permit.
  s.ok(await s.call(O, 'POST', `/spine/lots/${lotId}/settled-pre-permit`, { lineKey: 'architecture', amountCents: 2_000_000, sourceDocument: 'wire:arch-upfront' }));

  // Verified % + a builder claim on the framing stage (§3.3 pair, per line).
  const lot1 = getLot(s.a.db, lotId)!;
  (lot1 as any).verified = { ...(lot1.verified ?? {}), framing: { stage: 'framing', pct: 50, evidenceRefs: ['sha:frame-50'], flags: [], updatedAt: '2026-12-02T00:00:00.000Z' } };
  saveLot(s.a.db, lot1);
  s.ok(await s.call(O, 'POST', `/spine/lots/${lotId}/progress-claims`, { taskKey: 'framing', claimedPct: 70, claimedBy: 'Builder Bob' }));

  // --- The draw: one allowed line, one settled-pre-permit line ---
  const draw = s.ok(await s.call(O, 'POST', `/spine/lots/${lotId}/homeowner-draws`, {
    label: 'Draw #5',
    lines: [
      { lineId: 'L1', lineKey: 'framing-labor', description: 'Framing — Labor', taskKey: 'framing', amountCents: 1_840_000 },
      { lineId: 'L2', lineKey: 'architecture', description: 'Architecture', taskKey: null, amountCents: 2_000_000 },
    ],
  })).draw;
  assert.equal(draw.state, 'submitted');
  assert.equal(draw.verdicts[0].allowed, true);
  assert.equal(draw.verdicts[1].allowed, false);
  assert.equal(draw.verdicts[1].reason, 'already_settled_pre_permit', 'the settled line was not rejected at record time');

  // The homeowner reads the full window; strangers and subs get 404.
  const view = s.ok(await s.call(ho.apiKey, 'GET', `/spine/lots/${lotId}/homeowner-draws`));
  assert.equal(view.lenderChannel, 'off');
  assert.match(view.lenderChannelNote, /lender channel is off/);
  const d5 = view.draws.find((x: any) => x.drawId === draw.id);
  assert.equal(d5.amountCents, 3_840_000);
  assert.equal(d5.allowedCents, 1_840_000, 'the allowed total counts only allowed lines');
  const l2 = d5.lines.find((x: any) => x.lineId === 'L2');
  assert.equal(l2.allowed, false);
  assert.match(l2.reasonWords, /can never be drawn again/, 'the rejection reason is not in plain words on the line');
  const l1 = d5.lines.find((x: any) => x.lineId === 'L1');
  assert.equal(l1.claimedPct, 70); assert.equal(l1.verifiedPct, 50, 'claimed vs verified not shown per line');
  assert.equal((await s.call(stranger.apiKey, 'GET', `/spine/lots/${lotId}/homeowner-draws`)).status, 404, 'a stranger homeowner read the draw window');
  assert.ok((await s.call(framer.apiKey, 'GET', `/spine/lots/${lotId}/homeowner-draws`)).status >= 400, 'a sub read the full draw window (subs see only their slice, §2.7)');
  assert.ok(!('margin' in view) && !JSON.stringify(view).includes('marginPct'), 'the window leaked the builder margin');

  // Money picture + Anchor + generations with drift.
  assert.equal(view.money.loanAmountCents, 85_000_000);
  assert.equal(view.money.loanDrawnCents, 0, 'an unfunded draw counted as drawn');
  assert.equal(view.money.ownerCashInCents, 2_000_000, 'owner cash in (the upfront settled money) is wrong');
  assert.equal(view.money.remainingToCompleteCents, 30_000_000);
  assert.equal(view.anchor.frozen, true); assert.equal(view.anchor.amountCents, 85_000_000);
  assert.equal(view.generations.find((g: any) => g.generation === 'selling').driftFromAnchorCents, 3_000_000, 'selling drift from the Anchor is wrong');

  // --- State chain: forward only; Gate 1 honesty at lender_review ---
  assert.equal((await s.call(O, 'POST', `/spine/homeowner-draws/${draw.id}/state`, { state: 'submitted' })).status, 409, 'a non-forward state move was recorded');
  s.ok(await s.call(O, 'POST', `/spine/homeowner-draws/${draw.id}/state`, { state: 'evidence_check' }));
  s.ok(await s.call(O, 'POST', `/spine/homeowner-draws/${draw.id}/state`, { state: 'inspection' }));
  s.ok(await s.call(O, 'POST', `/spine/homeowner-draws/${draw.id}/state`, { state: 'lender_review' }));
  const atReview = s.ok(await s.call(ho.apiKey, 'GET', `/spine/lots/${lotId}/homeowner-draws`));
  const d5r = atReview.draws.find((x: any) => x.drawId === draw.id);
  assert.equal(d5r.state, 'lender_review');
  assert.equal(d5r.displayState, 'builder_review', 'with Gate 1 OFF the window pretends a lender reviewed the draw');
  assert.match(d5r.displayNote, /no lender has reviewed this draw/);
  s.ok(await s.call(O, 'POST', `/spine/homeowner-draws/${draw.id}/state`, { state: 'approved' }));
  s.ok(await s.call(O, 'POST', `/spine/homeowner-draws/${draw.id}/state`, { state: 'funded' }));
  const funded = s.ok(await s.call(ho.apiKey, 'GET', `/spine/lots/${lotId}/homeowner-draws`));
  assert.equal(funded.money.loanDrawnCents, 1_840_000, 'funded drawn total must count allowed lines only');
  assert.equal(funded.money.loanRemainingCents, 85_000_000 - 1_840_000);

  // --- Defect #22: which cap governs is stated, with this lot's amounts ---
  assert.equal(funded.capExplanation.amountHeldCents, 4_250_000, 'the amount held is not stated');
  assert.equal(funded.capExplanation.preFinalCeilingCents, 85_000_000 - 4_250_000, 'the pre-final ceiling is not loan minus holdback');
  assert.equal(funded.capExplanation.remainingBeforeHoldbackCents, 85_000_000 - 4_250_000 - 1_840_000, 'remaining before the holdback is wrong');
  assert.match(funded.capExplanation.governingNow, /BOTH the verified-% cap/, 'the window does not say which caps govern before the CO');
  assert.match(funded.capExplanation.clearsTheGap, /Certificate of Occupancy/, 'the window does not say what clears the gap');

  // --- Final 5%: a holdback draw cannot fund until the CO is in hand ---
  assert.equal(funded.finalHoldback.holdbackCents, 4_250_000);
  assert.equal(funded.finalHoldback.coInHand, false);
  assert.match(funded.finalHoldback.message, /releases when your Certificate of Occupancy is issued/);
  const hb = s.ok(await s.call(O, 'POST', `/spine/lots/${lotId}/homeowner-draws`, {
    label: 'Draw #9 — final', finalHoldback: true,
    lines: [{ lineId: 'L9', lineKey: 'retainage-release', description: 'Final retainage', taskKey: null, amountCents: 4_250_000 }],
  })).draw;
  for (const st of ['evidence_check', 'inspection', 'lender_review', 'approved']) {
    s.ok(await s.call(O, 'POST', `/spine/homeowner-draws/${hb.id}/state`, { state: st }));
  }
  const blocked = await s.call(O, 'POST', `/spine/homeowner-draws/${hb.id}/state`, { state: 'funded' });
  assert.equal(blocked.status, 409, 'the final 5% funded without the CO');
  assert.match(JSON.stringify(blocked.json), /co_required/, 'the refusal does not name the CO condition');
  s.ok(await s.call(O, 'POST', `/spine/lots/${lotId}/co`, { ref: 'co:city-2026-1187' }));
  assert.equal((await s.call(O, 'POST', `/spine/lots/${lotId}/co`, { ref: 'co:again' })).status, 409, 'a second CO was recorded');
  s.ok(await s.call(O, 'POST', `/spine/homeowner-draws/${hb.id}/state`, { state: 'funded' }));
  const done = s.ok(await s.call(ho.apiKey, 'GET', `/spine/lots/${lotId}/homeowner-draws`));
  assert.equal(done.finalHoldback.coInHand, true);
  assert.match(done.finalHoldback.message, /can release/);
  assert.match(done.capExplanation.governingNow, /verified-% cap alone/, 'after the CO the window still claims both caps govern');

  // No draw action wrote a verified % — only the direct record setup did.
  const spine = s.ok(await s.call(O, 'GET', `/projects/${pid}/spine`));
  assert.equal(spine.events.filter((e: any) => e.type === 'verified').length, 0, 'a draw action wrote a verified % — only 23 may verify');
  assert.equal(spine.events.filter((e: any) => e.type === 'homeowner_draw_recorded').length, 2);
  assert.equal(spine.events.filter((e: any) => e.type === 'homeowner_draw_state_changed').length, 10);
  assert.equal(spine.events.filter((e: any) => e.type === 'co_recorded').length, 1);
});
