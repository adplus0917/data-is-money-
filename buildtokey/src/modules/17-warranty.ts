// 17 — Warranty tickets. Homeowner (or builder) opens a ticket on the house;
// the builder routes it to themselves or to the manufacturer; every step lands
// in the Home Record.

import { all, one, run } from '../core/db.ts';

function addYears(d: string, y: number) { const [a, b, c] = d.split('-').map(Number); const t = new Date(Date.UTC(a + y, b - 1, c)); return t.toISOString().slice(0, 10); }
import { App, BUILDER_ROLES, HttpError, bad, forbidden, need, newId, now, requireFields } from '../core/http.ts';
import { appendHomeEvent, assertTenantHasBlob, observe } from '../core/repo.ts';
import { homeAccess } from './19-home-record.ts';
import { enrichClaimAtIntake, ticketDetail, TROUBLESHOOT } from './44-warranty-desk.ts';

function ticket(c: any) {
  const t = need(one(c.db, 'SELECT id, tenant_id, home_id, json, status FROM warranty_tickets WHERE id = ?', c.params[0]), 'Ticket');
  homeAccess(c.db, c.auth, t.home_id);
  return { ...t, data: JSON.parse(t.json) };
}

export function mount(app: App) {
  app.post('/homes/:id/warranty-tickets', 'any', (c) => {
    requireFields(c.body, ['category', 'description']);
    const { home, isBuilder, isOwner } = homeAccess(c.db, c.auth, c.params[0]);
    if (!isBuilder && !isOwner) throw forbidden();
    if (c.body.photoSha256) assertTenantHasBlob(c.db, c.auth.tenantId, c.body.photoSha256);
    const id = newId('wt');
    const category = String(c.body.category).slice(0, 40);
    // Intake fields (module 44): the homeowner's photos, the product picked
    // from the Home Record, the issue card — and the Coverage check fires
    // inside enrichClaimAtIntake, at creation, before any dispatch.
    const photos = Array.isArray(c.body.photos) ? c.body.photos.slice(0, 12).map((p: any) => {
      const sha = String(p?.sha256 ?? p ?? '');
      assertTenantHasBlob(c.db, c.auth.tenantId, sha);
      return { sha256: sha, name: p?.name ? String(p.name).slice(0, 120) : null };
    }) : [];
    const data: any = { category, description: String(c.body.description).slice(0, 4000), photoSha256: c.body.photoSha256 ?? null, openedBy: c.auth.accountId, routedTo: 'builder', manufacturerTenantId: null, resolution: null, createdAt: now(),
      productId: c.body.productId ? String(c.body.productId) : null, photos,
      symptom: c.body.symptom ? String(c.body.symptom).slice(0, 200) : null,
      urgency: c.body.urgency === 'urgent' ? 'urgent' : 'routine',
      troubleshooting: { steps: TROUBLESHOOT[category] ?? TROUBLESHOOT.general, attempts: [] as any[] } };
    run(c.db, 'INSERT INTO warranty_tickets (id, tenant_id, home_id, json, status, updated_at) VALUES (?,?,?,?,?,?)', id, home.tenant_id, home.id, JSON.stringify(data), 'open', now());
    appendHomeEvent(c.db, home.id, 'warranty_opened', { ticketId: id, category: data.category }, c.auth.accountId, isBuilder);
    observe(c.db, c.auth.tenantId, 'warranty_ticket', null, { category: data.category });
    const row = one(c.db, 'SELECT id, tenant_id, home_id, json, status, updated_at FROM warranty_tickets WHERE id = ?', id);
    const enriched = enrichClaimAtIntake(c.db, home, row, c.auth.accountId);
    return { id, status: 'open', ...enriched };
  });

  app.post('/warranty-tickets/:id/route', BUILDER_ROLES, (c) => {
    const t = ticket(c);
    if (t.tenant_id !== c.auth.tenantId) throw forbidden();
    if (t.status === 'closed') throw new HttpError(409, 'Ticket is closed');
    if (c.body.to === 'manufacturer') {
      need(one(c.db, "SELECT 1 FROM tenants WHERE id = ? AND kind = 'manufacturer'", c.body.manufacturerTenantId), 'Manufacturer');
      t.data.routedTo = 'manufacturer'; t.data.manufacturerTenantId = c.body.manufacturerTenantId;
    } else if (c.body.to === 'builder') { t.data.routedTo = 'builder'; t.data.manufacturerTenantId = null; }
    else throw bad('to must be builder or manufacturer');
    run(c.db, 'UPDATE warranty_tickets SET json = ?, status = ?, updated_at = ? WHERE id = ?', JSON.stringify(t.data), 'routed', now(), t.id);
    appendHomeEvent(c.db, t.home_id, 'warranty_routed', { ticketId: t.id, to: t.data.routedTo }, c.auth.accountId, true);
    return { id: t.id, status: 'routed', routedTo: t.data.routedTo };
  });

  app.post('/warranty-tickets/:id/close', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['resolution']);
    const t = ticket(c);
    if (t.tenant_id !== c.auth.tenantId) throw forbidden();
    t.data.resolution = String(c.body.resolution).slice(0, 4000);
    run(c.db, 'UPDATE warranty_tickets SET json = ?, status = ?, updated_at = ? WHERE id = ?', JSON.stringify(t.data), 'closed', now(), t.id);
    appendHomeEvent(c.db, t.home_id, 'warranty_closed', { ticketId: t.id, resolution: t.data.resolution }, c.auth.accountId, true);
    return { id: t.id, status: 'closed' };
  });

  // ---------- G8: Warranty programs (a named "2-10" structural warranty, a manufacturer warranty, etc.) ----------
  // The builder enters the provider, policy and each coverage part with its years; expiry dates
  // follow from the start date. The platform never invents coverage terms.
  app.post('/homes/:id/warranty-programs', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['name', 'provider', 'startsOn', 'coverages']);
    const { home, isBuilder } = homeAccess(c.db, c.auth, c.params[0]);
    if (!isBuilder || home.tenant_id !== c.auth.tenantId) throw forbidden();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(c.body.startsOn))) throw bad('startsOn must be YYYY-MM-DD');
    if (!Array.isArray(c.body.coverages) || !c.body.coverages.length) throw bad('Add at least one coverage part (what it covers and for how many years)');
    const coverages = c.body.coverages.map((x: any) => {
      if (!x?.component || !Number.isInteger(x.years) || x.years < 1 || x.years > 50) throw bad('Each coverage needs a component and whole years (1–50)');
      return { component: String(x.component).slice(0, 80), years: x.years, expiresOn: addYears(c.body.startsOn, x.years), notes: String(x.notes ?? '').slice(0, 500) };
    });
    if (c.body.documentSha256) assertTenantHasBlob(c.db, c.auth.tenantId, c.body.documentSha256);
    const id = newId('wp');
    const data = { name: String(c.body.name).slice(0, 80), provider: String(c.body.provider).slice(0, 120), policyNumber: String(c.body.policyNumber ?? '').slice(0, 60) || null,
      startsOn: c.body.startsOn, coverages, claimsContact: String(c.body.claimsContact ?? '').slice(0, 200) || null, documentSha256: c.body.documentSha256 ?? null };
    run(c.db, 'INSERT INTO warranty_programs (id, tenant_id, home_id, json, created_at) VALUES (?,?,?,?,?)', id, home.tenant_id, home.id, JSON.stringify(data), now());
    appendHomeEvent(c.db, home.id, 'warranty_program_added', { programId: id, name: data.name, provider: data.provider, coverages: coverages.map((x: any) => `${x.component}: ${x.years} yr`) }, c.auth.accountId, true);
    return { id, ...data };
  });
  app.get('/homes/:id/warranty-programs', 'any', (c) => {
    const { home } = homeAccess(c.db, c.auth, c.params[0]);
    const today = (c.url.searchParams.get('asOf') ?? now()).slice(0, 10);
    return all(c.db, 'SELECT id, json FROM warranty_programs WHERE home_id = ? ORDER BY created_at', home.id).map((r) => {
      const d = JSON.parse(r.json);
      return { id: r.id, ...d, coverages: d.coverages.map((x: any) => ({ ...x, active: d.startsOn <= today && today < x.expiresOn, daysLeft: Math.max(0, Math.round((Date.parse(x.expiresOn) - Date.parse(today)) / 86_400_000)) })) };
    });
  });

  app.get('/warranty-tickets/:id', 'any', (c) => { const t = ticket(c); const { home } = homeAccess(c.db, c.auth, t.home_id); return ticketDetail(c.db, c.auth, home, t); });
}
