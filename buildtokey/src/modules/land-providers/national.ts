// Land hub — nationwide layer. Three free/paid national services give every
// address in the country a starting answer, before any county is wired in:
//
//   1. U.S. Census Geocoder (free): address → point, state, county, city / town.
//      "Who zones this point?" is computed from that (whoZones below).
//   2. Regrid parcels (paid token, REGRID_TOKEN): boundary, parcel number, lot size,
//      and the zoning code where Regrid carries it. Used only where no county
//      parcel source has been added.
//   3. National map layers seeded as sources: FEMA flood, USFWS wetlands,
//      EPA public-water service areas.
//
// Nothing here writes a rule. Rules (setbacks, height, coverage) come only from
// a cited, human-verified rule pack (module 01).
//
// Ported from Miguel's Land Hub v1 upload (Dec 1, 2026) into the live
// platform. Adaptations: the fetch carries the same hard timeout as the
// registry's (a hanging national service must surface as an error, never a
// check that spins forever), and whoZones tolerates a database where the
// aliases table has not been created yet (it is created by the registry's
// seed step at boot).

import { all, one, run, type DB } from '../../core/db.ts';

type Fetch = (url: string) => Promise<{ ok: boolean; status: number; json(): Promise<any> }>;
const fetchWithTimeout = (url: string) => (globalThis as any).fetch(url, typeof AbortSignal !== 'undefined' && typeof (AbortSignal as any).timeout === 'function' ? { signal: (AbortSignal as any).timeout(20000) } : undefined);
let doFetch: Fetch = fetchWithTimeout;
export const setNationalFetch = (f: Fetch | null) => { doFetch = f ?? fetchWithTimeout; };

async function getJson(url: string) {
  const res = await doFetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// ---------- 1. Census Geocoder ----------
const CENSUS = 'https://geocoding.geo.census.gov/geocoder/geographies';
const CENSUS_Q = { benchmark: 'Public_AR_Current', vintage: 'Current_Current', format: 'json' };

export interface CensusPlace {
  point: { lon: number; lat: number };
  matchedAddress: string | null;
  state: string;                   // two-letter
  county: string;                  // base name, lower-case slug ("hillsborough")
  countyName: string;              // "Hillsborough County"
  place: { name: string; geoid: string } | null;        // incorporated city / town / village / borough
  subdivision: { name: string; geoid: string; kind: 'government' | 'statistical' } | null; // township / town / CCD
}

function readGeographies(g: any): Omit<CensusPlace, 'point' | 'matchedAddress'> | null {
  const st = g?.States?.[0];
  const co = g?.Counties?.[0];
  if (!st || !co) return null;
  const pl = g['Incorporated Places']?.[0];
  const sub = g['County Subdivisions']?.[0];
  // CCDs (census county divisions) and unorganized territories are statistical only — no government.
  const statistical = sub && /\b(CCD|UT)\b|unorganized/i.test(`${sub.NAME} ${sub.LSADC ?? ''}`) ;
  return {
    state: String(st.STUSAB ?? '').toUpperCase(),
    county: slug(String(co.BASENAME ?? co.NAME ?? '').replace(/\s+(County|Parish|Borough|Census Area|Municipality)$/i, '')),
    countyName: String(co.NAME ?? co.BASENAME ?? ''),
    place: pl ? { name: String(pl.BASENAME ?? pl.NAME), geoid: String(pl.GEOID) } : null,
    subdivision: sub ? { name: String(sub.BASENAME ?? sub.NAME), geoid: String(sub.GEOID), kind: statistical ? 'statistical' : 'government' } : null,
  };
}

export async function censusByAddress(address: string): Promise<CensusPlace | null> {
  const body = await getJson(`${CENSUS}/onelineaddress?${new URLSearchParams({ address, ...CENSUS_Q })}`);
  const m = body?.result?.addressMatches?.[0];
  if (!m) return null;
  const g = readGeographies(m.geographies);
  if (!g) return null;
  return { point: { lon: Number(m.coordinates.x), lat: Number(m.coordinates.y) }, matchedAddress: m.matchedAddress ?? null, ...g };
}

export async function censusByPoint(lon: number, lat: number): Promise<CensusPlace | null> {
  const body = await getJson(`${CENSUS}/coordinates?${new URLSearchParams({ x: String(lon), y: String(lat), ...CENSUS_Q })}`);
  const g = readGeographies(body?.result?.geographies);
  return g ? { point: { lon, lat }, matchedAddress: null, ...g } : null;
}

// ---------- "Who zones this point?" ----------
// Default rule, correct for most of the country and stated as a default:
//   inside an incorporated place → that city / town / village / borough;
//   else, in states where towns and townships hold zoning power → that town/township;
//   else → the county (unincorporated).
// Exceptions (counties without zoning, townships that hand zoning to the county,
// consolidated city-counties) are recorded per place in land_jurisdiction_aliases.
export const TOWNSHIP_ZONING_STATES = new Set(['CT', 'MA', 'ME', 'NH', 'NJ', 'NY', 'PA', 'RI', 'VT', 'MI', 'WI', 'MN', 'OH']);

export interface WhoZones {
  municipalityId: string; level: 'place' | 'township' | 'county'; name: string;
  basis: 'override' | 'default_rule'; note: string; unzoned: boolean;
}

export function ensureJurisdictionAliasesTable(db: DB) {
  run(db, `CREATE TABLE IF NOT EXISTS land_jurisdiction_aliases (
    census_id TEXT PRIMARY KEY, municipality_id TEXT NOT NULL, note TEXT,
    added_by TEXT NOT NULL, added_at TEXT NOT NULL, zoning_status TEXT NOT NULL DEFAULT 'zoned'
  )`);
}

export function whoZones(db: DB, c: CensusPlace): WhoZones {
  const st = c.state.toLowerCase();
  let w: WhoZones;
  if (c.place) w = { municipalityId: `${st}-${slug(c.place.name)}`, level: 'place', name: c.place.name, basis: 'default_rule', note: 'Inside city/town limits — that place usually writes the zoning', unzoned: false };
  else if (TOWNSHIP_ZONING_STATES.has(c.state) && c.subdivision?.kind === 'government')
    w = { municipalityId: `${st}-${c.county}-${slug(c.subdivision.name)}`, level: 'township', name: c.subdivision.name, basis: 'default_rule', note: `In ${c.state}, towns and townships usually write their own zoning`, unzoned: false };
  else w = { municipalityId: `${st}-${c.county}-unincorporated`, level: 'county', name: `${c.countyName} (unincorporated)`, basis: 'default_rule', note: 'Outside city limits — the county usually writes the zoning', unzoned: false };
  // A recorded exception or a local id always wins over the default rule.
  try {
    const a = one(db, 'SELECT municipality_id, note, zoning_status FROM land_jurisdiction_aliases WHERE census_id = ?', w.municipalityId);
    if (a) w = { ...w, municipalityId: a.municipality_id, basis: 'override', note: a.note ?? 'Recorded for this place', unzoned: a.zoning_status === 'unzoned' };
  } catch { /* aliases table not created yet (seed step creates it at boot) — the default rule stands */ }
  return w;
}

// "unzoned" may be recorded only with a citation: a verified record that the place has no zoning ordinance.
export function addJurisdictionAlias(db: DB, censusId: string, municipalityId: string, note: string | null, by: string, unzoned = false) {
  ensureJurisdictionAliasesTable(db);
  run(db, `INSERT INTO land_jurisdiction_aliases (census_id, municipality_id, note, added_by, added_at, zoning_status) VALUES (?,?,?,?,?,?)
    ON CONFLICT(census_id) DO UPDATE SET municipality_id = excluded.municipality_id, note = excluded.note, added_by = excluded.added_by, added_at = excluded.added_at, zoning_status = excluded.zoning_status`,
    censusId, municipalityId, note, by, new Date().toISOString(), unzoned ? 'unzoned' : 'zoned');
}
export const listJurisdictionAliases = (db: DB) => all(db, 'SELECT * FROM land_jurisdiction_aliases ORDER BY census_id');

// ---------- 2. Regrid parcels (national fallback) ----------
const REGRID = 'https://app.regrid.com/api/v2/parcels';
export const regridToken = () => process.env.REGRID_TOKEN || null;

export interface RegridParcel {
  parcelId: string; address: string; city: string | null; lotAreaSqFt: number | null;
  zoningCode: string | null; zoningDescription: string | null; ring: number[][] | null; path: string | null;
}

function readRegrid(body: any): RegridParcel | null {
  const f = body?.parcels?.features?.[0];
  if (!f) return null;
  const p = f.properties?.fields ?? f.properties ?? {};
  const geom = f.geometry;
  const ring = geom?.type === 'Polygon' ? geom.coordinates?.[0] : geom?.type === 'MultiPolygon' ? geom.coordinates?.[0]?.[0] : null;
  return {
    parcelId: String(p.parcelnumb ?? p.parcelnumb_no_formatting ?? ''), address: String(p.address ?? ''), city: p.scity ?? null,
    lotAreaSqFt: typeof p.ll_gissqft === 'number' ? p.ll_gissqft : null,
    zoningCode: p.zoning ?? null, zoningDescription: p.zoning_description ?? null, ring: ring ?? null, path: p.path ?? f.properties?.path ?? null,
  };
}

export async function regridByPoint(lon: number, lat: number): Promise<RegridParcel | null> {
  const t = regridToken();
  if (!t) return null;
  return readRegrid(await getJson(`${REGRID}/point?${new URLSearchParams({ lat: String(lat), lon: String(lon), radius: '5', limit: '1', token: t })}`));
}

// ---------- 3. National map-layer sources (seeded unverified; a live test verifies them) ----------
// NOTE (live platform): the live layer set has no 'wetlands' layer — the
// SmartLand engine handles wetlands through the cited rule packs and says
// "no source" for parcel-level wetland presence, so the USFWS NWI entry is
// carried here for the day the layer is added, but only the EPA water
// service-area entry is seeded by the registry today (as a SCREENING
// water_service source — it can say whose system covers a point, never
// that a tap exists at the parcel).
export const NATIONAL_SOURCES = [
  { id: 'us-usfws-nwi-wetlands', layer: 'wetlands', label: 'USFWS National Wetlands Inventory',
    config: { kind: 'arcgis', url: 'https://fwspublicservices.wim.usgs.gov/wetlandsmapservice/rest/services/Wetlands/MapServer/0/query', fields: { type: 'WETLAND_TYPE', code: 'ATTRIBUTE' } } },
  { id: 'us-epa-water-service-areas', layer: 'water_service', label: 'EPA public water system service areas',
    config: { kind: 'arcgis', url: 'https://services.arcgis.com/cJ9YHowT8TU7DUyn/arcgis/rest/services/Water_System_Boundaries/FeatureServer/0/query', fields: { system: 'PWS_Name', id: 'PWSID' } } },
] as const;
