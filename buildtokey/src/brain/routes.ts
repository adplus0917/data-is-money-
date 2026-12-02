// The Brain's desk (platform admin): what every agent is doing, what it found, what the
// simulations show, and what the Brain has learned. People close findings here — by name, with a reason.

import { all, one, run } from '../core/db.ts';
import { App, HttpError, bad, need, now, requireFields } from '../core/http.ts';
import { AGENTS, brainHealth, brainStatus, runAgent, setSetting } from './team.ts';

const SETTINGS: Record<string, (v: string) => boolean> = {
  stall_days: (v) => /^\d{1,3}(,\d{1,3}){0,2}$/.test(v) && v.split(',').map(Number).every((n, i, a) => n > 0 && (i === 0 || n > a[i - 1])), // Miguel's ladder: 15,20,30
  receipt_channels: (v) => /^(portal)(,(text|email))*$/.test(v),              // Miguel's call: where receipt confirmations go
  receipt_notice_days: (v) => /^\d{1,3}$/.test(v) && Number(v) > 0,           // Miguel's call (confirmed Dec 1 2026): days before an unreceipted crew notice counts as unconfirmed
};

export function mount(app: App) {
  app.get('/admin/brain', 'admin', (c) => brainStatus(c.db));
  // Who is actually working right now — green, late, dead, error — with the last thing each one did.
  app.get('/admin/brain/health', 'admin', (c) => brainHealth(c.db));
  // For an outside uptime monitor (it texts Miguel): 200 when every agent is alive, 503 when not.
  // Public on purpose and says nothing private: just counts.
  app.get('/brain/pulse', 'public', (c) => {
    const h = brainHealth(c.db);
    const body = { ok: h.ok, worker: h.worker, alive: h.alive, of: h.of };
    if (!h.ok) throw new HttpError(503, `Brain not fully working: worker ${h.worker}, ${h.alive} of ${h.of} agents alive`, body);
    return body;
  });
  app.get('/admin/brain/findings', 'admin', (c) => {
    const st = c.url.searchParams.get('status') ?? 'open';
    return all(c.db, 'SELECT * FROM agent_findings WHERE status = ? ORDER BY CASE severity WHEN \'block\' THEN 0 WHEN \'warn\' THEN 1 ELSE 2 END, created_at DESC LIMIT 500', st)
      .map((f) => ({ id: f.id, agent: f.agent, kind: f.kind, severity: f.severity, subject: f.subject, detail: JSON.parse(f.detail_json), createdAt: f.created_at, status: f.status, resolvedBy: f.resolved_by, resolution: f.resolution }));
  });
  app.post('/admin/brain/findings/:id/resolve', 'admin', (c) => {
    requireFields(c.body, ['decision', 'by', 'reason']);
    if (!['accepted', 'dismissed'].includes(c.body.decision)) throw bad('decision is accepted or dismissed');
    if (/^agent[:\s]/i.test(String(c.body.by))) throw new HttpError(403, 'A person closes a finding, never an agent');
    const f = need(one(c.db, 'SELECT status FROM agent_findings WHERE id = ?', c.params[0]), 'Finding');
    if (f.status !== 'open') throw new HttpError(409, `Finding is already ${f.status}`);
    run(c.db, 'UPDATE agent_findings SET status = ?, resolved_by = ?, resolution = ?, resolved_at = ? WHERE id = ?', c.body.decision, String(c.body.by), String(c.body.reason), now(), c.params[0]);
    return { id: c.params[0], status: c.body.decision };
  });
  app.post('/admin/brain/lessons/:signature/fixed', 'admin', (c) => {
    requireFields(c.body, ['by', 'note']);
    need(one(c.db, 'SELECT 1 FROM brain_lessons WHERE signature = ?', c.params[0]), 'Lesson');
    run(c.db, "UPDATE brain_lessons SET status = 'fixed', fixed_by = ?, fixed_note = ? WHERE signature = ?", String(c.body.by), String(c.body.note), c.params[0]);
    return { signature: c.params[0], status: 'fixed', note: 'If it happens again, the learner reopens it' };
  });
  app.post('/admin/brain/agents/:id/run', 'admin', async (c) => {
    const a = AGENTS.find((x) => x.id === c.params[0]);
    if (!a) throw new HttpError(404, 'Agent not found');
    return runAgent(c.db, a);
  });
  app.get('/admin/brain/sims', 'admin', (c) => {
    const failed = c.url.searchParams.get('failed') === '1';
    return all(c.db, `SELECT id, seed, scenario_json, finished_at, steps, passed, failed, file, failures_json FROM sim_runs ${failed ? 'WHERE failed > 0' : ''} ORDER BY finished_at DESC LIMIT 200`)
      .map((r) => ({ id: r.id, seed: r.seed, scenario: JSON.parse(r.scenario_json), finishedAt: r.finished_at, steps: r.steps, passed: r.passed, failed: r.failed, file: r.file, failures: JSON.parse(r.failures_json) }));
  });
  app.get('/admin/brain/settings', 'admin', (c) => all(c.db, 'SELECT * FROM brain_settings'));
  app.put('/admin/brain/settings/:key', 'admin', (c) => {
    const check = SETTINGS[c.params[0]];
    if (!check) throw bad(`Unknown setting. Known: ${Object.keys(SETTINGS).join(', ')}`);
    requireFields(c.body, ['value', 'by']);
    if (!check(String(c.body.value))) throw bad(`Not a valid value for ${c.params[0]}`);
    setSetting(c.db, c.params[0], String(c.body.value), String(c.body.by));
    return { key: c.params[0], value: String(c.body.value) };
  });
}
