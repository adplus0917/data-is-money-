/* ============================================================
   DATA Affiliate Program page (Idea #16, Nov 30 2026).
   Self-service signup with a personal code, login, and the
   affiliate dashboard: code, tracked link (/screen?ref=CODE),
   referred-lead count, closed deals, accrued/payable/paid.
   Copy lives in i18n.js (T.en / T.es) — per Miguel's Dec 1 2026
   rule it states only the affiliate's own 5%, earned at close;
   the seller/DATA split is internal and never published.
   ============================================================ */
(() => {
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const usd = c => "$" + (Number(c || 0) / 100).toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  let lang = localStorage.getItem("dp_lang") || "en";
  const t = () => (T[lang] || T.en);
  const api = async (path, opts = {}) => {
    const r = await fetch(path, { headers: { "Content-Type": "application/json" }, ...opts });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.error || "error"), { code: j.error_code, status: r.status });
    return j;
  };

  function paint() {
    const L = t();
    document.querySelectorAll("[data-i]").forEach(el => { const v = L[el.dataset.i]; if (typeof v === "string") el.textContent = v; });
    document.querySelectorAll("[data-step]").forEach(el => { el.textContent = L.affSteps[Number(el.dataset.step)] || ""; });
    document.documentElement.lang = lang;
  }
  $("langEn").onclick = () => { lang = "en"; localStorage.setItem("dp_lang", lang); paint(); };
  $("langEs").onclick = () => { lang = "es"; localStorage.setItem("dp_lang", lang); paint(); };

  const errText = e => (e.code && String(e.code).startsWith("code_")) || e.code === "email_taken" ? (e.code === "email_taken" ? e.message : t().affErrCode) : (e.message || t().affErrGeneric);

  async function showDash() {
    const d = await api("/api/affiliates/dashboard");
    $("authCard").classList.add("hidden"); $("pitch").classList.add("hidden"); $("dash").classList.remove("hidden");
    $("dCode").textContent = d.affiliate.code;
    $("dLink").value = d.link;
    $("dLeads").textContent = d.totals.leads; $("dClosed").textContent = d.totals.closed_deals;
    $("dAccrued").textContent = usd(d.totals.accrued_cents); $("dPayable").textContent = usd(d.totals.payable_cents); $("dPaid").textContent = usd(d.totals.paid_cents);
    $("dLeadRows").innerHTML = d.leads.length ? d.leads.map(l =>
      `<div class="row"><span>${esc(l.company_name || "")}</span><span class="muted">${esc(String(l.created_at || "").slice(0, 10))} · ${esc(l.status || "")}</span></div>`).join("") : `<p class="muted">—</p>`;
    $("dPayoutRows").innerHTML = d.payouts.length ? d.payouts.map(p =>
      `<div class="row"><span>${esc(p.period_month)}</span><span>${usd(p.total_cents)} · ${esc(p.status)}</span></div>`).join("") : `<p class="muted">—</p>`;
  }

  $("suBtn").onclick = async () => {
    $("suErr").textContent = "";
    try {
      await api("/api/affiliates/signup", { method: "POST", body: JSON.stringify({ name: $("suName").value, email: $("suEmail").value, password: $("suPass").value, code: $("suCode").value.trim() || undefined }) });
      await showDash();
    } catch (e) { $("suErr").textContent = errText(e); }
  };
  $("liBtn").onclick = async () => {
    $("liErr").textContent = "";
    try {
      await api("/api/affiliates/login", { method: "POST", body: JSON.stringify({ email: $("liEmail").value, password: $("liPass").value }) });
      await showDash();
    } catch (e) { $("liErr").textContent = e.message || t().affErrGeneric; }
  };
  $("toLogin").onclick = e => { e.preventDefault(); $("signupBox").classList.add("hidden"); $("loginBox").classList.remove("hidden"); };
  $("toSignup").onclick = e => { e.preventDefault(); $("loginBox").classList.add("hidden"); $("signupBox").classList.remove("hidden"); };
  $("dCopy").onclick = async () => { try { await navigator.clipboard.writeText($("dLink").value); $("dCopy").textContent = t().affCopied; setTimeout(paint, 1200); } catch (e) { $("dLink").select(); } };
  $("dLogout").onclick = async () => { await api("/api/affiliates/logout", { method: "POST" }).catch(() => {}); location.reload(); };

  paint();
  api("/api/affiliates/me").then(m => { if (m.signedIn) showDash().catch(() => {}); }).catch(() => {});
})();
