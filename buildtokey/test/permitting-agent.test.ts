// AGENT TOOLS — PERMITTING (Dec 4, 2026): the in-page Permitting agent
// runs over the REAL Permitting desk (module 09 — jurisdiction checklists
// with their sources, package checklist assembly, missing-item flags).
// (a) Public brain-chat on /permitting with the watchdog's Tampa package
// question answers AS the Permitting agent (hub "permitting") from the
// real loaded checklist — never the generic guide, never invented items,
// with the honest signed-out fallback for a visitor's own missing items.
// (b) Signed in, POST /permitting/agent/command returns the REAL desk
// read: the package's status, attached count and its missing documents
// named from module 09's own package record. (c) A message for the permit
// record is propose -> confirm: the command posts NOTHING; only
// POST /permitting/agent/proposals/:id/confirm posts it, through module
// 09's own thread path (visible on GET /projects/:id/permit-messages);
// second confirm 409; signed-out command 401.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { seedDemo } from '../src/demo.ts';
import { parsePermitMessage, permitJurisdictionAnswer } from '../src/modules/09-permit.ts';

const ADMIN = 'test-admin-key-0123456789';
const V = '2026-11-29';
const WATCHDOG_Q = 'What does Tampa require for a permit package and what is missing?';

test('permitting agent: jurisdiction checklist, real desk missing items, message propose -> confirm', async () => {
  assert.deepEqual(parsePermitMessage('Post a message: Corrections are filed'), { message: 'Corrections are filed' });
  assert.equal(parsePermitMessage(WATCHDOG_Q), null);
  assert.equal(parsePermitMessage('What is missing from my package?'), null);

  const saved = process.env.CP_SITE_MODE;
  process.env.CP_SITE_MODE = 'public';
  const dir = mkdtempSync(join(tmpdir(), 'btk-permitting-agent-'));
  const a = createApp({ dbPath: join(dir, 'db'), blobDir: join(dir, 'b'), adminKey: ADMIN });
  await new Promise<void>((r) => a.server.listen(0, r));
  const base = `http://127.0.0.1:${(a.server.address() as AddressInfo).port}/api/v1`;
  const call = async (key: string | null, m: string, p: string, b?: unknown, raw?: { data: Buffer; type: string; headers?: Record<string, string> }) => {
    const headers: Record<string, string> = {};
    if (key) headers.authorization = `Bearer ${key}`;
    let payload: any;
    if (raw) { headers['content-type'] = raw.type; Object.assign(headers, raw.headers ?? {}); payload = raw.data; }
    else if (b !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(b); }
    const res = await fetch(base + p, { method: m, headers, body: payload });
    const text = await res.text(); let json: any = text; try { json = JSON.parse(text); } catch {}
    return { status: res.status, json };
  };
  const ok = (r: { status: number; json: any }) => { assert.ok(r.status < 300, `${r.status} ${JSON.stringify(r.json)}`); return r.json; };
  try {
    // No checklist loaded yet: honest generic, labeled generic — still the
    // Permitting agent, never the pricing guide.
    assert.match(permitJurisdictionAnswer(a.db, WATCHDOG_Q), /generic starting checklist/);
    const generic = ok(await call(null, 'POST', '/public/brain-chat', { question: WATCHDOG_Q, page: 'permitting', path: '/permitting' }));
    assert.equal(generic.hub, 'permitting');
    assert.match(generic.answer, /Permitting agent/);
    assert.match(generic.answer, /generic starting checklist/, 'no loaded list is labeled generic, never invented');
    assert.match(generic.answer, /will not invent missing items/, 'honest signed-out fallback');
    assert.doesNotMatch(generic.answer, /Packages and what each one includes are on the Pricing page/, 'not the generic guide');

    // Load Tampa's REAL checklist (platform data, with source, verified).
    ok(await call(ADMIN, 'POST', '/admin/municipal-permit-checklists', { municipalityId: 'city-of-tampa', documents: ['site_plan', 'floor_plans'], source: 'TEST city list', sourceAsOf: '2026-11-01', verified: true }));

    // (a) The watchdog's exact failing question, page + path spellings.
    for (const body of [{ question: WATCHDOG_Q, page: 'permitting', path: '/permitting' }, { question: WATCHDOG_Q, page: 'permitting' }]) {
      const chat = ok(await call(null, 'POST', '/public/brain-chat', body));
      assert.equal(chat.hub, 'permitting', 'hub is the page’s own agent');
      assert.match(chat.answer, /Permitting agent/);
      assert.match(chat.answer, /site plan, floor plans, structural wind design/, 'the real loaded checklist, named');
      assert.match(chat.answer, /TEST city list/, 'the checklist source is named');
      assert.match(chat.answer, /verified by a person/, 'verified state is honest');
      assert.match(chat.answer, /will not invent missing items/, 'honest signed-out fallback — no invented missing items');
      assert.match(chat.answer, /Sign in/, 'signed-out fallback names the signed-in path');
      assert.doesNotMatch(chat.answer, /Packages and what each one includes are on the Pricing page/, 'not the generic guide');
    }
    // Signed-out command refused — no fake desk, no fake post.
    assert.equal((await call(null, 'POST', '/permitting/agent/command', { text: WATCHDOG_Q })).status, 401, 'signed-out command refused');

    // Seed a builder and a signed project in Tampa, then its package.
    const { ownerKey: O } = seedDemo(a.db);
    ok(await call(O, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));
    const p = ok(await call(O, 'POST', '/projects', { budgetCents: 100_000_000, area: 'south-tampa', contact: { name: 'PermittingAgent Buyer ZQ', email: 'p@x.com', phone: '1' } }));
    const pid = p.project.id;
    ok(await call(O, 'POST', `/projects/${pid}/select`, { parcelId: 'p-a' }));
    ok(await call(O, 'POST', `/projects/${pid}/select`, { planId: 'pl-1' }));
    ok(await call(O, 'POST', `/projects/${pid}/configure`, { category: 'stairs', itemId: 'stairs-regular', confirm: true }));
    ok(await call(O, 'POST', '/prices', { kind: 'plan', id: 'pl-1', priceCents: 60_000_000, specSheetRef: 'TEST spec' }));
    ok(await call(O, 'POST', `/projects/${pid}/structure`, { system: 'stick_built' }));
    ok(await call(O, 'POST', `/projects/${pid}/approve`, {}));
    const pkg = ok(await call(O, 'POST', `/projects/${pid}/permit-package`, {}));
    assert.equal(pkg.municipalityId, 'city-of-tampa');
    assert.deepEqual(Object.keys(pkg.required).sort(), ['floor_plans', 'site_plan', 'structural_wind_design'], 'package assembled from the loaded Tampa checklist');

    // (b) The signed-in command returns the REAL desk read.
    const ans = ok(await call(O, 'POST', '/permitting/agent/command', { text: WATCHDOG_Q }));
    assert.equal(ans.desk.packages.length, 1, 'one package on this tenant’s desk');
    assert.deepEqual(ans.desk.packages[0].documents.missing.sort(), ['floor_plans', 'site_plan', 'structural_wind_design'], 'missing items from the real package record');
    assert.match(ans.reply, /city-of-tampa/, 'the package jurisdiction is named');
    assert.match(ans.reply, /0 of 3 documents attached — missing: site plan, floor plans, structural wind design/, 'missing documents named in the reply');
    assert.match(ans.reply, /site plan, floor plans, structural wind design/, 'jurisdiction checklist rides along');

    // Attach one document through module 09's own route — the flag moves.
    const f = ok(await call(O, 'POST', '/files', undefined, { data: Buffer.from('DOC site_plan'), type: 'application/pdf', headers: { 'x-file-name': 'site_plan.pdf' } }));
    ok(await call(O, 'POST', `/projects/${pid}/permit-package/attach`, { doc: 'site_plan', sha256: f.sha256 }));
    const ans2 = ok(await call(O, 'POST', '/permitting/agent/command', { text: 'What is missing from my package?' }));
    assert.deepEqual(ans2.desk.packages[0].documents.missing.sort(), ['floor_plans', 'structural_wind_design'], 'the attached document leaves the missing list');
    assert.match(ans2.reply, /1 of 3 documents attached — missing: floor plans, structural wind design/);

    // (c) Message for the record: propose -> confirm only.
    const thread0 = ok(await call(O, 'GET', `/projects/${pid}/permit-messages`));
    assert.equal(thread0.messages.length, 0, 'thread starts empty');
    const prop = ok(await call(O, 'POST', '/permitting/agent/command', { text: 'Post a message: Corrections are filed with the city' }));
    assert.equal(prop.needsConfirmation, true);
    assert.equal(prop.sent, false);
    assert.ok(prop.proposalId);
    assert.equal(ok(await call(O, 'GET', `/projects/${pid}/permit-messages`)).messages.length, 0, 'propose posts NOTHING to the thread');
    const conf = ok(await call(O, 'POST', `/permitting/agent/proposals/${prop.proposalId}/confirm`, {}));
    assert.equal(conf.confirmed, true);
    const thread1 = ok(await call(O, 'GET', `/projects/${pid}/permit-messages`));
    assert.equal(thread1.messages.length, 1, 'confirm posts the message on the permit record');
    assert.equal(thread1.messages[0].text, 'Corrections are filed with the city');
    assert.equal((await call(O, 'POST', `/permitting/agent/proposals/${prop.proposalId}/confirm`, {})).status, 409, 'no double post');
  } finally {
    a.server.close(); a.db.close();
    if (saved === undefined) delete process.env.CP_SITE_MODE; else process.env.CP_SITE_MODE = saved;
  }
});
