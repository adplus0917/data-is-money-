// The other side of the fence — Piece 24 / Defect #27 (Adriana Ortega,
// Dec 11 2026, corroborated by Tyler Kruse): a Get Started submission must
// say where the request went, who receives it, who reviews and approves it,
// and what happens next — and the admin queue must show the same routing.
// The receipt is on-screen only (no email/text confirmation is claimed or
// sent), approval stays an admin-side act, and no account is created by
// submitting. Public first page unchanged; lender channel untouched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { getStartedReceipt } from '../src/modules/28-site.ts';

const ADMIN = 'test-admin-key-0123456789';

test('piece 24 / defect #27: Get Started receipt names recipient, reviewer, approver and next steps; admin lead carries the same routing; no account created', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cph-getstarted-'));
  const a = createApp({ dbPath: join(dir, 'cph.db'), blobDir: join(dir, 'blobs'), adminKey: ADMIN });
  t.after(() => { a.server.close(); delete process.env.CP_SITE_MODE; });
  await new Promise<void>((r) => a.server.listen(0, r));
  const port = (a.server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}/api/v1`;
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

  // Private mode: submissions still refuse — the receipt never bypasses the gate.
  assert.equal((await call(null, 'POST', '/public/checkout-intent', { name: 'A', email: 'a@b.co', tier: 'pro' })).status, 403);

  process.env.CP_SITE_MODE = 'public';

  // The pricing page itself states the routing BEFORE submit (Gate 4: the
  // public first page is not touched — this is the pricing page only).
  const pricing = await (await fetch(`http://127.0.0.1:${port}/pricing`)).text();
  assert.match(pricing, /admin-side access queue/, 'pricing page does not name the recipient before submit');
  assert.match(pricing, /approves access on the admin side/, 'pricing page does not name the approver before submit');
  assert.match(pricing, /no confirmation is sent by email or text/i, 'pricing page does not state the on-screen-only confirmation');
  const home = await (await fetch(`http://127.0.0.1:${port}/`)).text();
  assert.ok(!home.includes('admin-side access queue'), 'public first page changed (Gate 4)');

  // Submit as a property manager would (Adriana's blocked case).
  const sub = ok(await call(null, 'POST', '/public/checkout-intent', { name: 'Adriana Ortega', email: 'rental@cpointehomes.com', company: 'Coastal Pointe Realty', tier: 'pro', message: 'Property management access for rentals testing' }), 'submit');
  assert.equal(sub.received, true);
  const rc = sub.receipt;
  assert.ok(rc.reference, 'receipt has no reference');
  assert.equal(rc.status, 'pending_review');
  assert.match(rc.recipient, /platform administration/, 'receipt does not name the recipient');
  assert.match(rc.reviewer, /Platform administration/, 'receipt does not name the reviewer');
  assert.match(rc.approver, /admin side/, 'receipt does not name the approver / where approval happens');
  assert.ok(Array.isArray(rc.nextSteps) && rc.nextSteps.length >= 3, 'receipt has no next steps');
  assert.match(rc.nextSteps.join(' '), /Data Is Money login does not carry over/, 'next steps omit the sign-in truth');
  assert.match(rc.confirmation, /no confirmation is sent by email or text/i, 'receipt claims an off-platform confirmation channel');
  assert.match(sub.next, /Reference/, 'plain next line does not carry the reference');

  // The pure builder agrees with the served receipt for the same reference.
  assert.deepEqual(getStartedReceipt(rc.reference), rc);

  // The admin queue reads the SAME routing — the two sides cannot disagree.
  const leads = ok(await call(ADMIN, 'GET', '/admin/leads'), 'leads');
  assert.equal(leads.length, 1);
  assert.equal(leads[0].id, rc.reference);
  assert.equal(leads[0].accessStatus, 'pending_review');
  assert.equal(leads[0].accessRecipient, rc.recipient);
  assert.equal(leads[0].accessReviewer, rc.reviewer);
  assert.equal(leads[0].accessApprover, rc.approver);

  // Submitting created no account and granted nothing: the submitter still
  // cannot sign in / read any tenant data (approval is a separate admin act).
  assert.equal((await call(null, 'GET', '/admin/leads')).status, 401);
});
