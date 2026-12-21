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
import { NATIONAL_SOURCES, ensureJurisdictionAliasesTable, regridByPoint, regridToken, setNationalFetch, whoZones, type CensusPlace, type WhoZones } from './national.ts';

export { censusByAddress, censusByPoint, type CensusPlace, type WhoZones } from './national.ts';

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
  ownerField?: string;                    // parcel layer: owner-of-record field, when the county publishes one (shown for confirmation before a lot is accepted — Defect #42)
  owner2Field?: string;                   // parcel layer: second owner field, when the county publishes one
  municipalityMap?: Record<string, string>; // jurisdiction layer: field value → municipality id
  outsideMunicipality?: string;           // jurisdiction layer: id when the point is in no city (e.g. county unincorporated)
  singleFamilyPrefixes?: string[];        // zoning: hint only — the encoded district decides
}

export interface SourceRow {
  id: string; layer: Layer; state: string; county: string | null; municipality: string | null;
  label: string; config: SourceConfig; verifiedAt: string | null; addedAt?: string;
}

export interface LayerResult { layer: Layer; status: 'found' | 'none_at_point' | 'no_source' | 'error'; value: Record<string, any> | null; source: string | null; sourceVerified: boolean; error?: string; screening?: boolean }

export interface UtilityLineHit { distanceFt: number; diameterIn: number | null; material: string | null; kind: string; source: string }
export interface UtilityLines { waterMain: UtilityLineHit | null; sewerMain: UtilityLineHit | null; searchedRadiusFt: number }

export interface LandIntel {
  state: string; county: string;
  parcelId: string; address: string; mailingCity: string | null;
  owner?: string | null;                  // owner of record, when the county parcel source publishes one (Defect #42 confirmation); null/absent = the source carries no owner
  matchedBy?: 'folio' | 'point' | 'address' | 'regrid'; // how THIS parcel was matched — an address-text match is the one a person must eyeball before accepting (Defect #42)
  lotAreaSqFt: number | null; lotWidthFt: number | null; lotDepthFt: number | null; centroid: { lon: number; lat: number } | null;
  lotPerimeterFt?: number | null;         // the parcel outline's length, computed from the FULL ring like the area; null when the source returned no geometry
  parcelRing?: number[][] | null;         // the parcel polygon's outer ring ([lon,lat], WGS84) as returned by the parcel source, thinned for display; null when the source returned no geometry. Area/dims are always computed from the FULL ring — this field is for drawing the parcel, never for measuring it.
  municipalityId: string | null;          // from the jurisdiction layer; null = a person must pick
  zoningCode: string | null; zoningSourceMunicipality: string | null; zoningAllowsSingleFamilyHint: boolean | null;
  futureLandUse: string | null;
  floodZone: string | null; floodZoneSubtype: string | null; baseFloodElevationFt: number | null;
  water: 'public' | 'unknown'; sewer: 'public' | 'unknown';
  utilityLines?: UtilityLines | null;     // nearest city water/sewer main (Tampa network); null = not searched / sources errored
  codeEnforcementOpenCases: number | null;
  governs?: WhoZones | null;            // who writes the zoning here (Census + who-zones rule), when no jurisdiction layer answered
  matchedAddress?: string | null;       // the address the Census Geocoder matched, when the query was resolved by address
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
export const setLandFetch = (f: Fetch | null) => { doFetch = f ?? fetchWithTimeout; setNationalFetch(f); };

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

// ---------- Cited rule packs: status + the recheck flag (ported from the v7.1 package,
// Dec 1 2026 integration). "verified" is reserved for rule packs a person signed off.
// The Brain's code watcher re-reads the cited page; when the quoted text has changed
// since sign-off, rulesStatus carries recheck: true — a reviewer must re-check before
// anyone relies on those numbers.
export interface RulesStatus {
  status: 'verified' | 'draft' | 'none'; municipalityId: string | null; code: string | null;
  citation: string | null; note: string; recheck?: boolean;
}

export function rulesStatus(db: DB, municipalityId: string | null, code: string | null): RulesStatus {
  if (!municipalityId || !code) return { status: 'none', municipalityId, code, citation: null, note: !municipalityId ? 'Jurisdiction not known — no rules can apply' : 'No zoning code at this parcel yet' };
  const live = one(db, 'SELECT source FROM zoning_districts WHERE municipality_id = ? AND code = ?', municipalityId, code);
  if (live) {
    // The code watcher re-reads the cited page: if the quoted text changed, a reviewer must re-check.
    const w = one(db, "SELECT w.status, w.checked_at FROM land_rule_watch w JOIN land_rules r ON r.id = w.rule_id WHERE r.municipality_id = ? AND r.code = ? AND r.status = 'verified'", municipalityId, code);
    if (w?.status === 'changed') return { status: 'verified', municipalityId, code, citation: live.source, recheck: true, note: `The cited code text changed since sign-off (seen ${w.checked_at.slice(0, 10)}) — a reviewer must re-check before relying on these numbers` };
    return { status: 'verified', municipalityId, code, citation: live.source, note: 'Setbacks, height and coverage come from a cited, verified rule pack' };
  }
  const draft = one(db, "SELECT citation_url FROM land_rules WHERE municipality_id = ? AND code = ? AND status = 'draft' ORDER BY proposed_at DESC LIMIT 1", municipalityId, code);
  if (draft) return { status: 'draft', municipalityId, code, citation: draft.citation_url, note: 'A rule pack is waiting for a reviewer — not used until signed off' };
  return { status: 'none', municipalityId, code, citation: null, note: 'No source: rules for this district are not encoded yet — read the local code' };
}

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
// the parcel polygon's own 12,276 sq ft; an Odessa lot checked the same day: attribute
// 42,209 vs polygon ~352,700 sq ft). The polygon is the county's own
// geometry, so where a polygon exists, its computed area wins.
export function polygonAreaSqFt(ring: number[][]): number {
  const lat0 = (ring.reduce((s, p) => s + p[1], 0) / ring.length) * (Math.PI / 180);
  const kx = 365220 * Math.cos(lat0), ky = 364320;
  let a = 0;
  for (let i = 0; i + 1 < ring.length; i++) a += ring[i][0] * kx * (ring[i + 1][1] * ky) - ring[i + 1][0] * kx * (ring[i][1] * ky);
  return Math.abs(a) / 2;
}
// The outline's length from the same full ring and the same local
// projection as the area — the LandTech-pattern site card carries lot area
// AND perimeter, and both must come from the county's own geometry, never
// from the thinned display ring and never from a width×depth rectangle.
export function polygonPerimeterFt(ring: number[][]): number {
  const lat0 = (ring.reduce((s, p) => s + p[1], 0) / ring.length) * (Math.PI / 180);
  const kx = 365220 * Math.cos(lat0), ky = 364320;
  let p = 0;
  for (let i = 0; i + 1 < ring.length; i++) {
    const dx = (ring[i + 1][0] - ring[i][0]) * kx, dy = (ring[i + 1][1] - ring[i][1]) * ky;
    p += Math.hypot(dx, dy);
  }
  return p;
}
// Display thinning for the parcel ring: county polygons can carry thousands
// of vertices; the map only needs the shape. Stride-sample to at most `max`
// points, always keeping the closing point so the ring stays closed. The
// full ring is what area/dims are computed from — this is never measured.
export function thinRing(ring: number[][], max = 1000): number[][] {
  if (ring.length <= max) return ring;
  const step = Math.ceil(ring.length / max);
  const out = ring.filter((_, i) => i % step === 0);
  const last = ring[ring.length - 1];
  if (out[out.length - 1] !== last) out.push(last);
  return out;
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

// Counties write addresses abbreviated ("4422 W EUCLID AVE", "1234 E 7TH
// AVE"); visitors type them spelled out ("4422 West Euclid Avenue").
// Normalizing the spelled-out cardinals to the county's single letters
// before the prefix match is the difference between a hit and a
// dead-end "unable to locate" for an ordinary address (CARD
// 2026-12-20-1632). Only whole words are touched, and only the search
// copy — the visitor's own text is never rewritten.
export function normalizeAddressForSearch(address: string): string {
  return String(address).replace(/\bEAST\b/gi, 'E').replace(/\bWEST\b/gi, 'W').replace(/\bNORTH\b/gi, 'N').replace(/\bSOUTH\b/gi, 'S');
}

// ---------- Address candidates (type-ahead) ----------
// The pick-list behind the address box (CARD 2026-12-20-1632, Miguel
// Dec 20 2026): as the visitor types, the county parcel source answers
// "which parcels start like this" — the same house-number + street
// prefix the check itself uses — capped small, so the visitor picks
// their real address instead of guessing the county's exact format and
// hitting a dead-end "unable to locate". County-level sources only: a
// state-level table (FDOR) would scan the whole state per keystroke.
// Any failure or missing source answers [] — suggestions are a help,
// never a gate.
export interface AddressCandidate { folio: string; address: string; city: string | null }
export async function addressCandidates(db: DB, q: { state: string; county: string; address: string; limit?: number }): Promise<AddressCandidate[]> {
  const ps = pickSource(db, 'parcel', q.state, q.county, null);
  if (!ps?.county || !ps.config.idField || !ps.config.addressField) return [];
  const limit = Math.min(Math.max(q.limit ?? 8, 1), 12);
  const outFields = [ps.config.idField, ps.config.addressField, ps.config.cityField].filter(Boolean).join(',');
  let body: any;
  try {
    body = await arcgis(ps.config.url, { where: addressWhere(ps.config.addressField, normalizeAddressForSearch(q.address)), outFields, returnGeometry: 'false', resultRecordCount: String(limit) });
  } catch { return []; }
  const seen = new Set<string>();
  const out: AddressCandidate[] = [];
  for (const f of body?.features ?? []) {
    const folio = String(f.attributes?.[ps.config.idField] ?? '');
    const address = String(f.attributes?.[ps.config.addressField] ?? '');
    if (!folio || !address || seen.has(folio)) continue;
    seen.add(folio);
    out.push({ folio, address, city: ps.config.cityField && f.attributes?.[ps.config.cityField] != null ? String(f.attributes[ps.config.cityField]) : null });
  }
  return out;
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

// ---------- Map data: the parcel fabric + layer polygons in a viewport ----------
// Smart Land's map (Miguel, Dec 2 2026 — "the whole web page with all the
// mapping"): the SAME ArcGIS sources the point check uses, asked for every
// feature inside the visible envelope instead of one point. Parcels come
// back as real county geometry (folio + site address + outline); the
// polygon layers (zoning districts, FEMA flood hazard areas, future land
// use, water/sewer service areas) come back as their real published
// polygons with the value each polygon carries. Nothing is drawn that a
// source did not return — a place with no source answers null and the map
// says "no source" for that layer, exactly like the point check.
export interface BBox { west: number; south: number; east: number; north: number }
const envelopeJson = (b: BBox) => JSON.stringify({ xmin: b.west, ymin: b.south, xmax: b.east, ymax: b.north, spatialReference: { wkid: 4326 } });

export interface ViewParcel { folio: string; address: string; ring: number[][] }
export async function parcelsInView(db: DB, q: { state: string; county: string; bbox: BBox; limit?: number }): Promise<{ source: string; parcels: ViewParcel[] } | null> {
  const ps = pickSource(db, 'parcel', q.state, q.county, null);
  if (!ps?.config.idField || !ps.config.addressField) return null;
  const body = await arcgis(ps.config.url, {
    geometry: envelopeJson(q.bbox), geometryType: 'esriGeometryEnvelope', inSR: '4326',
    spatialRel: 'esriSpatialRelIntersects', outFields: [ps.config.idField, ps.config.addressField].join(','),
    returnGeometry: 'true', outSR: '4326', resultRecordCount: String(Math.min(q.limit ?? 250, 500)),
  });
  const parcels: ViewParcel[] = [];
  for (const f of body?.features ?? []) {
    const ring = f.geometry?.rings?.[0];
    if (!ring?.length) continue;
    parcels.push({ folio: String(f.attributes?.[ps.config.idField] ?? ''), address: String(f.attributes?.[ps.config.addressField] ?? ''), ring: thinRing(ring, 160) });
  }
  return { source: ps.label, parcels };
}

export interface ViewPolygon { value: string | null; ring: number[][] }
const POLYGON_LAYERS: Layer[] = ['zoning', 'future_land_use', 'flood', 'water_service', 'sewer_service'];
export async function layerPolygonsInView(db: DB, q: { layer: Layer; state: string; county: string; municipality: string | null; bbox: BBox; limit?: number }): Promise<{ source: string; polygons: ViewPolygon[] } | null> {
  if (!POLYGON_LAYERS.includes(q.layer)) return null;
  const s = pickSource(db, q.layer, q.state, q.county, q.municipality);
  if (!s) return null;
  const valueField = s.config.fields.code ?? s.config.fields.zone ?? s.config.fields.category ?? s.config.fields.provider;
  const body = await arcgis(s.config.url, {
    geometry: envelopeJson(q.bbox), geometryType: 'esriGeometryEnvelope', inSR: '4326',
    spatialRel: 'esriSpatialRelIntersects', outFields: valueField ?? '*',
    returnGeometry: 'true', outSR: '4326', resultRecordCount: String(Math.min(q.limit ?? 300, 500)),
  });
  const polygons: ViewPolygon[] = [];
  for (const f of body?.features ?? []) {
    for (const ring of f.geometry?.rings ?? []) {
      if (!ring?.length) continue;
      polygons.push({ value: valueField ? (f.attributes?.[valueField] != null ? String(f.attributes[valueField]) : null) : null, ring: thinRing(ring, 200) });
    }
  }
  return { source: s.label, polygons };
}

// ---------- The engine ----------
// A query names state + county (the admin/lookup path), and may ALSO carry
// a Census resolution (the public address path): the geocoded point lets
// the engine ask the parcel layer "what parcel is AT this point" — the
// robust match when a county writes site addresses in its own format —
// and the Census place drives the who-zones fallback for jurisdiction
// when no boundary layer is seeded for the county.
export async function landIntel(db: DB, q: { state: string; county: string; parcelId?: string; address?: string; municipality?: string | null; point?: { lon: number; lat: number } | null; census?: CensusPlace | null }): Promise<LandIntel | null> {
  const ps = pickSource(db, 'parcel', q.state, q.county, null);
  let f: any = null;
  let parcelLabel: string | null = ps?.label ?? null;
  let parcelVerified = !!ps?.verifiedAt;
  let idF = ps?.config.idField, addrF = ps?.config.addressField, cityF = ps?.config.cityField, areaF = ps?.config.areaField;
  let ownF = ps?.config.ownerField, own2F = ps?.config.owner2Field;
  let matchedBy: LandIntel['matchedBy'] = q.parcelId ? 'folio' : 'address';
  let regridZoning: { code: string | null; description: string | null } | null = null;
  if (ps) {
    const c = ps.config;
    if (!c.idField || !c.addressField) throw new NoSourceError(`Parcel source ${ps.label} is missing idField/addressField`);
    const outFields = [c.idField, c.addressField, c.cityField, c.areaField, c.ownerField, c.owner2Field].filter(Boolean).join(',');
    let body: any = null;
    if (q.parcelId) {
      if (!/^[0-9A-Za-z.-]{3,40}$/.test(q.parcelId.trim())) throw new Error('parcel id format not recognized');
      try {
        body = await arcgis(c.url, { where: `${c.idField}='${esc(q.parcelId.trim())}'`, outFields, returnGeometry: 'true', outSR: '4326' });
      } catch (e: any) { throw new SourceDownError(`${ps.label}: ${e?.message ?? e}`); }
    } else if (q.point || q.address) {
      if (q.point) {
        try {
          body = await arcgis(c.url, {
            geometry: JSON.stringify({ x: q.point.lon, y: q.point.lat, spatialReference: { wkid: 4326 } }), geometryType: 'esriGeometryPoint', inSR: '4326',
            spatialRel: 'esriSpatialRelIntersects', outFields, returnGeometry: 'true', outSR: '4326',
          });
        } catch (e: any) { if (!q.address) throw new SourceDownError(`${ps.label}: ${e?.message ?? e}`); body = null; }
      }
      // A state-level source (the FDOR statewide cadastral) holds every
      // county's parcels in one ~10M-row table: an address LIKE against
      // it scans the whole state and times out (the Dec 3 incident,
      // surfaced to visitors as a vague failure) — the point IS the
      // location there, so the address fallback runs ONLY against
      // county-level sources, whose tables are small and which write
      // site addresses in their own format. If the point query itself
      // ERRORED against a state source, that is an outage, not a miss:
      // say so (SourceDownError) instead of running the state scan or
      // answering "not found". (CARD 2026-12-20-1632, Miguel Dec 20 2026.)
      const pointErrored = !!q.point && body === null;
      if (body?.features?.length && q.point) matchedBy = 'point';
      if (!body?.features?.length && q.address && ps.county) {
        try {
          body = await arcgis(c.url, { where: addressWhere(c.addressField, normalizeAddressForSearch(q.address)), outFields, returnGeometry: 'true', outSR: '4326' });
          if (body?.features?.length) matchedBy = 'address';
        } catch (e: any) { throw new SourceDownError(`${ps.label}: ${e?.message ?? e}`); }
      } else if (!body?.features?.length && q.address && pointErrored) {
        throw new SourceDownError(`${ps.label}: point lookup unavailable`);
      }
    } else throw new Error('parcel id or address is required');
    f = body?.features?.[0] ?? null;
    if (!f) return null;
  } else if (q.point && regridToken()) {
    // No county/state parcel source: the national Regrid fallback (only
    // when a REGRID_TOKEN is configured — without one this stays the
    // honest NoSourceError below).
    parcelLabel = 'Regrid nationwide parcels';
    parcelVerified = false;
    let r: Awaited<ReturnType<typeof regridByPoint>> = null;
    try { r = await regridByPoint(q.point.lon, q.point.lat); } catch (e: any) { throw new SourceDownError(`Regrid: ${e?.message ?? e}`); }
    if (!r) return null;
    idF = '__id'; addrF = '__addr'; cityF = '__city'; areaF = '__area'; ownF = undefined; own2F = undefined;
    matchedBy = 'regrid';
    f = { attributes: { __id: r.parcelId, __addr: r.address, __city: r.city, __area: r.lotAreaSqFt }, geometry: r.ring ? { rings: [r.ring] } : undefined };
    regridZoning = { code: r.zoningCode, description: r.zoningDescription };
  } else {
    throw new NoSourceError(`No parcel source for ${q.county} County, ${q.state} yet — add one to expand here`);
  }
  const a = f.attributes ?? {};
  const ring: number[][] | undefined = f.geometry?.rings?.[0];
  const pt = ring?.length ? centroid(ring) : (q.point ?? null);
  const dims = ring?.length ? bboxFt(ring) : null;
  const results: LayerResult[] = [{ layer: 'parcel', status: 'found', value: { id: a[idF!] }, source: parcelLabel, sourceVerified: parcelVerified }];

  const ask = async (layer: Layer, muni: string | null): Promise<LayerResult> => {
    const s = pickSource(db, layer, q.state, q.county, muni);
    if (!s) return { layer, status: 'no_source', value: null, source: null, sourceVerified: false };
    if (!pt) return { layer, status: 'error', value: null, source: s.label, sourceVerified: !!s.verifiedAt, error: 'parcel has no geometry' };
    const r = await queryPoint(s, pt);
    // National map layers can raise a flag; they are never the authority.
    if ((layer === 'water_service' || layer === 'sewer_service') && s.state === 'US') r.screening = true;
    return r;
  };

  // Jurisdiction first: it decides which municipality's zoning/plan sources apply.
  let municipality = q.municipality ?? null;
  let governs: WhoZones | null = null;
  const jr = await ask('jurisdiction', null);
  results.push(jr);
  if (!municipality) {
    const js = pickSource(db, 'jurisdiction', q.state, q.county, null);
    if (jr.status === 'found') municipality = js?.config.municipalityMap?.[String(jr.value?.name ?? '').toUpperCase()] ?? null;
    else if (jr.status === 'none_at_point') municipality = js?.config.outsideMunicipality ?? null;
  }
  if (!municipality && q.census) {
    // No boundary layer for this county: Census + the who-zones rule names
    // the governing jurisdiction (a stated default, never a hidden guess),
    // so county-level zoning sources keyed to it can still apply.
    governs = whoZones(db, q.census);
    municipality = governs.municipalityId;
    const ji = results.findIndex((r) => r.layer === 'jurisdiction');
    if (ji >= 0 && results[ji].status === 'no_source') {
      results[ji] = { layer: 'jurisdiction', status: 'found', value: { name: governs.name, level: governs.level, basis: governs.basis, note: governs.note }, source: 'U.S. Census Geocoder + who-zones rule', sourceVerified: governs.basis === 'override' };
    }
  }
  const layerResults = await Promise.all((['zoning', 'future_land_use', 'flood', 'water_service', 'sewer_service', 'code_enforcement'] as Layer[]).map((l) => ask(l, municipality)));
  results.push(...layerResults);
  const get = (l: Layer) => results.find((r) => r.layer === l)!;
  let zoning = get('zoning');
  // No local zoning layer answered: use the code Regrid copied from the
  // county, marked data-only (source named, never presented as verified).
  if (zoning.status === 'no_source' && regridZoning?.code) {
    zoning = { layer: 'zoning', status: 'found', value: { code: regridZoning.code, description: regridZoning.description }, source: 'Regrid (zoning code as published by the county)', sourceVerified: false };
    results[results.findIndex((r) => r.layer === 'zoning')] = zoning;
  }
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

  const ownerParts = [ownF ? a[ownF] : null, own2F ? a[own2F] : null].map((v) => (v == null ? '' : String(v).trim())).filter(Boolean);
  const owner = ownerParts.length ? [...new Set(ownerParts)].join(' & ') : null;
  return {
    state: q.state.toUpperCase(), county: q.county.toLowerCase(),
    parcelId: String(a[idF!] ?? ''), address: String(a[addrF!] ?? ''), mailingCity: cityF ? (a[cityF] ?? null) : null,
    owner, matchedBy,
    lotAreaSqFt: ring?.length ? Math.round(polygonAreaSqFt(ring)) : (areaF && typeof a[areaF] === 'number' ? a[areaF] : null),
    lotWidthFt: dims ? Math.round(dims.w) : null, lotDepthFt: dims ? Math.round(dims.d) : null, centroid: pt,
    lotPerimeterFt: ring?.length ? Math.round(polygonPerimeterFt(ring)) : null,
    parcelRing: ring?.length ? thinRing(ring) : null,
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
    governs, matchedAddress: q.census?.matchedAddress ?? null,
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

// National layers from Miguel's Land Hub v1 (national.ts): the EPA public
// water system service areas cover the whole country as a SCREENING
// water_service source — a county or city source always wins over it
// (pickSource specificity), and a hit only ever says whose system covers
// the point, never that a tap exists at the parcel. The USFWS wetlands
// entry in NATIONAL_SOURCES is NOT seeded: the live layer set has no
// wetlands layer (the SmartLand packs carry the cited wetland rules and
// parcel-level presence stays "no source" until a layer is added).
export function ensureNationalLayerSources(db: DB) {
  ensureJurisdictionAliasesTable(db);
  const by = 'platform-seed';
  // Local ids that already exist win over the Census-derived ids.
  for (const [cid, mid, note] of [['fl-tampa', 'city-of-tampa', 'City of Tampa writes the zoning inside city limits'], ['fl-hillsborough-unincorporated', 'hillsborough-unincorporated', 'Hillsborough County writes the zoning outside city limits'], ['fl-pasco-unincorporated', 'pasco-unincorporated', 'Pasco County writes the zoning outside city limits']]) {
    if (!one(db, 'SELECT 1 FROM land_jurisdiction_aliases WHERE census_id = ?', cid)) {
      run(db, 'INSERT INTO land_jurisdiction_aliases (census_id, municipality_id, note, added_by, added_at) VALUES (?,?,?,?,?)', cid, mid, note, by, now());
    }
  }
  const epa = NATIONAL_SOURCES.find((n) => n.id === 'us-epa-water-service-areas')!;
  if (!one(db, 'SELECT 1 FROM land_sources WHERE id = ?', epa.id)) {
    addSource(db, { id: epa.id, layer: 'water_service', state: 'US', county: null, municipality: null, label: epa.label, config: epa.config as unknown as SourceConfig }, by);
  }
}

// Florida, statewide (Miguel, Dec 1, 2026: "extend this to the entire
// state of Florida"): the Florida Department of Revenue's statewide
// cadastral — parcel polygons + tax-roll site addresses for ALL 67
// Florida counties, compiled from every county property appraiser and
// refreshed by the Department each August (this export: August 2025).
// Seeded as a STATE-level parcel source: a county appraiser's own source
// (Hillsborough, Pasco) is more specific and wins; this one is the floor
// that gives every other Florida county a real parcel answer — folio,
// site address, and lot size computed from the parcel's own polygon —
// instead of "not covered yet." Verified live Dec 1, 2026 (point query
// in Wesley Chapel returned the same parcel id as the Pasco PA source).
export function ensureFloridaStatewideSources(db: DB) {
  const by = 'platform-seed';
  const defs: Array<Omit<SourceRow, 'verifiedAt'>> = [
    { id: 'fl-statewide-fdor-cadastral', layer: 'parcel', state: 'FL', county: null, municipality: null, label: 'Florida Department of Revenue statewide cadastral (all 67 counties, from the county property appraisers)',
      config: { kind: 'arcgis', url: 'https://services9.arcgis.com/Gh9awoU677aKree0/ArcGIS/rest/services/Florida_Statewide_Cadastral/FeatureServer/0/query', fields: {}, idField: 'PARCEL_ID', addressField: 'PHY_ADDR1', cityField: 'PHY_CITY' } },
  ];
  for (const d of defs) {
    if (!one(db, 'SELECT 1 FROM land_sources WHERE id = ?', d.id)) { addSource(db, d, by); markVerified(db, d.id); }
  }
}

// Pasco County, FL (Miguel's Dec 1, 2026 test: a Pasco address got "the
// live parcel check covers Hillsborough County today" — Pasco is the
// first expansion county). All four services are the Pasco County
// Property Appraiser's / BOCC's own published ArcGIS services, verified
// live Dec 1, 2026 on 5715 Shelley Lane, Wesley Chapel (parcel
// 08-26-20-0010-00000-3030, BOCC zoning R1MH, future land use RES-6,
// outside every municipal boundary → unincorporated county zoning).
// Lot size is computed from the parcel polygon (the engine never reads
// an area attribute as sq ft). The BOCC zoning and future-land-use layers
// speak for unincorporated Pasco; inside a city (Dade City, Zephyrhills,
// New Port Richey, Port Richey, San Antonio, St. Leo) the boundary layer
// names the city and zoning stays "no source" until that city's layer
// is loaded — never a guess.
export function ensurePascoSources(db: DB) {
  const by = 'platform-seed';
  const defs: Array<Omit<SourceRow, 'verifiedAt'>> = [
    { id: 'fl-pasco-pa-parcels', layer: 'parcel', state: 'FL', county: 'pasco', municipality: null, label: 'Pasco County Property Appraiser',
      config: { kind: 'arcgis', url: 'https://maps.pascopa.com/arcgis/rest/services/Parcels/MapServer/3/query', fields: {}, idField: 'ParcelID', addressField: 'PHYS_STREET', cityField: 'PHYS_CITY', ownerField: 'NAD_NAME_1', owner2Field: 'NAD_NAME_2' } },
    { id: 'fl-pasco-municipal-boundaries', layer: 'jurisdiction', state: 'FL', county: 'pasco', municipality: null, label: 'Pasco County municipal boundaries — Pasco County Property Appraiser (Boundaries)',
      config: { kind: 'arcgis', url: 'https://maps.pascopa.com/arcgis/rest/services/Boundaries/MapServer/1/query', fields: { name: 'CITYNAME' },
        municipalityMap: { 'DADE CITY': 'city-of-dade-city', 'ZEPHYRHILLS': 'city-of-zephyrhills', 'NEW PORT RICHEY': 'city-of-new-port-richey', 'PORT RICHEY': 'city-of-port-richey', 'SAN ANTONIO': 'city-of-san-antonio', 'ST. LEO': 'town-of-st-leo' }, outsideMunicipality: 'pasco-unincorporated' } },
    { id: 'fl-pasco-bocc-zoning', layer: 'zoning', state: 'FL', county: 'pasco', municipality: 'pasco-unincorporated', label: 'Pasco County BOCC zoning (unincorporated)',
      config: { kind: 'arcgis', url: 'https://maps.pascopa.com/arcgis/rest/services/Land_Use/MapServer/1/query', fields: { code: 'ZN_TYPE' }, singleFamilyPrefixes: ['R', 'ER', 'AR', 'RSF'] } },
    { id: 'fl-pasco-bocc-future-land-use', layer: 'future_land_use', state: 'FL', county: 'pasco', municipality: 'pasco-unincorporated', label: 'Pasco County BOCC future land use (unincorporated)',
      config: { kind: 'arcgis', url: 'https://maps.pascopa.com/arcgis/rest/services/Land_Use/MapServer/0/query', fields: { category: 'FLU_CODE', description: 'DESCRIPTION' } } },
  ];
  for (const d of defs) {
    if (!one(db, 'SELECT 1 FROM land_sources WHERE id = ?', d.id)) { addSource(db, d, by); markVerified(db, d.id); }
  }
}

// Owner-of-record fields for the two county parcel sources that publish
// them (field names read from the services' own layer metadata, Dec 20
// 2026: HCPA WebParcels layer carries Owner1/Owner2; the Pasco PA parcel
// layer carries NAD_NAME_1/NAD_NAME_2). The seed defs above only land on
// fresh rows (or the HCPA upsert path), so existing databases get the two
// fields merged into the stored config here — verified_at is preserved;
// this widens what the check READS, it never changes a source's standing.
export function ensureParcelOwnerFields(db: DB) {
  const want: Record<string, { ownerField: string; owner2Field: string }> = {
    'fl-hillsborough-hcpa-parcels': { ownerField: 'Owner1', owner2Field: 'Owner2' },
    'fl-pasco-pa-parcels': { ownerField: 'NAD_NAME_1', owner2Field: 'NAD_NAME_2' },
  };
  for (const [id, f] of Object.entries(want)) {
    const row = one(db, 'SELECT config_json FROM land_sources WHERE id = ?', id);
    if (!row) continue;
    try {
      const cfg = JSON.parse(row.config_json);
      if (cfg.ownerField === f.ownerField && cfg.owner2Field === f.owner2Field) continue;
      run(db, 'UPDATE land_sources SET config_json = ? WHERE id = ?', JSON.stringify({ ...cfg, ...f }), id);
    } catch { /* a malformed stored config is left alone — the check keeps working without owner */ }
  }
}

// ---------- Starting sources (public services). Everything else is an empty slot until added. ----------
export function seedSources(db: DB) {
  ensureParcelOwnerFields(db);
  ensureUtilityServiceSources(db);
  ensureTampaJurisdictionSources(db);
  ensureNationalLayerSources(db);
  ensureFloridaStatewideSources(db);
  ensurePascoSources(db);
  if (one(db, "SELECT 1 FROM land_sources WHERE id = 'us-fema-nfhl-flood'")) return;
  const by = 'platform-seed';
  // National: FEMA National Flood Hazard Layer — Flood Hazard Zones (28). Covers every state.
  addSource(db, { id: 'us-fema-nfhl-flood', layer: 'flood', state: 'US', county: null, municipality: null, label: 'FEMA National Flood Hazard Layer (NFHL)',
    config: { kind: 'arcgis', url: 'https://hazards.fema.gov/arcgis/rest/services/public/NFHL/MapServer/28/query', fields: { zone: 'FLD_ZONE', subtype: 'ZONE_SUBTY', bfe: 'STATIC_BFE' } } }, by);
  // Hillsborough County, FL (pilot): sources verified live by the BuildToKey code on Nov 29, 2026.
  addSource(db, { id: 'fl-hillsborough-hcpa-parcels', layer: 'parcel', state: 'FL', county: 'hillsborough', municipality: null, label: 'Hillsborough County Property Appraiser',
    config: { kind: 'arcgis', url: 'https://gis.hcpafl.org/arcgis/rest/services/Webmaps/HillsboroughFL_WebParcels/MapServer/0/query', fields: {}, idField: 'folio', addressField: 'FullAddress', cityField: 'SiteCity', areaField: 'ShapeArea', ownerField: 'Owner1', owner2Field: 'Owner2' } }, by);
  addSource(db, { id: 'fl-hillsborough-dsd-zoning', layer: 'zoning', state: 'FL', county: 'hillsborough', municipality: 'hillsborough-unincorporated', label: 'Hillsborough County DSD zoning (unincorporated)',
    config: { kind: 'arcgis', url: 'https://maps.hillsboroughcounty.org/arcgis/rest/services/DSD_Viewer_Services/DSD_Viewer_Zoning_Regulatory/MapServer/0/query', fields: { code: 'NZONE', description: 'NZONE_DESC' }, singleFamilyPrefixes: ['AR', 'ASC', 'RSC', 'RS-', 'RDC', 'RMC', 'RMU'] } }, by);
  addSource(db, { id: 'fl-hillsborough-fema-flood', layer: 'flood', state: 'FL', county: 'hillsborough', municipality: null, label: 'FEMA DFIRM via Hillsborough County',
    config: { kind: 'arcgis', url: 'https://maps.hillsboroughcounty.org/arcgis/rest/services/FEMA_DFIRM/Flood_Hazard_Layers/MapServer/6/query', fields: { zone: 'FLD_ZONE', subtype: 'ZONE_SUBTY', bfe: 'STATIC_BFE' } } }, by);
  for (const id of ['fl-hillsborough-hcpa-parcels', 'fl-hillsborough-dsd-zoning', 'fl-hillsborough-fema-flood']) markVerified(db, id);
}
