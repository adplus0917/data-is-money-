// The other side of the fence — piece 1: sub assignments + portal receipt
// state (other-side-design.md §1.2, §2.1, §2.2). Assignments live on the ONE
// spine lot record; a sub's window is their own slice only.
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
  const dir = mkdtempSync(join(tmpdir(), 'cph-otherside-'));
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

test('other side, piece 1: assignment on the lot record, portal receipt state machine, sub own-slice window', async (t) => {
  const s = await boot(); t.after(() => s.close());
  const { ownerKey: O } = seedDemo(s.a.db);
  await s.agree(O);
  const framer = mkSub(s.a, 'framing-co', 'Frank Framer', 'frank@framing.demo'); await s.agree(framer.apiKey);
  const plumber = mkSub(s.a, 'plumb-co', 'Paula Plumber', 'paula@plumb.demo'); await s.agree(plumber.apiKey);

  const p = s.ok(await s.call(O, 'POST', '/projects', { budgetCents: 100_000_000, area: 'south-tampa', contact: { name: 'Buyer', email: 'b@x.com', phone: '1' } }));
  const pid = p.project.id;

  // A vendor with no tenant record cannot be assigned.
  const ghost = await s.call(O, 'POST', `/projects/${pid}/spine/assignments`, { taskKey: 'structure', vendorTenantId: 'no-such-co' });
  assert.equal(ghost.status, 400);

  // No assignment yet = the lot does not exist for any sub.
  assert.deepEqual(s.ok(await s.call(framer.apiKey, 'GET', '/spine/my-jobs')).jobs, []);

  const created = s.ok(await s.call(O, 'POST', `/projects/${pid}/spine/assignments`, { taskKey: 'structure', vendorTenantId: 'framing-co' }));
  const asg = created.assignment;
  assert.equal(asg.receiptState, 'sent');
  assert.equal(asg.lotId, s.ok(await s.call(O, 'GET', `/projects/${pid}/spine`)).lot.id, 'the assignment lives on the one lot record');

  // Duplicate live assignment for the same stage + vendor is refused.
  assert.equal((await s.call(O, 'POST', `/projects/${pid}/spine/assignments`, { taskKey: 'structure', vendorTenantId: 'framing-co' })).status, 409);

  // My Jobs: the framer sees his slice; the plumber sees nothing. The slice
  // carries NO money of anyone else's — no cap, no anchor, no ledger.
  const jobs = s.ok(await s.call(framer.apiKey, 'GET', '/spine/my-jobs')).jobs;
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].taskKey, 'structure');
  assert.equal(jobs[0].staffed, false, 'not staffed until accepted in the portal');
  assert.ok(!('cap' in jobs[0]) && !('anchorAmountCents' in jobs[0]) && !('ledger' in jobs[0]), 'own-slice projection only (§4)');
  assert.deepEqual(s.ok(await s.call(plumber.apiKey, 'GET', '/spine/my-jobs')).jobs, []);

  // Receipts are portal-only: an SMS-channel receipt is refused by the gate.
  const sms = await s.call(framer.apiKey, 'POST', `/spine/assignments/${asg.id}/receipt`, { action: 'accept', confirmedBy: 'Frank Framer', channel: 'sms' });
  assert.notEqual(sms.status, 200);
  assert.match(JSON.stringify(sms.json), /receipts_portal_only/);

  // Another sub cannot act on the framer's assignment.
  assert.equal((await s.call(plumber.apiKey, 'POST', `/spine/assignments/${asg.id}/receipt`, { action: 'accept', confirmedBy: 'Paula Plumber' })).status, 404);

  // Acknowledge → received; silence never counts, the state machine moves only on action.
  const ack = s.ok(await s.call(framer.apiKey, 'POST', `/spine/assignments/${asg.id}/receipt`, { action: 'acknowledge', confirmedBy: 'Frank Framer' }));
  assert.equal(ack.assignment.receiptState, 'received');

  // Accept → the stage is staffed, on the same lot record the builder reads.
  const acc = s.ok(await s.call(framer.apiKey, 'POST', `/spine/assignments/${asg.id}/receipt`, { action: 'accept', confirmedBy: 'Frank Framer' }));
  assert.equal(acc.assignment.receiptState, 'accepted');
  const spine = s.ok(await s.call(O, 'GET', `/projects/${pid}/spine`));
  assert.equal(spine.lot.assignments.find((x: any) => x.id === asg.id).receiptState, 'accepted');
  assert.ok(spine.events.some((e: any) => e.type === 'assignment_created') && spine.events.some((e: any) => e.type === 'assignment_receipt' && e.state === 'accepted'));
  assert.equal(s.ok(await s.call(framer.apiKey, 'GET', '/spine/my-jobs')).jobs[0].staffed, true);

  // A final receipt state is final.
  assert.equal((await s.call(framer.apiKey, 'POST', `/spine/assignments/${asg.id}/receipt`, { action: 'decline', confirmedBy: 'Frank Framer', reason: 'changed my mind' })).status, 409);

  // Decline path: a second assignment, declined with a reason, returns to the builder.
  const a2 = s.ok(await s.call(O, 'POST', `/projects/${pid}/spine/assignments`, { taskKey: 'plumbing', vendorTenantId: 'plumb-co' })).assignment;
  assert.equal((await s.call(plumber.apiKey, 'POST', `/spine/assignments/${a2.id}/receipt`, { action: 'decline', confirmedBy: 'Paula Plumber' })).status, 400, 'a decline needs its stated reason');
  const dec = s.ok(await s.call(plumber.apiKey, 'POST', `/spine/assignments/${a2.id}/receipt`, { action: 'decline', confirmedBy: 'Paula Plumber', reason: 'Booked through January' }));
  assert.equal(dec.assignment.receiptState, 'declined');
  assert.equal(dec.assignment.declineReason, 'Booked through January');
  // After a decline the builder may re-assign the same stage to the same vendor.
  const a3 = s.ok(await s.call(O, 'POST', `/projects/${pid}/spine/assignments`, { taskKey: 'plumbing', vendorTenantId: 'plumb-co' })).assignment;
  assert.notEqual(a3.id, a2.id);

  // Revocation closes the assignment; the sub keeps read access to history.
  s.ok(await s.call(O, 'POST', `/spine/assignments/${a3.id}/revoke`, {}));
  assert.equal((await s.call(plumber.apiKey, 'POST', `/spine/assignments/${a3.id}/receipt`, { action: 'accept', confirmedBy: 'Paula Plumber' })).status, 409);
  const hist = s.ok(await s.call(plumber.apiKey, 'GET', '/spine/my-jobs')).jobs;
  assert.ok(hist.some((j: any) => j.assignmentId === a3.id && j.receiptState === 'revoked'), 'revoked work stays readable as the sub’s own history');
});
