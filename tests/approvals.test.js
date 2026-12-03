// ============================================================
// Account approval queue tests (Phase E / P3 — Dec 3 2026).
//   node --test tests/approvals.test.js
// Boots the REAL server twice on the JSON-file db layer:
//   OFF boot (default): signups behave exactly as today — session
//     issued immediately, no pending flag; the queue reads empty
//     with switch_on:false. Nobody live can break.
//   ON boot (ACCOUNTS_REQUIRE_APPROVAL=true): BOTH doors gate —
//     seller and referrer signups return pending with NO session,
//     login is refused 403 (state pending), staff approve →
//     login works; staff decline → login stays refused 403
//     (state declined).
// ============================================================
const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const ROOT = path.join(__dirname, "..");

async function boot(extraEnv) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dp-appr-"));
  const port = 19300 + Math.floor(Math.random() * 200);
  const env = { ...process.env, PORT: String(port), DATA_DIR: dir, NODE_ENV: "development", ADMIN_PASSWORD: "test-admin-pass-123", SESSION_SECRET: "test-secret-0123456789abcdef", ...extraEnv };
  delete env.DATABASE_URL;
  if (!extraEnv || !("ACCOUNTS_REQUIRE_APPROVAL" in extraEnv)) delete env.ACCOUNTS_REQUIRE_APPROVAL;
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
const call = base => async (method, url, body, cookie) => {
  const r = await fetch(base + url, { method, headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => ({})), setCookie: r.headers.get("set-cookie") };
};

test("switch OFF (default): signups are immediate, queue empty", async () => {
  const { child, base } = await boot({});
  try {
    const c = call(base);
    const su = await c("POST", "/api/customers/signup", { name: "Off Seller", email: "off@example.com", password: "test-password-123" });
    assert.equal(su.status, 201, JSON.stringify(su.json));
    assert.ok(su.setCookie && su.setCookie.includes("dp_customer"), "session issued immediately");
    assert.equal(su.json.pending, undefined);
    const sa = await c("POST", "/api/affiliates/signup", { name: "Off Ref", email: "offref@example.com", password: "test-password-123" });
    assert.equal(sa.status, 201, JSON.stringify(sa.json));
    assert.ok(sa.setCookie && sa.setCookie.includes("dp_affiliate"), "referrer session issued immediately");
    const adm = await c("POST", "/api/admin/login", { password: "test-admin-pass-123" });
    const staff = adm.setCookie.split(";")[0];
    const q = await c("GET", "/api/admin/approvals?state=pending", null, staff);
    assert.equal(q.status, 200, JSON.stringify(q.json));
    assert.equal(q.json.switch_on, false);
    assert.deepEqual(q.json.items, []);
    // and login works straight away
    assert.equal((await c("POST", "/api/customers/login", { email: "off@example.com", password: "test-password-123" })).status, 200);
  } finally { child.kill(); }
});

test("switch ON: both doors gate, staff decide, gates lift or hold", async () => {
  const { child, base } = await boot({ ACCOUNTS_REQUIRE_APPROVAL: "true" });
  try {
    const c = call(base);
    const adm = await c("POST", "/api/admin/login", { password: "test-admin-pass-123" });
    const staff = adm.setCookie.split(";")[0];

    // seller door: pending, NO session, login refused
    const su = await c("POST", "/api/customers/signup", { name: "On Seller", email: "on@example.com", password: "test-password-123" });
    assert.equal(su.status, 201, JSON.stringify(su.json));
    assert.equal(su.json.pending, true);
    assert.ok(!su.setCookie || !su.setCookie.includes("dp_customer"), "no session while pending");
    const blocked = await c("POST", "/api/customers/login", { email: "on@example.com", password: "test-password-123" });
    assert.equal(blocked.status, 403, JSON.stringify(blocked.json));
    assert.equal(blocked.json.state, "pending");
    assert.ok(blocked.json.error_es, "bilingual gate message");

    // the queue shows the seller; approve → login works
    let q = await c("GET", "/api/admin/approvals?state=pending", null, staff);
    assert.equal(q.json.switch_on, true);
    const item = q.json.items.find(x => x.email === "on@example.com");
    assert.ok(item && item.kind === "customer");
    const dec = await c("POST", `/api/admin/approvals/customer/${item.id}/approve`, { note: "welcome" }, staff);
    assert.equal(dec.status, 200, JSON.stringify(dec.json));
    assert.equal((await c("POST", "/api/customers/login", { email: "on@example.com", password: "test-password-123" })).status, 200);
    // deciding twice → 409
    assert.equal((await c("POST", `/api/admin/approvals/customer/${item.id}/approve`, {}, staff)).status, 409);

    // decline holds the gate
    await c("POST", "/api/customers/signup", { name: "No Seller", email: "no@example.com", password: "test-password-123" });
    q = await c("GET", "/api/admin/approvals?state=pending", null, staff);
    const noItem = q.json.items.find(x => x.email === "no@example.com");
    assert.equal((await c("POST", `/api/admin/approvals/customer/${noItem.id}/decline`, {}, staff)).status, 200);
    const declined = await c("POST", "/api/customers/login", { email: "no@example.com", password: "test-password-123" });
    assert.equal(declined.status, 403);
    assert.equal(declined.json.state, "declined");

    // referrer door: same gate, same queue
    const sa = await c("POST", "/api/affiliates/signup", { name: "On Ref", email: "onref@example.com", password: "test-password-123" });
    assert.equal(sa.status, 201, JSON.stringify(sa.json));
    assert.equal(sa.json.pending, true);
    assert.ok(!sa.setCookie || !sa.setCookie.includes("dp_affiliate"), "no referrer session while pending");
    assert.equal((await c("POST", "/api/affiliates/login", { email: "onref@example.com", password: "test-password-123" })).status, 403);
    q = await c("GET", "/api/admin/approvals?state=pending&kind=affiliate", null, staff);
    const refItem = q.json.items.find(x => x.email === "onref@example.com");
    assert.ok(refItem && refItem.kind === "affiliate");
    assert.equal((await c("POST", `/api/admin/approvals/affiliate/${refItem.id}/approve`, {}, staff)).status, 200);
    assert.equal((await c("POST", "/api/affiliates/login", { email: "onref@example.com", password: "test-password-123" })).status, 200);
  } finally { child.kill(); }
});
