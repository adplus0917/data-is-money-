// CARD 2026-12-20-1632 (Miguel, Dec 20 2026) — address autocomplete for
// the land check. Miguel typed an ordinary address into the search and
// got "unable to locate" / excess-data failures. These tests pin the
// fix: (1) a type-ahead endpoint that offers the county's own addresses
// (and the Census match, and folio prefixes) as the visitor types;
// (2) spelled-out directionals ("East") normalized to the county's
// format ("E") so the check itself finds the parcel; (3) a check miss
// with near matches answers a pick-list instead of a dead end; (4) the
// state-level FDOR source never falls back to a state-wide address
// LIKE scan — a point error there is an outage, an empty point answer
// stands. County services are faked, same pattern as smartland.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { landIntel, setLandFetch, SourceDownError } from '../src/modules/land-providers/registry.ts';

const RING = [[-82.6, 28.1], [-82.5995, 28.1], [-82.5995, 28.1005], [-82.6, 28.1005], [-82.6, 28.1]];
const seenUrls: string[] = [];

function fakeFetch() {
  return async (rawUrl: string) => {
    const url = decodeURIComponent(rawUrl).replace(/\+/g, ' ');
    seenUrls.push(url);
    let body: any = { features: [] };
    if (url.includes('geocoding.geo.census.gov')) {
      body = /WESLEY/i.test(url)
        ? { result: { addressMatches: [{ matchedAddress: '5715 SHELLEY DR, WESLEY CHAPEL, FL, 33543', coordinates: { x: -82.3273, y: 28.24 }, geographies: { States: [{ STUSAB: 'FL', BASENAME: 'Florida' }], Counties: [{ BASENAME: 'Pasco', NAME: 'Pasco County' }], 'Incorporated Places': [], 'County Subdivisions': [] } }] } }
        : { result: { addressMatches: [] } };
    } else if (url.includes('gis.hcpafl.org')) {
      const isCandidates = url.includes('resultRecordCount');
      if (url.includes("LIKE '4422 W EUCLID%'") && isCandidates) body = { features: [
        { attributes: { folio: '1111111111', FullAddress: '4422 W EUCLID AVE', SiteCity: 'TAMPA' } },
        { attributes: { folio: '1111111112', FullAddress: '4424 W EUCLID AVE', SiteCity: 'TAMPA' } },
      ] };
      else if (url.includes("LIKE '1234 E 7TH%'") && isCandidates) body = { features: [
        { attributes: { folio: '2222222222', FullAddress: '1234 E 7TH AVE', SiteCity: 'TAMPA' } },
      ] };
      else if (url.includes("LIKE '1234 E 7TH%'")) body = { features: [
        { attributes: { folio: '2222222222', FullAddress: '1234 E 7TH AVE', SiteCity: 'TAMPA', ShapeArea: 5000 }, geometry: { rings: [RING] } },
      ] };
      else if (url.includes("LIKE '9999 W EUCLID%'") && isCandidates) body = { features: [
        { attributes: { folio: '3333333333', FullAddress: '9998 W EUCLID AVE', SiteCity: 'TAMPA' } },
      ] };
    }
    return { ok: true, status: 200, json: async () => body };
  };
}

test('address-suggest + check fixes (CARD 2026-12-20-1632)', async () => {
  process.env.CP_SITE_MODE = 'public';
  setLandFetch(fakeFetch() as any);
  // folioCandidates() calls the global fetch directly (pre-existing
  // design) — stub the folio-prefix query only, delegate the rest.
  const realFetch = globalThis.fetch;
  (globalThis as any).fetch = async (u: any, init?: any) => {
    const s = String(u);
    if (s.includes('gis.hcpafl.org') && s.includes('002692%25')) {
      return { ok: true, status: 200, json: async () => ({ features: [
        { attributes: { folio: '0026923068', FullAddress: '15507 FURLONG CIR' } },
        { attributes: { folio: '0026929999', FullAddress: '1 OTHER RD' } },
      ] }) };
    }
    return realFetch(u, init);
  };
  const dir = mkdtempSync(join(tmpdir(), 'cph-sugg-'));
  const a = createApp({ dbPath: join(dir, 'db'), blobDir: join(dir, 'b'), adminKey: 'test-admin-key-0123456789' });
  await new Promise<void>((r) => a.server.listen(0, r));
  const base = `http://127.0.0.1:${(a.server.address() as AddressInfo).port}/api/v1`;
  const post = async (path: string, payload: any) => {
    const res = await fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
    return { status: res.status, json: (await res.json()) as any };
  };
  try {
    // (1) Type-ahead: the county's own addresses for a partial street.
    const s1 = await post('/public/address-suggest', { query: '4422 W Euclid' });
    assert.equal(s1.status, 201, JSON.stringify(s1.json)); // POST routes answer 201 in this framework, same as parcel-check
    assert.equal(s1.json.suggestions.length, 2);
    assert.equal(s1.json.suggestions[0].kind, 'parcel');
    assert.equal(s1.json.suggestions[0].label, '4422 W EUCLID AVE, TAMPA');
    assert.equal(s1.json.suggestions[0].folio, '1111111111');
    assert.equal(s1.json.suggestions[0].value, '4422 W EUCLID AVE');

    // (2) Spelled-out directional normalizes to the county format.
    const s2 = await post('/public/address-suggest', { query: '1234 East 7th' });
    assert.equal(s2.json.suggestions.length, 1, JSON.stringify(s2.json));
    assert.equal(s2.json.suggestions[0].label, '1234 E 7TH AVE, TAMPA');

    // (3) A Census-resolved address leads the list and names its county.
    const s3 = await post('/public/address-suggest', { query: '5715 Shelley Lane, Wesley Chapel' });
    assert.ok(s3.json.suggestions.length >= 1, JSON.stringify(s3.json));
    assert.equal(s3.json.suggestions[0].kind, 'address');
    assert.match(s3.json.suggestions[0].label, /WESLEY CHAPEL/);

    // (4) Folio prefixes reuse the check's candidate query.
    const s4 = await post('/public/address-suggest', { query: '002692' });
    assert.equal(s4.json.suggestions.length, 2, JSON.stringify(s4.json));
    assert.equal(s4.json.suggestions[0].kind, 'folio');
    assert.equal(s4.json.suggestions[0].value, '0026923068');

    // (5) Too-short input answers empty, never an error.
    const s5 = await post('/public/address-suggest', { query: 'ab' });
    assert.deepEqual(s5.json, { suggestions: [] });

    // (6) The check itself now finds the spelled-out address.
    const c1 = await post('/public/parcel-check', { query: '1234 East 7th Avenue' });
    assert.equal(c1.status, 201, JSON.stringify(c1.json).slice(0, 300));
    assert.equal(c1.json.found, true);
    assert.equal(c1.json.parcel.folio, '2222222222');

    // (7) A miss with near matches answers a pick-list, not a dead end.
    const c2 = await post('/public/parcel-check', { query: '9999 W Euclid Ave' });
    assert.equal(c2.json.found, false);
    assert.equal(c2.json.covered, true);
    assert.equal(c2.json.candidates?.length, 1, JSON.stringify(c2.json).slice(0, 300));
    assert.equal(c2.json.candidates[0].folio, '3333333333');
    assert.match(c2.json.message, /one of these/);

    // (8) The public pages carry the type-ahead wiring.
    const land = await (await fetch(`${base.replace('/api/v1', '')}/land`)).text();
    assert.ok(land.includes('/api/v1/public/address-suggest') && land.includes('pc-sugg'), '/land ships the address type-ahead');
    const sl = await (await fetch(`${base.replace('/api/v1', '')}/smart-land`)).text();
    assert.ok(sl.includes('/api/v1/public/address-suggest') && sl.includes('sugg'), '/smart-land ships the address type-ahead');
  } finally {
    a.server.close();
    (globalThis as any).fetch = realFetch;
    setLandFetch(null);
    delete process.env.CP_SITE_MODE;
  }
});

test('state-level source: no state-wide address scan, ever', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cph-fdor-'));
  const a = createApp({ dbPath: join(dir, 'db'), blobDir: join(dir, 'b'), adminKey: 'test-admin-key-0123456789' });
  try {
    // Point query against the FDOR statewide table errors out: the
    // answer is a source outage (SourceDownError), and NO address LIKE
    // is ever issued against the state table (the Dec 3 timeout class).
    seenUrls.length = 0;
    setLandFetch((async (rawUrl: string) => {
      const url = decodeURIComponent(rawUrl).replace(/\+/g, ' ');
      seenUrls.push(url);
      if (url.includes('Florida_Statewide_Cadastral')) return { ok: false, status: 503, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => ({ features: [] }) };
    }) as any);
    await assert.rejects(
      landIntel(a.db, { state: 'FL', county: 'polk', address: '100 Main St', point: { lon: -81.9, lat: 28.0 } }),
      (e: any) => e instanceof SourceDownError,
    );
    assert.ok(!seenUrls.some((u) => u.includes('Florida_Statewide_Cadastral') && u.includes('LIKE')), 'no LIKE scan against the state table');

    // Point query answers empty: the empty answer stands (null), still
    // with no address scan behind it.
    seenUrls.length = 0;
    setLandFetch((async (rawUrl: string) => {
      const url = decodeURIComponent(rawUrl).replace(/\+/g, ' ');
      seenUrls.push(url);
      return { ok: true, status: 200, json: async () => ({ features: [] }) };
    }) as any);
    const none = await landIntel(a.db, { state: 'FL', county: 'polk', address: '100 Main St', point: { lon: -81.9, lat: 28.0 } });
    assert.equal(none, null);
    assert.ok(!seenUrls.some((u) => u.includes('Florida_Statewide_Cadastral') && u.includes('LIKE')), 'empty point answer stands, no scan');
  } finally {
    setLandFetch(null);
    a.server.close();
  }
});
