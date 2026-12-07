(() => {
  'use strict';
  const t = window.htgT, esc = window.htgEsc, money = n => window.htgMoney(n);
  function render(p) {
    if (!p) return;
    document.getElementById('tier-rows').innerHTML = p.tiers.map(tr => `
      <tr>
        <td><b>${esc(tr.name)}</b></td>
        <td>${tr.minRollingSpendUsd === 0 ? '-' : money(tr.minRollingSpendUsd) + '+'}</td>
        <td>${tr.pointsPerDollar} ${esc(t('circle.perdollar'))}</td>
        <td><ul class="yes">${tr.benefits.map(b => `<li>${esc(b)}</li>`).join('')}</ul></td>
      </tr>`).join('');
  }
  let program = null;
  fetch('/api/circle/program').then(r => r.json()).then(p => { program = p; render(p); }).catch(() => {});
  document.addEventListener('htg:lang', () => render(program));
})();
