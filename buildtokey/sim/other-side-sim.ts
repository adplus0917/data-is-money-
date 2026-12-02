// BuildToKey — other-side simulator, piece 1 (TEST ENVIRONMENT ONLY).
// Walks the fence crossing for sub assignments end-to-end on a throwaway DB:
//   builder creates a project → assigns the structure stage to a sub ON the
//   spine lot record → the sub's My Jobs shows exactly that slice (nothing
//   before the assignment, nothing of anyone else's) → a receipt attempted
//   over SMS is refused (portal only, ruling 3) → the sub acknowledges and
//   ACCEPTS in the portal → the builder's spine view shows the stage staffed
//   on the SAME lot record → a second trade declines with a reason and the
//   stage returns to the builder's queue (re-assignment succeeds).
// Prints one JSON summary line. Usage: node --no-warnings sim/other-side-sim.ts
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { seedDemo } from '../src/demo.ts';
import { run } from '../src/core/db.ts';
import { createAccount } from '../src/modules/08-accounts.ts';
import { getLot, lockReferenceSet, saveLot } from '../src/spine/store.ts';

const ADMIN = 'sim-admin-key-0123456789';
const V = '2026-11-29';
const stages: Array<{ stage: string; pass: boolean; detail: string }> = [];
const assert = (c: any, m: string) => { if (!c) throw new Error(m); };
async function stage(name: string, fn: () => Promise<string>) {
  try { stages.push({ stage: name, pass: true, detail: await fn() }); }
  catch (e: any) { stages.push({ stage: name, pass: false, detail: String(e?.message ?? e).slice(0, 300) }); }
}

const dir = mkdtempSync(join(tmpdir(), 'btk-otherside-sim-'));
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
const ok = (r: { status: number; json: any }, msg = '') => { assert(r.status < 300, `${msg} HTTP ${r.status} ${JSON.stringify(r.json).slice(0, 200)}`); return r.json; };

try {
  const { ownerKey: O } = seedDemo(a.db);
  const agree = async (k: string) => ok(await call(k, 'POST', '/consents', { consentKey: 'platform_terms', version: V }), 'consent');
  await agree(O);
  run(a.db, 'INSERT INTO tenants (id, name, kind, settings_json, created_at) VALUES (?,?,?,?,?)', 'framing-co', 'Framing Co', 'sub', '{}', '2026-12-01T00:00:00.000Z');
  run(a.db, 'INSERT INTO tenants (id, name, kind, settings_json, created_at) VALUES (?,?,?,?,?)', 'plumb-co', 'Plumbing Co', 'sub', '{}', '2026-12-01T00:00:00.000Z');
  const framer = createAccount(a.db, 'framing-co', 'frank@framing.demo', 'Frank Framer', 'sub'); await agree(framer.apiKey);
  const plumber = createAccount(a.db, 'plumb-co', 'paula@plumb.demo', 'Paula Plumber', 'sub'); await agree(plumber.apiKey);
  const pid = ok(await call(O, 'POST', '/projects', { budgetCents: 100_000_000, area: 'south-tampa', contact: { name: 'Buyer', email: 'b@x.com', phone: '1' } }), 'project').project.id;
  let asgId = '';

  await stage('no_assignment_no_window', async () => {
    const jobs = ok(await call(framer.apiKey, 'GET', '/spine/my-jobs'), 'my-jobs').jobs;
    assert(jobs.length === 0, 'sub saw a lot with no assignment');
    return 'no assignment = no window into any lot';
  });
  await stage('builder_assigns_on_lot_record', async () => {
    const r = ok(await call(O, 'POST', `/projects/${pid}/spine/assignments`, { taskKey: 'structure', vendorTenantId: 'framing-co' }), 'assign');
    asgId = r.assignment.id;
    assert(r.assignment.receiptState === 'sent', 'assignment not in sent state');
    const spine = ok(await call(O, 'GET', `/projects/${pid}/spine`), 'spine');
    assert(spine.lot.assignments?.some((x: any) => x.id === asgId), 'assignment not on the one lot record');
    return 'assignment written on the spine lot record, state=sent';
  });
  await stage('sub_sees_own_slice_only', async () => {
    const jobs = ok(await call(framer.apiKey, 'GET', '/spine/my-jobs'), 'my-jobs').jobs;
    assert(jobs.length === 1 && jobs[0].staffed === false, 'slice wrong or prematurely staffed');
    assert(!('cap' in jobs[0]) && !('ledger' in jobs[0]), 'slice leaked builder money');
    assert(ok(await call(plumber.apiKey, 'GET', '/spine/my-jobs'), 'my-jobs').jobs.length === 0, 'other sub saw the job');
    return 'framer sees his stage only; plumber sees nothing; no cap/ledger in the slice';
  });
  await stage('receipt_portal_only', async () => {
    const sms = await call(framer.apiKey, 'POST', `/spine/assignments/${asgId}/receipt`, { action: 'accept', confirmedBy: 'Frank Framer', channel: 'sms' });
    assert(sms.status !== 200 && JSON.stringify(sms.json).includes('receipts_portal_only'), 'SMS receipt was not refused');
    return 'SMS receipt refused: receipts_portal_only (ruling 3)';
  });
  await stage('sub_accepts_stage_staffed', async () => {
    ok(await call(framer.apiKey, 'POST', `/spine/assignments/${asgId}/receipt`, { action: 'acknowledge', confirmedBy: 'Frank Framer' }), 'ack');
    const acc = ok(await call(framer.apiKey, 'POST', `/spine/assignments/${asgId}/receipt`, { action: 'accept', confirmedBy: 'Frank Framer' }), 'accept');
    assert(acc.assignment.receiptState === 'accepted', 'not accepted');
    const jobs = ok(await call(framer.apiKey, 'GET', '/spine/my-jobs'), 'my-jobs').jobs;
    assert(jobs[0].staffed === true, 'sub view does not show staffed');
    const spine = ok(await call(O, 'GET', `/projects/${pid}/spine`), 'spine');
    assert(spine.events.some((e: any) => e.type === 'assignment_receipt' && e.state === 'accepted'), 'acceptance event missing on the chain');
    return 'acknowledge → accept in portal; stage staffed on the same record both sides read';
  });
  await stage('evidence_no_pin_cannot_count', async () => {
    const ev = ok(await call(framer.apiKey, 'POST', `/spine/assignments/${asgId}/evidence`, { ref: 'sha:sim-nogps', submittedBy: 'Frank Framer', gps: null }), 'evidence').evidence;
    assert(ev.pinStatus === 'no_pin' && ev.outcome === 'no_pin', 'no-GPS upload was not flagged no_pin');
    const ev2 = ok(await call(framer.apiKey, 'POST', `/spine/assignments/${asgId}/evidence`, { ref: 'sha:sim-nopinlot', submittedBy: 'Frank Framer', gps: { lat: 27.9506, lon: -82.4572 } }), 'evidence2').evidence;
    assert(ev2.pinStatus === 'no_pin', 'upload counted before the lot pin was set');
    return 'no GPS = stored but no_pin; no lot pin set = cannot count either (§2.4)';
  });
  await stage('evidence_pin_checked_at_lot', async () => {
    ok(await call(O, 'POST', `/projects/${pid}/spine/lot-pin`, { lat: 27.9506, lon: -82.4572 }), 'lot-pin');
    const far = ok(await call(framer.apiKey, 'POST', `/spine/assignments/${asgId}/evidence`, { ref: 'sha:sim-far', submittedBy: 'Frank Framer', gps: { lat: 28.9506, lon: -82.4572 } }), 'far').evidence;
    assert(far.pinStatus === 'mismatch' && far.outcome === 'mismatch_flagged', 'far upload not flagged mismatch');
    const good = ok(await call(framer.apiKey, 'POST', `/spine/assignments/${asgId}/evidence`, { ref: 'sha:sim-good', submittedBy: 'Frank Framer', kind: '360_capture', gps: { lat: 27.9506, lon: -82.4572 } }), 'good').evidence;
    assert(good.pinStatus === 'pinned' && good.outcome === 'received' && good.distanceM === 0, 'at-pin upload not pinned/received');
    return 'far GPS flagged mismatch; at-pin 360 pinned + received, ready for QC/verification';
  });
  await stage('evidence_moves_no_verified_pct_by_itself', async () => {
    const jobs = ok(await call(framer.apiKey, 'GET', '/spine/my-jobs'), 'my-jobs').jobs;
    const mine = jobs.find((j: any) => j.assignmentId === asgId);
    assert(mine.evidence.length === 4, 'sub window does not show his submissions');
    assert(mine.verifiedPct === null, 'an upload wrote a verified % — only 23 may verify');
    const spine = ok(await call(O, 'GET', `/projects/${pid}/spine`), 'spine');
    assert(spine.lot.evidence.length === 4 && Object.keys(spine.lot.verified).length === 0, 'builder record disagrees or verified % moved');
    assert(spine.events.filter((e: any) => e.type === 'sub_evidence_submitted').length === 4, 'submission events missing on the chain');
    return 'both windows read the same 4 submissions on the one lot record; verified % still unwritten — verification is 23’s act, not the sub’s';
  });
  await stage('bridge_blocked_until_reference_set_locks', async () => {
    const spine = ok(await call(O, 'GET', `/projects/${pid}/spine`), 'spine');
    const blocked = await call(O, 'POST', `/spine/lots/${spine.lot.id}/verify-from-sub-evidence`, { taskKey: 'structure' });
    assert(blocked.status === 409 && JSON.stringify(blocked.json).includes('reference_set_not_locked'), 'bridge verified against an unlocked reference set');
    return 'no verification against an unlocked set — the set locks at permit issuance (09)';
  });
  await stage('bridge_qc_match_moves_verified_pct_homeowner_sees_it', async () => {
    const spine = ok(await call(O, 'GET', `/projects/${pid}/spine`), 'spine');
    const lotId = spine.lot.id;
    lockReferenceSet(a.db, getLot(a.db, lotId)!, { permitPackageRef: `permit-package:${pid}`, plansRef: 'design-model:v1', renderingsRef: 'renderings:on-file', lockedAt: '2026-12-02T00:00:00.000Z' });
    const jobs0 = ok(await call(framer.apiKey, 'GET', '/spine/my-jobs'), 'my-jobs').jobs;
    const good = jobs0.find((j: any) => j.assignmentId === asgId).evidence.find((e: any) => e.ref === 'sha:sim-good');
    ok(await call(O, 'POST', `/spine/evidence/${good.evidenceId}/qc-start`, { reviewedBy: 'Inspector Irene' }), 'qc-start');
    const selfQc = await call(O, 'POST', `/spine/evidence/${good.evidenceId}/qc-review`, { verdict: 'matched', reviewedBy: 'Frank Framer' });
    assert(selfQc.status === 403, 'the submitter matched his own evidence — second-person QC failed');
    ok(await call(O, 'POST', `/spine/evidence/${good.evidenceId}/qc-review`, { verdict: 'matched', reviewedBy: 'Inspector Irene' }), 'qc-review');
    const stillNull = ok(await call(framer.apiKey, 'GET', '/spine/my-jobs'), 'my-jobs').jobs.find((j: any) => j.assignmentId === asgId);
    assert(stillNull.verifiedPct === null, 'QC alone wrote a verified % — only the bridge (23) writes it');
    const v = ok(await call(O, 'POST', `/spine/lots/${lotId}/verify-from-sub-evidence`, { taskKey: 'structure' }), 'bridge');
    assert(v.verified.pct === 100 && v.bridge.matched === 1 && v.bridge.pinned === 1, 'bridge % wrong: matched/pinned must be 1/1');
    const mine = ok(await call(framer.apiKey, 'GET', '/spine/my-jobs'), 'my-jobs').jobs.find((j: any) => j.assignmentId === asgId);
    assert(mine.verifiedPct === 100, 'sub window does not read the moved verified %');
    const ho = ok(await call(O, 'POST', '/accounts', { email: 'sim@home.demo', role: 'homeowner', name: 'Harriet Homeowner' }), 'homeowner');
    await agree(ho.apiKey);
    const lot = getLot(a.db, lotId)!; (lot as any).accountId = ho.id; saveLot(a.db, lot);
    const head = ok(await call(ho.apiKey, 'GET', `/spine/lots/${lotId}/home-headline`), 'headline');
    assert(head.headlinePct === 100 && head.stages[0].pct === 100, 'homeowner headline is not the same verified %');
    return 'pinned evidence → QC (2nd person) → matched vs locked reference set → bridge writes 100%; sub My Jobs and homeowner headline read the same number off the one lot record';
  });
  await stage('waiver_strip_blocks_then_clears', async () => {
    const w = ok(await call(O, 'POST', `/spine/assignments/${asgId}/waivers`, { paymentLabel: 'Payment #1', paymentCents: 1_840_000, period: 'December 2026', drawLabel: 'Draw #2' }), 'waiver-request').waiver;
    assert(w.status === 'requested' && w.kind === 'unconditional', 'waiver request wrong');
    const blocked = ok(await call(framer.apiKey, 'GET', '/spine/my-jobs'), 'my-jobs').jobs.find((j: any) => j.assignmentId === asgId);
    assert(blocked.waivers.length === 1 && blocked.waivers[0].blockedMessage === "Draw #2 can't be released until your waiver for Payment #1 is on file.", 'sub does not see the blocked consequence in plain words');
    const other = await call(plumber.apiKey, 'POST', `/spine/waivers/${w.id}/file`, { ref: 'sha:sim-waiver-1', filedBy: 'Paula Plumber' });
    assert(other.status === 404, 'another vendor filed the waiver');
    ok(await call(framer.apiKey, 'POST', `/spine/waivers/${w.id}/file`, { ref: 'sha:sim-waiver-1', filedBy: 'Frank Framer' }), 'waiver-file');
    const cleared = ok(await call(framer.apiKey, 'GET', '/spine/my-jobs'), 'my-jobs').jobs.find((j: any) => j.assignmentId === asgId);
    assert(cleared.waivers[0].status === 'filed' && cleared.waivers[0].blockedMessage === null, 'filed waiver did not clear the block');
    const spine = ok(await call(O, 'GET', `/projects/${pid}/spine`), 'spine');
    assert(spine.lot.waivers.length === 1 && spine.events.some((e: any) => e.type === 'waiver_filed'), 'waiver not on the one lot record / chain');
    return 'waiver requested for Payment #1 naming Draw #2 → sub sees the block in plain words → files the signed waiver → block clears on the same lot record both sides read';
  });
  await stage('payment_view_against_verified_pct', async () => {
    ok(await call(O, 'POST', `/spine/assignments/${asgId}/contract`, { poNumber: 'PO-SIM-1', scope: 'Framing labor', costCodeName: 'Framing — Labor', amountCents: 2_000_000 }), 'contract');
    const vpo = ok(await call(O, 'POST', `/spine/assignments/${asgId}/vpos`, { label: 'Extra blocking', amountCents: 200_000 }), 'vpo').vpo;
    const pending = ok(await call(framer.apiKey, 'GET', '/spine/my-jobs'), 'my-jobs').jobs.find((j: any) => j.assignmentId === asgId);
    assert(pending.payment.contractTotalCents === 2_000_000, 'a pending VPO counted before the sub accepted it');
    ok(await call(framer.apiKey, 'POST', `/spine/vpos/${vpo.id}/receipt`, { action: 'accept', confirmedBy: 'Frank Framer' }), 'vpo-accept');
    const claim = ok(await call(framer.apiKey, 'POST', `/spine/assignments/${asgId}/billing`, { claimedPct: 100, claimedBy: 'Frank Framer' }), 'billing').claim;
    assert(claim.verdict === 'billable' && claim.billablePct === 100, 'claim at the verified % (100%) was not fully billable');
    ok(await call(O, 'POST', `/spine/assignments/${asgId}/payments`, { amountCents: 1_840_000, sourceDocument: 'sha:sim-pay-1', drawLabel: 'Draw #2' }), 'payment');
    const over = await call(O, 'POST', `/spine/assignments/${asgId}/payments`, { amountCents: 500_000, sourceDocument: 'sha:sim-pay-2' });
    assert(over.status === 409 && JSON.stringify(over.json).includes('above_verified_cap'), 'a payment past the verified-% cap was recorded');
    ok(await call(O, 'POST', `/spine/assignments/${asgId}/draw-slice`, { drawLabel: 'Draw #3', amountCents: 360_000, state: 'lender_review' }), 'draw-slice');
    ok(await call(O, 'POST', `/spine/assignments/${asgId}/waivers`, { paymentLabel: 'Payment #2', paymentCents: 360_000, drawLabel: 'Draw #3' }), 'waiver2');
    const mine = ok(await call(framer.apiKey, 'GET', '/spine/my-jobs'), 'my-jobs').jobs.find((j: any) => j.assignmentId === asgId);
    assert(mine.payment.contractTotalCents === 2_200_000 && mine.payment.verifiedPct === 100 && mine.payment.paidToDateCents === 1_840_000, 'payment view totals wrong');
    assert(mine.payment.inDraw.displayState === 'builder_review' && mine.payment.inDraw.lenderChannel === 'channel_disabled', 'draw slice pretended lender review while Gate 1 is OFF');
    assert(mine.payment.blocked.some((b: any) => b.reason === 'waiver_missing'), 'payment view does not name the waiver block');
    assert(!('cap' in mine.payment) && !('anchor' in mine.payment) && !('drawTotal' in mine.payment), 'payment view leaked job money');
    assert(ok(await call(plumber.apiKey, 'GET', '/spine/my-jobs'), 'my-jobs').jobs.every((j: any) => j.assignmentId !== asgId), 'another sub saw the payment view');
    return 'own PO $20,000 + accepted VPO $2,000 = $22,000 at 100% verified; paid $18,400 with source doc; a payment past the cap refused above_verified_cap; Draw #3 slice shows builder_review (channel OFF, Gate 1 honest); the unfiled Payment #2 waiver names itself in blocked-and-why';
  });
  await stage('homeowner_progress_verified_headline_claimed_second', async () => {
    const spine0 = ok(await call(O, 'GET', `/projects/${pid}/spine`), 'spine');
    const lotId = spine0.lot.id;
    ok(await call(O, 'POST', `/spine/lots/${lotId}/progress-claims`, { taskKey: 'structure', claimedPct: 90, claimedBy: 'Builder Bob' }), 'claim');
    const afterClaim = ok(await call(O, 'GET', `/projects/${pid}/spine`), 'spine');
    assert(afterClaim.lot.verified.structure.pct === 100, 'a builder claim rewrote the verified % — only 23 may verify');
    ok(await call(O, 'POST', `/spine/lots/${lotId}/completion-estimate`, { date: '2027-03-12' }), 'estimate-set');
    const silent = await call(O, 'POST', `/spine/lots/${lotId}/completion-estimate`, { date: '2027-03-19' });
    assert(silent.status === 400, 'an estimate change with no reason was recorded — silent date change');
    ok(await call(O, 'POST', `/spine/lots/${lotId}/completion-estimate`, { date: '2027-03-19', reason: 'Framing verification took 2 extra days' }), 'estimate-change');
    const ho = ok(await call(O, 'POST', '/accounts', { email: 'sim-progress@home.demo', role: 'homeowner', name: 'Harriet Homeowner' }), 'homeowner');
    await agree(ho.apiKey);
    const lot = getLot(a.db, lotId)!; (lot as any).accountId = ho.id; saveLot(a.db, lot);
    const prog = ok(await call(ho.apiKey, 'GET', `/spine/lots/${lotId}/home-progress`), 'home-progress');
    assert(prog.headlinePct === 100 && prog.headlineLabel === 'Verified % complete', 'homeowner headline is not the verified %');
    const st = prog.stages.find((x: any) => x.stage === 'structure');
    assert(st.claimedPct === 90 && st.claimedLabel === 'Builder reports' && st.gapPct === -10, 'claimed % not shown second/labeled with its gap');
    assert(st.reference.locked === true && st.reference.renderingsRef === 'renderings:on-file', 'then (reference) missing from the stage view');
    assert(st.latestEvidence.outcome === 'matched' && st.verdict.startsWith('Built the same way it was designed'), 'now (latest verified evidence) missing or verdict wrong');
    assert(prog.timeline.changes.length === 2 && prog.timeline.changes[1].message.includes('moved from Mar 12, 2027 to Mar 19, 2027'), 'timeline change log not in plain words');
    assert(!('cap' in prog) && !('ledger' in prog), 'progress view leaked money internals');
    return 'builder claims 90 (writes no verified %); homeowner headline stays the verified 100 with the claim labeled second (gap shown); then-vs-now carries the locked reference + matched evidence; the estimate change Mar 12 → Mar 19 lands on the timeline with its reason — a reason-less change was refused';
  });
  await stage('decline_returns_to_builder', async () => {
    const a2 = ok(await call(O, 'POST', `/projects/${pid}/spine/assignments`, { taskKey: 'plumbing', vendorTenantId: 'plumb-co' }), 'assign2').assignment;
    const dec = ok(await call(plumber.apiKey, 'POST', `/spine/assignments/${a2.id}/receipt`, { action: 'decline', confirmedBy: 'Paula Plumber', reason: 'Booked through January' }), 'decline');
    assert(dec.assignment.receiptState === 'declined', 'decline did not land');
    const a3 = ok(await call(O, 'POST', `/projects/${pid}/spine/assignments`, { taskKey: 'plumbing', vendorTenantId: 'plumb-co' }), 'reassign');
    assert(a3.assignment.id !== a2.id, 're-assignment after decline failed');
    return 'decline with reason recorded; builder re-assigned the stage';
  });
} finally {
  a.server.close();
  rmSync(dir, { recursive: true, force: true });
}
const pass = stages.every((s) => s.pass);
console.log(JSON.stringify({ sim: 'other-side-piece6-homeowner-progress', pass, stages }));
process.exit(pass ? 0 : 1);
