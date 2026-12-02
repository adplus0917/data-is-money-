// Run many simulations now (backfill), 4 at a time, recorded in the platform DB.
//   CP_DB=data/cph.db CP_SIM_DIR=data/sim node --no-warnings scripts/sim-batch.ts 300
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { openDb } from '../src/core/db.ts';
import { record, runSimulation } from '../src/brain/team.ts';

const n = Number(process.argv[2] ?? 10);
const dbPath = process.env.CP_DB ?? 'data/cph.db';
mkdirSync(dirname(dbPath), { recursive: true });
const db = openDb(dbPath);
const dir = process.env.CP_SIM_DIR ?? 'data/sim';
let next = 0, clean = 0, failed = 0;
const seeds = Array.from({ length: n }, () => Math.floor(Math.random() * 2 ** 31));
async function lane() {
  while (next < n) {
    const seed = seeds[next++];
    try { const r = await runSimulation(seed, dir); record(db, r); r.failed ? failed++ : clean++; if (r.failed) console.log(`seed ${seed}: ${r.failed} surprise(s) → ${r.file}`); }
    catch (e: any) { failed++; console.log(`seed ${seed}: crashed ${e.message}`); }
    if ((clean + failed) % 25 === 0) console.log(`${clean + failed}/${n} runs — ${clean} clean`);
  }
}
await Promise.all([lane(), lane(), lane(), lane()]);
console.log(`Done: ${n} runs, ${clean} clean, ${failed} with surprises. Files in ${dir}`);
db.close();
