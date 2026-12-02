// 40 — Homeowner intake: the 30-day path with the cash branch and the STOP
// gate (Miguel, Dec 1 2026). Budget + funding come BEFORE Smart Land, the
// answers carry forward, proof must cover the picked range's floor, and a
// desired build above the proven cash stops the flow with three ways out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { seedDemo } from '../src/demo.ts';
import { BUDGET_RANGES, capCents, evaluateCashMatch, evaluateMatch, proofCoverage, rangeById } from '../src/modules/40-home-intake.ts';

const ADMIN = 'test-admin-key-0123456789';
const V = '2026-11-29';


test('budget ranges are Miguel’s screening bands', () => {
  assert.deepEqual(BUDGET_RANGES.map((r) => r.id), ['100-400', '400-750', '750-1000', '1000-2000', '2000-4000', '4000-8000', '8000-plus']);
  assert.equal(rangeById('400-750')?.loCents, 400_000_00);
  assert.equal(rangeById('400-750')?.hiCents, 750_000_00);
  assert.equal(rangeById('8000-plus')?.hiCents, null);
  assert.equal(rangeById('nope'), null);
});

test('proof coverage: the proven amount must cover the picked range floor', () => {
  const short = proofCoverage({ budgetRangeId: '750-1000', proofs: [{ sha256: 'a', fileName: 'p', amountCents: 500_000_00, uploadedAt: '' }] });
  assert.equal(short.covered, false);
  assert.equal(short.shortByCents, 250_000_00);
  const okCov = proofCoverage({ budgetRangeId: '750-1000', proofs: [{ sha256: 'a', fileName: 'p', amountCents: 750_000_00, uploadedAt: '' }] });
  assert.equal(okCov.covered, true);
  // Letters add up.
  const two = proofCoverage({ budgetRangeId: '750-1000', proofs: [
    { sha256: 'a', fileName: 'p', amountCents: 400_000_00, uploadedAt: '' },
    { sha256: 'b', fileName: 'q', amountCents: 400_000_00, uploadedAt: '' }] });
  assert.equal(two.covered, true);
  assert.equal(two.totalCents, 800_000_00);
});

test('STOP gate: desired build above proven cash stops with exactly three ways forward', () => {
  const stopped = evaluateCashMatch({ payment: 'cash', proofs: [{ sha256: 'a', fileName: 'p', amountCents: 750_000_00, uploadedAt: '' }], desiredBuildCents: 2_000_000_00 });
  assert.equal(stopped.stopped, true);
  assert.equal(stopped.shortfallCents, 1_250_000_00);
  assert.deepEqual(stopped.options, ['raise_capital', 'more_proof', 'loan']);
  // More proof covering the build clears the stop.
  const cleared = evaluateCashMatch({ payment: 'cash', proofs: [
    { sha256: 'a', fileName: 'p', amountCents: 750_000_00, uploadedAt: '' },
    { sha256: 'b', fileName: 'q', amountCents: 1_300_000_00, uploadedAt: '' }], desiredBuildCents: 2_000_000_00 });
  assert.equal(cleared.stopped, false);
  // Within the cash: no stop. No desired build yet: no stop. Loan path: the
  // cash stop never fires.
  assert.equal(evaluateCashMatch({ payment: 'cash', proofs: [{ sha256: 'a', fileName: 'p', amountCents: 750_000_00, uploadedAt: '' }], desiredBuildCents: 700_000_00 }).stopped, false);
  assert.equal(evaluateCashMatch({ payment: 'cash', proofs: [], desiredBuildCents: null }).stopped, false);
  assert.equal(evaluateCashMatch({ payment: 'loan', proofs: [], desiredBuildCents: 2_000_000_00 }).stopped, false);
});

test('homeowner intake over HTTP: order, carry-forward, proof, stop, resolve', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cph-intake-'));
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
  try {
    const { ownerKey: O } = seedDemo(a.db);
    const agree = async (key: string) => ok(await call(key, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));
    await agree(O);
    const ho = ok(await call(O, 'POST', '/accounts', { email: 'hub@home.demo', role: 'homeowner' }));
    const HK = ho.apiKey; await agree(HK);

    // Homeowner-only: the builder key cannot use the intake routes.
    assert.equal((await call(O, 'GET', '/home-intake')).status, 403);
    assert.equal(ok(await call(HK, 'GET', '/home-intake')).intake, null);

    // Q1 + timing: 30/60/90 are the set — 120 days was cut (Miguel, Dec 1).
    ok(await call(HK, 'POST', '/home-intake', { ownsLand: true }));
    assert.equal((await call(HK, 'POST', '/home-intake', { timeline: '120d' })).status, 400);
    ok(await call(HK, 'POST', '/home-intake', { timeline: '30d' }));

    // The land check refuses to run before budget + payment — the questions
    // come first and carry forward (Miguel's order).
    assert.equal((await call(HK, 'POST', '/home-intake/land-check', { query: '4422 W Euclid Ave' })).status, 400);

    // Q-A budget range, Q-B two payment choices only.
    assert.equal((await call(HK, 'POST', '/home-intake', { budgetRangeId: '1-2' })).status, 400);
    ok(await call(HK, 'POST', '/home-intake', { budgetRangeId: '400-750' }));
    assert.equal((await call(HK, 'POST', '/home-intake', { payment: 'card' })).status, 400);
    const paid = ok(await call(HK, 'POST', '/home-intake', { payment: 'cash' }));
    assert.equal(paid.carried.budgetRange.id, '400-750');
    assert.equal(paid.carried.payment, 'cash');

    // Proof: a sha that was never uploaded is refused; a real upload records.
    assert.equal((await call(HK, 'POST', '/home-intake/proof', { sha256: '0'.repeat(64), fileName: 'x.pdf', amountCents: 750_000_00 })).status, 400);
    const up1 = ok(await call(HK, 'POST', '/files', undefined, { data: Buffer.from('proof one'), type: 'application/pdf', headers: { 'x-file-name': 'pof-1.pdf' } }));
    const withProof = ok(await call(HK, 'POST', '/home-intake/proof', { sha256: up1.sha256, fileName: 'pof-1.pdf', amountCents: 750_000_00 }));
    assert.equal(withProof.carried.proof.covered, true, '750K covers the 400–750 floor');
    assert.equal(withProof.carried.proof.totalCents, 750_000_00);

    // The STOP gate over HTTP: a $2M desired build on $750K proven stops.
    const stopped = ok(await call(HK, 'POST', '/home-intake', { desiredBuildCents: 2_000_000_00 }));
    assert.equal(stopped.match.stopped, true);
    assert.equal(stopped.intake.status, 'stopped_shortfall');
    assert.deepEqual(stopped.match.options, ['raise_capital', 'more_proof', 'loan']);

    // Way forward #2: another letter — proofs add up and the stop clears.
    const up2 = ok(await call(HK, 'POST', '/files', undefined, { data: Buffer.from('proof two'), type: 'application/pdf', headers: { 'x-file-name': 'pof-2.pdf' } }));
    const cleared = ok(await call(HK, 'POST', '/home-intake/proof', { sha256: up2.sha256, fileName: 'pof-2.pdf', amountCents: 1_300_000_00 }));
    assert.equal(cleared.match.stopped, false);
    assert.equal(cleared.carried.proof.totalCents, 2_050_000_00);

    // Way forward #3: raise the desired build past the proof again, then the
    // loan choice moves the intake to the loan path and the stop clears.
    const stopped2 = ok(await call(HK, 'POST', '/home-intake', { desiredBuildCents: 3_000_000_00 }));
    assert.equal(stopped2.match.stopped, true);
    const loan = ok(await call(HK, 'POST', '/home-intake', { payment: 'loan' }));
    assert.equal(loan.intake.status, 'loan_path');
    assert.equal(loan.match.stopped, false);

    // Everything answered is still on the record — the carry-forward rule.
    const finalRec = ok(await call(HK, 'GET', '/home-intake'));
    assert.equal(finalRec.intake.budgetRangeId, '400-750');
    assert.equal(finalRec.intake.proofs.length, 2);
    assert.equal(finalRec.intake.timeline, '30d');
    assert.equal(finalRec.intake.ownsLand, true);
  } finally {
    a.server.close();
  }
});

test('loan cap: the pre-approval letter is the cap, proven cash adds on top', () => {
  const letter = (n: number) => ({ sha256: 'x', fileName: 'l', amountCents: n, uploadedAt: '' });
  assert.equal(capCents({ payment: 'loan', proofs: [], preApprovals: [] }), null, 'no letter — no cap (hard stop)');
  assert.equal(capCents({ payment: 'loan', proofs: [], preApprovals: [letter(750_000_00)] }), 750_000_00);
  assert.equal(capCents({ payment: 'loan', proofs: [letter(100_000_00)], preApprovals: [letter(750_000_00)] }), 850_000_00);
  const stopped = evaluateMatch({ payment: 'loan', lenderStatus: 'has_lender', proofs: [], preApprovals: [letter(750_000_00)], desiredBuildCents: 2_000_000_00 });
  assert.equal(stopped.stopped, true);
  assert.equal(stopped.shortfallCents, 1_250_000_00);
  assert.deepEqual(stopped.options, ['increase_preapproval', 'add_proof', 'reduce_build']);
  // A higher letter clears it; added cash clears it; a reduced build clears it.
  assert.equal(evaluateMatch({ payment: 'loan', lenderStatus: 'has_lender', proofs: [], preApprovals: [letter(750_000_00), letter(1_300_000_00)], desiredBuildCents: 2_000_000_00 }).stopped, false);
  assert.equal(evaluateMatch({ payment: 'loan', lenderStatus: 'has_lender', proofs: [letter(1_300_000_00)], preApprovals: [letter(750_000_00)], desiredBuildCents: 2_000_000_00 }).stopped, false);
  assert.equal(evaluateMatch({ payment: 'loan', lenderStatus: 'has_lender', proofs: [], preApprovals: [letter(750_000_00)], desiredBuildCents: 700_000_00 }).stopped, false);
});

async function bootIntake(t: any) {
  const dir = mkdtempSync(join(tmpdir(), 'cph-intake2-'));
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
  const { ownerKey: O } = seedDemo(a.db);
  await ok(await call(O, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));
  let n = 0;
  const homeowner = async () => {
    const ho = ok(await call(O, 'POST', '/accounts', { email: `loan${++n}@home.demo`, role: 'homeowner' }));
    await ok(await call(ho.apiKey, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));
    return ho.apiKey as string;
  };
  const upload = async (key: string, name: string, data: string) => ok(await call(key, 'POST', '/files', undefined, { data: Buffer.from(data), type: 'application/pdf', headers: { 'x-file-name': name } }));
  return { a, call, ok, homeowner, upload };
}

test('loan branch over HTTP: has-a-lender letter caps the match; stop offers the loan three ways', async (t) => {
  const { a, call, ok, homeowner, upload } = await bootIntake(t);
  try {
    const HK = await homeowner();
    ok(await call(HK, 'POST', '/home-intake', { ownsLand: true, timeline: '30d', budgetRangeId: '400-750', payment: 'loan', lenderStatus: 'has_lender' }));
    // No letter yet: the land check will not run.
    assert.equal((await call(HK, 'POST', '/home-intake/land-check', { query: '4422 W Euclid Ave' })).status, 400);
    // A pre-approval recorded on the cash path is refused; on loan it lands.
    const up = await upload(HK, 'preapproval.pdf', 'letter');
    const withLetter = ok(await call(HK, 'POST', '/home-intake/preapproval', { sha256: up.sha256, fileName: 'preapproval.pdf', amountCents: 750_000_00 }));
    assert.equal(withLetter.carried.capCents, 750_000_00);
    assert.equal(withLetter.carried.preApproval.totalCents, 750_000_00);
    // Desired $2M against a $750K letter: STOP with the loan options.
    const stopped = ok(await call(HK, 'POST', '/home-intake', { desiredBuildCents: 2_000_000_00 }));
    assert.equal(stopped.match.stopped, true);
    assert.deepEqual(stopped.match.options, ['increase_preapproval', 'add_proof', 'reduce_build']);
    // Add cash (proof of funds) on top of the letter: cap grows, stop clears.
    const up2 = await upload(HK, 'cash.pdf', 'cash');
    const cleared = ok(await call(HK, 'POST', '/home-intake/proof', { sha256: up2.sha256, fileName: 'cash.pdf', amountCents: 1_300_000_00 }));
    assert.equal(cleared.carried.capCents, 2_050_000_00);
    assert.equal(cleared.match.stopped, false);
  } finally { a.server.close(); }
});

test('needs-a-lender HARD STOP: nothing runs until the letter arrives, then the intake resumes', async (t) => {
  const { a, call, ok, homeowner, upload } = await bootIntake(t);
  try {
    const HK = await homeowner();
    const waiting = ok(await call(HK, 'POST', '/home-intake', { ownsLand: true, timeline: '30d', budgetRangeId: '400-750', payment: 'loan', lenderStatus: 'needs_lender' }));
    assert.equal(waiting.intake.status, 'waiting_preapproval');
    assert.equal(waiting.carried.capCents, null);
    // Hard stop: no Smart Land while waiting for the letter.
    const blocked = await call(HK, 'POST', '/home-intake/land-check', { query: '4422 W Euclid Ave' });
    assert.equal(blocked.status, 400);
    assert.match(blocked.json.error, /pre-approval letter/);
    // The letter arrives: the intake resumes, cap set from the letter.
    const up = await upload(HK, 'letter.pdf', 'letter');
    const resumed = ok(await call(HK, 'POST', '/home-intake/preapproval', { sha256: up.sha256, fileName: 'letter.pdf', amountCents: 600_000_00 }));
    assert.equal(resumed.carried.capCents, 600_000_00);
    assert.notEqual(resumed.intake.status, 'waiting_preapproval');
  } finally { a.server.close(); }
});

test('60/90-day paths: WAIT saves a waiting intake and blocks the engine; START NOW runs the same flow', async (t) => {
  const { a, call, ok, homeowner } = await bootIntake(t);
  try {
    const HK = await homeowner();
    const waited = ok(await call(HK, 'POST', '/home-intake', { ownsLand: true, timeline: '90d', startChoice: 'wait' }));
    assert.equal(waited.intake.status, 'waiting_to_start');
    // While waiting, the land check refuses even with later answers present.
    ok(await call(HK, 'POST', '/home-intake', { budgetRangeId: '400-750', payment: 'cash' }));
    assert.equal((await call(HK, 'POST', '/home-intake/land-check', { query: '4422 W Euclid Ave' })).status, 400);
    // Start now: waiting clears, the identical engine applies (cash cap).
    const started = ok(await call(HK, 'POST', '/home-intake', { startChoice: 'now' }));
    assert.notEqual(started.intake.status, 'waiting_to_start');
    // 60 days is in the set too.
    const HK2 = await homeowner();
    const sixty = ok(await call(HK2, 'POST', '/home-intake', { ownsLand: true, timeline: '60d', startChoice: 'now', budgetRangeId: '100-400', payment: 'cash' }));
    assert.equal(sixty.intake.timeline, '60d');
  } finally { a.server.close(); }
});
