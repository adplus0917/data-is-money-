// /app surfacing + platform-owner access (Miguel, Dec 1 2026, 9:47–9:49 PM):
// the Warranty preload, the Personal CFO and the Build tools all existed in
// the back end but a signed-in user could not reach them — no tabs carried
// their names, the warranty panel sat buried under a selected home, and the
// platform owner (admin key, role platform_admin) failed every builder gate
// in the UI and every tenant-scoped list on the server, so he saw nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { seedDemo } from '../src/demo.ts';

const ADMIN = 'test-admin-key-0123456789';

test('app views: the working surfaces are reachable, and the platform owner passes every gate', async (t) => {
  const html = readFileSync(new URL('../src/web/index.html', import.meta.url), 'utf8');

  await t.test('the tab strip carries Build, Your Personal CFO and Warranty & Service', () => {
    assert.ok(html.includes("['build', 'Build']"), 'Build tab');
    assert.ok(html.includes("['cfo', 'Your Personal CFO']"), 'CFO tab');
    assert.ok((html.match(/\['warranty', 'Warranty & Service'\]/g) || []).length >= 2, 'Warranty tab for builder AND homeowner strips');
    assert.ok(html.includes('build: buildView') && html.includes('cfo: cfoView') && html.includes('warranty: warrantyView'), 'views registered');
  });

  await t.test('empty states explain themselves instead of rendering nothing', () => {
    assert.ok(html.includes("No homes yet — that's why there's nothing to preload"), 'warranty empty state');
    assert.ok(html.includes("No approved projects yet — that's why Build is empty"), 'build empty state');
    assert.ok(html.includes('No approved projects yet</h3><p class="cap" style="margin:0">The CFO reads approved projects'), 'CFO empty state');
    assert.ok(html.includes('function buildView()') && html.includes('function cfoView()') && html.includes('function warrantyView()'));
  });

  await t.test('the CFO view reads the real accounting endpoints', () => {
    assert.ok(html.includes('/job-cost') && html.includes('/bills') && html.includes('/ledger/trial-balance?projectId='), 'job-cost + bills + trial balance wired');
  });

  await t.test('platform_admin passes every builder gate in the UI', () => {
    assert.ok(html.includes("const isBRole = (r) => ['builder_owner', 'builder_staff', 'platform_admin'].includes(r || '');"), 'the owner gate helper');
    assert.ok(html.includes('const builder = isBRole(S.me?.role);'), 'shell gives the owner the full tab strip');
    assert.ok(html.includes('const w = S.ws, isB = isBRole(S.me.role);'), 'the Preload button gate passes for the owner');
    assert.ok(!/\['builder_owner', 'builder_staff'\]\.includes\(S\.me\.role\) \? '<button type="button" id="wsPreload"/.test(html), 'no stale preload gate');
  });

  const dir = mkdtempSync(join(tmpdir(), 'cph-views-'));
  const a = createApp({ dbPath: join(dir, 'cph.db'), blobDir: join(dir, 'blobs'), adminKey: ADMIN });
  await new Promise<void>((r) => a.server.listen(0, r));
  const base = `http://127.0.0.1:${(a.server.address() as AddressInfo).port}/api/v1`;
  const call = async (key: string | null, method: string, path: string, body?: unknown) => {
    const headers: Record<string, string> = {};
    if (key) headers.authorization = `Bearer ${key}`;
    let payload: any;
    if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    const res = await fetch(base + path, { method, headers, body: payload });
    const text = await res.text();
    let json: any = text; try { json = JSON.parse(text); } catch { /* raw */ }
    return { status: res.status, json };
  };
  const ok = (r: { status: number; json: any }, msg = '') => { assert.ok(r.status < 300, `${msg} ${r.status} ${JSON.stringify(r.json)}`); return r.json; };

  try {
    const { ownerKey: O } = seedDemo(a.db);
    ok(await call(O, 'POST', '/consents', { consentKey: 'platform_terms', version: '2026-11-29' }));
    const p = ok(await call(O, 'POST', '/projects', { budgetCents: 100_000_000, area: 'south-tampa', contact: { name: 'Buyer', email: 'b@x.com', phone: '1' } }));
    const pid = p.project.id;
    ok(await call(O, 'POST', `/projects/${pid}/select`, { parcelId: 'p-a' }));
    ok(await call(O, 'POST', `/projects/${pid}/select`, { planId: 'pl-1' }));
    ok(await call(O, 'POST', `/projects/${pid}/configure`, { category: 'stairs', itemId: 'stairs-regular', confirm: true }));
    ok(await call(O, 'POST', '/prices', { kind: 'plan', id: 'pl-1', priceCents: 60_000_000, specSheetRef: 'TEST spec' }));
    ok(await call(O, 'POST', `/projects/${pid}/structure`, { system: 'stick_built' }));
    const homeId = ok(await call(O, 'POST', `/projects/${pid}/approve`, {})).homeRecordId;

    await t.test('the platform owner sees the platform: lists, preload, CFO', async () => {
      const me = ok(await call(ADMIN, 'GET', '/me'));
      assert.equal(me.role, 'platform_admin');
      const projects = ok(await call(ADMIN, 'GET', '/projects'));
      assert.ok(projects.some((x: any) => x.id === pid), 'admin project list is not empty');
      const homes = ok(await call(ADMIN, 'GET', '/homes'));
      assert.ok(homes.some((x: any) => x.id === homeId), 'admin home list is not empty');
      const pre = ok(await call(ADMIN, 'POST', `/homes/${homeId}/service-program/preload`, { closingDate: '2026-06-01' }), 'admin preload');
      assert.equal(pre.productsAdded.length, 9, 'the owner can run the preload himself');
      const cal = ok(await call(ADMIN, 'GET', `/homes/${homeId}/service-calendar?from=2026-06-01&months=12`));
      assert.ok(cal.items.length >= 30, 'calendar filled for the owner');
      ok(await call(O, 'POST', `/projects/${pid}/bills`, { vendor: 'Acme', costCode: '03-300', invoiceNo: 'A-1', amountCents: 125000, invoiceDate: '2026-06-02' }));
      const jc = ok(await call(ADMIN, 'GET', `/projects/${pid}/job-cost`));
      assert.equal(jc.totals.billedCents, 125000, 'the owner sees the money in the CFO');
      const tb = ok(await call(ADMIN, 'GET', `/ledger/trial-balance?projectId=${pid}`));
      assert.equal(tb.balanced, true);
    });
  } finally {
    a.server.close();
  }
});
