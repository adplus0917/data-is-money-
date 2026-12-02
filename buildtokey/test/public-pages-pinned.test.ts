// Public pages byte-identity gate — INSIDE the suite (Miguel's gate-before-push
// rule, Dec 2 2026). UPDATED Dec 2 2026 (~4:41 PM ET) ON MIGUEL'S DIRECT ORDER:
// the recorded v11 design (Dusty Blue #5E7183, pale gold #E9D193, new layout
// and logo treatment) is now applied to the public pages, so the pins below
// pin the NEW public bytes. Any further change to a public response by one
// byte fails this test and stops the push. UPDATED again Dec 2 2026 (~4:55 PM
// ET) ON MIGUEL'S CORRECTION: the '/' pin now locks the front page carrying
// the APPROVED logo — the v11 sample's smooth canvas Brain animation (AI at
// the center, BuildToKey at the center, all eight hubs orbiting) — after he
// rejected both the static emblem and the choppy brain-orbit GIF capture.
// (The DATA paths are served by the sibling
// data-is-money service in this repo, not by this app — pinned as their
// current 404 so a route change here is caught too.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createApp } from '../src/app.ts';

const PINS: Record<string, string> = {
  '/': 'a186844453b210d09b6ae04a200a81ef9ca5cded6dbdedd7083a0fc6e63749e8',
  '/land': 'a186844453b210d09b6ae04a200a81ef9ca5cded6dbdedd7083a0fc6e63749e8',
  '/lending': 'a186844453b210d09b6ae04a200a81ef9ca5cded6dbdedd7083a0fc6e63749e8',
  '/build': 'a186844453b210d09b6ae04a200a81ef9ca5cded6dbdedd7083a0fc6e63749e8',
  '/warranty': 'a186844453b210d09b6ae04a200a81ef9ca5cded6dbdedd7083a0fc6e63749e8',
  '/mission': 'a186844453b210d09b6ae04a200a81ef9ca5cded6dbdedd7083a0fc6e63749e8',
  '/pricing': 'a186844453b210d09b6ae04a200a81ef9ca5cded6dbdedd7083a0fc6e63749e8',
  '/contact': 'a186844453b210d09b6ae04a200a81ef9ca5cded6dbdedd7083a0fc6e63749e8',
  '/locations': 'a186844453b210d09b6ae04a200a81ef9ca5cded6dbdedd7083a0fc6e63749e8',
  '/data': '8a816e1cd8dcb32f0be6e7f79d5ac57404b77dca1947f92f7921dd55e614c903',
  '/data/patrimonio': '8a816e1cd8dcb32f0be6e7f79d5ac57404b77dca1947f92f7921dd55e614c903',
  '/data/screen': '8a816e1cd8dcb32f0be6e7f79d5ac57404b77dca1947f92f7921dd55e614c903',
  '/screen': '8a816e1cd8dcb32f0be6e7f79d5ac57404b77dca1947f92f7921dd55e614c903',
  '/emprendedores': '8a816e1cd8dcb32f0be6e7f79d5ac57404b77dca1947f92f7921dd55e614c903',
  '/investors': '8a816e1cd8dcb32f0be6e7f79d5ac57404b77dca1947f92f7921dd55e614c903',
};

test('public pages: every public response is byte-identical to the pinned live bytes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'btk-pubpin-'));
  const a = createApp({ dbPath: join(dir, 'buildtokey.db'), blobDir: join(dir, 'blobs'), adminKey: 'test-admin-key-0123456789' });
  await new Promise<void>((r) => a.server.listen(0, r));
  const base = `http://127.0.0.1:${(a.server.address() as any).port}`;
  try {
    for (const [path, pin] of Object.entries(PINS)) {
      const res = await fetch(base + path);
      const body = Buffer.from(await res.arrayBuffer());
      assert.equal(createHash('sha256').update(body).digest('hex'), pin, `${path} changed — public pages must stay byte-identical to the v11 design Miguel ordered on Dec 2 2026 (front page as corrected by Miguel Dec 2 2026 ~4:55 PM ET: approved smooth canvas Brain logo, not the GIF)`);
    }
  } finally { a.server.close(); }
});
