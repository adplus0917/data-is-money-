(() => {
  'use strict';
  const t = window.htgT, esc = window.htgEsc;
  let prog = null;
  const money = n => window.htgMoney(n);
  function render() {
    if (!prog) return;
    const es = window.htgLang() === 'es';
    document.getElementById('tiers').innerHTML = prog.tiers.map((x, i) => `
      <div class="tier${i === prog.tiers.length - 1 ? ' top' : ''}">
        <div class="eyebrow" style="${i === prog.tiers.length - 1 ? 'color:var(--sun)' : ''}">${esc(x.name)}</div>
        <div class="pct">${x.creditPct}%</div><div class="small muted">${esc(t('circle.back'))}</div>
        <div class="small" style="margin-top:6px"><b>${esc(t('circle.from'))}:</b> ${x.minSpendUsd ? money(x.minSpendUsd) + '+' : (es ? 'su primer viaje' : 'your first trip')}</div>
        <ul>${((es && x.perksEs) || x.perks).map(p => `<li>${esc(p)}</li>`).join('')}</ul>
      </div>`).join('');
    document.getElementById('how4').textContent = t('circle.how.4').replace('{m}', prog.creditExpiresMonths);
    document.getElementById('ref-d').textContent = t('circle.ref.d').replace('${amt}', money(prog.referralCreditUsd));
    document.getElementById('fine').textContent = t('circle.fine').replace('{e}', prog.escapeExpiresMonths);
  }
  fetch('/api/circle').then(r => r.json()).then(p => { prog = p; render(); });
  document.addEventListener('htg:lang', render);
})();
