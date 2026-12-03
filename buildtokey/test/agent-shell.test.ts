// Per-page AI agent shell (Miguel, Dec 3 2026): one shared shell on every hub
// page — the Brain's face, page context on every message — and the Warranty
// agent wired to the real agent (module 21): a signed-in homeowner describes a
// problem in the chat and a warranty ticket lands on the home's one record.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { seedDemo } from '../src/demo.ts';
import { agentHubForPath, brainAnswer } from '../src/modules/28-site.ts';

const ADMIN = 'test-admin-key-0123456789';
const V = '2026-11-29';

test('agent shell: page context, Brain answers, warranty acts', async () => {
  // Page context mapping — the shell's hub comes from the path.
  assert.equal(agentHubForPath('/warranty-service'), 'warranty');
  assert.equal(agentHubForPath('/smart-land'), 'land');
  assert.equal(agentHubForPath('/rentals'), 'rentals');
  assert.equal(agentHubForPath('/cfo'), 'cfo');
  assert.equal(agentHubForPath('/'), 'home');

  // The public guide answers AS the page's agent when asked.
  assert.match(brainAnswer('what can you do, agent?', 'warranty'), /Warranty agent/);
  assert.match(brainAnswer('my sink is leaking, is it covered?', 'warranty'), /Coverage answered at once/);
  assert.match(brainAnswer('how do the hubs talk together?', 'build'), /one record/);
  assert.match(brainAnswer('what is data privacy here?'), /Project data belongs/);

  const saved = process.env.CP_SITE_MODE;
  process.env.CP_SITE_MODE = 'public';
  const dir = mkdtempSync(join(tmpdir(), 'btk-agent-shell-'));
  const a = createApp({ dbPath: join(dir, 'db'), blobDir: join(dir, 'b'), adminKey: ADMIN });
  await new Promise<void>((r) => a.server.listen(0, r));
  const root = `http://127.0.0.1:${(a.server.address() as AddressInfo).port}`;
  const base = root + '/api/v1';
  const call = async (key: string, m: string, p: string, b?: unknown) => {
    const res = await fetch(base + p, { method: m, headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined });
    return { status: res.status, json: (await res.json()) as any };
  };
  const ok = (r: { status: number; json: any }) => { assert.ok(r.status < 300, `${r.status} ${JSON.stringify(r.json)}`); return r.json; };
  try {
    // Every hub page serves the shell with the Brain's face.
    for (const p of ['/', '/welcome', '/land', '/design', '/lending', '/build', '/cfo', '/permitting', '/warranty-service', '/home-record', '/smart-land', '/rentals', '/rentals/ai-agent']) {
      const res = await fetch(root + p);
      const html = await res.text();
      assert.equal(res.status, 200, p);
      assert.ok(html.includes('data-agent-shell'), `${p} carries the agent shell`);
      assert.ok(html.includes('Talk to your AI agent'), `${p} names the agent entry`);
      assert.ok(html.includes('/assets/buildtokey-logo.jpg'), `${p} shows the Brain face`);
    }
    // brain-chat answers with the page's context.
    const chat = await fetch(base + '/public/brain-chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ question: 'agent, what can you do?', page: 'warranty', path: '/warranty-service' }) });
    const cj = (await chat.json()) as any;
    assert.equal(chat.status, 201);
    assert.match(cj.answer, /Warranty agent/);
    assert.equal(cj.hub, 'warranty');

    // Warranty end-to-end: homeowner describes a leak in agent words -> the
    // module-21 tool opens a ticket on the home record (the same record the
    // Warranty desk, Home Record and Brain all read).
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

    const cmd = ok(await call(ho.apiKey, 'POST', '/agent/command', { text: 'The kitchen sink is leaking — please open a warranty ticket', homeId }));
    assert.equal(cmd.actions[0].tool, 'open_warranty_ticket');
    assert.ok(cmd.actions[0].result.ticketId, 'ticket created by the agent');
    const home = ok(await call(ho.apiKey, 'GET', `/homes/${homeId}`));
    assert.ok(home.events.some((e: any) => e.type === 'warranty_opened'), 'the ticket is on the one record, visible to every hub');
  } finally {
    a.server.close(); a.db.close();
    if (saved === undefined) delete process.env.CP_SITE_MODE; else process.env.CP_SITE_MODE = saved;
  }
});
