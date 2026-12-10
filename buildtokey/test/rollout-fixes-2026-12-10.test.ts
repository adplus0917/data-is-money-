// Rollout fixes (Dec 10 2026) — the defects the Coastal Pointe / ABC X team
// hit in the first days on the platform:
//   FIX 1 (Defect #5, Lianete): the Project Portal had NO way to start a
//          project — the empty state said "or you start one" with no action,
//          and /me/projects named every project by its raw id because
//          projectName never read intake.contact. The portal now carries a
//          Start-a-project form for builder roles, and project names resolve.
//   FIX 2 (Steven / sub back end): the builder invite flow existed in the
//          API but the invite email pointed at /join?token=… — a page that
//          did not exist — so a trade could never accept. The email now
//          links to /app#join=<token> and the app shell has a Join door
//          (invite details → name + password + terms → signed in).
//   FIX 3: a sub's work-order card can lock a completion photo from the
//          device (field-photos) — before, "Complete with photo" demanded a
//          SHA the sub had no way to produce in the app.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { seedDemo } from '../src/demo.ts';
import { all } from '../src/core/db.ts';

const ADMIN = 'test-admin-key-0123456789';
const V = '2026-11-29';
const shell = readFileSync(new URL('../src/web/index.html', import.meta.url), 'utf8');

async function boot() {
  const dir = mkdtempSync(join(tmpdir(), 'cph-rollout-'));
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
  return { a, call, ok, close: () => a.server.close() };
}

test('rollout fixes: project names resolve, invite email links to the Join door, sub accepts and lands on the project', async (t) => {
  const s = await boot(); t.after(() => s.close());
  const { ownerKey: O } = seedDemo(s.a.db);
  s.ok(await s.call(O, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));

  const p = s.ok(await s.call(O, 'POST', '/projects', { budgetCents: 85000000, area: 'tampa', contact: { name: 'Euclid Ave Build', email: 'buyer@x.com', phone: '1' } }));
  const pid = p.project.id;

  // FIX 1 (back end half): the portal list names the project, not its id.
  const mine = s.ok(await s.call(O, 'GET', '/me/projects'));
  assert.equal(mine.find((x: any) => x.projectId === pid)?.name, 'Euclid Ave Build');

  // FIX 2: invite a trade; the outbox email must carry the real Join link.
  const inv = s.ok(await s.call(O, 'POST', `/projects/${pid}/invites`, { email: 'crew@abcx.demo', role: 'sub', company: 'ABC X Construction Services' }));
  const ob = all(s.a.db, "SELECT body FROM outbox WHERE kind = 'invite' AND to_addr = 'crew@abcx.demo'");
  assert.equal(ob.length, 1);
  assert.match(ob[0].body, new RegExp(`/app#join=${inv.token}`));

  // The Join door's API path: public lookup, then accept → session on the project.
  const look = s.ok(await s.call(null, 'GET', `/invites/${inv.token}`));
  assert.equal(look.project, 'Euclid Ave Build');
  assert.equal(look.role, 'sub');
  const acc = s.ok(await s.call(null, 'POST', `/invites/${inv.token}/accept`, { name: 'Crew Lead', password: 'abcx-password-1', acceptTerms: true }));
  const theirs = s.ok(await s.call(acc.token, 'GET', '/me/projects'));
  assert.equal(theirs.find((x: any) => x.projectId === pid)?.role, 'sub');
  assert.equal(theirs.find((x: any) => x.projectId === pid)?.name, 'Euclid Ave Build');
});

test('rollout fixes round 3 (Steven #8): a builder runs the land check without the homeowner gates; the homeowner gate stands', async (t) => {
  const s = await boot(); t.after(() => s.close());
  const reg = s.ok(await s.call(ADMIN, 'POST', '/admin/tenants', { kind: 'builder', name: 'Coastal Pointe', ownerName: 'Steven Salazar', ownerEmail: 'steven3@example.com' }));
  s.ok(await s.call(reg.owner.apiKey, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));
  const chk = await s.call(reg.owner.apiKey, 'POST', '/home-intake/land-check', { query: '4422 W Euclid Ave' });
  assert.ok(chk.status === 200 || chk.status === 201, `land-check status ${chk.status}: ${JSON.stringify(chk.json).slice(0, 200)}`);
  assert.ok(chk.json.report && typeof chk.json.report === 'object', 'a land report comes back for the builder');
  if (chk.json.report.found === false) assert.match(String(chk.json.report.message || ''), /Hillsborough/, 'an unmatched lot says plainly which county the live check covers');
  const hh = s.ok(await s.call(ADMIN, 'POST', '/admin/tenants', { kind: 'household', name: 'Harriet Household', ownerName: 'Harriet Homeowner', ownerEmail: 'harriet3@example.com' }));
  s.ok(await s.call(hh.owner.apiKey, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));
  const gated = await s.call(hh.owner.apiKey, 'POST', '/home-intake/land-check', { query: '4422 W Euclid Ave' });
  assert.equal(gated.status, 400);
  assert.match(String(gated.json.error), /homeowners who already have their lot/);
});

test('rollout fixes round 3 (Steven #6/#10/#11/#12/#13): the served pages and shell carry the fixes', async (t) => {
  process.env.CP_SITE_MODE = 'public';
  t.after(() => { delete process.env.CP_SITE_MODE; });
  const s = await boot(); t.after(() => s.close());
  const root = s.a.server.address() as AddressInfo;
  const page = async (p: string) => (await fetch(`http://127.0.0.1:${root.port}${p}`)).text();
  const home = await page('/');
  assert.ok(home.includes('color:#1D2731'), 'home: parcel-check input text is dark on its white field — typed addresses are visible');
  assert.ok(home.includes('padding-bottom:110px'), 'home: the page bottom clears the floating Brain bubble');
  const welcome = await page('/welcome');
  assert.ok(welcome.includes('you are still signed in'), 'welcome hub: a hiccup keeps the saved login');
  assert.ok(!welcome.includes('catch(function(){try{localStorage.removeItem(WEK)'), 'welcome hub: the wipe-on-any-error boot is gone');
  const land = await page('/land');
  assert.ok(land.includes('Address or folio / parcel number'), 'land page: the field label says what it asks for');
  assert.match(shell, /offer navbox/, 'app: the Welcome journey boxes are working doors');
  assert.match(shell, /id="portalDocForm"/, 'app: the portal carries a document upload form');
  assert.match(shell, /data-portal-build/, 'app: the portal links POs & scopes into the Build tab');
  assert.match(shell, /greyed step is waiting on the step before it/, 'app: the Design steps explain themselves');
});

test('rollout fixes: the app shell carries the Join door, the portal Start-a-project form and the sub photo lock', () => {
  // FIX 2 (front end): #join= is parsed at boot and the join form exists.
  assert.match(shell, /#join=\(\[A-Za-z0-9_-\]\+\)/);
  assert.match(shell, /id="joinForm"/);
  assert.match(shell, /\/invites\/' \+ joinToken \+ '\/accept/);
  // FIX 1 (front end): builders get a Start-a-project form in the portal.
  assert.match(shell, /id="portalNewForm"/);
  assert.match(shell, /Start a project/);
  // FIX 3: the sub's work-order card uploads the completion photo to be locked.
  assert.match(shell, /data-portal-wo="photo"/);
  assert.match(shell, /\/field-photos/);
  // The sign-in screen tells trades how they get in (no separate trade sign-up).
  assert.match(shell, /Trades join by a builder's invite/);
});
