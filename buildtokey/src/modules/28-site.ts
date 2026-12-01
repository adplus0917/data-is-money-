// 28 — Front door (G11): branded public front page, sales page and checkout intent.
// Two modes (env CP_SITE_MODE):
//   private (default) — test site: no search indexing, no product mechanics described,
//                       sign-in only. Public marketing waits for the patent filings.
//   public            — full front page + pricing + "get started" form.
// Tier prices, included storage and any comparison figures are Miguel's to set in
// admin (platform_settings) — the code holds none. Checkout records an intent; payment
// processing connects on Miguel's go (no card data ever touches this server).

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

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const TIER_LABEL: Record<string, string> = { free: 'Free', builder: 'Builder', pro: 'Pro', full: 'Full' };

export function renderSite(db: any, mode: string, page: 'home' | 'pricing'): string {
  const cfg = siteConfig(db);
  const priv = mode !== 'public';
  const price = (t: string) => t === 'free' ? 'Free' : cfg.tiers?.[t]?.offered === false ? `<small>${esc(cfg.tiers[t].note ?? 'Coming soon')}</small>` : cfg.tiers?.[t]?.monthlyCents != null ? `$${Math.round(cfg.tiers[t].monthlyCents / 100).toLocaleString('en-US')}<small>/month</small>` : '<small>Price at launch</small>';
  const storage = (t: string) => cfg.tiers?.[t]?.includedGb != null ? `${cfg.tiers[t].includedGb} GB storage included` : 'Storage included — amount at launch';
  const body = priv
    ? `<section class="hero"><h1>${esc(cfg.brand)}</h1><p>Private test site. Access is by invitation.</p><p><a class="btn pri" href="/app">Sign in</a></p></section>`
    : page === 'pricing'
      ? `<section class="band"><h1>Pricing</h1><div class="tiers">${TIERS.map((t) => `<div class="tier"><h2>${TIER_LABEL[t]}</h2><p class="p">${price(t)}</p><p>${esc(storage(t))}</p><ul>${({ free: ['Land check for any address', 'Design your house on the real lot', 'Your home’s lifetime record'], builder: ['Land check + lot fit', 'Live price sheet with your prices', 'Signed approvals + records'], pro: ['Everything in Builder', 'Takeoff, purchasing + accounting', 'Permits, schedule + site photo proof'], full: ['Everything in Pro', 'Built-in agent + learning', 'Homeowner logins, warranty + lender access'] } as any)[t].map((x: string) => `<li>${x}</li>`).join('')}</ul></div>`).join('')}</div>
         <h2 id="start">Get started</h2><form id="f" class="form"><input name="name" placeholder="Your name" required><input name="email" type="email" placeholder="Email" required><input name="company" placeholder="Company"><select name="tier">${TIERS.map((t) => `<option value="${t}">${TIER_LABEL[t]}</option>`).join('')}</select><textarea name="message" placeholder="How many homes a year?"></textarea><button class="btn pri" type="submit">Request access</button><p id="m" role="status"></p></form></section>`
      : `<section class="hero"><h1>From land to keys,<br>one honest price.</h1><p>${esc(cfg.brand)} checks the land, designs the house on the real lot, prices every choice with the builder’s own numbers, and keeps the record of the home for life.</p><p><a class="btn pri" href="/pricing#start">Get started</a> <a class="btn" href="/app">Sign in</a></p></section>
         <section class="band doors"><div><h2>Homeowners</h2><p>Know what you can build before you buy, see every price before you pick it, and keep your home’s full history.</p></div><div><h2>Builders</h2><p>Land, design, pricing, permits, purchasing, accounting and schedule in one place, with your prices and your margin.</p></div><div><h2>Lenders</h2><p>Draws released against verified work, with the schedule and the reasons in plain view.</p></div></section>`;
  // SEO head (public mode only — private mode keeps the bare noindex head).
  // Copy rule: title/description reuse only words already on the page itself.
  const seo = priv ? '<meta name="robots" content="noindex, nofollow">' : (() => {
    const brand = esc(cfg.brand);
    const title = page === 'pricing' ? `Pricing — ${brand}` : `${brand} — From land to keys, one honest price`;
    const desc = page === 'pricing'
      ? 'BuildToKey packages: land check and lot fit, a live price sheet with the builder’s own prices, permits, schedule, site photo proof, and the home’s lifetime record.'
      : 'BuildToKey checks the land, designs the house on the real lot, prices every choice with the builder’s own numbers, and keeps the record of the home for life.';
    const url = page === 'pricing' ? 'https://buildtokey.com/pricing' : 'https://buildtokey.com/';
    return `<title>${title}</title><meta name="description" content="${esc(desc)}"><link rel="canonical" href="${url}">`
      + `<meta property="og:type" content="website"><meta property="og:site_name" content="${brand}"><meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}"><meta property="og:url" content="${url}">`
      + `<meta name="twitter:card" content="summary"><meta name="twitter:title" content="${esc(title)}"><meta name="twitter:description" content="${esc(desc)}">`;
  })();
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${seo}${priv ? `<title>${esc(cfg.brand)}</title>` : ''}
<style>:root{color-scheme:light dark;--bg:light-dark(#fff,#0e171d);--ink:light-dark(#14202b,#e6edf0);--mute:light-dark(#5a6772,#9aa9b3);--line:light-dark(#d5dde2,#2a3a44);--blue:light-dark(#1d5fd1,#74a6ff)}*{box-sizing:border-box;min-width:0}body{margin:0;background:var(--bg);color:var(--ink);font:17px/1.55 system-ui,sans-serif}
header{display:flex;justify-content:space-between;align-items:center;padding:16px max(5vw,16px);border-bottom:2px solid var(--ink)}header a{color:inherit;text-decoration:none;font-weight:700}nav a{margin-left:18px;font-weight:600}
.hero{padding:clamp(48px,9vw,120px) max(5vw,16px);max-width:1100px}.hero h1{font-size:clamp(38px,6vw,64px);line-height:1.04;margin:0 0 16px;letter-spacing:-.02em}.hero p{max-width:640px;color:var(--mute)}
.band{padding:clamp(28px,5vw,64px) max(5vw,16px);border-top:1px solid var(--line)}.doors{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:28px}
.btn{display:inline-flex;align-items:center;min-height:44px;padding:0 18px;border-radius:8px;border:1.5px solid var(--line);color:var(--ink);text-decoration:none;font-weight:600;background:var(--bg);font-size:16px;cursor:pointer}.btn.pri{background:var(--blue);border-color:var(--blue);color:#fff}
.tiers{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:16px;margin:16px 0 32px}.tier{border:2px solid var(--line);border-radius:10px;padding:18px}.tier .p{font-size:32px;font-weight:700;margin:4px 0}.tier small{font-size:15px;color:var(--mute);font-weight:500}
.form{display:grid;gap:10px;max-width:520px}.form input,.form select,.form textarea{font:16px system-ui;min-height:44px;padding:8px 10px;border:1.5px solid var(--line);border-radius:8px;background:var(--bg);color:var(--ink)}
footer{padding:24px max(5vw,16px);color:var(--mute);font-size:14px;border-top:1px solid var(--line)}</style></head>
<body><header><a href="/">${esc(cfg.brand)}</a><nav>${priv ? '' : '<a href="/pricing">Pricing</a>'}<a href="/app">Sign in</a></nav></header>${body}
<footer>© ${new Date().getFullYear()} ${esc(cfg.brand)}</footer>
${!priv && page === 'pricing' ? `<script>{const f=document.getElementById('f');f.addEventListener('submit',async(e)=>{e.preventDefault();const d=Object.fromEntries(new FormData(f));const r=await fetch('/api/v1/public/checkout-intent',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(d)});const j=await r.json();document.getElementById('m').textContent=r.ok?'Thanks — we will contact you to set up your account.':(j.error||'Something went wrong');});}</script>` : ''}</body></html>`;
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
