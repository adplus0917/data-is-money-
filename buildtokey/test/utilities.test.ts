// Smart Land utilities — nearest water/sewer main (Miguel, Dec 1, 2026:
// the City of Tampa map answers "nearest water / nearest sewer" for any
// address, so the parcel check must too). Offline: the Tampa-network
// services are faked with recorded ArcGIS-shaped responses (same pattern
// as smartland.test.ts); live verification happened against the real
// services — City of Tampa OpenData (arcgis.tampagov.net) and the
// county-hosted COT_Infrastructure services (maps.hillsboroughcounty.org).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.ts';
import { setLandFetch, landIntel } from '../src/modules/land-providers/registry.ts';
import { parcelReport } from '../src/modules/28-site.ts';

const feat = (attributes: any, geometry?: any) => ({ features: [{ attributes, ...(geometry ? { geometry } : {}) }] });
const line = (attributes: any, paths: number[][][]) => ({ features: [{ attributes, geometry: { paths } }] });

// Ring centered on downtown Tampa (centroid ≈ -82.4573, 27.9474).
const DT_RING = [[-82.4577, 27.9470], [-82.4567, 27.9470], [-82.4567, 27.9480], [-82.4577, 27.9480], [-82.4577, 27.9470]];
// Ring at Miguel's home, Odessa (centroid ≈ -82.5998, 28.1002).
const OD_RING = [[-82.6, 28.1], [-82.5995, 28.1], [-82.5995, 28.1005], [-82.6, 28.1005], [-82.6, 28.1]];

function stubFetch(mode: 'downtown' | 'odessa') {
  return async (rawUrl: string) => {
    const url = decodeURIComponent(rawUrl);
    let body: any = { features: [] };
    if (url.includes('gis.hcpafl.org')) {
      body = mode === 'downtown'
        ? feat({ folio: '1829050000', FullAddress: '400 N TAMPA ST', SiteCity: 'TAMPA', ShapeArea: 10000 }, { rings: [DT_RING] })
        : feat({ folio: '0026923068', FullAddress: '15507 FURLONG CIR', SiteCity: 'ODESSA', ShapeArea: 42208.85 }, { rings: [OD_RING] });
    } else if (url.includes('COT_WATER')) {
      // Water main running east-west ~219 ft north of the downtown centroid.
      if (mode === 'downtown') body = line({ FACILITYID: 'W1', DIAMETER: 12, MATERIAL: 'DIP' }, [[[-82.4583, 27.9480], [-82.4563, 27.9480]]]);
    } else if (url.includes('UtilitySewer/MapServer/6')) {
      // Gravity sewer main ~109 ft north of the downtown centroid.
      if (mode === 'downtown') body = line({ FACILITYID: 'S1', DIAMETER: 8, MATERIAL: 'VCP' }, [[[-82.4583, 27.9477], [-82.4563, 27.9477]]]);
    } else if (url.includes('UtilitySewer/MapServer/5')) {
      body = { features: [] };
    } else if (url.includes('UtilityWater/MapServer/1')) {
      body = feat({ SERVICEBY: mode === 'downtown' ? 'City of Tampa Water Service Area' : 'Hillsborough County Water Service Area' });
    } else if (url.includes('UtilitySewer/MapServer/7')) {
      body = feat({ SERVICEBY: mode === 'downtown' ? 'City of Tampa Sewer Service Area' : 'Hillsborough County Sewer Service Area' });
    } else if (url.includes('DSD_Viewer_Zoning_Regulatory')) {
      if (mode === 'odessa') body = feat({ NZONE: 'AR', NZONE_DESC: 'Agricultural - Rural' });
    } else if (url.includes('FEMA_DFIRM') || url.includes('hazards.fema.gov')) {
      body = feat({ FLD_ZONE: 'X', ZONE_SUBTY: 'AREA OF MINIMAL FLOOD HAZARD', STATIC_BFE: -9999 });
    }
    return { ok: true, status: 200, json: async () => body };
  };
}

function freshApp() {
  const dir = mkdtempSync(join(tmpdir(), 'cph-util-'));
  return createApp({ dbPath: join(dir, 'db'), blobDir: join(dir, 'b'), adminKey: 'test-admin-key-0123456789' });
}

test('utilities: downtown Tampa — nearest mains answered with distances and sources', async () => {
  setLandFetch(stubFetch('downtown') as any);
  const a = freshApp();
  try {
    const intel = await landIntel(a.db, { state: 'FL', county: 'hillsborough', parcelId: '1829050000' });
    assert.ok(intel);
    assert.equal(intel.water, 'public', 'inside the City of Tampa water service area');
    assert.equal(intel.sewer, 'public', 'inside the City of Tampa sewer service area');
    const u = intel.utilityLines!;
    assert.ok(u, 'utility lines searched');
    assert.ok(u.waterMain && u.waterMain.distanceFt >= 150 && u.waterMain.distanceFt <= 300, `water main ≈219 ft, got ${u.waterMain?.distanceFt}`);
    assert.equal(u.waterMain!.diameterIn, 12);
    assert.match(u.waterMain!.source, /COT_WATER/);
    assert.ok(u.sewerMain && u.sewerMain.distanceFt >= 60 && u.sewerMain.distanceFt <= 180, `sewer main ≈109 ft, got ${u.sewerMain?.distanceFt}`);
    assert.equal(u.sewerMain!.kind, 'gravity main');
    assert.match(u.sewerMain!.source, /City of Tampa GIS/);

    const rep: any = parcelReport(a.db, intel);
    const water = rep.facts.find((x: any) => x.label === 'Water');
    assert.match(water.value, /Nearest city water main ≈ \d+ ft away/);
    assert.match(water.source, /COT_WATER/);
    const sewer = rep.facts.find((x: any) => x.label === 'Sewer');
    assert.match(sewer.value, /Nearest city sewer main ≈ \d+ ft away — gravity main, 8 in/);
    assert.ok(rep.utilities?.waterMain, 'structured utilities on the report');
  } finally { a.server.close(); setLandFetch(null); }
});

test('utilities: Odessa (county) — no Tampa main within a mile, stated plainly', async () => {
  setLandFetch(stubFetch('odessa') as any);
  const a = freshApp();
  try {
    const intel = await landIntel(a.db, { state: 'FL', county: 'hillsborough', parcelId: '0026923068' });
    assert.ok(intel);
    const u = intel.utilityLines!;
    assert.ok(u, 'utility lines searched');
    assert.equal(u.waterMain, null);
    assert.equal(u.sewerMain, null);
    assert.equal(u.searchedRadiusFt, 5280, 'searched out to one mile before answering none');
    // The service-area polygons are designated areas and DO cover this
    // point under Hillsborough County — the report names the provider
    // instead of claiming a main is nearby.
    assert.equal(intel.water, 'public');
    const rep: any = parcelReport(a.db, intel);
    const water = rep.facts.find((x: any) => x.label === 'Water');
    assert.match(water.value, /Hillsborough County Water Service Area/);
    assert.match(water.note, /No City of Tampa water main found within 5,280 ft/);
    const sewer = rep.facts.find((x: any) => x.label === 'Sewer');
    assert.match(sewer.note, /No City of Tampa sewer main found within 5,280 ft/);
  } finally { a.server.close(); setLandFetch(null); }
});
