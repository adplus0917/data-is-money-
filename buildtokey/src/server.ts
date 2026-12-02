import { one } from './core/db.ts';
import { createApp, MODULES } from './app.ts';
import { seedDemo } from './demo.ts';
import { startBrainWorker } from './brain/worker-loop.ts';
import { resolveDbPath } from './core/db-path.ts';

const adminKey = process.env.CP_ADMIN_KEY ?? '';
const { db, server } = createApp({ dbPath: resolveDbPath(process.env.CP_DB ?? 'data/buildtokey.db'), blobDir: process.env.CP_BLOBS ?? 'data/blobs', adminKey });

if (process.env.CP_DEMO === '1' && !one(db, "SELECT 1 FROM tenants WHERE id = 'coastal-pointe'")) {
  const { ownerKey } = seedDemo(db);
  console.log(`Demo data loaded. Demo builder owner API key (shown once): ${ownerKey}`);
}

// The Brain worker runs IN THIS PROCESS, on the app's own db handle — Miguel's topology
// decision (Dec 2 2026): one service, one disk, one database, so the watchdog heartbeat
// the worker writes is the one the site's /api/v1/brain/pulse reads. BRAIN_WORKER=off
// disables it (the pulse will then honestly report the worker DOWN).
if (process.env.BRAIN_WORKER !== 'off') {
  startBrainWorker(db);
} else {
  console.log('Brain worker disabled (BRAIN_WORKER=off) — the watchdog pulse will report DOWN');
}

const port = Number(process.env.PORT ?? 3000);
server.listen(port, () => console.log(`CPH platform — ${MODULES.length} modules — http://localhost:${port}/api/v1/health`));
