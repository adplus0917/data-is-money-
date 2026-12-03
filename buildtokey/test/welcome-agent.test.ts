// AGENT TOOLS — WELCOME (Dec 3, 2026): the door-guide agent starts the
// intake record conversationally over module 50's REAL intake. (a) Public
// brain-chat on /welcome with the watchdog's exact start question asks for
// the missing intake fields conversationally and creates NOTHING (never
// the generic guide, never an invented record). (b) The same chat with
// the visitor's own door + name + email creates the intake record, and
// the Welcome desk queue (GET /admin/welcome/queue) shows that exact
// record as a door entry. (c) Signed in, POST /welcome/agent/command is
// propose -> confirm: no record before confirm, exactly one claimed
// record after, second confirm 409, signed-out command 401.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { seedDemo } from '../src/demo.ts';
import { extractIntakeStart, welcomeIntakeAsk } from '../src/modules/50-intake.ts';

const ADMIN = 'test-admin-key-0123456789';
const V = '2026-11-29';

test('welcome agent: conversational start creates the intake record the desk queue reads', async () => {
  // Unit: extraction never invents fields.
  const bare = extractIntakeStart('I want to start a project — can you start my intake record?');
  assert.equal(bare.wantsStart, true);
  assert.deepEqual(bare.missing.length, 3, 'door, name and email all honestly missing');
  const full = extractIntakeStart("Start my intake record — my name is Jane Doe, jane@welcome.demo, homeowner door");
  assert.equal(full.wantsStart, true);
  assert.equal(full.door, 'homeowner');
  assert.equal(full.name, 'Jane Doe');
  assert.equal(full.email, 'jane@welcome.demo');
  assert.deepEqual(full.missing, []);
  assert.match(welcomeIntakeAsk(bare.missing), /nothing has been created yet/i);
  assert.equal(extractIntakeStart('What does the land check cover?').wantsStart, false);

  const saved = process.env.CP_SITE_MODE;
  process.env.CP_SITE_MODE = 'public';
  const dir = mkdtempSync(join(tmpdir(), 'btk-welcome-agent-'));
  const a = createApp({ dbPath: join(dir, 'db'), blobDir: join(dir, 'b'), adminKey: ADMIN });
  await new Promise<void>((r) => a.server.listen(0, r));
  const base = `http://127.0.0.1:${(a.server.address() as AddressInfo).port}/api/v1`;
  const call = async (key: string | null, m: string, p: string, b?: unknown) => {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (key) headers.authorization = `Bearer ${key}`;
    const res = await fetch(base + p, { method: m, headers, body: b ? JSON.stringify(b) : undefined });
    return { status: res.status, json: (await res.json()) as any };
  };
  const ok = (r: { status: number; json: any }) => { assert.ok(r.status < 300, `${r.status} ${JSON.stringify(r.json)}`); return r.json; };
  const doorCount = () => (a.db.prepare('SELECT COUNT(*) AS n FROM intake_records').get() as any).n;
  try {
    // (a) The watchdog's exact failing question: real intake flow, no record.
    const ask = ok(await call(null, 'POST', '/public/brain-chat', { question: 'I want to start a project — can you start my intake record?', page: 'welcome', path: '/welcome' }));
    assert.equal(ask.hub, 'welcome');
    assert.match(ask.answer, /start your intake record/i);
    assert.match(ask.answer, /which door is yours/i, 'asks for the door conversationally');
    assert.match(ask.answer, /your name/);
    assert.match(ask.answer, /your email/);
    assert.match(ask.answer, /nothing has been created yet/i, 'honest: no fake record');
    assert.doesNotMatch(ask.answer, /lifelong record, born the moment/i, 'not the generic guide');
    assert.equal(doorCount(), 0, 'no record created without the fields');
    const ask2 = ok(await call(null, 'POST', '/public/brain-chat', { question: 'Start my intake', page: 'welcome', path: '/welcome' }));
    assert.match(ask2.answer, /start your intake record/i);
    assert.equal(doorCount(), 0);

    // (b) Full conversational start: the record is created, and the desk
    // queue — the module-50 back page — shows that exact record.
    const started = ok(await call(null, 'POST', '/public/brain-chat', { question: "Start my intake record — my name is Jane Doe, jane@welcome.demo, homeowner door", page: 'welcome', path: '/welcome' }));
    assert.match(started.answer, /intake record is started/i);
    assert.ok(started.intakeId, 'the answer carries the real record id');
    assert.ok(started.answer.includes(started.intakeId));
    assert.match(started.answer, /claim code is clm_/);
    assert.equal(doorCount(), 1);
    const queue = ok(await call(ADMIN, 'GET', '/admin/welcome/queue'));
    const entry = queue.doorEntries.find((d: any) => d.intakeId === started.intakeId);
    assert.ok(entry, 'the desk queue shows the conversational record');
    assert.equal(entry.kind, 'role');
    assert.equal(entry.email, 'jane@welcome.demo');
    assert.equal(entry.claimed, false, 'signed-out door entry is unclaimed until sign-up — honest');
    assert.equal(queue.counts.doorEntries, 1);

    // The visitor claims it at sign-up with the code the chat gave them.
    const { ownerKey: O } = seedDemo(a.db);
    ok(await call(O, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));
    const token = started.answer.match(/clm_[a-f0-9]+/)?.[0];
    assert.ok(token);
    const claimed = ok(await call(O, 'POST', `/intake/${started.intakeId}/claim`, { claimToken: token }));
    assert.equal(claimed.data.door, 'homeowner');
    assert.equal(claimed.data.name, 'Jane Doe');

    // (c) Signed-in command: propose -> confirm over the same intake.
    assert.equal((await call(null, 'POST', '/welcome/agent/command', { text: 'start my intake' })).status, 401, 'signed-out command refused — no fake creation');
    const before = doorCount();
    const prop = ok(await call(O, 'POST', '/welcome/agent/command', { text: 'Please start my intake record' }));
    // O already claimed the chat record above, so the command honestly
    // reports the existing record instead of starting a second one.
    assert.equal(prop.alreadyStarted, true);
    assert.equal(prop.intakeId, started.intakeId);
    assert.equal(doorCount(), before, 'no second record');

    // A fresh signed-in entrant gets the full propose -> confirm flow.
    const acct = ok(await call(O, 'POST', '/accounts', { email: 'entrant2@welcome.demo', role: 'homeowner' }));
    const K2 = acct.apiKey;
    assert.ok(K2, 'account key issued');
    ok(await call(K2, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));
    const prop2 = ok(await call(K2, 'POST', '/welcome/agent/command', { text: 'Start my intake record, homeowner door' }));
    assert.equal(prop2.needsConfirmation, true);
    assert.equal(prop2.sent, false);
    assert.ok(prop2.proposalId);
    assert.equal(doorCount(), before, 'propose writes NO intake record');
    const conf = ok(await call(K2, 'POST', `/welcome/agent/proposals/${prop2.proposalId}/confirm`, {}));
    assert.equal(conf.confirmed, true);
    assert.ok(conf.intakeId);
    assert.equal(doorCount(), before + 1, 'confirm creates exactly one record');
    assert.equal((await call(K2, 'POST', `/welcome/agent/proposals/${prop2.proposalId}/confirm`, {})).status, 409, 'no double start');
    const queue2 = ok(await call(ADMIN, 'GET', '/admin/welcome/queue'));
    const entry2 = queue2.doorEntries.find((d: any) => d.intakeId === conf.intakeId);
    assert.ok(entry2, 'the confirmed record is on the desk queue');
    assert.equal(entry2.email, 'entrant2@welcome.demo');
    assert.equal(entry2.claimed, true, 'signed-in start lands already claimed by its owner');
    const mine = ok(await call(K2, 'GET', '/welcome'));
    assert.ok(mine.intake.some((i: any) => i.intakeId === conf.intakeId), 'GET /welcome shows the entrant their record');
  } finally {
    a.server.close(); a.db.close();
    if (saved === undefined) delete process.env.CP_SITE_MODE; else process.env.CP_SITE_MODE = saved;
  }
});
