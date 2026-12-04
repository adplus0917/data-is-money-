// Smart Land v0.1 Phase 0 — the cited rule packs behind the public parcel
// check. Offline: pack files are read from the repo, the county services are
// faked with recorded ArcGIS-shaped responses (same pattern as land-live).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { polygonPerimeterFt, setLandFetch, thinRing, type LandIntel } from '../src/modules/land-providers/registry.ts';
import { parcelReport } from '../src/modules/28-site.ts';
import { evaluateForParcel, evaluatePack, findDistrict, loadRulePacks } from '../src/modules/smartland/engine.ts';

const packs = loadRulePacks();
const county = packs.get('us-fl-hillsborough-county')!;
const tampa = packs.get('us-fl-tampa')!;

test('packs: 78 verified records converted, 8 unverified held back', () => {
  assert.ok(county && tampa, 'both pack files load');
  assert.equal(Object.keys(county.districts).length, 26, 'county districts');
  assert.equal(Object.keys(tampa.districts).length, 22, 'tampa districts');
  // Every loaded standard is VERIFIED with a full citation.
  for (const p of [county, tampa]) {
    for (const d of Object.values(p.districts)) {
      for (const r of [...d.standards, ...d.modifiers]) {
        assert.equal(r.status, 'VERIFIED');
        assert.ok(r.citation?.ordinance && r.citation?.section && r.citation?.url && r.citation?.retrieved, `citation on ${r.key}`);
      }
    }
    assert.ok(p.wetland_buffers.every((r) => r.status === 'VERIFIED' && r.citation));
    assert.ok(p.water_sewer_workflow.every((s) => s.status === 'VERIFIED' && s.citation));
  }
  // The 8 unverified source records were never converted: no code note or
  // standard carries one as its source record. (Verified records' notes may
  // still CROSS-REFERENCE a gap id — that text is part of the source data.)
  const blob = JSON.stringify([county, tampa]);
  for (const id of ['T-W2', 'T-S8', 'GAP-1', 'GAP-2', 'GAP-3', 'GAP-4', 'GAP-5', 'GAP-6']) {
    assert.ok(!blob.includes(`Source record ${id}.`), `${id} not converted`);
    assert.ok(!blob.includes(`"id":"${id}"`), `${id} not a code note`);
  }
  // Tampa lot coverage is the GAP-1 unknown: RS-50 carries NO coverage number.
  const rs50 = findDistrict(tampa, 'RS-50')!;
  assert.ok(!rs50.district.standards.some((r) => r.key === 'max_lot_coverage_pct'), 'no invented Tampa coverage');
  // Building coverage and impervious surface are distinct keys (RMC-6: 35 / 60).
  const rmc6 = findDistrict(county, 'RMC-6')!;
  assert.equal(rmc6.district.standards.find((r) => r.key === 'max_lot_coverage_pct')?.value, 35);
  assert.equal(rmc6.district.standards.find((r) => r.key === 'max_impervious_pct')?.value, 60);
});

test('engine: Furlong parcel — Tier A, cited AR setbacks, existing-lot flag', () => {
  const r = evaluatePack(county, { zoningCode: 'AR', lotSqFt: 42208.85 });
  assert.equal(r.tier, 'A');
  assert.equal(r.district, 'AR');
  const f = (k: string) => r.facts.find((x) => x.key === k)!;
  assert.equal(f('setback_front_ft').value, 50);
  assert.equal(f('setback_side_ft').value, 25);
  assert.equal(f('setback_rear_ft').value, 50);
  assert.equal(f('setback_front_ft').status, 'VERIFIED');
  assert.equal(f('setback_front_ft').citation?.section, 'Sec. 6.01.01');
  assert.equal(f('min_lot_sqft').value, 217800);
  // AR's table prints NA for coverage / impervious / FAR -> explicit no source.
  assert.equal(f('max_lot_coverage_pct').status, 'NO_SOURCE');
  assert.equal(f('max_impervious_pct').status, 'NO_SOURCE');
  assert.equal(f('max_far').status, 'NO_SOURCE');
  // The guard: below-minimum lot is NEEDS_REVIEW, and nothing anywhere
  // declares the lot unbuildable.
  const flag = f('lot_vs_table_minimum');
  assert.equal(flag.status, 'NEEDS_REVIEW');
  assert.ok(r.warnings.some((w) => /Existing-lot provisions govern/.test(w)));
  assert.ok(!JSON.stringify(r).toLowerCase().includes('unbuildable'));
});

test('engine: Tampa corner-lot modifier surfaces both numbers when unknown', () => {
  const unknown = evaluatePack(tampa, { zoningCode: 'RS-150', lotSqFt: 20000 });
  assert.equal(unknown.tier, 'A');
  const rear = unknown.facts.filter((x) => x.key === 'setback_rear_ft');
  assert.ok(rear.some((x) => x.status === 'VERIFIED' && x.value === 20), 'interior rear 20');
  assert.ok(rear.some((x) => x.status === 'NEEDS_REVIEW' && x.value === 12), 'corner rear 12 flagged for review');
  const known = evaluatePack(tampa, { zoningCode: 'RS-150', lotSqFt: 20000, cornerLot: true });
  assert.equal(known.facts.find((x) => x.key === 'setback_rear_ft')?.value, 12, 'corner lot -> corner rear applies');
  assert.equal(known.facts.find((x) => x.key === 'setback_corner_ft')?.value, 15);
});

test('engine: tiers C and D when the pack cannot answer', () => {
  const c = evaluatePack(county, { zoningCode: 'MH', lotSqFt: 9000 }); // in the code, not in the pack
  assert.equal(c.tier, 'C');
  assert.equal(c.district, null);
  const d = evaluatePack(county, { zoningCode: null, lotSqFt: 9000 });
  assert.equal(d.tier, 'D');
  // Ambiguous codes (CN exists in both packs) resolve by jurisdiction signal.
  const viaSignal = evaluateForParcel(packs, { municipalityId: 'city-of-tampa', zoningSourceMunicipality: 'city-of-tampa', zoningCode: 'CN', lotSqFt: 9000 });
  assert.equal(viaSignal?.jurisdictionId, 'us-fl-tampa');
});

const furlongIntel: LandIntel = {
  state: 'FL', county: 'hillsborough', parcelId: '0026923068', address: '15507 FURLONG CIR', mailingCity: 'ODESSA',
  lotAreaSqFt: 42208.85, lotWidthFt: 205, lotDepthFt: 206, centroid: null,
  municipalityId: 'hillsborough-unincorporated', zoningCode: 'AR', zoningSourceMunicipality: 'hillsborough-unincorporated',
  zoningAllowsSingleFamilyHint: true, futureLandUse: null,
  floodZone: 'X', floodZoneSubtype: 'AREA OF MINIMAL FLOOD HAZARD', baseFloodElevationFt: null,
  water: 'unknown', sewer: 'unknown', codeEnforcementOpenCases: null,
  layers: [], completeness: { found: 3, of: 8, missing: [] }, fetchedAt: new Date().toISOString(),
};

test('thinRing: caps vertices for display, keeps the ring closed', () => {
  const big = Array.from({ length: 5000 }, (_, i) => [i, i * 2]);
  const t = thinRing(big, 100);
  assert.ok(t.length <= 101, 'thinned to the cap');
  assert.deepEqual(t[t.length - 1], big[big.length - 1], 'closing point kept');
  const small = [[0, 0], [1, 0], [1, 1], [0, 0]];
  assert.deepEqual(thinRing(small), small, 'small rings pass through untouched');
});

test('polygonPerimeterFt + parcelReport: the site card carries the perimeter from the full ring', () => {
  // A ~205 × 206 ft rectangle at Tampa latitude: perimeter ≈ 2×(205+206).
  const ring = [[-82.46, 27.95], [-82.45938, 27.95], [-82.45938, 27.95057], [-82.46, 27.95057], [-82.46, 27.95]];
  const p = polygonPerimeterFt(ring);
  assert.ok(p > 800 && p < 845, `perimeter from the county ring, got ${p}`);
  const dir = mkdtempSync(join(tmpdir(), 'cph-sl-'));
  const a = createApp({ dbPath: join(dir, 'db'), blobDir: join(dir, 'b'), adminKey: 'test-admin-key-0123456789' });
  const withPer: any = parcelReport(a.db, { ...furlongIntel, lotPerimeterFt: 824 });
  const fact = withPer.facts.find((x: any) => x.label === 'Perimeter');
  assert.ok(fact && /824 ft/.test(fact.value), 'perimeter fact on the card when the ring produced one');
  const without: any = parcelReport(a.db, furlongIntel);
  assert.ok(!without.facts.some((x: any) => x.label === 'Perimeter'), 'no perimeter fact — and no invented one — when no geometry came back');
});

test('parcelReport: contract kept, tier + cited facts gained', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cph-sl-'));
  const a = createApp({ dbPath: join(dir, 'db'), blobDir: join(dir, 'b'), adminKey: 'test-admin-key-0123456789' });
  const rep: any = parcelReport(a.db, furlongIntel);
  assert.equal(rep.found, true);
  assert.equal(rep.parcel.folio, '0026923068');
  assert.equal(rep.coverageTier, 'A');
  assert.equal(rep.smartLand.tier, 'A');
  assert.equal(rep.smartLand.district, 'AR');
  const setbacks = rep.facts.find((x: any) => x.label === 'Setbacks');
  assert.equal(setbacks.value, 'Front 50 ft · rear 50 ft · sides 25 ft');
  assert.ok(/Sec\. 6\.01\.01/.test(setbacks.source), 'setbacks carry the citation');
  const flag = rep.facts.find((x: any) => x.label === 'Existing lot — needs review');
  assert.ok(flag, 'existing-lot fact present');
  assert.ok(rep.verdict.some((v: string) => /Needs review/.test(v)));
  assert.ok(!JSON.stringify(rep).toLowerCase().includes('unbuildable'));
  const cov = rep.facts.find((x: any) => x.label === 'Lot coverage (building)');
  assert.equal(cov.value, null, 'AR coverage stays no-source');
  // Map payload: this intel carries no parcel ring, so no geometry is
  // offered — and every layer still reports its real state.
  assert.equal(rep.map.geometry, null);
  const ml = Object.fromEntries(rep.map.layers.map((l: any) => [l.key, l]));
  assert.equal(ml.zoning.state, 'data'); assert.equal(ml.zoning.value, 'AR');
  assert.equal(ml.flood.state, 'data'); assert.equal(ml.flood.value, 'X');
  assert.equal(ml.wetlands.state, 'no_source', 'wetland presence is never faked');
  assert.equal(ml.rules.state, 'data', 'cited AR setbacks make the rules layer real');
  a.server.close();
});

// ---- HTTP end-to-end over faked county services ----
const RING = [[-82.6, 28.1], [-82.5995, 28.1], [-82.5995, 28.1005], [-82.6, 28.1005], [-82.6, 28.1]];
const feat = (attributes: any, geometry?: any) => ({ features: [{ attributes, ...(geometry ? { geometry } : {}) }] });

test('endpoint: address, full folio and partial folio all answer', async () => {
  process.env.CP_SITE_MODE = 'public';
  setLandFetch(async (rawUrl: string) => {
    const url = decodeURIComponent(rawUrl);
    let body: any;
    if (rawUrl.includes('002692%25')) body = { features: [{ attributes: { folio: '0026923068', FullAddress: '15507 FURLONG CIR' } }, { attributes: { folio: '0026929999', FullAddress: '1 OTHER RD' } }] }; // the LIKE '002692%' candidates query, URL-encoded
    else if (url.includes("folio='002692'")) body = { features: [] }; // exact miss on the partial folio, like the real service
    // The Census Geocoder resolution (national layer): the Wesley Chapel
    // query resolves to Pasco County with a point; every other address in
    // this test falls back to the default county when Census has no match.
    else if (url.includes('geocoding.geo.census.gov')) body = /WESLEY/i.test(url)
      ? { result: { addressMatches: [{ matchedAddress: '5715 SHELLEY DR, WESLEY CHAPEL, FL, 33543', coordinates: { x: -82.3273, y: 28.24 }, geographies: { States: [{ STUSAB: 'FL', BASENAME: 'Florida' }], Counties: [{ BASENAME: 'Pasco', NAME: 'Pasco County' }], 'Incorporated Places': [], 'County Subdivisions': [{ BASENAME: 'Central Pasco', NAME: 'Central Pasco CCD', LSADC: 'MCD' }] } }] } }
      : { result: { addressMatches: [] } };
    else if (url.includes('maps.pascopa.com/arcgis/rest/services/Parcels/MapServer/3')) body = feat({ ParcelID: '08-26-20-0010-00000-3030', PHYS_STREET: '5715 SHELLEY LANE', PHYS_CITY: 'WESLEY CHAPEL' }, { rings: [RING] });
    else if (url.includes('maps.pascopa.com/arcgis/rest/services/Boundaries/MapServer/1')) body = { features: [] }; // outside every Pasco municipality
    else if (url.includes('maps.pascopa.com/arcgis/rest/services/Land_Use/MapServer/1')) body = feat({ ZN_TYPE: 'R1MH' });
    else if (url.includes('maps.pascopa.com/arcgis/rest/services/Land_Use/MapServer/0')) body = feat({ FLU_CODE: 'RES-6', DESCRIPTION: 'RESIDENTIAL-6 du/ga*' });
    else if (url.includes('gis.hcpafl.org')) body = feat({ folio: '0026923068', FullAddress: '15507 FURLONG CIR', SiteCity: 'ODESSA', ShapeArea: 42208.85 }, { rings: [RING] });
    else if (url.includes('DSD_Viewer_Zoning_Regulatory')) body = feat({ NZONE: 'AR', NZONE_DESC: 'Agricultural - Rural' });
    else if (url.includes('FEMA_DFIRM') || url.includes('hazards.fema.gov')) body = feat({ FLD_ZONE: 'X', ZONE_SUBTY: 'AREA OF MINIMAL FLOOD HAZARD', STATIC_BFE: -9999 });
    else body = { features: [] };
    return { ok: true, status: 200, json: async () => body };
  });
  // folioCandidates() calls the global fetch directly (pre-existing design),
  // so stub it for the candidates query only; everything else delegates.
  const realFetch = globalThis.fetch;
  (globalThis as any).fetch = async (u: any, init?: any) => {
    const s = String(u);
    if (s.includes('gis.hcpafl.org') && s.includes('002692%25')) { // LIKE '002692%', URL-encoded
      return { ok: true, status: 200, json: async () => ({ features: [{ attributes: { folio: '0026923068', FullAddress: '15507 FURLONG CIR' } }, { attributes: { folio: '0026929999', FullAddress: '1 OTHER RD' } }] }) };
    }
    return realFetch(u, init);
  };
  const dir = mkdtempSync(join(tmpdir(), 'cph-sl-http-'));
  const a = createApp({ dbPath: join(dir, 'db'), blobDir: join(dir, 'b'), adminKey: 'test-admin-key-0123456789' });
  await new Promise<void>((r) => a.server.listen(0, r));
  const base = `http://127.0.0.1:${(a.server.address() as AddressInfo).port}/api/v1`;
  const check = async (query: string) => {
    const res = await fetch(`${base}/public/parcel-check`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query }) });
    return { status: res.status, json: (await res.json()) as any };
  };
  try {
    const byAddress = await check('15507 Furlong Circle');
    assert.equal(byAddress.status, 201, JSON.stringify(byAddress.json));
    assert.equal(byAddress.json.coverageTier, 'A');
    assert.equal(byAddress.json.parcel.folio, '0026923068');
    // The map payload rides along: the county's own polygon for the parcel
    // (the faked parcel service returns RING) and per-layer real states.
    assert.equal(byAddress.json.map.geometry.type, 'Polygon');
    assert.deepEqual(byAddress.json.map.geometry.coordinates[0], RING);
    const bml = Object.fromEntries(byAddress.json.map.layers.map((l: any) => [l.key, l]));
    assert.equal(bml.zoning.state, 'data');
    assert.equal(bml.wetlands.state, 'no_source');
    const byFolio = await check('0026923068');
    assert.equal(byFolio.status, 201);
    assert.equal(byFolio.json.coverageTier, 'A');
    assert.equal(byFolio.json.parcel.address, byAddress.json.parcel.address);
    const partial = await check('002692');
    assert.equal(partial.status, 201);
    assert.ok(Array.isArray(partial.json.candidates) && partial.json.candidates.length === 2, 'partial folio still returns the pick-list');
    // The Land page serves the check form inside the hero now.
    const land = await (await fetch(`${base.replace('/api/v1', '')}/land`)).text();
    const heroAt = land.indexOf('area-hero');
    const formAt = land.indexOf('id="pcForm"');
    assert.ok(heroAt >= 0 && formAt > heroAt, 'form present on /land');
    assert.ok(formAt < land.indexOf('Everything in Smart Land'), 'form sits in the hero, above the catalog sections');
    assert.ok(/nav\.tabs\{flex-wrap:nowrap;overflow-x:auto/.test(land), 'D1 scrollable tab strip shipped');
    assert.ok(/\.pc-form\{flex-direction:column/.test(land), 'D10 stacked parcel form shipped');
    assert.ok(land.includes('createMap') && land.includes('sl-layers') && land.includes('/api/v1/public/map-parcels'), 'map-first layout (layer panel + real parcel map) shipped on /land');
    // A Pasco County address (Wesley Chapel) is COVERED now (Miguel,
    // Dec 1, 2026 — the check that used to answer "covers Hillsborough
    // County today"): the Census resolution routes it to the Pasco County
    // Property Appraiser's own records, the BOCC zoning and future-land-use
    // layers answer for unincorporated Pasco, and the lot size comes from
    // the parcel polygon. (Before Dec 1, 2026 this same query answered
    // covered:false — that behavior is gone on purpose.)
    const pasco = await check('26633 PHEASANT RUN LOT 712, WESLEY CHAPEL, FL 33544');
    assert.equal(pasco.status, 201, JSON.stringify(pasco.json).slice(0, 400));
    assert.equal(pasco.json.found, true, JSON.stringify(pasco.json).slice(0, 400));
    assert.equal(pasco.json.parcel.folio, '08-26-20-0010-00000-3030');
    assert.equal(pasco.json.parcel.municipalityId, 'pasco-unincorporated');
    assert.match(pasco.json.facts.find((f: any) => f.label === 'Zoning').value, /R1MH/);
    assert.equal(pasco.json.facts.find((f: any) => f.label === 'Future land use').value, 'RES-6');
    assert.match(pasco.json.facts.find((f: any) => f.label === 'Parcel (folio)').source, /Pasco County Property Appraiser/);
    // HYBRID FRONT PAGE (Miguel's ruling, Dec 4 2026 — one door, six
    // stages): the home page no longer opens with the hub squares. It
    // opens with the one door — the live land check — and the six grouped
    // stages; the full hub strip moved to the Platform page, unchanged:
    // Welcome Hub first and Lending Hub right after Studio Design, with
    // the hub photos wired.
    const home = await (await fetch(`${base.replace('/api/v1', '')}/`)).text();
    assert.ok(home.includes('id="pcForm"'), 'the home page opens with the live land-check door');
    assert.ok(home.includes('Check your land — free'), 'the one call to action is the land check');
    assert.ok(!home.includes('<div class="panels">'), 'the nine hub squares no longer open the home page');
    const stageAt = (name: string) => home.indexOf(`<h3>${name}</h3>`);
    assert.ok(stageAt('Land') >= 0 && stageAt('Land') < stageAt('Plan &amp; Permit') && stageAt('Plan &amp; Permit') < stageAt('Money') && stageAt('Money') < stageAt('Build') && stageAt('Build') < stageAt('Rent') && stageAt('Rent') < stageAt('Own'), 'the six stages run in journey order on the home page');
    const platform = await (await fetch(`${base.replace('/api/v1', '')}/platform`)).text();
    const panelsAt = platform.indexOf('<div class="panels">');
    assert.ok(panelsAt >= 0, 'hub squares present on the Platform page');
    const welcomeAt = platform.indexOf('tab-welcome-umbrella.jpg', panelsAt);
    const landTileAt = platform.indexOf('<strong>Smart Land</strong>', panelsAt);
    const designTileAt = platform.indexOf('<strong>Studio Design</strong>', panelsAt);
    const lendingAt = platform.indexOf('tab-lending.jpg', panelsAt);
    const buildTileAt = platform.indexOf('<strong>Build</strong>', panelsAt);
    assert.ok(welcomeAt > panelsAt && landTileAt > welcomeAt, 'Welcome Hub square first, before Smart Land');
    assert.ok(designTileAt > landTileAt && lendingAt > designTileAt && buildTileAt > lendingAt, 'Lending Hub square after Studio Design, before Build');
    assert.match(platform.slice(welcomeAt, welcomeAt + 200), /Welcome Hub/);
    assert.match(platform.slice(lendingAt, lendingAt + 200), /Lending Hub/);
  } finally {
    a.server.close();
    (globalThis as any).fetch = realFetch;
    setLandFetch(null);
    delete process.env.CP_SITE_MODE;
  }
});
