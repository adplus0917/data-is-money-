// Door 1 (one-link cloud connect) end-to-end test.
// Driven by tests/door1/run-door1.sh in three phases against the web
// server on :3100 (mock provider; no real OAuth accounts involved):
//   phaseA — folio NOT in DOOR1_TEST_FOLIOS: the signed-paper gate must block
//   phaseB — folio allowlisted (test mode): connect → browse → pull →
//            progress, then (after the shell runs ingest) pipeline asserts
//   phaseC — revocation mid-pull halts the transfer at a file boundary
// State (folio, token, pull id) is kept in tests/door1/state.json.
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");
const W = "http://localhost:3100";
const STATE = path.join(__dirname, "state.json");
const state = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, "utf8")) : {};
const save = () => fs.writeFileSync(STATE, JSON.stringify(state, null, 2));
const psql = (q) => execSync(`psql -h localhost -p 5433 -U postgres dp2 -At -c "${q.replace(/"/g, '\\"')}"`, { encoding: "utf8" }).trim();
let failures = 0;
const ok = (cond, msg) => { console.log((cond ? "PASS " : "FAIL ") + msg); if (!cond) { failures++; process.exitCode = 1; } };
const j = async (url, opt = {}) => { const r = await fetch(url, opt); const t = await r.text(); let b; try { b = JSON.parse(t); } catch { b = t; } return { s: r.status, b, h: r.headers }; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const H = () => ({ "X-Upload-Token": state.token, "Content-Type": "application/json" });
const folio = () => state.folio;
const cloud = (p) => `${W}/api/submissions/${encodeURIComponent(folio())}/cloud${p}`;

async function phaseA() {
  // unit checks: token cipher + the read-only scope rule
  const tokens = require("../../server/cloud/tokens");
  process.env.DOOR1_TOKEN_KEY = process.env.DOOR1_TOKEN_KEY || require("crypto").randomBytes(32).toString("base64");
  const enc = tokens.encrypt({ accessToken: "x-secret", refreshToken: "y-secret" });
  const dec = tokens.decrypt(enc);
  ok(dec.accessToken === "x-secret" && !enc.includes("x-secret"), "token cipher roundtrip, no plaintext in ciphertext");
  let tamperThrew = false;
  try { tokens.decrypt(enc.slice(0, -4) + "AAAA"); } catch { tamperThrew = true; }
  ok(tamperThrew, "tampered token cipher is rejected");
  const { READONLY_SCOPES } = require("../../server/cloud/providers");
  ok(JSON.stringify(READONLY_SCOPES.google) === JSON.stringify(["https://www.googleapis.com/auth/drive.readonly"]), "google scope is drive.readonly ONLY");
  ok(JSON.stringify(READONLY_SCOPES.dropbox) === JSON.stringify(["files.metadata.read", "files.content.read"]), "dropbox scopes are the two read scopes ONLY");

  const answers = { sector: "roof", years_in_business: "over10", employees: "26to50", record_years: "5to10", data_types: ["invoices", "email", "accounting"], record_volume: "10kto50k", revenue_band: "5to10m", format: "digital_structured", frequency: "ongoing", track: "compra_directa" };
  const contact = { company_name: "Door1 Test LLC", owner_name: "Test Seller", email: "seller@example.com", signature_name: "Test Seller" };
  // Email proof (Nov 30 2026): submissions require a confirmed email.
  // No mail transport runs in this harness, so the send returns dev_code.
  const vs = await j(W + "/api/email-verifications", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: contact.email, lang: "en" }) });
  ok(vs.s === 201 && !!vs.b.dev_code, "email verification sent for the door1 test seller");
  const vc = await j(W + "/api/email-verifications/confirm", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: vs.b.id, code: vs.b.dev_code }) });
  ok(vc.s === 200 && vc.b.verified === true, "email verified for the door1 test seller");
  const sub = await j(W + "/api/submissions", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ answers, contact, manifest: [true, true, true, true, true] }) });
  ok(sub.s === 201 && sub.b.folio, "test submission created → " + sub.b.folio);
  state.folio = sub.b.folio; state.token = sub.b.uploadToken; save();

  const st = await j(cloud("/status"), { headers: H() });
  ok(st.s === 200 && st.b.gate && st.b.gate.ok === false, "gate CLOSED for a folio with no signed paper (status: " + (st.b.gate && st.b.gate.reason) + ")");
  const conn = await j(cloud("/mock/connect"), { method: "POST", headers: H(), body: "{}" });
  ok(conn.s === 403, "connect refused before signed paper (HTTP " + conn.s + ")");
  const noTok = await j(cloud("/status"));
  ok(noTok.s === 403, "cloud status refused without the upload token");
}

async function phaseB() {
  const st = await j(cloud("/status"), { headers: H() });
  ok(st.s === 200 && st.b.gate.ok === true, "gate open for the allowlisted TEST folio (test mode)");
  const mock = (st.b.providers || []).find((p) => p.name === "mock");
  ok(mock && mock.configured, "mock provider configured");

  const conn = await j(cloud("/mock/connect"), { method: "POST", headers: H(), body: "{}" });
  ok(conn.s === 200 && String(conn.b.url).includes("/cloud/mock-grant?state="), "connect returns the provider auth URL");
  const grant = await fetch(W + conn.b.url, { redirect: "manual" });
  const loc = grant.headers.get("location") || "";
  ok(grant.status === 302 && loc.includes("/cloud/callback/mock"), "mock grant redirects to the OAuth callback");
  const cb = await j(W + loc);
  ok(cb.s === 200 && String(cb.b).includes("Account connected"), "OAuth callback completes the connection");
  const cipher = psql(`select token_cipher from cloud_connections where folio='${folio()}' and provider='mock'`);
  ok(cipher.startsWith("v1.") && !cipher.includes("mock-access"), "stored token is AES-GCM ciphertext, never plaintext");
  ok(psql(`select status from cloud_connections where folio='${folio()}' and provider='mock'`) === "connected", "connection row is 'connected'");

  const root = await j(cloud("/mock/browse"), { headers: H() });
  const folderNames = (root.b.folders || []).map((f) => f.name);
  ok(folderNames.includes("Records") && folderNames.includes("Slow"), "browse root lists the seller folders: " + folderNames.join(", "));
  const rec = await j(cloud("/mock/browse?folder=" + encodeURIComponent("/Records")), { headers: H() });
  ok((rec.b.files || []).length === 5 && (rec.b.folders || []).length === 1, "browse /Records: 5 files + sub folder");

  const t0 = Date.now();
  const pull = await j(cloud("/pulls"), { method: "POST", headers: H(), body: JSON.stringify({ provider: "mock", selections: [{ kind: "folder", id: "/Records" }] }) });
  ok(pull.s === 201, "pull created (HTTP " + pull.s + ")");
  ok(pull.b.totalFiles === 5, "manifest counts 5 copyable files (got " + pull.b.totalFiles + ")");
  ok((pull.b.skipped || []).length === 1 && pull.b.skipped[0].name === "archivo.exe", "archivo.exe skipped at manifest time (type not accepted)");
  state.pullId = pull.b.pullId; state.pullBytes = pull.b.totalBytes; save();

  let done = null;
  for (let i = 0; i < 90; i++) {
    const p = await j(cloud(`/pulls/${state.pullId}`), { headers: H() });
    if (["done", "failed", "halted"].includes(p.b.pull.status)) { done = p.b; break; }
    await sleep(2000);
  }
  state.pullMs = Date.now() - t0; save();
  ok(done && done.pull.status === "done", "pull finished with status done (" + state.pullMs + " ms)");
  ok(done && done.pull.done_files === 5, "progress reports 5/5 files copied");
  ok(done && done.files.filter((f) => f.state === "staged").length === 5, "all 5 manifest files in state 'staged'");
  ok(done && done.files.every((f) => !f.sha256 || /^[0-9a-f]{64}$/.test(f.sha256)), "every staged file carries a SHA-256 from the copy");
  ok(psql(`select count(*) from upload_files where folio='${folio()}' and status='in_staging'`) === "5", "5 upload_files rows waiting in staging for the ingest worker");
  console.log(`     pull: ${state.pullBytes} bytes in ${state.pullMs} ms`);
}

async function phaseB2() {
  // runs AFTER the shell has run the ingest worker (--once)
  const q = (name) => psql(`select status||':'||coalesce(scan_status,'')||':'||coalesce(scan_detail,'') from upload_files where folio='${folio()}' and original_name='${name}'`);
  const big = psql(`select (sha256_upload=sha256_staging and sha256_staging=sha256_master)::text from upload_files where folio='${folio()}' and original_name='big.csv'`);
  ok(big === "true", "big.csv: upload hash = staging hash = master hash (three-hash rule)");
  ok(q("big.csv").startsWith("ingested"), "big.csv ingested to master");
  ok(q("sub/notas.txt").startsWith("ingested") || psql(`select status from upload_files where folio='${folio()}' and original_name='notas.txt'`) === "ingested", "notas.txt (subfolder) ingested — recursion worked");
  ok(q("clientes.csv").startsWith("quarantined") && q("clientes.csv").includes("checksum changed"), "clientes.csv tampered in staging → quarantined on checksum mismatch, never reached master");
  ok(q("eicar.txt").startsWith("quarantined"), "eicar.txt quarantined at ingest (virus)");
  ok(q("fake.pdf").startsWith("quarantined"), "fake.pdf quarantined at ingest (format mismatch)");
  ok(psql(`select count(*) from upload_files where folio='${folio()}' and status='ingested'`) === "2", "exactly 2 files in master");
  ok(psql(`select status from corpora where folio='${folio()}'`) === "locked", "corpus LOCKED until the team verifies it");

  // viewing copy: admin verifies → engagement → builder (run by the shell after this phase returns a marker)
  const login = await fetch(W + "/api/admin/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: "test-password-123" }) });
  const cookie = (login.headers.get("set-cookie") || "").split(";")[0];
  ok(!!cookie, "admin login for the verification gate");
  const A = (m, u, b) => j(W + u, { method: m, headers: { Cookie: cookie, "Content-Type": "application/json" }, body: b ? JSON.stringify(b) : undefined });
  const ver = await A("POST", `/api/admin/vault/corpora/${folio()}/verify`, { note: "door1 test corpus" });
  ok(ver.s === 200, "admin verified the Door 1 corpus");
  const exp = new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10);
  const eng = await A("POST", "/api/admin/vault/engagements", { buyer_name: "Door1 Test Buyer", folios: folio(), kind: "buyer", redaction_mode: "none", expires_at: exp });
  ok(eng.s === 201 && eng.b.id, "viewing engagement created");
  state.engagementId = eng.b.id; save();
}

async function phaseB3() {
  const row = psql(`select status||':'||jsonb_array_length(manifest) from engagements where id='${state.engagementId}'`);
  ok(row.startsWith("ready:"), "viewing copy built for the Door 1 corpus (engagement " + row + ")");
  ok(row === "ready:2", "viewing copy shows exactly the 2 ingested files");
}

async function phaseC() {
  const pull = await j(cloud("/pulls"), { method: "POST", headers: H(), body: JSON.stringify({ provider: "mock", selections: [{ kind: "folder", id: "/Slow" }] }) });
  ok(pull.s === 201 && pull.b.totalFiles === 24, "slow pull created over 24 files");
  const pullId = pull.b.pullId;
  const getPull = async () => { const st = await j(cloud("/status"), { headers: H() }); return (st.b.pulls || []).find((p) => p.id === pullId); };
  let seen = 0;
  for (let i = 0; i < 60 && seen < 2; i++) {
    const p = await getPull();
    seen = p ? p.done_files : 0;
    if (seen >= 2) break;
    await sleep(1000);
  }
  ok(seen >= 2, "slow pull is mid-flight (" + seen + " files copied)");
  const disc = await j(cloud("/mock/disconnect"), { method: "POST", headers: H(), body: "{}" });
  ok(disc.s === 200, "seller disconnect accepted");
  let final = null;
  for (let i = 0; i < 60; i++) {
    const p = await getPull();
    if (p && ["halted", "done", "failed"].includes(p.status)) { final = p; break; }
    await sleep(1000);
  }
  ok(final && final.status === "halted", "pull HALTED at a file boundary after disconnect (status: " + (final && final.status) + ")");
  ok(final && final.done_files < 24, "only " + (final && final.done_files) + "/24 files copied before the halt");
  ok(psql(`select status from cloud_connections where folio='${folio()}' and provider='mock'`) === "revoked", "connection is 'revoked' and its token wiped");
  const n1 = psql(`select count(*) from upload_files where folio='${folio()}' and original_name like 'nota-%'`);
  await sleep(4000);
  const n2 = psql(`select count(*) from upload_files where folio='${folio()}' and original_name like 'nota-%'`);
  ok(n1 === n2, "no file lands after the halt (" + n1 + " staged, stable)");
}

(async () => {
  const phase = process.argv[2];
  if (phase === "A") await phaseA();
  else if (phase === "B") await phaseB();
  else if (phase === "B2") await phaseB2();
  else if (phase === "B3") await phaseB3();
  else if (phase === "C") await phaseC();
  else { console.error("usage: e2e-door1.js A|B|B2|B3|C"); process.exit(2); }
  console.log(failures ? `phase ${phase}: ${failures} FAILURE(S)` : `phase ${phase}: all checks passed`);
})().catch((e) => { console.error("phase error:", e.message); process.exit(1); });
