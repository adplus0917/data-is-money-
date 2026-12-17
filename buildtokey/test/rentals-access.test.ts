// 65 — Rentals access: the property-management company's own door (register →
// sign in → work the desk), its team seats (new people and existing platform
// accounts alike), and a builder's property handed to a PM company to manage.
// Miguel's order, Dec 17 2026: property management registers standalone and
// lands in Rentals — never inside a builder company.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';

const ADMIN = 'test-admin-key-0123456789';

test('65 rentals access: PM register, team seats, cross-company management', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'btk-pm-'));
  const a = createApp({ dbPath: join(dir, 'buildtokey.db'), blobDir: join(dir, 'blobs'), adminKey: ADMIN });
  await new Promise<void>((r) => a.server.listen(0, r));
  const root = `http://127.0.0.1:${(a.server.address() as AddressInfo).port}`;
  const base = root + '/api/v1';
  const call = async (key: string | null, method: string, path: string, body?: unknown) => {
    const headers: Record<string, string> = {};
    if (key) headers.authorization = `Bearer ${key}`;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text(); let json: any = text; try { json = JSON.parse(text); } catch { /* raw */ }
    return { status: res.status, json };
  };
  const page = async (p: string) => { const r = await fetch(root + p); return { status: r.status, html: await r.text() }; };
  const ok = (r: { status: number; json: any }, msg = '') => { assert.ok(r.status < 300, `${msg} ${r.status} ${JSON.stringify(r.json)}`); return r.json; };
  const day = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

  try {
    let pm: any, pmKey = '', pmSession = '', prop: any, unitId = '', lease: any;

    await t.test('register: a PM company opens its own account and lands as manager_owner of a management tenant', async () => {
      assert.equal((await call(null, 'POST', '/rentals/register', { company: 'Bayshore PM', contactName: 'Adriana Ortega', email: 'adriana@pm.demo', phone: '813-555-0100', password: 'adriana password 1' })).status, 400, 'terms must be accepted at the door');
      assert.equal((await call(null, 'POST', '/rentals/register', { company: 'Bayshore PM', contactName: 'Adriana Ortega', email: 'adriana@pm.demo', phone: '813-555-0100', password: 'short', acceptTerms: true })).status, 400, 'password strength enforced');
      pm = ok(await call(null, 'POST', '/rentals/register', { company: 'Bayshore PM', contactName: 'Adriana Ortega', email: 'adriana@pm.demo', phone: '813-555-0100', password: 'adriana password 1', acceptTerms: true }));
      pmKey = pm.apiKey;
      assert.equal(pm.account.role, 'manager_owner');
      assert.equal(pm.signIn, '/rentals/sign-in');
      const tenant: any = a.db.prepare('SELECT kind FROM tenants WHERE id = ?').get(pm.tenantId);
      assert.equal(tenant.kind, 'management', 'its own tenant kind — not a builder company');
      assert.equal((await call(null, 'POST', '/rentals/register', { company: 'Copycat PM', contactName: 'Adriana Ortega', email: 'adriana@pm.demo', phone: '813-555-0100', password: 'adriana password 1', acceptTerms: true })).status, 409, 'one person, one account');
      // The terms were granted at the door: the desk API answers at once.
      assert.deepEqual(ok(await call(pmKey, 'GET', '/rentals/properties')).properties, []);
    });

    await t.test('sign-in: the password door returns sessionToken and the session works the desk', async () => {
      const login = ok(await call(null, 'POST', '/auth/login', { email: 'adriana@pm.demo', password: 'adriana password 1' }));
      assert.ok(login.sessionToken && login.sessionToken.length >= 32, 'sessionToken issued');
      pmSession = login.sessionToken;
      const me = ok(await call(pmSession, 'GET', '/me'));
      assert.equal(me.role, 'manager_owner'); assert.equal(me.kind, 'management');
    });

    await t.test('the acceptance case: the PM coordinator adds rental customers and works', async () => {
      prop = ok(await call(pmSession, 'POST', '/rentals/properties', { kind: 'single_family', name: 'Maple House', address: '12 Maple St, Tampa', state: 'FL' }));
      unitId = prop.units[0].id;
      const start = new Date(); start.setUTCDate(1); const startOn = start.toISOString().slice(0, 10);
      lease = ok(await call(pmSession, 'POST', `/rentals/units/${unitId}/leases`, { residents: [{ name: 'Sam Cruz', email: 'sam@renter.demo' }], startOn, endOn: day(300), rentCents: 1800_00, dueDay: 1, depositCents: 1800_00, depositReceivedOn: day(-1), depositHolding: 'Separate non-interest account, Example Bank, Tampa' }));
      const run1 = ok(await call(pmSession, 'POST', '/rentals/charges/run', { asOf: `${startOn.slice(0, 7)}-02` }));
      assert.equal(run1.posted.filter((x: any) => x.leaseId === lease.id && x.kind === 'charge').length, 1, 'rent posts for her own portfolio');
      const inv = ok(await call(pmSession, 'POST', `/rentals/properties/${prop.id}/invites`, { email: 'sam@renter.demo', role: 'resident', leaseId: lease.id }));
      const resident = ok(await call(null, 'POST', `/rentals/invites/${inv.token}/accept`, { name: 'Sam Cruz', password: 'resident password 1', acceptTerms: true }));
      const rme = ok(await call(resident.token, 'GET', '/rentals/me'));
      assert.equal(rme.leases.length, 1);
      const stmt = ok(await call(pmSession, 'GET', '/rentals/portfolio/statement'));
      assert.deepEqual(stmt.properties.map((p: any) => p.propertyId), [prop.id]);
      // No builder surface rides along: account creation for other companies is not hers.
      assert.equal((await call(pmSession, 'POST', '/projects', { name: 'x' })).status, 403);
    });

    await t.test('team seats: a new person joins under the PM company and works its portfolio only', async () => {
      const inv = ok(await call(pmKey, 'POST', '/rentals/team/invites', { email: 'sam@ops.demo', role: 'manager_staff' }));
      assert.ok(inv.token.startsWith('tinv_'));
      assert.equal((await call(null, 'POST', `/rentals/team/invites/${inv.token}/accept`, { name: 'Sam Ops', password: 'sam password 123' })).status, 400, 'terms first');
      const joined = ok(await call(null, 'POST', `/rentals/team/invites/${inv.token}/accept`, { name: 'Sam Ops', password: 'sam password 123', acceptTerms: true }));
      const props = ok(await call(joined.token, 'GET', '/rentals/properties'));
      assert.deepEqual(props.properties.map((p: any) => p.id), [prop.id], 'the staffer sees the company portfolio');
      assert.equal(props.properties[0].myRole, 'manager');
      const mine = ok(await call(joined.token, 'POST', '/rentals/properties', { kind: 'single_family', name: 'Second House', address: '9 Oak Ave, Tampa', state: 'FL' }));
      assert.deepEqual(ok(await call(pmKey, 'GET', '/rentals/properties')).properties.map((p: any) => p.id).sort(), [prop.id, mine.id].sort(), 'work lands on the company, not the person');
      assert.equal((await call(joined.token, 'POST', '/accounts', { email: 'x@y.demo', role: 'manager_staff' })).status, 403, 'a seat is rentals-only, not an account admin');
      assert.equal((await call(null, 'POST', `/rentals/team/invites/${inv.token}/accept`, { name: 'Sam Ops', password: 'sam password 123', acceptTerms: true })).status, 409, 'an invite is used once');
      const team = ok(await call(pmKey, 'GET', '/rentals/team'));
      assert.deepEqual(team.members.map((m: any) => m.email).sort(), ['adriana@pm.demo', 'sam@ops.demo']);
    });

    await t.test('team seats: an existing platform person takes the seat on the SAME account', async () => {
      const reg = ok(await call(null, 'POST', '/auth/register', { kind: 'builder', tenantName: 'Casey Builders', name: 'Casey', email: 'casey@multi.demo', password: 'casey password 1' }));
      const caseyId = reg.owner.id, caseyKey = reg.owner.apiKey;
      ok(await call(caseyKey, 'POST', '/consents', { consentKey: 'platform_terms', version: '2026-11-29' }));
      const inv = ok(await call(pmKey, 'POST', '/rentals/team/invites', { email: 'casey@multi.demo', role: 'manager_staff' }));
      assert.equal((await call(null, 'POST', `/rentals/team/invites/${inv.token}/accept`, { password: 'wrong password 1', acceptTerms: true })).status, 401, 'the existing account proves itself');
      const joined = ok(await call(null, 'POST', `/rentals/team/invites/${inv.token}/accept`, { password: 'casey password 1', acceptTerms: true }));
      assert.equal(joined.tenantId, pm.tenantId);
      const me = ok(await call(joined.token, 'GET', '/me'));
      assert.equal(me.id, caseyId, 'same account — one person, one record');
      assert.equal(me.role, 'builder_owner', 'the home hat is untouched');
      const props = ok(await call(joined.token, 'GET', '/rentals/properties'));
      assert.ok(props.properties.some((p: any) => p.id === prop.id), 'the PM hat works on the same account');
      const team = ok(await call(pmKey, 'GET', '/rentals/team'));
      assert.equal(team.members.find((m: any) => m.accountId === caseyId)?.seat, 'invited');
      ok(await call(pmKey, 'DELETE', `/rentals/team/members/${caseyId}`));
      const after = ok(await call(joined.token, 'GET', '/rentals/properties'));
      assert.ok(!after.properties.some((p: any) => p.id === prop.id), 'removing the seat removes the hat');
      void caseyKey;
    });

    await t.test('cross-company management: a builder hands a property to the PM company', async () => {
      const reg = ok(await call(null, 'POST', '/auth/register', { kind: 'builder', tenantName: 'Harbor Builders', name: 'Harbor', email: 'harbor@b.demo', password: 'harbor password 1' }));
      const hKey = reg.owner.apiKey;
      ok(await call(hKey, 'POST', '/consents', { consentKey: 'platform_terms', version: '2026-11-29' }));
      const handed = ok(await call(hKey, 'POST', '/rentals/properties', { kind: 'single_family', name: 'Harbor Rental', address: '3 Bay Ct, Tampa', state: 'FL', managerTenantId: pm.tenantId }));
      const kept = ok(await call(hKey, 'POST', '/rentals/properties', { kind: 'single_family', name: 'Harbor Own', address: '4 Bay Ct, Tampa', state: 'FL' }));
      const pmProps = ok(await call(pmKey, 'GET', '/rentals/properties'));
      assert.ok(pmProps.properties.some((p: any) => p.id === handed.id), 'the managed property is on the PM desk');
      assert.ok(!pmProps.properties.some((p: any) => p.id === kept.id), 'what was not handed over stays invisible');
      const rr = ok(await call(pmKey, 'GET', `/rentals/properties/${handed.id}/rent-roll`));
      assert.equal(rr.unitCount, 1);
      assert.equal((await call(pmKey, 'POST', '/rentals/properties', { kind: 'single_family', name: 'x', address: 'x', state: 'FL', managerTenantId: 'ten_nope' })).status, 404, 'the managing company must exist');
    });

    await t.test('pages: the sign-in stores sessionToken, the register page is served, the desk knows the manager roles', async () => {
      const si = await page('/rentals/sign-in');
      assert.equal(si.status, 200);
      assert.match(si.html, /sessionStorage\.setItem\('btk_token',j\.sessionToken\)/);
      assert.doesNotMatch(si.html, /setItem\('btk_token',j\.token\)/, 'the bounce-back bug is gone');
      const rp = await page('/rentals/register');
      assert.equal(rp.status, 200);
      assert.ok(rp.html.includes('/api/v1/rentals/register'));
      assert.ok(rp.html.includes('/api/v1/rentals/team/invites/'), 'the same page takes a team invite');
      const desk = await page('/rentals/desk');
      assert.ok(desk.html.includes('manager_owner'), 'the desk boot knows the PM roles');
      assert.ok(desk.html.includes('/rentals/team'), 'the desk has the Team page');
      const health = ok(await call(null, 'GET', '/health'));
      assert.equal(health.ok, true);
      assert.equal(health.modules, 57, 'module 65 is mounted');
    });
  } finally {
    a.server.close();
    a.db.close?.();
  }
});
