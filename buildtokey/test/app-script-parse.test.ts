// Regression test for the Dec 2 2026 /app BLANK PAGE bug.
//
// The /app page is one HTML file with ONE inline <script>. A quoting
// collision in warrantyView()'s Warranty & Service empty-state panel
// (a single-quoted string containing `${isB ? 'the …' : ''}` — the inner
// quotes terminated the string and `the` became an unexpected identifier)
// made the ENTIRE script fail to parse, so nothing in /app rendered:
// Welcome Hub, Lending Hub, every tab — a blank white page — while the
// standalone pages kept working. The server happily served 159 KB of
// HTML the whole time; only a parse check catches this class of bug.
//
// This test fetches /app exactly as the server serves it, extracts the
// inline script(s) the same way a browser would, and asserts each one
// COMPILES (vm.Script = parse only, nothing executes).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Script } from 'node:vm';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';

const ADMIN = 'test-admin-key-0123456789';

test('app script parse: the served /app inline script compiles', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cph-appparse-'));
  const a = createApp({ dbPath: join(dir, 'cph.db'), blobDir: join(dir, 'blobs'), adminKey: ADMIN });
  await new Promise<void>((r) => a.server.listen(0, r));
  const port = (a.server.address() as AddressInfo).port;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/app`);
    assert.equal(res.status, 200, '/app serves 200');
    const html = await res.text();
    assert.ok(html.length > 100_000, `/app page is the full app (got ${html.length} bytes)`);

    // Every tab name must be present in the served page.
    for (const tab of ['Welcome Hub', 'Smart Land', 'Studio Design', 'Lending Hub', 'Build', 'Your Personal CFO', 'Permitting', 'Warranty & Service']) {
      assert.ok(html.includes(tab), `tab present: ${tab}`);
    }

    // Extract inline scripts (scripts without a src attribute), as a browser does.
    const scripts: string[] = [];
    const re = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(html)) !== null) scripts.push(m[1]);
    assert.ok(scripts.length >= 1, 'at least one inline script found');

    for (const [i, code] of scripts.entries()) {
      assert.doesNotThrow(
        () => new Script(code, { filename: `app-inline-script-${i}.js` }),
        `inline script ${i} must parse — a SyntaxError here blanks the whole /app page`,
      );
    }

    // The panel text whose quoting collision caused the outage still renders
    // its intended wording (conditional builder copy inside the empty state).
    assert.ok(html.includes('Pick your home above'), 'warranty empty-state panel text present');
    assert.ok(html.includes('the closing-date picker'), 'builder variant of the panel text present');
    assert.ok(html.includes('the full service calendar.'), 'panel text completes');
  } finally {
    await new Promise<void>((r) => a.server.close(() => r()));
  }
});
