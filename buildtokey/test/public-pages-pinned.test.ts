// Public pages byte-identity gate — INSIDE the suite (Miguel's gate-before-push
// rule, Dec 2 2026). UPDATED Dec 2 2026 (~4:41 PM ET) ON MIGUEL'S DIRECT ORDER:
// the recorded v11 design (Dusty Blue #5E7183, pale gold #E9D193, new layout
// and logo treatment) is now applied to the public pages, so the pins below
// pin the NEW public bytes. Any further change to a public response by one
// byte fails this test and stops the push. (The DATA paths are served by the sibling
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
  '/': 'e43a3d9cf8d32444331253611fff809a69d3c922ce2b68384291b816dc6f9c5c',
  '/land': 'e43a3d9cf8d32444331253611fff809a69d3c922ce2b68384291b816dc6f9c5c',
  '/lending': 'e43a3d9cf8d32444331253611fff809a69d3c922ce2b68384291b816dc6f9c5c',
  '/build': 'e43a3d9cf8d32444331253611fff809a69d3c922ce2b68384291b816dc6f9c5c',
  '/warranty': 'e43a3d9cf8d32444331253611fff809a69d3c922ce2b68384291b816dc6f9c5c',
  '/mission': 'e43a3d9cf8d32444331253611fff809a69d3c922ce2b68384291b816dc6f9c5c',
  '/pricing': 'e43a3d9cf8d32444331253611fff809a69d3c922ce2b68384291b816dc6f9c5c',
  '/contact': 'e43a3d9cf8d32444331253611fff809a69d3c922ce2b68384291b816dc6f9c5c',
  '/locations': 'e43a3d9cf8d32444331253611fff809a69d3c922ce2b68384291b816dc6f9c5c',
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
      assert.equal(createHash('sha256').update(body).digest('hex'), pin, `${path} changed — public pages must stay byte-identical to the v11 design Miguel ordered on Dec 2 2026`);
    }
  } finally { a.server.close(); }
});
