// Smart Land jurisdiction resolution + lot-area honesty (Miguel, Dec 1,
// 2026, evening): his live check of 1608 N MacDill Ave, Tampa came back
// Tier D — zoning / setbacks / wetlands / water / sewer all "No source" —
// because no jurisdiction source was seeded, so a City of Tampa parcel
// never reached the Tampa rule pack; and its lot size read "1,465 sq ft —
// about 139 × 89 ft" because the county's ShapeArea attribute is in Web
// Mercator square meters, not sq ft. Offline: recorded ArcGIS-shaped
// responses (same pattern as smartland.test.ts); the Tampa GIS boundary
// and zoning services were verified live the same evening.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.ts';
import { setLandFetch, landIntel, polygonAreaSqFt } from '../src/modules/land-providers/registry.ts';
import { parcelReport } from '../src/modules/28-site.ts';

const feat = (attributes: any, geometry?: any) => ({ features: [{ attributes, ...(geometry ? { geometry } : {}) }] });
const line = (attributes: any, paths: number[][][]) => ({ features: [{ attributes, geometry: { paths } }] });

// The MacDill parcel's real county geometry (139 × 89 ft lot, Tampa).
const MAC_RING = [[-82.49377558197462, 27.956849589047835], [-82.49377407909314, 27.9570930070505], [-82.49375155832898, 27.9570930070505], [-82.4933449934078, 27.95709301181138], [-82.49334649898421, 27.956849594602215], [-82.49377558197462, 27.956849589047835]];

function stubFetch(zoning: { code: string; desc: string }) {
  return async (rawUrl: string) => {
    const url = decodeURIComponent(rawUrl);
    let body: any = { features: [] };
    if (url.includes('gis.hcpafl.org')) {
      // ShapeArea deliberately carries the county's real (Mercator m²)
      // value 1465.3 — the report must NOT read it as sq ft.
      body = feat({ folio: '1805410000', FullAddress: '1608 N MACDILL AVE', SiteCity: 'TAMPA', ShapeArea: 1465.30664063 }, { rings: [MAC_RING] });
    } else if (url.includes('Boundary/MapServer/4')) {
      body = feat({ NAME: 'Tampa', MUNITYP: 'City' });
    } else if (url.includes('Planning/MapServer/28')) {
      body = feat({ ZONECLASS: zoning.code, ZONEDESC: zoning.desc });
    } else if (url.includes('UtilityWater/MapServer/1')) {
      body = feat({ SERVICEBY: 'City of Tampa Water Service Area' });
    } else if (url.includes('UtilitySewer/MapServer/7')) {
      body = feat({ SERVICEBY: 'City of Tampa Sewer Service Area' });
    } else if (url.includes('COT_WATER')) {
      body = line({ FACILITYID: 'W1', DIAMETER: 12, MATERIAL: 'DIP' }, [[[-82.4948, 27.9572], [-82.4928, 27.9572]]]);
    } else if (url.includes('UtilitySewer/MapServer/6')) {
      body = line({ FACILITYID: 'S1', DIAMETER: 8, MATERIAL: 'VCP' }, [[[-82.4948, 27.95715], [-82.4928, 27.95715]]]);
    } else if (url.includes('FEMA_DFIRM') || url.includes('hazards.fema.gov')) {
      body = feat({ FLD_ZONE: 'X', ZONE_SUBTY: 'AREA OF MINIMAL FLOOD HAZARD', STATIC_BFE: -9999 });
    }
    return { ok: true, status: 200, json: async () => body };
  };
}

function freshApp() {
  const dir = mkdtempSync(join(tmpdir(), 'cph-jur-'));
  return createApp({ dbPath: join(dir, 'db'), blobDir: join(dir, 'b'), adminKey: 'test-admin-key-0123456789' });
}

test('jurisdiction: Tampa parcel reaches the Tampa pack — RS-50 setbacks with citations', async () => {
  setLandFetch(stubFetch({ code: 'RS-50', desc: 'Residential Single Family' }) as any);
  const a = freshApp();
  try {
    const intel = await landIntel(a.db, { state: 'FL', county: 'hillsborough', parcelId: '1805410000' });
    assert.ok(intel);
    assert.equal(intel.municipalityId, 'city-of-tampa', 'boundary layer resolves the city');
    assert.equal(intel.zoningCode, 'RS-50', 'Tampa zoning layer answers for a Tampa parcel');
    const rep: any = parcelReport(a.db, intel);
    assert.equal(rep.coverageTier, 'A');
    const setbacks = rep.facts.find((x: any) => x.label === 'Setbacks');
    assert.equal(setbacks.value, 'Front 20 ft · rear 20 ft · sides 7 ft', 'RS-50 standards from the Tampa pack');
    assert.ok(/27-156/.test(setbacks.source), `setbacks carry the Tampa citation, got ${setbacks.source}`);
    const water = rep.facts.find((x: any) => x.label === 'Water');
    assert.match(water.value, /Nearest city water main/);
    const wetlands = rep.facts.find((x: any) => x.label === 'Wetlands');
    assert.match(wetlands.note, /27-286/, 'Tampa wetlands note once the jurisdiction is known');
  } finally { a.server.close(); setLandFetch(null); }
});

test('jurisdiction: PD parcel — district confirmed, sourced reason instead of bare no-source', async () => {
  setLandFetch(stubFetch({ code: 'PD', desc: 'Planned Development' }) as any);
  const a = freshApp();
  try {
    const intel = await landIntel(a.db, { state: 'FL', county: 'hillsborough', parcelId: '1805410000' });
    assert.ok(intel);
    assert.equal(intel.municipalityId, 'city-of-tampa');
    assert.equal(intel.zoningCode, 'PD');
    const rep: any = parcelReport(a.db, intel);
    assert.equal(rep.coverageTier, 'C', 'district known, no table standards — Tier C, not D');
    const zoning = rep.facts.find((x: any) => x.label === 'Zoning');
    assert.match(zoning.value, /PD/);
    assert.ok(zoning.source, 'zoning fact carries its source');
    const setbacks = rep.facts.find((x: any) => x.label === 'Setbacks');
    assert.equal(setbacks.value, null, 'no invented PD numbers');
    assert.match(setbacks.note, /Planned Development/, 'the reason names the PD ordinance path');
    assert.ok(setbacks.source, 'the reason itself is sourced');
  } finally { a.server.close(); setLandFetch(null); }
});

test('lot area: computed from the parcel polygon, never the mislabeled attribute', () => {
  const area = polygonAreaSqFt(MAC_RING);
  assert.ok(area > 11500 && area < 13000, `MacDill polygon ≈ 12,276 sq ft, got ${Math.round(area)}`);
});

test('lot area: landIntel prefers the polygon over ShapeArea', async () => {
  setLandFetch(stubFetch({ code: 'RS-50', desc: 'Residential Single Family' }) as any);
  const a = freshApp();
  try {
    const intel = await landIntel(a.db, { state: 'FL', county: 'hillsborough', parcelId: '1805410000' });
    assert.ok(intel);
    assert.ok(intel.lotAreaSqFt! > 11500 && intel.lotAreaSqFt! < 13000, `lot area from polygon, got ${intel.lotAreaSqFt}`);
    assert.notEqual(intel.lotAreaSqFt, 1465, 'not the Mercator-m² attribute read as sq ft');
    const rep: any = parcelReport(a.db, intel);
    const lot = rep.facts.find((x: any) => x.label === 'Lot size');
    assert.match(lot.value, /12,\d{3} sq ft/, `lot line consistent with its own dimensions: ${lot.value}`);
  } finally { a.server.close(); setLandFetch(null); }
});
