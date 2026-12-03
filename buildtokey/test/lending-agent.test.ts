// AGENT TOOLS — LENDING (Dec 3, 2026): the page agent in the shell runs on
// module 39's REAL read. (a) Public brain-chat on the Lending page answers
// the real first question (not the generic platform guide) and is honest
// that a signed-out chat cannot see a file. (b) Signed in,
// POST /lend/agent/command returns the first question plus the missing
// items from the real /lend/agent read for a seeded file — and the desk
// read agrees item for item. (c) Joining the waitlist is propose ->
// confirm: the command writes NO lead; only confirm does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { seedDemo } from '../src/demo.ts';
import { firstQuestionAnswer, lendingAgentAnswer } from '../src/modules/39-lend.ts';

const ADMIN = 'test-admin-key-0123456789';
const V = '2026-11-29';

test('lending agent: first question real, missing items from the real read, honest signed-out fallback, waitlist propose->confirm', async () => {
  // Unit: the shared formatter carries the real first question + options.
  assert.match(firstQuestionAnswer(), /What kind of real estate investment are you considering\?/);
  assert.match(firstQuestionAnswer(), /New Construction/);
  assert.match(firstQuestionAnswer(), /ground_up/);

  const saved = process.env.CP_SITE_MODE;
  process.env.CP_SITE_MODE = 'public';
  delete process.env.SMARTLEND_CHANNEL_ENABLED;
  const dir = mkdtempSync(join(tmpdir(), 'btk-lend-agent-'));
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
  try {
    // (a)+(c) Signed-out brain-chat: the watchdog's exact failing question.
    const chat = ok(await call(null, 'POST', '/public/brain-chat', { question: 'What is the first question and what is missing from my file?', page: 'lending', path: '/lending' }));
    assert.equal(chat.hub, 'lending');
    assert.match(chat.answer, /What kind of real estate investment are you considering\?/, 'the REAL first question');
    assert.match(chat.answer, /Bridge \/ Fix and Flip/);
    assert.match(chat.answer, /sign in/i, 'honest sign-in note for the file part');
    assert.match(chat.answer, /will not guess|cannot see your file/);
    assert.doesNotMatch(chat.answer, /Missing from your file:/, 'signed out must never invent a file\'s items');
    assert.doesNotMatch(chat.answer, /I answer questions about the BuildToKey platform/, 'not the generic guide');

    // Seed a real file: a project with the first question answered.
    const { ownerKey: O } = seedDemo(a.db);
    ok(await call(O, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));
    const p = ok(await call(O, 'POST', '/projects', { budgetCents: 100_000_000, area: 'south-tampa', contact: { name: 'B', email: 'b@x.com', phone: '1' } }));
    const pid = p.project.id;
    ok(await call(O, 'POST', '/lend/first-question', { projectId: pid, intent: 'new_construction' }));

    // (b) Signed-in command: missing items come from the real read.
    const desk = ok(await call(O, 'GET', `/lend/agent/${pid}`));
    assert.ok(desk.recordMissing.length > 0, 'the seeded file honestly has gaps');
    const cmd = ok(await call(O, 'POST', '/lend/agent/command', { text: 'What is the first question and what is missing from my file?', projectId: pid }));
    assert.equal(cmd.sent, false);
    assert.match(cmd.reply, /What kind of real estate investment are you considering\?/);
    assert.match(cmd.reply, /already answered: "New Construction"/);
    for (const m of desk.recordMissing) assert.ok(cmd.reply.includes(m), `reply names the real missing item: ${m}`);
    assert.equal(cmd.reply, lendingAgentAnswer(desk), 'chat and desk explain the SAME read');
    assert.deepEqual(cmd.read.recordMissing, desk.recordMissing);

    // Discovery: with exactly one project on the tenant, no projectId needed.
    const cmd2 = ok(await call(O, 'POST', '/lend/agent/command', { text: 'what does my file still need?' }));
    assert.deepEqual(cmd2.read.recordMissing, desk.recordMissing);

    // Signed-out command is refused — no file data leaks.
    assert.equal((await call(null, 'POST', '/lend/agent/command', { text: 'what is missing?' })).status, 401);

    // Waitlist propose -> confirm: command writes NO lead; confirm writes it; second confirm 409.
    const leadsBefore = (a.db.prepare("SELECT COUNT(*) AS n FROM leads WHERE json_extract(json,'$.source')='lending'").get() as any).n;
    const prop = ok(await call(O, 'POST', '/lend/agent/command', { text: 'Please join the waitlist — get on the list', projectId: pid }));
    assert.equal(prop.needsConfirmation, true); assert.equal(prop.sent, false); assert.ok(prop.proposalId);
    assert.equal((a.db.prepare("SELECT COUNT(*) AS n FROM leads WHERE json_extract(json,'$.source')='lending'").get() as any).n, leadsBefore, 'nothing saved before confirm');
    const conf = ok(await call(O, 'POST', `/lend/agent/proposals/${prop.proposalId}/confirm`, {}));
    assert.equal(conf.confirmed, true); assert.ok(conf.leadId);
    assert.equal((a.db.prepare("SELECT COUNT(*) AS n FROM leads WHERE json_extract(json,'$.source')='lending'").get() as any).n, leadsBefore + 1, 'the lead lands only on confirm');
    assert.equal((await call(O, 'POST', `/lend/agent/proposals/${prop.proposalId}/confirm`, {})).status, 409, 'no double join');
  } finally {
    a.server.close(); a.db.close();
    if (saved === undefined) delete process.env.CP_SITE_MODE; else process.env.CP_SITE_MODE = saved;
  }
});
