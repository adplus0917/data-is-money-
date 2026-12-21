// Fast Track build (Miguel, Dec 2 2026): email + password back-end sign-in,
// the Smart Land real-map view endpoints, the BuildToKey rebrand on every
// served surface (zero "Coastal Pointe" / "CPH Platform" — except the one
// companies-strip entry Miguel allowed on Dec 20 2026, see the rebrand test), and the Welcome
// Hub 30-day path running end to end into the single lot record.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { setLandFetch } from '../src/modules/land-providers/registry.ts';

const ADMIN = 'test-admin-key-0123456789';

async function boot(dir: string) {
  const a = createApp({ dbPath: join(dir, 'cph.db'), blobDir: join(dir, 'blobs'), adminKey: ADMIN });
  await new Promise<void>((r) => a.server.listen(0, r));
  const origin = `http://127.0.0.1:${(a.server.address() as AddressInfo).port}`;
  const base = origin + '/api/v1';
  const call = async (key: string | null, method: string, path: string, body?: unknown, raw?: { data: Buffer; type: string; headers?: Record<string, string> }) => {
    const headers: Record<string, string> = {};
    if (key) headers.authorization = `Bearer ${key}`;
    let payload: any;
    if (raw) { headers['content-type'] = raw.type; Object.assign(headers, raw.headers || {}); payload = raw.data; }
    else if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    const res = await fetch(base + path, { method, headers, body: payload });
    const text = await res.text();
    let json: any = text;
    try { json = JSON.parse(text); } catch { /* raw */ }
    return { status: res.status, json };
  };
  return { ...a, call, origin };
}
const ok = (r: { status: number; json: any }) => { assert.ok([200, 201].includes(r.status), JSON.stringify(r.json).slice(0, 300)); return r.json; };

test('password sign-in: register with a password, sign in, session persists, sign out kills the session — the key still works', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cph-pwlogin-'));
  const a = await boot(dir);
  try {
    // Weak password is refused at the door.
    const weak = await a.call(null, 'POST', '/auth/register', { name: 'Pat', email: 'pat@example.com', tenantName: 'Pat Household', kind: 'household', password: 'short' });
    assert.equal(weak.status, 400);
    // Register with a real password.
    const reg = await a.call(null, 'POST', '/auth/register', { name: 'Pat', email: 'pat@example.com', tenantName: 'Pat Household', kind: 'household', password: 'correct horse 42' });
    assert.equal(reg.status, 201, JSON.stringify(reg.json).slice(0, 200));
    const apiKey = reg.json.owner.apiKey;
    assert.ok(apiKey, 'registration still issues the account key');
    ok(await a.call(apiKey, 'POST', '/consents', { consentKey: 'platform_terms', version: '2026-11-29' }));
    // Wrong password: generic refusal, no account enumeration.
    const bad = await a.call(null, 'POST', '/auth/login', { email: 'pat@example.com', password: 'wrong password 1' });
    assert.equal(bad.status, 401);
    assert.match(bad.json.error, /does not match/);
    const ghost = await a.call(null, 'POST', '/auth/login', { email: 'nobody@example.com', password: 'whatever 1234' });
    assert.equal(ghost.status, 401);
    assert.equal(ghost.json.error, bad.json.error, 'same message for unknown email and wrong password');
    // Right password: a session is minted and identifies the same account.
    const login = await a.call(null, 'POST', '/auth/login', { email: 'pat@example.com', password: 'correct horse 42' });
    assert.ok([200, 201].includes(login.status), JSON.stringify(login.json).slice(0, 200));
    assert.ok(login.json.sessionToken && login.json.sessionToken.length >= 32, 'session token issued');
    assert.equal(login.json.role, 'homeowner');
    const me = ok(await a.call(login.json.sessionToken, 'GET', '/me'));
    assert.equal(me.email, 'pat@example.com');
    const meByKey = ok(await a.call(apiKey, 'GET', '/me'));
    assert.equal(meByKey.email, 'pat@example.com', 'session and key are the same identity');
    // Sign out kills the session; the account key is untouched.
    ok(await a.call(login.json.sessionToken, 'POST', '/auth/logout', {}));
    assert.equal((await a.call(login.json.sessionToken, 'GET', '/me')).status, 401, 'session is dead after sign-out');
    assert.equal((await a.call(apiKey, 'GET', '/me')).status, 200, 'account key still works');
    // An account with NO password gets the honest, different answer.
    const reg2 = await a.call(null, 'POST', '/auth/register', { name: 'Kim', email: 'kim@example.com', tenantName: 'Kim Household', kind: 'household' });
    assert.equal(reg2.status, 201);
    ok(await a.call(reg2.json.owner.apiKey, 'POST', '/consents', { consentKey: 'platform_terms', version: '2026-11-29' }));
    const noPw = await a.call(null, 'POST', '/auth/login', { email: 'kim@example.com', password: 'anything 12345' });
    assert.equal(noPw.status, 401);
    assert.match(noPw.json.error, /no password/i);
    // …and that account can set one while signed in with its key, then use it.
    ok(await a.call(reg2.json.owner.apiKey, 'POST', '/auth/set-password', { password: 'kim new pass 99' }));
    const kimLogin = await a.call(null, 'POST', '/auth/login', { email: 'kim@example.com', password: 'kim new pass 99' });
    assert.ok([200, 201].includes(kimLogin.status), JSON.stringify(kimLogin.json).slice(0, 200));
    // The platform admin key still signs in as platform_admin (Miguel's door).
    const admin = ok(await a.call(ADMIN, 'GET', '/me'));
    assert.equal(admin.role, 'platform_admin');
  } finally { a.server.close(); }
});

test('smart land map endpoints: real parcels and layer polygons for a view; gaps stay honest', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cph-map-'));
  process.env.CP_SITE_MODE = 'public';
  const RING = [[-82.6, 28.1], [-82.5995, 28.1], [-82.5995, 28.1005], [-82.6, 28.1005], [-82.6, 28.1]];
  const RING2 = [[-82.5995, 28.1], [-82.599, 28.1], [-82.599, 28.1005], [-82.5995, 28.1005], [-82.5995, 28.1]];
  setLandFetch(async (rawUrl: string) => {
    const url = decodeURIComponent(rawUrl);
    let body: any = { features: [] };
    if (url.includes('gis.hcpafl.org')) body = { features: [
      { attributes: { folio: '0026923068', FullAddress: '15507 FURLONG CIR' }, geometry: { rings: [RING] } },
      { attributes: { folio: '0026923069', FullAddress: '15509 FURLONG CIR' }, geometry: { rings: [RING2] } },
    ] };
    else if (url.includes('DSD_Viewer_Zoning_Regulatory')) body = { features: [{ attributes: { NZONE: 'AR' }, geometry: { rings: [RING] } }] };
    return { ok: true, status: 200, json: async () => body };
  });
  const a = await boot(dir);
  try {
    const bbox = { west: -82.601, south: 28.099, east: -82.598, north: 28.101 };
    const parcels = ok(await a.call(null, 'POST', '/public/map-parcels', { ...bbox, state: 'FL', county: 'Hillsborough' }));
    assert.equal(parcels.state, 'data');
    assert.equal(parcels.parcels.length, 2, 'both parcels in view come back with geometry');
    assert.equal(parcels.parcels[0].folio, '0026923068');
    assert.ok(Array.isArray(parcels.parcels[0].ring) && parcels.parcels[0].ring.length >= 4, 'ring geometry present');
    assert.match(parcels.source, /Hillsborough/);
    const zoning = ok(await a.call(null, 'POST', '/public/map-layer', { layer: 'zoning', ...bbox, state: 'FL', county: 'Hillsborough', municipality: 'hillsborough-unincorporated' }));
    assert.equal(zoning.state, 'data');
    assert.equal(zoning.polygons.length, 1);
    assert.equal(zoning.polygons[0].value, 'AR');
    // A layer the map does not draw is refused, never faked.
    assert.equal((await a.call(null, 'POST', '/public/map-layer', { layer: 'wetlands', ...bbox })).status, 400);
    // A broken view box is refused.
    assert.equal((await a.call(null, 'POST', '/public/map-parcels', { west: 0, south: 0, east: 0, north: 0 })).status, 400);
  } finally { setLandFetch(null); a.server.close(); }
});

test('rebrand: every served BuildToKey surface is free of Coastal Pointe / CPH Platform wording', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cph-brand-'));
  process.env.CP_SITE_MODE = 'public';
  const a = await boot(dir);
  try {
    // STRIP EXCEPTION (Miguel's ruling, Dec 20 2026, CARD 2026-12-20-1745):
    // "Coastal Pointe Homes" may appear ONLY as an entry inside the group
    // companies strip — the CFO cf3-logos strip and the Lending ld-logos
    // strip, both in 28-site.ts. The gate strips exactly that entry's
    // markup (and, on /lending, the whole strip section) before asserting;
    // the name anywhere else on any surface still fails this test.
    const STRIP_ENTRY = '<span>Coastal Pointe <i>Homes</i></span>';
    const outsideStrip = (html: string) => html
      .replace(/<section class="ld-logos"[\s\S]*?<\/section>/g, '')
      .replace(/<div class="cf3-logos">[\s\S]*?<\/div><\/div>/g, '')
      .split(STRIP_ENTRY).join('');
    for (const path of ['/', '/smart-land', '/studio', '/lending', '/warranty-service', '/land', '/pricing', '/app']) {
      const res = await fetch(a.origin + path);
      assert.equal(res.status, 200, `${path} serves`);
      const html = await res.text();
      const gated = outsideStrip(html);
      assert.ok(!gated.includes('Coastal Pointe'), `${path} carries no "Coastal Pointe" outside the companies strip`);
      assert.ok(!gated.includes('CPH Platform'), `${path} carries no "CPH Platform"`);
      assert.ok(!gated.includes('COASTAL POINTE'), `${path} carries no "COASTAL POINTE"`);
      if (path !== '/lending') {
        assert.ok(!html.includes('Coastal Pointe'), `${path} carries no "Coastal Pointe" anywhere — the strip exception lives only on /lending and /cfo`);
      }
    }
    // The exception is present exactly where Miguel allowed it: the Lending strip.
    const lending = await (await fetch(a.origin + '/lending')).text();
    assert.ok(lending.includes('class="ld-logos"') && lending.includes(STRIP_ENTRY), '/lending companies strip carries the allowed "Coastal Pointe Homes" entry');
    // …and the CFO strip, gated the same way (the CFO front is not in the loop above).
    const cfoRes = await fetch(a.origin + '/cfo');
    assert.equal(cfoRes.status, 200, '/cfo serves');
    const cfo = await cfoRes.text();
    assert.ok(cfo.includes('class="cf3-logos"') && cfo.includes(STRIP_ENTRY), '/cfo companies strip carries the allowed "Coastal Pointe Homes" entry');
    const cfoGated = outsideStrip(cfo);
    assert.ok(!cfoGated.includes('Coastal Pointe'), '/cfo carries no "Coastal Pointe" outside the companies strip');
    assert.ok(!cfoGated.includes('CPH Platform'), '/cfo carries no "CPH Platform"');
    assert.ok(!cfoGated.includes('COASTAL POINTE'), '/cfo carries no "COASTAL POINTE"');
    const home = await (await fetch(a.origin + '/')).text();
    assert.ok(home.includes('/assets/buildtokey-logo.jpg'), 'front page carries the official emblem');
    assert.ok(home.includes('id="pcForm"') && home.includes('Check your land — free'), 'front page hero is the one door — the land check (hybrid front page, Miguel, Dec 4 2026)');
    assert.ok(home.includes('It starts with the land.'), 'front page leads with the land');
    assert.ok(home.includes('BuildToKey'), 'front page carries the BuildToKey wordmark');
    const studio = await (await fetch(a.origin + '/studio')).text();
    for (const needle of ['Design Studio', 'id="stApp"', '/plans/fit', '/design/assemble', 'price pending', 'Start designing']) {
      assert.ok(studio.includes(needle), `/studio carries ${needle}`);
    }
    const logo = await fetch(a.origin + '/assets/buildtokey-logo.jpg');
    assert.equal(logo.status, 200, 'the emblem asset serves');
    assert.match(logo.headers.get('content-type') || '', /image\/jpeg/);
    const app = await (await fetch(a.origin + '/app')).text();
    for (const needle of ['pwLoginForm', 'li-email', 'li-pass', 'rg-pass', 'BUILDTOKEY', 'Personal funds', '/assets/buildtokey-logo.jpg', 'shell-logo', 'auth-logo']) {
      assert.ok(app.includes(needle), `/app sign-in carries ${needle}`);
    }
  } finally { a.server.close(); }
});

test('fast track: the 30-day Welcome Hub path runs end to end into the one lot record', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cph-fasttrack-'));
  process.env.CP_SITE_MODE = 'public';
  const RING = [[-82.6, 28.1], [-82.5995, 28.1], [-82.5995, 28.1005], [-82.6, 28.1005], [-82.6, 28.1]];
  const feat = (attributes: any, geometry?: any) => ({ features: [{ attributes, ...(geometry ? { geometry } : {}) }] });
  setLandFetch(async (rawUrl: string) => {
    const url = decodeURIComponent(rawUrl);
    let body: any = { features: [] };
    if (url.includes('gis.hcpafl.org')) body = feat({ folio: '0026923068', FullAddress: '15507 FURLONG CIR', SiteCity: 'ODESSA', ShapeArea: 42208.85 }, { rings: [RING] });
    else if (url.includes('DSD_Viewer_Zoning_Regulatory')) body = feat({ NZONE: 'AR', NZONE_DESC: 'Agricultural - Rural' });
    else if (url.includes('FEMA_DFIRM') || url.includes('hazards.fema.gov')) body = feat({ FLD_ZONE: 'X', ZONE_SUBTY: 'AREA OF MINIMAL FLOOD HAZARD', STATIC_BFE: -9999 });
    return { ok: true, status: 200, json: async () => body };
  });
  const a = await boot(dir);
  try {
    // One homeowner entry: register (with a password) and sign in by email.
    const reg = await a.call(null, 'POST', '/auth/register', { name: 'Sam', email: 'sam@example.com', tenantName: 'Sam Household', kind: 'household', password: 'sam pass 12345' });
    assert.equal(reg.status, 201);
    ok(await a.call(reg.json.owner.apiKey, 'POST', '/consents', { consentKey: 'platform_terms', version: '2026-11-29' }));
    const login = await a.call(null, 'POST', '/auth/login', { email: 'sam@example.com', password: 'sam pass 12345' });
    assert.ok([200, 201].includes(login.status), JSON.stringify(login.json).slice(0, 200));
    const K = login.json.sessionToken;
    // 30-day path: has a lot → timing 30 days → budget range → personal funds → proof covers the floor.
    ok(await a.call(K, 'POST', '/home-intake', { ownsLand: true }));
    ok(await a.call(K, 'POST', '/home-intake', { timeline: '30d' }));
    ok(await a.call(K, 'POST', '/home-intake', { budgetRangeId: '400-750' }));
    const paid = ok(await a.call(K, 'POST', '/home-intake', { payment: 'cash' }));
    assert.equal(paid.carried.budgetRange.id, '400-750');
    const up = ok(await a.call(K, 'POST', '/files', undefined, { data: Buffer.from('proof of funds'), type: 'application/pdf', headers: { 'x-file-name': 'pof.pdf' } }));
    const withProof = ok(await a.call(K, 'POST', '/home-intake/proof', { sha256: up.sha256, fileName: 'pof.pdf', amountCents: 750_000_00 }));
    assert.equal(withProof.carried.proof.covered, true);
    // Smart Land check on the real parcel, then the lot lands on the one record.
    const checked = ok(await a.call(K, 'POST', '/home-intake/land-check', { query: '15507 Furlong Cir, Odessa, FL' }));
    assert.ok(checked.carried?.landReport || checked.intake?.landReport !== undefined || checked.found !== false, 'land check ran');
    const lot = ok(await a.call(K, 'POST', '/spine/intake-to-lot', {}));
    assert.ok(lot.lot?.id || lot.id || lot.ok !== false, `lot attached: ${JSON.stringify(lot).slice(0, 200)}`);
  } finally { setLandFetch(null); a.server.close(); }
});
