// The other side of the fence — piece 6: THE HOMEOWNER PROGRESS WINDOW
// (other-side-design.md §3.1/§3.2/§3.3). Then vs now per stage (locked
// reference vs latest reviewed evidence), verified % as the ONLY headline
// with the builder's claimed % shown second and labeled, and the timeline
// with its plain-words completion-estimate change log — no silent dates.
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
import { getLot, lockReferenceSet, saveLot } from '../src/spine/store.ts';

const ADMIN = 'test-admin-key-0123456789';
const V = '2026-11-29';
const PIN = { lat: 27.9506, lon: -82.4572 };

async function boot() {
  const dir = mkdtempSync(join(tmpdir(), 'cph-otherside-homeowner-'));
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

test('other side, piece 6: homeowner progress — verified % headline, claimed % labeled second, then-vs-now per stage, timeline with plain-words date changes', async (t) => {
  const s = await boot(); t.after(() => s.close());
  const { ownerKey: O } = seedDemo(s.a.db);
  await s.agree(O);
  run(s.a.db, 'INSERT INTO tenants (id, name, kind, settings_json, created_at) VALUES (?,?,?,?,?)', 'framing-co', 'Framing Co', 'sub', '{}', '2026-12-01T00:00:00.000Z');
  const framer = createAccount(s.a.db, 'framing-co', 'frank@framing.demo', 'Frank Framer', 'sub'); await s.agree(framer.apiKey);
  const ho = s.ok(await s.call(O, 'POST', '/accounts', { email: 'progress@home.demo', role: 'homeowner', name: 'Harriet Homeowner' }));
  await s.agree(ho.apiKey);
  const stranger = s.ok(await s.call(O, 'POST', '/accounts', { email: 'stranger@home.demo', role: 'homeowner', name: 'Sam Stranger' }));
  await s.agree(stranger.apiKey);

  const pid = s.ok(await s.call(O, 'POST', '/projects', { budgetCents: 100_000_000, area: 'south-tampa', contact: { name: 'Buyer', email: 'b@x.com', phone: '1' } })).project.id;
  const asg = s.ok(await s.call(O, 'POST', `/projects/${pid}/spine/assignments`, { taskKey: 'structure', vendorTenantId: 'framing-co' })).assignment;
  s.ok(await s.call(framer.apiKey, 'POST', `/spine/assignments/${asg.id}/receipt`, { action: 'accept', confirmedBy: 'Frank Framer' }));
  s.ok(await s.call(O, 'POST', `/projects/${pid}/spine/lot-pin`, PIN));
  const lotId = s.ok(await s.call(O, 'GET', `/projects/${pid}/spine`)).lot.id;
  const lot0 = getLot(s.a.db, lotId)!; (lot0 as any).accountId = ho.id; saveLot(s.a.db, lot0);

  // The builder reports 90% — a CLAIM. It writes no verified % (§3.3).
  const claim = s.ok(await s.call(O, 'POST', `/spine/lots/${lotId}/progress-claims`, { taskKey: 'structure', claimedPct: 90, claimedBy: 'Builder Bob' })).claim;
  assert.equal(claim.claimedPct, 90);
  assert.deepEqual(s.ok(await s.call(O, 'GET', `/projects/${pid}/spine`)).lot.verified, {}, 'a builder claim wrote a verified % — only 23 may verify');
  assert.ok((await s.call(framer.apiKey, 'POST', `/spine/lots/${lotId}/progress-claims`, { taskKey: 'structure', claimedPct: 10, claimedBy: 'Frank Framer' })).status >= 400, 'a sub recorded a builder progress claim');
  assert.equal((await s.call(O, 'POST', `/spine/lots/${lotId}/progress-claims`, { taskKey: 'structure', claimedPct: 101, claimedBy: 'Builder Bob' })).status, 400, 'a claim over 100% was recorded');

  // The completion estimate: first set, then a change that MUST name its
  // reason — no silent date changes (§3.2).
  s.ok(await s.call(O, 'POST', `/spine/lots/${lotId}/completion-estimate`, { date: '2027-03-12' }));
  assert.equal((await s.call(O, 'POST', `/spine/lots/${lotId}/completion-estimate`, { date: '2027-03-19' })).status, 400, 'an estimate change with no reason was recorded');
  s.ok(await s.call(O, 'POST', `/spine/lots/${lotId}/completion-estimate`, { date: '2027-03-19', reason: 'Framing verification took 2 extra days' }));
  assert.equal((await s.call(O, 'POST', `/spine/lots/${lotId}/completion-estimate`, { date: '2027-03-19', reason: 'again' })).status, 409, 'a non-change was recorded as a change');

  // Evidence across the fence: one matched, one mismatch (the Euclid lesson:
  // claimed 90, verified lands at 50 with the flag in plain words).
  lockReferenceSet(s.a.db, getLot(s.a.db, lotId)!, { permitPackageRef: `permit-package:${pid}`, plansRef: 'design-model:v1', renderingsRef: 'renderings:on-file', lockedAt: '2026-12-02T00:00:00.000Z' });
  const submit = async (ref: string) => s.ok(await s.call(framer.apiKey, 'POST', `/spine/assignments/${asg.id}/evidence`, { ref, submittedBy: 'Frank Framer', kind: '360_capture', gps: PIN })).evidence;
  const e1 = await submit('sha:home-1');
  const e2 = await submit('sha:home-2');
  for (const e of [e1, e2]) s.ok(await s.call(O, 'POST', `/spine/evidence/${e.id}/qc-start`, { reviewedBy: 'Inspector Irene' }));
  s.ok(await s.call(O, 'POST', `/spine/evidence/${e1.id}/qc-review`, { verdict: 'matched', reviewedBy: 'Inspector Irene' }));
  s.ok(await s.call(O, 'POST', `/spine/evidence/${e2.id}/qc-review`, { verdict: 'mismatch', reviewedBy: 'Inspector Irene', note: 'Wall framed at 8 ft — plans show 9 ft' }));
  const v = s.ok(await s.call(O, 'POST', `/spine/lots/${lotId}/verify-from-sub-evidence`, { taskKey: 'structure' }));
  assert.equal(v.verified.pct, 50);

  // The homeowner window: the SAME lot record, projected for the owner.
  const prog = s.ok(await s.call(ho.apiKey, 'GET', `/spine/lots/${lotId}/home-progress`));
  assert.equal(prog.headlinePct, 50, 'headline is the verified %, not the claim');
  assert.equal(prog.headlineLabel, 'Verified % complete');
  const st = prog.stages.find((x: any) => x.stage === 'structure');
  assert.equal(st.verifiedPct, 50);
  assert.equal(st.claimedPct, 90, 'the claimed % is shown — second, labeled');
  assert.equal(st.claimedLabel, 'Builder reports');
  assert.equal(st.claimedBy, 'Builder Bob');
  assert.equal(st.gapPct, 40, 'the gap is shown, not smoothed (claimed 90 vs verified 50)');
  assert.equal(st.verificationNote, 'Verification is what releases payment.');
  assert.deepEqual(st.flags, ['mismatch']);
  assert.equal(st.reference.locked, true);
  assert.equal(st.reference.plansRef, 'design-model:v1');
  assert.equal(st.reference.renderingsRef, 'renderings:on-file');
  assert.equal(st.latestEvidence.ref, 'sha:home-2');
  assert.equal(st.latestEvidence.outcome, 'mismatch_flagged');
  assert.match(st.verdict, /^Flagged: Wall framed at 8 ft — plans show 9 ft/, 'the flag reaches the owner in plain words, before walls close');
  assert.equal(prog.timeline.completionEstimate, '2027-03-19');
  assert.equal(prog.timeline.changes.length, 2);
  assert.match(prog.timeline.changes[0].message, /Your completion estimate is Mar 12, 2027/);
  assert.match(prog.timeline.changes[1].message, /moved from Mar 12, 2027 to Mar 19, 2027 — Framing verification took 2 extra days/);
  const raw = JSON.stringify(prog);
  assert.ok(!raw.includes('anchorAmountCents') && !('cap' in prog) && !('ledger' in prog), 'progress projection carries no money internals (§4)');

  // Another homeowner has no window into this lot at all.
  assert.equal((await s.call(stranger.apiKey, 'GET', `/spine/lots/${lotId}/home-progress`)).status, 404, 'a stranger homeowner read the progress window');

  // The chain carries the piece's events; none of them is a verified event.
  const spine = s.ok(await s.call(O, 'GET', `/projects/${pid}/spine`));
  assert.ok(spine.events.some((e: any) => e.type === 'builder_progress_claimed' && e.claimedPct === 90));
  assert.equal(spine.events.filter((e: any) => e.type === 'completion_estimate_changed').length, 2);
  assert.equal(spine.events.filter((e: any) => e.type === 'verified').length, 1, 'only the bridge run verified — claims and estimate changes never verify');
});
