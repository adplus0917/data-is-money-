// ============================================================
// D1 agreement lock — kit ports (Dec 3 2026).
//   node --test tests/d1-lock-ports.test.js
// The Dec 3 additions wiring ported three pieces of the outside
// kit's agreement-lock into OUR registry (the one lock — see
// 07-backend-additions-review.md):
//   - a final registration must name approved_by
//   - a text that still says DRAFT can never be registered final
//   - a final text is FROZEN under its version (changed text
//     needs a new version), and every registration + acceptance
//     carries the SHA-256 of the exact text
// Boots the REAL server on the JSON-file db layer.
// ============================================================
const { test } = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const ROOT = path.join(__dirname, "..");
const sha = s => crypto.createHash("sha256").update(s, "utf8").digest("hex");

async function boot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dp-lock-"));
  const port = 19500 + Math.floor(Math.random() * 200);
  const env = { ...process.env, PORT: String(port), DATA_DIR: dir, NODE_ENV: "development", ADMIN_PASSWORD: "test-admin-pass-123", SESSION_SECRET: "test-secret-0123456789abcdef" };
  delete env.DATABASE_URL; delete env.ACCOUNTS_REQUIRE_APPROVAL;
  const child = spawn(process.execPath, ["server/index.js"], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
  let err = "";
  child.stderr.on("data", d => { err += d; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(base + "/api/customers/me"); if (r.ok) return { child, base }; } catch { /* not up */ }
    await new Promise(r => setTimeout(r, 250));
  }
  child.kill();
  throw new Error("server did not come up: " + err.slice(-800));
}

test("final registration guards + sha256 exact-text chain", async () => {
  const { child, base } = await boot();
  try {
    const call = async (method, url, body, cookie) => {
      const r = await fetch(base + url, { method, headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
      return { status: r.status, json: await r.json().catch(() => ({})), setCookie: r.headers.get("set-cookie") };
    };
    const adm = await call("POST", "/api/admin/login", { password: "test-admin-pass-123" });
    const staff = adm.setCookie.split(";")[0];
    const V1 = "DATA PURCHASE AGREEMENT — FINAL TEXT V1";
    const V2 = "DATA PURCHASE AGREEMENT — FINAL TEXT V2 (corrected)";

    // final without approved_by → 400
    let r = await call("POST", "/api/admin/agreement-documents", { key: "purchase", version: "v1", text: V1, final: true }, staff);
    assert.equal(r.status, 400, JSON.stringify(r.json));
    // final whose text still says DRAFT → 400
    r = await call("POST", "/api/admin/agreement-documents", { key: "purchase", version: "v1", text: "DRAFT — PENDING FINAL LEGAL REVIEW: " + V1, final: true, approved_by: "Andrew Manie" }, staff);
    assert.equal(r.status, 400, JSON.stringify(r.json));
    // clean final → 200 with the sha256 of the exact text
    r = await call("POST", "/api/admin/agreement-documents", { key: "purchase", version: "v1", text: V1, final: true, approved_by: "Andrew Manie" }, staff);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.document.sha256, sha(V1));
    assert.equal(r.json.document.approved_by, "Andrew Manie");
    // frozen: same version, changed text, final → 400
    r = await call("POST", "/api/admin/agreement-documents", { key: "purchase", version: "v1", text: V2, final: true, approved_by: "Andrew Manie" }, staff);
    assert.equal(r.status, 400, JSON.stringify(r.json));
    // a NEW version may carry the changed text
    r = await call("POST", "/api/admin/agreement-documents", { key: "purchase", version: "v2", text: V2, final: true, approved_by: "Andrew Manie" }, staff);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.document.sha256, sha(V2));

    // seller walks the journey and accepts v2; the acceptance and
    // the vault copy both carry the sha256 of the exact text
    const su = await call("POST", "/api/customers/signup", { name: "Lock Seller", email: "lock@example.com", phone: "+18135550100", password: "test-password-123" });
    const cookie = su.setCookie.split(";")[0];
    await call("POST", "/api/seller/application", { legal_name: "Acme Records Inc", description: "Construction company records and invoices.", contact_name: "Lock Seller", email: "lock@example.com", headquarters: "Tampa, FL, USA", industry: "Construction", team_size: "51-100" }, cookie);
    for (const [step, data] of [
      [1, { description: "Construction company records and invoices.", headquarters: "Tampa, FL, USA", departments: ["Operations"], languages: ["English"] }],
      [2, { tools: [{ tool: "Gmail", count: "12000", how_obtained: "Best estimate" }] }],
      [3, { legal_name: "Acme Records Inc", signer_name: "Lock Seller", signer_title: "Owner", rights_to_sell: "Yes", personal_data: "Personal information", sold_before: "No, never", restrictions: "No" }],
      [4, { listing_opt_in: "yes" }],
    ]) assert.equal((await call("POST", "/api/seller/data-details", { step, data }, cookie)).status, 200);
    assert.equal((await call("POST", "/api/seller/data-details/send", {}, cookie)).status, 200);

    const ag = await call("GET", "/api/seller/agreement", null, cookie);
    const purchase = ag.json.documents.find(d => d.key === "purchase");
    assert.equal(purchase.final, true);
    assert.equal(purchase.sha256, sha(V2));
    assert.equal(purchase.approved_by, "Andrew Manie");

    const acc = await call("POST", "/api/seller/agreement/accept", { key: "purchase", signer_name: "Lock Seller", signer_title: "Owner" }, cookie);
    assert.equal(acc.status, 200, JSON.stringify(acc.json));
    assert.equal(acc.json.pipeline.agreement.purchase.sha256, sha(V2));
    const docsRes = await call("GET", "/api/seller/documents", null, cookie);
    const copy = docsRes.json.documents.find(d => d.kind === "agreement_purchase");
    assert.ok(copy, "accepted copy in the vault");
    assert.equal(copy.sha256, sha(V2));
  } finally { child.kill(); }
});
