// ============================================================
// Referrer paperwork vault tests (P2 — additions package,
// Dec 3 2026).   node --test tests/affiliate-documents.test.js
// Boots the REAL server on the JSON-file db layer (throwaway
// DATA_DIR — the seller-pipeline.test.js pattern, no Postgres):
//   - a referrer sees ONLY their own documents (another
//     referrer's id answers 404 on read AND on accept)
//   - staff file documents per referrer (admin role, staff
//     session via the shared-password console login)
//   - only an issued agreement (kind=agreement WITH text) can
//     be accepted; acceptance records who/when; double-accept 409
//   - unauthenticated reads are refused
// ============================================================
const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const ROOT = path.join(__dirname, "..");

async function boot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dp-affdocs-"));
  const port = 19100 + Math.floor(Math.random() * 200);
  const env = { ...process.env, PORT: String(port), DATA_DIR: dir, NODE_ENV: "development", ADMIN_PASSWORD: "test-admin-pass-123", SESSION_SECRET: "test-secret-0123456789abcdef" };
  delete env.DATABASE_URL; delete env.ACCOUNTS_REQUIRE_APPROVAL;
  const child = spawn(process.execPath, ["server/index.js"], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
  let err = "";
  child.stderr.on("data", d => { err += d; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(base + "/api/affiliates/me"); if (r.ok) return { child, base, dir }; } catch { /* not up */ }
    await new Promise(r => setTimeout(r, 250));
  }
  child.kill();
  throw new Error("server did not come up: " + err.slice(-800));
}

test("referrer paperwork vault end to end", async () => {
  const { child, base } = await boot();
  try {
    const call = async (method, url, body, cookie) => {
      const r = await fetch(base + url, { method, headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
      return { status: r.status, json: await r.json().catch(() => ({})), setCookie: r.headers.get("set-cookie") };
    };

    // unauthenticated → 401
    assert.equal((await call("GET", "/api/affiliates/documents")).status, 401);

    // referrer A signs up; the vault starts honestly empty
    const suA = await call("POST", "/api/affiliates/signup", { name: "Ref A", email: "refa@example.com", password: "test-password-123" });
    assert.equal(suA.status, 201, JSON.stringify(suA.json));
    const cookieA = suA.setCookie.split(";")[0];
    const empty = await call("GET", "/api/affiliates/documents", null, cookieA);
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.json.documents, []);

    // staff session (shared-password console login — the site's
    // working pattern) and A's id from the console list
    const adm = await call("POST", "/api/admin/login", { password: "test-admin-pass-123" });
    assert.equal(adm.status, 200, JSON.stringify(adm.json));
    const staff = adm.setCookie.split(";")[0];
    const list = await call("GET", "/api/admin/console/affiliates", null, staff);
    const aId = list.json.find(x => x.email === "refa@example.com").id;
    assert.ok(aId);

    // staff files a no-text record and the issued agreement
    const tax = await call("POST", `/api/admin/console/affiliates/${aId}/documents`, { kind: "tax", title: "W-9 received" }, staff);
    assert.equal(tax.status, 201, JSON.stringify(tax.json));
    const agr = await call("POST", `/api/admin/console/affiliates/${aId}/documents`, { kind: "agreement", title: "DATA Referrer Agreement", version: "2026-12-final", body: "REFERRER AGREEMENT — FINAL TEXT FOR TEST" }, staff);
    assert.equal(agr.status, 201, JSON.stringify(agr.json));
    const agrId = agr.json.id;

    // A sees both; the agreement carries text, neither is accepted
    const mine = await call("GET", "/api/affiliates/documents", null, cookieA);
    assert.equal(mine.json.documents.length, 2);
    const agrRow = mine.json.documents.find(d => d.id === agrId);
    assert.equal(agrRow.has_text, true);
    assert.equal(agrRow.accepted, null);
    const full = await call("GET", `/api/affiliates/documents/${agrId}`, null, cookieA);
    assert.ok(full.json.document.body.includes("FINAL TEXT FOR TEST"));

    // referrer B can neither read nor accept A's document
    const suB = await call("POST", "/api/affiliates/signup", { name: "Ref B", email: "refb@example.com", password: "test-password-123" });
    const cookieB = suB.setCookie.split(";")[0];
    assert.equal((await call("GET", `/api/affiliates/documents/${agrId}`, null, cookieB)).status, 404);
    assert.equal((await call("POST", `/api/affiliates/documents/${agrId}/accept`, {}, cookieB)).status, 404);

    // only an issued agreement can be accepted: the tax record → 400
    assert.equal((await call("POST", `/api/affiliates/documents/${tax.json.id}/accept`, {}, cookieA)).status, 400);

    // A accepts; the record shows who/when; a second accept → 409
    const acc = await call("POST", `/api/affiliates/documents/${agrId}/accept`, {}, cookieA);
    assert.equal(acc.status, 200, JSON.stringify(acc.json));
    assert.equal(acc.json.document.accepted.by, "Ref A");
    assert.ok(acc.json.document.accepted.at);
    assert.equal((await call("POST", `/api/affiliates/documents/${agrId}/accept`, {}, cookieA)).status, 409);

    // the console view agrees
    const adminList = await call("GET", `/api/admin/console/affiliates/${aId}/documents`, null, staff);
    assert.equal(adminList.json.find(d => d.id === agrId).accepted.by, "Ref A");
  } finally { child.kill(); }
});
