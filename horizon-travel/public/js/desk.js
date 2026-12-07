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
    if (tab === 'comeback') loadComeback();
    if (tab === 'emails') loadEmails();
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
      ${i.customerId ? `<p class="small"><a href="#" data-cust="${i.customerId}">Open customer record →</a></p>` : ''}
      <h3 style="margin-top:10px">Record the booking</h3>
      <form id="book-form" class="row" style="align-items:end">
        <div class="field"><label>Supplier</label><select name="supplier">${supplierOptions}</select></div>
        <div class="field"><label>Resort / ship / flight</label><input name="product" required></div>
        <div class="field"><label>Confirmation #</label><input name="supplierConfirmation"></div>
        <div class="field"><label>Customer total $</label><input name="customerTotalUsd" type="number" step="0.01" min="0" required></div>
        <div class="field"><label>Horizon margin $</label><input name="horizonMarginUsd" type="number" step="0.01" min="0" required></div>
        <div class="field"><label>Trip starts</label><input name="travelStartDate" type="date" value="${esc(i.departDate || '')}"></div>
        <div class="field"><label>Trip ends</label><input name="travelEndDate" type="date" value="${esc(i.returnDate || '')}"></div>
        <div class="field"><label>Use travel credit $</label><input name="creditAppliedUsd" type="number" step="0.01" min="0" value="0"></div>
        <div class="field"><label>Use Escape for Two $</label><input name="escapeAppliedUsd" type="number" step="0.01" min="0" value="0"></div>
        <label style="display:flex;gap:8px;align-items:center;font-weight:500"><input type="checkbox" name="registeredInResortProgram" style="width:auto;min-height:0"> Registered in resort program</label>
        <input type="hidden" name="inquiryId" value="${i.id}">
        <div class="field"><button class="btn" type="submit">Save booking</button></div>
      </form>
      <div class="msg" id="book-msg" hidden></div>
      <h3 style="margin-top:10px">History</h3>
      <ul class="small">${events.map(ev => `<li>${new Date(ev.at).toLocaleString()} - ${esc(ev.actor)}: ${esc(ev.note)}</li>`).join('')}</ul>`;
    $('#book-form').addEventListener('submit', async ev => {
      ev.preventDefault();
      const d = formData(ev.target); d.registeredInResortProgram = !!ev.target.registeredInResortProgram.checked;
      try { const r = await api('/bookings', { method: 'POST', body: JSON.stringify(d) }); msg($('#book-msg'), 'ok', `Booking #${r.id} saved. Mark it completed after the trip to post Horizon Circle credit.`); loadList(); }
      catch (err) { msg($('#book-msg'), 'err', err.message); }
    });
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
  let supplierOptions = '';
  async function loadSuppliers() {
    const { suppliers } = await api('/suppliers');
    supplierOptions = suppliers.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('');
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

  // ---------- alerts ----------
  async function loadAlerts() {
    const a = await api('/alerts');
    $('#alerts-out').innerHTML = a.length ? '<ul>' + a.map(x => `<li>${new Date(x.createdAt).toLocaleString()} - ${esc(x.message)}${x.advisorId ? ' (' + esc(x.advisorId) + ')' : ''}</li>`).join('') + '</ul>' : '<p class="muted">No price-drop alerts yet. They come from the watch-list job once real prices are recorded.</p>';
  }

  // ---------- CRM ----------
  document.addEventListener('click', e => {
    const a = e.target.closest('[data-cust]');
    if (a) { e.preventDefault(); show('customers'); openCustomer(Number(a.dataset.cust)); }
  });
  $('#cust-search').addEventListener('submit', e => { e.preventDefault(); loadCustomers(e.target.q.value); });

  async function loadCustomers(q = '') {
    const list = await api('/customers' + (q ? '?q=' + encodeURIComponent(q) : ''));
    $('#cust-list').innerHTML = list.length ? `<table><thead><tr><th>Customer</th><th>Status</th><th class="num">Spent this year</th><th class="num">Lifetime spend</th><th class="num">Lifetime margin</th><th class="num">Credit</th><th class="num">Trips</th><th>Last trip</th></tr></thead><tbody>${
      list.map(c => `<tr data-cust="${c.id}" style="cursor:pointer"><td><b>${esc(c.name)}</b><div class="small muted">${esc(c.email)}${c.marketingOptIn ? ' · opted in' : ''}</div></td><td>${esc(c.tier)}</td><td class="num">${money(c.spendThisYear)}</td><td class="num">${money(c.lifetimeSpend)}</td><td class="num">${money(c.lifetimeMargin)}</td><td class="num">${money(c.creditUsd)}${c.escapeUsd ? '<div class="small">+ ' + money(c.escapeUsd) + ' escape</div>' : ''}</td><td class="num">${c.trips}${c.upcoming ? ' <span class="small muted">(+' + c.upcoming + ' booked)</span>' : ''}</td><td>${esc(c.lastTrip || '-')}</td></tr>`).join('')
    }</tbody></table>` : '<p class="muted">No customers yet. Every inquiry and Founding Traveler signup creates one.</p>';
  }

  async function openCustomer(id) {
    const d = await api('/customers/' + id);
    const c = d.customer, s = d.status, b = d.balance;
    $('#cust-detail').innerHTML = `<div class="panel">
      <p class="small muted">Customer #${c.id} · since ${new Date(c.createdAt).toLocaleDateString()} · source: ${esc(c.source)}${d.referredByName ? ' · referred by ' + esc(d.referredByName) : ''} · friend code ${esc(c.referralCode)}</p>
      <h2>${esc(c.name)}</h2>
      <p><a href="mailto:${esc(c.email)}">${esc(c.email)}</a>${c.phone ? ' · ' + esc(c.phone) : ''} · ${esc(c.language)}${c.birthday ? ' · birthday ' + esc(c.birthday) : ''}</p>
      <div class="grid" style="margin:12px 0">
        <div class="card"><div class="eyebrow">Horizon Circle</div><div class="stat">${esc(s.tier.name)}</div><div class="small muted">${money(s.spendThisYear)} this year · ${money(s.spendLastYear)} last year${s.heldFromLastYear ? ' (status held)' : ''}</div>${s.next ? `<div class="small">${money(s.next.remainingUsd)} to ${esc(s.next.tier.name)}</div>` : ''}</div>
        <div class="card"><div class="eyebrow">Travel credit</div><div class="stat">${money(b.creditUsd)}</div>${b.escapeUsd ? `<div class="small">Escape for Two ${money(b.escapeUsd)}</div>` : ''}</div>
      </div>
      <form id="cust-edit" class="row" style="align-items:end">
        <div class="field"><label>Phone</label><input name="phone" value="${esc(c.phone || '')}"></div>
        <div class="field"><label>Birthday (MM-DD)</label><input name="birthday" value="${esc(c.birthday || '')}" maxlength="5"></div>
        <div class="field"><label>Tags (comma separated)</label><input name="tags" value="${esc(c.tags.join(', '))}"></div>
        <div class="field" style="grid-column:1/-1"><label>Notes (desk only)</label><textarea name="notes" rows="3">${esc(c.notes || '')}</textarea></div>
        <div class="field"><button class="btn secondary" type="submit">Save notes</button></div>
      </form>
      <h3>Trips</h3>
      <div class="table-scroll"><table><thead><tr><th>#</th><th>Trip</th><th>Dates</th><th>Status</th><th class="num">Total</th><th class="num">Margin</th><th class="num">Credit used</th><th></th></tr></thead><tbody>${
        d.bookings.map(x => `<tr><td>${x.id}</td><td>${esc(x.product || x.supplier)}<div class="small muted">${esc(x.supplier)}${x.supplierConfirmation ? ' · ' + esc(x.supplierConfirmation) : ''}</div></td><td>${esc(x.travelStartDate || '')} → ${esc(x.travelEndDate || '')}</td><td><span class="status ${x.status === 'traveled' ? 'booked' : x.status === 'cancelled' ? 'closed' : 'quoted'}">${esc(x.status)}</span></td><td class="num">${money(x.customerTotalUsd)}</td><td class="num">${money(x.horizonMarginUsd)}</td><td class="num">${money(x.creditAppliedUsd)}</td><td>${x.status === 'confirmed' ? `<button class="lang" data-traveled="${x.id}">Mark completed</button> <button class="lang" data-cancel="${x.id}">Cancel</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="8" class="muted">No bookings yet.</td></tr>'
      }</tbody></table></div>
      <h3 style="margin-top:16px">Credit activity</h3>
      <ul class="list">${d.ledger.slice().reverse().map(e => `<li><span>${esc(e.note)}<br><span class="small muted">${new Date(e.createdAt).toLocaleDateString()} · ${esc(e.kind)} · by ${esc(e.actor)}${e.expiresAt ? ' · expires ' + esc(e.expiresAt) : ''}</span></span><span class="${e.amountUsd > 0 ? 'plus' : 'minus'}">${e.amountUsd > 0 ? '+' : '−'}${money(Math.abs(e.amountUsd))}</span></li>`).join('') || '<li class="muted">None yet.</li>'}</ul>
      <form id="cust-credit" class="row" style="align-items:end;margin-top:12px">
        <div class="field"><label>Adjust credit $ (+ or −)</label><input name="amountUsd" type="number" step="0.01"></div>
        <div class="field" style="grid-column:span 2"><label>Reason (required)</label><input name="note"></div>
        <div class="field"><button class="btn secondary" type="submit">Adjust</button></div>
      </form>
      <div class="msg" id="cust-msg" hidden></div>
    </div>`;
    $('#cust-edit').addEventListener('submit', async e => {
      e.preventDefault();
      try { await api('/customers/' + id, { method: 'PATCH', body: JSON.stringify(Object.fromEntries(new FormData(e.target))) }); msg($('#cust-msg'), 'ok', 'Saved.'); }
      catch (err) { msg($('#cust-msg'), 'err', err.message); }
    });
    $('#cust-credit').addEventListener('submit', async e => {
      e.preventDefault();
      try { await api('/customers/' + id + '/credit', { method: 'POST', body: JSON.stringify(formData(e.target)) }); await openCustomer(id); loadCustomers(); }
      catch (err) { msg($('#cust-msg'), 'err', err.message); }
    });
    $('#cust-detail').querySelectorAll('[data-traveled]').forEach(btn => btn.addEventListener('click', async () => {
      try { const r = await api(`/bookings/${btn.dataset.traveled}/traveled`, { method: 'POST', body: '{}' }); await openCustomer(id); msg($('#cust-msg'), 'ok', r.posted.length ? 'Posted: ' + r.posted.map(p => money(p.amountUsd) + ' ' + p.kind).join(', ') : 'Marked completed (no credit on this trip).'); loadCustomers(); }
      catch (err) { msg($('#cust-msg'), 'err', err.message); }
    }));
    $('#cust-detail').querySelectorAll('[data-cancel]').forEach(btn => btn.addEventListener('click', async () => {
      try { await api(`/bookings/${btn.dataset.cancel}/cancel`, { method: 'POST', body: '{}' }); await openCustomer(id); }
      catch (err) { msg($('#cust-msg'), 'err', err.message); }
    }));
    $('#cust-detail').scrollIntoView({ behavior: 'smooth' });
  }

  async function loadComeback() {
    const list = await api('/reminders');
    const label = { birthday: 'Birthday', anniversary: 'Rebook', lapsed: 'Check in', expiring: 'Credit expiring', near_tier: 'Near next level', escape: 'Escape for Two' };
    $('#comeback-out').innerHTML = list.length ? '<ul class="list">' + list.map(r => `<li><span><a href="#" data-cust="${r.customerId}"><b>${esc(r.name)}</b></a> · ${esc(r.reason)}<br><span class="small muted">${esc(r.email)}</span></span><span class="pill">${esc(label[r.kind] || r.kind)}</span></li>`).join('') + '</ul>' : '<p class="muted">Nobody to chase this week.</p>';
  }

  async function loadEmails() {
    const o = await api('/outbox');
    $('#emails-out').innerHTML = (o.providerConfigured ? '' : '<p class="sample-note">No email provider is set up yet, so these emails were saved but not sent. Set RESEND_API_KEY and MAIL_FROM on the server.</p>') +
      `<table><thead><tr><th>When</th><th>To</th><th>Subject</th><th>Sent</th></tr></thead><tbody>${o.messages.map(m => `<tr><td>${new Date(m.createdAt).toLocaleString()}</td><td>${esc(m.to)}</td><td>${esc(m.subject)}</td><td>${m.sentAt ? 'Yes' : m.error ? '<span class="note">' + esc(m.error) + '</span>' : 'No'}</td></tr>`).join('')}</tbody></table>`;
  }

  if (token) start().catch(() => signOut());
})();
