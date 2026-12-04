// AGENT TOOLS — HOME RECORD (Dec 3, 2026): the /home-record "describe the
// problem" entry runs over module 21's REAL warranty tool + module 19's
// homeAccess. (a) Public brain-chat on /home-record with the watchdog's
// roof-leak question answers AS the Home Record agent (hub homerecord,
// real category, honest sign-in/propose->confirm explanation) — never the
// generic guide, never an invented ticket. (b) Signed in,
// POST /home-record/agent/command is propose -> confirm: no ticket before
// confirm, exactly one after, visible on the home's record (events) and
// the Warranty desk; second confirm 409; signed-out command 401.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { seedDemo } from '../src/demo.ts';
import { homeRecordProblemAnswer, isHomeProblem, warrantyCategoryFor } from '../src/modules/21-agent.ts';

const ADMIN = 'test-admin-key-0123456789';
const V = '2026-11-29';

test('home-record agent: described problem proposes, confirm opens the ticket on the record', async () => {
  assert.equal(warrantyCategoryFor('My roof is leaking in the kitchen'), 'roof');
  assert.equal(warrantyCategoryFor('The kitchen sink is leaking'), 'plumbing');
  assert.equal(isHomeProblem('My roof is leaking in the kitchen, can you open a warranty ticket?'), true);
  assert.equal(isHomeProblem('What is in my home record?'), false);
  assert.match(homeRecordProblemAnswer('My roof is leaking'), /No ticket has been opened yet/);
  assert.match(homeRecordProblemAnswer('My roof is leaking'), /sign in/i);

  const saved = process.env.CP_SITE_MODE;
  process.env.CP_SITE_MODE = 'public';
  const dir = mkdtempSync(join(tmpdir(), 'btk-homerecord-agent-'));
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
  const ticketCount = () => (a.db.prepare('SELECT COUNT(*) AS n FROM warranty_tickets').get() as any).n;
  try {
    // (a) The watchdog's exact failing question, both page spellings.
    for (const page of ['home-record', 'homerecord']) {
      const chat = ok(await call(null, 'POST', '/public/brain-chat', { question: 'My roof is leaking in the kitchen, can you open a warranty ticket?', page, path: '/home-record' }));
      assert.equal(chat.hub, 'homerecord', `hub is the page's own agent (${page})`);
      assert.match(chat.answer, /Home Record agent/);
      assert.match(chat.answer, /roof problem/);
      assert.match(chat.answer, /sign in/i, 'honest signed-out fallback');
      assert.match(chat.answer, /No ticket has been opened yet/);
      assert.doesNotMatch(chat.answer, /registers the home’s equipment warranties at handover/, 'not the generic guide');
    }
    assert.equal(ticketCount(), 0, 'public chat opens no ticket');

    // Build a home and hand it to a homeowner (agent-shell pattern).
    const { ownerKey: O } = seedDemo(a.db);
    const agree = async (key: string) => ok(await call(key, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));
    await agree(O);
    const p = ok(await call(O, 'POST', '/projects', { budgetCents: 100_000_000, area: 'south-tampa', contact: { name: 'Buyer', email: 'b@x.com', phone: '1' } }));
    const pid = p.project.id;
    ok(await call(O, 'POST', `/projects/${pid}/select`, { parcelId: 'p-a' }));
    ok(await call(O, 'POST', `/projects/${pid}/select`, { planId: 'pl-1' }));
    ok(await call(O, 'POST', `/projects/${pid}/configure`, { category: 'stairs', itemId: 'stairs-regular', confirm: true }));
    ok(await call(O, 'POST', '/prices', { kind: 'plan', id: 'pl-1', priceCents: 60_000_000, specSheetRef: 'TEST spec' }));
    ok(await call(O, 'POST', `/projects/${pid}/structure`, { system: 'stick_built' }));
    const homeId = ok(await call(O, 'POST', `/projects/${pid}/approve`, {})).homeRecordId;
    const ho = ok(await call(O, 'POST', '/accounts', { email: 'buyer@home.demo', role: 'homeowner' }));
    await agree(ho.apiKey);
    ok(await call(O, 'POST', `/homes/${homeId}/owner`, { accountId: ho.id }));

    // (b) Signed-out command refused; signed-in propose -> confirm.
    assert.equal((await call(null, 'POST', '/home-record/agent/command', { text: 'My roof is leaking' })).status, 401, 'signed-out command refused — no fake ticket');
    const prop = ok(await call(ho.apiKey, 'POST', '/home-record/agent/command', { text: 'My roof is leaking in the kitchen, can you open a warranty ticket?' }));
    assert.equal(prop.needsConfirmation, true);
    assert.equal(prop.sent, false);
    assert.equal(prop.category, 'roof');
    assert.equal(prop.homeId, homeId);
    assert.ok(prop.proposalId);
    assert.equal(ticketCount(), 0, 'propose opens NO ticket');
    const conf = ok(await call(ho.apiKey, 'POST', `/home-record/agent/proposals/${prop.proposalId}/confirm`, {}));
    assert.equal(conf.confirmed, true);
    assert.ok(conf.ticketId);
    assert.equal(ticketCount(), 1, 'confirm creates exactly one ticket');
    assert.equal((await call(ho.apiKey, 'POST', `/home-record/agent/proposals/${prop.proposalId}/confirm`, {})).status, 409, 'no double ticket');
    // Visible on the home's record + the Warranty desk.
    const home = ok(await call(ho.apiKey, 'GET', `/homes/${homeId}`));
    assert.ok(home.events.some((e: any) => e.type === 'warranty_opened' && e.data.ticketId === conf.ticketId), 'ticket event is on the home record');
    const desk = ok(await call(ho.apiKey, 'GET', `/homes/${homeId}/warranty-desk`));
    assert.ok(JSON.stringify(desk).includes(conf.ticketId), 'ticket shows on the Warranty desk for this home');
    // A non-problem question answers from the record, naming the open ticket.
    const ctx = ok(await call(ho.apiKey, 'POST', '/home-record/agent/command', { text: 'What is in my home record?' }));
    assert.equal(ctx.openTickets, 1);
    assert.match(ctx.reply, /Open warranty tickets on this record/);
  } finally {
    a.server.close(); a.db.close();
    if (saved === undefined) delete process.env.CP_SITE_MODE; else process.env.CP_SITE_MODE = saved;
  }
});
