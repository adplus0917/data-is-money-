// The other side of the fence — piece 5: THE PAYMENT VIEW AGAINST VERIFIED %
// (other-side-design.md §2.6/§2.7), closing the sub side. The sub sees their
// own PO amount (contract + VPOs they accepted in the portal), their stage's
// verified %, billed %, the billable cap (above verified % = UNBILLABLE),
// paid to date with source documents, their draw slice's state — with Gate 1
// honesty while the lender channel is OFF — and blocked-and-why, named.
// Nobody else's money ever appears in the view.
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
import { addSettledPrePermit, getLot, lotByProject, writeVerified } from '../src/spine/store.ts';
import { now } from '../src/core/http.ts';

const ADMIN = 'test-admin-key-0123456789';
const V = '2026-11-29';

async function boot() {
  const dir = mkdtempSync(join(tmpdir(), 'cph-otherside-pay-'));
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

test('other side, piece 5: payment view against verified % — own PO + accepted VPOs, billable cap, paid-to-date, draw slice with Gate 1 honesty, blocked-and-why', async (t) => {
  const s = await boot(); t.after(() => s.close());
  const { ownerKey: O } = seedDemo(s.a.db);
  await s.agree(O);
  run(s.a.db, 'INSERT INTO tenants (id, name, kind, settings_json, created_at) VALUES (?,?,?,?,?)', 'framing-co', 'Framing Co', 'sub', '{}', '2026-12-01T00:00:00.000Z');
  run(s.a.db, 'INSERT INTO tenants (id, name, kind, settings_json, created_at) VALUES (?,?,?,?,?)', 'plumb-co', 'Plumbing Co', 'sub', '{}', '2026-12-01T00:00:00.000Z');
  const framer = createAccount(s.a.db, 'framing-co', 'frank@framing.demo', 'Frank Framer', 'sub'); await s.agree(framer.apiKey);
  const plumber = createAccount(s.a.db, 'plumb-co', 'paula@plumb.demo', 'Paula Plumber', 'sub'); await s.agree(plumber.apiKey);

  const pid = s.ok(await s.call(O, 'POST', '/projects', { budgetCents: 100_000_000, area: 'south-tampa', contact: { name: 'Buyer', email: 'b@x.com', phone: '1' } })).project.id;
  const asg = s.ok(await s.call(O, 'POST', `/projects/${pid}/spine/assignments`, { taskKey: 'structure', vendorTenantId: 'framing-co' })).assignment;

  // No contract before acceptance.
  assert.equal((await s.call(O, 'POST', `/spine/assignments/${asg.id}/contract`, { poNumber: 'PO-101', scope: 'Framing labor', amountCents: 2_000_000 })).status, 409);
  s.ok(await s.call(framer.apiKey, 'POST', `/spine/assignments/${asg.id}/receipt`, { action: 'accept', confirmedBy: 'Frank Framer' }));

  // Verified % for the stage: 60% — written ONLY by the verify service (23).
  const lot0 = lotByProject(s.a.db, pid)!;
  writeVerified(s.a.db, getLot(s.a.db, lot0.id)!, { stage: 'structure', pct: 60, evidenceRefs: ['sha:proof-1'], flags: [], updatedAt: now() });

  const ct = s.ok(await s.call(O, 'POST', `/spine/assignments/${asg.id}/contract`, { poNumber: 'PO-101', scope: 'Framing labor', costCodeName: 'Framing — Labor', amountCents: 2_000_000 })).contract;
  assert.equal(ct.amountCents, 2_000_000);
  // A second PO silently rewriting the first is refused — changes ride VPOs.
  assert.equal((await s.call(O, 'POST', `/spine/assignments/${asg.id}/contract`, { poNumber: 'PO-102', scope: 'x', amountCents: 1 })).status, 409);

  // A VPO counts only once the SUB accepts it in the portal.
  const vpo = s.ok(await s.call(O, 'POST', `/spine/assignments/${asg.id}/vpos`, { label: 'Extra blocking', amountCents: 200_000 })).vpo;
  let job = s.ok(await s.call(framer.apiKey, 'GET', '/spine/my-jobs')).jobs[0];
  assert.equal(job.payment.contractTotalCents, 2_000_000, 'pending VPO already counted');
  assert.equal((await s.call(plumber.apiKey, 'POST', `/spine/vpos/${vpo.id}/receipt`, { action: 'accept', confirmedBy: 'Paula Plumber' })).status, 404, 'another vendor accepted the VPO');
  assert.equal((await s.call(framer.apiKey, 'POST', `/spine/vpos/${vpo.id}/receipt`, { action: 'accept', confirmedBy: 'Frank Framer', channel: 'sms' })).status, 400, 'SMS VPO receipt was not refused (portal only)');
  s.ok(await s.call(framer.apiKey, 'POST', `/spine/vpos/${vpo.id}/receipt`, { action: 'accept', confirmedBy: 'Frank Framer' }));
  job = s.ok(await s.call(framer.apiKey, 'GET', '/spine/my-jobs')).jobs[0];
  assert.equal(job.payment.contractTotalCents, 2_200_000);
  assert.equal(job.payment.verifiedPct, 60);
  assert.equal(job.payment.billableCapCents, 1_320_000, 'cap must be 60% verified of the contract total');
  assert.ok(!('cap' in job.payment) && !('anchor' in job.payment) && !('drawTotal' in job.payment) && !('loanBalance' in job.payment), 'payment view leaked job money');

  // Billing above the verified % is UNBILLABLE — recorded with its verdict.
  const claim = s.ok(await s.call(framer.apiKey, 'POST', `/spine/assignments/${asg.id}/billing`, { claimedPct: 80, claimedBy: 'Frank Framer' })).claim;
  assert.equal(claim.verdict, 'above_verified_cap');
  assert.equal(claim.billablePct, 60);
  job = s.ok(await s.call(framer.apiKey, 'GET', '/spine/my-jobs')).jobs[0];
  assert.equal(job.payment.billedPct, 80);
  assert.equal(job.payment.unbillablePct, 20);

  // A claim on a line settled pre-permit is rejected forever (ruling 3).
  const lot1 = lotByProject(s.a.db, pid)!;
  addSettledPrePermit(s.a.db, getLot(s.a.db, lot1.id)!, { lineKey: 'architecture', amountCents: 2_000_000, sourceDocument: 'sha:arch-paid' });
  const settledClaim = s.ok(await s.call(framer.apiKey, 'POST', `/spine/assignments/${asg.id}/billing`, { claimedPct: 10, claimedBy: 'Frank Framer', lineKey: 'architecture' })).claim;
  assert.equal(settledClaim.verdict, 'already_settled_pre_permit');
  assert.equal(settledClaim.billablePct, 0);

  // Payments: source document required; the paid total can never pass the cap.
  assert.equal((await s.call(O, 'POST', `/spine/assignments/${asg.id}/payments`, { amountCents: 100_000 })).status, 400, 'payment without source document');
  s.ok(await s.call(O, 'POST', `/spine/assignments/${asg.id}/billing`, { claimedPct: 60, claimedBy: 'Builder Bob' }));
  const pay = s.ok(await s.call(O, 'POST', `/spine/assignments/${asg.id}/payments`, { amountCents: 1_000_000, sourceDocument: 'sha:pay-1', drawLabel: 'Draw #2' })).payment;
  assert.equal(pay.amountCents, 1_000_000);
  const over = await s.call(O, 'POST', `/spine/assignments/${asg.id}/payments`, { amountCents: 400_000, sourceDocument: 'sha:pay-2' });
  assert.equal(over.status, 409, 'payment past the billable cap was recorded');
  assert.ok(JSON.stringify(over.json).includes('above_verified_cap'));

  // Draw slice: own amount + state only; Gate 1 honesty — lender_review
  // displays as builder_review while the channel is OFF.
  s.ok(await s.call(O, 'POST', `/spine/assignments/${asg.id}/draw-slice`, { drawLabel: 'Draw #3', amountCents: 320_000, state: 'lender_review' }));
  job = s.ok(await s.call(framer.apiKey, 'GET', '/spine/my-jobs')).jobs[0];
  assert.equal(job.payment.inDraw.amountCents, 320_000);
  assert.equal(job.payment.inDraw.lenderChannel, 'channel_disabled');
  assert.equal(job.payment.inDraw.displayState, 'builder_review', 'window pretended a lender reviewed while the channel is OFF');
  assert.equal(job.payment.paidToDateCents, 1_000_000);

  // Blocked-and-why: an unfiled waiver names itself in the payment view.
  s.ok(await s.call(O, 'POST', `/spine/assignments/${asg.id}/waivers`, { paymentLabel: 'Payment #2', paymentCents: 320_000, drawLabel: 'Draw #3' }));
  job = s.ok(await s.call(framer.apiKey, 'GET', '/spine/my-jobs')).jobs[0];
  assert.ok(job.payment.blocked.some((b: any) => b.reason === 'waiver_missing'), 'waiver block missing from the payment view');

  // The other sub sees none of it; the record holds every event; no verified
  // % was written by any money act and no spine ledger dollar was posted.
  assert.equal(s.ok(await s.call(plumber.apiKey, 'GET', '/spine/my-jobs')).jobs.length, 0);
  const spine = s.ok(await s.call(O, 'GET', `/projects/${pid}/spine`));
  assert.equal(spine.lot.verified.structure.pct, 60, 'a money act moved the verified %');
  assert.equal(spine.ledger.length, 0, 'the payment view posted a spine ledger dollar — it is a projection, not a second ledger');
  for (const ty of ['sub_contract_set', 'sub_vpo_issued', 'sub_vpo_receipt', 'sub_billing_claimed', 'sub_payment_recorded', 'sub_draw_slice_set']) {
    assert.ok(spine.events.some((e: any) => e.type === ty), `event ${ty} missing on the chain`);
  }
});
