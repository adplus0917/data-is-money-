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

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const TIER_LABEL: Record<string, string> = { free: 'Free', builder: 'Builder', pro: 'Pro', full: 'Full' };

export type SitePage = 'home' | 'pricing' | 'land' | 'design' | 'build' | 'accounting' | 'permitting' | 'warranty' | 'contact' | 'mission' | 'locations';

// The six areas, in Miguel's confirmed order. Copy rule: only capabilities the
// platform actually has (modules 01–36) — no invented features, no prices.
const AREAS: Array<{ key: SitePage; path: string; tab: string; grad: string; icon: string; title: string; img: string; tint: string; line: string; desc: string; points: Array<[string, string]>; items: Array<[string, string]> }> = [
  {
    key: 'land', path: '/land', tab: 'Land', grad: 'linear-gradient(135deg,#0e7c86,#38a3d1)', title: 'Land',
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
    key: 'design', path: '/design', tab: 'Design & Renderings', grad: 'linear-gradient(135deg,#38a3d1,#7cc4e8)', title: 'Design & Renderings',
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
    key: 'accounting', path: '/accounting', tab: 'Accounting', grad: 'linear-gradient(135deg,#e0a83c,#2fa36b)', title: 'Accounting',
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
    key: 'warranty', path: '/warranty', tab: 'Warranty & Service', grad: 'linear-gradient(135deg,#7cc4e8,#e0a83c)', title: 'Warranty & Service',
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

const chatWidget = `
<div id="brain" class="brain">
  <div id="brainPanel" class="brain-panel" hidden>
    <div class="brain-head"><strong>Ask the Brain</strong><span>BuildToKey’s guide — ask about the platform</span></div>
    <div id="brainLog" class="brain-log"><div class="bm bot">Hi — I’m the Brain. Ask me about Land, Design &amp; Renderings, Build, Accounting, Permitting &amp; Lender Proof, or Warranty &amp; Service.</div></div>
    <form id="brainForm" class="brain-form"><input id="brainInput" maxlength="500" placeholder="Ask about BuildToKey…" autocomplete="off"><button class="btn pri" type="submit">Ask</button></form>
  </div>
  <button id="brainBtn" class="brain-btn" type="button">Ask the Brain</button>
</div>
<script>
{const btn=document.getElementById('brainBtn'),panel=document.getElementById('brainPanel'),log=document.getElementById('brainLog'),form=document.getElementById('brainForm'),input=document.getElementById('brainInput');
btn.addEventListener('click',()=>{panel.hidden=!panel.hidden;if(!panel.hidden)input.focus();});
document.querySelectorAll('[data-brain-open]').forEach((el)=>{el.addEventListener('click',(e)=>{e.preventDefault();panel.hidden=false;panel.scrollIntoView({block:'nearest'});input.focus();});});
const add=(cls,text)=>{const d=document.createElement('div');d.className='bm '+cls;d.textContent=text;log.appendChild(d);log.scrollTop=log.scrollHeight;};
form.addEventListener('submit',async(e)=>{e.preventDefault();const q=input.value.trim();if(!q)return;add('me',q);input.value='';try{const r=await fetch('/api/v1/public/brain-chat',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({question:q})});const j=await r.json();add('bot',r.ok?j.answer:(j.error||'Something went wrong — try the Contact page.'));}catch(_){add('bot','I could not answer just now — please try the Contact page.');}});}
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
  { re: /sign ?up|get started|join|start|account|register/, answer: 'Use “Get started” on the Pricing page to request access, or the Contact page and the team will set you up. Homeowners, builders and lenders each get their own view of the same record.' },
  { re: /contact|human|person|call|email|phone|talk/, answer: 'You can reach the team through the Contact page — leave your name, email and what you need, and it goes straight to the team’s lead list.' },
  { re: /data|privacy|who owns|sell.*data|secure/, answer: 'Project data belongs to the project’s own people: builders keep their prices and margin, homeowners keep their home’s record. The platform’s learning uses anonymized patterns only — never a builder’s identity or prices.' },
  { re: /who|what is buildtokey|about/, answer: 'BuildToKey is one platform from land to keys: it checks the land, designs the house on the real lot, prices every choice with the builder’s own numbers, runs the build on verified proof, handles permitting and lender proof, and keeps the home’s record for life — warranty and service included.' },
  { re: /hello|hi|hey|hola/, answer: 'Hi — ask me anything about how BuildToKey works: Land, Design & Renderings, Build, Accounting, Permitting & Lender Proof, or Warranty & Service.' },
];
const BRAIN_FALLBACK = 'I answer questions about the BuildToKey platform — Land, Design & Renderings, Build, Accounting, Permitting & Lender Proof, and Warranty & Service. For anything else, the Contact page reaches the team directly.';

export function brainAnswer(raw: unknown): string {
  const q = String(raw ?? '').slice(0, 500).trim();
  if (!q) return 'Ask me anything about how BuildToKey works.';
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

  const areaTiles = `<div class="tiles">${AREAS.map((a) => `<a class="tile" href="${a.path}"><span class="tile-art" style="background:${a.grad}">${iconSvg(a.icon)}</span><span class="tile-body"><strong>${esc(a.tab)}</strong><span>${esc(a.points[0][0])} — ${esc(a.points[0][1].split('.')[0].toLowerCase())}.</span></span></a>`).join('')}</div>`;

  // Home page: the six areas as Wayfair-style photo category tiles — a real
  // photo on a soft coastal-tinted card, the area name and one line under it.
  const photoTiles = `<div class="photo-tiles">${AREAS.map((a) => `<a class="photo-tile" href="${a.path}"><span class="photo-tile-img" style="background:${a.tint}"><img src="${a.img}" alt="${esc(a.tab)}" loading="lazy"></span><span class="photo-tile-body"><strong>${esc(a.tab)}</strong><span>${esc(a.line)}</span></span></a>`).join('')}</div>`;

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
         <h2 id="start">Get started</h2>${leadForm('f', true, 'How many homes a year?')}</section>`;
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
      <div class="point"><h3>Our office</h3><p>Coastal Pointe Homes — the builder behind BuildToKey’s first homes.<br>4211 W Waters Ave Ste A<br>Tampa, FL 33614</p></div>
    </div></section>
         <section class="band"><h2 class="band-h">The whole platform</h2>${areaTiles}</section>`;
  } else if (page === 'home') {
    pageTitle = `${cfg.brand} — From land to keys, one honest price`;
    pageDesc = 'BuildToKey checks the land, designs the house on the real lot, prices every choice with the builder’s own numbers, and keeps the record of the home for life.';
    body = `<section class="hero-photo"><div class="hero-photo-inner"><p class="kicker">Land · Design · Build · Accounting · Permits · Warranty</p><h1>From land to keys,<br>one honest price.</h1><p class="hero-sub">${esc(cfg.brand)} checks the land, designs the house on the real lot, prices every choice with the builder’s own numbers, and keeps the record of the home for life.</p><p class="hero-actions"><a class="btn light" href="/pricing#start">Get started</a> <a class="btn light-ghost" href="/contact">Contact us</a> <a class="btn light-ghost" href="/app">Sign in</a></p></div></section>
         <section class="band"><h2 class="band-h">Everything in one place</h2><p class="lede tiles-lede">Six areas, one platform — everything happens right here, from the lot to the lifetime record.</p>${photoTiles}</section>
         <section class="band doors"><div><h2>Homeowners</h2><p>Know what you can build before you buy, see every price before you pick it, and keep your home’s full history.</p></div><div><h2>Builders</h2><p>Land, design, pricing, permits, purchasing, accounting and schedule in one place, with your prices and your margin.</p></div><div><h2>Lenders</h2><p>Draws released against verified work, with the schedule and the reasons in plain view.</p></div></section>
         <section class="band brain-band"><h2 class="band-h">Meet the Brain — the AI that works the whole platform</h2><p class="lede">Every BuildToKey project carries the Brain: it learns from every photo, upload and outcome, proposes changes together with their price effect — and never sets a price. Ask it anything about the platform, right here on this page.</p><p><button class="btn pri" type="button" data-brain-open>Ask the Brain</button> <a class="btn" href="/mission">Our mission</a></p></section>
         <section class="band cta"><h2>Start with the land.</h2><p>Every home in BuildToKey starts with a parcel check — what the lot is, what the rules allow, what can really be built.</p><p><a class="btn pri" href="/land">See how Land works</a></p></section>`;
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
  const nav = priv ? '' : `<div class="strip"></div><nav class="tabs" aria-label="Platform areas">${AREAS.map((a) => `<a href="${a.path}"${page === a.key ? ' class="on"' : ''}>${esc(a.tab)}</a>`).join('')}<a href="/pricing"${page === 'pricing' ? ' class="on"' : ''}>Pricing</a><a href="/contact"${page === 'contact' ? ' class="on"' : ''}>Contact</a><a href="/mission"${page === 'mission' ? ' class="on"' : ''}>Our Mission</a><a href="/locations"${page === 'locations' ? ' class="on"' : ''}>Locations</a><a href="#brain" class="ai-tools" data-brain-open>AI Tools</a></nav>`;
  const util = priv ? '<a class="btn pri signin" href="/app">Sign in</a>' : `<nav class="util" aria-label="Account">${UTIL_ITEMS.map((u) => `<a href="/app">${uIcon(u.icon)}<span>${u.label}</span></a>`).join('')}</nav>`;
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${seo}${priv ? `<title>${esc(cfg.brand)}</title>` : ''}
<style>:root{color-scheme:light;--bg:#f6faf8;--surface:#fff;--ink:#0e2f36;--mute:#52707a;--line:#d8e8e2;--teal:#0e7c86;--sea:#2fa36b;--sky:#38a3d1;--sand:#f2e7c9}*{box-sizing:border-box;min-width:0}body{margin:0;background:var(--bg);color:var(--ink);font:17px/1.55 system-ui,sans-serif}
.strip{height:6px;background:linear-gradient(90deg,var(--teal),var(--sky),var(--sea),#e0a83c)}
header.site{background:var(--surface);border-bottom:1px solid var(--line);padding:14px max(5vw,16px) 0}
.brandrow{display:flex;justify-content:space-between;align-items:flex-start;gap:16px;flex-wrap:wrap}
.brand{color:var(--ink);text-decoration:none;font-weight:800;font-size:24px;letter-spacing:-.01em}.brand small{display:block;font-weight:600;font-size:13.5px;color:var(--teal);letter-spacing:0}
.signin{white-space:nowrap}
nav.util{display:flex;gap:6px;flex-wrap:wrap}
nav.util a{display:flex;flex-direction:column;align-items:center;gap:2px;color:var(--ink);text-decoration:none;font-size:12.5px;font-weight:600;padding:6px 10px;border-radius:10px}
nav.util a:hover{background:#eef7f2;color:var(--teal)}
nav.util svg{width:22px;height:22px}
nav.tabs a.ai-tools{color:var(--teal);font-weight:700}
.catalog{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:14px}
.cat-item{background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:16px}
.cat-item h3{margin:0 0 5px;font-size:16.5px;color:var(--teal)}
.cat-item p{margin:0;color:var(--mute);font-size:14.5px;line-height:1.45}
.catalog-lede{margin:-8px 0 20px}
.brain-band{background:linear-gradient(120deg,#e8f6f0,#e3f2fb)}
nav.tabs{display:flex;gap:4px;flex-wrap:wrap;margin-top:12px}
nav.tabs a{color:var(--ink);text-decoration:none;font-weight:600;font-size:15px;padding:9px 13px;border-radius:9px 9px 0 0;border:1px solid transparent;border-bottom:none}
nav.tabs a:hover{background:#eef7f2}
nav.tabs a.on{background:var(--bg);border-color:var(--line);color:var(--teal)}
.hero{padding:clamp(44px,8vw,96px) max(5vw,16px);max-width:1100px}.hero h1{font-size:clamp(38px,6vw,64px);line-height:1.04;margin:0 0 16px;letter-spacing:-.02em}.hero p{max-width:640px;color:var(--mute)}
.hero .kicker{font-weight:700;color:var(--teal);letter-spacing:.06em;text-transform:uppercase;font-size:13px;margin:0 0 14px}
.area-hero{max-width:none;color:#fff}.area-hero p{color:#eafaf5;max-width:720px}.area-hero h1{color:#fff}
.hero-icon{display:inline-flex;width:58px;height:58px;border-radius:16px;background:rgba(255,255,255,.18);align-items:center;justify-content:center;margin-bottom:18px}.hero-icon svg{width:32px;height:32px}
.hero-photo{background:linear-gradient(100deg,rgba(7,45,52,.80) 0%,rgba(7,45,52,.48) 52%,rgba(7,45,52,.10) 100%),url('/assets/hero.jpg') center/cover no-repeat;color:#fff;padding:clamp(72px,11vw,132px) max(5vw,16px)}
.hero-photo-inner{max-width:1100px}
.hero-photo h1{font-size:clamp(40px,6vw,68px);line-height:1.03;margin:0 0 16px;letter-spacing:-.02em;color:#fff}
.hero-photo .kicker{font-weight:700;color:#a9e6db;letter-spacing:.06em;text-transform:uppercase;font-size:13px;margin:0 0 14px}
.hero-sub{max-width:620px;font-size:19px;line-height:1.5;color:#eefaf6;margin:0 0 26px}
.hero-actions{margin:0}
.photo-tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:18px}
.photo-tile{display:block;background:var(--surface);border:1px solid var(--line);border-radius:16px;overflow:hidden;text-decoration:none;color:var(--ink)}
.photo-tile:hover{border-color:var(--teal);box-shadow:0 10px 26px rgba(14,124,134,.16)}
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
.tile:hover{border-color:var(--teal)}
.tile-art{flex:0 0 54px;width:54px;height:54px;border-radius:12px;display:flex;align-items:center;justify-content:center}.tile-art svg{width:29px;height:29px}
.tile-body strong{display:block;font-size:17px;margin-bottom:2px}.tile-body span{color:var(--mute);font-size:14.5px;line-height:1.4;display:block}
.points{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:16px}
.point{background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:18px}.point h3{margin:0 0 6px;font-size:18px;color:var(--teal)}.point p{margin:0;color:var(--mute)}
.doors{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:28px}.doors>div{background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:20px}.doors h2{margin-top:0;color:var(--teal)}.doors p{color:var(--mute);margin-bottom:0}
.cta{background:linear-gradient(120deg,#e8f6f0,#e3f2fb)}.cta h2{margin-top:0}.cta p{color:var(--mute);max-width:640px}
.btn{display:inline-flex;align-items:center;min-height:44px;padding:0 18px;border-radius:9px;border:1.5px solid var(--line);color:var(--ink);text-decoration:none;font-weight:600;background:var(--surface);font-size:16px;cursor:pointer}.btn.pri{background:var(--teal);border-color:var(--teal);color:#fff}
.btn.light{background:#fff;border-color:#fff;color:var(--teal)}.btn.light-ghost{background:transparent;border-color:rgba(255,255,255,.75);color:#fff}
.tiers{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:16px;margin:16px 0 32px}.tier{background:var(--surface);border:2px solid var(--line);border-radius:12px;padding:18px}.tier .p{font-size:32px;font-weight:700;margin:4px 0}.tier small{font-size:15px;color:var(--mute);font-weight:500}
.form{display:grid;gap:10px;max-width:520px}.form input,.form select,.form textarea{font:16px system-ui;min-height:44px;padding:8px 10px;border:1.5px solid var(--line);border-radius:9px;background:var(--surface);color:var(--ink)}
footer{padding:24px max(5vw,16px);color:var(--mute);font-size:14px;border-top:1px solid var(--line);background:var(--surface)}
.brain{position:fixed;right:18px;bottom:18px;z-index:50;display:flex;flex-direction:column;align-items:flex-end;gap:10px}
.brain-btn{background:linear-gradient(120deg,var(--teal),var(--sea));color:#fff;border:none;border-radius:999px;padding:13px 20px;font:600 15.5px system-ui;cursor:pointer;box-shadow:0 8px 22px rgba(14,124,134,.35)}
.brain-panel{width:min(350px,calc(100vw - 36px));background:var(--surface);border:1px solid var(--line);border-radius:16px;box-shadow:0 18px 44px rgba(14,47,54,.22);overflow:hidden}
.brain-head{background:linear-gradient(120deg,var(--teal),var(--sky));color:#fff;padding:12px 16px}.brain-head strong{display:block;font-size:16px}.brain-head span{font-size:13px;opacity:.92}
.brain-log{max-height:320px;overflow:auto;padding:12px;display:flex;flex-direction:column;gap:8px}
.bm{padding:9px 12px;border-radius:12px;font-size:14.5px;line-height:1.45;max-width:88%}.bm.bot{background:#eef7f2;align-self:flex-start}.bm.me{background:var(--teal);color:#fff;align-self:flex-end}
.brain-form{display:flex;gap:8px;padding:10px;border-top:1px solid var(--line)}.brain-form input{flex:1;font:15px system-ui;min-height:42px;padding:6px 10px;border:1.5px solid var(--line);border-radius:9px}
</style></head>
<body><header class="site"><div class="brandrow"><a class="brand" href="/">${esc(cfg.brand)}<small>From land to keys, one honest price.</small></a>${util}</div>${nav}</header>${body}
<footer>© ${new Date().getFullYear()} ${esc(cfg.brand)} — From land to keys, one honest price.</footer>
${!priv && page === 'pricing' ? leadScript('f', 'Thanks — we will contact you to set up your account.') : ''}${!priv && page === 'contact' ? leadScript('cf', 'Thanks — your message is with the team.') : ''}${priv ? '' : chatWidget}</body></html>`;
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
    run(c.db, 'INSERT INTO leads (id, json, created_at) VALUES (?,?,?)', id, JSON.stringify({
      name: String(c.body.name).slice(0, 120), email: String(c.body.email).slice(0, 200).toLowerCase(), company: String(c.body.company ?? '').slice(0, 200),
      tier: c.body.tier, message: String(c.body.message ?? '').slice(0, 2000) }), now());
    return { received: true, next: 'We will contact you to activate your account.' };
  });

  // Public Brain chat — scoped platform Q&A only (see brainAnswer). No tools,
  // no tenant data, no writes; rate-limited per IP.
  app.post('/public/brain-chat', 'public', (c) => {
    if (process.env.CP_SITE_MODE !== 'public') throw new HttpError(403, 'Chat opens at public launch');
    chatRateLimit(String(c.headers['x-forwarded-for'] ?? 'local').split(',')[0]);
    requireFields(c.body, ['question']);
    return { answer: brainAnswer(c.body.question) };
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
