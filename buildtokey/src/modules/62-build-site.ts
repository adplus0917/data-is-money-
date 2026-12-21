// 62 — BuildToKey Build: the build section's own pages, its sign-in, and the signed-in Build desk.
//
// Miguel, Dec 3 2026: the Build page "like the top builder platforms", with the
// layout of a clean platform home page (headline left, the product on devices right) and a split
// sign-in (form left, a promo panel right). The layout patterns are borrowed; nothing of any of those
// companies' brands, words, colours or look is copied.
//
//   /build-hub, /features, /subs-and-suppliers, /faq, /start   public pages (private until launch)
//   /build-hub/sign-in                                          people sign in (POST /auth/login)
//   /build-hub/desk                                             the signed-in Build desk: one job at a
//       time -- overview, schedule, daily logs, drawings, RFIs, submittals, bids, purchase orders --
//       and, for a supplier account, its orders. Every number comes from the API; every string is
//       drawn as text, never as HTML.
//
// Rules held: the platform sets no price (bids are the subs', costs are the builder's own book);
// homeowners never see bids or costs (the API refuses; the desk does not ask); the desk never awards,
// approves or answers by itself -- a person presses the button.

import { run } from '../core/db.ts';
import { App, HttpError, bad, newId, now, requireFields } from '../core/http.ts';

export type BuildPage = 'overview' | 'features' | 'partners' | 'faq' | 'start' | 'signin' | 'desk';
export const BUILD_PATHS: Record<string, BuildPage> = {
  '/build-hub': 'overview', '/build-hub/features': 'features', '/build-hub/subs-and-suppliers': 'partners', '/build-hub/faq': 'faq',
  '/build-hub/start': 'start', '/build-hub/sign-in': 'signin', '/build-hub/desk': 'desk',
};
/** Sign-in and the desk are the working tool (like /app): always served, never indexed. */
export const ALWAYS_SERVED: BuildPage[] = ['signin', 'desk'];
export const buildVisible = () => process.env.CP_SITE_MODE === 'public' || String(process.env.CP_BUILD_PREVIEW ?? '').trim() === '1';

const NAV: Array<[BuildPage, string, string]> = [
  ['features', 'Features', '/build-hub/features'],
  ['partners', 'Subs & suppliers', '/build-hub/subs-and-suppliers'],
  ['faq', 'FAQ', '/build-hub/faq'],
];

const BASE_CSS = `
:root{--ink:#111c2b;--mute:#5b6675;--line:#e3e7ec;--soft:#f4f6f8;--acc:#0e7c86;--acc2:#0b6970;--navy:#14202f;--navy2:#1d2a3a;--ok:#2f8f5b;--warn:#a2620b;--bad:#b3412f}
*{box-sizing:border-box}html{scroll-behavior:smooth}
body{margin:0;font:16px/1.6 system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;color:var(--ink);background:#fff}
a{color:var(--acc);text-decoration:none}a:hover{text-decoration:underline}
.btn{display:inline-block;white-space:nowrap;border-radius:6px;padding:12px 22px;font-weight:700;font-size:14.5px;letter-spacing:.02em;border:1.5px solid transparent;cursor:pointer;font-family:inherit;text-transform:uppercase}
.btn:hover{text-decoration:none}.pri{background:var(--acc);color:#fff}.pri:hover{background:var(--acc2)}
.ghost{color:var(--ink);border-color:#cfd6de;background:#fff}.ghost:hover{background:var(--soft)}
`;

const SITE_CSS = BASE_CSS + `
.wrap{max-width:1180px;margin:0 auto;padding:0 24px}
.bar{position:sticky;top:0;z-index:10;background:rgba(255,255,255,.97);border-bottom:1px solid var(--line)}
.bar .wrap{display:flex;align-items:center;gap:26px;height:70px}
.mark{display:flex;align-items:baseline;gap:8px;font-weight:800;font-size:19px;color:var(--ink);white-space:nowrap}
.mark span{font-weight:600;color:var(--acc);font-size:14px;padding-left:8px;border-left:1px solid var(--line);letter-spacing:.06em;text-transform:uppercase}
.mark:hover{text-decoration:none}
.links{display:flex;gap:4px;margin-left:auto}
.links a{color:var(--ink);font-size:14px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;padding:8px 12px}
.links a[aria-current=page]{color:var(--acc)}
.sep{width:1px;height:28px;background:var(--line)}
.acts{display:flex;gap:12px;align-items:center}
.login{color:var(--ink);font-size:14px;font-weight:700;letter-spacing:.06em;text-transform:uppercase}
.menu{display:none}.menu summary{list-style:none;cursor:pointer;padding:8px 12px;border:1px solid var(--line);border-radius:8px;font-weight:700}
.menu summary::-webkit-details-marker{display:none}
.menu nav{position:absolute;right:16px;top:64px;background:#fff;border:1px solid var(--line);border-radius:12px;box-shadow:0 12px 32px rgba(15,27,45,.12);padding:8px;display:flex;flex-direction:column;min-width:220px}
.menu nav a{padding:10px 14px;color:var(--ink)}
@media (max-width:960px){.links,.sep,.login{display:none}.menu{display:block}.acts{margin-left:auto}}
@media (max-width:480px){.mark span{display:none}.acts .btn{padding:10px 14px}}
.notice{background:#fff8ec;border-bottom:1px solid #f1dfbf;color:#6b4a12;font-size:14px}.notice .wrap{padding:10px 24px}
.hero{padding:72px 0 64px}
.hero .wrap{display:grid;grid-template-columns:1fr 1.05fr;gap:48px;align-items:center}
@media (max-width:960px){.hero .wrap{grid-template-columns:1fr}}
.kick{font-size:13px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;color:var(--mute);margin:0 0 16px}
.hero h1{font-size:clamp(36px,5vw,58px);line-height:1.08;letter-spacing:-.02em;margin:0 0 22px;font-weight:800}
.hero p.l{font-size:18px;color:var(--mute);margin:0 0 30px;max-width:520px}
.cta{display:flex;gap:14px;flex-wrap:wrap}
.devices{position:relative;background:var(--soft);border-radius:14px;padding:34px 26px 30px;min-height:380px}
.laptop{background:#1b2430;border-radius:12px 12px 4px 4px;padding:10px 10px 14px;box-shadow:0 18px 40px rgba(15,27,45,.25);width:86%;margin-left:auto}
.laptop .scr{background:#fff;border-radius:4px;display:grid;grid-template-columns:90px 1fr;min-height:230px;overflow:hidden;font-size:9.5px}
.side{background:var(--navy);color:#b9c6d6;padding:8px 6px}.side div{padding:4px 6px;border-radius:4px}.side .on{background:var(--acc);color:#fff}
.gantt{padding:10px}.gantt .r{display:grid;grid-template-columns:70px 1fr;gap:6px;align-items:center;margin:6px 0;color:#41506a}
.gantt .t{height:10px;border-radius:3px;background:#9fd3d7}.gantt .t.c{background:var(--acc)}.gantt .t.d{background:#e6b35b}
.base{height:10px;background:#cfd6de;border-radius:0 0 10px 10px;width:92%;margin-left:auto;margin-right:-2%}
.tablet{position:absolute;right:10px;bottom:-18px;width:44%;background:#1b2430;border-radius:14px;padding:9px;box-shadow:0 18px 40px rgba(15,27,45,.28)}
.phone{position:absolute;left:18px;bottom:-26px;width:24%;background:#1b2430;border-radius:18px;padding:8px 6px;box-shadow:0 18px 40px rgba(15,27,45,.3)}
.mini{background:#fff;border-radius:6px;padding:8px;font-size:9px;color:#41506a}
.mini b{display:block;color:var(--ink);font-size:10px;margin-bottom:4px}
.mini .it{display:flex;justify-content:space-between;gap:6px;border-bottom:1px solid #eef1f4;padding:3px 0}
.pill{font-size:8.5px;font-weight:700;border-radius:99px;padding:1px 6px;background:#e6f3f3;color:var(--acc)}.pill.w{background:#fbf1dc;color:#8a6514}.pill.k{background:#e3f4ea;color:var(--ok)}
.sample{font-size:10px;letter-spacing:.08em;text-transform:uppercase;color:var(--mute);position:absolute;left:26px;top:10px}
section{padding:64px 0}.band{background:var(--soft)}
h2.h{font-size:clamp(28px,3.4vw,40px);letter-spacing:-.02em;margin:0 0 10px;text-align:center;font-weight:800}
.rule{width:70px;height:4px;background:var(--acc);margin:16px auto 18px;border-radius:2px}
.sub{color:var(--mute);margin:0 auto 38px;max-width:700px;font-size:17px;text-align:center}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:20px}
.card{border:1px solid var(--line);border-radius:12px;padding:24px;background:#fff}
.card h3{margin:0 0 8px;font-size:18px}.card p{margin:0;color:var(--mute);font-size:15px}
.card ul{margin:10px 0 0;padding-left:18px;color:var(--mute);font-size:14.5px}
.card .from{margin-top:12px;font-size:12.5px;color:var(--acc);font-weight:600;letter-spacing:.03em}
h1.page{font-size:clamp(30px,4vw,44px);letter-spacing:-.02em;margin:56px 0 10px;line-height:1.12;font-weight:800}
.lede{font-size:18px;color:var(--mute);max-width:740px;margin:0 0 34px}
table{width:100%;border-collapse:collapse;font-size:15px}th,td{text-align:left;padding:10px 12px;border-bottom:1px solid var(--line);vertical-align:top}
th{font-size:12.5px;text-transform:uppercase;letter-spacing:.05em;color:var(--mute)}
details.q{border-bottom:1px solid var(--line);padding:18px 0}
details.q summary{cursor:pointer;font-weight:700;font-size:17px;list-style:none;display:flex;justify-content:space-between;gap:16px}
details.q summary::after{content:"+";color:var(--acc);font-size:22px;line-height:1}details.q[open] summary::after{content:"–"}
details.q p{color:var(--mute);margin:10px 0 0;max-width:760px}
form.f{display:grid;gap:12px;max-width:560px}form.f label{font-size:14px;font-weight:600;display:grid;gap:6px}
form.f input,form.f select,form.f textarea{font:inherit;padding:11px 12px;border:1px solid var(--line);border-radius:8px;background:#fff}form.f textarea{min-height:100px}
footer{border-top:1px solid var(--line);margin-top:30px;padding:36px 0 48px;font-size:14px;color:var(--mute)}
footer .cols{display:flex;flex-wrap:wrap;gap:24px 48px;justify-content:space-between;margin-bottom:16px}footer nav{display:flex;flex-wrap:wrap;gap:8px 20px}footer nav a{color:var(--ink)}
`;

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

function shell(page: BuildPage, title: string, desc: string, body: string, scripts = '') {
  const priv = process.env.CP_SITE_MODE !== 'public';
  const navLinks = NAV.map(([k, l, h]) => `<a href="${h}"${k === page ? ' aria-current="page"' : ''}>${l}</a>`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · BuildToKey Build</title><meta name="description" content="${esc(desc)}">${priv ? '<meta name="robots" content="noindex,nofollow">' : ''}
<style>${SITE_CSS}</style></head><body>
<header class="bar"><div class="wrap">
<a class="mark" href="/build-hub" aria-label="BuildToKey Build home">BuildToKey<span>Build</span></a>
<nav class="links" aria-label="Build">${navLinks}</nav><span class="sep"></span>
<div class="acts"><a class="login" href="/build-hub/sign-in">Log in</a><a class="btn pri" href="/build-hub/start">Get started</a>
<details class="menu"><summary aria-label="Menu">Menu</summary><nav aria-label="Build menu">${navLinks}<a href="/build-hub/sign-in">Log in</a></nav></details></div>
</div></header>
${priv ? '<div class="notice" role="note"><div class="wrap">Private preview for the BuildToKey team — not public and not indexed.</div></div>' : ''}
<main>${body}</main>
<footer><div class="wrap"><div class="cols"><nav aria-label="Build pages"><a href="/build-hub">Build home</a>${NAV.map(([, l, h]) => `<a href="${h}">${l}</a>`).join('')}<a href="/build-hub/start">Get started</a></nav>
<nav aria-label="BuildToKey"><a href="/">BuildToKey</a><a href="/smart-land">Smart Land</a><a href="/lending">Lending</a><a href="/build-hub/sign-in">Log in</a></nav></div>
<p>BuildToKey is software for builders. Prices on a job are the builder’s own and the subs’ own bids — BuildToKey sets none.</p></div></footer>${scripts}</body></html>`;
}

// ---------------- public pages ----------------

const AREAS: Array<[string, string, string[], string]> = [
  ['Schedule', 'A critical-path schedule built from your own task templates. Verified progress moves it, and the trades hear about it.', ['Workday critical path and float', 'Baseline and variance', 'Delays logged with the reason'], 'Scheduling'],
  ['Field', 'What happened on site, every day, on the record.', ['Daily logs locked when submitted', 'Photos locked to the lot by GPS', '360 job walks and punch lists', 'Work orders for each trade'], 'Field'],
  ['Documents', 'One current drawing set, and every question and approval tracked to the end.', ['Drawing revisions — old ones kept, never edited', 'Numbered RFIs with ball in court and due dates', 'Submittals: approved, as noted, revise, rejected'], 'Documents'],
  ['Buying', 'From the takeoff to the delivery at the lot.', ['Bid packages to invited subs, compared side by side', 'A purchase order for every budget line', 'Suppliers confirm, ship and mark delivered'], 'Purchasing'],
  ['Money', 'The budget, the books and the draws on one ledger.', ['Bills, invoices, receipts and job costing', 'Permit and lien checks before any draw', 'Draws checked against passed inspections'], 'Accounting'],
  ['Everyone on one job', 'Each person sees their part of the same job.', ['Homeowners: progress and budget totals', 'Subs: their work, bids, RFIs and submittals', 'Suppliers: their orders', 'Lenders: every line and the proof'], 'Portals'],
];

function overview() {
  return `<div class="hero"><div class="wrap">
<div><p class="kick">Construction management for home builders</p>
<h1>Run every build from one record</h1>
<p class="l">Schedule, daily logs, drawings, RFIs, bids and orders — with the homeowner, subs, suppliers and lender each seeing their part of the same job.</p>
<div class="cta"><a class="btn pri" href="/build-hub/start">Get started</a><a class="btn ghost" href="/build-hub/features">See the features</a></div></div>
<div class="devices" aria-hidden="true"><span class="sample">Sample layout</span>
<div class="laptop"><div class="scr"><div class="side"><div>Overview</div><div class="on">Schedule</div><div>Daily logs</div><div>Drawings</div><div>RFIs</div><div>Submittals</div><div>Bids</div><div>Orders</div></div>
<div class="gantt">${[['Foundation', 'c', '6%', '18%'], ['Framing', 'c', '22%', '28%'], ['Roof', '', '46%', '14%'], ['Rough MEP', 'c', '52%', '24%'], ['Drywall', 'd', '74%', '16%'], ['Finishes', '', '84%', '14%']]
    .map(([n, k, l, w]) => `<div class="r"><span>${n}</span><div style="position:relative;height:10px"><div class="t ${k}" style="position:absolute;left:${l};width:${w}"></div></div></div>`).join('')}</div></div></div>
<div class="base"></div>
<div class="tablet"><div class="mini"><b>RFIs</b><div class="it"><span>RFI-014 Header at garage</span><span class="pill w">Builder</span></div><div class="it"><span>RFI-013 Window RO</span><span class="pill k">Answered</span></div><div class="it"><span>SUB-007 Truss package</span><span class="pill">Review</span></div></div></div>
<div class="phone"><div class="mini"><b>Daily log</b><div class="it"><span>Crews</span><span>3</span></div><div class="it"><span>Photos</span><span class="pill k">Locked</span></div><div class="it"><span>Delays</span><span>None</span></div></div></div>
</div></div></div>
<section><div class="wrap"><h2 class="h">One job, one record</h2><div class="rule"></div><p class="sub">Every part of the build writes to the same job, so nothing is typed twice and everyone works from the same numbers.</p>
<div class="grid">${AREAS.map(([h, p, li, f]) => `<div class="card"><h3>${h}</h3><p>${p}</p><ul>${li.map((x) => `<li>${x}</li>`).join('')}</ul><div class="from">${f}</div></div>`).join('')}</div></div></section>
<section class="band"><div class="wrap"><h2 class="h">Proof, not phone calls</h2><div class="rule"></div><p class="sub">Progress counts when it is proven: a passed city inspection, photos taken on the lot, a submitted daily log. That is what moves the schedule and the draws.</p>
<div class="grid"><div class="card"><h3>Locked to the lot</h3><p>A photo counts only if its own GPS puts it on this lot.</p></div><div class="card"><h3>Locked when submitted</h3><p>A submitted daily log and an issued drawing revision cannot be changed — the database refuses.</p></div><div class="card"><h3>The builder decides</h3><p>Nothing awards a bid, approves a submittal or answers an RFI by itself. A person presses the button.</p></div></div></div></section>`;
}

function features() {
  return `<div class="wrap"><h1 class="page">Features</h1><p class="lede">What the Build hub does today, by area. Everything here is working code on the same job record.</p>
${AREAS.map(([h, p, li]) => `<h2 style="font-size:24px;margin:34px 0 6px">${h}</h2><p style="color:var(--mute);margin:0 0 10px">${p}</p><ul style="margin:0;padding-left:20px">${li.map((x) => `<li>${x}</li>`).join('')}</ul>`).join('')}
<section style="padding-bottom:0"><h2 style="font-size:24px">Coming next</h2><ul style="padding-left:20px;color:var(--mute)"><li>Drawing markups and pins on the sheet</li><li>Change orders tied to RFIs and the budget</li><li>Sub and supplier scorecards</li><li>A phone app for the field</li></ul></section></div>`;
}

function partners() {
  return `<div class="wrap"><h1 class="page">Subs & suppliers</h1><p class="lede">Trades and suppliers join a job by the builder’s invite and see only their own part of it.</p>
<div class="grid">
<div class="card"><h3>Subs</h3><ul><li>Bid on packages you are invited to — only you and the builder see your number</li><li>Ask RFIs and get the official answer in one place</li><li>Send submittals and see each review</li><li>Your work orders, schedule dates and the current drawings</li></ul></div>
<div class="card"><h3>Suppliers</h3><ul><li>Your orders, with the date each item is needed on site</li><li>Confirm with a delivery date — the builder sees right away if it is late</li><li>Mark shipped and delivered; the builder receives the quantity</li></ul></div>
</div><section><a class="btn pri" href="/build-hub/start?role=sub">Ask about joining</a></section></div>`;
}

const FAQ: Array<[string, string]> = [
  ['Who can see a sub’s bid?', 'Only that sub and the builder. Other subs never see another company’s price, and the homeowner never sees bids.'],
  ['Can a daily log be changed after it is submitted?', 'No. A submitted log is the record of that day; anything new goes in the next day’s log.'],
  ['What happens to an old drawing?', 'It is kept as superseded. The new revision becomes current, and everyone on the job is told.'],
  ['Does BuildToKey set prices?', 'No. Costs come from the builder’s own cost book and bids from the subs. BuildToKey sets none.'],
  ['How do subs and suppliers get in?', 'By the builder’s invite to a job. They sign in and see only their part.'],
  ['Does it replace my accounting?', 'It keeps bills, invoices, receipts and job cost on a double-entry ledger tied to the job, and exports what your accountant needs.'],
];
function faq() {
  return `<div class="wrap"><h1 class="page">Questions</h1><p class="lede">Short answers about the Build hub.</p>
<div style="max-width:860px">${FAQ.map(([q, a], i) => `<details class="q"${i === 0 ? ' open' : ''}><summary>${q}</summary><p>${a}</p></details>`).join('')}</div></div>`;
}

function start() {
  return `<div class="wrap"><h1 class="page">Get started</h1><p class="lede">Tell us about your company and the team will set you up.</p>
<form class="f" id="bf"><label>I am a<select name="role" required><option value="builder">Builder</option><option value="sub">Subcontractor</option><option value="supplier">Supplier</option></select></label>
<label>Name<input name="name" required autocomplete="name"></label><label>Email<input name="email" type="email" required autocomplete="email"></label>
<label>Company<input name="company" required autocomplete="organization"></label><label>Homes a year (optional)<input name="homesPerYear" type="number" min="0" max="100000"></label>
<label>Anything else (optional)<textarea name="message"></textarea></label><button class="btn pri" type="submit">Send</button><p id="bfm" role="status"></p></form></div>
<script>{const f=document.getElementById('bf');const r0=new URLSearchParams(location.search).get('role');if(r0&&['builder','sub','supplier'].includes(r0))f.role.value=r0;
f.addEventListener('submit',async(e)=>{e.preventDefault();const m=document.getElementById('bfm');m.textContent='Sending…';const d=Object.fromEntries(new FormData(f));if(d.homesPerYear==='')delete d.homesPerYear;else d.homesPerYear=Number(d.homesPerYear);
try{const r=await fetch('/api/v1/public/build-interest',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(d)});const j=await r.json();m.textContent=r.ok?j.next:(j.error||'Something went wrong');if(r.ok)f.reset();}catch(_){m.textContent='Could not send just now — please try again.';}});}</script>`;
}

// ---------------- sign-in (split layout) ----------------

function signin() {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Log in · BuildToKey Build</title><meta name="robots" content="noindex,nofollow">
<style>${BASE_CSS}
body{display:grid;grid-template-columns:minmax(320px,400px) 1fr;min-height:100vh}
@media (max-width:820px){body{grid-template-columns:1fr}.promo{display:none}}
.panel{display:flex;flex-direction:column;justify-content:center;padding:40px 44px;position:relative}
.logo{font-weight:800;font-size:32px;letter-spacing:-.01em;text-align:center}.logo span{color:var(--acc)}
.panel h1{font-size:19px;text-align:center;margin:8px 0 26px;font-weight:600}
label{font-size:13.5px;display:block;margin:0 0 6px}input[type=email],input[type=password]{width:100%;font:inherit;padding:11px 12px;border:1px solid #b9c1cb;border-radius:4px;margin-bottom:14px}
.rem{display:flex;gap:8px;align-items:center;font-size:13.5px;margin:0 0 16px}
.go{width:100%;background:var(--acc);color:#fff;border:0;border-radius:4px;padding:12px;font:inherit;font-weight:600;font-size:16px;cursor:pointer}.go:hover{background:var(--acc2)}
.help{display:flex;justify-content:center;gap:14px;font-size:13.5px;margin:18px 0;text-align:center}.help span{color:#ccd}
.new{border-top:1px solid var(--line);margin-top:10px;padding-top:22px;text-align:center;font-size:13.5px}
.err{color:var(--bad);font-size:14px;min-height:20px;margin:0 0 8px}
.legal{position:absolute;bottom:22px;left:44px;font-size:13px}
.promo{background:linear-gradient(150deg,#0e7c86 0%,#0b5560 55%,#14202f 100%);color:#fff;display:flex;flex-direction:column;justify-content:center;padding:60px 8vw;position:relative;overflow:hidden}
.promo::after{content:"";position:absolute;right:-12%;top:-10%;width:55%;height:130%;background:rgba(255,255,255,.06);transform:skewX(-18deg)}
.promo .k{font-size:13px;letter-spacing:.14em;text-transform:uppercase;opacity:.85;margin:0 0 12px}
.promo h2{font-size:clamp(32px,3.6vw,48px);line-height:1.1;margin:0 0 18px;max-width:640px;letter-spacing:-.01em}
.promo p{font-size:18px;max-width:560px;opacity:.92;margin:0 0 26px}
.promo a{display:inline-block;background:#fff;color:var(--ink);padding:12px 22px;border-radius:4px;font-weight:700;width:max-content}
</style></head><body>
<div class="panel"><div class="logo">BuildToKey<span>·</span>Build</div><h1>Log in to your account</h1>
<form id="si"><div id="s1"><label for="em">Email</label><input id="em" type="email" autocomplete="email" required>
<div class="rem"><input id="rm" type="checkbox"><label for="rm" style="margin:0">Remember my email</label></div><button class="go" type="submit">Continue</button></div>
<div id="s2" hidden><label for="pw">Password</label><input id="pw" type="password" autocomplete="current-password"><p class="err" id="er" role="alert"></p><button class="go" type="submit">Log in</button></div></form>
<div class="help"><a href="/build-hub/start">Forgot your password?</a><span>|</span><a href="/build-hub/faq">Trouble logging in?</a></div>
<div class="new">New to BuildToKey? Subs and suppliers join by their builder’s invite.<br><a href="/build-hub/start">Builders: get started</a></div>
<div class="legal"><a href="/build-hub">Build home</a></div></div>
<div class="promo"><p class="k">BuildToKey Build</p><h2>Every build, proven on site</h2><p>Schedule, daily logs, drawings, RFIs, bids and orders — one record for the builder, the trades, the suppliers and the lender.</p><a href="/build-hub/features">See what’s inside</a></div>
<script>{const f=document.getElementById('si'),em=document.getElementById('em'),pw=document.getElementById('pw'),er=document.getElementById('er'),rm=document.getElementById('rm');
let step=1;try{const e=localStorage.getItem('btk_email');if(e){em.value=e;rm.checked=true;}}catch(_){}
f.addEventListener('submit',async(e)=>{e.preventDefault();if(step===1){if(!em.value)return;try{rm.checked?localStorage.setItem('btk_email',em.value):localStorage.removeItem('btk_email');}catch(_){}
document.getElementById('s1').hidden=true;document.getElementById('s2').hidden=false;pw.required=true;pw.focus();step=2;return;}
er.textContent='';try{const r=await fetch('/api/v1/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:em.value,password:pw.value})});const j=await r.json();
if(!r.ok){er.textContent=j.error||'Could not log in';return;}try{const tk=j.sessionToken||j.token;localStorage.setItem('btk_token',tk);sessionStorage.setItem('btk_token',tk);localStorage.setItem('cph_key',tk);sessionStorage.setItem('cph_key',tk);}catch(_){}location.href='/build-hub/desk';}catch(_){er.textContent='Could not reach the server — try again.';}});}</script>
</body></html>`;
}

// ---------------- the signed-in Build desk ----------------

const DESK_CSS = BASE_CSS + `
body{display:grid;grid-template-columns:232px 1fr;grid-template-rows:58px 1fr;min-height:100vh;background:var(--soft)}
@media (max-width:820px){body{grid-template-columns:1fr}#nav{display:none}#nav.open{display:block;position:fixed;top:58px;left:0;bottom:0;width:240px;z-index:5}}
header{grid-column:1/-1;background:var(--navy);color:#fff;display:flex;align-items:center;gap:14px;padding:0 18px}
header .logo{font-weight:800}header .logo span{color:#7fd3dc;font-weight:600}
header select{font:inherit;font-size:14px;padding:6px 8px;border-radius:6px;border:0;max-width:340px}
header .sp{flex:1}header button{background:transparent;border:1px solid #3b4b5f;color:#fff;border-radius:6px;padding:6px 12px;font:inherit;font-size:14px;cursor:pointer}
#burger{display:none}@media (max-width:820px){#burger{display:inline-block}}
#nav{background:#fff;border-right:1px solid var(--line);padding:14px 10px}
#nav button{display:block;width:100%;text-align:left;background:none;border:0;padding:9px 12px;border-radius:8px;font:inherit;font-size:15px;color:var(--ink);cursor:pointer}
#nav button[aria-current=page]{background:#e6f3f3;color:var(--acc);font-weight:700}
#nav .grp{font-size:11.5px;letter-spacing:.1em;text-transform:uppercase;color:var(--mute);margin:14px 12px 4px}
main{padding:24px 28px;overflow:auto}
h1{font-size:24px;margin:0 0 4px}.muted{color:var(--mute);font-size:14px}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:14px;margin:18px 0}
.k{background:#fff;border:1px solid var(--line);border-radius:12px;padding:16px}.k b{display:block;font-size:26px}.k span{color:var(--mute);font-size:13.5px}
.k.warn b{color:var(--warn)}
.box{background:#fff;border:1px solid var(--line);border-radius:12px;padding:16px 18px;margin:14px 0}
table{width:100%;border-collapse:collapse;font-size:14px;background:#fff}th,td{text-align:left;padding:9px 10px;border-bottom:1px solid var(--line);vertical-align:top}
th{font-size:12px;text-transform:uppercase;letter-spacing:.05em;color:var(--mute)}
.tag{font-size:12px;font-weight:700;border-radius:99px;padding:2px 9px;background:#eef0f3;color:var(--mute);white-space:nowrap}
.tag.ok{background:#e3f4ea;color:var(--ok)}.tag.warn{background:#fbf1dc;color:#8a6514}.tag.bad{background:#fbe7e3;color:var(--bad)}.tag.acc{background:#e6f3f3;color:var(--acc)}
form.row{display:grid;gap:10px;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));align-items:end}
form.row label{font-size:13px;font-weight:600;display:grid;gap:4px;min-width:0}
form.row input:not([type=checkbox]),form.row select,form.row textarea{width:100%;min-width:0}
input,select,textarea{font:inherit;font-size:14px;padding:8px 10px;border:1px solid #cfd6de;border-radius:6px;background:#fff}textarea{min-height:70px}
.act{background:var(--acc);color:#fff;border:0;border-radius:6px;padding:9px 14px;font:inherit;font-size:14px;font-weight:600;cursor:pointer}.act.sec{background:#fff;color:var(--ink);border:1px solid #cfd6de}
.msg{font-size:14px;margin:8px 0;min-height:18px}.msg.e{color:var(--bad)}
.bar{height:8px;background:#e3e7ec;border-radius:4px;position:relative;min-width:120px}.bar i{position:absolute;top:0;height:8px;border-radius:4px;background:#9fd3d7}.bar i.c{background:var(--acc)}
`;

function desk() {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Build desk · BuildToKey</title><meta name="robots" content="noindex,nofollow"><style>${DESK_CSS}</style></head><body>
<header><button id="burger" aria-label="Menu">☰</button><span class="logo">BuildToKey <span>Build</span></span><select id="proj" aria-label="Job"></select><span class="sp"></span><span id="who" class="muted" style="color:#b9c6d6"></span><button id="out">Log out</button></header>
<nav id="nav" aria-label="Build desk"></nav><main id="main"><p class="muted">Loading…</p></main>
<script>${DESK_JS}</script></body></html>`;
}

// The desk's script: plain JS, DOM built with textContent only.
const DESK_JS = String.raw`(()=>{
let T=null;try{T=sessionStorage.getItem('btk_token')||localStorage.getItem('btk_token')||localStorage.getItem('cph_key')||sessionStorage.getItem('cph_key');}catch(_){}
if(!T||T==='undefined'){location.href='/build-hub/sign-in';return;}
try{localStorage.setItem('btk_token',T);sessionStorage.setItem('btk_token',T);}catch(_){}
const $=(s)=>document.querySelector(s),main=$('#main'),nav=$('#nav'),proj=$('#proj');
const el=(t,a={},...kids)=>{const e=document.createElement(t);for(const[k,v]of Object.entries(a)){if(k==='class')e.className=v;else if(k==='on')for(const[ev,f]of Object.entries(v))e.addEventListener(ev,f);else if(v!==null&&v!==undefined&&v!==false)e.setAttribute(k,v===true?'':v);}for(const k of kids.flat()){if(k===null||k===undefined||k===false)continue;e.appendChild(typeof k==='string'||typeof k==='number'?document.createTextNode(String(k)):k);}return e;};
const api=async(m,p,b,raw)=>{const h={authorization:'Bearer '+T};if(raw)h['content-type']=raw.type||'application/octet-stream';else if(b!==undefined)h['content-type']='application/json';
 const r=await fetch('/api/v1'+p,{method:m,headers:h,body:raw?raw:(b===undefined?undefined:JSON.stringify(b))});const tx=await r.text();let j;try{j=JSON.parse(tx);}catch(_){j={error:tx};}
 if(r.status===401){try{sessionStorage.removeItem('btk_token');localStorage.removeItem('btk_token');localStorage.removeItem('cph_key');sessionStorage.removeItem('cph_key');}catch(_){}location.href='/build-hub/sign-in';}if(!r.ok)throw new Error(j.error||('Error '+r.status));return j;};
const money=(c)=>c==null?'—':'$'+(c/100).toLocaleString('en-US',{minimumFractionDigits:0,maximumFractionDigits:2});
const tag=(t,k)=>el('span',{class:'tag '+(k||'')},t);
const table=(cols,rows)=>el('table',{},el('thead',{},el('tr',{},cols.map(c=>el('th',{},c)))),el('tbody',{},rows.length?rows:[el('tr',{},el('td',{colspan:cols.length,class:'muted'},'Nothing here yet.'))]));
const msg=()=>el('p',{class:'msg',role:'status'});
const run=async(m,fn,after)=>{m.className='msg';m.textContent='Working…';try{await fn();m.textContent='Done.';if(after)after();}catch(e){m.className='msg e';m.textContent=e.message;}};
const today=()=>new Date().toISOString().slice(0,10);
const fd=(f)=>Object.fromEntries(new FormData(f));
let P=null,ROLE=null,KIND=null,VIEW='overview';
const VIEWS={builder:[['Job','overview','Overview'],['Job','schedule','Schedule'],['Field','logs','Daily logs'],['Documents','drawings','Drawings'],['Documents','rfis','RFIs'],['Documents','submittals','Submittals'],['Buying','bids','Bids'],['Buying','orders','Purchase orders']],
 sub:[['Field','drawings','Drawings'],['Documents','rfis','RFIs'],['Documents','submittals','Submittals'],['Buying','bids','My bids']],
 lender:[['Field','logs','Daily logs'],['Documents','drawings','Drawings']],homeowner:[['Field','logs','Daily logs'],['Documents','drawings','Drawings']],
 viewer:[['Documents','drawings','Drawings']],supplier:[['Buying','supplier','My orders']]};
const drawNav=()=>{nav.textContent='';let g=null;for(const[grp,k,l]of VIEWS[ROLE==='admin'?'builder':ROLE]||[]){if(grp!==g){nav.appendChild(el('div',{class:'grp'},grp));g=grp;}nav.appendChild(el('button',{'aria-current':VIEW===k?'page':null,on:{click:()=>{VIEW=k;nav.classList.remove('open');show();}}},l));}};
const views={
 async overview(){const d=await api('GET','/projects/'+P+'/build-desk');const K=(n,l,w)=>el('div',{class:'k'+(w&&n>0?' warn':'')},el('b',{},String(n??'—')),el('span',{},l));
  return [el('h1',{},'Overview'),el('p',{class:'muted'},'What is waiting on whom on this job.'),
  el('div',{class:'cards'},K(d.bidsToReview,'Bids to review',1),K(d.rfisOpen,'Open RFIs'),K(d.rfisOverdue,'Overdue RFIs',1),K(d.submittalsToReview,'Submittals to review',1),K(d.purchaseOrdersOpen,'Open purchase orders'),K(d.deliveriesLate,'Late deliveries',1),K(d.drawingsCurrent,'Current drawing sheets'),
  el('div',{class:'k'},el('b',{style:'font-size:18px'},d.lastDailyLog||'None yet'),el('span',{},'Last daily log')))];},
 async schedule(){let s;try{s=await api('GET','/projects/'+P+'/schedule');}catch(e){return [el('h1',{},'Schedule'),el('div',{class:'box'},el('p',{style:'margin:0'},/not found/i.test(e.message)?'No schedule on this job yet. It is built from your task templates once the job is approved.':e.message))];}
  const ts=s.tasks.filter(t=>t.start&&t.finish);const a=ts.length?Math.min(...ts.map(t=>Date.parse(t.start))):0,b=ts.length?Math.max(...ts.map(t=>Date.parse(t.finish))):1,span=Math.max(1,b-a);
  return [el('h1',{},'Schedule'),el('p',{class:'muted'},'Start '+s.startDate+' · finish '+(s.finish||'—')+(s.varianceWorkdays!=null?' · '+s.varianceWorkdays+' workdays vs baseline':'')),
  table(['Task','Start','Finish','Done','Float',''],s.tasks.map(t=>el('tr',{},el('td',{},t.name||t.key),el('td',{},t.start||'—'),el('td',{},t.finish||'—'),el('td',{},(t.percent||0)+'%'),el('td',{},t.critical?tag('Critical','bad'):String(t.float??'—')),
   el('td',{},t.start&&t.finish?el('div',{class:'bar'},el('i',{class:t.critical?'c':'',style:'left:'+((Date.parse(t.start)-a)/span*100)+'%;width:'+Math.max(2,(Date.parse(t.finish)-Date.parse(t.start))/span*100)+'%'})):''))))];},
 async logs(){const {logs}=await api('GET','/projects/'+P+'/daily-logs');const out=[el('h1',{},'Daily logs'),el('p',{class:'muted'},'One log per day. Submitted logs are locked.')];
  if(ROLE==='builder'||ROLE==='admin'){const m=msg();const f=el('form',{class:'row'},el('label',{},'Date',el('input',{name:'date',type:'date',value:today(),max:today(),required:true})),el('label',{},'Weather',el('input',{name:'weather',placeholder:'Sunny'})),
   el('label',{},'Trade',el('input',{name:'trade',placeholder:'Framing'})),el('label',{},'Company',el('input',{name:'company'})),el('label',{},'Workers',el('input',{name:'workers',type:'number',min:0})),
   el('label',{style:'grid-column:1/-1'},'Work done',el('textarea',{name:'work'})),el('label',{style:'grid-column:1/-1'},'Delays',el('textarea',{name:'delays'})),
   el('div',{},el('button',{class:'act sec',type:'submit',name:'save'},'Save draft'),' ',el('button',{class:'act',type:'button',on:{click:()=>run(m,async()=>{await save();await api('POST','/projects/'+P+'/daily-logs/'+f.date.value+'/submit',{});},show)}},'Submit and lock')));
   const fill=()=>{const l=logs.find(x=>x.date===f.date.value);const c=(l&&l.crews&&l.crews[0])||{};f.weather.value=(l&&l.weather)||'';f.trade.value=c.trade||'';f.company.value=c.company||'';f.workers.value=c.workers??'';f.work.value=(l&&l.work)||'';f.delays.value=(l&&l.delays)||'';};
   f.date.addEventListener('change',fill);setTimeout(fill,0);
   const save=()=>{const d=fd(f);const crews=d.trade?[{trade:d.trade,company:d.company||null,workers:Number(d.workers||0),hours:8}]:[];return api('PUT','/projects/'+P+'/daily-logs/'+d.date,{weather:d.weather,work:d.work,delays:d.delays,crews});};
   f.addEventListener('submit',e=>{e.preventDefault();run(m,save,show);});out.push(el('div',{class:'box'},f,m));}
  out.push(table(['Date','Status','Crews','Work','Delays','Photos'],logs.map(l=>el('tr',{},el('td',{},l.date),el('td',{},l.status==='submitted'?tag('Submitted','ok'):tag('Draft','warn')),el('td',{},(l.crews||[]).map(c=>c.trade+' ×'+c.workers).join(', ')||'—'),el('td',{},l.work||'—'),el('td',{},l.delays||'—'),
   el('td',{},l.photoProof?(l.photoProof.filter(p=>p.locked).length+' of '+l.photoProof.length+' locked'):String((l.photos||[]).length))))));return out;},
 async drawings(){const {drawings}=await api('GET','/projects/'+P+'/drawings');const out=[el('h1',{},'Drawings'),el('p',{class:'muted'},'The current set. Older revisions are kept.')];
  if(ROLE==='builder'||ROLE==='admin'){const m=msg();const f=el('form',{class:'row'},el('label',{},'Sheet',el('input',{name:'sheet',placeholder:'A-101',required:true})),el('label',{},'Title',el('input',{name:'title',required:true})),el('label',{},'Discipline',el('input',{name:'discipline',placeholder:'Architectural'})),el('label',{},'File',el('input',{name:'file',type:'file',accept:'application/pdf,image/*',required:true})),el('button',{class:'act',type:'submit'},'Issue revision'));
   f.addEventListener('submit',e=>{e.preventDefault();run(m,async()=>{const file=f.file.files[0];const up=await api('POST','/files',undefined,file);await api('POST','/projects/'+P+'/drawings',{sheet:f.sheet.value,title:f.title.value,discipline:f.discipline.value,sha256:up.sha256});},show);});out.push(el('div',{class:'box'},f,m));}
  out.push(table(['Sheet','Title','Discipline','Revision','Issued'],drawings.map(d=>el('tr',{},el('td',{},el('b',{},d.sheet)),el('td',{},d.title),el('td',{},d.discipline||'—'),el('td',{},tag('Rev '+d.revision,'acc')),el('td',{},String(d.issuedAt).slice(0,10))))));return out;},
 async rfis(){const {rfis}=await api('GET','/projects/'+P+'/rfis');const m=msg();const f=el('form',{class:'row'},el('label',{},'Subject',el('input',{name:'subject',required:true})),el('label',{},'Sheet',el('input',{name:'drawingSheet'})),el('label',{},'Answer by',el('input',{name:'dueOn',type:'date'})),el('label',{style:'grid-column:1/-1'},'Question',el('textarea',{name:'question',required:true})),el('button',{class:'act',type:'submit'},'Open RFI'));
  f.addEventListener('submit',e=>{e.preventDefault();const d=fd(f);if(!d.dueOn)delete d.dueOn;run(m,()=>api('POST','/projects/'+P+'/rfis',d),show);});
  const rows=rfis.map(r=>{const am=msg();const ans=el('form',{class:'row'},el('input',{name:'text',placeholder:'Your answer',required:true}),el('label',{style:'display:flex;gap:6px;align-items:center'},el('input',{type:'checkbox',name:'official'}),'Official answer'),el('button',{class:'act sec',type:'submit'},'Reply'));
   ans.addEventListener('submit',e=>{e.preventDefault();run(am,()=>api('POST','/rfis/'+r.id+'/responses',{text:ans.text.value,official:ans.official.checked}),show);});
   return el('tr',{},el('td',{},el('b',{},r.label)),el('td',{},el('div',{},el('b',{},r.subject)),el('div',{class:'muted'},r.question),r.answer?el('div',{},'Answer: ',r.answer.text):null,r.status!=='closed'?el('div',{},ans,am):null),
    el('td',{},r.status==='open'?(r.overdue?tag('Overdue','bad'):tag('Open','warn')):r.status==='answered'?tag('Answered','acc'):tag('Closed','ok')),el('td',{},r.dueOn||'—'),
    el('td',{},(ROLE==='builder'||ROLE==='admin')&&r.status==='answered'?el('button',{class:'act sec',on:{click:()=>run(am,()=>api('POST','/rfis/'+r.id+'/close',{}),show)}},'Close'):''));});
  return [el('h1',{},'RFIs'),el('p',{class:'muted'},'Numbered questions with the official answer on the record.'),el('div',{class:'box'},f,m),table(['#','Question','Status','Due',''],rows)];},
 async submittals(){const {submittals}=await api('GET','/projects/'+P+'/submittals');const out=[el('h1',{},'Submittals'),el('p',{class:'muted'},'Product approvals before install. Every revision is kept.')];
  if(ROLE==='sub'){const m=msg();const f=el('form',{class:'row'},el('label',{},'Title',el('input',{name:'title',required:true})),el('label',{},'Type',el('select',{name:'type'},['product_data','shop_drawing','sample','certificate','warranty','other'].map(x=>el('option',{value:x},x.replace('_',' '))))),el('label',{},'Spec section',el('input',{name:'specSection'})),el('label',{},'File',el('input',{name:'file',type:'file',required:true})),el('button',{class:'act',type:'submit'},'Submit'));
   f.addEventListener('submit',e=>{e.preventDefault();run(m,async()=>{const up=await api('POST','/files',undefined,f.file.files[0]);await api('POST','/projects/'+P+'/submittals',{title:f.title.value,type:f.type.value,specSection:f.specSection.value,docShas:[up.sha256]});},show);});out.push(el('div',{class:'box'},f,m));}
  const K={submitted:['Waiting review','warn'],approved:['Approved','ok'],approved_as_noted:['Approved as noted','ok'],revise_resubmit:['Revise & resubmit','bad'],rejected:['Rejected','bad']};
  out.push(table(['#','Title','Type','Status',''],submittals.map(s=>{const m=msg();let act='';
   if((ROLE==='builder'||ROLE==='admin')&&s.status==='submitted'){const f=el('form',{class:'row'},el('select',{name:'decision'},['approved','approved_as_noted','revise_resubmit','rejected'].map(x=>el('option',{value:x},K[x][0]))),el('input',{name:'notes',placeholder:'Notes'}),el('button',{class:'act sec',type:'submit'},'Review'));
    f.addEventListener('submit',e=>{e.preventDefault();run(m,()=>api('POST','/submittals/'+s.id+'/review',{decision:f.decision.value,notes:f.notes.value||undefined}),show);});act=el('div',{},f,m);}
   const last=(s.history||[]).at(-1);return el('tr',{},el('td',{},el('b',{},s.label)),el('td',{},s.title,last&&last.review&&last.review.notes?el('div',{class:'muted'},'Note: '+last.review.notes):null),el('td',{},String(s.type).replace('_',' ')),el('td',{},tag(...(K[s.status]||[s.status]))),el('td',{},act));})));return out;},
 async bids(){const {packages}=await api('GET','/projects/'+P+'/bid-packages');const out=[el('h1',{},ROLE==='sub'?'My bids':'Bids'),el('p',{class:'muted'},ROLE==='sub'?'Only you and the builder see your number.':'Bids from invited subs, lowest first. You decide.')];
  for(const p of packages){const m=msg();let body;
   if(ROLE==='sub'){const b=p.bids[0];const f=el('form',{class:'row'},el('label',{},'Your price ($)',el('input',{name:'amt',type:'number',min:1,step:'0.01',required:true})),el('label',{},'Includes',el('input',{name:'inclusions'})),el('label',{},'Excludes',el('input',{name:'exclusions'})),el('button',{class:'act',type:'submit'},b&&b.status==='submitted'?'Update bid':'Submit bid'));
    f.addEventListener('submit',e=>{e.preventDefault();run(m,()=>api('POST','/bids/'+b.id+'/submit',{amountCents:Math.round(Number(f.amt.value)*100),inclusions:f.inclusions.value,exclusions:f.exclusions.value}),show);});
    body=[el('p',{},'Your bid: ',b?(b.amountCents?money(b.amountCents)+' ':''):'',b?tag(b.status,b.status==='awarded'?'ok':b.status==='lost'?'bad':'warn'):''),p.status==='open'&&b&&['invited','submitted'].includes(b.status)?f:null,m];}
   else{const rows=p.bids.slice().sort((x,y)=>(x.amountCents??9e15)-(y.amountCents??9e15)).map(b=>el('tr',{},el('td',{},el('b',{},b.subCompany||'Sub'),b.subName?el('div',{class:'muted'},b.subName):null,b.late?tag('Late','warn'):null),el('td',{},money(b.amountCents)),el('td',{},b.inclusions||'—'),el('td',{},b.exclusions||'—'),el('td',{},tag(b.status,b.status==='awarded'?'ok':b.status==='submitted'?'acc':'')),
     el('td',{},p.status==='open'&&b.status==='submitted'?el('button',{class:'act sec',on:{click:()=>{if(confirm('Award this bid? The other bids will be told.'))run(m,()=>api('POST','/bid-packages/'+p.id+'/award',{bidId:b.id}),show);}}},'Award'):'')));
    body=[table(['Sub','Price','Includes','Excludes','Status',''],rows),m];}
   out.push(el('div',{class:'box'},el('h3',{style:'margin:0 0 4px'},p.trade+' ',tag(p.status,p.status==='awarded'?'ok':'warn')),el('p',{class:'muted',style:'margin:0 0 10px'},p.scope+' · due '+p.dueOn),...body));}
  if(!packages.length)out.push(el('p',{class:'muted'},'No bid packages yet.'));return out;},
 async orders(){const pos=await api('GET','/projects/'+P+'/purchase-orders');return [el('h1',{},'Purchase orders'),el('p',{class:'muted'},'One for every budget line. Suppliers confirm, ship and deliver; you receive the quantity.'),
  table(['Item','Qty','Needed by','Vendor','Total','Status'],pos.map(p=>el('tr',{},el('td',{},p.name),el('td',{},p.qty+' '+p.unit),el('td',{},p.neededBy||'—'),el('td',{},p.vendor||'—'),el('td',{},money(p.totalCents)),el('td',{},tag(String(p.status).replace('_',' '),p.status==='received'?'ok':p.status==='cancelled'?'bad':'acc')))))];},
 async supplier(){const {orders}=await api('GET','/supplier/orders');return [el('h1',{},'My orders'),el('p',{class:'muted'},'Confirm each order with the date it will arrive. If it is later than needed, the builder sees it right away.'),
  table(['Item','Qty','Needed by','Status','Delivery',''],orders.map(o=>{const m=msg();let act='';
   if(o.status==='sent'){const f=el('form',{class:'row'},el('input',{type:'date',name:'d',required:true}),el('button',{class:'act sec',type:'submit'},'Confirm'));f.addEventListener('submit',e=>{e.preventDefault();run(m,()=>api('POST','/supplier/orders/'+o.id+'/confirm',{deliveryOn:f.d.value}),show);});act=f;}
   else if(['acknowledged','partially_received'].includes(o.status)&&!(o.delivery&&o.delivery.deliveredAt))act=el('span',{},el('button',{class:'act sec',on:{click:()=>run(m,()=>api('POST','/supplier/orders/'+o.id+'/ship',{}),show)}},'Shipped'),' ',el('button',{class:'act',on:{click:()=>run(m,()=>api('POST','/supplier/orders/'+o.id+'/delivered',{}),show)}},'Delivered'));
   const dl=o.delivery;return el('tr',{},el('td',{},o.item),el('td',{},o.qty+' '+o.unit),el('td',{},o.neededBy||'—'),el('td',{},tag(String(o.status).replace('_',' '),'acc')),
    el('td',{},dl?(dl.deliveredAt?'Delivered '+String(dl.deliveredAt).slice(0,10):dl.shippedAt?'Shipped':'Promised '+dl.promisedOn):'—',dl&&dl.lateDays?el('div',{},tag(dl.lateDays+' days late','bad')):null),el('td',{},act,m));}))];},
};
const show=async()=>{drawNav();main.textContent='';main.appendChild(el('p',{class:'muted'},'Loading…'));try{const parts=await views[VIEW]();main.textContent='';for(const p of parts)if(p)main.appendChild(p);}catch(e){main.textContent='';main.appendChild(el('p',{class:'msg e'},e.message));}};
$('#out').addEventListener('click',async()=>{try{await api('POST','/auth/logout',{});}catch(_){}try{sessionStorage.removeItem('btk_token');localStorage.removeItem('btk_token');localStorage.removeItem('cph_key');sessionStorage.removeItem('cph_key');}catch(_){}location.href='/build-hub/sign-in';});
$('#burger').addEventListener('click',()=>nav.classList.toggle('open'));
(async()=>{try{const me=await api('GET','/me');KIND=me.tenantKind||me.kind||null;$('#who').textContent=me.email||'';}catch(_){}
 let ps=[];try{ps=await api('GET','/me/projects');}catch(_){}
 if(!ps.length){if(KIND==='supplier'){ROLE='supplier';VIEW='supplier';proj.hidden=true;return show();}main.textContent='';main.appendChild(el('p',{},'No jobs on this account yet. Your builder adds you to a job.'));return;}
 for(const p of ps)proj.appendChild(el('option',{value:p.projectId},(p.name||('Job '+String(p.projectId).slice(-6)))+' — '+p.role));
 const pick=()=>{const x=ps.find(p=>p.projectId===proj.value)||ps[0];P=x.projectId;ROLE=x.role;const v=(VIEWS[ROLE==='admin'?'builder':ROLE]||[]);if(!v.some(i=>i[1]===VIEW))VIEW=(v[0]||[])[1];show();};
 proj.addEventListener('change',pick);pick();})();
})();`;

export function renderBuild(page: BuildPage): string {
  switch (page) {
    case 'overview': return shell(page, 'Run every build from one record', 'Construction management for home builders: schedule, daily logs, drawings, RFIs, submittals, bids and orders on one job record.', overview());
    case 'features': return shell(page, 'Features', 'What the BuildToKey Build hub does today.', features());
    case 'partners': return shell(page, 'Subs & suppliers', 'How subs and suppliers work on a BuildToKey job.', partners());
    case 'faq': return shell(page, 'FAQ', 'Questions about the BuildToKey Build hub.', faq());
    case 'start': return shell(page, 'Get started', 'Get started with BuildToKey Build.', start());
    case 'signin': return signin();
    case 'desk': return desk();
  }
}

const hits = new Map<string, number[]>();
function limit(ip: string) {
  const t = Date.now(), w = (hits.get(ip) ?? []).filter((x) => t - x < 60_000);
  if (w.length >= 5) throw new HttpError(429, 'Too many requests — try again in a minute');
  w.push(t); hits.set(ip, w);
}

export function mount(app: App) {
  app.post('/public/build-interest', 'public', (c) => {
    if (!buildVisible()) throw new HttpError(403, 'Build pages open at public launch');
    limit(String(c.headers['x-forwarded-for'] ?? 'local').split(',')[0]);
    requireFields(c.body, ['name', 'email', 'role', 'company']);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(c.body.email))) throw bad('Enter a valid email');
    if (!['builder', 'sub', 'supplier'].includes(c.body.role)) throw bad('Pick builder, sub or supplier');
    const homes = c.body.homesPerYear;
    if (homes !== undefined && !(Number.isInteger(homes) && homes >= 0 && homes <= 100000)) throw bad('Homes a year is a whole number');
    run(c.db, 'INSERT INTO leads (id, json, created_at) VALUES (?,?,?)', newId('lead'), JSON.stringify({
      source: 'build', role: c.body.role, name: String(c.body.name).slice(0, 120), email: String(c.body.email).slice(0, 200).toLowerCase(),
      company: String(c.body.company).slice(0, 200), homesPerYear: homes ?? null, message: String(c.body.message ?? '').slice(0, 2000) }), now());
    return { received: true, next: 'Thanks — the team will reach out to set you up.' };
  });
}
