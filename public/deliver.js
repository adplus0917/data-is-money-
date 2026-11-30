/* Full-corpus delivery page: /deliver#DP-2026-0001.<private token>
   The team creates this link from the team panel and sends it to the seller. */
(() => {
const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const [folio, token] = location.hash.slice(1).split(".");
history.replaceState(null, "", "/deliver");          // keep the token out of the address bar
const items = [];
$("fol").textContent = folio ? "Folio " + folio : "";
if (!folio || !token) $("err").textContent = "Enlace incompleto. Pide un enlace nuevo. · Incomplete link: ask us for a new one.";

const draw = () => { $("list").innerHTML = items.map(i => `<li><span>${esc(i.name)}</span><span>${i.state === "ok" ? "✓ Recibido / Received" : i.state === "fail" ? esc(i.msg || "Error") : i.pct + "%"}</span></li>`).join(""); };

function put(url, headers, file, onPct) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest(); x.open("PUT", url);
    Object.entries(headers || {}).forEach(([k, v]) => x.setRequestHeader(k, v));
    x.upload.onprogress = e => e.lengthComputable && onPct(Math.round(e.loaded / e.total * 100));
    x.onload = () => x.status < 300 ? resolve() : reject(new Error("upload failed (" + x.status + ")"));
    x.onerror = () => reject(new Error("network error"));
    x.send(file);
  });
}
async function post(url, body) {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "X-Upload-Token": token }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(r.status === 403 ? "Enlace vencido · Link expired" : j.error || "error");
  return j;
}
async function send(file) {
  const it = { name: file.name, pct: 0, state: "up" }; items.push(it); draw();
  try {
    const base = `/api/submissions/${encodeURIComponent(folio)}/uploads`;
    const { files: [slot] } = await post(base, { kind: "corpus", files: [{ name: file.name, size: file.size }] });
    if (!slot || slot.error) throw new Error(slot ? slot.error : "error");
    await put(slot.url, slot.headers, file, p => { it.pct = p; draw(); });
    await post(`${base}/${slot.id}/complete`, {});
    it.state = "ok";
  } catch (e) { it.state = "fail"; it.msg = e.message; }
  draw();
}
/* ---------- Door 1: one-link cloud connect ----------
   The seller connects their own Drive/Dropbox (read-only), picks
   folders, and the pull runs server-to-server. Progress is read
   from the server, so the seller can close this page and come
   back — the transfer does not live in this tab. */
const cloudBase = `/api/submissions/${encodeURIComponent(folio || "")}/cloud`;
const selections = new Map();   // `${provider}:${id}` -> selection
let cloudTimer = null;
async function cget(url) {
  const r = await fetch(url, { headers: { "X-Upload-Token": token } });
  if (r.status === 404) return null;
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || "error");
  return j;
}
const fmtBytes = n => { n = Number(n || 0); if (n >= 1e9) return (n / 1e9).toFixed(2) + " GB"; if (n >= 1e6) return (n / 1e6).toFixed(1) + " MB"; if (n >= 1e3) return (n / 1e3).toFixed(1) + " KB"; return n + " B"; };
const stateEs = { queued: "En cola", running: "Copiando", done: "Terminado", failed: "Falló", halted: "Detenido", pending: "En espera", copying: "Copiando", staged: "✓ Recibido", skipped: "Saltado" };
const stateLabel = s => (stateEs[s] ? stateEs[s] + " / " : "") + s;

async function loadCloud() {
  if (!folio || !token) return;
  let st;
  try { st = await cget(`${cloudBase}/status`); } catch { return; }
  if (!st) return;                                   // Door 1 not enabled on this server
  $("cloudCard").hidden = false;
  $("cloudGate").textContent = st.gate && !st.gate.ok ? "La conexión se activa cuando tu contrato firmado esté en el archivo. · Cloud connect turns on once your signed agreement is on file." : "";
  const box = $("cloudProviders");
  box.innerHTML = "";
  for (const p of st.providers) {
    const row = document.createElement("div");
    row.className = "cloudrow";
    if (!p.configured) { row.innerHTML = `<span>${esc(p.label)} — pronto · coming soon</span>`; box.appendChild(row); continue; }
    if (p.connection && p.connection.status === "connected") {
      row.innerHTML = `<span><b>${esc(p.label)}</b> · ${esc(p.connection.account_label || "conectado / connected")}</span>`;
      const b = document.createElement("button"); b.type = "button"; b.textContent = "Ver carpetas · Browse folders";
      b.onclick = () => browse(p.name, null, p.label);
      const d = document.createElement("button"); d.type = "button"; d.textContent = "Desconectar · Disconnect";
      d.onclick = async () => { await post(`${cloudBase}/${p.name}/disconnect`, {}); selections.clear(); $("cloudBrowse").innerHTML = ""; loadCloud(); };
      row.append(b, d);
    } else {
      row.innerHTML = `<span><b>${esc(p.label)}</b> · no conectado / not connected</span>`;
      const c = document.createElement("button"); c.type = "button"; c.textContent = "Conectar · Connect";
      c.disabled = !!(st.gate && !st.gate.ok);
      c.onclick = async () => { const r = await post(`${cloudBase}/${p.name}/connect`, {}); location.href = r.url; };
      row.appendChild(c);
    }
    box.appendChild(row);
  }
  renderPulls(st.pulls || []);
  const active = (st.pulls || []).some(p => p.status === "queued" || p.status === "running");
  clearTimeout(cloudTimer);
  if (active) cloudTimer = setTimeout(loadCloud, 5000);
}
function renderPulls(pulls) {
  const box = $("cloudPulls");
  if (!pulls.length) { box.innerHTML = ""; return; }
  box.innerHTML = "<h3>Transferencias · Transfers</h3>" + pulls.map(p =>
    `<div class="cloudpull"><span>${stateLabel(p.status)} — ${p.done_files}/${p.total_files} archivos · files (${fmtBytes(p.done_bytes)} / ${fmtBytes(p.total_bytes)})</span>${p.error ? `<span class="err">${esc(p.error)}</span>` : ""}</div>`).join("");
}
async function browse(provider, folder, label) {
  const box = $("cloudBrowse");
  box.innerHTML = `<p class="sub">Cargando · Loading ${esc(label)}…</p>`;
  let data;
  try { data = await cget(`${cloudBase}/${provider}/browse${folder ? "?folder=" + encodeURIComponent(folder) : ""}`); }
  catch (e) { box.innerHTML = `<p class="err">${esc(e.message)}</p>`; return; }
  const rows = [];
  for (const f of data.folders || []) rows.push({ kind: "folder", id: f.id, name: f.name, isFolder: true });
  for (const f of data.files || []) rows.push({ kind: "file", id: f.id, name: f.name, size: f.size, mimeType: f.mimeType, googleNative: f.googleNative, isFolder: false });
  box.innerHTML = `<h3>${esc(label)}</h3>`;
  const list = document.createElement("ul"); list.className = "files";
  for (const r of rows) {
    const li = document.createElement("li");
    const key = `${provider}:${r.id}`;
    const cb = document.createElement("input"); cb.type = "checkbox"; cb.checked = selections.has(key);
    cb.onchange = () => { if (cb.checked) selections.set(key, { provider, kind: r.kind, id: r.id, name: r.name, size: r.size, mimeType: r.mimeType, googleNative: r.googleNative }); else selections.delete(key); drawStart(); };
    li.append(cb, document.createTextNode(" " + r.name + (r.isFolder ? " /" : " · " + fmtBytes(r.size)) + (r.googleNative ? " (Google — no copiable / not copyable)" : "")));
    if (r.isFolder) {
      const open = document.createElement("button"); open.type = "button"; open.textContent = "Abrir · Open";
      open.onclick = () => browse(provider, r.id, label + " / " + r.name);
      li.appendChild(open);
    }
    list.appendChild(li);
  }
  box.appendChild(list);
  const start = document.createElement("div"); start.id = "cloudStart"; box.appendChild(start);
  drawStart();
  function drawStart() {
    const mine = [...selections.values()].filter(s => s.provider === provider);
    start.innerHTML = "";
    if (!mine.length) return;
    const b = document.createElement("button"); b.type = "button";
    b.textContent = `Iniciar transferencia (${mine.length}) · Start transfer (${mine.length})`;
    b.onclick = async () => {
      b.disabled = true;
      try {
        const r = await post(`${cloudBase}/pulls`, { provider, selections: mine });
        selections.clear();
        box.innerHTML = `<p class="sub">Transferencia iniciada: ${r.totalFiles} archivos, ${fmtBytes(r.totalBytes)}. Puedes cerrar esta página — la copia sigue entre servidores.<br>Transfer started: ${r.totalFiles} files, ${fmtBytes(r.totalBytes)}. You can close this page — the copy keeps running server-to-server.</p>`;
        loadCloud();
      } catch (e) { b.disabled = false; box.insertAdjacentHTML("beforeend", `<p class="err">${esc(e.message)}</p>`); }
    };
    start.appendChild(b);
  }
}
loadCloud();

$("fileIn").addEventListener("change", async e => { for (const f of e.target.files) await send(f); });
document.addEventListener("dragover", e => { if (e.target.closest("#drop")) { e.preventDefault(); $("drop").classList.add("over"); } });
document.addEventListener("drop", async e => { if (e.target.closest("#drop")) { e.preventDefault(); $("drop").classList.remove("over"); for (const f of e.dataTransfer.files) await send(f); } });
})();
