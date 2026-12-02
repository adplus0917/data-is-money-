// 41 — Warranty & Service PRELOAD (Miguel, Dec 1 2026): the back end of the Warranty &
// Service tab, pre-filled the way real maintenance-plan and home-warranty companies run
// theirs, so a home can be played with the minute it is loaded.
//
// What was copied, and from whom (public sources, Dec 1 2026):
//  - Visit cadences + per-visit checklists: maintenance-plan companies run HVAC twice a
//    year (spring AC tune-up, fall heat check), plumbing once a year, filters quarterly,
//    pest quarterly (Pinnacle Home Protection FAQ; Mend Whole Home Wellness; Cadence
//    Signature Care; Housecall Pro's guide to maintenance subscription plans).
//  - A written record after every visit — what was done, what to watch, what is due next
//    (Cadence visit reports) → the platform's maintenance log + this calendar.
//  - The 1-2-10 builder warranty shape: workmanship & materials 1 year, systems 2 years,
//    major structural 10 years (the standard tiered model; Florida law since Jul 1 2025
//    requires at least the 1-year tier) → the preloaded warranty program template. Its
//    terms are a TEMPLATE the builder confirms — the platform still never invents a
//    specific home's coverage; module 17 stays the record of the actual program.
//  - The final warranty walk ~11.5 months after closing, 30 days before year one ends
//    (module 31 already schedules it; preload calls the same schedule).
//  - Service plans that renew on their term and are reminded before they lapse
//    (Housecall Pro: software automates reminders and renewals) → plan renewals appear
//    on the service calendar.
//  - Warranty claim flow: written intake → coverage check → decision → dispatch to the
//    trade → homeowner verifies the finished work → close (the documented builder
//    warranty claim sequence). Module 17 owns intake/route/close; this module adds the
//    middle steps on the same ticket.
// Marketplace rule (Miguel): trades plug in and the platform takes ONE THIRD of what
// they do through it, split at the click — SERVICE_ROYALTY_BPS. The rate still lives in
// each vendor's signed contract (core/payments.ts); 3333 bps is the standard for
// warranty & service work.

import { all, one, run } from '../core/db.ts';
import { App, BUILDER_ROLES, HttpError, bad, forbidden, need, newId, now, requireFields } from '../core/http.ts';
import { appendHomeEvent, assertTenantHasBlob, observe } from '../core/repo.ts';
import { chargeWithSplit } from '../core/payments.ts';
import { homeAccess } from './19-home-record.ts';

export const SERVICE_ROYALTY_BPS = 3333; // one third, Miguel's marketplace rule for service work

const isDate = (s: any) => /^\d{4}-\d{2}-\d{2}$/.test(String(s));
function addMonths(d: string, m: number) { const [y, mo, da] = d.split('-').map(Number); return new Date(Date.UTC(y, mo - 1 + m, da)).toISOString().slice(0, 10); }
function addDays(d: string, n: number) { const t = new Date(Date.parse(d) + n * 86_400_000); return t.toISOString().slice(0, 10); }
function addYears(d: string, y: number) { const [a, b, c] = d.split('-').map(Number); return new Date(Date.UTC(a + y, b - 1, c)).toISOString().slice(0, 10); }

const LIFE_SOURCE = 'NAHB Study of Life Expectancy of Home Components (preloaded template — builder confirms at handover)';

// ---------- the preloaded maintenance templates ----------
// One entry per standard home system: the product that lands on the home record, its
// expected life, and the recurring visits with the checklist the tech works through.
export const SERVICE_TEMPLATES = [
  { key: 'hvac', category: 'hvac', name: 'HVAC system', service: 'maintenance_hvac', lifeYears: 15, tasks: [
    { task: 'Replace air filter', everyMonths: 3, service: 'maintenance_hvac', checklist: ['Fit the filter size recorded for this home', 'Note filter condition (construction dust = change monthly)', 'Check return airflow'] },
    { task: 'Spring AC tune-up', everyMonths: 12, service: 'maintenance_hvac', checklist: ['Clean condenser and evaporator coils', 'Check refrigerant charge', 'Clear condensate drain line', 'Test capacitor and contactor', 'Calibrate thermostat', 'Record supply/return temperature split'] },
    { task: 'Fall heating check', everyMonths: 12, service: 'maintenance_hvac', checklist: ['Inspect heat exchanger / elements', 'Test safety controls and ignition', 'Check duct connections for leaks', 'Test CO detector in the mechanical area'] },
  ] },
  { key: 'plumbing', category: 'plumbing', name: 'Plumbing system', service: 'maintenance_plumbing', lifeYears: 50, tasks: [
    { task: 'Annual plumbing wellness check', everyMonths: 12, service: 'maintenance_plumbing', checklist: ['Inspect faucets, toilets, sinks, showers and drains for leaks', 'Static water pressure test', 'Exercise every shutoff valve', 'Check hose bibs and exterior lines', 'Look for slow drains and running toilets'] },
  ] },
  { key: 'water_heater', category: 'water_heater', name: 'Water heater', service: 'maintenance_plumbing', lifeYears: 10, tasks: [
    { task: 'Flush water heater + inspect anode rod', everyMonths: 12, service: 'maintenance_plumbing', checklist: ['Drain and flush sediment', 'Inspect/replace anode rod', 'Test T&P relief valve', 'Check for corrosion at fittings', 'Record temperature setting'] },
  ] },
  { key: 'electrical', category: 'electrical', name: 'Electrical system', service: 'maintenance_electrical', lifeYears: 50, tasks: [
    { task: 'Panel + protection check', everyMonths: 12, service: 'maintenance_electrical', checklist: ['Test every GFCI and AFCI device', 'Inspect panel for heat, corrosion, double-taps', 'Tighten accessible terminations', 'Test exterior outlets and covers'] },
    { task: 'Smoke + CO detector test', everyMonths: 6, service: 'maintenance_electrical', checklist: ['Test every smoke and CO detector', 'Replace batteries / note expiry dates', 'Confirm a detector outside every sleeping area'] },
  ] },
  { key: 'roofing', category: 'roofing', name: 'Roof', service: 'maintenance_roof', lifeYears: 20, tasks: [
    { task: 'Annual roof inspection', everyMonths: 12, service: 'maintenance_roof', checklist: ['Inspect shingles/tiles and flashing', 'Check penetrations and vent boots', 'Look in the attic for leaks and daylight', 'Photograph every defect found'] },
    { task: 'Gutter + drainage clean', everyMonths: 6, service: 'maintenance_roof', checklist: ['Clear gutters and downspouts', 'Confirm downspouts drain away from the slab', 'Check soffit and fascia for water marks'] },
  ] },
  { key: 'pool', category: 'pool_equipment', name: 'Pool equipment', service: 'maintenance_pool', lifeYears: 10, tasks: [
    { task: 'Pool equipment check', everyMonths: 1, service: 'maintenance_pool', checklist: ['Inspect pump, filter and seals for leaks', 'Record filter pressure; backwash/clean as needed', 'Check timer/controller schedule', 'Inspect heater (if fitted) for corrosion'] },
  ] },
  { key: 'pest', category: 'pest', name: 'Pest control', service: 'maintenance_pest', lifeYears: null, tasks: [
    { task: 'Quarterly pest barrier treatment', everyMonths: 3, service: 'maintenance_pest', checklist: ['Treat exterior perimeter barrier', 'Inspect for termite tubes and conducive conditions', 'Seal new entry points found', 'Check attic/crawl access points'] },
  ] },
  { key: 'water_systems', category: 'water_systems', name: 'Water softener / filtration', service: 'maintenance_plumbing', lifeYears: 15, tasks: [
    { task: 'Replace water filters', everyMonths: 6, service: 'maintenance_plumbing', checklist: ['Replace sediment and carbon filters', 'Check softener salt level and regenerate', 'Test treated water hardness'] },
    { task: 'Annual water system check', everyMonths: 12, service: 'maintenance_plumbing', checklist: ['Inspect softener valve and brine tank', 'Sanitize filtration housings', 'Record water quality test result'] },
  ] },
  { key: 'general', category: 'general', name: 'Whole-home safety + envelope', service: 'maintenance_general', lifeYears: null, tasks: [
    { task: 'Dryer vent cleaning', everyMonths: 12, service: 'maintenance_general', checklist: ['Clean the full vent run', 'Check exterior vent flap', 'Confirm no crushed flex duct'] },
    { task: 'Exterior caulk + envelope walk', everyMonths: 12, service: 'maintenance_general', checklist: ['Inspect caulk at windows, doors and penetrations', 'Check weatherstripping', 'Photograph stucco/paint cracks for the warranty file'] },
  ] },
] as const;

// The preloaded warranty program: the standard 1-2-10 shape. Seeded as a template the
// builder confirms; module 17's endpoint remains where a home's real program is entered.
export const WARRANTY_PROGRAM_TEMPLATE = {
  name: 'Standard 1-2-10 builder warranty (preloaded template)',
  provider: 'Builder — self-administered (confirm provider at handover)',
  coverages: [
    { component: 'Workmanship & materials', years: 1, notes: 'Preloaded template term — builder confirms' },
    { component: 'Systems (HVAC, plumbing, electrical)', years: 2, notes: 'Preloaded template term — builder confirms' },
    { component: 'Major structural', years: 10, notes: 'Preloaded template term — builder confirms' },
  ],
};

// Which plugged-in trade services a warranty ticket category.
const SERVICE_FOR_CATEGORY: Record<string, string> = {
  hvac: 'maintenance_hvac', plumbing: 'maintenance_plumbing', water_heater: 'maintenance_plumbing',
  electrical: 'maintenance_electrical', roofing: 'maintenance_roof', roof: 'maintenance_roof',
  pool: 'maintenance_pool', pool_equipment: 'maintenance_pool', pest: 'maintenance_pest',
  water_systems: 'maintenance_plumbing', windows: 'maintenance_exterior', exterior_doors: 'maintenance_exterior',
};
export const serviceForCategory = (category: string) => SERVICE_FOR_CATEGORY[category] ?? 'maintenance_general';

// Which warranty coverage group a category belongs to.
function coverageGroup(category: string) {
  if (['hvac', 'plumbing', 'electrical', 'water_heater', 'water_systems'].includes(category)) return 'systems';
  if (['structure', 'structural', 'foundation', 'framing'].includes(category)) return 'structural';
  return 'workmanship';
}
function coverageMatches(component: string, group: string) {
  const c = component.toLowerCase();
  if (group === 'systems') return c.includes('system');
  if (group === 'structural') return c.includes('structural');
  return c.includes('workmanship') || c.includes('material');
}

function ticket(c: any) {
  const t = need(one(c.db, 'SELECT id, tenant_id, home_id, json, status FROM warranty_tickets WHERE id = ?', c.params[0]), 'Ticket');
  homeAccess(c.db, c.auth, t.home_id);
  return { ...t, data: JSON.parse(t.json) };
}
const saveTicket = (c: any, t: any, status: string) => run(c.db, 'UPDATE warranty_tickets SET json = ?, status = ?, updated_at = ? WHERE id = ?', JSON.stringify(t.data), status, now(), t.id);

export function serviceCalendar(db: any, homeId: string, from: string, months: number) {
  const to = addMonths(from, months);
  const items: any[] = [];
  // Maintenance visits, projected forward from each product's cadence.
  const done = all(db, 'SELECT home_product_id, task, MAX(done_on) AS last FROM maintenance_log WHERE home_id = ? GROUP BY home_product_id, task', homeId);
  const lastDone = new Map(done.map((r) => [`${r.home_product_id}|${r.task}`, r.last]));
  for (const r of all(db, 'SELECT id, json FROM home_products WHERE home_id = ? ORDER BY created_at', homeId)) {
    const p = JSON.parse(r.json);
    for (const m of p.maintenance ?? []) {
      let next = addMonths(lastDone.get(`${r.id}|${m.task}`) ?? p.installedOn, m.everyMonths);
      let guard = 0;
      while (next < from && guard++ < 240) next = addMonths(next, m.everyMonths);
      let n = 0;
      while (next <= to && n++ < 6) { items.push({ date: next, kind: 'maintenance', title: m.task, product: p.name, service: m.service ?? SERVICE_FOR_CATEGORY[p.category] ?? 'maintenance_general', checklist: m.checklist ?? [] }); next = addMonths(next, m.everyMonths); }
    }
  }
  // Warranty walks (move-in punch + the 11.5-month final walk).
  for (const r of all(db, 'SELECT id, kind, json, status FROM warranty_walks WHERE home_id = ?', homeId)) {
    const d = JSON.parse(r.json);
    if (r.status !== 'closed' && d.dueOn >= from && d.dueOn <= to) items.push({ date: d.dueOn, kind: 'warranty_walk', title: d.name, walkId: r.id, status: r.status });
  }
  // Coverage expiries — the dates a homeowner must not miss.
  for (const r of all(db, 'SELECT id, json FROM warranty_programs WHERE home_id = ?', homeId)) {
    const d = JSON.parse(r.json);
    for (const cov of d.coverages ?? []) if (cov.expiresOn >= from && cov.expiresOn <= to) items.push({ date: cov.expiresOn, kind: 'coverage_expiry', title: `${cov.component} coverage ends`, program: d.name });
  }
  // Service-plan renewals (module 32 subscriptions auto-run to their endsOn).
  for (const r of all(db, 'SELECT id, json FROM plan_subscriptions WHERE home_id = ?', homeId)) {
    const d = JSON.parse(r.json);
    if (d.endsOn >= from && d.endsOn <= to) items.push({ date: d.endsOn, kind: 'plan_renewal', title: `${d.level} care plan renews / ends`, subscriptionId: r.id });
  }
  return items.sort((a, b) => a.date.localeCompare(b.date) || a.kind.localeCompare(b.kind));
}

export function mount(app: App) {
  // The preloaded catalog: templates, the warranty program template, the service royalty.
  app.get('/service-templates', 'any', () => ({
    templates: SERVICE_TEMPLATES,
    warrantyProgram: WARRANTY_PROGRAM_TEMPLATE,
    serviceRoyaltyBps: SERVICE_ROYALTY_BPS,
    note: 'Preloaded the way maintenance-plan and home-warranty companies run their back end: recurring visits with checklists, a 1-2-10 warranty, the final walk at 11.5 months, plans that renew on the calendar. Prices are each company\'s own — none are published here.',
  }));

  // One click loads a home's whole Warranty & Service back end. Idempotent: safe to re-run.
  app.post('/homes/:id/service-program/preload', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['closingDate']);
    const { home, isBuilder } = homeAccess(c.db, c.auth, c.params[0]);
    if (!isBuilder || (!c.auth.isAdmin && home.tenant_id !== c.auth.tenantId)) throw forbidden();
    if (!isDate(c.body.closingDate)) throw bad('closingDate must be YYYY-MM-DD');
    const installedOn = isDate(c.body.installedOn) ? c.body.installedOn : c.body.closingDate;

    // (a) maintenance products + routines from the templates
    const have = new Set(all(c.db, 'SELECT json FROM home_products WHERE home_id = ?', home.id).map((r) => { const d = JSON.parse(r.json); return `${d.category}|${d.name}`; }));
    const productsAdded: string[] = [];
    for (const t of SERVICE_TEMPLATES) {
      if (have.has(`${t.category}|${t.name}`)) continue;
      const x = { category: t.category, name: t.name, model: '', productId: null, makerTenantId: null, installedOn,
        lifeYears: t.lifeYears, lifeSource: t.lifeYears != null ? LIFE_SOURCE : null,
        maintenance: t.tasks.map((m) => ({ task: m.task, everyMonths: m.everyMonths, service: m.service, checklist: [...m.checklist] })), preloaded: true };
      const id = newId('hp');
      run(c.db, 'INSERT INTO home_products (id, home_id, json, created_at) VALUES (?,?,?,?)', id, home.id, JSON.stringify(x), now());
      appendHomeEvent(c.db, home.id, 'product_recorded', { homeProductId: id, category: x.category, name: x.name, installedOn, lifeYears: x.lifeYears, preloaded: true }, c.auth.accountId, true);
      productsAdded.push(t.key);
    }

    // (b) the standard warranty program, starting at closing
    let program: any = null;
    if (!one(c.db, 'SELECT 1 FROM warranty_programs WHERE home_id = ?', home.id)) {
      const coverages = WARRANTY_PROGRAM_TEMPLATE.coverages.map((x) => ({ ...x, expiresOn: addYears(c.body.closingDate, x.years) }));
      const id = newId('wp');
      const data = { name: WARRANTY_PROGRAM_TEMPLATE.name, provider: WARRANTY_PROGRAM_TEMPLATE.provider, policyNumber: null, startsOn: c.body.closingDate, coverages, claimsContact: null, documentSha256: null, preloaded: true };
      run(c.db, 'INSERT INTO warranty_programs (id, tenant_id, home_id, json, created_at) VALUES (?,?,?,?,?)', id, home.tenant_id, home.id, JSON.stringify(data), now());
      appendHomeEvent(c.db, home.id, 'warranty_program_added', { programId: id, name: data.name, provider: data.provider, coverages: coverages.map((x) => `${x.component}: ${x.years} yr`), preloaded: true }, c.auth.accountId, true);
      program = { id, ...data };
    }

    // (c) the walks: move-in punch at closing + final warranty walk at 11.5 months
    let walks: any[] = all(c.db, 'SELECT id, kind, json, status FROM warranty_walks WHERE home_id = ?', home.id).map((r) => ({ id: r.id, kind: r.kind, status: r.status, ...JSON.parse(r.json) }));
    if (!walks.length) {
      const yearEnd = addMonths(c.body.closingDate, 12);
      const defs = [
        { kind: 'move_in_punch', dueOn: c.body.closingDate, name: 'Move-in walk-through + punch list' },
        { kind: 'final_warranty', dueOn: addDays(yearEnd, -30), name: 'Final warranty walk (11.5 months)' },
      ];
      for (const w of defs) run(c.db, 'INSERT INTO warranty_walks (id, home_id, tenant_id, kind, json, status) VALUES (?,?,?,?,?,?)', newId('ww'), home.id, home.tenant_id, w.kind, JSON.stringify({ ...w, items: [], yearOneEndsOn: yearEnd }), 'scheduled');
      appendHomeEvent(c.db, home.id, 'warranty_walks_scheduled', { closingDate: c.body.closingDate, finalWalkOn: defs[1].dueOn, yearOneEndsOn: yearEnd, preloaded: true }, c.auth.accountId, true);
      walks = all(c.db, 'SELECT id, kind, json, status FROM warranty_walks WHERE home_id = ?', home.id).map((r) => ({ id: r.id, kind: r.kind, status: r.status, ...JSON.parse(r.json) }));
    }

    observe(c.db, c.auth.tenantId, 'service_program_preload', null, { productsAdded: productsAdded.length });
    return { homeId: home.id, productsAdded, program, walks, calendar: serviceCalendar(c.db, home.id, c.body.closingDate, 12) };
  });

  // The service calendar: maintenance visits, walks, coverage expiries, plan renewals.
  app.get('/homes/:id/service-calendar', 'any', (c) => {
    const { home } = homeAccess(c.db, c.auth, c.params[0]);
    const from = isDate(c.url.searchParams.get('from')) ? c.url.searchParams.get('from')! : now().slice(0, 10);
    const months = Math.min(36, Math.max(1, Number(c.url.searchParams.get('months') ?? 12) || 12));
    return { homeId: home.id, from, months, items: serviceCalendar(c.db, home.id, from, months) };
  });

  // ---------- the claim flow: coverage check → decision → dispatch → verify ----------
  app.post('/warranty-tickets/:id/coverage-check', 'any', (c) => {
    const t = ticket(c);
    if (t.status === 'closed') throw new HttpError(409, 'Ticket is closed');
    const asOf = isDate(c.body?.asOf) ? c.body.asOf : now().slice(0, 10);
    const group = coverageGroup(t.data.category);
    let hit: any = null;
    for (const r of all(c.db, 'SELECT id, json FROM warranty_programs WHERE home_id = ? ORDER BY created_at', t.home_id)) {
      const d = JSON.parse(r.json);
      for (const cov of d.coverages ?? []) {
        if (d.startsOn <= asOf && asOf < cov.expiresOn && (coverageMatches(cov.component, group) || cov.component.toLowerCase().includes(t.data.category.toLowerCase()))) { hit = { programId: r.id, program: d.name, component: cov.component, expiresOn: cov.expiresOn }; break; }
      }
      if (hit) break;
    }
    t.data.coverage = hit
      ? { covered: true, ...hit, group, checkedAt: now(), checkedBy: c.auth.accountId }
      : { covered: false, programId: null, program: null, component: null, expiresOn: null, group, checkedAt: now(), checkedBy: c.auth.accountId, reason: `No active ${group} coverage on this home as of ${asOf}` };
    saveTicket(c, t, t.status);
    appendHomeEvent(c.db, t.home_id, 'warranty_coverage_checked', { ticketId: t.id, covered: t.data.coverage.covered, component: t.data.coverage.component }, c.auth.accountId, true);
    return { id: t.id, coverage: t.data.coverage };
  });

  app.post('/warranty-tickets/:id/decision', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['decision']);
    const t = ticket(c);
    if (!c.auth.isAdmin && t.tenant_id !== c.auth.tenantId) throw forbidden();
    if (!['open', 'routed'].includes(t.status)) throw new HttpError(409, `Ticket is ${t.status}`);
    if (!t.data.coverage) throw new HttpError(409, 'Run the coverage check first');
    if (!['approved', 'denied'].includes(c.body.decision)) throw bad('decision must be approved or denied');
    t.data.decision = { decision: c.body.decision, note: String(c.body.note ?? '').slice(0, 1000), by: c.auth.accountId, at: now() };
    saveTicket(c, t, c.body.decision);
    appendHomeEvent(c.db, t.home_id, 'warranty_decision', { ticketId: t.id, decision: c.body.decision }, c.auth.accountId, true);
    return { id: t.id, status: c.body.decision, decision: t.data.decision };
  });

  // Dispatch to a plugged-in trade. If a price is agreed (amountCents), the charge splits
  // at the click under the trade's signed contract — the platform's third is taken in the
  // same transaction (SERVICE_ROYALTY_BPS is the standard rate for service contracts).
  app.post('/warranty-tickets/:id/dispatch', BUILDER_ROLES, async (c) => {
    requireFields(c.body, ['vendorTenantId']);
    const t = ticket(c);
    if (!c.auth.isAdmin && t.tenant_id !== c.auth.tenantId) throw forbidden();
    if (t.status !== 'approved') throw new HttpError(409, 'Approve the claim before dispatching it');
    const prof = one(c.db, 'SELECT json FROM vendor_profiles WHERE tenant_id = ?', c.body.vendorTenantId);
    if (!prof) throw new HttpError(404, 'Vendor not found');
    const service = serviceForCategory(t.data.category);
    if (!(JSON.parse(prof.json).services ?? []).includes(service)) throw bad(`That company does not offer ${service}`);
    let payment: any = null;
    if (c.body.amountCents != null) {
      payment = await chargeWithSplit(c.db, { vendorTenantId: c.body.vendorTenantId, amountCents: c.body.amountCents, refKind: 'warranty_service', refId: t.id, description: `Warranty service — ${t.data.category}`, payerTenantId: t.tenant_id });
    }
    t.data.dispatch = { vendorTenantId: c.body.vendorTenantId, service, at: now(), by: c.auth.accountId, payment };
    saveTicket(c, t, 'dispatched');
    appendHomeEvent(c.db, t.home_id, 'warranty_dispatched', { ticketId: t.id, vendorTenantId: c.body.vendorTenantId, service, amountCents: c.body.amountCents ?? null }, c.auth.accountId, true);
    return { id: t.id, status: 'dispatched', dispatch: t.data.dispatch };
  });

  // The homeowner (or builder) verifies the finished work; only then can the ticket close.
  app.post('/warranty-tickets/:id/verify-completion', 'any', (c) => {
    const t = ticket(c);
    if (t.status !== 'dispatched') throw new HttpError(409, 'Ticket is not out with a trade');
    if (c.body.photoSha256) assertTenantHasBlob(c.db, c.auth.tenantId, c.body.photoSha256);
    t.data.verification = { verifiedBy: c.auth.accountId, at: now(), note: String(c.body.note ?? '').slice(0, 1000), photoSha256: c.body.photoSha256 ?? null };
    saveTicket(c, t, 'completed');
    appendHomeEvent(c.db, t.home_id, 'warranty_completed', { ticketId: t.id }, c.auth.accountId, true);
    return { id: t.id, status: 'completed', verification: t.data.verification };
  });
}
