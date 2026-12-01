// 23 — Proof lock (gap G3). Every job photo/video carries GPS + timestamp read
// FROM THE FILE (what the camera or the crew's stamping app wrote), and is locked
// to one lot and one permit. A photo taken at one lot can never be proof at
// another: the database refuses a second lock of the same file on a different
// project. Only LOCKED proof counts toward a lender draw (module 22).
//
// Statuses: locked · location_mismatch · no_gps · no_capture_time · time_out_of_range
//           no_parcel_location · no_permit_yet · duplicate_other_lot · not_a_photo
// Video: location inside video files is not read yet → 'not_a_photo' (kept as a
// record, never counted as locked proof). Photos from the same walk carry the lock.

import { all, one, run } from '../core/db.ts';
import { App, BUILDER_ROLES, HttpError, bad, newId, now } from '../core/http.ts';
import { appendHomeEvent, catalogFor, homeForProject, loadProject, putBlob, tenantSettings } from '../core/repo.ts';
import { distanceMeters, readPhotoStamp } from '../core/exif.ts';

export const DEFAULT_RADIUS_M = 100;   // platform default; admin can set per builder (photoLock.radiusM)
export const KINDS = ['photo', 'walkthrough_video', '360_capture', 'inspector_report', 'private_provider'] as const;

export interface ProofResult {
  id: string; sha256: string; status: string; reasons: string[];
  stamp: ReturnType<typeof readPhotoStamp>; distanceM: number | null; radiusM: number;
  parcelId: string | null; permitNumber: string | null; kind: string; taskKey: string | null;
}

export function lockProof(c: any, projectId: string, data: Buffer, contentType: string, kind: string, taskKey: string | null, fileName: string): ProofResult {
  const p = loadProject(c.db, c.auth, projectId);
  if (p.status !== 'approved') throw new HttpError(409, 'Proof is collected on signed (approved) projects');
  const blob = putBlob(c.db, c.blobDir, c.auth.tenantId, data, contentType, 'proof');
  const reasons: string[] = [];
  let status = 'locked';
  const radiusM = Number(tenantSettings(c.db, p.builderId).photoLock?.radiusM ?? DEFAULT_RADIUS_M);

  const other = one(c.db, "SELECT project_id FROM proofs WHERE sha256 = ? AND status = 'locked' AND project_id <> ? LIMIT 1", blob.sha256, p.id);
  const isJpeg = /jpe?g/i.test(contentType) || (data[0] === 0xff && data[1] === 0xd8);
  const stamp = isJpeg ? readPhotoStamp(data) : { lat: null, lon: null, capturedAt: null, timeBasis: null, make: null, model: null };
  const parcel = p.parcelId ? catalogFor(c.db, p).parcels.get(p.parcelId) as any : null;
  const centroid = parcel?.centroid ?? null;
  const permit = one(c.db, 'SELECT json FROM permit_packages WHERE project_id = ?', p.id);
  const pk = permit ? JSON.parse(permit.json) : null;
  let distanceM: number | null = null;

  if (other) { status = 'duplicate_other_lot'; reasons.push('This exact file is already locked as proof for another lot.'); }
  else if (!isJpeg) { status = 'not_a_photo'; reasons.push('Location inside video files is not read yet — kept on record, not counted as locked proof. Upload stamped photos from the same walk.'); }
  else if (stamp.lat === null || stamp.lon === null) { status = 'no_gps'; reasons.push('The photo has no GPS position in it. Turn on location in the camera or stamping app.'); }
  else if (!stamp.capturedAt) { status = 'no_capture_time'; reasons.push('The photo has no capture time in it.'); }
  else if (!centroid) { status = 'no_parcel_location'; reasons.push('This lot has no map position yet (import it from a county source).'); }
  else {
    distanceM = Math.round(distanceMeters({ lat: stamp.lat, lon: stamp.lon }, centroid));
    // Camera time with unknown time zone is trusted only to the day.
    const slack = stamp.timeBasis === 'camera_local_unknown_offset' ? 24 * 3600e3 : 10 * 60e3;
    const t = Date.parse(stamp.capturedAt), approved = Date.parse(p.approvedAt ?? '');
    if (distanceM > radiusM) { status = 'location_mismatch'; reasons.push(`Taken ${distanceM} m from this lot (limit ${radiusM} m).`); }
    else if (t > Date.now() + slack || (approved && t < approved - slack)) { status = 'time_out_of_range'; reasons.push('Capture time is before the project was signed or in the future.'); }
    else if (!pk || pk.status !== 'issued') { status = 'no_permit_yet'; reasons.push('No issued permit on this project yet — proof locks to lot AND permit.'); }
  }
  if (status === 'locked') reasons.push(`Locked to this lot (${distanceM} m from its center) and permit ${pk.permitNumber}.`);

  const id = newId('prf');
  const rec = { kind, taskKey, fileName: fileName.slice(0, 200), contentType, bytes: blob.bytes, stamp, distanceM, radiusM, parcelId: p.parcelId, permitNumber: pk?.permitNumber ?? null, reasons, uploadedBy: c.auth.accountId };
  run(c.db, 'INSERT INTO proofs (id, tenant_id, project_id, sha256, status, json, created_at) VALUES (?,?,?,?,?,?,?)', id, c.auth.tenantId, p.id, blob.sha256, status, JSON.stringify(rec), now());
  if (status === 'locked') {
    const home = homeForProject(c.db, p.id);
    if (home) appendHomeEvent(c.db, home, 'proof_locked', { sha256: blob.sha256, kind, taskKey, capturedAt: stamp.capturedAt, permitNumber: pk.permitNumber }, c.auth.accountId, true);
  }
  return { id, sha256: blob.sha256, status, reasons, stamp, distanceM, radiusM, parcelId: p.parcelId, permitNumber: pk?.permitNumber ?? null, kind, taskKey };
}

export function isLockedProof(db: any, projectId: string, sha256: string | null | undefined): boolean {
  if (!sha256) return false;
  return !!one(db, "SELECT 1 FROM proofs WHERE project_id = ? AND sha256 = ? AND status = 'locked'", projectId, sha256);
}

export function mount(app: App) {
  app.post('/projects/:id/proofs', [...BUILDER_ROLES, 'engineer'], (c) => {
    if (!c.raw?.length) throw bad('Send the photo or video as the raw request body');
    const kind = String(c.headers['x-capture-kind'] ?? 'photo');
    if (!(KINDS as readonly string[]).includes(kind)) throw bad(`x-capture-kind must be one of ${KINDS.join(', ')}`);
    return lockProof(c, c.params[0], c.raw, String(c.headers['content-type'] ?? 'application/octet-stream'), kind,
      c.headers['x-task-key'] ? String(c.headers['x-task-key']) : null, String(c.headers['x-file-name'] ?? 'upload'));
  });

  app.get('/projects/:id/proofs', [...BUILDER_ROLES, 'engineer'], (c) => {
    loadProject(c.db, c.auth, c.params[0]);
    return all(c.db, 'SELECT id, sha256, status, json, created_at FROM proofs WHERE project_id = ? AND tenant_id = ? ORDER BY created_at', c.params[0], c.auth.tenantId)
      .map((r) => ({ id: r.id, sha256: r.sha256, status: r.status, createdAt: r.created_at, ...JSON.parse(r.json) }));
  });

  // Lock radius is a lender-trust setting: only the platform admin changes it.
  app.put('/admin/tenants/:id/photo-lock', 'admin', (c) => {
    const r = Number(c.body.radiusM);
    if (!(r >= 10 && r <= 1000)) throw bad('radiusM must be between 10 and 1000');
    const t = one(c.db, 'SELECT settings_json FROM tenants WHERE id = ?', c.params[0]);
    if (!t) throw new HttpError(404, 'Tenant not found');
    const s = { ...JSON.parse(t.settings_json), photoLock: { radiusM: r } };
    run(c.db, 'UPDATE tenants SET settings_json = ? WHERE id = ?', JSON.stringify(s), c.params[0]);
    return { tenantId: c.params[0], photoLock: s.photoLock };
  });
}
