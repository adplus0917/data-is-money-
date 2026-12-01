// 15 — Storage, metered from day one. Content-addressed: the same file uploaded
// twice is stored and billed once. The storage price is Miguel's to set
// (platform admin, with its source) — until then overage shows as pending.

import { all, one, run } from '../core/db.ts';
import { App, BUILDER_ROLES, RawResponse, bad, cents, need, newId, now, requireFields } from '../core/http.ts';
import { assertTenantHasBlob, putBlob, readBlob, tenantSettings } from '../core/repo.ts';
import { siteConfig } from './28-site.ts';
import { tierOf } from '../core/gates.ts';

const GB = 1024 ** 3;

export function meter(db: any, tenantId: string) {
  const used = Number(one(db, 'SELECT COALESCE(SUM(bytes), 0) AS b FROM storage_objects WHERE tenant_id = ?', tenantId).b);
  const own = tenantSettings(db, tenantId).storagePlan ?? null;
  const tierCfg = siteConfig(db).tiers?.[tierOf(db, tenantId)] ?? null;
  const plan = own ?? (tierCfg?.includedGb != null ? { bytesIncluded: tierCfg.includedGb * GB, overagePriceCentsPerGb: tierCfg.overageCentsPerGb ?? null, specSheetRef: tierCfg.overageCentsPerGb != null ? 'Tier storage set by platform admin' : null } : null);
  const included = plan?.bytesIncluded ?? null;
  const overageBytes = included === null ? null : Math.max(0, used - included);
  const overageCents = overageBytes === null || plan?.overagePriceCentsPerGb == null ? null : Math.ceil((overageBytes / GB) * plan.overagePriceCentsPerGb);
  return {
    bytesUsed: used, bytesIncluded: included, overageBytes, overageCents,
    pricing: plan?.specSheetRef ? { overagePriceCentsPerGb: plan.overagePriceCentsPerGb, specSheetRef: plan.specSheetRef } : 'price pending — set by platform admin',
    files: Number(one(db, 'SELECT COUNT(*) AS n FROM storage_objects WHERE tenant_id = ?', tenantId).n),
  };
}

export function mount(app: App) {
  app.post('/files', 'any', (c) => {
    if (c.auth.isAdmin) throw bad('Upload as a tenant account');
    if (!c.raw?.length) throw bad('Send the file as the raw request body');
    const name = String(c.headers['x-file-name'] ?? 'file');
    const blob = putBlob(c.db, c.blobDir, c.auth.tenantId, c.raw, String(c.headers['content-type'] ?? 'application/octet-stream'), 'upload');
    const id = newId('file');
    run(c.db, 'INSERT INTO working_files (id, tenant_id, owner_account_id, sha256, name, project_id, created_at) VALUES (?,?,?,?,?,?,?)',
      id, c.auth.tenantId, c.auth.accountId, blob.sha256, name.slice(0, 200), c.headers['x-project-id'] ?? null, now());
    return { id, name, ...blob };
  });

  app.get('/files', 'any', (c) =>
    all(c.db, 'SELECT id, name, sha256, project_id, created_at FROM working_files WHERE tenant_id = ? AND deleted_at IS NULL ORDER BY created_at DESC', c.auth.tenantId));

  app.get('/files/:sha/content', 'any', (c) => {
    assertTenantHasBlob(c.db, c.auth.tenantId, c.params[0]);
    const ct = one(c.db, 'SELECT content_type FROM storage_objects WHERE sha256 = ? AND tenant_id = ?', c.params[0], c.auth.tenantId).content_type;
    return new RawResponse(ct, readBlob(c.blobDir, c.params[0]));
  });

  app.get('/storage/meter', [...BUILDER_ROLES, 'sub', 'supplier', 'manufacturer'], (c) => meter(c.db, c.auth.tenantId));

  // Miguel sets storage pricing per tenant (or per tier), with its source.
  app.put('/admin/tenants/:id/storage-plan', 'admin', (c) => {
    requireFields(c.body, ['bytesIncluded', 'overagePriceCentsPerGb', 'specSheetRef']);
    need(one(c.db, 'SELECT 1 FROM tenants WHERE id = ?', c.params[0]), 'Tenant');
    const s = tenantSettings(c.db, c.params[0]);
    s.storagePlan = { bytesIncluded: cents(c.body.bytesIncluded, 'bytesIncluded'), overagePriceCentsPerGb: cents(c.body.overagePriceCentsPerGb, 'overagePriceCentsPerGb'), specSheetRef: String(c.body.specSheetRef) };
    run(c.db, 'UPDATE tenants SET settings_json = ? WHERE id = ?', JSON.stringify(s), c.params[0]);
    return meter(c.db, c.params[0]);
  });
}
