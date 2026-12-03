// ============================================================
// Customer login page (/login) — Dec 2 2026, Miguel's order.
// Sign-in + create account + forgot password over TWO channels:
// a reset link by email, or a 6-digit code by text message to the
// phone on file. All copy comes from the site's T dictionary
// (public/i18n.js, cust* keys) and follows the site's language
// system: ?lang= wins, then the dp.lang the main site stores,
// then the browser. Nothing here touches staff/affiliate/worker
// sessions — the customer cookie is its own (dp_customer).
// ============================================================
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  let lang = params.get("lang") || localStorage.getItem("dp.lang") || ((navigator.language || "en").startsWith("es") ? "es" : "en");
  const t = () => T[lang] || T.en;

  async function api(method, url, body) {
    const r = await fetch(url, {
      method, headers: { "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(j.error || ("HTTP " + r.status)); e.code = j.error_code; e.status = r.status; throw e; }
    return j;
  }

  function paint() {
    document.documentElement.lang = lang;
    document.querySelectorAll("[data-i]").forEach(el => { const v = t()[el.dataset.i]; if (typeof v === "string") el.textContent = v; });
    $("tag").textContent = t().tag;
  }
  function setLang(l) { lang = l; localStorage.setItem("dp.lang", l); paint(); }
  $("langEn").onclick = () => setLang("en");
  $("langEs").onclick = () => setLang("es");

  function showDash(d) {
    $("authCard").classList.add("hidden");
    $("forgotCard").classList.add("hidden");
    $("dash").classList.remove("hidden");
    $("dName").textContent = d.customer.name || d.customer.email;
    const rows = [];
    const kv = (k, v) => `<div class="kv"><span>${k}</span><b>${v}</b></div>`;
    const esc = s => String(s == null ? "" : s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
    if (d.submission) {
      rows.push(kv(t().custFolio, esc(d.submission.folio)));
      rows.push(kv(t().custStatus, esc(d.submission.status)));
      if (d.submission.company_name) rows.push(kv(t().custCompany, esc(d.submission.company_name)));
    }
    if (d.lead) rows.push(kv(t().custLead, esc(d.lead.status) + (d.lead.company_name ? " — " + esc(d.lead.company_name) : "")));
    if (d.booking) rows.push(kv(t().custBooking, esc(d.booking.appt_date) + (d.booking.window ? " " + esc(d.booking.window) : "") + " — " + esc(d.booking.status)));
    $("dRows").innerHTML = rows.join("");
    $("dNone").textContent = rows.length ? "" : t().custNone;
    $("dStart").href = "/screen?lang=" + lang;
  }
  async function refresh() {
    try {
      const me = await api("GET", "/api/customers/me");
      if (me.signedIn) { showDash(await api("GET", "/api/customers/dashboard")); return; }
    } catch { /* stay on the sign-in form */ }
    $("dash").classList.add("hidden");
    $("authCard").classList.remove("hidden");
  }

  /* ---- sign in / sign up ---- */
  $("liBtn").onclick = async () => {
    $("liErr").textContent = "";
    try {
      await api("POST", "/api/customers/login", { email: $("liEmail").value, password: $("liPass").value });
      refresh();
    } catch (e) { $("liErr").textContent = e.message || t().custErrGeneric; }
  };
  $("suBtn").onclick = async () => {
    $("suErr").textContent = "";
    try {
      const r = await api("POST", "/api/customers/signup", { name: $("suName").value, email: $("suEmail").value, phone: $("suPhone").value, password: $("suPass").value });
      // Phase E: with the approval switch on, no session is issued
      // yet — say so plainly instead of failing into the dashboard.
      if (r && r.pending) { $("suErr").textContent = lang === "es"
        ? "Solicitud recibida. Una persona del equipo de DATA revisa cada cuenta nueva — te escribiremos desde hola@dataismoney.ai en cuanto la tuya quede aprobada."
        : "Request received. A person on the DATA team reviews every new account — we'll email you from hola@dataismoney.ai as soon as yours is approved."; return; }
      refresh();
    } catch (e) { $("suErr").textContent = e.message || t().custErrGeneric; }
  };
  $("toSignup").onclick = e => { e.preventDefault(); $("loginBox").classList.add("hidden"); $("signupBox").classList.remove("hidden"); };
  $("toLogin").onclick = e => { e.preventDefault(); $("signupBox").classList.add("hidden"); $("loginBox").classList.remove("hidden"); };
  $("dLogout").onclick = async () => { await api("POST", "/api/customers/logout").catch(() => {}); location.reload(); };

  /* ---- forgot password: two channels ---- */
  $("toForgot").onclick = e => {
    e.preventDefault();
    $("fgEmail").value = $("liEmail").value;
    $("authCard").classList.add("hidden");
    $("forgotCard").classList.remove("hidden");
  };
  $("fgBack").onclick = e => {
    e.preventDefault();
    $("forgotCard").classList.add("hidden");
    $("authCard").classList.remove("hidden");
    $("loginBox").classList.remove("hidden");
  };
  async function startRecovery(channel) {
    $("fgErr").textContent = ""; $("fgOk").textContent = ""; $("fgCodeErr").textContent = "";
    try {
      const r = await api("POST", "/api/customers/recovery/start", { email: $("fgEmail").value, channel, lang });
      if (channel === "email") {
        $("fgOk").textContent = t().custSentEmail;
        $("codeBox").classList.add("hidden");
      } else {
        $("fgOk").textContent = t().custSentSms(r.phone_hint || "•••") + (r.dev_code ? ` [dev code: ${r.dev_code}]` : "");
        $("codeBox").classList.remove("hidden");
      }
    } catch (e) { $("fgErr").textContent = e.message || t().custErrGeneric; }
  }
  $("fgEmailBtn").onclick = () => startRecovery("email");
  $("fgSmsBtn").onclick = () => startRecovery("sms");
  $("fgResetBtn").onclick = async () => {
    $("fgCodeErr").textContent = "";
    try {
      await api("POST", "/api/customers/recovery/reset-code", { email: $("fgEmail").value, code: $("fgCode").value, password: $("fgPass").value });
      refresh();
    } catch (e) { $("fgCodeErr").textContent = e.code === "recovery_code_mismatch" ? t().custCodeErr : (e.message || t().custErrGeneric); }
  };

  paint();
  refresh();
})();
