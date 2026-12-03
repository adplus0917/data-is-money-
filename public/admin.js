/* ============================================================
   DATA Patrimonio — team panel (public/admin.html)
   Sign-in → submissions table with editable status, feedback inbox,
   pipeline explainer, engine settings + the kit's validation profiles,
   CSV/JSON export. Refreshes itself every 30 seconds.
   Server routes used: /api/admin/*  (all need the sign-in cookie)
   ============================================================ */
(() => {
const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const usd = n => "$" + Math.round(n).toLocaleString("en-US");
const kusd = n => n >= 1e6 ? "$" + (n / 1e6).toFixed(1).replace(/\.0$/, "") + "M" : "$" + Math.round(n / 1000) + "K";
let lang = (() => { try { return localStorage.getItem("dp.lang") || "en" } catch (e) { return "en" } })();
const L = () => T[lang];
const lab = (list, code) => { const r = O[list].find(x => x[0] === code); return r ? (lang === "es" ? r[2] : r[1]) : (code || "—"); };

const VAL = [
  { label: "A · 3 lowest-weight types", inp: { employees: "1to10", revenueBand: "2to5m", recordYears: "3to5", dataTypes: ["invoices", "quotes", "contracts"], format: "mixed", frequency: "static" }, exp: [21000, 49000], on: "point" },
  { label: "A · 3 types incl. email + accounting", inp: { employees: "1to10", revenueBand: "2to5m", recordYears: "3to5", dataTypes: ["invoices", "email", "accounting"], format: "mixed", frequency: "static" }, exp: [21000, 49000], on: "point" },
  { label: "B · Miguel's case", inp: { employees: "1to10", revenueBand: "5to10m", recordYears: "5to10", dataTypes: ["invoices", "quotes", "contracts", "email"], format: "mixed", frequency: "static" }, exp: [47000, 89000], on: "near" },
  { label: "C", inp: { employees: "26to50", revenueBand: "5to10m", recordYears: "5to10", dataTypes: ["invoices", "quotes", "contracts", "email", "accounting"], format: "digital_structured", frequency: "static" }, exp: [74000, 172000], on: "point" },
  { label: "D", inp: { employees: "51to75", revenueBand: "over20m", recordYears: "over10", dataTypes: ["invoices", "quotes", "contracts", "drawings", "photos", "email", "accounting"], format: "digital_structured", frequency: "ongoing" }, exp: [275000, 450000], on: "point" },
];

/* ---------- API ---------- */
const API = {
  async call(method, url, body) {
    const r = await fetch(url, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined, credentials: "same-origin" });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.error || "error"), { status: r.status });
    return j;
  },
  me() { return this.call("GET", "/api/admin/staff/me"); },
  login(email, password) { return this.call("POST", "/api/admin/staff/login", { email, password }); },
  logout() { return this.call("POST", "/api/admin/staff/logout").then(() => this.call("POST", "/api/admin/logout")).catch(() => {}); },
  submissions() { return this.call("GET", "/api/admin/submissions"); },
  feedback() { return this.call("GET", "/api/admin/feedback"); },
  chats() { return this.call("GET", "/api/admin/chats"); },
  contactMessages() { return this.call("GET", "/api/admin/contact-messages"); },
  bookings() { return this.call("GET", "/api/admin/bookings"); },
  leads() { return this.call("GET", "/api/admin/console/leads"); },
  affiliates() { return this.call("GET", "/api/admin/console/affiliates"); },
  affiliateDetail(id) { return this.call("GET", "/api/admin/console/affiliates/" + encodeURIComponent(id) + "/detail"); },
  affiliateCloseDeal(body) { return this.call("POST", "/api/admin/console/affiliates/deals", body); },
  affiliatePayout(body) { return this.call("POST", "/api/admin/console/affiliates/payouts", body); },
  affiliatePayoutPay(id) { return this.call("POST", "/api/admin/console/affiliates/payouts/" + encodeURIComponent(id) + "/pay", {}); },
  affiliateDeactivate(id) { return this.call("POST", "/api/admin/console/affiliates/" + encodeURIComponent(id) + "/deactivate", {}); },
  affiliateReactivate(id) { return this.call("POST", "/api/admin/console/affiliates/" + encodeURIComponent(id) + "/reactivate", {}); },
  sellerPipeline() { return this.call("GET", "/api/admin/seller-pipeline"); },
  sellerPipelineStatus(accountId, body) { return this.call("POST", "/api/admin/seller-pipeline/" + encodeURIComponent(accountId) + "/status", body); },
  affiliateDocuments(id) { return this.call("GET", "/api/admin/console/affiliates/" + encodeURIComponent(id) + "/documents"); },
  affiliateDocumentAdd(id, body) { return this.call("POST", "/api/admin/console/affiliates/" + encodeURIComponent(id) + "/documents", body); },
  approvals(state) { return this.call("GET", "/api/admin/approvals?state=" + encodeURIComponent(state || "pending")); },
  approvalDecide(kind, id, decision, body) { return this.call("POST", "/api/admin/approvals/" + encodeURIComponent(kind) + "/" + encodeURIComponent(id) + "/" + decision, body); },
  staffList() { return this.call("GET", "/api/admin/staff"); },
  setLead(id, patch) { return this.call("PATCH", "/api/admin/console/leads/" + encodeURIComponent(id), patch); },
  setStatus(folio, status) { return this.call("PATCH", "/api/admin/submissions/" + encodeURIComponent(folio), { status }); },
  setBookingStatus(id, status) { return this.call("PATCH", "/api/admin/bookings/" + encodeURIComponent(id), { status }); },
  zoomBooking(id) { return this.call("POST", "/api/admin/bookings/" + encodeURIComponent(id) + "/zoom"); },
};

let signedIn = false, rows = [], frows = [], crows = [], mrows = [], brows = [], lrows = [], srows = [], tab = "subs", timer = null, err = "", vaultOn = false;
let leadScoreFilter = "", leadSort = "score", crmTier = "", crmSort = "score";
let affrows = [], affDetail = null; // Affiliates tab (Idea #16): its own tab, never mixed into leads/CRM
let piperows = [], pipeDetail = null; // Pipeline tab (P1): board over the seller_pipeline API
let affDocs = []; // Paperwork vault rows for the open affiliate (P2)
let apprData = null; // Approvals tab (Phase E): { switch_on, state, items }
fetch("/api/config").then(r => r.json()).then(j => { vaultOn = !!j.vault; if (signedIn) render(); }).catch(() => {});

async function load() {
  try { [rows, frows, crows, mrows, brows, lrows, srows] = await Promise.all([API.submissions(), API.feedback(), API.chats(), API.contactMessages(), API.bookings(), API.leads(), API.staffList().catch(() => [])]); if (vaultOn && tab === "vault") await VAULT_TAB.load(); if (tab === "aff") { affrows = await API.affiliates().catch(() => []); if (affDetail) { affDetail = await API.affiliateDetail(affDetail.affiliate.id).catch(() => affDetail); affDocs = await API.affiliateDocuments(affDetail.affiliate.id).catch(() => []); } } if (tab === "pipe") { piperows = await API.sellerPipeline().catch(() => []); } if (tab === "appr") { apprData = await API.approvals("pending").catch(() => apprData); } err = ""; }
  catch (e) { if (e.status === 401) { signedIn = false; clearInterval(timer); } else err = L().netErr; }
  render();
}

function loginHTML() {
  const l = L();
  return `<div class="card" style="max-width:440px;margin:40px auto"><h2>${l.loginT}</h2><p class="sub">${l.loginS}</p>
   <form id="login"><div class="f" style="margin-top:16px"><label for="em">${l.em}</label><input id="em" type="email" autocomplete="username" required></div>
   <div class="f" style="margin-top:12px"><label for="pw">${l.pw}</label><input id="pw" type="password" autocomplete="current-password" required></div>
   <p class="err" id="err">${esc(err)}</p><div class="nav"><button class="btn go" type="submit">${l.signIn}</button></div></form></div>`;
}

function panelHTML() {
  const l = L();
  const dt = x => { const d = new Date(x); return isNaN(d) ? "—" : d.toLocaleString(lang === "es" ? "es-US" : "en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }); };
  const pipe = rows.filter(r => r.status !== "Pagado").reduce((s, r) => s + (+r.estimate_high || 0), 0);
  const tbs = [["subs", l.tabSubs], ["fb", l.tabFb], ["chats", l.tabChats], ["contact", l.tabContact], ["bookings", l.tabBookings], ["leads", l.tabLeads], ["crm", l.tabCRM], ["aff", l.admTabAff], ["pipe", l.admTabPipe], ["appr", l.admTabAppr], ...(vaultOn ? [["vault", VAULT_TAB.label(lang)]] : []), ["how", l.tabHow], ["eng", l.tabEng]].map(([k, t]) => `<button type="button" class="pill" data-tab="${k}" aria-pressed="${tab === k}">${t}</button>`).join("");
  let body = "";
  if (tab === "subs") body = `<div class="nav" style="margin:0 0 14px"><a class="btn" href="/api/admin/export.csv">${l.exCsv}</a><a class="btn" href="/api/admin/export.csv?table=feedback">CSV · ${l.tabFb}</a><a class="btn" href="/api/admin/export.json">${l.exJson}</a></div>` +
    (rows.length ? `<div class="scroll"><table class="stack"><thead><tr>${l.cols.map(c => `<th>${c}</th>`).join("")}</tr></thead><tbody>${rows.map(r => `<tr>
      <td style="white-space:nowrap"><b>${esc(r.folio)}</b></td><td>${dt(r.created_at)}</td><td>${esc(r.company_name)}<br><span class="sub">${esc(r.owner_name)}</span></td>
      <td>${esc(lab("sector", r.sector))}</td><td>${esc(lab("track", r.track))}</td><td class="n">${esc(usd(r.estimate_low) + " – " + usd(r.estimate_high))}</td><td>${esc(lab("tier", r.tier))}</td><td class="n">${esc(r.score)}</td>
      <td><select data-folio="${esc(r.folio)}" aria-label="Status ${esc(r.folio)}">${O.status.map(([s]) => `<option value="${esc(s)}" ${r.status === s ? "selected" : ""}>${esc(lab("status", s))}</option>`).join("")}</select></td>
      <td>${esc(r.email)}<br>${esc(r.phone)}</td>
      <td>${(r.samples || []).map(s => `<a href="/api/admin/samples/${encodeURIComponent(s.id)}">${esc(s.name)}</a>`).join("<br>")}</td></tr>`).join("")}</tbody></table></div>` : `<p class="sub">${l.empty}</p>`);
  if (tab === "fb") body = frows.length ? `<div class="scroll"><table class="stack"><thead><tr>${l.fcols.map(c => `<th>${c}</th>`).join("")}</tr></thead><tbody>${frows.map(f => `<tr><td style="white-space:nowrap">${dt(f.created_at)}</td><td>${f.step === "general" ? l.generalWord : +f.step === 7 ? l.resultWord : l.stepWord + " " + esc(f.step)}</td><td>${esc(f.folio || "—")}</td><td>${esc(f.comment)}</td></tr>`).join("")}</tbody></table></div>` : `<p class="sub">${l.fEmpty}</p>`;
  if (tab === "chats") body = crows.length ? `<div class="scroll"><table class="stack"><thead><tr>${l.chatCols.map(c => `<th>${c}</th>`).join("")}</tr></thead><tbody>${crows.map(s => `<tr><td style="white-space:nowrap"><b>#${esc(s.id)}</b></td><td>${dt(s.created_at)}</td><td>${esc(s.lang || "—")}</td><td>${(s.messages || []).map(m => `<div style="margin:0 0 8px"><b>${m.role === "visitor" ? "🧑" : "🤖"} ${esc(m.role)}${m.topic ? " · " + esc(m.topic) : ""}:</b> ${esc(m.text)}</div>`).join("")}</td></tr>`).join("")}</tbody></table></div>` : `<p class="sub">${l.chatEmpty}</p>`;
  if (tab === "contact") body = mrows.length ? `<div class="scroll"><table class="stack"><thead><tr>${l.contactCols.map(c => `<th>${c}</th>`).join("")}</tr></thead><tbody>${mrows.map(m => `<tr><td style="white-space:nowrap">${dt(m.created_at)}</td><td>${esc(m.name || "—")}</td><td>${esc(m.email)}</td><td>${esc(m.track ? lab("track", m.track) : "—")}</td><td>${esc(m.message)}</td></tr>`).join("")}</tbody></table></div>` : `<p class="sub">${l.contactEmpty}</p>`;
  if (tab === "bookings") {
    const bkDay = (date) => new Date(String(date).slice(0, 10) + "T12:00:00Z").toLocaleDateString(lang === "es" ? "es-US" : "en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });
    const zoomCell = bk => {
      const invitees = (bk.zoom_invitees && bk.zoom_invitees.length ? bk.zoom_invitees : ["gconcepcion@cpointehomes.com", "tkruse@cpointehomes.com", "migueladplus@gmail.com"]).join(", ");
      if (bk.zoom_status === "created" && bk.zoom_join_url) return `<a href="${esc(bk.zoom_join_url)}" target="_blank" rel="noopener">Zoom ✓</a><br><span class="sub">${esc(invitees)}</span>`;
      return `<button type="button" class="pill" data-bkzoom="${esc(bk.id)}">${l.bkZoomBtn}</button><br><span class="sub">${esc(lab("bkzoom", bk.zoom_status || "none"))} · ${esc(l.bkZoomFor)}</span>${bk.zoom_note ? `<br><span class="sub">${esc(bk.zoom_note)}</span>` : ""}`;
    };
    body = brows.length ? `<div class="scroll"><table class="stack"><thead><tr>${l.bkCols.map(c => `<th>${c}</th>`).join("")}</tr></thead><tbody>${brows.map(bk => { const p = bk.profile || {}; return `<tr>
      <td style="white-space:nowrap">${dt(bk.created_at)}</td>
      <td style="white-space:nowrap"><b>${esc(bkDay(bk.appt_date))}</b><br>${esc(bk.window === "morning" ? l.bkMorning : l.bkAfternoon)} ${esc(bk.window === "morning" ? l.bkMorningH : l.bkAfternoonH)}</td>
      <td>${esc(bk.name)}${bk.company_name ? `<br><span class="sub">${esc(bk.company_name)}</span>` : ""}${bk.folio ? `<br><span class="sub">${esc(bk.folio)}</span>` : ""}</td>
      <td>${esc(bk.email)}</td><td>${esc(bk.phone || "—")}</td>
      <td>${esc(lab("sector", p.sector))} · ${esc(lab("emp", p.employees))} · ${esc(lab("years", p.record_years))} · ${esc(lab("rev", p.revenue_band))}<br><span class="sub">${esc(lab("track", p.track || "compra_directa"))}</span></td>
      <td class="n">${p.estimate_low != null ? esc(usd(p.estimate_low) + " – " + usd(p.estimate_high)) : "—"}</td>
      <td><select data-bkstatus="${esc(bk.id)}" aria-label="Booking status">${O.bkstatus.map(([s]) => `<option value="${esc(s)}" ${bk.status === s ? "selected" : ""}>${esc(lab("bkstatus", s))}</option>`).join("")}</select></td>
      <td>${zoomCell(bk)}</td>
      <td>${esc(bk.note || "—")}</td></tr>`; }).join("")}</tbody></table></div>` : `<p class="sub">${l.bkEmpty}</p>`;
  }
  if (tab === "leads") {
    // CRM calling list (Nov 26 2026): qualifier leads from the site gate
    // and Meta instant forms. Status + assignee are caller-updatable;
    // "Unassigned" is the queue any caller claims from (claim itself is
    // done from a staff account in the console API). Lead score 1-10
    // (Nov 27 2026, Miguel's order): filter by tier, sort 10s first.
    const tierOk = (x, f) => f === "" || (f === "low" ? (x.lead_score ?? 0) <= 7 : x.lead_score === +f);
    const sortRows = (arr, mode) => arr.slice().sort((a, b) => mode === "date" ? new Date(b.created_at) - new Date(a.created_at) : ((b.lead_score ?? 0) - (a.lead_score ?? 0)) || (new Date(b.created_at) - new Date(a.created_at)));
    const tierOpts = cur => [["", l.crmAllScores], ["10", "10"], ["9", "9"], ["8", "8"], ["low", l.crmLow]].map(([v, t]) => `<option value="${v}" ${cur === v ? "selected" : ""}>${esc(t)}</option>`).join("");
    const sortOpts = cur => [["score", l.crmSortScore], ["date", l.crmSortDate]].map(([v, t]) => `<option value="${v}" ${cur === v ? "selected" : ""}>${esc(t)}</option>`).join("");
    const shown = sortRows(lrows.filter(x => tierOk(x, leadScoreFilter)), leadSort);
    const controls = `<div class="nav" style="margin:0 0 14px"><label>${esc(l.crmShow)} <select data-leadscorefilter aria-label="${esc(l.crmShow)}">${tierOpts(leadScoreFilter)}</select></label><label>${esc(l.crmSortL)} <select data-leadsort aria-label="${esc(l.crmSortL)}">${sortOpts(leadSort)}</select></label></div>`;
    body = controls + (shown.length ? `<div class="scroll"><table class="stack"><thead><tr>${l.leadCols.map(c => `<th>${c}</th>`).join("")}</tr></thead><tbody>${shown.map(x => `<tr>
      <td style="white-space:nowrap">${dt(x.created_at)}</td>
      <td class="n"><b>${esc(x.lead_score ?? "—")}</b></td>
      <td>${esc(x.name)}</td><td>${esc(x.company_name)}${x.affiliate_code ? `<br><span class="sub">ref · ${esc(x.affiliate_code)}</span>` : ""}</td><td>${esc(x.phone || "—")}</td><td>${esc(x.email)}</td>
      <td>${esc(lab("industry", x.industry))}</td><td>${esc(lab("authority", x.data_authority))}</td><td>${esc(lab("empband", x.employee_band))}</td><td>${esc(lab("yearsband", x.years_band))}</td><td>${esc(lab("position", x.position))}</td>
      <td>${esc(lab("leadsource", x.source))}</td>
      <td><select data-leadassign="${esc(x.id)}" aria-label="Assignee"><option value="" ${!x.assigned_to ? "selected" : ""}>${esc(l.leadUnassigned)}</option>${srows.map(s => `<option value="${esc(s.email)}" ${x.assigned_to === s.email ? "selected" : ""}>${esc(s.name || s.email)}</option>`).join("")}</select></td>
      <td><select data-leadstatus="${esc(x.id)}" aria-label="Lead status">${O.leadstatus.map(([s]) => `<option value="${esc(s)}" ${x.status === s ? "selected" : ""}>${esc(lab("leadstatus", s))}</option>`).join("")}</select></td></tr>`).join("")}</tbody></table></div>` : `<p class="sub">${l.leadEmpty}</p>`);
  }
  if (tab === "crm") {
    // CRM view (Nov 27 2026, Miguel's order): every screened lead - the
    // screening page and the homepage funnel land in the SAME leads
    // table - with its 1-10 score, folio, the worth it was shown and
    // its booking state. Default order: highest score first, so the
    // team works 10s, then 9s, then 8s. Internal only (panel login).
    const tierOkC = x => crmTier === "" || (crmTier === "low" ? (x.lead_score ?? 0) <= 7 : x.lead_score === +crmTier);
    const sortRowsC = arr => arr.slice().sort((a, b) => crmSort === "date" ? new Date(b.created_at) - new Date(a.created_at) : ((b.lead_score ?? 0) - (a.lead_score ?? 0)) || (new Date(b.created_at) - new Date(a.created_at)));
    const tierOptsC = [["", l.crmAllScores], ["10", "10"], ["9", "9"], ["8", "8"], ["low", l.crmLow]].map(([v, t]) => `<option value="${v}" ${crmTier === v ? "selected" : ""}>${esc(t)}</option>`).join("");
    const sortOptsC = [["score", l.crmSortScore], ["date", l.crmSortDate]].map(([v, t]) => `<option value="${v}" ${crmSort === v ? "selected" : ""}>${esc(t)}</option>`).join("");
    const bkDayC = date => new Date(String(date).slice(0, 10) + "T12:00:00Z").toLocaleDateString(lang === "es" ? "es-US" : "en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });
    const shownC = sortRowsC(lrows.filter(tierOkC));
    const controlsC = `<div class="nav" style="margin:0 0 14px"><label>${esc(l.crmShow)} <select data-crmtier aria-label="${esc(l.crmShow)}">${tierOptsC}</select></label><label>${esc(l.crmSortL)} <select data-crmsort aria-label="${esc(l.crmSortL)}">${sortOptsC}</select></label></div>`;
    body = controlsC + (shownC.length ? `<div class="scroll"><table class="stack"><thead><tr>${l.crmCols.map(c => `<th>${c}</th>`).join("")}</tr></thead><tbody>${shownC.map(x => { const c = x.crm || {}; return `<tr>
      <td class="n"><b>${esc(x.lead_score ?? "—")}</b></td>
      <td style="white-space:nowrap">${esc(c.folio || "—")}</td>
      <td>${esc(x.company_name)}${x.affiliate_code ? `<br><span class="sub">ref · ${esc(x.affiliate_code)}</span>` : ""}</td><td>${esc(x.name)}</td><td>${esc(x.phone || "—")}</td><td>${esc(x.email)}</td>
      <td>${esc(lab("industry", x.industry))}</td><td>${esc(lab("empband", x.employee_band))}</td><td>${esc(lab("yearsband", x.years_band))}</td>
      <td class="n">${c.worth_low != null ? esc(usd(c.worth_low) + " – " + usd(c.worth_high)) : "—"}</td>
      <td>${c.booked ? `${esc(l.crmBooked)} · ${esc(bkDayC(c.appt_date))} · ${esc(l.bkAfternoonH)}` : esc(l.crmNotBooked)}</td>
      <td style="white-space:nowrap">${dt(x.created_at)}</td></tr>`; }).join("")}</tbody></table></div>` : `<p class="sub">${l.crmEmpty}</p>`);
  }
  if (tab === "aff") {
    // Affiliates tab (Idea #16, Miguel's direction Nov 30 2026):
    // affiliates live HERE, in their own tab — not mixed into the
    // leads/CRM tabs. The list opens one affiliate's whole world:
    // code, link, stamped leads, closed deals, accruals, payouts.
    const mc = c => usd(Number(c || 0) / 100);
    if (!affDetail) {
      body = `<h3 style="font-size:20px">${esc(l.admAffTitle)}</h3>` + (affrows.length ? `<div class="scroll"><table class="stack"><thead><tr>${l.admAffCols.map(c => `<th>${c}</th>`).join("")}</tr></thead><tbody>${affrows.map(a => `<tr${a.active === false ? ` style="opacity:.55"` : ""}>
        <td><button type="button" class="pill" data-affopen="${esc(a.id)}"><b>${esc(a.code)}</b></button>${a.active === false ? `<br><span class="sub">${esc(l.admAffDeactivated)}</span>` : ""}</td><td>${esc(a.name)}</td><td>${esc(a.email)}</td>
        <td class="n">${esc(a.leads_count ?? 0)}</td><td class="n">${esc(a.closed_deals ?? 0)}</td>
        <td class="n">${esc(mc(a.accrued_cents))}</td><td class="n">${esc(mc(a.payable_cents))}</td><td class="n">${esc(mc(a.paid_cents))}</td>
        <td style="white-space:nowrap">${dt(a.created_at)}</td></tr>`).join("")}</tbody></table></div>` : `<p class="sub">${l.admAffEmpty}</p>`);
    } else {
      const a = affDetail.affiliate, T = affDetail.totals || {};
      const leadOpts = affDetail.leads.map(x => `<option value="${esc(x.id)}">${esc(x.company_name || x.name)} · ${dt(x.created_at)}</option>`).join("");
      body = `<div class="nav" style="margin:0 0 14px"><button type="button" class="pill" data-affback>${esc(l.admAffBack)}</button>${a.active === false ? `<span class="pill">${esc(l.admAffDeactivated)}</span><button type="button" class="pill" data-affreact="${esc(a.id)}">${esc(l.admAffReactivate)}</button>` : `<button type="button" class="pill" data-affdeact="${esc(a.id)}">${esc(l.admAffDeactivate)}</button>`}</div>
      <h3 style="font-size:20px">${esc(a.name)} · <span style="color:var(--gold,#c9a227)">${esc(a.code)}</span></h3>
      <p class="sub">${esc(a.email)} · ${esc(affDetail.link)}</p>
      <div class="kpis"><div><b>${esc(T.leads_count ?? 0)}</b><span>${esc(l.affLeads)}</span></div><div><b>${esc(T.closed_deals ?? 0)}</b><span>${esc(l.affClosed)}</span></div><div><b>${esc(mc(T.accrued_cents))}</b><span>${esc(l.affAccrued)}</span></div><div><b>${esc(mc(T.payable_cents))}</b><span>${esc(l.affPayable)}</span></div><div><b>${esc(mc(T.paid_cents))}</b><span>${esc(l.affPaid)}</span></div></div>
      <h3>${esc(l.admAffLeads)}</h3>` + (affDetail.leads.length ? `<div class="scroll"><table class="stack"><thead><tr><th>${esc(l.leadCols[0])}</th><th>${esc(l.leadCols[3])}</th><th>${esc(l.leadCols[2])}</th><th>${esc(l.leadCols[13])}</th></tr></thead><tbody>${affDetail.leads.map(x => `<tr><td style="white-space:nowrap">${dt(x.created_at)}</td><td>${esc(x.company_name)}</td><td>${esc(x.name)}</td><td>${esc(x.status)}</td></tr>`).join("")}</tbody></table></div>` : `<p class="sub">${l.admAffNoLeads}</p>`) + `
      <h3>${esc(l.admAffDeals)}</h3>` + (affDetail.deals.length ? `<div class="scroll"><table class="stack"><thead><tr><th>${esc(l.admAffGross)}</th><th>${esc(l.admAffSeller)}</th><th>${esc(l.admAffData)}</th><th>${esc(l.admAffCut)}</th><th>${esc(l.admAffNet)}</th></tr></thead><tbody>${affDetail.deals.map(d => `<tr><td class="n">${esc(mc(d.gross_cents))}</td><td class="n">${esc(mc(d.seller_cents))}</td><td class="n">${esc(mc(d.data_share_cents))}</td><td class="n">${esc(mc(d.affiliate_cents))}</td><td class="n">${esc(mc(d.data_net_cents))}</td></tr>`).join("")}</tbody></table></div>` : `<p class="sub">${l.admAffNoDeals}</p>`) + `
      <form id="affClose" class="card" style="margin-top:14px"><h3>${esc(l.admAffClose)}</h3>
        <div class="f"><label>${esc(l.admAffLeads)}</label><select id="affLeadSel">${leadOpts}</select></div>
        <div class="f"><label>${esc(l.admAffAmount)}</label><input id="affAmt" type="number" min="1" step="0.01" required></div>
        <div class="f"><label>${esc(l.admAffPaidAt)}</label><input id="affPaidAt" type="date"></div>
        <div class="f"><label>${esc(l.admAffNote)}</label><input id="affNote"></div>
        <div class="nav"><button class="btn go" type="submit">${esc(l.admAffCloseBtn)}</button></div></form>
      <h3>${esc(l.admAffPayouts)}</h3>` + (affDetail.payouts.length ? `<div class="scroll"><table class="stack"><tbody>${affDetail.payouts.map(p => `<tr><td>${esc(p.period_month)}</td><td class="n">${esc(mc(p.total_cents))}</td><td>${esc(p.status)}</td><td>${p.status === "pending" ? `<button type="button" class="pill" data-affpay="${esc(p.id)}">${esc(l.admAffPayBtn)}</button>` : ""}</td></tr>`).join("")}</tbody></table></div>` : `<p class="sub">—</p>`) + `
      <form id="affPayout" class="card" style="margin-top:14px"><div class="f"><label>${esc(l.admAffPayoutMonth)}</label><input id="affMonth" placeholder="YYYY-MM" required></div>
        <div class="nav"><button class="btn go" type="submit">${esc(l.admAffPayoutBtn)}</button></div></form>` + `
      <h3>${esc(l.admAffDocs)}</h3>` + (affDocs.length ? `<div class="scroll"><table class="stack"><tbody>${affDocs.map(d => `<tr><td>${esc(d.kind)}</td><td>${esc(d.title)}${d.version ? ` · ${esc(d.version)}` : ""}</td><td>${esc(d.accepted ? `${l.admAffDocAccepted} ${dt(d.accepted.at)}` : "—")}</td><td style="white-space:nowrap">${dt(d.created_at)}</td></tr>`).join("")}</tbody></table></div>` : `<p class="sub">${l.admAffDocsEmpty}</p>`) + `
      <form id="affDocAdd" class="card" style="margin-top:14px"><h3>${esc(l.admAffDocAdd)}</h3>
        <div class="f"><label>${esc(l.admAffDocKind)}</label><select id="affDocKind"><option value="agreement">agreement</option><option value="tax">tax</option><option value="payment">payment</option><option value="other">other</option></select></div>
        <div class="f"><label>${esc(l.admAffDocTitle)}</label><input id="affDocTitle" required></div>
        <div class="f"><label>${esc(l.admAffDocVersion)}</label><input id="affDocVersion"></div>
        <div class="f"><label>${esc(l.admAffDocNote)}</label><input id="affDocNote"></div>
        <div class="f"><label>${esc(l.admAffDocBody)}</label><textarea id="affDocBody" rows="8"></textarea></div>
        <div class="nav"><button class="btn go" type="submit">${esc(l.admAffDocAdd)}</button></div></form>`;
    }
  }
  if (tab === "pipe") {
    // Pipeline board (P1, roadmap 03 §1): one row per seller, the
    // six stages exactly as computeStages() reports them — the
    // same states the seller's own dashboard shows. Clicking a
    // row opens the status form that drives Extraction/Payout
    // through the existing endpoint; saving queues the seller's
    // "Your file has moved" email server-side.
    const chip = s => s.state === "done" ? `<span class="pill" style="border-color:var(--gold,#c9a227)">${esc(l.admPipeDone)}</span>`
      : s.state === "current" ? `<span class="pill" aria-pressed="true">${esc(l.admPipeCurrent)}</span>`
      : `<span class="pill" style="opacity:.55">${esc(l.admPipeLocked)}</span>`;
    if (!pipeDetail) {
      body = `<h3 style="font-size:20px">${esc(l.admPipeTitle)}</h3>` + (piperows.length ? `<div class="scroll"><table class="stack"><thead><tr>${[l.admPipeCols[0], l.admPipeCols[1], l.admPipeCols[2], ...l.admPipeStages, l.admPipeCols[3]].map(c => `<th>${c}</th>`).join("")}</tr></thead><tbody>${piperows.map(r => `<tr>
        <td><button type="button" class="pill" data-pipeopen="${esc(r.account_id)}"><b>${esc(r.name || "—")}</b></button></td><td>${esc(r.email || "")}</td><td>${esc(r.ref_code || "—")}</td>
        ${r.stages.map(s => `<td>${chip(s)}</td>`).join("")}
        <td style="white-space:nowrap">${dt(r.updated_at)}</td></tr>`).join("")}</tbody></table></div>` : `<p class="sub">${l.admPipeEmpty}</p>`);
    } else {
      const r = pipeDetail;
      body = `<div class="nav" style="margin:0 0 14px"><button type="button" class="pill" data-pipeback>${esc(l.admAffBack)}</button></div>
      <h3 style="font-size:20px">${esc(r.name || "—")} · <span style="color:var(--gold,#c9a227)">${esc(r.email || "")}</span></h3>
      <p class="sub">${r.stages.map(s => `${esc(s.label)}: ${esc(s.state)}${s.reason ? ` (${esc(s.reason)})` : ""}`).join(" · ")}</p>
      <form id="pipeStatus" class="card" style="margin-top:14px"><h3>${esc(l.admPipeTitle)}</h3>
        <div class="f"><label>${esc(l.admPipeExtStatus)}</label><input id="pipeExtStatus"></div>
        <div class="f"><label>${esc(l.admPipeExtNote)}</label><input id="pipeExtNote"></div>
        <div class="f"><label>${esc(l.admPipePayStatus)}</label><input id="pipePayStatus"></div>
        <div class="f"><label>${esc(l.admPipePayNote)}</label><input id="pipePayNote"></div>
        <div class="nav"><button class="btn go" type="submit">${esc(l.admPipeSave)}</button></div></form>`;
    }
  }
  if (tab === "appr") {
    // Approvals queue (Phase E): pending seller + referrer signups.
    // Decisions are admin-role on the server and email the person
    // from hola@; the switch state is shown honestly either way.
    const d = apprData || { switch_on: false, items: [] };
    body = `<h3 style="font-size:20px">${esc(l.admApprTitle)}</h3>
    <p class="sub">${esc(d.switch_on ? l.admApprOn : l.admApprOff)}</p>` + (d.items.length ? `<div class="scroll"><table class="stack"><thead><tr>${l.admApprCols.map(c => `<th>${c}</th>`).join("")}<th></th></tr></thead><tbody>${d.items.map(a => `<tr>
      <td>${esc(a.kind_label || a.kind)}</td><td>${esc(a.name || "")}</td><td>${esc(a.email || "")}</td><td style="white-space:nowrap">${dt(a.approval_requested_at)}</td>
      <td><input data-apprnote="${esc(a.kind)}:${esc(a.id)}" placeholder="${esc(l.admApprNote)}" maxlength="500">
      <button type="button" class="pill" data-apprapprove="${esc(a.kind)}:${esc(a.id)}">${esc(l.admApprApprove)}</button>
      <button type="button" class="pill" data-apprdecline="${esc(a.kind)}:${esc(a.id)}">${esc(l.admApprDecline)}</button></td></tr>`).join("")}</tbody></table></div>` : `<p class="sub">${l.admApprEmpty}</p>`);
  }
  if (tab === "vault") body = VAULT_TAB.render(lang);
  if (tab === "how") body = `<h3 style="font-size:20px">${l.pipeT}</h3><div class="hg">${l.pipe.map((h, n) => `<div><i>${n + 1}</i><h3>${h[0]}</h3><p>${h[1]}</p></div>`).join("")}</div>`;
  if (tab === "eng") {
    const g = (name, obj, list, money) => `<tr><th colspan="2">${name}</th></tr>` + Object.entries(obj).map(([k, v]) => `<tr><td>${esc(lab(list, k))}</td><td class="n">${money ? usd(v) : "× " + v.toFixed(2)}</td></tr>`).join("");
    const vr = VAL.map(p => {
      const v = valueDataset(p.inp);
      const ok = p.on === "near" ? (v.low >= p.exp[0] * 0.95 && v.high <= p.exp[1] * 1.05) : (v.point >= p.exp[0] && v.point <= p.exp[1]);
      const inp = `${lab("emp", p.inp.employees)} · ${lab("rev", p.inp.revenueBand)} · ${lab("years", p.inp.recordYears)} · ${p.inp.dataTypes.map(t => lab("types", t)).join(", ")} · ${lab("fmt", p.inp.format)} · ${lab("freq", p.inp.frequency)}`;
      return `<tr><td><b>${esc(p.label)}</b></td><td>${esc(inp)}</td><td class="n">${usd(v.point)}</td><td class="n">${usd(v.low)} – ${usd(v.high)}</td><td>${esc(lab("tier", v.tier))}</td><td class="n">${v.score}</td><td class="n">${kusd(p.exp[0])} – ${kusd(p.exp[1])}</td><td class="${ok ? "pass" : "miss"}">${ok ? l.pass : l.miss}</td></tr>`;
    }).join("");
    body = `<h3 style="font-size:20px">${l.valT}</h3><div class="scroll"><table class="stack"><thead><tr>${l.vcols.map(c => `<th>${c}</th>`).join("")}</tr></thead><tbody>${vr}</tbody></table></div><p class="note">${l.valNote}</p>
     <h3 style="font-size:20px;margin-top:28px">${l.engT}</h3><div class="scroll" style="max-width:560px"><table><tbody>${g(l.fl.base, CONFIG.revenueBase, "rev", true)}${g(l.fl.fYears, CONFIG.recordYearsFactor, "years")}${g(l.fl.fEmployees, CONFIG.employeesFactor, "emp")}${g(l.fl.fFormat, CONFIG.formatFactor, "fmt")}${g(l.fl.fFrequency, CONFIG.frequencyFactor, "freq")}
     <tr><th colspan="2">${l.fl.fTypes}</th></tr>${Object.entries(CONFIG.dataTypeWeight).map(([k, w]) => `<tr><td>${esc(lab("types", k))}</td><td class="n">${w} pt</td></tr>`).join("")}<tr><td>0.75 + (pts ÷ 9) × 0.50, max 1.25</td><td></td></tr>
     <tr><th colspan="2">${l.tierL}</th></tr>${CONFIG.tiers.map(t => `<tr><td>${esc(lab("tier", t.name))}</td><td class="n">${t.max === Infinity ? "> $200,000" : "≤ " + usd(t.max)}</td></tr>`).join("")}</tbody></table></div>`;
  }
  return `<div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap"><div><h2>${l.adT}</h2><p class="sub">${l.adSub}</p></div>
    <div style="margin-left:auto;display:flex;gap:8px"><a class="pill" href="/">${l.backFunnel}</a><button class="pill" type="button" id="logout">${l.logout}</button></div></div>
   ${err ? `<p class="err">${esc(err)}</p>` : ""}
   <div class="kpis"><div><b>${rows.length}</b><span>${l.k1}</span></div><div><b>${kusd(pipe)}</b><span>${l.k2}</span></div><div><b>${rows.filter(r => r.status === "Nuevo" || r.status === "Muestra recibida").length}</b><span>${l.k3}</span></div><div><b>${frows.length}</b><span>${l.k4}</span></div><div><b>${brows.length}</b><span>${l.k5}</span></div></div>
   <div class="tabs" role="group">${tbs}</div>${body}`;
}

function render() {
  const l = L();
  document.documentElement.lang = lang;
  document.querySelectorAll("[data-lang]").forEach(b => b.setAttribute("aria-pressed", b.dataset.lang === lang));
  $("tag").textContent = l.tag; $("foot").textContent = l.foot;
  $("adminView").innerHTML = signedIn ? panelHTML() : loginHTML();
}

/* stacked table labels on phones */
new MutationObserver(() => { for (const c of document.querySelectorAll(".stack td:not([data-l])")) { let i = 0, p = c; while ((p = p.previousElementSibling)) i += p.colSpan; c.dataset.l = c.closest("table").rows[0].cells[i]?.textContent || ""; } }).observe(document.body, { childList: true, subtree: true });

document.addEventListener("click", async e => {
  const b = e.target.closest("button"); if (!b) return;
  if (b.dataset.lang) { lang = b.dataset.lang; try { localStorage.setItem("dp.lang", lang) } catch (x) {} render(); return; }
  if (b.dataset.tab) { tab = b.dataset.tab; render(); if (tab === "vault") { await VAULT_TAB.load(); render(); } if (tab === "aff" || tab === "pipe" || tab === "appr") { await load(); } return; }
  if (b.dataset.affopen) { try { affDetail = await API.affiliateDetail(b.dataset.affopen); affDocs = affDetail ? await API.affiliateDocuments(affDetail.affiliate.id).catch(() => []) : []; } catch (x) { err = L().netErr; } render(); return; }
  if (b.dataset.affback !== undefined) { affDetail = null; await load(); return; }
  if (b.dataset.pipeopen) { pipeDetail = piperows.find(r => r.account_id === b.dataset.pipeopen) || null; render(); return; }
  if (b.dataset.pipeback !== undefined) { pipeDetail = null; await load(); return; }
  if (b.dataset.apprapprove || b.dataset.apprdecline) { const [kind, id] = (b.dataset.apprapprove || b.dataset.apprdecline).split(/:(.+)/).filter(Boolean); const note = (document.querySelector(`[data-apprnote="${kind}:${id}"]`) || {}).value || undefined; b.disabled = true; try { await API.approvalDecide(kind, id, b.dataset.apprapprove ? "approve" : "decline", { note }); await load(); } catch (x) { err = L().netErr; render(); } return; }
  if (b.dataset.affpay) { b.disabled = true; try { await API.affiliatePayoutPay(b.dataset.affpay); await load(); } catch (x) { err = L().netErr; render(); } return; }
  if (b.dataset.affdeact) { b.disabled = true; try { await API.affiliateDeactivate(b.dataset.affdeact); await load(); } catch (x) { err = L().netErr; render(); } return; }
  if (b.dataset.affreact) { b.disabled = true; try { await API.affiliateReactivate(b.dataset.affreact); await load(); } catch (x) { err = L().netErr; render(); } return; }
  if (b.dataset.bkzoom) { b.disabled = true; try { await API.zoomBooking(b.dataset.bkzoom); await load(); } catch (x) { err = L().netErr; render(); } return; }
  if (tab === "vault" && await VAULT_TAB.handle(e, lang)) { render(); return; }
  if (b.id === "logout") { await API.logout().catch(() => {}); signedIn = false; clearInterval(timer); render(); }
});
document.addEventListener("submit", async e => {
  if (tab === "vault" && e.target.id !== "login") { e.preventDefault(); if (await VAULT_TAB.handle(e, lang)) render(); return; }
  if (e.target.id === "affClose" || e.target.id === "affPayout") {
    e.preventDefault();
    try {
      if (e.target.id === "affClose") await API.affiliateCloseDeal({ lead_id: Number($("affLeadSel").value), amount: Number($("affAmt").value), paid_at: $("affPaidAt").value || undefined, note: $("affNote").value || undefined });
      else await API.affiliatePayout({ affiliate_id: affDetail.affiliate.id, month: $("affMonth").value.trim() });
      err = ""; await load();
    } catch (x) { err = x.message || L().netErr; render(); }
    return;
  }
  if (e.target.id === "pipeStatus") {
    e.preventDefault();
    const ext = { status: $("pipeExtStatus").value.trim(), note: $("pipeExtNote").value.trim() };
    const pay = { status: $("pipePayStatus").value.trim(), note: $("pipePayNote").value.trim() };
    const body = {}; if (ext.status || ext.note) body.extraction = ext; if (pay.status || pay.note) body.payout = pay;
    try { await API.sellerPipelineStatus(pipeDetail.account_id, body); err = L().admPipeSaved; pipeDetail = null; await load(); }
    catch (x) { err = x.message || L().netErr; render(); }
    return;
  }
  if (e.target.id === "affDocAdd") {
    e.preventDefault();
    const docBody = $("affDocBody").value;
    try { await API.affiliateDocumentAdd(affDetail.affiliate.id, { kind: $("affDocKind").value, title: $("affDocTitle").value.trim(), version: $("affDocVersion").value.trim() || undefined, note: $("affDocNote").value.trim() || undefined, body: docBody ? docBody : undefined }); err = ""; await load(); }
    catch (x) { err = x.message || L().netErr; render(); }
    return;
  }
  if (e.target.id !== "login") return;
  e.preventDefault();
  try { await API.login($("em").value, $("pw").value); signedIn = true; err = ""; await load(); timer = setInterval(load, 30000); }
  catch (x) { err = x.status === 401 || x.status === 429 ? L().badPw : x.message; render(); }
});
document.addEventListener("change", async e => {
  const s = e.target;
  if (s.tagName === "SELECT" && (s.dataset.leadscorefilter !== undefined || s.dataset.leadsort !== undefined || s.dataset.crmtier !== undefined || s.dataset.crmsort !== undefined)) {
    if (s.dataset.leadscorefilter !== undefined) leadScoreFilter = s.value;
    if (s.dataset.leadsort !== undefined) leadSort = s.value;
    if (s.dataset.crmtier !== undefined) crmTier = s.value;
    if (s.dataset.crmsort !== undefined) crmSort = s.value;
    render(); return;
  }
  if ((s.dataset.leadstatus || s.dataset.leadassign) && s.tagName === "SELECT") {
    const id = s.dataset.leadstatus || s.dataset.leadassign;
    const patch = s.dataset.leadstatus ? { status: s.value } : { assigned_to: s.value || null };
    s.disabled = true;
    try { await API.setLead(id, patch); const r = lrows.find(x => String(x.id) === String(id)); if (r) Object.assign(r, patch); }
    catch (x) { err = x.message && x.status === 400 ? x.message : L().netErr; }
    s.disabled = false; render(); return;
  }
  if (s.dataset.bkstatus && s.tagName === "SELECT") {
    s.disabled = true;
    try { await API.setBookingStatus(s.dataset.bkstatus, s.value); const r = brows.find(x => String(x.id) === String(s.dataset.bkstatus)); if (r) r.status = s.value; }
    catch (x) { err = L().netErr; }
    s.disabled = false; render(); return;
  }
  if (!s.dataset.folio || s.tagName !== "SELECT") return;
  s.disabled = true;
  try { await API.setStatus(s.dataset.folio, s.value); const r = rows.find(x => x.folio === s.dataset.folio); if (r) r.status = s.value; }
  catch (x) { err = L().netErr; }
  s.disabled = false; render();
});

(async () => {
  try { signedIn = (await API.me()).signedIn; } catch (e) { signedIn = false; }
  render();
  if (signedIn) { await load(); timer = setInterval(load, 30000); }
})();
})();
