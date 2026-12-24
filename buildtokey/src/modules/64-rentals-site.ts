// 64 — BuildToKey Rentals: the rentals section's pages, its sign-in, and the signed-in Rentals desk.
//
// Layout pattern: the market leader's property-management site (one platform, a centered promise over
// the product, a sign-in door per role: property manager, resident, owner, vendor), and inside, a
// left-menu desk per role. The pattern is borrowed; no other company's brand, words or look is used.
//
//   /rentals, /rentals/single-family, /rentals/multifamily, /rentals/ai-agent, /rentals/faq, /rentals/start
//   /rentals/sign-in    one sign-in, four doors
//   /rentals/desk       manager: dashboard, properties, rent roll, leasing, leases, maintenance,
//                       deadlines, owner statement, AI agent · resident: my lease, requests ·
//                       owner: properties, rent roll, statement · vendor: work orders
// Everything on the desk is drawn as text, never as HTML.

import { run } from '../core/db.ts';
import { App, HttpError, bad, newId, now, requireFields } from '../core/http.ts';
import { rentalsPublic } from './63-rentals.ts';

export type RentalsPage = 'overview' | 'sfr' | 'mf' | 'agent' | 'faq' | 'start' | 'signin' | 'desk' | 'register';
export const RENTALS_PATHS: Record<string, RentalsPage> = {
  '/rentals': 'overview', '/rentals/single-family': 'sfr', '/rentals/multifamily': 'mf', '/rentals/ai-agent': 'agent', '/rentals/faq': 'faq',
  '/rentals/start': 'start', '/rentals/sign-in': 'signin', '/rentals/desk': 'desk', '/rentals/register': 'register',
};
export const RENTALS_ALWAYS: RentalsPage[] = ['signin', 'desk', 'register'];

const NAV: Array<[RentalsPage, string, string]> = [
  ['sfr', 'Single-family', '/rentals/single-family'], ['mf', 'Multifamily', '/rentals/multifamily'], ['agent', 'AI agent', '/rentals/ai-agent'], ['faq', 'FAQ', '/rentals/faq'],
];

const BASE = `:root{--ink:#132033;--mute:#5d6878;--line:#e2e6eb;--soft:#f4f6f9;--acc:#2f5bd3;--acc2:#2448ad;--teal:#0e7c86;--ok:#2f8f5b;--warn:#a2620b;--bad:#b3412f;--navy:#0f1a2b}
*{box-sizing:border-box}body{margin:0;padding-bottom:110px;font:16px/1.6 system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;color:var(--ink);background:#fff}a{color:var(--acc);text-decoration:none}a:hover{text-decoration:underline}
.btn{display:inline-block;white-space:nowrap;border-radius:999px;padding:12px 24px;font-weight:700;font-size:15px;border:1.5px solid transparent;cursor:pointer;font-family:inherit}.btn:hover{text-decoration:none}
.pri{background:var(--acc);color:#fff}.pri:hover{background:var(--acc2)}.ghost{background:#fff;color:var(--ink);border-color:#c9d1db}`;

const SITE = BASE + `
.wrap{max-width:1180px;margin:0 auto;padding:0 24px}
.bar{position:sticky;top:0;z-index:10;background:#fff;border-bottom:1px solid var(--line)}.bar .wrap{display:flex;align-items:center;gap:26px;height:70px}
.mark{display:flex;align-items:center;gap:8px;font-weight:800;font-size:19px;color:var(--ink);white-space:nowrap}.mark-logo{width:42px;height:42px;border-radius:50%;object-fit:cover;flex:none}.mark span{color:var(--acc);font-weight:700;padding-left:8px;border-left:1px solid var(--line)}.mark:hover{text-decoration:none}
.links{display:flex;gap:2px;margin-left:12px}.links a{color:var(--ink);font-weight:600;font-size:15px;padding:8px 12px;border-radius:8px}.links a:hover{background:var(--soft);text-decoration:none}.links a[aria-current=page]{color:var(--acc)}
.acts{display:flex;gap:12px;align-items:center;margin-left:auto}.login{font-weight:700;color:var(--ink)}
.menu{display:none}.menu summary{list-style:none;cursor:pointer;padding:8px 12px;border:1px solid var(--line);border-radius:8px;font-weight:700}.menu summary::-webkit-details-marker{display:none}
.menu nav{position:absolute;right:16px;top:64px;background:#fff;border:1px solid var(--line);border-radius:12px;box-shadow:0 12px 32px rgba(15,27,45,.12);padding:8px;display:flex;flex-direction:column;min-width:220px}.menu nav a{padding:10px 14px;color:var(--ink)}
@media (max-width:960px){.links,.login{display:none}.menu{display:block}}
.notice{background:#fff8ec;border-bottom:1px solid #f1dfbf;color:#6b4a12;font-size:14px}.notice .wrap{padding:10px 24px}
.hero{padding:64px 0 24px;text-align:center;background:linear-gradient(180deg,#eef3ff,#fff 70%)}
.hero h1{font-size:clamp(34px,5vw,56px);line-height:1.08;letter-spacing:-.02em;margin:0 auto 18px;max-width:900px}
.hero p{font-size:19px;color:var(--mute);max-width:720px;margin:0 auto 28px}.cta{display:flex;gap:12px;justify-content:center;flex-wrap:wrap;margin-bottom:44px}
.dash{max-width:1040px;margin:0 auto;background:#fff;border:1px solid var(--line);border-radius:16px;box-shadow:0 30px 70px rgba(19,32,51,.16);overflow:hidden;text-align:left;font-size:12.5px}
.dtop{display:flex;align-items:center;gap:8px;padding:10px 14px;background:var(--navy);color:#c5d0e0;font-size:12px}.dtop i{width:8px;height:8px;border-radius:50%;background:#33445c;display:inline-block}
.dbody{display:grid;grid-template-columns:170px 1fr}.dside{background:#f7f9fc;border-right:1px solid var(--line);padding:10px}.dside div{padding:6px 10px;border-radius:6px;color:#45526a}.dside .on{background:#e5ecff;color:var(--acc);font-weight:700}
.dmain{padding:16px}.kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-bottom:12px}.kpi{border:1px solid var(--line);border-radius:10px;padding:10px}.kpi b{display:block;font-size:20px}.kpi span{color:var(--mute)}
.ag{border:1px solid #d6e0ff;background:#f5f8ff;border-radius:10px;padding:10px 12px}.ag b{color:var(--acc)}.ag div{display:flex;justify-content:space-between;gap:10px;border-top:1px solid #e2e8fb;padding:6px 0}
.pill{font-size:10.5px;font-weight:700;border-radius:99px;padding:1px 8px;background:#e5ecff;color:var(--acc)}.pill.w{background:#fbf1dc;color:#8a6514}.pill.b{background:#fbe7e3;color:var(--bad)}
.sample{font-size:10.5px;letter-spacing:.08em;text-transform:uppercase;color:#8b98ad;margin-left:auto}
.doors{display:grid;grid-template-columns:repeat(4,1fr);gap:14px;max-width:1040px;margin:34px auto 0}@media (max-width:760px){.doors{grid-template-columns:1fr 1fr}.kpis{grid-template-columns:1fr 1fr}.dbody{grid-template-columns:1fr}.dside{display:none}}
.door{border:1px solid var(--line);border-radius:12px;padding:16px;text-align:left;background:#fff;color:var(--ink)}.door:hover{border-color:var(--acc);text-decoration:none}.door b{display:block}.door span{color:var(--mute);font-size:14px}
section{padding:60px 0}.band{background:var(--soft)}h2.h{font-size:clamp(28px,3.4vw,38px);letter-spacing:-.02em;margin:0 0 10px;text-align:center}
.sub{color:var(--mute);margin:0 auto 34px;max-width:700px;font-size:17px;text-align:center}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:18px}.card{border:1px solid var(--line);border-radius:14px;padding:22px;background:#fff}
.card h3{margin:0 0 6px;font-size:18px}.card p{margin:0;color:var(--mute);font-size:15px}.card ul{margin:10px 0 0;padding-left:18px;color:var(--mute);font-size:14.5px}
h1.page{font-size:clamp(30px,4vw,44px);letter-spacing:-.02em;margin:56px 0 10px;line-height:1.12}.lede{font-size:18px;color:var(--mute);max-width:760px;margin:0 0 30px}
details.q{border-bottom:1px solid var(--line);padding:18px 0}details.q summary{cursor:pointer;font-weight:700;font-size:17px;list-style:none;display:flex;justify-content:space-between;gap:16px}
details.q summary::after{content:"+";color:var(--acc);font-size:22px;line-height:1}details.q[open] summary::after{content:"–"}details.q p{color:var(--mute);margin:10px 0 0;max-width:760px}
form.f{display:grid;gap:12px;max-width:560px}form.f label{font-size:14px;font-weight:600;display:grid;gap:6px}form.f input,form.f select,form.f textarea{font:inherit;padding:11px 12px;border:1px solid var(--line);border-radius:8px}
footer{border-top:1px solid var(--line);margin-top:30px;padding:36px 0 48px;font-size:14px;color:var(--mute)}footer .cols{display:flex;flex-wrap:wrap;gap:24px 48px;justify-content:space-between;margin-bottom:16px}footer nav{display:flex;flex-wrap:wrap;gap:8px 20px}footer nav a{color:var(--ink)}`;

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

function shell(page: RentalsPage, title: string, desc: string, body: string, scripts = '') {
  const priv = process.env.CP_SITE_MODE !== 'public';
  const nav = NAV.map(([k, l, h]) => `<a href="${h}"${k === page ? ' aria-current="page"' : ''}>${l}</a>`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} · BuildToKey Rentals</title><meta name="description" content="${esc(desc)}">${priv ? '<meta name="robots" content="noindex,nofollow">' : ''}<style>${SITE}</style></head><body>
<header class="bar"><div class="wrap"><a class="mark" href="/" aria-label="BuildToKey — back to the homepage"><img class="mark-logo" src="/assets/buildtokey-logo.jpg" alt="BuildToKey — one circle: Land, Lending, Design, Build and Warranty around the Brain">BuildToKey<span>Rentals</span></a><nav class="links" aria-label="Rentals">${nav}</nav>
<div class="acts"><a class="login" href="/rentals/sign-in">Log in</a><a class="btn pri" href="/rentals/start">Get started</a><details class="menu"><summary aria-label="Menu">Menu</summary><nav>${nav}<a href="/rentals/sign-in">Log in</a></nav></details></div></div></header>
${priv ? '<div class="notice" role="note"><div class="wrap">Private preview for the BuildToKey team — not public and not indexed.</div></div>' : ''}<main>${body}</main>
<footer><div class="wrap"><div class="cols"><nav><a href="/rentals">Rentals home</a>${NAV.map(([, l, h]) => `<a href="${h}">${l}</a>`).join('')}<a href="/rentals/start">Get started</a></nav><nav><a href="/">BuildToKey</a><a href="/build-hub">Build</a><a href="/lending">Lending</a><a href="/smart-land">Smart Land</a></nav></div>
<p>Rents, fees and deposits are set by each owner or manager. BuildToKey never holds rent or deposits. Equal housing opportunity: every applicant is judged on the same written criteria.</p></div></footer>${scripts}
<!-- Shared per-page AI agent shell (Miguel, Dec 3 2026): the same Brain over the one record.
     This renderer never had even the site chat widget; the shell carries page context with
     every message and routes signed-in warranty talk to module 21 (/agent/command). -->
<style>.btk-agent{position:fixed;right:18px;bottom:18px;z-index:60;display:flex;flex-direction:column;align-items:flex-end;gap:10px;font-family:system-ui}.btk-agent-btn{background:#E9D193;color:#2A2110;border:none;border-radius:999px;padding:12px 18px;font:600 15px system-ui;cursor:pointer;box-shadow:0 8px 22px rgba(20,26,32,.35);display:flex;align-items:center;gap:8px}.btk-agent-btn img{width:22px;height:22px;border-radius:50%;object-fit:cover}.btk-agent-panel{width:min(350px,calc(100vw - 36px));background:#fff;border:1px solid #D8E0E5;border-radius:16px;box-shadow:0 18px 44px rgba(14,47,54,.22);overflow:hidden}.btk-agent-head{background:linear-gradient(120deg,#42566A,#5E7183);color:#F4F2EC;padding:12px 16px;display:flex;gap:10px;align-items:center}.btk-agent-head img{width:40px;height:40px;border-radius:50%;object-fit:cover}.btk-agent-head strong{display:block;font-size:15px}.btk-agent-head span{font-size:12.5px;opacity:.92}.btk-agent-log{max-height:300px;overflow:auto;padding:12px;display:flex;flex-direction:column;gap:8px;font-size:14.5px}.btk-agent-log .bm{padding:8px 12px;border-radius:12px;background:#F5F7F8}.btk-agent-log .bm.me{background:#E9D19333;align-self:flex-end}.btk-agent-form{display:flex;gap:8px;padding:10px;border-top:1px solid #D8E0E5}.btk-agent-form input{flex:1;font:15px system-ui;min-height:40px;padding:6px 10px;border:1.5px solid #D8E0E5;border-radius:9px}.btk-agent-form button{background:#5E7183;color:#fff;border:none;border-radius:9px;padding:8px 14px;font:600 14px system-ui;cursor:pointer}</style>
<div class="btk-agent" data-agent-shell="1"><div class="btk-agent-panel" id="btkAgentPanel" hidden><div class="btk-agent-head"><img src="/assets/buildtokey-logo.jpg" alt="The BuildToKey Brain"><div><strong id="btkAgentTitle">Talk to your AI agent</strong><span>The Brain — every hub reads the same record</span></div></div><div class="btk-agent-log" id="btkAgentLog"></div><form class="btk-agent-form" id="btkAgentForm"><input id="btkAgentInput" maxlength="500" placeholder="Talk to your agent…" autocomplete="off"><button type="submit">Send</button></form></div><button class="btk-agent-btn" id="btkAgentBtn" type="button"><img src="/assets/buildtokey-logo.jpg" alt="">Talk to your AI agent</button></div>
<script>{var HUB='Rentals',GREET="Hi — I’m the Rentals agent, powered by the BuildToKey Brain. Ask me how leasing, the rent ledger, maintenance (which tries Warranty first, on the same home record) and owner statements work here. My desk drafts the next step — a person sends and approves.";var btn=document.getElementById('btkAgentBtn'),panel=document.getElementById('btkAgentPanel'),log=document.getElementById('btkAgentLog'),form=document.getElementById('btkAgentForm'),input=document.getElementById('btkAgentInput');document.getElementById('btkAgentTitle').textContent='Your '+HUB+' AI Agent';var add=function(cls,text){var d=document.createElement('div');d.className='bm '+cls;d.textContent=text;log.appendChild(d);log.scrollTop=log.scrollHeight;};add('bot',GREET);btn.addEventListener('click',function(){panel.hidden=!panel.hidden;if(!panel.hidden)input.focus();});form.addEventListener('submit',function(e){e.preventDefault();var q=input.value.trim();if(!q)return;add('me',q);input.value='';(function(){var tk=null;try{tk=sessionStorage.getItem('btk_token');}catch(_){}var signed=/waiting|draft/i.test(q)&&tk;var url=signed?'/api/v1/rentals/agent/command':'/api/v1/public/brain-chat';var hd={'content-type':'application/json'};if(signed)hd.authorization='Bearer '+tk;return fetch(url,{method:'POST',headers:hd,body:JSON.stringify(signed?{text:q}:{question:q,page:'rentals',path:location.pathname})}).then(function(r){if(signed&&!r.ok)throw new Error('fallback');return r;}).catch(function(){return fetch('/api/v1/public/brain-chat',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({question:q,page:'rentals',path:location.pathname})});});})().then(function(r){return r.json().then(function(j){add('bot',r.ok?(j.answer||j.reply):(j.error||'Something went wrong — try the Contact page.'));});}).catch(function(){add('bot','I could not answer just now — please try the Contact page.');});});}</script>
</body></html>`;
}

const DOORS = [['Property manager', 'Run the portfolio'], ['Resident', 'Your lease and requests'], ['Owner', 'Rent roll and statements'], ['Vendor', 'Your work orders']];

function overview() {
  return `<div class="hero"><div class="wrap"><h1>Property management for houses and apartments, with an AI agent that does the follow-up</h1>
<p>Leasing, leases and the rent ledger, maintenance, deposits and owner statements on one platform — and the homes you build move straight into it.</p>
<div class="cta"><a class="btn pri" href="/rentals/start">Get started</a><a class="btn ghost" href="/rentals/ai-agent">Meet the AI agent</a></div>
<div class="dash" aria-hidden="true"><div class="dtop"><i></i><i></i><i></i><span style="margin-left:8px">Rentals · Dashboard</span><span class="sample">Sample layout</span></div>
<div class="dbody"><div class="dside">${['Dashboard', 'Properties', 'Rent roll', 'Leasing', 'Leases', 'Maintenance', 'Deadlines', 'Statements', 'AI agent'].map((x, i) => `<div${i === 0 ? ' class="on"' : ''}>${x}</div>`).join('')}</div>
<div class="dmain"><div class="kpis"><div class="kpi"><b>Occupancy</b><span>by property</span></div><div class="kpi"><b>Balances</b><span>owed today</span></div><div class="kpi"><b>Requests</b><span>open repairs</span></div><div class="kpi"><b>Deadlines</b><span>this month</span></div></div>
<div class="ag"><b>AI agent · proposals</b><div><span>Unit 102 — rent reminder drafted</span><span class="pill">Review</span></div><div><span>Unit 101 — deposit claim notice due</span><span class="pill w">Due</span></div><div><span>Unit 103 — vacant, not listed</span><span class="pill">Post listing</span></div><div><span>Water heater leak — possible emergency</span><span class="pill b">Now</span></div></div></div></div></div>
<div class="doors">${DOORS.map(([b, s]) => `<a class="door" href="/rentals/sign-in"><b>${b} login</b><span>${s}</span></a>`).join('')}</div></div></div>
<section><div class="wrap"><h2 class="h">Everything a rental runs on</h2><p class="sub">One record per property, from the first inquiry to the deposit back.</p><div class="grid">
<div class="card"><h3>Leasing</h3><ul><li>Listings with written criteria, the same for everyone</li><li>Leads and replies drafted by the agent</li><li>Applications with screening consent</li></ul></div>
<div class="card"><h3>Leases and rent</h3><ul><li>Rent and late fees posted on schedule, as the lease says</li><li>An append-only ledger per lease</li><li>Payments recorded from your processor</li></ul></div>
<div class="card"><h3>Maintenance</h3><ul><li>Residents request with photos</li><li>Emergencies flagged on arrival</li><li>Skill-matched trades; the builder’s warranty checked first</li></ul></div>
<div class="card"><h3>Deposits and deadlines</h3><ul><li>State deposit rules with their citations</li><li>Holding notice, return and claim dates</li><li>Lease endings 90 days out</li></ul></div>
<div class="card"><h3>Owners</h3><ul><li>Rent roll ready for a DSCR lender</li><li>Monthly statements: charged, collected, repairs</li></ul></div>
<div class="card"><h3>Built homes become rentals</h3><ul><li>Link the house’s Home Record</li><li>Its equipment, warranties and history come along</li></ul></div>
</div></div></section>`;
}

const SFR = `<div class="wrap"><h1 class="page">Single-family rentals</h1><p class="lede">Each house is one property with one unit — its own lease, ledger, requests and owner statement. Houses built on BuildToKey bring their Home Record, so repairs check the builder’s warranty before anyone pays.</p>
<div class="grid"><div class="card"><h3>Scattered houses, one desk</h3><p>Every house in one list, with occupancy, balance and the next deadline.</p></div><div class="card"><h3>Warranty first</h3><p>A covered repair goes to the builder’s warranty desk instead of a paid visit.</p></div><div class="card"><h3>Owner-ready</h3><p>A rent roll per house a DSCR lender can read, and a monthly statement.</p></div></div></div>`;
const MF = `<div class="wrap"><h1 class="page">Multifamily</h1><p class="lede">Buildings with many units: a rent roll by unit, listings for each vacancy, and the deposit rules that apply when you manage five or more units.</p>
<div class="grid"><div class="card"><h3>Unit by unit</h3><p>Status, resident, rent, lease end and balance for every unit.</p></div><div class="card"><h3>Vacancies flagged</h3><p>The agent flags a unit vacant and not listed, and how long it has been empty.</p></div><div class="card"><h3>Deposit notices</h3><p>The holding notice within 30 days of receipt, where the state requires it, tracked per lease.</p></div></div></div>`;
const AGENT = `<div class="wrap"><h1 class="page">The AI agent</h1><p class="lede">It reads every property, lease, ledger and request, and drafts the next step. A person reviews and sends — the agent never sends, approves, denies or sets a price.</p>
<div class="grid"><div class="card"><h3>Leasing replies</h3><p>Answers from the listing’s own facts — rent, date, pets, criteria. Questions about who lives nearby or any protected characteristic get a fair-housing answer instead.</p></div>
<div class="card"><h3>Rent reminders</h3><p>A friendly reminder drafted for each open balance.</p></div><div class="card"><h3>Deadlines</h3><p>Deposit notices, returns and claims, and lease endings — with the statute it follows, or “no rule loaded”.</p></div>
<div class="card"><h3>Maintenance triage</h3><p>Emergency words flagged at once; covered repairs sent to the warranty first.</p></div><div class="card"><h3>Vacancies</h3><p>Units vacant and not listed, and how long.</p></div><div class="card"><h3>Renewals</h3><p>Lease endings 90 days out. The renewal rent is the owner’s — the agent proposes no number.</p></div></div></div>`;
const FAQ: Array<[string, string]> = [
  ['Does BuildToKey hold rent or deposits?', 'No. Money moves through the owner’s or manager’s own accounts and payment processor. BuildToKey records it on the ledger.'],
  ['Who sets the rent?', 'The owner or manager, always. The agent never proposes a rent number.'],
  ['How does the agent handle fair housing?', 'It drafts replies only from the listing’s facts and declines questions about who lives nearby or protected characteristics. Every applicant is judged on the same written criteria, and a denial must name the criterion.'],
  ['Which deposit rules are loaded?', 'Florida (Fla. Stat. § 83.49) today. Elsewhere the deadline says “no rule loaded” until that state’s rule is added with its citation.'],
  ['Can the houses we build become rentals?', 'Yes. Link the house’s Home Record and repairs check the builder’s warranty before a paid visit.'],
];
const FAQP = `<div class="wrap"><h1 class="page">Questions</h1><div style="max-width:860px">${FAQ.map(([q, a], i) => `<details class="q"${i === 0 ? ' open' : ''}><summary>${q}</summary><p>${a}</p></details>`).join('')}</div></div>`;
const START = `<div class="wrap"><h1 class="page">Get started</h1><p class="lede">Property management companies open their own account here — no waiting, and no builder account needed. You land in the Rentals desk as its manager, and your team joins from the desk’s Team page.</p>
<p style="margin:0 0 28px"><a class="btn pri" href="/rentals/register">Register your property management company</a></p>
<p class="lede" style="font-size:16px">Just looking, or an owner with a few doors? Tell us what you manage and the team will set you up.</p>
<form class="f" id="rf"><label>I am a<select name="role"><option value="manager">Property manager</option><option value="owner">Owner / investor</option><option value="builder">Builder with rentals</option></select></label>
<label>Name<input name="name" required></label><label>Email<input name="email" type="email" required></label><label>Company<input name="company"></label><label>Units managed<input name="units" type="number" min="0" max="1000000"></label>
<button class="btn pri" type="submit">Send</button><p id="rfm" role="status"></p></form></div>
<script>{const f=document.getElementById('rf');f.addEventListener('submit',async(e)=>{e.preventDefault();const m=document.getElementById('rfm');const d=Object.fromEntries(new FormData(f));if(d.units==='')delete d.units;else d.units=Number(d.units);
try{const r=await fetch('/api/v1/public/rentals-interest',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(d)});const j=await r.json();m.textContent=r.ok?j.next:(j.error||'Something went wrong');if(r.ok)f.reset();}catch(_){m.textContent='Could not send — try again.';}});}</script>`;

function signin() {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Log in · BuildToKey Rentals</title><meta name="robots" content="noindex,nofollow"><style>${BASE}
body{min-height:100vh;display:grid;place-items:center;background:linear-gradient(180deg,#eef3ff,#fff)}.box{width:min(440px,92vw);background:#fff;border:1px solid var(--line);border-radius:16px;box-shadow:0 20px 50px rgba(19,32,51,.12);padding:32px}
.logo{font-weight:800;font-size:24px;text-align:center}.logo span{color:var(--acc)}h1{font-size:18px;text-align:center;margin:6px 0 18px;font-weight:600}
.tabs{display:grid;grid-template-columns:repeat(4,1fr);gap:4px;background:var(--soft);border-radius:999px;padding:4px;margin-bottom:18px}.tabs button{border:0;background:none;border-radius:999px;padding:8px 4px;font:inherit;font-size:13px;font-weight:600;cursor:pointer;color:var(--mute)}.tabs button[aria-pressed=true]{background:#fff;color:var(--acc);box-shadow:0 1px 4px rgba(0,0,0,.08)}
label{font-size:14px;font-weight:600;display:block;margin:0 0 6px}input{width:100%;font:inherit;padding:11px 12px;border:1px solid #c9d1db;border-radius:8px;margin-bottom:14px}.go{width:100%;border-radius:999px}
.err{color:var(--bad);font-size:14px;min-height:20px}.small{font-size:13.5px;color:var(--mute);text-align:center;margin-top:16px}</style></head><body>
<div class="box"><div class="logo">BuildToKey <span>Rentals</span></div><h1>Log in</h1>
<div class="tabs" role="group" aria-label="I am a">${['Manager', 'Resident', 'Owner', 'Vendor'].map((x, i) => `<button type="button" aria-pressed="${i === 0}">${x}</button>`).join('')}</div>
<form id="si"><label for="em">Email</label><input id="em" type="email" autocomplete="email" required><label for="pw">Password</label><input id="pw" type="password" autocomplete="current-password" required>
<p class="err" id="er" role="alert"></p><button class="btn pri go" type="submit">Log in</button></form>
<p class="small" id="hint">Managers: your company account. Residents and owners: the account from your invite.</p><p class="small">New property management company? <a href="/rentals/register">Register your company</a> — you land straight in the Rentals desk.</p><p class="small"><a href="/rentals">Rentals home</a></p></div>
<script>{const t=[...document.querySelectorAll('.tabs button')],h=document.getElementById('hint');const H=['Managers: your company account — a new company registers its own (link below).','Residents: the account from your lease invite.','Owners: the account from your owner invite.','Vendors: your trade account.'];
t.forEach((b,i)=>b.addEventListener('click',()=>{t.forEach(x=>x.setAttribute('aria-pressed','false'));b.setAttribute('aria-pressed','true');h.textContent=H[i];}));
document.getElementById('si').addEventListener('submit',async(e)=>{e.preventDefault();const er=document.getElementById('er');er.textContent='';try{const r=await fetch('/api/v1/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:document.getElementById('em').value,password:document.getElementById('pw').value})});const j=await r.json();
if(!r.ok){er.textContent=j.error||'Could not log in';return;}try{sessionStorage.setItem('btk_token',j.sessionToken);const tk=j.sessionToken||j.token;localStorage.setItem('btk_token',tk);localStorage.setItem('cph_key',tk);sessionStorage.setItem('cph_key',tk);}catch(_){}location.href='/rentals/desk';}catch(_){er.textContent='Could not reach the server — try again.';}});}</script></body></html>`;
}

// The property-management company's own door (module 65, Dec 17 2026): register
// the company here and land in the Rentals desk — never inside a builder
// company. The same page takes a team invite: the seat lands on the person's
// one account (module 65's claim), then straight into the desk.
function registerPage() {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Register your company · BuildToKey Rentals</title><meta name="robots" content="noindex,nofollow"><style>${BASE}
body{min-height:100vh;display:grid;place-items:center;background:linear-gradient(180deg,#eef3ff,#fff);padding:28px 0}.box{width:min(480px,94vw);background:#fff;border:1px solid var(--line);border-radius:16px;box-shadow:0 20px 50px rgba(19,32,51,.12);padding:32px}
.logo{font-weight:800;font-size:24px;text-align:center}.logo span{color:var(--acc)}h1{font-size:18px;text-align:center;margin:6px 0 8px;font-weight:600}h2{font-size:16px;margin:26px 0 6px}
label{font-size:14px;font-weight:600;display:block;margin:0 0 6px}input{width:100%;font:inherit;padding:11px 12px;border:1px solid #c9d1db;border-radius:8px;margin-bottom:14px}input[type=checkbox]{width:auto;margin:0 8px 0 0}
.go{width:100%;border-radius:999px}.err{color:var(--bad);font-size:14px;min-height:20px}.ok{color:var(--ok);font-size:14.5px}.small{font-size:13.5px;color:var(--mute);text-align:center;margin-top:16px}.key{font-family:ui-monospace,monospace;font-size:13px;word-break:break-all;background:var(--soft);border:1px solid var(--line);border-radius:8px;padding:10px}</style></head><body>
<div class="box"><div class="logo">BuildToKey <span>Rentals</span></div><h1 id="rgTitle">Register your property management company</h1>
<div id="company-join">
<p class="small" style="margin-top:0">Your own company account, straight into the Rentals desk: properties, leases, rent, maintenance and owner statements. Your team joins from the desk’s Team page. BuildToKey never holds rent or deposits.</p>
<form id="rg"><label for="co">Company (legal name)</label><input id="co" autocomplete="organization" required>
<label for="cn">Your name</label><input id="cn" autocomplete="name" required>
<label for="em">Email</label><input id="em" type="email" autocomplete="email" required>
<label for="ph">Phone</label><input id="ph" type="tel" autocomplete="tel" required>
<label for="pw">Password (10+ characters)</label><input id="pw" type="password" autocomplete="new-password" required>
<label style="font-weight:400"><input type="checkbox" id="tm">I accept the BuildToKey platform terms.</label>
<p class="err" id="er" role="alert"></p><p class="ok" id="okm" role="status"></p><p class="key" id="key" hidden></p>
<button class="btn pri go" type="submit">Create the company account</button></form>
<p class="small">Already registered? <a href="/rentals/sign-in">Sign in</a></p>
</div>
<div id="team-join">
<h2>Have a team invite?</h2>
<p class="small" style="text-align:left;margin-top:0">Your company’s owner sends you an invite token. Paste it here: a new account is created under the company, or — if you already have a BuildToKey account — enter ITS password and the seat is added to that same account.</p>
<form id="ac"><label for="tk">Invite token</label><input id="tk" required>
<label for="an">Your name (new accounts only)</label><input id="an" autocomplete="name">
<label for="ap">Password — yours, or a new one (10+ characters)</label><input id="ap" type="password" autocomplete="current-password" required>
<label style="font-weight:400"><input type="checkbox" id="atm">I accept the BuildToKey platform terms.</label>
<p class="err" id="aer" role="alert"></p>
<button class="btn pri go" type="submit">Join the company</button></form>
</div>
<div id="resident-join">
<h2>Join your home — Have a resident or owner invite?</h2>
<p class="small" style="text-align:left;margin-top:0"><b>Were you invited by your property manager? This is your form.</b> Your manager emailed you an invite token for a home you live in or own. Paste it here: you set your own password — or, if you already have a BuildToKey account, enter ITS password and the home is added to that same account. When you arrive from the invitation link, this form comes first.</p>
<form id="ac2"><label for="tk2">Invite token</label><input id="tk2" required>
<label for="an2">Your name (new accounts only)</label><input id="an2" autocomplete="name">
<label for="ap2">Password — yours, or a new one</label><input id="ap2" type="password" autocomplete="current-password" required>
<label style="font-weight:400"><input type="checkbox" id="atm2">I accept the BuildToKey platform terms.</label>
<p class="err" id="aer2" role="alert"></p>
<button class="btn pri go" type="submit">Join the home</button></form>
</div>
<p class="small"><a href="/rentals">Rentals home</a></p></div>
<script>{var post=async(u,b)=>{var r=await fetch(u,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b)});var j=await r.json();if(!r.ok)throw new Error(j.error||'Something went wrong');return j;};
document.getElementById('rg').addEventListener('submit',async(e)=>{e.preventDefault();var er=document.getElementById('er'),okm=document.getElementById('okm'),key=document.getElementById('key');er.textContent='';okm.textContent='';key.hidden=true;
if(!document.getElementById('tm').checked){er.textContent='Accept the platform terms to register.';return;}
try{var j=await post('/api/v1/rentals/register',{company:document.getElementById('co').value,contactName:document.getElementById('cn').value,email:document.getElementById('em').value,phone:document.getElementById('ph').value,password:document.getElementById('pw').value,acceptTerms:true});
okm.textContent='Your company is registered. Store your account key now — it is shown once — then sign in.';key.textContent=j.apiKey;key.hidden=false;
var p=document.createElement('p');p.className='small';var a=document.createElement('a');a.href='/rentals/sign-in';a.textContent='Go to sign in';p.appendChild(a);okm.after(p);}catch(e2){er.textContent=e2.message;}});
document.getElementById('ac').addEventListener('submit',async(e)=>{e.preventDefault();var er=document.getElementById('aer');er.textContent='';
if(!document.getElementById('atm').checked){er.textContent='Accept the platform terms to join.';return;}
var tk=document.getElementById('tk').value.trim();
try{var j=await post('/api/v1/rentals/team/invites/'+encodeURIComponent(tk)+'/accept',{name:document.getElementById('an').value,password:document.getElementById('ap').value,acceptTerms:true});
try{const tk=j.token||j.sessionToken;localStorage.setItem('btk_token',tk);sessionStorage.setItem('btk_token',tk);localStorage.setItem('cph_key',tk);sessionStorage.setItem('cph_key',tk);}catch(_){}location.href='/rentals/desk';}catch(e2){er.textContent=e2.message;}});
var h2=location.hash.match(/resident-invite=(rinv_[A-Za-z0-9]+)/);if(h2){document.getElementById('tk2').value=h2[1];
/* Defect #45: an invitation link leads with the resident join — the "Join your home" section moves to the top of the box and the page title says so, instead of burying the resident form under the company registration. */
var box=document.querySelector('.box'),rj=document.getElementById('resident-join');box.insertBefore(rj,document.getElementById('company-join'));
document.getElementById('rgTitle').textContent='Join your home — you were invited as a resident or owner';
document.getElementById('ap2').focus();}
document.getElementById('ac2').addEventListener('submit',async(e)=>{e.preventDefault();var er=document.getElementById('aer2');er.textContent='';
if(!document.getElementById('atm2').checked){er.textContent='Accept the platform terms to join.';return;}
var tk=document.getElementById('tk2').value.trim();
try{var j=await post('/api/v1/rentals/invites/'+encodeURIComponent(tk)+'/accept',{name:document.getElementById('an2').value,password:document.getElementById('ap2').value,acceptTerms:true});
try{const tk=j.token||j.sessionToken;localStorage.setItem('btk_token',tk);sessionStorage.setItem('btk_token',tk);localStorage.setItem('cph_key',tk);sessionStorage.setItem('cph_key',tk);}catch(_){}location.href='/rentals/desk';}catch(e2){er.textContent=e2.message;}});}</script></body></html>`;
}

const DESK_CSS = BASE + `
body{display:grid;grid-template-columns:236px 1fr;grid-template-rows:58px 1fr;min-height:100vh;background:var(--soft)}
@media (max-width:820px){body{grid-template-columns:1fr}#nav{display:none}#nav.open{display:block;position:fixed;top:58px;left:0;bottom:0;width:240px;z-index:5}}
header{grid-column:1/-1;background:var(--navy);color:#fff;display:flex;align-items:center;gap:14px;padding:0 18px}header .logo{font-weight:800}header .logo span{color:#9db4ff}
header .sp{flex:1}header button{background:transparent;border:1px solid #33445c;color:#fff;border-radius:6px;padding:6px 12px;font:inherit;font-size:14px;cursor:pointer}#burger{display:none}@media (max-width:820px){#burger{display:inline-block}}
#nav{background:#fff;border-right:1px solid var(--line);padding:14px 10px}#nav button{display:block;width:100%;text-align:left;background:none;border:0;padding:9px 12px;border-radius:8px;font:inherit;font-size:15px;color:var(--ink);cursor:pointer}
#nav button[aria-current=page]{background:#e5ecff;color:var(--acc);font-weight:700}#nav .grp{font-size:11.5px;letter-spacing:.1em;text-transform:uppercase;color:var(--mute);margin:14px 12px 4px}
main{padding:24px 28px;overflow:auto}h1{font-size:24px;margin:0 0 4px}.muted{color:var(--mute);font-size:14px}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:14px;margin:16px 0}.k{background:#fff;border:1px solid var(--line);border-radius:12px;padding:16px}.k b{display:block;font-size:24px}.k span{color:var(--mute);font-size:13.5px}.k.warn b{color:var(--warn)}
.box{background:#fff;border:1px solid var(--line);border-radius:12px;padding:16px 18px;margin:14px 0}table{width:100%;border-collapse:collapse;font-size:14px;background:#fff}
th,td{text-align:left;padding:9px 10px;border-bottom:1px solid var(--line);vertical-align:top}th{font-size:12px;text-transform:uppercase;letter-spacing:.05em;color:var(--mute)}
.tag{font-size:12px;font-weight:700;border-radius:99px;padding:2px 9px;background:#eef0f3;color:var(--mute);white-space:nowrap}.tag.ok{background:#e3f4ea;color:var(--ok)}.tag.warn{background:#fbf1dc;color:#8a6514}.tag.bad{background:#fbe7e3;color:var(--bad)}.tag.acc{background:#e5ecff;color:var(--acc)}
form.row{display:grid;gap:10px;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));align-items:end}form.row label{font-size:13px;font-weight:600;display:grid;gap:4px;min-width:0}
input,select,textarea{font:inherit;font-size:14px;padding:8px 10px;border:1px solid #c9d1db;border-radius:6px;background:#fff;width:100%;min-width:0}textarea{min-height:70px}input[type=checkbox]{width:auto}
.act{background:var(--acc);color:#fff;border:0;border-radius:6px;padding:9px 14px;font:inherit;font-size:14px;font-weight:600;cursor:pointer}.act.sec{background:#fff;color:var(--ink);border:1px solid #c9d1db}
.msg{font-size:14px;margin:8px 0;min-height:18px}.msg.e{color:var(--bad)}.draft{white-space:pre-wrap;background:#f5f8ff;border:1px solid #d6e0ff;border-radius:8px;padding:10px;margin-top:8px}`;

function desk() {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Rentals desk · BuildToKey</title><meta name="robots" content="noindex,nofollow"><style>${DESK_CSS}</style></head><body>
<header><button id="burger" aria-label="Menu">☰</button><span class="logo">BuildToKey <span>Rentals</span></span><span class="sp"></span><span id="who" class="muted" style="color:#c5d0e0"></span><button id="out">Log out</button></header>
<nav id="nav" aria-label="Rentals desk"></nav><main id="main"><p class="muted">Loading…</p></main><script>${DESK_JS}</script></body></html>`;
}

const DESK_JS = String.raw`(()=>{
let T=null;try{T=sessionStorage.getItem('btk_token')||localStorage.getItem('btk_token')||localStorage.getItem('cph_key')||sessionStorage.getItem('cph_key');}catch(_){}if(!T||T==='undefined'){location.href='/rentals/sign-in';return;}try{localStorage.setItem('btk_token',T);sessionStorage.setItem('btk_token',T);}catch(_){}
const $=(s)=>document.querySelector(s),main=$('#main'),nav=$('#nav');
const el=(t,a={},...kids)=>{const e=document.createElement(t);for(const[k,v]of Object.entries(a)){if(k==='class')e.className=v;else if(k==='on')for(const[ev,f]of Object.entries(v))e.addEventListener(ev,f);else if(v!==null&&v!==undefined&&v!==false)e.setAttribute(k,v===true?'':v);}for(const k of kids.flat()){if(k===null||k===undefined||k===false)continue;e.appendChild(typeof k==='string'||typeof k==='number'?document.createTextNode(String(k)):k);}return e;};
const api=async(m,p,b)=>{const h={authorization:'Bearer '+T};if(b!==undefined)h['content-type']='application/json';const r=await fetch('/api/v1'+p,{method:m,headers:h,body:b===undefined?undefined:JSON.stringify(b)});const tx=await r.text();let j;try{j=JSON.parse(tx);}catch(_){j={error:tx};}
 if(r.status===401){try{sessionStorage.removeItem('btk_token');localStorage.removeItem('btk_token');localStorage.removeItem('cph_key');sessionStorage.removeItem('cph_key');}catch(_){}location.href='/rentals/sign-in';}if(!r.ok)throw new Error(j.error||('Error '+r.status));return j;};
const $$=(c)=>c==null?'—':'$'+(c/100).toLocaleString('en-US',{maximumFractionDigits:2});const tag=(t,k)=>el('span',{class:'tag '+(k||'')},t);
const table=(cols,rows)=>el('table',{},el('thead',{},el('tr',{},cols.map(c=>el('th',{},c)))),el('tbody',{},rows.length?rows:[el('tr',{},el('td',{colspan:cols.length,class:'muted'},'Nothing here yet.'))]));
const msg=()=>el('p',{class:'msg',role:'status'});const run=async(m,fn,after)=>{m.className='msg';m.textContent='Working…';try{const r=await fn();m.textContent='Done.';if(after)after(r);}catch(e){m.className='msg e';m.textContent=e.message;}};
const fd=(f)=>Object.fromEntries(new FormData(f));const today=()=>new Date().toISOString().slice(0,10);
let ROLE=null,VIEW=null,PROPS=[],LEASE=null;
const upFile=async(file)=>{const r=await fetch('/api/v1/files',{method:'POST',headers:{authorization:'Bearer '+T,'x-file-name':file.name,'content-type':file.type||'application/octet-stream'},body:file});const j=await r.json();if(!r.ok)throw new Error(j.error||'Upload failed');return j;};
const MENUS={manager:[['Portfolio','dash','Dashboard'],['Portfolio','props','Properties'],['Portfolio','roll','Rent roll'],['Leasing','leasing','Leasing'],['Residents','leases','Leases'],['Residents','maint','Maintenance'],['Residents','dead','Deadlines'],['Owners','stmt','Owner statement'],['AI','agent','AI agent'],['Company','team','Team']],
 owner:[['Portfolio','props','Properties'],['Portfolio','roll','Rent roll'],['Owners','stmt','Owner statement']],resident:[['My home','mylease','My lease'],['My home','maint','Requests'],['My home','profile','My profile']],vendor:[['Work','maint','Work orders']]};
const drawNav=()=>{nav.textContent='';let g=null;for(const[grp,k,l]of MENUS[ROLE]||[]){if(grp!==g){nav.appendChild(el('div',{class:'grp'},grp));g=grp;}nav.appendChild(el('button',{'aria-current':VIEW===k?'page':null,on:{click:()=>{VIEW=k;nav.classList.remove('open');show();}}},l));}};
const propPicker=(cb)=>{const s=el('select',{},PROPS.map(p=>el('option',{value:p.id},p.name)));s.addEventListener('change',()=>cb(s.value));return s;};
const V={
 async dash(){const [ag,dl,rq]=await Promise.all([api('GET','/rentals/agent'),api('GET','/rentals/deadlines'),api('GET','/rentals/requests')]);const units=PROPS.reduce((n,p)=>n+p.unitCount,0),occ=PROPS.reduce((n,p)=>n+p.occupied,0);
  const K=(n,l,w)=>el('div',{class:'k'+(w&&n>0?' warn':'')},el('b',{},String(n)),el('span',{},l));
  return [el('h1',{},'Dashboard'),el('p',{class:'muted'},'Your portfolio today.'),el('div',{class:'cards'},K(PROPS.length,'Properties'),K(units,'Units'),el('div',{class:'k'},el('b',{},units?Math.round(occ/units*100)+'%':'—'),el('span',{},'Occupied')),
   K(ag.proposals.filter(p=>p.kind==='rent_reminder').length,'Open balances',1),K(rq.requests.filter(r=>['new','assigned'].includes(r.status)).length,'Open requests',1),K(dl.deadlines.filter(d=>d.overdue).length,'Overdue deadlines',1)),
   el('div',{class:'box'},el('h3',{style:'margin:0 0 6px'},'AI agent — next steps'),...ag.proposals.slice(0,6).map(p=>el('div',{style:'padding:6px 0;border-top:1px solid #eef0f3'},tag(p.kind.replace(/_/g,' '),p.overdue||p.kind==='maintenance_emergency'?'bad':'acc'),' ',p.unit?'Unit '+p.unit+' — ':'',p.what||(p.balanceCents?'Balance '+$$(p.balanceCents):''))),ag.proposals.length?null:el('p',{class:'muted'},'Nothing waiting.'))];},
 async props(){const out=[el('h1',{},'Properties')];if(ROLE==='manager'){const m=msg();const f=el('form',{class:'row'},el('label',{},'Type',el('select',{name:'kind'},el('option',{value:'single_family'},'Single-family house'),el('option',{value:'multifamily'},'Multifamily building'))),
   el('label',{},'Name',el('input',{name:'name',required:true})),el('label',{},'Address',el('input',{name:'address',required:true})),el('label',{},'City',el('input',{name:'city',placeholder:'Tampa'})),el('label',{},'State',el('input',{name:'state',maxlength:2,placeholder:'FL',required:true})),el('label',{},'ZIP',el('input',{name:'zip',placeholder:'33614'})),el('label',{},'Units (101,102…)',el('input',{name:'units',placeholder:'for buildings'})),el('button',{class:'act',type:'submit'},'Add property'));
   f.addEventListener('submit',e=>{e.preventDefault();const d=fd(f);const body={kind:d.kind,name:d.name,address:d.address,city:d.city||undefined,zip:d.zip||undefined,state:d.state};if(d.kind==='multifamily')body.units=String(d.units||'').split(',').map(x=>x.trim()).filter(Boolean).map(label=>({label}));run(m,()=>api('POST','/rentals/properties',body),boot);});out.push(el('div',{class:'box'},f,m));}
  out.push(table(['Property','Type','Units','Occupied','Linked home'],PROPS.map(p=>el('tr',{},el('td',{},el('b',{},p.name),el('div',{class:'muted'},[p.address,p.city,p.state,p.zip].filter(Boolean).join(', ')),p.mapUrl?el('div',{},el('a',{href:p.mapUrl,target:'_blank',rel:'noopener'},'Verify on the map')):null),el('td',{},p.kind==='single_family'?'House':'Multifamily'),el('td',{},String(p.unitCount)),el('td',{},p.occupancyPct==null?'—':p.occupancyPct+'%'),el('td',{},p.homeId?tag('Home Record','ok'):'—')))));
  /* Defects #49 + #50: per property — the announcements its residents read, and its HOA record. */
  if(ROLE==='manager'&&PROPS.length){const box=el('div',{class:'box'});let pid=PROPS[0].id;const body=el('div');
   const load=async()=>{body.textContent='';const p=PROPS.find(x=>x.id===pid);const ann=await api('GET','/rentals/properties/'+pid+'/announcements');const am=msg();
    const af=el('form',{class:'row'},el('label',{},'Title',el('input',{name:'title',required:true,placeholder:'Office closed for the holiday'})),el('label',{},'Kind',el('select',{name:'kind'},el('option',{value:'announcement'},'Announcement'),el('option',{value:'alert'},'Alert'))),el('label',{},'Shows through (optional)',el('input',{name:'exp',type:'date'})),el('label',{style:'grid-column:1/-1'},'Message',el('textarea',{name:'body',required:true})),el('button',{class:'act',type:'submit'},'Post announcement'));
    af.addEventListener('submit',e=>{e.preventDefault();const d=fd(af);run(am,()=>api('POST','/rentals/properties/'+pid+'/announcements',{title:d.title,body:d.body,kind:d.kind,expiresOn:d.exp||undefined}),load);});
    body.append(el('h3',{style:'margin:0 0 6px'},'Announcements — residents of this property read these in their portal'),af,am,
     ...(ann.announcements.length?ann.announcements.map(a=>{const dm=msg();return el('div',{style:'padding:6px 0;border-top:1px solid #eef0f3'},tag(a.kind==='alert'?'Alert':'Announcement',a.kind==='alert'?'bad':'acc'),' ',el('b',{},a.title),' ',el('span',{class:'muted'},a.body),el('button',{class:'act sec',style:'margin-left:8px',on:{click:()=>run(dm,()=>api('DELETE','/rentals/announcements/'+a.id),load)}},'Remove'),dm);}):[el('p',{class:'muted'},'No announcements posted.')]));
    const h=p.hoa||{};const hm=msg();const hf=el('form',{class:'row'},el('label',{},'HOA name',el('input',{name:'name',value:h.name||''})),el('label',{},'Contact person',el('input',{name:'cn',value:h.contactName||''})),el('label',{},'HOA email',el('input',{name:'em',type:'email',value:h.email||''})),el('label',{},'HOA phone',el('input',{name:'ph',value:h.phone||''})),el('label',{},'HOA website',el('input',{name:'web',value:h.website||''})),el('label',{},'Dues ($)',el('input',{name:'dues',type:'number',min:0,step:'0.01',value:h.duesCents!=null?h.duesCents/100:''})),el('label',{},'Dues period',el('select',{name:'per'},['monthly','quarterly','annual'].map(x=>el('option',{value:x,selected:h.duesPeriod===x?'':null},x)))),el('label',{style:'grid-column:1/-1'},'Rules residents should know',el('textarea',{name:'rules'},h.rules||'')),el('label',{style:'grid-column:1/-1'},'Notes',el('textarea',{name:'notes'},h.notes||'')),el('button',{class:'act',type:'submit'},'Save HOA'));
    hf.addEventListener('submit',e=>{e.preventDefault();const d=fd(hf);run(hm,()=>api('POST','/rentals/properties/'+pid+'/hoa',{name:d.name,contactName:d.cn,email:d.em,phone:d.ph,website:d.web,duesCents:d.dues?Math.round(Number(d.dues)*100):null,duesPeriod:d.per,rules:d.rules,notes:d.notes}),boot);});
    body.append(el('h3',{style:'margin:16px 0 6px'},'HOA information — residents see this for their property only'),hf,hm);};
   box.append(el('h3',{style:'margin:0 0 8px'},'Announcements & HOA, per property'),propPicker(v=>{pid=v;load();}),body);out.push(box);await load();}
  return out;},
 async roll(){if(!PROPS.length)return [el('h1',{},'Rent roll'),el('p',{class:'muted'},'No properties yet.')];const box=el('div');const load=async(id)=>{const r=await api('GET','/rentals/properties/'+id+'/rent-roll');box.textContent='';
   box.append(el('p',{class:'muted'},'In-place rent '+$$(r.monthlyInPlaceRentCents)+'/month · '+r.occupied+' of '+r.unitCount+' units leased'),table(['Unit','Status','Residents','Rent','Lease ends','Charged','Paid','Balance','Deposit held'],r.units.map(u=>el('tr',{},el('td',{},el('b',{},u.unit)),el('td',{},tag(u.status,u.status==='occupied'?'ok':u.status==='vacant'?'warn':'')),el('td',{},u.residents.join(', ')||'—'),el('td',{},$$(u.rentCents)),el('td',{},u.leaseEndOn||'—'),el('td',{},$$(u.chargedCents)),el('td',{},$$(u.paymentsCents)),el('td',{},u.balanceCents>0?tag($$(u.balanceCents),'bad'):u.balanceState==='no_charges'?tag('No charges yet','warn'):$$(u.balanceCents)),el('td',{},$$(u.depositHeldCents))))),el('p',{class:'muted'},r.note));};
  await load(PROPS[0].id);return [el('h1',{},'Rent roll'),propPicker(load),box];},
 async leasing(){const {listings}=await api('GET','/rentals/listings');const vac=[];for(const p of PROPS)for(const u of p.units)if(u.status==='vacant')vac.push({p,u});const m=msg();
  const f=el('form',{class:'row'},el('label',{},'Unit',el('select',{name:'unit'},vac.map(x=>el('option',{value:x.u.id},x.p.name+' · '+x.u.label)))),el('label',{},'Asking rent ($)',el('input',{name:'rent',type:'number',min:1,required:true})),el('label',{},'Available',el('input',{name:'av',type:'date',required:true})),el('label',{},'Pets',el('input',{name:'pets'})),
   el('label',{style:'grid-column:1/-1'},'Description — features, amenities, upgrades, location (your marketing words)',el('textarea',{name:'description',placeholder:'What makes this home worth seeing?'})),
   el('label',{style:'grid-column:1/-1'},'Written criteria — the same for every applicant',el('textarea',{name:'criteria',required:true})),el('button',{class:'act',type:'submit'},'Post listing'));
  f.addEventListener('submit',e=>{e.preventDefault();const d=fd(f);run(m,()=>api('POST','/rentals/units/'+d.unit+'/listings',{askingRentCents:Math.round(Number(d.rent)*100),availableOn:d.av,criteria:d.criteria,pets:d.pets||undefined,description:d.description||undefined}),show);});
  const rows=listings.map(l=>{const q=el('input',{placeholder:'Paste the prospect’s question'}),dm=msg(),dr=el('div'),ap=el('div');const appsBtn=el('button',{class:'act sec',style:'margin-top:6px',on:{click:async()=>{ap.textContent='Loading…';try{const res=await api('GET','/rentals/listings/'+l.id+'/applications');ap.textContent='';if(!res.applications.length){ap.append(el('p',{class:'muted'},'No applications yet. Applicants apply from the listing’s Apply Now door — no account needed.'));return;}
    for(const a1 of res.applications){const am=msg();const crit=el('input',{placeholder:'Criterion not met (denials only)'});const docs=(a1.documents||[]).map(d1=>d1.kind.replace(/_/g,' ')+(d1.sha256?' — on file':' — declared, file not attached yet')).join('; ')||'none';
    const acts=[];if(a1.status==='submitted'&&!(a1.review&&a1.review.status==='under_review'))acts.push(el('button',{class:'act sec',on:{click:()=>run(am,()=>api('POST','/rentals/applications/'+a1.id+'/status',{status:'under_review'}),()=>appsBtn.click())}},'Mark under review'));
    if(['submitted','screening'].includes(a1.status)||(a1.status==='submitted'&&a1.review))acts.push(el('button',{class:'act',on:{click:()=>run(am,()=>api('POST','/rentals/applications/'+a1.id+'/decision',{decision:'approved'}),()=>appsBtn.click())}},'Approve'),el('button',{class:'act sec',on:{click:()=>run(am,()=>api('POST','/rentals/applications/'+a1.id+'/decision',{decision:'denied',criterion:crit.value,adverseActionNoticeSent:!!a1.screening}),()=>appsBtn.click())}},'Deny'));
    ap.append(el('div',{style:'padding:8px 0;border-top:1px solid #eef0f3'},el('b',{},a1.applicant.name),' — ',tag(a1.review&&a1.review.status==='under_review'?'under review':a1.status,'acc'),el('div',{class:'muted'},(a1.applicant.email||'')+' · documents: '+docs),crit,...acts,am));}}catch(e){ap.textContent=e.message;}}}},'Applications ('+l.applications+')');
   return el('tr',{},el('td',{},el('b',{},l.title),el('div',{class:'muted'},'Available '+l.availableOn),l.description?el('div',{class:'muted'},l.description):null),el('td',{},$$(l.askingRentCents)),el('td',{},tag(l.status,l.status==='open'?'acc':'')),el('td',{},String(l.leads)),el('td',{},String(l.applications)),
   el('td',{},l.status==='open'?el('div',{},q,el('button',{class:'act sec',style:'margin-top:6px',on:{click:()=>run(dm,()=>api('POST','/rentals/listings/'+l.id+'/reply-draft',{question:q.value||'Is it still available?'}),r=>{dr.textContent='';dr.append(el('div',{class:'draft'},r.draft),el('p',{class:'muted'},r.note));})}},'Draft a reply'),appsBtn,ap,dm,dr):el('div',{},appsBtn,ap)));});
  return [el('h1',{},'Leasing'),el('p',{class:'muted'},'Listings, leads and applications. The agent drafts replies; you send them.'),el('p',{class:'muted'},'Where listings publish: on BuildToKey only — they are not syndicated to outside rental sites.'),vac.length?el('div',{class:'box'},f,m):el('p',{class:'muted'},'No vacant units.'),table(['Listing','Rent','Status','Leads','Applications','Work it'],rows)];},
 async leases(){const out=[el('h1',{},'Leases')];const rows=[];for(const p of PROPS){const r=await api('GET','/rentals/properties/'+p.id+'/rent-roll');for(const u of r.units)if(u.leaseId){const m=msg();const pay=el('form',{class:'row'},el('input',{name:'amt',type:'number',min:1,step:'0.01',placeholder:'Payment $'}),el('select',{name:'method'},['processor','check','money_order','cash','zelle','other'].map(x=>el('option',{value:x},x.replace('_',' ')))),el('button',{class:'act sec',type:'submit'},'Record payment'));
   pay.addEventListener('submit',e=>{e.preventDefault();run(m,()=>api('POST','/rentals/leases/'+u.leaseId+'/payments',{amountCents:Math.round(Number(pay.amt.value)*100),method:pay.method.value}),show);});
   const inv=el('form',{class:'row',style:'margin-top:8px'},el('input',{name:'email',type:'email',placeholder:'Resident email for the invite'}),el('button',{class:'act sec',type:'submit'},'Invite resident'));
   inv.addEventListener('submit',e=>{e.preventDefault();run(m,()=>api('POST','/rentals/properties/'+p.id+'/invites',{email:inv.email.value,role:'resident',leaseId:u.leaseId}),r=>{m.textContent=r.delivery&&r.delivery.delivered?('Invite emailed to '+r.email+'.'):(r.note+' Token: '+r.token);});});
   rows.push(el('tr',{},el('td',{},el('b',{},p.name+' · '+u.unit)),el('td',{},u.residents.join(', ')),el('td',{},$$(u.rentCents)),el('td',{},u.leaseEndOn||'—'),el('td',{},u.balanceCents>0?tag($$(u.balanceCents),'bad'):u.balanceState==='no_charges'?tag('No charges yet','warn'):tag('Paid up','ok')),el('td',{},el('button',{class:'act sec',style:'margin-bottom:8px',on:{click:()=>{LEASE=u.leaseId;VIEW='lease';show();}}},'Open lease'),pay,inv,m)));}}
  const vac=[];for(const p of PROPS)for(const u of p.units)if(u.status==='vacant')vac.push({p,u});
  if(vac.length){const m3=msg();const nf=el('form',{class:'row'},el('label',{},'Vacant unit',el('select',{name:'unit'},vac.map(x=>el('option',{value:x.u.id},x.p.name+' · '+x.u.label)))),el('label',{},'Resident name',el('input',{name:'rname',required:true})),el('label',{},'Resident email',el('input',{name:'remail',type:'email'})),el('label',{},'Starts',el('input',{name:'start',type:'date',required:true})),el('label',{},'Ends',el('input',{name:'end',type:'date'})),el('label',{},'Rent ($/mo)',el('input',{name:'rent',type:'number',min:1,required:true})),el('label',{},'Due day',el('input',{name:'due',type:'number',min:1,max:28,value:1})),el('label',{},'Deposit ($)',el('input',{name:'dep',type:'number',min:0})),el('button',{class:'act',type:'submit'},'Create lease'));
  nf.addEventListener('submit',e=>{e.preventDefault();const d=fd(nf);const body={residents:[{name:d.rname,email:d.remail||undefined}],startOn:d.start,rentCents:Math.round(Number(d.rent)*100),dueDay:Number(d.due)||1};if(d.end)body.endOn=d.end;if(d.dep)body.depositCents=Math.round(Number(d.dep)*100);run(m3,()=>api('POST','/rentals/units/'+d.unit+'/leases',body),show);});
  out.push(el('div',{class:'box'},el('h3',{style:'margin:0 0 8px'},'New lease'),nf,m3));}
  const m2=msg();out.push(el('div',{class:'box'},el('button',{class:'act',on:{click:()=>run(m2,()=>api('POST','/rentals/charges/run',{}),show)}},'Post rent and late fees due today'),m2,el('p',{class:'muted'},'Rent posts once per period; late fees only after the lease’s grace days.')),table(['Unit','Residents','Rent','Ends','Balance','Payment'],rows));return out;},
 async lease(){if(!LEASE)return [el('h1',{},'Lease'),el('p',{class:'muted'},'No lease picked.')];const l=await api('GET','/rentals/leases/'+LEASE);const out=[el('h1',{},'Lease — '+(l.residents||[]).map(r=>r.name).join(', ')),el('p',{class:'muted'},'Started '+l.startOn+' · rent '+$$(l.rentCents)+'/month, due day '+l.dueDay+(l.endOn?' · ends '+l.endOn:' · month to month'))];
  out.push(el('div',{class:'cards'},el('div',{class:'k'},el('b',{},$$(l.chargedCents)),el('span',{},'Charged')),el('div',{class:'k'},el('b',{},$$(l.paymentsCents)),el('span',{},'Paid')),el('div',{class:'k'+(l.balanceCents>0?' warn':'')},el('b',{},$$(l.balanceCents)),el('span',{},l.balanceState==='no_charges'?'Balance — no charges posted yet':l.balanceState==='paid'?'Balance — paid in full':'Balance due')),el('div',{class:'k'},el('b',{},$$(l.depositHeldCents)),el('span',{},'Security deposit held (separate from rent)'))));
  const dm=msg();const df=el('form',{class:'row'},el('label',{},'Signed lease file (e.g. from DocuSign)',el('input',{type:'file',name:'doc'})),el('button',{class:'act sec',type:'submit'},'Attach to this lease'));
  df.addEventListener('submit',e=>{e.preventDefault();const file=df.doc.files[0];if(!file){dm.className='msg e';dm.textContent='Pick the lease file first.';return;}run(dm,async()=>{const up=await upFile(file);return api('POST','/rentals/leases/'+LEASE+'/document',{sha256:up.sha256,name:file.name});},show);});
  out.push(el('div',{class:'box'},el('h3',{style:'margin:0 0 6px'},'Lease document'),l.document?el('p',{},'On file: ',el('b',{},l.document.name),' — added '+String(l.document.at).slice(0,10)+'. ',el('button',{class:'act sec',on:{click:async()=>{try{const r=await fetch('/api/v1/rentals/leases/'+LEASE+'/document/content',{headers:{authorization:'Bearer '+T}});if(!r.ok)throw new Error('Could not open the lease document');const b=await r.blob();window.open(URL.createObjectURL(b),'_blank');}catch(e){alert(e.message);}}}},'Open the lease document')):el('p',{class:'muted'},'No lease document on file yet — attach the signed lease so it can be opened and reviewed here.'),ROLE==='manager'?df:null,dm));
  if(ROLE==='manager'){const cm=msg();const cf=el('form',{class:'row'},el('label',{},'Charge amount ($)',el('input',{name:'amt',type:'number',min:1,step:'0.01',required:true})),el('label',{},'What for',el('input',{name:'memo',placeholder:'Move-in: first month rent'})),el('button',{class:'act sec',type:'submit'},'Post charge'));
   cf.addEventListener('submit',e=>{e.preventDefault();run(cm,()=>api('POST','/rentals/leases/'+LEASE+'/charges',{amountCents:Math.round(Number(cf.amt.value)*100),memo:cf.memo.value||undefined}),show);});
   const pm=msg();const pf=el('form',{class:'row'},el('label',{},'Payment amount ($)',el('input',{name:'amt',type:'number',min:1,step:'0.01',required:true})),el('label',{},'Method',el('select',{name:'method'},['processor','check','money_order','cash','zelle','other'].map(x=>el('option',{value:x},x.replace('_',' '))))),el('button',{class:'act sec',type:'submit'},'Record payment'));
   pf.addEventListener('submit',e=>{e.preventDefault();run(pm,()=>api('POST','/rentals/leases/'+LEASE+'/payments',{amountCents:Math.round(Number(pf.amt.value)*100),method:pf.method.value}),show);});
   out.push(el('div',{class:'box'},el('h3',{style:'margin:0 0 8px'},'Correct the balance'),el('p',{class:'muted'},'Post the move-in charge here; payments and credits correct it the other way. The ledger is append-only — a correction is a new entry, never an edit.'),cf,cm,pf,pm));}
  out.push(el('h3',{},'Ledger'),table(['Date','Entry','Amount'],(l.ledger||[]).map(x=>el('tr',{},el('td',{},String(x.at).slice(0,10)),el('td',{},x.memo||x.kind),el('td',{},(['payment','credit','deposit_returned'].includes(x.kind)?'−':'')+$$(x.amountCents))))));
  out.push(el('button',{class:'act sec',on:{click:()=>{VIEW='leases';show();}}},'Back to leases'));return out;},
 async maint(){const {requests}=await api('GET','/rentals/requests');const out=[el('h1',{},ROLE==='vendor'?'Work orders':ROLE==='resident'?'Requests':'Maintenance')];
  if(ROLE==='resident'){const me=await api('GET','/rentals/me');if(me.leases.length){const m=msg();const f=el('form',{class:'row'},el('label',{},'What needs fixing',el('select',{name:'category'},['plumbing','hvac','electrical','water_heater','roofing','general'].map(x=>el('option',{value:x},x.replace('_',' '))))),el('label',{style:'grid-column:1/-1'},'Describe it',el('textarea',{name:'description',required:true})),el('label',{style:'grid-column:1/-1'},'When can you be home for the visit? (days and times)',el('input',{name:'availability',placeholder:'Weekdays after 5, or Saturday morning'})),el('label',{},'Photos of the problem',el('input',{type:'file',name:'photos',multiple:true,accept:'image/*'})),el('label',{style:'display:flex;gap:8px;align-items:center'},el('input',{type:'checkbox',name:'entry'}),'OK to enter if I’m out'),el('button',{class:'act',type:'submit'},'Send request'));
   f.addEventListener('submit',e=>{e.preventDefault();run(m,async()=>{const shas=[];for(const file of f.photos.files){const up=await upFile(file);shas.push(up.sha256);}return api('POST','/rentals/units/'+me.leases[0].unitId+'/requests',{category:f.category.value,description:f.description.value,entryAllowed:f.entry.checked,availability:f.availability.value||undefined,photoShas:shas.length?shas:undefined});},show);});out.push(el('div',{class:'box'},f,m));}}
  out.push(table(['Request','Urgency','Status','Warranty',''],requests.map(r=>{const m=msg();let act='';
   if(ROLE==='manager'&&r.status==='new'){act=r.warranty&&r.warranty.covered?el('button',{class:'act',on:{click:()=>run(m,()=>api('POST','/rentals/requests/'+r.id+'/to-warranty',{}),show)}},'Send to warranty'):el('button',{class:'act sec',on:{click:async()=>{const t=await api('GET','/rentals/requests/'+r.id+'/trades');const s=el('select',{},t.trades.map(x=>el('option',{value:x.tenantId},x.name)));const b=el('button',{class:'act',on:{click:()=>run(m,()=>api('POST','/rentals/requests/'+r.id+'/assign',{vendorTenantId:s.value}),show)}},'Assign');act.replaceWith(t.trades.length?el('div',{},s,b):el('span',{class:'muted'},'No '+String(t.service).replace('maintenance_','').replace(/_/g,' ')+' trade is plugged in yet — add one from the trades marketplace'));}}},'Find a trade');}
   if(ROLE==='vendor'&&r.status==='assigned'){const n=el('input',{placeholder:'What was done'});act=el('div',{},n,el('button',{class:'act',style:'margin-top:6px',on:{click:()=>run(m,()=>api('POST','/rentals/requests/'+r.id+'/complete',{note:n.value}),show)}},'Mark complete'));}
   if(ROLE==='resident'&&r.status==='completed')act=el('button',{class:'act',on:{click:()=>run(m,()=>api('POST','/rentals/requests/'+r.id+'/confirm',{}),show)}},'Confirm it’s fixed');
   return el('tr',{},el('td',{},el('b',{},r.category.replace('_',' ')),el('div',{class:'muted'},r.description),r.availability?el('div',{class:'muted'},'Resident available: '+r.availability):null,(r.photos&&r.photos.length)?el('div',{class:'muted'},r.photos.length+' photo(s) from the resident'):null),el('td',{},r.triage.urgency==='emergency'?tag('Emergency','bad'):tag('Routine')),el('td',{},tag(r.status.replace(/_/g,' '),r.status==='confirmed'?'ok':'acc'),' ',ROLE==='manager'?tag(String(r.trackingStatus||'').replace(/_/g,' '),'warn'):''),el('td',{},r.warranty?(r.warranty.covered?tag('Covered','ok'):tag('Not covered')):'—'),el('td',{},act,m));})));
  /* Defect #52: the manager works each request here — tracking status with the visit date, internal notes (the resident never sees them), and the message thread with the resident. */
  if(ROLE==='manager'&&requests.length){out.push(el('h3',{style:'margin:18px 0 4px'},'Manage requests'));for(const r of requests){const m=msg();const tr=r.tracking||{};const st=el('select',{},['pending','scheduled','in_progress','completed_closed'].map(x=>el('option',{value:x,selected:r.trackingStatus===x?'':null},x.replace(/_/g,' '))));const on=el('input',{type:'date',value:tr.schedule?tr.schedule.on:''});const win=el('input',{placeholder:'Visit window, e.g. 9–12',value:tr.schedule?tr.schedule.window||'':''});
   const note=el('input',{placeholder:'Internal note — the resident never sees this'});const text=el('input',{placeholder:'Message the resident in the portal'});
   const panel=el('div',{class:'box'},el('b',{},r.category.replace('_',' ')),' — ',r.description,el('div',{class:'muted'},'Tracking: '+String(r.trackingStatus||'').replace(/_/g,' ')+(tr.schedule?' · visit '+tr.schedule.on+(tr.schedule.window?' '+tr.schedule.window:''):'')+' · resident available: '+(r.availability||'not given')+' · photos: '+((r.photos||[]).length)),
    (tr.internalNotes||[]).map(n=>el('div',{class:'muted'},'Note · '+String(n.at).slice(0,10)+': '+n.text)),
    (tr.messages||[]).map(x=>el('div',{class:'muted'},(x.from==='manager'?'You':'Resident')+' · '+String(x.at).slice(0,10)+': '+x.text)),
    el('div',{style:'display:flex;gap:8px;flex-wrap:wrap;margin-top:8px'},st,on,win,el('button',{class:'act sec',on:{click:()=>run(m,()=>api('POST','/rentals/requests/'+r.id+'/track',{status:st.value,scheduledOn:on.value||undefined,window:win.value||undefined}),show)}},'Save tracking')),
    el('div',{style:'display:flex;gap:8px;margin-top:8px'},note,el('button',{class:'act sec',on:{click:()=>run(m,()=>api('POST','/rentals/requests/'+r.id+'/notes',{text:note.value}),show)}},'Add note')),
    el('div',{style:'display:flex;gap:8px;margin-top:8px'},text,el('button',{class:'act sec',on:{click:()=>run(m,()=>api('POST','/rentals/requests/'+r.id+'/messages',{text:text.value}),show)}},'Send message')),
    ['new','assigned'].includes(r.status)?el('button',{class:'act sec',style:'margin-top:8px',on:{click:()=>run(m,()=>api('POST','/rentals/requests/'+r.id+'/close',{reason:'Closed by the manager'}),show)}},'Close without work'):null,m);
   out.push(panel);}}
  /* Defect #51, the rest of the submission: after sending, the resident can still add photos, change their availability, and message the manager on the request. */
  if(ROLE==='resident'&&requests.length){out.push(el('h3',{style:'margin:18px 0 4px'},'Add to a request'));for(const r of requests){const m=msg();const av=el('input',{placeholder:'When can you be home?',value:r.availability||''});const ph=el('input',{type:'file',multiple:true,accept:'image/*'});const text=el('input',{placeholder:'Message your manager about this request'});
   const tr=r.tracking||{};
   out.push(el('div',{class:'box'},el('b',{},r.category.replace('_',' ')),' — ',r.description,(tr.messages||[]).map(x=>el('div',{class:'muted'},(x.from==='manager'?'Manager':'You')+' · '+String(x.at).slice(0,10)+': '+x.text)),
    el('div',{style:'display:flex;gap:8px;flex-wrap:wrap;margin-top:8px'},av,el('button',{class:'act sec',on:{click:()=>run(m,()=>api('POST','/rentals/requests/'+r.id+'/availability',{availability:av.value}),show)}},'Save availability')),
    el('div',{style:'display:flex;gap:8px;margin-top:8px'},ph,el('button',{class:'act sec',on:{click:()=>run(m,async()=>{const shas=[];for(const file of ph.files){const up=await upFile(file);shas.push(up.sha256);}return api('POST','/rentals/requests/'+r.id+'/photos',{photoShas:shas});},show)}},'Add photos')),
    el('div',{style:'display:flex;gap:8px;margin-top:8px'},text,el('button',{class:'act sec',on:{click:()=>run(m,()=>api('POST','/rentals/requests/'+r.id+'/messages',{text:text.value}),show)}},'Send message')),m));}}
  return out;},
 async dead(){const {deadlines}=await api('GET','/rentals/deadlines');return [el('h1',{},'Deadlines'),el('p',{class:'muted'},'Deposit notices and returns, and lease endings — with the rule each follows. Open takes you to the lease behind the deadline.'),
  table(['Unit','What','Due','Rule',''],deadlines.map(d=>el('tr',{},el('td',{},d.unit||'—'),el('td',{},d.what),el('td',{},d.dueOn?(d.overdue?tag(d.dueOn+' · overdue','bad'):d.dueOn):'—'),el('td',{class:'muted'},d.rule),el('td',{},d.leaseId?el('button',{class:'act sec',on:{click:()=>{LEASE=d.leaseId;VIEW='lease';show();}}},'Open lease'):''))))];},
 async stmt(){if(!PROPS.length)return [el('h1',{},'Owner statement'),el('p',{class:'muted'},'No properties yet.')];const box=el('div');const mo=el('input',{type:'month',value:today().slice(0,7)});let pid=PROPS[0].id;
  const load=async()=>{const s=await api('GET','/rentals/properties/'+pid+'/statement?month='+mo.value);box.textContent='';box.append(el('div',{class:'cards'},...[['Charged',s.chargedCents],['Collected',s.collectedCents],['Repairs',s.repairCents],['Net',s.netCents]].map(([l,v])=>el('div',{class:'k'},el('b',{},$$(v)),el('span',{},l)))),el('p',{class:'muted'},s.note));};
  mo.addEventListener('change',load);await load();return [el('h1',{},'Owner statement'),el('div',{style:'display:flex;gap:10px;max-width:520px'},propPicker(v=>{pid=v;load();}),mo),box];},
 async agent(){const ag=await api('GET','/rentals/agent');const m=msg();const log=el('div');const inp=el('input',{placeholder:'Ask the Rentals agent — try: what’s waiting?'});const ask=async()=>{const q=inp.value.trim();if(!q)return;inp.value='';log.append(el('div',{class:'draft'},'You: '+q));try{const r=await api('POST','/rentals/agent/command',{text:q});log.append(el('div',{class:'draft'},r.reply));if(r.proposalId&&r.draft){const dr=el('div',{class:'draft'},r.draft);const cm=msg();const btn=el('button',{class:'act',style:'margin-top:6px',on:{click:()=>run(cm,()=>api('POST','/rentals/agent/proposals/'+r.proposalId+'/confirm',{}),x=>{btn.disabled=true;log.append(el('div',{class:'draft'},'Sent — '+(x.note||'confirmed.')));})}},'Confirm — send this reply');log.append(dr,el('div',{},btn),cm);}}catch(e){log.append(el('div',{class:'draft'},e.message));}};
  const chat=el('div',{class:'box'},el('h3',{style:'margin:0 0 8px'},'Talk to the Rentals agent'),el('p',{class:'muted'},'“What’s waiting?” reads the live leases, ledger, deadlines and requests. To draft a reply, name the lead: “draft a reply to lead <id>: <their question>” — the draft is only sent after you confirm it.'),el('div',{style:'display:flex;gap:8px'},inp,el('button',{class:'act',on:{click:ask}},'Ask')),log,m);
  return [el('h1',{},'AI agent'),el('p',{class:'muted'},ag.agent.decides),chat,
  table(['What','Unit','Detail',''],ag.proposals.map(p=>el('tr',{},el('td',{},tag(p.kind.replace(/_/g,' '),p.overdue||p.kind==='maintenance_emergency'?'bad':'acc')),el('td',{},p.unit||'—'),el('td',{},p.what||(p.balanceCents?'Balance '+$$(p.balanceCents):''),p.note?el('div',{class:'muted'},p.note):null),el('td',{},p.draft?el('div',{class:'draft'},p.draft):''))))];},
 async team(){const t=await api('GET','/rentals/team');const out=[el('h1',{},'Team'),el('p',{class:'muted'},'Your company’s people in Rentals. A seat works in property management only — this company’s properties, leases, maintenance and statements. One person keeps one BuildToKey account: if they already have one, the seat is added to it.')];
  out.push(table(['Person','Seat','How they joined'],t.members.map(m=>el('tr',{},el('td',{},el('b',{},m.name||m.email),el('div',{class:'muted'},m.email)),el('td',{},m.role==='manager_owner'?'Owner':'Team member'),el('td',{},m.seat==='company'?tag('Company account','acc'):tag('By invite','ok'))))));
  if(t.pendingInvites.length)out.push(el('div',{class:'box'},el('h3',{style:'margin:0 0 8px'},'Invites waiting'),table(['Email','Seat','Expires','Email delivery',''],t.pendingInvites.map(i=>{const im=msg();return el('tr',{},el('td',{},i.email),el('td',{},i.role==='manager_owner'?'Co-owner':'Team member'),el('td',{},String(i.expiresAt).slice(0,10)),el('td',{},i.delivery?(i.delivery.delivered?tag('Sent','ok'):tag('Not sent — '+i.delivery.status,'warn')):'—'),el('td',{},el('button',{class:'act sec',on:{click:()=>run(im,()=>api('POST','/rentals/team/invites/'+i.id+'/resend',{}),r=>{im.textContent=r.delivery&&r.delivery.delivered?'Resent.':(r.note+' Token: '+r.token);})}},'Resend'),im));}))));
  const m=msg();const f=el('form',{class:'row'},el('label',{},'Email',el('input',{name:'email',type:'email',required:true})),el('label',{},'Seat',el('select',{name:'role'},el('option',{value:'manager_staff'},'Team member'),el('option',{value:'manager_owner'},'Co-owner'))),el('button',{class:'act',type:'submit'},'Invite'));
  f.addEventListener('submit',e=>{e.preventDefault();const d=fd(f);run(m,()=>api('POST','/rentals/team/invites',{email:d.email,role:d.role}),r=>{m.textContent=r.delivery&&r.delivery.delivered?('Invite emailed to '+r.email+' — they join on the Rentals register page (“Have a team invite?”).'):(r.note+' Token: '+r.token);});});
  out.push(el('div',{class:'box'},el('h3',{style:'margin:0 0 8px'},'Add a team member'),f,m));return out;},
 async mylease(){const me=await api('GET','/rentals/me');if(!me.leases.length)return [el('h1',{},'My lease'),el('p',{class:'muted'},'No lease on this account yet.')];const l=me.leases[0];const full=await api('GET','/rentals/leases/'+l.id);
  const out=[el('h1',{},'My lease'),el('div',{class:'cards'},el('div',{class:'k'},el('b',{},$$(full.rentCents)),el('span',{},'Rent, due day '+full.dueDay)),el('div',{class:'k'+(full.balanceCents>0?' warn':'')},el('b',{},$$(full.balanceCents)),el('span',{},'Balance')),el('div',{class:'k'},el('b',{style:'font-size:18px'},full.endOn||'Month to month'),el('span',{},'Lease ends')))];
  /* Defect #46: the resident reads the whole lease here — terms, who is on it, the deposit, and the signed document itself, opened from the lease's own door. */
  out.push(el('div',{class:'box'},el('h3',{style:'margin:0 0 6px'},'Your lease — read it any time'),
   el('p',{class:'muted'},'Started '+full.startOn+(full.endOn?' · ends '+full.endOn:' · month to month')+' · rent '+$$(full.rentCents)+'/month, due day '+full.dueDay+' · deposit held '+$$(full.depositHeldCents)+' · residents: '+(full.residents||[]).map(r=>r.name).join(', ')),
   full.document?el('p',{},'Signed lease on file: ',el('b',{},full.document.name),' ',el('button',{class:'act sec',on:{click:async()=>{try{const r=await fetch('/api/v1/rentals/leases/'+l.id+'/document/content',{headers:{authorization:'Bearer '+T}});if(!r.ok)throw new Error('Could not open the lease document');const b=await r.blob();window.open(URL.createObjectURL(b),'_blank');}catch(e){alert(e.message);}}}},'Open the lease document')):el('p',{class:'muted'},'Your manager has not attached the signed lease yet — ask them to attach it and it will open here.')));
  /* Defect #47: pay rent — the manager's own Zelle instructions, the resident reports the payment, the manager confirms it onto the ledger. */
  const pay=await api('GET','/rentals/leases/'+l.id+'/pay');const pm=msg();const pf=el('form',{class:'row'},el('label',{},'Amount sent ($)',el('input',{name:'amt',type:'number',min:1,step:'0.01',required:true})),el('label',{},'Date sent',el('input',{name:'on',type:'date'})),el('label',{},'Reference (from your bank)',el('input',{name:'ref'})),el('button',{class:'act',type:'submit'},'Report the payment'));
  pf.addEventListener('submit',e=>{e.preventDefault();const d=fd(pf);run(pm,()=>api('POST','/rentals/leases/'+l.id+'/payments/report',{amountCents:Math.round(Number(d.amt)*100),sentOn:d.on||undefined,reference:d.ref||undefined}),show);});
  out.push(el('div',{class:'box'},el('h3',{style:'margin:0 0 6px'},'Pay rent'),
   pay.instructions?el('p',{},pay.instructions.method==='ach'?'Send rent by ACH bank transfer to ':pay.instructions.method==='linked_account'?'Send rent from your linked bank account to ':'Send rent by Zelle to ',el('b',{},pay.instructions.name||pay.instructions.zelleName||''),' ',el('b',{},pay.instructions.handle||pay.instructions.zelleHandle||''),pay.instructions.note?el('div',{class:'muted'},pay.instructions.note):null):el('p',{class:'muted'},'Your manager has not posted payment instructions yet — ask them to add their bank payment instructions (Zelle, ACH, or linked account).'),
   el('p',{class:'muted'},pay.note),pf,pm,
   pay.reports&&pay.reports.length?table(['Reported','Amount','Status'],pay.reports.map(r=>el('tr',{},el('td',{},String(r.reportedAt).slice(0,10)),el('td',{},$$(r.amountCents)),el('td',{},tag(r.status,r.status==='confirmed'?'ok':r.status==='rejected'?'bad':'warn'))))):null));
  /* Defect #49: this property's announcements and alerts. */
  const ann=await api('GET','/rentals/properties/'+full.propertyId+'/announcements');
  out.push(el('div',{class:'box'},el('h3',{style:'margin:0 0 6px'},'Community announcements'),
   ann.announcements.length?ann.announcements.map(a=>el('div',{style:'padding:6px 0;border-top:1px solid #eef0f3'},tag(a.kind==='alert'?'Alert':'Announcement',a.kind==='alert'?'bad':'acc'),' ',el('b',{},a.title),el('div',{},a.body),a.expiresOn?el('div',{class:'muted'},'Through '+a.expiresOn):null)):el('p',{class:'muted'},'Nothing posted right now.')));
  /* Defect #50: the HOA of this resident's own property. */
  const hoa=await api('GET','/rentals/properties/'+full.propertyId+'/hoa');
  out.push(el('div',{class:'box'},el('h3',{style:'margin:0 0 6px'},'Homeowners association (HOA)'),
   hoa.hoa&&hoa.hoa.name?el('div',{},el('p',{},el('b',{},hoa.hoa.name),hoa.hoa.contactName?' — '+hoa.hoa.contactName:''),el('p',{class:'muted'},[hoa.hoa.email,hoa.hoa.phone,hoa.hoa.website].filter(Boolean).join(' · ')),hoa.hoa.duesCents!=null?el('p',{},'Dues: '+$$(hoa.hoa.duesCents)+(hoa.hoa.duesPeriod?' '+hoa.hoa.duesPeriod:'')):null,hoa.hoa.rules?el('p',{},hoa.hoa.rules):null,hoa.hoa.notes?el('p',{class:'muted'},hoa.hoa.notes):null):el('p',{class:'muted'},'No HOA information posted for this property.')));
  out.push(el('h3',{},'Ledger'),table(['Date','Entry','Amount'],full.ledger.map(x=>el('tr',{},el('td',{},String(x.at).slice(0,10)),el('td',{},x.memo||x.kind),el('td',{},(['payment','credit'].includes(x.kind)?'−':'')+$$(x.amountCents))))));return out;},
 async profile(){const p=await api('GET','/rentals/profile');const m=msg();
  const f=el('form',{class:'row'},el('label',{},'Your name',el('input',{name:'name',value:p.name||'',required:true})),el('label',{},'Phone',el('input',{name:'phone',value:p.phone||'',placeholder:'+1 813 555 0100'})),
   el('label',{},'Preferred contact',el('select',{name:'pc'},['email','phone','text'].map(x=>el('option',{value:x,selected:p.preferredContact===x?'':null},x)))),
   el('label',{},'Emergency contact — name',el('input',{name:'ecn',value:p.emergencyContact?p.emergencyContact.name||'':''})),el('label',{},'Emergency contact — phone',el('input',{name:'ecp',value:p.emergencyContact?p.emergencyContact.phone||'':''})),el('label',{},'Emergency contact — relation',el('input',{name:'ecr',value:p.emergencyContact?p.emergencyContact.relation||'':''})),
   el('label',{style:'grid-column:1/-1'},'Vehicles — one per line: make, model, plate, color',el('textarea',{name:'veh'},(p.vehicles||[]).map(v=>[v.make,v.model,v.plate,v.color].filter(Boolean).join(', ')).join('\n'))),
   el('label',{style:'grid-column:1/-1'},'Pets — one per line: kind, name, breed, weight',el('textarea',{name:'pets'},(p.pets||[]).map(v=>[v.kind,v.name,v.breed,v.weight].filter(Boolean).join(', ')).join('\n'))),
   el('button',{class:'act',type:'submit'},'Save my profile'));
  f.addEventListener('submit',e=>{e.preventDefault();const d=fd(f);const lines=(s,ks)=>String(s||'').split('\n').map(x=>x.trim()).filter(Boolean).map(x=>{const parts=x.split(',').map(y=>y.trim());const o={};ks.forEach((k,i)=>o[k]=parts[i]||'');return o;});
   run(m,()=>api('PUT','/rentals/profile',{name:d.name,phone:d.phone||undefined,preferredContact:d.pc,emergencyContact:(d.ecn||d.ecp)?{name:d.ecn||'',phone:d.ecp||'',relation:d.ecr||''}:null,vehicles:lines(d.veh,['make','model','plate','color']),pets:lines(d.pets,['kind','name','breed','weight'])}),show);});
  return [el('h1',{},'My profile'),el('p',{class:'muted'},'Your personal profile on your one BuildToKey account — your manager sees it on your lease. Email: '+p.email),el('div',{class:'box'},f,m)];},
};
const show=async()=>{drawNav();main.textContent='';main.appendChild(el('p',{class:'muted'},'Loading…'));try{const parts=await V[VIEW]();main.textContent='';for(const p of parts)if(p)main.appendChild(p);}catch(e){main.textContent='';main.appendChild(el('p',{class:'msg e'},e.message));}};
const boot=async()=>{let me={};try{me=await api('GET','/me');$('#who').textContent=me.email||'';}catch(_){}
 try{PROPS=(await api('GET','/rentals/properties')).properties;}catch(_){PROPS=[];}
 let rme={};try{rme=await api('GET','/rentals/me');}catch(_){}
 const mgr=['builder_owner','builder_staff','manager_owner','manager_staff'].includes(me.role)||(rme.managerTenants||[]).length>0;const roles=PROPS.map(p=>p.myRole);
 ROLE=mgr||roles.includes('manager')?'manager':me.kind==='vendor'?'vendor':roles.includes('owner')?'owner':roles.includes('resident')?'resident':null;
 if(!ROLE){main.textContent='';main.appendChild(el('p',{},'No rentals on this account yet. Your manager sends you an invite.'));return;}
 if(!VIEW||!(MENUS[ROLE].some(x=>x[1]===VIEW)))VIEW=MENUS[ROLE][0][1];show();};
$('#out').addEventListener('click',async()=>{try{await api('POST','/auth/logout',{});}catch(_){}try{sessionStorage.removeItem('btk_token');localStorage.removeItem('btk_token');localStorage.removeItem('cph_key');sessionStorage.removeItem('cph_key');}catch(_){}location.href='/rentals/sign-in';});
$('#burger').addEventListener('click',()=>nav.classList.toggle('open'));boot();})();`;

export function renderRentals(page: RentalsPage): string {
  switch (page) {
    case 'overview': return shell(page, 'Property management with an AI agent', 'Property management for single-family and multifamily rentals: leasing, leases, rent, maintenance, deposits and owner statements, with an AI agent that drafts the next step.', overview());
    case 'sfr': return shell(page, 'Single-family rentals', 'Single-family rentals on BuildToKey.', SFR);
    case 'mf': return shell(page, 'Multifamily', 'Multifamily on BuildToKey.', MF);
    case 'agent': return shell(page, 'The AI agent', 'What the BuildToKey Rentals agent does — and never does.', AGENT);
    case 'faq': return shell(page, 'FAQ', 'Questions about BuildToKey Rentals.', FAQP);
    case 'start': return shell(page, 'Get started', 'Get started with BuildToKey Rentals.', START);
    case 'signin': return signin();
    case 'register': return registerPage();
    case 'desk': return desk();
  }
}

const hits = new Map<string, number[]>();
export function mount(app: App) {
  app.post('/public/rentals-interest', 'public', (c) => {
    if (!rentalsPublic()) throw new HttpError(403, 'Rentals pages open at public launch');
    const ip = String(c.headers['x-forwarded-for'] ?? 'local').split(',')[0], t = Date.now(), w = (hits.get(ip) ?? []).filter((x) => t - x < 60_000);
    if (w.length >= 5) throw new HttpError(429, 'Too many requests — try again in a minute'); w.push(t); hits.set(ip, w);
    requireFields(c.body, ['name', 'email', 'role']);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(c.body.email))) throw bad('Enter a valid email');
    if (!['manager', 'owner', 'builder'].includes(c.body.role)) throw bad('Pick manager, owner or builder');
    if (c.body.units !== undefined && !(Number.isInteger(c.body.units) && c.body.units >= 0 && c.body.units <= 1_000_000)) throw bad('Units is a whole number');
    run(c.db, 'INSERT INTO leads (id, json, created_at) VALUES (?,?,?)', newId('lead'), JSON.stringify({ source: 'rentals', role: c.body.role, name: String(c.body.name).slice(0, 120), email: String(c.body.email).slice(0, 200).toLowerCase(), company: String(c.body.company ?? '').slice(0, 200), units: c.body.units ?? null }), now());
    return { received: true, next: 'Thanks — the team will reach out to set you up.' };
  });
}
