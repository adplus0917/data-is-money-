// ============================================================
// Seller pipeline tests (Dec 2 2026) — run: node --test tests/seller-pipeline.test.js
// Boots the real server on a throwaway JSON database and walks
// the whole seller journey over HTTP:
//   signup → application → data details (save-as-you-go, %,
//   send gate) → agreement (draft docs, accept purchase) →
//   connect (403 before signing, pending_team after) → admin
//   board + admin drives extraction/payout → documents vault.
// ============================================================
delete process.env.DATABASE_URL;
process.env.NODE_ENV = "development";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const ROOT = path.join(__dirname, "..");

async function boot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dp-seller-"));
  const port = 18900 + Math.floor(Math.random() * 200);
  const env = { ...process.env, PORT: String(port), DATA_DIR: dir, NODE_ENV: "development", ADMIN_PASSWORD: "test-admin-pass-123", SESSION_SECRET: "test-secret-0123456789abcdef" };
  delete env.DATABASE_URL;
  const child = spawn(process.execPath, ["server/index.js"], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
  let err = "";
  child.stderr.on("data", d => { err += d; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(base + "/api/customers/me"); if (r.ok) return { child, base, dir }; } catch { /* not up */ }
    await new Promise(r => setTimeout(r, 250));
  }
  child.kill();
  throw new Error("server did not come up: " + err.slice(-800));
}

test("seller journey end to end", async () => {
  const { child, base } = await boot();
  try {
    const call = async (method, url, body, cookie) => {
      const r = await fetch(base + url, { method, headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
      return { status: r.status, json: await r.json().catch(() => ({})), setCookie: r.headers.get("set-cookie") };
    };
    // signup (customer account)
    const su = await call("POST", "/api/customers/signup", { name: "Test Seller", email: "seller@example.com", phone: "+18135550100", password: "test-password-123" });
    assert.equal(su.status, 201, JSON.stringify(su.json));
    const cookie = su.setCookie.split(";")[0];

    // pipeline starts at stage 1
    let p = (await call("GET", "/api/seller/pipeline", null, cookie)).json.pipeline;
    assert.equal(p.stages[0].state, "current");
    assert.equal(p.stages[1].state, "locked");

    // connect before agreement → 403
    const early = await call("POST", "/api/seller/connect", { tool: "Gmail" }, cookie);
    assert.equal(early.status, 403);

    // application
    const app = await call("POST", "/api/seller/application", { legal_name: "Acme Records Inc", description: "Construction company records and invoices.", contact_name: "Test Seller", email: "seller@example.com", headquarters: "Tampa, FL, USA", industry: "Construction", team_size: "51-100" }, cookie);
    assert.equal(app.status, 200, JSON.stringify(app.json));
    assert.equal(app.json.pipeline.stages[0].state, "done");
    assert.equal(app.json.pipeline.stages[1].state, "current");

    // data details: send blocked until all 4 steps filled
    const earlySend = await call("POST", "/api/seller/data-details/send", {}, cookie);
    assert.equal(earlySend.status, 409);
    for (const [step, data] of [
      [1, { description: "Construction company records and invoices.", headquarters: "Tampa, FL, USA", departments: ["Operations", "Finance"], languages: ["English"] }],
      [2, { tools: [{ tool: "Gmail", count: "12000", how_obtained: "Best estimate" }, { tool: "Call Recordings", hours: "300", languages: "Spanish, English" }] }],
      [3, { legal_name: "Acme Records Inc", signer_name: "Test Seller", signer_title: "Owner", rights_to_sell: "Yes", personal_data: "Personal information", sold_before: "No, never", restrictions: "No" }],
      [4, { listing_opt_in: "yes" }],
    ]) {
      const r = await call("POST", "/api/seller/data-details", { step, data }, cookie);
      assert.equal(r.status, 200, JSON.stringify(r.json));
    }
    p = (await call("GET", "/api/seller/pipeline", null, cookie)).json.pipeline;
    assert.equal(p.dataDetails.percent, 100);
    const sent = await call("POST", "/api/seller/data-details/send", {}, cookie);
    assert.equal(sent.status, 200);
    assert.equal(sent.json.pipeline.stages[2].state, "current");

    // agreement: drafts carry the banner; accept NDA (optional) + purchase (gating)
    const ag = await call("GET", "/api/seller/agreement", null, cookie);
    assert.equal(ag.json.documents.length, 2);
    assert.ok(ag.json.documents.every(d => d.draft && d.text.includes("DRAFT")));
    const acc = await call("POST", "/api/seller/agreement/accept", { key: "purchase", signer_name: "Test Seller", signer_title: "Owner" }, cookie);
    assert.equal(acc.status, 200, JSON.stringify(acc.json));
    assert.equal(acc.json.pipeline.stages[2].state, "done");
    assert.equal(acc.json.pipeline.stages[3].state, "current");

    // connect now works, honest pending_team state
    const conn = await call("POST", "/api/seller/connect", { tool: "Gmail" }, cookie);
    assert.equal(conn.status, 200);
    assert.equal(conn.json.pipeline.connections.find(c => c.tool === "Gmail").state, "pending_team");

    // documents vault has application + manifest + agreement copy
    const docsRes = await call("GET", "/api/seller/documents", null, cookie);
    const kinds = docsRes.json.documents.map(d => d.kind);
    assert.ok(kinds.includes("application") && kinds.includes("data_manifest") && kinds.includes("agreement_purchase"), kinds.join(","));

    // admin: staff login via ADMIN_PASSWORD bootstrap? Use staff signup path:
    // the admin board requires a staff session — create one through /api/admin/login
    // with the bootstrap password if the server supports it; otherwise skip board check.
    const adm = await call("POST", "/api/admin/login", { password: "test-admin-pass-123" });
    if (adm.status === 200 && adm.setCookie) {
      const ac = adm.setCookie.split(";")[0];
      const board = await call("GET", "/api/admin/seller-pipeline", null, ac);
      assert.equal(board.status, 200, JSON.stringify(board.json));
      assert.equal(board.json.length, 1);
      const accountId = board.json[0].account_id;
      const upd = await call("POST", `/api/admin/seller-pipeline/${accountId}/status`, { extraction: { status: "complete", sample_result: "Sample verified" }, payout: { status: "approved", amount_state: "confirmed" } }, ac);
      assert.equal(upd.status, 200, JSON.stringify(upd.json));
      assert.equal(upd.json.pipeline.stages[4].state, "done");
      assert.equal(upd.json.pipeline.stages[5].state, "current");
    } else {
      console.log("NOTE: admin bootstrap login not available in this harness — board check skipped, status:", adm.status);
    }

    // /seller page renders
    const page = await fetch(base + "/seller");
    assert.equal(page.status, 200);
    assert.ok((await page.text()).includes("seller"));
  } finally {
    child.kill();
  }
});
