// The Brain's team: agents propose, people decide; the simulator runs the whole platform
// in a sealed process and leaves a file; the learner turns repeats into lessons.
// (Ported from the v7.1 package, Dec 1 2026 integration, adapted to the live spine:
// the anchor lives in spine_lots/spine_ledger here, not budget_anchors.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { seedDemo } from '../src/demo.ts';
import { AGENTS, dueAgents, insertFindings, runAgent } from '../src/brain/team.ts';
import { scenarioFor } from '../src/brain/sim-run.ts';

const ADMIN = 'test-admin-key-0123456789';
const agent = (id: string) => AGENTS.find((a) => a.id === id)!;

async function boot() {
  const dir = mkdtempSync(join(tmpdir(), 'cph-brain-'));
  const a = createApp({ dbPath: join(dir, 'db'), blobDir: join(dir, 'b'), adminKey: ADMIN });
  await new Promise<void>((r) => a.server.listen(0, r));
  const base = `http://127.0.0.1:${(a.server.address() as AddressInfo).port}/api/v1`;
  const call = async (key: string, m: string, p: string, b?: unknown) => {
    const res = await fetch(base + p, { method: m, headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined });
    return { status: res.status, json: (await res.json()) as any };
  };
  return { a, dir, call, close: () => { a.server.close(); a.db.close(); } };
}

test('ten agents, one rule: they propose, a named person decides', async () => {
  assert.equal(AGENTS.length, 10);
  assert.deepEqual(AGENTS.find((a) => a.id === 'simulator')!.everyMinutes, 10);
  const { a, call, close } = await boot();
  try {
    assert.equal(dueAgents(a.db).length, 10, 'nothing has run yet: all due');
    // Miguel's decisions are seeded at boot, so a fresh database starts with them
    assert.equal((a.db.prepare("SELECT value FROM brain_settings WHERE key = 'stall_days'").get() as any).value, '15,30,45');
    assert.equal((a.db.prepare("SELECT value FROM brain_settings WHERE key = 'receipt_channels'").get() as any).value, 'portal');
    // Miguel confirmed the notice-chase wait himself (Dec 1 2026, ~11:08 PM): 2 days, recorded as his decision
    const rnd = a.db.prepare("SELECT value, set_by FROM brain_settings WHERE key = 'receipt_notice_days'").get() as any;
    assert.equal(rnd.value, '2');
    assert.match(rnd.set_by, /Miguel/);
    let r = await runAgent(a.db, agent('stall-watch'));
    assert.match(r.summary, /quiet for 15\+ days/);
    a.db.prepare("DELETE FROM agent_runs WHERE agent = 'stall-watch'").run();
    assert.equal((await call(ADMIN, 'PUT', '/admin/brain/settings/stall_days', { value: 'ten', by: 'Miguel' })).status, 400);
    assert.equal((await call(ADMIN, 'PUT', '/admin/brain/settings/stall_days', { value: '10', by: 'Miguel' })).status < 300, true);
    r = await runAgent(a.db, agent('stall-watch'));
    assert.match(r.summary, /quiet for 10\+ days/);
    assert.equal(dueAgents(a.db).find((x) => x.id === 'stall-watch'), undefined, 'just ran: not due again for a day');

    // findings: one open per signature; closed only by a person, with a reason; never deleted
    assert.equal(insertFindings(a.db, 'test', [{ kind: 'x', severity: 'warn', subject: 's', detail: {}, signature: 'sig-1' }]), 1);
    assert.equal(insertFindings(a.db, 'test', [{ kind: 'x', severity: 'warn', subject: 's', detail: {}, signature: 'sig-1' }]), 0, 'no duplicate while open');
    const open = (await call(ADMIN, 'GET', '/admin/brain/findings')).json;
    const f = open.find((x: any) => x.kind === 'x');
    assert.equal((await call(ADMIN, 'POST', `/admin/brain/findings/${f.id}/resolve`, { decision: 'accepted', by: 'agent:learner', reason: 'auto' })).status, 403);
    assert.equal((await call(ADMIN, 'POST', `/admin/brain/findings/${f.id}/resolve`, { decision: 'accepted', by: 'Miguel' })).status, 400);
    assert.equal((await call(ADMIN, 'POST', `/admin/brain/findings/${f.id}/resolve`, { decision: 'accepted', by: 'Miguel', reason: 'Checked, fixed in the pack' })).status < 300, true);
    assert.throws(() => a.db.prepare('DELETE FROM agent_findings').run(), /never delete/);
    assert.throws(() => a.db.prepare("UPDATE agent_findings SET status = 'open'").run(), /closed once/);

    // learner: three of the same → a lesson that says where the fix belongs
    for (let i = 0; i < 3; i++) a.db.prepare("INSERT INTO agent_findings (id, agent, kind, severity, subject, detail_json, signature, status, created_at) VALUES (?,?,?,?,?,?,?,?,?)")
      .run(`f-sim-${i}`, 'simulator', 'sim_failure', 'block', 'draw 40%', '{"expected":"ok"}', 'sig-sim', i === 2 ? 'open' : 'dismissed', new Date().toISOString());
    a.db.prepare("UPDATE agent_findings SET resolved_by = 'x', resolution = 'y' WHERE 0").run();
    r = await runAgent(a.db, agent('learner'));
    const lesson = a.db.prepare("SELECT * FROM brain_lessons WHERE signature = 'sig-sim'").get() as any;
    assert.equal(lesson.count, 3);
    const rec = (await call(ADMIN, 'GET', '/admin/brain/findings')).json.find((x: any) => x.kind === 'recurring_problem');
    assert.ok(rec && /developer fixes the code/.test(rec.detail.where));

    // the desk shows every agent with its job, last run and next due
    const st = (await call(ADMIN, 'GET', '/admin/brain')).json;
    assert.equal(st.agents.length, 10);
    assert.ok(st.agents.find((x: any) => x.id === 'learner').lastRun);
    assert.match(st.rule, /People decide/);
    assert.equal((await call(seedDemo(a.db).ownerKey, 'GET', '/admin/brain')).status, 403, 'admin only');
  } finally { close(); }
});

test('code watcher: the cited text changes → the rule is flagged for re-check on every lookup', async () => {
  const { a, close } = await boot();
  try {
    const excerpt = 'TEST FIXTURE. AR district. Front yard 50 feet; side yard 25 feet; rear yard 50 feet. Maximum height 50 feet, two stories. Lot coverage 25 percent. Single-family detached dwelling permitted.';
    a.db.prepare(`INSERT INTO land_rules (id, municipality_id, code, json, citation_url, excerpt, source_as_of, status, grounding_json, proposed_by, proposed_at, reviewed_by, reviewer_credential, reviewed_at)
      VALUES ('rule-1','hillsborough-unincorporated','AR','{}','https://example.gov/code',?, '2026-12-01','verified','[]','agent:x','2026-12-01','Ana','AICP','2026-12-01')`).run(excerpt);
    a.db.prepare("INSERT OR REPLACE INTO zoning_districts (municipality_id, code, json, source, source_as_of) VALUES ('hillsborough-unincorporated','AR','{}','https://example.gov/code (verified by Ana)','2026-12-01')").run();
    const same = `<html><body><p>${excerpt.replace('TEST FIXTURE. ', '')}</p></body></html>`;
    let r = await runAgent(a.db, agent('code-watch'), { fetchText: async () => same });
    assert.match(r.summary, /1 unchanged/);
    const { rulesStatus } = await import('../src/modules/land-providers/registry.ts');
    assert.equal(rulesStatus(a.db, 'hillsborough-unincorporated', 'AR').recheck, undefined);
    r = await runAgent(a.db, agent('code-watch'), { fetchText: async () => same.replace('rear yard 50 feet', 'rear yard 40 feet') });
    assert.equal(r.newFindings, 1);
    const st = rulesStatus(a.db, 'hillsborough-unincorporated', 'AR');
    assert.equal(st.recheck, true);
    assert.match(st.note, /changed since sign-off/);
    r = await runAgent(a.db, agent('code-watch'), { fetchText: async () => { throw new Error('timeout'); } });
    assert.match(r.summary, /0 unchanged/);
  } finally { close(); }
});

test('simulator: a sealed run of the whole platform, one file per run, surprises become findings', { timeout: 120_000 }, async () => {
  const { a, dir, close } = await boot();
  try {
    // scenarios are reproducible from the seed
    assert.deepEqual(scenarioFor(42), scenarioFor(42));
    const simDir = join(dir, 'sim');
    const r = await runAgent(a.db, agent('simulator'), { simDir });
    assert.equal(r.status, 'ok', r.summary);
    const row = a.db.prepare('SELECT * FROM sim_runs').get() as any;
    assert.ok(row && existsSync(row.file), 'the run left its file');
    const file = JSON.parse(readFileSync(row.file, 'utf8'));
    assert.ok(file.log.length >= 40, `walked the whole journey (${file.log.length} steps)`);
    assert.equal(row.failed, 0, JSON.stringify(file.failures));
    assert.ok(file.log.some((s: any) => /certificate of occupancy/.test(s.step)));
    assert.equal(process.env.SMARTLEND_CHANNEL_ENABLED, undefined, 'the run never opened the live lender channel');
    assert.equal((a.db.prepare('SELECT COUNT(*) n FROM projects').get() as any).n, 0, 'no synthetic lot ever lands in the real database');
  } finally { close(); }
});

test('Miguel’s launch decisions: Issues Box off for the public; anchor_immutable and prepaid_never_drawn in the database', async () => {
  delete process.env.CP_ISSUES_BOX;
  const { a, call, close } = await boot();
  try {
    const { ownerKey: O } = seedDemo(a.db);
    await call(O, 'POST', '/consents', { consentKey: 'platform_terms', version: '2026-11-29' });
    const staff = (await call(O, 'POST', '/accounts', { email: 'crew@cp.demo', role: 'builder_staff', name: 'Crew' })).json;
    await call(staff.apiKey, 'POST', '/consents', { consentKey: 'platform_terms', version: '2026-11-29' });
    assert.equal((await call(staff.apiKey, 'POST', '/issues', { title: 'x', detail: 'y' })).status, 404, 'not open to the public or staff');
    assert.equal((await call(staff.apiKey, 'GET', '/me')).json.issuesBox, false);
    assert.ok((await call(O, 'POST', '/issues', { title: 'Render shows old stairs', detail: 'stale render' })).status < 300, 'company admin can report');
    assert.equal((await call(O, 'GET', '/me')).json.issuesBox, true);
    process.env.CP_ISSUES_BOX = 'public';
    assert.ok((await call(staff.apiKey, 'POST', '/issues', { title: 'x', detail: 'y' })).status < 300, 'the switch opens it');
    delete process.env.CP_ISSUES_BOX;

    const trig = (a.db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name IN ('anchor_immutable','prepaid_never_drawn') ORDER BY name").all() as any[]).map((r) => r.name);
    assert.deepEqual(trig, ['anchor_immutable', 'prepaid_never_drawn']);
    // Live's anchor_immutable guards the spine lot's freeze stamp (the ledger itself is append-only).
    a.db.prepare(`INSERT INTO spine_lots (id, tenant_id, project_id, account_id, json, created_at, updated_at)
      VALUES ('lot-t','t','p1',NULL, json('{"anchorFrozenAt":"2026-12-01T00:00:00.000Z","anchorFreeze":{"loanApprovedAt":"a","lotPurchasedAt":"b"}}'), 'now','now')`).run();
    assert.throws(() => a.db.prepare("UPDATE spine_lots SET json = json_set(json, '$.anchorFrozenAt', 'tampered') WHERE id = 'lot-t'").run(), /frozen forever/);
    a.db.prepare("UPDATE spine_lots SET json = json_set(json, '$.stage', 'build') WHERE id = 'lot-t'").run(); // unrelated fields still move after the freeze
    a.db.prepare(`INSERT INTO lend_loans (id, application_id, lender_tenant_id, builder_tenant_id, project_id, json, state, created_at)
      VALUES ('l1','a','lt','bt','p1', json('{"budget":{"ARCH":2000000,"SHELL":1000000},"prepaidByLine":{"ARCH":2000000},"drawnByLine":{"ARCH":0,"SHELL":0}}'), 'ACTIVE', 'now')`).run();
    a.db.prepare("UPDATE lend_loans SET json = json_set(json, '$.drawnByLine.SHELL', 400000) WHERE id = 'l1'").run();
    assert.throws(() => a.db.prepare("UPDATE lend_loans SET json = json_set(json, '$.drawnByLine.ARCH', 500000) WHERE id = 'l1'").run(), /paid up front/);
  } finally { close(); }
});

test('stall steps 15 / 30 / 45 days and unconfirmed crew notices', async () => {
  const { a, close } = await boot();
  try {
    seedDemo(a.db);
    const ago = (d: number) => new Date(Date.now() - d * 864e5).toISOString();
    for (const [id, days] of [['job-12', 12], ['job-16', 16], ['job-31', 31], ['job-46', 46]] as const) {
      a.db.prepare("INSERT INTO projects (id, tenant_id, status, json, updated_at) VALUES (?, 'coastal-pointe', 'approved', '{}', ?)").run(id, ago(days));
      a.db.prepare("INSERT INTO permit_packages (id, tenant_id, project_id, json, updated_at) VALUES (?, 'coastal-pointe', ?, '{\"status\":\"issued\"}', ?)").run(`pk-${id}`, id, ago(days));
    }
    a.db.prepare("INSERT INTO outbox (id, tenant_id, project_id, kind, to_addr, subject, body, dedupe_key, status, created_at) VALUES ('m1','coastal-pointe','job-12','moved','crew@x','New date','b','d1','in_portal',?)").run(ago(3));
    a.db.prepare("INSERT INTO outbox (id, tenant_id, project_id, kind, to_addr, subject, body, dedupe_key, status, created_at) VALUES ('m2','coastal-pointe','job-12','moved','crew@x','New date','b','d2','in_portal',?)").run(ago(3));
    a.db.prepare("INSERT INTO message_receipts (msg_id, confirmed_by, via, confirmed_at) VALUES ('m2','Luis','portal',?)").run(ago(2));
    await runAgent(a.db, agent('stall-watch'));
    const f = a.db.prepare("SELECT kind, severity, subject FROM agent_findings WHERE agent = 'stall-watch' ORDER BY subject").all() as any[];
    const by = (s: string) => f.filter((x) => x.subject.startsWith(s)).map((x) => `${x.kind}/${x.severity}`);
    assert.deepEqual(by('job-12 '), ['notice_unconfirmed/warn'], 'm1 unconfirmed for 3 days; m2 confirmed');
    assert.deepEqual(f.filter((x) => x.subject === 'job-12').length, 0, '12 quiet days: fine');
    assert.deepEqual(by('job-16'), ['job_stalled/warn']);
    assert.deepEqual(by('job-31'), ['job_escalated/warn']);
    assert.deepEqual(by('job-46'), ['job_critical/block']);
    assert.throws(() => a.db.prepare("UPDATE message_receipts SET confirmed_by = 'x'").run(), /not changed/);
    assert.throws(() => a.db.prepare("DELETE FROM message_receipts").run(), /not deleted/);
  } finally { close(); }
});

test('watchdog: a quiet worker or a dead agent turns the pulse red', async () => {
  const { a, call, close } = await boot();
  try {
    const { brainHealth, beat } = await import('../src/brain/team.ts');
    let h = brainHealth(a.db);
    assert.equal(h.worker, 'DOWN'); assert.equal(h.alive, 0, 'nothing ever ran: all dead');
    let p = await call('', 'GET', '/brain/pulse');
    assert.equal(p.status, 503);
    // the worker beats and every agent runs once
    beat(a.db, 123, new Date().toISOString());
    for (const ag of AGENTS.filter((x) => x.id !== 'simulator')) await runAgent(a.db, ag);
    a.db.prepare("INSERT INTO agent_runs (agent, started_at, finished_at, status, summary) VALUES ('simulator', ?, ?, 'ok', 'seed 1: 60/60')").run(new Date().toISOString(), new Date().toISOString());
    h = brainHealth(a.db);
    assert.equal(h.ok, true, JSON.stringify(h.notWorking));
    p = await call('', 'GET', '/brain/pulse');
    assert.equal(p.status, 200); assert.equal(p.json.alive, 10);
    // 31 minutes later: the simulator (every 10 min) is dead, the worker pulse is stale
    h = brainHealth(a.db, Date.now() + 31 * 60_000);
    assert.equal(h.worker, 'DOWN');
    assert.deepEqual(h.notWorking.map((x: any) => `${x.id}:${x.state}`), ['simulator:DEAD']);
    // 25 minutes later: simulator LATE, not yet dead
    assert.equal(brainHealth(a.db, Date.now() + 25 * 60_000).notWorking[0].state, 'LATE');
  } finally { close(); }
});
