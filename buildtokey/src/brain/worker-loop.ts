// The Brain worker loop — one implementation, two hosts.
//
// Miguel's topology decision (Dec 2 2026, ~12:02 AM ET): the worker runs INSIDE the
// web service (option a) — one Render service, one disk, one CP_DB SQLite file — because
// the watchdog (worker_heartbeat + brainHealth) only tells the truth when the worker and
// the web server open the SAME database file. A second Render service gets its own disk
// and its heartbeats would land in a database the site never reads.
//
//   - src/server.ts starts this loop in-process with the app's own db handle
//     (BRAIN_WORKER=off disables it; default on).
//   - src/worker.ts (npm run brain) hosts the same loop in its own process for hosts
//     where a separate process on the same filesystem is preferred (e.g. pm2).
//
// The tick is the package's design, unchanged: beat FIRST (so a hung agent run can't
// fake a dead worker), then run whichever agents are due, one after another. Each agent
// writes only findings; people decide.

import type { DB } from '../core/db.ts';
import { beat, dueAgents, runAgent } from './team.ts';

export interface BrainWorkerHandle {
  startedAt: string;
  ready: Promise<void>; // the first tick's promise — a --once host awaits this, then exits
  tick: () => Promise<void>;
  stop: () => void;
}

export function startBrainWorker(db: DB, opts: { only?: string[]; log?: (line: string) => void } = {}): BrainWorkerHandle {
  const log = opts.log ?? ((line: string) => console.log(line));
  const startedAt = new Date().toISOString();
  let busy = false;
  let stopped = false;

  async function tick() {
    beat(db, process.pid, startedAt); // the pulse the watchdog reads, every minute — before the busy check, on purpose
    if (busy || stopped) return;
    busy = true;
    try {
      for (const a of dueAgents(db, Date.now(), opts.only)) {
        if (stopped) break;
        const r = await runAgent(db, a);
        log(`${new Date().toISOString()} ${r.agent} ${r.status}: ${r.summary}${r.newFindings ? ` (${r.newFindings} new findings)` : ''}`);
      }
    } finally { busy = false; }
  }

  const ready = tick();
  const timer = setInterval(() => { void tick(); }, 60_000);
  timer.unref?.();
  log(`Brain worker running ${opts.only ? opts.only.join(', ') : 'all 10 agents'} — checking every minute`);
  return { startedAt, ready, tick, stop: () => { stopped = true; clearInterval(timer); } };
}
