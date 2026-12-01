// Shared data access used by several modules.

import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { all, one, run, type DB } from './db.ts';
import { HttpError, notFound, now, sha256, type Auth } from './http.ts';
import type { Catalog } from './register.ts';
import { tenantHasConsent } from './gates.ts';
import type { LibraryItem, Parcel, Plan, Project } from './types.ts';

// ---------- Land: assemble a full Parcel from our own data tables ----------
export interface ParcelRecord {
  id: string; apn: string; address: string; area: string; municipalityId: string; zoning: string;
  lotWidthFt: number; lotDepthFt: number; listPriceCents: number | null; isTeardown: boolean;
  demolitionPriceCents: number | null; demolishable: boolean | null;
  water: Parcel['water']; sewer: Parcel['sewer']; floodZone: string; baseFloodElevationFt: number | null;
  hoaId: string | null; futureLandUse: string; easementsSqFt: number; source: string; sourceAsOf: string;
}
export interface ZoningDistrict {
  singleFamilyAllowed: boolean; setbacksFt: { front: number; rear: number; side: number };
  maxHeightFt: number; maxStories: number; maxCoveragePct: number; maxFar: number | null;
}

export function loadParcel(db: DB, id: string): (Parcel & { verified: boolean }) | undefined {
  const row = one(db, 'SELECT json, verified_at FROM parcels WHERE id = ?', id);
  if (!row) return undefined;
  const p: ParcelRecord = JSON.parse(row.json);
  const z = one(db, 'SELECT json, source, source_as_of FROM zoning_districts WHERE municipality_id = ? AND code = ?', p.municipalityId, p.zoning);
  if (!z) throw new HttpError(409, `Zoning district ${p.municipalityId}/${p.zoning} is not encoded yet`);
  const d: ZoningDistrict = JSON.parse(z.json);
  const hoa = p.hoaId ? one(db, 'SELECT json FROM hoas WHERE id = ?', p.hoaId) : undefined;
  return {
    ...p, ...d,
    hoaAllowedStyles: hoa ? JSON.parse(hoa.json).allowedStyles ?? null : null,
    source: `${p.source}; zoning: ${z.source}`, sourceAsOf: p.sourceAsOf < z.source_as_of ? p.sourceAsOf : z.source_as_of,
    verified: !!row.verified_at,
  };
}

export function loadParcels(db: DB, area?: string) {
  const rows = area ? all(db, 'SELECT id FROM parcels WHERE area = ?', area) : all(db, 'SELECT id FROM parcels');
  const out: Array<Parcel & { verified: boolean }> = [];
  for (const r of rows) {
    try { const p = loadParcel(db, r.id); if (p) out.push(p); } catch { /* district not encoded: skip */ }
  }
  return out;
}

// ---------- Catalog for the register engine, scoped to ONE builder ----------
export function loadCatalog(db: DB, tenantId: string, parcelIds: string[] = []): Catalog {
  const parcels = new Map<string, Parcel>();
  // Demolition is a builder's own price for a teardown parcel, stored per builder.
  const overrides = tenantSettings(db, tenantId).parcelOverrides ?? {};
  for (const id of parcelIds) {
    const p = loadParcel(db, id);
    if (p) parcels.set(id, { ...p, demolitionPriceCents: overrides[id]?.demolitionPriceCents ?? null });
  }
  const plans = new Map<string, Plan>();
  for (const r of all(db, 'SELECT id, json, price_cents, spec_sheet_ref, price_state FROM plans WHERE tenant_id = ?', tenantId)) {
    plans.set(r.id, { ...JSON.parse(r.json), id: r.id, builderId: tenantId, baseBuildPriceCents: r.price_cents, specSheetRef: r.spec_sheet_ref, priceState: r.price_state });
  }
  const library = new Map<string, LibraryItem>();
  for (const r of all(db, 'SELECT id, category, json, price_cents, spec_sheet_ref, price_state FROM library_items WHERE tenant_id = ?', tenantId)) {
    library.set(r.id, { ...JSON.parse(r.json), id: r.id, builderId: tenantId, category: r.category, priceCents: r.price_cents, specSheetRef: r.spec_sheet_ref, priceState: r.price_state });
  }
  return { parcels, plans, library };
}

// ---------- Projects ----------
export function loadProject(db: DB, auth: Auth, id: string): Project & { dbStatus: string; parentId: string | null } {
  const row = one(db, 'SELECT tenant_id, status, parent_id, json FROM projects WHERE id = ?', id);
  if (!row || (!auth.isAdmin && row.tenant_id !== auth.tenantId)) throw notFound('Project');
  return { ...JSON.parse(row.json), dbStatus: row.status, parentId: row.parent_id };
}

export function saveProject(db: DB, p: Project, parentId: string | null = null) {
  const { dbStatus, parentId: _pid, ...clean } = p as any;
  const json = JSON.stringify(clean);
  const exists = one(db, 'SELECT 1 FROM projects WHERE id = ?', p.id);
  if (exists) run(db, 'UPDATE projects SET status = ?, json = ?, updated_at = ? WHERE id = ?', p.status, json, now(), p.id);
  else run(db, 'INSERT INTO projects (id, tenant_id, status, parent_id, json, updated_at) VALUES (?,?,?,?,?,?)', p.id, p.builderId, p.status, parentId, json, now());
}

export function catalogFor(db: DB, p: Project) {
  return loadCatalog(db, p.builderId, p.parcelId ? [p.parcelId] : []);
}

// ---------- Home Record events: append-only hash chain ----------
export function appendHomeEvent(db: DB, homeId: string, type: string, data: unknown, actor: string, verified: boolean) {
  const prev = one(db, 'SELECT hash FROM home_events WHERE home_id = ? ORDER BY id DESC LIMIT 1', homeId);
  const at = now();
  const dataJson = JSON.stringify(data);
  const prevHash = prev?.hash ?? null;
  const hash = sha256(`${prevHash ?? ''}|${type}|${dataJson}|${actor}|${at}`);
  run(db, 'INSERT INTO home_events (home_id, type, data_json, actor, verified, prev_hash, hash, at) VALUES (?,?,?,?,?,?,?,?)', homeId, type, dataJson, actor, verified ? 1 : 0, prevHash, hash, at);
  return { type, hash, at };
}

export function homeForProject(db: DB, projectId: string): string | undefined {
  return one(db, 'SELECT id FROM home_records WHERE project_id = ?', projectId)?.id;
}

// ---------- Storage: content-addressed blobs, canonical copy kept forever ----------
export function putBlob(db: DB, blobDir: string, tenantId: string, data: Buffer, contentType: string, kind: string) {
  const hash = sha256(data);
  const dir = join(blobDir, hash.slice(0, 2));
  mkdirSync(dir, { recursive: true });
  const path = join(dir, hash);
  if (!existsSync(path)) writeFileSync(path, data);
  const known = one(db, 'SELECT 1 FROM storage_objects WHERE sha256 = ? AND tenant_id = ?', hash, tenantId);
  if (!known) {
    run(db, 'INSERT INTO storage_objects (sha256, tenant_id, bytes, content_type, created_at) VALUES (?,?,?,?,?)', hash, tenantId, data.length, contentType, now());
    run(db, 'INSERT INTO storage_usage_events (tenant_id, sha256, bytes, kind, at) VALUES (?,?,?,?,?)', tenantId, hash, data.length, kind, now());
  }
  return { sha256: hash, bytes: data.length };
}

export function readBlob(blobDir: string, hash: string): Buffer {
  if (!/^[0-9a-f]{64}$/.test(hash)) throw notFound('File');
  const path = join(blobDir, hash.slice(0, 2), hash);
  if (!existsSync(path)) throw notFound('File');
  return readFileSync(path);
}

export function assertTenantHasBlob(db: DB, tenantId: string, hash: string) {
  if (!one(db, 'SELECT 1 FROM storage_objects WHERE sha256 = ? AND tenant_id = ?', hash, tenantId)) throw notFound('File');
}

// ---------- Brain: anonymized observations only ----------
export function observe(db: DB, tenantId: string, kind: string, area: string | null, payload: Record<string, string | number | boolean | null>) {
  // Learning only from customers who granted it. The tenant id is used for this check and never stored.
  if (!tenantHasConsent(db, tenantId, 'brain_learning')) return false;
  // Payload must never carry ids or free text. Enforced here: only short scalar values allowed.
  const problems = brainPayloadProblems(payload);
  if (problems.length) {
    // Quarantine records WHAT was wrong (key + reason), never the value — storing the
    // offending value would put the identity we are keeping out into a table.
    run(db, 'INSERT INTO brain_quarantine (kind, problems_json, at) VALUES (?,?,?)', kind.slice(0, 40), JSON.stringify(problems), now());
    throw new Error(`Brain payload refused: ${problems.map((p) => `${p.key} (${p.reason})`).join(', ')}`);
  }
  run(db, 'INSERT INTO brain_observations (kind, area, payload_json, month) VALUES (?,?,?,?)', kind, area, JSON.stringify(payload), now().slice(0, 7));
  return true;
}

// The Brain learns patterns, never records. A value that could point at a house, a person or an
// account is refused, whatever key it hides under.
// platform ids are prefix_ + 20 hex characters; a uuid; or any long hex token
const ID_VALUE = /^(?:[a-z]{2,8}_[0-9a-f]{12,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{24,})$/i;
const ADDRESS_VALUE = /\b\d{1,6}\s+(?:[NSEW]\.?\s+)?[A-Za-z0-9.'-]+(?:\s+[A-Za-z0-9.'-]+)*\s+(?:st|street|ave|avenue|rd|road|blvd|boulevard|dr|drive|ln|lane|ct|court|way|pl|place|ter|terrace|cir|circle|hwy|highway|pkwy|parkway)\b/i;
const CONTACT_VALUE = /@|\b\d{3}[\s.-]?\d{3}[\s.-]?\d{4}\b/;
const PARCEL_VALUE = /^\d{5,}(?:[-.]\d+)+$|^[A-Z0-9]{2,}-\d{4,}$/i;
export function brainPayloadProblems(payload: Record<string, unknown>) {
  const out: Array<{ key: string; reason: string }> = [];
  for (const [k, v] of Object.entries(payload)) {
    if (/id$|Id$|_id|email|name|address|apn|phone|owner|parcel|folio|lat|lon/i.test(k)) { out.push({ key: k, reason: 'identifying key' }); continue; }
    if (v !== null && !['string', 'number', 'boolean'].includes(typeof v)) { out.push({ key: k, reason: 'only plain values' }); continue; }
    if (typeof v !== 'string') continue;
    if (v.length > 40) out.push({ key: k, reason: 'too long' });
    else if (ID_VALUE.test(v)) out.push({ key: k, reason: 'looks like an id' });
    else if (ADDRESS_VALUE.test(v)) out.push({ key: k, reason: 'looks like an address' });
    else if (CONTACT_VALUE.test(v)) out.push({ key: k, reason: 'looks like contact details' });
    else if (PARCEL_VALUE.test(v)) out.push({ key: k, reason: 'looks like a parcel number' });
  }
  return out;
}

export function tenantSettings(db: DB, tenantId: string): Record<string, any> {
  return JSON.parse(one(db, 'SELECT settings_json FROM tenants WHERE id = ?', tenantId)?.settings_json ?? '{}');
}
