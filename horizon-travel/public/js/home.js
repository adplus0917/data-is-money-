(() => {
  'use strict';
  const t = window.htgT, esc = window.htgEsc, money = (n) => window.htgMoney(n);

  // ---------- advisors (the homepage hero is Olga and Jennifer) ----------
  const adv = document.getElementById('advisors');
  window.htgConfig.then(cfg => {
    if (!cfg) return;
    adv.innerHTML = cfg.advisors.map(a => {
      const initials = a.name.split(' ').map(w => w[0]).join('');
      return `<div class="advisor"><div class="avatar" aria-hidden="true">${esc(initials)}</div><div>
        <b>${esc(a.name)}</b><div class="tags">${esc(a.specialties.join(' · '))}</div>
        <div class="tags">${esc(a.languages.join(', '))}</div>
        ${a.languages.includes('Spanish') ? `<span class="hablamos" data-i18n="advisor.hablamos">${esc(t('advisor.hablamos'))}</span>` : ''}
      </div></div>`;
    }).join('');
  });

  // ---------- search ----------
  const form = document.getElementById('search-form');
  const results = document.getElementById('results');
  const msg = form.querySelector('.msg');
  const dateInput = document.getElementById('s-date');
  const kind = document.getElementById('s-kind');
  const originField = document.getElementById('origin-field');

  const iso = d => d.toISOString().slice(0, 10);
  const inDays = n => { const d = new Date(); d.setDate(d.getDate() + n); return iso(d); };
  dateInput.min = inDays(2); dateInput.max = inDays(360);
  if (!dateInput.value) dateInput.value = inDays(60);

  const syncKind = () => { originField.hidden = kind.value === 'stay' || kind.value === 'cruise'; };
  kind.addEventListener('change', syncKind); syncKind();

  document.querySelectorAll('[data-dest]').forEach(a => a.addEventListener('click', () => {
    document.getElementById('s-dest').value = a.dataset.dest;
  }));

  let last = null;
  const offerHtml = (o, best) => {
    const b = o.breakdown;
    const parts = [[t('r.air'), b.airUsd], [t('r.stay'), b.stayUsd], [t('r.transfers'), b.transfersUsd], [t('r.taxes'), b.taxesUsd], [t('r.fees'), b.feesUsd]]
      .filter(([, v]) => v > 0).map(([k, v]) => `${esc(k)} ${money(v)}`).join(' · ');
    return `<article class="offer${best ? ' best' : ''}">
      <div><span class="pill">${esc(o.channelLabel)}</span>
        <h3>${esc(o.product)}</h3>
        <div class="small muted">${esc(o.roomOrFare || '')} · ${esc(o.departDate)} · ${o.nights} ${esc(t('f.nights').toLowerCase())}</div></div>
      <div class="price"><b>${money(o.totalUsd)}</b><span class="small muted">${esc(t('r.total'))}</span></div>
      <div class="breakdown">${parts}</div>
      <div class="incl"><div><b class="small">${esc(t('r.incl'))}</b><ul class="yes">${o.included.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>
        <div><b class="small">${esc(t('r.notincl'))}</b><ul class="no">${o.notIncluded.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div></div>
    </article>`;
  };

  function render(data) {
    if (!data) return;
    if (!data.exact.length) { results.innerHTML = `<p class="msg err">${esc(t('r.none'))}</p>`; return; }
    let h = '';
    if (data.anySample) h += `<div class="sample-note">${esc(window.htgLang() === 'es' ? 'Precios de muestra - confirmados por su asesor en un día hábil.' : data.sampleNotice)}</div>`;
    if (data.bestFlexible) {
      h += `<div class="saving"><b>${esc(t('r.save'))} ${money(data.bestFlexible.savingUsd)}</b> - ${esc(data.bestFlexible.option.product)}: ${money(data.bestFlexible.onYourDatesUsd)} ${esc(t('r.onyour'))} → ${money(data.bestFlexible.option.totalUsd)}. ${esc(data.bestFlexible.change)}</div>`;
      h += `<h3>${esc(t('r.flex'))}</h3>` + offerHtml(data.bestFlexible.option, true);
    }
    h += `<h3>${esc(t('r.best'))}</h3>` + data.exact.slice(0, 4).map((o, i) => offerHtml(o, i === 0 && !data.bestFlexible)).join('');
    h += `<p class="small muted">${data.datesChecked} ${esc(t('r.checked'))}</p>`;
    h += `<p><a class="btn" href="#contact" id="book-this">${esc(t('r.book'))}</a></p>`;
    results.innerHTML = h;
    document.getElementById('book-this').addEventListener('click', () => {
      const top = data.bestFlexible ? data.bestFlexible.option : data.exact[0];
      const f = document.getElementById('inquiry-form');
      f.service.value = kind.value === 'stay' ? 'stay' : kind.value;
      f.destination.value = document.getElementById('s-dest').selectedOptions[0].textContent;
      f.departDate.value = top.departDate;
      const ret = new Date(top.departDate + 'T00:00:00Z'); ret.setUTCDate(ret.getUTCDate() + top.nights);
      f.returnDate.value = ret.toISOString().slice(0, 10);
      f.notes.value = `${top.product} - ${top.roomOrFare || ''} - ${money(top.totalUsd)}`;
    });
  }
  document.addEventListener('htg:lang', () => render(last));

  form.addEventListener('submit', async e => {
    e.preventDefault();
    msg.hidden = true;
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true; btn.textContent = t('search.working');
    results.innerHTML = '';
    try {
      const d = Object.fromEntries(new FormData(form));
      d.origin = (d.origin || '').toUpperCase();
      if (originField.hidden) delete d.origin;
      last = await window.htgPost('/api/search', d);
      render(last);
    } catch (err) { window.htgMsg(msg, 'err', err.message); }
    btn.disabled = false; btn.textContent = t('search.go');
  });

  // ---------- quick bar (hero): pre-fills the planner / inquiry and scrolls there ----------
  const quick = document.getElementById('quick-form');
  if (quick) quick.addEventListener('submit', e => {
    e.preventDefault();
    const kindv = document.getElementById('q-kind').value;
    const destText = document.getElementById('q-dest').value.trim();
    if (kindv === 'jet') { window.location.href = '/jets'; return; }
    if (kindv === 'cruise' || kindv === 'package' || kindv === 'stay') {
      kind.value = kindv; syncKind();
      if (/punta cana/i.test(destText)) document.getElementById('s-dest').value = 'PUJ';
      if (/canc|riviera|tulum/i.test(destText)) document.getElementById('s-dest').value = 'CUN';
      document.getElementById('plan').scrollIntoView({ behavior: 'smooth' });
      return;
    }
    const f = document.getElementById('inquiry-form');
    f.service.value = 'group'; f.destination.value = destText;
    document.getElementById('contact').scrollIntoView({ behavior: 'smooth' });
  });

  // ---------- ask Horizon (the Brain) ----------
  const askForm = document.getElementById('ask-form');
  const askOut = document.getElementById('ask-answer');
  if (askForm) askForm.addEventListener('submit', async e => {
    e.preventDefault();
    const out = askForm.querySelector('.msg'); out.hidden = true;
    const btn = askForm.querySelector('button[type=submit]');
    btn.disabled = true; btn.textContent = t('brain.working');
    askOut.innerHTML = '';
    try {
      const d = Object.fromEntries(new FormData(askForm));
      d.language = window.htgLang(); d.ref = window.htgRef();
      const r = await window.htgPost('/api/ask', d);
      let h = `<div class="answer">${esc(r.answer)}</div>`;
      if (r.options && r.options.length) h += r.options.map((o, i) => offerHtml(o, i === 0)).join('');
      askOut.innerHTML = h;
    } catch (err) { window.htgMsg(out, 'err', err.message); }
    btn.disabled = false; btn.textContent = t('brain.go');
  });

  // ---------- inquiry ----------
  const inq = document.getElementById('inquiry-form');
  inq.addEventListener('submit', async e => {
    e.preventDefault();
    const out = inq.querySelector('.msg'); const btn = inq.querySelector('button[type=submit]');
    btn.disabled = true;
    try {
      const d = Object.fromEntries(new FormData(inq)); d.language = window.htgLang(); d.ref = window.htgRef();
      const flex = form.querySelector('input[name=flexibility]:checked'); if (flex) d.flexibility = flex.value;
      const r = await window.htgPost('/api/inquiries', d);
      window.htgMsg(out, 'ok', t('inq.ok', { ref: r.reference, h: r.replyWithinBusinessHours }));
      inq.reset();
    } catch (err) { window.htgMsg(out, 'err', err.message); }
    btn.disabled = false;
  });
})();
