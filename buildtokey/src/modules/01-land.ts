// 01 — Land Intelligence. Our own data layer: zoning districts encoded per
// municipality, parcels imported from county/public files, human verification.

import { envelope } from '../core/envelope.ts';
import { all, one, tx, run, type DB } from '../core/db.ts';
import { App, BUILDER_ROLES, bad, need, now, requireFields } from '../core/http.ts';
import { loadParcel, type ParcelRecord, type ZoningDistrict } from '../core/repo.ts';
import { HttpError } from '../core/http.ts';
import { LAYERS, NoSourceError, SourceDownError, addSource, coverage, landIntel, listSources, markVerified, type CensusPlace, type LandIntel } from './land-providers/registry.ts';

export async function lookup(db: DB, b: { state?: string; county?: string; parcelId?: string; folio?: string; address?: string; municipality?: string; point?: { lon: number; lat: number } | null; census?: CensusPlace | null }): Promise<LandIntel> {
  if (!b.state || !b.county) throw bad('state and county are required (e.g. FL, hillsborough)');
  let intel: LandIntel | null;
  try {
    intel = await landIntel(db, { state: b.state, county: b.county, parcelId: b.parcelId ?? b.folio, address: b.address, municipality: b.municipality ?? null, point: b.point ?? null, census: b.census ?? null });
  } catch (e: any) {
    if (e instanceof NoSourceError) throw new HttpError(404, e.message);
    if (e instanceof SourceDownError) throw new HttpError(502, `Parcel source unavailable: ${e.message} — nothing was guessed`);
    throw bad(e?.message ?? String(e));
  }
  if (!intel) throw new HttpError(404, 'Parcel not found at the county source');
  return intel;
}

export function importDistricts(db: DB, rows: Array<{ municipalityId: string; code: string; source: string; sourceAsOf: string } & ZoningDistrict>) {
  return tx(db, () => {
    for (const r of rows) {
      requireFields(r, ['municipalityId', 'code', 'source', 'sourceAsOf', 'setbacksFt', 'maxHeightFt', 'maxStories', 'maxCoveragePct']);
      const { municipalityId, code, source, sourceAsOf, ...rules } = r;
      run(db, 'INSERT OR REPLACE INTO zoning_districts (municipality_id, code, json, source, source_as_of) VALUES (?,?,?,?,?)', municipalityId, code, JSON.stringify(rules), source, sourceAsOf);
    }
    return { imported: rows.length };
  });
}

export function importHoas(db: DB, rows: Array<{ id: string; allowedStyles: string[] | null; source: string; sourceAsOf: string }>) {
  return tx(db, () => {
    for (const r of rows) {
      requireFields(r, ['id', 'source', 'sourceAsOf']);
      run(db, 'INSERT OR REPLACE INTO hoas (id, json, source, source_as_of) VALUES (?,?,?,?)', r.id, JSON.stringify({ allowedStyles: r.allowedStyles ?? null }), r.source, r.sourceAsOf);
    }
    return { imported: rows.length };
  });
}

const PARCEL_FIELDS = ['id', 'apn', 'address', 'area', 'municipalityId', 'zoning', 'lotWidthFt', 'lotDepthFt', 'water', 'sewer', 'floodZone', 'source', 'sourceAsOf'];

export function importParcels(db: DB, rows: ParcelRecord[]) {
  return tx(db, () => {
    for (const r of rows) {
      requireFields(r, PARCEL_FIELDS);
      if (r.listPriceCents !== null && r.listPriceCents !== undefined && !Number.isSafeInteger(r.listPriceCents)) throw bad(`${r.id}: listPriceCents must be integer cents or null`);
      const rec: ParcelRecord = {
        listPriceCents: null, isTeardown: false, demolitionPriceCents: null, demolishable: null, baseFloodElevationFt: null,
        hoaId: null, futureLandUse: 'unknown', easementsSqFt: 0, ...(r as Partial<ParcelRecord>),
      } as ParcelRecord;
      // Re-import keeps human verification only if nothing physical changed.
      run(db, `INSERT INTO parcels (id, area, json, source, source_as_of) VALUES (?,?,?,?,?)
               ON CONFLICT(id) DO UPDATE SET area = excluded.area, json = excluded.json, source = excluded.source, source_as_of = excluded.source_as_of,
               verified_by = CASE WHEN parcels.json = excluded.json THEN parcels.verified_by ELSE NULL END,
               verified_at = CASE WHEN parcels.json = excluded.json THEN parcels.verified_at ELSE NULL END`,
        rec.id, rec.area, JSON.stringify(rec), rec.source, rec.sourceAsOf);
    }
    return { imported: rows.length };
  });
}

export function intel(db: DB, id: string) {
  const p = need(loadParcel(db, id), 'Parcel');
  const env = envelope(p);
  const stored = JSON.parse(one(db, 'SELECT json FROM parcels WHERE id = ?', id)?.json ?? '{}').intel ?? null;
  return {
    landReport: stored ? { layers: stored.layers.map((l: any) => ({ layer: l.layer, status: l.status, source: l.source })), completeness: stored.completeness, codeEnforcementOpenCases: stored.codeEnforcementOpenCases, futureLandUse: stored.futureLandUse } : null,
    parcel: p, envelope: env,
    summary: env.buildable ? env.reasons : env.blockers,
    verified: p.verified,
    badge: p.verified ? 'Verified by builder' : 'Not yet verified — we confirm before you sign',
    provenance: { source: p.source, asOf: p.sourceAsOf },
  };
}

export function mount(app: App) {
  app.post('/admin/zoning-districts', 'admin', (c) => importDistricts(c.db, c.body.rows ?? []));
  app.post('/admin/hoas', 'admin', (c) => importHoas(c.db, c.body.rows ?? []));
  app.post('/admin/parcels', 'admin', (c) => importParcels(c.db, c.body.rows ?? []));
  app.get('/parcels/:id/intel', 'any', (c) => intel(c.db, c.params[0]));

  // ---------- Nationwide land intelligence ----------
  // Sources: what we can answer, where. Coverage: layer-by-layer for one place.
  app.get('/land/sources', 'any', (c) => listSources(c.db, c.url.searchParams.get('state') ?? undefined, c.url.searchParams.get('county') ?? undefined)
    .map(({ config, ...r }) => ({ ...r, url: config.url })));
  app.get('/land/coverage', 'any', (c) => {
    const q = c.url.searchParams;
    if (!q.get('state') || !q.get('county')) throw bad('state and county are required');
    return { state: q.get('state'), county: q.get('county'), municipality: q.get('municipality'), layers: coverage(c.db, q.get('state')!, q.get('county')!, q.get('municipality')) };
  });
  // Expansion: the platform admin adds a source for any layer, any place.
  app.post('/admin/land-sources', 'admin', (c) => {
    requireFields(c.body, ['id', 'layer', 'state', 'label', 'config']);
    try { addSource(c.db, { id: c.body.id, layer: c.body.layer, state: c.body.state, county: c.body.county ?? null, municipality: c.body.municipality ?? null, label: c.body.label, config: c.body.config }, 'platform-admin'); }
    catch (e: any) { throw bad(e.message); }
    return { id: c.body.id, verified: false, note: 'Run POST /admin/land-sources/:id/test against a known parcel before relying on it' };
  });
  // A live test against a known parcel marks the source verified.
  app.post('/admin/land-sources/:id/test', 'admin', async (c) => {
    const src = listSources(c.db).find((s) => s.id === c.params[0]);
    if (!src) throw new HttpError(404, 'Source not found');
    requireFields(c.body, ['state', 'county']);
    const it = await lookup(c.db, c.body);
    const r = it.layers.find((l) => l.layer === src.layer && l.source === src.label);
    if (!r || r.status === 'error' || r.status === 'no_source') throw new HttpError(422, `Source did not answer: ${r?.error ?? r?.status ?? 'not used for this parcel'}`);
    markVerified(c.db, src.id);
    return { id: src.id, verified: true, result: r };
  });

  // The jurisdictions the platform actually has land data for — the
  // Design import form's zoning-jurisdiction dropdown reads THIS, never a
  // hardcoded pair (Defects #7/#9 family: the dropdown "stopped at
  // Hillsborough" because the form hardcoded Tampa + unincorporated
  // Hillsborough while the registry also carries Pasco's cities, Plant
  // City, Temple Terrace and every source an admin has added since).
  app.get('/land/jurisdictions', 'any', (c) => {
    const ids = new Set<string>();
    for (const r of all(c.db, 'SELECT DISTINCT municipality FROM land_sources WHERE municipality IS NOT NULL')) ids.add(r.municipality);
    for (const r of all(c.db, 'SELECT DISTINCT municipality_id FROM zoning_districts')) ids.add(r.municipality_id);
    const label = (id: string) => id.endsWith('-unincorporated')
      ? `${id.slice(0, -'-unincorporated'.length).replace(/-/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase())} (unincorporated)`
      : id.replace(/^(city|town)-of-/, '').replace(/-/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase()).replace(/^/, id.startsWith('town-of-') ? 'Town of ' : id.startsWith('city-of-') ? 'City of ' : '');
    return { jurisdictions: [...ids].sort().map((id) => ({ id, label: label(id) })) };
  });

  app.get('/land/lookup', [...BUILDER_ROLES, 'homeowner'], async (c) => {
    const q = c.url.searchParams;
    return lookup(c.db, { state: q.get('state') ?? undefined, county: q.get('county') ?? undefined, parcelId: q.get('parcelId') ?? q.get('folio') ?? undefined, address: q.get('address') ?? undefined, municipality: q.get('municipality') ?? undefined });
  });

  // Import turns land facts into a parcel. The zoning jurisdiction comes from the
  // jurisdiction layer or from a person; zoning RULES come from the encoded district.
  // The parcel stays "not verified" until someone checks it.
  app.post('/land/import', BUILDER_ROLES, async (c) => {
    requireFields(c.body, ['area', 'state', 'county']);
    const it = await lookup(c.db, { ...c.body, municipality: c.body.municipalityId ?? c.body.municipality });
    const municipalityId = c.body.municipalityId ?? it.municipalityId;
    if (!municipalityId) throw new HttpError(422, 'Which city or county zones this parcel? No jurisdiction source answered — pick it (municipalityId)', { intel: it });
    if (!it.lotWidthFt || !it.lotDepthFt) throw new HttpError(422, 'The county record has no lot geometry — enter the lot dimensions by hand');
    const zoningFromLayer = it.zoningSourceMunicipality === municipalityId || (!it.zoningSourceMunicipality && it.zoningCode) ? it.zoningCode : null;
    const zoning = c.body.zoning ?? zoningFromLayer;
    const rec: ParcelRecord & { intel: LandIntel; zoningSourceNote: string; centroid: { lon: number; lat: number } | null } = {
      id: `${it.state.toLowerCase()}-${it.county}-${it.parcelId}`.replace(/[^a-z0-9-]/gi, ''), apn: it.parcelId,
      address: `${it.address}${it.mailingCity ? ', ' + it.mailingCity : ''}`, area: c.body.area,
      municipalityId, zoning: zoning ?? 'UNKNOWN',
      lotWidthFt: it.lotWidthFt, lotDepthFt: it.lotDepthFt, listPriceCents: c.body.listPriceCents ?? null,
      isTeardown: !!c.body.isTeardown, demolitionPriceCents: null, demolishable: c.body.isTeardown ? (c.body.demolishable ?? null) : null,
      water: c.body.water ?? (it.water === 'public' ? 'public' : 'unknown'), sewer: c.body.sewer ?? (it.sewer === 'public' ? 'public' : 'unknown'),
      floodZone: it.floodZone ?? 'UNKNOWN', baseFloodElevationFt: it.baseFloodElevationFt,
      hoaId: c.body.hoaId ?? null, futureLandUse: it.futureLandUse ?? c.body.futureLandUse ?? 'unknown', easementsSqFt: 0,
      source: it.layers.filter((l) => l.source && l.status === 'found').map((l) => l.source).filter((v, i, arr) => arr.indexOf(v) === i).join('; '),
      sourceAsOf: it.fetchedAt.slice(0, 10), intel: it, centroid: it.centroid,
      zoningSourceNote: c.body.zoning ? 'Entered by staff for this jurisdiction' : zoningFromLayer ? 'From the zoning layer for this jurisdiction' : 'Zoning not yet available for this jurisdiction',
    };
    importParcels(c.db, [rec]);
    let summary: unknown = null;
    try { summary = intel(c.db, rec.id); } catch (e: any) { summary = { pending: e.message }; }
    return { parcelId: rec.id, intel: it, lotDimensionsNote: 'Width and depth are a bounding-box approximation from the county polygon — check frontage on irregular lots', envelope: summary };
  });
  // A person checked this parcel against the county + code (the "Verified" badge).
  app.post('/parcels/:id/verify', BUILDER_ROLES, (c) => {
    need(loadParcel(c.db, c.params[0]), 'Parcel');
    run(c.db, 'UPDATE parcels SET verified_by = ?, verified_at = ? WHERE id = ?', c.auth.accountId, now(), c.params[0]);
    return intel(c.db, c.params[0]);
  });
}
