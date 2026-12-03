// BuildToKey Build (module 62): its own pages, the sign-in and the signed-in Build desk.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { BUILD_PATHS, ALWAYS_SERVED } from '../src/modules/62-build-site.ts';

const ADMIN = 'test-admin-key-0123456789';
const ENV = ['CP_SITE_MODE', 'CP_BUILD_PREVIEW'] as const;

test('build pages', async (t) => {
  const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  const set = (v: Partial<Record<(typeof ENV)[number], string>>) => { for (const k of ENV) { if (v[k] === undefined) delete process.env[k]; else process.env[k] = v[k]; } };
  const dir = mkdtempSync(join(tmpdir(), 'btk-bsite-'));
  const a = createApp({ dbPath: join(dir, 'buildtokey.db'), blobDir: join(dir, 'blobs'), adminKey: ADMIN });
  await new Promise<void>((r) => a.server.listen(0, r));
  const root = `http://127.0.0.1:${(a.server.address() as AddressInfo).port}`;
  const page = async (p: string) => { const r = await fetch(root + p); return { status: r.status, html: await r.text(), robots: r.headers.get('x-robots-tag') }; };
  const post = async (p: string, body: unknown) => { const r = await fetch(root + '/api/v1' + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, json: await r.json() }; };

  try {
    await t.test('private site: public Build pages show the locked home page; sign-in and the desk are served, never indexed', async () => {
      set({});
      const home = await page('/');
      for (const [p, k] of Object.entries(BUILD_PATHS)) {
        const r = await page(p);
        assert.equal(r.robots, 'noindex, nofollow', p);
        if (ALWAYS_SERVED.includes(k)) assert.notEqual(r.html, home.html, `${p} is the working tool`);
        else assert.equal(r.html, home.html, `${p} must not show while private`);
      }
      assert.equal((await post('/public/build-interest', { name: 'A', email: 'a@x.com', role: 'builder', company: 'C' })).status, 403);
    });

    await t.test('preview: own navigation, Fieldwire-style hero with a labeled sample, no other brand', async () => {
      set({ CP_BUILD_PREVIEW: '1' });
      for (const [p, key] of Object.entries(BUILD_PATHS)) {
        if (ALWAYS_SERVED.includes(key)) continue;
        const r = await page(p);
        assert.equal(r.status, 200, p);
        for (const href of ['/build-hub/features', '/build-hub/subs-and-suppliers', '/build-hub/faq', '/build-hub/sign-in', '/build-hub/start']) assert.ok(r.html.includes(`href="${href}"`), `${p} lacks ${href}`);
        assert.match(r.html, /BuildToKey<span>Build<\/span>/);
        assert.match(r.html, /BuildToKey sets none/);
        assert.doesNotMatch(r.html, /buildertrend|procore|fieldwire|supplypro|newstar|hilti/i, 'no other company’s name or brand');
      }
      const home = (await page('/build-hub')).html;
      assert.match(home, /Run every build from one record/);
      assert.match(home, /Sample layout/);
      assert.equal((await page('/build-hub/faq/')).status, 200);
    });

    await t.test('sign-in and desk: real login route, token kept for the session only, everything drawn as text', async () => {
      const si = (await page('/build-hub/sign-in')).html;
      assert.match(si, /\/api\/v1\/auth\/login/);
      assert.match(si, /sessionStorage\.setItem\('btk_token'/);
      assert.doesNotMatch(si, /innerHTML|procore/i);
      const desk = (await page('/build-hub/desk')).html;
      assert.doesNotMatch(desk, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/, 'the desk never writes HTML from data');
      for (const route of ['/build-desk', '/daily-logs', '/drawings', '/rfis', '/submittals', '/bid-packages', '/purchase-orders', '/supplier/orders']) assert.ok(desk.includes(route), `desk uses ${route}`);
      assert.match(desk, /Award this bid\?/, 'an award asks the person first');
    });

    await t.test('get started stores a Build lead', async () => {
      set({ CP_SITE_MODE: 'public' });
      assert.equal((await post('/public/build-interest', { name: 'A', email: 'a@x.com', role: 'architect', company: 'C' })).status, 400);
      assert.equal((await post('/public/build-interest', { name: 'A', email: 'a@x.com', role: 'builder', company: 'C', homesPerYear: 1.5 })).status, 400);
      const ok = await post('/public/build-interest', { name: 'Ana', email: 'Ana@X.com', role: 'supplier', company: 'Gulf Lumber', homesPerYear: 0 });
      assert.ok(ok.status < 300);
      const row: any = a.db.prepare("SELECT json FROM leads WHERE json_extract(json,'$.source') = 'build'").get();
      assert.deepEqual([JSON.parse(row.json).role, JSON.parse(row.json).company], ['supplier', 'Gulf Lumber']);
      assert.equal((await page('/build-hub')).robots, null, 'public: indexable');
      assert.equal((await page('/build-hub/desk')).robots, 'noindex, nofollow', 'the desk never is');
    });
  } finally {
    set(saved as any);
    a.server.close();
    a.db.close?.();
  }
});
