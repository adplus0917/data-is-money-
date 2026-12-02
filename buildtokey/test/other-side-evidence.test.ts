// The other side of the fence — piece 2: GPS-pinned sub evidence upload
// (other-side-design.md §2.4). Submissions live ON the spine lot record,
// are pin-checked at submission, and never write a verified %.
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

const ADMIN = 'test-admin-key-0123456789';
const V = '2026-11-29';
const PIN = { lat: 27.9506, lon: -82.4572 }; // the lot pin (Tampa)

async function boot() {
  const dir = mkdtempSync(join(tmpdir(), 'cph-otherside-ev-'));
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

function mkSub(a: any, tenantId: string, name: string, email: string) {
  run(a.db, 'INSERT INTO tenants (id, name, kind, settings_json, created_at) VALUES (?,?,?,?,?)', tenantId, name, 'sub', '{}', '2026-12-01T00:00:00.000Z');
  return createAccount(a.db, tenantId, email, name, 'sub');
}

test('other side, piece 2: sub evidence upload — GPS pin gate, outcomes on the lot record, verified % untouched', async (t) => {
  const s = await boot(); t.after(() => s.close());
  const { ownerKey: O } = seedDemo(s.a.db);
  await s.agree(O);
  const framer = mkSub(s.a, 'framing-co', 'Frank Framer', 'frank@framing.demo'); await s.agree(framer.apiKey);
  const plumber = mkSub(s.a, 'plumb-co', 'Paula Plumber', 'paula@plumb.demo'); await s.agree(plumber.apiKey);

  const pid = s.ok(await s.call(O, 'POST', '/projects', { budgetCents: 100_000_000, area: 'south-tampa', contact: { name: 'Buyer', email: 'b@x.com', phone: '1' } })).project.id;
  const asg = s.ok(await s.call(O, 'POST', `/projects/${pid}/spine/assignments`, { taskKey: 'structure', vendorTenantId: 'framing-co' })).assignment;

  // Before acceptance, the sub cannot submit evidence for the stage.
  const early = await s.call(framer.apiKey, 'POST', `/spine/assignments/${asg.id}/evidence`, { ref: 'sha:early', submittedBy: 'Frank Framer', gps: PIN });
  assert.equal(early.status, 409);
  assert.match(JSON.stringify(early.json), /accepted/);

  // Another sub cannot submit on the framer's assignment at all.
  assert.equal((await s.call(plumber.apiKey, 'POST', `/spine/assignments/${asg.id}/evidence`, { ref: 'sha:x', submittedBy: 'Paula Plumber', gps: PIN })).status, 404);

  s.ok(await s.call(framer.apiKey, 'POST', `/spine/assignments/${asg.id}/receipt`, { action: 'accept', confirmedBy: 'Frank Framer' }));

  // With no lot pin set yet, even a GPS-carrying upload cannot count.
  const noLotPin = s.ok(await s.call(framer.apiKey, 'POST', `/spine/assignments/${asg.id}/evidence`, { ref: 'sha:nopin-lot', submittedBy: 'Frank Framer', gps: PIN })).evidence;
  assert.equal(noLotPin.pinStatus, 'no_pin');
  assert.equal(noLotPin.outcome, 'no_pin');

  // The builder sets the lot pin on the same record (Smart Land's pin).
  s.ok(await s.call(O, 'POST', `/projects/${pid}/spine/lot-pin`, PIN));

  // No GPS in the upload = stored, flagged no_pin, cannot count as proof.
  const noGps = s.ok(await s.call(framer.apiKey, 'POST', `/spine/assignments/${asg.id}/evidence`, { ref: 'sha:nogps', submittedBy: 'Frank Framer', gps: null })).evidence;
  assert.equal(noGps.pinStatus, 'no_pin');
  assert.equal(noGps.outcome, 'no_pin');

  // GPS far from the lot = mismatch, flagged before walls close.
  const far = s.ok(await s.call(framer.apiKey, 'POST', `/spine/assignments/${asg.id}/evidence`, { ref: 'sha:far', submittedBy: 'Frank Framer', gps: { lat: 28.9506, lon: -82.4572 } })).evidence;
  assert.equal(far.pinStatus, 'mismatch');
  assert.equal(far.outcome, 'mismatch_flagged');
  assert.ok(far.distanceM > 100);

  // GPS at the pin = pinned + received, ready for QC/verification.
  const good = s.ok(await s.call(framer.apiKey, 'POST', `/spine/assignments/${asg.id}/evidence`, { ref: 'sha:good', submittedBy: 'Frank Framer', kind: '360_capture', gps: PIN })).evidence;
  assert.equal(good.pinStatus, 'pinned');
  assert.equal(good.outcome, 'received');
  assert.equal(good.distanceM, 0);

  // The builder reads the SAME submissions on the SAME lot record, and the
  // chain carries the submission events. Crucially: no verified % was
  // written by any of this — only 23 verifies.
  const spine = s.ok(await s.call(O, 'GET', `/projects/${pid}/spine`));
  assert.equal(spine.lot.evidence.length, 4);
  assert.deepEqual(spine.lot.verified, {}, 'a sub upload never writes a verified %');
  assert.equal(spine.events.filter((e: any) => e.type === 'sub_evidence_submitted').length, 4);
  assert.ok(spine.events.some((e: any) => e.type === 'lot_pin_set'));

  // The sub's My Jobs shows their own submissions + outcomes, own-slice only.
  const job = s.ok(await s.call(framer.apiKey, 'GET', '/spine/my-jobs')).jobs[0];
  assert.equal(job.evidence.length, 4);
  assert.equal(job.evidence.find((e: any) => e.ref === 'sha:good').outcome, 'received');
  assert.equal(job.verifiedPct, null, 'verified % stays null until 23 verifies — the upload alone moves nothing');
  assert.ok(!('cap' in job) && !('ledger' in job), 'own-slice projection only (§4)');
  assert.deepEqual(s.ok(await s.call(plumber.apiKey, 'GET', '/spine/my-jobs')).jobs, []);
});
