// The Brain's worker — keeps the agent team running next to the web server.
//
//   CP_ADMIN_KEY=… CP_DB=data/cph.db CP_SIM_DIR=data/sim node --no-warnings src/worker.ts
//   CP_AGENTS=simulator,learner …     only these agents
//   … src/worker.ts --once            run whatever is due, then exit (for a cron host)
//
// Every minute it runs the agents that are due, one after another. Each agent writes
// only findings; people decide.

import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { openDb } from './core/db.ts';
import { seedSources } from './modules/land-providers/registry.ts';
import { dueAgents, runAgent, seedBrainDefaults } from './brain/team.ts';

const dbPath = process.env.CP_DB ?? 'data/cph.db';
mkdirSync(dirname(dbPath), { recursive: true });
const db = openDb(dbPath);
seedSources(db);
seedBrainDefaults(db);
const only = process.env.CP_AGENTS && process.env.CP_AGENTS !== 'all' ? process.env.CP_AGENTS.split(',').map((s) => s.trim()) : undefined;
let busy = false;

async function tick() {
  if (busy) return;
  busy = true;
  try {
    for (const a of dueAgents(db, Date.now(), only)) {
      const r = await runAgent(db, a);
      console.log(`${new Date().toISOString()} ${r.agent} ${r.status}: ${r.summary}${r.newFindings ? ` (${r.newFindings} new findings)` : ''}`);
    }
  } finally { busy = false; }
}

await tick();
if (process.argv.includes('--once')) { db.close(); process.exit(0); }
console.log(`Brain worker running ${only ? only.join(', ') : 'all 10 agents'} — checking every minute`);
setInterval(() => { void tick(); }, 60_000);
