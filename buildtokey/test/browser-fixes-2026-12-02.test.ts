// Browser click-through fixes (Dec 2 2026) — the three mismatches a real
// browser pass found on the live site:
//   FIX 1: /smart-land must OPEN as the map page (layers panel + map +
//          site-details empty state on load), and a parcel click must
//          switch the card to the parcel actually clicked.
//   FIX 2: the /app sign-in screen labels its three doors — Homeowner,
//          Builder, Lender — wired to the existing flows.
//   FIX 3: /studio for a signed-in homeowner is the five-step studio flow
//          on their own record (the two-minute path inline), not a
//          descriptive card.
// Plus the landing-page imagery rule from the same day: the Warranty &
// Service panel picture must show warranty SERVICE work, not a key
// handover (the embedded asset changed; the panel still points at it).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { setLandFetch } from '../src/modules/land-providers/registry.ts';
import { SITE_IMAGES } from '../src/site-images.ts';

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

// The Furlong lot from the click-through (folio 0026923068), mocked the
// same way the fast-track traversal test mocks it.
function mockLand() {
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
}

test('FIX 1: /smart-land HTML opens as the map — auto-map marker, openMap, empty-state card', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cph-fix1-'));
  process.env.CP_SITE_MODE = 'public';
  mockLand();
  const a = await boot(dir);
  try {
    const html = await (await fetch(a.origin + '/smart-land')).text();
    assert.ok(html.includes('id="slAutoMap"'), 'smart-land carries the auto-map marker');
    assert.ok(html.includes('openMap'), 'the open-on-load map builder ships');
    assert.ok(html.includes('No parcel picked yet'), 'the site-details card opens in its empty state');
    assert.ok(html.includes('Click a parcel on the map'), 'the empty state tells the visitor what to do');
    // The layers the brief names are all in the open-on-load panel.
    for (const label of ['Street map', 'Parcels', 'Zoning', 'Flood zone', 'Water', 'Sewer', 'Wetlands']) {
      assert.ok(html.includes(label), `layer present: ${label}`);
    }
    // The smallest-parcel click rule ships (the card switches to the
    // parcel actually clicked, not the first overlapping polygon).
    assert.ok(html.includes('ringArea'), 'click picks the smallest containing parcel');
    // The check flow still works from the map page.
    const check = ok(await a.call(null, 'POST', '/public/parcel-check', { query: '15507 Furlong Cir, Odessa, FL' }));
    assert.equal(check.parcel.folio, '0026923068');
    // /land does NOT auto-open the map — its check-first flow is untouched.
    const land = await (await fetch(a.origin + '/land')).text();
    assert.ok(!land.includes('id="slAutoMap"'), '/land has no auto-map marker');
  } finally { setLandFetch(null); a.server.close(); }
});

test('FIX 2: /app sign-in screen labels the three doors', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cph-fix2-'));
  const a = await boot(dir);
  try {
    const html = await (await fetch(a.origin + '/app')).text();
    for (const needle of ['data-roledoor="household"', 'data-roledoor="builder"', 'data-roledoor="lender"', '>Homeowner<', '>Builder<', '>Lender<', 'roleDoors']) {
      assert.ok(html.includes(needle), `/app carries ${needle}`);
    }
    // The working doors stay: email+password, account key, register.
    for (const needle of ['pwLoginForm', 'loginForm', 'registerForm', 'li-email', 'li-pass']) {
      assert.ok(html.includes(needle), `/app still carries ${needle}`);
    }
  } finally { a.server.close(); }
});

test('FIX 3: /studio homeowner entry is the five-step flow on the homeowner record', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cph-fix3-'));
  process.env.CP_SITE_MODE = 'public';
  mockLand();
  const a = await boot(dir);
  try {
    const html = await (await fetch(a.origin + '/studio')).text();
    assert.ok(html.includes('viewHomeownerStudio'), 'the homeowner studio flow ships');
    assert.ok(!html.includes('Your design lives on your record'), 'the descriptive dead-end card is gone');
    for (const needle of ['Step 1 · Your project', 'Step 2 · The lot', 'Step 3 · The house', 'Step 4 · Your choices', 'Step 5 · The price check', 'data-hi', '/home-intake/land-check', '/home-intake/pick-lot', '/spine/intake-to-lot', 'Personal funds']) {
      assert.ok(html.includes(needle), `/studio carries ${needle}`);
    }
    // The flow runs end to end on the same endpoints the page calls:
    // register a homeowner → consent → the two-minute path → mocked
    // Smart Land check → the lot goes on the one record.
    const reg = await a.call(null, 'POST', '/auth/register', { name: 'Studio Homeowner', email: 'studio.homeowner@example.com', tenantName: 'Studio Household', kind: 'household', password: 'long enough pass 1' });
    assert.equal(reg.status, 201, JSON.stringify(reg.json).slice(0, 200));
    const K = reg.json.owner.apiKey as string;
    assert.ok(K);
    ok(await a.call(K, 'POST', '/consents', { consentKey: 'platform_terms', version: '2026-11-29' }));
    ok(await a.call(K, 'POST', '/home-intake', { ownsLand: true }));
    ok(await a.call(K, 'POST', '/home-intake', { timeline: '30d' }));
    ok(await a.call(K, 'POST', '/home-intake', { budgetRangeId: '100-400' }));
    ok(await a.call(K, 'POST', '/home-intake', { payment: 'cash' }));
    const up = ok(await a.call(K, 'POST', '/files', undefined, { data: Buffer.from('proof of funds'), type: 'application/pdf', headers: { 'x-file-name': 'pof.pdf' } }));
    const withProof = ok(await a.call(K, 'POST', '/home-intake/proof', { sha256: up.sha256, fileName: 'pof.pdf', amountCents: 150_000_00 }));
    assert.equal(withProof.carried.capCents, 150_000_00);
    const checked = ok(await a.call(K, 'POST', '/home-intake/land-check', { query: '15507 Furlong Cir, Odessa, FL' }));
    assert.equal(checked.intake.landReport.parcel.folio, '0026923068');
    const lot = ok(await a.call(K, 'POST', '/spine/intake-to-lot', {}));
    assert.ok(lot.lot?.id || lot.id, `lot attached: ${JSON.stringify(lot).slice(0, 200)}`);
  } finally { setLandFetch(null); a.server.close(); }
});

test('Imagery rule: the Warranty panel asset is the service-visit photo, not the handover frame', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cph-fiximg-'));
  process.env.CP_SITE_MODE = 'public';
  const a = await boot(dir);
  try {
    const home = await (await fetch(a.origin + '/')).text();
    assert.ok(home.includes('/assets/warranty.jpg'), 'the Warranty panel still shows its photo');
    const res = await fetch(a.origin + '/assets/warranty.jpg');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /image\/jpeg/);
    const served = Buffer.from(await res.arrayBuffer());
    const embedded = Buffer.from(SITE_IMAGES['warranty.jpg'], 'base64');
    assert.equal(served.length, embedded.length, 'the served asset is the embedded replacement, byte for byte');
    assert.ok(served.equals(embedded), 'served bytes match the embedded replacement');
    // A JPEG, panel-sized like the rest of the set.
    assert.equal(embedded[0], 0xff); assert.equal(embedded[1], 0xd8);
    assert.ok(embedded.length > 50_000 && embedded.length < 200_000, 'panel-sized JPEG');
  } finally { a.server.close(); }
});
