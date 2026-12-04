// Permitting standalone — Dec 3 2026 finisher; hub renamed Smart Path → Permitting
// (Miguel, Dec 3 2026 ~7:13 PM ET: "Permitting is better — the permits are the draw hub";
// a same-evening Smart Scheduling stop was superseded) and the six 360-walk photos +
// desk tags added Dec 3 2026 (Miguel).
// /permitting is its own working page: pmApp desk, jurisdiction lookup
// (public, sourced), package desk + admin queue + hub thread (module 09).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Script } from 'node:vm';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { renderSite } from '../src/modules/28-site.ts';

const ADMIN = 'test-admin-key-0123456789';
async function bootPublic(t: any) {
  process.env.CP_SITE_MODE = 'public';
  t.after(() => { delete process.env.CP_SITE_MODE; });
  const dir = mkdtempSync(join(tmpdir(), 'cph-permitting-'));
  const a = createApp({ dbPath: join(dir, 'cph.db'), blobDir: join(dir, 'blobs'), adminKey: ADMIN });
  await new Promise<void>((r) => a.server.listen(0, r));
  t.after(() => { a.server.closeAllConnections?.(); a.server.close(); });
  const origin = `http://127.0.0.1:${(a.server.address() as AddressInfo).port}`;
  const page = async (path: string) => { const res = await fetch(origin + path); return { status: res.status, html: await res.text() }; };
  const call = async (key: string | null, method: string, path: string, body?: unknown) => {
    const headers: Record<string, string> = {};
    if (key) headers.authorization = `Bearer ${key}`;
    let payload: any;
    if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    const res = await fetch(origin + '/api/v1' + path, { method, headers, body: payload });
    const text = await res.text(); let json: any = text; try { json = JSON.parse(text); } catch {}
    return { status: res.status, json };
  };
  return { a, origin, page, call };
}
const scriptsOf = (html: string) => [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);

test('Permitting standalone: own route, Permitting desk, issuance rules, no invented pricing', async (t) => {
  const s = await bootPublic(t);
  const { status, html } = await s.page('/permitting');
  assert.equal(status, 200);
  assert.equal(html, renderSite(s.a.db, 'public', 'permitting'));
  for (const needle of ['sa-subnav', 'Permitting', '/assets/walk-land.jpg', '/assets/walk-exterior.jpg', '/assets/walk-golden.jpg', '/assets/walk-interior.jpg', '/assets/walk-tablet.jpg', '/assets/walk-finished.jpg', 'Upload photos here', 'Pass inspection here', 'id="pmApp"', 'Loading the desk', 'The desk — the package, live',
    'Day 0 starts', 'Permitted square footage locks', 'The reference set locks', 'No money moves',
    'What does your city require?', '/public/permit-checklists', '/permitting/desk', 'permit-messages',
    'December 31, 2026', 'What it never does', 'It never files without the seals', 'Next stop: Build', '4211 W Waters Ave']) {
    assert.ok(html.includes(needle), `Permitting standalone is missing: ${needle}`);
  }
  for (const s2 of scriptsOf(html)) new Script(s2);
  const sm = await s.page('/sitemap.xml');
  assert.ok(sm.html.includes('https://buildtokey.com/permitting'), 'sitemap lists Permitting');
});

test('Permitting desk endpoints: public checklists, signed-out desk denied, admin queue empty-clean', async (t) => {
  const s = await bootPublic(t);
  const pub = await s.call(null, 'GET', '/public/permit-checklists');
  assert.equal(pub.status, 200); assert.ok(Array.isArray(pub.json.checklists));
  const deskAnon = await s.call(null, 'GET', '/permitting/desk');
  assert.ok(deskAnon.status >= 400, 'desk requires sign-in');
  const q = await s.call(ADMIN, 'GET', '/admin/permitting/queue');
  assert.equal(q.status, 200); assert.deepEqual(q.json.packages, []);
});
