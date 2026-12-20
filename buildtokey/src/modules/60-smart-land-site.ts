// 60 — BuildToKey Smart Land: the land section's own pages, with their own navigation.
//
// Miguel, Dec 3 2026: "the smart land coding for that page only and use the layout like one of these
// pages" (Northspyre's land-development page; Titleman's guide). The layout pattern is borrowed:
// a centered headline with three checks, the product on the left and one question card on the right,
// then plain sections. Nothing of either company's brand, words or look is copied.
//
// Rules this page keeps (they are the Smart Land engine's own rules, modules 01, 28, smartland):
//   - Nothing is guessed. A layer with no source says "No source". A number is shown only from a
//     cited rule a second person signed off.
//   - A lot under the district minimum is never called unbuildable from the table alone.
//   - The check on this page is the existing public parcel check (POST /public/parcel-check);
//     results are drawn with textContent only, never as HTML.
//   - The coverage page lists what is actually loaded (rule packs and land sources) from the
//     database and the pack files -- never a promise of places not loaded.
//   - Private until the patent filings: while CP_SITE_MODE is not 'public', /smart-land shows the
//     same locked home page as every other path, unless CP_LAND_PREVIEW=1 for the team (noindex).
//   - The public first page is not touched.

import { run } from '../core/db.ts';
import { App, HttpError, bad, newId, now, requireFields } from '../core/http.ts';
import { listSources, LAYERS } from './land-providers/registry.ts';
import { loadRulePacks } from './smartland/engine.ts';

export type LandPage = 'overview' | 'answers' | 'coverage' | 'how' | 'faq' | 'start';
export const LAND_PATHS: Record<string, LandPage> = {
  '/smart-land': 'overview', '/smart-land/what-it-answers': 'answers', '/smart-land/coverage': 'coverage',
  '/smart-land/how-it-works': 'how', '/smart-land/faq': 'faq', '/smart-land/start': 'start',
};

/** /smart-land shows its own pages on the public site, or for the team's private preview. */
export const landVisible = () => process.env.CP_SITE_MODE === 'public' || String(process.env.CP_LAND_PREVIEW ?? '').trim() === '1';

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

const NAV: Array<[LandPage, string, string]> = [
  ['answers', 'What it answers', '/smart-land/what-it-answers'],
  ['coverage', 'Coverage', '/smart-land/coverage'],
  ['how', 'How it works', '/smart-land/how-it-works'],
  ['faq', 'FAQ', '/smart-land/faq'],
];

const LAYER_NAME: Record<string, string> = {
  parcel: 'Parcel and lot size', jurisdiction: 'Who zones it', zoning: 'Zoning district', future_land_use: 'Future land use',
  flood: 'Flood zone', water_service: 'Public water', sewer_service: 'Sewer', code_enforcement: 'Code enforcement',
};

// What a check answers, and where each answer comes from (mirrors the engine; no promise beyond it).
const ANSWERS: Array<[string, string, string]> = [
  ['Where the lot is', 'State, county and city for any U.S. address.', 'U.S. Census Geocoder'],
  ['Who writes the zoning', 'The city; in states where towns zone, the town or township; else the county.', 'City limits and recorded exceptions'],
  ['The parcel', 'Parcel number, boundary and lot size.', 'The county record where it is loaded; elsewhere a nationwide parcel feed, marked “data only”'],
  ['Zoning district', 'The district code for the lot.', 'The city or county zoning layer'],
  ['Setbacks, height, coverage', 'Front, side and rear setbacks, height and lot coverage, each with its code section.', 'Only a cited rule pack a second person signed off — otherwise “No source”'],
  ['Flood zone', 'FEMA zone and, where published, the base flood elevation.', 'FEMA (national)'],
  ['Wetlands', 'Mapped wetlands near the lot, as a screening layer.', 'U.S. Fish & Wildlife Service National Wetlands Inventory'],
  ['Public water', 'Whether the lot sits in a public water system’s service area.', 'EPA service areas; local layers where loaded'],
  ['Sewer, future land use, code cases', 'Answered place by place.', 'Local layers only, where loaded'],
];

const GRADES: Array<[string, string]> = [
  ['Verified', 'A person checked it and signed off.'],
  ['Source', 'From a tested official source.'],
  ['Data only', 'From a source not yet tested — shown, but not relied on.'],
  ['No source', 'Nothing answered. We say so instead of guessing.'],
];

const CSS = `
:root{--ink:#0f1b2d;--mute:#5b6675;--line:#ccd5dd;--soft:#f5f7f9;--acc:#0e7c86;--acc2:#0b6970;--navy:#15202e;--navy2:#1e2b3b;--ok:#2f8f5b;--warn:#a2620b;--no:#8a94a3}
*{box-sizing:border-box}html{scroll-behavior:smooth}
body{margin:0;padding-bottom:110px;font:16px/1.6 system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;color:var(--ink);background:#fff}
a{color:var(--acc);text-decoration:none}a:hover{text-decoration:underline}
.wrap{max-width:1180px;margin:0 auto;padding:0 24px}
.bar{position:sticky;top:0;z-index:10;background:rgba(255,255,255,.96);backdrop-filter:saturate(1.4) blur(8px);border-bottom:1px solid var(--line)}
.bar .wrap{display:flex;align-items:center;gap:28px;height:72px}
.mark{display:flex;align-items:center;gap:8px;font-weight:700;font-size:19px;color:var(--ink);letter-spacing:-.01em;white-space:nowrap}
.mark-logo{width:42px;height:42px;border-radius:50%;object-fit:cover;flex:none}
.mark span{font-weight:500;color:var(--acc);font-size:15px;padding-left:8px;border-left:1px solid var(--line)}
.mark:hover{text-decoration:none}
.links{display:flex;gap:4px;flex:1;justify-content:center}
.links a{color:var(--ink);font-size:15.5px;padding:8px 14px;border-radius:8px}
.links a:hover{background:var(--soft);text-decoration:none}
.links a[aria-current=page]{color:var(--acc);font-weight:600}
.acts{display:flex;gap:10px;align-items:center}
.btn{display:inline-block;white-space:nowrap;border-radius:8px;padding:11px 20px;font-weight:600;font-size:15px;border:1.5px solid transparent;cursor:pointer;font-family:inherit}
.btn:hover{text-decoration:none}
.pri{background:var(--acc);color:#fff}.pri:hover{background:var(--acc2)}
.ghost{color:var(--acc);border-color:var(--acc);background:#fff}.ghost:hover{background:#eef7f7}
.menu{display:none}
.menu summary{list-style:none;cursor:pointer;padding:8px 12px;border:1px solid var(--line);border-radius:10px;font-weight:600}
.menu summary::-webkit-details-marker{display:none}
.menu nav{position:absolute;right:16px;top:66px;background:#fff;border:1px solid var(--line);border-radius:14px;box-shadow:0 12px 32px rgba(15,27,45,.12);padding:8px;display:flex;flex-direction:column;min-width:220px}
.menu nav a{padding:10px 14px;color:var(--ink);border-radius:8px}.menu nav a:hover{background:var(--soft);text-decoration:none}
@media (max-width:960px){.links,.acts .ghost{display:none}.menu{display:block}.bar .wrap{gap:12px}.acts{margin-left:auto}}
@media (max-width:480px){.mark span{display:none}.acts .btn{padding:9px 14px}}
.notice{background:#fff8ec;border-bottom:1px solid #f1dfbf;color:#6b4a12;font-size:14px}.notice .wrap{padding:10px 24px}
.hero{padding:64px 0 40px;text-align:center}
.hero-brand{display:inline-flex;align-items:center;gap:16px;color:var(--ink);margin:0 auto 30px;text-align:left}
.hero-brand:hover{text-decoration:none}
.hero-brand img{width:68px;height:68px;border-radius:50%;object-fit:cover;flex:none}
.hero-brand .hb-wm{display:block;font-size:27px;font-weight:800;letter-spacing:-.02em;line-height:1.15}
.hero-brand .hb-key{color:var(--warn)}
.hero-brand .hb-tag{display:block;font-size:27px;font-weight:700;letter-spacing:-.01em;color:var(--acc);line-height:1.15}
@media (max-width:480px){.hero-brand{gap:12px}.hero-brand img{width:54px;height:54px}.hero-brand .hb-wm,.hero-brand .hb-tag{font-size:21px}}
.hero h1{font-size:clamp(32px,4.6vw,50px);line-height:1.12;letter-spacing:-.02em;margin:0 auto 22px;max-width:820px}
.checks{display:flex;flex-wrap:wrap;justify-content:center;gap:10px 32px;margin:0 0 48px;padding:0;list-style:none;font-size:17px}
.checks li{display:flex;align-items:center;gap:8px}
.checks li::before{content:"✓";display:grid;place-items:center;width:20px;height:20px;border-radius:50%;background:var(--acc);color:#fff;font-size:12px;font-weight:700}
.stage{display:grid;grid-template-columns:1.15fr .85fr;gap:48px;align-items:center;text-align:left}
@media (max-width:960px){.stage{grid-template-columns:1fr}}
.shot{position:relative;padding:24px 28px 40px 0}
.screen{background:var(--navy);border-radius:14px;box-shadow:0 24px 60px rgba(15,27,45,.28);color:#dfe6ee;padding:14px 16px 18px;font-size:12.5px}
.screen .top{display:flex;gap:6px;align-items:center;margin-bottom:12px;color:#9fb0c3;font-size:11.5px}
.screen .top i{width:8px;height:8px;border-radius:50%;background:#3a4a5d;display:inline-block}
.screen h4{margin:0 0 10px;font-size:13.5px;color:#fff;font-weight:600}
.row{display:grid;grid-template-columns:1.1fr 1.4fr auto;gap:10px;align-items:center;padding:8px 10px;border-radius:8px;background:var(--navy2);margin-bottom:6px}
.row b{color:#fff;font-weight:600}.row small{color:#9fb0c3}
.g{font-size:10.5px;font-weight:700;letter-spacing:.03em;border-radius:99px;padding:2px 8px;white-space:nowrap}
.g.v{background:#1f4d3a;color:#8fe0b3}.g.s{background:#163f47;color:#7fd3dc}.g.d{background:#4a3c1a;color:#f0cf7d}.g.n{background:#3a4352;color:#c3ccd8}
.chip{position:absolute;background:#fff;color:var(--ink);border-radius:12px;box-shadow:0 14px 34px rgba(15,27,45,.22);padding:12px 16px;font-size:13px;line-height:1.35}
.chip b{display:block;font-size:20px;letter-spacing:-.01em}
.chip.a{left:-14px;bottom:-34px}.chip.b{right:-6px;top:-34px}
@media (max-width:960px){.ask{order:-1}.shot{padding:44px 0 60px}.chip.a{left:0}.chip.b{right:0}}
.sample{font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:#9fb0c3;font-weight:500}
.ask{background:#fff;border:1px solid var(--line);border-radius:14px;box-shadow:0 10px 30px rgba(15,27,45,.08);padding:30px 28px}
.ask h2{font-size:20px;margin:0 0 6px;text-align:center}
.ask p.s{color:var(--mute);font-size:14.5px;margin:0 0 18px;text-align:center}
.ask input{width:100%;font:inherit;padding:13px 14px;border:1px solid #cfd6de;border-radius:8px;margin-bottom:12px;background:#fff;color:#0f1b2d}
.ask .btn{width:100%;padding:13px}
.ask .fine{font-size:12.5px;color:var(--mute);margin:12px 0 0;text-align:center}
#pc{position:relative}
.sugg{position:absolute;top:52px;left:0;right:0;z-index:50;background:#fff;border:1px solid var(--line);border-radius:10px;box-shadow:0 16px 36px rgba(15,27,45,.18);overflow:hidden;text-align:left}
.sugg button{display:block;width:100%;text-align:left;font:600 14.5px system-ui;padding:10px 13px;background:#fff;border:none;border-top:1px solid var(--line);color:#0f1b2d;cursor:pointer}
.sugg button:first-child{border-top:none}
.sugg button:hover,.sugg button:focus{background:#eef4f4;outline:none}
#out{margin-top:18px}
.res{border-top:1px solid var(--line);padding-top:14px}
.res h3{margin:0 0 2px;font-size:16px}.res .meta{color:var(--mute);font-size:13px;margin:0 0 10px}
.fact{padding:8px 0;border-bottom:1px solid var(--line);font-size:14px}
.fact .l{font-weight:600}.fact .v{display:block}.fact .src{display:block;color:var(--mute);font-size:12.5px}
.fact .none{display:block;color:var(--no);font-weight:600}
.vd{background:var(--soft);border-radius:10px;padding:10px 14px;margin-top:12px;font-size:14px}
.vd p{margin:4px 0}
.cand{display:block;width:100%;text-align:left;background:#fff;border:1px solid var(--line);border-radius:8px;padding:8px 12px;margin:6px 0;cursor:pointer;font:inherit}
.tier{display:inline-block;font-size:12px;font-weight:700;border-radius:99px;padding:2px 10px;background:#e6f3f3;color:var(--acc)}
section{padding:56px 0}
.band{background:var(--soft);border-top:1px solid var(--line);border-bottom:1px solid var(--line)}
h2.h{font-size:30px;letter-spacing:-.01em;margin:0 0 8px}
.sub{color:var(--mute);margin:0 0 30px;max-width:700px;font-size:17px}
h1.page{font-size:clamp(30px,4vw,42px);letter-spacing:-.02em;margin:56px 0 10px;line-height:1.15}
.lede{font-size:18px;color:var(--mute);max-width:720px;margin:0 0 32px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:18px}
.card{border:1px solid var(--line);border-radius:14px;padding:22px 24px;background:#fff}
.card h3{margin:0 0 6px;font-size:17.5px}.card p{margin:0;color:var(--mute);font-size:15px}
.card .from{margin-top:10px;font-size:13px;color:var(--acc)}
.steps{counter-reset:s;display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:18px}
.steps .card{position:relative;padding-top:58px}
.steps .card::before{counter-increment:s;content:counter(s);position:absolute;top:20px;left:24px;width:28px;height:28px;border-radius:50%;background:var(--acc);color:#fff;font-weight:700;font-size:14px;display:grid;place-items:center}
.gr{display:flex;gap:12px;align-items:flex-start;padding:12px 0;border-bottom:1px solid var(--line)}
.gr .g{margin-top:3px}
table{width:100%;border-collapse:collapse;font-size:15px}
th,td{text-align:left;padding:10px 12px;border-bottom:1px solid var(--line);vertical-align:top}
th{font-size:12.5px;text-transform:uppercase;letter-spacing:.04em;color:var(--mute);font-weight:600}
.ok{color:var(--ok);font-weight:600}.wait{color:var(--warn);font-weight:600}
details.q{border-bottom:1px solid var(--line);padding:18px 0}
details.q summary{cursor:pointer;font-weight:600;font-size:17px;list-style:none;display:flex;justify-content:space-between;gap:16px}
details.q summary::after{content:"+";color:var(--acc);font-size:22px;line-height:1}
details.q[open] summary::after{content:"–"}
details.q p{color:var(--mute);margin:10px 0 0;max-width:760px}
form.f{display:grid;gap:12px;max-width:560px}
form.f label{font-size:14px;font-weight:600;display:grid;gap:6px}
form.f input,form.f select,form.f textarea{font:inherit;padding:11px 12px;border:1px solid var(--line);border-radius:10px;background:#fff}
form.f textarea{min-height:100px}
.two{display:grid;grid-template-columns:1fr 1fr;gap:12px}
footer{border-top:1px solid var(--line);margin-top:40px;padding:36px 0 48px;font-size:14px;color:var(--mute)}
footer .cols{display:flex;flex-wrap:wrap;gap:24px 48px;justify-content:space-between;margin-bottom:18px}
footer nav{display:flex;flex-wrap:wrap;gap:8px 20px}footer nav a{color:var(--ink)}
.legal{max-width:880px}
`;

function shell(page: LandPage, title: string, desc: string, body: string, scripts = '') {
  const priv = process.env.CP_SITE_MODE !== 'public';
  const navLinks = NAV.map(([k, l, h]) => `<a href="${h}"${k === page ? ' aria-current="page"' : ''}>${l}</a>`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · BuildToKey Smart Land</title><meta name="description" content="${esc(desc)}">${priv ? '<meta name="robots" content="noindex,nofollow">' : ''}
<style>${CSS}</style></head><body>
<header class="bar"><div class="wrap">
<a class="mark" href="/" aria-label="BuildToKey — back to the homepage"><img class="mark-logo" src="/assets/buildtokey-logo.jpg" alt="BuildToKey — one circle: Land, Lending, Design, Build and Warranty around the Brain">BuildToKey<span>Smart Land</span></a>
<nav class="links" aria-label="Smart Land">${navLinks}</nav>
<div class="acts"><a class="btn ghost" href="/app">Sign in</a><a class="btn pri" href="/smart-land#check">Check a parcel</a>
<details class="menu"><summary aria-label="Menu">Menu</summary><nav aria-label="Smart Land menu">${navLinks}<a href="/smart-land/start">Request your county</a><a href="/app">Sign in</a></nav></details></div>
</div></header>
${priv ? '<div class="notice" role="note"><div class="wrap">Private preview for the BuildToKey team — not public and not indexed.</div></div>' : ''}
<main>${body}</main>
<footer><div class="wrap">
<div class="cols"><nav aria-label="Smart Land pages"><a href="/smart-land">Smart Land home</a>${NAV.map(([, l, h]) => `<a href="${h}">${l}</a>`).join('')}<a href="/smart-land/start">Request your county</a></nav><nav aria-label="BuildToKey"><a href="/">BuildToKey</a><a href="/app">Sign in</a></nav></div>
<p class="legal">Smart Land reports what public sources and cited code sections say about a lot, and says “No source” where nothing answers. It is not a survey, a title search, a zoning verification letter or legal advice. Confirm with the zoning office before you buy or build.</p>
</div></footer>${scripts}
<!-- Shared per-page AI agent shell (Miguel, Dec 3 2026): the same Brain over the one record.
     This renderer never had even the site chat widget; the shell carries page context with
     every message and routes signed-in warranty talk to module 21 (/agent/command). -->
<style>.btk-agent{position:fixed;right:18px;bottom:18px;z-index:60;display:flex;flex-direction:column;align-items:flex-end;gap:10px;font-family:system-ui}.btk-agent-btn{background:#E9D193;color:#2A2110;border:none;border-radius:999px;padding:12px 18px;font:600 15px system-ui;cursor:pointer;box-shadow:0 8px 22px rgba(20,26,32,.35);display:flex;align-items:center;gap:8px}.btk-agent-btn img{width:22px;height:22px;border-radius:50%;object-fit:cover}.btk-agent-panel{width:min(350px,calc(100vw - 36px));background:#fff;border:1px solid #D8E0E5;border-radius:16px;box-shadow:0 18px 44px rgba(14,47,54,.22);overflow:hidden}.btk-agent-head{background:linear-gradient(120deg,#42566A,#5E7183);color:#F4F2EC;padding:12px 16px;display:flex;gap:10px;align-items:center}.btk-agent-head img{width:40px;height:40px;border-radius:50%;object-fit:cover}.btk-agent-head strong{display:block;font-size:15px}.btk-agent-head span{font-size:12.5px;opacity:.92}.btk-agent-log{max-height:300px;overflow:auto;padding:12px;display:flex;flex-direction:column;gap:8px;font-size:14.5px}.btk-agent-log .bm{padding:8px 12px;border-radius:12px;background:#F5F7F8}.btk-agent-log .bm.me{background:#E9D19333;align-self:flex-end}.btk-agent-form{display:flex;gap:8px;padding:10px;border-top:1px solid #D8E0E5}.btk-agent-form input{flex:1;font:15px system-ui;min-height:40px;padding:6px 10px;border:1.5px solid #D8E0E5;border-radius:9px}.btk-agent-form button{background:#5E7183;color:#fff;border:none;border-radius:9px;padding:8px 14px;font:600 14px system-ui;cursor:pointer}</style>
<div class="btk-agent" data-agent-shell="1"><div class="btk-agent-panel" id="btkAgentPanel" hidden><div class="btk-agent-head"><img src="/assets/buildtokey-logo.jpg" alt="The BuildToKey Brain"><div><strong id="btkAgentTitle">Talk to your AI agent</strong><span>The Brain — every hub reads the same record</span></div></div><div class="btk-agent-log" id="btkAgentLog"></div><form class="btk-agent-form" id="btkAgentForm"><input id="btkAgentInput" maxlength="500" placeholder="Talk to your agent…" autocomplete="off"><button type="submit">Send</button></form></div><button class="btk-agent-btn" id="btkAgentBtn" type="button"><img src="/assets/buildtokey-logo.jpg" alt="">Talk to your AI agent</button></div>
<script>{var HUB='Smart Land',GREET="Hi — I’m the Smart Land agent, powered by the BuildToKey Brain. Ask me what a lot check covers, or run the parcel check on this page and ask me what any part of the answer means — zoning, flood, setbacks, with its sources. What I learn here rides the same record into Design, Lending and Build.";var btn=document.getElementById('btkAgentBtn'),panel=document.getElementById('btkAgentPanel'),log=document.getElementById('btkAgentLog'),form=document.getElementById('btkAgentForm'),input=document.getElementById('btkAgentInput');document.getElementById('btkAgentTitle').textContent='Your '+HUB+' AI Agent';var add=function(cls,text){var d=document.createElement('div');d.className='bm '+cls;d.textContent=text;log.appendChild(d);log.scrollTop=log.scrollHeight;};add('bot',GREET);btn.addEventListener('click',function(){panel.hidden=!panel.hidden;if(!panel.hidden)input.focus();});form.addEventListener('submit',function(e){e.preventDefault();var q=input.value.trim();if(!q)return;add('me',q);input.value='';fetch('/api/v1/public/brain-chat',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({question:q,page:'land',path:location.pathname})}).then(function(r){return r.json().then(function(j){add('bot',r.ok?j.answer:(j.error||'Something went wrong — try the Contact page.'));});}).catch(function(){add('bot','I could not answer just now — please try the Contact page.');});});}</script>
</body></html>`;
}

function overview() {
  const g = (k: string) => ({ Verified: 'v', Source: 's', 'Data only': 'd', 'No source': 'n' } as any)[k];
  return `<div class="hero"><div class="wrap">
<a class="hero-brand" href="/" aria-label="BuildToKey — back to the homepage"><img src="/assets/buildtokey-logo.jpg" alt="BuildToKey — one circle: Land, Lending, Design, Build and Warranty around the Brain"><span><span class="hb-wm">BuildTo<span class="hb-key">Key</span></span><span class="hb-tag">One transparency platform.</span></span></a>
<h1>Know what a lot allows before you buy it</h1>
<ul class="checks"><li>Any U.S. address</li><li>Every answer shows its source</li><li>No source? We say so</li></ul>
<div class="stage">
<div class="shot" aria-hidden="true">
<div class="screen"><div class="top"><i></i><i></i><i></i><span style="margin-left:8px">Smart Land · land report</span></div>
<h4>What this lot allows <span class="sample">· Sample layout</span></h4>
${[['Who zones it', 'City, town or county', 'Source'], ['Zoning district', 'From the zoning layer', 'Source'], ['Setbacks · height · coverage', 'Each number with its code section', 'Verified'], ['Flood zone', 'FEMA flood map', 'Source'], ['Wetlands', 'National Wetlands Inventory', 'Source'], ['Parcel lines outside loaded counties', 'Nationwide parcel feed', 'Data only'], ['Sewer', 'Not loaded for this place', 'No source']]
    .map(([a, b, c]) => `<div class="row"><b>${a}</b><small>${b}</small><span class="g ${g(c)}">${c}</span></div>`).join('')}
</div>
<div class="chip b">Coverage tier<b>A · B · C · D</b>how much is cited here</div>
<div class="chip a">Small lot?<b>Never auto-“unbuildable”</b>existing-lot rules decide</div>
</div>
<div class="ask" id="check"><h2>Check a parcel</h2><p class="s">Type an address or a parcel (folio) number.</p>
<form id="pc"><label for="q" style="position:absolute;left:-9999px">Address or parcel number</label><input id="q" name="q" placeholder="123 Main St, Tampa, FL" autocomplete="street-address" required><button class="btn pri" type="submit">Check this lot</button></form>
<p class="fine">Free. No account needed. Nothing is guessed.</p><div id="out" aria-live="polite"></div></div>
</div></div></div>
<section class="band"><div class="wrap"><h2 class="h">What one check answers</h2><p class="sub">Each answer names where it came from and how far to trust it.</p>
<div class="grid">${ANSWERS.slice(0, 6).map(([h, p, f]) => `<div class="card"><h3>${h}</h3><p>${p}</p><div class="from">${f}</div></div>`).join('')}</div>
<p style="margin-top:22px"><a href="/smart-land/what-it-answers">Everything a check answers →</a></p></div></section>
<section><div class="wrap"><h2 class="h">Four trust grades</h2><p class="sub">Every line in a report carries one.</p>
<div style="max-width:760px">${GRADES.map(([k, d]) => `<div class="gr"><span class="g ${g(k)}" style="${k === 'Verified' ? 'background:#e3f4ea;color:#2f8f5b' : k === 'Source' ? 'background:#e6f3f3;color:#0e7c86' : k === 'Data only' ? 'background:#fbf1dc;color:#8a6514' : 'background:#eef0f3;color:#5b6675'}">${k}</span><div>${d}</div></div>`).join('')}</div></div></section>
<section class="band"><div class="wrap"><h2 class="h">From the lot to the house</h2><p class="sub">The check is the first step of BuildToKey. Signed in, the same lot carries into design, pricing, permits and the build.</p>
<div class="steps">
<div class="card"><h3>Check the lot</h3><p>Zoning, flood, wetlands, water and the cited setbacks.</p></div>
<div class="card"><h3>Fit a house on it</h3><p>Plans are tested against the lot’s buildable area.</p></div>
<div class="card"><h3>Price every choice</h3><p>With the builder’s own prices, line by line.</p></div>
<div class="card"><h3>Keep the record</h3><p>The land facts stay on the home’s record for life.</p></div>
</div></div></section>`;
}

const checkScript = () => `<script>{const f=document.getElementById('pc'),o=document.getElementById('out');
const el=(t,c,x)=>{const e=document.createElement(t);if(c)e.className=c;if(x!=null)e.textContent=x;return e;};
const show=(j)=>{o.textContent='';const r=el('div','res');
 if(!j.found){r.appendChild(el('p',null,j.message||'Nothing found.'));(j.candidates||[]).forEach(c=>{const b=el('button','cand',c.folio+' — '+(c.address||'no address on record'));b.type='button';b.onclick=()=>{f.q.value=c.folio;go();};r.appendChild(b);});
  if(j.covered===false){const a=el('a',null,'Ask us to load this county →');a.href='/smart-land/start';r.appendChild(a);}o.appendChild(r);return;}
 r.appendChild(el('h3',null,(j.parcel&&j.parcel.address)||'Parcel '+((j.parcel&&j.parcel.folio)||'')));
 const m=el('p','meta','Parcel '+((j.parcel&&j.parcel.folio)||'—')+' · ');const t=el('span','tier','Coverage tier '+(j.coverageTier||'D'));m.appendChild(t);r.appendChild(m);
 (j.facts||[]).forEach(x=>{const d=el('div','fact');d.appendChild(el('span','l',x.label));if(x.value)d.appendChild(el('span','v',x.value));else{d.appendChild(el('span','none','No source'));if(x.note)d.appendChild(el('span','src',x.note));}if(x.source)d.appendChild(el('span','src','Source: '+x.source));r.appendChild(d);});
 if((j.verdict||[]).length){const v=el('div','vd');j.verdict.forEach(s=>v.appendChild(el('p',null,s)));r.appendChild(v);}
 o.appendChild(r);};
const go=async()=>{const q=f.q.value.trim();if(!q)return;o.textContent='Checking public records…';
 try{const r=await fetch('/api/v1/public/parcel-check',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({query:q})});const j=await r.json();
  if(r.status===403){o.textContent='The live check opens at public launch.';return;}
  if(!r.ok){o.textContent=j.error||'The check could not finish — try again.';return;}show(j);}
 catch(_){o.textContent='The check could not reach the records just now — try again.';}};
f.addEventListener('submit',e=>{e.preventDefault();go();});
// Address type-ahead (CARD 2026-12-20-1632): as the visitor types, the
// county's own matching addresses drop down; picking one fills the box
// and runs the check on it.
const sb=el('div','sugg');sb.hidden=true;sb.setAttribute('role','listbox');f.appendChild(sb);
let sT=null,sSeq=0;const hideS=()=>{sb.hidden=true;sb.textContent='';};
const showS=(items)=>{sb.textContent='';if(!items||!items.length){hideS();return;}
 items.forEach(s=>{const b=el('button',null,s.label);b.type='button';b.setAttribute('role','option');
  b.addEventListener('mousedown',ev=>{ev.preventDefault();f.q.value=s.value;hideS();go();});sb.appendChild(b);});sb.hidden=false;};
f.q.addEventListener('input',()=>{const q=f.q.value.trim();if(sT)clearTimeout(sT);
 if(q.length<3){sSeq++;hideS();return;}
 sT=setTimeout(async()=>{const my=++sSeq;try{const r=await fetch('/api/v1/public/address-suggest',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({query:q})});const j=await r.json();if(my===sSeq)showS(j.suggestions);}catch(_){if(my===sSeq)hideS();}},260);});
f.q.addEventListener('blur',()=>{setTimeout(hideS,180);});
document.addEventListener('keydown',e=>{if(e.key==='Escape')hideS();});}</script>`;

function answers() {
  return `<div class="wrap"><h1 class="page">What a check answers</h1>
<p class="lede">Every row says where the answer comes from. Where no source answers, the report says “No source” — it never fills the gap with a guess.</p>
<div style="overflow-x:auto"><table><thead><tr><th>Question</th><th>What you get</th><th>Where it comes from</th></tr></thead><tbody>
${ANSWERS.map(([h, p, f]) => `<tr><td><b>${h}</b></td><td>${p}</td><td>${f}</td></tr>`).join('')}</tbody></table></div>
<section style="padding-bottom:0"><h2 class="h" style="font-size:24px">Rules the numbers follow</h2>
<div class="grid" style="margin-top:18px">
<div class="card"><h3>Cited, or not shown</h3><p>A setback, height or coverage number appears only from a rule pack that quotes the code section, links it, and was signed off by a second person.</p></div>
<div class="card"><h3>Small lots are not ruled out</h3><p>A lot under the district minimum may be a legal lot of record. It is flagged for the zoning office, never called unbuildable from the table.</p></div>
<div class="card"><h3>Both answers when unsure</h3><p>When a rule depends on something we cannot tell — a corner lot, say — both numbers are shown for review instead of one picked quietly.</p></div>
<div class="card"><h3>Screening is labeled</h3><p>Wetlands and similar layers are screening. The authority that decides is named.</p></div>
</div></section></div>`;
}

function coveragePage(db: any) {
  let packs: Array<{ name: string; districts: number; rules: number }> = [];
  try {
    packs = [...loadRulePacks().values()].map((p) => ({ name: p.name, districts: Object.keys(p.districts ?? {}).length,
      rules: Object.values(p.districts ?? {}).reduce((n: number, d: any) => n + (d.standards ?? []).filter((r: any) => r.status === 'VERIFIED').length, 0) }))
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch { packs = []; }
  const sources = listSources(db).filter((s) => (LAYERS as readonly string[]).includes(s.layer));
  const words = (x: string) => x.split('-').map((w) => ['of', 'and'].includes(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
  const place = (s: any) => {
    if (s.state === 'US') return 'Nationwide';
    const county = s.county ? `${words(s.county)} County` : null;
    if (!s.municipality) return [county ?? 'Statewide', s.state].join(', ');
    const m = String(s.municipality);
    const where = m.endsWith('-unincorporated') ? `${county ?? words(m.replace(/-unincorporated$/, ''))} (unincorporated)` : `${words(m)}${county ? `, ${county}` : ''}`;
    return `${where}, ${s.state}`;
  };
  return `<div class="wrap"><h1 class="page">Coverage</h1>
<p class="lede">What is loaded today, read live from the platform. Places not listed still get the nationwide layers, and “No source” for the rest — never a guess.</p>
<h2 class="h" style="font-size:24px">Cited zoning rules</h2><p class="sub">Rule packs with setbacks, height and coverage, each number signed off with its code section.</p>
${packs.length ? `<div style="overflow-x:auto"><table><thead><tr><th>Jurisdiction</th><th>Districts</th><th>Signed-off rules</th></tr></thead><tbody>${packs.map((p) => `<tr><td><b>${esc(p.name)}</b></td><td>${p.districts}</td><td>${p.rules}</td></tr>`).join('')}</tbody></table></div>`
    : '<p class="sub">No rule packs are loaded yet.</p>'}
<section style="padding-bottom:0"><h2 class="h" style="font-size:24px">Land data sources</h2><p class="sub">Each source is tested against a known parcel before it is relied on.</p>
${sources.length ? `<div style="overflow-x:auto"><table><thead><tr><th>Layer</th><th>Place</th><th>Source</th><th>Status</th></tr></thead><tbody>${sources.map((s) => `<tr><td>${esc(LAYER_NAME[s.layer] ?? s.layer)}</td><td>${esc(place(s))}</td><td>${esc(s.label)}</td><td>${s.verifiedAt ? '<span class="ok">Tested</span>' : '<span class="wait">Not yet tested</span>'}</td></tr>`).join('')}</tbody></table></div>`
    : '<p class="sub">No land sources are loaded yet.</p>'}
</section>
<section><div class="card" style="max-width:760px"><h3>Your county is not listed?</h3><p>Every check that hits a missing source is counted, and the busiest places are loaded first. Tell us where you build.</p><a class="btn pri" style="margin-top:14px" href="/smart-land/start">Request your county</a></div></section></div>`;
}

function how() {
  return `<div class="wrap"><h1 class="page">How it works</h1>
<p class="lede">Smart Land asks the official sources for the place the lot is in, most local first, and labels every answer.</p>
<div class="steps">
<div class="card"><h3>Place the address</h3><p>The Census Geocoder names the state, county and city for the address.</p></div>
<div class="card"><h3>Find who zones it</h3><p>City limits first; in town-zoning states, the town; else the county. Recorded exceptions win.</p></div>
<div class="card"><h3>Ask each source</h3><p>Parcel, zoning, flood, wetlands, water — the most local tested source answers first, then the nationwide one.</p></div>
<div class="card"><h3>Apply the cited rules</h3><p>If a signed-off rule pack covers the district, its numbers are shown with their sections. If not, “No source”.</p></div>
</div>
<section><h2 class="h" style="font-size:24px">How a place gets added</h2>
<div class="grid" style="margin-top:18px">
<div class="card"><h3>1 · A source is added</h3><p>A county or city map service, for one layer.</p></div>
<div class="card"><h3>2 · It is tested</h3><p>A live test against a known parcel. Only then is it marked tested.</p></div>
<div class="card"><h3>3 · Rules are cited</h3><p>The code text is quoted and linked; every number is checked against the quote.</p></div>
<div class="card"><h3>4 · A second person signs</h3><p>A different, credentialed person signs off. An agent can propose; it never signs.</p></div>
</div></section></div>`;
}

const FAQ: Array<[string, string]> = [
  ['Does it work for any address?', 'It places any U.S. address and answers the nationwide layers — flood, wetlands, public water. Parcel lines, zoning and cited setbacks depend on what is loaded for that place; the report says which.'],
  ['Why does it say “No source”?', 'Because nothing answered for that question in that place. We would rather say so than show a number we cannot back.'],
  ['Can I rely on it to buy land?', 'Use it to screen and to know what to ask. It is not a survey, a title search or a zoning verification letter. Confirm with the zoning office.'],
  ['My lot is smaller than the district minimum. Is it unbuildable?', 'Not necessarily. Many older lots are legal lots of record. The report flags it for the zoning office instead of ruling it out.'],
  ['Where do the setback numbers come from?', 'From rule packs that quote the code section, link it, and were signed off by a second person. The section is shown next to each number.'],
  ['How do you add my county?', 'Every check that hits a missing source is counted. Request your county and it joins that queue.'],
];
function faq() {
  return `<div class="wrap"><h1 class="page">Questions</h1><p class="lede">Short answers about Smart Land.</p>
<div style="max-width:860px">${FAQ.map(([q, a], i) => `<details class="q"${i === 0 ? ' open' : ''}><summary>${q}</summary><p>${a}</p></details>`).join('')}</div></div>`;
}

function start() {
  return `<div class="wrap"><h1 class="page">Request your county</h1>
<p class="lede">Tell us where you build. Requests are counted with the checks that found no source, and the busiest places are loaded first.</p>
<form class="f" id="lf">
<label>I am a<select name="role" required><option value="builder">Builder</option><option value="developer">Land developer</option><option value="homeowner">Homeowner or buyer</option><option value="lender">Lender</option></select></label>
<label>Name<input name="name" required autocomplete="name"></label>
<label>Email<input name="email" type="email" required autocomplete="email"></label>
<div class="two"><label>State<input name="state" maxlength="2" placeholder="FL" required></label><label>County<input name="county" placeholder="Pasco" required></label></div>
<label>City (optional)<input name="city"></label>
<label>Anything else (optional)<textarea name="message"></textarea></label>
<button class="btn pri" type="submit">Send</button><p id="lfm" role="status"></p></form></div>`;
}
const startScript = () => `<script>{const f=document.getElementById('lf');f.addEventListener('submit',async(e)=>{e.preventDefault();const m=document.getElementById('lfm');m.textContent='Sending…';
try{const r=await fetch('/api/v1/public/land-interest',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(Object.fromEntries(new FormData(f)))});const j=await r.json();m.textContent=r.ok?j.next:(j.error||'Something went wrong');if(r.ok)f.reset();}catch(_){m.textContent='Could not send just now — please try again.';}});}</script>`;

export function renderLand(db: any, page: LandPage): string {
  switch (page) {
    case 'overview': return shell(page, 'Know what a lot allows', 'Smart Land: zoning, flood, wetlands, water and cited setbacks for any U.S. address — with the source on every answer.', overview(), checkScript());
    case 'answers': return shell(page, 'What it answers', 'What a Smart Land check answers and where each answer comes from.', answers());
    case 'coverage': return shell(page, 'Coverage', 'The rule packs and land sources loaded on Smart Land today.', coveragePage(db));
    case 'how': return shell(page, 'How it works', 'How Smart Land answers a lot, and how a place gets added.', how());
    case 'faq': return shell(page, 'FAQ', 'Questions about Smart Land.', faq());
    case 'start': return shell(page, 'Request your county', 'Ask for your county on Smart Land.', start(), startScript());
  }
}

const hits = new Map<string, number[]>();
function limit(ip: string) {
  const t = Date.now(), w = (hits.get(ip) ?? []).filter((x) => t - x < 60_000);
  if (w.length >= 5) throw new HttpError(429, 'Too many requests — try again in a minute');
  w.push(t); hits.set(ip, w);
}

export function mount(app: App) {
  // "Request your county": a lead for the team and a vote in the demand queue. No account, nothing sold.
  app.post('/public/land-interest', 'public', (c) => {
    if (!landVisible()) throw new HttpError(403, 'Smart Land pages open at public launch');
    limit(String(c.headers['x-forwarded-for'] ?? 'local').split(',')[0]);
    requireFields(c.body, ['name', 'email', 'role', 'state', 'county']);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(c.body.email))) throw bad('Enter a valid email');
    if (!['builder', 'developer', 'homeowner', 'lender'].includes(c.body.role)) throw bad('Pick builder, developer, homeowner or lender');
    const state = String(c.body.state).toUpperCase().replace(/[^A-Z]/g, '');
    if (state.length !== 2) throw bad('State is the two-letter code, e.g. FL');
    const county = String(c.body.county).trim().replace(/\s+county$/i, '').slice(0, 60);
    if (!county) throw bad('Enter the county');
    const id = newId('lead');
    run(c.db, 'INSERT INTO leads (id, json, created_at) VALUES (?,?,?)', id, JSON.stringify({
      source: 'smart_land', role: c.body.role, name: String(c.body.name).slice(0, 120), email: String(c.body.email).slice(0, 200).toLowerCase(),
      state, county, city: c.body.city ? String(c.body.city).slice(0, 60) : null, message: String(c.body.message ?? '').slice(0, 2000) }), now());
    return { received: true, next: `Thanks — ${county} County, ${state} is on the list. The team will reach out when it is loaded.` };
  });
}
