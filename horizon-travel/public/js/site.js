(() => {
  'use strict';
  const LOGO = '<svg viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="20" r="18" fill="none" stroke="#0f6e7a" stroke-width="2"/><circle cx="20" cy="22" r="6" fill="#e8a33d"/><path d="M20 4v6M20 30v6M4 20h6M30 20h6" stroke="#0f6e7a" stroke-width="2" stroke-linecap="round"/><path d="M20 9l3 8-3 2-3-2z" fill="#12263a"/><path d="M8 26h24" stroke="#12263a" stroke-width="1.6"/></svg>';
  // Replace LOGO with Miguel's approved compass-and-sun logo: save it as /img/logo.svg and set USE_LOGO_FILE = true.
  const USE_LOGO_FILE = false;

  // ---------- language ----------
  const params = new URLSearchParams(location.search);
  let lang = params.get('lang');
  if (lang !== 'es' && lang !== 'en') {
    try { lang = localStorage.getItem('htg-lang'); } catch { lang = null; }
  }
  if (lang !== 'es') lang = 'en';
  const t = (k, vars) => {
    let s = (window.I18N[lang] && window.I18N[lang][k]) ?? window.I18N.en[k] ?? k;
    if (vars) for (const [a, b] of Object.entries(vars)) s = s.replace('{' + a + '}', b);
    return s;
  };
  window.htgT = t;

  // Friend link: /?ref=HZ... is remembered for this visit and sent with the inquiry / signup.
  const refParam = (params.get('ref') || '').toUpperCase();
  if (/^HZ[A-Z0-9]{7}$/.test(refParam)) { try { sessionStorage.setItem('htg-ref', refParam); } catch {} }
  window.htgRef = () => { try { return sessionStorage.getItem('htg-ref') || undefined; } catch { return /^HZ[A-Z0-9]{7}$/.test(refParam) ? refParam : undefined; } };
  window.htgLang = () => lang;

  function applyLang() {
    document.documentElement.lang = lang;
    document.querySelectorAll('[data-i18n]').forEach(el => {
      const v = t(el.dataset.i18n);
      if (el.dataset.i18nHtml !== undefined) el.innerHTML = v; else el.textContent = v;
    });
    document.querySelectorAll('[data-i18n-ph]').forEach(el => { el.placeholder = t(el.dataset.i18nPh); });
    const btn = document.querySelector('.lang');
    if (btn) { btn.textContent = lang === 'en' ? 'Español' : 'English'; btn.setAttribute('aria-label', lang === 'en' ? 'Ver en español' : 'View in English'); }
  }

  // ---------- shared header / footer ----------
  const here = location.pathname.replace(/\/$/, '') || '/';
  const header = document.getElementById('site-header');
  if (header) header.outerHTML = `
    <a class="skip" href="#main">Skip to content</a>
    <div class="banner"><div class="wrap"><span data-i18n="banner" data-i18n-html></span></div></div>
    <header class="site-header"><div class="wrap">
      <a class="brand" href="/">${USE_LOGO_FILE ? '<img src="/img/logo.svg" alt="" width="34" height="34">' : LOGO}<div><b>Horizon Travel Group</b><span>Wyoming · Est. 2026</span></div></a>
      <button class="menu-btn" aria-expanded="false" aria-controls="nav">Menu</button>
      <nav class="nav" id="nav">
        <a href="/#plan" data-i18n="nav.search"></a>
        <a href="/#services" data-i18n="nav.services"></a>
        <a href="/jets"${here === '/jets' ? ' aria-current="page"' : ''} data-i18n="nav.jets"></a>
        <a href="/deals"${here === '/deals' ? ' aria-current="page"' : ''} data-i18n="nav.deals"></a>
        <a href="/circle"${here === '/circle' ? ' aria-current="page"' : ''} data-i18n="nav.circle"></a>
        <a href="/account"${here === '/account' ? ' aria-current="page"' : ''} data-i18n="nav.account"></a>
        <button class="lang" type="button"></button>
      </nav>
    </div></header>`;
  const footer = document.getElementById('site-footer');
  if (footer) footer.outerHTML = `
    <footer><div class="wrap">
      <div><b style="color:#fff">Horizon Travel Group LLC</b><p data-i18n="footer.about"></p></div>
      <div><p data-i18n="footer.terms"></p><p class="small" id="foot-contact"></p></div>
      <div><p><a href="/">Horizon Travel Group</a> · <a href="/jets" data-i18n="nav.jets"></a> · <a href="/deals" data-i18n="nav.deals"></a></p><p class="small">© ${new Date().getFullYear()} Horizon Travel Group LLC · Wyoming</p></div>
    </div></footer>`;

  document.addEventListener('click', e => {
    const b = e.target.closest('.lang');
    if (b) {
      lang = lang === 'en' ? 'es' : 'en';
      try { localStorage.setItem('htg-lang', lang); } catch {}
      const u = new URL(location.href); u.searchParams.set('lang', lang); history.replaceState(null, '', u);
      applyLang(); document.dispatchEvent(new Event('htg:lang'));
    }
    const m = e.target.closest('.menu-btn');
    if (m) { const nav = document.getElementById('nav'); const open = nav.classList.toggle('open'); m.setAttribute('aria-expanded', String(open)); }
    if (e.target.closest('.nav a')) document.getElementById('nav')?.classList.remove('open');
  });

  // ---------- helpers ----------
  window.htgPost = async (url, body) => {
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || t('err.generic'));
    return data;
  };
  window.htgMsg = (el, kind, text) => { el.className = 'msg ' + kind; el.textContent = text; el.hidden = false; };
  window.htgEsc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  window.htgMoney = n => new Intl.NumberFormat(lang === 'es' ? 'es-US' : 'en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(n);

  // Founding Travelers forms (any page)
  document.querySelectorAll('form[data-founding]').forEach(f => f.addEventListener('submit', async e => {
    e.preventDefault();
    const out = f.querySelector('.msg'); const btn = f.querySelector('button[type=submit]');
    btn.disabled = true;
    try {
      const d = Object.fromEntries(new FormData(f)); d.language = lang; d.ref = window.htgRef();
      const r = await window.htgPost('/api/founding-travelers', d);
      window.htgMsg(out, 'ok', t(r.alreadyOnList ? 'founding.again' : 'founding.ok'));
      f.reset();
    } catch (err) { window.htgMsg(out, 'err', err.message); }
    btn.disabled = false;
  }));

  // Config: advisors, service standard, contact
  window.htgConfig = fetch('/api/config').then(r => r.json()).catch(() => null);
  window.htgConfig.then(cfg => {
    if (!cfg) return;
    document.querySelectorAll('[data-std-hours]').forEach(el => { el.textContent = cfg.serviceStandard.replyWithinBusinessHours; });
    const fc = document.getElementById('foot-contact');
    if (fc) fc.innerHTML = `<a href="mailto:${window.htgEsc(cfg.company.email)}">${window.htgEsc(cfg.company.email)}</a>`;
  });

  applyLang();
})();
