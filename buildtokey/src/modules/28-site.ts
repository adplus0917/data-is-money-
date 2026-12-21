// 28 — Front door (G11): branded public front page, sales page and checkout intent.
// Two modes (env CP_SITE_MODE):
//   private (default) — test site: no search indexing, no product mechanics described,
//                       sign-in only. Public marketing waits for the patent filings.
//   public            — full front page + pricing + "get started" form.
// Tier prices, included storage and any comparison figures are Miguel's to set in
// admin (platform_settings) — the code holds none. Checkout records an intent; payment
// processing connects on Miguel's go (no card data ever touches this server).
//
// Public redesign (Miguel, Nov 30 2026): bright coastal look (teal / sky / sea
// green / sand, light backgrounds), the six platform areas as real navigation
// with their own landing pages, a Contact page on the same lead flow, and a
// public "Ask the Brain" chat. The public chat is a SCOPED guide: it answers
// platform questions from the fixed knowledge below — no tools, no tenant
// data, no access to the authenticated agent (module 21 stays behind login).

import { all, one, run } from '../core/db.ts';
import { App, HttpError, bad, newId, now, requireFields } from '../core/http.ts';
import { TIERS } from '../core/gates.ts';
import { lookup } from './01-land.ts';
import { addressCandidates, censusByAddress, layerPolygonsInView, parcelsInView, pickSource, type BBox, type LandIntel, type Layer } from './land-providers/registry.ts';
import { evaluateForParcel, loadRulePacks, type EvalResult } from './smartland/engine.ts';
import { LENDER_JOURNEY, LOAN_PROGRAMS, PLATFORM_RULES } from './43-lender-access.ts';
import { channelEnabled, firstQuestionAnswer } from './39-lend.ts';
import { createIntakeRecord, extractIntakeStart, welcomeIntakeAsk, welcomeIntakeStartedAnswer } from './50-intake.ts';
import { homeRecordProblemAnswer, isHomeProblem } from './21-agent.ts';
import { permitBrainAnswer } from './09-permit.ts';
import { BRAIN_EMBLEM_JS } from '../brain-emblem.ts';

export function siteConfig(db: any) {
  const r = one(db, "SELECT json FROM platform_settings WHERE key = 'site'");
  return { brand: 'BuildToKey', tiers: { free: null, builder: null, pro: null, full: null } as Record<string, any>, free: { signupOpen: false, projectLimit: 1 } as Record<string, any>, ...(r ? JSON.parse(r.json) : {}) };
}

const hits = new Map<string, number[]>();
function rateLimit(ip: string) {
  const t = Date.now(), list = (hits.get(ip) ?? []).filter((x) => t - x < 60_000);
  if (list.length >= 5) throw new HttpError(429, 'Too many requests — try again in a minute');
  list.push(t); hits.set(ip, list);
}
const chatHits = new Map<string, number[]>();
function chatRateLimit(ip: string) {
  const t = Date.now(), list = (chatHits.get(ip) ?? []).filter((x) => t - x < 60_000);
  if (list.length >= 20) throw new HttpError(429, 'One moment — too many questions at once. Try again in a minute.');
  list.push(t); chatHits.set(ip, list);
}
const parcelHits = new Map<string, number[]>();
function parcelRateLimit(ip: string) {
  const t = Date.now(), list = (parcelHits.get(ip) ?? []).filter((x) => t - x < 60_000);
  if (list.length >= 10) throw new HttpError(429, 'One moment — too many parcel checks at once. Try again in a minute.');
  list.push(t); parcelHits.set(ip, list);
}
const suggestHits = new Map<string, number[]>();
function suggestRateLimit(ip: string) {
  const t = Date.now(), list = (suggestHits.get(ip) ?? []).filter((x) => t - x < 60_000);
  if (list.length >= 30) throw new HttpError(429, 'One moment — too many lookups at once. Try again in a minute.');
  list.push(t); suggestHits.set(ip, list);
}
const mapHits = new Map<string, number[]>();
function mapRateLimit(ip: string) {
  const t = Date.now(), list = (mapHits.get(ip) ?? []).filter((x) => t - x < 60_000);
  if (list.length >= 60) throw new HttpError(429, 'One moment — the map is loading too fast. Try again in a minute.');
  list.push(t); mapHits.set(ip, list);
}
// A map viewport: four numbers, sane ranges, and a span cap so one request
// can never ask a county service for a whole county at once.
function viewBBox(body: any): BBox {
  const n = (v: unknown) => { const x = Number(v); return Number.isFinite(x) ? x : NaN; };
  const bbox = { west: n(body?.west), south: n(body?.south), east: n(body?.east), north: n(body?.north) };
  if (Object.values(bbox).some((x) => Number.isNaN(x))) throw bad('The map view needs west, south, east and north');
  if (bbox.west < -180 || bbox.east > 180 || bbox.south < -85 || bbox.north > 85 || bbox.east <= bbox.west || bbox.north <= bbox.south) throw bad('The map view is not a valid area');
  if (bbox.east - bbox.west > 0.3 || bbox.north - bbox.south > 0.3) throw bad('Zoom in — the map loads one neighborhood at a time');
  return bbox;
}

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const TIER_LABEL: Record<string, string> = { free: 'Free', builder: 'Builder', pro: 'Pro', full: 'Full' };

export type SitePage = 'home' | 'pricing' | 'land' | 'design' | 'build' | 'accounting' | 'permitting' | 'warranty' | 'contact' | 'mission' | 'locations' | 'smartland' | 'studio' | 'lending' | 'warrantyservice' | 'cfo' | 'homerecord' | 'welcomehub' | 'rentals' | 'platform';

// The areas, in Miguel's confirmed order (Rentals seated after Permitting and
// before Warranty on his Dec 3 2026 ruling). Copy rule: only capabilities the
// platform actually has — no invented features, no prices.
const AREAS: Array<{ key: SitePage; path: string; tab: string; grad: string; icon: string; title: string; img: string; tint: string; line: string; tagline?: string; desc: string; points: Array<[string, string]>; items: Array<[string, string]> }> = [
  {
    key: 'land', path: '/land', tab: 'Smart Land', grad: 'linear-gradient(135deg,#0e7c86,#38a3d1)', title: 'Land',
    img: '/assets/land.jpg', tint: '#e2f2ec', line: 'Know the lot before you buy it — folio, zoning, flood zone, and what can really be built there.',
    icon: '<path d="M12 21s-7-5.6-7-11a7 7 0 1 1 14 0c0 5.4-7 11-7 11z"/><circle cx="12" cy="10" r="2.6"/>',
    desc: 'Know the lot before you buy it. BuildToKey checks the parcel against the county’s own records and the municipality’s rules, and tells you what can really be built there.',
    points: [
      ['The real parcel', 'Folio, lot size, zoning and flood zone from the county’s records — the same lookup verified live on real Florida parcels.'],
      ['What fits, what doesn’t', 'Setbacks, lot coverage and buildable area computed from the loaded rules, so the design stage only works with a lot that can hold the house.'],
      ['Rules with sources', 'Municipal rules are loaded with their sources and never guessed. When no rules are loaded for a city, the platform says so instead of inventing them.'],
      ['Future use is the moat', 'Zoning, utilities and what the land can become — checked now, not discovered after closing.'],
    ],
    items: [
      ['Parcel lookup', 'Folio, lot size, zoning and flood zone from the county’s own records.'],
      ['Zoning districts, per municipality', 'Each city’s districts encoded as platform data, loaded with their sources.'],
      ['Setback check', 'Front, side and rear setbacks computed for the specific lot.'],
      ['Lot coverage check', 'How much of the lot the house, pool and hardscape may cover.'],
      ['Buildable envelope', 'The legal area a house can actually sit in — computed, never eyeballed.'],
      ['Flood zone check', 'The parcel’s flood zone from county records, before you buy.'],
      ['Lot & teardown inventory', 'Candidate lots filtered by budget and must-have filters.'],
      ['Plan fit test', 'Only plans the parcel legally holds are ever offered for it.'],
      ['Pool & waterfront rules', 'Pool setbacks, coverage and seawall distance are their own rule layer.'],
      ['Human verification', 'Imported parcel data is verified by a person, not trusted blind.'],
      ['Future-use check', 'What the land can become — zoning and utilities, checked now.'],
      ['A source on every rule', 'When no rules are loaded for a city, the platform says so instead of guessing.'],
    ],
  },
  {
    key: 'design', path: '/design', tab: 'Studio Design', grad: 'linear-gradient(135deg,#38a3d1,#7cc4e8)', title: 'Design & Renderings',
    img: '/assets/design.jpg', tint: '#e2effa', line: 'Pick a plan that fits the lot, see it rendered, and price every choice on one live sheet.',
    icon: '<path d="M4 20l4-1 11-11a2.1 2.1 0 0 0-3-3L5 16l-1 4z"/><path d="M13.5 6.5l3 3"/>',
    desc: 'Design a house that fits the lot it will sit on. Pick from the plan library, see renderings of your choices, and watch one live price sheet — built from the builder’s own numbers.',
    points: [
      ['Fits the lot, by construction', 'The fit engine tests each plan against the lot’s deterministic buildable envelope. A plan that fails a setback is named as failing — the engine never fudges it.'],
      ['Renderings of your design', 'Exterior and room renderings are queued from the actual design and its selections, so what you see is the house being priced.'],
      ['One honest price sheet', 'Every choice prices from the builder’s own spec sheet. A total stays blank until every line is confirmed — the platform never fills in a price of its own.'],
      ['Changes are proposed, never silent', 'The built-in agent can propose a change and show its price effect. Nothing applies until a person confirms it.'],
    ],
    items: [
      ['Plan library', 'Builder-owned plans, offered only where they legally fit.'],
      ['Fit engine', 'Each plan tested against the lot’s deterministic buildable envelope.'],
      ['Parametric CAD model', 'Our own engine masses the house on the real lot and checks the envelope.'],
      ['3D export', 'The model exports as OBJ for any 3D viewer.'],
      ['Exterior style swaps', 'Different exteriors on the same floor plan.'],
      ['Structural system choice', 'Wood panels, concrete panels or steel — the pick routes the numbers.'],
      ['Configurator', 'Every selection priced from the builder’s own spec sheet.'],
      ['The price register', 'One live sheet; the total stays blank until every line is confirmed.'],
      ['Change proposals', 'The agent proposes a change with its price effect; a person confirms it.'],
      ['Approval freeze', 'Approval freezes the register and gives birth to the Home Record.'],
      ['Change orders', 'After approval, changes go through a change order — never a silent edit.'],
      ['Energy pre-check', 'The chosen windows, doors and assemblies checked against the code limits.'],
    ],
  },
  {
    key: 'build', path: '/build', tab: 'Build', grad: 'linear-gradient(135deg,#2fa36b,#0e7c86)', title: 'Build',
    img: '/assets/build.jpg', tint: '#e6f4ec', line: 'The build runs on verified proof — schedules and draws move from what is proven on site.',
    icon: '<path d="M4 21h16"/><path d="M6 21V10l6-6 6 6v11"/><path d="M10 21v-5h4v5"/>',
    desc: 'The build runs on verified proof, not phone calls. Schedules move from what is proven on site, and every step is checked against the model before the walls close.',
    points: [
      ['Schedules that move themselves', 'Verified progress from site walks recomputes the schedule; affected trades are messaged — due tomorrow, or a no-show with the reason asked.'],
      ['Proof locked to the lot + permit', 'Photo and 360 evidence is locked to the specific lot and permit with GPS and time, then checked against the design’s own element register.'],
      ['Purchasing on the same rails', 'Takeoff, orders and deliveries tie back to the same price register the buyer approved — no second set of numbers.'],
      ['Four build paths, one record', 'Stick, concrete panel, metal or wood panel — the paths branch after the permit issues, and every path writes into the same home record.'],
    ],
    items: [
      ['Critical-path schedule', 'Our own scheduling engine, on workdays, from the builder’s templates.'],
      ['Schedule templates', 'Durations come from the builder — a missing duration is never guessed.'],
      ['CSV export', 'The schedule exports for other tools.'],
      ['Proof lock', 'Every photo and video carries GPS + timestamp from the file, locked to one lot and one permit.'],
      ['Helmet 360° QC', 'The checklist is generated from the frozen register and the CAD model.'],
      ['Second-person approval', 'The crew checks items with a photo; a second person approves.'],
      ['Municipal inspection gates', 'Each city’s required inspections, loaded in advance with their sources.'],
      ['Builder inspection checklists', 'The builder’s own checklists run alongside the city’s.'],
      ['Subs & suppliers marketplace', 'Posted labor and material prices — builders order inside the platform.'],
      ['Manufacturer handoff', 'Approved projects routed to certified partners; panel schedules cut from our CAD.'],
      ['Field operations', 'Who is on which task, with automatic messages to the crew.'],
      ['Stop-work & CO tracking', 'Enforcement orders and the Certificate of Occupancy, kept on the record.'],
    ],
  },
  {
    key: 'accounting', path: '/cfo', tab: 'Your Personal CFO', grad: 'linear-gradient(135deg,#e0a83c,#2fa36b)', title: 'Accounting',
    img: '/assets/accounting.jpg', tint: '#fbf2d8', line: 'Every dollar on the job, in the open — budget vs. actual in one view.',
    icon: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M8.5 7.5h7M8.5 12h.01M12 12h.01M15.5 12h.01M8.5 15.5h.01M12 15.5h.01M15.5 15.5h.01"/>',
    desc: 'Every dollar on the job, in the open. Job costs, bills and draws live next to the price register, and every price change leaves an audit trail.',
    points: [
      ['Job costing from the register', 'Costs book against the same lines the buyer approved, so budget vs. actual is one view, not a spreadsheet rebuilt at month end.'],
      ['A price history that cannot be rewritten', 'Every price change is append-only history — who changed it, when, and from what to what.'],
      ['Margin you control', 'The builder’s margin is theirs: applied in their numbers, changed only by them, and every change is audited.'],
      ['Close-out that teaches', 'Finished jobs freeze their real cost per square foot, so the next estimate starts from what building actually cost.'],
    ],
    items: [
      ['Double-entry journal', 'Append-only — corrections are reversing entries, never edits.'],
      ['Bills & bill pay', 'Bills attach to the purchase order and the job cost in one chain.'],
      ['Invoices & receipts', 'Issued and reconciled on the same project record.'],
      ['Job costing', 'Budget vs. actual against the very lines the buyer approved.'],
      ['Purchase orders for every line', 'Generated from the takeoff and tracked draft → sent → received.'],
      ['Needed-by dates', 'From the live schedule, so materials land when the job needs them.'],
      ['Takeoff quantities', 'From our own CAD model, costed from the builder’s cost book.'],
      ['Margin engine', 'Checked against the builder’s own definition; a miss flags the builder, never the buyer’s total.'],
      ['Append-only price history', 'Who changed a price, when, and from what to what — it cannot be rewritten.'],
      ['Permit + lien watch', 'Before any draw, the project is checked against the outside world.'],
      ['Metered storage', 'Content-addressed: the same file uploaded twice is stored and billed once.'],
      ['Accounts & roles', 'Tenant-scoped access for every seat; API keys shown once and stored hashed.'],
    ],
  },
  {
    key: 'permitting', path: '/permitting', tab: 'Permitting & Lender Proof', grad: 'linear-gradient(135deg,#0e7c86,#2fa36b)', title: 'Permitting & Lender Proof',
    img: '/assets/permitting.jpg', tint: '#e0f3f0', line: 'The permit package as its own stage — and draws checked against verified work.',
    icon: '<path d="M12 3l7 3v5c0 4.6-3 8.4-7 10-4-1.6-7-5.4-7-10V6l7-3z"/><path d="M9 12l2 2 4-4"/>',
    desc: 'The permitting package is its own full stage — and the proof a lender draws against comes from the same system of record, not from a separate inspection trip.',
    points: [
      ['A real permit package', 'The package assembles from the city’s own checklist — site plan, floor plans, elevations, energy calculations, product approvals — each item sourced, with a separate pool permit where the city issues one.'],
      ['Permitted square footage, locked', 'The permitted plan locks at issuance. Verified built area is compared against it before a draw releases.'],
      ['Draws against verified work', 'Percent complete is machine-checked against verified field evidence and the frozen register the loan was underwritten on.'],
      ['The final 5% waits for the CO', 'The last draw releases only with the certificate of occupancy in hand. No front-end money, no draw on promises.'],
    ],
    items: [
      ['Permit package assembly', 'The package assembles from the city’s own checklist.'],
      ['Site plan', 'Drawn from the real parcel and the placed model.'],
      ['Floor plans & elevations', 'From the same CAD model the buyer approved.'],
      ['Energy calculations', 'On the actual called-out products, against the jurisdiction’s limits.'],
      ['Product approvals', 'The chosen products’ approvals, included in the package.'],
      ['Pool permit', 'A separate pool permit number where the city issues one.'],
      ['Engineer of record', 'A licensed PE seals the structural and wind design.'],
      ['Permit-submission routes', 'The preferred-vendor network knows each city’s submission route.'],
      ['Permit watch', 'Issued? Rejected? City comments still open? Checked before draws.'],
      ['Draw verification', 'Each draw is verified from the platform’s own evidence.'],
      ['Frozen register check', 'Draws compare against the register the loan was underwritten on.'],
      ['The final 5% waits for the CO', 'The last draw releases only with the Certificate of Occupancy in hand.'],
    ],
  },
  {
    key: 'rentals', path: '/rentals', tab: 'Property Management · AI Rentals', grad: 'linear-gradient(135deg,#5E7183,#7cc4e8)', title: 'Property Management · AI Rentals',
    img: '/assets/tab-rentals.jpg', tagline: 'Property management that takes the headaches away.', tint: '#e8eef4', line: 'Leases, rent and maintenance on the home’s own record — the desk runs it, a person checks it.',
    icon: '<circle cx="8" cy="14" r="4.5"/><path d="M11.5 10.5L20 2"/><path d="M16 6l3 3"/>',
    desc: 'The home’s life as a rental, run on the same record it was built on: listings and leases, an append-only rent ledger, maintenance that tries Warranty first, and owner statements read straight from the ledger. The agent drafts and proposes; people send, approve and sign.',
    points: [
      ['Leasing on the record', 'Listings, leads, tours and applications live on the property’s own record — reply drafts come from the listing’s facts, and a person sends every one.'],
      ['An append-only rent ledger', 'Rent posts once per period, late fees only after the lease’s grace days, and every payment is recorded against the lease — the owner’s statement is the ledger, not a spreadsheet.'],
      ['Maintenance that tries Warranty first', 'A resident’s request checks the home’s warranty coverage before a trade is dispatched — and the finished visit closes the loop back on the request.'],
      ['Florida rules, cited', 'Deposit handling under § 83.49 and the pay-or-vacate notice under § 83.56 are computed from the loaded rule pack — where no rule is loaded, the desk says so instead of guessing.'],
    ],
    items: [
      ['Properties & units', 'Houses and multifamily on one roll — occupancy, in-place rent and balances at a glance.'],
      ['Leases', 'Terms, deposits, grace days and renewals on the lease itself; the resident answers a renewal on their own door.'],
      ['Screening record', 'Consent first, the result recorded, and a denial must cite the criterion it failed — the adverse-action notice is part of the record.'],
      ['Notices & deadlines', 'Deposit clocks and pay-or-vacate notices computed as deadlines the desk watches.'],
      ['Inspections', 'Move-in and move-out condition records with photos, stored on the lease.'],
      ['Owner statements', 'Period statements for owners and the whole portfolio, read from the same ledger the Personal CFO reads.'],
    ],
  },
  {
    key: 'warranty', path: '/warranty-service', tab: 'Warranty & Service', grad: 'linear-gradient(135deg,#7cc4e8,#e0a83c)', title: 'Warranty & Service',
    img: '/assets/warranty.jpg', tint: '#fdeed8', line: 'Warranties registered at handover, maintenance on a calendar — the record for life.',
    icon: '<path d="M12 20.5s-8-4.9-8-10.4A4.6 4.6 0 0 1 12 7a4.6 4.6 0 0 1 8 3.1c0 5.5-8 10.4-8 10.4z"/>',
    desc: 'The record never stops at move-in. Warranties are registered for the owner, maintenance runs on a calendar like a car’s, and the home’s verified history follows it for life.',
    points: [
      ['Warranties registered at handover', 'At closing, the platform registers the AC, appliances and water heater from the as-built equipment list — warranty time starts at registration, not at manufacture.'],
      ['A maintenance calendar for the house', 'Filters, pressure washing, sealing — due dates seeded from the home’s own products and their life expectancy, with reminders before they lapse.'],
      ['Local service, plugged in', 'Homeowners book plugged-in local service companies in the platform; the work is written back into the record as a verified event.'],
      ['Claim your home', 'Own a home that is not in the system yet? Claim it against the county’s parcel records — a person reviews the proof, and a claimed home is never handed to a second claimant.'],
    ],
    items: [
      ['Warranty tickets', 'Opened on the house and routed to the builder or the manufacturer — every step on the record.'],
      ['Warranty registration', 'Every installed appliance and system registered with its maker.'],
      ['Signed registration sheets', 'The signed sheet and the send confirmation live in the Home Record.'],
      ['The Home Record', 'The “Carfax for houses” — born complete at approval, tamper-evident for life.'],
      ['The record transfers at sale', 'The record belongs to the house, not to the owner.'],
      ['Maintenance calendar', 'Every product in the house carries its life expectancy and its routine.'],
      ['Due & wearing-out view', 'The homeowner sees what is due and what is wearing out.'],
      ['Service marketplace', 'Preferred local service companies, booked inside the platform.'],
      ['Scheduled warranty walks', 'Warranty walks are scheduled and tracked like any other field work.'],
      ['Claim your home', 'An existing house gets its free Home Record and maintenance calendar.'],
      ['Resale report', 'The owner can share a timed, identity-free report built from the verified record.'],
      ['The Delete Rule', 'Delete your working copy anytime — the canonical record is never purged.'],
    ],
  },
];

// Short labels for the six lavender front-page panels (Miguel's names for the
// six areas, renamed with the tab family Dec 1 2026): Smart Land, Studio
// Design, Build, Your Personal CFO, Permitting, Warranty & Service.
const PANEL_LABEL: Record<string, string> = { land: 'Smart Land', design: 'Studio Design', build: 'Build', accounting: 'Your Personal CFO', permitting: 'Permitting', rentals: 'Property Management · AI Rentals', warranty: 'Warranty & Service' };

const iconSvg = (paths: string) => `<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
const uIcon = (paths: string) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
// Header utility row (Wayfair-style): account entries. Orders, Saved and Cart
// are account features of the platform — they route to the sign-in/app, where
// a signed-in user finds their projects/orders, saved lots and homes, and
// their selections. There is no public store or checkout, and none is faked.
const UTIL_ITEMS: Array<{ label: string; icon: string }> = [
  { label: 'Orders', icon: '<path d="M21 8l-9-5-9 5v8l9 5 9-5V8z"/><path d="M3 8l9 5 9-5"/><path d="M12 13v8"/>' },
  { label: 'Saved', icon: '<path d="M6 3h12a1 1 0 0 1 1 1v17l-7-4-7 4V4a1 1 0 0 1 1-1z"/>' },
  { label: 'Cart', icon: '<circle cx="9" cy="20" r="1.6"/><circle cx="17" cy="20" r="1.6"/><path d="M3 3h2l2.6 12.4a1 1 0 0 0 1 .6h8.9a1 1 0 0 0 1-.8L20.5 7H6"/>' },
  { label: 'Sign in', icon: '<circle cx="12" cy="8" r="3.6"/><path d="M4.5 20a7.5 7.5 0 0 1 15 0"/>' },
];

// ---------- Shared per-page AI agent shell (Miguel, Dec 3 2026) ----------
// ONE shell on every hub page: a floating "Talk to your AI agent" button
// (bottom-right) whose face is the approved Brain logo. Every page's agent is
// the SAME Brain over the ONE core record: the shell carries the page context
// (which hub, which path) with every message; public questions go to the
// scoped Brain guide (/public/brain-chat, page-aware), and a signed-in
// visitor on Warranty / Home Record talks to the REAL agent (module 21,
// POST /agent/command) whose tools act on the record — open a warranty
// ticket, propose a design change (propose -> the person confirms -> it
// applies), shift the schedule, show the register. Actions taken through the
// agent land on the same project/home record every other hub reads, and the
// hubs hear about them through core/events — never hub-to-hub calls.
export const AGENT_HUBS: Record<string, { label: string; greet: string; chips: string[] }> = {
  welcome: { label: 'Welcome Hub', greet: 'Hi — I’m the Welcome Hub agent, powered by the BuildToKey Brain. Tell me where you’re starting — you have a lot, you’re looking for one, or you’re a lender — and I’ll point you through the right door. Everything you start here carries into the same record every hub reads.', chips: ['Start my intake record', 'Which door am I?', 'I have a lot already', 'I need a loan first'] },
  land: { label: 'Smart Land', greet: 'Hi — I’m the Smart Land agent. Ask me what a lot check covers, or put an address in the check above and I’ll explain the answer — zoning, flood, setbacks — in plain words, with its sources.', chips: ['What does the land check cover?', 'What is a Tier?', 'Can I build on my lot?'] },
  design: { label: 'Studio Design', greet: 'Hi — I’m the Studio Design agent. Ask me how design works here. Signed in on a project, I can propose a design change and show its price effect — nothing applies until you confirm it.', chips: ['How does design work?', 'Can I change a finish?', 'How do renderings work?'] },
  lending: { label: 'Lending Hub', greet: 'Hi — I’m the Lending agent. Tell me about the project and I’ll point you to the loan type that fits, what the file still needs, and how draws work against verified work.', chips: ['Which loan fits my project?', 'How do draws work?', 'What does my file still need?'] },
  build: { label: 'Build', greet: 'Hi — I’m the Build agent, and I read the real board: job search, the current activity counts in the four lanes, and the stall watch at 15/30/45 days. Signed in, ask me what jobs are stalled or search a job by name; a schedule shift I propose first — it moves only when you confirm it.', chips: ['What jobs are stalled?', 'What are the activity counts?', 'How does the board work?', 'How is progress verified?'] },
  cfo: { label: 'Your Personal CFO', greet: 'Hi — I’m your Personal CFO agent. Ask me how the books work — job cost against budget, bills due, margin — all read off the same record the build writes to.', chips: ['How do the books work?', 'Job cost vs budget?', 'When are bills due?'] },
  permitting: { label: 'Permitting', greet: 'Hi — I’m the Permitting agent, and I read the real Permitting desk: your jurisdiction’s own checklist with its source, your package’s missing documents and seals, open city comments and the stall watch. Signed in, ask me what your package still needs; ask me to post a message and I propose it first — it lands on the permit record only when you confirm it.', chips: ['What does my city require?', 'What is missing from my package?', 'What is Day 0?'] },
  rentals: { label: 'Property Management · AI Rentals', greet: 'Hi — I’m the Rentals agent. Ask me how leasing, the rent ledger, maintenance and owner statements work here — maintenance tries Warranty first, on the same home record.', chips: ['How does rent work?', 'How is maintenance handled?', 'What does the agent draft?'] },
  warranty: { label: 'Warranty & Service', greet: 'Hi — I’m the Warranty agent. I read this home’s own record: I can walk you through troubleshooting, answer coverage from the home’s program, and — signed in — open a warranty ticket on the record right from this chat. Describe the problem and I’ll start.', chips: ['Something is broken', 'What does my coverage include?', 'Open a warranty ticket'] },
  homerecord: { label: 'Home Record', greet: 'Hi — I’m the Home Record agent. Ask me what the record holds. Signed in, describe a problem with your home and I’ll propose a warranty ticket on its record — it opens only when you confirm it.', chips: ['What is in my home record?', 'Describe a problem', 'How does resale sharing work?'] },
  home: { label: 'BuildToKey', greet: 'Hi — I’m the Brain, the agent that works the whole platform. Every hub has its own agent, and we all read and write the same record — ask me anything about Land, Design, Lending, Build, CFO, Permitting, Rentals or Warranty.', chips: ['What is BuildToKey?', 'How do the hubs connect?', 'Where do I start?'] },
};
export function agentHubForPath(path: string): string {
  const pth = String(path || '/').split('?')[0];
  if (pth.startsWith('/welcome')) return 'welcome';
  if (pth.startsWith('/smart-land') || pth.startsWith('/land')) return 'land';
  if (pth.startsWith('/studio') || pth.startsWith('/design')) return 'design';
  if (pth.startsWith('/lending')) return 'lending';
  if (pth.startsWith('/build')) return 'build';
  if (pth.startsWith('/cfo') || pth.startsWith('/accounting')) return 'cfo';
  if (pth.startsWith('/permitting') || pth.startsWith('/smart-path')) return 'permitting';
  if (pth.startsWith('/rentals')) return 'rentals';
  if (pth.startsWith('/warranty')) return 'warranty';
  if (pth.startsWith('/home-record')) return 'homerecord';
  return 'home';
}

const chatWidget = `
<div id="brain" class="brain" data-agent-shell="1">
  <div id="brainPanel" class="brain-panel" hidden>
    <div class="brain-head"><img class="brain-face" src="/assets/buildtokey-logo.jpg" alt="The BuildToKey Brain"><div><strong id="brainTitle">Talk to your AI agent</strong><span id="brainSub">Powered by the BuildToKey Brain — one record, every hub</span></div></div>
    <div id="brainLog" class="brain-log"></div>
    <div id="brainChips" class="brain-chips"></div>
    <form id="brainForm" class="brain-form"><input id="brainInput" maxlength="500" placeholder="Talk to your agent…" autocomplete="off"><button class="btn pri" type="submit">Send</button></form>
  </div>
  <button id="brainBtn" class="brain-btn" type="button"><img class="brain-face-sm" src="/assets/buildtokey-logo.jpg" alt="">Talk to your AI agent</button>
</div>
<script>
{const HUBS={"welcome": {"label": "Welcome Hub", "greet": "Hi — I'm the Welcome Hub agent, powered by the BuildToKey Brain. Tell me where you're starting — you have a lot, you're looking for one, or you're a lender — and I'll point you through the right door. Everything you start here carries into the same record every hub reads.", "chips": ["Start my intake record", "Which door am I?", "I have a lot already", "I need a loan first"]}, "land": {"label": "Smart Land", "greet": "Hi — I'm the Smart Land agent. Ask me what a lot check covers, or put an address in the check above and I'll explain the answer — zoning, flood, setbacks — in plain words, with its sources.", "chips": ["What does the land check cover?", "What is a Tier?", "Can I build on my lot?"]}, "design": {"label": "Studio Design", "greet": "Hi — I'm the Studio Design agent. Ask me how design works here. Signed in on a project, I can propose a design change and show its price effect — nothing applies until you confirm it.", "chips": ["How does design work?", "Can I change a finish?", "How do renderings work?"]}, "lending": {"label": "Lending Hub", "greet": "Hi — I'm the Lending agent. Tell me about the project and I'll point you to the loan type that fits, what the file still needs, and how draws work against verified work.", "chips": ["Which loan fits my project?", "How do draws work?", "What does my file still need?"]}, "build": {"label": "Build", "greet": "Hi — I'm the Build agent, and I read the real board: job search, the current activity counts in the four lanes, and the stall watch at 15/30/45 days. Signed in, ask me what jobs are stalled or search a job by name; a schedule shift I propose first — it moves only when you confirm it.", "chips": ["What jobs are stalled?", "What are the activity counts?", "How does the board work?", "How is progress verified?"]}, "cfo": {"label": "Your Personal CFO", "greet": "Hi — I'm your Personal CFO agent, and I read the real books: job cost against budget, the bills due, and margin — all off module 27's journal, the same record the build writes to. Signed in, ask me any of those and I answer from your books; ask me to draft a bill and I propose the entry first — it posts only when you confirm it.", "chips": ["Job cost vs budget?", "What bills are due?", "What is my margin?", "How do the books work?"]}, "permitting": {"label": "Permitting", "greet": "Hi — I'm the Permitting agent, and I read the real Permitting desk: your jurisdiction's own checklist with its source, your package's missing documents and seals, open city comments and the stall watch. Signed in, ask me what your package still needs; ask me to post a message and I propose it first — it lands on the permit record only when you confirm it.", "chips": ["What does my city require?", "What is missing from my package?", "What is Day 0?"]}, "rentals": {"label": "Property Management · AI Rentals", "greet": "Hi — I'm the Rentals agent. Ask me how leasing, the rent ledger, maintenance and owner statements work here — maintenance tries Warranty first, on the same home record.", "chips": ["How does rent work?", "How is maintenance handled?", "What does the agent draft?"]}, "warranty": {"label": "Warranty & Service", "greet": "Hi — I'm the Warranty agent. I read this home's own record: I can walk you through troubleshooting, answer coverage from the home's program, and — signed in — open a warranty ticket on the record right from this chat. Describe the problem and I'll start.", "chips": ["Something is broken", "What does my coverage include?", "Open a warranty ticket"]}, "homerecord": {"label": "Home Record", "greet": "Hi — I'm the Home Record agent. Ask me what the record holds. Signed in, describe a problem with your home and I'll open a warranty ticket on its record.", "chips": ["What is in my home record?", "Something is broken", "How does resale sharing work?"]}, "home": {"label": "BuildToKey", "greet": "Hi — I'm the Brain, the agent that works the whole platform. Every hub has its own agent, and we all read and write the same record — ask me anything about Land, Design, Lending, Build, CFO, Permitting, Rentals or Warranty.", "chips": ["What is BuildToKey?", "How do the hubs connect?", "Where do I start?"]}};
const path=location.pathname;const hubKey=path.indexOf('/welcome')===0?'welcome':(path.indexOf('/smart-land')===0||path.indexOf('/land')===0)?'land':(path.indexOf('/studio')===0||path.indexOf('/design')===0)?'design':path.indexOf('/lending')===0?'lending':path.indexOf('/build')===0?'build':(path.indexOf('/cfo')===0||path.indexOf('/accounting')===0)?'cfo':(path.indexOf('/permitting')===0||path.indexOf('/smart-path')===0)?'permitting':path.indexOf('/rentals')===0?'rentals':path.indexOf('/warranty')===0?'warranty':path.indexOf('/home-record')===0?'homerecord':'home';
const hub=HUBS[hubKey]||HUBS.home;
const btn=document.getElementById('brainBtn'),panel=document.getElementById('brainPanel'),log=document.getElementById('brainLog'),form=document.getElementById('brainForm'),input=document.getElementById('brainInput'),chips=document.getElementById('brainChips');
document.getElementById('brainTitle').textContent='Your '+hub.label+' AI Agent';
document.getElementById('brainSub').textContent='The Brain — every hub reads the same record';
const add=(cls,text)=>{const d=document.createElement('div');d.className='bm '+cls;d.textContent=text;log.appendChild(d);log.scrollTop=log.scrollHeight;return d;};
add('bot',hub.greet);
(hub.chips||[]).forEach((c)=>{const b=document.createElement('button');b.type='button';b.className='brain-chip';b.textContent=c;b.addEventListener('click',()=>{input.value=c;form.requestSubmit();});chips.appendChild(b);});
const key=()=>{try{return localStorage.getItem('cph_key')||sessionStorage.getItem('cph_key')||'';}catch(_){return '';}};
const openPanel=()=>{panel.hidden=false;panel.scrollIntoView({block:'nearest'});input.focus();};
btn.addEventListener('click',()=>{panel.hidden=!panel.hidden;if(!panel.hidden)input.focus();});
document.querySelectorAll('[data-brain-open]').forEach((el)=>{el.addEventListener('click',(e)=>{e.preventDefault();openPanel();});});
async function guide(q){const r=await fetch('/api/v1/public/brain-chat',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({question:q,page:hubKey,path:path})});const j=await r.json();add('bot',r.ok?j.answer:(j.error||'Something went wrong — try the Contact page.'));}
async function agent(q){
  const K=key();if(!K)return false;
  const body={text:q};
  try{
    if(hubKey==='warranty'||hubKey==='homerecord'){
      const hr=await fetch('/api/v1/homes',{headers:{authorization:'Bearer '+K}});
      if(hr.ok){const hs=await hr.json();if(Array.isArray(hs)&&hs.length)body.homeId=hs[0].id;}
    }
    const r=await fetch('/api/v1/agent/command',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+K},body:JSON.stringify(body)});
    if(!r.ok)return false;
    const j=await r.json();
    if(j.reply)add('bot',j.reply);
    (j.actions||[]).forEach((a)=>{
      const pid=a&&a.result&&a.result.proposalId;
      if(pid){const d=add('bot','This change is proposed only — nothing applies until you confirm it.');const b=document.createElement('button');b.type='button';b.className='brain-chip';b.textContent='Confirm this change';b.addEventListener('click',async()=>{b.disabled=true;try{const cr=await fetch('/api/v1/agent/proposals/'+pid+'/confirm',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+key()},body:'{}'});const cj=await cr.json();add('bot',cr.ok?'Confirmed — the change is on the record now, and every hub sees it.':(cj.error||'That proposal could not be confirmed.'));}catch(_){add('bot','Could not confirm just now — open the project in the app to confirm.');}});d.appendChild(document.createElement('br'));d.appendChild(b);}
    });
    return true;
  }catch(_){return false;}
}
async function homeRecordAgent(q){
  const K=key();if(!K)return false;
  try{
    const r=await fetch('/api/v1/home-record/agent/command',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+K},body:JSON.stringify({text:q})});
    if(!r.ok)return false;
    const j=await r.json();
    if(j.reply)add('bot',j.reply);
    if(j.proposalId&&j.needsConfirmation){const d=add('bot','This is proposed only — no warranty ticket exists until you confirm it.');const b=document.createElement('button');b.type='button';b.className='brain-chip';b.textContent='Confirm — open the warranty ticket';b.addEventListener('click',async()=>{b.disabled=true;try{const cr=await fetch('/api/v1/home-record/agent/proposals/'+j.proposalId+'/confirm',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+key()},body:'{}'});const cj=await cr.json();add('bot',cr.ok?('Confirmed — '+(cj.next||'the warranty ticket is open on the record.')):(cj.error||'That proposal could not be confirmed.'));}catch(_){add('bot','Could not confirm just now — try again in a moment.');}});d.appendChild(document.createElement('br'));d.appendChild(b);}
    return true;
  }catch(_){return false;}
}
async function lendAgent(q){
  const K=key();if(!K)return false;
  try{
    const r=await fetch('/api/v1/lend/agent/command',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+K},body:JSON.stringify({text:q})});
    if(!r.ok)return false;
    const j=await r.json();
    if(j.reply)add('bot',j.reply);
    if(j.proposalId&&j.needsConfirmation){const d=add('bot','This is proposed only — nothing is saved or sent until you confirm it.');const b=document.createElement('button');b.type='button';b.className='brain-chip';b.textContent='Confirm — join the list';b.addEventListener('click',async()=>{b.disabled=true;try{const cr=await fetch('/api/v1/lend/agent/proposals/'+j.proposalId+'/confirm',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+key()},body:'{}'});const cj=await cr.json();add('bot',cr.ok?('Confirmed — '+(cj.next||'you are on the list.')):(cj.error||'That proposal could not be confirmed.'));}catch(_){add('bot','Could not confirm just now — try again in a moment.');}});d.appendChild(document.createElement('br'));d.appendChild(b);}
    return true;
  }catch(_){return false;}
}
async function welcomeAgent(q){
  const K=key();if(!K)return false;
  try{
    const r=await fetch('/api/v1/welcome/agent/command',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+K},body:JSON.stringify({text:q})});
    if(!r.ok)return false;
    const j=await r.json();
    if(j.reply)add('bot',j.reply);
    if(j.proposalId&&j.needsConfirmation){const d=add('bot','This is proposed only — no intake record exists until you confirm it.');const b=document.createElement('button');b.type='button';b.className='brain-chip';b.textContent='Confirm — start my intake';b.addEventListener('click',async()=>{b.disabled=true;try{const cr=await fetch('/api/v1/welcome/agent/proposals/'+j.proposalId+'/confirm',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+key()},body:'{}'});const cj=await cr.json();add('bot',cr.ok?('Confirmed — '+(cj.next||'your intake record is started.')):(cj.error||'That proposal could not be confirmed.'));}catch(_){add('bot','Could not confirm just now — try again in a moment.');}});d.appendChild(document.createElement('br'));d.appendChild(b);}
    return true;
  }catch(_){return false;}
}
async function buildAgent(q){
  const K=key();if(!K)return false;
  try{
    const r=await fetch('/api/v1/build/agent/command',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+K},body:JSON.stringify({text:q})});
    if(!r.ok)return false;
    const j=await r.json();
    if(j.reply)add('bot',j.reply);
    if(j.proposalId&&j.needsConfirmation){const d=add('bot','This is proposed only — the schedule does not move until you confirm it.');const b=document.createElement('button');b.type='button';b.className='brain-chip';b.textContent='Confirm — shift the schedule';b.addEventListener('click',async()=>{b.disabled=true;try{const cr=await fetch('/api/v1/build/agent/proposals/'+j.proposalId+'/confirm',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+key()},body:'{}'});const cj=await cr.json();add('bot',cr.ok?('Confirmed — '+(cj.next||'the schedule moved on the record.')):(cj.error||'That proposal could not be confirmed.'));}catch(_){add('bot','Could not confirm just now — try again in a moment.');}});d.appendChild(document.createElement('br'));d.appendChild(b);}
    return true;
  }catch(_){return false;}
}
async function permittingAgent(q){
  const K=key();if(!K)return false;
  try{
    const r=await fetch('/api/v1/permitting/agent/command',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+K},body:JSON.stringify({text:q})});
    if(!r.ok)return false;
    const j=await r.json();
    if(j.reply)add('bot',j.reply);
    if(j.proposalId&&j.needsConfirmation){const d=add('bot','This is proposed only — no message exists on the permit record until you confirm it.');const b=document.createElement('button');b.type='button';b.className='brain-chip';b.textContent='Confirm — post this message';b.addEventListener('click',async()=>{b.disabled=true;try{const cr=await fetch('/api/v1/permitting/agent/proposals/'+j.proposalId+'/confirm',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+key()},body:'{}'});const cj=await cr.json();add('bot',cr.ok?('Confirmed — '+(cj.next||'the message is on the permit record.')):(cj.error||'That proposal could not be confirmed.'));}catch(_){add('bot','Could not confirm just now — try again in a moment.');}});d.appendChild(document.createElement('br'));d.appendChild(b);}
    return true;
  }catch(_){return false;}
}
async function cfoAgent(q){
  const K=key();if(!K)return false;
  try{
    const r=await fetch('/api/v1/cfo/agent/command',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+K},body:JSON.stringify({text:q})});
    if(!r.ok)return false;
    const j=await r.json();
    if(j.reply)add('bot',j.reply);
    if(j.proposalId&&j.needsConfirmation){const d=add('bot','This is proposed only — no book entry exists until you confirm it.');const b=document.createElement('button');b.type='button';b.className='brain-chip';b.textContent='Confirm — post this entry';b.addEventListener('click',async()=>{b.disabled=true;try{const cr=await fetch('/api/v1/cfo/agent/proposals/'+j.proposalId+'/confirm',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+key()},body:'{}'});const cj=await cr.json();add('bot',cr.ok?('Confirmed — '+(cj.next||'the entry is on the books.')):(cj.error||'That proposal could not be confirmed.'));}catch(_){add('bot','Could not confirm just now — try again in a moment.');}});d.appendChild(document.createElement('br'));d.appendChild(b);}
    return true;
  }catch(_){return false;}
}
form.addEventListener('submit',async(e)=>{e.preventDefault();const q=input.value.trim();if(!q)return;add('me',q);input.value='';chips.innerHTML='';
  try{
    if(hubKey==='permitting'&&key()){if(await permittingAgent(q))return;}
    if(hubKey==='cfo'&&key()){if(await cfoAgent(q))return;}
    if(hubKey==='welcome'&&key()&&/\b(start|begin|sign me up|get started)\b/i.test(q)){if(await welcomeAgent(q))return;}
    if(hubKey==='lending'&&key()){if(await lendAgent(q))return;}
    if(hubKey==='homerecord'&&key()){if(await homeRecordAgent(q))return;}
    if(hubKey==='build'&&key()){if(await buildAgent(q))return;}
    if((hubKey==='warranty'||hubKey==='design')&&key()){if(await agent(q))return;}
    await guide(q);
  }catch(_){add('bot','I could not answer just now — please try the Contact page.');}});}
</script>`;

// ---------- Public Brain: scoped platform Q&A (no tools, no tenant data) ----------
const BRAIN_TOPICS: Array<{ re: RegExp; answer: string }> = [
  { re: /price|pricing|cost|how much|package|tier|subscription/, answer: 'Packages and what each one includes are on the Pricing page. Prices are set at launch by the company — I don’t quote figures here, and the platform itself never invents a price: every number on a project comes from the builder’s own spec sheet.' },
  { re: /land|lot|parcel|zoning|flood|setback|acre|buildable/, answer: 'Land is step one. BuildToKey checks the parcel against the county’s own records — folio, lot size, zoning, flood zone — and the municipality’s loaded rules for setbacks and buildable area, then says what can really be built there. Rules are always shown with their sources, never guessed. See the Land page for the full picture.' },
  { re: /design|render|plan|floor ?plan|studio|configur/, answer: 'In Design & Renderings you pick a plan that the fit engine has tested against your lot’s buildable envelope, see renderings of the actual design, and price every choice on one live sheet from the builder’s own numbers. The total stays blank until every line is confirmed. See the Design & Renderings page.' },
  { re: /build|construct|schedule|photo|360|proof|progress/, answer: 'During the Build, photo and 360 evidence is locked to the lot and permit and checked against the design’s element register. Verified progress moves the schedule automatically and messages the affected trades. See the Build page.' },
  { re: /account|billing|invoice|margin|budget|job cost/, answer: 'Accounting books every cost against the same price register the buyer approved — budget vs. actual in one view, an append-only price history, and the builder’s margin under the builder’s control. See the Accounting page.' },
  { re: /permit|lender|draw|loan|inspect|certificate of occupancy|\bco\b|bank/, answer: 'Permitting is its own stage: the package assembles from the city’s own checklist. For lenders, draws are checked against verified work and the frozen register — permitted square footage is locked at issuance, and the final 5% releases only with the certificate of occupancy in hand. See Permitting & Lender Proof.' },
  { re: /warrant|service|maintenance|filter|pressure wash|repair/, answer: 'After move-in, the platform registers the home’s equipment warranties at handover, runs a maintenance calendar (filters, pressure washing, sealing) with reminders, and lets the owner book plugged-in local service companies — the work is written back into the home’s record. See Warranty & Service.' },
  { re: /record|history|carfax|resale|sell my|claim/, answer: 'Every home gets a lifelong record, born the moment its price register freezes: permits, inspections, verified photos, equipment and service history. Owners can claim an existing home against county parcel records, and can share a timed, identity-free resale report generated from the verified record.' },
  { re: /sign ?up|get started|join|start|account|register/, answer: 'Use “Get started” on the Pricing page to request access. The request goes to BuildToKey platform administration’s admin-side access queue; platform administration reviews it and approves access on the admin side, and the confirmation you get on that screen names the recipient, the reviewer, the approver and what happens next, under a reference number. Homeowners, builders and lenders each get their own view of the same record.' },
  { re: /contact|human|person|call|email|phone|talk/, answer: 'You can reach the team through the Contact page — leave your name, email and what you need, and it goes straight to the team’s lead list.' },
  { re: /data|privacy|who owns|sell.*data|secure/, answer: 'Project data belongs to the project’s own people: builders keep their prices and margin, homeowners keep their home’s record. The platform’s learning uses anonymized patterns only — never a builder’s identity or prices.' },
  { re: /who|what is buildtokey|about/, answer: 'BuildToKey is one platform from land to keys: it checks the land, designs the house on the real lot, prices every choice with the builder’s own numbers, runs the build on verified proof, handles permitting and lender proof, and keeps the home’s record for life — warranty and service included.' },
  { re: /hello|hi|hey|hola/, answer: 'Hi — ask me anything about how BuildToKey works: Land, Design & Renderings, Build, Accounting, Permitting & Lender Proof, or Warranty & Service.' },
];
const BRAIN_FALLBACK = 'I answer questions about the BuildToKey platform — Land, Design & Renderings, Build, Accounting, Permitting & Lender Proof, and Warranty & Service. For anything else, the Contact page reaches the team directly.';


const PAGE_AGENT_ANSWERS: Record<string, string> = {
  welcome: 'I’m the Welcome Hub agent. Three doors: Homeowner, Builder, Lender. Tell me which one sounds like you — or what you’re trying to do — and I’ll start you through it. Say “start my intake record” with your name, your email and your door, and I create the real intake record right here — the same record the Welcome desk queue works. What you enter here is written once, on the one record every hub reads.',
  land: 'I’m the Smart Land agent. Tell me an address or folio right here in this chat and I’ll run the real parcel check against the county’s own records — Tier, zoning, flood zone, lot size, setbacks with their sources, and an honest “no source” where nothing answers. Ask me what any part of the answer means.',
  design: 'I’m the Studio Design agent. Designs are tested against your lot’s buildable envelope, and every choice is priced on one live sheet from the builder’s own numbers. Signed in on a project, I can propose a change and show its price effect — it applies only when you confirm it.',
  lending: 'I’m the Lending agent, on the BuildToKey Lending record. Answer the first question on this page and it routes your file to the loan type that fits; draws are checked against verified work, and the final 5% releases only with the certificate of occupancy. Tell me about your project and I’ll point you at the right door.',
  build: 'I’m the Build agent, and I read the real board — work orders, purchase orders and bills in the four lanes (Received, To Do, Pending Approval, Complete), with the stall watch at 15, 30 and 45 days. Signed in, ask me what jobs are stalled or what the current activity counts are and I read them off your jobs’ records; a schedule shift is proposed first and moves only when you confirm it. Signed out, I cannot see any job’s board, so I will not invent counts.',
  cfo: 'I’m your Personal CFO agent. The books read the same record the build writes: job cost against budget, bills due, and margin — no second set of numbers. Signed in, the desk on this page shows your own books.',
  permitting: 'I’m the Permitting agent, and I read the real Permitting desk — module 09’s packages: the jurisdiction’s own checklist with its source, the documents attached and missing, the engineer seal gate, open city comments and the stall watch. Signed in, ask me what your package still needs and I name the missing documents and seals from its record; a message for the permit record is proposed first and posts only when you confirm it.',
  rentals: 'I’m the Rentals agent. Leases, the append-only rent ledger, deposits under Florida law, maintenance that checks Warranty coverage first, and owner statements all live on the same home record. My desk drafts the next step — a person sends and approves.',
  warranty: 'I’m the Warranty agent, and I work on this home’s own record. Three doors: troubleshoot a problem (guided steps first), ask about coverage (answered from the home’s own program), or start a claim (filed on the record, Coverage answered at once). Signed in, describe the problem here and I’ll open the ticket on the record. The agent guides — Coverage explains and the builder decides.',
  homerecord: 'I’m the Home Record agent. The record holds the home’s permits, inspections, verified photos, equipment, warranties and service history for life. Signed in, describe a problem and I’ll propose a warranty ticket on the record — only your confirm opens it.',
  home: 'Every BuildToKey page has its own agent, and we are one Brain over one record: what the Land agent learns, the Lending, Build, CFO and Warranty agents can all see — the hubs talk through the record and its events, never around it.',
};


// Defect #27 (Adriana Ortega, Dec 11 2026; corroborated by Tyler Kruse the
// same day): a Get Started submission used to vanish into a generic thanks —
// no recipient, no reviewer, no approver, no word on what happens next. The
// receipt below is the fix, and it is the ONLY confirmation the platform
// gives for an access request: it is shown on this screen at submission and
// the same fields are stored on the lead, so the admin side reads exactly
// what the submitter was told. No confirmation is sent by email or text —
// receipts stay in the platform record (Miguel's portal-only ruling,
// Dec 1 2026, applied to the one channel a not-yet-account holder has:
// this screen + the admin queue). Approval itself happens on the admin
// side; nothing here creates an account or grants access.
export function getStartedReceipt(reference: string) {
  return {
    reference,
    status: 'pending_review',
    recipient: 'BuildToKey platform administration — the admin-side access queue',
    reviewer: 'Platform administration (admin side)',
    approver: 'Platform administration (admin side) — access is approved on the admin side, never by reply email or phone',
    nextSteps: [
      'Your request is now in the admin-side access queue under the reference above. You do not need to send anything else.',
      'Platform administration reviews the request and approves or declines it on the admin side.',
      'If approved, an account is created for the work email on this request and you sign in at buildtokey.com with that email. A Data Is Money login does not carry over.',
      'Any role window you asked for (for example property management / rentals) opens only after that approval — before approval there is no portal access to test with.',
    ],
    confirmation: 'Shown on this screen only, under the reference above — no confirmation is sent by email or text for an access request.',
  };
}

export function brainAnswer(raw: unknown, page?: unknown): string {

  const q = String(raw ?? '').slice(0, 500).trim();
  if (!q) return 'Ask me anything about how BuildToKey works.';
  const hubKey = typeof page === 'string' && PAGE_AGENT_ANSWERS[page] ? page : '';
  if (/\b(talk together|same record|one record|hubs connect|connected)\b/i.test(q)) return PAGE_AGENT_ANSWERS.home;
  if (hubKey && /\b(agent|what can you do|who are you|help me|talk)\b/i.test(q)) return PAGE_AGENT_ANSWERS[hubKey];
  if (hubKey === 'warranty' && /\b(broken|leak|not working|claim|ticket|troubleshoot|coverage|covered)\b/i.test(q)) return PAGE_AGENT_ANSWERS.warranty;
  // Public guide never takes personal details in chat — send those to Contact.
  if (/[^\s@]+@[^\s@]+\.[^\s@]+/.test(q) || /(\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}/.test(q))
    return 'Please don’t put personal details in this chat — the Contact page is the safe way to reach the team, and they’ll come back to you directly.';
  const t = q.toLowerCase();
  for (const topic of BRAIN_TOPICS) if (topic.re.test(t)) return topic.answer;
  return BRAIN_FALLBACK;
}

export function renderSite(db: any, mode: string, page: SitePage): string {
  const cfg = siteConfig(db);
  const priv = mode !== 'public';
  const price = (t: string) => t === 'free' ? 'Free' : cfg.tiers?.[t]?.offered === false ? `<small>${esc(cfg.tiers[t].note ?? 'Coming soon')}</small>` : cfg.tiers?.[t]?.monthlyCents != null ? `$${Math.round(cfg.tiers[t].monthlyCents / 100).toLocaleString('en-US')}<small>/month</small>` : '<small>Price at launch</small>';
  const storage = (t: string) => cfg.tiers?.[t]?.includedGb != null ? `${cfg.tiers[t].includedGb} GB storage included` : 'Storage included — amount at launch';

  const leadForm = (id: string, withTier: boolean, msgPlaceholder: string) => `<form id="${id}" class="form"><input name="name" placeholder="Your name" required><input name="email" type="email" placeholder="Email" required><input name="company" placeholder="Company">${withTier ? `<select name="tier">${TIERS.map((t) => `<option value="${t}">${TIER_LABEL[t]}</option>`).join('')}</select>` : `<input type="hidden" name="tier" value="free">`}<textarea name="message" placeholder="${msgPlaceholder}"></textarea><button class="btn pri" type="submit">${withTier ? 'Request access' : 'Send to the team'}</button><p id="${id}m" role="status"></p></form>`;
  const leadScript = (id: string, okMsg: string) => `<script>{const f=document.getElementById('${id}');f.addEventListener('submit',async(e)=>{e.preventDefault();const d=Object.fromEntries(new FormData(f));const r=await fetch('/api/v1/public/checkout-intent',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(d)});const j=await r.json();document.getElementById('${id}m').textContent=r.ok?'${okMsg}':(j.error||'Something went wrong');});}</script>`;
  // Defect #27: the Get Started form renders the structured receipt the API
  // returns — reference, recipient, reviewer, approver, next steps — instead
  // of the old generic one-line thanks.
  const getStartedScript = (id: string) => `<script>{const f=document.getElementById('${id}');f.addEventListener('submit',async(e)=>{e.preventDefault();const d=Object.fromEntries(new FormData(f));const r=await fetch('/api/v1/public/checkout-intent',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(d)});const j=await r.json();const m=document.getElementById('${id}m');if(!r.ok||!j.receipt){m.textContent=j.error||'Something went wrong';return;}const rc=j.receipt;m.textContent='';const lines=['Request received — reference '+rc.reference,'Goes to: '+rc.recipient,'Reviewed by: '+rc.reviewer,'Approved by: '+rc.approver,'What happens next:'].concat(rc.nextSteps.map((s,i)=>(i+1)+'. '+s)).concat([rc.confirmation]);for(const line of lines){const p=document.createElement('span');p.textContent=line;p.style.display='block';m.appendChild(p);}});}</script>`;

  const areaTiles = `<div class="tiles">${AREAS.map((a) => `<a class="tile" href="${a.path}"><span class="tile-art" style="background:${a.grad}">${iconSvg(a.icon)}</span><span class="tile-body"><strong>${esc(a.tab)}</strong><span>${esc(a.points[0][0])} — ${esc(a.points[0][1].split('.')[0].toLowerCase())}.</span></span></a>`).join('')}</div>`;

  // Home page, top (Miguel's spec, Nov 30 2026): the six areas as small rounded
  // LAVENDER panels in one row across the top — a photo inside each panel, the
  // area name in bold and one line under it. Each panel opens its full area.
  // The squares carry the FULL hub strip (Miguel, Dec 1 2026): Welcome Hub
  // first (his front-door photo, opens /app), then Smart Land, Studio
  // Design, Lending Hub (the bank photo, opens /lending — the standalone
  // front, since Miguel's Dec 3 2026 screenshot ruling), Build, Your Personal
  // CFO, Permitting, Warranty & Service — the same eight hubs, in the same
  // order, as the tab strip above. The six area panels keep their own
  // photos and lines; the two hub tiles reuse copy already on this page.
  const hubTile = (href: string, img: string, label: string, line: string) => `<a class="panel" href="${href}"><span class="panel-img"><img src="${img}" alt="${esc(label)}" loading="lazy"></span><strong>${esc(label)}</strong><span>${esc(line)}</span></a>`;
  const areaPanel = (a: (typeof AREAS)[number]) => `<a class="panel" href="${a.path}"><span class="panel-img"><img src="${a.img}" alt="${esc(PANEL_LABEL[a.key])}" loading="lazy"></span><strong>${esc(PANEL_LABEL[a.key])}</strong><span>${esc(a.line)}</span>${a.tagline ? `<span class="panel-tag">${esc(a.tagline)}</span>` : ''}</a>`;
  const lavenderPanels = `<div class="panels">${hubTile('/welcome', '/assets/tab-welcome-umbrella.jpg', 'Welcome Hub', 'Open your account — everything about your home, from day one.')}${AREAS.map((a) => areaPanel(a.key === 'land' ? { ...a, path: '/smart-land' } : a) + (a.key === 'design' ? hubTile('/lending', '/assets/tab-lending.jpg', 'Lending Hub', 'Draws released against verified work, with the schedule and the reasons in plain view.') : '')).join('')}</div>`;

  // HYBRID FRONT PAGE (Miguel's ruling, Dec 4 2026 — "one door, six
  // stages"): the home page stops opening with the nine-hub catalogue.
  // The first screen is ONE door — the headline and the land check, which
  // is the same live parcel check the /land page runs (same form ids, same
  // parcelScript, wired at the end of this renderer). Below it, the nine
  // hubs are grouped into the six stages of one build, each stage linking
  // to its real hub pages; the full nine-tile catalogue lives on the
  // Platform page (/platform) exactly as it stood. Welcome is no longer a
  // public hub card on the home page — it is the signed-in dashboard.
  const hbCheck = `<div class="hb-check" id="check"><p class="hb-check-label">Start where every build starts — the land</p><form id="pcForm" class="pc-form hb-form"><input id="pcInput" maxlength="120" placeholder="Street address — or a folio / parcel number…" autocomplete="off" aria-label="Address or folio number"><button class="btn pri" type="submit">Check your land — free</button></form><ul class="hb-returns"><li>Flood zone &amp; elevation</li><li>Zoning &amp; setbacks</li><li>Liens &amp; code-enforcement flags</li><li>A buildability verdict that becomes Stage 1 of the record</li></ul><p class="pc-note">Every fact names its source. Where no source exists yet, the report says “no source” — we never guess a rule.</p></div>`;
  const HB_STAGES: Array<{ n: string; name: string; line: string; links: Array<[string, string]> }> = [
    { n: '1', name: 'Land', line: 'Know what a lot allows — zoning, flood, setbacks, liens — before you spend a dollar on it.', links: [['Smart Land', '/smart-land'], ['The full parcel check', '/land']] },
    { n: '2', name: 'Plan & Permit', line: 'Design the house on the real lot, then the permit package. Permits and the draw schedule live in Permitting — the draw hub.', links: [['Studio Design', '/design'], ['Permitting — permits & the draw schedule', '/permitting']] },
    { n: '3', name: 'Money', line: 'The loan and the books on the same record: lending routes the loan, the CFO books track every dollar.', links: [['Lending Hub', '/lending'], ['Your Personal CFO', '/cfo']] },
    { n: '4', name: 'Build', line: 'The build itself — schedule, 360° walk-through verification, and a punch list the crew works the next day.', links: [['Build', '/build']] },
    { n: '5', name: 'Rent', line: 'Property Management · AI Rentals — leasing, the rent ledger and the resident record, on the same home record.', links: [['Property Management · AI Rentals', '/rentals']] },
    { n: '6', name: 'Own', line: 'Warranty & Service and the Home Record — the home’s whole history, kept for life.', links: [['Warranty & Service', '/warranty-service'], ['Home Record', '/home-record']] },
  ];
  const hbJourney = `<div class="hb-stages">${HB_STAGES.map((s) => `<div class="hb-stage"><span class="hb-num">${s.n}</span><div class="hb-stage-body"><h3>${esc(s.name)}</h3><p>${esc(s.line)}</p><p class="hb-links">${s.links.map(([label, href]) => `<a href="${href}">${esc(label)} →</a>`).join(' ')}</p></div></div>`).join('')}</div>`;
  const hbProof = `<div class="hb-proof-grid"><div><h2 class="band-h">Why lenders trust it</h2><p class="lede">Draws move only on work that is proven on site. Before any draw, the system searches for liens and code-enforcement items — the property must be clean before money goes out — and the lender sees every line item on the same record the homeowner sees.</p><div class="hb-stats"><div class="hb-stat"><strong>360°</strong><span>walk-through verification of the work itself</span></div><div class="hb-stat"><strong>1</strong><span>record for the whole build, land to key</span></div><div class="hb-stat"><strong>Every draw</strong><span>lien &amp; code-enforcement search before release</span></div><div class="hb-stat"><strong>Same numbers</strong><span>for the lender and the homeowner</span></div></div></div><div class="hb-pkg"><p class="hb-pkg-tag">Sample — a verified draw package</p><h3>What the lender receives</h3><ul class="hb-pkg-rows"><li><span>Draw request</span><strong>From the job’s own record</strong></li><li><span>360° walk-through</span><strong>Verified against the plan</strong></li><li><span>Lien &amp; code-enforcement search</span><strong>Run before any release</strong></li><li><span>Release</span><strong>Against verified work only</strong></li></ul><p class="hb-pkg-note">Sample package — the format a lender receives. The figures on a real package come from that job’s own record; nothing here is a real job’s numbers.</p><img class="hb-pkg-img" src="/assets/build.jpg" alt="A BuildToKey home under construction — framing stage" loading="lazy"></div></div>`;
  // Home-only styles (the hybrid rides its own style block, like every
  // standalone front — the shared stylesheet stays byte-identical).
  const hbStyle = `<style>
.hb-nav a{font-weight:600}
.hb-hero{display:grid;grid-template-columns:1.05fr .95fr;gap:34px;align-items:center;max-width:1480px;margin:0 auto;padding:44px max(5vw,16px) 30px}
.hb-kicker{color:var(--teal);font-weight:700;font-size:13.5px;letter-spacing:.08em;text-transform:uppercase;margin:0 0 12px}
.hb-hero h1{font-size:clamp(38px,4.6vw,58px);line-height:1.06;margin:0 0 14px}
.hb-lede{color:var(--mute);font-size:18.5px;max-width:56ch;margin:0 0 22px}
.hb-check{background:var(--surface);border:1px solid var(--line);border-radius:16px;padding:20px 22px}
.hb-check-label{font-family:Sora,Inter,system-ui,sans-serif;font-weight:700;font-size:19px;margin:0 0 12px}
.hb-form{max-width:none;margin-top:0}
.hb-returns{list-style:none;margin:16px 0 0;padding:0;display:grid;gap:7px}
.hb-returns li{color:var(--mute);font-size:15px;padding-left:24px;position:relative}
.hb-returns li::before{content:"✓";position:absolute;left:0;color:var(--gold);font-weight:800}
.hb-alt{margin:16px 0 0;color:var(--mute)}
.hb-alt a{color:var(--teal);font-weight:700}
.hb-trust{margin:10px 0 0;color:var(--mute);font-size:14.5px}
.hb-photo{position:relative;border-radius:18px;overflow:hidden;border:1px solid var(--line)}
.hb-photo img{width:100%;height:100%;min-height:340px;object-fit:cover;display:block}
.hb-record{margin-top:12px;background:#42566A;border:1px solid var(--line);border-radius:14px;padding:14px 18px}
.hb-record p{margin:0 0 8px;font-weight:700;font-size:13px;letter-spacing:.06em;text-transform:uppercase;color:var(--gold)}
.hb-record ol{list-style:none;margin:0;padding:0;display:grid;gap:5px}
.hb-record li{display:flex;justify-content:space-between;gap:12px;font-size:15px}
.hb-record li span:last-child{color:var(--teal);font-weight:700}
.hb-record li.dim{color:var(--mute)}
.hb-record li.dim span:last-child{color:var(--mute);font-weight:600}
.hb-photo{aspect-ratio:5/4;background:#42566A}
.hb-photo video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;display:block}
.hb-photo .keystill{position:absolute;inset:0;width:100%;height:100%;min-height:0;object-fit:cover;display:block;opacity:0;transition:opacity 1.6s ease-in-out}
.hb-photo .keystill.on{opacity:1}
.hb-record{z-index:6}
.hb-record li.act span:last-child{color:var(--gold);font-weight:700}
.panel-bar{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:12px;flex-wrap:wrap}
.stage-name{font-size:.9rem;font-weight:700;color:var(--ink)}
.stage-name small{display:block;font-weight:500;color:var(--mute);font-size:.78rem}
.replay{display:inline-flex;align-items:center;gap:8px;background:transparent;color:var(--ink);border:1.5px solid var(--line);border-radius:999px;font-size:.88rem;font-weight:700;padding:9px 18px;cursor:pointer;min-height:2.5rem}
.replay:hover{background:rgba(255,255,255,.14)}
.hb-stages{display:grid;gap:12px;max-width:980px}
.hb-stage{display:flex;gap:16px;background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:16px 20px;align-items:flex-start}
.hb-num{flex:0 0 auto;width:38px;height:38px;border-radius:50%;background:var(--gold);color:#42566A;font-family:Sora,Inter,system-ui,sans-serif;font-weight:800;font-size:18px;display:flex;align-items:center;justify-content:center}
.hb-stage-body h3{margin:0 0 4px;font-size:19px}
.hb-stage-body p{margin:0;color:var(--mute)}
.hb-links{margin-top:8px !important;display:flex;gap:18px;flex-wrap:wrap}
.hb-links a{color:var(--teal);font-weight:700;text-decoration:none}
.hb-links a:hover{color:var(--gold)}
.hb-proof-grid{display:grid;grid-template-columns:1.05fr .95fr;gap:30px;align-items:start}
.hb-stats{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:20px}
.hb-stat{background:var(--surface);border:1px solid var(--line);border-radius:12px;padding:14px 16px}
.hb-stat strong{display:block;font-family:Sora,Inter,system-ui,sans-serif;font-size:21px;color:var(--gold)}
.hb-stat span{color:var(--mute);font-size:14.5px}
.hb-pkg{background:var(--surface);border:1px solid var(--line);border-radius:16px;padding:20px 22px}
.hb-pkg-tag{margin:0 0 6px;color:var(--gold);font-weight:700;font-size:12.5px;letter-spacing:.07em;text-transform:uppercase}
.hb-pkg h3{margin:0 0 12px;font-size:20px}
.hb-pkg-rows{list-style:none;margin:0;padding:0;display:grid}
.hb-pkg-rows li{display:flex;justify-content:space-between;gap:14px;padding:9px 0;border-top:1px solid var(--line);font-size:15px}
.hb-pkg-rows li span{color:var(--mute)}
.hb-pkg-rows li strong{color:var(--teal);text-align:right}
.hb-pkg-note{color:var(--mute);font-size:13.5px;margin:12px 0 0}
.hb-pkg-img{width:100%;border-radius:12px;margin-top:14px;display:block}
.hb-hero .pc-out{grid-column:1 / -1}
.pc-out.wide{max-width:1360px}
@media (max-width:920px){.hb-hero{grid-template-columns:1fr;padding-top:30px}.hb-proof-grid{grid-template-columns:1fr}.hb-photo img{min-height:240px}.hb-photo{aspect-ratio:16/10}}
@media (max-width:560px){.hb-record li{font-size:13.5px}.hb-record{padding:12px 14px}}
</style>`;

  // Land front door (Miguel, Nov 30 2026): ONE box — an address OR a folio /
  // parcel number, full or partial — runs the parcel check and returns the
  // property's full picture. Facts name their source; a fact with no source
  // says "no source" — never a guess.
  // Smart Land Phase 0 (Dec 1 2026): the form lives INSIDE the Land hero, so
  // the search is on the first phone screen instead of ~800px down the page.
  // SIMPLE FIRST (Miguel, Dec 20 2026 — CARD 2026-12-20-1631): the hero
  // carries one headline, one line and the one action. The full coverage
  // explanation moved below the check, where it renders after the
  // engagement point (see parcelCoverageNote, placed under pcOut).
  const parcelCheck = `<div class="hero-check" id="check"><h2>Check a parcel</h2><p>Enter a street address <strong>or</strong> a folio / parcel number — the check runs against the county’s own records and returns zoning, flood, lot size, and what can really be built there.</p><form id="pcForm" class="pc-form"><input id="pcInput" maxlength="120" placeholder="4422 W Euclid Ave — or a folio number…" autocomplete="off" aria-label="Address or folio number"><button class="btn pri" type="submit">Check this parcel</button></form><p class="pc-note">Start typing and your address finds itself — pick it from the list. Every fact names its source; where no source exists yet, the report says “no source” — we never guess a rule.</p></div><div id="pcOut" class="pc-out" hidden></div><p class="pc-coverage">How the coverage works: the live check covers every Florida county for the parcel itself — the county property appraisers’ own records, with Hillsborough and Pasco wired to the appraiser directly and the Florida Department of Revenue’s statewide cadastral covering the rest — and FEMA flood zones nationwide. Zoning and the cited rule packs are loaded county by county and city by city, and say so where they are not in yet.</p>`;
  // Smart Land map-layout styles ride ONLY on /land (injected with
  // parcelScript below) — the shared stylesheet stays byte-identical so the
  // locked public home page (Gate 4) does not move.
  const landMapStyle = `<style>.pc-out.wide{max-width:1360px}
.hero-check:has(.pc-out.wide){max-width:1360px}
.sl-wrap{display:grid;grid-template-columns:250px minmax(0,1fr) 410px;gap:18px;align-items:start}
.sl-layers{background:var(--surface);border:1px solid var(--line);border-radius:12px;padding:14px 16px}
.sl-layers h4{margin:0 0 6px;color:var(--teal);font-size:14px;text-transform:uppercase;letter-spacing:.06em}
.sl-layer{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:8px 0;border-top:1px solid var(--line)}
.sl-layer .sl-name{font-weight:600;font-size:14.5px;line-height:1.3}
.sl-layer .sl-val{display:block;font-weight:500;color:var(--mute);font-size:12.5px}
.sl-layer input{width:19px;height:19px;accent-color:var(--teal);flex:0 0 auto;cursor:pointer}
.sl-nosrc{font-size:12px;font-weight:700;color:#9a6a12;white-space:nowrap}
.sl-note{color:var(--mute);font-size:12.5px;line-height:1.45;margin:12px 0 0}
.sl-mapbox{min-width:0}
.sl-mapbox svg{width:100%;height:auto;display:block;background:#edf3f0;border:1px solid var(--line);border-radius:12px}
.sl-mapwrap{position:relative;border:1px solid var(--line);border-radius:12px;overflow:hidden;background:#e9efec}
.sl-mapwrap canvas{display:block;width:100%;height:auto;touch-action:none;cursor:grab}
.sl-mapwrap canvas:active{cursor:grabbing}
.sl-mapctl{position:absolute;top:10px;right:10px;display:flex;flex-direction:column;gap:6px;align-items:flex-end}
.sl-mapctl button{min-width:36px;height:36px;padding:0 8px;border-radius:9px;border:1px solid var(--line);background:#fff;font-size:19px;font-weight:700;color:var(--teal);cursor:pointer;line-height:1;box-shadow:0 2px 8px rgba(14,47,54,.18)}
.sl-mapmsg{position:absolute;left:10px;bottom:10px;max-width:82%;background:rgba(255,255,255,.94);border:1px solid var(--line);border-radius:8px;padding:5px 11px;font-size:12.5px;color:var(--mute);line-height:1.4}
.sl-nomap{border:1.5px dashed var(--line);border-radius:12px;padding:22px;color:var(--mute);background:var(--surface);font-size:15px;line-height:1.5}
.sl-chips{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}
.sl-chip{background:rgba(233,209,147,.16);border:1px solid var(--line);border-radius:999px;padding:3px 11px;font-size:13px;font-weight:600;color:var(--teal)}
.sl-cap{color:var(--mute);font-size:12.5px;margin:8px 0 0}
.sl-card{min-width:0}
@media (max-width:1180px){.sl-wrap{grid-template-columns:215px minmax(0,1fr) 340px}}
@media (max-width:920px){.sl-wrap{grid-template-columns:1fr}}</style>`;
  // Smart Land front styles (Miguel, Dec 3 2026 — the approved combined
  // layout): ride ONLY on /land, with landMapStyle — the shared stylesheet
  // stays untouched so the locked public pages do not move.
  const slFrontStyle = `<style>.slf-subnav{display:flex;justify-content:space-between;align-items:center;gap:14px;flex-wrap:wrap;padding:12px max(5vw,16px);background:var(--surface);border-bottom:1px solid var(--line)}
.slf-brand{font-weight:800;font-size:19px;color:var(--ink);text-decoration:none}.slf-brand small{display:block;font-size:12px;color:var(--teal);font-weight:600}
.slf-logo{width:42px;height:42px;border-radius:50%;object-fit:cover;vertical-align:-13px;margin-right:9px}
.slf-links{display:flex;gap:16px;flex-wrap:wrap}.slf-links a{color:var(--ink);text-decoration:none;font-weight:600;font-size:14.5px}.slf-links a:hover{color:var(--gold)}
.slf-doors{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.slf-hero{position:relative;overflow:hidden;background:#F6F3EC!important;color:#26333F}
.slf-eyebrow{font-weight:700;color:#A8873A;letter-spacing:.18em;text-transform:uppercase;font-size:12.5px;margin:0 0 14px}
.slf-hero h1{color:#22303C;font-size:clamp(44px,5.6vw,74px)}
.slf-hero .key-gold{color:#C29B3C}
.slf-btns{display:flex;gap:12px;flex-wrap:wrap;margin:24px 0 0}
.slf-btn-gold{background:var(--gold);color:#33424F;font-weight:800;padding:14px 28px;border-radius:10px;text-decoration:none;font-size:16.5px;box-shadow:0 4px 14px rgba(194,155,60,.35)}
.slf-btn-line{border:1.5px solid #42566A;color:#33424F;padding:13px 24px;border-radius:10px;text-decoration:none;font-weight:700;font-size:16.5px}
.slf-cluster{position:relative}
.slf-vcard{background:#fff;color:#33424F;border:1px solid #E4DFD2;border-radius:16px;padding:20px;box-shadow:0 18px 44px rgba(38,51,63,.18)}
.slf-vcard h3{margin:0 0 2px;font-size:18px;color:#26333F}
.slf-vkick{margin:0 0 6px;font-size:11.5px;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:#A8873A}
.slf-vcard .slf-grid span{color:#71808A}.slf-vcard .slf-grid b{color:#26333F}.slf-vcard .slf-verdict{color:#A8873A}.slf-vcard .slf-src{color:#71808A}.slf-vcard .slf-folio{color:#71808A}
.slf-cluster .slf-float-tier{top:-24px;bottom:auto;right:-10px}
.slf-cluster .slf-float-per{left:-14px;bottom:30px}
.slf-cardrow{max-width:1180px;margin-top:32px}
.slf-topo{position:absolute;inset:0;width:100%;height:100%}
.slf-heroinner{position:relative;z-index:1}
.slf-herogrid{display:grid;grid-template-columns:1.05fr .95fr;gap:26px;align-items:start;max-width:1180px}
.slf-checks{list-style:none;margin:16px 0;padding:0;display:flex;flex-direction:column;gap:7px;font-weight:600;font-size:16.5px;color:#33424F}
.slf-checks li::before{content:'✓ ';color:#C29B3C;font-weight:800}
.slf-herocopy{color:#4A5A67;max-width:54ch;font-size:16.5px}
.slf-hero .hero-check h2{color:#26333F}.slf-hero .hero-check>p{color:#4A5A67}.slf-hero .hero-check .pc-note{color:#5A6B76}.slf-hero .pc-coverage{color:#4A5A67}
.slf-card{background:#F7F4EC;color:#33424F;border-radius:14px;padding:18px;box-shadow:0 10px 30px rgba(20,35,45,.35)}
.slf-cardh{margin:0 0 4px;font-size:19px;color:#33424F}
.slf-lab{display:block;font-size:12px;font-weight:700;letter-spacing:.05em;text-transform:uppercase;color:#71808A;margin:11px 0 4px}
.slf-field{width:100%;border:1.5px solid #B9C2C9;border-radius:10px;padding:12px;font-size:15px;color:#33424F;background:#fff;font-family:inherit}
.slf-go{width:100%;margin-top:15px;background:var(--gold);color:#33424F;border:0;border-radius:10px;padding:14px;font-weight:800;font-size:16px;cursor:pointer;font-family:inherit}
.slf-note{font-size:12px;color:#71808A;text-align:center;margin:9px 0 0}
.slf-panelwrap{position:relative;max-width:1180px}
.slf-panel{display:grid;grid-template-columns:170px 1fr;gap:12px;background:var(--deep);border:1px solid var(--line);border-radius:14px;padding:14px}
.slf-layers h4{margin:0 0 6px;color:var(--teal);font-size:12px;text-transform:uppercase;letter-spacing:.08em}
.slf-layers ul{list-style:none;margin:0;padding:0;font-size:13.5px;line-height:2}
.slf-layers li span{color:var(--gold);font-weight:800;float:right}
.slf-sitecard{background:rgba(255,255,255,.08);border-radius:10px;padding:12px 14px;min-width:0}
.slf-sitecard h3{margin:0 0 2px;font-size:16.5px}
.slf-folio{margin:0 0 10px;color:var(--mute);font-size:12.5px}
.slf-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px 16px;font-size:13px}
.slf-grid span{color:var(--mute)}.slf-grid b{display:block;color:var(--ink);font-size:14.5px}
.slf-verdict{color:var(--gold)}
.slf-src{margin:10px 0 0;color:var(--mute);font-size:12px}
.slf-float-per{position:absolute;left:-10px;bottom:42px;background:#F7F4EC;color:#33424F;border-radius:10px;padding:8px 12px;font-size:12.5px;font-weight:600;box-shadow:0 6px 18px rgba(20,35,45,.35);line-height:1.3}
.slf-float-per b{display:block;font-size:16px}
.slf-float-tier{position:absolute;right:-8px;bottom:-14px;width:88px;height:88px;border-radius:50%;background:var(--gold);color:#33424F;display:flex;flex-direction:column;align-items:center;justify-content:center;font-weight:800;font-size:15px;box-shadow:0 6px 18px rgba(20,35,45,.35)}
.slf-float-tier small{font-size:10px;font-weight:600}
.slf-proof{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:28px;font-size:12.5px;color:var(--mute);max-width:1180px}
.slf-pchip{border:1px solid var(--line);border-radius:999px;padding:5px 11px;color:var(--ink)}
.slf-short{margin-top:16px;background:rgba(0,0,0,.16);border-radius:12px;padding:13px 15px;font-size:14px;line-height:1.55;max-width:1180px}
@media (max-width:920px){.slf-herogrid{grid-template-columns:1fr}.slf-panel{grid-template-columns:1fr}}
@media (max-width:760px){.slf-float-per,.slf-float-tier{position:static;margin:10px 8px 0 0}.slf-float-tier{display:inline-flex}}</style>`;
  // The hero selector card's one job: hand the typed address to the live
  // parcel check below (pcForm) and run it — the check flow itself is
  // parcelScript's, untouched.
  const slFrontScript = `<script>
{const f=document.getElementById('slAddrForm');if(f){f.addEventListener('submit',function(e){e.preventDefault();const v=document.getElementById('slAddr').value.trim();const inp=document.getElementById('pcInput');const form=document.getElementById('pcForm');const chk=document.getElementById('check');if(chk)chk.scrollIntoView({behavior:'smooth',block:'start'});if(inp&&form){if(v)inp.value=v;if(form.requestSubmit)form.requestSubmit();else form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));if(!v)inp.focus();}});}}
{const g=document.getElementById('slGoCheck');if(g){g.addEventListener('click',function(){setTimeout(function(){const a=document.getElementById('slAddr');if(a)a.focus({preventScroll:true});},450);});}}
</script>`;
  const parcelScript = `<script>
{const form=document.getElementById('pcForm'),input=document.getElementById('pcInput'),out=document.getElementById('pcOut');
const el=(tag,text,cls)=>{const d=document.createElement(tag);if(text!=null)d.textContent=text;if(cls)d.className=cls;return d;};
const NS='http://www.w3.org/2000/svg';
const sel=(tag,attrs)=>{const d=document.createElementNS(NS,tag);for(const k in attrs)d.setAttribute(k,attrs[k]);return d;};
// Zoning fill colors by district family. The color names THIS parcel's
// district only — neighboring parcels are never drawn (no source has them).
const zColor=(code)=>{const c=String(code||'').toUpperCase();
  if(/^A(G|R|-)/.test(c))return '#8fbf6f';
  if(c==='PD')return '#5aa7a0';
  if(/^RM/.test(c))return '#f0a24a';
  if(/^RS|^RE|^R[0-9]|^R-/.test(c))return '#58b368';
  if(/^C|^OP|^O-/.test(c))return '#e0655f';
  if(/^IG|^M-|^LI|^HI|^IND/.test(c))return '#9a86c8';
  return '#7fb3c8';};
// Layers that start ON in the panel; the rest start off and add their chip
// when switched on. A layer with no source never gets a toggle at all.
const ONBY={zoning:1,flood:1,future_land_use:1,rules:1};
// ---------- The map: a real street map + the county's parcel fabric ----------
// Web-Mercator canvas map. Street tiles ride the platform's own /tiles
// proxy (same origin — no outside script or tile host is ever contacted by
// the browser). Parcels and layer polygons come from /api/v1/public/
// map-parcels and map-layer — the same county/FEMA sources as the check
// above, asked for the visible area instead of one point. Clicking any
// parcel runs the full check on it. A layer whose source returns nothing
// is not drawn, and the panel keeps its honest "no source" state.
const MERC={size:function(z){return 256*Math.pow(2,z);},
x:function(lon,z){return (lon+180)/360*MERC.size(z);},
y:function(lat,z){const s=Math.sin(lat*Math.PI/180);return (0.5-Math.log((1+s)/(1-s))/(4*Math.PI))*MERC.size(z);},
lon:function(x,z){return x/MERC.size(z)*360-180;},
lat:function(y,z){const n=Math.PI-2*Math.PI*y/MERC.size(z);return 180/Math.PI*Math.atan(0.5*(Math.exp(n)-Math.exp(-n)));}};
const hexA=(hex,a)=>{const n=parseInt(hex.slice(1),16);return 'rgba('+((n>>16)&255)+','+((n>>8)&255)+','+(n&255)+','+a+')';};
const LSTYLE={future_land_use:{fill:'rgba(122,90,200,0.15)',stroke:'rgba(122,90,200,0.55)'},flood:{fill:'rgba(29,111,184,0.20)',stroke:'rgba(29,111,184,0.85)'},water_service:{fill:'rgba(14,124,134,0.10)',stroke:'rgba(14,124,134,0.65)'},sewer_service:{fill:'rgba(146,110,32,0.10)',stroke:'rgba(146,110,32,0.65)'}};
const POLYKEYS=['future_land_use','zoning','flood','water_service','sewer_service'];
const createMap=(j,states,box)=>{
  box.textContent='';
  const wrapEl=el('div',null,'sl-mapwrap');
  const canvas=document.createElement('canvas');
  wrapEl.appendChild(canvas);
  const ctl=el('div',null,'sl-mapctl');
  const bIn=el('button','+');bIn.type='button';bIn.setAttribute('aria-label','Zoom in');
  const bOut=el('button','-');bOut.type='button';bOut.setAttribute('aria-label','Zoom out');
  const bFit=el('button','Fit');bFit.type='button';bFit.setAttribute('aria-label','Fit the checked parcel');
  bFit.style.fontSize='12px';bFit.style.width='44px';
  ctl.appendChild(bIn);ctl.appendChild(bOut);ctl.appendChild(bFit);wrapEl.appendChild(ctl);
  const msg=el('div','Loading the map…','sl-mapmsg');wrapEl.appendChild(msg);
  box.appendChild(wrapEl);
  const chips=el('div',null,'sl-chips');box.appendChild(chips);
  const cap=el('p','','sl-cap');box.appendChild(cap);
  const buildChips=()=>{chips.textContent='';for(const ly of (j.map&&j.map.layers)||[]){if(states[ly.key]&&ly.state==='data'&&ly.value)chips.appendChild(el('span',ly.label+': '+ly.value,'sl-chip'));}};
  buildChips();
  const dpr=Math.min(window.devicePixelRatio||1,2);
  let W=wrapEl.clientWidth||680; if(W<300)W=680;
  let H=Math.max(380,Math.min(560,Math.round(W*0.76)));
  canvas.width=W*dpr;canvas.height=H*dpr;canvas.style.aspectRatio=W+' / '+H;
  const ctx=canvas.getContext('2d');ctx.setTransform(dpr,0,0,dpr,0,0);
  const ring=(j.map&&j.map.geometry&&j.map.geometry.coordinates&&j.map.geometry.coordinates[0])||null;
  const center0=(j.map&&j.map.center)||(ring?{lon:ring[0][0],lat:ring[0][1]}:null);
  const view={cx:0,cy:0,z:17};
  const px=(lon)=>MERC.x(lon,view.z)-view.cx+W/2;
  const py=(lat)=>MERC.y(lat,view.z)-view.cy+H/2;
  const toLon=(sx)=>MERC.lon(view.cx+(sx-W/2),view.z);
  const toLat=(sy)=>MERC.lat(view.cy+(sy-H/2),view.z);
  const viewBBox=()=>{let w=toLon(-W*0.12),e=toLon(W*1.12),n=toLat(-H*0.12),s=toLat(H*1.12);
    if(e-w>0.28){const c=(w+e)/2;w=c-0.14;e=c+0.14;} if(n-s>0.28){const c=(n+s)/2;n=c+0.14;s=c-0.14;}
    return {west:w,south:s,east:e,north:n};};
  const fitView=()=>{ if(!ring||!ring.length){ if(center0){view.z=16;view.cx=MERC.x(center0.lon,view.z);view.cy=MERC.y(center0.lat,view.z);} return; }
    let mnx=1e18,mxx=-1e18,mny=1e18,mxy=-1e18;
    for(const p of ring){if(p[0]<mnx)mnx=p[0];if(p[0]>mxx)mxx=p[0];if(p[1]<mny)mny=p[1];if(p[1]>mxy)mxy=p[1];}
    view.z=13;
    for(let z=19;z>=13;z--){const sx=MERC.x(mxx,z)-MERC.x(mnx,z),sy=MERC.y(mny,z)-MERC.y(mxy,z); if(sx<=W*0.5&&sy<=H*0.5){view.z=z;break;} view.z=z;}
    view.cx=MERC.x((mnx+mxx)/2,view.z);view.cy=MERC.y((mny+mxy)/2,view.z); };
  // ----- tiles (same-origin proxy) -----
  const tileCache={};
  const drawTiles=()=>{const z=view.z,ts=256;
    const x0=Math.floor((view.cx-W/2)/ts),x1=Math.floor((view.cx+W/2)/ts),y0=Math.floor((view.cy-H/2)/ts),y1=Math.floor((view.cy+H/2)/ts);
    const maxT=Math.pow(2,z)-1;
    for(let tx=x0;tx<=x1;tx++)for(let ty=y0;ty<=y1;ty++){ if(tx<0||ty<0||tx>maxT||ty>maxT)continue;
      const key=z+'/'+tx+'/'+ty;let img=tileCache[key];
      if(!img){img=new Image();img.onload=()=>draw();img.onerror=()=>{img._err=1;};img.src='/tiles/'+z+'/'+tx+'/'+ty+'.png';tileCache[key]=img;}
      if(img.complete&&img.naturalWidth&&!img._err)ctx.drawImage(img,tx*ts-(view.cx-W/2),ty*ts-(view.cy-H/2),ts,ts); } };
  // ----- data -----
  let parcels=[],layerData={},parcelSource=null,seq=0;
  const post=async(url,body)=>{const r=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});return r.json();};
  const updateCap=()=>{const srcs=[];if(parcelSource)srcs.push('Parcels: '+parcelSource);
    for(const k of POLYKEYS){const d=layerData[k];if(states[k]&&d&&d.state==='data'&&d.source)srcs.push(d.source);}
    cap.textContent='Street map © OpenStreetMap contributors. '+(srcs.length?srcs.join(' · ')+'. ':'')+'Click any parcel on the map to run its full check.';};
  let settleT=null;
  const scheduleLoad=()=>{if(settleT)clearTimeout(settleT);settleT=setTimeout(loadView,450);};
  const loadView=async()=>{ const my=++seq;const b=viewBBox();
    msg.style.display='';msg.textContent='Loading parcels…';
    try{const pr=await post('/api/v1/public/map-parcels',{state:j.state,county:j.county,west:b.west,south:b.south,east:b.east,north:b.north});
      if(my!==seq)return;
      if(pr.state==='data'){parcels=pr.parcels||[];parcelSource=pr.source;} else {parcels=[];parcelSource=null;}
    }catch(_){ if(my!==seq)return; parcels=[]; }
    for(const k of POLYKEYS){ if(!states[k])continue;
      try{const lr=await post('/api/v1/public/map-layer',{layer:k,state:j.state,county:j.county,municipality:(j.parcel&&j.parcel.municipalityId)||null,west:b.west,south:b.south,east:b.east,north:b.north});
        if(my!==seq)return; layerData[k]=lr;
      }catch(_){ if(my!==seq)return; layerData[k]={state:'error',polygons:[]}; } }
    if(my!==seq)return;
    msg.style.display=parcels.length?'none':'';
    if(!parcels.length)msg.textContent='No parcel outlines came back for this view — pan or zoom, or read the site card: it is the county’s full record for the checked parcel.';
    updateCap();draw(); };
  // ----- drawing -----
  const path=(r)=>{ctx.beginPath();for(let i=0;i<r.length;i++){const X=px(r[i][0]),Y=py(r[i][1]);if(i)ctx.lineTo(X,Y);else ctx.moveTo(X,Y);}ctx.closePath();};
  const draw=()=>{ ctx.fillStyle='#e9efec';ctx.fillRect(0,0,W,H);
    if(states.basemap!==false)drawTiles();
    else {ctx.strokeStyle='#dde8e2';ctx.lineWidth=1;for(let gx=0;gx<W;gx+=34){ctx.beginPath();ctx.moveTo(gx,0);ctx.lineTo(gx,H);ctx.stroke();}for(let gy=0;gy<H;gy+=34){ctx.beginPath();ctx.moveTo(0,gy);ctx.lineTo(W,gy);ctx.stroke();}}
    for(const k of POLYKEYS){ if(!states[k])continue; const d=layerData[k]; if(!d||d.state!=='data')continue;
      for(const p of d.polygons){ if(!p.ring||p.ring.length<3)continue; path(p.ring);
        if(k==='zoning'){ctx.fillStyle=hexA(zColor(p.value),0.28);ctx.fill();ctx.strokeStyle='rgba(14,47,54,0.35)';}
        else {ctx.fillStyle=LSTYLE[k].fill;ctx.fill();ctx.strokeStyle=LSTYLE[k].stroke;}
        ctx.lineWidth=1;ctx.stroke(); } }
    if(states.parcels!==false){ for(const p of parcels){ if(!p.ring||p.ring.length<3||p.folio===j.parcel.folio)continue; path(p.ring);
        ctx.fillStyle='rgba(255,255,255,0.30)';ctx.fill();ctx.strokeStyle='rgba(90,110,102,0.85)';ctx.lineWidth=1;ctx.stroke(); }
      if(view.z>=17){ ctx.font='10px system-ui';ctx.textAlign='center';ctx.fillStyle='#33524b';
        for(const p of parcels){ if(!p.ring||p.ring.length<3)continue; let cx=0,cy=0;for(const q of p.ring){cx+=q[0];cy+=q[1];}cx/=p.ring.length;cy/=p.ring.length;
          const X=px(cx),Y=py(cy); if(X<20||X>W-20||Y<10||Y>H-4)continue; ctx.fillText(p.folio.length>8?p.folio.slice(-8):p.folio,X,Y); } } }
    if(ring&&ring.length>2){ path(ring);
      ctx.fillStyle=states.zoning&&j.map.zoningCode?hexA(zColor(j.map.zoningCode),0.45):'rgba(14,124,134,0.35)';ctx.fill();
      ctx.strokeStyle=states.flood&&j.map.floodHighRisk?'#1d6fb8':'#0e2f36';ctx.lineWidth=2.5;ctx.stroke();
      if(states.rules&&j.map.buildable){ const b=j.map.buildable;
        let clon=0,clat=0;for(const p of ring){clon+=p[0];clat+=p[1];}clon/=ring.length;clat/=ring.length;
        const kx=Math.cos(clat*Math.PI/180);
        const dLon=b.buildableWidthFt/(365220*kx),dLat=b.buildableDepthFt/364320;
        const x1=px(clon-dLon/2),x2=px(clon+dLon/2),y1=py(clat+dLat/2),y2=py(clat-dLat/2);
        ctx.fillStyle='rgba(224,168,60,0.15)';ctx.fillRect(x1,y1,x2-x1,y2-y1);
        ctx.strokeStyle='#b57f14';ctx.lineWidth=1.8;ctx.setLineDash([7,4]);ctx.strokeRect(x1,y1,x2-x1,y2-y1);ctx.setLineDash([]);
        ctx.font='700 12px system-ui';ctx.textAlign='center';ctx.fillStyle='#8a5f0c';
        ctx.fillText('Buildable ≈ '+b.buildableWidthFt+' × '+b.buildableDepthFt+' ft (schematic)',(x1+x2)/2,Math.max(12,y1-7)); }
      if(j.map.center){ const X=px(j.map.center.lon),Y=py(j.map.center.lat);
        ctx.beginPath();ctx.arc(X,Y,4.5,0,7);ctx.fillStyle='#e0a83c';ctx.fill();ctx.strokeStyle='#fff';ctx.lineWidth=1.5;ctx.stroke();
        if(states.zoning&&j.map.zoningCode){ctx.font='700 14px system-ui';ctx.textAlign='center';ctx.fillStyle='#0e2f36';ctx.fillText(j.map.zoningCode,X,Y+22);} } }
    // north arrow + scale bar
    ctx.strokeStyle='#0e2f36';ctx.fillStyle='#0e2f36';ctx.lineWidth=2;
    ctx.beginPath();ctx.moveTo(W-26,42);ctx.lineTo(W-26,18);ctx.stroke();
    ctx.beginPath();ctx.moveTo(W-31,20);ctx.lineTo(W-26,9);ctx.lineTo(W-21,20);ctx.closePath();ctx.fill();
    ctx.font='700 12px system-ui';ctx.textAlign='center';ctx.fillText('N',W-26,58);
    const latC=toLat(H/2),mpp=156543.03392*Math.cos(latC*Math.PI/180)/Math.pow(2,view.z),ftPx=mpp*3.28084;
    let sft=10;for(const f of [1000,500,200,100,50,20,10]){if(f/ftPx<=150){sft=f;break;}}
    const sw=sft/ftPx;ctx.lineWidth=3;ctx.beginPath();ctx.moveTo(14,H-16);ctx.lineTo(14+sw,H-16);ctx.stroke();
    ctx.font='12px system-ui';ctx.textAlign='left';ctx.fillText(sft+' ft',14+sw+7,H-12); };
  // ----- interaction -----
  const evtPos=(e)=>{const r=canvas.getBoundingClientRect();return {sx:(e.clientX-r.left)*W/r.width,sy:(e.clientY-r.top)*H/r.height};};
  const zoomAt=(sx,sy,dz)=>{const z2=Math.max(13,Math.min(19,view.z+dz));if(z2===view.z)return;
    const lon0=toLon(sx),lat0=toLat(sy);view.z=z2;view.cx=MERC.x(lon0,z2)-(sx-W/2);view.cy=MERC.y(lat0,z2)-(sy-H/2);draw();scheduleLoad();};
  bIn.addEventListener('click',()=>zoomAt(W/2,H/2,1));
  bOut.addEventListener('click',()=>zoomAt(W/2,H/2,-1));
  bFit.addEventListener('click',()=>{fitView();draw();scheduleLoad();});
  canvas.addEventListener('wheel',(e)=>{e.preventDefault();const p=evtPos(e);zoomAt(p.sx,p.sy,e.deltaY<0?1:-1);},{passive:false});
  canvas.addEventListener('dblclick',(e)=>{const p=evtPos(e);zoomAt(p.sx,p.sy,1);});
  let drag=null,moved=0;
  canvas.addEventListener('pointerdown',(e)=>{drag={x:e.clientX,y:e.clientY,cx:view.cx,cy:view.cy};moved=0;try{canvas.setPointerCapture(e.pointerId);}catch(_){}});
  canvas.addEventListener('pointermove',(e)=>{if(!drag)return;const r=canvas.getBoundingClientRect();
    const dx=(e.clientX-drag.x)*W/r.width,dy=(e.clientY-drag.y)*H/r.height;
    moved=Math.max(moved,Math.abs(dx)+Math.abs(dy));view.cx=drag.cx-dx;view.cy=drag.cy-dy;draw();});
  canvas.addEventListener('pointerup',(e)=>{ if(!drag)return; const wasDrag=moved>=6; drag=null;
    if(wasDrag){scheduleLoad();return;}
    const p=evtPos(e),lon=toLon(p.sx),lat=toLat(p.sy);
    const pip=(r)=>{let inside=false;for(let i=0,k=r.length-1;i<r.length;k=i++){const xi=r[i][0],yi=r[i][1],xk=r[k][0],yk=r[k][1];
      if(((yi>lat)!==(yk>lat))&&(lon<(xk-xi)*(lat-yi)/(yk-yi)+xi))inside=!inside;}return inside;};
    // Pick the SMALLEST parcel containing the click: the county fabric
    // overlaps (a parent or condo polygon can cover the lot next door),
    // so first-match could open the parcel next to the one clicked — the
    // site card must switch to the parcel actually clicked (Dec 2 2026).
    const ringArea=(r)=>{let a=0;for(let i=0,k=r.length-1;i<r.length;k=i++)a+=(r[k][0]+r[i][0])*(r[k][1]-r[i][1]);return Math.abs(a/2);};
    let hit=null,hitArea=Infinity;for(const pc of parcels){if(pc.ring&&pc.ring.length>2&&pip(pc.ring)){const ar=ringArea(pc.ring);if(ar<hitArea){hit=pc;hitArea=ar;}}}
    if(hit&&hit.folio&&hit.folio!==j.parcel.folio){input.value=hit.folio;form.requestSubmit();}
    else if(hit){msg.style.display='';msg.textContent='That is the parcel in the site card — folio '+hit.folio+'.';} });
  fitView();draw();loadView();
  return { refresh:()=>{buildChips();draw();scheduleLoad();} };
};
const render=(j)=>{
  out.hidden=false;out.textContent='';out.classList.remove('wide');
  if(j.candidates){out.appendChild(el('p',j.message||'More than one parcel matches — pick yours:','pc-msg'));
    const list=el('div',null,'pc-cands');
    for(const cd of j.candidates){const b=el('button',cd.folio+' — '+cd.address,'btn pc-cand');b.type='button';b.addEventListener('click',()=>{input.value=cd.folio;form.requestSubmit();});list.appendChild(b);}
    out.appendChild(list);return;}
  if(!j.parcel){out.appendChild(el('p',j.message||'No result came back for that check — try again.','pc-msg'));return;}
  out.classList.add('wide');
  const wrap=el('div',null,'sl-wrap');
  const states={basemap:true,parcels:true};
  const drawRef={fn:()=>{}};
  const panel=el('aside',null,'sl-layers');panel.appendChild(el('h4','Layers'));
  const clientRow=(key,label)=>{ const row=el('div',null,'sl-layer');
    const nm=el('span',null,'sl-name');nm.appendChild(document.createTextNode(label));row.appendChild(nm);
    const cb=document.createElement('input');cb.type='checkbox';cb.checked=true;cb.setAttribute('aria-label',label+' layer');
    cb.addEventListener('change',()=>{states[key]=cb.checked;drawRef.fn();});row.appendChild(cb);panel.appendChild(row); };
  clientRow('basemap','Street map');
  clientRow('parcels','Parcels');
  for(const ly of (j.map&&j.map.layers)||[]){
    states[ly.key]=ly.state==='data'&&!!ONBY[ly.key];
    const row=el('div',null,'sl-layer');
    const nm=el('span',null,'sl-name');nm.appendChild(document.createTextNode(ly.label));
    if(ly.value)nm.appendChild(el('span',ly.value,'sl-val'));
    row.appendChild(nm);
    if(ly.state==='data'){const cb=document.createElement('input');cb.type='checkbox';cb.checked=!!states[ly.key];cb.setAttribute('aria-label',ly.label+' layer');cb.addEventListener('change',()=>{states[ly.key]=cb.checked;drawRef.fn();});row.appendChild(cb);}
    else row.appendChild(el('span','No source','sl-nosrc'));
    panel.appendChild(row);}
  panel.appendChild(el('p','Every layer shows its real state. A layer with no loaded source says “no source” — it is never drawn as a guess.','sl-note'));
  wrap.appendChild(panel);
  const mapbox=el('div',null,'sl-mapbox');wrap.appendChild(mapbox);
  const card=el('div',null,'sl-card');
  const head=el('div',null,'pc-head');head.appendChild(el('h3',j.parcel.address||j.parcel.folio));head.appendChild(el('p','Folio '+j.parcel.folio+' · checked '+new Date(j.fetchedAt).toLocaleString(),'pc-meta'));if(j.coverageTier)head.appendChild(el('p','Coverage Tier '+j.coverageTier+(j.smartLand&&j.smartLand.tier==='A'?' — verified rule pack, every number cited':''),'pc-tier'));card.appendChild(head);
  const table=el('div',null,'pc-facts');
  for(const f of j.facts){const row=el('div',null,'pc-row');row.appendChild(el('span',f.label,'pc-label'));
    if(f.value!=null){row.appendChild(el('span',f.value,'pc-value'));if(f.source)row.appendChild(el('span',f.source,'pc-src'));}
    else{row.appendChild(el('span','No source','pc-nosrc'));if(f.note)row.appendChild(el('span',f.note,'pc-src'));}
    table.appendChild(row);}
  card.appendChild(table);
  if(j.verdict&&j.verdict.length){const v=el('div',null,'pc-verdict');v.appendChild(el('h4','The verdict'));const ul=el('ul');for(const line of j.verdict)ul.appendChild(el('li',line));v.appendChild(ul);card.appendChild(v);}
  const confirmLine=el('p','County record: '+(j.parcel.address||'')+' — folio '+j.parcel.folio+(j.parcel.owner?', owner on record '+j.parcel.owner:'')+'. Confirm this is the lot you mean before you put it on your record'+(j.matchedBy==='address'?' — this parcel was matched by the address text, and a near-matching address can be a different lot.':'.'),'sl-note');
  confirmLine.style.marginTop='16px';
  card.appendChild(confirmLine);
  const adopt=el('button','Make this my lot','btn pri');adopt.type='button';adopt.style.marginTop='8px';
  adopt.addEventListener('click',()=>{try{sessionStorage.setItem('btk_adopt_query',j.parcel.folio);}catch(_){} location.href='/app';});
  card.appendChild(adopt);
  card.appendChild(el('p','Sign in — or create your free account — and this parcel becomes your one lot record: Studio Design, lending, the build and Warranty & Service all read the same record from there.','sl-note'));
  wrap.appendChild(card);
  out.appendChild(wrap);
  const mapCtl=createMap(j,states,mapbox);
  drawRef.fn=()=>mapCtl.refresh();
};
form.addEventListener('submit',async(e)=>{e.preventDefault();const q=input.value.trim();if(!q)return;out.hidden=false;out.classList.remove('wide');out.textContent='Checking the county records…';
  try{const r=await fetch('/api/v1/public/parcel-check',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({query:q})});const j=await r.json();
    if(!r.ok){out.textContent='';out.appendChild(el('p',j.error||'Something went wrong — try again.','pc-msg'));}
    else render(j);
  }catch(_){out.textContent='';out.appendChild(el('p','The check could not run just now — try again.','pc-msg'));}});
// Address type-ahead (CARD 2026-12-20-1632): as the visitor types, the
// county's own matching addresses drop down under the box; picking one
// fills the box and runs the check on it — no more guessing the exact
// format the county record uses, and no dead-end "unable to locate".
const suggBox=el('div',null,'pc-sugg');suggBox.hidden=true;suggBox.setAttribute('role','listbox');form.appendChild(suggBox);
let suggTimer=null,suggSeq=0;
const hideSugg=()=>{suggBox.hidden=true;suggBox.textContent='';};
const showSugg=(items)=>{suggBox.textContent='';if(!items||!items.length){hideSugg();return;}
  for(const s of items){const b=el('button',s.label,'pc-sugg-item');b.type='button';b.setAttribute('role','option');
    b.addEventListener('mousedown',(ev)=>{ev.preventDefault();input.value=s.value;hideSugg();if(form.requestSubmit)form.requestSubmit();});
    suggBox.appendChild(b);}suggBox.hidden=false;};
input.addEventListener('input',()=>{const q=input.value.trim();if(suggTimer)clearTimeout(suggTimer);
  if(q.length<3){suggSeq++;hideSugg();return;}
  suggTimer=setTimeout(async()=>{const my=++suggSeq;try{const r=await fetch('/api/v1/public/address-suggest',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({query:q})});const j=await r.json();if(my===suggSeq)showSugg(j.suggestions);}catch(_){if(my===suggSeq)hideSugg();}},260);});
input.addEventListener('blur',()=>{setTimeout(hideSugg,180);});
document.addEventListener('keydown',(e)=>{if(e.key==='Escape')hideSugg();});
// Smart Land standalone opens AS the map (Miguel, Dec 2 2026): the whole
// mapping page up front — the LAYERS panel, the map, and the site-details
// card in its empty state — not an info page that becomes a map only after
// a check runs. The default view is the platform's home ground (Tampa /
// Hillsborough County, the county the check is wired to directly); the
// tiles and parcels for it load immediately, and clicking any parcel runs
// its full check into the card, exactly like a search. The marker element
// rides ONLY on /smart-land — /land keeps its check-first flow.
const openMap=()=>{
  out.hidden=false;out.textContent='';out.classList.add('wide');
  const wrap=el('div',null,'sl-wrap');
  const states={basemap:true,parcels:true,zoning:true,flood:true,future_land_use:false,water_service:false,sewer_service:false};
  const drawRef={fn:()=>{}};
  const panel=el('aside',null,'sl-layers');panel.appendChild(el('h4','Layers'));
  const clientRow=(key,label)=>{ const row=el('div',null,'sl-layer');
    const nm=el('span',null,'sl-name');nm.appendChild(document.createTextNode(label));row.appendChild(nm);
    const cb=document.createElement('input');cb.type='checkbox';cb.checked=true;cb.setAttribute('aria-label',label+' layer');
    cb.addEventListener('change',()=>{states[key]=cb.checked;drawRef.fn();});row.appendChild(cb);panel.appendChild(row); };
  clientRow('basemap','Street map');
  clientRow('parcels','Parcels');
  const layerRow=(key,label,on)=>{ const row=el('div',null,'sl-layer');
    const nm=el('span',null,'sl-name');nm.appendChild(document.createTextNode(label));row.appendChild(nm);
    const cb=document.createElement('input');cb.type='checkbox';cb.checked=!!on;cb.setAttribute('aria-label',label+' layer');
    cb.addEventListener('change',()=>{states[key]=cb.checked;drawRef.fn();});row.appendChild(cb);panel.appendChild(row); };
  layerRow('zoning','Zoning',true);
  layerRow('flood','Flood zone',true);
  layerRow('future_land_use','Future land use',false);
  layerRow('water_service','Water',false);
  layerRow('sewer_service','Sewer',false);
  const wrow=el('div',null,'sl-layer');const wnm=el('span',null,'sl-name');wnm.appendChild(document.createTextNode('Wetlands'));wrow.appendChild(wnm);wrow.appendChild(el('span','No source','sl-nosrc'));panel.appendChild(wrow);
  panel.appendChild(el('p','Every layer shows its real state. A layer with no loaded source says “no source” — it is never drawn as a guess.','sl-note'));
  wrap.appendChild(panel);
  const mapbox=el('div',null,'sl-mapbox');wrap.appendChild(mapbox);
  const card=el('div',null,'sl-card');
  const head=el('div',null,'pc-head');head.appendChild(el('h3','Site details'));head.appendChild(el('p','No parcel picked yet','pc-meta'));card.appendChild(head);
  card.appendChild(el('p','Click a parcel on the map — or search an address or folio in the box above — and that parcel’s full check lands here: zoning, flood, lot size, the buildable area, and what can really be built. Every fact names its source; where no source exists, this card says “no source” — never a guess.'));
  wrap.appendChild(card);
  out.appendChild(wrap);
  const j0={state:'FL',county:'hillsborough',parcel:{folio:'',address:null,municipalityId:null},map:{geometry:null,center:{lon:-82.4572,lat:27.9506},zoningCode:null,floodHighRisk:false,buildable:null,layers:[]}};
  const mapCtl=createMap(j0,states,mapbox);
  drawRef.fn=()=>mapCtl.refresh();
};
if(document.getElementById('slAutoMap'))openMap();
}
</script>`;
  // Standalone pages (Miguel, Dec 2 2026): Smart Land (/smart-land) and
  // Lending (/lending) are full company-pattern pages at their own routes —
  // own sub-navigation, own hero, own doors — not tabs off the /app shell.
  // Their styles/scripts ride ONLY on those pages (injected at the end of
  // renderSite), so the shared stylesheet and the locked home page do not
  // move. Patterns follow the category leaders (LandTech for land data,
  // the top construction lenders for lending); every word and every number
  // is this platform's own — loan programs and rules render from module
  // 43's catalog, never from invented copy, and no rate is ever quoted.
  const standaloneStyle = `<style>.sa-subnav{display:flex;justify-content:space-between;align-items:center;gap:14px;flex-wrap:wrap;padding:12px max(5vw,16px);background:var(--surface);border-bottom:1px solid var(--line)}
.sa-brand{font-weight:800;font-size:19px;color:var(--ink);text-decoration:none}.sa-brand small{display:block;font-size:12px;color:var(--teal);font-weight:600}
.sa-brand .sa-logo{width:42px;height:42px;border-radius:50%;object-fit:cover;vertical-align:-13px;margin-right:9px}
.sa-links{display:flex;gap:16px;flex-wrap:wrap}.sa-links a{color:var(--ink);text-decoration:none;font-weight:600;font-size:15px}.sa-links a:hover{color:var(--teal)}
.sa-doors{display:flex;gap:8px;flex-wrap:wrap}
.ld-programs{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:16px}
.ld-prog{background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:18px}.ld-prog h3{margin:0 0 4px;color:var(--teal);font-size:19px}.ld-prog .ld-short{font-weight:600;margin:0 0 8px}.ld-prog p{color:var(--mute);margin:0 0 8px}.ld-prog ul{margin:0;padding-left:20px;color:var(--mute)}
.ld-steps{max-width:760px}.ld-steps li{margin:6px 0}
.ld-rules{max-width:860px}.ld-rules li{margin:8px 0}
.ld-note{background:rgba(233,209,147,.16);border:1px solid var(--gold);border-radius:12px;padding:14px 18px;max-width:860px;color:var(--ink)}
.ld-key{background:#F0F3F1;border:1.5px dashed var(--teal);border-radius:12px;padding:14px 18px;font-family:ui-monospace,monospace;font-size:15px;word-break:break-all;max-width:640px}
.ld-form{display:grid;gap:10px;max-width:520px}.ld-form input{font:16px system-ui;min-height:44px;padding:8px 10px;border:1.5px solid var(--line);border-radius:9px;background:var(--surface);color:var(--ink)}</style>`;
  const lendingStyle = `<style>.hero{max-width:1480px;margin:0 auto}
.ld-hero{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:28px;align-items:start}
.ld-notecard{border:1.5px solid var(--gold,#E9D193);border-radius:12px;padding:13px 15px;margin-top:16px;background:rgba(233,209,147,.10);font-weight:550;max-width:560px}
.ld-fqcard{background:var(--surface);border:1px solid var(--line);border-radius:16px;padding:18px;margin-top:14px;box-shadow:0 12px 32px rgba(10,22,33,.25)}
.ld-fqcard h2{margin:0 0 6px;font-size:22px;color:var(--ink)}
.ld-fqcard p{margin:0 0 12px;color:var(--ink)}
.ld-fqcard .ld-fq{max-width:none}
.ld-sidecard{background:var(--surface);border:1px solid var(--line);border-radius:16px;padding:18px;margin-top:14px;box-shadow:0 12px 32px rgba(10,22,33,.25)}
.ld-sidecard h2{margin:0 0 6px;font-size:22px;color:var(--ink)}
.ld-sidecard p{margin:0 0 10px;color:var(--ink)}
.ld-sidecard ul{margin:0 0 10px;padding-left:18px;color:var(--ink)}
.ld-sidecard .ld-form{max-width:none}@media(max-width:900px){.ld-hero{grid-template-columns:minmax(0,1fr)}}
.ld-hero-img{border-radius:16px;min-height:280px;background-size:cover;background-position:center;position:relative}
.ld-checks{list-style:none;padding:0;margin:14px 0}.ld-checks li{margin:8px 0;font-weight:600}.ld-checks li::before{content:'\\2713  ';color:var(--teal);font-weight:800}
.ld-fq{display:grid;gap:9px;max-width:640px}.ld-opt{font:600 15.5px system-ui;text-align:left;min-height:48px;padding:11px 15px;border-radius:11px;border:1.5px solid var(--line);background:var(--surface);color:var(--ink);cursor:pointer}.ld-opt[aria-pressed="true"]{border-color:var(--teal);background:rgba(233,209,147,.18)}
.ld-tabs{display:flex;gap:8px;flex-wrap:wrap;margin:0 0 16px}.ld-tab{font:600 14.5px system-ui;min-height:40px;padding:7px 14px;border-radius:9px;border:1.5px solid var(--line);background:var(--surface);color:var(--ink);cursor:pointer}.ld-tab[aria-pressed="true"]{background:var(--teal);border-color:var(--teal);color:#fff}
.ld-dir{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:14px}.ld-dircard{background:var(--surface);border:1px solid var(--line);border-radius:13px;padding:15px}.ld-dircard b{font-size:16px}.ld-badge{display:inline-block;font-size:11.5px;font-weight:700;border-radius:11px;padding:2px 9px;margin-left:7px;background:#eef2f7;color:#5b6b82}.ld-badge.on{background:#e7f4f1;color:#14755c}.ld-badge.bm{background:#fdf3d7;color:#8a6d1a}
.ln-card{background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:18px;margin:0 0 16px}.ln-card h3{margin:0 0 6px;color:var(--teal)}
.ln-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}.ln-row input,.ln-row select,.ln-row textarea{font:16px system-ui;min-height:44px;padding:8px 10px;border:1.5px solid var(--line);border-radius:9px;background:var(--surface);color:var(--ink)}
.ln-msg{border:1px solid var(--line);border-radius:11px;padding:10px 13px;margin:8px 0}.ln-msg small{color:var(--mute)}
.ln-flag{color:#a15c00;font-weight:600}.ln-bad{color:#b3261e;font-weight:700}.ln-ok{color:var(--sea);font-weight:700}.ln-msgline{font-weight:600;margin:10px 0}
.ld-chanbar{margin:0;padding:10px 18px;background:#fdf3d7;border-bottom:1.5px solid var(--gold,#E9D193);font-weight:600;text-align:center}
.ld-ready{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:8px 18px;margin:14px 0}.ld-ready label{display:flex;gap:9px;align-items:center;font-weight:600;cursor:pointer}.ld-ready input{width:20px;height:20px;accent-color:var(--teal)}
.ld-form select{font:16px system-ui;min-height:44px;padding:8px 10px;border:1.5px solid var(--line);border-radius:9px;background:var(--surface);color:var(--ink)}
.ln-foot{border-top:1.5px solid var(--line);padding:22px 18px;margin-top:10px;color:var(--mute)}.ln-foot p{margin:6px 0}
.ld-sidegrid{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:16px;max-width:1480px;margin:0 auto;padding:6px max(5vw,16px) 10px}
.ld-sidegrid .ld-sidecard{margin-top:0}
.ld-logos{max-width:1480px;margin:10px auto 0;padding:24px max(5vw,16px) 30px;text-align:center}
.ld-logos p{margin:0 0 12px;font-size:12px;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:var(--mute)}
.ld-logos .ld-co{display:flex;flex-wrap:wrap;gap:10px 32px;justify-content:center;align-items:baseline}
.ld-logos .ld-co span{font-family:Sora,Inter,system-ui,sans-serif;font-weight:700;font-size:16px;color:#33465A;white-space:nowrap}
.ld-logos .ld-co span i{font-style:normal;color:var(--gold-deep)}</style>`;
  const lendingScript = `<script>
{const f=document.getElementById('ldForm');
f.addEventListener('submit',async(e)=>{e.preventDefault();
const g=(id)=>document.getElementById(id).value.trim();
const msg=document.getElementById('ldMsg');const keyBox=document.getElementById('ldKey');
msg.textContent='Creating your account…';keyBox.hidden=true;
const states=g('ldStates').split(',').map((s)=>s.trim()).filter(Boolean);
try{const r=await fetch('/api/v1/lender/register',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({legalName:g('ldLegal'),contactName:g('ldContact'),email:g('ldEmail'),phone:g('ldPhone'),password:g('ldPass')||undefined,states})});
const j=await r.json();
if(!r.ok){msg.textContent=j.error||'Something went wrong — try again.';return;}
msg.textContent='Your lender account is created. Store this account key now — it is shown once:';
keyBox.hidden=false;keyBox.textContent=j.apiKey;
}catch(_){msg.textContent='The registration could not run just now — try again.';}});
}
</script><script>
{var K='';try{K=localStorage.getItem('cph_key')||sessionStorage.getItem('cph_key')||'';}catch(e){}
var escL=function(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});};
var moneyL=function(c){return c===null||c===undefined?null:'$'+Math.round(c/100).toLocaleString('en-US');};
async function apiL(m,p,b){var r=await fetch('/api/v1'+p,{method:m,headers:{authorization:'Bearer '+K,'content-type':'application/json'},body:b===undefined?undefined:JSON.stringify(b)});var t=await r.text();var j=null;try{j=JSON.parse(t);}catch(e){j=t;}if(!r.ok){var er=new Error((j&&j.error)||('Error '+r.status));er.status=r.status;throw er;}return j;}
// ---- the first question: pick one, Next routes it and (signed in, with a
// project picked) records the answer on the project record itself.
var FQ={intent:null,projects:null};
function fqRoute(){var box=document.getElementById('fqNext');if(!FQ.intent){box.innerHTML='<p class="ln-msgline">Pick one answer first — that is the whole first step.</p>';return;}
var cards=document.querySelectorAll('.ld-prog');var types={bridge_fix_flip:['bridge','fix_and_flip'],new_construction:['ground_up'],rental_individual:['dscr','build_to_rent'],not_sure:[]}[FQ.intent]||[];
cards.forEach(function(cd){cd.style.outline=(types.length&&types.indexOf(cd.getAttribute('data-type'))<0)?'':'2.5px solid var(--teal)';});
var finish=function(note){box.innerHTML='<p class="ln-msgline">'+escL(note)+'</p><p><a class="btn pri" href="#loan-types">See your loan types</a> <a class="btn" href="#desk">Open the desk</a></p>';document.getElementById('loan-types').scrollIntoView({behavior:'smooth'});};
if(!K){finish('Your lane is picked. Sign in and the answer is recorded on your project record — one entry carries through land, lending, build and warranty.');return;}
var sel=document.getElementById('fqProject');var pid=sel&&sel.value;
if(!pid){box.innerHTML='<p class="ln-msgline">Signed in — pick the project this answer belongs to above, then press Next again and it is recorded on that record.</p>';return;}
apiL('POST','/lend/first-question',{projectId:pid,intent:FQ.intent}).then(function(j){finish('Recorded on your project record. '+j.nextStep);}).catch(function(e){box.innerHTML='<p class="ln-msgline ln-bad">'+escL(e.message)+'</p>';});}
var fqInit=function(){document.querySelectorAll('.ld-opt').forEach(function(b){b.addEventListener('click',function(){document.querySelectorAll('.ld-opt').forEach(function(x){x.setAttribute('aria-pressed','false');});b.setAttribute('aria-pressed','true');FQ.intent=b.getAttribute('data-intent');});});}
var nx=document.getElementById('fqGo');if(nx)nx.addEventListener('click',fqRoute);
if(K){apiL('GET','/projects').then(function(ps){FQ.projects=ps;var sel=document.getElementById('fqProject');if(sel&&ps.length){sel.innerHTML=ps.map(function(p){return '<option value="'+escL(p.project?p.project.id:p.id)+'">Project '+(escL((p.project?p.project.id:p.id)||'').slice(0,14))+'</option>';}).join('');sel.style.display='';}}).catch(function(){});}
// ---- the directory: the lenders actually registered, straight from the API.
fetch('/api/v1/lend/directory').then(function(r){return r.json();}).then(function(j){var box=document.getElementById('ldDirectoryLive');if(!box)return;if(!j.lenders||!j.lenders.length){box.innerHTML='<p class="lede">No lender has registered yet — the first registration lands here, by name, the moment it happens.</p>';return;}box.innerHTML='<div class="ld-dir">'+j.lenders.map(function(L){return '<div class="ld-dircard"><b>'+escL(L.name)+'</b><span class="ld-badge on">Registered</span><p>'+(L.states&&L.states.length?('Lends in: '+escL(L.states.join(', '))):'States not stated yet')+' · status '+escL(L.status)+'</p></div>';}).join('')+'</div>';}).catch(function(){});
// ---- product tabs: filter the program cards.
document.querySelectorAll('.ld-tab').forEach(function(t){t.addEventListener('click',function(){document.querySelectorAll('.ld-tab').forEach(function(x){x.setAttribute('aria-pressed','false');});t.setAttribute('aria-pressed','true');var f=t.getAttribute('data-filter');document.querySelectorAll('.ld-prog').forEach(function(cd){cd.style.display=(f==='all'||cd.getAttribute('data-type')===f||(f==='rental'&&(cd.getAttribute('data-type')==='dscr'||cd.getAttribute('data-type')==='build_to_rent')))?'':'none';});});});
// ---- the desk: borrower record + agent read + hub thread, and the hub's
// own admin back page for the platform team.
var LN={me:null,projects:null,cur:null,agent:null,queue:null};
var root=document.getElementById('lnApp');
function lnSignin(err){root.innerHTML='<div class="ln-card"><h3>Sign in to the desk</h3><p>The desk works on your own record — your recorded answer, the agent\\u2019s read of your file, your draws, and your thread with the lending team, all through this hub.</p>'+(err?'<p class="ln-bad">'+escL(err)+'</p>':'')+'<form id="lnLogin" class="ln-row"><input id="lnEmail" type="email" placeholder="Email" autocomplete="username" required><input id="lnPass" type="password" placeholder="Password" autocomplete="current-password" required><button class="btn pri" type="submit">Sign in</button></form><p style="margin-top:12px"><a class="btn" href="/app">Welcome Hub — sign in with an account key, or start as a new customer</a></p></div>';
document.getElementById('lnLogin').addEventListener('submit',async function(e){e.preventDefault();try{var r=await fetch('/api/v1/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:document.getElementById('lnEmail').value.trim(),password:document.getElementById('lnPass').value})});var j=await r.json();if(!r.ok)throw new Error(j.error||'Sign-in failed');K=j.sessionToken;try{localStorage.setItem('cph_key',K);sessionStorage.setItem('cph_key',K);localStorage.setItem('btk_token',K);sessionStorage.setItem('btk_token',K);}catch(_){}lnBoot();}catch(e2){lnSignin(e2.message);}});}
async function lnBoot(){if(!K){lnSignin('');return;}try{LN.me=await apiL('GET','/me');}catch(e){lnSignin(e.message);return;}
try{LN.queue=await apiL('GET','/admin/lending/queue');lnAdmin();return;}catch(e){/* not the platform team — the borrower desk */}
try{LN.projects=await apiL('GET','/projects');lnDesk();}catch(e){lnSignin(e.message);}}
function lnDesk(){var ps=LN.projects||[];var h='<div class="ln-card"><h3>Your lending desk</h3>';
if(!ps.length){h+='<p>No projects on your record yet — start at the Welcome Hub and your entry carries straight into lending.</p>';}
else{h+='<div class="ln-row"><span>Project:</span><select id="lnProject">'+ps.map(function(p){var id=p.project?p.project.id:p.id;return '<option value="'+escL(id)+'">Project '+escL(String(id).slice(0,14))+'</option>';}).join('')+'</select><button class="btn pri" id="lnLoad" type="button">Read my file</button></div><div id="lnOut" style="margin-top:14px"></div>';}
root.innerHTML=h+'</div>';
var b=document.getElementById('lnLoad');if(b)b.addEventListener('click',lnRead);}
async function lnRead(){var pid=document.getElementById('lnProject').value;var out=document.getElementById('lnOut');out.innerHTML='<p>Reading the record…</p>';
try{var a=await apiL('GET','/lend/agent/'+pid);LN.agent=a;var h='';
h+='<p><b>The agent\\u2019s read:</b> your file scores <b>'+a.recordScore+' of 100</b> assembled from the verified record.'+(a.recordMissing&&a.recordMissing.length?(' Still missing: '+escL(a.recordMissing.join('; '))+'.'):' Nothing missing.')+'</p>';
h+='<p>'+(a.intent?('First question on record: <b>'+escL(a.intent.label)+'</b> — routes to '+(a.intent.programTypes.length?escL(a.intent.programTypes.join(', ')):'an agent walk-through')+'.'):'The first question has not been answered on this record yet — answer it at the top of this page.')+'</p>';
(a.loans||[]).forEach(function(L){h+='<p>Loan '+escL(L.loanId.slice(0,12))+' — '+escL(L.state)+': drawn '+escL(moneyL(L.drawnCents))+' ('+L.drawnPct+'%) against verified '+L.verifiedPct+'% complete.'+(L.openDraws.length?(' Open draws: '+L.openDraws.length+'.'):'')+'</p>';});
(a.flags||[]).forEach(function(fl){h+='<p class="ln-flag">Flag: '+escL(fl)+'</p>';});
var th=await apiL('GET','/lend/projects/'+pid+'/thread');
h+='<h4>Your thread with the lending team</h4><div>'+((th.messages||[]).map(function(m){return '<div class="ln-msg"><b>'+escL(m.from)+'</b> <small>'+escL(m.at)+'</small><br>'+escL(m.text)+'</div>';}).join('')||'<p>No messages yet.</p>')+'</div>';
h+='<form id="lnMsgForm" class="ln-row"><input id="lnMsgText" placeholder="Message the lending team through the hub" style="flex:1 1 260px" required><button class="btn" type="submit">Send</button></form>';
out.innerHTML=h;
document.getElementById('lnMsgForm').addEventListener('submit',async function(e){e.preventDefault();try{await apiL('POST','/lend/projects/'+pid+'/messages',{text:document.getElementById('lnMsgText').value});lnRead();}catch(e2){out.innerHTML+='<p class="ln-bad">'+escL(e2.message)+'</p>';}});}catch(e){out.innerHTML='<p class="ln-bad">'+escL(e.message)+'</p>';}}
function lnAdmin(){var q=LN.queue;var h='<div class="ln-card"><h3>Lending admin — the hub\\u2019s back page</h3><p>Paperwork queue: '+q.counts.applicationsOpen+' open applications · '+q.counts.loans+' loans · '+q.counts.drawsOpen+' open draws · '+q.counts.stalled+' stalled on the 15/30/45 clock. Channel: '+(q.channelEnabled?'<span class="ln-ok">ON</span>':'<span class="ln-flag">OFF — counsel gate</span>')+'.</p>';
h+='<h4>Lender registrations</h4>'+((q.lenders||[]).map(function(L){return '<p>'+escL(L.name)+' — '+escL(L.status)+' since '+escL(L.since)+(L.stall.level!=='ok'?' <span class="ln-flag">('+escL(L.stall.level)+', '+L.stall.days+'d)</span>':'')+'</p>';}).join('')||'<p>None yet.</p>');
h+='<h4>Applications</h4>'+((q.applications||[]).map(function(A){return '<p>'+escL(A.applicationId.slice(0,14))+' — '+escL(A.state)+' · '+escL(A.builder)+' → '+escL(A.lender)+(A.stall.level!=='ok'?' <span class="ln-flag">('+escL(A.stall.level)+', '+A.stall.days+'d)</span>':'')+'</p>';}).join('')||'<p>None yet.</p>');
h+='<h4>Loans — paperwork &amp; draws</h4>'+((q.loans||[]).map(function(L){return '<p>Loan '+escL(L.loanId.slice(0,14))+' — '+escL(L.state)+' · '+escL(L.lender)+' · committed '+escL(moneyL(L.commitmentCents))+', drawn '+escL(moneyL(L.drawnCents))+' <button class="btn" data-check="'+escL(L.loanId)+'" type="button">Checklist</button> <button class="btn" data-draws="'+escL(L.loanId)+'" type="button">Draw review</button> <button class="btn" data-thread="'+escL(L.projectId)+'" type="button">Thread</button></p>';}).join('')||'<p>None yet.</p>');
h+='<div id="lnAdminOut" style="margin-top:12px"></div></div>';root.innerHTML=h;
root.querySelectorAll('[data-check]').forEach(function(b){b.addEventListener('click',async function(){var out=document.getElementById('lnAdminOut');try{var ck=await apiL('GET','/admin/lending/loans/'+b.getAttribute('data-check')+'/checklist');out.innerHTML='<p><b>Document checklist</b> — missing: '+(ck.missing.length?escL(ck.missing.join(', ')):'<span class="ln-ok">nothing</span>')+'</p>'+ck.closingDocs.map(function(d){return '<p>'+(d.present?'✓ ':'✗ ')+escL(d.docType)+'</p>';}).join('')+ck.drawDocs.map(function(d){return '<p>'+(d.present?'✓ ':'✗ ')+escL(d.name)+' (per-draw)</p>';}).join('');}catch(e){out.innerHTML='<p class="ln-bad">'+escL(e.message)+'</p>';}});});
root.querySelectorAll('[data-draws]').forEach(function(b){b.addEventListener('click',async function(){var out=document.getElementById('lnAdminOut');try{var dr=await apiL('GET','/admin/lending/loans/'+b.getAttribute('data-draws')+'/draws');out.innerHTML='<p><b>Draw review</b> — lender conditions: funding in '+(dr.conditions.fundingBusinessDays===null?'no stated days':dr.conditions.fundingBusinessDays+' business days')+', signed docs '+(dr.conditions.signedDocsRequired?'required':'not required')+'.</p>'+((dr.draws||[]).map(function(D){return '<p>Draw '+escL(D.drawId.slice(0,12))+' — '+escL(D.state)+' · '+escL(moneyL(D.amountCents))+' · violations: '+(D.violations.length?escL(D.violations.join(', ')):'none')+'<br>'+D.evidence.map(function(ev){return escL(ev.lineId)+': claimed '+ev.claimedPct+'% vs verified '+ev.verifiedPct+'%';}).join('<br>')+'</p>';}).join('')||'<p>No draws yet.</p>');}catch(e){out.innerHTML='<p class="ln-bad">'+escL(e.message)+'</p>';}});});
root.querySelectorAll('[data-thread]').forEach(function(b){b.addEventListener('click',async function(){var pid=b.getAttribute('data-thread');var out=document.getElementById('lnAdminOut');try{var th=await apiL('GET','/admin/lending/projects/'+pid+'/thread');out.innerHTML='<p><b>Hub thread</b></p>'+((th.messages||[]).map(function(m){return '<div class="ln-msg"><b>'+escL(m.from)+'</b> <small>'+escL(m.at)+'</small><br>'+escL(m.text)+'</div>';}).join('')||'<p>No messages yet.</p>')+'<form id="lnAdminMsg" class="ln-row"><input id="lnAdminText" placeholder="Reply to the customer through the hub" style="flex:1 1 260px" required><button class="btn" type="submit">Send</button></form>';document.getElementById('lnAdminMsg').addEventListener('submit',async function(e){e.preventDefault();try{await apiL('POST','/admin/lending/projects/'+pid+'/messages',{text:document.getElementById('lnAdminText').value});out.innerHTML='<p class="ln-ok">Sent — it is on the project record.</p>';}catch(e2){out.innerHTML+='<p class="ln-bad">'+escL(e2.message)+'</p>';}});}catch(e){out.innerHTML='<p class="ln-bad">'+escL(e.message)+'</p>';}});});}
function rdInit(){var boxes=document.querySelectorAll('.ld-rd');if(!boxes.length)return;var out=document.getElementById('rdOut');var labels={lot:'a lot under contract or owned',plans:'plans far enough to price',budget:'a budget the numbers support',permit:'a permit path — or the permit itself',insurance:'insurance lined up',experience:'builds you can point to'};var render=function(){var missing=[];boxes.forEach(function(b){if(!b.checked)missing.push(labels[b.getAttribute('data-rd')]);});out.innerHTML=missing.length?('<p class="ln-msgline">What to line up next:</p><ul>'+missing.map(function(m){return '<li>'+escL(m)+'</li>';}).join('')+'</ul><p>This check runs in your browser only — nothing is sent, nothing is scored, and it is not a loan decision.</p>'):('<p class="ln-msgline ln-ok">Everything on the list is lined up. When you sign in, the desk reads the same record.</p>');};boxes.forEach(function(b){b.addEventListener('change',render);});render();}
function hwInit(){var f=document.getElementById('hwForm');if(!f)return;f.addEventListener('submit',function(e){e.preventDefault();var g=function(id){return document.getElementById(id).value.trim();};var msg=document.getElementById('hwMsg');msg.textContent='Adding you to the list…';fetch('/api/v1/public/lending-interest',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({role:g('hwRole'),name:g('hwName'),email:g('hwEmail')})}).then(function(r){return r.json().then(function(j){if(!r.ok)throw new Error(j.error||'Something went wrong');msg.textContent=j.next;f.reset();});}).catch(function(e2){msg.textContent=e2.message;});});}
function wlInit(){var f=document.getElementById('wlForm');if(!f)return;f.addEventListener('submit',function(e){e.preventDefault();var g=function(id){return document.getElementById(id).value.trim();};var msg=document.getElementById('wlMsg');msg.textContent='Adding you to the list…';fetch('/api/v1/public/lending-interest',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({role:g('wlRole'),name:g('wlName'),email:g('wlEmail'),program:g('wlProgram')||undefined,state:g('wlState')||undefined,note:g('wlNote')||undefined})}).then(function(r){return r.json().then(function(j){if(!r.ok)throw new Error(j.error||'Something went wrong');msg.textContent=j.next;f.reset();});}).catch(function(e2){msg.textContent=e2.message;});});}
if(root)lnBoot();
fqInit();rdInit();wlInit();hwInit();}
</script>`;
  // Design Studio standalone (/studio, Miguel, Dec 2 2026): the whole-house
  // studio as its own company-pattern page — own route, own front door, the
  // same back end as the /app design tab (modules 03/05/37): the design
  // attaches to the project's lot record, every choice is priced with the
  // builder's own numbers (should-cost; a line with no builder price stays
  // "price pending" and the final total stays blank), and the register the
  // studio builds is the same register the permit package and the Build
  // ledger read. Presented like a game: five steps, each one unlocking the
  // next. Homeowners land on their Welcome Hub record here — the design
  // itself runs with their builder on that same record.
  const studioStyle = `<style>.st-steps{display:flex;gap:6px;flex-wrap:wrap;margin:14px 0}.st-steps span{flex:1 1 120px;text-align:center;font-weight:700;font-size:14px;padding:9px 6px;border-radius:9px;background:var(--surface);border:1.5px solid var(--line);color:var(--mute)}.st-steps span.on{background:var(--teal);border-color:var(--teal);color:#fff}.st-steps span.done{background:rgba(233,209,147,.22);border-color:var(--sea);color:var(--ink)}
.st-grid{display:grid;grid-template-columns:minmax(0,1.55fr) minmax(0,1fr);gap:18px;align-items:start}@media(max-width:900px){.st-grid{grid-template-columns:minmax(0,1fr)}}
.st-card{background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:18px;margin:0 0 18px}.st-card h3{margin:0 0 6px;color:var(--teal)}.st-card h4{margin:14px 0 6px}
.st-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}.st-row input,.st-row select{font:16px system-ui;min-height:44px;padding:8px 10px;border:1.5px solid var(--line);border-radius:9px;background:var(--surface);color:var(--ink)}
.st-seg{font:600 14.5px system-ui;min-height:40px;padding:7px 12px;border-radius:9px;border:1.5px solid var(--line);background:var(--surface);color:var(--ink);cursor:pointer}.st-seg[aria-pressed="true"]{background:var(--teal);border-color:var(--teal);color:#fff}
.st-plan{display:flex;justify-content:space-between;gap:10px;align-items:center;border:1.5px solid var(--line);border-radius:11px;padding:11px 13px;margin:8px 0;background:var(--surface)}.st-plan small{display:block;color:var(--mute)}.st-plan.no{opacity:.75;border-style:dashed}
.st-opt{display:inline-block;margin:0 6px 8px 0;font:600 14px system-ui;padding:8px 11px;border-radius:9px;border:1.5px solid var(--line);background:var(--surface);color:var(--ink);cursor:pointer}.st-opt[aria-pressed="true"]{background:rgba(233,209,147,.22);border-color:var(--sea)}
.st-line{display:flex;justify-content:space-between;gap:12px;padding:7px 0;border-bottom:1px dashed var(--line);font-size:15px}.st-line b{white-space:nowrap}
.st-total{display:flex;justify-content:space-between;font-size:18px;font-weight:800;padding-top:10px}.st-pend{color:#a15c00;font-weight:600}.st-bad{color:#b3261e;font-weight:700}.st-ok{color:var(--sea);font-weight:700}
.st-msg{font-weight:600;margin:10px 0}.st-pre{background:#0e2f36;color:#dcefe8;border-radius:11px;padding:13px 15px;font:13px/1.5 ui-monospace,monospace;white-space:pre-wrap;word-break:break-word;max-height:300px;overflow:auto}
.st-env{display:flex;gap:8px;flex-wrap:wrap;margin:8px 0}.st-env span{background:#eef6f3;border:1px solid var(--line);border-radius:8px;padding:6px 10px;font-size:14px;font-weight:600}</style>`;
  const studioScript = `<script>
{var K='';try{K=localStorage.getItem('cph_key')||sessionStorage.getItem('cph_key')||'';}catch(e){}
var root=document.getElementById('stApp');
var escS=function(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});};
var money=function(c){return c===null||c===undefined?null:'$'+Math.round(c/100).toLocaleString('en-US');};
var priceH=function(c,pre){return c===null||c===undefined?'<span class="st-pend">price pending</span>':escS(money(c))+(pre?' <span class="st-pend">(suggested — the builder confirms)</span>':'');};
async function api(m,p,b){var r=await fetch('/api/v1'+p,{method:m,headers:{authorization:'Bearer '+K,'content-type':'application/json'},body:b===undefined?undefined:JSON.stringify(b)});var t=await r.text();var j=null;try{j=JSON.parse(t);}catch(e){j=t;}if(!r.ok){var er=new Error((j&&j.error)||('Error '+r.status));er.status=r.status;er.data=j;throw er;}return j;}
var ST={me:null,projects:null,cur:null,fit:null,lib:null,preview:null,intel:null,msg:'',design:null,models:null,engines:null,hi:null,hiLenders:null,hiLotId:null,hiFit:null,hiFitFor:null};
function stepsHtml(){var p=ST.cur&&ST.cur.project;var s1=!!p;var s2=!!(p&&p.parcelId);var s3=!!(p&&p.planId);var s4=s3&&ST.lib;var fin=ST.cur&&ST.cur.register&&(ST.cur.register.finalTotalCents!==null&&ST.cur.register.finalTotalCents!==undefined);var cur=!s1?0:!s2?1:!s3?2:!fin?3:4;var names=['1 · Your project','2 · The lot','3 · The house','4 · Your choices','5 · The price check'];return '<div class="st-steps">'+names.map(function(n,i){return '<span class="'+(i<cur||(i===4&&fin)?'done':i===cur?'on':'')+'">'+n+'</span>';}).join('')+'</div>';}
function msgHtml(){return ST.msg?'<p class="st-msg" role="status">'+escS(ST.msg)+'</p>':'';}
async function boot(){if(!K){viewSignin('');return;}try{ST.me=await api('GET','/me');}catch(e){viewSignin(e.message);return;}try{ST.projects=await api('GET','/projects');viewStudio();}catch(e){if(e.status===403){viewHomeownerStudio();}else{viewSignin(e.message);}}}
function viewSignin(err){root.innerHTML='<div class="st-card"><h3>Sign in to design</h3><p>The studio works on your own record — sign in and your projects, your lot and your builder\u2019s prices are right here. New here? Start at the Welcome Hub and your entry carries straight into the studio.</p>'+(err?'<p class="st-bad">'+escS(err)+'</p>':'')+'<form id="stLogin" class="st-row"><input id="stEmail" type="email" placeholder="Email" autocomplete="username" required><input id="stPass" type="password" placeholder="Password" autocomplete="current-password" required><button class="btn pri" type="submit">Sign in</button></form><p style="margin-top:12px"><a class="btn" href="/app">Welcome Hub — sign in with an account key, or start as a new customer</a></p></div>';
document.getElementById('stLogin').addEventListener('submit',async function(e){e.preventDefault();try{var r=await fetch('/api/v1/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:document.getElementById('stEmail').value.trim(),password:document.getElementById('stPass').value})});var j=await r.json();if(!r.ok)throw new Error(j.error||'Sign-in failed');K=j.sessionToken;try{localStorage.setItem('cph_key',K);sessionStorage.setItem('cph_key',K);localStorage.setItem('btk_token',K);sessionStorage.setItem('btk_token',K);}catch(_){}ST.msg='Signed in — welcome to the studio.';boot();}catch(e2){viewSignin(e2.message);}});}
// Homeowner studio (Miguel, Dec 2 2026 fix): a signed-in homeowner lands
// in the studio flow itself — the five steps on their own record — not a
// descriptive card. Step 1 is the Welcome Hub two-minute path, run inline
// on the same /home-intake endpoints the Welcome Hub uses; Step 2 runs
// the Smart Land check / the top-three lot search inline and puts the lot
// on the record (/spine/intake-to-lot); Steps 3-5 read the same record —
// the lot's envelope, their choices, and the cap-vs-desired price check.
// No dead end: every step is either their live record or a working
// control, and every number is the homeowner's own — never a platform
// price, never an invented plan.
var HI_RANGES=[['100-400','$100K – $400K'],['400-750','$400K – $750K'],['750-1000','$750K – $1M'],['1000-2000','$1M – $2M'],['2000-4000','$2M – $4M'],['4000-8000','$4M – $8M'],['8000-plus','Over $8M']];
var HI_OPTIONS={increase_preapproval:'Get the pre-approval increased with your lender',add_proof:'Add personal funds — another proof, and proofs add up',reduce_build:'Reduce the build',raise_capital:'Raise more capital',more_proof:'Show another proof-of-funds letter — proofs add up',loan:'Ask for a loan'};
function hiStepsHtml(){var i=ST.hi&&ST.hi.intake;var s1=!!(i&&i.ownsLand!==null&&i.timeline&&i.budgetRangeId&&i.payment);var lot=!!(i&&(i.landReport||(i.side2&&i.side2.pickedParcelId)));var s5=!!(ST.hi&&ST.hi.match&&ST.hi.match.capCents!==null&&i&&i.desiredBuildCents!==null);var cur=!s1?0:!lot?1:3;if(s5)cur=4;var names=['1 · Your project','2 · The lot','3 · The house','4 · Your choices','5 · The price check'];return '<div class="st-steps">'+names.map(function(n,x){var done=(x===0&&s1)||(x===1&&lot)||(x===2&&lot)||(x===4&&s5);return '<span class="'+(done?'done':x===cur?'on':'')+'">'+n+'</span>';}).join('')+'</div>';}
function hiFactsHtml(rep){var h='';if(!rep)return h;var facts={};(rep.facts||[]).forEach(function(f){facts[f.label]=f;});h+='<div class="st-env">'+(facts['Lot size']&&facts['Lot size'].value?'<span>Lot '+escS(facts['Lot size'].value)+'</span>':'')+(facts['Zoning']&&facts['Zoning'].value?'<span>Zoning '+escS(facts['Zoning'].value)+'</span>':'')+(facts['Flood zone']&&facts['Flood zone'].value?'<span>Flood '+escS(facts['Flood zone'].value)+'</span>':'')+'</div>';
if(rep.buildable){var b=rep.buildable;h+='<p>The buildable envelope: about <b>'+Number(b.buildableWidthFt).toLocaleString('en-US')+' × '+Number(b.buildableDepthFt).toLocaleString('en-US')+' ft</b> — largest home about <b>'+Number(b.maxHomeSqFt).toLocaleString('en-US')+' sq ft</b> over '+b.maxStories+(b.maxStories===1?' story':' stories')+', max height '+b.maxHeightFt+' ft, lot coverage capped at '+b.maxCoveragePct+'%.</p>';}
var v=rep.verdict||[];if(v.length)h+=v.map(function(line){return '<p>'+escS(line)+'</p>';}).join('');return h;}
function hiProofHtml(kind){var isP=kind==='proof';var c=(ST.hi&&ST.hi.carried)||{};var tot=isP?(c.proof&&c.proof.totalCents):(c.preApproval&&c.preApproval.totalCents);
var h='<form id="'+(isP?'hsProof':'hsLetter')+'" class="st-row" style="margin-top:10px"><span>'+(isP?'Proof of funds':'Pre-approval letter')+':</span><input type="file" id="'+(isP?'hsProofFile':'hsLetterFile')+'" required><input id="'+(isP?'hsProofAmt':'hsLetterAmt')+'" placeholder="Amount it shows ($)" inputmode="numeric" required><button class="btn" type="submit">Add it to my record</button></form>';
if(tot)h+='<p>On record so far: <b>'+escS(money(tot))+'</b>'+(isP&&c.proof&&c.proof.covered===false?' — that is '+escS(money(c.proof.shortByCents))+' short of your range\u2019s floor. Add another proof, or the shortfall stays flagged in plain words on the record.':'')+'</p>';return h;}
function hiLenderStopHtml(){var ls=ST.hiLenders||[];var h='<div class="st-plan no"><span><b>One stop, by design:</b> on the loan path with no pre-approval letter yet, nothing else can move — no land check, no design, no match. Get the letter from one of the platform\u2019s three preferred lending vendors, then upload it right here and the path resumes where you left it.</span></div>';
if(ls.length)h+=ls.map(function(L){return '<p><b>'+escS(L.name)+'</b>'+(L.note?' — '+escS(L.note):'')+'</p>';}).join('');
return h+hiProofHtml('letter');}
function hiStep1(){var hi=ST.hi||{};var i=hi.intake;var c=hi.carried;var h='<div class="st-card"><h3>Step 1 · Your project — the two-minute path</h3>';
if(!i)h+='<p>Four quick answers, saved on your record as you go. They carry into the land check, the design and the build — you never answer them twice.</p>';
if(i&&(i.timeline==='60d'||i.timeline==='90d')&&i.startChoice==='wait')h+='<p class="st-msg">You chose to wait — your answers are saved, and nothing runs until you start.</p><p class="st-row"><button type="button" class="btn pri" data-hi="start-now">Start now</button></p>';
h+='<h4>Do you already have your lot?</h4><div class="st-row"><button type="button" class="st-seg" data-hi="lot-yes" aria-pressed="'+(!!i&&i.ownsLand===true)+'">Yes, I have a lot</button><button type="button" class="st-seg" data-hi="lot-no" aria-pressed="'+(!!i&&i.ownsLand===false)+'">No — I\u2019m looking for a lot</button></div>';
if(i&&i.ownsLand!==null){
h+='<h4>When do you want to build?</h4><div class="st-row">'+[['30d','Next 30 days'],['60d','Next 60 days'],['90d','Next 90 days']].map(function(t){return '<button type="button" class="st-seg" data-hi-timing="'+t[0]+'" aria-pressed="'+(i.timeline===t[0])+'">'+t[1]+'</button>';}).join('')+'</div>';
if((i.timeline==='60d'||i.timeline==='90d')&&!i.startChoice)h+='<div class="st-row" style="margin-top:8px"><button type="button" class="st-seg" data-hi="start-now">Start now</button><button type="button" class="st-seg" data-hi="start-wait">I\u2019ll wait</button></div>';
h+='<h4>Your budget range</h4><div class="st-row">'+HI_RANGES.map(function(r){return '<button type="button" class="st-seg" data-hi-range="'+r[0]+'" aria-pressed="'+(i.budgetRangeId===r[0])+'">'+r[1]+'</button>';}).join('')+'</div>';
h+='<h4>What kind of project is it?</h4><div class="st-row"><button type="button" class="st-seg" data-hi="kind-presale" aria-pressed="'+(i.projectKind!=='spec')+'">For a buyer — sold before the build</button><button type="button" class="st-seg" data-hi="kind-spec" aria-pressed="'+(i.projectKind==='spec')+'">Spec house — build to sell later</button></div>';
if(i.projectKind==='spec')h+='<p class="st-ok">Spec house: it is built to be sold later, so there is no buyer yet — no pre-approval letter and no proof of funds on this path. Step 2 checks the lot, and the project goes on your record from there. You can switch back to a buyer project here at any time; nothing you entered is lost.</p>';
if(i.projectKind!=='spec'){
h+='<h4>How are you funding it?</h4><div class="st-row"><button type="button" class="st-seg" data-hi="pay-funds" aria-pressed="'+(i.payment==='cash')+'">Personal funds</button><button type="button" class="st-seg" data-hi="pay-loan" aria-pressed="'+(i.payment==='loan')+'">Loan</button></div>';
if(i.payment==='cash')h+=hiProofHtml('proof');
if(i.payment==='loan'){h+='<div class="st-row" style="margin-top:8px"><button type="button" class="st-seg" data-hi="lender-has" aria-pressed="'+(i.lenderStatus==='has_lender')+'">I have a lender</button><button type="button" class="st-seg" data-hi="lender-needs" aria-pressed="'+(i.lenderStatus==='needs_lender')+'">I need a lender</button></div>';
if(i.lenderStatus==='needs_lender'&&!(c&&c.preApproval&&c.preApproval.totalCents))h+=hiLenderStopHtml();
else if(i.lenderStatus)h+=hiProofHtml('letter');}}
if(c&&c.capCents)h+='<p class="st-ok">Your funding cap on record: '+escS(money(c.capCents))+' — it carries into Smart Land and the design.</p>';}
return h+'</div>';}
function hiStep2(){var hi=ST.hi||{};var i=hi.intake;var h='<div class="st-card"><h3>Step 2 · The lot</h3>';
if(!i||i.ownsLand===null)return h+'<p>Answer the first question in Step 1 — have a lot, or looking — and this step opens on your answer.</p></div>';
if(i.ownsLand){var rep=i.landReport;
if(rep&&rep.parcel){h+='<p>Checked on your record: <b>'+escS(rep.parcel.address||rep.parcel.folio)+'</b> — folio '+escS(rep.parcel.folio)+'.</p>'+hiFactsHtml(rep);
if(rep.manual)h+='<p class="st-msg"><b>Pending verification:</b> this lot was entered by hand, so it is flagged on the record until the county check confirms it. Nothing about it is treated as verified.</p>';
else h+='<p><b>Confirm this is your lot before you put it on your record:</b> county address <b>'+escS(rep.parcel.address||'')+'</b>, folio <b>'+escS(rep.parcel.folio)+'</b>'+(rep.parcel.owner?', owner on record <b>'+escS(rep.parcel.owner)+'</b>':'')+'.'+(rep.matchedBy==='address'?' This parcel was matched by the address text — a near-matching address can be a different lot, so check the folio and owner.':'')+'</p>';
if(ST.hiLotId)h+='<p class="st-ok">This lot is on your record (lot '+escS(ST.hiLotId)+') — the design, lending, the build and Warranty &amp; Service read the same lot from here.</p><p class="st-row"><button type="button" class="btn" data-hi="remove-lot">Remove this lot from my record</button></p>';
else h+='<p class="st-row"><button type="button" class="btn pri" data-hi="adopt">Make this my lot</button></p>';
h+='<h4>Check a different lot</h4>';}
if(rep&&rep.found===false){h+='<p class="st-msg">'+escS(rep.message||'No parcel matched that.')+'</p>';
var cands=i.landCandidates||[];if(cands.length)h+='<h4>Is it one of these?</h4>'+cands.map(function(cd){return '<p class="st-row"><button type="button" class="btn" data-hi-cand="'+escS(cd.folio)+'">'+escS(cd.folio)+' — '+escS(cd.address)+'</button></p>';}).join('');}
h+='<form id="hsLand" class="st-row"><input id="hsLandQ" placeholder="Street address — or folio / parcel number" required><button class="btn pri" type="submit">Run the Smart Land check</button></form><div id="hsSugg"></div><p class="cap">The same check as Smart Land, run on your record: every fact names its source. Start typing an address and the county\u2019s own matching addresses drop down — pick yours.</p>';
h+='<h4>The check can\u2019t find your lot?</h4><p class="cap">Enter it by hand and keep moving — the lot goes on your record flagged <b>pending verification</b> until the county record confirms it. You are never blocked here.</p><form id="hsManual" class="st-row"><input id="hsManAddr" placeholder="Lot address (street, city)" required><input id="hsManFolio" placeholder="Parcel / folio number" required><button class="btn" type="submit">Enter the lot by hand</button></form>';
return h+'</div>';}
var s2=i.side2||{};var dol=function(v){return v===null||v===undefined?'':String(Math.round(v/100));};
h+='<h4>Your budgets — land and construction separately, or one combined</h4><form id="hsBudgets" class="st-row"><input id="hsLandBudget" placeholder="Land budget ($)" inputmode="numeric" value="'+escS(dol(s2.landBudgetCents))+'"><input id="hsConstBudget" placeholder="Construction budget ($)" inputmode="numeric" value="'+escS(dol(s2.constructionBudgetCents))+'"><input id="hsCombBudget" placeholder="Or combined, land included ($)" inputmode="numeric" value="'+escS(dol(s2.combinedBudgetCents))+'"><button class="btn" type="submit">Save my budgets</button></form>';
h+='<h4>The area you want</h4><form id="hsZip" class="st-row"><input id="hsZipIn" placeholder="5-digit zip code" inputmode="numeric" maxlength="5" value="'+escS(s2.zip||'')+'"><button class="btn" type="submit">Save the area</button></form>';
h+='<h4>Top-three lot search</h4><form id="hsSearch" class="st-row"><input id="hsCost" placeholder="Your cost per sq ft ($) — optional" inputmode="numeric" value="'+escS(dol(s2.costPerSqFtCents))+'"><button class="btn pri" type="submit">Search the top three lots</button></form>';
var res=s2.results||[];
if(s2.pickedParcelId){var pk=res.filter(function(r){return r.parcelId===s2.pickedParcelId;})[0];h+='<p class="st-ok">Your lot is picked'+(pk?': <b>'+escS(pk.address)+'</b> — '+escS(money(pk.listPriceCents))+', a home up to '+Number(pk.maxHomeSqFt).toLocaleString('en-US')+' sq ft':'')+'.</p>';
if(ST.hiLotId)h+='<p class="st-ok">It is on your record (lot '+escS(ST.hiLotId)+') — the design, lending, the build and Warranty &amp; Service read the same lot from here.</p><p class="st-row"><button type="button" class="btn" data-hi="remove-lot">Remove this lot from my record</button></p>';
else h+='<p class="st-row"><button type="button" class="btn pri" data-hi="adopt">Put this lot on my record</button></p>';}
else if(res.length){h+=res.map(function(r){return '<div class="st-plan"><span><b>'+escS(r.address)+'</b><small>'+escS(money(r.listPriceCents))+' · home up to '+Number(r.maxHomeSqFt).toLocaleString('en-US')+' sq ft · leaves '+escS(money(r.constructionMoneyCents))+' for construction'+(r.buildableSqFt?' · about '+Number(r.buildableSqFt).toLocaleString('en-US')+' sq ft of home at your cost':'')+'</small></span><button type="button" class="btn pri" data-hi-pick="'+escS(r.parcelId)+'">Pick this lot</button></div>';}).join('');}
else if(s2.searchAsked)h+='<p>No land fits your land budget right now — raise the land budget (shifting money from construction) or widen the area, then search again.</p>';
return h+'</div>';}
function hiStep3(){var hi=ST.hi||{};var i=hi.intake;var h='<div class="st-card"><h3>Step 3 · The house</h3>';
var rep=i&&i.landReport;var picked=i&&i.side2&&i.side2.pickedParcelId;
if(!rep&&!picked)return h+'<p>Once your lot is on the record (Step 2), this step shows what the lot can legally hold — and the houses that fit it, once your builder loads their plans on your record.</p></div>';
if(rep&&rep.parcel)h+='<p>What your lot can hold, from its Smart Land check:</p>'+hiFactsHtml(rep);
if(picked){var v=((i.side2&&i.side2.results)||[]).filter(function(r){return r.parcelId===picked;})[0];if(v)h+='<p>Your picked lot allows a home up to <b>'+Number(v.maxHomeSqFt).toLocaleString('en-US')+' sq ft</b> — '+escS(v.address)+'.</p>';}
if(ST.hiFit){var F=ST.hiFit;
if(F.fits&&F.fits.length)h+='<h4>Houses that fit this lot</h4>'+F.fits.map(function(r){return '<div class="st-plan"><span><b>'+escS(r.plan.name)+'</b><small>'+(r.plan.sqFt?Number(r.plan.sqFt).toLocaleString('en-US')+' sq ft':'')+'</small></span></div>';}).join('');
else h+='<p>No builder plans are loaded on your record yet, so no house is offered here yet — the fit check just ran against your builder\u2019s catalog and it is empty. The envelope above is the test every plan has to pass, and the moment your builder loads plans, the ones that fit appear here, checked.</p>';
if(F.doesNotFit&&F.doesNotFit.length)h+='<h4>Checked and does not fit</h4>'+F.doesNotFit.map(function(r){return '<div class="st-plan no"><span><b>'+escS(r.plan.name)+'</b><small>'+escS(((r.fit||{}).reasons||[]).join(' '))+'</small></span></div>';}).join('');}
else if(!picked)h+='<p>Plans are your builder\u2019s catalog on this record: when your builder opens your project, the houses that fit this lot appear here, each one checked against the envelope above — and a plan that does not fit is shown as checked-and-refused, with the reason.</p>';
return h+'</div>';}
function hiStep4(){var hi=ST.hi||{};var i=hi.intake;var c=hi.carried;var h='<div class="st-card"><h3>Step 4 · Your choices</h3>';
if(!i)return h+'<p>Your funding and timing choices from Step 1 land here as you make them.</p></div>';
var bits=[];if(i.timeline)bits.push('<span>Timing: next '+i.timeline.replace('d','')+' days</span>');if(c&&c.budgetRange)bits.push('<span>Budget range '+escS(c.budgetRange.label||c.budgetRange.id)+'</span>');if(i.payment)bits.push('<span>'+(i.payment==='loan'?'Loan':'Personal funds')+(i.lenderStatus?' · '+(i.lenderStatus==='has_lender'?'has a lender':'needs a lender'):'')+'</span>');if(c&&c.proof&&c.proof.totalCents)bits.push('<span>Proven funds '+escS(money(c.proof.totalCents))+'</span>');if(c&&c.preApproval&&c.preApproval.totalCents)bits.push('<span>Pre-approval '+escS(money(c.preApproval.totalCents))+'</span>');
if(bits.length)h+='<div class="st-env">'+bits.join('')+'</div>';
h+='<h4>The home you want to build</h4><form id="hsDesired" class="st-row"><input id="hsDesiredAmt" placeholder="Desired build ($)" inputmode="numeric" value="'+(i.desiredBuildCents?String(Math.round(i.desiredBuildCents/100)):'')+'"><button class="btn" type="submit">Save on my record</button></form><p class="cap">Your number, not a platform price — Step 5 checks it against your funding cap.</p>';
return h+'</div>';}
function hiStep5(){var hi=ST.hi||{};var i=hi.intake;var m=hi.match;var h='<div class="st-card"><h3>Step 5 · The price check</h3>';
if(!i||!m)return h+'<p>When your funding cap and the home you want are both on the record, the check runs here — your numbers only, never a platform price.</p></div>';
h+='<div class="st-line"><span>Your funding cap</span><b>'+(m.capCents===null||m.capCents===undefined?'not set yet':escS(money(m.capCents)))+'</b></div><div class="st-line"><span>Proven personal funds</span><b>'+escS(money(m.provenCashCents))+'</b></div><div class="st-line"><span>Pre-approved by letter</span><b>'+escS(money(m.preApprovedCents))+'</b></div><div class="st-line"><span>The home you want</span><b>'+(m.desiredCents===null||m.desiredCents===undefined?'not set yet':escS(money(m.desiredCents)))+'</b></div>';
if(m.stopped){h+='<p class="st-bad">Your desired build is '+escS(money(m.shortfallCents))+' over your cap — the path stops here, by design, until one of these moves:</p><ul>'+(m.options||[]).map(function(o){return '<li>'+escS(HI_OPTIONS[o]||o)+'</li>';}).join('')+'</ul>';}
else if(i.status==='ready_for_match')h+='<p class="st-ok">Your record is complete — budget, funding cap and lot on one record. From here your builder opens the project on this same record: the design prices against your cap, and nothing starts over.</p>';
else{var miss=[];if(m.capCents===null||m.capCents===undefined)miss.push('your funding cap (Step 1)');if(m.desiredCents===null||m.desiredCents===undefined)miss.push('the home you want (Step 4)');if(!(i.landReport||(i.side2&&i.side2.pickedParcelId)))miss.push('your lot (Step 2)');h+='<p>Still open: '+escS(miss.length?miss.join(' · '):'nothing — the check is ready')+'.</p>';}
return h+'</div>';}
async function viewHomeownerStudio(){try{ST.hi=await api('GET','/home-intake');}catch(e){viewSignin(e.message);return;}
try{var ml=await api('GET','/spine/my-lot');ST.hiLotId=(ml&&ml.lot&&(ml.lot.projectId||ml.lot.hasEnvelope))?ml.lot.id:null;}catch(e){ST.hiLotId=null;}
var i=ST.hi&&ST.hi.intake;
if(i&&i.payment==='loan'&&i.lenderStatus==='needs_lender'&&!(ST.hi.carried&&ST.hi.carried.preApproval&&ST.hi.carried.preApproval.totalCents)&&!ST.hiLenders){try{var L=await api('GET','/home-intake/preferred-lenders');ST.hiLenders=L.lenders||[];}catch(e){ST.hiLenders=[];}}
if(i&&i.side2&&i.side2.pickedParcelId&&ST.hiFitFor!==i.side2.pickedParcelId){try{ST.hiFit=await api('GET','/plans/fit?parcelId='+encodeURIComponent(i.side2.pickedParcelId)+'&system=wood_panel');ST.hiFitFor=i.side2.pickedParcelId;}catch(e){ST.hiFit=null;ST.hiFitFor=i.side2.pickedParcelId;}}
var h='<p class="cap">Signed in as '+escS(ST.me.email)+' · homeowner <button type="button" class="st-seg" id="stOut">Sign out</button></p>'+hiStepsHtml()+msgHtml()+hiStep1()+hiStep2()+hiStep3()+hiStep4()+hiStep5();
root.innerHTML=h;wireHomeowner();}
async function hiUpload(fileId,amtId,kind){var inp=document.getElementById(fileId);var f=inp&&inp.files&&inp.files[0];if(!f)throw new Error('Pick the file first');var amt=Number(String(document.getElementById(amtId).value).replace(/[$,\s]/g,''));if(!(amt>0))throw new Error('Enter the amount the document shows');
var up=await fetch('/api/v1/files',{method:'POST',headers:{authorization:'Bearer '+K,'content-type':f.type||'application/octet-stream','x-file-name':f.name},body:f});var fj=null;try{fj=await up.json();}catch(e){}if(!up.ok)throw new Error((fj&&fj.error)||'The upload failed');
return api('POST',kind==='proof'?'/home-intake/proof':'/home-intake/preapproval',{sha256:fj.sha256,fileName:f.name,amountCents:Math.round(amt*100)});}
function wireHomeowner(){var out=document.getElementById('stOut');if(out)out.addEventListener('click',async function(){try{await api('POST','/auth/logout',{});}catch(e){}K='';try{localStorage.removeItem('cph_key');sessionStorage.removeItem('cph_key');localStorage.removeItem('btk_token');sessionStorage.removeItem('btk_token');}catch(e){}ST.cur=null;viewSignin('');});
var again=function(){viewHomeownerStudio();};
document.querySelectorAll('[data-hi]').forEach(function(b){b.addEventListener('click',async function(){var a=b.getAttribute('data-hi');try{
if(a==='lot-yes')ST.hi=await api('POST','/home-intake',{ownsLand:true});
else if(a==='lot-no')ST.hi=await api('POST','/home-intake',{ownsLand:false});
else if(a==='start-now')ST.hi=await api('POST','/home-intake',{startChoice:'now'});
else if(a==='start-wait'){ST.hi=await api('POST','/home-intake',{startChoice:'wait'});ST.msg='Saved — we will be here when you are ready.';}
else if(a==='pay-funds')ST.hi=await api('POST','/home-intake',{payment:'cash'});
else if(a==='pay-loan')ST.hi=await api('POST','/home-intake',{payment:'loan'});
else if(a==='kind-presale')ST.hi=await api('POST','/home-intake',{projectKind:'presale'});
else if(a==='kind-spec'){ST.hi=await api('POST','/home-intake',{projectKind:'spec'});ST.msg='Spec house — no buyer yet, so no letter and no proof of funds. Step 2 checks the lot.';}
else if(a==='remove-lot'){await api('POST','/spine/intake-lot/remove',{});ST.hi=await api('GET','/home-intake');ST.hiLotId=null;ST.msg='Lot removed from your record. Check the right lot whenever you are ready.';}
else if(a==='lender-has')ST.hi=await api('POST','/home-intake',{lenderStatus:'has_lender'});
else if(a==='lender-needs')ST.hi=await api('POST','/home-intake',{lenderStatus:'needs_lender'});
else if(a==='adopt'){var r=await api('POST','/spine/intake-to-lot',{});ST.hiLotId=(r.lot&&r.lot.id)||r.id||ST.hiLotId;ST.msg=r.waiting?'Saved — the lot record waits with your intake until you start.':'Your lot is on your record — it carries into design, the build and Warranty from here.';}
again();}catch(e){ST.msg=e.message;again();}});});
document.querySelectorAll('[data-hi-timing]').forEach(function(b){b.addEventListener('click',async function(){try{ST.hi=await api('POST','/home-intake',{timeline:b.getAttribute('data-hi-timing')});again();}catch(e){ST.msg=e.message;again();}});});
document.querySelectorAll('[data-hi-range]').forEach(function(b){b.addEventListener('click',async function(){try{ST.hi=await api('POST','/home-intake',{budgetRangeId:b.getAttribute('data-hi-range')});again();}catch(e){ST.msg=e.message;again();}});});
document.querySelectorAll('[data-hi-pick]').forEach(function(b){b.addEventListener('click',async function(){try{var r=await api('POST','/home-intake/pick-lot',{parcelId:b.getAttribute('data-hi-pick')});ST.hi=r;ST.msg='Lot picked — it is saved on your record.';again();}catch(e){ST.msg=e.message;again();}});});
var pf=document.getElementById('hsProof');if(pf)pf.addEventListener('submit',async function(e){e.preventDefault();try{ST.hi=await hiUpload('hsProofFile','hsProofAmt','proof');ST.msg='Proof added — letters add up, and the cap carries forward.';again();}catch(e2){ST.msg=e2.message;again();}});
var lf=document.getElementById('hsLetter');if(lf)lf.addEventListener('submit',async function(e){e.preventDefault();try{ST.hi=await hiUpload('hsLetterFile','hsLetterAmt','letter');ST.msg='Letter on record — its amount is your cap, and the path resumes.';again();}catch(e2){ST.msg=e2.message;again();}});
var lc=document.getElementById('hsLand');if(lc)lc.addEventListener('submit',async function(e){e.preventDefault();try{ST.hi=await api('POST','/home-intake/land-check',{query:document.getElementById('hsLandQ').value.trim()});ST.msg='Smart Land check saved to your record.';again();}catch(e2){ST.msg=e2.message;again();}});
document.querySelectorAll('[data-hi-cand]').forEach(function(b){b.addEventListener('click',async function(){try{ST.hi=await api('POST','/home-intake/land-check',{query:b.getAttribute('data-hi-cand')});ST.msg='Checked from the county list — confirm the folio and owner are your lot, then make it yours.';again();}catch(e){ST.msg=e.message;again();}});});
var mf=document.getElementById('hsManual');if(mf)mf.addEventListener('submit',async function(e){e.preventDefault();try{ST.hi=await api('POST','/home-intake/manual-lot',{address:document.getElementById('hsManAddr').value.trim(),folio:document.getElementById('hsManFolio').value.trim()});ST.msg='Lot entered by hand — it is on your record flagged pending verification.';again();}catch(e2){ST.msg=e2.message;again();}});
var lq=document.getElementById('hsLandQ');var sg=document.getElementById('hsSugg');
if(lq&&sg){var sgT=null,sgN=0;var sgHide=function(){sg.innerHTML='';};
lq.addEventListener('input',function(){var q=lq.value.trim();if(sgT)clearTimeout(sgT);if(q.length<3){sgN++;sgHide();return;}
sgT=setTimeout(async function(){var my=++sgN;try{var r=await api('POST','/home-intake/address-suggest',{query:q});if(my!==sgN)return;sg.innerHTML='';(r.suggestions||[]).forEach(function(s){var b=document.createElement('button');b.type='button';b.className='btn';b.style.display='block';b.style.marginTop='6px';b.textContent=s.label;b.addEventListener('click',async function(){sgHide();try{ST.hi=await api('POST','/home-intake/land-check',{query:s.value});ST.msg='Smart Land check saved to your record.';again();}catch(e2){ST.msg=e2.message;again();}});sg.appendChild(b);});}catch(_){if(my===sgN)sgHide();}},260);});
lq.addEventListener('blur',function(){setTimeout(sgHide,200);});}
var bf=document.getElementById('hsBudgets');if(bf)bf.addEventListener('submit',async function(e){e.preventDefault();var g=function(id){var v=document.getElementById(id).value.replace(/[$,\s]/g,'');return v?Math.round(Number(v)*100):null;};var body={};var comb=g('hsCombBudget');if(comb!==null)body.combinedBudgetCents=comb;else{body.landBudgetCents=g('hsLandBudget');body.constructionBudgetCents=g('hsConstBudget');}try{ST.hi=await api('POST','/home-intake/side2-budgets',body);ST.msg='Budgets saved — they travel with the search.';again();}catch(e2){ST.msg=e2.message;again();}});
var zf=document.getElementById('hsZip');if(zf)zf.addEventListener('submit',async function(e){e.preventDefault();try{ST.hi=await api('POST','/home-intake/zip',{zip:document.getElementById('hsZipIn').value.trim()});again();}catch(e2){ST.msg=e2.message;again();}});
var sf=document.getElementById('hsSearch');if(sf)sf.addEventListener('submit',async function(e){e.preventDefault();var cv=document.getElementById('hsCost').value.replace(/[$,\s]/g,'');var body=cv?{costPerSqFtCents:Math.round(Number(cv)*100)}:{};try{var r=await api('POST','/home-intake/lot-search',body);ST.hi=r;if(r.message)ST.msg=r.message;again();}catch(e2){ST.msg=e2.message;again();}});
var df=document.getElementById('hsDesired');if(df)df.addEventListener('submit',async function(e){e.preventDefault();var v=Number(document.getElementById('hsDesiredAmt').value.replace(/[$,\s]/g,''));try{if(!(v>0))throw new Error('Enter the desired build in dollars');ST.hi=await api('POST','/home-intake',{desiredBuildCents:Math.round(v*100)});ST.msg='Saved — Step 5 has the check.';again();}catch(e2){ST.msg=e2.message;again();}});}
function regHtml(){var r=ST.cur.register;if(!r)return '';var h='<div class="st-card"><h3>The price check — your register</h3>';h+=r.lines.map(function(l){return '<div class="st-line"><span>'+escS(l.label)+(l.note?' <span class="st-pend">'+escS(l.note)+'</span>':'')+'</span><b>'+priceH(l.priceCents,l.preliminary)+'</b></div>';}).join('');
if(r.finalTotalCents!==null&&r.finalTotalCents!==undefined){h+='<div class="st-total"><span>Total</span><span>'+escS(money(r.finalTotalCents))+'</span></div>';}else{h+='<div class="st-total"><span>Total</span><span class="st-pend">stays blank until every line is priced</span></div>';if(r.preliminaryTotalCents!==null&&r.preliminaryTotalCents!==undefined)h+='<div class="st-line"><span>Preliminary total (includes suggested prices)</span><b>'+escS(money(r.preliminaryTotalCents))+'</b></div>';if(r.pendingCount)h+='<p class="st-pend">'+r.pendingCount+' line(s) still waiting on the builder\u2019s price: '+escS((r.pendingLabels||[]).join('; '))+'</p>';}
h+='<div class="st-line"><span>Budget</span><b>'+escS(money(r.budgetCents))+'</b></div><div class="st-line"><span>Remaining</span><b class="'+(r.remainingCents<0?'st-bad':'st-ok')+'">'+escS(money(r.remainingCents))+'</b></div>';if(r.remainingCents<0)h+='<p class="st-bad">Over budget — change a choice or raise the budget before this design can be approved.</p>';
var t=ST.cur.tradeoffs||[];if(t.length)h+='<h4>Trade-offs the platform flags</h4>'+t.map(function(x){return '<p>'+escS(typeof x==='string'?x:(x.message||x.label||JSON.stringify(x)))+'</p>';}).join('');return h+'</div>';}
function lotHtml(){var p=ST.cur.project;var h='<div class="st-card"><h3>Step 2 · The lot</h3>';if(p.parcelId){h+='<p>Designing on parcel <b>'+escS(p.parcelId)+'</b> — the same lot record Smart Land checked and the build will read.</p>';if(ST.intel){var env=ST.intel.envelope||{};h+='<div class="st-env"><span>'+(env.buildable?'Buildable':'Not buildable yet')+'</span>'+(env.maxHomeSqFt?'<span>Up to '+Number(env.maxHomeSqFt).toLocaleString('en-US')+' sq ft of home</span>':'')+(ST.intel.parcel&&ST.intel.parcel.address?'<span>'+escS(ST.intel.parcel.address)+'</span>':'')+'</div>';var sum=ST.intel.summary||[];if(sum.length)h+=sum.map(function(s){return '<p>'+escS(s)+'</p>';}).join('');}}else{h+='<p>No lot attached yet. Parcels live in your builder\u2019s catalog — paste the parcel id to attach it, or check any lot first in <a href="/smart-land">Smart Land</a> and have it loaded.</p>';}
h+='<form id="stLot" class="st-row"><input id="stParcel" placeholder="Parcel id from the catalog" value="'+escS(p.parcelId||'')+'"><button class="btn" type="submit">Attach this lot</button></form></div>';return h;}
function houseHtml(){var p=ST.cur.project;var h='<div class="st-card"><h3>Step 3 · The house</h3>';if(!p.parcelId)return h+'<p>Attach the lot first — the studio only offers houses the lot can legally hold.</p></div>';
var systems=['stick_built','wood_panel','concrete_panel','steel'];var nice=function(s){return s.replace(/_/g,' ').replace(/^./,function(x){return x.toUpperCase();});};
h+='<h4>Build system</h4><div class="st-row">'+systems.map(function(s){return '<button type="button" class="st-seg" data-system="'+s+'" aria-pressed="'+(p.structuralSystem===s)+'">'+escS(nice(s))+'</button>';}).join('')+'</div>';
if(ST.fit){h+='<h4>Houses that fit this lot</h4>';if(!ST.fit.fits.length)h+='<p>No plan in the catalog fits this lot under this build system yet.</p>';
h+=ST.fit.fits.map(function(r){var pl=r.plan;var on=p.planId===pl.id;return '<div class="st-plan"><span><b>'+escS(pl.name)+'</b><small>'+(pl.beds?pl.beds+' bed · ':'')+(pl.baths?pl.baths+' bath · ':'')+(pl.sqFt?Number(pl.sqFt).toLocaleString('en-US')+' sq ft · ':'')+'base build '+priceH(pl.baseBuildPriceCents,pl.priceState==='suggested')+'</small></span><button type="button" class="btn'+(on?'':' pri')+'" data-plan="'+escS(pl.id)+'">'+(on?'Selected':'Select this house')+'</button></div>';}).join('');
if(ST.fit.doesNotFit.length)h+='<h4>Checked and does not fit</h4>'+ST.fit.doesNotFit.map(function(r){return '<div class="st-plan no"><span><b>'+escS(r.plan.name)+'</b><small>'+escS((r.fit.reasons||[]).join(' '))+'</small></span></div>';}).join('');
if(p.planId){var row=null;(ST.fit.fits.concat(ST.fit.doesNotFit)).forEach(function(r){if(r.plan.id===p.planId)row=r;});if(row&&row.fit.allowedElevations)h+='<h4>Exterior style</h4><div class="st-row">'+row.fit.allowedElevations.map(function(ev){return '<button type="button" class="st-seg" data-elev="'+escS(ev)+'" aria-pressed="'+(p.elevation===ev)+'">'+escS(ev)+'</button>';}).join('')+'</div>';}}
return h+'</div>';}
function optionsHtml(){var p=ST.cur.project;var h='<div class="st-card"><h3>Step 4 · Your choices</h3>';if(!p.planId)return h+'<p>Pick the house first — then every finish and option, priced with the builder\u2019s own numbers.</p></div>';if(!ST.lib)return h+'<p>Loading the options library…</p></div>';
ST.lib.filter(function(g){return g.category!=='build_path';}).forEach(function(g){var cat=g.category;h+='<h4>'+escS(cat.replace(/_/g,' '))+'</h4><div>'+(g.items||[]).map(function(it){var on=p.selections&&p.selections[cat]===it.id;return '<button type="button" class="st-opt" data-cat="'+escS(cat)+'" data-item="'+escS(it.id)+'" aria-pressed="'+on+'">'+escS(it.name)+(it.level?' ('+escS(it.level)+')':'')+' — '+priceH(it.priceCents,it.priceState==='suggested')+'</button>';}).join('')+'</div>';});
if(ST.preview){var pv=ST.preview;h+='<div class="st-plan"><span><b>Before this lands:</b> '+escS(pv.category.replace(/_/g,' '))+' changes by '+escS(pv.deltaLabel)+' — new total '+escS(money(pv.newTotalCents))+', remaining '+escS(money(pv.newRemainingCents))+'.</span><span class="st-row"><button type="button" class="btn pri" id="stConfirm">Confirm this choice</button><button type="button" class="btn" id="stCancelPv">Not yet</button></span></div>';}
return h+'</div>';}
var GATE_LABELS={setback_front_ft:'Front setback',setback_side_ft:'Side setback',setback_rear_ft:'Rear setback',max_height_ft:'Max height',max_lot_coverage_pct:'Lot coverage cap',max_impervious_pct:'Impervious surface cap',buildable_envelope_sqft:'Buildable envelope'};
var ITEM_LABELS={height_vs_gate:'Height vs. the land gate',coverage_vs_gate:'Coverage vs. the land gate',impervious_vs_gate:'Impervious surface vs. the land gate',footprint_vs_envelope:'Footprint vs. the buildable envelope',setback_front:'Front setback',setback_side:'Side setback',setback_rear:'Rear setback',design_wind_speed:'Design wind speed',code_edition:'Code edition'};
var TIER_MEANING={A:'Verified — a verified municipal code pack and permit workflow stand behind this design',B:'State — checks run against the cited state code pack; local amendments are not verified',C:'Engine default — no verified pack; the engine worked in its own default edition, named and unverified',D:'Tools only — design and renderings only; no code checking is claimed'};
var RENDER_TIERS=[['LIVE_PREVIEW','Live preview'],['PRODUCTION','Production'],['HERO','Hero still'],['AI_WALKTHROUGH','AI walkthrough — marketing only']];
function humanKey(k){if(ITEM_LABELS[k])return ITEM_LABELS[k];if(k.indexOf('permit.')===0)return 'Permit step — '+k.slice(7).replace(/_/g,' ');return k.replace(/_/g,' ').replace(/^./,function(ch){return ch.toUpperCase();});}
function srcLine(src){if(!src)return '';var bits=[];if(src.name)bits.push(src.name);if(src.section)bits.push(src.section);if(src.reviewer)bits.push('verified by '+src.reviewer);if(src.asOf)bits.push('as of '+src.asOf);return bits.length?'<small style="display:block;color:var(--mute)">'+escS(bits.join(' · '))+'</small>':'';}
function outcomeChip(o){var cls=o==='PASS'?'st-ok':o==='FAIL'?'st-bad':'st-pend';return '<span class="'+cls+'"><b>'+escS(o.replace('_',' '))+'</b></span>';}
function designResultHtml(){var d=ST.design;if(!d)return '';var h='';
if(d.kind==='error')return '<p class="st-bad" style="margin-top:12px">'+escS(d.message)+'</p>';
if(d.kind==='brief'){var b=d.data;h+='<h4>Design brief — the lot’s verdict as gates</h4>';
h+='<p><b>Design tier '+escS(b.designTier)+'</b> — '+escS(TIER_MEANING[b.designTier]||'')+'</p>';
h+=(b.gates||[]).map(function(g){return '<div class="st-line"><span>'+escS(GATE_LABELS[g.key]||humanKey(g.key))+(g.status==='VERIFIED'?srcLine(g.source):'')+'</span><b>'+(g.status==='VERIFIED'?escS(g.value)+' '+escS(g.unit||''):'<span class="st-pend">no source</span>')+'</b></div>';}).join('');
h+='<div class="st-line"><span>Code pack</span><b>'+escS(String(b.codePackStatus||'').replace('_',' '))+'</b></div><div class="st-line"><span>Permit workflow pack</span><b>'+escS(b.permitWorkflowStatus||'')+'</b></div>';
if(b.floodZone)h+='<div class="st-line"><span>Flood zone</span><b>'+escS(b.floodZone)+'</b></div>';
if(b.missing&&b.missing.length)h+='<p class="st-pend">'+b.missing.map(escS).join('<br>')+'</p>';
if(ST.models&&ST.models.length)h+='<h4>The model — one versioned model per house</h4>'+ST.models.map(function(m){return '<div class="st-line"><span>Version '+escS(m.version)+' · '+escS(m.engine||'')+'</span><b>'+(m.status==='CURRENT'?'<span class="st-ok">Current</span>':'<span class="st-pend">Superseded</span>')+'</b></div>';}).join('');
if(ST.engines)h+='<h4>Design engines — plugged, not built</h4>'+ST.engines.map(function(e){return '<div class="st-line"><span>'+escS(e.name)+'</span><b>'+(e.connected?'<span class="st-ok">Connected</span>':'<span class="st-pend">Not connected</span>')+'</b></div>';}).join('')+'<p>An engine that is not connected is named, never faked — no model is made up in its name.</p>';}
else if(d.kind==='assemble'){var a=d.data;var r=a.reported||{};h+='<h4>Model assembled — version '+escS(a.modelVersion)+'</h4>';
h+='<div class="st-line"><span>Engine</span><b>'+escS(a.engine||'')+'</b></div>';
if(r.heightFt!=null)h+='<div class="st-line"><span>Height</span><b>'+escS(r.heightFt)+' ft</b></div>';
if(r.stories!=null)h+='<div class="st-line"><span>Stories</span><b>'+escS(r.stories)+'</b></div>';
if(r.footprintSqFt!=null)h+='<div class="st-line"><span>Footprint</span><b>'+escS(Math.round(r.footprintSqFt).toLocaleString('en-US'))+' sq ft</b></div>';
if(r.lotCoveragePct!=null)h+='<div class="st-line"><span>Lot coverage</span><b>'+escS(r.lotCoveragePct)+'%</b></div>';
if(r.setbacksFt)h+='<div class="st-line"><span>Placed setbacks</span><b>front '+escS(r.setbacksFt.front!=null?r.setbacksFt.front:'—')+' · side '+escS(r.setbacksFt.side!=null?r.setbacksFt.side:'—')+' · rear '+escS(r.setbacksFt.rear!=null?r.setbacksFt.rear:'—')+' ft</b></div>';
if(a.supersededRenders)h+='<p>'+escS(a.supersededRenders)+' earlier rendering(s) are now marked SUPERSEDED — a picture can never show a different house than the current model.</p>';
h+='<p>Run <b>Check the model</b> to measure this version against the gates and the cited code pack.</p>';}
else if(d.kind==='check'){var ck=d.data;h+='<h4>The check — model version '+escS(ck.modelVersion)+', tier '+escS(ck.designTier)+'</h4>';
h+=(ck.items||[]).map(function(it){var mid=(it.measured!=null&&it.limit!=null)?' — measured '+escS(it.measured)+' vs. limit '+escS(it.limit)+' '+escS(it.unit||''):'';return '<div class="st-line"><span>'+escS(humanKey(it.key))+mid+(it.message?'<small style="display:block;color:var(--mute)">'+escS(it.message)+'</small>':'')+srcLine(it.source)+'</span>'+outcomeChip(it.outcome)+'</div>';}).join('');
if(ck.warnings&&ck.warnings.length)h+='<p class="st-pend">'+ck.warnings.map(escS).join('<br>')+'</p>';
h+='<p>'+escS(ck.note||'')+'</p>';}
else if(d.kind==='renders'){var jobs=d.data;h+='<h4>Renderings</h4>';
if(!jobs||!jobs.length)h+='<p>No renderings yet — queue one and it is stamped with the model version it was made from.</p>';
else h+=jobs.map(function(jb){var j=jb.job||jb;var st=jb.status||j.status;return '<div class="st-line"><span>'+escS((RENDER_TIERS.find(function(t){return t[0]===j.tier;})||[,''])[1]||j.tier)+' · model v'+escS(j.modelVersion!=null?j.modelVersion:'')+(j.marketingOnly?'<small style="display:block;color:var(--mute)">Marketing only — never a permit or lender document</small>':'')+(j.missingMaterials&&j.missingMaterials.length?'<small style="display:block" class="st-pend">Finishes without a SKU + render material cannot render honestly: '+escS(j.missingMaterials.join(', '))+'</small>':'')+'</span><b>'+escS(st)+'</b></div>';}).join('');}
return '<div style="margin-top:6px">'+h+'</div>';}
function designHtml(){return '<div class="st-card"><h3>Smart Design — the model on your lot</h3><p>The platform assembles a massing model of the chosen house on the real lot, checks it item by item against the land gates and the cited code pack — PASS, FAIL, NO SOURCE or NEEDS REVIEW, never a blanket “code compliant” — and queues renderings of the same model version. The design attaches to the same record the permit package and the Build ledger read.</p><div class="st-row"><button type="button" class="btn" data-design="brief">Design brief</button><button type="button" class="btn" data-design="assemble">Assemble the model</button><button type="button" class="btn" data-design="check">Check the model</button></div><div class="st-row" style="margin-top:10px"><select id="stTier">'+RENDER_TIERS.map(function(t){return '<option value="'+t[0]+'">'+t[1]+'</option>';}).join('')+'</select><button type="button" class="btn" data-design="render">Queue a rendering</button><button type="button" class="btn" data-design="renders">My renderings</button></div>'+designResultHtml()+'</div>';}
function viewStudio(){var h='<p class="cap">Signed in as '+escS(ST.me.email)+' · '+escS(ST.me.role||'')+' <button type="button" class="st-seg" id="stOut">Sign out</button></p>'+stepsHtml()+msgHtml();
h+='<div class="st-card"><h3>Step 1 · Your project</h3><div class="st-row"><select id="stPick">'+(ST.projects||[]).map(function(x){return '<option value="'+escS(x.id)+'">'+escS((x.buyer||x.id)+' — '+money(x.budgetCents)+' — '+x.status)+'</option>';}).join('')+'</select><button type="button" class="btn" id="stLoad">Open this design</button></div><form id="stNew" class="st-row" style="margin-top:12px"><input id="stName" placeholder="Your name" required><input id="stArea" placeholder="Area / neighborhood" required><input id="stBudget" placeholder="Budget in dollars" inputmode="numeric" required><button class="btn pri" type="submit">Start a new design</button></form></div>';
if(ST.cur){h+='<div class="st-grid"><div>'+lotHtml()+houseHtml()+optionsHtml()+designHtml()+'</div><div>'+regHtml()+'</div></div>';}
root.innerHTML=h;wire();}
function wire(){var out=document.getElementById('stOut');if(out)out.addEventListener('click',async function(){try{await api('POST','/auth/logout',{});}catch(e){}K='';try{localStorage.removeItem('cph_key');sessionStorage.removeItem('cph_key');localStorage.removeItem('btk_token');sessionStorage.removeItem('btk_token');}catch(e){}ST.cur=null;viewSignin('');});
var load=document.getElementById('stLoad');if(load)load.addEventListener('click',async function(){var id=document.getElementById('stPick').value;if(id)await openProject(id);});
var nf=document.getElementById('stNew');if(nf)nf.addEventListener('submit',async function(e){e.preventDefault();try{var b=Number(String(document.getElementById('stBudget').value).replace(/[$,\\s]/g,''));if(!(b>0))throw new Error('Enter the budget in dollars');ST.cur=await api('POST','/projects',{budgetCents:Math.round(b*100),area:document.getElementById('stArea').value.trim(),contact:{name:document.getElementById('stName').value.trim()}});ST.projects=await api('GET','/projects');ST.msg='Project started — now attach the lot.';await afterProject();}catch(e2){ST.msg=e2.message;viewStudio();}});
var lf=document.getElementById('stLot');if(lf)lf.addEventListener('submit',async function(e){e.preventDefault();try{ST.cur=await api('POST','/projects/'+ST.cur.project.id+'/select',{parcelId:document.getElementById('stParcel').value.trim()});ST.msg='Lot attached — the studio now only offers what this lot can hold.';await afterProject();}catch(e2){ST.msg=e2.message;viewStudio();}});
document.querySelectorAll('[data-system]').forEach(function(b){b.addEventListener('click',async function(){try{await api('POST','/projects/'+ST.cur.project.id+'/structure',{system:b.getAttribute('data-system')});await openProject(ST.cur.project.id);}catch(e){ST.msg=e.message;viewStudio();}});});
document.querySelectorAll('[data-plan]').forEach(function(b){b.addEventListener('click',async function(){try{ST.cur=await api('POST','/projects/'+ST.cur.project.id+'/select',{planId:b.getAttribute('data-plan')});ST.msg='House selected — now make it yours.';await afterProject();}catch(e){ST.msg=(e.data&&e.data.details)?e.message+': '+[].concat(e.data.details).join(' '):e.message;viewStudio();}});});
document.querySelectorAll('[data-elev]').forEach(function(b){b.addEventListener('click',async function(){try{ST.cur=await api('POST','/projects/'+ST.cur.project.id+'/select',{elevation:b.getAttribute('data-elev')});await afterProject();}catch(e){ST.msg=e.message;viewStudio();}});});
document.querySelectorAll('[data-item]').forEach(function(b){b.addEventListener('click',async function(){try{var r=await api('POST','/projects/'+ST.cur.project.id+'/configure',{category:b.getAttribute('data-cat'),itemId:b.getAttribute('data-item')});ST.preview=r.preview;viewStudio();}catch(e){ST.msg=e.message;viewStudio();}});});
var cf=document.getElementById('stConfirm');if(cf)cf.addEventListener('click',async function(){try{var pv=ST.preview;ST.cur=await api('POST','/projects/'+ST.cur.project.id+'/configure',{category:pv.category,itemId:pv.toItemId,confirm:true});ST.preview=null;ST.msg='Choice saved on the register.';await afterProject();}catch(e){ST.msg=e.message;viewStudio();}});
var cx=document.getElementById('stCancelPv');if(cx)cx.addEventListener('click',function(){ST.preview=null;viewStudio();});
document.querySelectorAll('[data-design]').forEach(function(b){b.addEventListener('click',async function(){var k=b.getAttribute('data-design');var id=ST.cur.project.id;try{if(k==='brief'){var br=await api('GET','/projects/'+id+'/design/brief');try{ST.models=await api('GET','/projects/'+id+'/design/models');}catch(e){ST.models=null;}try{ST.engines=await api('GET','/design/engines');}catch(e){ST.engines=null;}ST.design={kind:'brief',data:br};}
else if(k==='assemble'){ST.design={kind:'assemble',data:await api('POST','/projects/'+id+'/design/assemble',{})};}
else if(k==='check'){ST.design={kind:'check',data:await api('POST','/projects/'+id+'/design/check',{})};}
else if(k==='render'){var tier=(document.getElementById('stTier')||{}).value||'PRODUCTION';await api('POST','/projects/'+id+'/renders',{tier:tier,note:'Queued from the Design Studio'});ST.design={kind:'renders',data:await api('GET','/projects/'+id+'/renders')};}
else{ST.design={kind:'renders',data:await api('GET','/projects/'+id+'/renders')};}}catch(e){ST.design={kind:'error',message:'Could not run: '+e.message};}viewStudio();});});}
async function openProject(id){ST.cur=await api('GET','/projects/'+id);ST.preview=null;ST.design=null;ST.models=null;await afterProject();}
async function afterProject(){var p=ST.cur&&ST.cur.project;ST.fit=null;ST.intel=null;if(p&&p.parcelId){try{ST.fit=await api('GET','/plans/fit?parcelId='+encodeURIComponent(p.parcelId)+'&system='+encodeURIComponent(p.structuralSystem||'wood_panel'));}catch(e){}try{ST.intel=await api('GET','/parcels/'+encodeURIComponent(p.parcelId)+'/intel');}catch(e){}}
if(p&&p.planId&&!ST.lib){try{ST.lib=await api('GET','/library');}catch(e){ST.lib=[];}}
if(p&&p.planId&&ST.lib===null){try{ST.lib=await api('GET','/library');}catch(e){ST.lib=[];}}
viewStudio();}
boot();}
</script>`;
  // Your Personal CFO standalone (/cfo, Miguel, Dec 2 2026 — the
  // page-by-page build, page 5): the QuickBooks-benchmark books as their
  // own company-pattern page. Sign in and you land on the books: an
  // overview across every job (contract / committed / billed / paid, open
  // bills), the per-job cost table against the very lines the buyer
  // approved, the bills queue with approve / pay / void on the real
  // endpoints, and the double-entry ledger itself — trial balance and
  // journal — because the books are the journal, not a report about it.
  // Homeowners see totals only, through the portal budget, as always.
  // NetSuite (module 45) stays OFF and unmerged — nothing here depends on
  // it. Styles/scripts ride ONLY on /cfo.
  const cfoStyle = `<style>.cf-strip{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin:14px 0}
.cf-strip div{background:rgba(233,209,147,.13);border:1px solid var(--line);border-radius:11px;padding:11px 13px}.cf-strip small{display:block;color:var(--mute);font-weight:600}.cf-strip b{font-size:19px;color:var(--teal)}
.cf-card{background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:18px;margin:0 0 18px}.cf-card h3{margin:0 0 6px;color:var(--teal)}.cf-card h4{margin:14px 0 6px}
.cf-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}.cf-row input,.cf-row select{font:16px system-ui;min-height:44px;padding:8px 10px;border:1.5px solid var(--line);border-radius:9px;background:var(--surface);color:var(--ink)}
.cf-table{width:100%;border-collapse:collapse;font-size:14.5px}.cf-table th{text-align:left;color:var(--mute);font-size:12.5px;text-transform:uppercase;letter-spacing:.05em;padding:6px 8px;border-bottom:1.5px solid var(--line)}
.cf-table td{padding:7px 8px;border-bottom:1px dashed var(--line);vertical-align:top}.cf-table td.n,.cf-table th.n{text-align:right;white-space:nowrap}.cf-table tr.tot td{font-weight:800;border-top:1.5px solid var(--line);border-bottom:none}
.cf-item{display:flex;justify-content:space-between;gap:12px;align-items:flex-start;border:1.5px solid var(--line);border-radius:11px;padding:11px 13px;margin:8px 0;background:var(--surface)}
.cf-item small{display:block;color:var(--mute)}.cf-item .cf-acts{display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end}
.cf-chip{display:inline-block;font:700 12px system-ui;padding:3px 9px;border-radius:999px;background:rgba(233,209,147,.22);border:1px solid var(--line);color:var(--ink);white-space:nowrap}
.cf-seg{font:600 14.5px system-ui;min-height:40px;padding:7px 12px;border-radius:9px;border:1.5px solid var(--line);background:var(--surface);color:var(--ink);cursor:pointer}
.cf-msg{font-weight:600;margin:10px 0}.cf-bad{color:#b3261e;font-weight:700}.cf-ok{color:var(--sea);font-weight:700}.cf-pend{color:#a15c00;font-weight:600}
.cf2{--dusty:#5E7183;--dusty-deep:#4A5B6B;--dusty-dark:#3C4C5B;--gold:#E9D193;--gold-ink:#8A6D1F;--teal:#0E6B5C;--ink:#1D2731;--bg:#F5F7F8;--bg2:#EDF1F3;--line:#D8E0E5}
.cf2-in{max-width:1180px;margin:0 auto}
.cf2-kick{font-size:12.5px;font-weight:800;letter-spacing:.18em;text-transform:uppercase;color:var(--gold-ink)}
.cf3-wrap{background:#F5F7F8;background-image:radial-gradient(circle,#C7D2D9 1.2px,transparent 1.35px);background-size:22px 22px;color:#1D2731}
.cf3-hero{max-width:820px;margin:0 auto;padding:84px 24px 0;text-align:center}
.cf3-pill{display:inline-block;font-size:12px;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:#0E6B5C;border:1px solid #B9CBD2;background:#FFFFFF;border-radius:999px;padding:7px 16px}
.cf3-hero h1{font-size:clamp(42px,6.4vw,68px);line-height:1.04;letter-spacing:-.02em;margin:26px 0 0;font-weight:800}
.cf3-hero h1 em{font-style:italic;color:#B08D2E}
.cf3-sub{font-size:clamp(17px,2.2vw,20px);line-height:1.55;color:#43556A;max-width:560px;margin:22px auto 0}
.cf3-cta{margin:32px 0 0}
.cf3-btn{display:inline-block;background:#E9D193;color:#1D2731;font-weight:700;font-size:16px;padding:15px 34px;border-radius:999px;text-decoration:none;box-shadow:0 10px 26px rgba(29,39,49,.14)}
.cf3-btn:hover{background:#DFC67E}
.cf3-visual{max-width:600px;margin:56px auto 0;background:#FFFFFF;border:1px solid #D8E0E5;border-radius:20px;box-shadow:0 30px 60px rgba(29,39,49,.13);padding:26px 28px 24px;text-align:left}
.cf3-vhead{display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid #EDF1F3;padding-bottom:14px}
.cf3-vbrand{font-weight:800;letter-spacing:-.01em;font-size:15px}
.cf3-vbrand span{color:#B08D2E}
.cf3-vsample{font-size:10.5px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:#7A6A35;background:#FBF3D3;border:1px solid #E9D193;border-radius:999px;padding:3px 9px}
.cf3-docs{display:flex;gap:18px;margin-top:20px}
.cf3-doc{flex:1;border:1px solid #E3EAF0;border-radius:12px;padding:16px;background:#FDFEFE}
.cf3-doc h4{margin:0 0 4px;font-size:12px;letter-spacing:.12em;color:#5E7183}
.cf3-doc p{margin:0 0 12px;font-size:13px;font-weight:700}
.cf3-bar{height:8px;border-radius:99px;background:#E7EDF1;margin:9px 0}
.cf3-bar.s{width:55%}.cf3-bar.m{width:75%}.cf3-bar.l{width:92%}
.cf3-match{display:flex;align-items:center;gap:12px;margin-top:20px;background:#EAF4F1;border:1px solid #BFE0D6;border-radius:12px;padding:13px 16px}
.cf3-match .ck{flex:none;width:26px;height:26px;border-radius:50%;background:#0E6B5C;color:#fff;display:flex;align-items:center;justify-content:center;font-size:14px;font-weight:800}
.cf3-match b{font-size:14.5px}
.cf3-match small{display:block;color:#43556A;font-size:12.5px;margin-top:1px}
.cf3-ticker{margin-top:72px;border-top:1px solid #D8E0E5;background:rgba(255,255,255,.75);overflow:hidden;padding:15px 0}
.cf3-ticker .cf2-track{display:flex;width:max-content;animation:cf2tick 46s linear infinite}
.cf3-tset{display:flex;flex:none}
.cf3-titem{display:flex;align-items:center;gap:9px;padding:0 30px;font-size:13.5px;font-weight:600;color:#33465A;white-space:nowrap}
.cf3-titem i{font-style:normal;color:#0E6B5C;font-weight:800}
.cf3-sec{max-width:900px;margin:0 auto;padding:76px 24px 8px}
.cf3-sec h2{font-size:clamp(28px,3.6vw,38px);letter-spacing:-.02em;margin:0 0 10px}
.cf3-sec .lede2{color:#43556A;font-size:16.5px;line-height:1.6;max-width:620px;margin:0}
.cf3-rows{margin:34px 0 8px;border-top:1px solid #D8E0E5}
.cf3-row{display:flex;gap:20px;align-items:baseline;padding:20px 4px;border-bottom:1px solid #D8E0E5}
.cf3-row .n{font-size:13px;font-weight:800;color:#B08D2E;letter-spacing:.08em}
.cf3-row h3{margin:0;font-size:18px;flex:none;width:190px}
.cf3-row p{margin:0;color:#43556A;font-size:15px;line-height:1.55}
.cf3-rules{display:grid;grid-template-columns:1fr 1fr;gap:14px 34px;margin-top:30px}
.cf3-rule{display:flex;gap:12px;align-items:flex-start}
.cf3-rule .ck{flex:none;width:24px;height:24px;border-radius:50%;background:#0E6B5C;color:#fff;display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:800;margin-top:2px}
.cf3-rule b{display:block;font-size:15.5px}
.cf3-rule span{color:#43556A;font-size:14px;line-height:1.5}
.cf3-cta-band{max-width:900px;margin:0 auto;padding:70px 24px 84px;text-align:center}
.cf3-cta-band h2{font-size:clamp(26px,3.4vw,36px);margin:0 0 12px;letter-spacing:-.02em}
.cf3-cta-band p{color:#43556A;margin:0 0 26px;font-size:16px}
@keyframes cf2tick{to{transform:translateX(-50%)}}
@media(max-width:640px){.cf3-docs{flex-direction:column}.cf3-rules{grid-template-columns:1fr}.cf3-row{flex-wrap:wrap}.cf3-row h3{width:auto}}
.cf3-cardrow{display:flex;gap:26px;align-items:center;justify-content:center;flex-wrap:wrap;margin:48px auto 0;max-width:820px;text-align:left}
.cf3-card{flex:0 1 340px;width:340px;max-width:100%;aspect-ratio:8/5;border-radius:18px;background:linear-gradient(135deg,#42566A,#5E7183 60%,#6E8296);color:#F4F2EC;padding:20px 22px;box-shadow:0 24px 48px rgba(29,39,49,.28);display:flex;flex-direction:column;justify-content:space-between;position:relative}
.cf3-cardbrand{font-weight:800;font-size:17px;letter-spacing:-.01em}.cf3-cardbrand span{color:#E9D193}
.cf3-cardtag{position:absolute;top:16px;right:16px;font-size:10px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:#7A6A35;background:#FBF3D3;border:1px solid #E9D193;border-radius:999px;padding:3px 9px}
.cf3-chip{width:40px;height:30px;border-radius:6px;background:linear-gradient(135deg,#E9D193,#D8BC77);margin-top:16px}
.cf3-cardnum{font:600 15px ui-monospace,monospace;letter-spacing:.14em;margin-top:10px}
.cf3-cardfoot{display:flex;justify-content:space-between;gap:12px;font-size:10.5px;letter-spacing:.12em;text-transform:uppercase;color:#D3DAE0}
.cf3-cardfoot b{display:block;font-size:13px;letter-spacing:.02em;color:#F4F2EC;text-transform:none;margin-top:2px}
.cf3-cardcap{flex:1 1 250px;max-width:330px}
.cf3-cardcap h3{margin:0 0 6px;font-size:19px}
.cf3-cardcap p{margin:0;color:#43556A;font-size:15px;line-height:1.55}
.cf3-logos{margin-top:72px;border-top:1px solid #D8E0E5;background:#FFFFFF;padding:28px 24px 32px;text-align:center}
.cf3-logos p{margin:0 0 14px;font-size:12px;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:#5E7183}
.cf3-logos .cf3-co{display:flex;flex-wrap:wrap;gap:10px 34px;justify-content:center;align-items:baseline}
.cf3-logos .cf3-co span{font-family:Sora,Inter,system-ui,sans-serif;font-weight:700;font-size:16.5px;color:#33465A;white-space:nowrap}
.cf3-logos .cf3-co span i{font-style:normal;color:#B08D2E}
</style>`;
  const cfoScript = `<script>
{var K='';try{K=localStorage.getItem('cph_key')||sessionStorage.getItem('cph_key')||'';}catch(e){}
var root=document.getElementById('cfApp');
var escC=function(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});};
var money=function(c){return c===null||c===undefined||isNaN(c)?null:'$'+Math.round(c/100).toLocaleString('en-US');};
var moneyH=function(c){var m=money(c);return m===null?'<span class="cf-pend">—</span>':escC(m);};
var C={me:null,projects:[],job:null,jc:null,bills:[],tb:null,journal:[],homeTotals:null,msg:''};
async function api(m,p,b){var r=await fetch('/api/v1'+p,{method:m,headers:{authorization:'Bearer '+K,'content-type':'application/json'},body:b===undefined?undefined:JSON.stringify(b)});var t=await r.text();var j=null;try{j=JSON.parse(t);}catch(e){j=t;}if(!r.ok){var er=new Error((j&&j.error)||('Error '+r.status));er.status=r.status;er.data=j;throw er;}return j;}
async function tryApi(p){try{return await api('GET',p);}catch(e){return null;}}
function boot(){if(!K){viewSignin('');return;}api('GET','/me').then(function(me){C.me=me;return api('GET','/projects');}).then(function(ps){C.projects=ps;if(ps.length)selectJob(ps[0].id);else viewBooks();}).catch(function(e){viewSignin(e.message);});}
function viewSignin(err){root.innerHTML='<div class="cf-card"><h3>Sign in to your books</h3><p>Your Personal CFO runs on your own record — sign in and every job’s cost, bills and ledger are right here. New here? Start at the Welcome Hub and your entry carries straight into the books.</p>'+(err?'<p class="cf-bad">'+escC(err)+'</p>':'')+'<form id="cfLogin" class="cf-row"><input id="cfEmail" type="email" placeholder="Email" autocomplete="username" required><input id="cfPass" type="password" placeholder="Password" autocomplete="current-password" required><button class="btn pri" type="submit">Sign in</button></form><p style="margin-top:12px"><a class="btn" href="/app">Welcome Hub — sign in with an account key, or start as a new customer</a></p></div>';
document.getElementById('cfLogin').addEventListener('submit',async function(e){e.preventDefault();try{var r=await fetch('/api/v1/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:document.getElementById('cfEmail').value.trim(),password:document.getElementById('cfPass').value})});var j=await r.json();if(!r.ok)throw new Error(j.error||'Sign-in failed');K=j.sessionToken;try{localStorage.setItem('cph_key',K);sessionStorage.setItem('cph_key',K);localStorage.setItem('btk_token',K);sessionStorage.setItem('btk_token',K);}catch(_){}boot();}catch(e2){viewSignin(e2.message);}});}
async function selectJob(id){C.job=C.projects.find(function(p){return p.id===id;})||null;C.jc=await tryApi('/projects/'+id+'/job-cost');C.bills=(await tryApi('/projects/'+id+'/bills'))||[];C.tb=await tryApi('/ledger/trial-balance?projectId='+encodeURIComponent(id));var jn=await tryApi('/ledger/journal?projectId='+encodeURIComponent(id));C.journal=jn||[];
if(!C.jc){C.homeTotals=await tryApi('/portal/projects/'+id+'/budget');}
viewBooks();}
async function overview(){var agg={contract:0,committed:0,billed:0,paid:0,openBills:0,openAmt:0};await Promise.all(C.projects.slice(0,60).map(async function(p){var jc=await tryApi('/projects/'+p.id+'/job-cost');if(jc&&jc.totals){agg.contract+=(jc.revenue?jc.revenue.contractCents:(p.approvedTotalCents||0))||0;agg.committed+=jc.totals.committedCents||0;agg.billed+=jc.totals.billedCents||0;agg.paid+=jc.totals.paidCents||0;}var bs=await tryApi('/projects/'+p.id+'/bills');(bs||[]).forEach(function(b){if(b.status==='open'){agg.openBills++;agg.openAmt+=b.amountCents||0;}});}));return agg;}
async function viewBooks(){var agg=await overview();var tbAll=await tryApi('/ledger/trial-balance');
var h='<p class="cap">Signed in as '+escC(C.me.email)+' · '+escC(C.me.role||'')+' <button type="button" class="cf-seg" id="cfOut">Sign out</button></p>';
if(C.msg)h+='<p class="cf-msg" role="status">'+escC(C.msg)+'</p>';
h+='<div class="cf-strip"><div><small>Contract (all jobs)</small><b>'+moneyH(agg.contract)+'</b></div><div><small>Committed</small><b>'+moneyH(agg.committed)+'</b></div><div><small>Billed (actual)</small><b>'+moneyH(agg.billed)+'</b></div><div><small>Paid</small><b>'+moneyH(agg.paid)+'</b></div><div><small>Open bills</small><b>'+agg.openBills+' · '+moneyH(agg.openAmt)+'</b></div><div><small>Ledger</small><b>'+(tbAll?(tbAll.balanced?'<span class="cf-ok">Balanced</span>':'<span class="cf-bad">Out of balance</span>'):'—')+'</b></div></div>';
if(!C.projects.length){h+='<div class="cf-card"><h3>No jobs yet</h3><p>When a job opens, its books open here — costs against the lines the buyer approved, bills in one queue, and the ledger underneath.</p></div>';}
else{h+='<div class="cf-card"><h3>Job</h3><div class="cf-row"><select id="cfPick">'+C.projects.map(function(p){return '<option value="'+escC(p.id)+'"'+(C.job&&p.id===C.job.id?' selected':'')+'>'+escC(p.buyer||p.id)+' — '+escC(p.status)+'</option>';}).join('')+'</select></div><div id="cfJob"></div></div>';}
root.innerHTML=h;wireBooks();renderJob();}
function renderJob(){var el=document.getElementById('cfJob');if(!el||!C.job)return;var h='';
if(!C.jc){if(C.homeTotals){var t=C.homeTotals;h+='<h4>Your home — totals</h4><div class="cf-strip"><div><small>Budget total</small><b>'+moneyH(t.totalCents)+'</b></div><div><small>Drawn</small><b>'+moneyH(t.drawnCents)+'</b></div><div><small>Remaining</small><b>'+moneyH(t.remainingCents)+'</b></div></div><p>Homeowners see totals only — the line-by-line books are your builder’s view of the same record.</p>';}else{h+='<p>The books for this job are not available on your account.</p>';}el.innerHTML=h;return;}
var t=C.jc.totals||{};var rev=C.jc.revenue||{};
h+='<div class="cf-strip"><div><small>Price (contract)</small><b>'+moneyH(rev.contractCents!=null?rev.contractCents:C.job.approvedTotalCents)+'</b></div><div><small>Budget</small><b>'+moneyH(t.budgetCents)+'</b></div><div><small>Committed</small><b>'+moneyH(t.committedCents)+'</b></div><div><small>Billed</small><b>'+moneyH(t.billedCents)+'</b></div><div><small>Paid</small><b>'+moneyH(t.paidCents)+'</b></div><div><small>Invoiced / received</small><b>'+moneyH(rev.invoicedCents)+' / '+moneyH(rev.receivedCents)+'</b></div></div>';
if(C.jc.lines&&C.jc.lines.length){h+='<h4>Job cost — budget vs. actual, on the approved lines</h4><table class="cf-table"><tr><th>Cost line</th><th class="n">Budget</th><th class="n">Committed</th><th class="n">Billed</th><th class="n">Paid</th><th class="n">Variance</th></tr>'+C.jc.lines.map(function(l){return '<tr><td>'+escC(l.name)+' <small>'+escC(l.costCode)+'</small></td><td class="n">'+moneyH(l.budgetCents)+'</td><td class="n">'+moneyH(l.committedCents)+'</td><td class="n">'+moneyH(l.billedCents)+'</td><td class="n">'+moneyH(l.paidCents)+'</td><td class="n">'+moneyH(l.varianceCents)+'</td></tr>';}).join('')+'<tr class="tot"><td>Total</td><td class="n">'+moneyH(t.budgetCents)+'</td><td class="n">'+moneyH(t.committedCents)+'</td><td class="n">'+moneyH(t.billedCents)+'</td><td class="n">'+moneyH(t.paidCents)+'</td><td class="n"></td></tr></table>';}
h+='<h4>Bills on this job</h4>';var open=C.bills.filter(function(b){return b.status==='open'||b.status==='approved';});var rest=C.bills.filter(function(b){return b.status!=='open'&&b.status!=='approved';});
h+=(open.length?open.map(function(b){return '<div class="cf-item"><span><b>'+escC(b.vendor||'Bill')+'</b> <span class="cf-chip">'+escC(b.status)+'</span><small>'+(b.invoiceNo?'Invoice '+escC(b.invoiceNo)+' · ':'')+moneyH(b.amountCents)+(b.dueDate?' · due '+escC(b.dueDate):'')+'</small></span><span class="cf-acts">'+(b.status==='open'?'<button type="button" class="cf-seg" data-bact="approve" data-id="'+escC(b.id)+'">Approve</button>':'<button type="button" class="cf-seg" data-bact="pay" data-id="'+escC(b.id)+'">Pay</button>')+'<button type="button" class="cf-seg" data-bact="void" data-id="'+escC(b.id)+'">Void</button></span></div>';}).join(''):'<p>No open bills on this job.</p>');
if(rest.length)h+=rest.map(function(b){return '<div class="cf-item"><span><b>'+escC(b.vendor||'Bill')+'</b> <span class="cf-chip">'+escC(b.status)+'</span><small>'+(b.invoiceNo?'Invoice '+escC(b.invoiceNo)+' · ':'')+moneyH(b.amountCents)+(b.payment?' · '+escC(b.payment.method)+' '+escC(b.payment.reference):'')+'</small></span></div>';}).join('');
if(C.tb){h+='<h4>Trial balance — this job</h4>';if(C.tb.accounts&&C.tb.accounts.length)h+='<table class="cf-table"><tr><th>Account</th><th class="n">Debits</th><th class="n">Credits</th><th class="n">Balance</th></tr>'+C.tb.accounts.map(function(a){return '<tr><td>'+escC(a.account)+'</td><td class="n">'+moneyH(a.debitCents)+'</td><td class="n">'+moneyH(a.creditCents)+'</td><td class="n">'+moneyH(a.balanceCents)+'</td></tr>';}).join('')+'</table><p>'+(C.tb.balanced?'<span class="cf-ok">Debits equal credits — the books balance.</span>':'<span class="cf-bad">Out of balance.</span>')+'</p>';else h+='<p>No journal entries on this job yet.</p>';}
if(C.journal&&C.journal.length){h+='<h4>Journal — the latest entries</h4><table class="cf-table"><tr><th>Date</th><th>Account</th><th>Memo</th><th class="n">Debit</th><th class="n">Credit</th></tr>'+C.journal.slice(-40).reverse().map(function(e){return '<tr><td>'+escC(String(e.at||'').slice(0,10))+'</td><td>'+escC(e.account)+(e.cost_code?' <small>'+escC(e.cost_code)+'</small>':'')+'</td><td>'+escC(e.memo||'')+'</td><td class="n">'+(e.debit_cents?moneyH(e.debit_cents):'')+'</td><td class="n">'+(e.credit_cents?moneyH(e.credit_cents):'')+'</td></tr>';}).join('')+'</table><p>The journal is append-only: a correction is a reversing entry, never an edit.</p>';}
el.innerHTML=h;wireBills(el);}
function wireBooks(){var out=document.getElementById('cfOut');if(out)out.addEventListener('click',async function(){try{await api('POST','/auth/logout',{});}catch(e){}K='';try{localStorage.removeItem('cph_key');sessionStorage.removeItem('cph_key');localStorage.removeItem('btk_token');sessionStorage.removeItem('btk_token');}catch(e){}C.job=null;viewSignin('');});
var pick=document.getElementById('cfPick');if(pick)pick.addEventListener('change',function(){C.msg='';selectJob(pick.value);});}
function wireBills(el){el.querySelectorAll('[data-bact]').forEach(function(b){b.addEventListener('click',async function(){var act=b.getAttribute('data-bact'),id=b.getAttribute('data-id');try{
if(act==='approve')await api('POST','/bills/'+id+'/approve',{});
else if(act==='pay'){var m=prompt('Payment method (e.g. ACH, check, card):','ACH');if(m===null)return;var ref=prompt('Payment reference (check # / confirmation):');if(ref===null)return;var d=new Date();var paidOn=d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');await api('POST','/bills/'+id+'/pay',{paidOn:paidOn,method:m,reference:ref});}
else if(act==='void'){if(!confirm('Void this bill? The void posts to the journal — paid or void bills are never edited.'))return;await api('POST','/bills/'+id+'/void',{});}
C.msg='Done — the books are updated.';await selectJob(C.job.id);}catch(e){C.msg=e.message;viewBooks();}});});}
boot();}
</script>`;
  // Warranty & Service standalone desk panel (/warranty-service, Miguel,
  // Dec 2 2026 — the page-by-page build, page 6): the Warranty Desk
  // (module 44) IN the page, over modules 17/18/41/19 — Intake, Coverage
  // and the Service Desk as one working surface. Sign in and you land on
  // the desk: pick a home and its claims are there with the Coverage
  // answer each one got at intake (the check fires at claim creation,
  // before any dispatch — that order is the product), the visit chains,
  // the builder's waiting queue and stall flags, and the final walk.
  // Homeowners file from the desk and the claim returns with its Coverage
  // answer on it; owners verify and review visits; a cancellation shows
  // its backfill. The seven undecided settings stay the builder's
  // configuration (module 44's defaults) — this page invents no ruling
  // and publishes no price. Styles/scripts ride ONLY on /warranty-service.
  // The Welcome Hub's own front desk (Dec 3 2026, Miguel's page-by-page
  // build): signed out, the panel takes a door entry (module 50's public
  // intake, kind 'role') a visitor claims when they sign up; signed in, an
  // entrant reads their entry state and talks to the team through this
  // hub (module 50's welcome thread); the platform admin gets the hub's
  // own back page — sign-ups, door entries, every entrant's stage, the
  // proof / pre-approval document queue, and the same threads. The entry
  // flow itself (module 40) runs at /app, where it has lived since Dec 1;
  // this panel is the standalone page's working door onto it.
  const weStyle = `<style>.we-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin:14px 0}
.we-card{background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:14px}
.we-card b{display:block;font-size:22px;color:var(--teal)}
.we-card span{color:var(--mute);font-size:13px}
.we-card2{background:var(--surface);border:1px solid var(--line);border-radius:16px;padding:18px;margin:14px 0}
.we-row{display:flex;gap:10px;flex-wrap:wrap;align-items:center}
.we-row input,.we-row select,.we-row textarea{font:15px system-ui;min-height:44px;padding:8px 12px;border:1.5px solid var(--line);border-radius:10px;background:#fff;color:var(--ink)}
.we-row textarea{flex:1 1 260px}
.we-table{width:100%;border-collapse:collapse;font-size:14px;margin:10px 0}
.we-table th,.we-table td{text-align:left;padding:8px 10px;border-top:1px solid var(--line);vertical-align:top}
.we-table th{color:var(--teal);font-size:12.5px;text-transform:uppercase;letter-spacing:.04em}
.we-pill{display:inline-block;border:1px solid var(--line);border-radius:999px;padding:2px 10px;font-size:12.5px;font-weight:700}
.we-pill.warn{border-color:#E9D193;color:#8a6d1f;background:rgba(233,209,147,.15)}
.we-msg{max-width:85%;padding:9px 12px;border-radius:12px;margin:6px 0;font-size:14.5px;background:rgba(255,255,255,.13)}
.we-msg.entrant{background:var(--gold);color:#2A2110;margin-left:auto}
.we-note{color:var(--mute);font-size:14px}
.we-bad{color:#b3261e;font-weight:600}
.we-ok{color:var(--teal);font-weight:700}
.we-doors{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:14px}
.we-door{background:var(--surface);border:1px solid var(--line);border-radius:16px;padding:18px}
.we-door h3{margin:0 0 6px}
.we-rail{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}
.we-stop{border:1px solid var(--line);border-radius:14px;padding:8px 13px;font-size:13.5px;font-weight:600;color:var(--ink);text-decoration:none}
.we-stop small{display:block;font-weight:400;color:var(--mute);font-size:11.5px}
.we-stop.on{border-color:var(--gold);background:rgba(233,209,147,.14)}
.we-hero{display:grid;grid-template-columns:1.02fr .98fr;gap:30px;align-items:center;padding:34px 0 10px}
.we-kick{font-size:12.5px;font-weight:800;letter-spacing:.13em;text-transform:uppercase;color:var(--teal);margin:0 0 10px}
.we-hero h1{font-size:clamp(32px,4.4vw,50px);line-height:1.08;margin:0 0 14px}
.we-hero h1 .acc{color:var(--teal)}
.we-hero h1 .acc2{color:#9a7b1e}
.we-greet{font-size:17px;line-height:1.55;margin:0 0 10px}
.we-deskline{display:inline-block;border:1px solid var(--line);border-left:4px solid var(--gold);border-radius:10px;padding:8px 12px;font-size:13.5px;background:rgba(233,209,147,.12);margin:4px 0 14px}
.we-visual{border-radius:18px;min-height:360px;position:relative;box-shadow:0 18px 44px rgba(24,38,50,.28);display:flex;align-items:center;justify-content:center;padding:20px;background:radial-gradient(430px 300px at 50% 38%,rgba(233,209,147,.30),transparent 65%),linear-gradient(160deg,#6E8296,#42566A)}.we-visual .emblem{width:min(86%,400px)}
.we-float{position:absolute;background:rgba(255,255,255,.95);border-radius:14px;padding:12px 14px;box-shadow:0 10px 30px rgba(20,30,40,.25);max-width:255px;color:#26333F}
.we-float b{display:block;font-size:14px;margin-bottom:2px;color:#22303C}
.we-float small{color:#5A6B78;font-size:12.5px;line-height:1.45;display:block}
.we-float.f1{top:16px;left:16px}
.we-float.f2{bottom:76px;right:16px}
.we-float.f3{bottom:16px;left:16px}
.we-actions{display:grid;grid-template-columns:repeat(auto-fit,minmax(215px,1fr));gap:14px}
.we-action{display:block;background:var(--surface);border:1px solid var(--line);border-radius:16px;padding:18px;text-decoration:none;color:var(--ink)}
.we-action b{display:block;font-size:17px;margin-bottom:5px;color:var(--teal)}
.we-action span{color:var(--mute);font-size:13.5px;line-height:1.5;display:block}
.we-action:hover{border-color:var(--gold)}
.we-door{padding:0;overflow:hidden}
.we-door img{width:100%;height:140px;object-fit:cover;display:block}
.we-doorbody{padding:16px 18px 18px}
.we-strip{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:14px}
.we-shot{border-radius:16px;overflow:hidden;border:1px solid var(--line);background:var(--surface);text-decoration:none;color:var(--ink);display:block}
.we-shot img{width:100%;height:170px;object-fit:cover;display:block}
.we-shot div{padding:13px 16px}
.we-shot b{display:block;margin-bottom:3px}
.we-shot span{color:var(--mute);font-size:13.5px;line-height:1.5;display:block}
.we-page{position:relative;background:radial-gradient(900px 520px at 10% -2%,rgba(233,209,147,.22),transparent 60%),radial-gradient(920px 560px at 90% 4%,rgba(154,209,203,.17),transparent 62%),radial-gradient(1100px 720px at 50% 110%,rgba(216,188,119,.13),transparent 62%),linear-gradient(180deg,#3D4F61,#46596B 45%,#3D4F61)}
.we-page .sa-subnav{background:rgba(255,255,255,.05);border-bottom:1px solid rgba(244,242,236,.20);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px)}
.we-page .band{border-top:1px solid rgba(244,242,236,.16)}
.we-page .we-hero{margin:26px max(5vw,16px) 4px;padding:32px 32px 28px;border-radius:24px;background:rgba(255,255,255,.06);border:1px solid rgba(244,242,236,.30);backdrop-filter:blur(16px) saturate(1.35);-webkit-backdrop-filter:blur(16px) saturate(1.35);box-shadow:0 30px 70px rgba(18,28,38,.35)}
.we-page .we-action,.we-page .we-door,.we-page .we-shot,.we-page .point,.we-page .we-card,.we-page .we-card2,.we-page .we-stop{background:rgba(255,255,255,.07);border-color:rgba(244,242,236,.30);backdrop-filter:blur(12px) saturate(1.3);-webkit-backdrop-filter:blur(12px) saturate(1.3)}
.we-page .we-action:hover{border-color:var(--gold)}
.we-aibar{display:flex;align-items:center;gap:12px;background:rgba(255,255,255,.06);border:1px solid rgba(244,242,236,.28);border-radius:16px;padding:14px 18px;font-weight:600;min-height:56px;backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);margin:0 0 16px}
.we-aibar .we-spark{color:var(--gold);font-size:19px;flex:none}
.we-caret{display:inline-block;width:2px;height:1.05em;background:var(--gold);margin-left:2px;vertical-align:middle;animation:weblink 1s steps(1) infinite}
@keyframes weblink{50%{opacity:0}}
.we-status{display:flex;justify-content:space-between;gap:14px;flex-wrap:wrap;padding:18px max(5vw,16px) 24px;color:var(--mute);font-size:13.5px;font-weight:600;border-top:1px solid rgba(244,242,236,.16)}
.we-status b{color:var(--ink)}
.we-status .dot{display:inline-block;width:8px;height:8px;border-radius:50%;background:#7BD88F;margin-right:7px;box-shadow:0 0 0 4px rgba(123,216,143,.18)}
.we-page .we-row input,.we-page .we-row select,.we-page .we-row textarea{color:#22303C}
@media(max-width:880px){.we-hero{grid-template-columns:1fr}.we-visual{min-height:320px}.we-page .we-hero{padding:24px 20px;margin-top:18px}}
@media(max-width:700px){.we-table{font-size:13px}.we-msg{max-width:95%}.we-float{max-width:200px}}</style>`;
  const weScript = `<script>
var WEK='cph_key';
function escWe(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}
function weMoney(c){return c==null?'—':'$'+(c/100).toLocaleString('en-US')}
function weKey(){try{return localStorage.getItem(WEK)||sessionStorage.getItem(WEK)||''}catch(_){return ''}}
function weCall(path,opts){opts=opts||{};var h={'Content-Type':'application/json'};var k=weKey();if(k)h.Authorization='Bearer '+k;return fetch('/api/v1'+path,{method:opts.method||'GET',headers:h,body:opts.body?JSON.stringify(opts.body):undefined}).then(function(r){return r.json().catch(function(){return {}}).then(function(d){if(!r.ok){var er=new Error(d.error||('HTTP '+r.status));er.status=r.status;throw er}return d})})}
var weRoot=document.getElementById('weApp');
var WE_STAGES={not_started:'Not started',in_progress:'In progress',needs_proof:'Proof needed',stopped_shortfall:'Stopped — proof short',waiting_preapproval:'Waiting on pre-approval',lender_redirect:'Sent to the preferred lenders',ready_for_match:'Ready for the match',lot_picked:'Lot picked'};
function weStage(s){return WE_STAGES[s]||s}
function weSignin(err){weRoot.innerHTML='<div class="we-card2"><h3>Sign in to the front desk</h3><p>The Welcome Hub runs on your own record — sign in and your entry, your documents and your thread with the team are right here.</p>'+(err?'<p class="we-bad">'+escWe(err)+'</p>':'')+'<form id="weLogin" class="we-row"><input id="weEmail" type="email" placeholder="Email" autocomplete="username" required><input id="wePass" type="password" placeholder="Password" autocomplete="current-password" required><button class="btn pri" type="submit">Sign in</button></form><p style="margin-top:12px"><a class="btn" href="/app">New customer — start at the sign-in screen</a> <a class="btn" href="/lending">Lender — straight to the Lending Hub</a></p><h3 style="margin-top:20px">No account yet? Leave your door entry</h3><p class="we-note">Tell us which door is yours and how to reach you. It lands on the team\\u2019s back page for this hub, and when you create your account you claim it — nothing is typed twice.</p><form id="weDoor" class="we-row"><input id="weName" placeholder="Your name" required><input id="weMail" type="email" placeholder="Email" required><select id="weKind"><option value="homeowner">Homeowner</option><option value="builder">Builder</option><option value="lender">Lender</option></select><button class="btn" type="submit">Leave my entry</button></form><p id="weDoorOut"></p></div>';
document.getElementById('weLogin').addEventListener('submit',function(ev){ev.preventDefault();weCall('/auth/login',{method:'POST',body:{email:document.getElementById('weEmail').value,password:document.getElementById('wePass').value}}).then(function(j){try{localStorage.setItem(WEK,j.sessionToken);sessionStorage.setItem(WEK,j.sessionToken)}catch(_){}weBoot()}).catch(function(e){weSignin(e.message)})});
document.getElementById('weDoor').addEventListener('submit',function(ev){ev.preventDefault();weCall('/intake',{method:'POST',body:{kind:'role',email:document.getElementById('weMail').value,data:{door:document.getElementById('weKind').value,name:document.getElementById('weName').value}}}).then(function(j){document.getElementById('weDoorOut').innerHTML='<span class="we-ok">Entry recorded.</span> Your claim code: <b>'+escWe(j.claimToken)+'</b> — keep it; creating your account claims this entry.'}).catch(function(e){document.getElementById('weDoorOut').innerHTML='<span class="we-bad">'+escWe(e.message)+'</span>'})});}
function weThread(){weCall('/welcome/thread').then(function(j){var el=document.getElementById('weThread');if(!el)return;el.innerHTML=(j.thread||[]).map(function(m){return '<div class="we-msg '+(m.from==='staff'?'staff':'entrant')+'">'+escWe(m.text)+'<br><small>'+escWe(m.at)+'</small></div>'}).join('')||'<p class="we-note">No messages yet — the team answers here.</p>'}).catch(function(){})}
function weHome(w){var h='<div class="we-card2"><h3>Your entry</h3>';if(w.homeIntake&&w.homeIntake.started){h+='<p>Your entry is on the record — last updated '+escWe(w.homeIntake.updatedAt)+'. Everything you answered carries into Smart Land.</p>'}else{h+='<p>You have not started your entry yet. It takes two minutes: which side you are on, your timing, your budget range, and how the build is funded.</p><p><a class="btn pri" href="/app">Start my entry</a></p>'}
if(w.start)h+='<p class="we-note">'+escWe(w.start)+'</p>';
(w.projects||[]).forEach(function(p){h+='<p><b>'+escWe(p.projectId)+'</b> — '+escWe(p.role)+' · '+escWe(p.stage)+'<br><span class="we-note">Next: '+escWe(p.nextStep)+'</span></p>'});
h+='<p class="we-note">Unread messages: '+escWe(w.unread)+'</p><p><button class="btn" id="weOut" type="button">Sign out</button></p></div>';
h+='<div class="we-card2"><h3>Talk to the team — through this hub</h3><div id="weThread"></div><form id="weMsg" class="we-row"><textarea id="weText" placeholder="Write to the Welcome Hub team" required></textarea><button class="btn pri" type="submit">Send</button></form><p id="weMsgErr"></p></div>';
weRoot.innerHTML=h;
document.getElementById('weOut').addEventListener('click',function(){try{localStorage.removeItem(WEK);sessionStorage.removeItem(WEK)}catch(_){}weSignin()});
document.getElementById('weMsg').addEventListener('submit',function(ev){ev.preventDefault();weCall('/welcome/messages',{method:'POST',body:{text:document.getElementById('weText').value}}).then(function(){document.getElementById('weText').value='';weThread()}).catch(function(e){document.getElementById('weMsgErr').innerHTML='<span class="we-bad">'+escWe(e.message)+'</span>'})});
weThread()}
var weThreadFor=null;
function weOpenThread(id){weThreadFor=id;var box=document.getElementById('weAdminThread');box.style.display='block';weCall('/admin/welcome/entrants/'+encodeURIComponent(id)+'/thread').then(function(j){document.getElementById('weAThread').innerHTML=(j.messages||[]).map(function(m){return '<div class="we-msg '+(m.from==='staff'?'entrant':'staff')+'">'+escWe(m.text)+'<br><small>'+escWe(m.at)+'</small></div>'}).join('')||'<p class="we-note">No messages yet.</p>'});var f=document.getElementById('weAMsg');f.onsubmit=function(ev){ev.preventDefault();weCall('/admin/welcome/entrants/'+encodeURIComponent(weThreadFor)+'/messages',{method:'POST',body:{text:document.getElementById('weAText').value}}).then(function(){document.getElementById('weAText').value='';weOpenThread(weThreadFor)});};}
function weAdmin(){weCall('/admin/welcome/queue').then(function(q){var c=q.counts;var h='<div class="we-cards">'
+'<div class="we-card"><b>'+c.signUps+'</b><span>Sign-ups</span></div>'
+'<div class="we-card"><b>'+c.doorEntries+'</b><span>Door entries ('+c.unclaimedEntries+' unclaimed)</span></div>'
+'<div class="we-card"><b>'+c.entrants+'</b><span>Entries started</span></div>'
+'<div class="we-card"><b>'+c.documents+'</b><span>Documents in queue</span></div>'
+'<div class="we-card"><b>'+c.waitingPreapproval+'</b><span>Waiting on pre-approval</span></div>'
+'<div class="we-card"><b>'+c.stoppedShortfall+'</b><span>Stopped — proof short</span></div>'
+'<div class="we-card"><b>'+c.readyForMatch+'</b><span>Ready for the match</span></div>'
+'<div class="we-card"><b>'+c.stalled15+' / '+c.stalled30+' / '+c.stalled45+'</b><span>Stalled 15 / 30 / 45 days</span></div></div>';
h+='<div class="we-card2"><h3>Where each entrant is</h3>'+(q.entrants.length?'<table class="we-table"><tr><th>Entrant</th><th>Side</th><th>Stage</th><th>Cap</th><th>Proof</th><th>Pre-approval</th><th>Idle</th><th></th></tr>'+q.entrants.map(function(e){return '<tr><td>'+escWe(e.email||e.accountId)+'<br><small>'+escWe(e.role||'')+'</small></td><td>'+escWe(e.side)+'</td><td><span class="we-pill">'+escWe(weStage(e.stage))+'</span></td><td>'+weMoney(e.capCents)+'</td><td>'+e.proof.count+' on file · '+weMoney(e.proof.totalCents)+(e.proof.covered===false?' <span class="we-pill warn">short of the floor</span>':e.proof.covered===true?' <span class="we-pill">covers the floor</span>':'')+'</td><td>'+e.preApproval.count+' · '+weMoney(e.preApproval.totalCents)+'</td><td>'+e.ageDays+'d</td><td><button class="btn" type="button" data-thread="'+escWe(e.accountId)+'">Thread</button></td></tr>'}).join('')+'</table>':'<p class="we-note">No entries yet.</p>')+'</div>';
h+='<div class="we-card2"><h3>Document queue — proofs and pre-approval letters</h3>'+(q.documents.length?'<table class="we-table"><tr><th>Document</th><th>Entrant</th><th>Amount</th><th>Uploaded</th><th>Floor check</th></tr>'+q.documents.map(function(d){return '<tr><td>'+(d.kind==='proof_of_funds'?'Proof of funds':'Pre-approval letter')+'<br><small>'+escWe(d.fileName)+'</small></td><td>'+escWe(d.email||d.accountId)+'</td><td>'+weMoney(d.amountCents)+'</td><td>'+escWe(d.uploadedAt)+'</td><td>'+(d.covered===false?'<span class="we-pill warn">below the range floor</span>':d.covered===true?'<span class="we-pill">covers the floor</span>':'—')+'</td></tr>'}).join('')+'</table>':'<p class="we-note">No documents yet.</p>')+'</div>';
h+='<div class="we-card2"><h3>Door entries — typed on a public page, before sign-up</h3>'+(q.doorEntries.length?'<table class="we-table"><tr><th>When</th><th>Kind</th><th>Email</th><th>Claimed</th></tr>'+q.doorEntries.map(function(d){return '<tr><td>'+escWe(d.at)+'</td><td>'+escWe(d.kind)+'</td><td>'+escWe(d.email||'—')+'</td><td>'+(d.claimed?'Yes':'Not yet')+'</td></tr>'}).join('')+'</table>':'<p class="we-note">No door entries yet.</p>')+'</div>';
h+='<div class="we-card2"><h3>Latest sign-ups</h3>'+(q.signUps.length?'<table class="we-table"><tr><th>When</th><th>Email</th><th>Role</th></tr>'+q.signUps.map(function(s){return '<tr><td>'+escWe(s.at)+'</td><td>'+escWe(s.email)+'</td><td>'+escWe(s.role)+'</td></tr>'}).join('')+'</table>':'<p class="we-note">No sign-ups yet.</p>')+'</div>';
h+='<div class="we-card2" id="weAdminThread" style="display:none"><h3>Thread</h3><div id="weAThread"></div><form id="weAMsg" class="we-row"><textarea id="weAText" placeholder="Reply to the entrant" required></textarea><button class="btn pri" type="submit">Send</button></form></div>';
weRoot.innerHTML=h;
Array.prototype.forEach.call(weRoot.querySelectorAll('[data-thread]'),function(b){b.addEventListener('click',function(){weOpenThread(b.getAttribute('data-thread'))})});
}).catch(function(e){weRoot.innerHTML='<div class="we-card2"><p class="we-bad">'+escWe(e.message)+'</p></div>'})}
function weBoot(){if(!weKey()){weSignin();return}weCall('/welcome').then(function(w){weCall('/admin/welcome/queue').then(function(){weAdmin()}).catch(function(){weHome(w)})}).catch(function(e){if(e&&e.status===401){try{localStorage.removeItem(WEK);sessionStorage.removeItem(WEK)}catch(_){}weSignin()}else{weSignin('Connection hiccup — you are still signed in and your work is saved on your record. Reload the page to continue.')}})}
weBoot();
(function(){var el=document.getElementById('weAiText');if(!el)return;var lines=['The front desk is open — pick your door and start your entry.','Homeowner, builder or lender: one entry, one record, nothing typed twice.','Your answers carry into Smart Land the moment you arrive.','Leave a door entry signed out — claim it when you create your account.'];var li=0,ci=0,del=false;(function type(){var t=lines[li];el.textContent=t.slice(0,ci);if(!del){if(ci<t.length){ci++;setTimeout(type,34)}else{del=true;setTimeout(type,2100)}}else{if(ci>0){ci--;setTimeout(type,14)}else{del=false;li=(li+1)%lines.length;setTimeout(type,350)}}})();})();
</script>`;

  const pmStyle = `<style>.pm-strip{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin:14px 0}
.pm-strip>div{background:var(--surface);border:1px solid var(--line);border-radius:12px;padding:12px 14px}.pm-strip small{display:block;color:var(--mute);font-weight:600}.pm-strip b{font-size:22px;color:var(--teal)}
.pm-card{background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:16px 18px;margin:12px 0}.pm-card h3{margin:0 0 6px}.pm-card h4{margin:16px 0 6px}
.pm-item{border:1px solid var(--line);border-radius:12px;padding:13px 15px;margin:10px 0;background:var(--surface)}
.pm-top{display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap}.pm-top small{display:block;color:var(--mute);margin-top:2px}
.pm-chip{display:inline-block;border:1px solid var(--line);border-radius:999px;padding:1px 9px;font-size:12.5px;font-weight:700;color:var(--ink);background:rgba(127,209,200,.14)}
.pm-flag-issue{background:rgba(233,209,147,.25);border-color:var(--gold)}
.pm-flag-escalated{background:rgba(224,122,58,.22);border-color:#e07a3a}
.pm-flag-problem{background:rgba(200,52,52,.16);border-color:#c43434}
.pm-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}.pm-row input,.pm-row select{font:inherit;min-height:40px;padding:7px 10px;border:1.5px solid var(--line);border-radius:9px;background:var(--surface);color:var(--ink)}
.pm-acts{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}
.pm-seg{font:inherit;font-weight:600;border:1.5px solid var(--line);background:var(--surface);color:var(--ink);border-radius:9px;padding:7px 12px;cursor:pointer}.pm-seg:hover{border-color:var(--teal);color:var(--teal)}
.pm-bad{color:#c43434;font-weight:600}.pm-msg{background:rgba(127,209,200,.14);border:1px solid var(--teal);border-radius:10px;padding:9px 12px;font-weight:600}
.pm-bar{height:9px;border-radius:99px;background:var(--line);overflow:hidden;margin:6px 0}.pm-bar i{display:block;height:100%;background:var(--teal)}
.pm-thread{border-top:1px dashed var(--line);margin-top:12px;padding-top:10px}
.pm-line{margin:7px 0}.pm-line small{color:var(--mute)}
.pm-rail{display:flex;gap:8px;flex-wrap:wrap;margin:16px 0}
.pm-stop{border:1.5px solid var(--line);border-radius:999px;padding:7px 14px;font-weight:700;font-size:14px;color:var(--ink);text-decoration:none;background:var(--surface)}
.pm-stop.on{border-color:var(--gold);background:rgba(233,209,147,.18)}
.pm-logo{height:42px;width:42px;object-fit:cover;border-radius:50%;vertical-align:middle;margin-right:10px}
.pm-fact{background:rgba(233,209,147,.16);border:1px solid var(--gold);border-radius:12px;padding:13px 17px;max-width:860px;color:var(--ink);margin-top:16px}
.pm-tag{display:inline-block;font:700 11.5px ui-monospace,monospace;letter-spacing:.06em;background:var(--gold);color:#2A2110;border-radius:999px;padding:3px 10px;margin-left:8px;vertical-align:2px;white-space:nowrap}.pm-split{display:grid;grid-template-columns:1fr 1fr;gap:36px;align-items:center}.pm-split.rev figure{order:2}figure.pm-shot{margin:0}figure.pm-shot img{width:100%;display:block;border-radius:20px;border:3px solid rgba(233,209,147,.55);box-shadow:0 24px 50px rgba(20,30,40,.35)}figure.pm-shot figcaption{margin-top:10px;font-size:13.5px;color:var(--mute);display:flex;gap:8px;align-items:flex-start}figure.pm-shot figcaption .pin{color:var(--gold-deep);font-weight:800;white-space:nowrap}.pm-tilt-r{transform:rotate(1.2deg)}.pm-tilt-l{transform:rotate(-1.2deg)}.pm-hero-grid{display:grid;grid-template-columns:1.05fr .95fr;gap:36px;align-items:center;max-width:1180px;margin:0 auto}.pm-banner{margin-top:26px}.pm-banner img{width:100%;height:340px;object-fit:cover;border-radius:20px;border:3px solid rgba(233,209,147,.55);box-shadow:0 24px 50px rgba(20,30,40,.35);display:block}.pm-banner figcaption{margin-top:10px;font-size:13.5px;color:var(--mute)}.pm-banner figcaption .pin{color:var(--gold-deep);font-weight:800}@media(max-width:820px){.pm-split,.pm-hero-grid{grid-template-columns:1fr}.pm-split.rev figure{order:0}.pm-tilt-r,.pm-tilt-l{transform:none}}</style>`;
  const pmScript = `<script>
{var K='';try{K=localStorage.getItem('cph_key')||sessionStorage.getItem('cph_key')||'';}catch(e){}
var root=document.getElementById('pmApp');
var escP=function(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});};
var hum=function(s){return String(s==null?'':s).replace(/_/g,' ');};
var P={me:null,desk:null,msg:'',threads:{}};
async function api(m,p,b){var r=await fetch('/api/v1'+p,{method:m,headers:{authorization:'Bearer '+K,'content-type':'application/json'},body:b===undefined?undefined:JSON.stringify(b)});var t=await r.text();var j=null;try{j=JSON.parse(t);}catch(e){j=t;}if(!r.ok){var er=new Error((j&&j.error)||('Error '+r.status));er.status=r.status;er.data=j;throw er;}return j;}
async function tryApi(p){try{return await api('GET',p);}catch(e){return null;}}
var SRC_LABEL={builder:'The builder’s own list for this city',municipal:'The city’s own list — verified by a person',municipal_unverified:'The city’s list — not yet verified by a person',generic:'The platform starting list — this city’s own list is not loaded yet'};
function lookupCard(){return '<div class="pm-card"><h3>What does your city require?</h3><p>Pick a jurisdiction and see the exact document list its permit package assembles from — with the source of the list and whether a person has verified it. Nothing here is invented: a city whose list is not loaded yet is not shown, and the desk says so instead of guessing.</p><div class="pm-row"><select id="pmCity"><option value="">Loading jurisdictions…</option></select></div><div id="pmCityOut"></div></div>';}
async function wireLookup(){var sel=document.getElementById('pmCity');if(!sel)return;var out=document.getElementById('pmCityOut');var r=await fetch('/api/v1/public/permit-checklists');var j=await r.json();var lists=(j&&j.checklists)||[];
if(!lists.length){sel.innerHTML='<option value="">No jurisdiction checklists loaded yet</option>';out.innerHTML='<p>The platform starting list — site plan, floor plans, elevations, structural and wind design, energy calculations, product approvals — is what a package assembles from until the city’s own list is loaded with its source. Loaded cities appear here the moment their list is on file.</p>';return;}
sel.innerHTML='<option value="">Choose a jurisdiction…</option>'+lists.map(function(x){return '<option value="'+escP(x.municipalityId)+'">'+escP(x.municipalityId)+'</option>';}).join('');
sel.addEventListener('change',function(){var x=lists.find(function(y){return y.municipalityId===sel.value;});if(!x){out.innerHTML='';return;}
var h='<h4>The package for '+escP(x.municipalityId)+'</h4><p><span class="pm-chip">'+(x.verified?'Verified list':'Not yet verified')+'</span> <small>Source: '+escP(x.source||'on file')+(x.sourceAsOf?' · as of '+escP(x.sourceAsOf):'')+'</small></p>';
h+='<ul>'+(x.documents||[]).map(function(d){return '<li>'+escP(hum(d))+'</li>';}).join('')+'</ul>';
if(x.portalConnected)h+='<p>A portal connection exists for this city — a sealed package can file straight through, and the reference lands on the record.</p>';
else if(x.portal&&x.portal.url)h+='<p>File at '+escP(x.portal.name||'the city portal')+' ('+escP(x.portal.url)+') and record the reference on the package — the record keeps it from there.</p>';
else h+='<p>No portal connection for this city yet — file in the city’s portal and record the reference on the package.</p>';
out.innerHTML=h;});}
function viewSignin(err){root.innerHTML=lookupCard()+'<div class="pm-card"><h3>Sign in to the desk</h3><p>The Permitting desk runs on the project’s own record — sign in and your packages are here: checklist progress, the seal gate, the filing route you chose, the city’s answers, and the stall watch. New here? Start at the Welcome Hub and your entry carries straight into the record.</p>'+(err?'<p class="pm-bad">'+escP(err)+'</p>':'')+'<form id="pmLogin" class="pm-row"><input id="pmEmail" type="email" placeholder="Email" autocomplete="username" required><input id="pmPass" type="password" placeholder="Password" autocomplete="current-password" required><button class="btn pri" type="submit">Sign in</button></form><p style="margin-top:12px"><a class="btn" href="/app">Welcome Hub — sign in, or start as a new customer</a></p></div>';
wireLookup();
document.getElementById('pmLogin').addEventListener('submit',async function(e){e.preventDefault();try{var r=await fetch('/api/v1/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:document.getElementById('pmEmail').value.trim(),password:document.getElementById('pmPass').value})});var j=await r.json();if(!r.ok)throw new Error(j.error||'Sign-in failed');K=j.sessionToken;try{localStorage.setItem('cph_key',K);sessionStorage.setItem('cph_key',K);localStorage.setItem('btk_token',K);sessionStorage.setItem('btk_token',K);}catch(_){}boot();}catch(e2){viewSignin(e2.message);}});}
function stallChip(p){if(!p.stall||p.stall.state==='ok')return '';var label={issue:'Stalled — 15-day flag',escalated:'Stalled — escalated at 30 days',problem:'Stalled — problem at 45 days'}[p.stall.state]||'Stalled';return ' <span class="pm-chip pm-flag-'+p.stall.state+'">'+label+' · '+p.stall.days+' days</span>';}
function pkgHtml(p){var h='<div class="pm-item"><div class="pm-top"><span><b>Project '+escP(String(p.projectId).slice(0,18))+'</b> <span class="pm-chip">'+escP(hum(p.status))+'</span>'+stallChip(p)+'<small>'+escP(p.municipalityId)+(p.builder?' · '+escP(p.builder):'')+'</small></span></div>';
h+='<p style="margin:8px 0 2px"><small>Checklist: '+escP(SRC_LABEL[p.checklistSource]||p.checklistSource)+'</small></p>';
var pct=p.documents.required?Math.round(100*p.documents.attached/p.documents.required):0;
h+='<p style="margin:4px 0">Documents: <b>'+p.documents.attached+' of '+p.documents.required+'</b> attached <span class="pm-tag">Upload photos here</span></p><div class="pm-bar"><i style="width:'+pct+'%"></i></div>';
if(p.documents.missing.length)h+='<p><small>Still missing: '+p.documents.missing.map(function(d){return escP(hum(d));}).join(', ')+'</small></p>';
h+='<p style="margin:4px 0">Seals: <b>'+p.seals.sealed.length+' of '+p.seals.required.length+'</b>'+(p.seals.missing.length?' — <small>missing: '+p.seals.missing.map(escP).join(', ')+'</small>':' — the gate is clear')+'</p>';
h+='<p style="margin:4px 0"><small>Engineer of record: '+(p.engineerAssigned?'assigned':'not assigned yet')+(p.needsReseal?' · <b class="pm-bad">the sealed design changed — re-seal required before resubmittal</b>':'')+'</small></p>';
if(p.route)h+='<p style="margin:4px 0"><small>Filing route: '+(p.route.route==='self'?'you file it yourself — the customer’s chosen route':'platform filer — booking on the record')+'</small></p>';
if(p.cycles)h+='<p style="margin:4px 0"><small>With the city: '+p.cycles+' submission cycle'+(p.cycles===1?'':'s')+(p.openComments?' · <b>'+p.openComments+' city comment'+(p.openComments===1?'':'s')+' still open</b>':'')+(p.portalReference?' · reference '+escP(p.portalReference):'')+'</small> <span class="pm-tag">Pass inspection here</span></p>';
if(p.permitNumber)h+='<p style="margin:4px 0"><b>Permit '+escP(p.permitNumber)+'</b>'+(p.dayZero?' · Day 0: '+escP(p.dayZero):'')+(p.permittedSqFt?' · permitted '+escP(p.permittedSqFt)+' sq ft, locked':'')+(p.referenceLocked?' · reference set locked':'')+'</p>';
if(p.pool)h+='<p style="margin:4px 0"><small>Pool: '+(p.pool.separatePermit?('separate pool permit'+(p.pool.permitNumber?' '+escP(p.pool.permitNumber):' — number still to record')):'on the main permit')+'</small></p>';
if(p.lastStep)h+='<p style="margin:4px 0"><small>Last step: '+escP(hum(p.lastStep.status))+' · '+escP(String(p.lastStep.at).slice(0,10))+' · '+p.daysInStatus+' day'+(p.daysInStatus===1?'':'s')+' in this state</small></p>';
h+='<div class="pm-acts"><button type="button" class="pm-seg" data-thread="'+escP(p.projectId)+'">Messages — talk through the hub</button></div><div id="pmThread-'+escP(p.projectId)+'"></div>';
h+='</div>';return h;}
var ROLE_LABEL={builder_owner:'Builder',builder_staff:'Builder',admin:'BuildToKey team',platform_admin:'BuildToKey team',homeowner:'Homeowner',engineer:'Engineer'};
function threadHtml(id){var t=P.threads[id];if(!t)return '';var h='<div class="pm-thread"><h4>Messages on this package</h4>';
h+=t.length?t.map(function(m){return '<p class="pm-line"><b>'+escP(ROLE_LABEL[m.role]||hum(m.role))+'</b> <small>'+escP(String(m.at).slice(0,10))+'</small><br>'+escP(m.text)+'</p>';}).join(''):'<p>No messages yet. The first one opens the thread — the customer and the team talk here, on the record.</p>';
h+='<form class="pm-row" data-send="'+escP(id)+'"><input placeholder="Write to the other side…" maxlength="4000" style="flex:1;min-width:240px" required><button class="btn pri" type="submit">Send</button></form></div>';return h;}
function wireThreads(el){el.querySelectorAll('[data-thread]').forEach(function(b){b.addEventListener('click',async function(){var id=b.getAttribute('data-thread');var box=document.getElementById('pmThread-'+id);if(!box)return;if(P.threads[id]){delete P.threads[id];box.innerHTML='';return;}var r=await tryApi('/projects/'+id+'/permit-messages');P.threads[id]=(r&&r.messages)||[];box.innerHTML=threadHtml(id);wireSend(box);});});}
function wireSend(box){box.querySelectorAll('[data-send]').forEach(function(f){f.addEventListener('submit',async function(e){e.preventDefault();var id=f.getAttribute('data-send');var inp=f.querySelector('input');try{var r=await api('POST','/projects/'+id+'/permit-messages',{text:inp.value.trim()});P.threads[id]=r.messages||[];var b2=document.getElementById('pmThread-'+id);if(b2){b2.innerHTML=threadHtml(id);wireSend(b2);}}catch(e2){P.msg=e2.message;viewDesk();}});});}
function viewDesk(){if(!P.me){viewSignin('');return;}var d=P.desk||{packages:[],checklists:[]};var pkgs=d.packages||[];
var h=lookupCard()+'<p class="cap">Signed in as '+escP(P.me.email)+' · '+escP(hum(P.me.role||''))+' <button type="button" class="pm-seg" id="pmOut">Sign out</button></p>';
if(P.msg)h+='<p class="pm-msg" role="status">'+escP(P.msg)+'</p>';
var inflight=pkgs.filter(function(p){return p.status!=='issued'&&p.status!=='rejected';}).length;
var seals=pkgs.filter(function(p){return p.seals&&p.seals.missing.length&&(p.status==='assembling'||p.status==='ready_for_seal'||p.status==='corrections_requested');}).length;
var city=pkgs.filter(function(p){return p.status==='submitted';}).length;
var stalled=pkgs.filter(function(p){return p.stall&&p.stall.state!=='ok';}).length;
var issued=pkgs.filter(function(p){return p.status==='issued';}).length;
h+='<div class="pm-strip"><div><small>Packages in flight</small><b>'+inflight+'</b></div><div><small>Waiting on seals</small><b>'+seals+'</b></div><div><small>With the city</small><b>'+city+'</b> <span class="pm-tag">Pass inspection here</span></div><div><small>Stalled (15/30/45)</small><b>'+stalled+'</b></div><div><small>Permits issued</small><b>'+issued+'</b></div></div>';
h+='<h3 style="margin:14px 0 4px">The package queue</h3>';
h+=pkgs.length?pkgs.map(pkgHtml).join(''):'<div class="pm-card"><h3>No permit packages yet</h3><p>When a signed design is approved, its permit package assembles here — from the city’s own checklist, gated on the engineer’s seals, filed by the route you chose.</p></div>';
root.innerHTML=h;wireLookup();
var out=document.getElementById('pmOut');if(out)out.addEventListener('click',async function(){try{await api('POST','/auth/logout',{});}catch(e){}K='';try{localStorage.removeItem('cph_key');sessionStorage.removeItem('cph_key');localStorage.removeItem('btk_token');sessionStorage.removeItem('btk_token');}catch(e){}P.me=null;P.desk=null;viewSignin('');});
wireThreads(root);}
async function boot(){if(!K){viewSignin('');return;}try{P.me=await api('GET','/me');P.desk=await tryApi('/permitting/desk');viewDesk();}catch(e){viewSignin(e.message);}}
boot();}
</script>`;

  const waStyle = `<style>.wa-strip{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin:14px 0}
.wa-strip div{background:rgba(233,209,147,.13);border:1px solid var(--line);border-radius:11px;padding:11px 13px}.wa-strip small{display:block;color:var(--mute);font-weight:600}.wa-strip b{font-size:19px;color:var(--teal)}
.wa-card{background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:18px;margin:0 0 18px}.wa-card h3{margin:0 0 6px;color:var(--teal)}.wa-card h4{margin:14px 0 6px}
.wa-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}.wa-row input,.wa-row select{font:16px system-ui;min-height:44px;padding:8px 10px;border:1.5px solid var(--line);border-radius:9px;background:var(--surface);color:var(--ink)}
.wa-item{border:1.5px solid var(--line);border-radius:11px;padding:11px 13px;margin:8px 0;background:var(--surface)}
.wa-item .wa-top{display:flex;justify-content:space-between;gap:12px;align-items:flex-start}.wa-item small{display:block;color:var(--mute)}.wa-item .wa-acts{display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end;margin-top:8px}
.wa-chip{display:inline-block;font:700 12px system-ui;padding:3px 9px;border-radius:999px;background:rgba(233,209,147,.22);border:1px solid var(--line);color:var(--ink);white-space:nowrap}
.wa-seg{font:600 14.5px system-ui;min-height:40px;padding:7px 12px;border-radius:9px;border:1.5px solid var(--line);background:var(--surface);color:var(--ink);cursor:pointer}
.wa-msg{font-weight:600;margin:10px 0}.wa-bad{color:#b3261e;font-weight:700}.wa-ok{color:var(--sea);font-weight:700}.wa-pend{color:#a15c00;font-weight:600}
.wa-hero{display:grid;grid-template-columns:1.02fr .98fr;gap:30px;align-items:center;padding:30px 0 10px}
@media(max-width:880px){.wa-hero{grid-template-columns:1fr}}
.wa-hero h1{font-size:clamp(30px,4.2vw,44px);line-height:1.13;margin:0 0 12px}
.wa-hero h1 .acc{color:var(--teal)}.wa-hero h1 .acc2{color:#9a7b1e}
.wa-btns{display:flex;gap:10px;flex-wrap:wrap;margin-top:18px}
.wa-visual{position:relative;border-radius:18px;min-height:360px;background-size:cover;background-position:center;border:1.5px solid var(--line)}
.wa-float{position:absolute;background:var(--surface);border:1.5px solid var(--line);border-radius:13px;padding:11px 13px;box-shadow:0 10px 26px rgba(23,32,42,.20);max-width:255px;font-size:13.5px}
.wa-float b{display:block;font-size:14px;margin-bottom:2px}.wa-float small{color:var(--mute)}
.wa-float.f1{top:14px;left:14px}.wa-float.f2{bottom:64px;right:14px}.wa-float.f3{bottom:14px;left:14px}
.wa-steps{display:inline-flex;flex-wrap:wrap;margin:4px 0 2px}
.wa-step{font:700 11.5px system-ui;padding:3px 8px;border:1px solid var(--line);color:var(--mute);background:var(--surface)}
.wa-step:first-child{border-radius:999px 0 0 999px}.wa-step:last-child{border-radius:0 999px 999px 0}
.wa-step.done{background:rgba(233,209,147,.35);color:var(--ink)}
.wa-step.now{background:var(--teal);color:#fff;border-color:var(--teal)}
.wa-pkgs{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:14px;margin:14px 0}
.wa-pkg{background:var(--surface);border:1.5px solid var(--line);border-radius:14px;padding:16px}
.wa-pkg h3{margin:0 0 2px;color:var(--teal)}
.wa-pkg ul{margin:8px 0 0;padding-left:18px}.wa-pkg li{margin:5px 0}
.wa-price{display:inline-block;margin-top:10px;font:700 12.5px system-ui;padding:4px 10px;border-radius:999px;border:1.5px dashed var(--line);color:var(--mute)}</style>`;
  const waScript = `<script>
{var K='';try{K=localStorage.getItem('cph_key')||sessionStorage.getItem('cph_key')||'';}catch(e){}
var root=document.getElementById('wdApp');
var escW=function(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});};
var hum=function(s){return String(s==null?'':s).replace(/_/g,' ');};
var CATS={hvac:'HVAC system',plumbing:'Plumbing system',water_heater:'Water heater',electrical:'Electrical system',roofing:'Roof',pool:'Pool equipment',pest:'Pest control',water_systems:'Water systems',general:'Something else'};
var W={me:null,homes:[],home:null,desk:null,stalls:null,sla:null,agent:null,stats:null,trades:{},builder:false,msg:''};
var SVC={hvac:'HVAC maintenance',plumbing:'Plumbing maintenance',water_heater:'Plumbing maintenance',electrical:'Electrical maintenance',roofing:'Roof maintenance',pool:'Pool maintenance',pest:'Pest control',water_systems:'Plumbing maintenance',general:'General maintenance'};
async function api(m,p,b){var r=await fetch('/api/v1'+p,{method:m,headers:{authorization:'Bearer '+K,'content-type':'application/json'},body:b===undefined?undefined:JSON.stringify(b)});var t=await r.text();var j=null;try{j=JSON.parse(t);}catch(e){j=t;}if(!r.ok){var er=new Error((j&&j.error)||('Error '+r.status));er.status=r.status;er.data=j;throw er;}return j;}
async function tryApi(p){try{return await api('GET',p);}catch(e){return null;}}
function boot(){if(!K){viewSignin('');return;}api('GET','/me').then(function(me){W.me=me;return api('GET','/homes');}).then(function(hs){W.homes=hs||[];if(W.homes.length)selectHome(W.homes[0].id);else viewDesk();}).catch(function(e){viewSignin(e.message);});}
function viewSignin(err){root.innerHTML='<div class="wa-card"><h3>Sign in to the desk</h3><p>The Warranty Desk runs on the home’s own record — sign in and the claims, the Coverage answer on each one, and the visit chains are right here. New here? Start at the Welcome Hub and your entry carries straight into the record.</p>'+(err?'<p class="wa-bad">'+escW(err)+'</p>':'')+'<form id="waLogin" class="wa-row"><input id="waEmail" type="email" placeholder="Email" autocomplete="username" required><input id="waPass" type="password" placeholder="Password" autocomplete="current-password" required><button class="btn pri" type="submit">Sign in</button></form><p style="margin-top:12px"><a class="btn" href="/app">Welcome Hub — sign in, or start as a new customer</a></p></div>';
document.getElementById('waLogin').addEventListener('submit',async function(e){e.preventDefault();try{var r=await fetch('/api/v1/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:document.getElementById('waEmail').value.trim(),password:document.getElementById('waPass').value})});var j=await r.json();if(!r.ok)throw new Error(j.error||'Sign-in failed');K=j.sessionToken;try{localStorage.setItem('cph_key',K);sessionStorage.setItem('cph_key',K);localStorage.setItem('btk_token',K);sessionStorage.setItem('btk_token',K);}catch(_){}boot();}catch(e2){viewSignin(e2.message);}});}
async function selectHome(id){W.home=W.homes.find(function(h){return h.id===id;})||null;W.desk=await tryApi('/homes/'+id+'/warranty-desk');W.stalls=await tryApi('/warranty/stalls');W.sla=await tryApi('/warranty/sla');W.agent=await tryApi('/homes/'+id+'/warranty-agent');W.trades={};viewDesk();}
function homeLabel(h){return 'Home record'+(h.parcel_id?' · parcel '+h.parcel_id:(h.project_id?' · project '+h.project_id:' · '+h.id));}
function covLine(c){var rec=c.recommendation||null;var ic=c.intakeCoverage||null;var vd=(rec&&rec.coverageVerdict)||(ic&&ic.verdict)||null;var ex=(rec&&rec.explanation)||(ic&&ic.explanation)||null;var rv=(rec&&rec.verdict)||(ic&&ic.recommendation)||null;var h='';
if(vd)h+='<p style="margin-top:8px"><span class="wa-chip">Coverage: '+escW(hum(vd))+'</span>'+(rv?' <span class="wa-chip">Recommendation: '+escW(hum(rv))+'</span>':'')+'</p>';
if(ex)h+='<p>'+escW(ex)+'</p>';
if(rec&&rec.manufacturer)h+='<p><small>Maker warranty on the record: '+escW(typeof rec.manufacturer==='string'?rec.manufacturer:(rec.manufacturer.manufacturer||rec.manufacturer.name||'yes'))+'</small></p>';
if(c.emergency&&c.emergency.note)h+='<p class="wa-pend">'+escW(c.emergency.note)+'</p>';
return h;}
function claimHtml(c){var h='<div class="wa-item"><div class="wa-top"><span><b>'+escW(CATS[c.category]||c.category||'Claim')+'</b> <span class="wa-chip">'+escW(hum(c.status))+'</span><small>'+escW(c.description||'')+'</small>';
if(c.product&&c.product.name)h+='<small>Product: '+escW(c.product.name)+(c.product.manufacturer?' · '+escW(c.product.manufacturer):'')+(c.product.serial?' · serial '+escW(c.product.serial):'')+'</small>';
h+='</span></div>'+covLine(c);
if(SVC[c.category])h+='<small>Service needed: '+escW(SVC[c.category])+'</small>';
if(c.dispatch)h+='<p style="margin-top:6px"><span class="wa-chip">Dispatched</span>'+(c.dispatch.at?' <small>'+escW(String(c.dispatch.at).slice(0,10))+'</small>':'')+(c.dispatch.payment?' <span class="wa-chip">Payment recorded — split at the click</span>':'')+'</p>';
if(W.builder&&c.status==='approved')h+='<div class="wa-acts"><button type="button" class="wa-seg" data-cact="trades" data-id="'+escW(c.id)+'">Find trades</button></div><div id="trades-'+escW(c.id)+'">'+tradesHtml(c)+'</div>';
if(W.builder&&c.status==='dispatched')h+='<div class="wa-row" style="margin-top:8px"><input type="datetime-local" id="bv-s-'+escW(c.id)+'" aria-label="Visit start"><input type="datetime-local" id="bv-e-'+escW(c.id)+'" aria-label="Visit end"><button type="button" class="wa-seg" data-cact="book" data-id="'+escW(c.id)+'">Book the visit</button></div>';
if(c.troubleshooting&&c.troubleshooting.steps&&c.troubleshooting.steps.length&&(c.status==='open'||c.status==='routed')){h+='<h4>Guided troubleshooting — try these first</h4><ol>'+c.troubleshooting.steps.map(function(s){return '<li>'+escW(typeof s==='string'?s:(s.step||s.text||''))+'</li>';}).join('')+'</ol><div class="wa-acts"><button type="button" class="wa-seg" data-tact="fixed" data-id="'+escW(c.id)+'">That fixed it</button><button type="button" class="wa-seg" data-tact="still" data-id="'+escW(c.id)+'">Still not working</button></div>';}
if(c.status!=='closed')h+='<div class="wa-acts"><button type="button" class="wa-seg" data-tact="cov" data-id="'+escW(c.id)+'">Re-run the Coverage check</button></div>';
h+='</div>';return h;}
var STEP_LABELS={reminder:'Reminder sent',onMyWay:'On my way',started:'Work started',completed:'Work completed',ownerVerified:'Verified by the homeowner',review:'Reviewed'};
function tradesHtml(c){var t=W.trades[c.id];if(!t)return '';if(!t.trades||!t.trades.length)return '<p><small>No plugged-in trade offers this service yet — the desk never offers a trade dispatch would refuse.</small></p>';return '<p><small>Trades offering '+escW(hum(t.service))+':</small></p>'+t.trades.map(function(v){return '<div class="wa-item"><div class="wa-top"><span><b>'+escW(v.name)+'</b><small>'+escW((v.services||[]).map(hum).join(', '))+'</small></span><span class="wa-acts"><button type="button" class="wa-seg" data-cact="dispatch" data-id="'+escW(c.id)+'" data-vendor="'+escW(v.tenantId)+'">Dispatch</button></span></div></div>';}).join('');}
function pkgHtml(p,pickable){return '<div class="wa-pkg"><h3>'+escW(p.name)+(W.stats&&W.stats.popularKey===p.key?' <span class="wa-chip">Most popular</span>':'')+'</h3><small>'+(p.family==='included'?'Included with the home':'Annual plan · partner-backed')+' · term '+escW(p.term)+'</small><ul>'+p.covers.map(function(x){return '<li>'+escW(x)+'</li>';}).join('')+'</ul><span class="wa-price">'+escW(p.priceNote)+'</span>'+(pickable?'<div class="wa-acts"><button type="button" class="wa-seg" data-pact="pick" data-key="'+escW(p.key)+'">Register interest</button></div>':'')+'</div>';}
var VORDER=['reminder','onMyWay','started','completed','ownerVerified','review'];
var VSHORT={reminder:'Reminded',onMyWay:'On my way',started:'Started',completed:'Completed',ownerVerified:'Verified',review:'Reviewed'};
function stepHtml(v){var st=v.steps||{};var cur=v.status==='awaiting_verification'?'ownerVerified':v.status==='verified'?'review':v.status==='in_progress'?'started':null;var h='<span class="wa-steps"><span class="wa-step done">Booked</span>';VORDER.forEach(function(k){var cls=st[k]?'done':(cur===k?'now':'');h+='<span class="wa-step '+cls+'">'+VSHORT[k]+'</span>';});return h+'</span>';}
function visitHtml(v){var h='<div class="wa-item"><div class="wa-top"><span><b>Visit</b> <span class="wa-chip">'+escW(hum(v.status))+'</span><small>'+escW(v.windowStart||'')+' – '+escW(v.windowEnd||'')+'</small>'+stepHtml(v);
h+='</span></div><div class="wa-acts">';
if(v.status==='booked')h+='<button type="button" class="wa-seg" data-vact="remind" data-id="'+escW(v.id)+'">Send the reminder</button><button type="button" class="wa-seg" data-vact="onmyway" data-id="'+escW(v.id)+'">On my way</button><button type="button" class="wa-seg" data-vact="start" data-id="'+escW(v.id)+'">Start work</button>';
if(v.status==='in_progress')h+='<button type="button" class="wa-seg" data-vact="complete" data-id="'+escW(v.id)+'">Complete the work</button>';
if(v.status==='awaiting_verification')h+='<button type="button" class="wa-seg" data-vact="verify" data-id="'+escW(v.id)+'">Verify the work</button>';
if(v.status==='verified')h+='<select id="rate-'+escW(v.id)+'"><option value="5">5 — excellent</option><option value="4">4</option><option value="3">3</option><option value="2">2</option><option value="1">1</option></select><button type="button" class="wa-seg" data-vact="review" data-id="'+escW(v.id)+'">Leave the review</button>';
if(v.status==='booked'||v.status==='in_progress'||v.status==='awaiting_verification')h+='<button type="button" class="wa-seg" data-vact="cancel" data-id="'+escW(v.id)+'">Cancel visit</button>';
h+='</div></div>';return h;}
function viewDesk(){if(!W.me){viewSignin('');return;}
var h='<p class="cap">Signed in as '+escW(W.me.email)+' · '+escW(W.me.role||'')+' <button type="button" class="wa-seg" id="waOut">Sign out</button></p>';
if(W.msg)h+='<p class="wa-msg" role="status">'+escW(W.msg)+'</p>';
if(!W.homes.length){h+='<div class="wa-card"><h3>No homes on your record yet</h3><p>When a home is loaded — its products, its 1-2-10 program, its walks — the desk opens here: claims with their Coverage answers, and the visit chain on the same record.</p></div>';root.innerHTML=h;wireDesk();return;}
h+='<div class="wa-card"><h3>Home</h3><div class="wa-row"><select id="waPick">'+W.homes.map(function(x){return '<option value="'+escW(x.id)+'"'+(W.home&&x.id===W.home.id?' selected':'')+'>'+escW(homeLabel(x))+'</option>';}).join('')+'</select></div><div id="waDesk"></div></div>';
root.innerHTML=h;wireDesk();renderDesk();}
function renderDesk(){var el=document.getElementById('waDesk');if(!el)return;var d=W.desk;var h='';
if(!d){h+='<p>The desk for this home is not available on your account.</p>';el.innerHTML=h;return;}
var claims=d.claims||[];var visits=(d.visits||[]).slice().sort(function(a,b){return String(a.windowStart||'').localeCompare(String(b.windowStart||''));});W.builder=!!d.waitingQueue;
var open=claims.filter(function(c){return ['open','routed','approved','dispatched'].indexOf(c.status)>=0;}).length;
var live=visits.filter(function(v){return v.status!=='cancelled'&&v.status!=='closed';}).length;
h+='<div class="wa-strip"><div><small>Open claims</small><b>'+open+'</b></div><div><small>Visits on the chain</small><b>'+live+'</b></div><div><small>Waiting for a slot</small><b>'+(d.waitingQueue?d.waitingQueue.length:'—')+'</b></div><div><small>Final walk (11.5 months)</small><b>'+(d.finalWalk?escW(hum(d.finalWalk.status)):'Not scheduled')+'</b></div></div>';
W.stats=d.packageStats||null;
if(W.agent){var ag=W.agent;h+='<div class="wa-card"><h3>Your Warranty Agent — its read of this home</h3>';if(ag.watch&&ag.watch.length)h+=ag.watch.map(function(w2){return '<p><span class="wa-chip">Watch: '+escW(CATS[w2.category]||w2.category)+'</span> '+escW(w2.note)+'</p>';}).join('');if(ag.renewalsSoon&&ag.renewalsSoon.length)h+=ag.renewalsSoon.map(function(r2){return '<p><span class="wa-chip">Renewal timing</span> '+escW(hum(r2.component))+' coverage ends '+escW(r2.expiresOn)+' — '+r2.daysLeft+' days out.</p>';}).join('');if(ag.maintenanceDue&&ag.maintenanceDue.length)h+='<p><small>Maintenance coming due: '+ag.maintenanceDue.map(function(m2){return escW(m2.title)+' ('+escW(m2.date)+')';}).join(' · ')+'</small></p>';if(!(ag.watch&&ag.watch.length)&&!(ag.renewalsSoon&&ag.renewalsSoon.length))h+='<p>No repeat patterns and no renewal inside 90 days on this home right now — the agent keeps watching the record.</p>';h+='<p><small>The agent reads the record — it spots repeat problems, shows maintenance coming due and flags renewal timing. It never decides — Coverage explains and the builder decides.</small></p></div>';}
if(W.sla&&W.sla.summary){var s=W.sla;h+='<h4>SLA board — every open claim on its clock</h4><div class="wa-strip"><div><small>Open claims</small><b>'+s.summary.open+'</b></div><div><small>Flagged (15+ days)</small><b>'+s.summary.flagged+'</b></div><div><small>Claims decided</small><b>'+s.summary.decided+'</b></div><div><small>Median first decision</small><b>'+(s.summary.medianFirstDecisionHours==null?'—':s.summary.medianFirstDecisionHours+' h')+'</b></div></div>';var flagged=(s.rows||[]).filter(function(r){return r.level!=='on_track';});h+=(flagged.length?flagged.map(function(r){return '<div class="wa-item"><span><b>'+escW(CATS[r.category]||'Claim')+'</b> <span class="wa-chip">'+escW(hum(r.level))+'</span><small>'+escW(r.what)+' · '+r.stageDays+' days at this stage · claim '+escW(r.ticketId)+'</small></span></div>';}).join(''):'<p>No open claim is past its stage clock.</p>');}
if(d.program)h+='<div class="wa-card"><h3>Your coverage — '+escW(d.program.name||'Warranty program')+'</h3>'+(d.program.provider?'<p><small>Provider: '+escW(d.program.provider)+'</small></p>':'')+'<p>'+(d.program.coverages||[]).map(function(cv){return '<span class="wa-chip">'+escW(hum(cv.component))+' · to '+escW(cv.expiresOn||'')+'</span>';}).join(' ')+'</p></div>';
if(d.packages&&d.packages.length){h+='<h4>Coverage packages — the two families</h4>';if(d.partner&&d.partner.note)h+='<p><small>'+escW(d.partner.note)+'</small></p>';if(d.packagePick)h+='<p><span class="wa-chip">Your pick: '+escW(d.packagePick.packageName)+'</span> <small>'+(d.packagePick.termEndsOn?('Annual · runs to '+escW(d.packagePick.termEndsOn)):'Interest recorded — not on sale yet')+'</small></p>';h+='<div class="wa-pkgs">'+d.packages.map(function(p){return pkgHtml(p,p.family==='partner');}).join('')+'</div>';}
h+='<h4>Claims — Intake &amp; Coverage</h4>';
h+=(claims.length?claims.map(claimHtml).join(''):'<p>No claims on this home yet.</p>');
h+='<div class="wa-card"><h4>File a claim — Intake</h4><p><small>The homeowner files; Coverage answers the moment the claim lands — before any dispatch. Builders: claims your homeowners file land here with the answer already on them.</small></p><form id="waClaim"><div class="wa-row"><select id="waCat">'+Object.keys(CATS).map(function(k){return '<option value="'+k+'">'+CATS[k]+'</option>';}).join('')+'</select><input id="waSym" placeholder="Symptom (e.g. no cold air)" maxlength="200"><select id="waUrg"><option value="routine">Routine</option><option value="urgent">Urgent</option></select></div><div class="wa-row" style="margin-top:8px"><input id="waDesc" placeholder="What is wrong — what you see, when it started…" style="flex:1;min-width:260px" required><button class="btn pri" type="submit">File the claim</button></div><p id="waClaimMsg" role="status"></p></form></div>';
h+='<h4>Service Desk — the visit chain</h4>';
h+=(visits.length?visits.map(visitHtml).join(''):'<p>No visits booked on this home yet. An approved claim is dispatched to a plugged-in trade and booked here.</p>');
if(d.waitingQueue&&d.waitingQueue.length){h+='<h4>Waiting queue — next in line for a freed slot</h4>'+d.waitingQueue.map(function(q){return '<div class="wa-item"><span><b>'+escW(CATS[q.category]||'Claim')+'</b><small>Claim '+escW(q.ticketId||'')+'</small></span></div>';}).join('');}
if(W.stalls&&W.stalls.flags){var fl=W.stalls.flags.filter(function(f2){return f2.homeId===W.home.id;});if(fl.length){h+='<h4>Stall flags — 15 / 30 / 45 days</h4>'+fl.map(function(f2){return '<div class="wa-item"><span><b>'+escW(hum(f2.level||'flag'))+'</b><small>'+escW(f2.what||'')+' · '+f2.days+' days · '+(f2.kind==='visit'?'a visit':'a claim')+'</small></span></div>';}).join('');}}
if(d.renewals&&d.renewals.length){h+='<h4>Renewals — coverage coming due</h4>'+d.renewals.map(function(r){return '<div class="wa-item"><span><b>'+escW(r.title||hum(r.kind))+'</b><small>'+escW(r.date||'')+(r.program?' · '+escW(r.program):'')+'</small></span></div>';}).join('');}
if(d.finalWalk)h+='<h4>Final warranty walk</h4><p>Status: '+escW(hum(d.finalWalk.status))+(d.finalWalk.scheduledFor?' · '+escW(d.finalWalk.scheduledFor):'')+'</p>';
el.innerHTML=h;wireActions(el);wireActions2(el);}
function wireDesk(){var out=document.getElementById('waOut');if(out)out.addEventListener('click',async function(){try{await api('POST','/auth/logout',{});}catch(e){}K='';try{localStorage.removeItem('cph_key');sessionStorage.removeItem('cph_key');localStorage.removeItem('btk_token');sessionStorage.removeItem('btk_token');}catch(e){}W.home=null;W.desk=null;viewSignin('');});
var pick=document.getElementById('waPick');if(pick)pick.addEventListener('change',function(){W.msg='';selectHome(pick.value);});}
function wireActions(el){var f=document.getElementById('waClaim');if(f)f.addEventListener('submit',async function(e){e.preventDefault();var m=document.getElementById('waClaimMsg');try{var body={category:document.getElementById('waCat').value,description:document.getElementById('waDesc').value.trim()};var sym=document.getElementById('waSym').value.trim();if(sym)body.symptom=sym;body.urgency=document.getElementById('waUrg').value;var r=await api('POST','/homes/'+W.home.id+'/warranty-claims',body);var ic=r.intakeCoverage||null;W.msg='Claim opened.'+(ic?' Coverage answered at intake: '+hum(ic.verdict||'')+(ic.explanation?' — '+ic.explanation:''):'');await selectHome(W.home.id);}catch(e2){if(m)m.innerHTML='<span class="wa-bad">'+escW(e2.message)+'</span>';}});
el.querySelectorAll('[data-tact]').forEach(function(b){b.addEventListener('click',async function(){var act=b.getAttribute('data-tact'),id=b.getAttribute('data-id');try{
if(act==='fixed'||act==='still'){await api('POST','/warranty-tickets/'+id+'/troubleshoot',{outcome:act==='fixed'?'resolved':'not_resolved'});W.msg=act==='fixed'?'Closed as a service note — troubleshooting fixed it.':'Noted — the claim continues, with the attempt on its card.';}
else if(act==='cov'){var r2=await api('POST','/warranty-tickets/'+id+'/coverage-recommendation',{});W.msg='Coverage re-checked'+(r2.recommendation?' — '+hum(r2.recommendation.coverageVerdict||r2.recommendation.verdict||'')+'.':'.');}
await selectHome(W.home.id);}catch(e){W.msg=e.message;viewDesk();}});});
el.querySelectorAll('[data-vact]').forEach(function(b){b.addEventListener('click',async function(){var act=b.getAttribute('data-vact'),id=b.getAttribute('data-id');try{
if(act==='remind'){await api('POST','/warranty-visits/'+id+'/remind',{});W.msg='Reminder sent — the step is written on the chain.';}
else if(act==='onmyway'){await api('POST','/warranty-visits/'+id+'/on-my-way',{});W.msg='On my way — the step is written on the chain.';}
else if(act==='start'){await api('POST','/warranty-visits/'+id+'/start',{});W.msg='Work started — the visit is in progress.';}
else if(act==='complete'){var note=prompt('Completion note — what was done?');if(note===null)return;await api('POST','/warranty-visits/'+id+'/complete',{note:note});W.msg='Work completed — now it waits for the homeowner to verify it.';}
else if(act==='verify'){await api('POST','/warranty-visits/'+id+'/verify',{});W.msg='Verified — the work is confirmed on the record.';}
else if(act==='review'){var sel=document.getElementById('rate-'+id);await api('POST','/warranty-visits/'+id+'/review',{rating:sel?Number(sel.value):5});W.msg='Review left — the visit is closed.';}
else if(act==='cancel'){if(!confirm('Cancel this visit? The freed slot is offered to the next waiting claim, and this home is rebooked first.'))return;var r3=await api('POST','/warranty-visits/'+id+'/cancel',{});W.msg='Visit cancelled.'+(r3&&r3.backfilled?' The freed slot was backfilled to the next waiting claim.':'');}
await selectHome(W.home.id);}catch(e){W.msg=e.message;viewDesk();}});});}
function wireActions2(el){el.querySelectorAll('[data-cact]').forEach(function(b){b.addEventListener('click',async function(){var act=b.getAttribute('data-cact'),id=b.getAttribute('data-id');try{
if(act==='trades'){W.trades[id]=await api('GET','/warranty-tickets/'+id+'/trades');renderDesk();return;}
else if(act==='dispatch'){await api('POST','/warranty-tickets/'+id+'/dispatch',{vendorTenantId:b.getAttribute('data-vendor')});W.msg='Dispatched — the trade has the claim. Book the visit on its card.';}
else if(act==='book'){var s=document.getElementById('bv-s-'+id),e2=document.getElementById('bv-e-'+id);if(!s||!s.value||!e2||!e2.value){W.msg='Pick the visit window first — a start and an end.';viewDesk();return;}await api('POST','/warranty-tickets/'+id+'/visits',{windowStart:new Date(s.value).toISOString(),windowEnd:new Date(e2.value).toISOString()});W.msg='Visit booked — it is on the chain below.';}
await selectHome(W.home.id);}catch(e){W.msg=e.message;viewDesk();}});});
el.querySelectorAll('[data-pact]').forEach(function(b){b.addEventListener('click',async function(){try{var r=await api('POST','/homes/'+W.home.id+'/warranty-package',{packageKey:b.getAttribute('data-key')});W.msg='Package recorded on your home’s record: '+r.pick.packageName+' — '+(r.pick.note||'recorded.');await selectHome(W.home.id);}catch(e){W.msg=e.message;viewDesk();}});});}
boot();}
</script>`;

  // Build standalone (/build, Miguel, Dec 2 2026 — the page-by-page build,
  // page 1): the build-operations home as its own company-pattern page, and
  // signing into Build lands on the board itself. The board is assembled
  // from the platform's own records — work orders (module 51), purchase
  // orders (26), bills (27), change orders (07), schedules (11), inspections
  // (24), punch + Job Walk (52), files (15), job cost (27) and the project
  // event history (47) — arranged in the four proven lanes (Received → To
  // Do → Pending Approval → Complete, the SupplyPro flow) with Buildertrend's
  // template schedule + baseline slip, NewStar's one-record-per-lot and
  // frozen-anchor discipline, and Procore's change-event pipeline (a change
  // waits visibly in Pending Approval until it is answered). Every count on
  // the board is the length of the list it opens — counts reconcile by
  // construction. Styles/scripts ride ONLY on /build.
  const hrStyle = `<style>.hr-strip{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin:14px 0}
.hr-strip>div{background:var(--surface);border:1px solid var(--line);border-radius:12px;padding:12px 14px}.hr-strip small{display:block;color:var(--mute);font-size:12.5px;font-weight:600;text-transform:uppercase;letter-spacing:.04em}.hr-strip b{font-size:20px}
.hr-card{background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:18px;margin:14px 0}
.hr-chaps{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:12px;margin:14px 0}
.hr-chap{background:var(--surface);border:1px solid var(--line);border-radius:12px;padding:14px}.hr-chap h4{margin:0 0 4px;font-size:16px}.hr-chap p{margin:0;color:var(--mute);font-size:14px;line-height:1.45}
.hr-chip{display:inline-block;background:#eef7f2;color:var(--teal);border:1px solid var(--line);border-radius:999px;padding:2px 10px;font-size:12.5px;font-weight:700;margin:2px 4px 2px 0}
.hr-chip.off{background:#f6efe0;color:#8a6d1a}.hr-chip.bad{background:#fbeeee;color:#9a2b2b}
.hr-item{border:1px solid var(--line);border-radius:12px;padding:12px 14px;margin:8px 0;background:var(--surface)}
.hr-row{display:flex;gap:10px;flex-wrap:wrap;align-items:center}.hr-row input,.hr-row select,.hr-row textarea{font:15.5px system-ui;min-height:42px;padding:7px 10px;border:1.5px solid var(--line);border-radius:9px;background:var(--surface);color:var(--ink)}
.hr-msg{background:#e7f4f1;border-radius:10px;padding:10px 12px;margin:10px 0}
.hr-bad{color:#9a2b2b;font-weight:600}
.hr-table{width:100%;border-collapse:collapse;font-size:14.5px}.hr-table th,.hr-table td{border-top:1px solid var(--line);padding:8px 10px;text-align:left;vertical-align:top}.hr-table th{color:var(--teal);font-size:13px;text-transform:uppercase;letter-spacing:.04em}
.hr-rail{display:flex;gap:6px;flex-wrap:wrap;margin:14px 0}.hr-stop{border:1.5px solid var(--line);border-radius:999px;padding:7px 14px;font-weight:600;font-size:14.5px;color:var(--mute);background:var(--surface)}.hr-stop.on{border-color:#E9D193;background:#fdf6dd;color:var(--ink)}
.hr-status{display:flex;gap:8px;flex-wrap:wrap;padding:12px max(5vw,16px);background:#eef7f2;border-bottom:1px solid var(--line)}</style>`;
  const hrScript = `<script>
{var K='';try{K=localStorage.getItem('cph_key')||sessionStorage.getItem('cph_key')||'';}catch(e){}
var root=document.getElementById('hrApp');
var escH=function(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});};
var hum=function(s){return String(s==null?'':s).replace(/_/g,' ');};
var fmtC=function(c){if(c==null)return '—';var v=Math.round(c/100);return '$'+String(v).replace(/\\B(?=(\\d{3})+(?!\\d))/g,',');};
var H={me:null,homes:[],home:null,rec:null,msgs:null,admin:null,msg:''};
async function api(m,p,b){var r=await fetch('/api/v1'+p,{method:m,headers:{authorization:'Bearer '+K,'content-type':'application/json'},body:b===undefined?undefined:JSON.stringify(b)});var t=await r.text();var j=null;try{j=JSON.parse(t);}catch(e){j=t;}if(!r.ok){var er=new Error((j&&j.error)||('Error '+r.status));er.status=r.status;throw er;}return j;}
async function tryApi(p){try{return await api('GET',p);}catch(e){return null;}}
function boot(){if(!K){viewSignin('');return;}api('GET','/me').then(function(me){H.me=me;return api('GET','/homes');}).then(function(hs){H.homes=hs||[];H.admin=null;tryApi('/home-record/admin').then(function(ad){H.admin=ad;if(H.homes.length)selectHome(H.homes[0].id);else viewRecord();});}).catch(function(e){viewSignin(e.message);});}
function viewSignin(err){root.innerHTML='<div class="hr-card"><h3>Sign in to your record</h3><p>The Home Record is the home’s own file — sign in and the whole story is here: the lot, the design, the permits, the verified build, the money as totals, the warranty chapter, the documents, and every event since the record was born. New here? Start at the Welcome Hub and your entry carries straight into the record.</p>'+(err?'<p class="hr-bad">'+escH(err)+'</p>':'')+'<form id="hrLogin" class="hr-row"><input id="hrEmail" type="email" placeholder="Email" autocomplete="username" required><input id="hrPass" type="password" placeholder="Password" autocomplete="current-password" required><button class="btn pri" type="submit">Sign in</button></form><p style="margin-top:12px"><a class="btn" href="/app">Welcome Hub — sign in, or start as a new customer</a></p></div>';
document.getElementById('hrLogin').addEventListener('submit',async function(e){e.preventDefault();try{var r=await fetch('/api/v1/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:document.getElementById('hrEmail').value.trim(),password:document.getElementById('hrPass').value})});var j=await r.json();if(!r.ok)throw new Error(j.error||'Sign-in failed');K=j.sessionToken;try{localStorage.setItem('cph_key',K);sessionStorage.setItem('cph_key',K);localStorage.setItem('btk_token',K);sessionStorage.setItem('btk_token',K);}catch(_){}boot();}catch(e2){viewSignin(e2.message);}});}
async function selectHome(id){H.home=H.homes.find(function(h){return h.id===id;})||null;H.rec=await tryApi('/homes/'+id+'/record');H.msgs=await tryApi('/homes/'+id+'/record-messages');viewRecord();}
function homeLabel(h){return 'Home record'+(h.parcel_id?' · parcel '+h.parcel_id:(h.project_id?' · project '+h.project_id:' · '+h.id));}
var CHAP_NAMES={land:'Land',design:'Design',lending:'Lending',permitting:'Permitting',build:'Build',money:'Money — totals only',warranty:'Warranty',documents:'Documents',maintenance:'Maintenance'};
function chapHtml(key,ch){return '<div class="hr-chap"><h4>'+CHAP_NAMES[key]+' <span class="hr-chip'+(ch.state==='on_record'?'':' off')+'">'+(ch.state==='on_record'?'On the record':'Not yet')+'</span></h4><p>'+escH(ch.detail)+'</p></div>';}
function viewRecord(){if(!H.me){viewSignin('');return;}
var h='<p class="cap">Signed in as '+escH(H.me.email)+' · '+escH(H.me.role||'')+' <button type="button" class="btn" id="hrOut">Sign out</button></p>';
if(H.msg)h+='<p class="hr-msg" role="status">'+escH(H.msg)+'</p>';
if(H.admin&&H.admin.homes){var ad=H.admin;h+='<div class="hr-card"><h3>Record admin — every home on your record</h3><div class="hr-strip"><div><small>Homes</small><b>'+ad.totals.homes+'</b></div><div><small>Records complete</small><b>'+ad.totals.complete+'</b></div><div><small>With open claims</small><b>'+ad.totals.withOpenClaims+'</b></div><div><small>Owner not assigned</small><b>'+ad.totals.unassigned+'</b></div></div><table class="hr-table"><tr><th>Home</th><th>Completeness</th><th>Chain</th><th>Documents</th><th>Open claims</th><th>Messages</th><th>Last event</th></tr>'+ad.homes.map(function(r){return '<tr><td>'+escH(r.parcelId||r.homeId)+(r.ownerAssigned?'':'<br><span class="hr-chip off">No owner yet</span>')+'</td><td>'+r.completeness.onRecord+' of '+r.completeness.of+' chapters ('+r.completeness.pct+'%)</td><td>'+(r.chain.valid?'<span class="hr-chip">Verified · '+r.chain.events+' events</span>':'<span class="hr-chip bad">Chain broken</span>')+'</td><td>'+r.documents.pinnedToEvents+' pinned · '+r.documents.workingFiles+' in vault</td><td>'+r.openClaims+'</td><td>'+r.messages.count+(r.messages.lastAt?'<br><small>'+escH(String(r.messages.lastAt).slice(0,10))+'</small>':'')+'</td><td>'+(r.lastEventAt?escH(String(r.lastEventAt).slice(0,10)):'—')+'</td></tr>';}).join('')+'</table><p><small>Completeness counts the chapters with something real behind them — the same chapters the homeowner sees. Staff message a homeowner from that home’s record below.</small></p></div>';}
if(!H.homes.length){h+='<div class="hr-card"><h3>No homes on your record yet</h3><p>When a home is born on the platform — at approval — its record opens here and never closes: every hub writes to it, and it follows the house for life.</p></div>';root.innerHTML=h;wire();return;}
h+='<div class="hr-card"><h3>Home</h3><div class="hr-row"><select id="hrPick">'+H.homes.map(function(x){return '<option value="'+escH(x.id)+'"'+(H.home&&x.id===H.home.id?' selected':'')+'>'+escH(homeLabel(x))+'</option>';}).join('')+'</select></div><div id="hrRec"></div></div>';
root.innerHTML=h;wire();renderRec();}
function renderRec(){var el=document.getElementById('hrRec');if(!el)return;var d=H.rec;var h='';
if(!d){el.innerHTML='<p>The record for this home is not available on your account.</p>';return;}
h+='<div class="hr-strip"><div><small>Record completeness</small><b>'+d.completeness.onRecord+' of '+d.completeness.of+' chapters</b></div><div><small>Events on the chain</small><b>'+d.chain.events+'</b></div><div><small>Chain</small><b>'+(d.chain.valid?'Verified':'Broken')+'</b></div><div><small>Verified build</small><b>'+(d.build.verifiedPct==null?'—':d.build.verifiedPct+'%')+'</b></div></div>';
h+='<div class="hr-chaps">'+Object.keys(d.chapters).map(function(k){return chapHtml(k,d.chapters[k]);}).join('')+'</div>';
h+='<div class="hr-card"><h3>The money — totals only</h3><p><span class="hr-chip">Original total: '+fmtC(d.money.originalTotalCents)+'</span> <span class="hr-chip">Draws issued: '+d.money.drawsIssued+'</span> <span class="hr-chip">Lifetime costs you logged: '+fmtC(d.money.ownerLoggedCostsCents)+'</span></p><p><small>Totals are the homeowner’s view — that is the ruling. The line-by-line budget lives in the lender’s view; it never renders here, for anyone.</small></p></div>';
if(d.warranty.program){h+='<div class="hr-card"><h3>The warranty chapter — inside this record</h3><p><b>'+escH(d.warranty.program.name||'Warranty program')+'</b>'+(d.warranty.program.provider?' · '+escH(d.warranty.program.provider):'')+'</p><p>'+(d.warranty.program.coverages||[]).map(function(cv){return '<span class="hr-chip">'+escH(hum(cv.component))+' · to '+escH(cv.expiresOn||'')+'</span>';}).join(' ')+'</p><p><small>Open claims: '+d.warranty.openClaims+' · Final walk: '+(d.warranty.finalWalk?escH(hum(d.warranty.finalWalk.status)):'not scheduled')+(d.warranty.packagePick?' · Package pick: '+escH(d.warranty.packagePick.packageName||'')+(d.warranty.packagePick.termEndsOn?(' (annual, to '+escH(d.warranty.packagePick.termEndsOn)+')'):' (interest recorded)')+':':'')+'</small></p><p><a class="btn" href="/warranty-service">Open the Warranty Desk</a></p></div>';}
var m=d.maintenance;h+='<div class="hr-card"><h3>Maintenance — the record’s next chapter</h3><p><small>'+m.products+' products on the calendar · '+m.servicesLogged+' services logged'+(m.nextCoverageExpiry?' · next coverage ends '+escH(m.nextCoverageExpiry):'')+'</small></p>'+(m.subscriptions&&m.subscriptions.length?m.subscriptions.map(function(s){return '<p><span class="hr-chip">'+escH(s.level||'Care plan')+'</span> '+(s.vendor?escH(s.vendor):'')+(s.endsOn?' · runs to '+escH(s.endsOn):'')+'</p>';}).join(''):'<p>No care plan on this home yet. When the warranty years run, upkeep continues here — booked care, written back into this record, the payment split at the click. The marketplace opens with real plugged-in companies; this page names none until they are.</p>')+'</div>';
h+='<div class="hr-card"><h3>Talk through the hub</h3><div id="hrMsgs">'+msgsHtml()+'</div><form id="hrSend" class="hr-row"><input id="hrBody" placeholder="Message about this home…" maxlength="2000" style="flex:1;min-width:240px" required><button class="btn pri" type="submit">Send</button></form></div>';
h+='<h4>The record — every event, in order</h4>'+(d.events.length?d.events.slice().reverse().map(function(e){return '<div class="hr-item"><b>'+escH(hum(e.type))+'</b> '+(e.verified?'<span class="hr-chip">Verified</span>':'<span class="hr-chip off">Owner-logged</span>')+'<small> '+escH(String(e.at).slice(0,10))+'</small>'+(e.data&&e.data.summary?'<p>'+escH(e.data.summary)+'</p>':'')+'</div>';}).join(''):'<p>No events yet.</p>');
el.innerHTML=h;wireRec();}
function msgsHtml(){var ms=(H.msgs&&H.msgs.messages)||[];if(!ms.length)return '<p><small>No messages yet — the first one opens the conversation on this home.</small></p>';return ms.map(function(m){return '<div class="hr-item"><b>'+escH(hum(m.fromRole))+'</b>'+(m.mine?' <span class="hr-chip">You</span>':'')+'<small> '+escH(String(m.at).slice(0,16).replace('T',' '))+'</small><p>'+escH(m.body)+'</p></div>';}).join('');}
function wire(){var o=document.getElementById('hrOut');if(o)o.addEventListener('click',function(){try{localStorage.removeItem('cph_key');sessionStorage.removeItem('cph_key');localStorage.removeItem('btk_token');sessionStorage.removeItem('btk_token');}catch(_){}K='';H.me=null;viewSignin('');});var p=document.getElementById('hrPick');if(p)p.addEventListener('change',function(){H.msg='';selectHome(p.value);});}
function wireRec(){var f=document.getElementById('hrSend');if(f)f.addEventListener('submit',async function(e){e.preventDefault();var b=document.getElementById('hrBody').value.trim();if(!b||!H.home)return;try{await api('POST','/homes/'+H.home.id+'/record-messages',{body:b});H.msgs=await tryApi('/homes/'+H.home.id+'/record-messages');H.msg='Message sent — it lives on this home’s hub.';viewRecord();}catch(e2){H.msg=e2.message;viewRecord();}});}
boot();}
</script>`;
  const buildStyle = `<style>.bd-front{border-top:none;padding-top:30px}.bd-front-h{font-size:clamp(32px,4.6vw,52px);line-height:1.06;margin:0 0 12px;letter-spacing:-.02em}.bd-front-photo{position:relative;border-radius:18px;min-height:250px;background-size:cover;background-position:center;border:1.5px solid var(--line);box-shadow:0 18px 44px rgba(24,38,50,.28);margin:6px 0 4px}.bd-front-cap{position:absolute;left:16px;bottom:16px;background:var(--surface);border:1.5px solid var(--line);border-radius:11px;padding:9px 13px;font-size:13.5px;font-weight:600;color:var(--ink);max-width:430px}.bd-lanes{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;margin:14px 0}
.bd-lane{font:inherit;text-align:left;background:var(--surface);border:1.5px solid var(--line);border-radius:12px;padding:13px 15px;cursor:pointer;color:var(--ink)}
.bd-lane b{display:block;font-size:26px;color:var(--teal);line-height:1.1}.bd-lane span{font-weight:700;font-size:14.5px}.bd-lane small{display:block;color:var(--mute);font-weight:500;margin-top:2px}
.bd-lane[aria-pressed="true"]{border-color:var(--teal);background:rgba(233,209,147,.16)}
.bd-alerts{display:flex;gap:8px;flex-wrap:wrap;margin:4px 0 14px}
.bd-alert{font:600 13.5px system-ui;padding:7px 12px;border-radius:999px;border:1.5px solid var(--line);background:var(--surface);color:var(--ink);cursor:pointer}
.bd-alert[aria-pressed="true"]{background:var(--teal);border-color:var(--teal);color:#fff}
.bd-card{background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:18px;margin:0 0 18px}.bd-card h3{margin:0 0 6px;color:var(--teal)}.bd-card h4{margin:14px 0 6px}
.bd-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}.bd-row input,.bd-row select{font:16px system-ui;min-height:44px;padding:8px 10px;border:1.5px solid var(--line);border-radius:9px;background:var(--surface);color:var(--ink)}
.bd-item{display:flex;justify-content:space-between;gap:12px;align-items:flex-start;border:1.5px solid var(--line);border-radius:11px;padding:11px 13px;margin:8px 0;background:var(--surface)}
.bd-item small{display:block;color:var(--mute)}.bd-item .bd-acts{display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end}
.bd-chip{display:inline-block;font:700 12px system-ui;padding:3px 9px;border-radius:999px;background:rgba(233,209,147,.22);border:1px solid var(--line);color:var(--ink);white-space:nowrap}
.bd-chip.late{background:#fbe3e1;border-color:#e5b3ae;color:#8c2b23}
.bd-tabs{display:flex;gap:6px;flex-wrap:wrap;margin:14px 0}.bd-tabs button{font:600 14.5px system-ui;min-height:40px;padding:7px 13px;border-radius:9px;border:1.5px solid var(--line);background:var(--surface);color:var(--ink);cursor:pointer}
.bd-tabs button[aria-pressed="true"]{background:var(--teal);border-color:var(--teal);color:#fff}
.bd-table{width:100%;border-collapse:collapse;font-size:14.5px}.bd-table th{text-align:left;color:var(--mute);font-size:12.5px;text-transform:uppercase;letter-spacing:.05em;padding:6px 8px;border-bottom:1.5px solid var(--line)}
.bd-table td{padding:7px 8px;border-bottom:1px dashed var(--line);vertical-align:top}.bd-table td.n,.bd-table th.n{text-align:right;white-space:nowrap}
.bd-money{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin:10px 0}
.bd-money div{background:rgba(233,209,147,.13);border:1px solid var(--line);border-radius:11px;padding:11px 13px}.bd-money small{display:block;color:var(--mute);font-weight:600}.bd-money b{font-size:19px;color:var(--teal)}
.bd-line{display:flex;justify-content:space-between;gap:12px;padding:7px 0;border-bottom:1px dashed var(--line);font-size:15px}.bd-line b{white-space:nowrap}
.bd-msg{font-weight:600;margin:10px 0}.bd-bad{color:#b3261e;font-weight:700}.bd-ok{color:var(--sea);font-weight:700}.bd-pend{color:#a15c00;font-weight:600}
.bd-job{display:flex;justify-content:space-between;gap:12px;align-items:center;border:1.5px solid var(--line);border-radius:11px;padding:12px 14px;margin:8px 0;background:var(--surface);width:100%;font:inherit;text-align:left;cursor:pointer;color:var(--ink)}
.bd-job small{display:block;color:var(--mute)}.bd-job .bd-counts{display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end}
.bd-seg{font:600 14.5px system-ui;min-height:40px;padding:7px 12px;border-radius:9px;border:1.5px solid var(--line);background:var(--surface);color:var(--ink);cursor:pointer}
.bd-ev{padding:8px 0;border-bottom:1px dashed var(--line);font-size:14.5px}.bd-ev small{color:var(--mute)}
.bd-subbar{display:flex;gap:6px;flex-wrap:wrap;margin:12px 0 0}.bd-sub{font:600 14px system-ui;padding:7px 13px;border-radius:9px;border:1.5px solid var(--line);background:var(--surface);color:var(--ink);text-decoration:none}.bd-sub.on{background:var(--teal);border-color:var(--teal);color:#fff}
.bd-home{display:grid;grid-template-columns:250px minmax(0,1fr) 330px;gap:14px;margin:14px 0;align-items:start}
@media (max-width:1080px){.bd-home{grid-template-columns:1fr}}
.bd-panel{background:var(--surface);border:1px solid var(--line);border-radius:12px;padding:13px 15px;margin:0 0 14px}
.bd-panel>h4{margin:-13px -15px 10px;padding:8px 15px;background:var(--teal);color:#fff;border-radius:11px 11px 0 0;font-size:13.5px;text-transform:uppercase;letter-spacing:.05em}
.bd-ql{display:block;padding:3px 0;color:var(--teal);font-weight:600;text-decoration:none;font-size:15px}
.bd-vlink{font:700 12.5px system-ui;padding:3px 10px;border-radius:999px;border:1.5px solid var(--line);background:var(--surface);color:var(--teal);cursor:pointer;margin-left:8px}
.bd-hn{white-space:nowrap}.bd-hn b{font-size:16px}
.bd-line .bd-bad{color:#b3261e}
.bd-fore{grid-column:1/-1}
.bd-news{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:12px;margin-top:12px}
.bd-news div{border:1px solid var(--line);border-radius:11px;padding:12px 14px;background:rgba(233,209,147,.13)}
.bd-news h4{margin:0 0 4px;color:var(--teal)}.bd-news p{margin:0;font-size:14.5px}
.bd-hero{display:grid;grid-template-columns:1.02fr .98fr;gap:30px;align-items:center}
@media (max-width:900px){.bd-hero{grid-template-columns:1fr}}
.bd-hero h1{font-size:clamp(36px,5.4vw,58px);line-height:1.05;margin:0 0 14px;letter-spacing:-.02em}
.bd-checks{list-style:none;margin:16px 0;padding:0}.bd-checks li{padding:3px 0;font-weight:600}.bd-checks li::before{content:"✓";color:var(--gold);font-weight:800;margin-right:9px}
.bd-visual{position:relative;border-radius:18px;min-height:340px;background-size:cover;background-position:center;border:1.5px solid var(--line);box-shadow:0 18px 44px rgba(24,38,50,.28)}
.bd-float{position:absolute;background:var(--surface);border:1.5px solid var(--line);border-radius:13px;padding:11px 13px;box-shadow:0 10px 26px rgba(23,32,42,.20);max-width:255px;font-size:13.5px;color:var(--ink)}
.bd-float b{display:block;font-size:14px;margin-bottom:2px}.bd-float small{color:var(--mute)}
.bd-float.f1{top:16px;left:16px}.bd-float.f2{bottom:16px;right:16px}
.bd-lane-no{display:inline-block;font:700 12px system-ui;padding:3px 10px;border-radius:999px;background:rgba(233,209,147,.22);border:1px solid var(--line);color:var(--teal);margin-bottom:10px}
.bd-rail{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}
.bd-stop{border:1px solid var(--line);border-radius:14px;padding:8px 13px;font-size:13.5px;font-weight:600;color:var(--ink);text-decoration:none;background:var(--surface)}
.bd-stop small{display:block;font-weight:400;color:var(--mute);font-size:11.5px}
.bd-stop.on{border-color:var(--gold);background:rgba(233,209,147,.14)}</style>`;
  const buildScript = `<script>
{var K='';try{K=localStorage.getItem('cph_key')||sessionStorage.getItem('cph_key')||'';}catch(e){}
var root=document.getElementById('bdApp');
var escB=function(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});};
var money=function(c){return c===null||c===undefined||isNaN(c)?null:'$'+Math.round(c/100).toLocaleString('en-US');};
var moneyH=function(c){var m=money(c);return m===null?'<span class="bd-pend">—</span>':escB(m);};
var todayStr=function(){var d=new Date();return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');};
var B={me:null,projects:[],items:[],lane:'all',alert:null,q:'',job:null,tab:'detail',jobData:{},msg:'',hv:null,agg:null,stall:null,draws:null};
async function api(m,p,b){var r=await fetch('/api/v1'+p,{method:m,headers:{authorization:'Bearer '+K,'content-type':'application/json'},body:b===undefined?undefined:JSON.stringify(b)});var t=await r.text();var j=null;try{j=JSON.parse(t);}catch(e){j=t;}if(!r.ok){var er=new Error((j&&j.error)||('Error '+r.status));er.status=r.status;er.data=j;throw er;}return j;}
async function tryApi(p){try{return await api('GET',p);}catch(e){return null;}}
function laneOf(it){return it.lane;}
function isLate(it){var d=it.due;return !!(d&&d<todayStr()&&it.lane==='todo');}
function itemsFor(jobId){return B.items.filter(function(it){return !jobId||it.projectId===jobId;});}
function counts(list){var c={received:0,todo:0,pending:0,complete:0,late:0,cancelled:0};list.forEach(function(it){c[it.lane]=(c[it.lane]||0)+1;if(isLate(it))c.late++;if(it.cancelled)c.cancelled++;});return c;}
function chip(it){var s='<span class="bd-chip">'+escB(it.statusLabel)+'</span>';if(isLate(it))s+=' <span class="bd-chip late">Late</span>';return s;}
function itemHtml(it,acts){var p=B.projects.find(function(x){return x.id===it.projectId;});return '<div class="bd-item"><span><b>'+escB(it.title)+'</b> '+chip(it)+'<small>'+escB(it.kind)+(p?' · '+escB(p.buyer||p.id):'')+(it.meta?' · '+escB(it.meta):'')+(it.due?' · due '+escB(it.due):'')+'</small></span>'+(acts?'<span class="bd-acts">'+acts+'</span>':'')+'</div>';}
function boot(){if(!K){viewSignin('');return;}api('GET','/me').then(function(me){B.me=me;return api('GET','/projects');}).then(function(ps){B.projects=ps;return loadBoard();}).then(function(){viewBoard();}).catch(function(e){if(e.status===403){viewSub();}else{viewSignin(e.message);}});}
function viewSignin(err){root.innerHTML='<div class="bd-card"><h3>Sign in to Build</h3><p>Build runs on your own record — sign in and every job, order, schedule and dollar is right here. New here? Start at the Welcome Hub and your entry carries straight into Build.</p>'+(err?'<p class="bd-bad">'+escB(err)+'</p>':'')+'<form id="bdLogin" class="bd-row"><input id="bdEmail" type="email" placeholder="Email" autocomplete="username" required><input id="bdPass" type="password" placeholder="Password" autocomplete="current-password" required><button class="btn pri" type="submit">Sign in</button></form><p style="margin-top:12px"><a class="btn" href="/app">Welcome Hub — sign in with an account key, or start as a new customer</a></p></div><div class="bd-card"><h3>What’s new in Build</h3><div class="bd-news"><div><h4>The board: every job, four lanes</h4><p>Received, To Do, Pending Approval, Complete — every order, schedule and dollar on the job’s one record, visible the moment you sign in.</p></div><div><h4>Verified % runs the pay loop</h4><p>Proof locked to the lot and the permit is the only thing that moves money — and the final 5% waits for the Certificate of Occupancy, for everyone.</p></div></div></div>';
document.getElementById('bdLogin').addEventListener('submit',async function(e){e.preventDefault();try{var r=await fetch('/api/v1/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:document.getElementById('bdEmail').value.trim(),password:document.getElementById('bdPass').value})});var j=await r.json();if(!r.ok)throw new Error(j.error||'Sign-in failed');K=j.sessionToken;try{localStorage.setItem('cph_key',K);sessionStorage.setItem('cph_key',K);localStorage.setItem('btk_token',K);sessionStorage.setItem('btk_token',K);}catch(_){}boot();}catch(e2){viewSignin(e2.message);}});}
async function loadBoard(){var items=[];var per=B.projects.slice(0,60);
await Promise.all(per.map(async function(p){var wos=await tryApi('/projects/'+p.id+'/work-orders');var pos=await tryApi('/projects/'+p.id+'/purchase-orders');var bills=await tryApi('/projects/'+p.id+'/bills');
(wos||[]).forEach(function(w){var lane=w.status==='issued'?'received':(w.status==='accepted'||w.status==='scheduled')?'todo':w.status==='completed'?'complete':null;if(w.status==='cancelled'){items.push({kind:'Work order',projectId:p.id,title:w.title,statusLabel:'Cancelled',lane:'complete',cancelled:true,meta:(w.kind==='punch'?'Punch item':'Build task'),due:w.dueDate||w.scheduledFor||null});return;}if(!lane)return;items.push({kind:'Work order',projectId:p.id,title:w.title,statusLabel:w.status[0].toUpperCase()+w.status.slice(1),lane:lane,meta:(w.kind==='punch'?'Punch item':'Build task'),due:w.scheduledFor||w.dueDate||null,id:w.id,wo:true});});
(pos||[]).forEach(function(po){var lane=(po.status==='draft'||po.status==='sent')?'received':(po.status==='acknowledged'||po.status==='partially_received')?'todo':po.status==='received'?'complete':null;var title=(po.name||po.code||'Purchase order')+(po.vendor?' — '+po.vendor:'');if(po.status==='cancelled'){items.push({kind:'Purchase order',projectId:p.id,title:title,statusLabel:'Cancelled',lane:'complete',cancelled:true,meta:po.code||'',due:null});return;}if(!lane)return;items.push({kind:'Purchase order',projectId:p.id,title:title,statusLabel:po.status.replace(/_/g,' '),lane:lane,meta:(po.code?po.code+' · ':'')+(po.totalCents!=null?money(po.totalCents):'no cost yet'),due:po.neededBy||null,id:po.id,po:true,poStatus:po.status,vendor:po.vendor,qty:po.qty,receivedQty:po.receivedQty||0});});
(bills||[]).forEach(function(b){if(b.status==='open')items.push({kind:'Bill',projectId:p.id,title:(b.vendor||'Bill')+(b.invoiceNo?' · '+b.invoiceNo:''),statusLabel:'Awaiting approval',lane:'pending',meta:money(b.amountCents)||'',due:b.dueDate||null,id:b.id,bill:true});
if(b.status==='approved')items.push({kind:'Bill',projectId:p.id,title:(b.vendor||'Bill')+(b.invoiceNo?' · '+b.invoiceNo:''),statusLabel:'Approved — awaiting payment',lane:'todo',meta:money(b.amountCents)||'',due:b.dueDate||null});
if(b.status==='paid')items.push({kind:'Bill',projectId:p.id,title:(b.vendor||'Bill')+(b.invoiceNo?' · '+b.invoiceNo:''),statusLabel:'Payment issued',lane:'complete',meta:((b.payment?('Paid '+b.payment.method+' '+b.payment.reference):'Paid'))+' · '+(money(b.amountCents)||''),due:null});});}));
B.projects.forEach(function(p){if(p.parentId&&p.status==='draft'){var parent=B.projects.find(function(x){return x.id===p.parentId;});if(parent&&parent.status==='approved')items.push({kind:'Change order',projectId:parent.id,title:'Change order on '+(parent.buyer||parent.id),statusLabel:'Awaiting buyer approval',lane:'pending',meta:'A change waits here until the buyer answers — it never edits the frozen register',due:null});}});
B.items=items;await loadHome();}
async function loadHome(){var agg={dueToday:[],fut10:[],fut30:[],resched:[],inspPend:[],inspWeek:0,proofReview:[],punchOpen:0,punchDraft:0,failedInsp:0,table:{New:{Critical:0,Structural:0,Standard:0},Update:{Critical:0,Structural:0,Standard:0},Cancelled:{Critical:0,Structural:0,Standard:0},NotAcc:{Critical:0,Structural:0,Standard:0}}};
var T=todayStr();function addDays(s,n){var d=new Date(s+'T12:00:00');d.setDate(d.getDate()+n);return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');}
var T10=addDays(T,10),T30=addDays(T,30),W7=addDays(T,-7);
function cls(n){n=String(n||'').toLowerCase();if(/structural|framing|footing|foundation|slab|lintel|tie|truss|shear|anchor|steel/.test(n))return 'Structural';if(/fire|life|smoke|egress|electric|gas|final|occupancy|certificate/.test(n))return 'Critical';return 'Standard';}
B.items.forEach(function(it){if(it.cancelled||it.lane==='complete'||!it.due)return;var e={title:it.title,meta:it.kind,projectId:it.projectId,due:it.due};if(it.due>T&&it.due<=T10)agg.fut10.push(e);if(it.due>T&&it.due<=T30)agg.fut30.push(e);});
var per=B.projects.slice(0,60);
await Promise.all(per.map(async function(p){var s=await tryApi('/projects/'+p.id+'/schedule');var ins=await tryApi('/projects/'+p.id+'/inspections');var punch=await tryApi('/projects/'+p.id+'/punch-items');var proofs=await tryApi('/projects/'+p.id+'/proofs');
if(s&&s.tasks)s.tasks.forEach(function(t){if(t.actualFinish)return;var due=t.finish||t.start||null;var e={title:t.name,meta:'Schedule task',projectId:p.id,due:due};if(due===T)agg.dueToday.push(e);if(due&&due<T)agg.resched.push(e);if(due&&due>T&&due<=T10)agg.fut10.push(e);if(due&&due>T&&due<=T30)agg.fut30.push(e);});
if(ins)ins.forEach(function(r){var cl=cls(r.name||r.code);if(r.status==='pending'){agg.inspPend.push({title:r.name||r.code,meta:'Inspection',projectId:p.id,due:null});agg.table.New[cl]++;}else if(r.status==='passed')agg.table.Update[cl]++;else if(r.status==='not_required')agg.table.Cancelled[cl]++;else if(r.status==='failed'){agg.table.NotAcc[cl]++;agg.failedInsp++;}
if(r.updatedAt&&String(r.updatedAt).slice(0,10)>=W7)agg.inspWeek++;});
if(punch)punch.forEach(function(pn){if(pn.status==='open')agg.punchOpen++;else if(pn.status==='draft')agg.punchDraft++;});
if(proofs)proofs.forEach(function(pf){if(pf.status!=='locked')agg.proofReview.push({title:pf.fileName||'Proof',meta:String(pf.status).replace(/_/g,' '),projectId:p.id,due:null});});}));
B.agg=agg;
var f=await tryApi('/admin/brain/findings?status=open');if(f&&f.length!==undefined){var st={s:0,e:0,c:0};f.forEach(function(x){if(x.kind==='job_stalled')st.s++;else if(x.kind==='job_escalated')st.e++;else if(x.kind==='job_critical')st.c++;});B.stall=st;}else B.stall=null;
var loans=await tryApi('/lend/loans');if(loans&&loans.length!==undefined){var dn=0,blocked=false;for(var i=0;i<Math.min(loans.length,25);i++){var dr=await tryApi('/lend/loans/'+loans[i].id+'/draws');if(dr)dr.forEach(function(d){if(d.state==='SUBMITTED')dn++;});else blocked=true;}B.draws=blocked?null:dn;}else B.draws=null;}
function actLine(label,key,count,view){return '<div class="bd-line"><span>'+label+'</span><span class="bd-hn"><b>'+count+'</b>'+(view?' <button type="button" class="bd-vlink" data-hv="'+key+'">View</button>':'')+'</span></div>';}
function homeListHtml(){if(!B.hv||!B.agg)return '';var L={dueToday:['Schedule items due today',B.agg.dueToday],fut10:['Future work — next 10 days',B.agg.fut10],fut30:['Future work — next 30 days',B.agg.fut30],resched:['Pending reschedules',B.agg.resched],inspPend:['Inspections pending',B.agg.inspPend],proof:['Proof awaiting review',B.agg.proofReview]}[B.hv];if(!L)return '';var rows=L[1];return '<div class="bd-card"><h3>'+L[0]+'</h3>'+(rows.length?rows.map(function(e){var p=B.projects.find(function(x){return x.id===e.projectId;});return '<div class="bd-item"><span><b>'+escB(e.title)+'</b><small>'+escB(e.meta)+(p?' · '+escB(p.buyer||p.id):'')+(e.due?' · due '+escB(e.due):'')+'</small></span></div>';}).join(''):'<p>Nothing here — this list is empty on the real record.</p>')+'</div>';}
function homeHtml(){var a=B.agg;if(!a)return '';var c=counts(itemsFor(null));var co=B.items.filter(function(it){return it.kind==='Change order';}).length;var pos=B.items.filter(function(it){return it.kind==='Purchase order'&&!it.cancelled&&it.lane!=='complete';}).length;
var billsOpen=B.items.filter(function(it){return it.kind==='Bill'&&it.statusLabel==='Awaiting approval';}).length;var billsAppr=B.items.filter(function(it){return it.kind==='Bill'&&it.statusLabel==='Approved — awaiting payment';}).length;var billsPaid=B.items.filter(function(it){return it.kind==='Bill'&&it.statusLabel==='Payment issued';}).length;
var dash='—';var h='<div class="bd-subbar"><span class="bd-sub on">Home</span><a class="bd-sub" href="#board">Board</a><a class="bd-sub" href="#board">Schedule</a><a class="bd-sub" href="#board">Inspections</a><a class="bd-sub" href="#board">Reports</a><a class="bd-sub" href="#board">Manager</a><a class="bd-sub" href="#board">Dashboard</a></div>';
h+='<div class="bd-home"><div>';
h+='<div class="bd-panel"><h4>Quick Links</h4><a class="bd-ql" href="#bdJobs">My Jobs</a><a class="bd-ql" href="#board">Job Search</a><a class="bd-ql" href="#board">To Do Calendar</a><a class="bd-ql" href="/app">Trade Finder</a><a class="bd-ql" href="/app">My Profile</a></div>';
h+='<div class="bd-panel"><h4>Job Search</h4><form id="bdHomeSearch" class="bd-row"><input id="bdHomeQ" type="search" placeholder="Job address…" style="flex:1 1 140px"><button class="btn pri" type="submit">Search</button></form><p><small>Opens the job on its one record.</small></p></div>';
h+='<div class="bd-panel"><h4>Document Management</h4><a class="bd-ql" href="#bdJobs">View Job Documents</a><a class="bd-ql" href="#bdJobs">New Documents List</a><a class="bd-ql" href="#bdJobs">My Documents</a></div>';
h+='<div class="bd-panel"><h4>Training &amp; Help</h4><a class="bd-ql" href="#how">Training Videos</a><a class="bd-ql" href="#how">Documentation</a><a class="bd-ql" href="/app">Talk to Your AI Agent</a></div>';
h+='</div><div>';
h+='<div class="bd-panel"><h4>Current Activity</h4>'+actLine('Schedule Items Due Today','dueToday',a.dueToday.length,true)+actLine('Newly Assigned','',c.received,false).replace('<b>'+c.received+'</b>','<b>'+c.received+'</b> <button type="button" class="bd-vlink" data-lane="received">View</button>')+actLine('To Do','',c.todo,false).replace('<b>'+c.todo+'</b>','<b>'+c.todo+'</b> <button type="button" class="bd-vlink" data-lane="todo">View</button>')+actLine('Pending Verification','inspPend',a.inspPend.length,true)+actLine('Completed','',c.complete,false).replace('<b>'+c.complete+'</b>','<b>'+c.complete+'</b> <button type="button" class="bd-vlink" data-lane="complete">View</button>')+actLine('Draws Pending','',B.draws===null?dash:B.draws,false)+actLine('Future Work Next 10 Days','fut10',a.fut10.length,true)+actLine('Future Work Next 30 Days','fut30',a.fut30.length,true)+actLine('Pending Reschedules','resched',a.resched.length,true)+actLine('Pending Change Orders','',co,false).replace('<b>'+co+'</b>','<b>'+co+'</b> <button type="button" class="bd-vlink" data-lane="pending">View</button>')+actLine('Open Purchase Orders','',pos,false)+actLine('Inspections This Week','',a.inspWeek,false)+'</div>';
h+='<div class="bd-panel"><h4>Inspections — Repair Alerts</h4><table class="bd-table"><tr><th></th><th class="n">Critical</th><th class="n">Structural</th><th class="n">Standard</th></tr>'+[['New','New'],['Update','Update'],['Cancelled','Cancelled'],['Not Acceptable','NotAcc']].map(function(r){var t=a.table[r[1]];return '<tr><td>'+r[0]+'</td><td class="n'+(t.Critical?' bd-bad':'')+'">'+t.Critical+'</td><td class="n">'+t.Structural+'</td><td class="n">'+t.Standard+'</td></tr>';}).join('')+'</table><p><small>Every inspection on every job, counted once — grouped by what the inspection is (life-safety and final gates read as Critical, structure as Structural, the rest Standard) and where it stands: New (no result yet), Update (a result recorded), Cancelled (the city does not require it), Not Acceptable (failed).</small></p></div>';
h+='</div><div>';
h+='<div class="bd-panel"><h4>Alerts — Stall Watch</h4>'+actLine('Stalled 15 Days','',B.stall?B.stall.s:dash,false)+actLine('Escalated 30 Days','',B.stall?B.stall.e:dash,false)+actLine('Critical 45 Days','',B.stall?B.stall.c:dash,false)+(B.stall?'':'<p><small>The stall watch runs on the Brain — its findings are visible to platform admins.</small></p>')+'</div>';
h+='<div class="bd-panel"><h4>Alerts — Needs an Answer</h4>'+actLine('Change Orders Waiting','',co,false)+actLine('Unread Hub Messages','',dash,false)+actLine('Proof Awaiting Review','proof',a.proofReview.length,true)+actLine('Punch Items Open','',a.punchOpen,false)+actLine('Defect Notes Unread','',a.punchDraft,false)+'</div>';
h+='<div class="bd-panel"><h4>Alerts — Money</h4>'+actLine('Payments Awaiting Approval','',billsOpen,false)+actLine('Payments Approved — Awaiting Payment','',billsAppr,false)+actLine('Payments Issued','',billsPaid,false)+actLine('Inspections Failed','',a.failedInsp,false)+'</div>';
h+='<div class="bd-panel"><h4>The Suite — On This Page</h4><a class="bd-ql" href="#board">Schedule + Templates</a><a class="bd-ql" href="#board">Verified Progress + Pay Loop</a><a class="bd-ql" href="#board">Draws + Lender Proof</a><a class="bd-ql" href="#board">Documents + Versions</a><a class="bd-ql" href="#board">Daily Logs + Job Walks</a><a class="bd-ql" href="#board">Sub Assignments + Field</a></div>';
h+='</div>';
h+='<div class="bd-panel bd-fore"><h4>7 Day Forecast — Tampa, FL</h4><p>Forecast not connected yet — no live weather feed is wired to Build, so this panel shows no invented weather. The daily log records the day’s weather on site; the strip lights up when a real feed is connected.</p></div>';
h+='</div>'+homeListHtml();return h;}
function filteredItems(){var list=itemsFor(B.job?B.job.id:null);if(B.alert==='late')list=list.filter(isLate);else if(B.alert==='cancelled')list=list.filter(function(it){return it.cancelled;});else if(B.lane!=='all')list=list.filter(function(it){return it.lane===B.lane&&!it.cancelled;});if(B.q){var q=B.q.toLowerCase();list=list.filter(function(it){return (it.title+' '+it.kind+' '+(it.meta||'')).toLowerCase().indexOf(q)>=0;});}return list;}
function viewBoard(){var c=counts(itemsFor(B.job?B.job.id:null));var list=filteredItems();
var h='<p class="cap">Signed in as '+escB(B.me.email)+' · '+escB(B.me.role||'')+' <button type="button" class="bd-seg" id="bdOut">Sign out</button></p>';
if(B.msg)h+='<p class="bd-msg" role="status">'+escB(B.msg)+'</p>';
if(B.job){h+=jobHeadHtml();h+=jobTabsHtml();h+='<div id="bdJobBody"></div>';}
else{h+=homeHtml();h+='<div class="bd-lanes">'+[['received','Received','New orders, not yet accepted'],['todo','To Do','Accepted and scheduled work'],['pending','Pending Approval','Waiting on a decision'],['complete','Complete','Finished and paid']].map(function(L){return '<button type="button" class="bd-lane" data-lane="'+L[0]+'" aria-pressed="'+(B.lane===L[0]&&!B.alert)+'"><b>'+c[L[0]]+'</b><span>'+L[1]+'</span><small>'+L[2]+'</small></button>';}).join('')+'</div>';
h+='<div class="bd-alerts"><button type="button" class="bd-alert" data-alert="late" aria-pressed="'+(B.alert==='late')+'">Late · '+c.late+'</button><button type="button" class="bd-alert" data-alert="cancelled" aria-pressed="'+(B.alert==='cancelled')+'">Cancelled · '+c.cancelled+'</button><button type="button" class="bd-alert" data-lane="all" aria-pressed="'+(B.lane==='all'&&!B.alert)+'">Everything · '+itemsFor(null).length+'</button></div>';
h+='<div class="bd-card" id="bdJobs"><h3>Jobs</h3><div class="bd-row"><input id="bdQ" type="search" placeholder="Search orders, jobs, trades…" value="'+escB(B.q)+'" style="flex:1 1 240px"></div>'+B.projects.map(function(p){var pc=counts(itemsFor(p.id));return '<button type="button" class="bd-job" data-job="'+escB(p.id)+'"><span><b>'+escB(p.buyer||'Project')+'</b><small>'+escB(p.status)+(p.parcelId?' · parcel '+escB(p.parcelId):'')+(p.approvedTotalCents!=null?' · contract '+escB(money(p.approvedTotalCents)):'')+'</small></span><span class="bd-counts"><span class="bd-chip">'+pc.received+' received</span><span class="bd-chip">'+pc.todo+' to do</span><span class="bd-chip">'+pc.pending+' pending</span><span class="bd-chip">'+pc.complete+' complete</span></span></button>';}).join('')+'</div>';
h+='<div class="bd-card"><h3>'+(B.alert==='late'?'Late work':B.alert==='cancelled'?'Cancelled':B.lane==='all'?'All orders':B.lane==='received'?'Received':B.lane==='todo'?'To Do':B.lane==='pending'?'Pending Approval':'Complete')+'</h3>'+(list.length?list.map(function(it){return itemHtml(it,'');}).join(''):'<p>No orders in this list yet — when work is issued on a job, it lands here.</p>')+'</div>';}
root.innerHTML=h;wireBoard();if(B.job)renderJobTab();}
function jobHeadHtml(){var p=B.job;var c=counts(itemsFor(p.id));return '<div class="bd-card"><div class="bd-row" style="justify-content:space-between"><h3 style="margin:0">'+escB(p.buyer||'Project')+'</h3><button type="button" class="bd-seg" id="bdBack">← All jobs</button></div><p style="margin:6px 0 0">'+escB(p.status)+(p.parcelId?' · parcel '+escB(p.parcelId):'')+(p.planId?' · plan '+escB(p.planId):'')+(p.approvedTotalCents!=null?' · contract '+escB(money(p.approvedTotalCents)):'')+'</p><div class="bd-alerts" style="margin-top:10px"><span class="bd-chip">'+c.received+' received</span><span class="bd-chip">'+c.todo+' to do</span><span class="bd-chip">'+c.pending+' pending approval</span><span class="bd-chip">'+c.complete+' complete</span>'+(c.late?'<span class="bd-chip late">'+c.late+' late</span>':'')+'</div><div id="bdMoney"></div></div>';}
function jobTabsHtml(){var tabs=[['detail','Detail'],['schedule','Schedule'],['orders','Orders'],['inspections','Inspections & Repairs'],['documents','Documents'],['money','Money'],['history','History']];return '<div class="bd-tabs">'+tabs.map(function(t){return '<button type="button" data-tab="'+t[0]+'" aria-pressed="'+(B.tab===t[0])+'">'+t[1]+'</button>';}).join('')+'</div>';}
function wireBoard(){var out=document.getElementById('bdOut');if(out)out.addEventListener('click',async function(){try{await api('POST','/auth/logout',{});}catch(e){}K='';try{localStorage.removeItem('cph_key');sessionStorage.removeItem('cph_key');localStorage.removeItem('btk_token');sessionStorage.removeItem('btk_token');}catch(e){}B.job=null;viewSignin('');});
document.querySelectorAll('[data-lane]').forEach(function(b){b.addEventListener('click',function(){B.lane=b.getAttribute('data-lane');B.alert=null;viewBoard();});});
document.querySelectorAll('[data-alert]').forEach(function(b){b.addEventListener('click',function(){B.alert=B.alert===b.getAttribute('data-alert')?null:b.getAttribute('data-alert');viewBoard();});});
document.querySelectorAll('[data-hv]').forEach(function(b){b.addEventListener('click',function(){B.hv=B.hv===b.getAttribute('data-hv')?null:b.getAttribute('data-hv');viewBoard();});});
var hs=document.getElementById('bdHomeSearch');if(hs)hs.addEventListener('submit',function(e){e.preventDefault();var q=document.getElementById('bdHomeQ');B.q=q?q.value:'';B.lane='all';B.alert=null;viewBoard();var el=document.getElementById('bdJobs');if(el)el.scrollIntoView();});
var q=document.getElementById('bdQ');if(q)q.addEventListener('input',function(){B.q=q.value;var pos=q.selectionStart;viewBoard();var q2=document.getElementById('bdQ');if(q2){q2.focus();try{q2.setSelectionRange(pos,pos);}catch(e){}}});
document.querySelectorAll('[data-job]').forEach(function(b){b.addEventListener('click',async function(){B.job=B.projects.find(function(x){return x.id===b.getAttribute('data-job');});B.tab='detail';B.jobData={};viewBoard();});});
var back=document.getElementById('bdBack');if(back)back.addEventListener('click',function(){B.job=null;viewBoard();});
document.querySelectorAll('[data-tab]').forEach(function(b){b.addEventListener('click',function(){B.tab=b.getAttribute('data-tab');viewBoard();});});}
async function renderJobTab(){var el=document.getElementById('bdJobBody');if(!el||!B.job)return;var id=B.job.id;el.innerHTML='<div class="bd-card"><p>Loading…</p></div>';
try{
if(B.tab==='detail'){var full=await tryApi('/projects/'+id);var pr=(full&&full.project)||B.job;var reg=(full&&full.register)||null;var h='<div class="bd-card"><h3>Detail</h3>';
h+='<div class="bd-line"><span>Status</span><b>'+escB(pr.status||B.job.status)+'</b></div>';
if(pr.intake&&pr.intake.contact)h+='<div class="bd-line"><span>Buyer</span><b>'+escB(pr.intake.contact.name||'')+'</b></div>';
if(pr.intake&&pr.intake.area)h+='<div class="bd-line"><span>Area</span><b>'+escB(pr.intake.area)+'</b></div>';
if(pr.parcelId)h+='<div class="bd-line"><span>Parcel (the one lot record)</span><b>'+escB(pr.parcelId)+'</b></div>';
if(pr.planId)h+='<div class="bd-line"><span>Plan</span><b>'+escB(pr.planId)+'</b></div>';
if(pr.structuralSystem)h+='<div class="bd-line"><span>Structural system</span><b>'+escB(String(pr.structuralSystem).replace(/_/g,' '))+'</b></div>';
if(pr.permitNumber)h+='<div class="bd-line"><span>Permit #</span><b>'+escB(pr.permitNumber)+'</b></div>';
if(reg){h+='<h4>The price register</h4>'+reg.lines.map(function(l){return '<div class="bd-line"><span>'+escB(l.label)+(l.note?' <span class="bd-pend">'+escB(l.note)+'</span>':'')+'</span><b>'+(l.priceCents===null||l.priceCents===undefined?'<span class="bd-pend">price pending</span>':moneyH(l.priceCents))+'</b></div>';}).join('')+'<div class="bd-line"><span><b>Final total</b></span><b>'+(reg.finalTotalCents===null||reg.finalTotalCents===undefined?'<span class="bd-pend">stays blank until every line is priced</span>':moneyH(reg.finalTotalCents))+'</b></div>';}
h+='<p>The register is the frozen anchor: after approval it never edits — every change runs as a change order in Pending Approval.</p></div>';el.innerHTML=h;}
else if(B.tab==='schedule'){var s=await tryApi('/projects/'+id+'/schedule');var h='<div class="bd-card"><h3>Schedule — the whole job</h3>';
if(!s||!s.tasks||!s.tasks.length){h+='<p>No schedule has been built for this job yet. Schedules are built from the builder’s own templates — a missing duration is never guessed.</p>';}
else{h+='<p>Starts '+escB(s.startDate||'')+(s.finish?' · planned finish <b>'+escB(s.finish)+'</b>':'')+(s.baselineFinish?' · baseline '+escB(s.baselineFinish):'')+(s.varianceWorkdays?' · <span class="bd-pend"><b>'+escB(s.varianceWorkdays)+' workdays of slip</b> against the baseline</span>':' · on the baseline')+'</p>';
if(s.pending&&s.pending.length)h+='<p class="bd-pend">'+s.pending.length+' task(s) are waiting on a duration from the builder — the plan never invents one.</p>';
h+='<table class="bd-table"><tr><th>Task</th><th>Start</th><th>Finish</th><th class="n">Done</th><th></th></tr>'+s.tasks.map(function(t){return '<tr><td>'+escB(t.name)+(t.critical?' <span class="bd-chip">critical path</span>':'')+'</td><td>'+escB(t.actualStart||t.start||'—')+'</td><td>'+escB(t.actualFinish||t.finish||'—')+'</td><td class="n">'+(t.percent!=null?escB(t.percent)+'%':'—')+'</td><td>'+(t.actualFinish?'<span class="bd-ok">Finished</span>':t.actualStart?'In progress':'')+'</td></tr>';}).join('')+'</table>';}
h+='</div>';el.innerHTML=h;}
else if(B.tab==='orders'){var list=itemsFor(id);var h='<div class="bd-card"><h3>Orders on this job</h3>'+(list.length?list.map(function(it){var acts='';if(it.po&&it.poStatus==='draft'&&it.vendor)acts='<button type="button" class="bd-seg" data-act="posend" data-id="'+escB(it.id)+'">Send</button>';if(it.po&&it.poStatus==='sent')acts='<button type="button" class="bd-seg" data-act="poack" data-id="'+escB(it.id)+'">Acknowledge</button> <button type="button" class="bd-seg" data-act="porecv" data-id="'+escB(it.id)+'">Receive</button>';if(it.po&&(it.poStatus==='acknowledged'||it.poStatus==='partially_received'))acts='<button type="button" class="bd-seg" data-act="porecv" data-id="'+escB(it.id)+'">Receive</button>';if(it.po&&it.poStatus!=='received'&&!it.cancelled)acts+=' <button type="button" class="bd-seg" data-act="pocancel" data-id="'+escB(it.id)+'">Cancel</button>';if(it.wo&&!it.cancelled&&it.lane!=='complete')acts='<button type="button" class="bd-seg" data-act="wocancel" data-id="'+escB(it.id)+'">Cancel</button>';if(it.bill)acts='<button type="button" class="bd-seg" data-act="billapprove" data-id="'+escB(it.id)+'">Approve bill</button>';return itemHtml(it,acts);}).join(''):'<p>No orders on this job yet.</p>')+'</div>';el.innerHTML=h;wireActs(el);}
else if(B.tab==='inspections'){var ins=await tryApi('/projects/'+id+'/inspections');var punch=await tryApi('/projects/'+id+'/punch-items');var walk=await tryApi('/projects/'+id+'/walk-progress');var h='<div class="bd-card"><h3>Inspections</h3>';
if(ins&&ins.length)h+='<table class="bd-table"><tr><th>Inspection</th><th>Status</th><th>Updated</th></tr>'+ins.map(function(r){return '<tr><td>'+escB(r.name||r.code)+'</td><td>'+escB(r.status)+'</td><td>'+escB(String(r.updatedAt||'').slice(0,10))+'</td></tr>';}).join('')+'</table>';else h+='<p>No inspections have been initialized on this job yet.</p>';
h+='<h4>Repairs & punch — from the Job Walk</h4>';if(walk)h+='<p>Job Walk evidence: '+escB(walk.percent!=null?walk.percent+'% verified':(walk.verified!=null&&walk.total!=null?walk.verified+' of '+walk.total+' elements verified':'progress on record'))+(walk.note?' · '+escB(walk.note):'')+'</p>';
if(punch&&punch.length)h+=punch.map(function(pn){return '<div class="bd-item"><span><b>'+escB(pn.element||'Punch item')+'</b> <span class="bd-chip">'+escB(pn.status)+'</span><small>'+escB(pn.room||'')+(pn.note?' · '+escB(pn.note):'')+'</small></span></div>';}).join('');else h+='<p>No punch items open on this job.</p>';
h+='</div>';el.innerHTML=h;}
else if(B.tab==='documents'){var files=await tryApi('/files');var mine=(files||[]).filter(function(f){return f.project_id===id;});var h='<div class="bd-card"><h3>Documents on this job</h3>';
if(mine.length)h+=mine.map(function(f){return '<div class="bd-item"><span><b>'+escB(f.name)+'</b><small>'+escB(String(f.created_at||'').slice(0,10))+'</small></span><span class="bd-acts"><button type="button" class="bd-seg" data-doc="'+escB(f.sha256)+'" data-name="'+escB(f.name)+'">Open</button></span></div>';}).join('');else h+='<p>No documents filed on this job yet. Documents live on the job’s own record — plans, permits, colors and selections file here, never in a separate silo.</p>';
h+='</div>';el.innerHTML=h;el.querySelectorAll('[data-doc]').forEach(function(b){b.addEventListener('click',async function(){try{var r=await fetch('/api/v1/files/'+b.getAttribute('data-doc')+'/content',{headers:{authorization:'Bearer '+K}});if(!r.ok)throw new Error('Could not open the file');var blob=await r.blob();var u=URL.createObjectURL(blob);window.open(u,'_blank');}catch(e){B.msg=e.message;viewBoard();}});});}
else if(B.tab==='money'){var jc=await tryApi('/projects/'+id+'/job-cost');var h='<div class="bd-card"><h3>Money — tied to the penny</h3>';
if(!jc){h+='<p>The money view is not available on this job yet.</p>';}
else{var t=jc.totals||{};var price=jc.revenue?jc.revenue.contractCents:null;var projected=(t.budgetCents!=null&&t.budgetCents>0)?(t.billedCents||0)+Math.max(0,(t.budgetCents||0)-(t.committedCents||0)):(t.committedCents||0);
h+='<div class="bd-money"><div><small>Price (contract)</small><b>'+(price!=null?escB(money(price)):moneyH(B.job.approvedTotalCents))+'</b></div><div><small>Committed</small><b>'+moneyH(t.committedCents)+'</b></div><div><small>Actual (billed)</small><b>'+moneyH(t.billedCents)+'</b></div><div><small>Projected (ETC)</small><b>'+moneyH(projected)+'</b></div></div>';
h+='<p>Paid to date: <b>'+moneyH(t.paidCents)+'</b>'+(jc.revenue?' · Invoiced '+moneyH(jc.revenue.invoicedCents)+' · Received '+moneyH(jc.revenue.receivedCents):'')+'</p>';
if(jc.lines&&jc.lines.length)h+='<table class="bd-table"><tr><th>Cost line</th><th class="n">Budget</th><th class="n">Committed</th><th class="n">Billed</th><th class="n">Paid</th><th class="n">Variance</th></tr>'+jc.lines.map(function(l){return '<tr><td>'+escB(l.name)+' <small>'+escB(l.costCode)+'</small></td><td class="n">'+moneyH(l.budgetCents)+'</td><td class="n">'+moneyH(l.committedCents)+'</td><td class="n">'+moneyH(l.billedCents)+'</td><td class="n">'+moneyH(l.paidCents)+'</td><td class="n">'+moneyH(l.varianceCents)+'</td></tr>';}).join('')+'</table>';
h+='<p>Homeowners see totals only — every line here is the builder’s own view of the same record.</p>';}
h+='</div>';el.innerHTML=h;var mEl=document.getElementById('bdMoney');if(mEl&&jc)mEl.innerHTML='<div class="bd-money"><div><small>Price</small><b>'+(price!=null?escB(money(price)):moneyH(B.job.approvedTotalCents))+'</b></div><div><small>Committed</small><b>'+moneyH(t.committedCents)+'</b></div><div><small>Actual</small><b>'+moneyH(t.billedCents)+'</b></div><div><small>Projected</small><b>'+moneyH(projected)+'</b></div></div>';}
else if(B.tab==='history'){var evs=await tryApi('/portal/projects/'+id+'/events');var h='<div class="bd-card"><h3>History — the audit trail</h3>';
if(evs&&evs.length)h+=evs.slice().reverse().map(function(e){var pay=e.payload||{};var extra=pay.amountCents!=null?' · '+money(pay.amountCents):'';return '<div class="bd-ev"><b>'+escB(String(e.type).replace(/[._]/g,' '))+'</b>'+escB(extra)+'<br><small>'+escB(String(e.at||'').slice(0,16).replace('T',' '))+(e.source?' · '+escB(e.source):'')+'</small></div>';}).join('');else h+='<p>No events on this job yet — every step the job takes is written here, ending in payment issued with its invoice and reference.</p>';
h+='</div>';el.innerHTML=h;}
}catch(e){el.innerHTML='<div class="bd-card"><p class="bd-bad">'+escB(e.message)+'</p></div>';}}
function wireActs(el){el.querySelectorAll('[data-act]').forEach(function(b){b.addEventListener('click',async function(){var act=b.getAttribute('data-act'),oid=b.getAttribute('data-id');try{
if(act==='posend')await api('POST','/purchase-orders/'+oid+'/send',{});
else if(act==='poack')await api('POST','/purchase-orders/'+oid+'/acknowledge',{});
else if(act==='porecv'){var it=B.items.find(function(x){return x.id===oid;});var left=it&&it.qty!=null?String(it.qty-(it.receivedQty||0)):'';var q=prompt('Quantity received (of '+(it?it.qty:'')+' ordered):',left);if(q===null)return;await api('POST','/purchase-orders/'+oid+'/receive',{qty:Number(q)});}
else if(act==='pocancel'){var r1=prompt('Reason for cancelling this purchase order:');if(r1===null)return;await api('POST','/purchase-orders/'+oid+'/cancel',{reason:r1});}
else if(act==='wocancel'){var r2=prompt('Reason for cancelling this work order:');if(r2===null)return;await api('POST','/work-orders/'+oid+'/cancel',{reason:r2});}
else if(act==='billapprove')await api('POST','/bills/'+oid+'/approve',{});
B.msg='Done — the record is updated.';await loadBoard();viewBoard();}catch(e){B.msg=e.message;viewBoard();}});});}
async function viewSub(){var wos=[];try{wos=await api('GET','/me/work-orders');}catch(e){}
var h='<p class="cap">Signed in as '+escB(B.me?B.me.email:'')+' <button type="button" class="bd-seg" id="bdOut">Sign out</button></p><div class="bd-card"><h3>Your work orders</h3><p>Every work order across every builder you work for. Done means photos locked to the lot — completion runs through the Welcome Hub record.</p>';
h+=(wos&&wos.length)?wos.map(function(w){return '<div class="bd-item"><span><b>'+escB(w.title)+'</b> <span class="bd-chip">'+escB(w.status)+'</span><small>'+escB(w.kind==='punch'?'Punch item':'Build task')+(w.scheduledFor?' · scheduled '+escB(w.scheduledFor):w.dueDate?' · due '+escB(w.dueDate):'')+'</small></span><span class="bd-acts">'+(w.status==='issued'?'<button type="button" class="bd-seg" data-sact="accept" data-id="'+escB(w.id)+'">Accept</button>':'')+(w.status==='accepted'?'<button type="button" class="bd-seg" data-sact="schedule" data-id="'+escB(w.id)+'">Schedule</button>':'')+'</span></div>';}).join(''):'<p>No work orders yet — when a builder issues work to your company, it lands here.</p>';
h+='</div>';root.innerHTML=h;var out=document.getElementById('bdOut');if(out)out.addEventListener('click',async function(){try{await api('POST','/auth/logout',{});}catch(e){}K='';try{localStorage.removeItem('cph_key');sessionStorage.removeItem('cph_key');localStorage.removeItem('btk_token');sessionStorage.removeItem('btk_token');}catch(e){}viewSignin('');});
root.querySelectorAll('[data-sact]').forEach(function(b){b.addEventListener('click',async function(){try{if(b.getAttribute('data-sact')==='accept')await api('POST','/work-orders/'+b.getAttribute('data-id')+'/accept',{});else{var d=prompt('Schedule for (YYYY-MM-DD):',todayStr());if(d===null)return;await api('POST','/work-orders/'+b.getAttribute('data-id')+'/schedule',{date:d});}viewSub();}catch(e){alert(e.message);}});});}
var bf=document.getElementById('bdFrontSearch');if(bf)bf.addEventListener('submit',function(e){e.preventDefault();var q=document.getElementById('bdFrontQ');var v=q?q.value.trim():'';if(!K){var el=document.getElementById('bdApp');if(el)el.scrollIntoView();return;}B.q=v;B.lane='all';B.alert=null;if(B.me){viewBoard();var j=document.getElementById('bdJobs');if(j)j.scrollIntoView();}else{boot();}});
boot();}
</script>`;

  let body: string;
  let pageTitle: string;
  let pageDesc: string;
  let pageUrl = 'https://buildtokey.com/';
  if (priv) {
    body = `<section class="hero"><h1>${esc(cfg.brand)}</h1><p>Private test site. Access is by invitation.</p><p><a class="btn pri" href="/app">Sign in</a></p></section>`;
    pageTitle = `${cfg.brand}`;
    pageDesc = '';
  } else if (page === 'pricing') {
    pageTitle = `Pricing — ${cfg.brand}`;
    pageDesc = 'BuildToKey packages: land check and lot fit, a live price sheet with the builder’s own prices, permits, schedule, site photo proof, and the home’s lifetime record.';
    pageUrl = 'https://buildtokey.com/pricing';
    body = `<section class="band"><h1>Pricing</h1><div class="tiers">${TIERS.map((t) => `<div class="tier"><h2>${TIER_LABEL[t]}</h2><p class="p">${price(t)}</p><p>${esc(storage(t))}</p><ul>${({ free: ['Land check for any address', 'Design your house on the real lot', 'Your home’s lifetime record'], builder: ['Land check + lot fit', 'Live price sheet with your prices', 'Signed approvals + records'], pro: ['Everything in Builder', 'Takeoff, purchasing + accounting', 'Permits, schedule + site photo proof'], full: ['Everything in Pro', 'Built-in agent + learning', 'Homeowner logins, warranty + lender access'] } as any)[t].map((x: string) => `<li>${x}</li>`).join('')}</ul></div>`).join('')}</div>
         <h2 id="start">Get started</h2><p class="lede">Where this request goes: to <strong>BuildToKey platform administration — the admin-side access queue</strong>. Platform administration reviews it and <strong>approves access on the admin side</strong>. When you submit, this screen shows your reference and the next steps — that on-screen receipt is the confirmation; no confirmation is sent by email or text.</p>${leadForm('f', true, 'How many homes a year?')}</section>`;
  } else if (page === 'contact') {
    pageTitle = `Contact us — ${cfg.brand}`;
    pageDesc = 'Contact the BuildToKey team — homeowners, builders and lenders.';
    pageUrl = 'https://buildtokey.com/contact';
    body = `<section class="band"><h1>Contact us</h1><p class="lede">Homeowner, builder or lender — tell us what you need and it goes straight to the team.</p>${leadForm('cf', false, 'How can we help?')}</section>`;
  } else if (page === 'mission') {
    pageTitle = `Our Mission — ${cfg.brand}`;
    pageDesc = 'BuildToKey’s mission: one honest price, transparency at every step, and the record of the home kept for life — homeowners, builders and lenders on one system.';
    pageUrl = 'https://buildtokey.com/mission';
    body = `<section class="band"><h1>Our mission</h1><p class="lede">Building a home is the biggest purchase of a person’s life, and it runs on phone calls, paper and trust-me numbers. BuildToKey exists to change that: one system, from the land to the lifetime record, where every number names its source.</p><div class="points">
      <div class="point"><h3>One honest price</h3><p>Every price on a project comes from the builder’s own spec sheet, and the total stays blank until every line is confirmed. The platform never fills in a number of its own.</p></div>
      <div class="point"><h3>Transparency at every step</h3><p>Proof is locked to the lot and the permit, price changes are append-only history, and draws are checked against verified work. What happened is what the record says — for everyone on the job.</p></div>
      <div class="point"><h3>The record of the home, for life</h3><p>A home’s verified history is born at approval and never stops: permits, inspections, equipment, warranties and service, kept for the life of the house and transferred at sale.</p></div>
      <div class="point"><h3>One system for everyone</h3><p>Homeowners, builders and lenders work from the same record instead of three versions of the truth — the same land check, the same price sheet, the same proof.</p></div>
      <div class="point"><h3>Rules with sources, never guesses</h3><p>Municipal rules, inspections and energy limits are loaded with their sources and verified by people. When the platform does not know, it says so.</p></div>
      <div class="point"><h3>Built around how homes are really built</h3><p>Land first. The permitting package as its own full stage. Only then the build paths — and after move-in, warranty and service on the same record.</p></div>
    </div></section>
         <section class="band"><h2 class="band-h">The whole platform</h2>${areaTiles}</section>`;
  } else if (page === 'locations') {
    pageTitle = `Locations — ${cfg.brand}`;
    pageDesc = 'BuildToKey starts in Florida and the southern states, and expands nationwide — municipality by municipality, as each city’s rules are loaded with their sources.';
    pageUrl = 'https://buildtokey.com/locations';
    body = `<section class="band"><h1>Locations</h1><p class="lede">BuildToKey starts where we build: Florida and the southern states first, then nationwide — one municipality at a time, because a city only opens when its rules, inspections and checklists are loaded with their sources.</p><div class="points">
      <div class="point"><h3>Florida — first market</h3><p>Live now. County parcel records, zoning, flood zones and municipal rules for the Tampa Bay area and beyond — the platform’s home ground.</p></div>
      <div class="point"><h3>The southern states — expanding</h3><p>Next: the South, state by state and city by city, on the same rule: no city opens until its data is loaded and verified.</p></div>
      <div class="point"><h3>Nationwide — the roadmap</h3><p>The goal is every municipality in the country on one system of record for building a home — land, permit, build and lifetime record.</p></div>
      <div class="point"><h3>Our office</h3><p>BuildToKey — the platform office.<br>4211 W Waters Ave Ste A<br>Tampa, FL 33614</p></div>
    </div></section>
         <section class="band"><h2 class="band-h">The whole platform</h2>${areaTiles}</section>`;
  } else if (page === 'home') {
    pageTitle = `${cfg.brand} — From land to key. One transparency platform.`;
    pageDesc = 'BuildToKey checks the land, designs the house on the real lot, prices every choice with the builder’s own numbers, and keeps the record of the home for life.';
    body = `<section class="hb-hero"><div class="hb-copy"><p class="hb-kicker">Land · Design · Permits · Money · Build · Warranty — One Record</p><h1>From land to key.<br><span class="key-gold">One transparency platform.</span></h1><p class="hb-lede">BuildToKey checks the land, designs the house on the real lot, prices every choice with the builder’s own numbers, and keeps the record of the home for life.</p>${hbCheck}<p class="hb-alt">Not starting with land? <a href="#journey">See how it works ↓</a></p><p class="hb-trust">Free to start · One sign-in for everything · Lenders see the same numbers you do</p></div><div class="hb-panelwrap"><div class="hb-photo" role="img" aria-label="A generated video inside the record panel: the camera pushes in over a dirt lot as one house builds itself — slab, framing, walls and roof, finished house — ending with the key handed over at the front door, while the home’s record fills in stage by stage"><video id="heroVideo" src="/assets/hero-build.mp4" poster="/assets/hero-dirt.jpg" autoplay muted playsinline preload="auto" aria-label="Generated video: a house builds itself on a dirt lot in one continuous motion"></video><img class="keystill" id="keyStill" src="/assets/hero-key.jpg" alt=""></div><div class="hb-record" aria-hidden="true"><p>One home’s record — sample</p><ol><li id="r-land"><span>Land</span><span>✓ on record</span></li><li id="r-plan"><span>Plan & Permit</span><span>✓ on record</span></li><li id="r-money"><span>Money</span><span>✓ on record</span></li><li id="r-build"><span>Build</span><span>✓ on record</span></li><li id="r-rent" class="dim"><span>Rent</span><span>ahead</span></li><li id="r-own"><span>Own</span><span>✓ on record</span></li></ol></div><div class="panel-bar"><div class="stage-name"><span id="stageName">Dirt lot — staked and ready</span><small>The video plays once, then settles on the key handover</small></div><button class="replay" id="replayBtn" type="button">↻ Replay the build</button></div></div><script>(function(){var NAMES=['Dirt lot — staked and ready','Slab — foundation poured','Framing — the skeleton goes up','Walls & roof — closing in','Finished — the house complete','The key — handed over'];var ROWS=[['a','w','w','w','w','w'],['d','d','a','w','w','w'],['d','d','d','a','w','w'],['d','d','d','a','w','w'],['d','d','d','d','w','a'],['d','d','d','d','w','d']];var ROW_IDS=['r-land','r-plan','r-money','r-build','r-rent','r-own'];var stageName=document.getElementById('stageName');var video=document.getElementById('heroVideo');var keyStill=document.getElementById('keyStill');var currentStage=-1;function setRow(id,state){var li=document.getElementById(id);if(!li)return;var status=li.querySelector('span:last-child');li.classList.remove('dim','act');if(state==='d'){status.textContent='✓ on record';}else if(state==='a'){li.classList.add('act');status.textContent='in progress';}else{li.classList.add('dim');status.textContent='ahead';}}function showStage(n){if(n===currentStage)return;currentStage=n;ROWS[n].forEach(function(st,i){setRow(ROW_IDS[i],st);});if(stageName)stageName.textContent=NAMES[n];}function settle(){keyStill.classList.add('on');showStage(5);}function play(){keyStill.classList.remove('on');currentStage=-1;showStage(0);video.currentTime=0;var p=video.play();if(p&&p.catch){p.catch(function(){});}}video.addEventListener('timeupdate',function(){if(!video.duration)return;var p=video.currentTime/video.duration;showStage(Math.min(4,Math.floor(p*5)));});video.addEventListener('ended',settle);document.getElementById('replayBtn').addEventListener('click',play);var q=new URLSearchParams(location.search);if(q.get('stage')==='key'){video.removeAttribute('autoplay');video.pause();settle();}else if(q.get('t')!==null&&!isNaN(parseFloat(q.get('t')))){video.removeAttribute('autoplay');var t=parseFloat(q.get('t'));video.addEventListener('loadedmetadata',function(){video.currentTime=Math.min(t,Math.max(0,video.duration-0.05));});video.addEventListener('seeked',function(){video.pause();if(video.duration){showStage(Math.min(4,Math.floor((video.currentTime/video.duration)*5)));}});}else if(window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches){video.removeAttribute('autoplay');settle();}else{showStage(0);}})();</script><div id="pcOut" class="pc-out" hidden></div></section>
         <section class="band doors"><div id="door-homeowner"><h2>Homeowners</h2><p>Know what you can build before you buy, see every price before you pick it, and keep your home’s full history.</p><p><a class="btn pri" href="#check">Check your land — free</a> <a class="btn" href="/app">Open your record</a></p></div><div id="door-builder"><h2>Builders</h2><p>Land, design, pricing, permits, purchasing, accounting and schedule in one place, with your prices and your margin.</p><p><a class="btn pri" href="/platform">See the platform</a> <a class="btn" href="/app">Sign in</a></p></div><div id="door-lender"><h2>Lenders</h2><p>Draws released against verified work, with the schedule and the reasons in plain view.</p><p><a class="btn pri" href="#proof">See the proof</a> <a class="btn" href="/lending">Lending Hub</a></p></div></section>
         <section class="band" id="journey"><h2 class="band-h">It starts with the land.</h2><p class="lede">Then five more stages carry the same record to the key — and beyond. One journey, six stages; the nine hubs live inside them.</p>${hbJourney}<p class="lede">Already building with us? Welcome is no longer a public hub — it is your signed-in dashboard. <a href="/app">Sign in</a> and your record opens where you left it.</p></section>
         <section class="band" id="proof">${hbProof}</section>
         <section class="band brain-band"><h2 class="band-h">Meet the Brain — the AI that works the whole platform</h2><p class="lede">Every BuildToKey project carries the Brain: it learns from every photo, upload and outcome, proposes changes together with their price effect — and never sets a price. Ask it anything about the platform, right here on this page.</p><p><button class="btn pri" type="button" data-brain-open>Ask the Brain</button> <a class="btn" href="/mission">Our mission</a></p></section>
         <section class="band"><h2 class="band-h">Nine hubs. One record.</h2><p class="lede">The full platform — every hub, labeled as it stands — lives on the Platform page. The home page keeps the door; the catalogue is one click away.</p><p><a class="btn pri" href="/platform">See the whole platform</a></p></section>
         <section class="band cta"><img class="land-band-img" src="/assets/land.jpg" alt="Open land — where every BuildToKey home starts"><h2>From land to key.</h2><p>Start with the land — it’s free. One check opens the record; the same record carries the design, the money, the build and the home’s whole life.</p><p><a class="btn pri" href="#check">Check your land — free</a> <a class="btn" href="/app">Sign in</a></p></section>`;
  } else if (page === 'platform') {
    // The Platform page (Miguel's hybrid ruling, Dec 4 2026): the full
    // nine-hub catalogue moved here from the home page — every hub,
    // labeled as it stands today, Welcome Hub first with its umbrella
    // photo, Lending Hub after Studio Design. The six-stage grouping that
    // organizes them lives on the home page.
    pageTitle = `The Platform — ${cfg.brand}`;
    pageDesc = 'Every BuildToKey hub on one page: Welcome Hub, Smart Land, Studio Design, Lending Hub, Build, Your Personal CFO, Permitting, Property Management · AI Rentals and Warranty & Service — one record from land to key.';
    pageUrl = 'https://buildtokey.com/platform';
    body = `<section class="band"><h1>The whole platform</h1><p class="lede">Nine hubs, one record. The home page opens with the one door — the land check; this page is the full catalogue. Every hub below opens its real page, and the six stages that group them are laid out on the <a href="/#journey">home page</a>.</p></section>
         <section class="panels-band">${lavenderPanels}</section>
         <section class="band"><h2 class="band-h">How the nine group into six stages</h2><p class="lede">1 Land — Smart Land · 2 Plan &amp; Permit — Studio Design + Permitting · 3 Money — Lending Hub + Your Personal CFO · 4 Build · 5 Rent — Property Management · AI Rentals · 6 Own — Warranty &amp; Service + Home Record. Welcome is the signed-in dashboard: sign in and it opens your record.</p><p><a class="btn pri" href="/#journey">See the six stages</a> <a class="btn" href="/app">Sign in</a></p></section>
         <section class="band"><h2 class="band-h">The whole platform</h2>${areaTiles}</section>`;
  } else if (page === 'smartland') {
    // Smart Land standalone (Miguel, Dec 2 2026): a full company-pattern
    // page at its own route — own sub-navigation (Platform / Solutions /
    // Resources / Company), own hero, Login + Request-a-demo doors — and
    // the live parcel check with its map experience right in the hero, the
    // same check the /land tab runs. The existing /land page is untouched.
    const la = AREAS.find((x) => x.key === 'land')!;
    pageTitle = `Smart Land — ${cfg.brand}`;
    pageDesc = la.desc;
    pageUrl = 'https://buildtokey.com/smart-land';
    body = `<div class="sa-subnav"><a class="sa-brand" href="/">Smart Land<small>by BuildToKey</small></a><span class="sa-links"><a href="#platform">Platform</a><a href="#solutions">Solutions</a><a href="#resources">Resources</a><a href="#company">Company</a></span><span class="sa-doors"><a class="btn" href="/app">Login</a> <a class="btn pri" href="#demo">Request a demo</a></span></div>
         <section class="hero area-hero" style="background:${la.grad}"><span class="hero-icon">${iconSvg(la.icon)}</span><h1>Smart Land</h1><p>${esc(la.desc)}</p><p><a class="btn light" href="/app">Login</a> <a class="btn light-ghost" href="#demo">Request a demo</a></p>${parcelCheck}<span id="slAutoMap" hidden></span></section>
         <section class="band" id="platform"><h2 class="band-h">Why Smart Land?</h2><div class="points">${la.points.map(([h, p]) => `<div class="point"><h3>${esc(h)}</h3><p>${esc(p)}</p></div>`).join('')}</div></section>
         <section class="band"><h2 class="band-h">How it works</h2><div class="points"><div class="point"><h3>1. Check the parcel</h3><p>One box — an address or a folio number — runs the check against the county’s own records, live, the same way it runs above.</p></div><div class="point"><h3>2. Read the sourced report</h3><p>Zoning, flood, lot size and the buildable picture, every fact naming its source. Where no source is loaded, the report says “no source” — never a guess.</p></div><div class="point"><h3>3. Test what fits</h3><p>Setbacks, coverage and the buildable envelope decide which plans the lot can legally hold — before design money is spent.</p></div><div class="point"><h3>4. Carry it into the build</h3><p>The checked lot becomes the project’s one lot record: design, lending, build, accounting and warranty all read the same parcel, the same rules, the same numbers.</p></div></div></section>
         <section class="band" id="solutions"><h2 class="band-h">Solutions</h2><p class="lede catalog-lede">The real checks and tools in Smart Land — for a homeowner checking one lot, a builder screening a pipeline of lots, or a lender reading the land behind a loan.</p><div class="catalog">${la.items.map(([h, p]) => `<div class="cat-item"><h3>${esc(h)}</h3><p>${esc(p)}</p></div>`).join('')}</div></section>
         <section class="band" id="resources"><h2 class="band-h">Resources</h2><div class="points"><div class="point"><h3><a href="/land">The full parcel check</a></h3><p>The Smart Land tab page — the same live check, on the platform’s main site.</p></div><div class="point"><h3><a href="/locations">Locations &amp; coverage</a></h3><p>Where the check runs today, and how coverage expands — municipality by municipality, as each city’s rules are loaded with their sources.</p></div><div class="point"><h3><a href="/mission">Our mission</a></h3><p>Why every rule on this platform carries its source, and what happens when it doesn’t have one.</p></div><div class="point"><h3><a href="/contact">Talk to the team</a></h3><p>Questions about a parcel, a market, or coverage for your city — straight to the team.</p></div></div></section>
         <section class="band" id="company"><h2 class="band-h">Company</h2><p class="lede">Smart Land is the land-intelligence plug of BuildToKey — one platform checking lots on the same public records it offers here. One homeowner entry at the front door carries this parcel through design, lending, the build, and the home’s lifetime warranty record.</p><p class="lede">BuildToKey<br>4211 W Waters Ave Ste A<br>Tampa, FL 33614</p><p><a class="btn pri" href="/app">Login</a> <a class="btn" href="#demo">Request a demo</a></p></section>
         <section class="band" id="demo"><h2 class="band-h">Request a demo</h2><p class="lede">See Smart Land run on your own lots — tell us where to reach you.</p>${leadForm('demo', false, 'Tell us about the lots you are looking at…')}</section>
         <section class="band"><h2 class="band-h">The whole platform</h2>${areaTiles}</section>`;
  } else if (page === 'studio') {
    pageTitle = `Design Studio — ${cfg.brand}`;
    pageDesc = 'The BuildToKey Design Studio: design the whole house on your real lot — plans that fit the buildable envelope, every choice priced with the builder’s own numbers, on the same record as the land, the loan and the build.';
    pageUrl = 'https://buildtokey.com/studio';
    body = `<div class="sa-subnav"><a class="sa-brand" href="/">Design Studio<small>by BuildToKey</small></a><span class="sa-links"><a href="#studio">Studio</a><a href="#platform">Platform</a><a href="#company">Company</a></span><span class="sa-doors"><a class="btn" href="/app">Login</a> <a class="btn pri" href="#studio">Start designing</a></span></div>
         <section class="hero area-hero" style="background:linear-gradient(135deg,#0e7c86,#38a3d1)"><h1>Design Studio</h1><p>Design the whole house on your real lot — like a game, step by step: your project, the lot, the house, your choices, the price check. Every choice is priced with the builder’s own numbers; a line nobody has priced stays “price pending” and the total stays blank. Nothing is invented.</p><p><a class="btn light" href="#studio">Start designing</a> <a class="btn light-ghost" href="/smart-land">Check the lot first</a></p></section>
         <section class="band" id="studio"><h2 class="band-h">Your studio</h2><div id="stApp"><p class="lede">Loading your studio…</p></div></section>
         <section class="band" id="platform"><h2 class="band-h">One record, start to finish</h2><div class="points"><div class="point"><h3>The lot decides</h3><p>Setbacks, coverage and the buildable envelope from Smart Land decide which houses the studio may offer — a plan that does not fit is shown as checked-and-refused, with the reason.</p></div><div class="point"><h3>The builder’s numbers</h3><p>Should-cost, never a platform price list: the builder loads their own prices, and suggested prices are labeled until the builder confirms them.</p></div><div class="point"><h3>The same register everywhere</h3><p>The register the studio builds is the register the permit package, the lender and the Build ledger read — one homeowner entry, one lot record, one ledger.</p></div><div class="point"><h3>Smart Design</h3><p>The platform assembles the model of the chosen house on the lot, checks it against the envelope and the cited rules, and queues renderings — on the same record.</p></div></div></section>
         <section class="band" id="company"><h2 class="band-h">Company</h2><p class="lede">Design Studio is the design plug of BuildToKey — one platform from land to key: Smart Land checks the lot, the studio designs on it, lending plugs in, the build runs on the same record, and Warranty &amp; Service keeps the home’s record for life.</p><p class="lede">BuildToKey<br>4211 W Waters Ave Ste A<br>Tampa, FL 33614</p><p><a class="btn pri" href="/app">Login</a> <a class="btn" href="#studio">Start designing</a></p></section>
         <section class="band"><h2 class="band-h">The whole platform</h2>${areaTiles}</section>`;
  } else if (page === 'lending') {
    // Lending standalone (Miguel, Dec 2 2026): the full lender-company
    // flow at its own route — program-led hero, Loan Types / Why / About /
    // Partnerships / Reviews / Resources, Login + Get Started doors, and a
    // working application entry (lender registration, module 43) on the
    // page. Programs and platform rules render from module 43's own
    // catalog — module 39's mechanics only. No rates, no points, no
    // leverage figures anywhere: each lender prices its own products.
    // The lender channel stays OFF (module 39's gate is untouched).
    const chanNote = channelEnabled()
      ? 'The lender channel is open.'
      : 'Registration, sign-in and account recovery are open now. The lending channel itself — lender workspaces, products and loan pipelines — opens only after counsel clears the channel design and Miguel approves a pilot lender. Registering today puts your account first in line; it does not activate lending.';
    // Two of Miguel's five lending switches act on this page (Dec 3 2026;
    // defaults are the recommendations, the rulings are still his):
    // CP_LENDING_PROGRAMS=core narrows the loan-types section to ground-up
    // + build-to-rent; CP_LENDING_LENDER_NAMES=signed-in hides the
    // directory's names until a member signs in.
    const progList = process.env.CP_LENDING_PROGRAMS === 'core' ? LOAN_PROGRAMS.filter((p) => p.type === 'ground_up' || p.type === 'build_to_rent') : LOAN_PROGRAMS;
    const dirHidden = process.env.CP_LENDING_LENDER_NAMES === 'signed-in';
    pageTitle = `Lending — ${cfg.brand}`;
    pageDesc = 'BuildToKey Lending: ground-up construction, fix & flip, bridge, build-to-rent and DSCR rental programs, run on the project’s verified record — draws against verified work, never beyond it.';
    pageUrl = 'https://buildtokey.com/lending';
    body = `<div class="sa-subnav"><a class="sa-brand" href="/"><img class="sa-logo" src="/assets/buildtokey-logo.jpg" alt="BuildToKey — one circle: Land, Lending, Design, Build and Warranty around the Brain">BuildToKey Lending<small>by BuildToKey</small></a><span class="sa-links"><a href="#start">First Question</a><a href="#draws">How Draws Work</a><a href="#lenders">Lenders</a><a href="#desk">The Desk</a><a href="#loan-types">Loan Types</a><a href="#why">Why BuildToKey</a><a href="#about">About</a><a href="#partnerships">Partnerships</a><a href="#reviews">Reviews</a><a href="#resources">Resources</a></span><span class="sa-doors"><a class="btn" href="/app">Sign In</a> <a class="btn pri" href="#agent">Talk to Your AI Agent</a></span></div>
         <section class="hero"><div class="ld-hero"><div><p class="kicker">Ground-Up Investment Loans | New Construction Financing</p><h1>Loans for builders, run on a verified record.</h1><p>Construction and rental lending where the application is assembled from the project’s own verified record — the land and its sourced rules, the design, the sealed permit package, the priced takeoff — and draws release against independently verified work, never beyond it.</p><ul class="ld-checks"><li>Draws measured against verified work, line by line</li><li>Fast answers because the file is already assembled</li><li>Capital structured to keep the project on time and on budget</li></ul>${channelEnabled() ? `<p class="ld-note">${esc(chanNote)}</p>` : `<div class="ld-notecard"><strong>Please note:</strong> ${esc(chanNote)}</div>`}</div><div><div class="ld-hero-img" style="background-image:url('/assets/build.jpg')" role="img" aria-label="A BuildToKey home under construction — framing and roof trusses"></div><div class="ld-fqcard" id="start"><h2>What kind of real estate investment are you considering?</h2><p>One question first — your answer routes you to the right loan type, and when you are signed in it is recorded on your project record, where the lender reads it.</p><div class="ld-fq"><button class="ld-opt" type="button" data-intent="bridge_fix_flip" aria-pressed="false">Bridge / Fix and Flip / Fix to Rent</button><button class="ld-opt" type="button" data-intent="new_construction" aria-pressed="false">New Construction</button><button class="ld-opt" type="button" data-intent="rental_individual" aria-pressed="false">Rental — Individual (1 property, 1 loan)</button><button class="ld-opt" type="button" data-intent="not_sure" aria-pressed="false">I’m not sure yet</button><select id="fqProject" style="display:none;font:16px system-ui;min-height:44px;padding:8px 10px;border:1.5px solid var(--line);border-radius:9px;background:var(--surface);color:var(--ink)" aria-label="The project this answer belongs to"></select><p><button class="btn pri" id="fqGo" type="button">Next</button></p><div id="fqNext"></div></div></div></div></div></section><section class="ld-sidegrid" aria-label="Lending — supporting cards"><div class="ld-sidecard" id="readiness"><h2>Readiness check</h2><p>Six boxes, answered honestly. The check runs in your browser only — nothing is sent, nothing is scored, and it is not a loan decision. It shows you what to line up next; the desk reads the real record when you sign in.</p><div class="ld-ready"><label><input type="checkbox" class="ld-rd" data-rd="lot"> I have a lot — owned or under contract</label><label><input type="checkbox" class="ld-rd" data-rd="plans"> Plans are far enough to price</label><label><input type="checkbox" class="ld-rd" data-rd="budget"> A budget the numbers support</label><label><input type="checkbox" class="ld-rd" data-rd="permit"> A permit path — or the permit itself</label><label><input type="checkbox" class="ld-rd" data-rd="insurance"> Insurance lined up</label><label><input type="checkbox" class="ld-rd" data-rd="experience"> Builds I can point to</label></div><div id="rdOut"></div></div><div class="ld-sidecard"><h2>How draws work</h2><p>Draws follow verified work — a draw can never exceed the verified percent complete of the line it draws against.</p><p>Measured against the locked record: the permit starts Day 0 and locks the permitted square footage and the loan’s locked budget.</p><p>The final 5% waits for the Certificate of Occupancy — a hard gate that cannot be overridden.</p><p><a href="#draws">See how draws work</a></p><p><small>Lending channel status: ${channelEnabled() ? '<b>OPEN</b> — applications and draws are live.' : '<b>CLOSED</b> — the draw rules on this page are the platform’s mechanics; draws themselves open when the channel does, after counsel review and a pilot approval.'}</small></p></div><div class="ld-sidecard"><h2>Get on the list</h2><p>While the channel is closed, this is the whole ask: who you are and what you are planning. The list hears first when lending opens.</p><form id="hwForm" class="ld-form"><select id="hwRole" required><option value="">I am a…</option><option value="builder">Builder</option><option value="homeowner">Homeowner</option><option value="lender">Lender</option><option value="other">Other</option></select><input id="hwName" placeholder="Your name" required><input id="hwEmail" type="email" placeholder="Email" required><button class="btn pri" type="submit">Get on the list</button><p id="hwMsg" role="status"></p></form></div><div class="ld-sidecard"><h2>${progList.length === 5 ? 'Five' : progList.length} loan types</h2><ul>${progList.map((p) => `<li>${esc(p.name)}</li>`).join('')}</ul><p><a href="#loan-types">See the loan types</a></p></div></section><section class="ld-logos" aria-label="The group behind BuildToKey"><p>One platform for the whole group</p><div class="ld-co"><span>Coastal Pointe <i>Homes</i></span><span>ABC X <i>Construction</i></span><span>Data Is Money <i>AI</i></span><span>Halcyon-P <i>Technologies</i></span><span>AeroQuiet <i>Systems</i></span><span>Majestic <i>Global Group</i></span><span>Ever <i>Assist</i></span><span>Horizon <i>Travel Group</i></span></div></section>
         <section class="band" id="draws"><h2 class="band-h">How draws work</h2><p class="lede catalog-lede">The draw rules are the platform’s mechanics — the same for every lender here, enforced in code on every draw, the way the top construction lenders run them:</p><div class="points"><div class="point"><h3>Draws follow verified work</h3><p>Line by line: a draw can never exceed the verified percent complete of the line it draws against. Verified progress on the job is the evidence; the lender’s inspection confirms it before money moves.</p></div><div class="point"><h3>Measured against the locked record</h3><p>The permit starts Day 0 and locks the permitted square footage. Draws are measured against that locked record and the loan’s locked budget — never against a number someone re-types.</p></div><div class="point"><h3>The holdback cap</h3><p>Cumulative draws stop at the lender’s own holdback cap, measured on the fundable budget — the locked budget minus anything paid up front, so a prepaid line can never let the last dollars out early.</p></div><div class="point"><h3>The final 5% waits for the CO</h3><p>A hard gate: draws cannot pass 95% of the fundable amount until the Certificate of Occupancy is on file. This gate cannot be overridden — not by the builder, not by the lender, not by the platform.</p></div><div class="point"><h3>Each lender’s conditions, on the clock</h3><p>Every lender publishes its own draw conditions — loan payments current, signed draw documents — on its products. Funding waits for the signed documents, and a funding clock runs from their receipt against the lender’s stated funding days, visible on the lender’s desk.</p></div><div class="point"><h3>Changes are approved before they are built</h3><p>A change order needs lender approval before the changed work is done. Work done first is not drawable — the pipeline shows the change waiting, in the open, until it is answered.</p></div></div></section>
         <section class="band" id="agent"><h2 class="band-h">Your Lending AI Agent</h2><p class="lede">The page’s own agent reads your record — it does not guess. It answers which loan fits the project you are actually building, watches your draw schedule against verified work, and flags a stall at 15, 30 and 45 days before it becomes a problem. It proposes and explains; the lender decides.</p><p><a class="btn pri" href="#desk">Talk to Your AI Agent — open the desk</a></p></section>
         <section class="band" id="lenders"><h2 class="band-h">Lender directory</h2><p class="lede">Lenders on one record, comparable side by side — the directory pattern, done the platform’s way. A lender’s own terms are always the lender’s; the platform publishes no rates of its own.</p>${dirHidden ? '<p class="lede">The directory opens to signed-in members — <a href="/app">sign in</a> to compare the lenders on the platform.</p>' : ''}<div class="ld-dir"${dirHidden ? ' hidden' : ''}><div class="ld-dircard"><b>BuildToKey Lending</b><span class="ld-badge on">Draw rules on file</span><p>The working lender relationship behind the draw rules on this page runs under the BuildToKey name — its conditions, funding clock and signed-document rules are the ones the platform enforces per loan.</p></div><div class="ld-dircard"><b>BuildToKey borrower journey</b><span class="ld-badge bm">Our standard</span><p>The online borrower journey, done the BuildToKey way — the first-question flow at the top of this page is the pattern our application runs on.</p></div><div class="ld-dircard"><b>Your lender here</b><span class="ld-badge">Invite open</span><p>Lenders join with an account key and publish their own products when the channel opens. <a href="#get-started">Register your lending company</a>.</p></div></div><div id="ldDirectoryLive" style="margin-top:14px"${dirHidden ? ' hidden' : ''}></div></section>
         <section class="band" id="desk"><h2 class="band-h">The desk</h2><p class="lede">The working door of this hub: a borrower reads their file and talks to the lending team here; the platform team runs the hub’s own admin back page here — the paperwork queue, the document checklist per loan, draw review against the verified evidence, and the same thread.</p><div id="lnApp"></div></section>
         <section class="band" id="how"><h2 class="band-h">How it works</h2><ol class="ld-steps">${LENDER_JOURNEY.map((s) => `<li>${esc(s)}</li>`).join('')}</ol><p class="lede">Lost your key? Recovery is built in: a one-time code to the email or the phone on your account issues a new key, and the old key stops working the moment the new one is issued.</p></section>
         <section class="band" id="draws"><h2 class="band-h">How draws work</h2><p class="lede catalog-lede">The draw rules are the platform’s mechanics — the same for every lender here, enforced in code on every draw, the way the top construction lenders run them:</p><div class="points"><div class="point"><h3>Draws follow verified work</h3><p>Line by line: a draw can never exceed the verified percent complete of the line it draws against. Verified progress on the job is the evidence; the lender’s inspection confirms it before money moves.</p></div><div class="point"><h3>Measured against the locked record</h3><p>The permit starts Day 0 and locks the permitted square footage. Draws are measured against that locked record and the loan’s locked budget — never against a number someone re-types.</p></div><div class="point"><h3>The holdback cap</h3><p>Cumulative draws stop at the lender’s own holdback cap, measured on the fundable budget — the locked budget minus anything paid up front, so a prepaid line can never let the last dollars out early.</p></div><div class="point"><h3>The final 5% waits for the CO</h3><p>A hard gate: draws cannot pass 95% of the fundable amount until the Certificate of Occupancy is on file. This gate cannot be overridden — not by the builder, not by the lender, not by the platform.</p></div><div class="point"><h3>Each lender’s conditions, on the clock</h3><p>Every lender publishes its own draw conditions — loan payments current, signed draw documents — on its products. Funding waits for the signed documents, and a funding clock runs from their receipt against the lender’s stated funding days, visible on the lender’s desk.</p></div><div class="point"><h3>Changes are approved before they are built</h3><p>A change order needs lender approval before the changed work is done. Work done first is not drawable — the pipeline shows the change waiting, in the open, until it is answered.</p></div></div></section>
         <section class="band" id="why"><h2 class="band-h">Why BuildToKey</h2><p class="lede">The platform rules every lender reads before registering — each one is code or a recorded ruling, not marketing copy:</p><ul class="ld-rules">${PLATFORM_RULES.map((r) => `<li>${esc(r)}</li>`).join('')}</ul></section>
         <section class="band" id="about"><h2 class="band-h">About</h2><p class="lede">BuildToKey is the platform, never the lender. Lenders on BuildToKey lend their own money, under their own licenses, on their own paper. What the platform adds is the record: one lot record and one ledger per project, proof locked to the lot and the permit, price changes kept as append-only history, and a verified-completion number that builders, homeowners and lenders all read from the same page.</p><p class="lede">BuildToKey Lending is one plug of the BuildToKey platform — the same entry a homeowner makes at the front door carries through Smart Land, Studio Design, the build, personal accounting, the permit path, and warranty &amp; service.</p></section>
         <section class="band" id="partnerships"><h2 class="band-h">Partnerships</h2><p class="lede">Lending partners join by registering below. When the channel opens — after counsel clears the channel design and a pilot lender is approved — partners publish their own products with their own pricing, fee schedules and required-document lists, and run their pipelines on verified project records. Borrower experience on the platform counts toward your experience tiers automatically.</p><p><a class="btn pri" href="#get-started">Register your lending company</a></p></section>
         <section class="band" id="reviews"><h2 class="band-h">Reviews</h2><p class="lede">No lender reviews yet — honestly. The channel opens with a pilot lender, and no loan has closed on the platform yet, so there is nothing truthful to quote. When the first loans close here, the reviews published on this page will come from the builders and lenders on those projects, named with the projects they funded.</p></section>
         <section class="band" id="resources"><h2 class="band-h">Resources</h2><div class="points"><div class="point"><h3><a href="/app">The Lending Hub</a></h3><p>Sign in with your account key, complete your lender profile, and recover a lost key by email or text.</p></div><div class="point"><h3><a href="#loan-types">Loan programs</a></h3><p>The five programs and how each one runs on this platform’s mechanics.</p></div><div class="point"><h3><a href="/land">Smart Land</a></h3><p>The land record behind every loan here — parcel, zoning, flood and buildable area, each fact with its source.</p></div><div class="point"><h3><a href="/contact">Contact the team</a></h3><p>Partnership and onboarding questions go straight to the team.</p></div></div></section>
         <section class="band" id="loan-types"><h2 class="band-h">Loan Types</h2><p class="lede catalog-lede">${progList.length === 5 ? 'Five' : progList.length} programs, all running on the same platform mechanics. Pricing is each lender’s own — the platform never quotes a rate, a point, or a leverage figure.</p><div class="ld-tabs"><button class="ld-tab" type="button" data-filter="ground_up" aria-pressed="false">Ground Up</button><button class="ld-tab" type="button" data-filter="fix_and_flip" aria-pressed="false">Fix &amp; Flip</button><button class="ld-tab" type="button" data-filter="bridge" aria-pressed="false">Bridge</button><button class="ld-tab" type="button" data-filter="rental" aria-pressed="false">Rental</button><button class="ld-tab" type="button" data-filter="all" aria-pressed="true">All five</button></div><div class="ld-programs">${progList.map((p) => `<div class="ld-prog" data-type="${esc(p.type)}"><h3>${esc(p.name)}</h3><p class="ld-short">${esc(p.short)}</p><p>${esc(p.what)}</p><ul>${p.howHere.map((h) => `<li>${esc(h)}</li>`).join('')}</ul></div>`).join('')}</div></section>
         <section class="band" id="waitlist"><h2 class="band-h">Get on the list</h2><p class="lede">While the channel is closed, this is the whole ask: who you are and what you are planning. No account, no application, no credit questions — the team reads every note, and the list hears first when lending opens.</p><form id="wlForm" class="ld-form"><select id="wlRole" required><option value="">I am a…</option><option value="builder">Builder</option><option value="homeowner">Homeowner</option><option value="lender">Lender</option><option value="other">Other</option></select><input id="wlName" placeholder="Your name" required><input id="wlEmail" type="email" placeholder="Email" required><select id="wlProgram"><option value="">Program (optional)</option><option value="ground_up">New construction (ground-up)</option><option value="fix_and_flip">Fix &amp; flip</option><option value="bridge">Bridge</option><option value="build_to_rent">Build to rent</option><option value="dscr">Rental (DSCR)</option><option value="not_sure">Not sure yet</option></select><input id="wlState" placeholder="State (e.g. FL)" maxlength="2"><input id="wlNote" placeholder="Anything the team should know (optional)"><button class="btn pri" type="submit">Get on the list</button><p id="wlMsg" role="status"></p></form></section>
         <section class="band" id="get-started"><h2 class="band-h">Get Started — register your lending company</h2><p class="lede">Registration creates your lender account and issues your account key, shown once. It does not activate lending — the channel opens after counsel review and a pilot approval, and registered lenders are first in line.</p><form id="ldForm" class="ld-form"><input id="ldLegal" placeholder="Legal name of the lending company" required><input id="ldContact" placeholder="Your name (account contact)" required><input id="ldEmail" type="email" placeholder="Work email — your recovery address" required><input id="ldPhone" placeholder="Mobile phone — for text-message recovery" required><input id="ldPass" type="password" placeholder="Password (optional — 10+ characters; sign in with your email)" autocomplete="new-password"><input id="ldStates" placeholder="States you lend in (e.g. FL, TX)"><button class="btn pri" type="submit">Register &amp; get my account key</button><p id="ldMsg" role="status"></p><p id="ldKey" class="ld-key" hidden></p></form><p class="lede">Already registered? <a href="/app">Login at the Lending Hub</a> with your account key.</p></section>
         <footer class="ln-foot"><p><b>BuildToKey Lending</b> is a software platform. It is not a lender, does not make loans, sets no rates, and never holds or moves funds. Every loan here is made by the lender named on it, under that lender’s own licenses and paper; rates, points and fees appear only in that lender’s own quote.</p><p>BuildToKey · 4211 W Waters Ave, Tampa, FL 33614</p></footer>`;
  } else if (page === 'warrantyservice') {
    // Warranty & Service standalone (Miguel, Dec 2 2026): its own company-
    // pattern page at its own route — own sub-navigation, own hero, Login +
    // Request-service doors into the claim flow — over module 44's desk
    // (Intake / Coverage / Service Desk). The claim itself lives inside the
    // Home Record, so the working door is the sign-in: a homeowner whose
    // home is on BuildToKey files there and the claim opens on the record.
    // The desk panel below IS that door, in this page (module 44 live:
    // sign in and the desk opens here). The tab strip points HERE (AREAS
    // path '/warranty-service') and the old /warranty address
    // 301-redirects here. No pricing is stated anywhere:
    // trades price their own work; the platform's one-third split at the
    // click is module 41's standing mechanic, stated as a mechanic.
    const wa = AREAS.find((x) => x.key === 'warranty')!;
    pageTitle = `Warranty & Service — ${cfg.brand}`;
    pageDesc = 'BuildToKey Warranty & Service: every claim lives inside the home’s own record — photo-started intake, a coverage check that explains itself before any dispatch, and a visit chain that ends only when the homeowner verifies the work.';
    pageUrl = 'https://buildtokey.com/warranty-service';
    body = `<div class="sa-subnav"><a class="sa-brand" href="/"><img class="sa-logo" src="/assets/buildtokey-logo.jpg" alt="BuildToKey — one circle: Land, Lending, Design, Build and Warranty around the Brain">Warranty &amp; Service<small>by BuildToKey</small></a><span class="sa-links"><a href="#coverage">Coverage</a><a href="#packages">Packages</a><a href="#agent">AI Agent</a><a href="#how">How a claim runs</a><a href="#desk">The desk</a><a href="#never">What it never does</a><a href="#visit">The visit</a><a href="#builders">For builders</a><a href="#reviews">Reviews</a><a href="#resources">Resources</a><a href="#company">Company</a></span><span class="sa-doors"><a class="btn" href="/app">Login</a> <a class="btn pri" href="#agent">Talk to Your AI Agent</a></span></div>
         <section class="wa-hero"><div><h1>Home Warranty Management Software for <span class="acc">Claims</span>, <span class="acc2">Dispatch</span> and <span class="acc">Renewals</span>.</h1><p class="lede">Every claim lives on the home’s own record — Coverage answered the second it is filed, a trade dispatched only after the check, visits run on a chain the homeowner verifies step by step, and every coverage followed to its renewal date. One desk for the home’s whole warranty life.</p><div class="wa-btns"><a class="btn pri" href="#desk">File a claim</a><a class="btn" href="#agent">Talk to Your AI Agent</a><a class="btn" href="#packages">See the packages</a></div></div><div class="wa-visual" style="background-image:url('${wa.img}')" role="img" aria-label="A service visit at a BuildToKey home"><div class="wa-float f1"><b>Work order — HVAC system</b><small>Coverage: covered · the trade is matched by the service the claim needs</small></div><div class="wa-float f2"><b>Visit — on the chain</b><span class="wa-steps"><span class="wa-step done">Booked</span><span class="wa-step done">On my way</span><span class="wa-step now">Started</span><span class="wa-step">Completed</span></span></div><div class="wa-float f3"><b>Renewal workflow</b><small>Eligible coverage tracked to its date — nothing lapses quietly</small></div></div></section>
         <section class="band" id="agent"><h2 class="band-h">Your Warranty AI Agent</h2><p class="lede">This page has its own agent. It reads this home’s claims — every claim, visit and package pick is written on the Home Record, and the agent reads that record back: it spots repeat problems, shows the maintenance coming due, and flags renewal timing before coverage lapses. Three doors, Dyrect-style: <b>troubleshoot a problem</b> (the guided steps run before any claim), <b>ask about coverage</b> (answered from the home’s own program, in plain words), and <b>start a claim</b> (filed on the record, Coverage answered at once). The agent also guides the package pick — it marks the package homeowners pick most — only once enough real picks are recorded on Home Records to say so, and never invented numbers. What the agent never does: decide. Coverage explains, the builder decides — the agent guides, and says so.</p><p><a class="btn pri" href="#desk">Talk to your agent at the desk</a></p></section>
         <section class="band" id="coverage"><h2 class="band-h">Coverage that explains itself</h2><p class="lede">Every home on BuildToKey carries its warranty program on its own record — the standard shape is 1-2-10: workmanship and materials for one year, the systems (HVAC, plumbing, electrical) for two, major structural for ten, with the builder’s own program entered at handover as the terms of record. The moment a claim is filed, the Coverage check runs — before any dispatch — and answers in plain words: covered, not covered, or needs a look, and why. A claim that is not covered is never a dead end: the answer carries the care path with it — the same trade can be booked for a paid visit, and a manufacturer warranty on the product is named with its registration from the record. The builder still makes the decision; the check explains, it does not decide.</p><div class="points">${wa.points.map(([h, p]) => `<div class="point"><h3>${esc(h)}</h3><p>${esc(p)}</p></div>`).join('')}</div></section>
         <section class="band" id="packages"><h2 class="band-h">The packages — what covers your home</h2><p class="lede">Two families. First, the builder’s 1-2-10 warranty that comes with the home, administered on its own record. Second, the standard home-warranty plans a homeowner can choose to buy — annual plans in the shape the market runs on — carried by our warranty partner, so one company stands behind both. Prices are set by Miguel and are not published here; the pick itself is recorded on your home’s record at the desk below, and any purchase completes with the partner.</p><h3>Included with the home</h3><div class="wa-pkgs"><div class="wa-pkg"><h3>Builder 1-2-10</h3><small>Term: 1 · 2 · 10 years</small><ul><li>Workmanship — 1 year: fit, finish and materials (roof covering, cabinets, countertops, doors, siding, floors, tile, drywall, trim, paint)</li><li>Distribution systems — 2 years: supply piping, waste piping, ductwork and electrical wiring</li><li>Structural — 10 years: the load-bearing elements (roof framing, load-bearing walls, beams, columns, footings and foundation, floor framing)</li><li>Administered on the home’s own record: claims, the Coverage answer at filing, the visit chain, the final walk and the Year-1 Closeout</li></ul><span class="wa-price">Included with the home — no separate price</span></div></div><h3>Standard plans — through a warranty partner</h3><p><small>Partner administrator to be announced. Annual plans for the systems and appliances the builder warranty does not reach. They are not on sale yet — picking one today records your interest only.</small></p><div class="wa-pkgs"><div class="wa-pkg"><h3>Systems</h3><small>Annual plan · partner-backed</small><ul><li>The home’s major systems: heating and air conditioning, electrical system, plumbing system and water heater</li><li>Ductwork and plumbing stoppages</li><li>Claims run on this same desk — filed on the record, answered by Coverage, dispatched to a plugged-in trade</li></ul><span class="wa-price">Price to be set — not published</span></div><div class="wa-pkg"><h3>Appliances</h3><small>Annual plan · partner-backed</small><ul><li>Kitchen: refrigerator, oven, range and cooktop, dishwasher, built-in microwave, garbage disposal</li><li>Laundry: clothes washer and clothes dryer</li><li>Garage door opener, ceiling and exhaust fans</li></ul><span class="wa-price">Price to be set — not published</span></div><div class="wa-pkg"><h3>Everything</h3><small>Annual plan · partner-backed</small><ul><li>Everything in Systems and Appliances</li><li>Electronics cover: televisions and home electronics</li><li>Roof-leak repairs, plus the add-on shelf (pool and spa, well pump, septic) as the partner offers them</li></ul><span class="wa-price">Price to be set — not published</span></div></div></section>
         <section class="band" id="how"><h2 class="band-h">How a claim runs</h2><div class="points"><div class="point"><h3>1. Intake — start with photos</h3><p>The homeowner photographs the problem and picks the product from the home’s own record — the system, its maker and its serial are already there, never re-typed. Guided troubleshooting runs first; when it fixes the problem, the claim closes as a service note, not a dispatch.</p></div><div class="point"><h3>2. Coverage — checked at creation</h3><p>The entitlement check fires the moment the claim exists: the program’s terms, the manufacturer overlap, and a check that the same problem is not already open. The recommendation is written on the claim with its reasons, and the builder decides.</p></div><div class="point"><h3>3. Service Desk — the visit chain</h3><p>An approved claim is dispatched to a plugged-in trade that actually offers the service, and a visit is booked on the home’s service calendar — the same calendar that carries its maintenance, its walks and its coverage expiries.</p></div><div class="point"><h3>4. Verified, then closed</h3><p>Work closes only when the homeowner verifies it. At the end of year one, the final warranty walk — scheduled at 11.5 months from closing — and the Year-1 Closeout package gather the whole year: every claim, its outcome, and the coverages as they stand.</p></div></div></section>
         <section class="band" id="desk"><h2 class="band-h">The desk — Intake, Coverage, Service Desk</h2><p class="lede">This is the desk itself, not a picture of it. Sign in and your homes are here: every claim with the Coverage answer it got the moment it was filed, the visit chains step by step, the waiting queue, and the final walk. File a claim from the desk and the answer comes back on the claim — checked before anything is dispatched, because that order is the product.</p><div id="wdApp"><p class="lede">Loading the desk…</p></div></section>
         <section class="band" id="never"><h2 class="band-h">What it never does</h2><div class="points"><div class="point"><h3>It never dispatches before Coverage</h3><p>No trade is sent on a claim whose coverage has not been checked. The check fires the moment the claim exists — before any dispatch, every time.</p></div><div class="point"><h3>It never decides for the builder</h3><p>Coverage explains itself and recommends. The builder decides, and the decision of record is the builder’s, written on the claim.</p></div><div class="point"><h3>It never publishes prices</h3><p>Trades price their own work; the platform states only its mechanics — paid service splits at the click — and no company’s numbers.</p></div><div class="point"><h3>It never erases the record</h3><p>Claims, visits and verdicts stay on the Home Record for the life of the home. A cancelled visit shows as cancelled — with the backfill it triggered beside it.</p></div></div></section>
         <section class="band" id="visit"><h2 class="band-h">The visit, step by step</h2><p class="lede catalog-lede">Every visit runs the same chain, and every step is written to the Home Record: booked → a reminder the day before → the trade’s “on my way” → work started → work completed with photo evidence → the homeowner’s verification → the homeowner’s review. If a visit is cancelled, the freed slot is offered automatically to the next waiting claim — and the homeowner who lost their slot is rebooked first. A chain that stops moving is flagged on the platform’s standing rule: 15 days a flag, 30 a problem, 45 treated as abandoned.</p><div class="catalog">${wa.items.map(([h, p]) => `<div class="cat-item"><h3>${esc(h)}</h3><p>${esc(p)}</p></div>`).join('')}</div></section>
         <section class="band" id="builders"><h2 class="band-h">For builders</h2><p class="lede">Your program, your trades, your decisions. Load the home once — products, the 1-2-10 program, both walks — and the desk runs on it: claims arrive with their coverage already explained, your trades plug in under their own signed contracts, and paid service work splits at the click, the platform taking its standing one-third under the trade’s contract. Prices are each company’s own; the platform publishes none. What the configuration leaves open stays yours to set: how coverage is administered, whether any claim auto-approves, what counts as an emergency — the defaults keep every decision with you.</p><p><a class="btn pri" href="/app">Login to the desk</a></p></section>
         <section class="band" id="reviews"><h2 class="band-h">Reviews</h2><p class="lede">No service reviews yet — honestly. The first homes on the platform are still inside their first year, and a review here will only ever be one a homeowner left at the end of a verified visit, named with the home’s record behind it. There is nothing truthful to quote yet, so this section quotes nothing.</p></section>
         <section class="band" id="resources"><h2 class="band-h">Resources</h2><div class="points"><div class="point"><h3><a href="/app">Your home’s record</a></h3><p>Sign in to file a claim with photos, follow its coverage answer, and verify the finished work.</p></div><div class="point"><h3><a href="#desk">The desk, on this page</a></h3><p>Sign in above and the desk opens right here — your claims, their Coverage answers, and the visit chains on the record.</p></div><div class="point"><h3><a href="/smart-land">Smart Land</a></h3><p>Where every home here begins: the parcel, its rules, and the record the warranty later lives on.</p></div><div class="point"><h3><a href="/contact">Talk to the team</a></h3><p>Questions about a claim, a program, or loading your homes — straight to the team.</p></div></div></section>
         <section class="band" id="company"><h2 class="band-h">Company</h2><p class="lede">Warranty &amp; Service is the lifetime plug of BuildToKey — the platform whose homes carry their records here for life. One homeowner entry at the front door carries through land, design, lending, the build, and this: the home’s record for life.</p><p class="lede">BuildToKey<br>4211 W Waters Ave Ste A<br>Tampa, FL 33614</p><p><a class="btn pri" href="/app">Login</a> <a class="btn" href="#request">Request service</a></p></section>
         <section class="band" id="request"><h2 class="band-h">Request service</h2><p class="lede">If your home is on BuildToKey, the fastest door is your own record: <a href="/app">login</a> and file the claim there — it opens on the home, with its coverage checked the moment it lands. If your home is not on the platform yet, tell us here and a person follows up.</p>${leadForm('svc', false, 'Tell us what is wrong — the system, when it started, what you see…')}</section>
         <section class="band"><h2 class="band-h">The whole platform</h2>${areaTiles}</section>`;
  } else if (page === 'build') {
    // Build standalone (Miguel, Dec 2 2026 — page-by-page build, page 1):
    // the build-operations home at its own route — own sub-navigation, own
    // hero, and the working board in the page: sign in and you land on the
    // board. The board runs the four proven lanes over the platform's own
    // records (work orders, purchase orders, bills, change orders) and each
    // job opens its one record — Detail / Schedule / Orders / Inspections &
    // Repairs / Documents / Money / History. The /build tab keeps its place
    // in the tab strip; this standalone is the Build space itself. Sources:
    // SupplyPro's lane flow and one-record discipline, Buildertrend's
    // template schedule + baseline slip, NewStar's frozen anchor and
    // one-record-per-lot, Procore's change-event pipeline.
    // Public front (CORRECTED Dec 3 2026, 2:25 AM — Miguel, with his
    // screenshot of the split-hero fill: "This is not what we agreed — get
    // the one we approved"): the front IS the approved SupplyPro-model
    // working home (mockup build-front-page-layout.html, approved by Miguel
    // 1:06 AM — "That's the build layout"), full width: sub-bar, left rail
    // (Quick Links · Job Search by address · Document Management ·
    // Training & Help), center Current Activity + Inspections — Repair
    // Alerts table, right Alerts (Stall Watch · Needs an Answer · Money) +
    // The Suite, and the 7 Day Forecast — Tampa strip across the bottom.
    // The panels mirror the signed-in working home (homeHtml) panel for
    // panel; signed out, every count shows the working home's own honest
    // dash — the counts are the signed-in user's own and are never sampled.
    // The 2:07 AM split-hero front fill is gone. The signed-in board
    // (bdApp) and its working home are untouched.
    const ba = AREAS.find((x) => x.key === 'build')!;
    pageTitle = `Build — ${cfg.brand}`;
    pageDesc = 'BuildToKey Build: the build-operations home — every job in four lanes (Received, To Do, Pending Approval, Complete), the whole-job schedule with its baseline, inspections and repairs, and the money tied to the penny, all on the one record the lot started.';
    pageUrl = 'https://buildtokey.com/build';
    body = `<div class="sa-subnav"><a class="sa-brand" href="/"><img class="sa-logo" src="/assets/buildtokey-logo.jpg" alt="BuildToKey — one circle: Land, Lending, Design, Build and Warranty around the Brain">Build<small>by BuildToKey</small></a><span class="sa-links"><a href="#home">Working Home</a><a href="#board">The Board</a><a href="#lanes">The Lanes</a><a href="#how">How a job runs</a><a href="#never">What it never does</a><a href="#platform">Platform</a><a href="#company">Company</a></span><span class="sa-doors"><a class="btn" href="/app">Welcome Hub</a> <a class="btn pri" href="#board">Open the board</a></span></div>
         <section class="band bd-front" id="home"><p class="kicker">Build · the build-operations home</p><h1 class="bd-front-h">Every job, run in the open — on one verified record.</h1><p class="lede" style="max-width:78ch">The Build working home — the panels the board runs on, laid out the way the work is. Every job runs in four lanes — Received, To Do, Pending Approval, Complete — and every job opens one record: its detail, its whole schedule, its orders, its inspections and repairs, its documents, its money and its full history. The counts on this page are live from your own jobs — sign in and every panel reads your record. Nothing here is a sample.</p><div class="bd-subbar"><span class="bd-sub on">Home</span><a class="bd-sub" href="#board">Board</a><a class="bd-sub" href="#board">Schedule</a><a class="bd-sub" href="#board">Inspections</a><a class="bd-sub" href="#board">Reports</a><a class="bd-sub" href="#board">Manager</a><a class="bd-sub" href="#board">Dashboard</a></div><div class="bd-home"><div><div class="bd-panel"><h4>Quick Links</h4><a class="bd-ql" href="#board">My Jobs</a><a class="bd-ql" href="#board">Job Search</a><a class="bd-ql" href="#board">To Do Calendar</a><a class="bd-ql" href="/app">Trade Finder</a><a class="bd-ql" href="/app">My Profile</a></div><div class="bd-panel"><h4>Job Search</h4><form id="bdFrontSearch" class="bd-row"><input id="bdFrontQ" type="search" placeholder="Job address…" style="flex:1 1 140px"><button class="btn pri" type="submit">Search</button></form><p><small>Opens the job on its one record.</small></p></div><div class="bd-panel"><h4>Document Management</h4><a class="bd-ql" href="#board">View Job Documents</a><a class="bd-ql" href="#board">New Documents List</a><a class="bd-ql" href="#board">My Documents</a></div><div class="bd-panel"><h4>Training &amp; Help</h4><a class="bd-ql" href="#how">Training Videos</a><a class="bd-ql" href="#how">Documentation</a><a class="bd-ql" href="/app">Talk to Your AI Agent</a></div></div><div><div class="bd-panel"><h4>Current Activity</h4><div class="bd-line"><span>Schedule Items Due Today</span><span class="bd-hn"><b>—</b></span></div><div class="bd-line"><span>Newly Assigned</span><span class="bd-hn"><b>—</b></span></div><div class="bd-line"><span>To Do</span><span class="bd-hn"><b>—</b></span></div><div class="bd-line"><span>Pending Verification</span><span class="bd-hn"><b>—</b></span></div><div class="bd-line"><span>Completed</span><span class="bd-hn"><b>—</b></span></div><div class="bd-line"><span>Draws Pending</span><span class="bd-hn"><b>—</b></span></div><div class="bd-line"><span>Future Work Next 10 Days</span><span class="bd-hn"><b>—</b></span></div><div class="bd-line"><span>Future Work Next 30 Days</span><span class="bd-hn"><b>—</b></span></div><div class="bd-line"><span>Pending Reschedules</span><span class="bd-hn"><b>—</b></span></div><div class="bd-line"><span>Pending Change Orders</span><span class="bd-hn"><b>—</b></span></div><div class="bd-line"><span>Open Purchase Orders</span><span class="bd-hn"><b>—</b></span></div><div class="bd-line"><span>Inspections This Week</span><span class="bd-hn"><b>—</b></span></div><p><small>Live counts from your jobs — sign in and every line reads your record. A dash is the honest state: the count is yours, on your jobs, and it is never a sample number.</small></p></div><div class="bd-panel"><h4>Inspections — Repair Alerts</h4><table class="bd-table"><tr><th></th><th class="n">Critical</th><th class="n">Structural</th><th class="n">Standard</th></tr><tr><td>New</td><td class="n">—</td><td class="n">—</td><td class="n">—</td></tr><tr><td>Update</td><td class="n">—</td><td class="n">—</td><td class="n">—</td></tr><tr><td>Cancelled</td><td class="n">—</td><td class="n">—</td><td class="n">—</td></tr><tr><td>Not Acceptable</td><td class="n">—</td><td class="n">—</td><td class="n">—</td></tr></table><p><small>Every inspection on every job, counted once — grouped by what the inspection is (life-safety and final gates read as Critical, structure as Structural, the rest Standard) and where it stands: New (no result yet), Update (a result recorded), Cancelled (the city does not require it), Not Acceptable (failed). Sign in and the table reads your jobs.</small></p></div></div><div><div class="bd-panel"><h4>Alerts — Stall Watch</h4><div class="bd-line"><span>Stalled 15 Days</span><span class="bd-hn"><b>—</b></span></div><div class="bd-line"><span>Escalated 30 Days</span><span class="bd-hn"><b>—</b></span></div><div class="bd-line"><span>Critical 45 Days</span><span class="bd-hn"><b>—</b></span></div><p><small>The stall watch runs on the Brain — its findings are visible to platform admins.</small></p></div><div class="bd-panel"><h4>Alerts — Needs an Answer</h4><div class="bd-line"><span>Change Orders Waiting</span><span class="bd-hn"><b>—</b></span></div><div class="bd-line"><span>Unread Hub Messages</span><span class="bd-hn"><b>—</b></span></div><div class="bd-line"><span>Proof Awaiting Review</span><span class="bd-hn"><b>—</b></span></div><div class="bd-line"><span>Punch Items Open</span><span class="bd-hn"><b>—</b></span></div><div class="bd-line"><span>Defect Notes Unread</span><span class="bd-hn"><b>—</b></span></div></div><div class="bd-panel"><h4>Alerts — Money</h4><div class="bd-line"><span>Payments Awaiting Approval</span><span class="bd-hn"><b>—</b></span></div><div class="bd-line"><span>Payments Approved — Awaiting Payment</span><span class="bd-hn"><b>—</b></span></div><div class="bd-line"><span>Payments Issued</span><span class="bd-hn"><b>—</b></span></div><div class="bd-line"><span>Inspections Failed</span><span class="bd-hn"><b>—</b></span></div></div><div class="bd-panel"><h4>The Suite — On This Page</h4><a class="bd-ql" href="#board">Schedule + Templates</a><a class="bd-ql" href="#board">Verified Progress + Pay Loop</a><a class="bd-ql" href="#board">Draws + Lender Proof</a><a class="bd-ql" href="#board">Documents + Versions</a><a class="bd-ql" href="#board">Daily Logs + Job Walks</a><a class="bd-ql" href="#board">Sub Assignments + Field</a></div></div><div class="bd-panel bd-fore"><h4>7 Day Forecast — Tampa, FL</h4><p>Forecast not connected yet — no live weather feed is wired to Build, so this panel shows no invented weather. The daily log records the day’s weather on site; the strip lights up when a real feed is connected.</p></div></div><div class="bd-front-photo" style="background-image:url('${ba.img}')" role="img" aria-label="Framing going up on a BuildToKey job site"><span class="bd-front-cap">Framing going up on a BuildToKey job — every stage proven on site, on the record.</span></div><div class="bd-news"><div><h4>One job, one record</h4><p>Detail, schedule, orders, inspections, documents, money and history — nothing lives anywhere else.</p></div><div><h4>Verified % runs the pay loop</h4><p>Progress is checked against the model before the walls close — and it is the only number payment reads.</p></div></div><p style="margin-top:16px"><a class="btn pri" href="#board">Open the board</a> <a class="btn" href="/app">Welcome Hub</a></p></section>
         <section class="band" id="board"><h2 class="band-h">The board</h2><div id="bdApp"><p class="lede">Loading the board…</p></div></section>
         <section class="band" id="lanes"><h2 class="band-h">The board's four lanes</h2><p class="lede">Every piece of work on every job sits in exactly one lane — and a lane only changes when the record says so. This is the board the sign-in doors above open onto.</p><div class="points"><div class="point"><span class="bd-lane-no">Lane 1</span><h3>Received</h3><p>Work the moment it is issued: a work order to a trade, a purchase order from the takeoff. It waits here until the other side accepts it — nothing is ever accepted on anyone's behalf.</p></div><div class="point"><span class="bd-lane-no">Lane 2</span><h3>To Do</h3><p>Accepted work, scheduled against the whole-job plan: stages from Foundation to QA / Complete, from the builder's own templates, with the baseline kept — so a slip shows as a number of workdays, not a surprise at the end.</p></div><div class="point"><span class="bd-lane-no">Lane 3</span><h3>Pending Approval</h3><p>Work that is done — or proposed — and waiting on an answer: an item awaiting verification, a bill waiting for the owner's approval, a change order running its approval chain. It waits in the open, never in someone's inbox.</p></div><div class="point"><span class="bd-lane-no">Lane 4</span><h3>Complete</h3><p>Verified and closed: proof locked to the lot, the inspection passed, payment issued with its invoice and reference on the record. Complete is a verdict, not a hope.</p></div></div></section>
         <section class="band" id="how"><h2 class="band-h">How a job runs</h2><div class="points"><div class="point"><h3>1. Day 0 — the permit issues</h3><p>The permit stage hands over a locked record: permitted square footage locked, the reference set sealed, the budget anchor already frozen at loan approval plus lot purchase. Build starts from that record — never from a re-typed copy.</p></div><div class="point"><h3>2. Work is issued and scheduled</h3><p>Orders come off the job's priced takeoff and land in Received; accepted work is scheduled from the builder's own templates on workdays, baseline kept, so every slip reads as a number of workdays.</p></div><div class="point"><h3>3. Proof moves the job</h3><p>Crews check work with photos locked to the lot and the permit, and a second person verifies. Verified progress recomputes the schedule, messages the affected trades, and is the only thing that moves a draw.</p></div><div class="point"><h3>4. Inspections close it out</h3><p>City inspections gate the stages; the Certificate of Occupancy lands on the record, the final 5% releases, and the finished job freezes its real cost per square foot for the next estimate.</p></div></div></section>
         <section class="band" id="never"><h2 class="band-h">What Build never does</h2><div class="points"><div class="point"><h3>It never moves money on a promise</h3><p>Draws and payments follow verified work only. The verified percent complete is the one number the pay loop reads — a photo, a phone call or a promise moves nothing.</p></div><div class="point"><h3>It never edits the frozen record</h3><p>The register and the anchor never edit. A change arrives as a change order and is approved before the work is done — work done first is not payable after the fact.</p></div><div class="point"><h3>It never guesses a number</h3><p>Durations come from the builder's own templates and prices from the builder's own cost book. A missing duration or price stays missing, in the open — the platform never fills one in.</p></div><div class="point"><h3>It never accepts on anyone's behalf</h3><p>Work is accepted by the side doing it and proof is approved by a second person. A cancelled or failed item stays on the record as what it was — nothing is quietly rewritten.</p></div></div></section>
         <section class="band" id="platform"><h2 class="band-h">One record, start to finish</h2><div class="points">${ba.points.map(([h, p]) => `<div class="point"><h3>${esc(h)}</h3><p>${esc(p)}</p></div>`).join('')}</div></section>
         <section class="band"><h2 class="band-h">Everything in Build</h2><p class="lede catalog-lede">The real tools on the board — the catalog grows as builders load their own templates, checklists and cost books.</p><div class="catalog">${ba.items.map(([h, p]) => `<div class="cat-item"><h3>${esc(h)}</h3><p>${esc(p)}</p></div>`).join('')}</div></section>
         <section class="band" id="company"><h2 class="band-h">Company</h2><p class="lede">Build is the construction plug of BuildToKey — one platform from land to key: Smart Land checks the lot, the studio designs on it, lending plugs in, the build runs here on the same record, and Warranty &amp; Service keeps the home's record for life.</p><p class="lede">BuildToKey<br>4211 W Waters Ave Ste A<br>Tampa, FL 33614</p><p><a class="btn pri" href="#board">Open the board</a> <a class="btn" href="/app">Welcome Hub</a></p></section>
         <section class="band" id="next"><h2 class="band-h">The journey — and the next stop</h2><p class="lede">Build is the sixth stop. Everything the build proves flows forward into the books: the same record, the same lines, now as money.</p><div class="bd-rail"><a class="bd-stop" href="/welcome">Welcome Hub<small>the front door</small></a><a class="bd-stop" href="/land">Smart Land<small>the lot, checked with sources</small></a><a class="bd-stop" href="/design">Studio Design<small>the house, designed on the lot</small></a><a class="bd-stop" href="/lending">Lending Hub<small>the loan, on the record</small></a><a class="bd-stop" href="/permitting">Permitting<small>sequence, permits, draws</small></a><span class="bd-stop on">Build<small>you are here — the job, run in the open</small></span><a class="bd-stop" href="/cfo">Your Personal CFO<small>every dollar, in the open</small></a><a class="bd-stop" href="/warranty-service">Warranty &amp; Service<small>the desk after the keys</small></a><a class="bd-stop" href="/home-record">Home Record<small>the home's record for life</small></a></div><p class="lede" style="margin-top:16px"><strong>Next stop: Your Personal CFO.</strong> The verified build becomes the books — job cost against the approved lines, every bill in its queue, the ledger underneath — on the same record, with nothing re-typed.</p><p><a class="btn pri" href="/cfo">Continue to Your Personal CFO</a> <a class="btn" href="/app">Welcome Hub</a></p></section>
         <section class="band"><h2 class="band-h">The whole platform</h2>${areaTiles}</section>`;
  } else if (page === 'cfo') {
    // Your Personal CFO standalone (Miguel, Dec 2 2026 — page-by-page
    // build, page 5): the books as their own company-pattern page, the
    // QuickBooks benchmark shape — overview across jobs, job cost against
    // the approved lines, the bills queue, and the ledger itself (trial
    // balance + journal) — over module 27's double-entry accounting. The
    // five budget generations and the frozen lot anchor are the spine's;
    // extra money enters only through an approved change order (a variance
    // purchase order), never by editing a number. The tab strip points
    // here (AREAS path '/cfo') and the old /accounting address 301-redirects
    // here — Miguel caught the tab still landing on the old page the night
    // this standalone shipped (Dec 2 2026) and ordered the fix on the spot.
    const ca = AREAS.find((x) => x.key === 'accounting')!;
    pageTitle = `Your Personal CFO — ${cfg.brand}`;
    pageDesc = 'BuildToKey Your Personal CFO: the books on the same record as the build — job cost against the lines the buyer approved, bills in one queue, and a double-entry ledger that balances, with every price change kept as append-only history.';
    pageUrl = 'https://buildtokey.com/cfo';
    body = `<div class="subnav"><a class="brand" href="/"><img class="brand-logo" src="/assets/buildtokey-logo.jpg" alt="BuildToKey"></a><span class="subnav-links"><a href="#books">The Books</a><a href="#how">How it works</a><a href="#company">Company</a></span><span class="subnav-tag">Personal CFO</span></div>
<div class="cf3-wrap">
<section class="cf3-hero">
<span class="cf3-pill">Personal CFO · The Books</span>
<h1>Every dollar on the job.<br><em>Accounted for.</em></h1>
<p class="cf3-sub">Job cost, bills and lender draws kept in one set of books — balanced to the penny, and open to you any time.</p>
<p class="cf3-cta"><a class="cf3-btn" href="#books">Open your books</a></p>
<div class="cf3-visual" aria-label="An invoice matched to its purchase order">
<div class="cf3-vhead"><span class="cf3-vbrand">BuildToKey <span>· Personal CFO</span></span><span class="cf3-vsample">Sample documents</span></div>
<div class="cf3-docs">
<div class="cf3-doc"><h4>INVOICE</h4><p>Supplier invoice</p><div class="cf3-bar l"></div><div class="cf3-bar m"></div><div class="cf3-bar s"></div><div class="cf3-bar m"></div></div>
<div class="cf3-doc"><h4>PURCHASE ORDER</h4><p>Builder purchase order</p><div class="cf3-bar l"></div><div class="cf3-bar m"></div><div class="cf3-bar s"></div><div class="cf3-bar m"></div></div>
</div>
<div class="cf3-match"><span class="ck">✓</span><div><b>Matched — invoice to purchase order</b><small>Same job · same record · ready for the draw</small></div></div>
</div>
<div class="cf3-cardrow">
<div class="cf3-card" aria-label="The BuildToKey program card — a visual of the one card the job's money runs on">
<div><div class="cf3-cardbrand">BuildTo<span>Key</span></div><span class="cf3-cardtag">Program visual</span><div class="cf3-chip"></div><div class="cf3-cardnum">•••• •••• •••• 1000</div></div>
<div class="cf3-cardfoot"><span>Cardholder<b>Your project</b></span><span>Program<b>Personal CFO</b></span></div>
</div>
<div class="cf3-cardcap"><h3>One record for every dollar</h3><p>Field spending, receipts and lender draws land on the same record these books are kept from — nothing lives in a shoebox, a text thread or a spreadsheet on the side.</p></div>
</div>
</section>
<div class="cf3-ticker" aria-hidden="true"><div class="cf2-track">
<div class="cf3-tset"><span class="cf3-titem"><i>✓</i> Bill approved and posted</span><span class="cf3-titem"><i>✓</i> Invoice matched to its PO</span><span class="cf3-titem"><i>✓</i> Ledger balanced to the penny</span><span class="cf3-titem"><i>✓</i> Draw package assembled</span><span class="cf3-titem"><i>✓</i> Job cost updated from the field</span><span class="cf3-titem"><i>✓</i> Receipt filed to the job</span><span class="cf3-titem"><i>✓</i> Month-end close checked</span></div>
<div class="cf3-tset"><span class="cf3-titem"><i>✓</i> Bill approved and posted</span><span class="cf3-titem"><i>✓</i> Invoice matched to its PO</span><span class="cf3-titem"><i>✓</i> Ledger balanced to the penny</span><span class="cf3-titem"><i>✓</i> Draw package assembled</span><span class="cf3-titem"><i>✓</i> Job cost updated from the field</span><span class="cf3-titem"><i>✓</i> Receipt filed to the job</span><span class="cf3-titem"><i>✓</i> Month-end close checked</span></div>
</div></div>
<div class="cf3-logos"><p>One platform for the whole group</p><div class="cf3-co"><span>Coastal Pointe <i>Homes</i></span><span>ABC X <i>Construction</i></span><span>Data Is Money <i>AI</i></span><span>Halcyon-P <i>Technologies</i></span><span>AeroQuiet <i>Systems</i></span><span>Majestic <i>Global Group</i></span><span>Ever <i>Assist</i></span><span>Horizon <i>Travel Group</i></span></div></div>
<section class="cf3-sec" id="books">
<h2>The Books</h2>
<p class="lede2">One ledger for the whole job. Sign in and it is your real books — your jobs, your bills, your draws.</p>
<div class="cf3-rows">
<div class="cf3-row"><span class="n">01</span><h3>Job cost</h3><p>Every cost lands on the job and the budget line it belongs to — committed, billed and paid, side by side.</p></div>
<div class="cf3-row"><span class="n">02</span><h3>Bills queue</h3><p>Bills wait for your word: approve, pay, or void. Nothing moves money on its own.</p></div>
<div class="cf3-row"><span class="n">03</span><h3>Lender draws</h3><p>Draws assemble themselves from the record — invoices matched to purchase orders, ready to send.</p></div>
</div>
<div id="cfApp"></div>
</section>
<section class="cf3-sec" id="how">
<h2>How the money is kept</h2>
<div class="cf3-rules">
<div class="cf3-rule"><span class="ck">✓</span><div><b>Append-only</b><span>Entries are never edited or deleted — corrections are new entries, so the trail never breaks.</span></div></div>
<div class="cf3-rule"><span class="ck">✓</span><div><b>Balanced, always</b><span>Every entry debits and credits the same amount. If it does not balance, it does not post.</span></div></div>
<div class="cf3-rule"><span class="ck">✓</span><div><b>Tied to the build</b><span>Each dollar hangs on the same record as the land, the plans and the schedule.</span></div></div>
<div class="cf3-rule"><span class="ck">✓</span><div><b>Open to the homeowner</b><span>Totals any time, in plain language. The lender sees every line item.</span></div></div>
</div>
</section>
<section class="cf3-sec" id="company">
<h2>Company</h2>
<p class="lede2">BuildToKey — one platform from land to keys. 4211 W Waters Ave Ste A, Tampa, FL 33614.</p>
</section>
<div class="cf3-cta-band">
<h2>Your money, on the record.</h2>
<p>One set of books for the whole build — kept the way an accountant would, open the way a homeowner deserves.</p>
<a class="cf3-btn" href="#books">Open your books</a>
</div>
</div>
${areaTiles}`;
  } else if (page === 'homerecord') {
    // Home Record standalone (Miguel, Dec 3 2026 — page-by-page build,
    // the ninth and last stop): the home's lifetime file as its own
    // company-pattern page, over module 19's record — born complete at
    // approval, fed by every hub through the one project record, sealed
    // in a tamper-evident chain, and transferred with the house at sale.
    // Template per the two-doors-one-core spec: hero with the hub's one
    // action, how it flows in four steps, the working panel (the record
    // itself, signed in), what it never does, and the next stop on the
    // journey rail. The homeowner's money renders as totals only — the
    // aggregate behind the panel carries no line items for any role.
    pageTitle = `Home Record — ${cfg.brand}`;
    pageDesc = 'The BuildToKey Home Record: the home’s lifetime file — the lot, the design, the permits, the verified build, the money as totals, the warranty chapter and the documents, in one tamper-evident record that belongs to the house and transfers at sale.';
    pageUrl = 'https://buildtokey.com/home-record';
    body = `<div class="sa-subnav"><a class="sa-brand" href="/"><img class="sa-logo" src="/assets/buildtokey-logo.jpg" alt="BuildToKey — one circle: Land, Lending, Design, Build and Warranty around the Brain">Home Record<small>by BuildToKey</small></a><span class="sa-links"><a href="#record">Your record</a><a href="#how">How it flows</a><a href="#chapters">The chapters</a><a href="#never">What it never does</a><a href="#maintenance">Maintenance</a><a href="#admin">For builders &amp; staff</a><a href="#next">The journey</a></span><span class="sa-doors"><a class="btn" href="/app">Login</a> <a class="btn pri" href="#record">Open your record</a></span></div>
         <section class="hero area-hero" style="background:linear-gradient(135deg,#5E7183,#0e7c86)"><h1>The home’s whole story, in one record, for life.</h1><p>Every BuildToKey home is born with its record: the lot it stands on, the design that was approved, the permits, the verified build, the draws, the warranty — and everything that happens after move-in, written into the same file, in order, forever. The record belongs to the house. When the house sells, the record goes with it.</p><p><a class="btn light" href="#record">Open your record</a> <a class="btn light-ghost" href="/app">Login</a></p></section>
         <div class="hr-status"><span class="hr-chip">Born at approval</span><span class="hr-chip">Append-only — nothing is ever edited or deleted</span><span class="hr-chip">Tamper-evident chain</span><span class="hr-chip">Money shown as totals only</span><span class="hr-chip">Transfers with the house</span></div>
         <section class="band" id="how"><h2 class="band-h">How it flows</h2><div class="points"><div class="point"><h3>1. Born complete</h3><p>The record opens the moment a project is approved — with the priced configuration, the lot, and the plan already inside it. A home that already exists can be claimed against the county’s parcel records instead, and starts its record from there.</p></div><div class="point"><h3>2. Every hub writes to it</h3><p>Land, design, lending, permitting, the build, the books and warranty never call each other — each publishes its events, and the record is where they land: a passed inspection, a draw issued, a claim filed, a visit verified.</p></div><div class="point"><h3>3. Sealed as it grows</h3><p>Every event is chained to the one before it. Anyone with the record can verify the chain and see that nothing was rewritten after the fact — the file a buyer, a lender or an insurer reads is the file that actually happened.</p></div><div class="point"><h3>4. It goes with the house</h3><p>At sale, the owner hands the record to the buyer — the whole verified history, with no owner’s identity in the resale report. The house keeps its memory; the people change.</p></div></div></section>
         <section class="band" id="record"><h2 class="band-h">Your record</h2><p class="lede">This is the record itself, not a picture of it. Sign in and your homes are here — every chapter, the event timeline, the documents, and the conversation with your builder, all on the one file.</p><div id="hrApp"><p class="lede">Loading your record…</p></div></section>
         <section class="band" id="chapters"><h2 class="band-h">The chapters</h2><p class="lede catalog-lede">Nine chapters, one per stop of the journey — each written by its own hub, all read from the same record.</p><div class="catalog"><div class="cat-item"><h3>Land</h3><p>The parcel, its area, and the county source every fact came from.</p></div><div class="cat-item"><h3>Design</h3><p>The priced configuration and the current design model — the house as approved.</p></div><div class="cat-item"><h3>Lending</h3><p>The loan’s milestones on the record: approval, and every draw package issued against verified work.</p></div><div class="cat-item"><h3>Permitting</h3><p>The sealed permit package and Day 0 — the day the permit issued.</p></div><div class="cat-item"><h3>Build</h3><p>The verified percentage, the draws, the Certificate of Occupancy and the close-out.</p></div><div class="cat-item"><h3>Money — totals only</h3><p>The homeowner’s view: the original total, the draws, the costs you logged. Totals — never the line items; those are the lender’s view.</p></div><div class="cat-item"><h3>Warranty</h3><p>The program, its coverages and their end dates, every claim and its Coverage answer, the package pick, the final walk — living inside this record, worked from the Warranty Desk.</p></div><div class="cat-item"><h3>Documents</h3><p>Every document pinned to a record event, plus the working files in the vault — counted honestly; a document that is not here is not claimed to be.</p></div><div class="cat-item"><h3>Maintenance</h3><p>The home’s products and their care calendar, the services logged against them, and the care plans on file.</p></div></div></section>
         <section class="band" id="never"><h2 class="band-h">What it never does</h2><div class="points"><div class="point"><h3>Never rewrites history</h3><p>Events are append-only and hash-chained. A correction is a new event that says what it corrects — the original stays, and the chain proves it.</p></div><div class="point"><h3>Never shows the homeowner line items</h3><p>Money on this record is totals only — for every role that opens this page. The line-by-line budget is the lender’s view, and it lives in the Lending Hub, not here.</p></div><div class="point"><h3>Never sells the owner</h3><p>The resale report carries the home’s verified history and no owner’s identity. The record is the house’s — it is never a mailing list.</p></div><div class="point"><h3>Never invents</h3><p>No document, vendor, price or event appears here that is not behind it in the record. A chapter with nothing in it yet says exactly that.</p></div></div></section>
         <section class="band" id="maintenance"><h2 class="band-h">Maintenance — the next chapter</h2><p class="lede">Warranty is the first years; maintenance is the rest of the home’s life. The record already carries the calendar: every product with its care routine, the services logged as they happen, and any care plan on file with its company named from the record itself. The direction from here is a maintenance marketplace inside the record — plugged-in local companies, booked from the home’s own calendar, the work written back as verified events, and the payment split at the click. It opens with real companies under real contracts; until then, this chapter shows only what is actually on your record — no invented vendors, no invented prices.</p><p><a class="btn pri" href="#record">See your maintenance chapter</a></p></section>
         <section class="band" id="admin"><h2 class="band-h">For builders &amp; staff — the record’s admin</h2><p class="lede">Every hub has its own back page, and this is the Home Record’s: sign in as the builder and the panel above becomes the admin — every home on your record with its completeness chapter by chapter, the chain’s verdict, the vault’s state, open claims, and the hub conversation’s pulse. Paperwork, document checks and talking to the homeowner all happen through the hub, on the same record the homeowner reads.</p><p><a class="btn pri" href="#record">Open the admin</a> <a class="btn" href="/warranty-service">The Warranty Desk</a></p></section>
         <section class="band" id="next"><h2 class="band-h">The journey — and the next stop</h2><p class="lede">The Home Record is the ninth and last stop: everything before it flows into it. From here the living chapter is Warranty &amp; Service — claims, visits and care, worked on this same record — and the Welcome Hub is where the next home begins.</p><div class="hr-rail"><span class="hr-stop">1 · Welcome Hub</span><span class="hr-stop">2 · Smart Land</span><span class="hr-stop">3 · Lending</span><span class="hr-stop">4 · Design</span><span class="hr-stop">5 · Permitting</span><span class="hr-stop">6 · Build</span><span class="hr-stop">7 · Your Personal CFO</span><span class="hr-stop">8 · Warranty &amp; Service</span><span class="hr-stop on">9 · Home Record — you are here</span></div><p><a class="btn pri" href="/warranty-service">Next stop: Warranty &amp; Service</a> <a class="btn" href="/app">Welcome Hub</a></p></section>
         <section class="band" id="company"><h2 class="band-h">Company</h2><p class="lede">The Home Record is the lifetime plug of BuildToKey — one platform from land to key, and then for the life of the home. One homeowner entry at the front door carries through land, design, lending, the build, the books and warranty — and lands here, in the record that outlives every one of them.</p><p class="lede">BuildToKey<br>4211 W Waters Ave Ste A<br>Tampa, FL 33614</p><p><a class="btn pri" href="#record">Open your record</a></p></section>
         <section class="band"><h2 class="band-h">The whole platform</h2>${areaTiles}</section>`;
  } else if (page === 'welcomehub') {
    // The Welcome Hub's own standalone page (Miguel, Dec 3 2026 — the
    // page-by-page build): the front door gets the same treatment as
    // Warranty and the CFO — its own page, its own working panel, its own
    // admin back page — instead of the tab landing on the signed-in shell.
    // The two-doors-one-core template: hero with the hub's one action,
    // three doors, how entry flows in four steps, the working front desk
    // (module 50: door entries signed out, the entrant's entry + thread
    // signed in, the hub's back page for staff), what it never does, and
    // the next stop with the journey rail. The entry flow itself is
    // module 40's, live at /app since Dec 1 — audited for this pass, not
    // rebuilt: Side 1 / Side 2, the budget ranges, personal funds or a
    // loan (never the other word), proof flagged when short, the hard
    // stop and the three preferred lenders when there is no letter.
    // FRONT FILL (Miguel, Dec 3 2026, 1:15 AM — "it just says Welcome
    // Hub and that's it… empty, empty real estate. We need to have a
    // lot of stuff in there"): the bare gradient hero is gone. The hero
    // is now a split — greeting + the one promise on the left, the real
    // circling Brain emblem (Miguel's ruling, Dec 3 2026, 1:44 AM: the
    // static emblem image and the arriving-home photo both come out of
    // the hero's middle — the approved ANIMATED orbiting logo goes in,
    // same canvas as the home page, hubs tappable) with floating
    // record cards on the right — followed by a Start here quick-action
    // row, real photos on the three doors, and a journey photo strip
    // (land → build → keys) ahead of the front desk. Presentation only:
    // the desk, the doors and module 50's behavior are untouched.
    // GLASS PASS (Miguel, Dec 3 2026, 1:28 AM): his uploaded welcome
    // page IS the design direction — glass panels over a deep ground
    // with soft radial glows, a live AI greeting line, big quick-action
    // tiles, a slim status footer — translated into BuildToKey: the
    // page ground deepens to Dusty Blue dark with pale-gold and teal
    // glows (never the upload's violet/blue), the hero and every panel
    // go glass, the greeting line types in BuildToKey's voice, and the
    // status footer carries only public facts (front desk open; the
    // platform promise). None of the upload's copy or internal numbers
    // appear on the public page.
    pageTitle = `Welcome Hub — ${cfg.brand}`;
    pageDesc = 'The front door of BuildToKey: three doors — homeowner, builder, lender — one entry, and every answer carried into Smart Land on the same record.';
    pageUrl = 'https://buildtokey.com/welcome';
    body = `<div class="we-page"><div class="sa-subnav"><a class="sa-brand" href="/"><img class="sa-logo" src="/assets/buildtokey-logo.jpg" alt="BuildToKey — one circle: Land, Lending, Design, Build and Warranty around the Brain">Welcome Hub<small>by BuildToKey</small></a><span class="sa-links"><a href="#doors">The Doors</a><a href="#how">How Entry Flows</a><a href="#desk">The Front Desk</a><a href="#platform">Platform</a><a href="#company">Company</a></span><span class="sa-doors"><a class="btn" href="/lending">Lender? Straight in</a> <a class="btn pri" href="#desk">Start your entry</a></span></div>
         <section class="we-hero"><div><p class="we-kick">Welcome Hub · the front door of BuildToKey</p><h1>Welcome in. <span class="acc">From land to keys,</span> <span class="acc2">one transparency platform.</span></h1><p class="we-greet">This is where every BuildToKey home starts. Homeowner, builder or lender — you enter once, answer once, and the record you start here is the record every hub works on: the land check, the design, the loan, the build, the books, the warranty, and the Home Record for life.</p><p><span class="we-deskline">The front desk below is open — door entries work signed out. Sign in, and your entry and your thread with the team are waiting for you.</span></p><div class="we-aibar"><span class="we-spark">✦</span><span><span id="weAiText"></span><span class="we-caret"></span></span></div><p><a class="btn pri" href="#desk">Start your entry</a> <a class="btn" href="/app">Sign in</a> <a class="btn" href="/lending">I am a lender</a></p></div><div class="we-visual"><div class="emblem"><canvas id="we-brain" aria-label="The BuildToKey Brain — the AI at the center, with Welcome Hub, Smart Land, Design, Lending, Build, CFO, Permitting, Rentals and Warranty orbiting it."></canvas></div><div class="we-float f1"><b>One entry, one record</b><small>Nothing is typed twice — your answers carry into every hub on the same record.</small></div><div class="we-float f2"><b>Three doors</b><small>Homeowner · Builder · Lender — each one opens onto the same record.</small></div><div class="we-float f3"><b>Next stop: Smart Land</b><small>Your entry sets your cap, and Smart Land reads your answers the moment you arrive.</small></div></div></section><script>${BRAIN_EMBLEM_JS}</script><script>BTKBrain(document.getElementById('we-brain'),{hubs:[{name:"Welcome Hub",href:"/welcome"},{name:"Smart Land",href:"/smart-land"},{name:"Design",href:"/design"},{name:"Lending",href:"/lending"},{name:"Build",href:"/build"},{name:"CFO · Accounting",href:"/cfo"},{name:"Permitting",href:"/permitting"},{name:"Rentals",href:"/rentals"},{name:"Warranty",href:"/warranty-service"}],go:h=>location.href=h});</script>
         <section class="band" id="start"><h2 class="band-h">Start here</h2><div class="we-actions"><a class="we-action" href="#desk"><b>Start your entry</b><span>The hub's one action — pick your door at the front desk and answer once.</span></a><a class="we-action" href="/land#check"><b>Check your land</b><span>The lot, checked against the county's own records — zoning, setbacks, flood, with sources named.</span></a><a class="we-action" href="/lending"><b>Straight to lending</b><span>Lenders skip the front desk — one first question, the loan types, draws on verified work.</span></a><a class="we-action" href="/home-record"><b>Open the Home Record</b><span>The home's whole story in one record, for life — the last stop of the journey starts here.</span></a></div></section>
         <section class="band" id="doors"><h2 class="band-h">Three doors. One record.</h2><p class="lede">Three doors only — and each one opens onto the same record, never a separate system.</p><div class="we-doors"><div class="we-door"><img src="/assets/land.jpg" alt="A cleared Florida lot among palms, ready to build on" loading="lazy"><div class="we-doorbody"><h3>Homeowner</h3><p>Have a lot, or looking for one? The entry asks which side you are on, when you want to start — 30, 60 or 90 days — your budget range, and how the build is funded: personal funds or a loan. Your answers carry straight into Smart Land.</p><p><a class="btn pri" href="/app">Enter as a homeowner</a></p></div></div><div class="we-door"><img src="/assets/build.jpg" alt="A BuildToKey home in framing under a Florida sky" loading="lazy"><div class="we-doorbody"><h3>Builder</h3><p>Bring your lots, your jobs and your prices. Your buyers enter here, their entries land on your projects, and the whole platform — land, design, lending, build, books, warranty — runs on the one record you share.</p><p><a class="btn" href="/app">Enter as a builder</a></p></div></div><div class="we-door"><img src="/assets/accounting.jpg" alt="The loan file on a desk — figures and documents on the record" loading="lazy"><div class="we-doorbody"><h3>Lender</h3><p>Lenders do not queue at the front desk — the lender door goes straight to the Lending Hub: one first question, the loan types, and draws that follow verified work on the borrower's own record.</p><p><a class="btn" href="/lending">Straight to the Lending Hub</a></p></div></div></div></section>
         <section class="band" id="how"><h2 class="band-h">How entry flows</h2><div class="points"><div class="point"><h3>1 · Pick your door</h3><p>Homeowner, builder or lender. Lenders route straight to the Lending Hub; homeowners and builders start their entry here.</p></div><div class="point"><h3>2 · Answer the entry</h3><p>Which side you are on — a lot in hand, or still looking — your timing (30, 60 or 90 days), your budget range, and your funding: personal funds or a loan. Looking for a lot? Land and construction budgets are answered separately.</p></div><div class="point"><h3>3 · Put the paper on the record</h3><p>Personal funds: your proof of funds goes on the record, and proofs add up. A loan: your pre-approval letter sets your cap. Short proof is flagged in plain words — never hidden — and no letter yet is a stop, with the three preferred lenders named.</p></div><div class="point"><h3>4 · Walk the record</h3><p>Nothing is typed twice. Your entry, your cap and your documents carry into Smart Land, and the same record runs the whole journey — design, lending, permitting, build, books, warranty — to the Home Record.</p></div></div></section>
         <section class="band"><h2 class="band-h">The journey your entry starts</h2><p class="lede">One record, carried through every stop — this is what your entry sets in motion.</p><div class="we-strip"><a class="we-shot" href="/land"><img src="/assets/land.jpg" alt="A Florida lot among palms, seen from above" loading="lazy"><div><b>The lot, checked with sources</b><span>Smart Land runs the check against the county's own records — zoning, setbacks, flood — and names every source.</span></div></a><a class="we-shot" href="/build"><img src="/assets/build.jpg" alt="A home in framing on its slab, lumber stacked ready" loading="lazy"><div><b>The build, verified line by line</b><span>The job runs in the open — schedules, orders and draws move only from work that is proven on site.</span></div></a><a class="we-shot" href="/home-record"><img src="/assets/hero.jpg" alt="A finished home at golden hour, palms and lawn in front" loading="lazy"><div><b>The keys — and the record for life</b><span>The finished home keeps its whole story in the Home Record: what was checked, built, paid and warrantied.</span></div></a></div></section>
         <section class="band" id="desk"><h2 class="band-h">The front desk</h2><p class="lede">The working panel of this hub. Signed out, leave a door entry and claim it when you sign up. Signed in, your entry and your thread with the team are here — and the platform team runs this hub's own back page here: sign-ups, door entries, every entrant's stage, the proof and pre-approval document queue, and the same threads.</p><div id="weApp"><p class="we-note">Loading the front desk…</p></div></section>
         <section class="band"><h2 class="band-h">What the Welcome Hub never does</h2><div class="points"><div class="point"><h3>Never asks for it the wrong way</h3><p>Funding is personal funds or a loan, in plain words — the entry never uses the other word, and never treats the two as the same thing.</p></div><div class="point"><h3>Never moves past a missing document quietly</h3><p>A proof that falls short of your range is flagged on your record in plain words, and a missing pre-approval letter stops the loan path — it never waves you through and hopes.</p></div><div class="point"><h3>Never lends or holds funds</h3><p>The hub routes people to lenders; it is never the lender. No money is held here, and no rate or price is ever quoted by the platform.</p></div><div class="point"><h3>Never starts a second record</h3><p>One entry, one record. Whatever you type on any public page is claimed onto the same record when you sign up — nothing is re-typed, nothing is forked.</p></div></div></section>
         <section class="band"><h2 class="band-h">Next stop: Smart Land</h2><p class="lede">Your entry sets your cap and carries your answers with it — Smart Land reads them the moment you arrive, and the lot check runs against what you actually proved.</p><p><a class="btn pri" href="/land">Continue to Smart Land</a></p><div class="we-rail"><a class="we-stop on" href="/welcome">Welcome Hub<small>you are here — the front door</small></a><a class="we-stop" href="/land">Smart Land<small>the lot, checked with sources</small></a><a class="we-stop" href="/design">Studio Design<small>the house, designed on the lot</small></a><a class="we-stop" href="/lending">Lending Hub<small>the loan, on the record</small></a><a class="we-stop" href="/permitting">Permitting<small>sequence, permits, draws</small></a><a class="we-stop" href="/build">Build<small>the job, run in the open</small></a><a class="we-stop" href="/cfo">Your Personal CFO<small>every dollar, in the open</small></a><a class="we-stop" href="/warranty-service">Warranty &amp; Service<small>the desk after the keys</small></a><a class="we-stop" href="/home-record">Home Record<small>the home's record for life</small></a></div></section>
         <section class="band" id="company"><h2 class="band-h">Company</h2><p class="lede">The Welcome Hub is the front door of BuildToKey — one platform from land to key: Smart Land checks the lot, the studio designs on it, lending plugs in, the build runs on the same record, and Warranty &amp; Service keeps the home's record for life.</p><p class="lede">BuildToKey<br>4211 W Waters Ave Ste A<br>Tampa, FL 33614</p><p><a class="btn pri" href="#desk">Start your entry</a> <a class="btn" href="/app">Sign in</a></p></section>
         <section class="band" id="platform"><h2 class="band-h">The whole platform</h2>${areaTiles}</section>
         <div class="we-status"><span><span class="dot"></span><b>Front desk open</b> — door entries and sign-in, on your own record</span><span>Welcome Hub · <b>BuildToKey</b> — from land to keys, one transparency platform</span></div></div>`;
  } else if (page === 'land') {
    // Smart Land front (Miguel, Dec 3 2026 — the approved COMBINED layout,
    // Fieldwire pass added ~12:56 AM): the hero follows the Fieldwire
    // discipline Miguel sent — clean light hero, SMART LAND eyebrow, one
    // huge headline ("Know your land before you buy it." — his line,
    // unchanged), one short subline, two buttons max (gold Check it +
    // one outline), and the product shown big on the right: the checked-parcel
    // site-check card as a device-style cluster with its floating
    // Perimeter / Tier A cards. The contour treatment rides lightened
    // behind it; Dusty Blue stays as the bands below. Under the hero
    // grid, the big selector card whose first field is the address
    // itself ("Put your address" where a demo button would sit — no
    // demo talk), then the filled proof panel (layers incl. Topography
    // + the checked figures), the checked-parcels proof strip, the
    // short answer, and "More than just a map". The live check and its
    // map-first working panel (parcelCheck + parcelScript) ride inside
    // the hero exactly as before — untouched. No outside company names
    // anywhere on the page (Miguel's ruling, Dec 3 2026).
    const la = AREAS.find((x) => x.key === 'land')!;
    pageTitle = `Smart Land — ${cfg.brand}`;
    pageDesc = la.desc;
    pageUrl = 'https://buildtokey.com/land';
    body = `<div class="slf-subnav"><a class="slf-brand" href="/"><img class="slf-logo" src="/assets/buildtokey-logo.jpg" alt="BuildToKey — one circle: Land, Lending, Design, Build and Warranty around the Brain">Smart Land<small>by BuildToKey</small></a><span class="slf-links"><a href="#parcels">Parcels</a><a href="#check">Site Check</a><a href="#pipeline">Pipeline</a></span><span class="slf-doors"><a class="btn" href="/app">Sign In</a> <a class="btn pri" href="#brain" data-brain-open>Talk to Your AI Agent</a></span></div>
         <section class="hero area-hero slf-hero"><svg class="slf-topo" viewBox="0 0 1440 460" preserveAspectRatio="none" aria-hidden="true"><g fill="none" stroke="#CDBD8F" stroke-width="1.3" opacity="0.5"><path d="M-20,50 C240,10 480,100 760,55 C1040,10 1240,90 1480,40"/><path d="M-20,110 C240,70 480,160 760,115 C1040,70 1240,150 1480,100"/><path d="M-20,170 C240,130 480,220 760,175 C1040,130 1240,210 1480,160"/><path d="M-20,235 C240,195 480,285 760,240 C1040,195 1240,275 1480,225"/><path d="M-20,300 C240,260 480,350 760,305 C1040,260 1240,340 1480,290"/><path d="M-20,365 C240,325 480,415 760,370 C1040,325 1240,405 1480,355"/><path d="M-20,425 C240,385 480,475 760,430 C1040,385 1240,465 1480,415"/></g></svg><div class="slf-heroinner"><div class="slf-herogrid"><div><p class="slf-eyebrow">Smart Land</p><h1>Know your <span class="key-gold">land</span> before you buy it.</h1><p class="slf-herocopy">One record carries the land through everything — zoning, setbacks, flood, topography, water and sewer, each figure with its source named.</p><ul class="slf-checks"><li>Zoning, with the ordinance cited</li><li>Water &amp; sewer, determined</li><li>Buildable area, calculated</li></ul><p class="slf-btns"><a class="slf-btn-gold" href="#slCheckCard" id="slGoCheck">Check it →</a><a class="slf-btn-line" href="#pipeline">See how it flows</a></p></div><div class="slf-cluster"><div class="slf-vcard"><p class="slf-vkick">Sample site check · preliminary</p><h3>4422 W Euclid Ave, Tampa, FL 33629</h3><p class="slf-folio">Folio 1224670000 · Hillsborough County</p><div class="slf-grid"><span>Lot size<b>6,472 sq ft</b></span><span>Perimeter<b>338 ft</b></span><span>Zoning<b>RS-60</b></span><span>Flood zone<b>AE — base flood 10 ft</b></span><span>Setbacks<b>25 / 20 / 7 ft</b></span><span>Water<b>City, 87 ft</b></span><span>Sewer<b>City, 393 ft</b></span><span>Verdict<b class="slf-verdict">Buildable · Tier A — preliminary</b></span></div><p class="slf-src">Sample card — a preliminary verdict shown as an example. Your own check produces your parcel's verdict on its record. Sources: Hillsborough County Property Appraiser · City of Tampa GIS · FEMA flood data via Hillsborough County, cited in full on the report.</p></div><span class="slf-float-per">Perimeter<b>338 ft</b></span><span class="slf-float-tier">Tier A<small>site grade</small></span></div></div><div class="slf-cardrow" id="slCheckCard"><div class="slf-card"><h2 class="slf-cardh">Start with the land itself</h2><form id="slAddrForm"><label class="slf-lab" for="slAddr">Address or folio / parcel number</label><input id="slAddr" class="slf-field" maxlength="120" placeholder="Put your address…" autocomplete="off" aria-label="Put your address"><label class="slf-lab" for="slProj">Your project</label><select id="slProj" class="slf-field" aria-label="What kind of project"><option value="">What kind of project?</option><option>One home on my land</option><option>A subdivision</option><option>Build to rent</option><option>Land to hold</option><option>Not sure yet</option></select><label class="slf-lab" for="slSize">The land</label><select id="slSize" class="slf-field" aria-label="How much land"><option value="">How much land?</option><option>Under 1 acre</option><option>1 to 5 acres</option><option>5 to 20 acres</option><option>Over 20 acres</option><option>Not sure yet</option></select><button class="slf-go" type="submit">Check it →</button></form><p class="slf-note">Free to check. The money cap comes after sign-in.</p></div></div>${parcelCheck}</div></section>
         <section class="band" id="parcels"><h2 class="band-h">A real check, on the record</h2><p class="lede">A parcel the platform has already checked — the same panel your own check produces above, with the county’s figures on it, not a drawing of one.</p><div class="slf-panelwrap"><div class="slf-panel"><div class="slf-layers"><h4>Layers</h4><ul><li>Zoning <span>✓</span></li><li>Future use <span>✓</span></li><li>Flood <span>✓</span></li><li>Wetlands <span>✓</span></li><li>Soil <span>✓</span></li><li>Topography <span>✓</span></li><li>Water / Sewer <span>✓</span></li></ul></div><div class="slf-sitecard"><h3>4422 W Euclid Ave, Tampa, FL 33629</h3><p class="slf-folio">Folio 1224670000 · Hillsborough County</p><div class="slf-grid"><span>Lot size<b>6,472 sq ft</b></span><span>Perimeter<b>338 ft</b></span><span>Zoning<b>RS-60</b></span><span>Flood zone<b>AE — base flood 10 ft</b></span><span>Setbacks<b>25 / 20 / 7 ft</b></span><span>Water<b>City, 87 ft</b></span><span>Sewer<b>City, 393 ft</b></span><span>Verdict<b class="slf-verdict">Buildable · Tier A</b></span></div><p class="slf-src">Sources: Hillsborough County Property Appraiser · City of Tampa GIS · FEMA flood data via Hillsborough County, cited in full on the report.</p></div></div></div><div class="slf-proof"><span>Checked on the platform:</span><span class="slf-pchip">Euclid Ave — 6,472 sq ft, Tier A</span><span class="slf-pchip">MacDill — water 102 ft, sewer 39 ft</span><span class="slf-pchip">Pasco — 48.99 ac</span></div><div class="slf-short"><b>The short answer.</b> Screening: every parcel checked against zoning, setbacks and flood. Data: the county’s own records, named on the card. Underwriting: what fits, what it costs to reach, what is left for the land. Smart Land feeds the whole build — the check is the first step of the record, not the end of it.</div></section>
         <section class="band" id="pipeline"><h2 class="band-h">More than just a map</h2><p class="lede">Smart Land is more than a parcel map. It is the whole land workflow — find the parcel, check it against the county’s own records, and carry it into design, lending, permitting and the home record, on one platform.</p><div class="points"><div class="point"><h3>1 · Find the parcel</h3><p>One box takes an address or a folio number — full or partial — and finds the parcel in the county’s own records.</p></div><div class="point"><h3>2 · Check it, with sources</h3><p>Zoning, setbacks, flood, wetlands, topography, water and sewer — every figure names its source, and a figure with no source says so instead of guessing.</p></div><div class="point"><h3>3 · Carry it into the build</h3><p>The checked lot becomes the project’s one lot record: the Design Studio designs on it, lending reads it, and the permit package is built from it.</p></div><div class="point"><h3>4 · The record for life</h3><p>The same parcel record lands in the Home Record — what was checked, what was built, and what it means for the home — kept for the home’s life.</p></div></div></section>
         <section class="band"><h2 class="band-h">Everything in Smart Land</h2><p class="lede catalog-lede">The real checks, documents, steps and tools in this area — the catalog grows as builders load their own sheets, checklists and prices.</p><div class="catalog">${la.items.map(([h, p]) => `<div class="cat-item"><h3>${esc(h)}</h3><p>${esc(p)}</p></div>`).join('')}</div></section>
         <section class="band"><h2 class="band-h">The whole platform</h2>${areaTiles}</section>`;
  } else if (page === 'permitting') {
    // Permitting standalone — Permitting (Miguel, Dec 3 2026 — page-by-page
    // build): the permit package as its own full stage between Design and
    // Build, on module 09's engine. Permitting is PERMITTING ONLY (the 360
    // Job Walk lives in Build). The page follows the two-doors template:
    // hero with the hub's one action, how it flows in four steps, the
    // working panel (the jurisdiction lookup runs signed out; sign in and
    // it is the package desk — queue, seal gate, chosen route, city cycles,
    // 15/30/45 stall watch, hub message thread), what it never does, and
    // the next stop + journey rail. Issuance does three things only —
    // Day 0 starts, the permitted square footage locks, the reference set
    // locks — and moves no money: the anchor froze at loan approval + lot
    // purchase, not here. The Florida Building Code 9th Edition fact is
    // stated as a dated fact, with no fee or timeline invented anywhere.
    const pa = AREAS.find((x) => x.key === 'permitting')!;
    pageTitle = `Permitting — ${cfg.brand}`;
    pageDesc = 'BuildToKey Permitting: the permit package as its own full stage — assembled from the city’s own checklist, gated on the engineer’s seals, filed by the route you chose. Issuance starts Day 0 and locks the permitted square footage and the reference set — and moves no money.';
    pageUrl = 'https://buildtokey.com/permitting';
    body = `<div class="sa-subnav"><a class="sa-brand" href="/"><img class="pm-logo" src="/assets/buildtokey-logo.jpg" alt="BuildToKey emblem">Permitting<small>by BuildToKey</small></a><span class="sa-links"><a href="#stage">The stage</a><a href="#how">How it flows</a><a href="#desk">The desk</a><a href="#never">What it never does</a><a href="#jurisdictions">Jurisdictions</a><a href="#company">Company</a></span><span class="sa-doors"><a class="btn" href="/app">Login</a> <a class="btn pri" href="#desk">Assemble the package</a></span></div>
         <section class="hero area-hero" style="background:${pa.grad}"><div class="pm-hero-grid"><div><span class="hero-icon">${iconSvg(pa.icon)}</span><h1>Permitting</h1><p>The permit package is its own full stage — between the signed design and the build, never a side errand. It assembles from the city’s own checklist, waits on the engineer’s seals, files by the route you chose, and answers the city until the permit issues. Only then do the four build paths branch.</p><p><a class="btn light" href="#desk">Assemble the package</a> <a class="btn light-ghost" href="#how">See how it flows</a></p><p class="pm-fact"><b>A dated fact:</b> the Florida Building Code 9th Edition (2026) takes effect <b>December 31, 2026</b>. A package that must be filed under the current code has to be in before that date — plan the stage backwards from it.</p></div><figure class="pm-shot pm-tilt-r"><img src="/assets/walk-land.jpg" alt="Walking up to the house on the lot, phone showing the GPS map"><figcaption><span class="pin">◎ GPS</span><span>The story starts on the land — phone in hand, GPS pin set on the lot before anything is built.</span></figcaption></figure></div></section>
         <section class="band" id="stage"><div class="pm-split"><figure class="pm-shot pm-tilt-l"><img src="/assets/walk-exterior.jpg" alt="Walking the outside of the house with a 360 camera on a pole"><figcaption><span class="pin">◎ 360</span><span>Early construction — stem wall up, framing started, the walk covers the whole house, outside and in.</span></figcaption></figure><div><h2 class="band-h">What the permit does — and what it does not</h2><p class="lede">When the city issues the permit, exactly three things happen on the record. Nothing else — no draw fires, no budget moves. The money anchor already froze earlier, when the loan was approved and the lot purchase was confirmed; the permit is not a money event.</p><div class="points"><div class="point"><h3>Day 0 starts</h3><p>The build clock starts at issuance — not at filing, not at approval of the design. Every schedule on the job counts from the day the permit issued.</p></div><div class="point"><h3>Permitted square footage locks</h3><p>The permitted plan’s square footage is locked on the record. Verified built area is compared against it before a draw releases — never against a number someone re-types.</p></div><div class="point"><h3>The reference set locks</h3><p>The sealed package and the approved design become the reference set the build is checked against — the same set the lender underwrote. It locks once, at issuance, and is never quietly replaced.</p></div><div class="point"><h3>No money moves</h3><p>Issuance triggers no draw and frees no funds. Draws still wait for verified work, passed inspections and — for the final 5% — the certificate of occupancy.</p></div></div></div></section>
         <section class="band" id="how"><div class="pm-split rev"><figure class="pm-shot pm-tilt-r"><img src="/assets/walk-golden.jpg" alt="Golden hour — 360 camera raised over the house under construction"><figcaption><span class="pin">◎ 360</span><span>Construction in progress — the house going up, filmed end of day, GPS-stamped.</span></figcaption></figure><div><h2 class="band-h">How it flows</h2><div class="points"><div class="point"><h3>1. The package assembles</h3><p>From the signed design and the city’s own checklist: site plan, floor plans, elevations, the structural and wind design, energy calculations, product approvals — plus the pool items, on their own permit where the city issues one. Every checklist carries its source; a list nobody has verified says so.</p></div><div class="point"><h3>2. Seals gate it</h3><p>The engineer of record seals the structural and wind design, and the discipline seals — civil, truss, energy — complete the gate. The gate is in the code: no seals, no package, for anyone.</p></div><div class="point"><h3>3. You choose the route</h3><p>File it yourself, or a filer from the platform’s network files it for you — your choice, recorded on the package. Either way it lands in the city’s portal — straight through where a portal connection exists — and the reference is written on the record.</p></div><div class="point"><h3>4. The city answers</h3><p>Issued, rejected, or comments. Comments come back as a list on the package: each one is resolved, a changed sealed document goes back to the engineer for a re-seal, and the package resubmits as a new cycle. A package that stops moving is flagged at 15 days, escalated at 30, a problem at 45.</p></div></div></div></section>
         <section class="band" id="desk"><div class="pm-split"><figure class="pm-shot pm-tilt-l"><img src="/assets/walk-interior.jpg" alt="Helmet-mounted 360 camera walking the framed house interior"><figcaption><span class="pin">◎ 360</span><span>The framing walk — helmet on, camera rolling, every room filmed in a single pass.</span></figcaption></figure><div><h2 class="band-h">The desk — the package, live</h2><p class="lede">This is the desk itself, not a picture of it. The jurisdiction lookup below runs signed out. Sign in and the same panel becomes your package queue: checklist progress, the seal gate, the route you chose, the city’s cycles, the stall watch — and a message thread on every package, so the team and the customer talk through the hub, on the record.</p></div></div><div id="pmApp"><p class="lede">Loading the desk…</p></div></section>
         <section class="band" id="never"><div class="pm-split rev"><figure class="pm-shot pm-tilt-r"><img src="/assets/walk-tablet.jpg" alt="Two people on the walk — one filming, one on the tablet with the GPS pin"><figcaption><span class="pin">◎ LIVE</span><span>One walks, one watches live — the 360 view and the GPS pin on one screen.</span></figcaption></figure><div><h2 class="band-h">What it never does</h2><div class="points"><div class="point"><h3>It never moves money at issuance</h3><p>The permit starts Day 0 and locks the square footage and the reference set. It fires no draw and frees no funds — draws answer to verified work, not to the permit.</p></div><div class="point"><h3>It never files without the seals</h3><p>The seal gate is enforced in code before a package can be submitted — the engineer of record and every required discipline seal, or the package does not move.</p></div><div class="point"><h3>It never invents a city’s checklist</h3><p>Every jurisdiction list is platform data with a named source and a date. A list that has not been verified by a person is labeled exactly that — never dressed up as the city’s word.</p></div><div class="point"><h3>It never re-seals for the engineer</h3><p>When a city comment changes a sealed document, the seal comes off and the package waits for the engineer of record to seal it again. The platform never signs a professional’s name.</p></div><div class="point"><h3>It never starts the build early</h3><p>The four build paths — stick, concrete panel, metal, wood panel — branch only after the permit issues. And the 360 Job Walk is not here: it lives in Build, where the work is.</p></div></div></div></section>
         <section class="band" id="jurisdictions"><h2 class="band-h">Everything in Permitting</h2><p class="lede catalog-lede">The real documents, steps and tools of the stage — the catalog grows as jurisdictions are loaded with their sources and builders load their own checklists.</p><div class="catalog">${pa.items.map(([h, p]) => `<div class="cat-item"><h3>${esc(h)}</h3><p>${esc(p)}</p></div>`).join('')}</div><figure class="pm-shot pm-banner"><img src="/assets/walk-finished.jpg" alt="Walking the finished home with the 360 camera on the shoulder"><figcaption><span class="pin">◎ FINAL WALK</span>&nbsp;The finish — the walk-through of the completed home, on video, checked against the sealed set, on the one record.</figcaption></figure></section>
         <section class="band"><h2 class="band-h">The journey — and the next stop</h2><div class="pm-rail"><a class="pm-stop" href="/app">Welcome Hub</a><a class="pm-stop" href="/smart-land">Smart Land</a><a class="pm-stop" href="/lending">Lending</a><a class="pm-stop" href="/studio">Design</a><span class="pm-stop on">Permitting — you are here</span><a class="pm-stop" href="/build">Build</a><a class="pm-stop" href="/cfo">Your Personal CFO</a><a class="pm-stop" href="/warranty-service">Warranty &amp; Service</a><a class="pm-stop" href="/home-record">Home Record</a></div><p class="lede"><b>Next stop: Build.</b> The permit is issued, Day 0 is running, and the four build paths branch from the locked record — every photo, inspection and draw checked against the set that was sealed here.</p><p><a class="btn pri" href="/build">Continue to Build</a></p></section>
         <section class="band" id="company"><h2 class="band-h">Company</h2><p class="lede">Permitting is the permits plug of BuildToKey — one platform from land to key: Smart Land checks the lot, the studio designs on it, lending plugs in, the permit stage runs here, the build runs on the same record, and Warranty &amp; Service keeps the home’s record for life.</p><p class="lede">BuildToKey<br>4211 W Waters Ave Ste A<br>Tampa, FL 33614</p><p><a class="btn pri" href="#desk">Assemble the package</a> <a class="btn" href="/app">Welcome Hub</a></p></section>
         <section class="band"><h2 class="band-h">The whole platform</h2>${areaTiles}</section>`;
  } else {
    const a = AREAS.find((x) => x.key === page)!;
    pageTitle = `${a.tab} — ${cfg.brand}`;
    pageDesc = a.desc;
    pageUrl = `https://buildtokey.com${a.path}`;
    body = `<section class="hero area-hero" style="background:${a.grad}"><span class="hero-icon">${iconSvg(a.icon)}</span><h1>${esc(a.tab)}</h1><p>${esc(a.desc)}</p><p><a class="btn light" href="/pricing#start">Get started</a> <a class="btn light-ghost" href="/contact">Contact us</a></p></section>
         <section class="band"><div class="points">${a.points.map(([h, p]) => `<div class="point"><h3>${esc(h)}</h3><p>${esc(p)}</p></div>`).join('')}</div></section>
         <section class="band"><h2 class="band-h">Everything in ${esc(a.tab)}</h2><p class="lede catalog-lede">The real checks, documents, steps and tools in this area — the catalog grows as builders load their own sheets, checklists and prices.</p><div class="catalog">${a.items.map(([h, p]) => `<div class="cat-item"><h3>${esc(h)}</h3><p>${esc(p)}</p></div>`).join('')}</div></section>
         <section class="band"><h2 class="band-h">The whole platform</h2>${areaTiles}</section>`;
  }
  // SEO head (public mode only — private mode keeps the bare noindex head).
  // Copy rule: title/description reuse only words already on the page itself.
  const seo = priv ? '<meta name="robots" content="noindex, nofollow">' : (() => {
    const brand = esc(cfg.brand);
    return `<title>${esc(pageTitle)}</title><meta name="description" content="${esc(pageDesc)}"><link rel="canonical" href="${pageUrl}">`
      + `<meta property="og:type" content="website"><meta property="og:site_name" content="${brand}"><meta property="og:title" content="${esc(pageTitle)}"><meta property="og:description" content="${esc(pageDesc)}"><meta property="og:url" content="${pageUrl}">`
      + `<meta name="twitter:card" content="summary"><meta name="twitter:title" content="${esc(pageTitle)}"><meta name="twitter:description" content="${esc(pageDesc)}">`;
  })();
  // Tab order and final names (Miguel, Dec 1 2026, ~9:25 AM): Welcome Hub →
  // Smart Land → Studio Design → Lending Hub → Build → Your Personal CFO →
  // Permitting → Warranty & Service. Lending sits BEFORE Build. Welcome Hub
  // is the platform's front-door tab — the login home where new customers
  // are created — labeled exactly "Welcome Hub" (never Brain / Login / New
  // Customer); it points at /app, the shell anchor for the customer back-end
  // build. The Lending Hub tab used to route to the signed-in lender area —
  // Dec 3 2026, ~1:23 AM, Miguel's own screenshot showed that path lands a
  // visitor on the sign-in wall instead of the hub's front page, so the tab
  // and the homepage tile now land on the standalone /lending front (the
  // same cure as Welcome Hub below); sign-in is offered on that page, and
  // the Smart Lend channel still lives in /app behind it, gated off until
  // counsel clears it. The tab carries the small bank picture Miguel
  // approved on Dec 1 2026
  // (~9:36 AM), just as Welcome Hub carries his front-door photo — small
  // inline thumbnails next to the labels, layout otherwise unchanged. The
  // Permits tab is named "Permitting" in the strip, with the subtitle
  // "Sequence, permits, and draw schedule — the critical path"; it still
  // routes to /permitting. Labels only — every route is unchanged.
  // Dec 3 2026 (Miguel's page-by-page build, the Dec 4 deadline): the
  // Welcome Hub tab now lands on the hub's own standalone page at /welcome
  // — the same disease and the same cure as Warranty and the CFO before
  // it. The tab used to open the signed-in workspace shell at /app, so the
  // front door had no page of its own. /app stays exactly what it was —
  // the sign-in screen and the workspace behind it; the standalone page's
  // doors lead there. The homepage hub tile and the Brain emblem's
  // Welcome Hub stop moved to /welcome with the tab.
  const nav = priv ? '' : page === 'home' ? `<nav class="tabs hb-nav" aria-label="BuildToKey"><a href="/platform">Platform</a><a href="#door-homeowner">Homeowners</a><a href="#door-builder">Builders</a><a href="#door-lender">Lenders</a><a href="/pricing">Pricing</a><a href="/contact">Contact</a></nav>` : `<div class="topbanner"><span class="tb-text">Now checking parcels live — every Florida county, flood zones nationwide</span><a class="tb-link" href="/land#check">Check your land →</a></div><nav class="tabs" aria-label="Platform areas"><a href="/welcome"${page === 'welcomehub' ? ' class="on"' : ''}><img class="tab-thumb" src="/assets/tab-welcome-umbrella.jpg" alt="">Welcome Hub</a>${AREAS.map((a) => a.key === 'permitting' ? `<a href="${a.path}"${page === a.key ? ' class="on"' : ''}><span class="tab-name">Permitting</span><span class="tab-sub">Sequence, permits, and draw schedule — the critical path</span></a>` : `<a href="${a.path}"${page === a.key ? ' class="on"' : ''}>${esc(a.tab)}</a>${a.key === 'design' ? '<a href="/lending"><img class="tab-thumb" src="/assets/tab-lending.jpg" alt="">Lending Hub</a>' : ''}`).join('')}<a href="/pricing"${page === 'pricing' ? ' class="on"' : ''}>Pricing</a><a href="/contact"${page === 'contact' ? ' class="on"' : ''}>Contact</a><a href="/mission"${page === 'mission' ? ' class="on"' : ''}>Our Mission</a><a href="/locations"${page === 'locations' ? ' class="on"' : ''}>Locations</a><a href="#brain" class="ai-tools" data-brain-open>AI Tools</a></nav>`;
  const util = priv ? '<a class="btn pri signin" href="/app">Sign in</a>' : `<nav class="util" aria-label="Account">${UTIL_ITEMS.map((u) => `<a href="/app">${uIcon(u.icon)}<span>${u.label}</span></a>`).join('')}</nav>`;
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Sora:wght@600;700;800&display=swap" rel="stylesheet">${seo}${priv ? `<title>${esc(cfg.brand)}</title>` : ''}
<style>:root{color-scheme:light;--bg:#F5F7F8;--surface:#FFFFFF;--panel:#FFFFFF;--ink:#1D2731;--mute:#43556A;--line:#C3CFD6;--teal:#0E6B5C;--sea:#0E6B5C;--sky:#0E6B5C;--sand:#E9D193;--gold:#E9D193;--gold-deep:#8A6D1F;--deep:#42566A}/* buildtokey-v12-light (Miguel's order, Dec 20 2026 — CARD 2026-12-20-1631): the v11 dusty-blue wash (--bg #5E7183 against --surface #6E8296, a ~7% step, pale text on both) blended background, panels and type into one — his words: "everything blends into one and you get lost reading it." v12 follows the Dec 3 cf3 pattern he approved on the CFO page and the clean references he sent (Built, Ramp, Land Gorilla OneSite): off-white ground #F5F7F8, white panels with a real border, near-black ink #1D2731, secondary text #43556A, dark teal #0E6B5C; gold #E9D193 stays a FILL (buttons, chips) and gold TEXT uses --gold-deep #8A6D1F. Deliberate dark bands (photo/area heroes, the check band, the Welcome glass page, the Smart Land dark panel) keep their deep grounds and carry scoped light vars of their own. */*{box-sizing:border-box;min-width:0}body{margin:0;padding-bottom:110px;background:var(--bg);color:var(--ink);font:17px/1.55 Inter,system-ui,sans-serif}h1,h2,h3,.brand{font-family:Sora,Inter,system-ui,sans-serif}
.strip{height:6px;background:linear-gradient(90deg,var(--gold-deep),var(--gold),var(--teal))}
header.site{background:var(--surface);border-bottom:1px solid var(--line);padding:14px max(5vw,16px) 0}
.brandrow{display:flex;justify-content:space-between;align-items:flex-start;gap:16px;flex-wrap:wrap}
.brand{color:var(--ink);text-decoration:none;font-weight:800;font-size:24px;letter-spacing:-.01em}.logo-img{width:42px;height:42px;border-radius:50%;margin-right:10px;vertical-align:-13px}.brand small{display:block;font-weight:600;font-size:13.5px;color:var(--teal);letter-spacing:0}.brand-key{color:var(--gold-deep)}.brand-tag{display:block;font-weight:700;font-size:1em;color:var(--teal);letter-spacing:-.01em}.key-gold{color:var(--gold-deep)}
.signin{white-space:nowrap}
nav.util{display:flex;gap:6px;flex-wrap:wrap}
nav.util a{display:flex;flex-direction:column;align-items:center;gap:2px;color:var(--ink);text-decoration:none;font-size:12.5px;font-weight:600;padding:6px 10px;border-radius:10px}
nav.util a:hover{background:rgba(20,35,46,.08);color:var(--gold-deep)}
nav.util svg{width:22px;height:22px}
nav.tabs a.ai-tools{color:var(--teal);font-weight:700}
.catalog{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:14px}
.cat-item{background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:16px}
.cat-item h3{margin:0 0 5px;font-size:16.5px;color:var(--teal)}
.cat-item p{margin:0;color:var(--mute);font-size:14.5px;line-height:1.45}
.catalog-lede{margin:-8px 0 20px}
.brain-band{background:linear-gradient(120deg,#546A7E,#6E8296)}
nav.tabs{display:flex;gap:4px;flex-wrap:wrap;margin-top:12px}
nav.tabs a{color:var(--ink);text-decoration:none;font-weight:600;font-size:15px;padding:9px 13px;border-radius:9px 9px 0 0;border:1px solid transparent;border-bottom:none}
nav.tabs a img.tab-thumb{width:22px;height:22px;border-radius:6px;vertical-align:-6px;margin-right:7px;object-fit:cover}
nav.tabs a .tab-sub{display:block;font-size:11px;font-weight:500;color:var(--mute);line-height:1.3;white-space:normal;max-width:210px}
nav.tabs a:hover{background:rgba(20,35,46,.08)}
nav.tabs a.on{background:var(--bg);border-color:var(--line);color:var(--teal)}
.hero{padding:clamp(44px,8vw,96px) max(5vw,16px);max-width:1100px}.hero h1{font-size:clamp(38px,6vw,64px);line-height:1.04;margin:0 0 16px;letter-spacing:-.02em}.hero p{max-width:640px;color:var(--mute)}
.hero .kicker{font-weight:700;color:var(--teal);letter-spacing:.06em;text-transform:uppercase;font-size:13px;margin:0 0 14px}
.area-hero{max-width:none;color:#fff}.area-hero>p{color:#eafaf5;max-width:720px}.area-hero h1{color:#fff}
.hero-icon{display:inline-flex;width:58px;height:58px;border-radius:16px;background:rgba(255,255,255,.18);align-items:center;justify-content:center;margin-bottom:18px}.hero-icon svg{width:32px;height:32px}
.hero-photo{background:linear-gradient(100deg,rgba(38,52,64,.82) 0%,rgba(38,52,64,.50) 52%,rgba(38,52,64,.12) 100%),url('/assets/hero.jpg') center/cover no-repeat;color:#fff;padding:clamp(72px,11vw,132px) max(5vw,16px)}
.hero-photo-inner{max-width:1100px}
.hero-photo h1{font-size:clamp(40px,6vw,68px);line-height:1.03;margin:0 0 16px;letter-spacing:-.02em;color:#fff}
.hero-photo .kicker{font-weight:700;color:#a9e6db;letter-spacing:.06em;text-transform:uppercase;font-size:13px;margin:0 0 14px}
.hero-sub{max-width:620px;font-size:19px;line-height:1.5;color:#eefaf6;margin:0 0 26px}
.hero-actions{margin:0}
.photo-tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:18px}
.photo-tile{display:block;background:var(--surface);border:1px solid var(--line);border-radius:16px;overflow:hidden;text-decoration:none;color:var(--ink)}
.photo-tile:hover{border-color:var(--gold);box-shadow:0 10px 26px rgba(20,26,32,.35)}
.photo-tile-img{display:block;aspect-ratio:16/10;overflow:hidden}
.photo-tile-img img{width:100%;height:100%;object-fit:cover;display:block}
.photo-tile-body{display:block;padding:14px 16px 16px}
.photo-tile-body strong{display:block;font-size:18px;margin-bottom:3px}
.photo-tile-body span{color:var(--mute);font-size:14.5px;line-height:1.45;display:block}
.tiles-lede{margin:-8px 0 20px}
.band{padding:clamp(28px,5vw,56px) max(5vw,16px);border-top:1px solid var(--line)}.band-h{margin:0 0 20px;font-size:26px}
.lede{max-width:640px;color:var(--mute)}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:16px}
.tile{display:flex;gap:14px;background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:14px;text-decoration:none;color:var(--ink);align-items:flex-start}
.tile:hover{border-color:var(--gold)}
.tile-art{flex:0 0 54px;width:54px;height:54px;border-radius:12px;display:flex;align-items:center;justify-content:center}.tile-art svg{width:29px;height:29px}
.tile-body strong{display:block;font-size:17px;margin-bottom:2px}.tile-body span{color:var(--mute);font-size:14.5px;line-height:1.4;display:block}
.points{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:16px}
.point{background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:18px}.point h3{margin:0 0 6px;font-size:18px;color:var(--teal)}.point p{margin:0;color:var(--mute)}
.doors{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:28px}.doors>div{background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:20px}.doors h2{margin-top:0;color:var(--teal)}.doors p{color:var(--mute);margin-bottom:0}
.cta{background:linear-gradient(120deg,#546A7E,#6E8296)}.cta h2{margin-top:0}.cta p{color:var(--mute);max-width:640px}
.btn{display:inline-flex;align-items:center;min-height:44px;padding:0 18px;border-radius:9px;border:1.5px solid var(--line);color:var(--ink);text-decoration:none;font-weight:600;background:var(--surface);font-size:16px;cursor:pointer}.btn.pri{background:var(--gold);border-color:var(--gold);color:#2A2110}
.btn.light{background:#F4F2EC;border-color:#F4F2EC;color:#3D4F5F}.btn.light-ghost{background:transparent;border-color:rgba(255,255,255,.75);color:#fff}
.tiers{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:16px;margin:16px 0 32px}.tier{background:var(--surface);border:2px solid var(--line);border-radius:12px;padding:18px}.tier .p{font-size:32px;font-weight:700;margin:4px 0}.tier small{font-size:15px;color:var(--mute);font-weight:500}
.form{display:grid;gap:10px;max-width:520px}.form input,.form select,.form textarea{font:16px system-ui;min-height:44px;padding:8px 10px;border:1.5px solid var(--line);border-radius:9px;background:var(--surface);color:var(--ink)}
footer{padding:24px max(5vw,16px);color:var(--mute);font-size:14px;border-top:1px solid var(--line);background:var(--surface)}
.brain{position:fixed;right:18px;bottom:18px;z-index:50;display:flex;flex-direction:column;align-items:flex-end;gap:10px}
.brain-btn{background:linear-gradient(120deg,var(--gold-deep),var(--gold));color:#2A2110;border:none;border-radius:999px;padding:13px 20px;font:600 15.5px system-ui;cursor:pointer;box-shadow:0 8px 22px rgba(20,26,32,.4)}
.brain-panel{width:min(350px,calc(100vw - 36px));background:var(--surface);border:1px solid var(--line);border-radius:16px;box-shadow:0 18px 44px rgba(14,47,54,.22);overflow:hidden}
.brain-head{background:linear-gradient(120deg,#42566A,#5E7183);color:#F4F2EC;padding:12px 16px}.brain-head strong{display:block;font-size:16px}.brain-head span{font-size:13px;opacity:.92}.brain-head{display:flex;gap:10px;align-items:center}.brain-face{width:40px;height:40px;border-radius:50%;object-fit:cover;flex:none}.brain-face-sm{width:22px;height:22px;border-radius:50%;object-fit:cover;vertical-align:-6px;margin-right:8px}.brain-chips{display:flex;flex-wrap:wrap;gap:6px;padding:0 10px 8px}.brain-chip{border:1.5px solid var(--line);background:var(--surface);border-radius:999px;padding:6px 12px;font:600 13px system-ui;cursor:pointer;color:var(--ink)}
.brain-log{max-height:320px;overflow:auto;padding:12px;display:flex;flex-direction:column;gap:8px}
.bm{padding:9px 12px;border-radius:12px;font-size:14.5px;line-height:1.45;max-width:88%}.bm.bot{background:#EDF1EE;align-self:flex-start}.bm.me{background:var(--gold);color:#2A2110;align-self:flex-end}
.brain-form{display:flex;gap:8px;padding:10px;border-top:1px solid var(--line)}.brain-form input{flex:1;font:15px system-ui;min-height:42px;padding:6px 10px;border:1.5px solid var(--line);border-radius:9px}
.topbanner{display:flex;justify-content:space-between;align-items:center;gap:14px;flex-wrap:wrap;background:linear-gradient(90deg,#42566A,#5E7183 55%,#6E8296);color:#F4F2EC;padding:10px max(5vw,16px);font-size:15px}
.topbanner .tb-text{font-weight:700;letter-spacing:.01em}
.topbanner .tb-link{color:#E9D193;font-weight:700;text-decoration:none;white-space:nowrap}
.topbanner .tb-link:hover{text-decoration:underline}
.panels-band{padding:20px max(2.5vw,16px) 4px}
.panels{display:grid;grid-template-columns:repeat(9,1fr);gap:10px;max-width:1852px;margin:0 auto}
.panel{display:block;background:var(--surface);border:1px solid var(--line);border-radius:16px;padding:8px 8px 10px;text-decoration:none;color:var(--ink)}
.panel:hover{border-color:var(--gold);box-shadow:0 10px 24px rgba(20,26,32,.35)}
.panel-img{display:block;border-radius:10px;overflow:hidden;aspect-ratio:4/3;background:#546A7E}
.panel-img img{width:100%;height:100%;object-fit:cover;display:block}
.panel strong{display:block;font-size:14.5px;margin:7px 2px 2px;line-height:1.2}
.panel span{display:block;font-size:11.5px;color:var(--mute);line-height:1.35;margin:0 2px}
.hero-split{display:flex;gap:clamp(20px,4vw,52px);align-items:flex-end;padding:clamp(22px,4vw,44px) max(2.5vw,16px) clamp(34px,5vw,58px);max-width:1480px;margin:0 auto}
.hero-copy{flex:1 1 460px;padding-bottom:clamp(4px,2vw,26px)}
.hero-copy h1{font-size:clamp(50px,6.6vw,86px);line-height:1.02;margin:0 0 16px;letter-spacing:-.02em}
.hero-copy .hero-h1-sub{font-size:.52em;font-weight:700;color:var(--teal);letter-spacing:-.01em}.hero-copy .hero-h1-tag{font-size:1em;font-weight:800;color:var(--ink);letter-spacing:-.02em}
.hero-copy .kicker{font-weight:700;color:var(--teal);letter-spacing:.06em;text-transform:uppercase;font-size:13px;margin:0 0 14px}
.hero-copy .hero-sub{color:var(--mute);font-size:21px;line-height:1.5;max-width:600px}
.hero-media{flex:1 1 560px;max-width:780px}.hero-emblem{width:100%;max-width:440px;border-radius:50%;display:block;margin:0 auto}.land-band-img{width:100%;max-height:300px;object-fit:cover;border-radius:14px;margin-bottom:16px;display:block}
.hero-media video{width:100%;height:auto;display:block;border-radius:18px;box-shadow:0 22px 48px rgba(20,26,32,.4);background:#42566A}
.hero-cap{color:var(--mute);font-size:13.5px;margin:9px 2px 0;text-align:center}
@media (max-width:1100px){.panels{grid-template-columns:repeat(4,1fr)}}
@media (max-width:860px){.hero-split{flex-direction:column;align-items:stretch}.hero-media{max-width:none}}
@media (max-width:860px){nav.tabs{flex-wrap:nowrap;overflow-x:auto;-webkit-overflow-scrolling:touch;scrollbar-width:thin}nav.tabs a{white-space:nowrap;flex:0 0 auto}}
@media (max-width:560px){.panels{grid-template-columns:repeat(2,1fr)}}
.check-band{background:linear-gradient(120deg,#546A7E,#6E8296)}
.hero-check{margin-top:28px;max-width:760px;text-align:left}
.hero-check h2{color:#fff;margin:0 0 8px;font-size:25px}
.hero-check>p{color:#eafaf5;max-width:680px}
.hero-check .pc-note{color:#d9f2ea}
.hero-check .pc-out{color:var(--ink)}
.pc-tier{display:inline-block;background:rgba(233,209,147,.18);color:var(--teal);font-weight:700;font-size:13px;border:1px solid var(--line);border-radius:999px;padding:3px 11px;margin:0 0 10px}
.pc-form{display:flex;gap:10px;flex-wrap:wrap;max-width:680px;margin-top:14px}
.pc-form input{flex:1 1 320px;font:16px system-ui;min-height:46px;padding:8px 12px;border:1.5px solid #c9c2e6;border-radius:10px;background:#fff;color:#1D2731}
.pc-note{color:var(--mute);font-size:14px;max-width:680px}
.pc-coverage{color:#D9E4DE;font-size:14.5px;max-width:760px;margin-top:16px}
.pc-out{margin-top:18px;background:var(--surface);color:var(--ink);border:1px solid var(--line);border-radius:16px;padding:20px;max-width:860px}
.pc-head h3{margin:0 0 2px;font-size:21px}
.pc-meta{color:var(--mute);font-size:13.5px;margin:0 0 14px}
.pc-facts{display:grid;gap:0}
.pc-row{display:grid;grid-template-columns:170px 1fr;gap:4px 14px;padding:9px 0;border-top:1px solid var(--line)}
.pc-row:first-child{border-top:none}
.pc-label{font-weight:700;font-size:14.5px;color:var(--teal)}
.pc-value{font-size:15.5px}
.pc-src{grid-column:2;color:var(--mute);font-size:12.5px}
.pc-nosrc{font-size:15.5px;font-weight:700;color:var(--gold-deep)}
.pc-verdict{margin-top:16px;background:var(--bg);border:1px solid var(--line);border-radius:12px;padding:14px 18px}
.pc-verdict h4{margin:0 0 6px;color:var(--teal)}
.pc-verdict ul{margin:0;padding-left:20px}
.pc-verdict li{margin:3px 0}
.pc-msg{font-size:16px;color:var(--ink)}
.pc-cands{display:flex;gap:10px;flex-wrap:wrap;margin-top:8px}
.pc-form{position:relative}
.pc-sugg{position:absolute;top:calc(100% + 6px);left:0;right:0;z-index:60;background:var(--surface);border:1px solid var(--line);border-radius:12px;box-shadow:0 18px 40px rgba(10,22,33,.35);overflow:hidden;text-align:left}
.pc-sugg-item{display:block;width:100%;text-align:left;font:600 15px system-ui;padding:11px 14px;background:transparent;border:none;border-top:1px solid var(--line);color:var(--ink);cursor:pointer}
.pc-sugg-item:first-child{border-top:none}
.pc-sugg-item:hover,.pc-sugg-item:focus{background:rgba(233,209,147,.16);outline:none}
/* v12 separation + the deliberate dark bands (CARD 2026-12-20-1631):
   white cards get a resting shadow so they lift off the off-white
   ground; the bands that stay dark on purpose (Brain band, the land
   check band's tier chip, the Smart Land dark panel, the Welcome glass
   page) keep light text through scoped vars instead of the old wash. */
.tile,.cat-item,.point,.tier,.panel,.doors>div{box-shadow:0 1px 3px rgba(20,35,46,.08)}
.brain-band{color:#F4F2EC}.brain-band .lede{color:#DFE7E2}.brain-band .btn:not(.pri){background:rgba(255,255,255,.14);color:#F4F2EC;border-color:rgba(255,255,255,.55)}
.slf-panel{--teal:#9AD1CB;--gold:#E9D193;--mute:#C9D4DA;--ink:#F4F2EC;--line:rgba(242,238,230,.26)}
.we-page{--ink:#F4F2EC;--mute:#C9D4DA;--line:rgba(244,242,236,.26);--teal:#9AD1CB;--sea:#D8BC77;--sky:#9AD1CB;--gold-deep:#D8BC77}
@media (max-width:560px){.pc-row{grid-template-columns:1fr}.pc-src{grid-column:1}}
@media (max-width:560px){.pc-form{flex-direction:column;flex-wrap:nowrap;max-width:none}.pc-form input{flex:1 1 auto;width:100%}.pc-form .btn{width:100%;justify-content:center}}
.area-hero{background:linear-gradient(135deg,#42566A,#5E7183 58%,#6E8296)!important}.area-hero h1{color:#F4F2EC}.hero-h1-sub{color:var(--gold)!important}.logo-img{width:52px;height:52px;border:2px solid rgba(233,209,147,.65)}.hero-emblem{border:2px solid rgba(233,209,147,.55);box-shadow:0 18px 50px rgba(20,26,32,.45)}.emblem{position:relative;width:100%;max-width:560px;aspect-ratio:1/1;margin:0 auto;border-radius:50%;border:2px solid rgba(190,161,102,.55);outline:1px solid rgba(62,142,138,.5);outline-offset:10px;overflow:hidden;background:radial-gradient(circle at 50% 42%,#15161a 0%,#0B0C0C 70%)}.emblem canvas{position:absolute;inset:0;width:100%;height:100%;display:block}input,select,textarea{color-scheme:light}</style></head>
<body><header class="site"><div class="brandrow"><a class="brand" href="/"><img class="logo-img" src="/assets/buildtokey-logo.jpg" alt="BuildToKey — one circle: Land, Lending, Design, Build and Warranty around the Brain">${cfg.brand === 'BuildToKey' ? 'BuildTo<span class="brand-key">Key</span>' : esc(cfg.brand)}<small>From land to key.</small><span class="brand-tag">One transparency platform.</span></a>${util}</div>${nav}</header>${body}
<footer>© ${new Date().getFullYear()} ${esc(cfg.brand)} — From land to key. One transparency platform.</footer>

${!priv && page === 'pricing' ? getStartedScript('f') : ''}${!priv && page === 'contact' ? leadScript('cf', 'Thanks — your message is with the team.') : ''}${!priv && page === 'land' ? slFrontStyle + landMapStyle + parcelScript + slFrontScript : ''}${!priv && page === 'smartland' ? standaloneStyle + landMapStyle + parcelScript + leadScript('demo', 'Thanks — your demo request is with the team.') : ''}${!priv && page === 'lending' ? standaloneStyle + lendingStyle + lendingScript : ''}${!priv && page === 'studio' ? standaloneStyle + studioStyle + studioScript : ''}${!priv && page === 'build' ? standaloneStyle + buildStyle + buildScript : ''}${!priv && page === 'cfo' ? standaloneStyle + cfoStyle + cfoScript : ''}${!priv && page === 'warrantyservice' ? standaloneStyle + waStyle + waScript + leadScript('svc', 'Thanks — your service request is with the team. If your home is on BuildToKey, login and the claim opens right on its record.') : ''}${!priv && page === 'homerecord' ? standaloneStyle + hrStyle + hrScript : ''}${!priv && page === 'welcomehub' ? standaloneStyle + weStyle + weScript : ''}${!priv && page === 'permitting' ? standaloneStyle + pmStyle + pmScript : ''}${!priv && page === 'home' ? hbStyle + parcelScript : ''}${priv ? '' : chatWidget}</body></html>`;

}

// ---------- Public parcel check: the Land front door ----------
// One box: an address OR a folio / parcel number (full or partial). Runs the
// platform's existing land-intelligence lookup (module 01 + the nationwide
// provider registry) and returns the property's full picture. Every fact
// names its source; a fact with no source comes back null and the page says
// "no source" — nothing is ever guessed. Rules (setbacks, coverage) come from
// the human-encoded zoning_districts table only; DEMO SAMPLE rows never count
// as a source.
type Fact = { label: string; value: string | null; source?: string; note?: string };

export async function folioCandidates(db: any, state: string, county: string, prefix: string): Promise<Array<{ folio: string; address: string }>> {
  const src = pickSource(db, 'parcel', state, county, null);
  if (!src?.config?.url || !src.config.idField || !src.config.addressField) return [];
  const where = `${src.config.idField} LIKE '${prefix.replace(/[^0-9]/g, '')}%'`;
  const url = `${src.config.url}?${new URLSearchParams({ where, outFields: `${src.config.idField},${src.config.addressField}`, returnGeometry: 'false', resultRecordCount: '6', f: 'json' })}`;
  try {
    const res = await (globalThis as any).fetch(url, typeof AbortSignal !== 'undefined' && typeof (AbortSignal as any).timeout === 'function' ? { signal: (AbortSignal as any).timeout(20000) } : undefined);
    if (!res.ok) return [];
    const body = await res.json();
    return (body?.features ?? []).map((f: any) => ({ folio: String(f.attributes?.[src.config.idField!] ?? ''), address: String(f.attributes?.[src.config.addressField!] ?? '') })).filter((x: any) => x.folio);
  } catch { return []; }
}

// The county's FullAddress often already ends with the city — don't repeat it.
export function fullAddress(intel: LandIntel): string {
  if (!intel.address) return '';
  const city = (intel.mailingCity ?? '').trim();
  if (city && !intel.address.toUpperCase().endsWith(city.toUpperCase())) return `${intel.address}, ${city}`;
  return intel.address;
}

export function parcelReport(db: any, intel: LandIntel) {
  const layer = (name: string) => intel.layers.find((l) => l.layer === name);
  const facts: Fact[] = [];
  const num = (n: number) => n.toLocaleString('en-US');
  facts.push({ label: 'Parcel (folio)', value: intel.parcelId, source: layer('parcel')?.source ?? undefined });
  facts.push({ label: 'Address on record', value: intel.address ? fullAddress(intel) : null, note: 'The county record for this parcel carries no site address.' });
  // Owner of record (Defect #42, Dec 20 2026 — a Smart Land check returned
  // the WRONG lot for a Willow address and it was accepted sight-unseen):
  // when the county source publishes the owner, the report names them, so
  // the person accepting the lot confirms address + folio + owner against
  // the county record first. A source with no owner field says so.
  facts.push({ label: 'Owner on record', value: intel.owner ?? null, source: layer('parcel')?.source ?? undefined, note: 'The county parcel source does not publish an owner name for this parcel.' });
  facts.push({
    label: 'Lot size',
    value: intel.lotAreaSqFt ? `${num(Math.round(intel.lotAreaSqFt))} sq ft (${(intel.lotAreaSqFt / 43560).toFixed(2)} acres)${intel.lotWidthFt && intel.lotDepthFt ? ` — about ${intel.lotWidthFt} × ${intel.lotDepthFt} ft` : ''}` : null,
    source: layer('parcel')?.source ?? undefined, note: 'The county record does not carry the lot size for this parcel.',
  });
  // Perimeter (Miguel, Dec 2 2026 — the LandTech-pattern site card carries
  // lot area AND perimeter): computed server-side from the FULL county
  // ring, the same geometry the lot size comes from — never measured from
  // the thinned ring the map draws, and never a width×depth rectangle.
  if (intel.lotPerimeterFt) facts.push({ label: 'Perimeter', value: `${num(intel.lotPerimeterFt)} ft — the parcel outline, from the county geometry`, source: layer('parcel')?.source ?? undefined });
  if (intel.zoningCode) facts.push({ label: 'Zoning', value: intel.zoningCode + (intel.zoningAllowsSingleFamilyHint ? ' — single-family homes are typical in this district' : ''), source: layer('zoning')?.source ?? undefined });
  else facts.push({ label: 'Zoning', value: null, note: 'No zoning source answered for this parcel’s jurisdiction yet — for example, inside a city whose zoning layer is not loaded.' });

  // Smart Land v0.1 (Phase 0): the cited rule packs are the first source for
  // district standards. Every number they state is VERIFIED with its
  // ordinance citation; keys the pack does not carry stay "no source". The
  // human-encoded zoning_districts table still drives the buildable math
  // below (it carries stories, which the ordinance tables do not state the
  // same way) and remains the fallback when no pack covers the district.
  const smart: EvalResult | null = evaluateForParcel(loadRulePacks(), {
    municipalityId: intel.municipalityId, zoningSourceMunicipality: intel.zoningSourceMunicipality,
    zoningCode: intel.zoningCode, lotSqFt: intel.lotAreaSqFt,
  });
  const sfact = (key: string) => smart?.facts.find((f) => f.key === key && f.status === 'VERIFIED');
  const cite = (f: { citation: { ordinance: string; section: string; retrieved: string } | null }) => f.citation ? `${f.citation.ordinance}, ${f.citation.section} (retrieved ${f.citation.retrieved})` : undefined;

  // Rules only from the encoded district table, and never from DEMO rows.
  let rules: any = null, rulesSource: string | null = null;
  if (intel.municipalityId && intel.zoningCode) {
    const z = one(db, 'SELECT json, source FROM zoning_districts WHERE municipality_id = ? AND code = ?', intel.municipalityId, intel.zoningCode);
    if (z && !/DEMO/i.test(String(z.source))) { try { rules = JSON.parse(z.json); rulesSource = String(z.source); } catch { rules = null; } }
  }
  const sbF = sfact('setback_front_ft'), sbS = sfact('setback_side_ft'), sbR = sfact('setback_rear_ft');
  if (sbF && sbS && sbR) facts.push({ label: 'Setbacks', value: `Front ${sbF.value} ft · rear ${sbR.value} ft · sides ${sbS.value} ft`, source: cite(sbF) });
  else if (rules) facts.push({ label: 'Setbacks', value: `Front ${rules.setbacksFt.front} ft · rear ${rules.setbacksFt.rear} ft · sides ${rules.setbacksFt.side} ft`, source: rulesSource ?? undefined });
  else if (intel.zoningCode === 'PD') facts.push({ label: 'Setbacks', value: null, source: layer('zoning')?.source ?? undefined, note: 'Zoning is PD (Planned Development): this parcel’s setbacks and standards are set by its own approved planned-development ordinance (City of Tampa), not by the standard district table — so no table numbers are quoted. The district itself is confirmed by the source named here.' });
  else if (intel.zoningCode) facts.push({ label: 'Setbacks', value: null, source: layer('zoning')?.source ?? undefined, note: `District ${intel.zoningCode} is confirmed by the source named here, but its cited standards are not in the loaded rule pack yet — no numbers are quoted until they are.` });
  else facts.push({ label: 'Setbacks', value: null, note: 'The setback rules for this district are not loaded yet — no source.' });

  // The rest of the cited district standards, each with its citation — and an
  // explicit "no source" row for the caps the pack does not carry (building
  // coverage and impervious surface are DIFFERENT caps and stay separate).
  if (smart?.district) {
    const minLot = sfact('min_lot_sqft');
    if (minLot) facts.push({ label: 'District minimum lot', value: `${num(minLot.value as number)} sq ft`, source: cite(minLot) });
    const height = sfact('max_height_ft');
    if (height) facts.push({ label: 'Max height', value: `${height.value} ft`, source: cite(height) });
    for (const [key, label] of [['max_lot_coverage_pct', 'Lot coverage (building)'], ['max_impervious_pct', 'Impervious surface'], ['max_far', 'Floor area ratio (FAR)']] as Array<[string, string]>) {
      const f = sfact(key);
      if (f) facts.push({ label, value: key === 'max_far' ? String(f.value) : `${f.value}% of the lot`, source: cite(f) });
      else facts.push({ label, value: null, note: `No verified source carries this number for district ${smart.district} yet — not loaded, never guessed.` });
    }
    const lotFlag = smart.facts.find((f) => f.key === 'lot_vs_table_minimum');
    if (lotFlag) facts.push({ label: 'Existing lot — needs review', value: 'Flagged for review', source: cite(lotFlag), note: lotFlag.message ?? undefined });
  }

  const floodL = layer('flood');
  if (intel.floodZone) facts.push({ label: 'Flood zone', value: `${intel.floodZone}${intel.floodZoneSubtype ? ` (${intel.floodZoneSubtype})` : ''}${intel.baseFloodElevationFt ? ` · base flood elevation ${intel.baseFloodElevationFt} ft` : ''}`, source: floodL?.source ?? undefined });
  else if (floodL?.status === 'none_at_point') facts.push({ label: 'Flood zone', value: 'Outside the mapped flood hazard area', source: floodL?.source ?? undefined });
  else facts.push({ label: 'Flood zone', value: null, note: 'No flood source answered for this parcel yet.' });
  // Wetlands: the packs carry the jurisdiction's cited setback rules, but
  // whether THIS parcel touches a wetland is a screening question — in
  // Hillsborough only an EPC determination is authoritative — so the value
  // stays "no source" and the note carries the cited rule.
  const wetlandNote = smart?.jurisdictionId === 'us-fl-hillsborough-county'
    ? 'Setbacks on record: 30 ft from a Conservation Area, 50 ft from a Preservation Area (Hillsborough County Land Development Code, Sec. 4.01.07). Whether this parcel touches a wetland needs an EPC determination — map layers are screening only.'
    : smart?.jurisdictionId === 'us-fl-tampa'
      ? 'Wetland protection and buffers are governed by City of Tampa Code Sec. 27-286, with an EPC permit in city review where applicable. The section’s numeric buffer widths are not loaded yet — no source.'
      : 'No wetlands source is loaded yet — no source.';
  facts.push({ label: 'Wetlands', value: null, note: wetlandNote });
  // Water / sewer: the nearest-main distance is the hard answer when the
  // Tampa-network sources found one (Miguel, Dec 1, 2026 — the City of
  // Tampa map answers this for any address, so do we). The service-area
  // polygon (which names its provider) is the next answer; a searched
  // radius with no main in it is stated plainly, never dressed up.
  const util = intel.utilityLines ?? null;
  const provider = (name: string) => { const v = layer(name)?.value?.provider; return typeof v === 'string' && v ? v : null; };
  if (util?.waterMain) facts.push({ label: 'Water', value: `Nearest city water main ≈ ${num(util.waterMain.distanceFt)} ft away${util.waterMain.diameterIn ? ` — ${util.waterMain.diameterIn} in main` : ''}${util.waterMain.material ? ` (${util.waterMain.material})` : ''}`, source: util.waterMain.source });
  else if (intel.water === 'public') facts.push({ label: 'Water', value: `Public water service area${provider('water_service') ? ` — ${provider('water_service')}` : ''}`, source: layer('water_service')?.source ?? undefined, note: util ? `No City of Tampa water main found within ${num(util.searchedRadiusFt)} ft of this parcel.` : undefined });
  else facts.push({ label: 'Water', value: null, source: layer('water_service')?.source ?? undefined, note: util ? `No City of Tampa water main found within ${num(util.searchedRadiusFt)} ft of this parcel, and no water service-area source covers this point — not confirmed.` : 'Not confirmed by a source at this point.' });
  if (util?.sewerMain) facts.push({ label: 'Sewer', value: `Nearest city sewer main ≈ ${num(util.sewerMain.distanceFt)} ft away — ${util.sewerMain.kind}${util.sewerMain.diameterIn ? `, ${util.sewerMain.diameterIn} in` : ''}${util.sewerMain.material ? ` (${util.sewerMain.material})` : ''}`, source: util.sewerMain.source });
  else if (intel.sewer === 'public') facts.push({ label: 'Sewer', value: `Public sewer service area${provider('sewer_service') ? ` — ${provider('sewer_service')}` : ''}`, source: layer('sewer_service')?.source ?? undefined, note: util ? `No City of Tampa sewer main found within ${num(util.searchedRadiusFt)} ft of this parcel.` : undefined });
  else facts.push({ label: 'Sewer', value: null, source: layer('sewer_service')?.source ?? undefined, note: util ? `No City of Tampa sewer main found within ${num(util.searchedRadiusFt)} ft of this parcel, and no sewer service-area source covers this point — not confirmed.` : 'Not confirmed by a source at this point.' });
  if (intel.futureLandUse) facts.push({ label: 'Future land use', value: intel.futureLandUse, source: layer('future_land_use')?.source ?? undefined });
  if (intel.codeEnforcementOpenCases != null) facts.push({ label: 'Open code cases', value: String(intel.codeEnforcementOpenCases), source: layer('code_enforcement')?.source ?? undefined });

  const verdict: string[] = [];
  let buildable: Record<string, number> | null = null;
  if (rules && intel.lotWidthFt && intel.lotDepthFt && intel.lotAreaSqFt) {
    const bw = Math.max(0, intel.lotWidthFt - 2 * rules.setbacksFt.side);
    const bd = Math.max(0, intel.lotDepthFt - rules.setbacksFt.front - rules.setbacksFt.rear);
    const setbackArea = bw * bd;
    const covCap = Math.floor((intel.lotAreaSqFt * rules.maxCoveragePct) / 100);
    const footprint = Math.min(setbackArea, covCap);
    let total = footprint * rules.maxStories;
    if (rules.maxFar != null) total = Math.min(total, Math.floor(intel.lotAreaSqFt * rules.maxFar));
    buildable = { buildableWidthFt: bw, buildableDepthFt: bd, buildableAreaSqFt: setbackArea, maxFootprintSqFt: footprint, maxHomeSqFt: total, maxStories: rules.maxStories, maxHeightFt: rules.maxHeightFt, maxCoveragePct: rules.maxCoveragePct };
    if (!rules.singleFamilyAllowed) verdict.push(`Zoning ${intel.zoningCode} does not allow a single-family home on this parcel.`);
    else {
      verdict.push(`A single-family home is allowed here (${intel.zoningCode}). After the setbacks, the building area is about ${bw} × ${bd} ft — ${num(setbackArea)} sq ft.`);
      verdict.push(`Lot coverage is capped at ${rules.maxCoveragePct}%, so the largest footprint is about ${num(footprint)} sq ft and the largest home about ${num(total)} sq ft over ${rules.maxStories} ${rules.maxStories === 1 ? 'story' : 'stories'} (max height ${rules.maxHeightFt} ft).`);
    }
  } else if (smart?.district) {
    const bits: string[] = [];
    if (sbF && sbS && sbR) bits.push(`setbacks front ${sbF.value} ft · side ${sbS.value} ft · rear ${sbR.value} ft`);
    const height = sfact('max_height_ft');
    if (height) bits.push(`max height ${height.value} ft`);
    verdict.push(`Rule pack loaded — Coverage Tier ${smart.tier}: the ${smart.district} standards are cited from ${smart.jurisdictionName}’s code${bits.length ? ` — ${bits.join(', ')}` : ''}. The buildable area is computed only when the district’s full envelope inputs are encoded, so no envelope is invented here.`);
    for (const w of smart.warnings) verdict.push(`Needs review: ${w}`);
  } else {
    verdict.push('We found the parcel in the records named above. The zoning rules for its district are not loaded yet, so the buildable area is not computed — when a rule has no source, we say so instead of guessing it.');
  }
  if (intel.matchedBy === 'address') verdict.push('This parcel was matched by the address text in the county record — before you put it on your record, confirm the folio and the owner on record above are the lot you mean. A near-matching address can be a different lot.');
  if (intel.floodZone && /^(A|AE|AH|AO|V|VE)/.test(intel.floodZone)) verdict.push(`Flood zone ${intel.floodZone} is a high-risk zone — plan on flood insurance${intel.baseFloodElevationFt ? ` and a finished floor above ${intel.baseFloodElevationFt} ft elevation` : ''}.`);
  else if (intel.floodZone) verdict.push(`Flood zone ${intel.floodZone}: not a high-risk flood zone.`);

  // Smart Land map layout (Miguel, Dec 2 2026 — "map it like that", modeled
  // on LandTech's product page): the same check, presented map-first. The
  // map payload carries ONLY what the sources actually returned: the
  // parcel's own polygon (the same county/FDOR geometry the lot size is
  // computed from), each layer's point answer, and the buildable envelope
  // the encoded rules produced. A layer with no loaded source is listed as
  // 'no_source' so the layer panel shows it unavailable — never a drawn
  // guess, and neighboring parcels are never drawn (no source returns them).
  const setbacksFact = facts.find((f) => f.label === 'Setbacks');
  const floodL2 = layer('flood');
  const mapLayers: Array<{ key: string; label: string; state: 'data' | 'no_source'; value: string | null; source: string | null }> = [
    { key: 'zoning', label: 'Zoning', state: intel.zoningCode ? 'data' : 'no_source', value: intel.zoningCode, source: layer('zoning')?.source ?? null },
    { key: 'future_land_use', label: 'Future land use', state: intel.futureLandUse ? 'data' : 'no_source', value: intel.futureLandUse, source: layer('future_land_use')?.source ?? null },
    { key: 'flood', label: 'Flood zone', state: intel.floodZone || floodL2?.status === 'found' || floodL2?.status === 'none_at_point' ? 'data' : 'no_source', value: intel.floodZone ?? (floodL2?.status === 'none_at_point' ? 'Outside the mapped flood hazard area' : null), source: floodL2?.source ?? null },
    // Wetland PRESENCE on this parcel has no loaded source — the cited
    // buffer rules live in the facts above; presence stays "no source".
    { key: 'wetlands', label: 'Wetlands', state: 'no_source', value: null, source: null },
    { key: 'water', label: 'Water', state: util?.waterMain || intel.water === 'public' ? 'data' : 'no_source', value: util?.waterMain ? `Nearest main ≈ ${num(util.waterMain.distanceFt)} ft away` : intel.water === 'public' ? 'Public water service area' : null, source: util?.waterMain?.source ?? layer('water_service')?.source ?? null },
    { key: 'sewer', label: 'Sewer', state: util?.sewerMain || intel.sewer === 'public' ? 'data' : 'no_source', value: util?.sewerMain ? `Nearest main ≈ ${num(util.sewerMain.distanceFt)} ft away` : intel.sewer === 'public' ? 'Public sewer service area' : null, source: util?.sewerMain?.source ?? layer('sewer_service')?.source ?? null },
    { key: 'rules', label: 'District rules & envelope', state: setbacksFact?.value ? 'data' : 'no_source', value: setbacksFact?.value ?? null, source: setbacksFact?.source ?? null },
    { key: 'code_enforcement', label: 'Code enforcement', state: intel.codeEnforcementOpenCases != null ? 'data' : 'no_source', value: intel.codeEnforcementOpenCases != null ? `${intel.codeEnforcementOpenCases} open case${intel.codeEnforcementOpenCases === 1 ? '' : 's'}` : null, source: layer('code_enforcement')?.source ?? null },
  ];
  const map = {
    geometry: intel.parcelRing?.length ? { type: 'Polygon', coordinates: [intel.parcelRing] } : null,
    center: intel.centroid,
    zoningCode: intel.zoningCode, futureLandUse: intel.futureLandUse,
    floodZone: intel.floodZone, floodHighRisk: !!intel.floodZone && /^(A|AE|AH|AO|V|VE)/.test(intel.floodZone),
    buildable,
    layers: mapLayers,
  };

  return {
    found: true,
    state: intel.state, county: intel.county,
    // matchedBy + owner ride along so every surface that offers "make this
    // my lot" can demand an explicit confirmation of the county record
    // (Defect #42): an address-text match is the fallible one.
    matchedBy: intel.matchedBy,
    parcel: { folio: intel.parcelId, address: fullAddress(intel), municipalityId: intel.municipalityId, owner: intel.owner ?? null },
    facts, buildable, verdict, map,
    // Smart Land Phase 0 additions — the existing contract above is unchanged.
    coverageTier: smart?.tier ?? (intel.zoningCode ? 'C' : 'D'),
    smartLand: smart ? {
      engine: 'smartland-0.1-ts-port', tier: smart.tier,
      jurisdictionId: smart.jurisdictionId, jurisdictionName: smart.jurisdictionName, district: smart.district,
      facts: smart.facts, warnings: smart.warnings, codeNotes: smart.codeNotes,
      wetlandBuffers: smart.wetlandBuffers, waterSewerWorkflow: smart.waterSewerWorkflow, provisions: smart.provisions,
    } : null,
    completeness: intel.completeness, fetchedAt: intel.fetchedAt,
    utilities: util,
  };
}


// Smart Land page agent (Dec 3, 2026): pull a checkable parcel out of a
// conversational question — a street address ("Check the lot at 4422 W
// Euclid Ave, Tampa FL — what does it allow?", or the bare address on its
// own) or a folio named as one. Returns null when the question carries no
// parcel, so ordinary questions keep the guide answer.
export function extractParcelQuery(raw: unknown): string | null {
  const q = String(raw ?? '').slice(0, 500).trim();
  if (!q) return null;
  const folio = q.match(/(?:folio|parcel(?:\s*(?:no\.?|number|id))?)\D{0,12}(\d[\d\s-]{4,}\d)/i);
  if (folio) return folio[1].replace(/[\s-]/g, '');
  // Drop the question tail first ("— what does it allow?", "?"), then take
  // the street address with its optional ", City" / ", ST ZIP" tail.
  const head = q.split(/\s+[—–-]\s+|\?/)[0];
  const addr = head.match(/(\d{1,6}\s+[A-Za-z0-9 .'-]+?\b(?:St|Street|Ave|Avenue|Blvd|Boulevard|Rd|Road|Dr|Drive|Ln|Lane|Ct|Court|Cir|Circle|Way|Hwy|Highway|Ter|Terrace|Pl|Place|Trl|Trail)\b(?:\s*,\s*[A-Za-z][A-Za-z .'-]*)?(?:\s*,?\s*[A-Z]{2}\s+\d{5}(?:-\d{4})?)?)/i);
  if (addr) return addr[1].replace(/\s+/g, ' ').trim().replace(/[\s,]+$/, '');
  return null;
}


// The check report in plain words for the chat: Tier, the sourced facts
// with their sources named, an honest "no source" where nothing answered,
// and the report's own verdict — never a figure the report does not carry.
export function parcelCheckAnswer(rep: any): string {
  if (!rep || rep.found !== true) {
    if (rep?.candidates?.length) return `${rep.message} ${rep.candidates.map((c: any) => `${c.folio}${c.address ? ` — ${c.address}` : ''}`).join('; ')}. Tell me the folio and I'll run the full check on it.`;
    return rep?.message ?? 'The check could not run just now — try the parcel check on this page.';
  }
  const fact = (label: string) => (rep.facts ?? []).find((f: any) => f.label === label);
  const line = (label: string, name?: string) => {
    const f = fact(label);
    if (!f) return null;
    if (f.value) return `${name ?? label}: ${f.value}${f.source ? ` (source: ${f.source})` : ''}.`;
    return `${name ?? label}: no source${f.note ? ` — ${f.note}` : ''}`;
  };
  const head = `Here's the real check for ${rep.parcel?.address || `folio ${rep.parcel?.folio}`} — Coverage Tier ${rep.coverageTier ?? 'D'}${rep.parcel?.folio ? `, folio ${rep.parcel.folio}` : ''}.`;
  const parts = [head,
    line('Lot size'), line('Zoning'), line('Setbacks'), line('Max height', 'Height cap'),
    line('Lot coverage (building)', 'Lot coverage'), line('Flood zone'), line('Water'), line('Sewer'),
    line('Future land use'),
    ...(rep.verdict ?? []).map((v: string) => `What it allows: ${v}`),
  ].filter(Boolean);
  return parts.join(' ');
}

// The parcel check itself, shared by the /public/parcel-check route and
// the Smart Land page agent (brain-chat): one code path, one set of
// sources — the chat never runs a second, weaker check.
export async function runParcelCheck(db: any, body: any) {
    const q = String(body.query ?? body.address ?? body.folio ?? '').trim().slice(0, 120);
    if (!q) throw bad('Enter an address or a folio number');
    let state = String(body.state ?? 'FL').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 2) || 'FL';
    let county = String(body.county ?? 'hillsborough').toLowerCase().replace(/[^a-z-]/g, '') || 'hillsborough';
    const digits = q.replace(/[\s-]/g, '');
    const isFolio = /^[0-9]+$/.test(digits) && digits.length >= 3 && !/[a-zA-Z]/.test(q);
    // Where a county (unincorporated) zoning layer exists, ask it directly
    // when the first pass could not name the jurisdiction — the layer
    // itself decides by the point: inside a city it answers nothing, and
    // the report keeps "no source" for zoning.
    const withCountyZoning = async (run: (municipality?: string) => Promise<LandIntel>): Promise<LandIntel> => {
      const first = await run(undefined);
      if (first.municipalityId || first.zoningCode) return first;
      try {
        const second = await run(`${county}-unincorporated`);
        return second.zoningCode ? second : first;
      } catch { return first; }
    };
    if (!isFolio) {
      // Resolve the address to its real county before searching anything.
      let census: Awaited<ReturnType<typeof censusByAddress>> = null;
      try { census = await censusByAddress(q); } catch { census = null; }
      if (census) { state = census.state; county = census.county; }
      try {
        const intel = await withCountyZoning((m) => lookup(db, { state, county, address: q, municipality: m, point: census?.point ?? null, census }));
        return parcelReport(db, intel);
      } catch (e: any) {
        if (e instanceof HttpError && e.status === 404) {
          if (/No parcel source/i.test(e.message)) {
            const name = census?.countyName ?? `${county} County`;
            return { found: false, covered: false, county: name, message: `That address is in ${name}. Parcel records for that county are not loaded yet, so this parcel cannot be checked yet. Nothing was guessed.` };
          }
          const name = census?.countyName ?? `${county} County`;
          // Before the dead end, one more chance (CARD 2026-12-20-1632):
          // the county writes addresses in its own format, so an ordinary
          // typed address can miss the exact match while the county's own
          // list holds the parcel under a slightly different spelling.
          // Offer those as a pick-list instead of "unable to locate".
          const near = await addressCandidates(db, { state, county, address: q, limit: 6 }).catch(() => []);
          if (near.length) return { found: false, covered: true, candidates: near.map((x) => ({ folio: x.folio, address: x.city && !x.address.toUpperCase().endsWith(x.city.toUpperCase()) ? `${x.address}, ${x.city}` : x.address })), message: `That exact address is not in the ${name} record as typed — is it one of these?` };
          return { found: false, covered: true, message: `No parcel matched that address in the ${name} records the live check covers. Check the address, or try the folio / parcel number — and we will not guess.` };
        }
        throw e;
      }
    }
    try {
      const intel = await withCountyZoning((m) => lookup(db, { state, county, parcelId: digits, municipality: m }));
      return parcelReport(db, intel);
    } catch (e: any) {
      // An exact miss on a partial folio: offer the parcels that start with it.
      if (!(e instanceof HttpError) || e.status !== 404 || /No parcel source/i.test(e.message)) throw e;
      const cands = await folioCandidates(db, state, county, digits);
      if (!cands.length) return { found: false, covered: true, message: 'No parcel matched that folio in the county records the live check covers. Check the number, or try the street address.' };
      if (cands.length === 1) return parcelReport(db, await withCountyZoning((m) => lookup(db, { state, county, parcelId: cands[0].folio, municipality: m })));
      return { found: false, candidates: cands, message: `More than one parcel starts with ${digits} — pick yours:` };
    }
  }

// Address type-ahead (CARD 2026-12-20-1632, Miguel Dec 20 2026): as the
// visitor types in the land-check box, offer the real addresses so they
// pick theirs and scroll to it — the Census match when the typed text
// already resolves, plus the county parcel source's own addresses that
// start the same way. Picking one fills the box and the normal parcel
// check runs on it. Folio prefixes reuse the check's own candidate
// query. Suggestions are best-effort: a source failure answers with
// what it has, never an error page.
export async function runAddressSuggest(db: any, body: any) {
  const query = String(body?.query ?? '').trim().slice(0, 120);
  const suggestions: Array<{ label: string; value: string; kind: string; folio?: string }> = [];
  if (query.length < 3) return { suggestions };
  const digits = query.replace(/[\s-]/g, '');
  const normState = (v: unknown) => String(v ?? 'FL').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 2) || 'FL';
  const normCounty = (v: unknown) => String(v ?? 'hillsborough').toLowerCase().replace(/[^a-z-]/g, '') || 'hillsborough';
  if (/^[0-9]+$/.test(digits) && digits.length >= 3 && !/[a-zA-Z]/.test(query)) {
    for (const cd of await folioCandidates(db, normState(body?.state), normCounty(body?.county), digits)) suggestions.push({ label: cd.address ? `${cd.folio} — ${cd.address}` : cd.folio, value: cd.folio, kind: 'folio', folio: cd.folio });
    return { suggestions: suggestions.slice(0, 8) };
  }
  let state = normState(body?.state);
  let county = normCounty(body?.county);
  let census: Awaited<ReturnType<typeof censusByAddress>> = null;
  try { census = await censusByAddress(query); } catch { census = null; }
  if (census) {
    state = census.state; county = census.county;
    if (census.matchedAddress) suggestions.push({ label: census.matchedAddress, value: census.matchedAddress, kind: 'address' });
  }
  const seen = new Set(suggestions.map((s) => s.label.toUpperCase()));
  for (const cd of await addressCandidates(db, { state, county, address: query, limit: 8 })) {
    const label = cd.city && !cd.address.toUpperCase().endsWith(cd.city.toUpperCase()) ? `${cd.address}, ${cd.city}` : cd.address;
    if (seen.has(label.toUpperCase())) continue;
    seen.add(label.toUpperCase());
    suggestions.push({ label, value: cd.address, kind: 'parcel', folio: cd.folio });
  }
  return { suggestions: suggestions.slice(0, 8) };
}

export function mount(app: App) {
  app.get('/public/site-config', 'public', (c) => {
    const cfg = siteConfig(c.db);
    return { brand: cfg.brand, mode: process.env.CP_SITE_MODE === 'public' ? 'public' : 'private', tiers: Object.fromEntries(TIERS.map((t) => [t, { label: TIER_LABEL[t], offered: cfg.tiers?.[t]?.offered !== false, note: cfg.tiers?.[t]?.note ?? null, monthlyCents: cfg.tiers?.[t]?.offered === false ? null : cfg.tiers?.[t]?.monthlyCents ?? null, includedGb: cfg.tiers?.[t]?.includedGb ?? null }])) };
  });

  app.post('/public/checkout-intent', 'public', (c) => {
    if (process.env.CP_SITE_MODE !== 'public') throw new HttpError(403, 'Sign-ups open at public launch');
    rateLimit(String(c.headers['x-forwarded-for'] ?? 'local').split(',')[0]);
    requireFields(c.body, ['name', 'email', 'tier']);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(c.body.email))) throw bad('Enter a valid email');
    if (!TIERS.includes(c.body.tier)) throw bad('Pick a package');
    if (siteConfig(c.db).tiers?.[c.body.tier]?.offered === false) throw bad('That package is not offered yet');
    const id = newId('lead');
    const receipt = getStartedReceipt(id);
    run(c.db, 'INSERT INTO leads (id, json, created_at) VALUES (?,?,?)', id, JSON.stringify({
      name: String(c.body.name).slice(0, 120), email: String(c.body.email).slice(0, 200).toLowerCase(), company: String(c.body.company ?? '').slice(0, 200),
      tier: c.body.tier, message: String(c.body.message ?? '').slice(0, 2000),
      // Defect #27: the lead itself carries the routing the submitter was
      // shown — recipient, reviewer, approver, status — so the admin queue
      // and the submitter's receipt can never disagree.
      accessStatus: receipt.status, accessRecipient: receipt.recipient, accessReviewer: receipt.reviewer, accessApprover: receipt.approver }), now());
    return { received: true, receipt, next: `Received by ${receipt.recipient}. ${receipt.approver}. Reference ${id} — keep it; it is the record of this request.` };
  });

  // Public Brain chat — scoped platform Q&A only (see brainAnswer). No tools,
  // no tenant data, no writes; rate-limited per IP.
  app.post('/public/brain-chat', 'public', async (c) => {
    if (process.env.CP_SITE_MODE !== 'public') throw new HttpError(403, 'Chat opens at public launch');
    chatRateLimit(String(c.headers['x-forwarded-for'] ?? 'local').split(',')[0]);
    requireFields(c.body, ['question']);
    const hub = agentHubForPath(String(c.body.path ?? ''));
    const page = c.body.page ?? c.body.hub;
    // Smart Land agent tools (Dec 3, 2026): on the Land pages, a question
    // carrying an address or folio runs the REAL public parcel check (the
    // same runParcelCheck the page's own form uses) and the agent explains
    // the sourced result. Read-only — no propose/confirm needed. Any other
    // question keeps the page-aware guide answer.
    if (hub === 'land' || page === 'land') {
      const query = extractParcelQuery(c.body.question);
      if (query) {
        try { return { answer: parcelCheckAnswer(await runParcelCheck(c.db, { query })), hub }; }
        catch (e: any) {
          if (e instanceof HttpError && e.status === 404) return { answer: 'No parcel matched that in the county records the live check covers — check the address, or try the folio / parcel number. Nothing was guessed.', hub };
          if (e instanceof HttpError && e.status === 429) throw e;
          return { answer: 'The parcel check could not reach the records just now — try again in a moment, or use the parcel check on this page.', hub };
        }
      }
    }
    // Lending agent tools (Dec 3, 2026): on the Lending pages, a question
    // about the first question / which loan fits / what a file still needs
    // answers from the REAL first question (module 39's LENDING_INTENTS,
    // the same data GET /lend/first-question serves). Signed out, the
    // missing-items part is answered honestly: brain-chat is public and
    // cannot see a file — signed in, the shell routes to
    // POST /lend/agent/command, which reads the real /lend/agent read.
    if (hub === 'lending' || page === 'lending') {
      const q = String(c.body.question ?? '');
      if (/first question|which loan|loan (type )?fits|what.*missing|missing.*(file|items)|file.*(need|missing)|still need/i.test(q)) {
        return { answer: `${firstQuestionAnswer()} For your own file's missing items: sign in and ask me here — signed in, I read your real file on the Lending record and name exactly what it still needs. Signed out, I cannot see your file, so I will not guess at its items.`, hub };
      }
    }
    // Welcome agent tools (Dec 3, 2026): on the Welcome Hub, a conversational
    // start runs over module 50's REAL intake — the same createIntakeRecord
    // the door-entry form and POST /intake use, whose records the desk queue
    // (GET /admin/welcome/queue) shows. With the fields the visitor gave
    // (door, name, email) the record is created on the spot and the answer
    // carries its real id + claim code; with any field missing, the agent
    // asks for exactly that field and creates NOTHING — details are never
    // invented, and a signed-out start is the hub's designed door entry
    // (claimable at sign-up), never a fake signed-in record.
    if (hub === 'welcome' || page === 'welcome') {
      const ex = extractIntakeStart(c.body.question);
      if (ex.wantsStart) {
        if (!ex.missing.length && ex.door && ex.name && ex.email) {
          const rec = createIntakeRecord(c.db, { kind: 'role', email: ex.email, data: { door: ex.door, name: ex.name, source: 'welcome-agent-chat' } });
          return { answer: welcomeIntakeStartedAnswer(rec, ex.door), hub, intakeId: rec.intakeId };
        }
        return { answer: welcomeIntakeAsk(ex.missing), hub };
      }
    }
    // Build agent tools (Dec 4, 2026): on the Build pages, a question about
    // stalled jobs / activity counts / the board answers AS the Build agent
    // over the REAL board read (module 61's buildBoardRead — the same work
    // orders, purchase orders, bills and Brain stall findings the /build
    // board itself counts). Signed out, the fallback is honest: brain-chat
    // is public and cannot see any job's board, so it names what the
    // signed-in agent reads and invents NO counts. Signed in, the shell
    // routes to POST /build/agent/command, which returns the real counts
    // and stalls, and a schedule shift is propose -> confirm only.
    if (hub === 'build' || page === 'build') {
      const q = String(c.body.question ?? '');
      if (/stall|activity|counts?|how many|board|jobs?\b/i.test(q) && /stall|activit|count|how many|which|what jobs|board/i.test(q)) {
        return { answer: 'I’m the Build agent, and the board I read is real: work orders, purchase orders and bills counted in the four lanes — Received, To Do, Pending Approval, Complete — plus the stall watch, the Brain’s open findings on jobs with no field evidence for 15 days (stalled), 30 days (escalated) or 45 days (critical). This chat is signed out, so it cannot see any job’s board — and I will not invent counts or name stalled jobs I cannot see. Sign in and ask me here: signed in, I read your real board — job search, the current activity counts and which jobs are stalled — and a schedule shift is proposed first and moves only when you confirm it.', hub: 'build' };
      }
    }
    // CFO agent tools (Dec 4, 2026): on the CFO pages, a question about
    // job cost vs budget / bills due / margin answers AS the Personal CFO
    // agent over the REAL books (module 27's jobCost + open bills — the
    // same records the signed-in books read). Signed out, the fallback is
    // honest: brain-chat is public and cannot see anyone's books, so it
    // names what the signed-in agent reads and invents NO figures.
    // Signed in, the shell routes to POST /cfo/agent/command, which
    // returns the real books, and a drafted entry is propose -> confirm
    // only.
    if (hub === 'cfo' || page === 'cfo' || page === 'accounting') {
      const q = String(c.body.question ?? '');
      if (/job cost|budget|bills?\s+(due|owed)|due\b|margin|books|invoic|profit/i.test(q)) {
        return { answer: 'I’m your Personal CFO agent, and the books I read are real: module 27’s job cost against the takeoff budget for every job — budget, committed, billed and paid by cost code — the open bills with their due dates, and margin from invoiced work against billed cost, all on the same double-entry journal the build writes to. This chat is signed out, so it cannot see your books — and I will not invent figures I cannot see. Sign in and ask me here: signed in, I answer from your real books — job cost vs budget, which bills are due and your margin — and if you ask me to draft a bill I propose the entry first; it posts to the books only when you confirm it.', hub: 'cfo' };
      }
    }
    // Permitting agent tools (Dec 4, 2026): on the Permitting pages, a
    // question about what a jurisdiction requires / the package checklist /
    // what is missing answers AS the Permitting agent over the REAL
    // module 09 desk (permitBrainAnswer — the jurisdiction checklists with
    // their sources, the same lists GET /public/permit-checklists serves).
    // Signed out, the missing-items part is honest: brain-chat is public
    // and cannot see anyone's package, so it names what the signed-in
    // agent reads and invents NO missing items. Signed in, the shell
    // routes to POST /permitting/agent/command, which reads the caller's
    // real packages, and a message for the record is propose -> confirm
    // only.
    if (hub === 'permitting' || page === 'permitting') {
      const q = String(c.body.question ?? '');
      if (/permit|package|checklist|require|missing|jurisdiction|municipal|seal|day 0/i.test(q)) {
        return { answer: permitBrainAnswer(c.db, q), hub: 'permitting' };
      }
    }
    // Home Record agent tools (Dec 3, 2026): on /home-record, a described
    // problem answers AS the Home Record agent over module 21's real
    // warranty tool + homeAccess — the category is read from the problem
    // itself, and the signed-out fallback is honest: brain-chat is public
    // and cannot open a ticket, so it explains that sign-in is needed and
    // that the signed-in flow is propose -> confirm (only the confirm
    // creates the ticket on the home's record). No ticket is invented.
    if (hub === 'homerecord' || page === 'homerecord' || page === 'home-record') {
      const q = String(c.body.question ?? '');
      if (isHomeProblem(q)) return { answer: homeRecordProblemAnswer(q), hub: 'homerecord' };
    }
    return { answer: brainAnswer(c.body.question, page), hub };
  });

  // Public parcel check — the Land front door. One box: an address OR a folio
  // / parcel number, full or partial. An ADDRESS is resolved by the U.S.
  // Census Geocoder first (Miguel's Land Hub v1 national layer, wired in
  // Dec 1, 2026): it names the state and county and puts the point on the
  // map, so the check searches the RIGHT county's records — Hillsborough
  // and Pasco from the county appraiser directly, every other Florida
  // county from the FDOR statewide cadastral, FEMA flood nationwide.
  // Coverage honesty: a county with no parcel source gets a plain
  // "not covered yet" answer naming the county — never a misleading
  // "not found" from searching the wrong county, and never silence.
  // Read-only, rate-limited.
  app.post('/public/parcel-check', 'public', async (c) => {
    // The team's Smart Land preview (CP_LAND_PREVIEW=1) may run the live check while the site is private.
    if (process.env.CP_SITE_MODE !== 'public' && String(process.env.CP_LAND_PREVIEW ?? '').trim() !== '1') throw new HttpError(403, 'Parcel check opens at public launch');
    parcelRateLimit(String(c.headers['x-forwarded-for'] ?? 'local').split(',')[0]);
    return runParcelCheck(c.db, c.body);
  });

  // Address type-ahead for the land-check box (CARD 2026-12-20-1632):
  // debounced keystrokes land here; the answer is a short pick-list.
  app.post('/public/address-suggest', 'public', async (c) => {
    if (process.env.CP_SITE_MODE !== 'public' && String(process.env.CP_LAND_PREVIEW ?? '').trim() !== '1') throw new HttpError(403, 'Address suggestions open at public launch');
    suggestRateLimit(String(c.headers['x-forwarded-for'] ?? 'local').split(',')[0]);
    return runAddressSuggest(c.db, c.body);
  });

  // Smart Land map data — the parcel fabric and the layer polygons for the
  // map's current view, from the same sources as the parcel check. A layer
  // with no source for the place answers state 'no_source' (the map labels
  // it, never draws a guess); a source that fails answers 'error'.
  app.post('/public/map-parcels', 'public', async (c) => {
    if (process.env.CP_SITE_MODE !== 'public') throw new HttpError(403, 'The map opens at public launch');
    mapRateLimit(String(c.headers['x-forwarded-for'] ?? 'local').split(',')[0]);
    const bbox = viewBBox(c.body);
    const state = String(c.body.state ?? 'FL').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 2) || 'FL';
    const county = String(c.body.county ?? 'hillsborough').toLowerCase().replace(/[^a-z-]/g, '') || 'hillsborough';
    try {
      const r = await parcelsInView(c.db, { state, county, bbox });
      if (!r) return { state: 'no_source', source: null, parcels: [] };
      return { state: 'data', source: r.source, parcels: r.parcels };
    } catch { return { state: 'error', source: null, parcels: [] }; }
  });

  app.post('/public/map-layer', 'public', async (c) => {
    if (process.env.CP_SITE_MODE !== 'public') throw new HttpError(403, 'The map opens at public launch');
    mapRateLimit(String(c.headers['x-forwarded-for'] ?? 'local').split(',')[0]);
    const bbox = viewBBox(c.body);
    const layer = String(c.body.layer ?? '') as Layer;
    if (!['zoning', 'future_land_use', 'flood', 'water_service', 'sewer_service'].includes(layer)) throw bad('That layer has no map polygons');
    const state = String(c.body.state ?? 'FL').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 2) || 'FL';
    const county = String(c.body.county ?? 'hillsborough').toLowerCase().replace(/[^a-z-]/g, '') || 'hillsborough';
    const municipality = c.body.municipality ? String(c.body.municipality).slice(0, 80) : null;
    try {
      const r = await layerPolygonsInView(c.db, { layer, state, county, municipality, bbox });
      if (!r) return { state: 'no_source', source: null, polygons: [] };
      return { state: 'data', source: r.source, polygons: r.polygons };
    } catch { return { state: 'error', source: null, polygons: [] }; }
  });

  // Miguel's decisions live here, not in code: tier prices, included storage, overage price.
  app.put('/admin/site', 'admin', (c) => {
    const cfg = siteConfig(c.db);
    if (c.body.brand) cfg.brand = String(c.body.brand).slice(0, 60);
    for (const t of TIERS) {
      const x = c.body.tiers?.[t];
      if (!x) continue;
      const v = (k: string) => (x[k] === null ? null : x[k] === undefined ? cfg.tiers?.[t]?.[k] ?? null : Number.isSafeInteger(x[k]) && x[k] >= 0 ? x[k] : (() => { throw bad(`${t}.${k} must be a whole number`); })());
      cfg.tiers[t] = { monthlyCents: v('monthlyCents'), includedGb: v('includedGb'), overageCentsPerGb: v('overageCentsPerGb'), offered: x.offered === undefined ? cfg.tiers?.[t]?.offered ?? true : !!x.offered, note: x.note === undefined ? cfg.tiers?.[t]?.note ?? null : (x.note ? String(x.note).slice(0, 80) : null) };
    }
    run(c.db, "INSERT INTO platform_settings (key, json, updated_at) VALUES ('site', ?, ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at", JSON.stringify(cfg), now());
    return cfg;
  });
  app.get('/admin/leads', 'admin', (c) => all(c.db, 'SELECT id, json, created_at FROM leads ORDER BY created_at DESC').map((r) => ({ id: r.id, createdAt: r.created_at, ...JSON.parse(r.json) })));
}
