// BuildToKey Smart Land (module 60): its own pages and navigation, kept inside the Smart Land rules.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { LAND_PATHS } from '../src/modules/60-smart-land-site.ts';
import { loadRulePacks } from '../src/modules/smartland/engine.ts';
import { listSources, LAYERS } from '../src/modules/land-providers/registry.ts';

const ADMIN = 'test-admin-key-0123456789';
const ENV = ['CP_SITE_MODE', 'CP_LAND_PREVIEW'] as const;

test('smart land pages', async (t) => {
  const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  const set = (v: Partial<Record<(typeof ENV)[number], string>>) => { for (const k of ENV) { if (v[k] === undefined) delete process.env[k]; else process.env[k] = v[k]; } };
  const dir = mkdtempSync(join(tmpdir(), 'btk-land-'));
  const a = createApp({ dbPath: join(dir, 'buildtokey.db'), blobDir: join(dir, 'blobs'), adminKey: ADMIN });
  await new Promise<void>((r) => a.server.listen(0, r));
  const root = `http://127.0.0.1:${(a.server.address() as AddressInfo).port}`;
  const page = async (p: string) => { const r = await fetch(root + p); return { status: r.status, html: await r.text(), robots: r.headers.get('x-robots-tag') }; };
  const post = async (p: string, body: unknown) => { const r = await fetch(root + '/api/v1' + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, json: await r.json() }; };

  try {
    await t.test('private site: /smart-land is the locked home page; the check and the request are closed', async () => {
      set({});
      const home = await page('/');
      for (const p of Object.keys(LAND_PATHS)) assert.equal((await page(p)).html, home.html, `${p} must not show while private`);
      assert.equal((await post('/public/parcel-check', { query: '' })).status, 403);
      assert.equal((await post('/public/land-interest', { name: 'A', email: 'a@x.com', role: 'builder', state: 'FL', county: 'Pasco' })).status, 403);
    });

    await t.test('preview: own navigation on every page, the check card, the not-a-survey footer, no other brand', async () => {
      set({ CP_LAND_PREVIEW: '1' });
      for (const [p, key] of Object.entries(LAND_PATHS)) {
        const r = await page(p);
        assert.equal(r.status, 200, p);
        for (const href of ['/smart-land/what-it-answers', '/smart-land/coverage', '/smart-land/how-it-works', '/smart-land/faq', '/smart-land#check', '/app'])
          assert.ok(r.html.includes(`href="${href}"`), `${p} nav lacks ${href}`);
        assert.match(r.html, /BuildToKey<span>Smart Land<\/span>/);
        assert.match(r.html, /not a survey, a title search, a zoning verification letter or legal advice/);
        assert.match(r.html, /<meta name="robots" content="noindex,nofollow">/);
        const current = [...r.html.matchAll(/<a href="([^"]+)" aria-current="page">/g)].map((m) => m[1]);
        if (key === 'overview' || key === 'start') assert.equal(current.length, 0);
        else assert.ok(current.length >= 1 && current.every((h) => LAND_PATHS[h] === key), `${p} marks ${current}`);
        assert.doesNotMatch(r.html, /northspyre|titleman|regrid|lightbox/i, 'no other company’s name or brand on the page');
      }
      const home = (await page('/smart-land')).html;
      assert.match(home, /id="check"/);
      assert.match(home, /\/api\/v1\/public\/parcel-check/);
      assert.doesNotMatch(home, /innerHTML/, 'results are drawn as text, never as HTML');
      assert.match(home, /Sample layout/, 'the product picture is labeled as a sample');
      assert.equal((await page('/smart-land/faq/')).status, 200, 'trailing slash');
      const chk = await post('/public/parcel-check', { query: '' });
      assert.equal(chk.status, 400, 'the team preview can run the live check (an empty query is refused as bad input, not as closed)');
    });

    await t.test('coverage lists exactly what is loaded: the rule packs from their files and the seeded sources', async () => {
      const html = (await page('/smart-land/coverage')).html;
      const packs = [...loadRulePacks().values()];
      assert.ok(packs.length >= 1);
      for (const p of packs) {
        assert.ok(html.includes(p.name), `pack ${p.name} listed`);
        assert.ok(html.includes(`<td>${Object.keys(p.districts).length}</td>`), `${p.name} district count`);
      }
      assert.match(html, /Nationwide/);
      const srcTable = html.slice(html.indexOf('Land data sources'));
      const rows = (srcTable.match(/<tr><td>/g) ?? []).length;
      const loaded = listSources(a.db).filter((x) => (LAYERS as readonly string[]).includes(x.layer));
      assert.equal(rows, loaded.length, 'one row per loaded source — no place is listed that is not loaded');
      for (const x of loaded) assert.ok(srcTable.includes(x.label.replace(/&/g, '&amp;')), `source ${x.label} listed`);
      assert.doesNotMatch(html, /https?:\/\/[^"<]*arcgis/i, 'source URLs stay off the public page');
    });

    await t.test('request your county: checked and stored as a Smart Land lead', async () => {
      set({ CP_SITE_MODE: 'public' });
      assert.equal((await post('/public/land-interest', { name: 'A', email: 'bad', role: 'builder', state: 'FL', county: 'Pasco' })).status, 400);
      assert.equal((await post('/public/land-interest', { name: 'A', email: 'a@x.com', role: 'banker', state: 'FL', county: 'Pasco' })).status, 400);
      assert.equal((await post('/public/land-interest', { name: 'A', email: 'a@x.com', role: 'builder', state: 'Florida', county: 'Pasco' })).status, 400);
      const ok = await post('/public/land-interest', { name: 'Ana', email: 'Ana@X.com', role: 'developer', state: 'fl', county: 'Pasco County', city: 'Dade City' });
      assert.ok(ok.status < 300, String(ok.status));
      assert.match(ok.json.next, /Pasco County, FL is on the list/);
      const row: any = a.db.prepare("SELECT json FROM leads WHERE json_extract(json,'$.source') = 'smart_land'").get();
      const j = JSON.parse(row.json);
      assert.deepEqual([j.role, j.email, j.state, j.county, j.city], ['developer', 'ana@x.com', 'FL', 'Pasco', 'Dade City']);
      assert.equal((await page('/smart-land')).robots, null, 'public: indexable');
    });
  } finally {
    set(saved as any);
    a.server.close();
    a.db.close?.();
  }
});
