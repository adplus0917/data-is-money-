// Nationwide land intelligence — tested offline on recorded ArcGIS-shaped responses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { addressWhere, setLandFetch } from '../src/modules/land-providers/registry.ts';
import { createApp } from '../src/app.ts';
import { seedDemo } from '../src/demo.ts';

const ADMIN = 'test-admin-key-0123456789';
const RING = [[-82.6, 28.1], [-82.5995, 28.1], [-82.5995, 28.1005], [-82.6, 28.1005], [-82.6, 28.1]];
const feat = (attributes: any, geometry?: any) => ({ features: [{ attributes, ...(geometry ? { geometry } : {}) }] });
const NONE = { features: [] };

// Route fake responses by host/path. `over` lets a test change one service.
function fakeNet(over: Record<string, any> = {}) {
  const seen: string[] = [];
  setLandFetch(async (url: string) => {
    seen.push(url);
    const key = Object.keys(ROUTES).find((k) => url.includes(k))!;
    const v = key in over ? over[key] : ROUTES[key];
    if (v === undefined) throw new Error('unexpected ' + url);
    if (typeof v === 'number') return { ok: false, status: v, json: async () => ({}) };
    if (v instanceof Error) throw v;
    return { ok: true, status: 200, json: async () => v };
  });
  return seen;
}
const ROUTES: Record<string, any> = {
  'gis.hcpafl.org': feat({ folio: '0026923068', FullAddress: '15507 FURLONG CIR', SiteCity: 'ODESSA', ShapeArea: 42208.85 }, { rings: [RING] }),
  'DSD_Viewer_Zoning_Regulatory': feat({ NZONE: 'AR', NZONE_DESC: 'Agricultural - Rural' }),
  'FEMA_DFIRM': feat({ FLD_ZONE: 'AE', ZONE_SUBTY: null, STATIC_BFE: 9 }),
  'hazards.fema.gov': feat({ FLD_ZONE: 'X', ZONE_SUBTY: 'AREA OF MINIMAL FLOOD HAZARD', STATIC_BFE: -9999 }),
  'city-limits.test': NONE,
  'city-zoning.test': feat({ ZONE: 'RS-60', DESC: 'Residential Single Family' }),
  // Seeded Dec 1, 2026: City of Tampa GIS utility service areas + the
  // Tampa-network mains used by the nearest-main lookup (no mains near
  // the test parcel in the recorded responses).
  'UtilityWater/MapServer/1': feat({ SERVICEBY: 'City of Tampa Water Service Area' }),
  'UtilitySewer/MapServer/7': feat({ SERVICEBY: 'City of Tampa Sewer Service Area' }),
  // Seeded Dec 1, 2026 (evening): Tampa GIS municipal boundary + zoning.
  // The recorded parcel sits in unincorporated county, outside every
  // municipal boundary in the recorded responses.
  'Boundary/MapServer/4': NONE,
  'Planning/MapServer/28': NONE,
  'UtilitySewer/MapServer/6': NONE,
  'UtilitySewer/MapServer/5': NONE,
  'COT_WATER': NONE,
  'water.test': feat({ UTILITY: 'County Water' }),
  'flu.test': feat({ FLU: 'R-6' }),
  'codecases.test': NONE,
  'travis-parcels.test': feat({ PROP_ID: '123456', SITUS: '100 CONGRESS AVE', CITY: 'AUSTIN', AREA: 6000 }, { rings: [[[-97.74, 30.27], [-97.7398, 30.27], [-97.7398, 30.2702], [-97.74, 30.2702], [-97.74, 30.27]]] }),
};

test('address search handles direction prefixes and strips injection characters', () => {
  assert.equal(addressWhere('FullAddress', '4422 W Euclid Ave, Tampa'), "UPPER(FullAddress) LIKE '4422 W EUCLID%'");
  assert.equal(addressWhere('SITUS', "1 O'Brien St"), "UPPER(SITUS) LIKE '1 O''BRIEN%'");
});

test('nationwide land intelligence: most specific source wins, every layer reported, expansion by adding sources', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cph-land-'));
  const a = createApp({ dbPath: join(dir, 'db'), blobDir: join(dir, 'b'), adminKey: ADMIN });
  await new Promise<void>((r) => a.server.listen(0, r));
  const base = `http://127.0.0.1:${(a.server.address() as AddressInfo).port}/api/v1`;
  const { ownerKey } = seedDemo(a.db);
  const call = async (key: string, m: string, p: string, b?: unknown) => {
    const res = await fetch(base + p, { method: m, headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined });
    return { status: res.status, json: (await res.json()) as any };
  };
  const O = ownerKey;
  try {
    await call(O, 'POST', '/consents', { consentKey: 'platform_terms', version: '2026-11-29' });

    // Coverage map: county flood beats national; unconfigured layers say so.
    let cov = (await call(O, 'GET', '/land/coverage?state=FL&county=hillsborough&municipality=hillsborough-unincorporated')).json.layers;
    const by = (l: any[]) => Object.fromEntries(l.map((x: any) => [x.layer, x]));
    assert.equal(by(cov).flood.level, 'county');
    assert.equal(by(cov).zoning.level, 'municipality');
    assert.equal(by(cov).water_service.source, 'Water Service Area — City of Tampa GIS (OpenData/UtilityWater)', 'utility service areas seeded Dec 1, 2026');
    assert.equal(by(cov).sewer_service.source, 'Sewer Service Area — City of Tampa GIS (OpenData/UtilitySewer)');
    assert.equal(by(cov).jurisdiction.source, 'Municipal Boundary — City of Tampa GIS (OpenData/Boundary)', 'jurisdiction source seeded Dec 1, 2026');
    cov = (await call(O, 'GET', '/land/coverage?state=TX&county=travis')).json.layers;
    assert.equal(by(cov).flood.level, 'national', 'FEMA NFHL covers every state');
    assert.equal(by(cov).parcel.source, null);

    // Hillsborough: the seeded Municipal Boundary source (City of Tampa
    // GIS) resolves the jurisdiction on its own — this parcel is outside
    // every city, so the unincorporated county zoning applies directly
    // (before Dec 1, 2026 a person had to name the jurisdiction first).
    fakeNet();
    const look = (await call(O, 'GET', '/land/lookup?state=FL&county=hillsborough&folio=0026923068')).json;
    assert.equal(look.municipalityId, 'hillsborough-unincorporated');
    assert.equal(look.floodZone, 'AE');
    assert.equal(look.baseFloodElevationFt, 9);
    assert.equal(look.zoningCode, 'AR', 'jurisdiction resolved -> county zoning layer applies');
    assert.ok(!look.completeness.missing.includes('water_service'), 'water service area source is seeded (Dec 1, 2026)');
    assert.ok(look.completeness.missing.includes('future_land_use'));
    const need = await call(O, 'POST', '/land/import', { state: 'FL', county: 'hillsborough', folio: '0026923068', area: 'odessa' });
    assert.equal(need.status, 201, 'jurisdiction resolves from the boundary source — no person has to name it');
    let imp = await call(O, 'POST', '/land/import', { state: 'FL', county: 'hillsborough', folio: '0026923068', area: 'odessa', municipalityId: 'hillsborough-unincorporated' });
    assert.equal(imp.status, 201, JSON.stringify(imp.json));
    assert.equal(imp.json.intel.zoningCode, 'AR');
    assert.ok(String(imp.json.envelope.pending).includes('not encoded'), 'no zoning rules are invented');

    // Expansion — add sources; no code changes.
    const add = (b: any) => call(ADMIN, 'POST', '/admin/land-sources', b);
    assert.equal((await add({ id: 'bad', layer: 'zoning', state: 'FL', label: 'x', config: { kind: 'arcgis', url: 'http://insecure', fields: {} } })).status, 400);
    for (const s of [
      { id: 'fl-hc-city-limits', layer: 'jurisdiction', state: 'FL', county: 'hillsborough', label: 'Municipal boundaries (test)', config: { kind: 'arcgis', url: 'https://city-limits.test/q', fields: { name: 'MUNI' }, municipalityMap: { TAMPA: 'city-of-tampa' }, outsideMunicipality: 'hillsborough-unincorporated' } },
      { id: 'fl-tampa-zoning', layer: 'zoning', state: 'FL', county: 'hillsborough', municipality: 'city-of-tampa', label: 'City of Tampa zoning (test)', config: { kind: 'arcgis', url: 'https://city-zoning.test/q', fields: { code: 'ZONE', description: 'DESC' }, singleFamilyPrefixes: ['RS-'] } },
      { id: 'fl-hc-water', layer: 'water_service', state: 'FL', county: 'hillsborough', label: 'Water service areas (test)', config: { kind: 'arcgis', url: 'https://water.test/q', fields: { provider: 'UTILITY' } } },
      { id: 'fl-hc-flu', layer: 'future_land_use', state: 'FL', county: 'hillsborough', label: 'Future land use (test)', config: { kind: 'arcgis', url: 'https://flu.test/q', fields: { category: 'FLU' } } },
      { id: 'fl-hc-code', layer: 'code_enforcement', state: 'FL', county: 'hillsborough', label: 'Code enforcement cases (test)', config: { kind: 'arcgis', url: 'https://codecases.test/q', fields: { caseNo: 'CASE' } } },
      { id: 'tx-travis-parcels', layer: 'parcel', state: 'TX', county: 'travis', label: 'Travis parcels (test)', config: { kind: 'arcgis', url: 'https://travis-parcels.test/q', fields: {}, idField: 'PROP_ID', addressField: 'SITUS', cityField: 'CITY', areaField: 'AREA' } },
    ]) assert.equal((await add(s)).status, 201);

    // Outside city limits → unincorporated county zoning applies.
    let it = (await call(O, 'GET', '/land/lookup?state=FL&county=hillsborough&folio=0026923068')).json;
    assert.equal(it.municipalityId, 'hillsborough-unincorporated');
    assert.equal(it.zoningCode, 'AR');
    assert.equal(it.water, 'public');
    assert.equal(it.futureLandUse, 'R-6');
    assert.equal(it.codeEnforcementOpenCases, 0);
    assert.equal(it.completeness.found, 8, 'every layer answered (sewer service area seeded Dec 1, 2026)');

    // Inside city limits → the CITY's zoning source answers, never the county's.
    fakeNet({ 'city-limits.test': feat({ MUNI: 'Tampa' }), 'codecases.test': { features: [{ attributes: { CASE: 'CE-1' } }, { attributes: { CASE: 'CE-2' } }] } });
    it = (await call(O, 'GET', '/land/lookup?state=FL&county=hillsborough&address=4422 W Euclid Ave')).json;
    assert.equal(it.municipalityId, 'city-of-tampa');
    assert.equal(it.zoningCode, 'RS-60');
    assert.equal(it.zoningAllowsSingleFamilyHint, true);
    assert.equal(it.codeEnforcementOpenCases, 2, 'open code cases on the parcel are surfaced');
    imp = await call(O, 'POST', '/land/import', { state: 'FL', county: 'hillsborough', address: '4422 W Euclid Ave', area: 'south-tampa' });
    assert.equal(imp.json.intel.zoningSourceMunicipality, 'city-of-tampa');
    // Encode City of Tampa RS-60 (test values) → buildable, with the land report attached.
    await call(ADMIN, 'POST', '/admin/zoning-districts', { rows: [{ municipalityId: 'city-of-tampa', code: 'RS-60', source: 'TEST values', sourceAsOf: '2026-11-29', singleFamilyAllowed: true, setbacksFt: { front: 25, rear: 20, side: 7 }, maxHeightFt: 35, maxStories: 2, maxCoveragePct: 45, maxFar: null }] });
    const intel = (await call(O, 'GET', `/parcels/${imp.json.parcelId}/intel`)).json;
    assert.equal(intel.envelope.buildable, true);
    assert.equal(intel.landReport.codeEnforcementOpenCases, 2);
    assert.equal(intel.verified, false);

    // Another state: Travis County, TX parcels + national FEMA flood.
    it = (await call(O, 'GET', '/land/lookup?state=TX&county=travis&parcelId=123456')).json;
    assert.equal(it.floodZone, 'X');
    assert.equal(it.baseFloodElevationFt, null, '-9999 means no BFE');
    assert.equal(it.layers.find((l: any) => l.layer === 'flood').source, 'FEMA National Flood Hazard Layer (NFHL)');
    assert.equal(it.layers.find((l: any) => l.layer === 'zoning').status, 'no_source');

    // A place with no parcel source yet says so; outages are errors, never data.
    const nowhere = await call(O, 'GET', '/land/lookup?state=OH&county=franklin&parcelId=1');
    assert.equal(nowhere.status, 404);
    assert.ok(nowhere.json.error.includes('add one to expand'));
    fakeNet({ 'gis.hcpafl.org': 503 });
    const down = await call(O, 'GET', '/land/lookup?state=FL&county=hillsborough&folio=0026923068');
    assert.equal(down.status, 502);
    assert.ok(down.json.error.includes('nothing was guessed'));
    fakeNet({ 'DSD_Viewer_Zoning_Regulatory': new Error('timeout'), 'city-limits.test': NONE });
    it = (await call(O, 'GET', '/land/lookup?state=FL&county=hillsborough&folio=0026923068')).json;
    assert.equal(it.layers.find((l: any) => l.layer === 'zoning').status, 'error', 'a layer outage is reported, not hidden');
    assert.equal(it.zoningCode, null);
    fakeNet({ 'gis.hcpafl.org': NONE });
    assert.equal((await call(O, 'GET', '/land/lookup?state=FL&county=hillsborough&address=1 Nowhere Rd')).status, 404);
    assert.equal((await call(O, 'GET', "/land/lookup?state=FL&county=hillsborough&folio=1' OR '1'='1")).status, 400);

    // A live test against a known parcel marks a source verified.
    fakeNet();
    const tst = await call(ADMIN, 'POST', '/admin/land-sources/fl-hc-water/test', { state: 'FL', county: 'hillsborough', folio: '0026923068' });
    assert.equal(tst.status, 201, JSON.stringify(tst.json));
    assert.equal((await call(O, 'GET', '/land/sources?state=FL&county=hillsborough')).json.find((x: any) => x.id === 'fl-hc-water').verifiedAt !== null, true);
  } finally {
    setLandFetch(null);
    a.server.closeAllConnections(); a.server.close();
  }
});
