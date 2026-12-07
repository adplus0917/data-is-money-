(() => {
  'use strict';
  const t = window.htgT, esc = window.htgEsc, $ = s => document.getElementById(s);
  const money = n => window.htgMoney(n);
  const fmtDate = d => d ? new Date(d.length === 10 ? d + 'T00:00:00Z' : d).toLocaleDateString(window.htgLang() === 'es' ? 'es-US' : 'en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : '';
  let data = null;

  if (new URLSearchParams(location.search).get('expired')) $('expired').hidden = false;

  async function load() {
    const r = await fetch('/api/account');
    if (r.status === 401) { $('signin').hidden = false; $('dash').hidden = true; return; }
    data = await r.json();
    $('signin').hidden = true; $('dash').hidden = false;
    render();
  }

  function render() {
    if (!data) return;
    const { customer: c, status: s, balance: b } = data;
    const es = window.htgLang() === 'es';
    $('hello').textContent = `${t('acct.hi')}, ${c.name.split(' ')[0]}.`;
    const next = s.next
      ? `<div class="bar"><span style="width:${s.next.progressPct}%"></span></div><div class="small muted">${money(s.next.remainingUsd)} ${esc(t('acct.next').replace('{tier}', s.next.tier.name))}</div>`
      : `<div class="small muted">${esc(t('acct.top'))}</div>`;
    const perks = (es && s.tier.perksEs) || s.tier.perks;
    $('cards').innerHTML = `
      <div class="card"><div class="eyebrow">${esc(t('acct.status'))}</div><div class="stat">${esc(s.tier.name)}</div>
        ${s.heldFromLastYear ? `<div class="small muted">${esc(t('acct.held'))}</div>` : ''}${next}
        <ul class="small" style="padding-left:18px;margin:10px 0 0">${perks.map(p => `<li>${esc(p)}</li>`).join('')}</ul></div>
      <div class="card"><div class="eyebrow">${esc(t('acct.credit'))}</div><div class="stat">${money(b.creditUsd)}</div>
        ${b.expiringSoon.filter(x => x.pool === 'credit').map(x => `<div class="small muted">${money(x.amountUsd)} ${esc(t('acct.expires'))} ${fmtDate(x.expiresAt)}</div>`).join('')}</div>
      ${b.escapeUsd > 0 ? `<div class="card"><div class="eyebrow">${esc(t('acct.escape'))}</div><div class="stat">${money(b.escapeUsd)}</div></div>` : ''}`;
    $('trips').innerHTML = data.trips.length ? '<ul class="list">' + data.trips.map(x => `<li><span>${esc(x.product || '-')}<br><span class="small muted">${fmtDate(x.travelStartDate)}${x.travelEndDate ? ' - ' + fmtDate(x.travelEndDate) : ''} · ${esc(t('st.' + x.status))}</span></span><b>${money(x.totalUsd)}</b></li>`).join('') + '</ul>' : `<p class="muted">${esc(t('acct.none'))}</p>`;
    $('requests').innerHTML = data.requests.length ? '<ul class="list">' + data.requests.map(x => `<li><span>${esc(x.reference)} · ${esc(x.service)}<br><span class="small muted">${esc(x.destination || '')} ${fmtDate(x.departDate)}</span></span><span class="small">${esc(x.status)}</span></li>`).join('') + '</ul>' : `<p class="muted">${esc(t('acct.none'))}</p>`;
    $('activity').innerHTML = data.activity.length ? '<ul class="list">' + data.activity.map(x => `<li><span>${esc(x.note)}<br><span class="small muted">${fmtDate(x.at)}${x.expiresAt ? ' · ' + esc(t('acct.expires')) + ' ' + fmtDate(x.expiresAt) : ''}</span></span><span class="${x.amountUsd > 0 ? 'plus' : 'minus'}">${x.amountUsd > 0 ? '+' : '−'}${money(Math.abs(x.amountUsd))}</span></li>`).join('') + '</ul>' : `<p class="muted">${esc(t('acct.none'))}</p>`;
    $('ref-link').value = data.referralLink;
    $('ref-help').textContent = t('circle.ref.d').replace('${amt}', money(data.program.referralCreditUsd));
    const f = $('profile');
    f.name.value = c.name; f.phone.value = c.phone || ''; f.birthday.value = c.birthday || ''; f.marketingOptIn.checked = !!c.marketingOptIn;
  }
  document.addEventListener('htg:lang', render);

  $('login-form').addEventListener('submit', async e => {
    e.preventDefault();
    const out = e.target.querySelector('.msg'), btn = e.target.querySelector('button');
    btn.disabled = true;
    try {
      const r = await window.htgPost('/api/login', { email: e.target.email.value });
      window.htgMsg(out, 'ok', t('acct.sent'));
      if (r.devLink) { out.innerHTML += `<br><a href="${esc(r.devLink)}">Development only: sign in now</a>`; }
    } catch (err) { window.htgMsg(out, 'err', err.message); }
    btn.disabled = false;
  });

  $('profile').addEventListener('submit', async e => {
    e.preventDefault();
    const out = e.target.querySelector('.msg'), f = e.target;
    try {
      const r = await fetch('/api/account', { method: 'PATCH', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: f.name.value, phone: f.phone.value, birthday: f.birthday.value, marketingOptIn: f.marketingOptIn.checked, language: window.htgLang() }) });
      const d = await r.json(); if (!r.ok) throw new Error(d.error);
      window.htgMsg(out, 'ok', t('acct.saved')); await load();
    } catch (err) { window.htgMsg(out, 'err', err.message); }
  });

  $('copy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText($('ref-link').value); } catch { $('ref-link').select(); document.execCommand && document.execCommand('copy'); }
    $('copy').textContent = t('acct.copied'); setTimeout(() => { $('copy').textContent = t('acct.copy'); }, 1500);
  });

  $('logout').addEventListener('click', async () => { await fetch('/api/account/logout', { method: 'POST' }); location.href = '/'; });

  load();
})();
