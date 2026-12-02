// Portal screens (roadmap Phase 2, Dec 2 2026) — the five role screens on the
// merged back door (modules 46–52). The merge kit was back-end only; these
// tests prove the screens EXIST in the served /app, are wired to the real
// portal APIs, and that a real session for each role navigates them:
// sign in (module 08) → my projects → the role's portal view, with the gates
// intact (homeowner totals only, sub sees no budget, non-member 404, lender
// desk shut while the channel is OFF).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { seedDemo } from '../src/demo.ts';

const ADMIN = 'test-admin-key-0123456789';
const V = '2026-11-29';

test('portal screens: the /app shell carries a Project Portal for every role, wired to modules 46–52', async (t) => {
  const html = readFileSync(new URL('../src/web/index.html', import.meta.url), 'utf8');

  await t.test('tab strip + view registration', () => {
    assert.ok((html.match(/\['portal', 'Project Portal'\]/g) || []).length >= 3, 'portal tab on builder, lender and homeowner strips');
    assert.ok(html.includes('portal: portalView'), 'view registered in the shell');
    assert.ok(html.includes('function portalView()') && html.includes('async function loadPortal()'), 'screen + loader exist');
  });

  await t.test('the screen reads and writes the real back-door APIs, nothing invented', () => {
    for (const needle of ['/me/projects', '/me/inbox', '/welcome', '/portal/projects/', '/budget', '/events',
      '/members', '/invites', '/work-orders', '/me/work-orders', '/punch-items', '/walk-progress', '/walks',
      '/lender/desk', '/lender/draw-conditions', '/lender/loans/', '/lender/draws/', '/admin/overview', '/admin/projects']) {
      assert.ok(html.includes(needle), `portal screen is wired to ${needle}`);
    }
    for (const form of ['portalInviteForm', 'portalWoForm', 'portalWalkForm', 'portalFindingForm', 'portalCondForm', 'portalProject', 'portalInboxRead']) {
      assert.ok(html.includes(form), `portal control present: ${form}`);
    }
  });

  await t.test('the gates are stated on the screens, not weakened', () => {
    assert.ok(html.includes('Homeowners see money totals only'), 'homeowner totals rule on screen');
    assert.ok(html.includes('trades join by invite only') || html.includes('Invite — trades join by invite only'), 'invite-only subs on screen');
    assert.ok(html.includes('The lender channel is OFF, so the desk is closed'), 'channel-off state rendered');
    assert.ok(html.includes('Automated recognition is on hold for the freedom-to-operate review'), 'recognition hold rendered');
  });
});

test('portal screens: real sessions navigate the back door per role', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'btk-portal-'));
  const a = createApp({ dbPath: join(dir, 'buildtokey.db'), blobDir: join(dir, 'blobs'), adminKey: ADMIN });
  await new Promise<void>((r) => a.server.listen(0, r));
  const port = (a.server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}/api/v1`;
  const call = async (key: string | null, method: string, path: string, body?: unknown) => {
    const headers: Record<string, string> = {};
    if (key) headers.authorization = `Bearer ${key}`;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text(); let json: any = text; try { json = JSON.parse(text); } catch { /* raw */ }
    return { status: res.status, json };
  };
  const ok = (r: { status: number; json: any }, msg = '') => { assert.ok(r.status < 300, `${msg} ${r.status} ${JSON.stringify(r.json)}`); return r.json; };
  try {
    // The served /app itself carries the portal (what a browser would load).
    const appRes = await fetch(`http://127.0.0.1:${port}/app`);
    assert.equal(appRes.status, 200);
    const appHtml = await appRes.text();
    assert.ok(appHtml.includes('Project Portal') && appHtml.includes('function portalView()'), 'served /app carries the portal screen');

    const { ownerKey: O } = seedDemo(a.db);
    ok(await call(O, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));
    ok(await call(ADMIN, 'PUT', '/admin/tenants/coastal-pointe/tier', { tier: 'full' }));
    const p = ok(await call(O, 'POST', '/projects', { budgetCents: 100_000_000, area: 'south-tampa', contact: { name: 'Buyer', email: 'b@x.com', phone: '1' } }));
    const pid = p.project.id;
    ok(await call(O, 'POST', `/projects/${pid}/select`, { parcelId: 'p-a' }));

    const joinAs = async (email: string, role: string) => {
      const inv = ok(await call(O, 'POST', `/projects/${pid}/invites`, { email, role }));
      ok(await call(null, 'POST', `/invites/${inv.token}/accept`, { name: email.split('@')[0], password: 'correct horse battery', acceptTerms: true }));
      const login = ok(await call(null, 'POST', '/auth/login', { email, password: 'correct horse battery' }));
      return login.sessionToken as string; // module 08's one sign-in
    };
    const HOME = await joinAs('owner@family.demo', 'homeowner');
    const SUB = await joinAs('framer@trades.demo', 'sub');

    await t.test('builder session: my projects → portal view with lines, members, next step', async () => {
      const mine = ok(await call(O, 'GET', '/me/projects'));
      assert.ok(mine.some((x: any) => x.projectId === pid && x.role === 'builder'));
      const v = ok(await call(O, 'GET', `/portal/projects/${pid}`));
      assert.equal(v.myRole, 'builder');
      assert.ok(Array.isArray(v.members) && v.members.length >= 2, 'members render for the builder');
      const w = ok(await call(O, 'GET', '/welcome'));
      assert.ok(w.projects.find((x: any) => x.projectId === pid)?.nextStep, 'Welcome Hub gives the next step');
    });

    await t.test('homeowner session: totals only — no line items anywhere in the view', async () => {
      const v = ok(await call(HOME, 'GET', `/portal/projects/${pid}`));
      assert.equal(v.myRole, 'homeowner');
      assert.ok(!('loans' in v), 'no lender detail');
      const b = ok(await call(HOME, 'GET', `/portal/projects/${pid}/budget`));
      assert.equal(b.view, 'totals');
    });

    await t.test('sub session: work orders and nothing else; budget refused', async () => {
      const v = ok(await call(SUB, 'GET', `/portal/projects/${pid}`));
      assert.equal(v.myRole, 'sub');
      assert.deepEqual(Object.keys(v).sort(), ['journey', 'lot', 'myRole', 'projectId', 'workOrders'].sort());
      assert.equal((await call(SUB, 'GET', `/portal/projects/${pid}/budget`)).status, 403);
      assert.deepEqual(ok(await call(SUB, 'GET', '/me/work-orders')), []);
    });

    await t.test('lender session: desk shut while the channel is OFF (gate preserved)', async () => {
      const lender = ok(await call(ADMIN, 'POST', '/admin/tenants', { name: 'Portal Capital', kind: 'lender', ownerEmail: 'draws@portal.demo' }));
      ok(await call(lender.owner.apiKey, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));
      assert.equal((await call(lender.owner.apiKey, 'GET', '/lender/desk')).status, 403, 'channel off → desk closed');
    });

    await t.test('admin key session: overview + every project', async () => {
      const o = ok(await call(ADMIN, 'GET', '/admin/overview'));
      assert.equal(o.lenderChannel, 'off (counsel gate)');
      assert.match(o.walkRecognition, /hold/);
      const pr = ok(await call(ADMIN, 'GET', '/admin/projects'));
      assert.ok(pr.some((x: any) => x.projectId === pid), 'admin sees the project');
      const v = ok(await call(ADMIN, 'GET', `/portal/projects/${pid}`));
      assert.equal(v.myRole, 'admin');
    });

    await t.test('non-member: the project does not leak', async () => {
      const stranger = ok(await call(ADMIN, 'POST', '/admin/tenants', { name: 'Stranger', kind: 'sub', ownerEmail: 'stranger@sub.demo' }));
      ok(await call(stranger.owner.apiKey, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));
      assert.equal((await call(stranger.owner.apiKey, 'GET', `/portal/projects/${pid}`)).status, 404);
    });
  } finally {
    a.server.closeAllConnections();
    await new Promise<void>((r) => a.server.close(() => r()));
  }
});
