/* ============================================================
   DATA IS MONEY — Team Panel shell (vanilla JS)
   Asks GET /admin/me who you are and renders ONLY your tabs.
   New tabs from this module: Folders · My work · Board · Activity · Team.
   The panel's existing tabs (Submissions, Leads, CRM, …) plug in through
   EXISTING_VIEWS below — each existing view keeps its own code; the server
   route behind it must be wrapped with access.requireTab("<tab>").
   ============================================================ */
(() => {
const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const size = b => b == null ? "" : b < 1024 ? b + " B" : b < 1048576 ? (b / 1024).toFixed(0) + " KB" : b < 1073741824 ? (b / 1048576).toFixed(1) + " MB" : (b / 1073741824).toFixed(2) + " GB";
const when = d => d ? new Date(d).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "—";
function ago(d) { const s = (Date.now() - new Date(d)) / 1000; return s < 60 ? "just now" : s < 3600 ? Math.round(s / 60) + " min ago" : s < 86400 ? Math.round(s / 3600) + " h ago" : when(d); }
let ME = null;

const LABEL = { submissions: "Submissions", leads: "Leads", crm: "CRM", appointments: "Appointments", feedback: "Feedback", chats: "Chats", messages: "Messages", vault: "Vault",
  folders: "Folders", mywork: "My work", board: "Board", activity: "Activity", team: "Team" };
// Hook the panel's existing screens in here: tab → function(app) that renders it.
const EXISTING_VIEWS = window.EXISTING_VIEWS || {};

async function api(method, url, body) {
  const r = await fetch("/admin" + url, { method, credentials: "same-origin", headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) { ME = null; loginView(); throw new Error("Please log in"); }
  if (r.status === 403 && j.must_change) { passwordView(true); throw new Error(j.error); }
  if (!r.ok) throw new Error(j.error || "Error " + r.status);
  return j;
}
const GET = u => api("GET", u), POST = (u, b = {}) => api("POST", u, b);
function toast(t) { const el = $("toast"); el.textContent = t; el.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => el.hidden = true, 3500); }
const fail = e => toast(e.message);

/* ---------------- login / password ---------------- */
function loginView(msg = "") {
  $("tabs").innerHTML = ""; $("who").textContent = ""; $("logoutBtn").hidden = true;
  $("app").innerHTML = `<div class="card login"><h2>Log in</h2><p class="sub">Your own email and password. Never share a login — every action carries your name.</p>
    <form id="loginForm" class="form"><label>Email<input name="email" type="email" autocomplete="username" required></label>
    <label>Password<input name="password" type="password" autocomplete="current-password" required></label><p class="err">${esc(msg)}</p><button class="btn">Log in</button></form></div>`;
}
function passwordView(forced) {
  $("app").innerHTML = `<div class="card login"><h2>${forced ? "Set your own password" : "Change password"}</h2>
    <p class="sub">${forced ? "You're using a temporary password. Choose your own (12+ characters) to continue." : "At least 12 characters."}</p>
    <form id="pwForm" class="form"><label>Current password<input name="current" type="password" autocomplete="current-password" required></label>
    <label>New password<input name="next" type="password" autocomplete="new-password" minlength="12" required></label><p class="err" id="pwErr"></p><button class="btn">Save</button></form></div>`;
}

/* ---------------- shell ---------------- */
async function boot() {
  try { ME = await GET("/me"); } catch (e) { return; }
  $("who").textContent = `${ME.name} · ${ME.role_label}${ME.manages.length ? " · manages " + ME.manages.map(t => t.name).join(", ") : ""}`;
  $("logoutBtn").hidden = false;
  if (ME.must_change) return passwordView(true);
  if (!location.hash || !ME.tabs.includes(location.hash.slice(1).split("?")[0])) location.hash = ME.tabs.includes("mywork") && !ME.is_ceo ? "mywork" : ME.tabs[0];
  route();
}
async function route() {
  if (!ME || ME.must_change) return;
  const tab = location.hash.slice(1).split("?")[0];
  $("tabs").innerHTML = ME.tabs.map(t => `<a href="#${t}" aria-current="${t === tab ? "page" : "false"}">${LABEL[t] || t}</a>`).join("");
  if (!ME.tabs.includes(tab)) { $("app").innerHTML = ""; return; }                 // a tab you don't have does not render at all
  $("app").innerHTML = `<p class="mute">Loading…</p>`;
  try {
    const view = { folders: foldersView, mywork: workView, board: boardView, activity: activityView, team: teamView }[tab] || EXISTING_VIEWS[tab];
    if (view) await view($("app"));
    else $("app").innerHTML = `<h2>${LABEL[tab] || tab}</h2><p class="sub">This is the panel's existing ${LABEL[tab] || tab} screen — connect it in EXISTING_VIEWS.</p>`;
  } catch (e) { if (ME) $("app").innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}

/* ---------------- Folders ---------------- */
let FOLDER = "";
async function foldersView(app, prefix = FOLDER) {
  const d = await GET("/folders?prefix=" + encodeURIComponent(prefix));
  FOLDER = d.prefix;
  const parts = d.prefix ? d.prefix.slice(0, -1).split("/") : [];
  const crumbs = [`<button data-go="">All folders</button>`, ...parts.map((p, i) => `/ <button data-go="${esc(parts.slice(0, i + 1).join("/") + "/")}">${esc(p)}</button>`)].join(" ");
  const edit = d.access === "edit";
  app.innerHTML = `<h2>Folders</h2><p class="sub">Files live in the company's storage; you only see the folders your lane allows. Every open, download and upload is recorded with your name.</p>
  <div class="card"><div class="crumbs">${crumbs} ${d.prefix ? `<span class="chip ${edit ? "gold" : ""}">${d.access === "browse" ? "path only" : d.access}</span>` : ""}</div>
    <ul class="flist">${d.folders.map(f => `<li><button class="open" data-go="${esc(f.prefix)}">📁 ${esc(f.name)}</button><span class="chip">${f.access === "browse" ? "path" : f.access}</span></li>`).join("")}
    ${d.files.map(f => `<li><span>📄 ${esc(f.name)}</span><span class="row"><span class="mute">${size(f.size)} · ${when(f.modified)}</span>
      <button class="ghost small" data-open="${esc(f.key)}">Open</button><button class="ghost small" data-dl="${esc(f.key)}">Download</button></span></li>`).join("")}
    ${!d.folders.length && !d.files.length ? `<li class="mute">Empty folder.</li>` : ""}</ul>
    ${d.next ? `<p class="mute">More than 1,000 items here — showing the first 1,000.</p>` : ""}
    ${edit ? `<label class="drop" id="drop"><input type="file" id="upIn" multiple hidden>Drop files here or <u>choose files</u> to upload into this folder</label>
      <form id="mkdir" class="row" style="margin-top:10px"><input name="name" placeholder="New folder name" required maxlength="120"><button class="ghost small">Create folder</button></form><ul class="flist" id="upList"></ul>` : ""}</div>`;
}
async function openFile(key, mode) {
  const w = mode === "view" ? window.open("", "_blank") : null;          // open the tab now so pop-up blockers allow it
  try { const r = await GET(`/file?key=${encodeURIComponent(key)}&mode=${mode}`); if (w) w.location = r.url; else location.href = r.url; }
  catch (e) { if (w) w.close(); fail(e); }
}
async function upload(files) {
  for (const f of files) {
    const li = document.createElement("li"); li.textContent = `⬆ ${f.name} — preparing…`; $("upList").append(li);
    try {
      const s = await POST("/upload", { prefix: FOLDER, name: f.name, size: f.size, contentType: f.type || "application/octet-stream" });
      li.textContent = `⬆ ${f.name} — uploading ${size(f.size)}…`;
      const put = await fetch(s.url, { method: "PUT", headers: s.headers, body: f });
      if (!put.ok) throw new Error("storage refused the upload (" + put.status + ")");
      await POST("/upload/complete", { key: s.key }); li.textContent = `✓ ${f.name}`;
    } catch (e) { li.textContent = `✗ ${f.name}: ${e.message}`; li.className = "err"; }
  }
  setTimeout(() => foldersView($("app")), 800);
}

/* ---------------- My work ---------------- */
const STATUS = ["open", "working", "stuck", "done"];
const workRow = (a, mine) => `<tr><td><b>${esc(a.title || a.target_id)}</b><br><small class="mute">${esc(a.target_type)} · ${a.target_type === "folder" ? `<a href="#folders" data-go-folder="${esc(a.target_id)}">${esc(a.target_id)}</a>` : esc(a.target_id)}</small>${a.note ? `<br><small>${esc(a.note)}</small>` : ""}</td>
  ${mine ? `<td>${esc(a.assigned_by_name)}</td>` : `<td>${esc(a.assigned_to_name)}</td>`}<td>${a.due_at ? when(a.due_at) : "—"}${a.overdue ? ' <span class="chip bad">overdue</span>' : ""}</td>
  <td><select data-status="${a.id}">${STATUS.map(s => `<option ${s === a.status ? "selected" : ""}>${s}</option>`).join("")}</select></td></tr>`;
async function workView(app) {
  const rows = await GET("/work");
  const open = rows.filter(a => a.status !== "done"), done = rows.filter(a => a.status === "done");
  app.innerHTML = `<h2>My work</h2><p class="sub">${open.length ? `${open.length} open item${open.length > 1 ? "s" : ""}${open.some(a => a.overdue) ? ` · <b style="color:var(--bad)">${open.filter(a => a.overdue).length} overdue</b>` : ""}` : "Nothing assigned to you right now."}</p>
  <div class="card"><table><thead><tr><th>Work</th><th>From</th><th>Due</th><th>Status</th></tr></thead><tbody>${open.map(a => workRow(a, true)).join("")}</tbody></table></div>
  ${done.length ? `<details class="card"><summary>Done (${done.length})</summary><table><tbody>${done.slice(0, 100).map(a => workRow(a, true)).join("")}</tbody></table></details>` : ""}`;
}

/* ---------------- Board (managers + CEO) ---------------- */
async function boardView(app) {
  const d = await GET("/board");
  const byPerson = id => d.items.filter(a => a.assigned_to === id);
  const teams = [...new Set(d.people.map(p => p.team_name || "No team"))];
  app.innerHTML = `<h2>Board</h2><p class="sub">${ME.is_ceo ? "Every team." : "Your team: " + ME.manages.map(t => esc(t.name)).join(", ") + "."} Live from the activity log — nobody has to report status.</p>
  <div class="card"><h3 style="margin-top:0">Hand out work</h3><form id="assignForm" class="row">
    <select name="assigned_to" required>${d.people.map(p => `<option value="${p.id}">${esc(p.name)}${p.team_name ? " · " + esc(p.team_name) : ""}</option>`).join("")}</select>
    <select name="target_type"><option value="submission">Submission (folio)</option><option value="lead">Lead</option><option value="booking">Appointment</option><option value="folder">Folder</option><option value="task">Task</option></select>
    <input name="target_id" placeholder="DP-2026-0004 / lead id / clients/acme/field/"><input name="title" placeholder="What to do" required><input name="due_at" type="datetime-local"><button class="btn">Assign</button></form>
    <small class="mute">A folder assignment opens that folder for the person until they mark it done.</small></div>
  ${teams.map(t => `<div class="card"><h3 style="margin-top:0">${esc(t)}</h3><table><thead><tr><th>Person</th><th>Open</th><th>Working</th><th>Stuck</th><th>Overdue</th><th>Last active</th><th>Current work</th></tr></thead><tbody>
    ${d.people.filter(p => (p.team_name || "No team") === t).map(p => `<tr><td><b>${esc(p.name)}</b><br><small class="mute">${esc(p.role)}</small></td><td>${p.open}</td><td>${p.working}</td>
      <td>${+p.stuck ? `<span class="chip bad">${p.stuck}</span>` : 0}</td><td>${+p.overdue ? `<span class="chip bad">${p.overdue}</span>` : 0}</td><td>${p.last_active ? ago(p.last_active) : "—"}</td>
      <td>${byPerson(p.id).slice(0, 4).map(a => `<div><span class="chip ${a.status === "stuck" || a.overdue ? "bad" : ""}">${esc(a.status)}</span> ${esc(a.title || a.target_id)}</div>`).join("") || '<span class="mute">—</span>'}</td></tr>`).join("")}</tbody></table></div>`).join("")}`;
}

/* ---------------- Activity ---------------- */
let FEED = [];
async function activityView(app, more) {
  const q = new URLSearchParams(location.hash.split("?")[1] || "");
  if (more && FEED.length) q.set("before", FEED[FEED.length - 1].id);
  const rows = await GET("/activity?" + q);
  FEED = more ? FEED.concat(rows) : rows;
  const people = ME.is_ceo ? await GET("/team/users") : null;
  app.innerHTML = `<h2>Activity</h2><p class="sub">${ME.is_ceo ? "Everyone, newest first." : "Your team, newest first."} Every row is permanent — nobody can edit or delete it.</p>
  <div class="row" style="margin-bottom:12px">${people ? `<select data-filter="user"><option value="">Everyone</option>${people.map(p => `<option value="${p.id}" ${q.get("user") == p.id ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</select>` : ""}
    <select data-filter="action"><option value="">All actions</option>${["login", "login_failed", "folder_view", "file_open", "file_download", "upload", "status_change", "assigned", "work_done", "folder_denied", "file_denied", "user_created", "grant_set", "password_reset"]
      .map(a => `<option ${q.get("action") === a ? "selected" : ""}>${a}</option>`).join("")}</select><button class="ghost small" id="refresh">Refresh</button></div>
  <div class="card feed">${FEED.map(l => `<div><b>${esc(l.user_name || "unknown")}</b> ${esc(l.action.replace(/_/g, " "))} ${l.target ? `<code>${esc(l.target)}</code>` : ""}
    ${/denied|failed/.test(l.action) ? '<span class="chip bad">refused</span>' : ""}<br><small>${ago(l.created_at)} · ${when(l.created_at)}${l.ip ? " · " + esc(l.ip) : ""}</small></div>`).join("") || '<p class="mute">Nothing yet.</p>'}
    ${rows.length === 200 ? `<p><button class="ghost small" id="more">Load older</button></p>` : ""}</div>`;
}

/* ---------------- Team (CEO) ---------------- */
async function teamView(app) {
  const [users, { roles, all_tabs }, teams] = await Promise.all([GET("/team/users"), GET("/team/roles"), GET("/team/teams")]);
  const roleOpts = sel => roles.map(r => `<option value="${r.key}" ${r.key === sel ? "selected" : ""}>${esc(r.label)}</option>`).join("");
  const teamOpts = sel => `<option value="">No team</option>` + teams.map(t => `<option value="${t.id}" ${t.id === sel ? "selected" : ""}>${esc(t.name)}</option>`).join("");
  const peopleOpts = sel => `<option value="">—</option>` + users.filter(u => u.active).map(u => `<option value="${u.id}" ${u.id === sel ? "selected" : ""}>${esc(u.name)}</option>`).join("");
  app.innerHTML = `<h2>Team</h2><p class="sub">People, lanes, teams and folder access. Changes apply on the person's next click; removing someone ends their session at once.</p>
  <div class="card"><h3 style="margin-top:0">People</h3><table><thead><tr><th>Person</th><th>Lane</th><th>Team</th><th>Reports to</th><th>Last login</th><th></th></tr></thead><tbody>
    ${users.map(u => `<tr><td><b>${esc(u.name)}</b>${u.active ? "" : ' <span class="chip bad">removed</span>'}${u.must_change_pw && u.active ? ' <span class="chip">temporary password</span>' : ""}<br><small class="mute">${esc(u.email)}</small></td>
      <td><select data-u="${u.id}" data-k="role" ${u.active ? "" : "disabled"}>${roleOpts(u.role)}</select></td><td><select data-u="${u.id}" data-k="team_id" ${u.active ? "" : "disabled"}>${teamOpts(u.team_id)}</select></td>
      <td><select data-u="${u.id}" data-k="manager_id" ${u.active ? "" : "disabled"}>${peopleOpts(u.manager_id)}</select></td><td>${u.last_login_at ? ago(u.last_login_at) : "never"}</td>
      <td class="row">${u.active ? `<button class="ghost small" data-grants="${u.id}" data-name="${esc(u.name)}">Folders</button><button class="ghost small" data-reset="${u.id}">Reset password</button><button class="ghost small" data-remove="${u.id}" data-name="${esc(u.name)}">Remove</button>`
        : `<button class="ghost small" data-restore="${u.id}">Restore</button>`}</td></tr>`).join("")}</tbody></table>
    <div id="grantBox"></div>
    <h3>Add a person</h3><form id="addUser" class="row"><input name="name" placeholder="Name" required><input name="email" type="email" placeholder="Email" required><select name="role">${roleOpts("employee")}</select><select name="team_id">${teamOpts(null)}</select><button class="btn">Add</button></form><div id="newPw"></div></div>
  <div class="grid2">
   <div class="card"><h3 style="margin-top:0">Lanes</h3><p class="sub">What each lane sees. Folder rules: one per line, <code>folder/ view</code> or <code>folder/ edit</code>; <code>*</code> = any one folder (e.g. <code>clients/*/buyer/ edit</code>).</p>
    ${roles.map(r => `<details ${r.is_ceo ? "" : ""}><summary><b>${esc(r.label)}</b> <span class="mute">${r.people} people · ${r.is_ceo ? "everything" : r.tabs.map(t => LABEL[t] || t).join(", ")}</span></summary>
      ${r.is_ceo ? `<p class="mute">The CEO lane always sees every tab and folder.</p>` : `<form class="form" data-lane="${r.key}"><label>Name<input name="label" value="${esc(r.label)}"></label>
        <div class="row">${all_tabs.filter(t => t !== "team").map(t => `<label class="row" style="color:var(--ink)"><input type="checkbox" name="tab" value="${t}" ${r.tabs.includes(t) ? "checked" : ""}> ${LABEL[t] || t}</label>`).join("")}</div>
        <label>Folders<textarea name="folders">${r.folders.map(f => `${f.pattern} ${f.access}`).join("\n")}</textarea></label><button class="ghost small">Save lane</button></form>`}</details>`).join("")}
    <details><summary><b>+ New lane</b></summary><form class="form" data-lane=""><label>Key (lowercase, e.g. call_center)<input name="key" required pattern="[a-z][a-z0-9_]{1,39}"></label><label>Name<input name="label" required></label>
      <div class="row">${all_tabs.filter(t => t !== "team").map(t => `<label class="row" style="color:var(--ink)"><input type="checkbox" name="tab" value="${t}"> ${LABEL[t] || t}</label>`).join("")}</div>
      <label>Folders<textarea name="folders" placeholder="callcenter/ edit"></textarea></label><button class="btn">Create lane</button></form></details></div>
   <div class="card"><h3 style="margin-top:0">Teams</h3><p class="sub">A team's manager sees the team's people, work, folders and activity, and can hand them work.</p>
    ${teams.map(t => `<form class="form" data-team="${t.id}" style="margin-bottom:14px"><div class="row"><b>${esc(t.name)}</b><span class="mute">${t.people} people</span></div>
      <label>Manager<select name="manager_id">${peopleOpts(t.manager_id)}</select></label><label>Team folders<textarea name="folders">${t.folders.map(f => `${f.pattern} ${f.access}`).join("\n")}</textarea></label><button class="ghost small">Save team</button></form>`).join("")}
    <form id="addTeam" class="row"><input name="name" placeholder="New team name" required><select name="manager_id">${peopleOpts(null)}</select><button class="btn">Create team</button></form></div></div>`;
}
const parseRules = txt => txt.split("\n").map(l => l.trim()).filter(Boolean).map(l => { const [pattern, access = "view"] = l.split(/\s+/); return { pattern, access }; });
async function grantsBox(id, name) {
  const g = await GET(`/team/users/${id}/grants`);
  $("grantBox").innerHTML = `<div class="card" style="margin-top:12px"><h3 style="margin-top:0">Extra folders for ${esc(name)}</h3><p class="sub">On top of their lane and team. Optional end date for temporary access.</p>
    <table><tbody>${g.map(x => `<tr><td><code>${esc(x.pattern)}</code></td><td>${esc(x.access)}</td><td>${x.expires_at ? "until " + when(x.expires_at) : "no end"}</td><td>by ${esc(x.granted_by_name || "")}</td>
      <td><button class="ghost small" data-ungrant="${id}" data-pattern="${esc(x.pattern)}" data-name="${esc(name)}">Remove</button></td></tr>`).join("") || `<tr><td class="mute">None.</td></tr>`}</tbody></table>
    <form class="row" data-grant="${id}" data-name="${esc(name)}"><input name="pattern" placeholder="clients/coastal-pointe-homes/marketing/" required size="34"><select name="access"><option>view</option><option>edit</option></select>
      <input name="expires_at" type="date" title="optional end date"><button class="btn">Give access</button></form></div>`;
}

/* ---------------- events ---------------- */
document.addEventListener("submit", async e => {
  e.preventDefault();
  const f = e.target, d = Object.fromEntries(new FormData(f));
  try {
    if (f.id === "loginForm") {
      const r = await fetch("/admin/login", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(d) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) return loginView(j.error || "Could not log in");
      return boot();
    }
    if (f.id === "pwForm") {
      const r = await fetch("/admin/password", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(d) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { $("pwErr").textContent = j.error; return; }
      toast("Password saved"); return boot();
    }
    if (f.id === "mkdir") { await POST("/folder", { prefix: FOLDER, name: d.name }); return foldersView($("app")); }
    if (f.id === "assignForm") {
      if (d.due_at) d.due_at = new Date(d.due_at).toISOString(); else delete d.due_at;
      d.assigned_to = Number(d.assigned_to); await POST("/assignments", d); toast("Assigned"); return route();
    }
    if (f.id === "addUser") {
      const r = await POST("/team/users", { ...d, team_id: d.team_id ? Number(d.team_id) : null });
      await teamView($("app"));
      $("newPw").innerHTML = `<p>Login created for <b>${esc(r.name)}</b> (${esc(r.email)}). Temporary password — shown <b>once</b>, give it to them directly:</p><span class="secret">${esc(r.temporary_password)}</span>`;
      return;
    }
    if (f.dataset.lane !== undefined) {
      const key = f.dataset.lane || d.key, tabs = [...f.querySelectorAll("input[name=tab]:checked")].map(x => x.value);
      await api("PUT", "/team/roles/" + encodeURIComponent(key), { label: d.label, tabs, folders: parseRules(d.folders || "") }); toast("Lane saved"); return route();
    }
    if (f.dataset.team) { await api("PUT", "/team/teams/" + f.dataset.team, { manager_id: d.manager_id ? Number(d.manager_id) : null, folders: parseRules(d.folders || "") }); toast("Team saved"); return route(); }
    if (f.id === "addTeam") { await POST("/team/teams", { name: d.name, manager_id: d.manager_id ? Number(d.manager_id) : null }); return route(); }
    if (f.dataset.grant) {
      await api("PUT", `/team/users/${f.dataset.grant}/grants`, { pattern: d.pattern, access: d.access, expires_at: d.expires_at ? new Date(d.expires_at + "T23:59:59").toISOString() : null });
      toast("Access given"); return grantsBox(f.dataset.grant, f.dataset.name);
    }
  } catch (x) { fail(x); }
});
document.addEventListener("click", async e => {
  const b = e.target.closest("button,a"); if (!b) return;
  try {
    if (b.id === "logoutBtn") { await fetch("/admin/logout", { method: "POST", credentials: "same-origin" }); ME = null; return loginView(); }
    if (b.dataset.go !== undefined) return foldersView($("app"), b.dataset.go);
    if (b.dataset.goFolder) { FOLDER = b.dataset.goFolder; return; }
    if (b.dataset.open) return openFile(b.dataset.open, "view");
    if (b.dataset.dl) return openFile(b.dataset.dl, "download");
    if (b.id === "refresh") return activityView($("app"));
    if (b.id === "more") return activityView($("app"), true);
    if (b.dataset.grants) return grantsBox(b.dataset.grants, b.dataset.name);
    if (b.dataset.ungrant) { await api("DELETE", `/team/users/${b.dataset.ungrant}/grants?pattern=${encodeURIComponent(b.dataset.pattern)}`); return grantsBox(b.dataset.ungrant, b.dataset.name); }
    if (b.dataset.reset) {
      const r = await POST(`/team/users/${b.dataset.reset}/reset-password`);
      $("newPw").innerHTML = `<p>New temporary password — shown <b>once</b>. Their open sessions have ended.</p><span class="secret">${esc(r.temporary_password)}</span>`; $("newPw").scrollIntoView({ block: "center" }); return;
    }
    if (b.dataset.remove) {
      if (b.dataset.armed !== "1") { b.dataset.armed = "1"; b.textContent = `Confirm remove ${b.dataset.name}`; return; }   // two clicks, no browser dialog
      await api("PATCH", "/team/users/" + b.dataset.remove, { active: false }); toast(b.dataset.name + " removed — logged out now"); return route();
    }
    if (b.dataset.restore) { await api("PATCH", "/team/users/" + b.dataset.restore, { active: true }); return route(); }
  } catch (x) { fail(x); }
});
document.addEventListener("change", async e => {
  const t = e.target;
  try {
    if (t.id === "upIn") return upload([...t.files]);
    if (t.dataset.status) { await api("PATCH", "/assignments/" + t.dataset.status, { status: t.value }); toast("Updated"); return; }
    if (t.dataset.u) { await api("PATCH", "/team/users/" + t.dataset.u, { [t.dataset.k]: t.value === "" ? null : (t.dataset.k === "role" ? t.value : Number(t.value)) }); toast("Saved — applies on their next click"); return; }
    if (t.dataset.filter) { const q = new URLSearchParams(location.hash.split("?")[1] || ""); t.value ? q.set(t.dataset.filter, t.value) : q.delete(t.dataset.filter); location.hash = "activity?" + q; }
  } catch (x) { fail(x); }
});
document.addEventListener("dragover", e => { const d = e.target.closest && e.target.closest("#drop"); if (d) { e.preventDefault(); d.classList.add("over"); } });
document.addEventListener("dragleave", e => { const d = e.target.closest && e.target.closest("#drop"); if (d) d.classList.remove("over"); });
document.addEventListener("drop", e => { const d = e.target.closest && e.target.closest("#drop"); if (d) { e.preventDefault(); upload([...e.dataTransfer.files]); } });
window.addEventListener("hashchange", route);
boot().catch(() => loginView());
})();
