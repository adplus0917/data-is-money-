import { one } from './core/db.ts';
import { createApp, MODULES } from './app.ts';
import { seedDemo } from './demo.ts';

const adminKey = process.env.CP_ADMIN_KEY ?? '';
const { db, server } = createApp({ dbPath: process.env.CP_DB ?? 'data/cph.db', blobDir: process.env.CP_BLOBS ?? 'data/blobs', adminKey });

if (process.env.CP_DEMO === '1' && !one(db, "SELECT 1 FROM tenants WHERE id = 'coastal-pointe'")) {
  const { ownerKey } = seedDemo(db);
  console.log(`Demo data loaded. Coastal Pointe owner API key (shown once): ${ownerKey}`);
}

const port = Number(process.env.PORT ?? 3000);
server.listen(port, () => console.log(`CPH platform — ${MODULES.length} modules — http://localhost:${port}/api/v1/health`));
