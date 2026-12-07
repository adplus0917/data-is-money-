(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = n => n == null ? '' : '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 });
  const msg = (el, kind, text) => { el.className = 'msg ' + kind; el.textContent = text; el.hidden = false; };

  let token = '';
  try { token = sessionStorage.getItem('htg-desk') || ''; } catch {}
  let filter = '', current = null, me = null;

  async function api(path, opts = {}) {
    const r = await fetch('/api/desk' + path, { ...opts, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token, ...(opts.headers || {}) } });
    if (r.status === 401) { signOut(); throw new Error('Signed out - token not accepted'); }
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || 'Request failed');
    return data;
  }
  const formData = f => Object.fromEntries([...new FormData(f)].filter(([, v]) => v !== ''));

  function signOut() {
    token = ''; try { sessionStorage.removeItem('htg-desk'); } catch {}
    $('#desk').hidden = true; $('#login').hidden = false; $('#logout').hidden = true; $('#who').textContent = '';
  }
  $('#logout').addEventListener('click', signOut);

  $('#login-form').addEventListener('submit', async e => {
    e.preventDefault();
    token = $('#token').value.trim();
    try { await start(); try { sessionStorage.setItem('htg-desk', token); } catch {} }
    catch (err) { msg($('#login-form .msg'), 'err', err.message); }
  });

  async function start() {
    me = await api('/me');
    $('#who').textContent = 'Signed in: ' + me.advisor;
    $('#login').hidden = true; $('#desk').hidden = false; $('#logout').hidden = false;
    const d = new Date(); d.setDate(d.getDate() + 60);
    document.querySelectorAll('input[name=departDate]').forEach(i => { if (!i.value) i.value = d.toISOString().slice(0, 10); });
    await Promise.all([loadList(), loadSuppliers()]);
  }

  // ---------- tabs ----------
  function show(tab) {
    document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.t === tab));
    document.querySelectorAll('[data-p]').forEach(p => { p.hidden = p.dataset.p !== tab; });
    if (tab === 'alerts') loadAlerts();
    if (tab === 'customers') loadCustomers();
  }
  $('#tabs').addEventListener('click', e => { const b = e.target.closest('button'); if (b) show(b.dataset.t); });
  $('#filters').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    filter = b.dataset.f;
    document.querySelectorAll('#filters button').forEach(x => x.classList.toggle('on', x === b));
    loadList();
  });

  // ---------- inquiries ----------
  async function loadList() {
    const list = await api('/inquiries' + (filter ? '?status=' + filter : ''));
    $('#inq-list').innerHTML = list.length ? list.map(i => `
      <div class="inq${current && current.id === i.id ? ' active' : ''}" data-id="${i.id}" tabindex="0">
        <span class="status ${i.status}">${i.status}</span> <span class="small muted">${esc(i.reference)}</span>
        <b>${esc(i.name)}</b>
        <span class="small muted">${esc(i.service)} · ${esc(i.destination || '-')} · ${esc(i.departDate || 'no date')}${i.advisorId ? ' · ' + esc(i.advisorId) : ''}</span>
      </div>`).join('') : '<p class="muted" style="padding:16px">No inquiries yet.</p>';
  }
  $('#inq-list').addEventListener('click', e => { const el = e.target.closest('.inq'); if (el) openInquiry(Number(el.dataset.id)); });
  $('#inq-list').addEventListener('keydown', e => { const el = e.target.closest('.inq'); if (el && e.key === 'Enter') openInquiry(Number(el.dataset.id)); });

  async function openInquiry(id) {
    const { inquiry: i, events } = await api('/inquiries/' + id);
    current = i;
    show('inquiry');
    $('#inq-detail').innerHTML = `
      <p class="small muted">${esc(i.reference)} · received ${new Date(i.createdAt).toLocaleString()}</p>
      <h2>${esc(i.name)}</h2>
      <p><a href="mailto:${esc(i.email)}">${esc(i.email)}</a>${i.phone ? ' · ' + esc(i.phone) : ''} · language: ${esc(i.language)}</p>
      <table><tbody>
        <tr><th>Service</th><td>${esc(i.service)}</td><th>Destination</th><td>${esc(i.destination || '-')}</td></tr>
        <tr><th>From</th><td>${esc(i.origin || '-')}</td><th>Dates</th><td>${esc(i.departDate || '-')} → ${esc(i.returnDate || '-')}</td></tr>
        <tr><th>Travelers</th><td>${i.adults} adults, ${i.children} children</td><th>Flexibility</th><td>${esc(i.flexibility)}</td></tr>
        <tr><th>Notes</th><td colspan="3">${esc(i.notes || '-')}</td></tr>
      </tbody></table>
      <div class="row" style="margin-top:16px;align-items:end">
        <div class="field"><label>Status</label><select id="st">${['new', 'quoted', 'booked', 'closed'].map(s => `<option${s === i.status ? ' selected' : ''}>${s}</option>`).join('')}</select></div>
        <div class="field"><label>Advisor</label><select id="adv"><option value="">-</option>${me.advisors.map(a => `<option value="${esc(a.id)}"${a.id === i.advisorId ? ' selected' : ''}>${esc(a.name)}</option>`).join('')}</select></div>
        <div class="field"><button class="btn secondary" id="save-inq">Save</button></div>
        <div class="field"><button class="btn" id="search-inq">Search all channels for this trip</button></div>
      </div>
      <h3 style="margin-top:10px">History</h3>
      <ul class="small">${events.map(ev => `<li>${new Date(ev.at).toLocaleString()} - ${esc(ev.actor)}: ${esc(ev.note)}</li>`).join('')}</ul>`;
    $('#save-inq').addEventListener('click', async () => {
      const body = { status: $('#st').value }; if ($('#adv').value) body.advisorId = $('#adv').value;
      await api('/inquiries/' + i.id, { method: 'PATCH', body: JSON.stringify(body) });
      await loadList(); openInquiry(i.id);
    });
    $('#search-inq').addEventListener('click', () => {
      const f = $('#desk-search');
      f.kind.value = ['package', 'stay', 'flight', 'cruise'].includes(i.service) ? i.service : 'package';
      if (i.origin) f.origin.value = i.origin;
      const code = (i.destination || '').match(/\b([A-Z]{3})\b/); if (code) f.destination.value = code[1];
      if (i.departDate) f.departDate.value = i.departDate;
      if (i.departDate && i.returnDate) f.nights.value = Math.max(1, Math.round((Date.parse(i.returnDate) - Date.parse(i.departDate)) / 86400000));
      f.adults.value = i.adults; f.children.value = i.children; f.flexibility.value = i.flexibility; f.inquiryId.value = i.id;
      $('#portal-form').inquiryId.value = i.id;
      show('search');
    });
    loadList();
  }

  // ---------- search (with margin) ----------
  const row = o => `<tr>
    <td>${esc(o.product)}<div class="small muted">${esc(o.roomOrFare || '')}${o.isSample ? ' · <span class="note">sample</span>' : ''}${o.enteredBy ? ' · portal (' + esc(o.enteredBy) + ')' : ''}</div>${o.rankNote ? `<div class="note">${esc(o.rankNote)}</div>` : ''}${o.needsAdvisorReview ? '<div class="note">Premium cabin - review before quoting</div>' : ''}</td>
    <td>${esc(o.supplierName)}<div class="small muted">${esc(o.channel)}</div></td>
    <td>${esc(o.departDate)}</td>
    <td class="num"><b>${money(o.customerTotalUsd)}</b></td>
    <td class="num">${money(o.commissionUsd)}</td><td class="num">${money(o.markupUsd)}</td><td class="num">${money(o.feesUsd)}</td>
    <td class="num"><b>${money(o.horizonMarginUsd)}</b></td></tr>`;
  const table = list => `<div class="table-scroll"><table><thead><tr><th>Option</th><th>Channel</th><th>Leaves</th><th class="num">Customer total</th><th class="num">Commission</th><th class="num">Markup</th><th class="num">Fees</th><th class="num">Horizon margin</th></tr></thead><tbody>${list.map(row).join('')}</tbody></table></div>`;

  $('#desk-search').addEventListener('submit', async e => {
    e.preventDefault();
    const out = $('#desk-results'), m = $('[data-p=search] .msg');
    m.hidden = true; out.innerHTML = '<p class="muted">Searching every channel…</p>';
    try {
      const r = await api('/search', { method: 'POST', body: JSON.stringify(formData(e.target)) });
      let h = '';
      if (r.anySample) h += '<p class="sample-note">Sample pricing - suppliers are not registered yet. Do not quote these numbers to a customer.</p>';
      if (r.bestFlexible) h += `<div class="saving" style="margin-bottom:14px"><b>Flexible saving ${money(r.flexibleSavingUsd)}</b> - ${esc(r.bestFlexible.product)} ${money(r.flexibleAnchorUsd)} on asked dates → ${money(r.bestFlexible.customerTotalUsd)}. ${esc(r.flexibleChange)}</div>`;
      h += `<div class="panel"><h3>Exact dates (anchor)</h3>${table(r.exact)}</div>`;
      if (r.allFlexible.length) h += `<div class="panel"><h3>Flexible options (${r.searchedDates.length} dates checked) - cheapest 15</h3>${table(r.allFlexible.slice(0, 15))}</div>`;
      out.innerHTML = h;
    } catch (err) { out.innerHTML = ''; msg(m, 'err', err.message); }
  });

  // ---------- portal price ----------
  async function loadSuppliers() {
    const { suppliers } = await api('/suppliers');
    $('#portal-supplier').innerHTML = suppliers.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('');
    $('#suppliers-out').innerHTML = `<table><thead><tr><th>Supplier</th><th>Channel</th><th>Sells</th><th class="num">Land %</th><th class="num">Air %</th><th>Wave</th><th>Mode</th><th>Notes</th></tr></thead><tbody>${
      suppliers.map(s => `<tr><td>${esc(s.name)}</td><td>${esc(s.channel)}</td><td>${esc(s.kinds.join(', '))}</td><td class="num">${(s.landCommissionRate * 100).toFixed(0)}%</td><td class="num">${(s.airCommissionRate * 100).toFixed(0)}%</td><td>${s.wave}</td><td><span class="status ${s.mode === 'sample' ? 'new' : s.mode === 'off' ? 'closed' : 'booked'}">${esc(s.mode)}</span></td><td class="small">${esc(s.notes)}</td></tr>`).join('')
    }</tbody></table>`;
  }
  $('#portal-form').addEventListener('submit', async e => {
    e.preventDefault();
    const m = $('#portal-form .msg');
    try {
      const d = formData(e.target); d.premiumCabin = !!e.target.premiumCabin.checked;
      const o = await api('/portal-price', { method: 'POST', body: JSON.stringify(d) });
      msg(m, 'ok', `Saved. Customer total ${money(o.customerTotalUsd)} · Horizon margin ${money(o.horizonMarginUsd)}${o.needsAdvisorReview ? ' · needs review before quoting' : ''}`);
    } catch (err) { msg(m, 'err', err.message); }
  });

  // ---------- history ----------
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  $('#history-form').addEventListener('submit', async e => {
    e.preventDefault();
    const q = new URLSearchParams(formData(e.target));
    const { heatmap, leadTime } = await api('/history?' + q);
    let h = `<div class="panel"><h3>Lead-time curve</h3><p class="small muted">${leadTime.observations} real prices recorded${leadTime.enoughData ? '' : ' - not enough yet to advise customers'}</p>
      <table><thead><tr><th>Priced</th><th class="num">Median per night</th><th class="num">Prices</th></tr></thead><tbody>${leadTime.curve.map(c => `<tr><td>${esc(c.bucket)}</td><td class="num">${money(c.medianPerNightUsd)}</td><td class="num">${c.count}</td></tr>`).join('')}</tbody></table>
      ${leadTime.advice ? `<p style="margin-top:10px"><b>${esc(leadTime.advice)}</b> ${leadTime.publicAllowed ? '' : '<span class="note">(desk only - public claims are switched off in settings)</span>'}</p>` : ''}</div>`;
    const weeks = [...new Set(heatmap.cells.map(c => c.week))].sort((a, b) => a - b);
    if (weeks.length) {
      const vals = heatmap.cells.map(c => c.medianPerNightUsd); const lo = Math.min(...vals), hi = Math.max(...vals);
      const cell = (w, d) => { const c = heatmap.cells.find(x => x.week === w && x.weekday === d); if (!c) return '<td></td>';
        const p = hi === lo ? 0 : (c.medianPerNightUsd - lo) / (hi - lo);
        return `<td class="num" style="background:rgba(15,110,122,${(0.08 + (1 - p) * 0.35).toFixed(2)})" title="${c.count} prices">${money(c.medianPerNightUsd)}</td>`; };
      h += `<div class="panel table-scroll"><h3>Best-day heatmap (median per night; darker = cheaper)</h3><table><thead><tr><th>Week</th>${DAYS.map(d => `<th class="num">${d}</th>`).join('')}</tr></thead><tbody>${weeks.map(w => `<tr><td>${w}</td>${DAYS.map((_, d) => cell(w, d)).join('')}</tr>`).join('')}</tbody></table></div>`;
    } else h += '<div class="panel muted">No real prices for this route yet.</div>';
    $('#history-out').innerHTML = h;
  });

  // ---------- Horizon Circle CRM ----------
  async function loadCustomers() {
    const list = await api('/customers');
    $('#customers-out').innerHTML = list.length ? `<table><thead><tr><th>Customer</th><th>Tier</th><th class="num">Points</th><th class="num">Booked 12 mo</th><th>Next tier</th><th>Last trip</th><th>Flags</th></tr></thead><tbody>${
      list.map(c => `<tr data-cust="${c.id}" style="cursor:pointer">
        <td><b>${esc(c.name)}</b><div class="small muted">${esc(c.email)}${c.homeAirport ? ' · ' + esc(c.homeAirport) : ''}</div></td>
        <td>${esc(c.tierName)}</td>
        <td class="num">${c.pointsBalance.toLocaleString()}</td>
        <td class="num">${money(c.rollingSpendUsd)}</td>
        <td>${c.nextTierName ? `${money(c.nextTierGapUsd)} to ${esc(c.nextTierName)}` : '-'}</td>
        <td>${c.lastTripAt ? esc(c.lastTripAt.slice(0, 10)) : '-'}</td>
        <td>${c.dormant12mo ? '<span class="note">no trip in 12 months</span> ' : ''}${c.pointsExpiringSoon > 0 ? `<span class="note">${c.pointsExpiringSoon.toLocaleString()} pts expiring &lt;60d</span>` : ''}</td>
      </tr>`).join('')}</tbody></table>` : '<p class="muted">No Circle customers yet. Accounts open on the public site under My account.</p>';
    document.querySelectorAll('[data-cust]').forEach(tr => tr.addEventListener('click', () => openCustomer(Number(tr.dataset.cust))));
  }

  async function openCustomer(id) {
    const { summary: s, ledger, trips, savedSearches } = await api('/customers/' + id);
    const c = s.customer;
    const el = $('#customer-detail');
    el.hidden = false;
    el.innerHTML = `
      <h3>${esc(c.name)} <span class="small muted">${esc(c.email)}${c.phone ? ' · ' + esc(c.phone) : ''} · home ${esc(c.homeAirport || '-')} · ref ${esc(c.referralCode)}</span></h3>
      <p><b>${esc(s.tier.name)}</b> · ${s.pointsBalance.toLocaleString()} points ($${s.creditUsd.toFixed(2)} credit) · ${money(s.rollingSpendUsd)} booked in 12 months${s.next ? ` · ${money(s.next.gapUsd)} to ${esc(s.next.name)}` : ''}${s.pointsExpiringSoon ? ` · <span class="note">${s.pointsExpiringSoon.toLocaleString()} points expiring in 60 days</span>` : ''}</p>
      <div class="row" style="align-items:end">
        <form id="cust-credit" class="row" style="align-items:end">
          <div class="field"><label>Credit a booked trip $</label><input name="amountUsd" type="number" step="0.01" min="0" required></div>
          <div class="field"><label>Note</label><input name="note"></div>
          <div class="field"><button class="btn" type="submit">Credit points</button></div>
        </form>
        <form id="cust-adjust" class="row" style="align-items:end">
          <div class="field"><label>Adjust points (+ add / - redeem)</label><input name="points" type="number" step="1" required></div>
          <div class="field"><label>Note</label><input name="note"></div>
          <div class="field"><button class="btn secondary" type="submit">Apply</button></div>
        </form>
      </div>
      <div class="msg" hidden></div>
      <div class="row" style="align-items:start">
        <div style="flex:1;min-width:260px"><h4>Trips</h4>${trips.length ? `<ul class="small">${trips.map(b => `<li>${esc(b.supplier)} - ${money(b.customerTotalUsd)} · ${esc((b.createdAt ?? '').slice(0, 10))}</li>`).join('')}</ul>` : '<p class="muted small">None credited yet.</p>'}</div>
        <div style="flex:1;min-width:260px"><h4>Saved searches</h4>${savedSearches.length ? `<ul class="small">${savedSearches.map(x => `<li>${esc(x.params.origin ?? '')} → ${esc(x.params.destination)} ${esc(x.params.departDate)}${x.lastBestUsd != null ? ' · best ' + money(x.lastBestUsd) : ''}</li>`).join('')}</ul>` : '<p class="muted small">None.</p>'}</div>
        <div style="flex:1;min-width:260px"><h4>Points ledger</h4>${ledger.length ? `<ul class="small">${ledger.map(l => `<li>${l.points > 0 ? '+' : ''}${l.points.toLocaleString()} - ${esc(l.note ?? l.kind)} <span class="muted">(${esc((l.createdAt ?? '').slice(0, 10))})</span></li>`).join('')}</ul>` : '<p class="muted small">No entries yet.</p>'}</div>
      </div>`;
    const m = el.querySelector('.msg');
    $('#cust-credit').addEventListener('submit', async e => {
      e.preventDefault();
      try { const r = await api(`/customers/${id}/credit`, { method: 'POST', body: JSON.stringify(formData(e.target)) }); msg(m, 'ok', `Credited ${r.pointsEarned.toLocaleString()} points (${esc(r.tierBefore)} rate)${r.referralPaid ? ' + referral bonus paid to both sides' : ''}`); loadCustomers(); }
      catch (err) { msg(m, 'err', err.message); }
    });
    $('#cust-adjust').addEventListener('submit', async e => {
      e.preventDefault();
      try { const d = formData(e.target); d.points = Number(d.points); await api(`/customers/${id}/adjust`, { method: 'POST', body: JSON.stringify(d) }); msg(m, 'ok', 'Points adjusted.'); openCustomer(id); loadCustomers(); }
      catch (err) { msg(m, 'err', err.message); }
    });
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // ---------- alerts ----------
  async function loadAlerts() {
    const a = await api('/alerts');
    $('#alerts-out').innerHTML = a.length ? '<ul>' + a.map(x => `<li>${new Date(x.createdAt).toLocaleString()} - ${esc(x.message)}${x.advisorId ? ' (' + esc(x.advisorId) + ')' : ''}</li>`).join('') + '</ul>' : '<p class="muted">No price-drop alerts yet. They come from the watch-list job once real prices are recorded.</p>';
  }

  if (token) start().catch(() => signOut());
})();
