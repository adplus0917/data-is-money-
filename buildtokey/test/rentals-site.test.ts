// BuildToKey Rentals (module 64): its pages, the sign-in and the signed-in Rentals desk.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { RENTALS_PATHS as BUILD_PATHS, RENTALS_ALWAYS as ALWAYS_SERVED } from '../src/modules/64-rentals-site.ts';

const ADMIN = 'test-admin-key-0123456789';
const ENV = ['CP_SITE_MODE', 'CP_RENTALS_PREVIEW'] as const;

test('rentals pages', async (t) => {
  const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  const set = (v: Partial<Record<(typeof ENV)[number], string>>) => { for (const k of ENV) { if (v[k] === undefined) delete process.env[k]; else process.env[k] = v[k]; } };
  const dir = mkdtempSync(join(tmpdir(), 'btk-rsite-'));
  const a = createApp({ dbPath: join(dir, 'buildtokey.db'), blobDir: join(dir, 'blobs'), adminKey: ADMIN });
  await new Promise<void>((r) => a.server.listen(0, r));
  const root = `http://127.0.0.1:${(a.server.address() as AddressInfo).port}`;
  const page = async (p: string) => { const r = await fetch(root + p); return { status: r.status, html: await r.text(), robots: r.headers.get('x-robots-tag') }; };
  const post = async (p: string, body: unknown) => { const r = await fetch(root + '/api/v1' + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, json: await r.json() }; };

  try {
    await t.test('private site: public Rentals pages show the locked home page; sign-in and the desk are served, never indexed', async () => {
      set({});
      const home = await page('/');
      for (const [p, k] of Object.entries(BUILD_PATHS)) {
        const r = await page(p);
        assert.equal(r.robots, 'noindex, nofollow', p);
        if (ALWAYS_SERVED.includes(k)) assert.notEqual(r.html, home.html, `${p} is the working tool`);
        else assert.equal(r.html, home.html, `${p} must not show while private`);
      }
      assert.equal((await post('/public/rentals-interest', { name: 'A', email: 'a@x.com', role: 'manager' })).status, 403);
    });

    await t.test('preview: own navigation, centered hero over a labeled sample, four sign-in doors, no other brand', async () => {
      set({ CP_RENTALS_PREVIEW: '1' });
      for (const [p, key] of Object.entries(BUILD_PATHS)) {
        if (ALWAYS_SERVED.includes(key)) continue;
        const r = await page(p);
        assert.equal(r.status, 200, p);
        for (const href of ['/rentals/single-family', '/rentals/multifamily', '/rentals/ai-agent', '/rentals/faq', '/rentals/sign-in', '/rentals/start']) assert.ok(r.html.includes(`href="${href}"`), `${p} lacks ${href}`);
        assert.match(r.html, /BuildToKey<span>Rentals<\/span>/);
        assert.match(r.html, /never holds rent or deposits/);
        assert.match(r.html, /Equal housing opportunity/);
        assert.doesNotMatch(r.html, /appfolio|buildium|yardi|doorloop|entrata|realpage|eliseai|realm-x/i, 'no other company’s name or brand');
      }
      const home = (await page('/rentals')).html;
      assert.match(home, /AI agent that does the follow-up/);
      for (const door of ['Property manager login', 'Resident login', 'Owner login', 'Vendor login']) assert.ok(home.includes(door), door);
      assert.match(home, /Sample layout/);
      assert.equal((await page('/rentals/faq/')).status, 200);
    });

    await t.test('sign-in and desk: real login route, token kept for the session only, everything drawn as text', async () => {
      const si = (await page('/rentals/sign-in')).html;
      assert.match(si, /\/api\/v1\/auth\/login/);
      assert.match(si, /sessionStorage\.setItem\('btk_token'/);
      assert.doesNotMatch(si, /innerHTML|appfolio/i);
      const desk = (await page('/rentals/desk')).html;
      assert.doesNotMatch(desk, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/, 'the desk never writes HTML from data');
      for (const route of ['/rentals/agent', '/rentals/deadlines', '/rentals/requests', '/rentals/listings', '/reply-draft', '/rent-roll', '/statement', '/rentals/me', '/charges/run']) assert.ok(desk.includes(route), `desk uses ${route}`);
    });

    await t.test('get started stores a Rentals lead', async () => {
      set({ CP_SITE_MODE: 'public' });
      assert.equal((await post('/public/rentals-interest', { name: 'A', email: 'a@x.com', role: 'tenant' })).status, 400);
      assert.equal((await post('/public/rentals-interest', { name: 'A', email: 'a@x.com', role: 'manager', units: 2.5 })).status, 400);
      const ok = await post('/public/rentals-interest', { name: 'Ana', email: 'Ana@X.com', role: 'owner', company: 'Bayshore LLC', units: 24 });
      assert.ok(ok.status < 300);
      const row: any = a.db.prepare("SELECT json FROM leads WHERE json_extract(json,'$.source') = 'rentals'").get();
      assert.deepEqual([JSON.parse(row.json).role, JSON.parse(row.json).units], ['owner', 24]);
      assert.equal((await page('/rentals')).robots, null, 'public: indexable');
      assert.equal((await page('/rentals/desk')).robots, 'noindex, nofollow', 'the desk never is');
    });
  } finally {
    set(saved as any);
    a.server.close();
    a.db.close?.();
  }
});
