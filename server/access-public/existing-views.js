/* ============================================================
   DATA IS MONEY — Team Panel: the panel's existing screens.
   Loaded BEFORE panel.js; registers window.EXISTING_VIEWS so the
   shell renders the legacy tabs (Submissions · Leads · CRM ·
   Appointments · Feedback · Chats · Messages · Vault) inside the
   panel, calling the same /api/admin/* endpoints the legacy
   console uses. The access bridge lane-checks every one of those
   routes server-side for module sessions — a lane that doesn't
   own a tab gets the server's 403 here, never the data.
   ============================================================ */
(() => {
const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const when = d => d ? new Date(d).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "—";
const usd = n => n == null ? "—" : "$" + Math.round(+n).toLocaleString("en-US");
const mb = n => n == null ? "—" : n >= 1073741824 ? (n / 1073741824).toFixed(2) + " GB" : (n / 1048576).toFixed(1) + " MB";
const bkDay = date => date ? new Date(String(date).slice(0, 10) + "T12:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }) : "—";

/* label maps — the engine's codes → English (same lists as public/i18n.js) */
const MAPS = {
  sector: { gc: "General construction", stucco: "Stucco", paint: "Painting", roof: "Roofing", elec: "Electrical", plumb: "Plumbing", hvac: "HVAC", remodel: "Remodeling", realestate: "Real-estate development", mfg: "Manufacturing", transport: "Transport & logistics", health: "Health", legal: "Legal", accounting: "Accounting", restaurant: "Restaurants", retail: "Retail", services: "Professional services", tech: "Technology", agri: "Agriculture", other: "Other" },
  years: { under3: "Less than 3", "3to5": "3–5", "5to10": "5–10", over10: "More than 10" },
  emp: { "1to10": "1–10", "11to25": "11–25", "26to50": "26–50", "51to75": "51–75", over75: "More than 75" },
  rev: { under2m: "Under $2M", "2to5m": "$2M – $5M", "5to10m": "$5M – $10M", "10to20m": "$10M – $20M", over20m: "Over $20M" },
  track: { compra_directa: "Direct purchase with exclusivity" },
  tier: { Bronce: "Bronze", Plata: "Silver", Oro: "Gold", Platino: "Platinum" },
  bkzoom: { none: "Not created", queued: "Queued", created: "Created", failed: "Failed" },
  industry: { construction_trades: "Construction & Trades", accounting: "Accounting", legal: "Legal", realestate: "Real Estate", tech_software: "Technology & Software", finance_banking: "Finance & Banking", insurance: "Insurance", professional_services: "Professional Services", marketing_media: "Marketing / Advertising / Media", healthcare: "Healthcare", manufacturing: "Manufacturing", other: "Other" },
  authority: { can_approve: "I can approve", partner_signoff: "Need partner sign-off" },
  empband: { under20: "Under 20", "20to50": "20–50", "51to150": "51–150", "151to500": "151–500", over500: "500+" },
  yearsband: { y0to3: "0–3 years", y4to6: "4–6 years", y7to10: "7–10 years", y11to14: "11–14 years", y15plus: "15+ years" },
  position: { founder: "Founder", owner: "Owner", president: "President", ceo: "CEO", board: "Board Member", csuite: "C-Suite", other: "Other" },
  leadsource: { site_gate: "Website", meta_instant_form: "Meta ad form", manual: "Manual" },
};
const lab = (list, code) => code == null || code === "" ? "—" : (MAPS[list] && MAPS[list][code]) || code;
const SUB_STATUS = [["Nuevo", "New"], ["Contactado", "Contacted"], ["Papel enviado", "Paper sent"], ["Firmado", "Signed"], ["Muestra recibida", "Sample received"], ["Verificado", "Verified"], ["Pagado", "Paid"], ["En el vault", "In the vault"]];
const BK_STATUS = [["pending", "Pending"], ["confirmed", "Confirmed"], ["done", "Done"]];
const LEAD_STATUS = [["new", "New"], ["called", "Called"], ["booked", "Booked"], ["not_interested", "Not interested"]];

async function api(method, url, body) {
  const r = await fetch(url, { method, credentials: "same-origin", headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.error || "Error " + r.status); e.status = r.status; throw e; }
  return j;
}
const GET = u => api("GET", u), POST = (u, b = {}) => api("POST", u, b), PATCH = (u, b) => api("PATCH", u, b);
function setErr(msg) { const el = document.querySelector("[data-xv-err]"); if (el) el.textContent = msg || ""; }
const errSlot = `<p class="err" data-xv-err></p>`;
const tbl = (heads, rowsHtml) => `<div class="card" style="overflow-x:auto"><table><thead><tr>${heads.map(h => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rowsHtml}</tbody></table></div>`;
const opts = (list, cur) => list.map(([v, t]) => `<option value="${esc(v)}" ${String(cur) === String(v) ? "selected" : ""}>${esc(t)}</option>`).join("");

const XV = { leadTier: "", leadSort: "score", crmTier: "", crmSort: "score", vFolio: "", vAction: "", vChain: null };
const tierOk = (score, f) => f === "" || (f === "low" ? (score ?? 0) <= 7 : score === +f);
const sortLeads = (arr, mode) => arr.slice().sort((a, b) => mode === "date" ? new Date(b.created_at) - new Date(a.created_at) : ((b.lead_score ?? 0) - (a.lead_score ?? 0)) || (new Date(b.created_at) - new Date(a.created_at)));
const scoreFilter = (id, cur) => `<label>Show <select data-xv-${id}>${opts([["", "All scores"], ["10", "10"], ["9", "9"], ["8", "8"], ["low", "7 & under"]], cur)}</select></label>
  <label>Sort <select data-xv-${id === "leadfilter" ? "leadsort" : "crmsort"}>${opts([["score", "Score"], ["date", "Date"]], id === "leadfilter" ? XV.leadSort : XV.crmSort)}</select></label>`;

/* ---------------- Submissions ---------------- */
async function submissionsView(app) {
  const rows = await GET("/api/admin/submissions");
  app.innerHTML = `<h2>Submissions</h2><p class="sub">Every valuation from the funnel, newest first. Status changes are stamped with your name in Activity.</p>${errSlot}
  <div class="row" style="margin-bottom:12px"><a class="ghost small" href="/api/admin/export.csv">Export CSV</a><a class="ghost small" href="/api/admin/export.csv?table=feedback">CSV · Feedback</a><a class="ghost small" href="/api/admin/export.json">Export JSON</a></div>
  ${rows.length ? tbl(["Folio", "When", "Company", "Sector", "Track", "Estimate", "Tier", "Score", "Status", "Contact", "Samples"], rows.map(r => `<tr>
    <td style="white-space:nowrap"><b>${esc(r.folio)}</b></td><td style="white-space:nowrap">${when(r.created_at)}</td>
    <td>${esc(r.company_name)}<br><small class="mute">${esc(r.owner_name)}</small></td>
    <td>${esc(lab("sector", r.sector))}</td><td>${esc(lab("track", r.track))}</td>
    <td style="white-space:nowrap">${usd(r.estimate_low)} – ${usd(r.estimate_high)}</td><td>${esc(lab("tier", r.tier))}</td><td><b>${esc(r.score ?? "—")}</b></td>
    <td><select data-xv-substatus="${esc(r.folio)}" data-current="${esc(r.status)}">${opts(SUB_STATUS, r.status)}</select></td>
    <td>${esc(r.email)}<br>${esc(r.phone)}</td>
    <td>${(r.samples || []).map(s => `<a href="/api/admin/samples/${encodeURIComponent(s.id)}">${esc(s.name)}</a>`).join("<br>") || "—"}</td></tr>`).join(""))
  : `<div class="card"><p class="sub" style="margin:0">No submissions yet.</p></div>`}`;
}

/* ---------------- Leads (calling list) ---------------- */
async function leadsView(app) {
  const [lrows, srows] = await Promise.all([GET("/api/admin/console/leads"), GET("/api/admin/staff").catch(() => [])]);
  const shown = sortLeads(lrows.filter(x => tierOk(x.lead_score, XV.leadTier)), XV.leadSort);
  const assignOpts = x => {
    const list = srows.map(s => s.email);
    const extra = x.assigned_to && !list.includes(x.assigned_to) ? [x.assigned_to] : [];
    return `<option value="" ${!x.assigned_to ? "selected" : ""}>Unassigned</option>` +
      [...list, ...extra].map(em => `<option value="${esc(em)}" ${x.assigned_to === em ? "selected" : ""}>${esc((srows.find(s => s.email === em) || {}).name || em)}</option>`).join("");
  };
  app.innerHTML = `<h2>Leads</h2><p class="sub">The calling list — qualifier leads from the site gate and Meta instant forms. Highest score first; claim from Unassigned by assigning to yourself.</p>${errSlot}
  <div class="row" style="margin-bottom:12px">${scoreFilter("leadfilter", XV.leadTier)}</div>
  ${shown.length ? tbl(["When", "Score", "Name", "Company", "Phone", "Email", "Industry", "Authority", "Employees", "Years", "Position", "Source", "Assignee", "Status"], shown.map(x => `<tr>
    <td style="white-space:nowrap">${when(x.created_at)}</td><td><b>${esc(x.lead_score ?? "—")}</b></td>
    <td>${esc(x.name)}</td><td>${esc(x.company_name)}</td><td>${esc(x.phone || "—")}</td><td>${esc(x.email)}</td>
    <td>${esc(lab("industry", x.industry))}</td><td>${esc(lab("authority", x.data_authority))}</td><td>${esc(lab("empband", x.employee_band))}</td><td>${esc(lab("yearsband", x.years_band))}</td><td>${esc(lab("position", x.position))}</td>
    <td>${esc(lab("leadsource", x.source))}</td>
    <td><select data-xv-leadassign="${esc(x.id)}" data-current="${esc(x.assigned_to || "")}">${assignOpts(x)}</select></td>
    <td><select data-xv-leadstatus="${esc(x.id)}" data-current="${esc(x.status)}">${opts(LEAD_STATUS, x.status)}</select></td></tr>`).join(""))
  : `<div class="card"><p class="sub" style="margin:0">No leads match.</p></div>`}`;
}

/* ---------------- CRM ---------------- */
async function crmView(app) {
  const [lrows, dash] = await Promise.all([GET("/api/admin/console/leads"), GET("/api/admin/console/dashboard").catch(() => null)]);
  const shown = sortLeads(lrows.filter(x => tierOk(x.lead_score, XV.crmTier)), XV.crmSort);
  const files = dash && dash.files ? dash.files : null;
  app.innerHTML = `<h2>CRM</h2><p class="sub">Every screened lead with its score, folio, the worth it was shown and its booking state — then the file pipeline underneath.</p>${errSlot}
  <div class="row" style="margin-bottom:12px">${scoreFilter("crmtier", XV.crmTier)}</div>
  ${shown.length ? tbl(["Score", "Folio", "Company", "Name", "Phone", "Email", "Industry", "Employees", "Years", "Worth shown", "Booking", "When"], shown.map(x => { const c = x.crm || {}; return `<tr>
    <td><b>${esc(x.lead_score ?? "—")}</b></td><td style="white-space:nowrap">${esc(c.folio || "—")}</td>
    <td>${esc(x.company_name)}</td><td>${esc(x.name)}</td><td>${esc(x.phone || "—")}</td><td>${esc(x.email)}</td>
    <td>${esc(lab("industry", x.industry))}</td><td>${esc(lab("empband", x.employee_band))}</td><td>${esc(lab("yearsband", x.years_band))}</td>
    <td style="white-space:nowrap">${c.worth_low != null ? usd(c.worth_low) + " – " + usd(c.worth_high) : "—"}</td>
    <td>${c.booked ? `Booked · ${bkDay(c.appt_date)}${c.window ? " · " + esc(c.window) : ""}` : "Not booked"}</td>
    <td style="white-space:nowrap">${when(x.created_at)}</td></tr>`; }).join(""))
  : `<div class="card"><p class="sub" style="margin:0">No leads match.</p></div>`}
  <h3>Pipeline files${files ? ` (${files.length})` : ""}</h3>
  ${files ? (files.length ? tbl(["Folio", "Company", "Stage", "Days in stage", "Assigned", "Estimate", "Corpus", "Engagement", "Offers", "Checklist open", "Stuck"], files.map(f => `<tr>
    <td style="white-space:nowrap"><b>${esc(f.folio)}</b></td><td>${esc(f.company_name)}<br><small class="mute">${esc(f.owner_name)}</small></td>
    <td>${esc(f.stage)}</td><td>${esc(f.days_in_stage)}</td><td>${esc(f.assigned_to || "—")}</td>
    <td style="white-space:nowrap">${usd(f.estimate_low)} – ${usd(f.estimate_high)}</td>
    <td>${esc(f.corpus_status || "—")}</td><td>${f.engagement ? `${esc(f.engagement.status)} · ${esc(f.engagement.views)} views` : "—"}</td>
    <td>${f.offers && f.offers.count ? `${f.offers.open} open / ${f.offers.count}${f.offers.best ? " · best " + usd(f.offers.best) : ""}` : "—"}</td>
    <td>${esc(f.checklist_open)}</td><td>${f.stuck ? `<span class="chip bad">${esc((f.stuck_reasons || []).join(", ") || "stuck")}</span>` : "—"}</td></tr>`).join(""))
    : `<div class="card"><p class="sub" style="margin:0">No files in the pipeline yet.</p></div>`)
  : `<div class="card"><p class="sub" style="margin:0">Pipeline files unavailable right now.</p></div>`}`;
}

/* ---------------- Appointments (bookings) ---------------- */
async function appointmentsView(app) {
  const brows = await GET("/api/admin/bookings");
  const zoomCell = bk => {
    const invitees = (bk.zoom_invitees && bk.zoom_invitees.length ? bk.zoom_invitees : ["gconcepcion@cpointehomes.com", "tkruse@cpointehomes.com", "migueladplus@gmail.com"]).join(", ");
    if (bk.zoom_status === "created" && bk.zoom_join_url) return `<a href="${esc(bk.zoom_join_url)}" target="_blank" rel="noopener">Zoom ✓</a><br><small class="mute">${esc(invitees)}</small>`;
    return `<button type="button" class="ghost small" data-xv-bkzoom="${esc(bk.id)}">Create Zoom</button><br><small class="mute">${esc(lab("bkzoom", bk.zoom_status || "none"))}</small>${bk.zoom_note ? `<br><small class="mute">${esc(bk.zoom_note)}</small>` : ""}`;
  };
  app.innerHTML = `<h2>Appointments</h2><p class="sub">Screening calls booked from the funnel. Create the Zoom from here once a booking is confirmed.</p>${errSlot}
  ${brows.length ? tbl(["Booked", "Appointment", "Who", "Email", "Phone", "Profile", "Estimate", "Status", "Zoom", "Note"], brows.map(bk => { const p = bk.profile || {}; return `<tr>
    <td style="white-space:nowrap">${when(bk.created_at)}</td>
    <td style="white-space:nowrap"><b>${bkDay(bk.appt_date)}</b><br>${esc(bk.window === "morning" ? "Morning" : "Afternoon")}</td>
    <td>${esc(bk.name)}${bk.company_name ? `<br><small class="mute">${esc(bk.company_name)}</small>` : ""}${bk.folio ? `<br><small class="mute">${esc(bk.folio)}</small>` : ""}</td>
    <td>${esc(bk.email)}</td><td>${esc(bk.phone || "—")}</td>
    <td>${esc(lab("sector", p.sector))} · ${esc(lab("emp", p.employees))} · ${esc(lab("years", p.record_years))} · ${esc(lab("rev", p.revenue_band))}<br><small class="mute">${esc(lab("track", p.track || "compra_directa"))}</small></td>
    <td style="white-space:nowrap">${p.estimate_low != null ? usd(p.estimate_low) + " – " + usd(p.estimate_high) : "—"}</td>
    <td><select data-xv-bkstatus="${esc(bk.id)}" data-current="${esc(bk.status)}">${opts(BK_STATUS, bk.status)}</select></td>
    <td>${zoomCell(bk)}</td><td>${esc(bk.note || "—")}</td></tr>`; }).join(""))
  : `<div class="card"><p class="sub" style="margin:0">No appointments yet.</p></div>`}`;
}

/* ---------------- Feedback ---------------- */
async function feedbackView(app) {
  const frows = await GET("/api/admin/feedback");
  const stepLab = f => f.step === "general" ? "General" : +f.step === 7 ? "Result" : "Step " + f.step;
  app.innerHTML = `<h2>Feedback</h2><p class="sub">Comments visitors leave inside the funnel, newest first.</p>${errSlot}
  ${frows.length ? tbl(["When", "Where", "Folio", "Comment"], frows.map(f => `<tr>
    <td style="white-space:nowrap">${when(f.created_at)}</td><td>${esc(stepLab(f))}</td><td>${esc(f.folio || "—")}</td><td>${esc(f.comment)}</td></tr>`).join(""))
  : `<div class="card"><p class="sub" style="margin:0">No feedback yet.</p></div>`}`;
}

/* ---------------- Chats ---------------- */
async function chatsView(app) {
  const crows = await GET("/api/admin/chats");
  app.innerHTML = `<h2>Chats</h2><p class="sub">Website assistant conversations, newest first.</p>${errSlot}
  ${crows.length ? crows.map(s => `<div class="card"><div class="row" style="justify-content:space-between"><b>#${esc(s.id)}</b><span class="mute">${when(s.created_at)}${s.lang ? " · " + esc(s.lang) : ""}</span></div>
    ${(s.messages || []).map(m => `<div style="margin-top:8px"><b>${m.role === "visitor" ? "🧑" : "🤖"} ${esc(m.role)}${m.topic ? " · " + esc(m.topic) : ""}:</b> ${esc(m.text)}</div>`).join("") || '<p class="sub" style="margin:0">No messages.</p>'}</div>`).join("")
  : `<div class="card"><p class="sub" style="margin:0">No chats yet.</p></div>`}`;
}

/* ---------------- Messages (contact) ---------------- */
async function messagesView(app) {
  const mrows = await GET("/api/admin/contact-messages");
  app.innerHTML = `<h2>Messages</h2><p class="sub">Contact-form messages from the site, newest first.</p>${errSlot}
  ${mrows.length ? tbl(["When", "Name", "Email", "Track", "Message"], mrows.map(m => `<tr>
    <td style="white-space:nowrap">${when(m.created_at)}</td><td>${esc(m.name || "—")}</td><td>${esc(m.email)}</td><td>${esc(m.track ? lab("track", m.track) : "—")}</td><td>${esc(m.message)}</td></tr>`).join(""))
  : `<div class="card"><p class="sub" style="margin:0">No messages yet.</p></div>`}`;
}

/* ---------------- Vault ---------------- */
async function vaultView(app) {
  const cfg = await fetch("/api/config").then(r => r.json()).catch(() => ({}));
  if (!cfg.vault) { app.innerHTML = `<h2>Vault</h2><div class="card"><p class="sub" style="margin:0">The Vault is not configured on this server.</p></div>`; return; }
  const q = new URLSearchParams(Object.entries({ folio: XV.vFolio, action: XV.vAction }).filter(([, v]) => v));
  const [data, auditRows] = await Promise.all([GET("/api/admin/vault/overview"), GET("/api/admin/vault/audit?" + q)]);
  const filesOf = f => data.files.filter(x => x.folio === f);
  const prof = p => !p ? "" : [p.type, p.lines != null ? p.lines + " lines" : "", p.pages_estimate ? "~" + p.pages_estimate + " pages" : "", p.columns ? p.columns.length + " cols: " + p.columns.slice(0, 6).join(", ") : "", p.sheets ? p.sheets.map(s => `${s.name} (${s.rows})`).join(", ") : ""].filter(Boolean).join(" · ");
  const jobs = (data.jobs || []).map(j => `${j.status}: ${j.n}`).join(" · ");
  const pending = data.files.filter(f => f.status !== "ingested" && !data.corpora.find(c => c.folio === f.folio));
  app.innerHTML = `<h2>Vault</h2><p class="sub">Master copies, viewing engagements, data-room sessions and the audit log. No file contents ever reach this page — names, sizes, hashes and stats only.</p>${errSlot}
  <p class="mute">Jobs: ${esc(jobs || "—")}</p>
  <h3>Corpora (master copies)</h3><p class="sub">A corpus stays LOCKED until you verify it. Nothing can be viewed before that.</p>
  ${data.corpora.length ? data.corpora.map(c => `<div class="card"><div class="row" style="justify-content:space-between"><span><b>${esc(c.folio)}</b> · ${esc(c.company_name)} · <span class="chip ${c.status === "verified" ? "ok" : "gold"}">${esc(c.status)}</span> <span class="mute">${esc(c.file_count)} files · ${mb(+c.total_bytes)}</span></span>
    <span class="row">${c.status !== "verified" ? `<button type="button" class="btn small" data-xv-verify="${esc(c.folio)}">Verify</button>` : ""}${c.status === "locked" ? `<button type="button" class="ghost small" data-xv-reject="${esc(c.folio)}">Reject</button>` : ""}</span></div>
    ${tbl(["File", "Status", "Size", "Scan", "SHA-256", "Stats (no contents)"], filesOf(c.folio).map(f => `<tr><td>${esc(f.original_name)}</td><td>${esc(f.status)}</td><td>${mb(+f.size_bytes)}</td><td>${esc(f.scan_status)}</td><td><code>${esc((f.sha256_master || f.sha256_staging || f.sha256_upload || "").slice(0, 16))}…</code></td><td>${esc(prof(f.profile))}</td></tr>`).join(""))}</div>`).join("")
  : `<div class="card"><p class="sub" style="margin:0">Nothing yet.</p></div>`}
  ${pending.length ? `<p class="err">${pending.length} file(s) in staging / quarantine / failed: ${pending.slice(0, 8).map(f => `${esc(f.folio)} ${esc(f.original_name)} (${esc(f.status)})`).join(", ")}</p>` : ""}
  <h3>Engagements (viewing copies)</h3><p class="sub">New engagements and viewer invites are created in the legacy console during the transition (dataismoney.ai/admin).</p>
  ${data.engagements.length ? tbl(["Buyer / lab", "Folios", "Status", "Files", "Ends", "Viewers"], data.engagements.map(e => `<tr>
    <td><b>${esc(e.buyer_name)}</b><br><small class="mute">${esc(e.kind)} · ${esc(e.redaction && e.redaction.mode)}</small></td><td>${esc((e.folios || []).join(", "))}</td>
    <td>${esc(e.status)}${e.last_error ? `<br><span class="err">${esc(e.last_error)}</span>` : ""}</td>
    <td>${esc(e.files)}${e.withheld && e.withheld.length ? ` <small class="mute">(+${e.withheld.length} withheld)</small>` : ""}</td>
    <td style="white-space:nowrap">${when(e.expires_at)}</td><td>${(e.viewers || []).map(v => `${esc(v.email)}${v.revoked ? " ✕" : ""}`).join("<br>") || "—"}</td></tr>`).join(""))
  : `<div class="card"><p class="sub" style="margin:0">Nothing yet.</p></div>`}
  <h3>Data-room sessions</h3>
  ${data.sessions.length ? tbl(["Email", "Buyer", "Start", "Last", "Pages", "⚠", "Status", ""], data.sessions.map(s => `<tr>
    <td>${esc(s.email)}</td><td>${esc(s.buyer_name)}</td><td style="white-space:nowrap">${when(s.started_at)}</td><td style="white-space:nowrap">${when(s.last_seen)}</td>
    <td>${esc(s.page_views)}</td><td>${esc(s.warnings)}</td><td>${s.ended_at ? esc(s.end_reason) : '<span class="chip ok">open</span>'}</td>
    <td>${s.ended_at ? "" : `<button type="button" class="ghost small" data-xv-cut="${esc(s.id)}">Cut</button>`}</td></tr>`).join(""))
  : `<div class="card"><p class="sub" style="margin:0">Nothing yet.</p></div>`}
  <h3>Audit log</h3>
  <form id="xv-aud" class="row" style="margin-bottom:12px"><label>Folio<input name="folio" value="${esc(XV.vFolio)}"></label><label>Action<input name="action" value="${esc(XV.vAction)}" placeholder="room. / ingest. / admin."></label><button class="ghost small">Filter</button><button type="button" class="ghost small" id="xv-chain">Check log integrity</button></form>
  ${XV.vChain ? `<p class="${XV.vChain.ok ? "" : "err"}" ${XV.vChain.ok ? 'style="color:var(--ok)"' : ""}>${XV.vChain.ok ? `Intact: ${esc(XV.vChain.total)} entries, no edits or deletions.` : `BROKEN at entry #${esc(XV.vChain.first_broken)}. Investigate immediately.`}</p>` : ""}
  ${auditRows.length ? tbl(["#", "Time", "Actor", "Action", "Folio", "Detail"], auditRows.map(a => `<tr>
    <td>${esc(a.id)}</td><td style="white-space:nowrap">${when(a.at)}</td><td>${esc(a.actor)}</td><td>${esc(a.action)}</td><td>${esc(a.folio || "")}</td>
    <td><code style="font-size:12px">${esc(JSON.stringify(a.detail)).slice(0, 220)}</code></td></tr>`).join(""))
  : `<div class="card"><p class="sub" style="margin:0">Nothing yet.</p></div>`}`;
}

window.EXISTING_VIEWS = { submissions: submissionsView, leads: leadsView, crm: crmView, appointments: appointmentsView, feedback: feedbackView, chats: chatsView, messages: messagesView, vault: vaultView };

/* ---------------- actions (delegated; panel.js ignores these hooks) ---------------- */
async function patchSelect(sel, url, body, view) {
  sel.disabled = true; setErr("");
  try { await PATCH(url, body); sel.dataset.current = sel.value; }
  catch (e) { sel.value = sel.dataset.current; setErr(e.message); }
  sel.disabled = false;
}
document.addEventListener("change", async e => {
  const s = e.target; if (!s || s.tagName !== "SELECT") return;
  try {
    if (s.dataset.xvSubstatus) return patchSelect(s, "/api/admin/submissions/" + encodeURIComponent(s.dataset.xvSubstatus), { status: s.value });
    if (s.dataset.xvLeadstatus) return patchSelect(s, "/api/admin/console/leads/" + encodeURIComponent(s.dataset.xvLeadstatus), { status: s.value });
    if (s.dataset.xvLeadassign) return patchSelect(s, "/api/admin/console/leads/" + encodeURIComponent(s.dataset.xvLeadassign), { assigned_to: s.value || null });
    if (s.dataset.xvBkstatus) return patchSelect(s, "/api/admin/bookings/" + encodeURIComponent(s.dataset.xvBkstatus), { status: s.value });
    if (s.dataset.xvLeadfilter !== undefined) { XV.leadTier = s.value; return leadsView($("app")); }
    if (s.dataset.xvLeadsort !== undefined) { XV.leadSort = s.value; return leadsView($("app")); }
    if (s.dataset.xvCrmtier !== undefined) { XV.crmTier = s.value; return crmView($("app")); }
    if (s.dataset.xvCrmsort !== undefined) { XV.crmSort = s.value; return crmView($("app")); }
  } catch (x) { setErr(x.message); }
});
document.addEventListener("click", async e => {
  const b = e.target.closest && e.target.closest("button"); if (!b) return;
  try {
    if (b.dataset.xvBkzoom) { b.disabled = true; await POST("/api/admin/bookings/" + encodeURIComponent(b.dataset.xvBkzoom) + "/zoom"); return appointmentsView($("app")); }
    if (b.dataset.xvVerify) { b.disabled = true; await POST("/api/admin/vault/corpora/" + encodeURIComponent(b.dataset.xvVerify) + "/verify", {}); return vaultView($("app")); }
    if (b.dataset.xvReject) { b.disabled = true; await POST("/api/admin/vault/corpora/" + encodeURIComponent(b.dataset.xvReject) + "/reject", {}); return vaultView($("app")); }
    if (b.dataset.xvCut) { b.disabled = true; await POST("/api/admin/vault/sessions/" + encodeURIComponent(b.dataset.xvCut) + "/cut", {}); return vaultView($("app")); }
    if (b.id === "xv-chain") { XV.vChain = await GET("/api/admin/vault/audit/verify"); return vaultView($("app")); }
  } catch (x) { setErr(x.message); if (b) b.disabled = false; }
});
document.addEventListener("submit", async e => {
  if (e.target.id !== "xv-aud") return;
  e.preventDefault();
  const d = Object.fromEntries(new FormData(e.target));
  XV.vFolio = d.folio || ""; XV.vAction = d.action || "";
  try { await vaultView($("app")); } catch (x) { setErr(x.message); }
});
})();
