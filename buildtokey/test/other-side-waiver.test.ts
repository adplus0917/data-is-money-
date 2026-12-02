// The other side of the fence — piece 4: THE LIEN-WAIVER STRIP
// (other-side-design.md §2.5). Every paid vendor needs an unconditional lien
// waiver on file, or every draw blocks (sim runs 0005–0007, Dec 1). The
// builder requests the waiver for a specific payment on an accepted
// assignment, naming the draw it unlocks; the sub sees the blocked
// consequence in plain words in My Jobs before it bites, files the signed
// waiver as a source document on the ONE lot record, and the block clears.
// Another vendor can neither see nor file it. Filing writes no verified %.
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

async function boot() {
  const dir = mkdtempSync(join(tmpdir(), 'cph-otherside-waiver-'));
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

test('other side, piece 4: lien-waiver strip — request names the payment + the draw it unlocks, sub sees the block in plain words, filing on the one record clears it', async (t) => {
  const s = await boot(); t.after(() => s.close());
  const { ownerKey: O } = seedDemo(s.a.db);
  await s.agree(O);
  run(s.a.db, 'INSERT INTO tenants (id, name, kind, settings_json, created_at) VALUES (?,?,?,?,?)', 'framing-co', 'Framing Co', 'sub', '{}', '2026-12-01T00:00:00.000Z');
  run(s.a.db, 'INSERT INTO tenants (id, name, kind, settings_json, created_at) VALUES (?,?,?,?,?)', 'plumb-co', 'Plumbing Co', 'sub', '{}', '2026-12-01T00:00:00.000Z');
  const framer = createAccount(s.a.db, 'framing-co', 'frank@framing.demo', 'Frank Framer', 'sub'); await s.agree(framer.apiKey);
  const plumber = createAccount(s.a.db, 'plumb-co', 'paula@plumb.demo', 'Paula Plumber', 'sub'); await s.agree(plumber.apiKey);

  const pid = s.ok(await s.call(O, 'POST', '/projects', { budgetCents: 100_000_000, area: 'south-tampa', contact: { name: 'Buyer', email: 'b@x.com', phone: '1' } })).project.id;
  const asg = s.ok(await s.call(O, 'POST', `/projects/${pid}/spine/assignments`, { taskKey: 'structure', vendorTenantId: 'framing-co' })).assignment;

  // No waiver request before acceptance — payments ride accepted assignments.
  const early = await s.call(O, 'POST', `/spine/assignments/${asg.id}/waivers`, { paymentLabel: 'Payment #3', paymentCents: 1_840_000, drawLabel: 'Draw #4' });
  assert.equal(early.status, 409, 'waiver requested on an unaccepted assignment');

  s.ok(await s.call(framer.apiKey, 'POST', `/spine/assignments/${asg.id}/receipt`, { action: 'accept', confirmedBy: 'Frank Framer' }));

  // A request must name the payment and its amount.
  assert.equal((await s.call(O, 'POST', `/spine/assignments/${asg.id}/waivers`, { paymentCents: 1_840_000 })).status, 400);
  assert.equal((await s.call(O, 'POST', `/spine/assignments/${asg.id}/waivers`, { paymentLabel: 'Payment #3', paymentCents: 0 })).status, 400);

  const w = s.ok(await s.call(O, 'POST', `/spine/assignments/${asg.id}/waivers`, { paymentLabel: 'Payment #3', paymentCents: 1_840_000, period: 'November 2026', drawLabel: 'Draw #4' })).waiver;
  assert.equal(w.status, 'requested');
  assert.equal(w.kind, 'unconditional');
  assert.equal(w.taskKey, 'structure');

  // A duplicate live request for the same payment is refused.
  assert.equal((await s.call(O, 'POST', `/spine/assignments/${asg.id}/waivers`, { paymentLabel: 'Payment #3', paymentCents: 1_840_000, drawLabel: 'Draw #4' })).status, 409);

  // The sub's strip shows the request AND the blocked consequence, in plain
  // words, before the draw bites. The other sub sees nothing of it.
  const job = s.ok(await s.call(framer.apiKey, 'GET', '/spine/my-jobs')).jobs[0];
  assert.equal(job.waivers.length, 1);
  assert.equal(job.waivers[0].status, 'requested');
  assert.equal(job.waivers[0].blockedMessage, "Draw #4 can't be released until your waiver for Payment #3 is on file.");
  assert.ok(!('cap' in job) && !('ledger' in job), 'waiver strip leaks no builder money internals');
  assert.equal(s.ok(await s.call(plumber.apiKey, 'GET', '/spine/my-jobs')).jobs.length, 0, 'another vendor saw the waiver strip');

  // Another vendor cannot file it (404); filing needs the source document
  // and the named human.
  assert.equal((await s.call(plumber.apiKey, 'POST', `/spine/waivers/${w.id}/file`, { ref: 'sha:waiver-3', filedBy: 'Paula Plumber' })).status, 404);
  assert.equal((await s.call(framer.apiKey, 'POST', `/spine/waivers/${w.id}/file`, { filedBy: 'Frank Framer' })).status, 400, 'filing without the signed waiver ref');
  assert.equal((await s.call(framer.apiKey, 'POST', `/spine/waivers/${w.id}/file`, { ref: 'sha:waiver-3' })).status, 400, 'filing without naming the human');

  const filed = s.ok(await s.call(framer.apiKey, 'POST', `/spine/waivers/${w.id}/file`, { ref: 'sha:waiver-3', filedBy: 'Frank Framer' })).waiver;
  assert.equal(filed.status, 'filed');
  assert.equal(filed.waiverRef, 'sha:waiver-3');
  assert.equal(filed.filedBy, 'Frank Framer');

  // A filed waiver is final — no second filing.
  assert.equal((await s.call(framer.apiKey, 'POST', `/spine/waivers/${w.id}/file`, { ref: 'sha:waiver-3b', filedBy: 'Frank Framer' })).status, 409);

  // The block clears in the sub's own window, on the same lot record the
  // builder reads; both chain events are on the record; filing a waiver
  // wrote no verified % and no ledger dollar.
  const job2 = s.ok(await s.call(framer.apiKey, 'GET', '/spine/my-jobs')).jobs[0];
  assert.equal(job2.waivers[0].status, 'filed');
  assert.equal(job2.waivers[0].blockedMessage, null);
  const spine = s.ok(await s.call(O, 'GET', `/projects/${pid}/spine`));
  assert.equal(spine.lot.waivers.length, 1);
  assert.equal(spine.lot.waivers[0].waiverRef, 'sha:waiver-3');
  assert.ok(spine.events.some((e: any) => e.type === 'waiver_requested' && e.paymentLabel === 'Payment #3' && e.drawLabel === 'Draw #4'));
  assert.ok(spine.events.some((e: any) => e.type === 'waiver_filed' && e.by === 'Frank Framer'));
  assert.deepEqual(spine.lot.verified, {}, 'a waiver filing wrote a verified % — only 23 verifies');
  assert.equal(spine.ledger.length, 0, 'a waiver filing posted a ledger dollar — the waiver is a source document, not a dollar');
});
