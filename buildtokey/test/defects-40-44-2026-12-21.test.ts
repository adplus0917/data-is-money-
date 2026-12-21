// Defects #40–44 (Andrea Zola, Dec 20 2026) — the add-project flow fixes:
//   #40 a SPEC HOUSE path (built to sell later — no buyer, no pre-approval
//       letter, never trapped at the funding step) + funding switching
//       that preserves entered data;
//   #41 the add-project lot step runs the same county machinery as the
//       public Smart Land check (Census → county parcel → candidates),
//       plus a manual lot-entry path flagged "pending verification";
//   #42 before acceptance, the county-verified address + owner are on the
//       report for explicit confirmation, an address-text match carries a
//       caution, and a wrongly accepted lot is removable;
//   #43 an accepted lot opens a register project the same moment, so it
//       shows in the Project Portal (/me/projects) with no detour;
//   #10-family the Build desk sign-in stored the WRONG field (j.token
//       from an endpoint that returns sessionToken) — the desk bounced
//       every user back to sign-in forever;
//   #7/#9 the zoning-jurisdiction list comes from the land registry, and
//       demo/sample lots are flagged as such on /lots.
// Offline: county services are faked with recorded ArcGIS-shaped
// responses (same pattern as smartland.test.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { seedDemo } from '../src/demo.ts';
import { setLandFetch } from '../src/modules/land-providers/registry.ts';
import { parcelReport } from '../src/modules/28-site.ts';
import { capCents, evaluateMatch } from '../src/modules/40-home-intake.ts';

const ADMIN = 'test-admin-key-0123456789';
const V = '2026-11-29';
const RING = [[-82.6, 28.1], [-82.5995, 28.1], [-82.5995, 28.1005], [-82.6, 28.1], [-82.6, 28.1]];
const feat = (attributes: any, geometry?: any) => ({ features: [{ attributes, ...(geometry ? { geometry } : {}) }] });

function stubCountyServices() {
  setLandFetch(async (rawUrl: string) => {
    const url = decodeURIComponent(rawUrl);
    let body: any;
    if (url.includes('geocoding.geo.census.gov')) body = { result: { addressMatches: [{ matchedAddress: '4422 W EUCLID AVE, TAMPA, FL, 33607', coordinates: { x: -82.48, y: 27.96 }, geographies: { States: [{ STUSAB: 'FL', BASENAME: 'Florida' }], Counties: [{ BASENAME: 'Hillsborough', NAME: 'Hillsborough County' }], 'Incorporated Places': [{ BASENAME: 'Tampa' }], 'County Subdivisions': [] } }] } };
    else if (url.includes('gis.hcpafl.org') && url.includes('MapServer/0')) body = feat({ folio: '0026923068', FullAddress: '4422 W EUCLID AVE', SiteCity: 'TAMPA', Owner1: 'DOE JOHN', Owner2: 'DOE JANE', ShapeArea: 7500 }, { rings: [RING] });
    else if (url.includes('DSD_Viewer_Zoning_Regulatory')) body = feat({ NZONE: 'RS-50', NZONE_DESC: 'Residential, Single-Family' });
    else if (url.includes('FEMA_DFIRM') || url.includes('hazards.fema.gov')) body = feat({ FLD_ZONE: 'X', ZONE_SUBTY: 'AREA OF MINIMAL FLOOD HAZARD', STATIC_BFE: -9999 });
    else body = { features: [] };
    return { ok: true, status: 200, json: async () => body };
  });
  // folioCandidates() calls the global fetch directly — stub the LIKE
  // candidates query only; everything else (incl. this test's own HTTP)
  // delegates to the real fetch.
  const realFetch = globalThis.fetch;
  (globalThis as any).fetch = async (u: any, init?: any) => {
    const s = String(u);
    if (s.includes('gis.hcpafl.org') && s.includes('002692%25')) {
      return { ok: true, status: 200, json: async () => ({ features: [{ attributes: { folio: '0026923068', FullAddress: '4422 W EUCLID AVE', Owner1: 'DOE JOHN' } }, { attributes: { folio: '0026929999', FullAddress: '1 OTHER RD', Owner1: 'SMITH ANN' } }] }) };
    }
    return realFetch(u, init);
  };
  return () => { (globalThis as any).fetch = realFetch; setLandFetch(null); };
}

async function bootApp() {
  const dir = mkdtempSync(join(tmpdir(), 'cph-d4044-'));
  const a = createApp({ dbPath: join(dir, 'db'), blobDir: join(dir, 'b'), adminKey: ADMIN });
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
  const { ownerKey: O } = seedDemo(a.db);
  const agree = async (key: string) => { const r = await call(key, 'POST', '/consents', { consentKey: 'platform_terms', version: V }); assert.ok(r.status < 300, `consent ${r.status}`); };
  await agree(O);
  const newHomeowner = async (email: string) => {
    const ho = await call(O, 'POST', '/accounts', { email, role: 'homeowner' });
    assert.ok(ho.status < 300, `account ${ho.status} ${JSON.stringify(ho.json)}`);
    await agree(ho.json.apiKey);
    return ho.json.apiKey as string;
  };
  return { a, call, O, newHomeowner };
}
const ok = (r: { status: number; json: any }, msg = '') => { assert.ok(r.status < 300, `${msg} ${r.status} ${JSON.stringify(r.json)}`); return r.json; };

test('#40 unit: a spec intake has no cap and is never stopped by the funding gate', () => {
  assert.equal(capCents({ payment: 'loan', proofs: [], preApprovals: [], projectKind: 'spec' }), null);
  assert.equal(capCents({ payment: null, proofs: [], preApprovals: [], projectKind: 'spec' }), null);
  const m = evaluateMatch({ payment: 'loan', lenderStatus: 'needs_lender', proofs: [], preApprovals: [], desiredBuildCents: 9_000_000_00, projectKind: 'spec' });
  assert.equal(m.spec, true);
  assert.equal(m.stopped, false);
  // The buyer path is unchanged: no letter still means no cap.
  assert.equal(capCents({ payment: 'loan', proofs: [], preApprovals: [], projectKind: 'presale' }), null);
  assert.equal(capCents({ payment: 'loan', proofs: [], preApprovals: [] }), null);
});

test('#42 unit: the parcel report carries the owner of record and flags an address-text match', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cph-d42-'));
  const a = createApp({ dbPath: join(dir, 'db'), blobDir: join(dir, 'b'), adminKey: ADMIN });
  const intel: any = {
    state: 'FL', county: 'hillsborough', parcelId: '0026923068', address: '15507 FURLONG CIR', mailingCity: 'ODESSA',
    owner: 'SMITH ANN', matchedBy: 'address',
    lotAreaSqFt: 42208.85, lotWidthFt: 205, lotDepthFt: 206, centroid: null,
    municipalityId: 'hillsborough-unincorporated', zoningCode: 'AR', zoningSourceMunicipality: 'hillsborough-unincorporated',
    zoningAllowsSingleFamilyHint: true, futureLandUse: null,
    floodZone: 'X', floodZoneSubtype: 'AREA OF MINIMAL FLOOD HAZARD', baseFloodElevationFt: null,
    water: 'unknown', sewer: 'unknown', codeEnforcementOpenCases: null,
    layers: [], completeness: { found: 3, of: 8, missing: [] }, fetchedAt: new Date().toISOString(),
  };
  const rep: any = parcelReport(a.db, intel);
  assert.equal(rep.parcel.owner, 'SMITH ANN');
  assert.equal(rep.matchedBy, 'address');
  const ownerFact = rep.facts.find((f: any) => f.label === 'Owner on record');
  assert.ok(ownerFact && ownerFact.value === 'SMITH ANN', 'owner fact on the report');
  assert.ok(rep.verdict.some((v: string) => /confirm the folio/i.test(v)), 'address-matched parcels carry the confirm-the-folio caution');
  a.server.close();
});

test('#40 + #41 + #43: spec house end-to-end — county check, conversion with no letter, project in the portal', async () => {
  const unstub = stubCountyServices();
  const { a, call, newHomeowner } = await bootApp();
  try {
    const K = await newHomeowner('spec@home.demo');
    ok(await call(K, 'POST', '/home-intake', { projectKind: 'spec', ownsLand: true, timeline: '30d', budgetRangeId: '400-750' }));
    const chk = ok(await call(K, 'POST', '/home-intake/land-check', { query: '4422 W Euclid Ave' }), 'land-check');
    assert.equal(chk.intake.landReport.found, true, JSON.stringify(chk.intake.landReport).slice(0, 300));
    // The county record rides on the report for explicit confirmation.
    assert.equal(chk.intake.landReport.parcel.folio, '0026923068');
    assert.equal(chk.intake.landReport.parcel.owner, 'DOE JOHN & DOE JANE');
    assert.equal(chk.intake.landReport.matchedBy, 'point');
    // No letter, no proof, no buyer — the conversion must NOT stop.
    const conv = ok(await call(K, 'POST', '/spine/intake-to-lot', {}), 'intake-to-lot');
    assert.equal(conv.spec, true);
    assert.ok(conv.projectId, 'the conversion opened the portal project');
    assert.equal(conv.lot.projectId, conv.projectId);
    // Defect #43: the accepted lot's project is in the Project Portal list.
    const mine = ok(await call(K, 'GET', '/me/projects'), 'me/projects');
    assert.ok(mine.some((p: any) => p.projectId === conv.projectId), 'accepted spec project shows in /me/projects');
    const proj = mine.find((p: any) => p.projectId === conv.projectId);
    assert.match(proj.name, /EUCLID/i, 'the portal names the project by its lot');
    // And the lot record itself reports the link.
    const myLot = ok(await call(K, 'GET', '/spine/my-lot'), 'my-lot');
    assert.equal(myLot.lot.projectId, conv.projectId);
    assert.equal(myLot.lot.hasEnvelope, true);
  } finally { a.server.close(); unstub(); }
});

test('#40: presale with no letter still stops at conversion — and funding can be switched without losing data', async () => {
  const { a, call, newHomeowner } = await bootApp();
  try {
    const K = await newHomeowner('presale@home.demo');
    ok(await call(K, 'POST', '/home-intake', { ownsLand: true, timeline: '30d', budgetRangeId: '400-750', payment: 'loan', lenderStatus: 'needs_lender' }));
    const conv = await call(K, 'POST', '/spine/intake-to-lot', {});
    assert.equal(conv.status, 409, JSON.stringify(conv.json));
    assert.match(String(conv.json.error), /stop_gate:no_lender/);
    // The way out of the trap: switch funding — everything entered stays.
    const sw = ok(await call(K, 'POST', '/home-intake', { payment: 'cash' }), 'switch funding');
    assert.equal(sw.intake.payment, 'cash');
    assert.equal(sw.intake.budgetRangeId, '400-750');
    assert.equal(sw.intake.lenderStatus, 'needs_lender', 'the earlier answer stays on the record');
    // And switching the project kind to spec clears the gate entirely.
    const sk = ok(await call(K, 'POST', '/home-intake', { projectKind: 'spec' }), 'switch kind');
    assert.equal(sk.intake.projectKind, 'spec');
    assert.equal(sk.carried.capCents, null);
  } finally { a.server.close(); }
});

test('#41: manual lot entry is never blocked and lands flagged pending verification; spec converts from it', async () => {
  const { a, call, newHomeowner } = await bootApp();
  try {
    const K = await newHomeowner('manual@home.demo');
    ok(await call(K, 'POST', '/home-intake', { projectKind: 'spec', ownsLand: true, timeline: '30d', budgetRangeId: '100-400' }));
    const man = ok(await call(K, 'POST', '/home-intake/manual-lot', { address: '1234 Notindexed Rd, Tampa, FL', folio: '9999999999' }), 'manual-lot');
    assert.equal(man.intake.landReport.found, true);
    assert.equal(man.intake.landReport.manual, true);
    assert.equal(man.intake.landReport.verification, 'pending');
    const conv = ok(await call(K, 'POST', '/spine/intake-to-lot', {}), 'convert manual');
    assert.ok(conv.projectId, 'a hand-entered lot still opens the project');
    const mine = ok(await call(K, 'GET', '/me/projects'), 'me/projects');
    assert.ok(mine.some((p: any) => p.projectId === conv.projectId));
  } finally { a.server.close(); }
});

test('#42 + #43: removing a wrongly accepted lot unwinds the record and its synced draft project', async () => {
  const unstub = stubCountyServices();
  const { a, call, newHomeowner } = await bootApp();
  try {
    const K = await newHomeowner('remove@home.demo');
    ok(await call(K, 'POST', '/home-intake', { projectKind: 'spec', ownsLand: true, timeline: '30d', budgetRangeId: '400-750' }));
    ok(await call(K, 'POST', '/home-intake/land-check', { query: '4422 W Euclid Ave' }), 'land-check');
    const conv = ok(await call(K, 'POST', '/spine/intake-to-lot', {}), 'convert');
    const rm = ok(await call(K, 'POST', '/spine/intake-lot/remove', {}), 'remove');
    assert.equal(rm.removedProjectId, conv.projectId, 'the intake-synced draft project is removed with the lot');
    const mine = ok(await call(K, 'GET', '/me/projects'), 'me/projects after');
    assert.ok(!mine.some((p: any) => p.projectId === conv.projectId), 'the project is gone from the portal list');
    const after = ok(await call(K, 'GET', '/home-intake'), 'intake after');
    assert.equal(after.intake.landReport, null, 'the land side of the intake is cleared');
    const myLot = ok(await call(K, 'GET', '/spine/my-lot'), 'my-lot after');
    assert.ok(!myLot.lot || (myLot.lot.projectId === null && myLot.lot.hasEnvelope === false), 'the lot record is unwound');
  } finally { a.server.close(); unstub(); }
});

test('#41: the in-flow address suggest answers folio prefixes from the county candidates', async () => {
  const unstub = stubCountyServices();
  const { a, call, newHomeowner } = await bootApp();
  try {
    const K = await newHomeowner('suggest@home.demo');
    ok(await call(K, 'POST', '/home-intake', { ownsLand: true }));
    const sug = ok(await call(K, 'POST', '/home-intake/address-suggest', { q: '002692' }), 'suggest');
    assert.ok(sug.suggestions.some((s: any) => s.folio === '0026923068'), JSON.stringify(sug).slice(0, 300));
  } finally { a.server.close(); unstub(); }
});

test('#7/#9: jurisdictions come from the registry; demo lots are flagged on /lots', async () => {
  const { a, call, O } = await bootApp();
  try {
    const j = ok(await call(O, 'GET', '/land/jurisdictions'), 'jurisdictions');
    const ids = j.jurisdictions.map((x: any) => x.id);
    assert.ok(ids.includes('city-of-tampa'), 'Tampa present');
    assert.ok(ids.includes('hillsborough-unincorporated'), 'unincorporated Hillsborough present');
    assert.ok(ids.some((id: string) => id.includes('pasco')), `Pasco jurisdictions present — the dropdown no longer stops at Hillsborough: ${ids.join(', ')}`);
    const lots = ok(await call(O, 'GET', '/lots'), 'lots');
    assert.ok(lots.lots.length > 0, 'seeded lots listed');
    for (const item of lots.lots) assert.equal(typeof item.demo, 'boolean', 'every lot row carries the demo flag');
    const demo = lots.lots.find((x: any) => x.parcel.id === 'p-a');
    assert.ok(demo && demo.demo === true, 'the seeded sample lot is flagged demo');
    assert.match(demo.parcel.source, /DEMO/i);
  } finally { a.server.close(); }
});

test('sign-in loop: the Build desk stores the token the login endpoint actually returns', () => {
  const desk = readFileSync(join(process.cwd(), 'src/modules/62-build-site.ts'), 'utf8');
  assert.ok(desk.includes('j.sessionToken'), 'build desk sign-in reads sessionToken');
  assert.ok(!desk.includes("setItem('btk_token',j.token)"), 'the undefined-field store that caused the loop is gone');
  // One shared session across surfaces: every front door writes both keys.
  const site = readFileSync(join(process.cwd(), 'src/modules/28-site.ts'), 'utf8');
  assert.ok(site.includes("setItem('btk_token'"), 'hub/studio sign-in shares the session with the desks');
  const app = readFileSync(join(process.cwd(), 'src/web/index.html'), 'utf8');
  assert.ok(app.includes("setItem('btk_token', key)"), '/app sign-in shares the session with the desks');
  const rentals = readFileSync(join(process.cwd(), 'src/modules/64-rentals-site.ts'), 'utf8');
  assert.ok(rentals.includes("getItem('btk_token')||localStorage.getItem('btk_token')||localStorage.getItem('cph_key')"), 'rentals desk accepts the shared session');
  assert.ok(desk.includes("getItem('btk_token')||localStorage.getItem('btk_token')||localStorage.getItem('cph_key')"), 'build desk accepts the shared session');
});
