// 18 — Warranty registration. Every installed appliance/system is registered
// with its maker; the signed sheet and the send confirmation live in the Home Record.

import { all, one, run } from '../core/db.ts';
import { App, BUILDER_ROLES, HttpError, forbidden, need, newId, now, requireFields } from '../core/http.ts';
import { appendHomeEvent, assertTenantHasBlob, putBlob } from '../core/repo.ts';
import { homeAccess } from './19-home-record.ts';

export function mount(app: App) {
  app.post('/homes/:id/warranty-registrations', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['equipment', 'manufacturerName', 'serial']);
    const { home, isBuilder } = homeAccess(c.db, c.auth, c.params[0]);
    if (!isBuilder) throw forbidden();
    if (c.body.signedSheetSha256) assertTenantHasBlob(c.db, c.auth.tenantId, c.body.signedSheetSha256);
    const id = newId('wr');
    const data = { equipment: String(c.body.equipment), sku: c.body.sku ?? null, manufacturerName: String(c.body.manufacturerName), serial: String(c.body.serial),
      installedOn: c.body.installedOn ?? null, signedSheetSha256: c.body.signedSheetSha256 ?? null, sent: null as null | { method: string; reference: string; at: string } };
    run(c.db, 'INSERT INTO warranty_regs (id, tenant_id, home_id, json, created_at) VALUES (?,?,?,?,?)', id, c.auth.tenantId, home.id, JSON.stringify(data), now());
    appendHomeEvent(c.db, home.id, 'warranty_registered', { registrationId: id, equipment: data.equipment, manufacturer: data.manufacturerName, serial: data.serial }, c.auth.accountId, true);
    return { id, ...data };
  });

  // Record that the registration was actually sent (portal confirmation, mail receipt, etc.).
  app.post('/warranty-registrations/:id/sent', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['method', 'reference']);
    const r = need(one(c.db, 'SELECT id, tenant_id, home_id, json FROM warranty_regs WHERE id = ?', c.params[0]), 'Registration');
    if (r.tenant_id !== c.auth.tenantId) throw forbidden();
    const data = JSON.parse(r.json);
    if (data.sent) throw new HttpError(409, 'Already recorded as sent');
    if (!data.signedSheetSha256) throw new HttpError(409, 'Attach the signed registration sheet first');
    data.sent = { method: String(c.body.method), reference: String(c.body.reference), at: now() };
    // Registrations are records, not live state: store the sent receipt as a new Home Record event.
    run(c.db, 'UPDATE warranty_regs SET json = ? WHERE id = ?', JSON.stringify(data), r.id);
    appendHomeEvent(c.db, r.home_id, 'warranty_registration_sent', { registrationId: r.id, ...data.sent }, c.auth.accountId, true);
    return { id: r.id, ...data };
  });

  // Handover run (patent candidate 6): read the equipment list from the Home Record, generate every
  // registration sheet still missing, and queue each for the homeowner's signature.
  app.post('/homes/:id/handover/warranty-run', BUILDER_ROLES, (c) => runWarrantyHandover(c, c.params[0]));

  app.post('/warranty-registrations/:id/sign', 'any', (c) => {
    requireFields(c.body, ['signedName']);
    const r = need(one(c.db, 'SELECT id, tenant_id, home_id, json FROM warranty_regs WHERE id = ?', c.params[0]), 'Registration');
    const { home, isOwner, isBuilder } = homeAccess(c.db, c.auth, r.home_id);
    if (!isOwner && !isBuilder) throw forbidden();
    const data = JSON.parse(r.json);
    if (!data.sheetSha256) throw new HttpError(409, 'Generate the sheet first (handover run)');
    if (data.signedSheetSha256) throw new HttpError(409, 'Already signed');
    const signed = Buffer.from(`${sheetText(data)}\n\nSigned: ${String(c.body.signedName).slice(0, 120)}\nAccount: ${c.auth.accountId}\nAt: ${now()}\n`);
    const blob = putBlob(c.db, c.blobDir, home.tenant_id, signed, 'text/plain', 'warranty_signed');
    data.signedSheetSha256 = blob.sha256; data.status = 'ready_to_submit';
    run(c.db, 'UPDATE warranty_regs SET json = ? WHERE id = ?', JSON.stringify(data), r.id);
    appendHomeEvent(c.db, home.id, 'warranty_registration_signed', { registrationId: r.id, equipment: data.equipment, sha256: blob.sha256 }, c.auth.accountId, true);
    return { id: r.id, ...data };
  });

  app.get('/homes/:id/warranty-registrations', 'any', (c) => {
    const { home } = homeAccess(c.db, c.auth, c.params[0]);
    return all(c.db, 'SELECT id, json, created_at FROM warranty_regs WHERE home_id = ?', home.id).map((r) => ({ id: r.id, createdAt: r.created_at, ...JSON.parse(r.json) }));
  });
}

function sheetText(d: any) {
  return [`WARRANTY REGISTRATION`, `Equipment: ${d.equipment}`, `Manufacturer: ${d.manufacturerName}`, `Model/SKU: ${d.sku ?? '—'}`, `Serial: ${d.serial}`, `Installed on: ${d.installedOn ?? '—'}`].join('\n');
}

export function runWarrantyHandover(c: any, homeId: string) {
  const { home, isBuilder } = homeAccess(c.db, c.auth, homeId);
  if (!isBuilder) throw forbidden();
  const regs = all(c.db, 'SELECT id, json FROM warranty_regs WHERE home_id = ?', home.id).map((r) => ({ id: r.id, data: JSON.parse(r.json) }));
  const generated: string[] = [];
  for (const r of regs) {
    if (r.data.sheetSha256 || r.data.signedSheetSha256) continue;
    const blob = putBlob(c.db, c.blobDir, home.tenant_id, Buffer.from(sheetText(r.data)), 'text/plain', 'warranty_sheet');
    r.data.sheetSha256 = blob.sha256; r.data.status = 'awaiting_signature';
    run(c.db, 'UPDATE warranty_regs SET json = ? WHERE id = ?', JSON.stringify(r.data), r.id);
    generated.push(r.id);
  }
  if (generated.length) appendHomeEvent(c.db, home.id, 'warranty_handover_run', { sheetsGenerated: generated.length }, c.auth.accountId, true);
  const status = (d: any) => d.sent ? 'submitted' : d.signedSheetSha256 ? 'ready_to_submit' : d.sheetSha256 ? 'awaiting_signature' : 'new';
  return { homeId: home.id, generated, items: regs.map((r) => ({ id: r.id, equipment: r.data.equipment, manufacturer: r.data.manufacturerName, status: status(r.data) })) };
}
