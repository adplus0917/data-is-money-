// The Brain's worker — keeps the agent team running next to the web server.
//
//   CP_ADMIN_KEY=… CP_DB=data/cph.db CP_SIM_DIR=data/sim node --no-warnings src/worker.ts
//   CP_AGENTS=simulator,learner …     only these agents
//   … src/worker.ts --once            run whatever is due, then exit (for a cron host)
//
// Every minute it runs the agents that are due, one after another. Each agent writes
// only findings; people decide.
//
// NOTE (Dec 2 2026): the loop itself lives in src/brain/worker-loop.ts, and the web
// service (src/server.ts) now starts that same loop IN-PROCESS by default — Miguel's
// topology pick (option a): one service, one disk, one database, so the watchdog's
// heartbeat is read from the file it is written to. This CLI remains for hosts where a
// separate process on the SAME filesystem is preferred; never run it as a separate
// Render service on its own disk — its heartbeats would be invisible to the site.

import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { openDb } from './core/db.ts';
import { resolveDbPath } from './core/db-path.ts';
import { seedSources } from './modules/land-providers/registry.ts';
import { seedBrainDefaults } from './brain/team.ts';
import { startBrainWorker } from './brain/worker-loop.ts';

const dbPath = resolveDbPath(process.env.CP_DB ?? 'data/buildtokey.db');
mkdirSync(dirname(dbPath), { recursive: true });
const db = openDb(dbPath);
seedSources(db);
seedBrainDefaults(db);
const only = process.env.CP_AGENTS && process.env.CP_AGENTS !== 'all' ? process.env.CP_AGENTS.split(',').map((s) => s.trim()) : undefined;

const worker = startBrainWorker(db, { only });
if (process.argv.includes('--once')) {
  await worker.ready; // the first (full) tick, started by startBrainWorker
  worker.stop();
  db.close();
  process.exit(0);
}
