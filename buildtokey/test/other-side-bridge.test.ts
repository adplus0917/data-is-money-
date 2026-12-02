// The other side of the fence — piece 3: THE VERIFICATION BRIDGE
// (other-side-design.md §2.4 + Clean Flow core loop). Pinned sub evidence
// enters QC (13) and the reference-set match (23); only then does the
// bridge write a verified % — on the ONE lot record, where the sub's
// My Jobs and the homeowner headline read the same number.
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
  const dir = mkdtempSync(join(tmpdir(), 'cph-otherside-bridge-'));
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

test('other side, piece 3: verification bridge — pinned evidence → QC (13) → match vs reference set (23) → verified % moves, sub + homeowner read the same number', async (t) => {
  const s = await boot(); t.after(() => s.close());
  const { ownerKey: O } = seedDemo(s.a.db);
  await s.agree(O);
  run(s.a.db, 'INSERT INTO tenants (id, name, kind, settings_json, created_at) VALUES (?,?,?,?,?)', 'framing-co', 'Framing Co', 'sub', '{}', '2026-12-01T00:00:00.000Z');
  const framer = createAccount(s.a.db, 'framing-co', 'frank@framing.demo', 'Frank Framer', 'sub'); await s.agree(framer.apiKey);
  const ho = s.ok(await s.call(O, 'POST', '/accounts', { email: 'bridge@home.demo', role: 'homeowner', name: 'Harriet Homeowner' }));
  await s.agree(ho.apiKey);

  const pid = s.ok(await s.call(O, 'POST', '/projects', { budgetCents: 100_000_000, area: 'south-tampa', contact: { name: 'Buyer', email: 'b@x.com', phone: '1' } })).project.id;
  const asg = s.ok(await s.call(O, 'POST', `/projects/${pid}/spine/assignments`, { taskKey: 'structure', vendorTenantId: 'framing-co' })).assignment;
  s.ok(await s.call(framer.apiKey, 'POST', `/spine/assignments/${asg.id}/receipt`, { action: 'accept', confirmedBy: 'Frank Framer' }));
  s.ok(await s.call(O, 'POST', `/projects/${pid}/spine/lot-pin`, PIN));
  const lotId = s.ok(await s.call(O, 'GET', `/projects/${pid}/spine`)).lot.id;

  const submit = async (ref: string, gps: any = PIN) => s.ok(await s.call(framer.apiKey, 'POST', `/spine/assignments/${asg.id}/evidence`, { ref, submittedBy: 'Frank Framer', kind: '360_capture', gps })).evidence;
  const e1 = await submit('sha:bridge-1');
  const e2 = await submit('sha:bridge-2');
  const noPin = await submit('sha:bridge-nopin', null);
  assert.equal(e1.outcome, 'received');

  // No-pin evidence can never enter QC.
  assert.equal((await s.call(O, 'POST', `/spine/evidence/${noPin.id}/qc-start`, { reviewedBy: 'Inspector Irene' })).status, 409);

  // Nothing verifies against an unlocked reference set.
  const earlyVerify = await s.call(O, 'POST', `/spine/lots/${lotId}/verify-from-sub-evidence`, { taskKey: 'structure' });
  assert.equal(earlyVerify.status, 409);
  assert.match(JSON.stringify(earlyVerify.json), /reference_set_not_locked/);

  // Permit issuance locks the set (store-level lock, as module 09 fires it).
  lockReferenceSet(s.a.db, getLot(s.a.db, lotId)!, { permitPackageRef: `permit-package:${pid}`, plansRef: 'design-model:v1', renderingsRef: 'renderings:on-file', lockedAt: '2026-12-02T00:00:00.000Z' });

  // Unreviewed pinned evidence blocks the bridge run.
  const pending = await s.call(O, 'POST', `/spine/lots/${lotId}/verify-from-sub-evidence`, { taskKey: 'structure' });
  assert.equal(pending.status, 409);
  assert.match(JSON.stringify(pending.json), /qc_pending/);

  // QC: a second person runs it — the submitter cannot match his own work.
  for (const e of [e1, e2]) {
    s.ok(await s.call(O, 'POST', `/spine/evidence/${e.id}/qc-start`, { reviewedBy: 'Inspector Irene' }));
  }
  assert.equal((await s.call(O, 'POST', `/spine/evidence/${e1.id}/qc-review`, { verdict: 'matched', reviewedBy: 'Frank Framer' })).status, 403, 'submitter cannot QC his own evidence');
  for (const e of [e1, e2]) {
    const r = s.ok(await s.call(O, 'POST', `/spine/evidence/${e.id}/qc-review`, { verdict: 'matched', reviewedBy: 'Inspector Irene' }));
    assert.equal(r.evidence.outcome, 'matched');
  }
  // QC alone still wrote no verified %.
  assert.deepEqual(s.ok(await s.call(O, 'GET', `/projects/${pid}/spine`)).lot.verified, {}, 'QC is not verification — only the bridge (23) writes the %');

  // The bridge run: verified % = matched / pinned = 2/2 = 100.
  const v = s.ok(await s.call(O, 'POST', `/spine/lots/${lotId}/verify-from-sub-evidence`, { taskKey: 'structure' }));
  assert.equal(v.verified.pct, 100);
  assert.deepEqual(v.verified.flags, []);
  assert.deepEqual(v.bridge, { pinned: 2, matched: 2, mismatched: 0 });
  assert.deepEqual(v.verified.evidenceRefs, ['sha:bridge-1', 'sha:bridge-2'], 'the verified record names the matched evidence only');

  // Both windows read the SAME number off the SAME lot record.
  const job = s.ok(await s.call(framer.apiKey, 'GET', '/spine/my-jobs')).jobs[0];
  assert.equal(job.verifiedPct, 100, 'sub window: verified % moved');
  assert.equal(job.evidence.find((x: any) => x.ref === 'sha:bridge-1').outcome, 'matched');
  const lot = getLot(s.a.db, lotId)!; (lot as any).accountId = ho.id; saveLot(s.a.db, lot);
  const head = s.ok(await s.call(ho.apiKey, 'GET', `/spine/lots/${lotId}/home-headline`));
  assert.equal(head.headlinePct, 100, 'homeowner headline = the same verified %');
  assert.equal(head.stages[0].pct, 100);
  assert.ok(!('cap' in head) && !('ledger' in head), 'headline projection carries no money internals');

  // A third pinned submission, matched as a MISMATCH: the % recomputes to
  // 2/3 and the mismatch flag rides the verified record (move blocked).
  const e3 = await submit('sha:bridge-3');
  s.ok(await s.call(O, 'POST', `/spine/evidence/${e3.id}/qc-start`, { reviewedBy: 'Inspector Irene' }));
  s.ok(await s.call(O, 'POST', `/spine/evidence/${e3.id}/qc-review`, { verdict: 'mismatch', reviewedBy: 'Inspector Irene', note: 'Wall framed at 8 ft — plans show 9 ft' }));
  const v2 = s.ok(await s.call(O, 'POST', `/spine/lots/${lotId}/verify-from-sub-evidence`, { taskKey: 'structure' }));
  assert.equal(v2.verified.pct, 67);
  assert.deepEqual(v2.verified.flags, ['mismatch']);
  assert.equal(v2.move.moved, false, 'a mismatch flag blocks the schedule move, before walls close');
  const spine = s.ok(await s.call(O, 'GET', `/projects/${pid}/spine`));
  assert.equal(spine.lot.verified.structure.pct, 67);
  assert.ok(spine.events.filter((e: any) => e.type === 'verified').length >= 2, 'bridge runs are verified events on the chain — the stall clock restarts on them');
  assert.ok(spine.events.some((e: any) => e.type === 'sub_evidence_qc' && e.outcome === 'mismatch_flagged'));
});
