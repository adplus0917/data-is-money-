// 50 §2 — The Welcome Hub's own admin back page + hub thread (Miguel's
// per-hub admin rule, Dec 2 2026; built in the Dec 3 page-by-page pass).
// The back page reads the records the front door already writes: sign-ups
// (accounts), door entries (module 50's public intake records), entrants
// and their stage (module 40's own intakeStatus), the cap their documents
// set, and the proof / pre-approval letters as the document queue — a
// short proof flagged, never hidden. Staff and entrant talk through the
// hub on one thread per entrant; threads never leak across entrants.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { seedDemo } from '../src/demo.ts';

const ADMIN = 'test-admin-key-0123456789';
const V = '2026-11-29';

test('Welcome Hub back page: queue, document flags, door entries, hub thread', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cph-welcome-'));
  const a = createApp({ dbPath: join(dir, 'cph.db'), blobDir: join(dir, 'blobs'), adminKey: ADMIN });
  await new Promise<void>((r) => a.server.listen(0, r));
  t.after(() => { a.server.closeAllConnections?.(); a.server.close(); });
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
  const agree = async (key: string) => ok(await call(key, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));
  await agree(O);
  const ho = ok(await call(O, 'POST', '/accounts', { email: 'entrant@welcome.demo', role: 'homeowner' }));
  const HK = ho.apiKey; await agree(HK);
  const ho2 = ok(await call(O, 'POST', '/accounts', { email: 'other@welcome.demo', role: 'homeowner' }));
  const HK2 = ho2.apiKey; await agree(HK2);

  // The back page is admin-only.
  assert.equal((await call(HK, 'GET', '/admin/welcome/queue')).status, 403);
  assert.equal((await call(null, 'GET', '/admin/welcome/queue')).status, 401);

  // The entrant runs the front-door entry (module 40): has a lot, 30 days,
  // the 400–750 range, personal funds, and a proof BELOW the range floor —
  // the shortfall must show on the back page, flagged.
  ok(await call(HK, 'POST', '/home-intake', { ownsLand: true }));
  ok(await call(HK, 'POST', '/home-intake', { timeline: '30d' }));
  ok(await call(HK, 'POST', '/home-intake', { budgetRangeId: '400-750' }));
  ok(await call(HK, 'POST', '/home-intake', { payment: 'cash' }));
  const up = ok(await call(HK, 'POST', '/files', undefined, { data: Buffer.from('proof'), type: 'application/pdf', headers: { 'x-file-name': 'pof.pdf' } }));
  ok(await call(HK, 'POST', '/home-intake/proof', { sha256: up.sha256, fileName: 'pof.pdf', amountCents: 300_000_00 }));

  // A door entry typed on a public page before sign-up.
  const door = ok(await call(null, 'POST', '/intake', { kind: 'role', email: 'door@welcome.demo', data: { door: 'homeowner', name: 'Door Person' } }));
  assert.ok(door.claimToken);

  const q = ok(await call(ADMIN, 'GET', '/admin/welcome/queue'));
  assert.ok(q.counts.signUps >= 3, 'sign-ups counted');
  assert.ok(q.counts.doorEntries >= 1, 'door entries counted');
  assert.ok(q.counts.unclaimedEntries >= 1, 'the unclaimed door entry is counted');
  const de = q.doorEntries.find((d: any) => d.email === 'door@welcome.demo');
  assert.ok(de, 'the door entry is on the back page');
  assert.equal(de.claimed, false);
  assert.equal(de.kind, 'role');

  const e = q.entrants.find((x: any) => x.email === 'entrant@welcome.demo');
  assert.ok(e, 'the entrant is on the back page');
  assert.equal(e.side, 'has a lot');
  assert.equal(e.stage, 'in_progress');
  assert.equal(e.capCents, 300_000_00, 'the cap is what the proof proved');
  assert.equal(e.proof.count, 1);
  assert.equal(e.proof.totalCents, 300_000_00);
  assert.equal(e.proof.covered, false, 'a proof below the floor is flagged, not hidden');
  assert.equal(e.proof.floorCents, 400_000_00);

  const doc = q.documents.find((d: any) => d.fileName === 'pof.pdf');
  assert.ok(doc, 'the proof is in the document queue');
  assert.equal(doc.kind, 'proof_of_funds');
  assert.equal(doc.amountCents, 300_000_00);
  assert.equal(doc.covered, false);

  // The hub thread: entrant writes, staff answers, the entrant reads both.
  ok(await call(HK, 'POST', '/welcome/messages', { text: 'Hello from the entrant' }));
  let thread = ok(await call(HK, 'GET', '/welcome/thread')).thread;
  assert.equal(thread.length, 1);
  assert.equal(thread[0].from, 'entrant');

  const aThread = ok(await call(ADMIN, 'GET', `/admin/welcome/entrants/${ho.id}/thread`));
  assert.equal(aThread.messages.length, 1);
  ok(await call(ADMIN, 'POST', `/admin/welcome/entrants/${ho.id}/messages`, { text: 'Welcome — the team has your entry' }));
  thread = ok(await call(HK, 'GET', '/welcome/thread')).thread;
  assert.equal(thread.length, 2);
  assert.equal(thread[1].from, 'staff');

  // Another entrant's thread is empty — threads never leak.
  assert.equal(ok(await call(HK2, 'GET', '/welcome/thread')).thread.length, 0);
  // The admin cannot post as an entrant, and an entrant cannot read the queue thread of another.
  assert.equal((await call(ADMIN, 'POST', '/welcome/messages', { text: 'wrong door' })).status, 400);
});
