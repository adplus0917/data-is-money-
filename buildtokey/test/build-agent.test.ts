// AGENT TOOLS — BUILD (Dec 4, 2026): the in-page Build agent runs over the
// REAL Build board APIs. (a) Public brain-chat on /build with the watchdog's
// counts/stalls question answers AS the Build agent (hub "build", the real
// board + 15/30/45 stall ladder named) with the honest signed-out fallback —
// never the generic guide, never invented counts. (b) Signed in,
// POST /build/agent/command returns the REAL board read (module 61's
// buildBoardRead over work orders / purchase orders / bills + Brain stall
// findings): the counts in its reply equal the read, a seeded stall finding
// is named, and job search finds the job. (c) A schedule shift is
// propose -> confirm: the command moves NOTHING, only
// POST /build/agent/proposals/:id/confirm calls module 11's shiftSchedule;
// second confirm 409; signed-out command 401.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { seedDemo } from '../src/demo.ts';
import { buildBoardAnswer, parseBuildShift } from '../src/modules/61-build-ops.ts';

const ADMIN = 'test-admin-key-0123456789';
const V = '2026-11-29';
const WATCHDOG_Q = 'What jobs are stalled and what are the current activity counts?';

test('build agent: real board counts/stalls, job search, schedule shift propose -> confirm', async () => {
  assert.deepEqual(parseBuildShift('Shift the schedule by 5 workdays — rain'), { workdays: 5, reason: 'Shift the schedule by 5 workdays — rain' });
  assert.equal(parseBuildShift("We're behind a week because of rain")?.workdays, 5);
  assert.equal(parseBuildShift(WATCHDOG_Q), null);
  assert.match(buildBoardAnswer({ jobs: [], totals: { received: 0, todo: 0, pending: 0, complete: 0, late: 0, cancelled: 0, jobs: 0 }, stalls: { stalled: 0, escalated: 0, critical: 0 } }), /no jobs are stalled/);

  const saved = process.env.CP_SITE_MODE;
  process.env.CP_SITE_MODE = 'public';
  const dir = mkdtempSync(join(tmpdir(), 'btk-build-agent-'));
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
    // (a) The watchdog's exact failing question, both page spellings.
    for (const page of ['build']) {
      const chat = ok(await call(null, 'POST', '/public/brain-chat', { question: WATCHDOG_Q, page, path: '/build' }));
      assert.equal(chat.hub, 'build', 'hub is the page’s own agent');
      assert.match(chat.answer, /Build agent/);
      assert.match(chat.answer, /15 days \(stalled\), 30 days \(escalated\) or 45 days \(critical\)/, 'the real stall ladder');
      assert.match(chat.answer, /will not invent counts/, 'honest signed-out fallback — no invented counts');
      assert.match(chat.answer, /Sign in/, 'signed-out fallback names the signed-in path');
      assert.doesNotMatch(chat.answer, /photo and 360 evidence is locked to the lot/, 'not the generic guide');
    }
    // The watchdog's exact call shape (page only, no path) also lands on the Build agent.
    const chat2 = ok(await call(null, 'POST', '/public/brain-chat', { question: WATCHDOG_Q, page: 'build' }));
    assert.equal(chat2.hub, 'build', 'page-only brain-chat still answers as the Build agent');
    assert.match(chat2.answer, /will not invent counts/);
    // Signed-out command refused — no fake board, no fake shift.
    assert.equal((await call(null, 'POST', '/build/agent/command', { text: WATCHDOG_Q })).status, 401, 'signed-out command refused');

    // Seed a builder, one job, one open bill (Pending Approval on the board).
    const { ownerKey: O } = seedDemo(a.db);
    const agree = async (key: string) => ok(await call(key, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));
    await agree(O);
    const p = ok(await call(O, 'POST', '/projects', { budgetCents: 100_000_000, area: 'south-tampa', contact: { name: 'BuildAgent Buyer ZQ', email: 'b@x.com', phone: '1' } }));
    const pid = p.project.id;
    ok(await call(O, 'POST', `/projects/${pid}/bills`, { vendor: 'Window Co', costCode: 'WIN', invoiceNo: 'W1', amountCents: 1_000_000, invoiceDate: '2026-12-01' }));
    // Approve the job (the back end starts at signing — module 11's gate),
    // through the same flow the sibling suites use.
    ok(await call(O, 'POST', `/projects/${pid}/select`, { parcelId: 'p-a' }));
    ok(await call(O, 'POST', `/projects/${pid}/select`, { planId: 'pl-1' }));
    ok(await call(O, 'POST', `/projects/${pid}/configure`, { category: 'stairs', itemId: 'stairs-regular', confirm: true }));
    ok(await call(O, 'POST', '/prices', { kind: 'plan', id: 'pl-1', priceCents: 60_000_000, specSheetRef: 'TEST spec' }));
    ok(await call(O, 'POST', `/projects/${pid}/structure`, { system: 'stick_built' }));
    ok(await call(O, 'POST', `/projects/${pid}/approve`, {}));
    // A real schedule on the job (own template, every duration set).
    const tpl = ok(await call(O, 'POST', '/schedule-templates', { name: 'BuildAgent', tasks: [{ key: 'foundation', name: 'Foundation', durationDays: 5 }, { key: 'roof', name: 'Roof', durationDays: 3, dependsOn: ['foundation'] }] }));
    const sch0 = ok(await call(O, 'POST', `/projects/${pid}/schedule`, { templateId: tpl.id, startDate: '2027-01-04' }));
    // A real open stall finding on the job, as the Brain's stall watcher files it.
    a.db.prepare("INSERT INTO agent_findings (id, agent, kind, severity, subject, detail_json, signature, status, created_at) VALUES ('find-zq','stall-watch','job_stalled','warn',?,?,'sig-zq','open','2026-12-04T00:00:00Z')").run(pid, JSON.stringify({ quietDays: 17, step: '1 of 3', threshold: 15 }));

    // (b) The signed-in command returns the REAL board read.
    const ans = ok(await call(O, 'POST', '/build/agent/command', { text: WATCHDOG_Q }));
    assert.equal(ans.board.totals.jobs, 1, 'one job on this tenant’s board');
    assert.equal(ans.board.totals.pending, 1, 'the open bill is the one Pending Approval count');
    assert.equal(ans.board.stalls.stalled, 1, 'the seeded stall finding is counted');
    assert.match(ans.reply, /1 job on your record/);
    assert.match(ans.reply, /1 pending approval/, 'reply counts equal the read');
    assert.match(ans.reply, /BuildAgent Buyer ZQ \(stalled, quiet 17 days\)/, 'the stalled job is named from the finding');
    // Job search over the same read.
    const srch = ok(await call(O, 'POST', '/build/agent/command', { text: 'Search BuildAgent Buyer ZQ' }));
    assert.match(srch.reply, /Jobs matching "BuildAgent Buyer ZQ": BuildAgent Buyer ZQ/, 'job search finds the job by name');
    assert.match(srch.reply, /1 pending approval/, 'the found job carries its real counts');

    // (c) Schedule shift: propose -> confirm only.
    const prop = ok(await call(O, 'POST', '/build/agent/command', { text: 'Shift the schedule by 5 workdays — rain delay', projectId: pid }));
    assert.equal(prop.needsConfirmation, true);
    assert.equal(prop.sent, false);
    assert.ok(prop.proposalId);
    const mid = ok(await call(O, 'GET', `/projects/${pid}/schedule`));
    assert.equal(mid.finish, sch0.finish, 'propose moves NOTHING on the schedule');
    const conf = ok(await call(O, 'POST', `/build/agent/proposals/${prop.proposalId}/confirm`, {}));
    assert.equal(conf.confirmed, true);
    assert.equal(conf.shiftedWorkdays, 5);
    assert.notEqual(conf.finishAfter, conf.finishBefore, 'confirm moves the finish');
    const after = ok(await call(O, 'GET', `/projects/${pid}/schedule`));
    assert.equal(after.finish, conf.finishAfter, 'the schedule on the record is the confirmed one');
    assert.equal((await call(O, 'POST', `/build/agent/proposals/${prop.proposalId}/confirm`, {})).status, 409, 'no double shift');
  } finally {
    a.server.close(); a.db.close();
    if (saved === undefined) delete process.env.CP_SITE_MODE; else process.env.CP_SITE_MODE = saved;
  }
});
