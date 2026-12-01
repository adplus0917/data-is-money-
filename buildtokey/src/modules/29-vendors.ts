// 29 — The preferred-vendor network (G18 engineers, G19 manufacturers + rebates,
// G21 permit-submission routes) and bookings with the split at the click.
//
// Vendors are tenants (kind 'vendor', or 'manufacturer' for product makers). They sign up,
// list their services and areas, and become "preferred" once the platform admin records
// their signed contract (royalty / rebate rate + payout account). The platform does no
// engineering, filing or service work — it books it, splits the payment, and keeps the record.
//
// Prices: every amount is the VENDOR's quote. The platform never sets a vendor price.

import { all, one, run, tx } from '../core/db.ts';
import { App, BUILDER_ROLES, HttpError, RawResponse, bad, forbidden, need, newId, now, requireFields } from '../core/http.ts';
import { appendHomeEvent, assertTenantHasBlob, homeForProject, loadProject, readBlob } from '../core/repo.ts';
import { chargeWithSplit, platformRevenue, vendorContract } from '../core/payments.ts';
import { homeAccess } from './19-home-record.ts';

export const SERVICES = [
  'engineer_civil', 'engineer_structural', 'engineer_truss', 'engineer_energy', 'engineer_electrical', 'engineer_plumbing',
  'permit_filer', 'capture_360', 'inspector_private', 'surveyor',
  'maintenance_hvac', 'maintenance_plumbing', 'maintenance_electrical', 'maintenance_roof', 'maintenance_pool', 'maintenance_exterior', 'maintenance_general', 'maintenance_pest',
] as const;
export const DISCIPLINES = ['civil', 'structural', 'truss', 'energy', 'electrical', 'plumbing'] as const;
// Rule 6: no civil, structural and truss seals → no permit package; energy is sealed on the actual products.
export const DEFAULT_SEALS = ['civil', 'structural', 'truss', 'energy'];
export const PRODUCT_CATEGORIES = ['windows', 'exterior_doors', 'roofing', 'wall_assembly', 'floor_assembly', 'ceiling_assembly', 'hvac', 'water_heater', 'appliance', 'pool_equipment', 'other'] as const;
const ENVELOPE_CATS = ['windows', 'exterior_doors', 'roofing', 'wall_assembly', 'floor_assembly', 'ceiling_assembly'];

const profile = (db: any, tenantId: string) => JSON.parse(one(db, 'SELECT json FROM vendor_profiles WHERE tenant_id = ?', tenantId)?.json ?? 'null');
const isVendorSide = (c: any) => ['vendor', 'manufacturer'].includes(c.auth.role);

function booking(c: any, id: string) {
  const b = need(one(c.db, 'SELECT * FROM bookings WHERE id = ?', id), 'Booking');
  const isVendor = b.vendor_tenant_id === c.auth.tenantId && isVendorSide(c);
  const isBuyer = b.buyer_tenant_id === c.auth.tenantId && (BUILDER_ROLES.includes(c.auth.role) || (c.auth.role === 'homeowner' && b.buyer_account_id === c.auth.accountId));
  if (!isVendor && !isBuyer && !c.auth.isAdmin) throw new HttpError(404, 'Booking not found');
  return { ...b, data: JSON.parse(b.json), isVendor, isBuyer };
}
const saveBooking = (c: any, b: any, status: string) => run(c.db, 'UPDATE bookings SET status = ?, json = ?, updated_at = ? WHERE id = ?', status, JSON.stringify(b.data), now(), b.id);
const pub = (b: any) => ({ id: b.id, service: b.service, status: b.status, projectId: b.project_id, homeId: b.home_id, vendorTenantId: b.vendor_tenant_id, ...b.data });

/** Seals required for this project's permit, and which are in. */
export function sealStatus(db: any, projectId: string) {
  const pk = one(db, 'SELECT json FROM permit_packages WHERE project_id = ?', projectId);
  const pkg = pk ? JSON.parse(pk.json) : null;
  const mc = pkg ? one(db, 'SELECT json FROM municipal_permit_checklists WHERE municipality_id = ?', pkg.municipalityId) : null;
  const required: string[] = (mc ? JSON.parse(mc.json).sealedDisciplines : null) ?? DEFAULT_SEALS;
  const reqs = all(db, 'SELECT id, discipline, status, json FROM seal_requests WHERE project_id = ?', projectId).map((r) => ({ id: r.id, discipline: r.discipline, status: r.status, ...JSON.parse(r.json) }));
  const sealed = new Set(reqs.filter((r) => r.status === 'sealed').map((r) => r.discipline));
  if (pkg?.seal && !pkg.needsReseal) sealed.add('structural'); // the engineer-of-record seal in the permit package
  return { required, sealed: [...sealed], missing: required.filter((d) => !sealed.has(d)), requests: reqs };
}

export function mount(app: App) {
  // ---------- vendor profiles + admin contracts ----------
  app.put('/vendor/profile', ['vendor', 'manufacturer'], (c) => {
    const services = (c.body.services ?? []).map(String);
    const bad1 = services.find((s: string) => !(SERVICES as readonly string[]).includes(s));
    if (bad1) throw bad(`Unknown service ${bad1}`);
    const cur = profile(c.db, c.auth.tenantId) ?? {};
    const next = { ...cur, services, areas: (c.body.areas ?? []).map((x: any) => String(x).slice(0, 60)).slice(0, 50), description: String(c.body.description ?? '').slice(0, 1000),
      licenses: (c.body.licenses ?? []).slice(0, 20).map((l: any) => ({ kind: String(l.kind ?? '').slice(0, 40), number: String(l.number ?? '').slice(0, 40), state: String(l.state ?? '').slice(0, 2) })),
      listed: c.body.listed !== false, contract: cur.contract ?? null };
    run(c.db, 'INSERT INTO vendor_profiles (tenant_id, json, updated_at) VALUES (?,?,?) ON CONFLICT(tenant_id) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at', c.auth.tenantId, JSON.stringify(next), now());
    return next;
  });
  app.get('/vendor/profile', ['vendor', 'manufacturer'], (c) => profile(c.db, c.auth.tenantId));

  // The vendor's whole desk in one call: contract status, requests to quote, paid work to do,
  // seals to sign, plans, products, and what they were paid (with the platform's cut shown).
  app.get('/vendor/dashboard', ['vendor', 'manufacturer'], (c) => {
    const t = c.auth.tenantId;
    const prof = profile(c.db, t);
    const bookings = all(c.db, 'SELECT * FROM bookings WHERE vendor_tenant_id = ? ORDER BY updated_at DESC LIMIT 200', t).map((b) => pub({ ...b, data: JSON.parse(b.json) }));
    const pays = all(c.db, 'SELECT ref_kind, ref_id, amount_cents, platform_fee_cents, vendor_cents, at FROM payment_splits WHERE vendor_tenant_id = ? ORDER BY at DESC LIMIT 100', t);
    const sum = (k: string) => pays.reduce((s2: number, p: any) => s2 + Number(p[k]), 0);
    const seals = all(c.db, "SELECT s.id, s.project_id, s.discipline, s.status FROM seal_requests s JOIN bookings b ON b.id = json_extract(s.json, '$.bookingId') WHERE b.vendor_tenant_id = ?", t);
    return {
      profile: prof ? { services: prof.services, areas: prof.areas, listed: prof.listed, licenses: prof.licenses } : null,
      contract: prof?.contract ? { signed: true, royaltyPercent: prof.contract.royaltyBps / 100, rebatePercent: prof.contract.rebateBps == null ? null : prof.contract.rebateBps / 100, payoutConnected: !!prof.contract.payoutAccountRef } : { signed: false, note: 'Not a preferred vendor yet — the platform team sends your contract' },
      toQuote: bookings.filter((b) => b.status === 'requested'),
      waitingOnBuyer: bookings.filter((b) => b.status === 'quoted'),
      toDo: bookings.filter((b) => b.status === 'paid'),
      done: bookings.filter((b) => b.status === 'completed').slice(0, 20),
      sealsToSign: seals.filter((x) => x.status !== 'sealed'),
      plans: all(c.db, 'SELECT id, json FROM service_plans WHERE vendor_tenant_id = ?', t).map((r) => ({ id: r.id, ...JSON.parse(r.json) })),
      products: all(c.db, 'SELECT id, category, json FROM products WHERE tenant_id = ?', t).map((r) => ({ id: r.id, ...JSON.parse(r.json) })),
      earnings: { payments: pays.length, grossCents: sum('amount_cents'), platformFeeCents: sum('platform_fee_cents'), yoursCents: sum('vendor_cents'), recent: pays.slice(0, 20) },
    };
  });

  // The royalty / rebate rate comes from the signed contract — set by the platform admin only.
  app.put('/admin/vendors/:id/contract', 'admin', (c) => {
    requireFields(c.body, ['royaltyBps', 'contractRef']);
    need(one(c.db, "SELECT 1 FROM tenants WHERE id = ? AND kind IN ('vendor','manufacturer')", c.params[0]), 'Vendor');
    const bps = (k: string, v: any) => { if (v === null || v === undefined) return null; if (!Number.isInteger(v) || v < 0 || v > 5000) throw bad(`${k} must be 0–5000 basis points`); return v; };
    const cur = profile(c.db, c.params[0]) ?? { services: [], areas: [], listed: false };
    cur.contract = { royaltyBps: bps('royaltyBps', c.body.royaltyBps), rebateBps: bps('rebateBps', c.body.rebateBps), contractRef: String(c.body.contractRef).slice(0, 200), payoutAccountRef: c.body.payoutAccountRef ? String(c.body.payoutAccountRef).slice(0, 100) : null, signedAt: now() };
    run(c.db, 'INSERT INTO vendor_profiles (tenant_id, json, updated_at) VALUES (?,?,?) ON CONFLICT(tenant_id) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at', c.params[0], JSON.stringify(cur), now());
    run(c.db, "INSERT INTO price_history (tenant_id, target_kind, target_id, price_cents, spec_sheet_ref, price_state, action, set_by, set_at) VALUES (?,?,?,?,?,'builder_set','vendor_contract',?,?)",
      c.params[0], 'vendor_contract', c.params[0], null, JSON.stringify(cur.contract).slice(0, 500), 'platform', now());
    return cur.contract;
  });
  app.get('/admin/revenue', 'admin', (c) => platformRevenue(c.db));

  // Preferred vendors = listed AND under contract.
  app.get('/vendors', 'any', (c) => {
    const service = c.url.searchParams.get('service'), area = c.url.searchParams.get('area');
    return all(c.db, 'SELECT v.tenant_id, v.json, t.name FROM vendor_profiles v JOIN tenants t ON t.id = v.tenant_id').map((r) => ({ tenantId: r.tenant_id, name: r.name, ...JSON.parse(r.json) }))
      .filter((v) => v.listed && v.contract && (!service || v.services.includes(service)) && (!area || !v.areas.length || v.areas.includes(area)))
      .map(({ contract, ...v }) => ({ ...v, preferred: true }));
  });

  // ---------- G19: manufacturer products ----------
  app.post('/products', ['manufacturer', 'vendor'], (c) => {
    requireFields(c.body, ['category', 'name']);
    if (!(PRODUCT_CATEGORIES as readonly string[]).includes(c.body.category)) throw bad(`category must be one of ${PRODUCT_CATEGORIES.join(', ')}`);
    const num = (v: any, k: string) => (v === undefined || v === null ? null : Number.isFinite(v) && v >= 0 ? v : (() => { throw bad(`${k} must be a number`); })());
    const s = c.body.specs ?? {};
    const specs = { uFactor: num(s.uFactor, 'uFactor'), shgc: num(s.shgc, 'shgc'), rValue: num(s.rValue, 'rValue'), seer2: num(s.seer2, 'seer2'), uef: num(s.uef, 'uef'), windRatingPsf: num(s.windRatingPsf, 'windRatingPsf') };
    if (ENVELOPE_CATS.includes(c.body.category) && specs.uFactor === null && specs.rValue === null) throw bad('Envelope products need a U-factor or R-value from the rating label');
    const id = newId('prod');
    const data = { category: c.body.category, name: String(c.body.name).slice(0, 120), model: String(c.body.model ?? '').slice(0, 80), specs,
      productApprovalRef: c.body.productApprovalRef ? String(c.body.productApprovalRef).slice(0, 80) : null,
      lifeYears: c.body.lifeYears === undefined ? null : num(c.body.lifeYears, 'lifeYears'), lifeSource: String(c.body.lifeSource ?? '').slice(0, 200) || null,
      maintenance: (c.body.maintenance ?? []).slice(0, 20).map((m: any) => { if (!m.task || !Number.isInteger(m.everyMonths) || m.everyMonths < 1) throw bad('Each maintenance task needs task and everyMonths'); return { task: String(m.task).slice(0, 120), everyMonths: m.everyMonths, service: (SERVICES as readonly string[]).includes(m.service) ? m.service : null }; }),
      specSheetSha256: c.body.specSheetSha256 ?? null };
    if (data.lifeYears !== null && !data.lifeSource) throw bad('Say where the life expectancy comes from (lifeSource)');
    if (data.specSheetSha256) assertTenantHasBlob(c.db, c.auth.tenantId, data.specSheetSha256);
    run(c.db, 'INSERT INTO products (id, tenant_id, category, json, created_at) VALUES (?,?,?,?,?)', id, c.auth.tenantId, data.category, JSON.stringify(data), now());
    return { id, ...data };
  });
  app.get('/products', 'any', (c) => {
    const cat = c.url.searchParams.get('category');
    return all(c.db, `SELECT p.id, p.tenant_id, p.json, t.name AS maker FROM products p JOIN tenants t ON t.id = p.tenant_id ${cat ? 'WHERE p.category = ?' : ''} ORDER BY t.name`, ...(cat ? [cat] : []))
      .map((r) => ({ id: r.id, makerTenantId: r.tenant_id, maker: r.maker, preferred: !!vendorContract(c.db, r.tenant_id), ...JSON.parse(r.json) }));
  });

  // Product callouts on a project (Stage 3): the chosen windows / roof / assemblies drive the energy calc and code.
  app.put('/projects/:id/products', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['category', 'productId']);
    const p = loadProject(c.db, c.auth, c.params[0]);
    const pk = one(c.db, 'SELECT json FROM permit_packages WHERE project_id = ?', p.id);
    if (pk && ['submitted', 'issued'].includes(JSON.parse(pk.json).status)) throw new HttpError(409, 'Products are locked once the permit is submitted — a change needs a revision');
    const prod = need(one(c.db, 'SELECT category, tenant_id FROM products WHERE id = ?', c.body.productId), 'Product');
    if (prod.category !== c.body.category) throw bad('That product is not in this category');
    tx(c.db, () => {
      run(c.db, 'INSERT INTO project_products (project_id, category, product_id, quantity, set_at) VALUES (?,?,?,?,?) ON CONFLICT(project_id, category) DO UPDATE SET product_id = excluded.product_id, quantity = excluded.quantity, set_at = excluded.set_at',
        p.id, c.body.category, c.body.productId, Number.isFinite(c.body.quantity) ? c.body.quantity : null, now());
      // any energy seal no longer matches the products
      run(c.db, "UPDATE seal_requests SET status = 'needs_reseal' WHERE project_id = ? AND discipline = 'energy' AND status = 'sealed'", p.id);
    });
    return projectProducts(c.db, p.id);
  });
  app.get('/projects/:id/products', [...BUILDER_ROLES, 'engineer'], (c) => { loadProject(c.db, c.auth, c.params[0]); return projectProducts(c.db, c.params[0]); });

  // ---------- bookings: request → vendor quote → buyer accepts + pays (split at the click) → done ----------
  app.post('/bookings', [...BUILDER_ROLES, 'homeowner'], (c) => {
    requireFields(c.body, ['vendorTenantId', 'service']);
    if (!(SERVICES as readonly string[]).includes(c.body.service)) throw bad('Unknown service');
    const v = profile(c.db, c.body.vendorTenantId);
    if (!v?.listed || !v.services.includes(c.body.service)) throw bad('That vendor does not offer this service');
    let projectId = null, homeId = null;
    if (c.body.projectId) { if (c.auth.role === 'homeowner') throw forbidden(); projectId = loadProject(c.db, c.auth, c.body.projectId).id; }
    if (c.body.homeId) { const h = homeAccess(c.db, c.auth, c.body.homeId); if (!h.isBuilder && !h.isOwner) throw forbidden(); homeId = h.home.id; }
    if (!projectId && !homeId) throw bad('A booking is for a project or a home');
    const id = newId('bk');
    const data = { note: String(c.body.note ?? '').slice(0, 1000), discipline: c.body.discipline ?? null, planId: c.body.planId ?? null, quoteCents: null, scope: null, payment: null, deliverable: null, history: [{ at: now(), status: 'requested', by: c.auth.accountId }] };
    run(c.db, 'INSERT INTO bookings (id, service, buyer_tenant_id, buyer_account_id, vendor_tenant_id, project_id, home_id, status, json, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      id, c.body.service, c.auth.tenantId, c.auth.accountId, c.body.vendorTenantId, projectId, homeId, 'requested', JSON.stringify(data), now(), now());
    return pub({ id, service: c.body.service, status: 'requested', project_id: projectId, home_id: homeId, vendor_tenant_id: c.body.vendorTenantId, data });
  });
  app.get('/bookings', 'any', (c) => all(c.db, 'SELECT * FROM bookings WHERE vendor_tenant_id = ? OR (buyer_tenant_id = ? AND (? <> \'homeowner\' OR buyer_account_id = ?)) ORDER BY created_at DESC',
    c.auth.tenantId, c.auth.tenantId, c.auth.role, c.auth.accountId).map((b) => pub({ ...b, data: JSON.parse(b.json) })));

  app.post('/bookings/:id/quote', ['vendor', 'manufacturer'], (c) => {
    requireFields(c.body, ['amountCents', 'scope']);
    const b = booking(c, c.params[0]);
    if (!b.isVendor) throw forbidden();
    if (!['requested', 'quoted'].includes(b.status)) throw new HttpError(409, `Booking is ${b.status}`);
    if (!Number.isSafeInteger(c.body.amountCents) || c.body.amountCents <= 0) throw bad('amountCents must be a positive whole number');
    b.data.quoteCents = c.body.amountCents; b.data.scope = String(c.body.scope).slice(0, 2000);
    b.data.history.push({ at: now(), status: 'quoted', by: c.auth.accountId });
    saveBooking(c, b, 'quoted');
    return pub({ ...b, status: 'quoted' });
  });

  app.post('/bookings/:id/accept', [...BUILDER_ROLES, 'homeowner'], async (c) => {
    const b = booking(c, c.params[0]);
    if (!b.isBuyer) throw forbidden();
    if (b.status !== 'quoted') throw new HttpError(409, 'Accept a quoted booking');
    const pay = await chargeWithSplit(c.db, { vendorTenantId: b.vendor_tenant_id, amountCents: b.data.quoteCents, refKind: b.service, refId: b.id, description: `${b.service} — booking ${b.id}`, payerTenantId: b.buyer_tenant_id });
    b.data.payment = pay; b.data.history.push({ at: now(), status: 'paid', by: c.auth.accountId });
    saveBooking(c, b, 'paid');
    const home = b.home_id ?? (b.project_id ? homeForProject(c.db, b.project_id) : null);
    if (home) appendHomeEvent(c.db, home, 'vendor_booked', { bookingId: b.id, service: b.service, vendorTenantId: b.vendor_tenant_id, amountCents: pay.amountCents }, c.auth.accountId, true);
    return pub({ ...b, status: 'paid' });
  });

  app.post('/bookings/:id/complete', ['vendor', 'manufacturer'], (c) => {
    const b = booking(c, c.params[0]);
    if (!b.isVendor) throw forbidden();
    if (b.status !== 'paid') throw new HttpError(409, 'Work is completed on a paid booking');
    if (c.body.deliverableSha256) { assertTenantHasBlob(c.db, c.auth.tenantId, c.body.deliverableSha256); shareBlob(c.db, c.body.deliverableSha256, c.auth.tenantId, b.buyer_tenant_id); }
    b.data.deliverable = { sha256: c.body.deliverableSha256 ?? null, note: String(c.body.note ?? '').slice(0, 1000), portalReference: c.body.portalReference ? String(c.body.portalReference).slice(0, 80) : null };
    b.data.history.push({ at: now(), status: 'completed', by: c.auth.accountId });
    saveBooking(c, b, 'completed');
    const home = b.home_id ?? (b.project_id ? homeForProject(c.db, b.project_id) : null);
    if (home) appendHomeEvent(c.db, home, 'vendor_completed', { bookingId: b.id, service: b.service, deliverableSha256: b.data.deliverable.sha256 }, c.auth.accountId, true);
    return pub({ ...b, status: 'completed' });
  });
  app.post('/bookings/:id/cancel', 'any', (c) => {
    const b = booking(c, c.params[0]);
    if (b.status === 'paid' || b.status === 'completed') throw new HttpError(409, 'A paid booking is refunded through the processor, not cancelled here');
    b.data.history.push({ at: now(), status: 'cancelled', by: c.auth.accountId, reason: String(c.body.reason ?? '').slice(0, 300) });
    saveBooking(c, b, 'cancelled');
    return pub({ ...b, status: 'cancelled' });
  });

  // A paid vendor on a project sees the permit documents (plans) it needs — only those.
  app.get('/bookings/:id/files', ['vendor', 'manufacturer'], (c) => {
    const b = booking(c, c.params[0]);
    if (!b.isVendor || !['paid', 'completed'].includes(b.status) || !b.project_id) throw forbidden();
    const pk = one(c.db, 'SELECT json FROM permit_packages WHERE project_id = ?', b.project_id);
    const docs = pk ? Object.entries(JSON.parse(pk.json).required as Record<string, any>).filter(([, v]) => v.sha256).map(([k, v]) => ({ doc: k, sha256: v.sha256 })) : [];
    return { projectId: b.project_id, docs, products: projectProducts(c.db, b.project_id) };
  });
  app.get('/bookings/:id/files/:sha', ['vendor', 'manufacturer'], (c) => {
    const b = booking(c, c.params[0]);
    if (!b.isVendor || !['paid', 'completed'].includes(b.status) || !b.project_id) throw forbidden();
    const pk = one(c.db, 'SELECT json FROM permit_packages WHERE project_id = ?', b.project_id);
    const ok = pk && Object.values(JSON.parse(pk.json).required as Record<string, any>).some((v) => v.sha256 === c.params[1]);
    if (!ok) throw new HttpError(404, 'Not part of this project’s package');
    return new RawResponse('application/octet-stream', readBlob(c.blobDir, c.params[1]));
  });

  // ---------- G18: engineer seals per discipline ----------
  // Either the builder's own engineer account, or a preferred engineering vendor through a PAID booking.
  app.post('/projects/:id/seal-requests', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['discipline']);
    if (!(DISCIPLINES as readonly string[]).includes(c.body.discipline)) throw bad(`discipline must be one of ${DISCIPLINES.join(', ')}`);
    const p = loadProject(c.db, c.auth, c.params[0]);
    if (p.status !== 'approved') throw new HttpError(409, 'Seals attach to the signed (frozen) design');
    let engineerAccountId = null, bookingId = null;
    if (c.body.engineerAccountId) {
      need(one(c.db, "SELECT 1 FROM accounts WHERE id = ? AND tenant_id = ? AND role = 'engineer'", c.body.engineerAccountId, c.auth.tenantId), 'Engineer account');
      engineerAccountId = c.body.engineerAccountId;
    } else if (c.body.bookingId) {
      const b = need(one(c.db, 'SELECT * FROM bookings WHERE id = ? AND buyer_tenant_id = ? AND project_id = ?', c.body.bookingId, c.auth.tenantId, p.id), 'Booking');
      if (b.service !== `engineer_${c.body.discipline}`) throw bad(`That booking is for ${b.service}`);
      bookingId = b.id;
    } else throw bad('Assign your own engineer (engineerAccountId) or a booked engineering vendor (bookingId)');
    const id = newId('seal');
    run(c.db, 'INSERT INTO seal_requests (id, project_id, tenant_id, discipline, status, json, created_at) VALUES (?,?,?,?,?,?,?)', id, p.id, c.auth.tenantId, c.body.discipline, 'requested',
      JSON.stringify({ engineerAccountId, bookingId, seal: null }), now());
    return { id, discipline: c.body.discipline, status: 'requested', engineerAccountId, bookingId };
  });
  app.get('/projects/:id/seals', [...BUILDER_ROLES, 'engineer'], (c) => { loadProject(c.db, c.auth, c.params[0]); return sealStatus(c.db, c.params[0]); });

  app.post('/seal-requests/:id/seal', ['engineer', 'vendor'], (c) => {
    requireFields(c.body, ['licenseNumber', 'sealedSha256']);
    const r = need(one(c.db, 'SELECT * FROM seal_requests WHERE id = ?', c.params[0]), 'Seal request');
    const d = JSON.parse(r.json);
    if (c.auth.role === 'engineer') { if (d.engineerAccountId !== c.auth.accountId) throw forbidden(); }
    else {
      const b = d.bookingId ? one(c.db, 'SELECT vendor_tenant_id, status FROM bookings WHERE id = ?', d.bookingId) : null;
      if (!b || b.vendor_tenant_id !== c.auth.tenantId) throw forbidden();
      if (b.status !== 'paid' && b.status !== 'completed') throw new HttpError(409, 'Seal after the booking is paid');
    }
    if (!['requested', 'needs_reseal'].includes(r.status)) throw new HttpError(409, `Request is ${r.status}`);
    if (r.discipline === 'energy') {
      const run1 = one(c.db, 'SELECT json FROM energy_runs WHERE project_id = ? ORDER BY id DESC LIMIT 1', r.project_id);
      const e = run1 ? JSON.parse(run1.json) : null;
      if (!e) throw new HttpError(409, 'Run the energy check on the called-out products first');
      if (e.productsHash !== productsHash(c.db, r.project_id)) throw new HttpError(409, 'Products changed since the last energy check — run it again');
    }
    assertTenantHasBlob(c.db, c.auth.tenantId, c.body.sealedSha256);
    shareBlob(c.db, c.body.sealedSha256, c.auth.tenantId, r.tenant_id);
    d.seal = { licenseNumber: String(c.body.licenseNumber).slice(0, 40), sha256: c.body.sealedSha256, by: c.auth.accountId, at: now() };
    run(c.db, 'UPDATE seal_requests SET status = ?, json = ? WHERE id = ?', 'sealed', JSON.stringify(d), r.id);
    const home = homeForProject(c.db, r.project_id);
    if (home) appendHomeEvent(c.db, home, 'engineer_sealed', { discipline: r.discipline, licenseNumber: d.seal.licenseNumber, sha256: d.seal.sha256 }, c.auth.accountId, true);
    return { id: r.id, discipline: r.discipline, status: 'sealed', seal: d.seal };
  });
  app.get('/seal-requests', ['engineer', 'vendor'], (c) => all(c.db, 'SELECT id, project_id, discipline, status, json FROM seal_requests').map((r) => ({ id: r.id, projectId: r.project_id, discipline: r.discipline, status: r.status, ...JSON.parse(r.json) }))
    .filter((r) => c.auth.role === 'engineer' ? r.engineerAccountId === c.auth.accountId : r.bookingId && one(c.db, 'SELECT 1 FROM bookings WHERE id = ? AND vendor_tenant_id = ?', r.bookingId, c.auth.tenantId)));

  // ---------- G21: how the package goes to the city — the customer's choice ----------
  app.put('/projects/:id/permit-route', BUILDER_ROLES, (c) => {
    const p = loadProject(c.db, c.auth, c.params[0]);
    const route = c.body.route;
    if (!['self', 'third_party_filer', 'preferred_vendor'].includes(route)) throw bad('route must be self, third_party_filer or preferred_vendor');
    let bookingId = null;
    if (route !== 'self') {
      const b = need(one(c.db, 'SELECT id, service FROM bookings WHERE id = ? AND buyer_tenant_id = ? AND project_id = ?', c.body.bookingId, c.auth.tenantId, p.id), 'Booking');
      if (b.service !== 'permit_filer') throw bad('Book a permit filer for this route');
      bookingId = b.id;
    }
    run(c.db, 'INSERT INTO permit_routes (project_id, route, booking_id, set_at) VALUES (?,?,?,?) ON CONFLICT(project_id) DO UPDATE SET route = excluded.route, booking_id = excluded.booking_id, set_at = excluded.set_at', p.id, route, bookingId, now());
    return { projectId: p.id, route, bookingId };
  });
}

export function permitRoute(db: any, projectId: string) {
  const r = one(db, 'SELECT route, booking_id FROM permit_routes WHERE project_id = ?', projectId);
  return r ? { route: r.route as string, bookingId: r.booking_id as string | null } : { route: 'self', bookingId: null };
}

export function projectProducts(db: any, projectId: string) {
  return all(db, 'SELECT pp.category, pp.product_id, pp.quantity, p.tenant_id, p.json FROM project_products pp JOIN products p ON p.id = pp.product_id WHERE pp.project_id = ? ORDER BY pp.category', projectId)
    .map((r) => ({ category: r.category, productId: r.product_id, quantity: r.quantity, makerTenantId: r.tenant_id, ...JSON.parse(r.json) }));
}
export function productsHash(db: any, projectId: string) {
  return all(db, 'SELECT category, product_id FROM project_products WHERE project_id = ? ORDER BY category', projectId).map((r) => `${r.category}=${r.product_id}`).join('|');
}
export function shareBlob(db: any, sha: string, fromTenant: string, toTenant: string) {
  const src = need(one(db, 'SELECT bytes, content_type FROM storage_objects WHERE sha256 = ? AND tenant_id = ?', sha, fromTenant), 'File');
  run(db, 'INSERT OR IGNORE INTO storage_objects (sha256, tenant_id, bytes, content_type, created_at) VALUES (?,?,?,?,?)', sha, toTenant, src.bytes, src.content_type, now());
}
