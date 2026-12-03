// 44 — Warranty & Service Desk (Miguel, Dec 2 2026: "just build it ourselves
// from the benchmark" — the 17-company warranty / CRM / scheduling benchmark,
// ~/workspace/your_files/buildtokey-warranty-benchmark-2026-12-02/benchmark.md).
// Three working agents on top of modules 17/18/19/41, all writing to the
// HOME RECORD, which is where the claim lives:
//
//   INTAKE — the claim starts with the homeowner's photos and an issue card;
//   the product is identified from the Home Record (preloaded products +
//   maker registrations), never re-typed. Guided troubleshooting runs first;
//   a problem it fixes closes as a service note, not a dispatch.
//   COVERAGE — the entitlement check fires AT CLAIM CREATION, before any
//   dispatch (Miguel's ruling), and again on demand. It explains itself:
//   approve / deny / needs-a-look, with the suspect (duplicate) check, the
//   manufacturer-warranty overlap, and a peer-cost band that is BUILDER-SIDE
//   ONLY unless the builder's configuration opens it. A "deny" is a care
//   path — the paid-service option is always offered, never a dead end. The
//   builder still decides (module 41's decision endpoint); Coverage only
//   recommends, and its at-creation check is what satisfies that endpoint's
//   coverage gate.
//   SERVICE DESK — the visit chain is law: booked → day-before reminder →
//   "on my way" → working → evidence + owner verification → review. A
//   cancellation BACKFILLS the freed slot to the next waiting claim and
//   rebooks the displaced homeowner FIRST (Miguel's ruling). Chain breaks
//   surface as stall flags on the standing 15 / 30 / 45-day rule.
//
// The Brain gets a fleet layer as DATA STRUCTURES AND PROPOSALS ONLY:
// anonymized failure observations out, failure clusters back as proposals a
// person rules on. The Brain never dispatches, denies or books.
//
// Open decisions Miguel has NOT made are CONFIGURATION, defaulting to
// builder-decides-everything (see WARRANTY_CONFIG_DEFAULTS): insurance-backed
// vs self-administered tier, an auto-approval dollar threshold (default:
// none — every claim waits for the builder), the emergency class and its
// promised response time, the coverage priority when builder and maker
// warranties overlap, how deep manufacturer-claim filing goes, whether
// homeowners see peer costs on paid work, and whether extended-coverage
// offers ride along on a denial (default: out; the paid-service care path
// itself is always there, priced by the trade, split by the standing
// one-third mechanics already in module 41 — no prices are invented here).
//
// Ticket shape note: a ticket's STATUS lives in the warranty_tickets.status
// column (module 17/41 convention); the JSON carries the claim's data.

import { all, one, run } from '../core/db.ts';
import { App, BUILDER_ROLES, HttpError, forbidden, isBuilder, need, newId, now, requireFields } from '../core/http.ts';
import { appendHomeEvent, assertTenantHasBlob, observe, putBlob } from '../core/repo.ts';
import { sendEmail, sendSms } from '../core/notify.ts';
import { homeAccess } from './19-home-record.ts';
import { SERVICE_ROYALTY_BPS, SERVICE_TEMPLATES, serviceCalendar, serviceForCategory } from './41-warranty-service.ts';
import { K } from './20-brain.ts';

// ---------------- Configuration (the undecided, kept as switches) ----------------

export interface WarrantyConfig {
  coverageTier: 'self_administered' | 'insurance_backed';
  autoApproveBelowCents: number | null; // null = the builder decides every claim
  emergency: { enabled: boolean; responseHours: number | null; categories: string[] };
  coveragePriority: 'builder_first' | 'manufacturer_first';
  manufacturerFiling: 'handoff' | 'file_for_homeowner';
  peerCostVisibleToHomeowner: boolean;
  extendedCoverageOffers: boolean;
}

export const WARRANTY_CONFIG_DEFAULTS: WarrantyConfig = {
  coverageTier: 'self_administered',
  autoApproveBelowCents: null,
  emergency: { enabled: false, responseHours: null, categories: [] },
  coveragePriority: 'builder_first',
  manufacturerFiling: 'handoff',
  peerCostVisibleToHomeowner: false,
  extendedCoverageOffers: false,
};

export function warrantyConfig(db: any, tenantId: string): WarrantyConfig {
  const row = one(db, 'SELECT json FROM platform_settings WHERE key = ?', `warranty_config:${tenantId}`);
  if (!row) return structuredClone(WARRANTY_CONFIG_DEFAULTS);
  const saved = JSON.parse(row.json);
  return { ...structuredClone(WARRANTY_CONFIG_DEFAULTS), ...saved, emergency: { ...WARRANTY_CONFIG_DEFAULTS.emergency, ...(saved.emergency ?? {}) } };
}

function saveWarrantyConfig(db: any, tenantId: string, cfg: WarrantyConfig) {
  run(db, 'INSERT INTO platform_settings (key, json, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at',
    `warranty_config:${tenantId}`, JSON.stringify(cfg), now());
}

// ---------------- Coverage packages (the homeowner's pick) ----------------
// TWO families (Miguel, Dec 2 2026, ~11:33 PM): (a) the builder's 1-2-10
// warranty that comes with the home — module 41's program, presented as
// the included package; (b) PAID standard home-warranty plans the
// homeowner can choose to buy — systems, appliances, electronics/TV and
// everything — annual plans in the market's proven shape (American Home
// Shield's systems / systems+appliances / top tier; Choice Home Warranty's
// Basic / Total). The paid plans sit in a PARTNER SLOT: Miguel's direction
// is to partner with a larger warranty company that carries both the
// 2-10 and the standard warranties (2-10 Home Buyers Warranty is the
// named candidate — it administers the builder 1-2-10 as a third-party,
// insurance-backed program, builder insured / homeowner beneficiary,
// coverage from closing, in the same three tiers used below). No partner
// is signed and nobody has been contacted; the partner name renders as a
// placeholder until Miguel signs one. STRUCTURE ONLY — no price lives
// here: BuildToKey publishes no warranty price until Miguel sets one
// (his standing rule). A pick records the homeowner's choice on the Home
// Record; it sells nothing and moves no money — the platform never holds
// funds, and any purchase completes with the partner once one is signed.
export interface WarrantyPackage { key: string; name: string; family: 'included' | 'partner'; term: string; covers: string[]; priceCents: null; priceNote: string }

export const WARRANTY_PARTNER: { name: string | null; note: string } = {
  name: null,
  note: 'Partner administrator to be announced — Miguel is choosing the partner. The named candidate (2-10 Home Buyers Warranty) carries both the builder 1-2-10 and standard home-warranty plans.',
};

export const WARRANTY_PACKAGES: WarrantyPackage[] = [
  { key: 'builder_1210', name: 'Builder 1-2-10', family: 'included', term: '1 · 2 · 10 years', priceCents: null, priceNote: 'Included with the home — no separate price.', covers: [
    'Workmanship — 1 year: fit, finish and materials (roof covering, cabinets, countertops, door panels, exterior siding, floors, ceramic tile, drywall, interior trim, carpet, paint, fireplace)',
    'Distribution systems — 2 years: supply piping, waste piping, ductwork and electrical wiring',
    'Structural — 10 years: the load-bearing elements (roof framing, load-bearing walls and partitions, beams, columns, footings and foundation systems, floor framing, girders, lintels, masonry arches)',
    'Administered on the home’s own record: claims with the Coverage answer at filing, the visit chain, the final walk at 11.5 months and the Year-1 Closeout',
  ] },
  { key: 'plan_systems', name: 'Systems', family: 'partner', term: 'annual', priceCents: null, priceNote: 'Price to be set — not published.', covers: [
    'The home’s major systems: heating and air conditioning, electrical system, plumbing system and water heater',
    'Ductwork and plumbing stoppages',
    'Claims run on this same desk — filed on the record, answered by Coverage, dispatched to a plugged-in trade',
  ] },
  { key: 'plan_appliances', name: 'Appliances', family: 'partner', term: 'annual', priceCents: null, priceNote: 'Price to be set — not published.', covers: [
    'Kitchen: refrigerator, oven, range and cooktop, dishwasher, built-in microwave, garbage disposal',
    'Laundry: clothes washer and clothes dryer',
    'Garage door opener, ceiling and exhaust fans',
  ] },
  { key: 'plan_everything', name: 'Everything', family: 'partner', term: 'annual', priceCents: null, priceNote: 'Price to be set — not published.', covers: [
    'Everything in Systems and Appliances',
    'Electronics cover: televisions and home electronics',
    'Roof-leak repairs, plus the add-on shelf (pool and spa, well pump, septic) as the partner offers them',
  ] },
];

const addOneYear = (d: string) => { const [y, m, dd] = d.split('-').map(Number); return new Date(Date.UTC(y + 1, m - 1, dd)).toISOString().slice(0, 10); };

export function packagePick(db: any, homeId: string) {
  const row = one(db, 'SELECT json FROM platform_settings WHERE key = ?', `warranty_package_pick:${homeId}`);
  return row ? JSON.parse(row.json) : null;
}

// The picker's MOST POPULAR marker (Miguel, Dec 2 2026): placed by the
// page's AI agent. At launch it sits on the middle paid plan; the moment
// real picks exist it follows them — the marker is computed from recorded
// picks only, never from invented numbers.
export function packageStats(db: any) {
  const counts: Record<string, number> = {};
  let total = 0;
  for (const r of all(db, "SELECT json FROM platform_settings WHERE key LIKE 'warranty_package_pick:%'")) {
    try { const p = JSON.parse(r.json); if (p?.packageKey) { counts[p.packageKey] = (counts[p.packageKey] ?? 0) + 1; total++; } } catch { /* a malformed row never breaks the marker */ }
  }
  let popularKey = 'plan_appliances';
  let best = 0;
  for (const p of WARRANTY_PACKAGES) if (p.family === 'partner' && (counts[p.key] ?? 0) > best) { best = counts[p.key]; popularKey = p.key; }
  return { totalPicks: total, counts, popularKey, basis: total ? 'real picks recorded on Home Records' : 'launch default — the middle paid plan, until real picks exist' };
}

// ---------------- Guided troubleshooting (Intake's first move) ----------------

export const TROUBLESHOOT: Record<string, string[]> = {
  hvac: ['Check the thermostat is set to Cool and below the room temperature', 'Check the air filter — a clogged filter stops cooling', 'Check the breakers for the air handler and the outdoor unit'],
  plumbing: ['Shut the nearest valve and check whether the leak stops', 'Look under the fixture for the source — trap, supply line or drain', 'Check around the water heater base for pooling'],
  water_heater: ['Check the breaker or gas control is on', 'Note any error code on the display', 'Check for water at the base of the tank'],
  electrical: ['Check the breaker panel for a tripped breaker', 'Test the outlet with a lamp you know works', 'If it is a GFCI outlet, press Reset once'],
  roofing: ['Note where the stain or drip shows inside', 'If it is safe, look in the attic for the entry point', 'Photograph the ceiling mark with a coin for scale'],
  pool: ['Check the pump basket and skimmer for debris', 'Note the filter pressure gauge reading', 'Check the water level sits mid-skimmer'],
  pest: ['Photograph the insects or droppings if it is safe', 'Note where the activity is strongest', 'Check nearby for moisture or wood damage'],
  water_systems: ['Check the bypass valve position', 'Note any alarm or error code', 'If it is a softener, check the salt level'],
  general: ['Photograph the problem from two angles', 'Note when it started and whether it is getting worse', 'Check anything connected to it — power, water, valves — is in its normal state'],
};

// ---------------- Coverage math (mirrors module 41's check of record) ----------------
// Same programs table, same grouping and matching rules as module 41's
// coverage-check endpoint, in the same stored shape — so the at-creation
// check and the on-demand check can never disagree.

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

export function coverageFor(db: any, homeId: string, category: string, asOf: string) {
  const group = coverageGroup(category);
  for (const r of all(db, 'SELECT id, json FROM warranty_programs WHERE home_id = ? ORDER BY created_at', homeId)) {
    const d = JSON.parse(r.json);
    for (const cov of d.coverages ?? []) {
      if (d.startsOn <= asOf && asOf < cov.expiresOn && (coverageMatches(cov.component, group) || cov.component.toLowerCase().includes(category.toLowerCase()))) {
        return { covered: true, programId: r.id, program: d.name, component: cov.component, expiresOn: cov.expiresOn, group };
      }
    }
  }
  return { covered: false, programId: null, program: null, component: null, expiresOn: null, group, reason: `No active ${group} coverage on this home as of ${asOf}` };
}

// ---------------- Ticket helpers ----------------

const OPEN_STATUSES = ['open', 'routed', 'approved', 'dispatched'];

function loadTicket(db: any, id: string) {
  const row = need(one(db, 'SELECT id, tenant_id, home_id, json, status, updated_at FROM warranty_tickets WHERE id = ?', id), 'Warranty ticket');
  return { row, data: JSON.parse(row.json) as any };
}

function saveTicket(db: any, row: any, data: any, status: string = row.status) {
  run(db, 'UPDATE warranty_tickets SET json = ?, status = ?, updated_at = ? WHERE id = ?', JSON.stringify(data), status, now(), row.id);
  row.status = status;
}

// The product, identified from the Home Record: the preloaded product the
// homeowner picked, matched to its maker registration (manufacturer + serial)
// when one is on file. Nothing is re-typed by the homeowner.
export function identifyProduct(db: any, homeId: string, data: any) {
  if (!data.productId) return data.product ?? null;
  const p = one(db, 'SELECT id, json FROM home_products WHERE id = ? AND home_id = ?', data.productId, homeId);
  if (!p) return data.product ?? null;
  const pj = JSON.parse(p.json);
  const reg = all(db, 'SELECT id, json FROM warranty_regs WHERE home_id = ?', homeId)
    .map((r) => ({ id: r.id, ...JSON.parse(r.json) })).find((r) => r.equipment === pj.name);
  return { productId: p.id, name: pj.name, manufacturer: reg?.manufacturerName ?? null, serial: reg?.serial ?? null, registrationId: reg?.id ?? null };
}

function manufacturerFor(db: any, homeId: string, data: any) {
  const regs = all(db, 'SELECT id, json FROM warranty_regs WHERE home_id = ?', homeId).map((r) => ({ id: r.id, ...JSON.parse(r.json) }));
  if (!regs.length) return null;
  const bySerial = data.product?.serial ? regs.find((r) => r.serial === data.product.serial) : undefined;
  const byName = data.product?.name ? regs.find((r) => r.equipment === data.product.name) : undefined;
  const byCategory = regs.find((r) => String(r.equipment ?? '').toLowerCase().includes(String(data.category ?? '').replace(/_/g, ' ')));
  const reg = bySerial ?? byName ?? byCategory;
  if (!reg) return null;
  return { registrationId: reg.id, manufacturer: reg.manufacturerName, equipment: reg.equipment, serial: reg.serial, registered: !!reg.sent, sentMethod: reg.sent?.method ?? null };
}

// Peer-cost band: what dispatched repairs in this category have actually cost
// on the platform (the dispatch amounts module 41 recorded). Fewer than 3
// samples is not a band. Amounts only — no home, no builder, no names.
function peerBand(db: any, category: string) {
  const rows = all(db, `SELECT CAST(json_extract(json,'$.dispatch.payment.amountCents') AS INTEGER) AS amt FROM warranty_tickets
    WHERE json_extract(json,'$.category') = ? AND json_extract(json,'$.dispatch.payment.amountCents') IS NOT NULL`, category)
    .map((r) => Number(r.amt)).filter((n) => n > 0).sort((a, b) => a - b);
  if (rows.length < 3) return null;
  return { samples: rows.length, lowCents: rows[0], medianCents: rows[Math.floor(rows.length / 2)], highCents: rows[rows.length - 1], basis: 'Amounts from dispatched claims in this category across the platform. A band, never a quote.' };
}

// ---------------- Coverage: the explained recommendation ----------------

export function evaluateCoverage(db: any, home: any, data: any, asOf: string) {
  const cfg = warrantyConfig(db, home.tenant_id);
  const coverage = coverageFor(db, home.id, data.category, asOf);
  const manufacturer = manufacturerFor(db, home.id, data);
  // Suspect check: another claim for the same system still open on this home.
  const suspectRow = all(db, 'SELECT id, json, status FROM warranty_tickets WHERE home_id = ? AND id != ? ORDER BY updated_at DESC', home.id, data.id ?? '')
    .map((r) => ({ id: r.id, status: r.status, data: JSON.parse(r.json) }))
    .find((t) => t.data.category === data.category && OPEN_STATUSES.includes(t.status));
  const suspect = suspectRow ? { ticketId: suspectRow.id, status: suspectRow.status, note: 'Another claim for this same system is still open on this home — a person confirms this is a new problem, not the same one twice.' } : null;
  const band = peerBand(db, data.category);

  let verdict: 'approve' | 'deny' | 'needs_look';
  let coverageVerdict: 'covered' | 'not_covered' | 'needs_look';
  const lines: string[] = [];
  if (coverage.covered) {
    coverageVerdict = 'covered';
    lines.push(`Covered: ${coverage.component} under the home's ${coverage.program} runs to ${coverage.expiresOn}, and ${asOf} is inside it.`);
  } else {
    coverageVerdict = 'not_covered';
    lines.push(`Not covered by the builder's program: ${coverage.reason}`);
  }
  if (manufacturer) {
    lines.push(`A manufacturer registration is on the home's record: ${manufacturer.manufacturer} (${manufacturer.equipment}, serial ${manufacturer.serial})${manufacturer.registered ? ', registration sent' : ''}.`);
    if (!coverage.covered) lines.push(cfg.coveragePriority === 'manufacturer_first'
      ? 'Configuration puts the manufacturer warranty first — this claim routes to the maker before the builder pays anything.'
      : 'The builder program is checked first by configuration; the maker warranty stands behind it as the second door.');
  }
  if (suspect) lines.push(suspect.note);

  if (suspect) { verdict = 'needs_look'; coverageVerdict = 'needs_look'; }
  else if (coverage.covered) verdict = 'approve';
  else if (manufacturer) verdict = 'needs_look';
  else verdict = 'deny';

  const carePath = verdict === 'deny' ? {
    paidService: { offered: true, how: 'The homeowner can book the same trade for a paid service visit through the marketplace — the trade sets its own price; the platform’s standing one-third split is taken at the click, exactly as on covered work.', royaltyBps: SERVICE_ROYALTY_BPS },
    manufacturerDoor: manufacturer ? { manufacturer: manufacturer.manufacturer, route: cfg.manufacturerFiling === 'file_for_homeowner' ? 'The builder files the manufacturer claim for the homeowner.' : 'The homeowner is handed the maker’s door with the registration from their Home Record.' } : null,
    extendedCoverageOffer: cfg.extendedCoverageOffers ? { offered: true, mechanic: 'An extended-coverage offer may ride along on this denial, priced by the offering company under the standing one-third split mechanics. No price is stated by the platform.' } : null,
  } : null;

  return {
    verdict, coverageVerdict, explanation: lines.join(' '), coverage,
    manufacturer, suspect, peerBand: band, carePath,
    tier: cfg.coverageTier, generatedAt: now(), generatedBy: 'coverage_agent',
    note: 'A recommendation. The builder decides — module 41’s decision endpoint is the decision of record.',
  };
}

// The Coverage check that fires AT CLAIM CREATION (Miguel's ruling: before
// any dispatch), plus the anonymized Brain observation. Runs inside module
// 17's create and module 44's photo-intake create alike. Also lands the
// module-41-shaped coverage record, so the builder's decision gate is
// satisfied by this check.
export function enrichClaimAtIntake(db: any, home: any, ticketRow: any, actorAccountId: string) {
  const data = JSON.parse(ticketRow.json);
  data.product = identifyProduct(db, home.id, data);
  const rec = evaluateCoverage(db, home, { ...data, id: ticketRow.id }, now().slice(0, 10));
  data.coverage = { ...rec.coverage, checkedAt: now(), checkedBy: actorAccountId };
  data.intakeCoverage = { verdict: rec.coverageVerdict, recommendation: rec.verdict, explanation: rec.explanation, checkedAt: now(), checkedBy: 'coverage_agent' };
  data.recommendation = rec;
  const cfg = warrantyConfig(db, home.tenant_id);
  if (cfg.emergency.enabled && cfg.emergency.categories.includes(data.category)) {
    data.emergency = { flagged: true, responseHours: cfg.emergency.responseHours, note: cfg.emergency.responseHours ? `Emergency class: the builder's configuration promises a response inside ${cfg.emergency.responseHours} hours.` : 'Emergency class by the builder’s configuration (no response time promised).' };
  }
  run(db, 'UPDATE warranty_tickets SET json = ? WHERE id = ?', JSON.stringify(data), ticketRow.id);
  appendHomeEvent(db, home.id, 'coverage_check', { ticketId: ticketRow.id, verdict: rec.coverageVerdict, recommendation: rec.verdict, explanation: rec.explanation }, actorAccountId, false);
  try { observe(db, home.tenant_id, 'warranty_failure', null, { category: String(data.category), product: String(data.category) }); } catch { /* the Brain never blocks a claim */ }
  return data;
}

// What each side may see: the peer-cost band is builder-side only unless the
// builder's configuration opens it to homeowners. Builder-side is a ROLE
// test, not a tenant test — a homeowner account lives in the builder's
// tenant on this platform and must not see builder-side figures.
export function ticketView(db: any, auth: any, home: any, row: any, data: any) {
  const cfg = warrantyConfig(db, home.tenant_id);
  const builderSide = isBuilder(auth);
  const view: any = { id: row.id, homeId: row.home_id, ...data, status: row.status };
  if (!builderSide && !cfg.peerCostVisibleToHomeowner && view.recommendation) {
    view.recommendation = { ...view.recommendation, peerBand: null, peerBandNote: 'Peer costs are shown to the builder only.' };
  }
  return view;
}

// Module 17's ticket read, extended: the same record plus its visit chain,
// with the peer-band rule applied.
export function ticketDetail(db: any, auth: any, home: any, t: any) {
  const visits = all(db, 'SELECT id, json, created_at FROM warranty_visits WHERE ticket_id = ? ORDER BY created_at', t.id)
    .map((v) => ({ id: v.id, homeId: t.home_id, ticketId: t.id, createdAt: v.created_at, ...JSON.parse(v.json) }));
  return { ...ticketView(db, auth, home, { id: t.id, home_id: t.home_id, status: t.status }, t.data), visits };
}

// ---------------- Visits (the Service Desk chain) ----------------

const ACTIVE_VISIT = ['booked', 'in_progress', 'awaiting_verification', 'verified'];

function loadVisit(db: any, id: string) {
  const row = need(one(db, 'SELECT id, tenant_id, home_id, ticket_id, json, status, created_at, updated_at FROM warranty_visits WHERE id = ?', id), 'Warranty visit');
  return { row, data: JSON.parse(row.json) as any };
}

function saveVisit(db: any, row: any, data: any) {
  run(db, 'UPDATE warranty_visits SET json = ?, status = ?, updated_at = ? WHERE id = ?', JSON.stringify(data), data.status, now(), row.id);
  row.status = data.status;
}

function createVisit(db: any, home: any, ticketId: string, vendorTenantId: string, windowStart: string, windowEnd: string, extra: Record<string, unknown> = {}) {
  const id = newId('wv');
  const data = { status: 'booked', vendorTenantId, windowStart, windowEnd, steps: {} as Record<string, unknown>, ...extra };
  run(db, 'INSERT INTO warranty_visits (id, tenant_id, home_id, ticket_id, json, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)',
    id, home.tenant_id, home.id, ticketId, JSON.stringify(data), 'booked', now(), now());
  return { id, ticketId, homeId: home.id, ...data };
}

function visitView(row: any, data: any) { return { id: row.id, homeId: row.home_id, ticketId: row.ticket_id, createdAt: row.created_at, ...data }; }

// Who may move a visit: the builder of the home's tenant, the visit's own
// vendor tenant, or the home's owner (for the steps that are theirs). The
// vendor is checked FIRST — homeAccess rightly refuses unrelated accounts,
// and a dispatched trade is related to the home only through its visit.
function visitAccess(c: any, visitRow: any) {
  const isVendor = c.auth.tenantId === JSON.parse(visitRow.json).vendorTenantId;
  if (isVendor && !c.auth.isAdmin) {
    const home = need(one(c.db, 'SELECT id, tenant_id, parcel_id, project_id, owner_account_id, created_at FROM home_records WHERE id = ?', visitRow.home_id), 'Home Record');
    return { home, isOwner: false, isBuilder: false, isVendor: true };
  }
  const { home, isOwner, isBuilder } = homeAccess(c.db, c.auth, visitRow.home_id);
  return { home, isOwner, isBuilder, isVendor: false };
}

// The waiting queue: claims the builder has approved AND dispatched that hold
// no active visit — displaced homeowners (rebookFirst) stand at the head.
export function waitingQueue(db: any, tenantId: string) {
  const rows = all(db, 'SELECT id, home_id, json, status, updated_at FROM warranty_tickets WHERE tenant_id = ? AND status = ?', tenantId, 'dispatched');
  const out: any[] = [];
  for (const r of rows) {
    const active = one(db, 'SELECT 1 FROM warranty_visits WHERE ticket_id = ? AND status IN (?,?,?,?)', r.id, ...ACTIVE_VISIT);
    if (active) continue;
    const data = JSON.parse(r.json);
    out.push({ ticketId: r.id, homeId: r.home_id, category: data.category, description: data.description, vendorTenantId: data.dispatch?.vendorTenantId ?? null, rebookFirst: !!data.rebookFirst, since: data.rebookFirst?.since ?? data.createdAt ?? r.updated_at });
  }
  return out.sort((a, b) => Number(b.rebookFirst) - Number(a.rebookFirst) || String(a.since).localeCompare(String(b.since)));
}

const daysBetween = (a: string, b: string) => Math.floor((Date.parse(b) - Date.parse(a)) / 86_400_000);
const stallLevel = (days: number) => days >= 45 ? 'abandoned_risk' : days >= 30 ? 'problem' : days >= 15 ? 'flag' : null;

export function mount(app: App) {
  // ---------- Configuration ----------
  app.get('/warranty/config', BUILDER_ROLES, (c) => ({ config: warrantyConfig(c.db, c.auth.tenantId), defaults: WARRANTY_CONFIG_DEFAULTS }));
  app.put('/warranty/config', BUILDER_ROLES, (c) => {
    const cur = warrantyConfig(c.db, c.auth.tenantId);
    const b = c.body ?? {};
    const cfg: WarrantyConfig = {
      coverageTier: b.coverageTier === 'insurance_backed' ? 'insurance_backed' : b.coverageTier === 'self_administered' ? 'self_administered' : cur.coverageTier,
      autoApproveBelowCents: b.autoApproveBelowCents === null ? null : Number.isFinite(b.autoApproveBelowCents) ? Math.max(0, Math.round(b.autoApproveBelowCents)) : cur.autoApproveBelowCents,
      emergency: {
        enabled: typeof b.emergency?.enabled === 'boolean' ? b.emergency.enabled : cur.emergency.enabled,
        responseHours: b.emergency?.responseHours === null ? null : Number.isFinite(b.emergency?.responseHours) ? b.emergency.responseHours : cur.emergency.responseHours,
        categories: Array.isArray(b.emergency?.categories) ? b.emergency.categories.map(String).filter((x: string) => SERVICE_TEMPLATES.some((t) => t.key === x)) : cur.emergency.categories,
      },
      coveragePriority: b.coveragePriority === 'manufacturer_first' ? 'manufacturer_first' : b.coveragePriority === 'builder_first' ? 'builder_first' : cur.coveragePriority,
      manufacturerFiling: b.manufacturerFiling === 'file_for_homeowner' ? 'file_for_homeowner' : b.manufacturerFiling === 'handoff' ? 'handoff' : cur.manufacturerFiling,
      peerCostVisibleToHomeowner: typeof b.peerCostVisibleToHomeowner === 'boolean' ? b.peerCostVisibleToHomeowner : cur.peerCostVisibleToHomeowner,
      extendedCoverageOffers: typeof b.extendedCoverageOffers === 'boolean' ? b.extendedCoverageOffers : cur.extendedCoverageOffers,
    };
    saveWarrantyConfig(c.db, c.auth.tenantId, cfg);
    return { config: cfg, note: 'Configuration only — defaults keep every decision with the builder.' };
  });

  // ---------- Intake: the photo-started claim ----------
  // The homeowner's door into the same claim flow: photos (already uploaded
  // to their own storage via /files), the issue card, the product picked from
  // the Home Record. Coverage runs before this call returns.
  app.post('/homes/:id/warranty-claims', 'any', (c) => {
    requireFields(c.body, ['category', 'description']);
    const { home, isOwner } = homeAccess(c.db, c.auth, c.params[0]);
    if (!isOwner) throw forbidden();
    const tpl = SERVICE_TEMPLATES.find((t) => t.key === c.body.category);
    if (!tpl) throw new HttpError(400, `Unknown category — one of: ${SERVICE_TEMPLATES.map((t) => t.key).join(', ')}`);
    const photos = Array.isArray(c.body.photos) ? c.body.photos.slice(0, 12).map((p: any) => {
      const sha = String(p?.sha256 ?? p ?? '');
      assertTenantHasBlob(c.db, c.auth.tenantId, sha);
      return { sha256: sha, name: p?.name ? String(p.name).slice(0, 120) : null };
    }) : [];
    const id = newId('wt');
    const data: any = { category: tpl.key, description: String(c.body.description).slice(0, 4000), photoSha256: photos[0]?.sha256 ?? null,
      openedBy: c.auth.accountId, routedTo: 'builder', manufacturerTenantId: null, resolution: null, createdAt: now(),
      productId: c.body.productId ? String(c.body.productId) : null, photos,
      symptom: c.body.symptom ? String(c.body.symptom).slice(0, 200) : null,
      urgency: c.body.urgency === 'urgent' ? 'urgent' : 'routine',
      troubleshooting: { steps: TROUBLESHOOT[tpl.key] ?? TROUBLESHOOT.general, attempts: [] as any[] } };
    run(c.db, 'INSERT INTO warranty_tickets (id, tenant_id, home_id, json, status, updated_at) VALUES (?,?,?,?,?,?)', id, home.tenant_id, home.id, JSON.stringify(data), 'open', now());
    appendHomeEvent(c.db, home.id, 'warranty_opened', { ticketId: id, category: data.category, photos: photos.length, via: 'photo_intake' }, c.auth.accountId, true);
    const row = one(c.db, 'SELECT id, tenant_id, home_id, json, status, updated_at FROM warranty_tickets WHERE id = ?', id);
    const enriched = enrichClaimAtIntake(c.db, home, row, c.auth.accountId);
    return { id, homeId: home.id, status: 'open', ...enriched };
  });

  // Guided troubleshooting outcome. Resolved → the claim closes as a service
  // note on the Home Record; not resolved → the claim continues with the
  // attempts on its card.
  app.post('/warranty-tickets/:id/troubleshoot', 'any', (c) => {
    requireFields(c.body, ['outcome']);
    const { row, data } = loadTicket(c.db, c.params[0]);
    const { home, isOwner, isBuilder } = homeAccess(c.db, c.auth, row.home_id);
    if (!isOwner && !isBuilder) throw forbidden();
    if (!['open', 'routed'].includes(row.status)) throw new HttpError(409, `Troubleshooting runs at intake — this claim is already ${row.status}`);
    const outcome = c.body.outcome === 'resolved' ? 'resolved' : 'not_resolved';
    (data.troubleshooting ??= { steps: TROUBLESHOOT[data.category] ?? TROUBLESHOOT.general, attempts: [] }).attempts.push({ outcome, note: c.body.note ? String(c.body.note).slice(0, 500) : null, at: now(), by: c.auth.accountId });
    if (outcome === 'resolved') {
      data.resolution = `Resolved by guided troubleshooting${c.body.note ? ` — ${String(c.body.note).slice(0, 300)}` : ''}`;
      saveTicket(c.db, row, data, 'closed');
      appendHomeEvent(c.db, home.id, 'troubleshooting_resolved', { ticketId: row.id, category: data.category, note: data.resolution }, c.auth.accountId, true);
    } else {
      saveTicket(c.db, row, data);
      appendHomeEvent(c.db, home.id, 'troubleshooting_attempted', { ticketId: row.id, category: data.category }, c.auth.accountId, true);
    }
    return ticketView(c.db, c.auth, home, row, data);
  });

  // Coverage, on demand: the explained recommendation (the builder decides
  // in module 41; this never decides).
  app.post('/warranty-tickets/:id/coverage-recommendation', 'any', (c) => {
    const { row, data } = loadTicket(c.db, c.params[0]);
    const { home } = homeAccess(c.db, c.auth, row.home_id);
    const rec = evaluateCoverage(c.db, home, { ...data, id: row.id }, c.body?.asOf ?? now().slice(0, 10));
    data.recommendation = rec;
    data.coverage = { ...rec.coverage, checkedAt: now(), checkedBy: c.auth.accountId };
    saveTicket(c.db, row, data);
    appendHomeEvent(c.db, home.id, 'adjudication_recommendation', { ticketId: row.id, verdict: rec.verdict, coverageVerdict: rec.coverageVerdict, explanation: rec.explanation }, c.auth.accountId, false);
    return { ticketId: row.id, recommendation: ticketView(c.db, c.auth, home, row, data).recommendation };
  });

  // The desk aggregate for one home — what the /app Warranty & Service tab
  // renders: claims with their Coverage verdicts, the visit chains, the
  // waiting queue (builder side), and the Year-1 closeout state.
  app.get('/homes/:id/warranty-desk', 'any', (c) => {
    const { home, isBuilder } = homeAccess(c.db, c.auth, c.params[0]);
    const claims = all(c.db, 'SELECT id, json, status, updated_at FROM warranty_tickets WHERE home_id = ? ORDER BY updated_at DESC', home.id)
      .map((r) => ticketView(c.db, c.auth, home, r, JSON.parse(r.json)));
    const visits = all(c.db, 'SELECT id, json, created_at FROM warranty_visits WHERE home_id = ? ORDER BY created_at', home.id).map((v) => visitView(v, JSON.parse(v.json)));
    const fin = one(c.db, "SELECT json, status FROM warranty_walks WHERE home_id = ? AND kind = 'final_warranty'", home.id);
    const prog = one(c.db, 'SELECT json FROM warranty_programs WHERE home_id = ? ORDER BY created_at DESC LIMIT 1', home.id);
    const progData = prog ? JSON.parse(prog.json) : null;
    return {
      homeId: home.id,
      agents: ['Intake', 'Coverage', 'Service Desk'],
      claims, visits,
      // The homeowner's own coverage card (WarrantyHub's portal coverage
      // lookup): the program on record, what it covers, and when each
      // coverage ends. Visible to everyone who can see the home.
      program: progData ? { name: progData.name, provider: progData.provider, startsOn: progData.startsOn, coverages: (progData.coverages ?? []).map((x: any) => ({ component: x.component, expiresOn: x.expiresOn })) } : null,
      // The package picker: both families, the partner slot, and the pick.
      packages: WARRANTY_PACKAGES,
      partner: WARRANTY_PARTNER,
      packagePick: packagePick(c.db, home.id),
      packageStats: packageStats(c.db),
      // Renewals worklist (builder side): coverage expiries and plan
      // renewals coming due on this home, off the service calendar.
      renewals: isBuilder ? serviceCalendar(c.db, home.id, now().slice(0, 10), 12).filter((i: any) => i.kind === 'coverage_expiry' || i.kind === 'plan_renewal') : undefined,
      waitingQueue: isBuilder ? waitingQueue(c.db, home.tenant_id) : undefined,
      finalWalk: fin ? { status: fin.status, ...JSON.parse(fin.json) } : null,
      config: isBuilder ? warrantyConfig(c.db, home.tenant_id) : undefined,
    };
  });

  // The homeowner picks their annual coverage package. The pick is
  // recorded on the Home Record; it sells nothing and moves no money.
  app.post('/homes/:id/warranty-package', 'any', (c) => {
    requireFields(c.body, ['packageKey']);
    const { home, isOwner } = homeAccess(c.db, c.auth, c.params[0]);
    if (!isOwner) throw new HttpError(403, 'The homeowner picks the package on their own home');
    const pkg = WARRANTY_PACKAGES.find((p) => p.key === c.body.packageKey);
    if (!pkg) throw new HttpError(400, `Unknown package — one of: ${WARRANTY_PACKAGES.map((p) => p.key).join(', ')}`);
    if (pkg.family === 'included') throw new HttpError(400, 'The Builder 1-2-10 comes with the home — it is already on the record; there is nothing to pick.');
    const startsOn = now().slice(0, 10);
    const pick = { packageKey: pkg.key, packageName: pkg.name, term: pkg.term, startsOn, termEndsOn: addOneYear(startsOn), pickedBy: c.auth.accountId, pickedAt: now(), priceCents: null, priceNote: pkg.priceNote };
    run(c.db, 'INSERT INTO platform_settings (key, json, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at',
      `warranty_package_pick:${home.id}`, JSON.stringify(pick), now());
    appendHomeEvent(c.db, home.id, 'warranty_package_picked', { packageKey: pkg.key, packageName: pkg.name, term: pkg.term, termEndsOn: pick.termEndsOn }, c.auth.accountId, true);
    return { pick, package: pkg };
  });

  // ---------- SLA board: every open claim on its clock ----------
  // ServicePower's SLA monitoring and Zuper's appointment queue, on our
  // standing rule: the same stage references the stall scan uses, plus the
  // first-decision response time the desk actually produced, measured
  // from the records. Nothing here promises a response time — the
  // emergency promise, when a builder configures one, lives in the
  // warranty configuration.
  app.get('/warranty/sla', BUILDER_ROLES, (c) => {
    const asOf = c.url.searchParams.get('asOf') ?? now().slice(0, 10);
    const rows: any[] = [];
    const decisionHours: number[] = [];
    const tickets = all(c.db, 'SELECT id, home_id, json, status, updated_at FROM warranty_tickets WHERE tenant_id = ?', c.auth.tenantId);
    for (const r of tickets) {
      const data = JSON.parse(r.json);
      if (data.decision?.at && data.createdAt) {
        const h = (Date.parse(data.decision.at) - Date.parse(data.createdAt)) / 3_600_000;
        if (Number.isFinite(h) && h >= 0) decisionHours.push(h);
      }
      if (!OPEN_STATUSES.includes(r.status)) continue;
      let ref: string | null = null, what = '';
      if (r.status === 'open' && !data.decision) { ref = String(data.createdAt ?? r.updated_at).slice(0, 10); what = 'claim waiting for a decision'; }
      else if (r.status === 'approved') { ref = String(data.decision?.at ?? r.updated_at).slice(0, 10); what = 'approved claim never dispatched'; }
      else if (r.status === 'dispatched' && !one(c.db, 'SELECT 1 AS x FROM warranty_visits WHERE ticket_id = ?', r.id)) { ref = String(data.dispatch?.at ?? r.updated_at).slice(0, 10); what = 'dispatched claim with no visit booked'; }
      else if (r.status === 'dispatched') { ref = String(data.dispatch?.at ?? r.updated_at).slice(0, 10); what = 'visit booked — on the chain'; }
      else if (r.status === 'routed') { ref = String(data.createdAt ?? r.updated_at).slice(0, 10); what = 'claim routed, waiting for a decision'; }
      if (!ref) continue;
      const days = daysBetween(ref, asOf);
      rows.push({ ticketId: r.id, homeId: r.home_id, category: data.category, status: r.status, what, stageDays: days, ageDays: data.createdAt ? daysBetween(String(data.createdAt).slice(0, 10), asOf) : days, level: stallLevel(days) ?? 'on_track' });
    }
    rows.sort((a, b) => b.stageDays - a.stageDays);
    decisionHours.sort((a, b) => a - b);
    const median = decisionHours.length ? Math.round(decisionHours[Math.floor(decisionHours.length / 2)] * 10) / 10 : null;
    return { asOf, rows, summary: { open: rows.length, flagged: rows.filter((x) => x.level !== 'on_track').length, decided: decisionHours.length, medianFirstDecisionHours: median },
      rule: 'Stage clocks on the standing stall rule — 15 days flag · 30 problem · 45 abandoned-risk. First-decision time is measured from the records, never promised here.' };
  });

  // ---------- The Warranty Agent: learns, predicts, guides ----------
  // The page's own AI agent (Miguel, Dec 2 2026). Its front door is
  // Dyrect-style — troubleshoot, answer coverage questions, start a
  // claim — and those doors already exist on this desk (guided
  // troubleshooting, the Coverage answer, claim intake). What this
  // endpoint adds is the agent's READ of the home, read off the records:
  // repeat-issue patterns on this home, renewal timing inside 90 days,
  // and maintenance coming due off the service calendar. The learning
  // loop is the record itself: every claim, visit and pick is a Home
  // Record event, and the Brain clusters repeat issues across the
  // builder's homes as proposals only (/brain/warranty-clusters). The
  // agent guides and predicts; it never decides — Coverage explains and
  // the builder decides, exactly as everywhere else on this desk. No
  // invented probabilities: a pattern is stated as the count behind it.
  app.get('/homes/:id/warranty-agent', 'any', (c) => {
    const { home } = homeAccess(c.db, c.auth, c.params[0]);
    const asOf = c.url.searchParams.get('asOf') ?? now().slice(0, 10);
    const claims = all(c.db, 'SELECT json, status FROM warranty_tickets WHERE home_id = ?', home.id).map((r) => ({ status: r.status, ...JSON.parse(r.json) }));
    const byCat = new Map<string, number>();
    for (const cl of claims) byCat.set(cl.category, (byCat.get(cl.category) ?? 0) + 1);
    const watch = [...byCat.entries()].filter(([, n]) => n >= 2).map(([category, n]) => ({ kind: 'repeat_issue', category, claims: n, note: `${n} claims on this home for the same system — the pattern the Brain also clusters for the builder.` }));
    const renewalsSoon: any[] = [];
    const prog = one(c.db, 'SELECT json FROM warranty_programs WHERE home_id = ? ORDER BY created_at DESC LIMIT 1', home.id);
    if (prog) {
      const d = JSON.parse(prog.json);
      for (const cov of d.coverages ?? []) {
        const days = daysBetween(asOf, cov.expiresOn);
        if (days >= 0 && days <= 90) renewalsSoon.push({ kind: 'renewal_timing', component: cov.component, expiresOn: cov.expiresOn, daysLeft: days, note: 'Coverage ends inside 90 days — the renewal timing the agent watches.' });
      }
    }
    const maintenanceDue = serviceCalendar(c.db, home.id, asOf, 3).filter((i: any) => i.kind === 'maintenance').slice(0, 5)
      .map((i: any) => ({ kind: 'maintenance_due', date: i.date, title: i.title, product: i.product }));
    return { homeId: home.id, asOf,
      agent: { name: 'Warranty Agent', doors: ['troubleshoot', 'coverage_questions', 'start_a_claim'], decides: 'never — the agent guides and predicts from the record; Coverage explains and the builder decides.' },
      watch, renewalsSoon, maintenanceDue,
      learning: 'Every claim, visit and pick on this home is a Home Record event; the Brain clusters repeat issues across the builder’s homes as proposals only. Predictions here are read off those records — no invented probabilities.' };
  });

  // Skill-matched trades for one claim (Salesforce's skill-based
  // scheduling, Zuper's best-fit dispatch): the trades whose signed
  // profiles offer the service this claim's category needs — the same
  // list module 41's dispatch accepts, so the desk never offers a trade
  // dispatch would refuse.
  app.get('/warranty-tickets/:id/trades', 'any', (c) => {
    const { row, data } = loadTicket(c.db, c.params[0]);
    const { isBuilder } = homeAccess(c.db, c.auth, row.home_id);
    if (!isBuilder) throw forbidden();
    const service = serviceForCategory(data.category);
    const trades = all(c.db, 'SELECT v.tenant_id, v.json, t.name FROM vendor_profiles v JOIN tenants t ON t.id = v.tenant_id')
      .map((r) => ({ tenantId: r.tenant_id, name: r.name, ...JSON.parse(r.json) }))
      .filter((v: any) => v.listed && v.contract && (v.services ?? []).includes(service))
      .map((v: any) => ({ tenantId: v.tenantId, name: v.name, services: v.services, preferred: true }));
    return { ticketId: row.id, service, trades };
  });

  // ---------- Service Desk: the visit chain ----------
  app.post('/warranty-tickets/:id/visits', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['windowStart', 'windowEnd']);
    const { row, data } = loadTicket(c.db, c.params[0]);
    const { home, isBuilder } = homeAccess(c.db, c.auth, row.home_id);
    if (!isBuilder) throw forbidden();
    if (row.status !== 'dispatched') throw new HttpError(409, 'Book a visit on a dispatched claim — dispatch names the trade first');
    const vendorTenantId = String(c.body.vendorTenantId ?? data.dispatch?.vendorTenantId ?? '');
    if (!vendorTenantId) throw new HttpError(400, 'No vendor on the dispatch to book');
    const visit = createVisit(c.db, home, row.id, vendorTenantId, String(c.body.windowStart), String(c.body.windowEnd));
    if (data.rebookFirst) { delete data.rebookFirst; saveTicket(c.db, row, data); }
    appendHomeEvent(c.db, home.id, 'dispatch_assigned', { ticketId: row.id, visitId: visit.id, vendorTenantId, windowStart: visit.windowStart, windowEnd: visit.windowEnd }, c.auth.accountId, true);
    return visit;
  });

  app.get('/homes/:id/visits', 'any', (c) => {
    const { home } = homeAccess(c.db, c.auth, c.params[0]);
    return { visits: all(c.db, 'SELECT id, json, created_at FROM warranty_visits WHERE home_id = ? ORDER BY created_at', home.id).map((v) => visitView(v, JSON.parse(v.json))) };
  });

  // Day-before reminder: recorded on the chain, delivered over whatever
  // transport is configured — and reported honestly when none is.
  app.post('/warranty-visits/:id/remind', 'any', async (c) => {
    const { row, data } = loadVisit(c.db, c.params[0]);
    const { home, isBuilder, isVendor } = visitAccess(c, row);
    if (!isBuilder && !isVendor) throw forbidden();
    if (data.status !== 'booked') throw new HttpError(409, `Reminders go out on a booked visit — this one is ${data.status}`);
    const owner = home.owner_account_id ? one(c.db, 'SELECT email, phone FROM accounts WHERE id = ?', home.owner_account_id) : null;
    const deliveries: any[] = [];
    if (owner?.email) deliveries.push({ channel: 'email', ...(await sendEmail(c.db, owner.email, 'Your service visit is tomorrow', `Your service visit is booked for ${data.windowStart} – ${data.windowEnd}. Reply to this email if the time no longer works.`)) });
    if (owner?.phone) deliveries.push({ channel: 'sms', ...(await sendSms(c.db, owner.phone, `BuildToKey: your service visit is tomorrow, ${data.windowStart} – ${data.windowEnd}.`)) });
    data.steps.reminder = { at: now(), by: c.auth.accountId, deliveries };
    saveVisit(c.db, row, data);
    appendHomeEvent(c.db, home.id, 'visit_reminder_sent', { visitId: row.id, ticketId: row.ticket_id, channels: deliveries.map((d) => `${d.channel}:${d.status}`) }, c.auth.accountId, true);
    return visitView(row, data);
  });

  app.post('/warranty-visits/:id/on-my-way', 'any', (c) => {
    const { row, data } = loadVisit(c.db, c.params[0]);
    const { home, isBuilder, isVendor } = visitAccess(c, row);
    if (!isBuilder && !isVendor) throw forbidden();
    if (data.status !== 'booked') throw new HttpError(409, `The trade heads out on a booked visit — this one is ${data.status}`);
    data.steps.onMyWay = { at: now(), by: c.auth.accountId };
    saveVisit(c.db, row, data);
    appendHomeEvent(c.db, home.id, 'visit_on_my_way', { visitId: row.id, ticketId: row.ticket_id }, c.auth.accountId, true);
    return visitView(row, data);
  });

  app.post('/warranty-visits/:id/start', 'any', (c) => {
    const { row, data } = loadVisit(c.db, c.params[0]);
    const { home, isBuilder, isVendor } = visitAccess(c, row);
    if (!isBuilder && !isVendor) throw forbidden();
    if (data.status !== 'booked') throw new HttpError(409, `Work starts on a booked visit — this one is ${data.status}`);
    data.status = 'in_progress';
    data.steps.started = { at: now(), by: c.auth.accountId };
    saveVisit(c.db, row, data);
    appendHomeEvent(c.db, home.id, 'visit_started', { visitId: row.id, ticketId: row.ticket_id }, c.auth.accountId, true);
    return visitView(row, data);
  });

  app.post('/warranty-visits/:id/complete', 'any', (c) => {
    const { row, data } = loadVisit(c.db, c.params[0]);
    const { home, isBuilder, isVendor } = visitAccess(c, row);
    if (!isBuilder && !isVendor) throw forbidden();
    if (!['booked', 'in_progress'].includes(data.status)) throw new HttpError(409, `Only a booked or working visit completes — this one is ${data.status}`);
    const evidence = Array.isArray(c.body?.evidenceSha256) ? c.body.evidenceSha256.slice(0, 12).map((s: any) => { const sha = String(s); assertTenantHasBlob(c.db, c.auth.tenantId, sha); return sha; }) : [];
    data.status = 'awaiting_verification';
    data.steps.completed = { at: now(), by: c.auth.accountId, evidenceSha256: evidence, note: c.body?.note ? String(c.body.note).slice(0, 500) : null };
    saveVisit(c.db, row, data);
    appendHomeEvent(c.db, home.id, 'visit_completed', { visitId: row.id, ticketId: row.ticket_id, evidence: evidence.length }, c.auth.accountId, true);
    return visitView(row, data);
  });

  // The homeowner's verification is what completes the claim (the same rule
  // as module 41's verify-completion), now as a chain step with the visit.
  app.post('/warranty-visits/:id/verify', 'any', (c) => {
    const { row, data } = loadVisit(c.db, c.params[0]);
    const { home, isOwner } = visitAccess(c, row);
    if (!isOwner) throw forbidden();
    if (data.status !== 'awaiting_verification') throw new HttpError(409, `Verification follows the completed work — this visit is ${data.status}`);
    data.status = 'verified';
    data.steps.ownerVerified = { at: now(), by: c.auth.accountId, note: c.body?.note ? String(c.body.note).slice(0, 500) : null };
    saveVisit(c.db, row, data);
    appendHomeEvent(c.db, home.id, 'owner_verified', { visitId: row.id, ticketId: row.ticket_id }, c.auth.accountId, true);
    const t = loadTicket(c.db, row.ticket_id);
    if (t.row.status === 'dispatched') {
      saveTicket(c.db, t.row, t.data, 'completed');
      appendHomeEvent(c.db, home.id, 'warranty_completed', { ticketId: t.row.id, via: 'visit_chain' }, c.auth.accountId, true);
    }
    return visitView(row, data);
  });

  app.post('/warranty-visits/:id/review', 'any', (c) => {
    requireFields(c.body, ['rating']);
    const { row, data } = loadVisit(c.db, c.params[0]);
    const { home, isOwner } = visitAccess(c, row);
    if (!isOwner) throw forbidden();
    if (data.status !== 'verified') throw new HttpError(409, 'The review closes a verified visit');
    const rating = Math.max(1, Math.min(5, Math.round(Number(c.body.rating))));
    data.status = 'closed';
    data.steps.review = { rating, text: c.body.text ? String(c.body.text).slice(0, 1000) : null, at: now(), by: c.auth.accountId };
    saveVisit(c.db, row, data);
    appendHomeEvent(c.db, home.id, 'visit_reviewed', { visitId: row.id, ticketId: row.ticket_id, rating }, c.auth.accountId, true);
    return visitView(row, data);
  });

  // Cancellation (Miguel's ruling): the displaced homeowner is rebooked
  // FIRST — into the rebook window when one is given, otherwise to the head
  // of the waiting queue — and the freed slot backfills automatically to the
  // next waiting claim.
  app.post('/warranty-visits/:id/cancel', 'any', (c) => {
    const { row, data } = loadVisit(c.db, c.params[0]);
    const { home, isOwner, isBuilder } = visitAccess(c, row);
    if (!isOwner && !isBuilder) throw forbidden();
    if (!['booked', 'in_progress', 'awaiting_verification'].includes(data.status)) throw new HttpError(409, `A ${data.status} visit cannot be cancelled`);
    const reason = c.body?.reason ? String(c.body.reason).slice(0, 300) : 'No reason given';
    data.status = 'cancelled';
    data.cancelled = { reason, at: now(), by: c.auth.accountId };
    saveVisit(c.db, row, data);
    appendHomeEvent(c.db, home.id, 'visit_cancelled', { visitId: row.id, ticketId: row.ticket_id, reason }, c.auth.accountId, true);

    const t = loadTicket(c.db, row.ticket_id);
    let rebooked: any = null;
    if (t.row.status === 'dispatched') {
      if (c.body?.rebookWindow?.start && c.body?.rebookWindow?.end) {
        rebooked = createVisit(c.db, home, t.row.id, data.vendorTenantId, String(c.body.rebookWindow.start), String(c.body.rebookWindow.end), { rebookedFromVisitId: row.id });
        appendHomeEvent(c.db, home.id, 'visit_rebooked', { ticketId: t.row.id, fromVisitId: row.id, visitId: rebooked.id, windowStart: rebooked.windowStart }, c.auth.accountId, true);
      } else {
        t.data.rebookFirst = { since: now(), fromVisitId: row.id };
        saveTicket(c.db, t.row, t.data);
        appendHomeEvent(c.db, home.id, 'visit_rebook_queued', { ticketId: t.row.id, fromVisitId: row.id, note: 'Displaced homeowner stands first in the waiting queue for the next slot.' }, c.auth.accountId, true);
      }
    }

    let backfilled: any = null;
    const next = waitingQueue(c.db, home.tenant_id).find((q) => q.ticketId !== t.row.id);
    if (next) {
      const nHomeRow = one(c.db, 'SELECT * FROM home_records WHERE id = ?', next.homeId);
      const nHome = { id: nHomeRow.id, tenant_id: nHomeRow.tenant_id, owner_account_id: nHomeRow.owner_account_id, project_id: nHomeRow.project_id, parcel_id: nHomeRow.parcel_id };
      const bv = createVisit(c.db, nHome, next.ticketId, next.vendorTenantId ?? data.vendorTenantId, data.windowStart, data.windowEnd, { backfilledFromVisitId: row.id });
      appendHomeEvent(c.db, nHome.id, 'visit_backfilled', { ticketId: next.ticketId, visitId: bv.id, fromVisitId: row.id, windowStart: data.windowStart }, c.auth.accountId, true);
      backfilled = { ticketId: next.ticketId, visitId: bv.id, windowStart: data.windowStart, windowEnd: data.windowEnd };
    }
    return { visit: visitView(row, data), rebooked, backfilled, waitingQueue: waitingQueue(c.db, home.tenant_id) };
  });

  app.get('/warranty/waiting-queue', BUILDER_ROLES, (c) => ({ queue: waitingQueue(c.db, c.auth.tenantId) }));

  // ---------- Stall scan: chain breaks on the 15 / 30 / 45 rule ----------
  app.get('/warranty/stalls', BUILDER_ROLES, (c) => {
    const asOf = c.url.searchParams.get('asOf') ?? now().slice(0, 10);
    const flags: any[] = [];
    const tickets = all(c.db, 'SELECT id, home_id, json, status, updated_at FROM warranty_tickets WHERE tenant_id = ?', c.auth.tenantId);
    for (const r of tickets) {
      const data = JSON.parse(r.json);
      let ref: string | null = null, what = '';
      if (r.status === 'open' && !data.decision) { ref = (data.createdAt ?? r.updated_at).slice(0, 10); what = 'claim waiting for a decision'; }
      else if (r.status === 'approved') { ref = (data.decision?.at ?? r.updated_at).slice(0, 10); what = 'approved claim never dispatched'; }
      else if (r.status === 'dispatched' && !one(c.db, 'SELECT 1 FROM warranty_visits WHERE ticket_id = ?', r.id)) { ref = (data.dispatch?.at ?? r.updated_at).slice(0, 10); what = 'dispatched claim with no visit booked'; }
      if (!ref) continue;
      const days = daysBetween(ref, asOf);
      const level = stallLevel(days);
      if (!level) continue;
      flags.push({ kind: 'claim', ticketId: r.id, homeId: r.home_id, what, days, level });
      if (data.stall?.level !== level) {
        data.stall = { level, days, at: now() };
        run(c.db, 'UPDATE warranty_tickets SET json = ? WHERE id = ?', JSON.stringify(data), r.id);
        appendHomeEvent(c.db, r.home_id, 'stall_flag', { ticketId: r.id, what, days, level }, c.auth.accountId, false);
      }
    }
    const visits = all(c.db, 'SELECT id, home_id, ticket_id, json, status, updated_at FROM warranty_visits WHERE tenant_id = ?', c.auth.tenantId);
    for (const v of visits) {
      const data = JSON.parse(v.json);
      let ref: string | null = null, what = '';
      if (data.status === 'booked' && data.windowEnd) { ref = String(data.windowEnd).slice(0, 10); what = 'visit window passed and the chain never moved'; }
      else if (data.status === 'awaiting_verification') { ref = (data.steps?.completed?.at ?? v.updated_at).slice(0, 10); what = 'work completed, homeowner verification outstanding'; }
      if (!ref) continue;
      const days = daysBetween(ref, asOf);
      const level = stallLevel(days);
      if (!level) continue;
      flags.push({ kind: 'visit', visitId: v.id, ticketId: v.ticket_id, homeId: v.home_id, what, days, level });
      if (data.stall?.level !== level) {
        data.stall = { level, days, at: now() };
        run(c.db, 'UPDATE warranty_visits SET json = ? WHERE id = ?', JSON.stringify(data), v.id);
        appendHomeEvent(c.db, v.home_id, 'stall_flag', { visitId: v.id, ticketId: v.ticket_id, what, days, level }, c.auth.accountId, false);
      }
    }
    return { asOf, flags, rule: '15 days flag · 30 days problem · 45 days abandoned-risk — the standing stall rule.' };
  });

  // ---------- The final walk + the Year-1 Closeout (benchmark §5.3) ----------
  app.post('/homes/:id/final-walk/schedule', BUILDER_ROLES, (c) => {
    const { home, isBuilder } = homeAccess(c.db, c.auth, c.params[0]);
    if (!isBuilder) throw forbidden();
    const w = need(one(c.db, "SELECT id, json, status FROM warranty_walks WHERE home_id = ? AND kind = 'final_warranty'", home.id), 'Final warranty walk — preload the service program first');
    const data = JSON.parse(w.json);
    if (c.body?.dueOn) data.dueOn = String(c.body.dueOn);
    run(c.db, 'UPDATE warranty_walks SET json = ?, status = ? WHERE id = ?', JSON.stringify(data), 'scheduled', w.id);
    appendHomeEvent(c.db, home.id, 'final_walk_scheduled', { walkId: w.id, dueOn: data.dueOn }, c.auth.accountId, true);
    return { walkId: w.id, status: 'scheduled', ...data };
  });

  app.post('/homes/:id/final-walk/complete', BUILDER_ROLES, (c) => {
    const { home, isBuilder } = homeAccess(c.db, c.auth, c.params[0]);
    if (!isBuilder) throw forbidden();
    const w = need(one(c.db, "SELECT id, json, status FROM warranty_walks WHERE home_id = ? AND kind = 'final_warranty'", home.id), 'Final warranty walk');
    const data = JSON.parse(w.json);
    data.completedAt = now(); data.completedBy = c.auth.accountId; data.note = c.body?.note ? String(c.body.note).slice(0, 500) : null;
    run(c.db, 'UPDATE warranty_walks SET json = ?, status = ? WHERE id = ?', JSON.stringify(data), 'completed', w.id);
    appendHomeEvent(c.db, home.id, 'final_walk_completed', { walkId: w.id, dueOn: data.dueOn }, c.auth.accountId, true);
    return { walkId: w.id, status: 'completed', ...data };
  });

  const closeoutFor = (db: any, home: any) => {
    const program = one(db, 'SELECT json FROM warranty_programs WHERE home_id = ? ORDER BY created_at DESC LIMIT 1', home.id);
    const prog = program ? JSON.parse(program.json) : null;
    const claims = all(db, 'SELECT id, json, status FROM warranty_tickets WHERE home_id = ? ORDER BY updated_at', home.id)
      .map((r) => { const d = JSON.parse(r.json); return { id: r.id, category: d.category, status: r.status, verdict: d.intakeCoverage?.verdict ?? d.recommendation?.coverageVerdict ?? null, resolution: d.resolution ?? d.decision?.note ?? null }; });
    const fin = one(db, "SELECT json, status FROM warranty_walks WHERE home_id = ? AND kind = 'final_warranty'", home.id);
    const maintenanceDone = one(db, 'SELECT COUNT(*) AS n FROM maintenance_log WHERE home_id = ?', home.id).n;
    const events = one(db, 'SELECT COUNT(*) AS n FROM home_events WHERE home_id = ?', home.id).n;
    return {
      homeId: home.id, parcelId: home.parcel_id, generatedAt: now(),
      yearOneEndsOn: prog?.coverages?.[0]?.expiresOn ?? null,
      coverages: prog?.coverages ?? [],
      finalWalk: fin ? { status: fin.status, ...JSON.parse(fin.json) } : null,
      claims, claimsOpen: claims.filter((x) => OPEN_STATUSES.includes(x.status)).length, claimsClosed: claims.filter((x) => ['closed', 'completed'].includes(x.status)).length,
      maintenanceVisitsLogged: maintenanceDone,
      homeRecordEvents: events,
      note: 'The Year-1 Closeout: the year in one package — every claim and its outcome, the final walk, the coverages as they stand, and the maintenance the record shows.',
    };
  };

  app.get('/homes/:id/year1-closeout', 'any', (c) => {
    const { home } = homeAccess(c.db, c.auth, c.params[0]);
    return closeoutFor(c.db, home);
  });

  app.post('/homes/:id/year1-closeout/generate', BUILDER_ROLES, (c) => {
    const { home, isBuilder } = homeAccess(c.db, c.auth, c.params[0]);
    if (!isBuilder) throw forbidden();
    const pkg = closeoutFor(c.db, home);
    const text = ['YEAR-1 CLOSEOUT', `Home: ${pkg.parcelId} (${pkg.homeId})`, `Year one ends: ${pkg.yearOneEndsOn ?? '—'}`, `Final walk: ${pkg.finalWalk ? `${pkg.finalWalk.status} · due ${pkg.finalWalk.dueOn}` : 'not scheduled'}`,
      '', 'CLAIMS', ...pkg.claims.map((x) => `- ${x.category}: ${x.status}${x.verdict ? ` · coverage at intake: ${x.verdict}` : ''}${x.resolution ? ` · ${x.resolution}` : ''}`),
      '', 'COVERAGES', ...pkg.coverages.map((x: any) => `- ${x.component}: to ${x.expiresOn}`),
      '', `Maintenance visits logged: ${pkg.maintenanceVisitsLogged}`, `Home Record events: ${pkg.homeRecordEvents}`].join('\n');
    const blob = putBlob(c.db, c.blobDir, home.tenant_id, Buffer.from(text), 'text/plain', 'year1_closeout');
    appendHomeEvent(c.db, home.id, 'year1_closeout', { sha256: blob.sha256, claimsTotal: pkg.claims.length, claimsClosed: pkg.claimsClosed, finalWalkStatus: pkg.finalWalk?.status ?? null }, c.auth.accountId, true);
    return { ...pkg, sha256: blob.sha256 };
  });

  // ---------- Brain fleet layer: proposals only ----------
  app.get('/brain/warranty-clusters', BUILDER_ROLES, (c) => {
    const mine = all(c.db, `SELECT json_extract(json,'$.category') AS category, COUNT(*) AS n FROM warranty_tickets WHERE tenant_id = ? GROUP BY category`, c.auth.tenantId)
      .map((r) => ({ scope: 'your homes', category: r.category, claims: Number(r.n) }));
    const fleet = all(c.db, `SELECT json_extract(payload_json,'$.category') AS category, json_extract(payload_json,'$.product') AS product, COUNT(*) AS n FROM brain_observations WHERE kind = 'warranty_failure' GROUP BY category, product`)
      .map((r) => ({ scope: 'platform (anonymous)', category: r.category, product: r.product, claims: Number(r.n), suppressed: Number(r.n) < K }));
    const proposals = [
      ...mine.filter((x) => x.claims >= 3).map((x) => ({ ...x, proposal: `Proposal only: ${x.claims} ${x.category} claims across your homes — a person reviews whether this system needs a builder bulletin, a different product, or nothing.` })),
      ...fleet.filter((x) => !x.suppressed).map((x) => ({ scope: x.scope, category: x.category, product: x.product, claims: x.claims, proposal: 'Proposal only: this failure is clustering platform-wide — a person reviews the product and the install pattern. Nothing is dispatched, denied or booked from this.' })),
    ];
    return { proposals, fleet: fleet.map((x) => x.suppressed ? { scope: x.scope, category: x.category, claims: `<${K} (suppressed)` } : x), k: K, note: 'The Brain proposes; it never decides. Clusters under K homes are suppressed so no single builder can be picked out.' };
  });
}
