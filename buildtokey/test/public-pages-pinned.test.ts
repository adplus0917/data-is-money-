// Public pages byte-identity gate — INSIDE the suite (Miguel's gate-before-push
// rule, Dec 2 2026). The roadmap work is additive and behind sign-in: the
// public pages must stay byte-identical to the live site. These SHA-256 pins
// were taken from the code state whose public responses were verified
// byte-identical to GitHub main (60a37a2 / 43b604b) page by page on
// Dec 2 2026. If a change alters ANY public response by one byte, this test
// fails and the push stops. (The DATA paths are served by the sibling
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
  '/': '89a3450dc224e8d74d83cb309824bc3981201f26a54f664032795b0488360668',
  '/land': '89a3450dc224e8d74d83cb309824bc3981201f26a54f664032795b0488360668',
  '/lending': '89a3450dc224e8d74d83cb309824bc3981201f26a54f664032795b0488360668',
  '/build': '89a3450dc224e8d74d83cb309824bc3981201f26a54f664032795b0488360668',
  '/warranty': '89a3450dc224e8d74d83cb309824bc3981201f26a54f664032795b0488360668',
  '/mission': '89a3450dc224e8d74d83cb309824bc3981201f26a54f664032795b0488360668',
  '/pricing': '89a3450dc224e8d74d83cb309824bc3981201f26a54f664032795b0488360668',
  '/contact': '89a3450dc224e8d74d83cb309824bc3981201f26a54f664032795b0488360668',
  '/locations': '89a3450dc224e8d74d83cb309824bc3981201f26a54f664032795b0488360668',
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
      assert.equal(createHash('sha256').update(body).digest('hex'), pin, `${path} changed — public pages must stay byte-identical unless Miguel orders a public change`);
    }
  } finally { a.server.close(); }
});
