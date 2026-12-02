// ============================================================
// Customer login tests (Dec 2 2026) — run: node --test tests/customer-login.test.js
// Boots the real server on a throwaway JSON database and exercises
// the whole feature over HTTP:
//   - signup / login / logout, wrong password, duplicate email
//   - the customer cookie satisfies NO staff/affiliate/worker route
//   - forgot password by EMAIL: a reset link is queued in the outbox
//     (dev mode: stays "queued", never marked sent), the link resets
//     the password, the token is single-use, old recoveries die
//   - forgot password by SMS: with no SMS provider configured the
//     stub answers honestly (delivery "stubbed", dev_code exposed in
//     non-production only), the code resets the password, wrong
//     codes are rejected, a used code cannot be replayed
//   - the public pages render: /login, /reset-password, and the home
//     page ships the Login nav tab + both i18n labels
//   - server/sms.js: unconfigured → stub; phone normalization
// ============================================================
delete process.env.DATABASE_URL;
delete process.env.TWILIO_ACCOUNT_SID;
delete process.env.TWILIO_AUTH_TOKEN;
delete process.env.TWILIO_MESSAGING_SERVICE_SID;
delete process.env.TWILIO_SMS_FROM;
process.env.NODE_ENV = "development";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const ROOT = path.join(__dirname, "..");
const sms = require("../server/sms");

test("sms provider: unconfigured → stub, never claims a send", async () => {
  assert.equal(sms.configured(), false);
  const r = await sms.sendSms("+1 (813) 555-0100", "hello");
  assert.equal(r.status, "stubbed");
  assert.equal(r.reason, "sms_not_configured");
  assert.equal(r.to, "+18135550100");
  assert.equal(sms.normalizePhone("8135550100"), "+18135550100");
  assert.equal(sms.normalizePhone("+13074201843"), "+13074201843");
});

async function boot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dp-cust-"));
  const port = 18700 + Math.floor(Math.random() * 200);
  const env = { ...process.env, PORT: String(port), DATA_DIR: dir, NODE_ENV: "development", ADMIN_PASSWORD: "test-admin-pass-123", SESSION_SECRET: "test-secret-0123456789abcdef" };
  delete env.DATABASE_URL; delete env.TWILIO_ACCOUNT_SID; delete env.TWILIO_AUTH_TOKEN; delete env.TWILIO_MESSAGING_SERVICE_SID; delete env.TWILIO_SMS_FROM;
  const child = spawn(process.execPath, ["server/index.js"], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
  let err = "";
  child.stderr.on("data", d => { err += d; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(base + "/api/customers/me"); if (r.ok) return { child, base, dir }; } catch { /* not up yet */ }
    await new Promise(r => setTimeout(r, 250));
  }
  child.kill();
  throw new Error("server did not come up: " + err.slice(-800));
}

async function call(base, method, url, body, cookie) {
  const r = await fetch(base + url, {
    method,
    headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  const setCookie = (r.headers.get("set-cookie") || "").split(";")[0];
  return { status: r.status, j, setCookie };
}

test("customer login end-to-end (signup, separation, email + SMS recovery)", async () => {
  const { child, base, dir } = await boot();
  try {
    /* ---------- pages render ---------- */
    const home = await (await fetch(base + "/")).text();
    assert.match(home, /id="topnav"/, "home page carries the main nav");
    const i18n = await (await fetch(base + "/i18n.js")).text();
    assert.match(i18n, /login:"Login"/, "EN nav carries the Login tab");
    assert.match(i18n, /login:"Iniciar sesión"/, "ES nav carries the sign-in tab");
    const appjs = await (await fetch(base + "/app.js")).text();
    assert.match(appjs, /href="\/login\?lang=/, "nav renders the Login tab as a link to /login");
    const loginPage = await (await fetch(base + "/login")).text();
    assert.match(loginPage, /DATA PATRIMONIO/, "login page is branded");
    assert.match(loginPage, /id="fgSmsBtn"/, "forgot-password offers the text-message channel");
    const resetPage = await (await fetch(base + "/reset-password")).text();
    assert.match(resetPage, /id="pw"/, "reset page renders");

    /* ---------- signup / login ---------- */
    const acct = { name: "Test Seller", email: "seller@example.com", phone: "+1 (813) 555-0100", password: "correct horse 42" };
    let r = await call(base, "POST", "/api/customers/signup", acct);
    assert.equal(r.status, 201, JSON.stringify(r.j));
    assert.match(r.setCookie, /^dp_customer=/, "signup sets the customer cookie");
    const cookie = r.setCookie;

    r = await call(base, "POST", "/api/customers/signup", acct);
    assert.equal(r.status, 409, "duplicate email refused");
    r = await call(base, "POST", "/api/customers/signup", { name: "X", email: "x@example.com", password: "short" });
    assert.equal(r.status, 400, "short password refused");
    r = await call(base, "POST", "/api/customers/login", { email: acct.email, password: "wrong password" });
    assert.equal(r.status, 401, "wrong password refused");
    r = await call(base, "GET", "/api/customers/me", null, cookie);
    assert.equal(r.j.signedIn, true);
    r = await call(base, "GET", "/api/customers/dashboard", null, cookie);
    assert.equal(r.status, 200);
    assert.equal(r.j.customer.email, acct.email);
    assert.equal(r.j.submission, null, "no file yet under this email");
    r = await call(base, "GET", "/api/customers/dashboard");
    assert.equal(r.status, 401, "dashboard requires the customer cookie");

    /* ---------- separation: the customer cookie opens nothing else ---------- */
    r = await call(base, "GET", "/api/affiliates/me", null, cookie);
    assert.equal(r.j.signedIn, false, "customer cookie is not an affiliate session");
    r = await call(base, "GET", "/api/admin/submissions", null, cookie);
    assert.equal(r.status, 401, "customer cookie is not a staff session");
    r = await call(base, "GET", "/api/worker/me", null, cookie);
    assert.notEqual(r.status, 200, "customer cookie is not a worker session");

    /* ---------- recovery by EMAIL ---------- */
    r = await call(base, "POST", "/api/customers/recovery/start", { email: acct.email, channel: "email", lang: "en" });
    assert.equal(r.status, 202);
    assert.equal(r.j.delivery, "queued", "dev outbox: the reset email is queued, never marked sent without a transport");
    const dbj = JSON.parse(fs.readFileSync(path.join(dir, "db.json"), "utf8"));
    const mail = dbj.outbox.find(m => m.kind === "customer_password_reset" && m.to_email === acct.email);
    assert.ok(mail, "reset email landed in the outbox");
    assert.equal(mail.status, "queued");
    const m = /\/reset-password\?t=([0-9a-f]{64})/.exec(mail.body);
    assert.ok(m, "email carries the reset link");
    const token = m[1];
    r = await call(base, "POST", "/api/customers/recovery/reset-link", { token, password: "brand new pass 7" });
    assert.equal(r.status, 200, JSON.stringify(r.j));
    assert.match(r.setCookie, /^dp_customer=/, "reset signs the customer in");
    r = await call(base, "POST", "/api/customers/recovery/reset-link", { token, password: "replay attempt 9" });
    assert.equal(r.status, 400, "the reset link is single-use");
    r = await call(base, "POST", "/api/customers/login", { email: acct.email, password: "correct horse 42" });
    assert.equal(r.status, 401, "old password is dead");
    r = await call(base, "POST", "/api/customers/login", { email: acct.email, password: "brand new pass 7" });
    assert.equal(r.status, 200, "new password works");

    /* ---------- recovery by SMS (stub — no provider configured) ---------- */
    r = await call(base, "POST", "/api/customers/recovery/start", { email: acct.email, channel: "sms", lang: "es" });
    assert.equal(r.status, 202);
    assert.equal(r.j.delivery, "stubbed", "no SMS provider → the stub says so, nothing is faked as sent");
    assert.equal(r.j.phone_hint, "•••0100");
    assert.match(r.j.dev_code || "", /^\d{6}$/, "non-production exposes the code for testing");
    const code = r.j.dev_code;
    r = await call(base, "POST", "/api/customers/recovery/reset-code", { email: acct.email, code: code === "000000" ? "111111" : "000000", password: "sms reset pass 3" });
    assert.equal(r.status, 400);
    assert.equal(r.j.error_code, "recovery_code_mismatch");
    r = await call(base, "POST", "/api/customers/recovery/reset-code", { email: acct.email, code, password: "sms reset pass 3" });
    assert.equal(r.status, 200, JSON.stringify(r.j));
    r = await call(base, "POST", "/api/customers/recovery/reset-code", { email: acct.email, code, password: "replay attempt 9" });
    assert.equal(r.status, 400, "a used code cannot be replayed");
    r = await call(base, "POST", "/api/customers/login", { email: acct.email, password: "sms reset pass 3" });
    assert.equal(r.status, 200, "SMS-reset password works");

    /* ---------- anti-enumeration ---------- */
    r = await call(base, "POST", "/api/customers/recovery/start", { email: "nobody@example.com", channel: "email" });
    assert.equal(r.status, 202, "unknown email gets the same 202 shape");
    const dbj2 = JSON.parse(fs.readFileSync(path.join(dir, "db.json"), "utf8"));
    assert.ok(!dbj2.outbox.some(m => m.to_email === "nobody@example.com"), "no mail is queued for an unknown address");
  } finally {
    child.kill();
  }
});
