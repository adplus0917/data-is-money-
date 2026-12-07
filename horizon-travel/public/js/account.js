(() => {
  'use strict';
  const t = window.htgT, esc = window.htgEsc, money = n => window.htgMoney(n);
  const KEY = 'htgCircleToken';
  const token = () => localStorage.getItem(KEY);
  const headers = () => ({ 'content-type': 'application/json', authorization: 'Bearer ' + token() });
  const $ = id => document.getElementById(id);
  let summary = null;

  async function call(url, opts = {}) {
    const r = await fetch(url, { ...opts, headers: { ...headers(), ...(opts.headers ?? {}) } });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || ('HTTP ' + r.status));
    return data;
  }
  function msg(form, text, ok) {
    const m = form.querySelector('.msg');
    m.hidden = false; m.textContent = text; m.style.color = ok ? 'var(--teal, #0f6e7a)' : '';
  }

  function renderSummary() {
    if (!summary) return;
    const c = summary.customer;
    const progress = summary.next
      ? `<p>${money(summary.next.gapUsd)} ${esc(t('acct.next'))} <b>${esc(summary.next.name)}</b> · ${money(summary.rollingSpendUsd)} ${esc(t('acct.booked'))}</p>`
      : `<p>${esc(t('acct.max'))}</p>`;
    $('summary-card').innerHTML = `
      <p class="eyebrow">${esc(t('acct.welcome'))}, ${esc(c.name.split(' ')[0])}</p>
      <h2 style="margin-top:0">${summary.pointsBalance.toLocaleString()} ${esc(t('acct.points'))} · $${summary.creditUsd.toFixed(2)} ${esc(t('acct.credit'))}</h2>
      <p><b>${esc(t('acct.tier'))}:</b> ${esc(summary.tier.name)} (${summary.tier.pointsPerDollar} ${esc(t('circle.perdollar'))})</p>
      ${progress}
      ${summary.pointsExpiringSoon > 0 ? `<p class="note">${summary.pointsExpiringSoon.toLocaleString()} ${esc(t('acct.expiring'))}</p>` : ''}
      <p><b>${esc(t('acct.ref'))}:</b> <code>${esc(c.referralCode)}</code><br><span class="muted">${esc(t('acct.ref.share'))}</span></p>`;
    $('pf-name').value = c.name ?? ''; $('pf-phone').value = c.phone ?? '';
    $('pf-airport').value = c.homeAirport ?? ''; $('pf-bday').value = c.birthday ?? '';
  }

  async function loadAll() {
    if (!token()) { $('auth-box').hidden = false; $('auth-note').hidden = false; $('account-box').hidden = true; return; }
    try {
      summary = await call('/api/circle/me');
      $('auth-box').hidden = true; $('auth-note').hidden = true; $('account-box').hidden = false;
      renderSummary();
      const [trips, ledger, searches, alerts] = await Promise.all([
        call('/api/circle/trips'), call('/api/circle/ledger'), call('/api/circle/searches'), call('/api/circle/alerts'),
      ]);
      $('trips').innerHTML = trips.length ? `<ul>${trips.map(b => `<li><b>${esc(b.supplier)}</b> - ${money(b.customerTotalUsd)} · ${esc((b.createdAt ?? '').slice(0, 10))}</li>`).join('')}</ul>` : `<p class="muted">${esc(t('acct.notrips'))}</p>`;
      $('ledger').innerHTML = ledger.length ? `<ul>${ledger.map(l => `<li>${l.points > 0 ? '+' : ''}${l.points.toLocaleString()} - ${esc(l.note ?? l.kind)} <span class="muted">(${esc((l.createdAt ?? '').slice(0, 10))}${l.expiresAt ? ', exp ' + esc(l.expiresAt.slice(0, 10)) : ''})</span></li>`).join('')}</ul>` : `<p class="muted">-</p>`;
      $('searches').innerHTML = searches.length ? `<ul>${searches.map(s => `<li><b>${esc(s.params.origin ?? '')} → ${esc(s.params.destination)}</b> ${esc(s.params.departDate)}${s.params.returnDate ? ' - ' + esc(s.params.returnDate) : ''}${s.lastBestUsd != null ? ` · ${esc(t('acct.lastbest'))}: ${money(s.lastBestUsd)}` : ''} <button class="btn secondary" data-del="${s.id}" type="button">${esc(t('acct.delete'))}</button></li>`).join('')}</ul>` : `<p class="muted">${esc(t('acct.nosearches'))}</p>`;
      $('searches').querySelectorAll('[data-del]').forEach(b => b.addEventListener('click', async () => { await call('/api/circle/searches/' + b.dataset.del, { method: 'DELETE' }); loadAll(); }));
      $('alerts').innerHTML = alerts.length ? `<ul>${alerts.map(a => `<li>${esc(a.message)} <span class="muted">(${esc((a.createdAt ?? '').slice(0, 10))})</span></li>`).join('')}</ul>` : `<p class="muted">${esc(t('acct.noalerts'))}</p>`;
    } catch (e) {
      localStorage.removeItem(KEY);
      $('auth-box').hidden = false; $('auth-note').hidden = false; $('account-box').hidden = true;
    }
  }

  async function submitAuth(form, url) {
    const body = Object.fromEntries(new FormData(form).entries());
    try {
      const data = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, language: window.htgLang() }) }).then(async r => { const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || 'HTTP ' + r.status); return d; });
      localStorage.setItem(KEY, data.token);
      form.reset();
      loadAll();
    } catch (e) { msg(form, e.message, false); }
  }
  $('login-form').addEventListener('submit', e => { e.preventDefault(); submitAuth(e.target, '/api/circle/login'); });
  $('register-form').addEventListener('submit', e => { e.preventDefault(); submitAuth(e.target, '/api/circle/register'); });
  $('signout').addEventListener('click', async () => { try { await call('/api/circle/logout', { method: 'POST' }); } catch {} localStorage.removeItem(KEY); loadAll(); });
  $('profile-form').addEventListener('submit', async e => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target).entries());
    try { summary = await call('/api/circle/me', { method: 'PATCH', body: JSON.stringify(body) }); renderSummary(); msg(e.target, t('acct.saved'), true); }
    catch (err) { msg(e.target, err.message, false); }
  });
  document.addEventListener('htg:lang', () => { if (summary) { renderSummary(); loadAll(); } });

  // Arriving from the home page with ?ref=CODE pre-fills the referral field.
  const ref = new URLSearchParams(location.search).get('ref');
  if (ref) $('rg-ref').value = ref;
  loadAll();
})();
