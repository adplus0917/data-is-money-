// The Brain's team — 10 agents that watch, test and learn around the clock.
//
// Where the Brain lives: inside the platform's own database (agent_runs, agent_findings,
// brain_lessons, sim_runs, brain_observations). The worker process (src/worker.ts) wakes every
// minute and runs whichever agents are due. Everything they find becomes a FINDING that a named
// person accepts or dismisses. The hard rule holds: an agent never writes a price, a rule, a
// draw, a stage or a verification — it proposes, people decide.
//
//   1  code-watch           daily   cited code text still says what the signed-off rule pack says?
//   2  flood-watch          daily   flood zone changed on an active parcel (new FEMA map, LOMR)?
//   3  jurisdiction-watch   weekly  annexation: a different place now zones the parcel?
//   4  enforcement-watch    daily   new open code-enforcement cases on an active parcel?
//   5  source-health        6 h     every land source still answering?
//   6  gap-ranker           daily   which missing rules/sources do real searches hit most?
//   7  draw-auditor         hourly  draws vs the frozen anchor: prepaid lines, overruns
//   8  stall-watch          daily   jobs with no field evidence for N quiet days (N = Miguel's)
//   9  simulator            10 min  one synthetic lot through the whole platform, file kept
//  10  learner              hourly  groups every finding and failure by signature; repeats → lesson

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { all, one, run, type DB } from '../core/db.ts';
import { newId, now } from '../core/http.ts';
import { landIntel, listSources, LAYERS } from '../modules/land-providers/registry.ts';
// INTEGRATION NOTE (Dec 1 2026): this file came from the v7.1 package. Two adaptations
// for the live line, both preserving Miguel's rulings as implemented in the spine:
//  (1) the draw auditor reads the LIVE anchor — the loan's locked budget (module 39) plus
//      the lot record's settled-pre-permit list (spine) — instead of the package's
//      src/core/anchor.ts, which does not exist here; the spine's freeze timing
//      (loan approval + lot purchase) is untouched.
//  (2) the stall watcher files findings at Miguel's 15/30/45 steps (job_stalled /
//      job_escalated / job_critical) and chases crew notices with no portal receipt
//      (the receipts package ported from v7.2, Dec 1 2026 second integration). The
//      spine's in-loop stallStateFor still blocks a stalled job's move/pay — these
//      findings never replace or weaken it; they are the Brain's advisory copy.
// Receipts: the 'portal' seed below is Miguel's recorded decision; module 31's
// flushOutbox obeys the desk setting, and the spine's assertReceiptChannel(),
// which throws receipts_portal_only for any other channel, still hard-gates the loop.

export interface Finding { kind: string; severity: 'info' | 'warn' | 'block'; subject: string; detail: Record<string, unknown>; signature?: string }
export interface AgentCtx { db: DB; simDir: string; fetchText: (url: string) => Promise<string> }
export interface Agent { id: string; name: string; job: string; everyMinutes: number; run(ctx: AgentCtx): Promise<{ summary: string; findings: Finding[] }> }

const sig = (...parts: unknown[]) => createHash('sha256').update(parts.map(String).join('|')).digest('hex').slice(0, 16);
// Miguel's decisions (Dec 1 2026), written at boot so a fresh database starts with them.
// INSERT OR IGNORE: a later change on the Brain desk is never overwritten by a restart.
export const BRAIN_DEFAULTS: Record<string, string> = { stall_days: '15,30,45', receipt_channels: 'portal', receipt_notice_days: '2' };
// stall_days is Miguel's ladder (standardized Dec 2 2026 on his recorded
// 15/30/45 ruling; the Dec 1 seed ran 15/20/30): 15 = stalled, 30 = escalated,
// 45 = critical — the same three steps the spine enforces inside the pay loop.
// receipt_notice_days: how long the Brain waits for a portal receipt on a crew notice
// (module 31's moved / due_tomorrow / no_show outbox kinds) before the notice counts as
// unconfirmed. The v7.2 package carried it as "platform default — Miguel to confirm";
// Miguel CONFIRMED 2 days on Dec 1 2026 (~11:08 PM ET) — it is his decision, seeded as such.
export function seedBrainDefaults(db: DB) {
  for (const [k, v] of Object.entries(BRAIN_DEFAULTS))
    run(db, 'INSERT OR IGNORE INTO brain_settings (key, value, set_by, set_at) VALUES (?,?,?,?)', k, v, 'Miguel (decided Dec 1 2026)', now());
  // One-time standardization (Miguel, Dec 2 2026): a database still carrying
  // the OLD SEEDED ladder '15,20,30' moves to his recorded 15/30/45 ruling.
  // Only the exact old seed value is rewritten — a value anyone set on the
  // Brain desk afterwards is a deliberate edit and is never touched.
  run(db, "UPDATE brain_settings SET value = '15,30,45', set_by = 'Miguel (standardized Dec 2 2026)' WHERE key = 'stall_days' AND value = '15,20,30'");
}
export const setting = (db: DB, key: string) => one(db, 'SELECT value FROM brain_settings WHERE key = ?', key)?.value ?? null;
export function setSetting(db: DB, key: string, value: string, by: string) {
  run(db, 'INSERT INTO brain_settings (key, value, set_by, set_at) VALUES (?,?,?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, set_by = excluded.set_by, set_at = excluded.set_at', key, value, by, now());
}

// Parcels on the platform that carry a land lookup — the ones worth re-checking.
function activeParcels(db: DB, limit = 200) {
  return all(db, 'SELECT id, json FROM parcels ORDER BY rowid DESC LIMIT ?', limit)
    .map((r) => ({ id: r.id, p: JSON.parse(r.json) }))
    .filter((x) => x.p.intel?.state && x.p.intel?.county && x.p.intel?.parcelId);
}
async function recheck(db: DB, p: any) {
  try { return await landIntel(db, { state: p.intel.state, county: p.intel.county, parcelId: p.intel.parcelId, municipality: p.municipalityId }); }
  catch { return null; } // a source being down is source-health's finding, not a parcel change
}
const plain = (html: string) => html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').toLowerCase();

export const AGENTS: Agent[] = [
  { id: 'code-watch', name: 'Code watcher', everyMinutes: 24 * 60,
    job: 'Re-reads the cited code page for every signed-off rule pack. If the quoted text is gone, the rule is flagged for a reviewer to re-check.',
    async run({ db, fetchText }) {
      const findings: Finding[] = [];
      const rules = all(db, "SELECT id, municipality_id, code, citation_url, excerpt FROM land_rules WHERE status = 'verified'");
      let ok = 0;
      for (const r of rules) {
        let status: 'ok' | 'changed' | 'unreachable' = 'ok', detail = '';
        try {
          const page = plain(await fetchText(r.citation_url));
          const quote = plain(r.excerpt).replace(/^test fixture.*?\. /, '');
          // Every 12-word window of the quote must still be on the page (tolerates layout changes, not text changes).
          const words = quote.split(' ');
          const missing: string[] = [];
          for (let i = 0; i + 12 <= words.length; i += 12) { const w = words.slice(i, i + 12).join(' '); if (!page.includes(w)) missing.push(w); }
          if (missing.length) { status = 'changed'; detail = `Not found on the page any more: "${missing[0]}…"`; }
        } catch (e: any) { status = 'unreachable'; detail = String(e?.message ?? e); }
        run(db, 'INSERT INTO land_rule_watch (rule_id, status, checked_at, detail) VALUES (?,?,?,?) ON CONFLICT(rule_id) DO UPDATE SET status = excluded.status, checked_at = excluded.checked_at, detail = excluded.detail', r.id, status, now(), detail);
        if (status === 'ok') ok++;
        else findings.push({ kind: status === 'changed' ? 'code_text_changed' : 'code_source_unreachable', severity: status === 'changed' ? 'block' : 'warn',
          subject: `${r.municipality_id} ${r.code}`, detail: { ruleId: r.id, citationUrl: r.citation_url, detail }, signature: sig('code', r.id, status) });
      }
      return { summary: `${rules.length} rule packs checked, ${ok} unchanged`, findings };
    } },

  { id: 'flood-watch', name: 'Flood map watcher', everyMinutes: 24 * 60,
    job: 'Re-asks FEMA for every active parcel. A changed flood zone or base flood elevation is flagged before anyone builds on the old answer.',
    async run({ db }) {
      const findings: Finding[] = []; let n = 0;
      for (const { id, p } of activeParcels(db)) {
        const it = await recheck(db, p); if (!it) continue; n++;
        if (it.floodZone && p.floodZone && it.floodZone !== p.floodZone && p.floodZone !== 'UNKNOWN')
          findings.push({ kind: 'flood_zone_changed', severity: 'block', subject: id, detail: { was: p.floodZone, now: it.floodZone, bfeWas: p.baseFloodElevationFt, bfeNow: it.baseFloodElevationFt }, signature: sig('flood', id, it.floodZone) });
      }
      return { summary: `${n} parcels re-checked against the flood map`, findings };
    } },

  { id: 'jurisdiction-watch', name: 'Annexation watcher', everyMinutes: 7 * 24 * 60,
    job: 'Re-computes who zones each active parcel. An annexation means different rules — flagged.',
    async run({ db }) {
      const findings: Finding[] = []; let n = 0;
      for (const { id, p } of activeParcels(db)) {
        const it = await recheck(db, { ...p, municipalityId: null }); if (!it) continue; n++;
        if (it.municipalityId && p.municipalityId && it.municipalityId !== p.municipalityId)
          findings.push({ kind: 'jurisdiction_changed', severity: 'block', subject: id, detail: { was: p.municipalityId, now: it.municipalityId }, signature: sig('juris', id, it.municipalityId) });
      }
      return { summary: `${n} parcels re-checked for annexation`, findings };
    } },

  { id: 'enforcement-watch', name: 'Code-enforcement watcher', everyMinutes: 24 * 60,
    job: 'Re-checks open code-enforcement cases on active parcels; a new case is flagged before walls close.',
    async run({ db }) {
      const findings: Finding[] = []; let n = 0;
      for (const { id, p } of activeParcels(db)) {
        const it = await recheck(db, p); if (!it || it.codeEnforcementOpenCases === null) continue; n++;
        const was = p.intel?.codeEnforcementOpenCases ?? 0;
        if (it.codeEnforcementOpenCases > was)
          findings.push({ kind: 'new_code_case', severity: 'warn', subject: id, detail: { was, now: it.codeEnforcementOpenCases }, signature: sig('ce', id, it.codeEnforcementOpenCases) });
      }
      return { summary: `${n} parcels with a code-enforcement source re-checked`, findings };
    } },

  { id: 'source-health', name: 'Source health', everyMinutes: 6 * 60,
    job: 'Asks every land source a known question. A source that stops answering is flagged so its answers show as errors, never guesses.',
    async run({ db }) {
      const findings: Finding[] = [];
      const probes = activeParcels(db, 20);
      const srcs = listSources(db);
      let answered = 0;
      for (const s of srcs) {
        const probe = probes.find((x) => x.p.intel.state === s.state && (!s.county || x.p.intel.county === s.county));
        if (!probe) continue;
        const it = await recheck(db, probe.p);
        const r = it?.layers.find((l) => l.source === s.label);
        if (r && (r.status === 'found' || r.status === 'none_at_point')) answered++;
        else if (r || !it) findings.push({ kind: 'source_down', severity: 'warn', subject: s.label, detail: { sourceId: s.id, error: r?.error ?? 'lookup failed' }, signature: sig('src', s.id) });
      }
      return { summary: `${srcs.length} sources, ${answered} answered a known parcel`, findings };
    } },

  { id: 'gap-ranker', name: 'Gap ranker', everyMinutes: 24 * 60,
    job: 'Reads the demand queue and proposes the next rule packs and sources to research, busiest first. Proposes work, never numbers.',
    async run({ db }) {
      const gaps = all(db, "SELECT * FROM land_gaps WHERE layer LIKE 'rules:%' OR layer IN ('zoning','parcel','jurisdiction') ORDER BY hits DESC LIMIT 10");
      const findings: Finding[] = gaps
        .filter((g) => !(g.layer.startsWith('rules:') && one(db, "SELECT 1 FROM land_rules WHERE municipality_id = ? AND code = ? AND status IN ('draft','verified')", g.municipality, g.layer.slice(6))))
        .map((g) => ({ kind: 'research_task', severity: 'info' as const, subject: `${g.municipality || g.county + ', ' + g.state}: ${g.layer}`, detail: { hits: g.hits, lastSeen: g.last_seen }, signature: sig('gap', g.state, g.county, g.municipality, g.layer) }));
      return { summary: `${findings.length} research tasks proposed from ${gaps.length} top gaps`, findings };
    } },

  { id: 'draw-auditor', name: 'Draw auditor', everyMinutes: 60,
    job: 'Checks every active loan against its locked budget and the lot record: nothing drawn on a line paid up front (settled pre-permit), nothing drawn past a line.',
    async run({ db }) {
      const findings: Finding[] = [];
      const loans = all(db, "SELECT id, project_id, json FROM lend_loans WHERE state = 'ACTIVE'");
      for (const l of loans) {
        const d = JSON.parse(l.json);
        // The live anchor: the project's spine lot record (module 42). A loan with no
        // lot record has no anchor — flagged. Prepaid = the lot's settled pre-permit
        // costs (ruling 3), matched to loan lines the same way the spine's draw check
        // matches them (line id, description or task key).
        const lotRow = one(db, 'SELECT json FROM spine_lots WHERE project_id = ? ORDER BY created_at DESC LIMIT 1', l.project_id);
        if (!lotRow) { findings.push({ kind: 'loan_without_anchor', severity: 'block', subject: l.id, detail: { projectId: l.project_id }, signature: sig('noanchor', l.id) }); continue; }
        const settled = (JSON.parse(lotRow.json).settledPrePermit ?? []) as Array<{ lineKey: string; amountCents: number }>;
        for (const [lineId, budget] of Object.entries(d.budget ?? {}) as Array<[string, number]>) {
          const drawn = d.drawnByLine?.[lineId] ?? 0;
          const info = d.lineInfo?.[lineId] ?? {};
          const keys = [lineId, info.description ?? '', info.taskKey ?? ''].map((s) => String(s).toLowerCase());
          const prepaid = settled
            .filter((s) => { const sk = String(s.lineKey).toLowerCase(); return sk.length >= 3 && keys.some((k) => k === sk || k.includes(sk) || sk.includes(k)); })
            .reduce((sum, s) => sum + Number(s.amountCents), 0);
          if (drawn > budget - prepaid)
            findings.push({ kind: 'drawn_past_line', severity: 'block', subject: `${l.id} ${lineId}`, detail: { drawnCents: drawn, lineCents: budget, prepaidCents: prepaid }, signature: sig('overdraw', l.id, lineId) });
        }
      }
      return { summary: `${loans.length} active loans audited against their anchors`, findings };
    } },

  { id: 'stall-watch', name: 'Stall watcher', everyMinutes: 24 * 60,
    job: 'Three steps on quiet jobs (Miguel: 15, 30, 45 days without field evidence): stalled, escalated, critical. Also chases crew notices nobody confirmed in the portal.',
    async run({ db }) {
      const tiers = String(setting(db, 'stall_days') ?? '').split(',').map(Number).filter((n) => n > 0).sort((a, b) => a - b);
      if (!tiers.length) return { summary: 'Waiting for Miguel: stall_days is not set', findings: [{ kind: 'setting_needed', severity: 'info', subject: 'stall_days', detail: { ask: 'How many quiet days before a job is called stalled?' }, signature: sig('setting', 'stall_days') }] };
      const LEVELS = [{ name: 'stalled', severity: 'warn' }, { name: 'escalated', severity: 'warn' }, { name: 'critical', severity: 'block' }] as const;
      // Quiet since the last field evidence; with none yet, since the permit was issued (Day 0).
      const rows = all(db, `SELECT p.id, COALESCE((SELECT MAX(created_at) FROM proofs WHERE project_id = p.id), k.updated_at) AS last FROM projects p
        JOIN permit_packages k ON k.project_id = p.id AND json_extract(k.json,'$.status') = 'issued'
        WHERE p.status = 'approved' AND NOT EXISTS (SELECT 1 FROM certificates_of_occupancy c WHERE c.project_id = p.id)`);
      const findings: Finding[] = [];
      for (const r of rows) {
        const quiet = Math.floor((Date.now() - Date.parse(r.last)) / 864e5);
        const tier = tiers.filter((t) => quiet >= t).length;   // 0 = fine, 1..3 = step reached
        if (!tier) continue;
        const lv = LEVELS[Math.min(tier, LEVELS.length) - 1];
        findings.push({ kind: `job_${lv.name}`, severity: lv.severity, subject: r.id, detail: { quietDays: quiet, step: `${tier} of ${tiers.length}`, threshold: tiers[tier - 1], lastEvidence: r.last }, signature: sig('stall', r.id, tier, String(r.last).slice(0, 10)) });
      }
      const noticeDays = Number(setting(db, 'receipt_notice_days') ?? 2);
      const cutoff = new Date(Date.now() - noticeDays * 864e5).toISOString();
      const unconfirmed = all(db, `SELECT o.id, o.project_id, o.kind, o.to_addr, o.created_at FROM outbox o LEFT JOIN message_receipts r ON r.msg_id = o.id
        WHERE r.msg_id IS NULL AND o.created_at < ? AND o.kind IN ('moved','due_tomorrow','no_show')`, cutoff);
      for (const u of unconfirmed) findings.push({ kind: 'notice_unconfirmed', severity: 'warn', subject: `${u.project_id} ${u.kind}`, detail: { messageId: u.id, to: u.to_addr, sentAt: u.created_at, waitedDays: noticeDays }, signature: sig('receipt', u.id) });
      return { summary: `${rows.length} jobs under construction, ${findings.length - unconfirmed.length} quiet for ${tiers[0]}+ days (steps ${tiers.join('/')}); ${unconfirmed.length} notices unconfirmed after ${noticeDays} days`, findings };
    } },

  { id: 'simulator', name: 'Simulator', everyMinutes: 10,
    job: 'Runs one synthetic lot from land to keys in a sealed copy of the platform, with a new mix of choices each time. Every run leaves a file. Any surprise becomes a finding.',
    async run({ db, simDir }) {
      const seed = Math.floor(Math.random() * 2 ** 31);
      const r = await runSimulation(seed, simDir);
      record(db, r);
      const findings: Finding[] = r.failures.map((f: any) => ({ kind: 'sim_failure', severity: 'block', subject: f.step, detail: { expected: f.expected, got: f.got, seed, file: r.file }, signature: sig('sim', f.step, f.expected, f.gotKind) }));
      return { summary: `seed ${seed}: ${r.passed}/${r.steps} steps as expected`, findings };
    } },

  { id: 'learner', name: 'Learner (the Brain)', everyMinutes: 60,
    job: 'Groups every finding, simulation failure and resolved issue by signature. Anything that happens three times becomes a lesson that names where the fix belongs.',
    async run({ db }) {
      const rows = all(db, "SELECT signature, kind, COUNT(*) n, MIN(created_at) f, MAX(created_at) l, MAX(detail_json) ex FROM agent_findings WHERE kind <> 'recurring_problem' GROUP BY signature, kind");
      const issues = all(db, 'SELECT module, category, COUNT(*) n, MIN(at) f, MAX(at) l FROM issue_resolutions GROUP BY module, category');
      for (const i of issues) rows.push({ signature: sig('issue', i.module, i.category), kind: `issue:${i.module}:${i.category}`, n: i.n, f: i.f, l: i.l, ex: JSON.stringify({ module: i.module, category: i.category }) });
      const findings: Finding[] = [];
      for (const r of rows) {
        const had = one(db, 'SELECT count, status FROM brain_lessons WHERE signature = ?', r.signature);
        run(db, `INSERT INTO brain_lessons (signature, kind, count, first_seen, last_seen, example_json, status) VALUES (?,?,?,?,?,?,'open')
          ON CONFLICT(signature) DO UPDATE SET count = excluded.count, last_seen = excluded.last_seen, status = CASE WHEN brain_lessons.status = 'fixed' AND excluded.last_seen > brain_lessons.last_seen THEN 'open' ELSE brain_lessons.status END`,
          r.signature, r.kind, Number(r.n), r.f, r.l, r.ex);
        if (Number(r.n) >= 3 && (!had || had.count < 3))
          findings.push({ kind: 'recurring_problem', severity: 'warn', subject: r.kind, detail: { times: Number(r.n), example: JSON.parse(r.ex), where: whereToFix(r.kind) }, signature: sig('lesson', r.signature) });
      }
      return { summary: `${rows.length} signatures tracked, ${findings.length} new recurring problems`, findings };
    } },
];

function whereToFix(kind: string) {
  if (kind.startsWith('code_') || kind === 'research_task') return 'Land rule packs (01-land) — a reviewer re-checks the citation';
  if (kind.startsWith('flood') || kind.startsWith('jurisdiction') || kind === 'new_code_case') return 'Parcel record — re-run the land check and the envelope';
  if (kind === 'source_down') return 'Land source registry — test or replace the source';
  if (kind.startsWith('drawn') || kind.includes('anchor')) return 'Lending (39) / accounting (27) — the lender and the builder reconcile the line';
  if (kind === 'sim_failure') return 'The module named in the failing step — a developer fixes the code and the simulator proves it';
  if (kind.startsWith('issue:')) return `Module ${kind.split(':')[1]} — the same complaint keeps coming back`;
  return 'Platform admin';
}

// ---------- running agents ----------
export function insertFindings(db: DB, agent: string, findings: Finding[]) {
  let added = 0;
  for (const f of findings) {
    const s = f.signature ?? sig(agent, f.kind, f.subject);
    // One open finding per signature: a repeat is counted by the learner, not duplicated on the board.
    if (one(db, "SELECT 1 FROM agent_findings WHERE signature = ? AND status = 'open'", s)) continue;
    run(db, `INSERT INTO agent_findings (id, agent, kind, severity, subject, detail_json, signature, status, created_at) VALUES (?,?,?,?,?,?,?,'open',?)`,
      newId('find'), agent, f.kind, f.severity, f.subject, JSON.stringify(f.detail), s, now());
    added++;
  }
  return added;
}

const defaultFetchText = async (url: string) => {
  const res = await (globalThis as any).fetch(url, { headers: { 'user-agent': 'BuildToKey-code-watch/1.0' } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
};

export async function runAgent(db: DB, agent: Agent, opts: { simDir?: string; fetchText?: (u: string) => Promise<string> } = {}) {
  const started = now();
  const runId = Number(run(db, "INSERT INTO agent_runs (agent, started_at, status) VALUES (?,?,'running')", agent.id, started).lastInsertRowid);
  try {
    const r = await agent.run({ db, simDir: opts.simDir ?? process.env.CP_SIM_DIR ?? 'data/sim', fetchText: opts.fetchText ?? defaultFetchText });
    const added = insertFindings(db, agent.id, r.findings);
    run(db, "UPDATE agent_runs SET status = 'ok', finished_at = ?, summary = ?, findings = ? WHERE id = ?", now(), r.summary, added, runId);
    return { agent: agent.id, status: 'ok' as const, summary: r.summary, newFindings: added };
  } catch (e: any) {
    run(db, "UPDATE agent_runs SET status = 'error', finished_at = ?, summary = ? WHERE id = ?", now(), String(e?.message ?? e).slice(0, 500), runId);
    insertFindings(db, agent.id, [{ kind: 'agent_error', severity: 'warn', subject: agent.id, detail: { error: String(e?.message ?? e).slice(0, 500) }, signature: sig('agenterr', agent.id, String(e?.message ?? e).slice(0, 80)) }]);
    return { agent: agent.id, status: 'error' as const, summary: String(e?.message ?? e), newFindings: 1 };
  }
}

export function dueAgents(db: DB, at = Date.now(), only?: string[]) {
  return AGENTS.filter((a) => !only || only.includes(a.id)).filter((a) => {
    const last = one(db, "SELECT started_at FROM agent_runs WHERE agent = ? ORDER BY id DESC LIMIT 1", a.id);
    return !last || Date.parse(last.started_at) + a.everyMinutes * 60_000 <= at;
  });
}

// ---------- the simulator: a sealed child process per run ----------
export interface SimResult { id: string; seed: number; scenario: any; startedAt: string; finishedAt: string; steps: number; passed: number; failed: number; file: string; failures: any[] }

export function runSimulation(seed: number, simDir: string, timeoutMs = 120_000): Promise<SimResult> {
  mkdirSync(simDir, { recursive: true });
  const child = fileURLToPath(new URL('./sim-run.ts', import.meta.url));
  return new Promise((resolve, reject) => {
    // Its own process: its own temp database, its own network fakes, its own switches.
    // Nothing it does can touch the live database or turn on a live channel.
    const p = spawn(process.execPath, ['--no-warnings', child, String(seed), simDir], { env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', TMPDIR: process.env.TMPDIR ?? '' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    const t = setTimeout(() => p.kill('SIGKILL'), timeoutMs);
    p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (err += d));
    p.on('close', () => {
      clearTimeout(t);
      const line = out.trim().split('\n').pop() ?? '';
      try { resolve(JSON.parse(line)); }
      catch { reject(new Error(`simulation ${seed} crashed: ${(err || out).slice(-400)}`)); }
    });
  });
}

export function record(db: DB, r: SimResult) {
  run(db, 'INSERT OR IGNORE INTO sim_runs (id, seed, scenario_json, started_at, finished_at, steps, passed, failed, file, failures_json) VALUES (?,?,?,?,?,?,?,?,?,?)',
    r.id, r.seed, JSON.stringify(r.scenario), r.startedAt, r.finishedAt, r.steps, r.passed, r.failed, r.file, JSON.stringify(r.failures));
}

// ---------- what the Brain is doing right now ----------
export function brainStatus(db: DB) {
  const agents = AGENTS.map((a) => {
    const last = one(db, 'SELECT * FROM agent_runs WHERE agent = ? ORDER BY id DESC LIMIT 1', a.id);
    return { id: a.id, name: a.name, job: a.job, everyMinutes: a.everyMinutes,
      lastRun: last ? { at: last.started_at, status: last.status, summary: last.summary, newFindings: last.findings } : null,
      nextDue: last ? new Date(Date.parse(last.started_at) + a.everyMinutes * 60_000).toISOString() : 'now',
      openFindings: one(db, "SELECT COUNT(*) n FROM agent_findings WHERE agent = ? AND status = 'open'", a.id).n };
  });
  const sims = one(db, 'SELECT COUNT(*) runs, COALESCE(SUM(steps),0) steps, COALESCE(SUM(passed),0) passed, COALESCE(SUM(CASE WHEN failed = 0 THEN 1 ELSE 0 END),0) clean FROM sim_runs');
  return {
    agents,
    simulations: { files: sims.runs, cleanRuns: sims.clean, stepsChecked: sims.steps, stepsAsExpected: sims.passed,
      last: all(db, 'SELECT id, seed, finished_at, steps, passed, failed, file FROM sim_runs ORDER BY finished_at DESC LIMIT 10') },
    lessons: all(db, "SELECT signature, kind, count, last_seen, status FROM brain_lessons WHERE count >= 3 ORDER BY count DESC LIMIT 20"),
    openFindings: one(db, "SELECT COUNT(*) n FROM agent_findings WHERE status = 'open'").n,
    landLayers: LAYERS.length,
    rule: 'Agents propose. People decide. No agent writes a price, a rule, a draw, a stage or a verification.',
  };
}

export const readSimFile = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
export const simFilePath = (simDir: string, id: string) => join(simDir, `${id}.json`);

// ---------- the watchdog: is every agent actually running? ----------
// (Ported from the v7.3 package, Dec 2 2026.) An agent is ALIVE if it ran within 2x its
// schedule, LATE within 3x, DEAD after that or never. The worker is DOWN if its pulse is
// older than 3 minutes. Anything not green = someone gets told.
export function beat(db: DB, pid: number, startedAt: string) {
  run(db, 'INSERT INTO worker_heartbeat (id, pid, beat_at, started_at) VALUES (1,?,?,?) ON CONFLICT(id) DO UPDATE SET pid = excluded.pid, beat_at = excluded.beat_at, started_at = excluded.started_at', pid, now(), startedAt);
}
export function brainHealth(db: DB, at = Date.now()) {
  const hb = one(db, 'SELECT * FROM worker_heartbeat WHERE id = 1');
  const workerAgeS = hb ? Math.round((at - Date.parse(hb.beat_at)) / 1000) : null;
  const worker = hb && workerAgeS! <= 180 ? 'UP' : 'DOWN';
  const agents = AGENTS.map((a) => {
    const last = one(db, 'SELECT started_at, status, summary FROM agent_runs WHERE agent = ? ORDER BY id DESC LIMIT 1', a.id);
    const ageMin = last ? (at - Date.parse(last.started_at)) / 60_000 : null;
    const state = ageMin === null ? 'DEAD' : last.status === 'error' ? 'ERROR' : ageMin <= 2 * a.everyMinutes ? 'ALIVE' : ageMin <= 3 * a.everyMinutes ? 'LATE' : 'DEAD';
    return { id: a.id, name: a.name, everyMinutes: a.everyMinutes, state, lastRun: last?.started_at ?? null, lastResult: last?.summary ?? 'never ran' };
  });
  const bad = agents.filter((x) => x.state !== 'ALIVE');
  return { ok: worker === 'UP' && !bad.length, worker, workerLastBeatSecondsAgo: workerAgeS, alive: agents.length - bad.length, of: agents.length, notWorking: bad, agents };
}
