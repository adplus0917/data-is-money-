// Nationwide land intelligence — every state, every county, every municipality.
//
// One engine, many sources. A SOURCE is a public (or licensed) map service for one
// LAYER of land facts, covering one PLACE: a municipality, a county, a state, or the
// whole country. Adding a new place is adding rows to land_sources — no new code.
//
// Layers: parcel · jurisdiction (which city/county zones this point) · zoning ·
// future_land_use (growth plan) · flood · water_service · sewer_service · code_enforcement.
// For each parcel the engine asks the MOST SPECIFIC source available:
// municipality → county → state → national. Every layer reports one of
// found / none_at_point / no_source / error — never a guess. Zoning RULES
// (setbacks, height, coverage, FAR) are a separate, human-verified table per
// municipality and district (module 01), because no map layer carries them reliably.

import { all, one, run, type DB } from '../../core/db.ts';
import { now } from '../../core/http.ts';

export const LAYERS = ['parcel', 'jurisdiction', 'zoning', 'future_land_use', 'flood', 'water_service', 'sewer_service', 'code_enforcement'] as const;
export type Layer = (typeof LAYERS)[number];

export interface SourceConfig {
  kind: 'arcgis';
  url: string;                            // .../MapServer/<n>/query or .../FeatureServer/<n>/query
  fields: Record<string, string>;         // semantic name → service field (e.g. code → NZONE)
  idField?: string;                       // parcel layer: county parcel id field
  addressField?: string;                  // parcel layer: site address field
  cityField?: string;                     // parcel layer: mailing city (NOT the zoning jurisdiction)
  areaField?: string;                     // parcel layer: lot area field (sq ft)
  municipalityMap?: Record<string, string>; // jurisdiction layer: field value → municipality id
  outsideMunicipality?: string;           // jurisdiction layer: id when the point is in no city (e.g. county unincorporated)
  singleFamilyPrefixes?: string[];        // zoning: hint only — the encoded district decides
}

export interface SourceRow {
  id: string; layer: Layer; state: string; county: string | null; municipality: string | null;
  label: string; config: SourceConfig; verifiedAt: string | null; addedAt?: string;
}

export interface LayerResult { layer: Layer; status: 'found' | 'none_at_point' | 'no_source' | 'error'; value: Record<string, any> | null; source: string | null; sourceVerified: boolean; error?: string }

export interface UtilityLineHit { distanceFt: number; diameterIn: number | null; material: string | null; kind: string; source: string }
export interface UtilityLines { waterMain: UtilityLineHit | null; sewerMain: UtilityLineHit | null; searchedRadiusFt: number }

export interface LandIntel {
  state: string; county: string;
  parcelId: string; address: string; mailingCity: string | null;
  lotAreaSqFt: number | null; lotWidthFt: number | null; lotDepthFt: number | null; centroid: { lon: number; lat: number } | null;
  municipalityId: string | null;          // from the jurisdiction layer; null = a person must pick
  zoningCode: string | null; zoningSourceMunicipality: string | null; zoningAllowsSingleFamilyHint: boolean | null;
  futureLandUse: string | null;
  floodZone: string | null; floodZoneSubtype: string | null; baseFloodElevationFt: number | null;
  water: 'public' | 'unknown'; sewer: 'public' | 'unknown';
  utilityLines?: UtilityLines | null;     // nearest city water/sewer main (Tampa network); null = not searched / sources errored
  codeEnforcementOpenCases: number | null;
  layers: LayerResult[];
  completeness: { found: number; of: number; missing: Layer[] }; // found = layers that answered
  fetchedAt: string;
}

// ---------- HTTP (injectable so tests run offline) ----------
type Fetch = (url: string) => Promise<{ ok: boolean; status: number; json(): Promise<any> }>;
// Default fetch carries a hard timeout: a county source that hangs must
// surface as an error (SourceDownError at the layer above), never as a
// check that spins forever with no answer.
const fetchWithTimeout = (url: string) => (globalThis as any).fetch(url, typeof AbortSignal !== 'undefined' && typeof (AbortSignal as any).timeout === 'function' ? { signal: (AbortSignal as any).timeout(20000) } : undefined);
let doFetch: Fetch = fetchWithTimeout;
export const setLandFetch = (f: Fetch | null) => { doFetch = f ?? fetchWithTimeout; };

async function arcgis(url: string, params: Record<string, string>) {
  const res = await doFetch(`${url}?${new URLSearchParams({ ...params, f: 'json' })}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = await res.json();
  if (body?.error) throw new Error(body.error.message ?? 'service error');
  return body;
}

// ---------- Source registry ----------
export function addSource(db: DB, s: Omit<SourceRow, 'verifiedAt'>, by: string) {
  if (!LAYERS.includes(s.layer)) throw new Error(`layer must be one of ${LAYERS.join(', ')}`);
  if (!/^https:\/\//.test(s.config.url)) throw new Error('source url must be https');
  run(db, `INSERT INTO land_sources (id, layer, state, county, municipality, label, config_json, added_by, added_at) VALUES (?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET layer = excluded.layer, state = excluded.state, county = excluded.county, municipality = excluded.municipality,
    label = excluded.label, config_json = excluded.config_json, verified_at = NULL`,
    s.id, s.layer, s.state.toUpperCase(), s.county?.toLowerCase() ?? null, s.municipality ?? null, s.label, JSON.stringify(s.config), by, now());
}

export function listSources(db: DB, state?: string, county?: string): SourceRow[] {
  return all(db, 'SELECT * FROM land_sources ORDER BY state, county, municipality, layer')
    .map((r) => ({ id: r.id, layer: r.layer, state: r.state, county: r.county, municipality: r.municipality, label: r.label, config: JSON.parse(r.config_json), verifiedAt: r.verified_at, addedAt: r.added_at }))
    .filter((r) => (!state || r.state === state.toUpperCase() || r.state === 'US') && (!county || !r.county || r.county === county.toLowerCase()));
}

// Most specific first: municipality → county → state → national. Among
// sources of equal specificity the most recently added wins, so an admin
// can supersede a seeded source by adding its replacement (the expansion
// path the source-test endpoint verifies).
export function pickSource(db: DB, layer: Layer, state: string, county: string, municipality: string | null): SourceRow | null {
  const rows = listSources(db, state, county).filter((r) => r.layer === layer)
    .sort((a, b) => String(b.addedAt ?? '').localeCompare(String(a.addedAt ?? '')));
  return (municipality && rows.find((r) => r.municipality === municipality && r.county === county.toLowerCase()))
    || rows.find((r) => r.county === county.toLowerCase() && !r.municipality)
    || rows.find((r) => r.state === state.toUpperCase() && !r.county)
    || rows.find((r) => r.state === 'US')
    || null;
}

export function markVerified(db: DB, id: string) { run(db, 'UPDATE land_sources SET verified_at = ? WHERE id = ?', now(), id); }

// What we can answer for a place, layer by layer — the coverage map for expansion.
export function coverage(db: DB, state: string, county: string, municipality: string | null) {
  return LAYERS.map((layer) => {
    const s = pickSource(db, layer, state, county, municipality);
    return { layer, source: s?.label ?? null, level: s ? (s.municipality ? 'municipality' : s.county ? 'county' : s.state === 'US' ? 'national' : 'state') : null, verified: !!s?.verifiedAt };
  });
}

// ---------- Geometry helpers ----------
function centroid(ring: number[][]) { let x = 0, y = 0; for (const p of ring) { x += p[0]; y += p[1]; } return { lon: x / ring.length, lat: y / ring.length }; }
// Lot area from the parcel's own polygon (shoelace, sq ft). This is the
// honest area: a source's area ATTRIBUTE is not always in sq ft — the
// Hillsborough County Property Appraiser's ShapeArea, for example, is in
// Web Mercator square meters, and reading it as sq ft understated every
// lot ~8.4x (found Dec 1, 2026 on 1608 N MacDill Ave: attribute 1,465 vs
// the parcel polygon's own 12,276 sq ft; Miguel's Furlong lot: attribute
// 42,209 vs polygon ~352,700 sq ft). The polygon is the county's own
// geometry, so where a polygon exists, its computed area wins.
export function polygonAreaSqFt(ring: number[][]): number {
  const lat0 = (ring.reduce((s, p) => s + p[1], 0) / ring.length) * (Math.PI / 180);
  const kx = 365220 * Math.cos(lat0), ky = 364320;
  let a = 0;
  for (let i = 0; i + 1 < ring.length; i++) a += ring[i][0] * kx * (ring[i + 1][1] * ky) - ring[i + 1][0] * kx * (ring[i][1] * ky);
  return Math.abs(a) / 2;
}
function bboxFt(ring: number[][]) {
  const xs = ring.map((p) => p[0]), ys = ring.map((p) => p[1]);
  const lat = ((Math.max(...ys) + Math.min(...ys)) / 2) * (Math.PI / 180);
  return { w: (Math.max(...xs) - Math.min(...xs)) * 365220 * Math.cos(lat), d: (Math.max(...ys) - Math.min(...ys)) * 364320 };
}
const esc = (s: string) => s.replace(/'/g, "''").replace(/[%_]/g, '');

export function addressWhere(field: string, address: string): string {
  const t = address.toUpperCase().replace(/[.,]/g, ' ').replace(/\s+/g, ' ').trim().split(' ');
  const houseNo = /^\d+$/.test(t[0] ?? '') ? t[0] : '';
  const street = t[houseNo ? 1 : 0] ?? '';
  const next = /^(N|S|E|W|NE|NW|SE|SW)$/.test(street) ? ` ${t[houseNo ? 2 : 1] ?? ''}` : '';
  return `UPPER(${field}) LIKE '${esc(houseNo ? `${houseNo} ${street}${next}` : `${street}${next}`)}%'`;
}

export function singleFamilyHint(code: string | null, prefixes: string[] | undefined): boolean | null {
  if (!code || !prefixes?.length) return null;
  const c = code.trim().toUpperCase();
  return prefixes.some((p) => c === p || c.startsWith(p)) ? true : null; // never "false" from a hint table
}

async function queryPoint(s: SourceRow, pt: { lon: number; lat: number }): Promise<LayerResult> {
  try {
    const body = await arcgis(s.config.url, {
      geometry: JSON.stringify({ x: pt.lon, y: pt.lat, spatialReference: { wkid: 4326 } }), geometryType: 'esriGeometryPoint', inSR: '4326',
      spatialRel: 'esriSpatialRelIntersects', returnGeometry: 'false', outFields: Object.values(s.config.fields).join(',') || '*',
    });
    const feats = body?.features ?? [];
    if (!feats.length) return { layer: s.layer, status: 'none_at_point', value: null, source: s.label, sourceVerified: !!s.verifiedAt };
    const a = feats[0].attributes ?? {};
    const value: Record<string, any> = Object.fromEntries(Object.entries(s.config.fields).map(([k, f]) => [k, a[f] ?? null]));
    if (s.layer === 'code_enforcement') value.count = feats.length;
    return { layer: s.layer, status: 'found', value, source: s.label, sourceVerified: !!s.verifiedAt };
  } catch (e: any) {
    return { layer: s.layer, status: 'error', value: null, source: s.label, sourceVerified: !!s.verifiedAt, error: String(e?.message ?? e) };
  }
}

export class NoSourceError extends Error {}
export class SourceDownError extends Error {}

// ---------- Nearest utility mains (City of Tampa network) ----------
// Miguel (Dec 1, 2026): the Land check must answer "where is the nearest
// water / nearest sewer" for an address, the way the City of Tampa's own
// map does. The city publishes its sewer mains in its OpenData service
// (arcgis.tampagov.net) and its full water network — Water Main layer
// included — through Hillsborough County EGIS (COT_Infrastructure, the
// county-hosted City of Tampa infrastructure services). Both verified
// live Dec 1, 2026. Distances are computed here, in feet, from the parcel
// centroid to the nearest line segment — the services answer the spatial
// query; the number is ours and the source is cited on every hit.
const UTILITY_LINE_SOURCES: Array<{ type: 'water' | 'sewer'; kind: string; url: string; label: string }> = [
  { type: 'water', kind: 'water main', url: 'https://maps.hillsboroughcounty.org/arcgis/rest/services/COT_Infrastructure/COT_WATER/MapServer/10/query', label: 'City of Tampa water network — Water Main layer, via Hillsborough County EGIS (COT_Infrastructure/COT_WATER)' },
  { type: 'sewer', kind: 'gravity main', url: 'https://arcgis.tampagov.net/arcgis/rest/services/OpenData/UtilitySewer/MapServer/6/query', label: 'City of Tampa GIS — Sewer Gravity Mains (OpenData/UtilitySewer)' },
  { type: 'sewer', kind: 'pressurized main', url: 'https://arcgis.tampagov.net/arcgis/rest/services/OpenData/UtilitySewer/MapServer/5/query', label: 'City of Tampa GIS — Sewer Pressurized Mains (OpenData/UtilitySewer)' },
];
const UTILITY_SEARCH_RADII_FT = [1000, 2500, 5280];

// Point-to-segment distance in feet (equirectangular, same ft/degree
// factors as bboxFt above).
function segmentDistFt(pt: { lon: number; lat: number }, a: number[], b: number[]): number {
  const kx = 365220 * Math.cos((pt.lat * Math.PI) / 180), ky = 364320;
  const px = pt.lon * kx, py = pt.lat * ky;
  const ax = a[0] * kx, ay = a[1] * ky, bx = b[0] * kx, by = b[1] * ky;
  const dx = bx - ax, dy = by - ay;
  const t = dx || dy ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy))) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

async function queryLinesNear(src: (typeof UTILITY_LINE_SOURCES)[number], pt: { lon: number; lat: number }, radiusFt: number): Promise<UtilityLineHit | null> {
  const body = await arcgis(src.url, {
    geometry: `${pt.lon},${pt.lat}`, geometryType: 'esriGeometryPoint', inSR: '4326',
    spatialRel: 'esriSpatialRelIntersects', distance: String(radiusFt), units: 'esriSRUnit_Foot',
    returnGeometry: 'true', outSR: '4326', outFields: 'FACILITYID,DIAMETER,MATERIAL', resultRecordCount: '200',
  });
  let best: UtilityLineHit | null = null;
  for (const f of body?.features ?? []) {
    for (const path of f.geometry?.paths ?? []) {
      for (let i = 0; i + 1 < path.length; i++) {
        const d = segmentDistFt(pt, path[i], path[i + 1]);
        if (!best || d < best.distanceFt) {
          const dia = Number(f.attributes?.DIAMETER);
          best = { distanceFt: Math.round(d), diameterIn: Number.isFinite(dia) && dia > 0 ? dia : null, material: f.attributes?.MATERIAL ? String(f.attributes.MATERIAL) : null, kind: src.kind, source: src.label };
        }
      }
    }
  }
  return best;
}

// Nearest water main and nearest sewer main to a point, expanding the
// search radius until both are found or one mile is searched. A null hit
// at the max radius is a real answer: no main of that network within the
// searched radius — never a guess about what IS there instead.
export async function nearestUtilityLines(pt: { lon: number; lat: number }): Promise<UtilityLines> {
  let waterMain: UtilityLineHit | null = null, sewerMain: UtilityLineHit | null = null, searchedRadiusFt = 0;
  for (const radius of UTILITY_SEARCH_RADII_FT) {
    searchedRadiusFt = radius;
    const pending = UTILITY_LINE_SOURCES.filter((s) => (s.type === 'water' ? !waterMain : !sewerMain));
    const hits = await Promise.all(pending.map(async (s) => ({ s, hit: await queryLinesNear(s, pt, radius).catch(() => null) })));
    for (const { s, hit } of hits) {
      if (!hit) continue;
      if (s.type === 'water') { if (!waterMain || hit.distanceFt < waterMain.distanceFt) waterMain = hit; }
      else if (!sewerMain || hit.distanceFt < sewerMain.distanceFt) sewerMain = hit;
    }
    if (waterMain && sewerMain) break;
  }
  return { waterMain, sewerMain, searchedRadiusFt };
}

// ---------- The engine ----------
export async function landIntel(db: DB, q: { state: string; county: string; parcelId?: string; address?: string; municipality?: string | null }): Promise<LandIntel | null> {
  const ps = pickSource(db, 'parcel', q.state, q.county, null);
  if (!ps) throw new NoSourceError(`No parcel source for ${q.county} County, ${q.state} yet — add one to expand here`);
  const c = ps.config;
  if (!c.idField || !c.addressField) throw new NoSourceError(`Parcel source ${ps.label} is missing idField/addressField`);
  let where: string;
  if (q.parcelId) {
    if (!/^[0-9A-Za-z.-]{3,40}$/.test(q.parcelId.trim())) throw new Error('parcel id format not recognized');
    where = `${c.idField}='${esc(q.parcelId.trim())}'`;
  } else if (q.address) where = addressWhere(c.addressField, q.address);
  else throw new Error('parcel id or address is required');
  let body: any;
  try {
    body = await arcgis(c.url, { where, outFields: [c.idField, c.addressField, c.cityField, c.areaField].filter(Boolean).join(','), returnGeometry: 'true', outSR: '4326' });
  } catch (e: any) { throw new SourceDownError(`${ps.label}: ${e?.message ?? e}`); }
  const f = body?.features?.[0];
  if (!f) return null;
  const a = f.attributes ?? {};
  const ring: number[][] | undefined = f.geometry?.rings?.[0];
  const pt = ring?.length ? centroid(ring) : null;
  const dims = ring?.length ? bboxFt(ring) : null;
  const results: LayerResult[] = [{ layer: 'parcel', status: 'found', value: { id: a[c.idField] }, source: ps.label, sourceVerified: !!ps.verifiedAt }];

  const ask = async (layer: Layer, muni: string | null): Promise<LayerResult> => {
    const s = pickSource(db, layer, q.state, q.county, muni);
    if (!s) return { layer, status: 'no_source', value: null, source: null, sourceVerified: false };
    if (!pt) return { layer, status: 'error', value: null, source: s.label, sourceVerified: !!s.verifiedAt, error: 'parcel has no geometry' };
    return queryPoint(s, pt);
  };

  // Jurisdiction first: it decides which municipality's zoning/plan sources apply.
  let municipality = q.municipality ?? null;
  const jr = await ask('jurisdiction', null);
  results.push(jr);
  if (!municipality) {
    const js = pickSource(db, 'jurisdiction', q.state, q.county, null);
    if (jr.status === 'found') municipality = js?.config.municipalityMap?.[String(jr.value?.name ?? '').toUpperCase()] ?? null;
    else if (jr.status === 'none_at_point') municipality = js?.config.outsideMunicipality ?? null;
  }
  const layerResults = await Promise.all((['zoning', 'future_land_use', 'flood', 'water_service', 'sewer_service', 'code_enforcement'] as Layer[]).map((l) => ask(l, municipality)));
  results.push(...layerResults);
  const get = (l: Layer) => results.find((r) => r.layer === l)!;
  const zoning = get('zoning');
  const zoningSrc = pickSource(db, 'zoning', q.state, q.county, municipality);
  // A county zoning layer only speaks for the place it covers.
  const zoningApplies = zoning.status === 'found' && (!zoningSrc?.municipality || zoningSrc.municipality === municipality);
  const zoningCode = zoningApplies ? (zoning.value?.code ?? null) : null;
  const flood = get('flood');
  const bfe = typeof flood.value?.bfe === 'number' && flood.value.bfe > -9000 ? flood.value.bfe : null; // FEMA uses -9999 for "no BFE"
  // "none_at_point" is an answer (outside city limits, zero code cases); only no_source/error are gaps.
  const found = results.filter((r) => r.status === 'found' || r.status === 'none_at_point').length;

  // Nearest city mains (Tampa network — the only mains services published
  // for this county today). A failure here must not sink the whole check:
  // the service-area layers above still answer, and the report says the
  // distance was not confirmed.
  let utilityLines: UtilityLines | null = null;
  if (pt && q.state.toUpperCase() === 'FL' && q.county.toLowerCase() === 'hillsborough') {
    try { utilityLines = await nearestUtilityLines(pt); } catch { utilityLines = null; }
  }

  return {
    state: q.state.toUpperCase(), county: q.county.toLowerCase(),
    parcelId: String(a[c.idField] ?? ''), address: String(a[c.addressField] ?? ''), mailingCity: c.cityField ? (a[c.cityField] ?? null) : null,
    lotAreaSqFt: ring?.length ? Math.round(polygonAreaSqFt(ring)) : (c.areaField && typeof a[c.areaField] === 'number' ? a[c.areaField] : null),
    lotWidthFt: dims ? Math.round(dims.w) : null, lotDepthFt: dims ? Math.round(dims.d) : null, centroid: pt,
    municipalityId: municipality,
    zoningCode, zoningSourceMunicipality: zoningSrc?.municipality ?? null,
    zoningAllowsSingleFamilyHint: singleFamilyHint(zoningCode, zoningSrc?.config.singleFamilyPrefixes),
    futureLandUse: get('future_land_use').status === 'found' ? (get('future_land_use').value?.category ?? null) : null,
    floodZone: flood.status === 'found' ? (flood.value?.zone ?? null) : null, floodZoneSubtype: flood.status === 'found' ? (flood.value?.subtype ?? null) : null, baseFloodElevationFt: bfe,
    // Inside a utility's service area = public service available. Outside proves nothing (could be well/septic) → unknown.
    water: get('water_service').status === 'found' ? 'public' : 'unknown',
    sewer: get('sewer_service').status === 'found' ? 'public' : 'unknown',
    utilityLines,
    codeEnforcementOpenCases: get('code_enforcement').status === 'found' ? (get('code_enforcement').value?.count ?? null) : get('code_enforcement').status === 'none_at_point' ? 0 : null,
    layers: results,
    completeness: { found, of: LAYERS.length, missing: results.filter((r) => r.status === 'no_source' || r.status === 'error').map((r) => r.layer) },
    fetchedAt: now(),
  };
}

// Utility service areas — City of Tampa GIS open data (verified live
// Dec 1, 2026). Each polygon names its provider in SERVICEBY (City of
// Tampa / Hillsborough County / other utilities), so a point answer says
// WHOSE service area covers the parcel. Seeded idempotently: existing
// databases gain these rows on the next boot, fresh ones start with them.
export function ensureUtilityServiceSources(db: DB) {
  const by = 'platform-seed';
  const defs: Array<Omit<SourceRow, 'verifiedAt'>> = [
    { id: 'fl-hillsborough-tampa-water-service-area', layer: 'water_service', state: 'FL', county: 'hillsborough', municipality: null, label: 'Water Service Area — City of Tampa GIS (OpenData/UtilityWater)',
      config: { kind: 'arcgis', url: 'https://arcgis.tampagov.net/arcgis/rest/services/OpenData/UtilityWater/MapServer/1/query', fields: { provider: 'SERVICEBY' } } },
    { id: 'fl-hillsborough-tampa-sewer-service-area', layer: 'sewer_service', state: 'FL', county: 'hillsborough', municipality: null, label: 'Sewer Service Area — City of Tampa GIS (OpenData/UtilitySewer)',
      config: { kind: 'arcgis', url: 'https://arcgis.tampagov.net/arcgis/rest/services/OpenData/UtilitySewer/MapServer/7/query', fields: { provider: 'SERVICEBY' } } },
  ];
  for (const d of defs) {
    if (!one(db, 'SELECT 1 FROM land_sources WHERE id = ?', d.id)) { addSource(db, d, by); markVerified(db, d.id); }
  }
}

// Jurisdiction + City of Tampa zoning — City of Tampa GIS open data
// (verified live Dec 1, 2026, on 1608 N MacDill Ave: boundary NAME=Tampa,
// zoning ZONECLASS=PD). The Municipal Boundary layer covers every
// municipality in the county, so one source resolves city vs
// unincorporated for the whole county; the Tampa Zoning District layer
// then supplies the district that the Tampa rule pack (22 districts,
// cited) turns into setbacks and standards. Without these, a city parcel
// matched the parcel and flood layers but never the city's rules —
// Miguel's MacDill check came back Tier D with zoning "No source."
export function ensureTampaJurisdictionSources(db: DB) {
  const by = 'platform-seed';
  const defs: Array<Omit<SourceRow, 'verifiedAt'>> = [
    { id: 'fl-hillsborough-municipal-boundary', layer: 'jurisdiction', state: 'FL', county: 'hillsborough', municipality: null, label: 'Municipal Boundary — City of Tampa GIS (OpenData/Boundary)',
      config: { kind: 'arcgis', url: 'https://arcgis.tampagov.net/arcgis/rest/services/OpenData/Boundary/MapServer/4/query', fields: { name: 'NAME' },
        municipalityMap: { 'TAMPA': 'city-of-tampa', 'PLANT CITY': 'city-of-plant-city', 'TEMPLE TERRACE': 'city-of-temple-terrace' }, outsideMunicipality: 'hillsborough-unincorporated' } },
    { id: 'fl-tampa-zoning', layer: 'zoning', state: 'FL', county: 'hillsborough', municipality: 'city-of-tampa', label: 'City of Tampa Zoning District — City of Tampa GIS (OpenData/Planning)',
      config: { kind: 'arcgis', url: 'https://arcgis.tampagov.net/arcgis/rest/services/OpenData/Planning/MapServer/28/query', fields: { code: 'ZONECLASS', description: 'ZONEDESC' },
        singleFamilyPrefixes: ['RS-', 'RM-', 'RO', 'OP', 'CN', 'CI', 'CG', 'IG', 'M-AP', 'YC'] } },
  ];
  for (const d of defs) {
    if (!one(db, 'SELECT 1 FROM land_sources WHERE id = ?', d.id)) { addSource(db, d, by); markVerified(db, d.id); }
  }
}

// ---------- Starting sources (public services). Everything else is an empty slot until added. ----------
export function seedSources(db: DB) {
  ensureUtilityServiceSources(db);
  ensureTampaJurisdictionSources(db);
  if (one(db, "SELECT 1 FROM land_sources WHERE id = 'us-fema-nfhl-flood'")) return;
  const by = 'platform-seed';
  // National: FEMA National Flood Hazard Layer — Flood Hazard Zones (28). Covers every state.
  addSource(db, { id: 'us-fema-nfhl-flood', layer: 'flood', state: 'US', county: null, municipality: null, label: 'FEMA National Flood Hazard Layer (NFHL)',
    config: { kind: 'arcgis', url: 'https://hazards.fema.gov/arcgis/rest/services/public/NFHL/MapServer/28/query', fields: { zone: 'FLD_ZONE', subtype: 'ZONE_SUBTY', bfe: 'STATIC_BFE' } } }, by);
  // Hillsborough County, FL (pilot): sources verified live by the BuildToKey code on Nov 29, 2026.
  addSource(db, { id: 'fl-hillsborough-hcpa-parcels', layer: 'parcel', state: 'FL', county: 'hillsborough', municipality: null, label: 'Hillsborough County Property Appraiser',
    config: { kind: 'arcgis', url: 'https://gis.hcpafl.org/arcgis/rest/services/Webmaps/HillsboroughFL_WebParcels/MapServer/0/query', fields: {}, idField: 'folio', addressField: 'FullAddress', cityField: 'SiteCity', areaField: 'ShapeArea' } }, by);
  addSource(db, { id: 'fl-hillsborough-dsd-zoning', layer: 'zoning', state: 'FL', county: 'hillsborough', municipality: 'hillsborough-unincorporated', label: 'Hillsborough County DSD zoning (unincorporated)',
    config: { kind: 'arcgis', url: 'https://maps.hillsboroughcounty.org/arcgis/rest/services/DSD_Viewer_Services/DSD_Viewer_Zoning_Regulatory/MapServer/0/query', fields: { code: 'NZONE', description: 'NZONE_DESC' }, singleFamilyPrefixes: ['AR', 'ASC', 'RSC', 'RS-', 'RDC', 'RMC', 'RMU'] } }, by);
  addSource(db, { id: 'fl-hillsborough-fema-flood', layer: 'flood', state: 'FL', county: 'hillsborough', municipality: null, label: 'FEMA DFIRM via Hillsborough County',
    config: { kind: 'arcgis', url: 'https://maps.hillsboroughcounty.org/arcgis/rest/services/FEMA_DFIRM/Flood_Hazard_Layers/MapServer/6/query', fields: { zone: 'FLD_ZONE', subtype: 'ZONE_SUBTY', bfe: 'STATIC_BFE' } } }, by);
  for (const id of ['fl-hillsborough-hcpa-parcels', 'fl-hillsborough-dsd-zoning', 'fl-hillsborough-fema-flood']) markVerified(db, id);
}
