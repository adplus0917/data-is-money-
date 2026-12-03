/* ============================================================
   DATA Affiliate Program page (Idea #16, Nov 30 2026) —
   upgraded Dec 2 2026 into Miguel's Referrer Portal: own login,
   own referral link + backup code with copy/share, own DATA
   SHEET (referrals, four-state status, owed/payable/paid), and
   own PAPERWORK (agreement state, documents on file, payment
   details state). Dashboard data comes from
   GET /api/affiliates/dashboard as-is.
   Copy lives in i18n.js (T.en / T.es) plus the local P strings
   below for the portal sections — per Miguel's Dec 1 2026 rule
   visible copy states only the affiliate's own 5%, earned at
   close; the seller/DATA split is internal and never published.
   DATA is a marketplace.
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

  /* Portal-section strings (EN/ES parity, matching the page's
     existing bilingual pattern; kept local because i18n.js is
     owned by another workstream). */
  const P = {
    en: {
      navDash: "My Dashboard", navSheet: "My Data Sheet", navPaper: "My Paperwork", navSeller: "Seller journey",
      welcome: "Welcome,",
      earnLine: "You earn 5% of what DATA receives on every closed deal through your link, paid when the deal closes.",
      share: "Share", yourCode: "Your backup code", copyCode: "Copy code",
      codeHint: "Share the link whenever you can — anyone who enters through it is credited to you automatically. Keep the code as a backup for verbal introductions.",
      firstTitle: "First valid referral wins",
      firstNote: "If two referrers send the same company, the first valid referral recorded in our system is the one credited. Your referrals are stamped to your code the moment they come in.",
      owed: "Total owed to you",
      sheetTitle: "My Data Sheet", sheetSub: "Every company you referred, where it stands, and what you are owed and when.",
      ledgerTitle: "Your earnings", paperTitle: "My Paperwork", agreeTitle: "Referrer agreement", docsTitle: "Documents on file", payTitle: "Payment details",
      payDetails: "Payment method",
      stSubmitted: "Submitted", stProgress: "In progress", stConfirmed: "Confirmed", stPaid: "Paid",
      payPending: "Payment pending",
      agreeEmpty: "Agreement paperwork will appear here once issued.",
      docsEmpty: "No documents on file yet. Documents DATA issues or receives for your account will appear here.",
      w9OnFile: "On file", w9Missing: "Not on file yet — required before your first payout",
      payStateNone: "Not on file yet — DATA will collect your payment details securely before your first payout.",
      agreeOnFile: (title, version) => `${title}${version ? ` (version ${version})` : ""} — on file for your account.`,
      agreeOpen: "View agreement", agreeAccept: "Accept agreement",
      agreeAccepted: when => `Accepted ${when}.`,
      docRowKind: { agreement: "Agreement", tax: "Tax", payment: "Payment", other: "Document" },
      pendingMsg: "Request received. A person on the DATA team reviews every new account — we'll email you from hola@dataismoney.ai as soon as yours is approved.",
      totalsLine: (owed, payable, paid) => `Owed to you: ${owed} · Payable now: ${payable} · Paid to date: ${paid}`,
      dealWord: "Closed deal",
    },
    es: {
      navDash: "Mi panel", navSheet: "Mi hoja de datos", navPaper: "Mis documentos", navSeller: "Ruta del vendedor",
      welcome: "Hola,",
      earnLine: "Ganas el 5% de lo que DATA recibe en cada trato cerrado que llegue por tu enlace, pagado cuando el trato cierra.",
      share: "Compartir", yourCode: "Tu código de respaldo", copyCode: "Copiar código",
      codeHint: "Comparte el enlace siempre que puedas — quien entre por él queda acreditado a ti automáticamente. Guarda el código como respaldo para presentaciones verbales.",
      firstTitle: "El primer referido válido gana",
      firstNote: "Si dos referidores envían la misma empresa, se acredita el primer referido válido registrado en nuestro sistema. Tus referidos quedan sellados a tu código en el momento en que llegan.",
      owed: "Total que se te debe",
      sheetTitle: "Mi hoja de datos", sheetSub: "Cada empresa que referiste, en qué punto está, y qué se te debe y cuándo.",
      ledgerTitle: "Tus ganancias", paperTitle: "Mis documentos", agreeTitle: "Acuerdo del referidor", docsTitle: "Documentos en archivo", payTitle: "Datos de pago",
      payDetails: "Método de pago",
      stSubmitted: "Enviado", stProgress: "En curso", stConfirmed: "Confirmado", stPaid: "Pagado",
      payPending: "Pago pendiente",
      agreeEmpty: "La documentación del acuerdo aparecerá aquí una vez emitida.",
      docsEmpty: "Aún no hay documentos en archivo. Los documentos que DATA emita o reciba para tu cuenta aparecerán aquí.",
      w9OnFile: "En archivo", w9Missing: "Aún no está en archivo — requerido antes de tu primer pago",
      payStateNone: "Aún no está en archivo — DATA recogerá tus datos de pago de forma segura antes de tu primer pago.",
      agreeOnFile: (title, version) => `${title}${version ? ` (versión ${version})` : ""} — en archivo para tu cuenta.`,
      agreeOpen: "Ver acuerdo", agreeAccept: "Aceptar acuerdo",
      agreeAccepted: when => `Aceptado el ${when}.`,
      docRowKind: { agreement: "Acuerdo", tax: "Impuestos", payment: "Pago", other: "Documento" },
      pendingMsg: "Solicitud recibida. Una persona del equipo de DATA revisa cada cuenta nueva — te escribiremos desde hola@dataismoney.ai en cuanto la tuya quede aprobada.",
      totalsLine: (owed, payable, paid) => `Se te debe: ${owed} · Por pagar ahora: ${payable} · Pagado a la fecha: ${paid}`,
      dealWord: "Trato cerrado",
    },
  };
  const p = () => (P[lang] || P.en);

  function paint() {
    const L = t();
    document.querySelectorAll("[data-i]").forEach(el => { const v = L[el.dataset.i]; if (typeof v === "string") el.textContent = v; });
    document.querySelectorAll("[data-step]").forEach(el => { el.textContent = L.affSteps[Number(el.dataset.step)] || ""; });
    document.querySelectorAll("[data-p]").forEach(el => { const v = p()[el.dataset.p]; if (typeof v === "string") el.textContent = v; });
    document.documentElement.lang = lang;
  }
  $("langEn").onclick = () => { lang = "en"; localStorage.setItem("dp_lang", lang); paint(); if (!$("dash").classList.contains("hidden")) showDash().catch(() => {}); };
  $("langEs").onclick = () => { lang = "es"; localStorage.setItem("dp_lang", lang); paint(); if (!$("dash").classList.contains("hidden")) showDash().catch(() => {}); };

  const errText = e => (e.code && String(e.code).startsWith("code_")) || e.code === "email_taken" ? (e.code === "email_taken" ? e.message : t().affErrCode) : (e.message || t().affErrGeneric);

  /* Portal status mapping (roadmap §5.7 four states:
     submitted → in progress → confirmed → paid).
     What the dashboard API actually exposes today:
       leads[].status    — real lead pipeline values:
                           "new" | "called" | "booked" | "not_interested"
       accruals[].status — "accrued" | "payable" | "paid"
       payouts[].status  — "pending" | "paid"
     Mapping, as honestly as that data allows:
       lead "new"                    → Submitted
       lead "called" / "booked"      → In progress
       accrual "accrued" / "payable" → Confirmed (the deal closed and
                                       DATA was paid, so the 5% is
                                       confirmed; payment not yet out)
       accrual / payout "paid"       → Paid
     A lead CANNOT be shown as Confirmed or Paid per-company: the
     dashboard response does not link an accrual/deal back to its
     lead (accruals carry deal_id only; no deals list is returned),
     so inventing a per-company Confirmed/Paid state would be
     false. Confirmed/Paid therefore appear in the earnings ledger
     (accruals) and payouts, and any lead status outside the map
     (e.g. "not_interested") is shown as its underlying real status
     instead of a portal state. If the API later adds a per-lead
     deal/accrual status field, it is honoured first below. */
  function leadPortalStatus(l) {
    const s = String(l.accrual_status || l.deal_status || l.portal_status || "");
    if (s === "paid") return { label: p().stPaid, dim: false };
    if (s === "accrued" || s === "payable") return { label: p().stConfirmed, dim: false };
    switch (String(l.status || "")) {
      case "new": return { label: p().stSubmitted, dim: false };
      case "called": case "booked": return { label: p().stProgress, dim: false };
      default: return { label: String(l.status || "—"), dim: true }; // real underlying status, not a portal state
    }
  }
  function accrualPortalStatus(a) {
    if (a.status === "paid") return p().stPaid;
    if (a.status === "accrued" || a.status === "payable") return p().stConfirmed;
    return String(a.status || "—");
  }
  function payoutPortalStatus(x) {
    if (x.status === "paid") return p().stPaid;
    if (x.status === "pending") return p().payPending;
    return String(x.status || "—");
  }

  let docView = null; // paperwork vault: the document currently open (P2)

  async function showDash() {
    const d = await api("/api/affiliates/dashboard");
    const vault = await api("/api/affiliates/documents").catch(() => ({ documents: [] }));
    $("authCard").classList.add("hidden"); $("pitch").classList.add("hidden"); $("dash").classList.remove("hidden");
    paint();
    const aff = d.affiliate || {};
    $("dName").textContent = aff.name || "";
    $("dCode").textContent = aff.code || "";
    $("dCodeBox").value = aff.code || "";
    $("dLink").value = d.link;
    const owed = Number(d.totals.accrued_cents || 0) + Number(d.totals.payable_cents || 0);
    $("dLeads").textContent = d.totals.leads; $("dClosed").textContent = d.totals.closed_deals;
    $("dAccrued").textContent = usd(d.totals.accrued_cents); $("dOwed").textContent = usd(owed);
    $("dPayable").textContent = usd(d.totals.payable_cents); $("dPaid").textContent = usd(d.totals.paid_cents);
    /* My Data Sheet — referrals with per-company portal status.
       The dashboard now also returns the referrer's own deals
       (lead-linked) + accruals, so a lead with a closed deal shows
       its real Confirmed/Paid state per company (lead engineer
       addition, Dec 2 2026 — only the referrer's own commission
       is exposed by the API, never any other share). */
    const dealStatusByLead = {};
    for (const deal of d.deals || []) {
      const acc = (d.accruals || []).find(x => String(x.deal_id) === String(deal.id));
      if (deal.lead_id != null) dealStatusByLead[String(deal.lead_id)] = acc ? acc.status : "accrued";
    }
    $("dLeadRows").innerHTML = d.leads.length ? d.leads.map(l => {
      const st = leadPortalStatus({ ...l, accrual_status: dealStatusByLead[String(l.id)] || l.accrual_status });
      return `<div class="row"><span>${esc(l.company_name || "")}</span><span class="muted">${esc(String(l.created_at || "").slice(0, 10))}</span><span class="badge${st.dim ? " dim" : ""}">${esc(st.label)}</span></div>`;
    }).join("") : `<p class="muted">—</p>`;
    /* My Data Sheet — earnings ledger (accruals carry Confirmed/Paid) */
    const accruals = d.accruals || [];
    $("dAccrualRows").innerHTML = accruals.length ? accruals.map(a =>
      `<div class="row"><span>${esc(p().dealWord)} · ${esc(String(a.accrued_at || "").slice(0, 10))}</span><span>${usd(a.amount_cents)} · ${esc(accrualPortalStatus(a))}</span></div>`).join("") : `<p class="muted">—</p>`;
    $("dSheetTotals").textContent = p().totalsLine(usd(owed), usd(d.totals.payable_cents), usd(d.totals.paid_cents));
    $("dPayoutRows").innerHTML = d.payouts.length ? d.payouts.map(x =>
      `<div class="row"><span>${esc(x.period_month)}</span><span>${usd(x.total_cents)} · ${esc(payoutPortalStatus(x))}</span></div>`).join("") : `<p class="muted">—</p>`;
    /* My Paperwork — now backed by the referrer's own vault
       (P2, Dec 3 2026): GET /api/affiliates/documents. The
       agreement line shows the filed agreement once legal issues
       it and the empty state until then — never a claimed
       "on file" without a document behind it. W-9 state still
       comes from affiliate.w9_on_file; no payment method is
       exposed by any API, so payment details stay not-on-file. */
    const vdocs = vault.documents || [];
    const agreement = vdocs.find(x => x.kind === "agreement");
    if (agreement) {
      $("dAgreement").innerHTML = `${esc(p().agreeOnFile(agreement.title, agreement.version))}
        ${agreement.accepted ? `<span class="badge">${esc(p().agreeAccepted(String(agreement.accepted.at).slice(0, 10)))}</span>`
          : `<button type="button" class="badge" data-docview="${esc(agreement.id)}">${esc(p().agreeOpen)}</button>`}
        ${docView && docView.id === agreement.id ? `<div class="card" style="margin-top:10px;white-space:pre-wrap;text-align:left">${esc(docView.body || "")}</div>
          ${agreement.accepted ? "" : `<button type="button" class="badge" data-docaccept="${esc(agreement.id)}">${esc(p().agreeAccept)}</button>`}` : ""}`;
    } else {
      $("dAgreement").textContent = p().agreeEmpty;
    }
    const docs = vdocs.map(x => ({ name: `${p().docRowKind[x.kind] || x.kind} — ${x.title}`, state: x.accepted ? p().agreeAccepted(String(x.accepted.at).slice(0, 10)) : (x.has_text ? "" : "") }));
    if (aff.w9_on_file) docs.push({ name: "W-9", state: p().w9OnFile });
    $("dDocRows").innerHTML = docs.length ? docs.map(n => `<div class="row"><span>${esc(n.name)}</span><span>${esc(n.state)}</span></div>`).join("") : `<p class="muted">${esc(p().docsEmpty)}</p>`;
    $("dW9State").textContent = aff.w9_on_file ? p().w9OnFile : p().w9Missing;
    $("dPayState").textContent = p().payStateNone;
  }

  $("suBtn").onclick = async () => {
    $("suErr").textContent = "";
    try {
      const r = await api("/api/affiliates/signup", { method: "POST", body: JSON.stringify({ name: $("suName").value, email: $("suEmail").value, password: $("suPass").value, code: $("suCode").value.trim() || undefined }) });
      // Phase E: with the approval switch on, no session is issued
      // yet — say so plainly instead of failing into the dashboard.
      if (r && r.pending) { $("suErr").textContent = p().pendingMsg; return; }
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
  $("dCopyCode").onclick = async () => { try { await navigator.clipboard.writeText($("dCodeBox").value); $("dCopyCode").textContent = t().affCopied; setTimeout(paint, 1200); } catch (e) { $("dCodeBox").select(); } };
  $("dShare").onclick = async () => {
    const url = $("dLink").value;
    if (navigator.share) { try { await navigator.share({ title: "Data Is Money", text: p().earnLine, url }); } catch (e) { /* user cancelled */ } }
    else { try { await navigator.clipboard.writeText(url); $("dShare").textContent = t().affCopied; setTimeout(paint, 1200); } catch (e) { $("dLink").select(); } }
  };
  $("dLogout").onclick = async () => { await api("/api/affiliates/logout", { method: "POST" }).catch(() => {}); location.reload(); };

  /* Paperwork vault actions (P2): view the issued agreement text,
     then accept it — the acceptance is recorded server-side with
     who/when/version, like the seller Agreement stage. */
  document.addEventListener("click", async e => {
    const view = e.target.closest("[data-docview]");
    const accept = e.target.closest("[data-docaccept]");
    if (view) {
      try { const r = await api("/api/affiliates/documents/" + encodeURIComponent(view.dataset.docview)); docView = r.document; await showDash(); } catch (x) { /* keep the current view */ }
    }
    if (accept) {
      accept.disabled = true;
      try { await api("/api/affiliates/documents/" + encodeURIComponent(accept.dataset.docaccept) + "/accept", { method: "POST", body: "{}" }); docView = null; await showDash(); }
      catch (x) { accept.disabled = false; }
    }
  });

  paint();
  api("/api/affiliates/me").then(m => { if (m.signedIn) showDash().catch(() => {}); }).catch(() => {});
})();
