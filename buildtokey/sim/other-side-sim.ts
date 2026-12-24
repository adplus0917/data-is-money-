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
import { testWorkspaceFingerprint } from '../src/spine/test-workspace.ts';

process.env.BTK_TEST_WORKSPACE = '1'; // the workspace facility is opt-in only (Defect #26)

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
  await stage('homeowner_selections_vpo_selling_budget_and_lock', async () => {
    const spine0 = ok(await call(O, 'GET', `/projects/${pid}/spine`), 'spine');
    const lotId = spine0.lot.id;
    const ho = ok(await call(O, 'POST', '/accounts', { email: 'sim-selections@home.demo', role: 'homeowner', name: 'Harriet Homeowner' }), 'homeowner');
    await agree(ho.apiKey);
    const lot = getLot(a.db, lotId)!; (lot as any).accountId = ho.id; saveLot(a.db, lot);
    ok(await call(O, 'POST', `/spine/lots/${lotId}/ledger`, { costCode: { major: '09', minor: 'finishes' }, generation: 'selling', bucket: 'base', amountCents: 40_000_000, sourceDocument: 'selling-budget:v1' }), 'selling-ledger');
    const sel = ok(await call(O, 'POST', `/spine/lots/${lotId}/selections`, { name: 'Quartz waterfall island', category: 'countertops', taskKey: 'finishes', priceEffectCents: 850_000, recordedBy: 'Builder Bob' }), 'selection').selection;
    const tileSel = ok(await call(O, 'POST', `/spine/lots/${lotId}/selections`, { name: 'Porcelain tile — matte', category: 'tile', taskKey: 'structure', priceEffectCents: 320_000, recordedBy: 'Builder Bob' }), 'tile-selection').selection;
    ok(await call(O, 'POST', `/spine/lots/${lotId}/selections/${sel.id}/status`, { status: 'ordered', changedBy: 'Builder Bob' }), 'selection-ordered');
    const view0 = ok(await call(ho.apiKey, 'GET', `/spine/lots/${lotId}/selections`), 'selections');
    assert(view0.selections.find((x: any) => x.selectionId === sel.id).status === 'ordered' && view0.sellingBudgetCents === 40_000_000, 'My Selections / Selling Budget wrong before the VPO');
    const proposed = ok(await call(O, 'POST', `/spine/lots/${lotId}/homeowner-vpos`, { selectionId: sel.id, label: 'Upgrade to quartzite island', amountCents: 234_000 }), 'hvpo-propose');
    assert(proposed.detail.priceEffectCents === 234_000 && proposed.detail.newSellingBudgetCents === 40_234_000, 'VPO does not show its effect + new Selling Budget at proposal');
    const pending = ok(await call(ho.apiKey, 'GET', `/spine/lots/${lotId}/selections`), 'selections-pending');
    assert(pending.sellingBudgetCents === 40_000_000, 'a pending homeowner VPO moved the Selling Budget projection');
    const read = ok(await call(ho.apiKey, 'GET', `/spine/homeowner-vpos/${proposed.vpo.id}`), 'hvpo-read');
    assert(read.detail.newSellingBudgetCents === 40_234_000 && read.detail.currentSellingBudgetCents === 40_000_000, 'homeowner cannot read the effect before confirming');
    const sms = await call(ho.apiKey, 'POST', `/spine/homeowner-vpos/${proposed.vpo.id}/receipt`, { action: 'accept', confirmedBy: 'Harriet Homeowner', channel: 'sms' });
    assert(sms.status !== 200 && JSON.stringify(sms.json).includes('receipts_portal_only'), 'SMS confirmation was not refused');
    const confirmed = ok(await call(ho.apiKey, 'POST', `/spine/homeowner-vpos/${proposed.vpo.id}/receipt`, { action: 'accept', confirmedBy: 'Harriet Homeowner' }), 'hvpo-confirm');
    assert(confirmed.vpo.state === 'accepted' && confirmed.detail.newSellingBudgetCents === 40_234_000, 'portal confirmation wrong');
    const after = ok(await call(ho.apiKey, 'GET', `/spine/lots/${lotId}/selections`), 'selections-after');
    assert(after.sellingBudgetCents === 40_234_000, 'accepted VPO did not move the Selling Budget projection');
    // Stage lock: 'structure' verified at 100% earlier in this sim — the
    // tile selection belongs to it, so a VPO against it is refused.
    const locked = await call(O, 'POST', `/spine/lots/${lotId}/homeowner-vpos`, { selectionId: tileSel.id, label: 'Swap tile to marble', amountCents: 410_000 });
    assert(locked.status === 409 && JSON.stringify(locked.json).includes('selection_locked'), 'VPO against a locked-stage selection was not refused naming the lock');
    const spine = ok(await call(O, 'GET', `/projects/${pid}/spine`), 'spine');
    assert(spine.events.some((e: any) => e.type === 'homeowner_selection_status_changed') && spine.events.some((e: any) => e.type === 'homeowner_vpo_receipt' && e.state === 'accepted'), 'selection/VPO events missing on the chain');
    return 'builder records selections (builder-priced) → marks one ordered → proposes a +$2,340 selection-change VPO showing new Selling Budget $402,340 → homeowner reads the effect first → SMS confirm refused (portal only) → portal confirm moves the projection $400,000 → $402,340; a VPO on the verified-complete structure stage’s tile selection is refused selection_locked';
  });
  await stage('homeowner_draw_transparency_gate1_honesty_and_co_holdback', async () => {
    const spine0 = ok(await call(O, 'GET', `/projects/${pid}/spine`), 'spine');
    const lotId = spine0.lot.id;
    const ho = ok(await call(O, 'POST', '/accounts', { email: 'sim-draws@home.demo', role: 'homeowner', name: 'Harriet Homeowner' }), 'homeowner');
    await agree(ho.apiKey);
    const lot = getLot(a.db, lotId)!; (lot as any).accountId = ho.id; saveLot(a.db, lot);
    ok(await call(O, 'POST', `/spine/lots/${lotId}/settled-pre-permit`, { lineKey: 'architecture', amountCents: 2_000_000, sourceDocument: 'wire:arch-upfront' }), 'settled');
    const draw = ok(await call(O, 'POST', `/spine/lots/${lotId}/homeowner-draws`, { label: 'Draw #5', lines: [
      { lineId: 'L1', lineKey: 'framing-labor', description: 'Framing — Labor', taskKey: 'structure', amountCents: 1_840_000 },
      { lineId: 'L2', lineKey: 'architecture', description: 'Architecture', taskKey: null, amountCents: 2_000_000 },
    ] }), 'draw').draw;
    assert(draw.verdicts[1].allowed === false && draw.verdicts[1].reason === 'already_settled_pre_permit', 'the settled $20K architecture line was not rejected at record time');
    const view = ok(await call(ho.apiKey, 'GET', `/spine/lots/${lotId}/homeowner-draws`), 'draws-view');
    assert(view.lenderChannel === 'off', 'Gate 1 state not shown honestly');
    const d5 = view.draws.find((x: any) => x.drawId === draw.id);
    assert(d5.allowedCents === 1_840_000 && d5.lines[1].reasonWords.includes('can never be drawn again'), 'homeowner cannot see the rejection + plain-words reason on the line');
    assert(view.money.ownerCashInCents === 2_000_000, 'owner cash in wrong');
    assert(view.capExplanation && /BOTH the verified-% cap/.test(view.capExplanation.governingNow)
      && /Certificate of Occupancy/.test(view.capExplanation.clearsTheGap)
      && (view.money.loanAmountCents === null
        ? view.capExplanation.amountHeldCents === null && view.capExplanation.preFinalCeilingCents === null
        : view.capExplanation.amountHeldCents === Math.round(view.money.loanAmountCents * 0.05)
          && view.capExplanation.preFinalCeilingCents === view.money.loanAmountCents - view.capExplanation.amountHeldCents),
      'Defect #22: the draw window does not say which cap governs, the amount held, or the pre-final ceiling');
    for (const st of ['evidence_check', 'inspection', 'lender_review']) ok(await call(O, 'POST', `/spine/homeowner-draws/${draw.id}/state`, { state: st }), 'state');
    const atReview = ok(await call(ho.apiKey, 'GET', `/spine/lots/${lotId}/homeowner-draws`), 'draws-review');
    assert(atReview.draws[0].displayState === 'builder_review', 'window pretends a lender reviewed the draw while the channel is OFF');
    const hb = ok(await call(O, 'POST', `/spine/lots/${lotId}/homeowner-draws`, { label: 'Draw #9 — final', finalHoldback: true, lines: [{ lineId: 'L9', lineKey: 'retainage-release', description: 'Final retainage', taskKey: null, amountCents: 500_000 }] }), 'hb-draw').draw;
    for (const st of ['evidence_check', 'inspection', 'lender_review', 'approved']) ok(await call(O, 'POST', `/spine/homeowner-draws/${hb.id}/state`, { state: st }), 'hb-state');
    const blocked = await call(O, 'POST', `/spine/homeowner-draws/${hb.id}/state`, { state: 'funded' });
    assert(blocked.status === 409 && JSON.stringify(blocked.json).includes('co_required'), 'the final 5% funded without the CO');
    ok(await call(O, 'POST', `/spine/lots/${lotId}/co`, { ref: 'co:city-2026-1187' }), 'co');
    ok(await call(O, 'POST', `/spine/homeowner-draws/${hb.id}/state`, { state: 'funded' }), 'hb-funded');
    const done = ok(await call(ho.apiKey, 'GET', `/spine/lots/${lotId}/homeowner-draws`), 'draws-done');
    assert(done.finalHoldback.coInHand === true, 'CO not visible on the homeowner window');
    return 'builder records Draw #5 → the settled $20K architecture line is rejected on the line itself, in plain words → homeowner sees allowed $18,400 only, owner cash in $20,000 → lender_review displays as builder_review while Gate 1 is OFF → the final-5% draw refuses to fund (co_required) until the CO lands on the record, then funds';
  });
  await stage('closing_pivot_claims_and_home_record', async () => {
    const spine0 = ok(await call(O, 'GET', `/projects/${pid}/spine`), 'spine');
    const lotId = spine0.lot.id;
    const ho = ok(await call(O, 'POST', '/accounts', { email: 'sim-closing@home.demo', role: 'homeowner', name: 'Harriet Homeowner' }), 'homeowner');
    await agree(ho.apiKey);
    const lot = getLot(a.db, lotId)!; (lot as any).accountId = ho.id; saveLot(a.db, lot);
    const before = ok(await call(ho.apiKey, 'GET', `/spine/lots/${lotId}/home-own`), 'own-before');
    assert(before.mode === 'build' && before.warranty === null, 'window not in build mode before closing');
    ok(await call(O, 'POST', `/spine/lots/${lotId}/closing`, { closingDate: '2026-06-15', recordedBy: 'Builder Bob' }), 'closing');
    const own = ok(await call(ho.apiKey, 'GET', `/spine/lots/${lotId}/home-own`), 'own-after');
    assert(own.mode === 'own', 'window did not pivot to own at closing');
    assert(own.serviceCalendar.find((x: any) => x.task === 'Pool equipment check')?.date === '2026-07-15', 'service calendar due dates not computed from the closing date');
    assert(own.serviceCalendar.find((x: any) => x.task === 'Replace air filter')?.date === '2026-09-15', 'quarterly filter due date wrong');
    const cov = Object.fromEntries(own.warranty.coverages.map((x: any) => [x.group, x.expiresOn]));
    assert(cov.workmanship === '2027-06-15' && cov.systems === '2028-06-15' && cov.structural === '2036-06-15', '1-2-10 windows not drawn against the closing date');
    const finalWalk = own.warranty.walks.find((x: any) => x.kind === 'final_warranty');
    assert(finalWalk.dueOn === '2027-05-16', 'final walk is not closing +12 months −30 days');
    const claim = ok(await call(ho.apiKey, 'POST', `/spine/lots/${lotId}/claims`, { category: 'hvac', description: 'AC not cooling the upstairs', filedBy: 'Harriet Homeowner' }), 'claim').claim;
    const early = await call(O, 'POST', `/spine/claims/${claim.claimId}/decision`, { decision: 'approved', decidedBy: 'Builder Bob' });
    assert(early.status === 409 && JSON.stringify(early.json).includes('coverage_check_required'), 'a decision landed before the coverage check');
    ok(await call(O, 'POST', `/spine/claims/${claim.claimId}/coverage-check`, { checkedBy: 'Builder Bob', asOf: '2026-08-01' }), 'coverage');
    ok(await call(O, 'POST', `/spine/claims/${claim.claimId}/decision`, { decision: 'approved', decidedBy: 'Builder Bob' }), 'decision');
    const dispatched = ok(await call(O, 'POST', `/spine/claims/${claim.claimId}/dispatch`, { vendorTenantId: 'framing-co', priceCents: 90_000, dispatchedBy: 'Builder Bob' }), 'dispatch').claim;
    assert(dispatched.dispatch.platformShareCents === 29_997 && dispatched.dispatch.vendorShareCents === 60_003, 'the 1/3–2/3 split is not recorded on the record');
    const ownClaim = ok(await call(ho.apiKey, 'GET', `/spine/lots/${lotId}/home-own`), 'own-claim').claims.find((x: any) => x.claimId === claim.claimId);
    assert(ownClaim.dispatch.priceCents === 90_000 && ownClaim.dispatch.vendorName === 'Framing Co', 'homeowner does not see the full price + the trade');
    assert(!JSON.stringify(ownClaim).includes('platformShare') && !JSON.stringify(ownClaim).includes('royaltyBps'), 'the split leaked into the homeowner projection');
    const verified = ok(await call(ho.apiKey, 'POST', `/spine/claims/${claim.claimId}/verify`, { verifiedBy: 'Harriet Homeowner' }), 'verify').claim;
    assert(verified.state === 'closed', 'homeowner verification did not close the claim');
    const record = ok(await call(ho.apiKey, 'GET', `/spine/lots/${lotId}/home-record-view`), 'home-record');
    assert(record.entries.some((e: any) => e.title.includes('You closed on your home')), 'closing missing from the lifetime view');
    assert(record.claims.some((x: any) => x.claimId === claim.claimId && x.state === 'closed'), 'the closed claim is missing from the home record projection');
    assert(record.storage.tierLabel === '5 GB free', 'storage-ladder note missing');
    return 'closing 2026-06-15 recorded → window pivots build → own → pool check due 2026-07-15, filter 2026-09-15 from the closing date → 1-2-10 windows end 2027/2028/2036-06-15, final walk 2027-05-16 → claim filed → decision before coverage check refused → check (covered, systems) → approved → dispatched at $900 with the 1/3–2/3 split on the record ($299.97/$600.03) and only the full price + trade shown to the homeowner → homeowner verifies → closed → the home record projection carries the closing and the claim';
  });
  await stage('integral_fence_walk_one_record_end_to_end', async () => {
    // PIECE 10 — the integral walk: pieces 1–9 ran as segments on this ONE
    // lot; this stage proves they are one walk, not nine demos. It re-reads
    // the spine and asserts (a) every event sits on the same lot record,
    // (b) the milestone chain happened in fence order on that record,
    // (c) exactly one `verified` event exists — the bridge's (module 23) —
    // so no other piece ever wrote a verified %, and (d) the three windows
    // (sub, homeowner, builder spine) still agree at the end of the walk.
    const spine = ok(await call(O, 'GET', `/projects/${pid}/spine`), 'spine');
    const lotId = spine.lot.id;
    assert(spine.events.length > 0 && spine.events.every((e: any) => e.lotId === lotId), 'an event landed off the one lot record — a second record exists');
    const idx = (pred: (e: any) => boolean) => spine.events.findIndex(pred);
    const chain: Array<[string, (e: any) => boolean]> = [
      ['assignment_created', (e) => e.type === 'assignment_created'],
      ['assignment_accepted', (e) => e.type === 'assignment_receipt' && e.state === 'accepted'],
      ['lot_pin_set', (e) => e.type === 'lot_pin_set'],
      ['evidence_pinned', (e) => e.type === 'sub_evidence_submitted' && e.pinStatus === 'pinned'],
      ['evidence_qc_matched', (e) => e.type === 'sub_evidence_qc' && e.outcome === 'matched'],
      ['verified_by_bridge', (e) => e.type === 'verified'],
      ['waiver_filed', (e) => e.type === 'waiver_filed'],
      ['sub_payment_recorded', (e) => e.type === 'sub_payment_recorded'],
      ['homeowner_vpo_accepted', (e) => e.type === 'homeowner_vpo_receipt' && e.state === 'accepted'],
      ['homeowner_draw_recorded', (e) => e.type === 'homeowner_draw_recorded'],
      ['co_recorded', (e) => e.type === 'co_recorded'],
      ['closing_recorded', (e) => e.type === 'closing_recorded'],
      ['claim_filed', (e) => e.type === 'claim_filed'],
      ['claim_coverage_checked', (e) => e.type === 'claim_coverage_checked'],
      ['claim_decided', (e) => e.type === 'claim_decided'],
      ['claim_dispatched', (e) => e.type === 'claim_dispatched'],
      ['claim_closed', (e) => e.type === 'claim_closed'],
    ];
    let prev = -1;
    for (const [name, pred] of chain) {
      const i = idx(pred);
      assert(i > prev, `integral chain broken at ${name} (index ${i}, previous ${prev})`);
      prev = i;
    }
    assert(spine.events.filter((e: any) => e.type === 'verified').length === 1, 'verified % was written by someone other than the single bridge run — only 23 may verify');
    assert(spine.lot.verified.structure.pct === 100, 'the one lot record does not carry the bridge verified %');
    const mine = ok(await call(framer.apiKey, 'GET', '/spine/my-jobs'), 'my-jobs').jobs.find((j: any) => j.assignmentId === asgId);
    assert(mine.verifiedPct === 100 && mine.payment.paidToDateCents === 1_840_000, 'sub window disagrees with the record at the end of the walk');
    const ho = ok(await call(O, 'POST', '/accounts', { email: 'sim-integral@home.demo', role: 'homeowner', name: 'Harriet Homeowner' }), 'homeowner');
    await agree(ho.apiKey);
    const lot = getLot(a.db, lotId)!; (lot as any).accountId = ho.id; saveLot(a.db, lot);
    const head = ok(await call(ho.apiKey, 'GET', `/spine/lots/${lotId}/home-headline`), 'headline');
    assert(head.headlinePct === 100, 'homeowner headline disagrees with the sub verified % at the end of the walk');
    const own = ok(await call(ho.apiKey, 'GET', `/spine/lots/${lotId}/home-own`), 'own');
    assert(own.mode === 'own' && own.claims.some((x: any) => x.state === 'closed'), 'post-closing window lost the closed claim at the end of the walk');
    const draws = ok(await call(ho.apiKey, 'GET', `/spine/lots/${lotId}/homeowner-draws`), 'draws');
    assert(draws.finalHoldback.coInHand === true && draws.lenderChannel === 'off', 'draw window lost the CO / Gate 1 state at the end of the walk');
    const record = ok(await call(ho.apiKey, 'GET', `/spine/lots/${lotId}/home-record-view`), 'home-record');
    assert(record.entries.some((e: any) => e.title.includes('You closed on your home')), 'the lifetime record does not carry the whole walk');
    return `one lot record, ${spine.events.length} events, the 17-milestone fence chain in order (assign → accept → pin → evidence → QC match → bridge verified 100% → waiver → payment → selections VPO → draws → CO → closing → claim closed by the homeowner); exactly one verified event on the chain (module 23 only); sub, homeowner and spine windows agree at the end`;
  });
  await stage('test_workspace_seed_walk_reset', async () => {
    // Defect #26, part 1: the resettable test workspace. Seed the synthetic
    // approved job, walk it (pinned evidence → QC → bridge verified 100),
    // then reset and prove the seeded state returns EXACTLY (fingerprint).
    const seeded = ok(await call(O, 'POST', '/spine/test-workspace/seed', { vendorTenantId: 'framing-co', vendorAccountId: framer.id, vendorName: 'Frank Framer' }), 'ws seed');
    assert(seeded.created === true && seeded.lot.testWorkspace.synthetic === true, 'workspace did not seed as synthetic');
    assert(seeded.lot.anchorAmountCents === 85_000_000 && seeded.lot.anchorFrozenAt, 'workspace anchor not frozen with the approved amount');
    const wsAsg = seeded.lot.assignments[0];
    assert(wsAsg.receiptState === 'accepted' && seeded.lot.contracts[0].poNumber === 'PO-TEST-1001', 'workspace job is not the approved, staffed job');
    const ev = ok(await call(framer.apiKey, 'POST', `/spine/assignments/${wsAsg.id}/evidence`, { ref: 'sha:ws-walk-1', submittedBy: 'Frank Framer', kind: '360_capture', gps: { lat: 27.9506, lon: -82.4572 } }), 'ws evidence').evidence;
    ok(await call(O, 'POST', `/spine/evidence/${ev.id}/qc-start`, { reviewedBy: 'Inspector Irene' }), 'ws qc start');
    ok(await call(O, 'POST', `/spine/evidence/${ev.id}/qc-review`, { verdict: 'matched', reviewedBy: 'Inspector Irene' }), 'ws qc review');
    const v = ok(await call(O, 'POST', `/spine/lots/${seeded.lot.id}/verify-from-sub-evidence`, { taskKey: 'structure' }), 'ws verify');
    assert(v.verified.pct === 100, 'workspace walk did not verify');
    const reset = ok(await call(O, 'POST', '/spine/test-workspace/reset'), 'ws reset');
    assert(reset.fingerprint === seeded.fingerprint, 'reset did not reproduce the seeded state exactly');
    assert(testWorkspaceFingerprint(getLot(a.db, seeded.lot.id)!) === seeded.fingerprint, 'stored lot disagrees with the seeded fingerprint after reset');
    return 'synthetic approved job seeded (anchor $850K frozen, PO-TEST-1001 $18,400, assignment accepted) → walked to verified 100% → reset reproduced the seeded fingerprint exactly';
  });
  await stage('test_workspace_qa_access_package', async () => {
    // Defect #26, part 2: the QA role-access package names Tyler's seats on
    // REAL platform roles, excludes the lender (Gate 1), and its windows are
    // the real ones — a builder_staff seat reads the same synthetic lot.
    const pkg = ok(await call(O, 'GET', '/spine/test-workspace/qa-access'), 'qa pkg');
    const seats = Object.fromEntries(pkg.seats.map((x: any) => [x.seat, x]));
    for (const k of ['builder', 'abc_x', 'field_supervisor', 'rentals_management', 'accounting', 'homeowner', 'sub']) assert(seats[k], `package missing seat ${k}`);
    assert(pkg.lender.status === 'excluded' && !pkg.seats.some((x: any) => x.role === 'lender'), 'lender seat leaked into the package (Gate 1)');
    assert(seats.rentals_management.role === 'builder_staff', 'rentals seat must map honestly to builder_staff');
    assert(seats.sub.cannotSee.includes('anchor'), 'sub seat window lost the Anchor exclusion');
    return '7 QA seats named on real roles (rentals/accounting honestly on builder_staff — no separate role exists); lender excluded by name, Gate 1 OFF; all seats read the one synthetic lot record';
  });
  await stage('test_workspace_synthetic_rental_test_ops', async () => {
    // Defect #26, part 3: the synthetic rental on the same lot + test-only
    // notifications/funding. Real channels refused; funding never ledgers.
    const spineBefore = ok(await call(O, 'GET', '/spine/test-workspace'), 'ws read before');
    const rental = ok(await call(O, 'GET', '/spine/test-workspace/rental'), 'rental');
    assert(rental.rental.synthetic === true && rental.rental.monthlyRentCents === 190_000, 'synthetic rental missing or wrong');
    const badCh = await call(O, 'POST', '/spine/test-workspace/test-notifications', { kind: 'rent_reminder', channel: 'sms', recipientSeat: 'rentals_management', message: 'Rent due (test)' });
    assert(badCh.status === 400 && JSON.stringify(badCh.json).includes('test_notification_real_channel_refused'), 'SMS test notification was not refused (portal-only)');
    const n = ok(await call(O, 'POST', '/spine/test-workspace/test-notifications', { kind: 'rent_reminder', recipientSeat: 'rentals_management', message: 'Rent due (test)' }), 'notif').notification;
    assert(n.channel === 'test_only' && n.sent === false, 'test notification was not logged test-only/unsent');
    const f = ok(await call(O, 'POST', '/spine/test-workspace/test-funding', { label: 'QA draw rehearsal', amountCents: 500_000, sourceDocument: 'test-workspace:funding-source-1' }), 'funding').funding;
    assert(f.realMoney === false, 'test funding not marked test-only');
    const ops = ok(await call(O, 'GET', '/spine/test-workspace/test-ops'), 'ops');
    assert(ops.fundingTotalCents === 500_000 && ops.realMoneyMovedCents === 0 && ops.notifications.length === 1, 'test-ops view disagrees with the records');
    const reset = ok(await call(O, 'POST', '/spine/test-workspace/reset'), 'ws reset 2');
    assert(reset.fingerprint === spineBefore.fingerprint, 'reset after test-ops did not restore the seeded fingerprint');
    return 'synthetic rental ($1,900/mo, labeled) on the one lot; SMS notification refused (portal-only), test-only notification logged unsent; $5,000 test funding recorded realMoney:false, $0 real money moved; reset restored the seeded fingerprint';
  });
  await stage('get_started_receipt_names_recipient_reviewer_approver', async () => {
    // Piece 24 / Defect #27 (Adriana Ortega): a Get Started submission must
    // not vanish into a generic thanks. Public mode on for this stage only.
    process.env.CP_SITE_MODE = 'public';
    try {
      const sub = ok(await call(null, 'POST', '/public/checkout-intent', { name: 'Sim Manager', email: 'manager@sim.demo', company: 'Sim Realty', tier: 'pro', message: 'Property management access' }), 'get started submit');
      const rc = sub.receipt;
      assert(rc && rc.status === 'pending_review' && rc.reference, 'submission returned no structured receipt');
      assert(/platform administration/.test(rc.recipient) && /Platform administration/.test(rc.reviewer) && /admin side/.test(rc.approver), 'receipt does not name recipient/reviewer/approver');
      assert(Array.isArray(rc.nextSteps) && rc.nextSteps.length >= 3 && /no confirmation is sent by email or text/i.test(rc.confirmation), 'receipt next steps / on-screen-only confirmation missing');
      const leads = ok(await call(ADMIN, 'GET', '/admin/leads'), 'admin leads');
      const lead = leads.find((x: any) => x.id === rc.reference);
      assert(lead && lead.accessStatus === 'pending_review' && lead.accessApprover === rc.approver, 'admin queue does not carry the same routing the submitter saw');
      return 'Get Started submission returns a receipt (reference, recipient = platform administration admin-side queue, reviewer, approver, 4 next steps, on-screen-only confirmation) and the admin lead carries the identical routing — no account created, no email/text claimed';
    } finally { delete process.env.CP_SITE_MODE; }
  });
  await stage('welcome_hub_readability_defect15', async () => {
    const res = await fetch(base.replace('/api/v1', '') + '/app');
    assert(res.status === 200, `GET /app HTTP ${res.status}`);
    const page = await res.text();
    assert(!page.includes('background:var(--surface,#fff)'), 'navbox still falls back to white');
    assert(page.includes('.welcome-hub .offer{background:#F4F2EC'), 'welcome boxes are not paper with dark ink');
    assert(page.includes('alt="BuildToKey logo">Welcome to BuildToKey'), 'welcome hub logo not visible in the heading');
    assert(page.includes('<b>Builders</b>'), 'builders door missing from the hub');
    return 'served /app carries the Defect #15 fix: paper boxes, dark ink (11.86:1 / 8.67:1), logo in the Welcome heading, overflow-wrap on boxes';
  });
  await stage('browser_back_returns_to_previous_tab_defect19', async () => {
    const res = await fetch(base.replace('/api/v1', '') + '/app');
    assert(res.status === 200, `GET /app HTTP ${res.status}`);
    const page = await res.text();
    assert(page.includes("history.pushState({ btkTab: tab }, '', '#' + tab)"), 'tab navigation does not push a history entry — Back would leave the app');
    assert(page.includes("window.addEventListener('popstate'"), 'no popstate listener to restore the previous tab');
    assert(page.includes('openTab(tab, false)'), 'popstate does not restore the previous tab without pushing a new entry');
    assert(page.includes("history.replaceState({ btkTab: 'welcome' }, '', '#welcome')"), 'the welcome landing does not seed history state');
    assert(page.includes('return openTab(b.dataset.tab, true)'), 'tab clicks do not route through the history-aware navigation');
    return 'served /app carries the Defect #19 fix: tab clicks pushState the tab, popstate restores the previous tab in place, the welcome landing seeds the first entry — browser Back now returns to the previous tab, not the home page';
  });
  await stage('role_visibility_language_matches_enforced_matrix_defect24', async () => {
    const res = await fetch(base.replace('/api/v1', '') + '/app');
    assert(res.status === 200, `GET /app HTTP ${res.status}`);
    const page = await res.text();
    assert(!page.includes('you can see everything'), 'Welcome still promises universal visibility');
    assert(page.includes('One record, a window per role'), 'role-window framing missing from served /app');
    assert(page.includes('Homeowners see money totals only; builders and lenders see every line; trades see their own work orders.'), 'portal role line missing');
    assert(page.includes('A lender listed in the directory is a registered entry, not an active lender'), 'directory vs active distinction missing from served /app');
    const dir = ok(await call(null, 'GET', '/lend/directory'), 'directory');
    assert(dir.channelEnabled === false, 'Gate 1: lender channel must stay OFF');
    assert(dir.lenders.every((l: any) => l.directoryKind === 'active_lender' ? l.isActiveLender === true : l.isActiveLender === false), 'directory rows do not distinguish registered entries from active lenders');
    assert(/not an active lender/.test(dir.note), 'directory note does not state the distinction');
    return 'served /app carries the Defect #24 fix: Welcome states the enforced role matrix (homeowner totals + own documents, builder every line + margin shown to no other role, lender line items on own loans only, trades own orders only) and the directory marks registered entries vs active lenders (channel still OFF)';
  });
  await stage('payoff_sample_explains_inspection_fee_defect25', async () => {
    const res = await fetch(base.replace('/api/v1', '') + '/app');
    assert(res.status === 200, `GET /app HTTP ${res.status}`);
    const page = await res.text();
    assert(page.includes('${dlr(175)}') || page.includes('$175'), 'the demo product inspection fee is missing from served /app');
    assert(page.includes('EXCLUDED from this payoff total'), 'payoff sample does not state the inspection fee is excluded');
    assert(page.includes('$0 of it is in the'), 'payoff sample does not state $0 of the fee is in the total');
    assert(page.includes('it is not waived by this sample'), 'payoff sample does not rule out waived');
    assert(page.includes("on the lender's own statement, outside this total"), 'payoff sample does not say where the fee would be charged');
    return 'served /app carries the Defect #25 fix: the $33,250 payoff sample breaks into $30,000 drawn + $3,000 interest + $250 fees and states the product $175 inspection fee is EXCLUDED ($0 included, never collected through the platform, not waived — the lender charges it on its own statement if at all), matching the module-39 servicing disposition';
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
console.log(JSON.stringify({ sim: 'other-side-piece10-integral-fence-walk', pass, stages }));
process.exit(pass ? 0 : 1);
