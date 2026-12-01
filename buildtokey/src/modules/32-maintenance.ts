// 32 — Stage 10: the maintenance marketplace (G25).
// The Home Record becomes a living maintenance record. Every product in the house carries
// its life expectancy (with its source) and its maintenance routine; the homeowner sees
// what is due and what is wearing out, and is offered preferred service companies.
// Service companies sell their own Gold / Platinum / Diamond plans (their prices); when the
// homeowner pays, the payment splits at the click (core/payments.ts). The platform does no
// service work: it keeps the schedule and the record.

import { all, one, run } from '../core/db.ts';
import { App, BUILDER_ROLES, HttpError, bad, forbidden, need, newId, now, requireFields } from '../core/http.ts';
import { appendHomeEvent } from '../core/repo.ts';
import { chargeWithSplit } from '../core/payments.ts';
import { homeAccess } from './19-home-record.ts';
import { SERVICES, projectProducts } from './29-vendors.ts';

export const PLAN_LEVELS = ['gold', 'platinum', 'diamond'] as const;
// Which kind of company services a product category.
const SERVICE_FOR: Record<string, string> = { hvac: 'maintenance_hvac', water_heater: 'maintenance_plumbing', roofing: 'maintenance_roof', windows: 'maintenance_exterior', exterior_doors: 'maintenance_exterior', pool_equipment: 'maintenance_pool', wall_assembly: 'maintenance_exterior', appliance: 'maintenance_general' };

function addMonths(d: string, m: number) { const [y, mo, da] = d.split('-').map(Number); return new Date(Date.UTC(y, mo - 1 + m, da)).toISOString().slice(0, 10); }
const isDate = (s: any) => /^\d{4}-\d{2}-\d{2}$/.test(String(s));

function addProduct(db: any, homeId: string, x: any, by: string) {
  const id = newId('hp');
  run(db, 'INSERT INTO home_products (id, home_id, json, created_at) VALUES (?,?,?,?)', id, homeId, JSON.stringify(x), now());
  appendHomeEvent(db, homeId, 'product_recorded', { homeProductId: id, category: x.category, name: x.name, installedOn: x.installedOn, lifeYears: x.lifeYears }, by, true);
  return { id, ...x };
}

export function maintenanceView(db: any, homeId: string, asOf: string, area: string | null) {
  const done = all(db, 'SELECT home_product_id, task, MAX(done_on) AS last FROM maintenance_log WHERE home_id = ? GROUP BY home_product_id, task', homeId);
  const lastDone = new Map(done.map((r) => [`${r.home_product_id}|${r.task}`, r.last]));
  const vendors = all(db, 'SELECT v.tenant_id, v.json, t.name FROM vendor_profiles v JOIN tenants t ON t.id = v.tenant_id').map((r) => ({ tenantId: r.tenant_id, name: r.name, ...JSON.parse(r.json) }))
    .filter((v) => v.listed && v.contract && (!area || !v.areas.length || v.areas.includes(area)));
  const offersFor = (service: string | null) => service ? vendors.filter((v) => v.services.includes(service)).slice(0, 5).map((v) => ({ vendorTenantId: v.tenantId, name: v.name })) : [];
  const products = all(db, 'SELECT id, json FROM home_products WHERE home_id = ? ORDER BY created_at', homeId).map((r) => ({ id: r.id, ...JSON.parse(r.json) }));
  const due: any[] = [], wearing: any[] = [];
  const items = products.map((p) => {
    const tasks = (p.maintenance ?? []).map((m: any) => {
      const last = lastDone.get(`${p.id}|${m.task}`) ?? null;
      const next = addMonths(last ?? p.installedOn, m.everyMonths);
      const t = { task: m.task, everyMonths: m.everyMonths, lastDone: last, nextDue: next, overdue: next < asOf, service: m.service ?? SERVICE_FOR[p.category] ?? null };
      if (next <= addMonths(asOf, 1)) due.push({ homeProductId: p.id, product: p.name, ...t, offers: offersFor(t.service) });
      return t;
    });
    let life = null;
    if (p.lifeYears != null) {
      const endOn = addMonths(p.installedOn, Math.round(p.lifeYears * 12));
      const yearsLeft = Math.round(((Date.parse(endOn) - Date.parse(asOf)) / (365.25 * 86_400_000)) * 10) / 10;
      life = { lifeYears: p.lifeYears, lifeSource: p.lifeSource, endOfLifeOn: endOn, yearsLeft };
      if (yearsLeft <= 5) wearing.push({ homeProductId: p.id, product: p.name, category: p.category, yearsLeft, endOfLifeOn: endOn, offers: offersFor(SERVICE_FOR[p.category] ?? null) });
    }
    return { ...p, tasks, life };
  });
  return { asOf, products: items, dueSoon: due.sort((a, b) => a.nextDue.localeCompare(b.nextDue)), wearingOut: wearing.sort((a, b) => a.yearsLeft - b.yearsLeft) };
}

export function mount(app: App) {
  // At handover the products called out on the project become the home's product list.
  app.post('/homes/:id/products/import-from-project', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['installedOn']);
    const { home, isBuilder } = homeAccess(c.db, c.auth, c.params[0]);
    if (!isBuilder) throw forbidden();
    if (!isDate(c.body.installedOn)) throw bad('installedOn must be YYYY-MM-DD');
    const have = new Set(all(c.db, 'SELECT json_extract(json, \'$.productId\') AS pid FROM home_products WHERE home_id = ?', home.id).map((r) => r.pid));
    const added = projectProducts(c.db, home.project_id).filter((x) => !have.has(x.productId)).map((x) => addProduct(c.db, home.id, {
      category: x.category, name: x.name, model: x.model, productId: x.productId, makerTenantId: x.makerTenantId, installedOn: c.body.installedOn,
      lifeYears: x.lifeYears, lifeSource: x.lifeSource, maintenance: x.maintenance }, c.auth.accountId));
    return { added: added.length, products: added };
  });

  // Builder or owner records anything else in the house (life expectancy needs its source).
  app.post('/homes/:id/products', 'any', (c) => {
    requireFields(c.body, ['category', 'name', 'installedOn']);
    const { home, isBuilder, isOwner } = homeAccess(c.db, c.auth, c.params[0]);
    if (!isBuilder && !isOwner) throw forbidden();
    if (!isDate(c.body.installedOn)) throw bad('installedOn must be YYYY-MM-DD');
    if (c.body.lifeYears != null && !(Number.isFinite(c.body.lifeYears) && c.body.lifeYears > 0)) throw bad('lifeYears must be a positive number');
    if (c.body.lifeYears != null && !c.body.lifeSource) throw bad('Say where the life expectancy comes from (lifeSource) — it is never assumed');
    const maintenance = (c.body.maintenance ?? []).slice(0, 20).map((m: any) => {
      if (!m.task || !Number.isInteger(m.everyMonths) || m.everyMonths < 1) throw bad('Each maintenance task needs task and everyMonths');
      return { task: String(m.task).slice(0, 120), everyMonths: m.everyMonths, service: (SERVICES as readonly string[]).includes(m.service) ? m.service : null };
    });
    return addProduct(c.db, home.id, { category: String(c.body.category).slice(0, 40), name: String(c.body.name).slice(0, 120), model: String(c.body.model ?? '').slice(0, 80), productId: null,
      installedOn: c.body.installedOn, lifeYears: c.body.lifeYears ?? null, lifeSource: c.body.lifeSource ?? null, maintenance, recordedBy: isOwner && !isBuilder ? 'owner' : 'builder' }, c.auth.accountId);
  });

  app.get('/homes/:id/maintenance', 'any', (c) => {
    const { home } = homeAccess(c.db, c.auth, c.params[0]);
    const area = one(c.db, "SELECT json_extract(json, '$.intake.area') AS a FROM projects WHERE id = ?", home.project_id)?.a ?? null;
    return maintenanceView(c.db, home.id, (c.url.searchParams.get('asOf') ?? now()).slice(0, 10), area);
  });

  app.post('/homes/:id/maintenance/done', 'any', (c) => {
    requireFields(c.body, ['homeProductId', 'task', 'doneOn']);
    const { home, isBuilder, isOwner } = homeAccess(c.db, c.auth, c.params[0]);
    if (!isBuilder && !isOwner) throw forbidden();
    need(one(c.db, 'SELECT 1 FROM home_products WHERE id = ? AND home_id = ?', c.body.homeProductId, home.id), 'Product');
    if (!isDate(c.body.doneOn)) throw bad('doneOn must be YYYY-MM-DD');
    const booking = c.body.bookingId ? one(c.db, "SELECT vendor_tenant_id FROM bookings WHERE id = ? AND home_id = ? AND status IN ('paid','completed')", c.body.bookingId, home.id) : null;
    run(c.db, 'INSERT INTO maintenance_log (home_id, home_product_id, task, done_on, json, at) VALUES (?,?,?,?,?,?)', home.id, c.body.homeProductId, String(c.body.task).slice(0, 120), c.body.doneOn,
      JSON.stringify({ by: c.auth.accountId, bookingId: booking ? c.body.bookingId : null, vendorTenantId: booking?.vendor_tenant_id ?? null, note: String(c.body.note ?? '').slice(0, 500) }), now());
    // done by a booked preferred company = verified; logged by the owner alone = unverified
    appendHomeEvent(c.db, home.id, 'maintenance_done', { homeProductId: c.body.homeProductId, task: c.body.task, doneOn: c.body.doneOn, bookingId: booking ? c.body.bookingId : null }, c.auth.accountId, !!booking || isBuilder);
    return { recorded: true, verified: !!booking || isBuilder };
  });

  // ---------- service plans (the company's own levels and prices) ----------
  app.post('/service-plans', ['vendor'], (c) => {
    requireFields(c.body, ['level', 'services', 'priceCents', 'termMonths', 'includes']);
    if (!(PLAN_LEVELS as readonly string[]).includes(c.body.level)) throw bad('level must be gold, platinum or diamond');
    const prof = one(c.db, 'SELECT json FROM vendor_profiles WHERE tenant_id = ?', c.auth.tenantId);
    const offered = prof ? JSON.parse(prof.json).services : [];
    if (!Array.isArray(c.body.services) || !c.body.services.length || c.body.services.some((s: string) => !offered.includes(s))) throw bad('List only services on your profile');
    if (!Number.isSafeInteger(c.body.priceCents) || c.body.priceCents <= 0) throw bad('priceCents must be a positive whole number');
    if (!Number.isInteger(c.body.termMonths) || c.body.termMonths < 1 || c.body.termMonths > 60) throw bad('termMonths must be 1–60');
    const id = newId('plan');
    const d = { level: c.body.level, name: String(c.body.name ?? '').slice(0, 80) || null, services: c.body.services, priceCents: c.body.priceCents, termMonths: c.body.termMonths,
      includes: (c.body.includes as any[]).slice(0, 30).map((x) => String(x).slice(0, 200)), visitsPerYear: Number.isInteger(c.body.visitsPerYear) ? c.body.visitsPerYear : null, active: true };
    run(c.db, 'INSERT INTO service_plans (id, vendor_tenant_id, json, created_at) VALUES (?,?,?,?)', id, c.auth.tenantId, JSON.stringify(d), now());
    return { id, ...d };
  });
  app.get('/homes/:id/service-plans', 'any', (c) => {
    const { home } = homeAccess(c.db, c.auth, c.params[0]);
    const area = one(c.db, "SELECT json_extract(json, '$.intake.area') AS a FROM projects WHERE id = ?", home.project_id)?.a ?? null;
    return all(c.db, 'SELECT p.id, p.vendor_tenant_id, p.json, t.name, v.json AS prof FROM service_plans p JOIN tenants t ON t.id = p.vendor_tenant_id JOIN vendor_profiles v ON v.tenant_id = p.vendor_tenant_id')
      .map((r) => ({ id: r.id, vendorTenantId: r.vendor_tenant_id, vendor: r.name, prof: JSON.parse(r.prof), ...JSON.parse(r.json) }))
      .filter((p) => p.active && p.prof.listed && p.prof.contract && (!area || !p.prof.areas.length || p.prof.areas.includes(area)))
      .map(({ prof, ...p }) => p)
      .sort((a, b) => PLAN_LEVELS.indexOf(a.level) - PLAN_LEVELS.indexOf(b.level) || a.priceCents - b.priceCents);
  });
  // The homeowner picks the company and pays — the split happens in the same click.
  app.post('/homes/:id/service-plans/:planId/subscribe', 'any', async (c) => {
    const { home, isOwner } = homeAccess(c.db, c.auth, c.params[0]);
    if (!isOwner) throw new HttpError(403, 'The homeowner chooses and pays for a care plan');
    const r = need(one(c.db, 'SELECT vendor_tenant_id, json FROM service_plans WHERE id = ?', c.params[1]), 'Plan');
    const plan = JSON.parse(r.json);
    if (!plan.active) throw new HttpError(409, 'Plan is no longer offered');
    const id = newId('sub');
    const pay = await chargeWithSplit(c.db, { vendorTenantId: r.vendor_tenant_id, amountCents: plan.priceCents, refKind: 'service_plan', refId: id, description: `${plan.level} plan`, payerTenantId: c.auth.tenantId });
    const start = now().slice(0, 10), end = addMonths(start, plan.termMonths);
    run(c.db, 'INSERT INTO plan_subscriptions (id, home_id, plan_id, vendor_tenant_id, json, created_at) VALUES (?,?,?,?,?,?)', id, home.id, c.params[1], r.vendor_tenant_id,
      JSON.stringify({ level: plan.level, startsOn: start, endsOn: end, priceCents: plan.priceCents, payment: pay }), now());
    appendHomeEvent(c.db, home.id, 'care_plan_started', { subscriptionId: id, level: plan.level, vendorTenantId: r.vendor_tenant_id, endsOn: end }, c.auth.accountId, true);
    return { subscriptionId: id, level: plan.level, startsOn: start, endsOn: end, payment: pay };
  });
  app.get('/homes/:id/care-plans', 'any', (c) => {
    const { home } = homeAccess(c.db, c.auth, c.params[0]);
    return all(c.db, 'SELECT s.id, s.json, t.name FROM plan_subscriptions s JOIN tenants t ON t.id = s.vendor_tenant_id WHERE s.home_id = ?', home.id).map((r) => ({ id: r.id, vendor: r.name, ...JSON.parse(r.json) }));
  });
}
