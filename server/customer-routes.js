// ============================================================
// Customer accounts (Dec 2 2026, Miguel's order — mounted by
// server/index.js).
//
// Public:
//   POST /api/customers/signup            create a customer account
//   POST /api/customers/login             email + password sign-in
//   POST /api/customers/recovery/start    forgot password — TWO channels:
//        channel "email": a secure reset link goes to the email on file
//        channel "sms":   a 6-digit recovery code goes by text to the
//                         phone on file (server/sms.js provider; when no
//                         SMS provider is configured the channel answers
//                         unavailable — a code is NEVER faked as sent)
//   POST /api/customers/recovery/reset-link   { token, password } from the email link
//   POST /api/customers/recovery/reset-code   { email, code, password } from the SMS code
// Customer (dp_customer cookie):
//   GET  /api/customers/me
//   GET  /api/customers/dashboard   account + the seller picture under
//                                   that email (folio/status, lead, booking)
//   POST /api/customers/logout
//
// Anti-enumeration: recovery/start answers the same shape whether or
// not the address has an account; the mail/text only goes out when an
// account exists. Only hashes of tokens/codes are stored.
// ============================================================
const crypto = require("crypto");
const staff = require("./staff");
const opt = require("./options");
const outbox = require("./outbox");
const sms = require("./sms");
const custAuth = require("./customer-auth");

const sha256hex = s => crypto.createHash("sha256").update(String(s)).digest("hex");
const SITE_BASE = () => (process.env.SITE_BASE_URL || process.env.DOOR1_PUBLIC_BASE_URL || "https://dataismoney.ai").replace(/\/+$/, "");
const pub = a => a && ({ id: a.id, name: a.name, email: a.email, phone: a.phone, active: a.active, created_at: a.created_at, last_login_at: a.last_login_at });
const PW_MIN = 10;

module.exports = function mount(app, { db, limiter, log, approvals }) {
  const audit = entry => (log ? log(entry) : Promise.resolve());
  const limit = typeof limiter === "function" ? limiter : ((req, res, next) => next());

  app.post("/api/customers/signup", limit(10, 10 * 60e3), async (req, res) => {
    const b = req.body || {};
    const name = opt.str(b.name, 120);
    const email = String(b.email || "").toLowerCase().trim();
    const phone = opt.str(b.phone, 40);
    if (!name || opt.emailError(email)) return res.status(400).json({ error: "name and a valid email are required" });
    if (!b.password || String(b.password).length < PW_MIN) return res.status(400).json({ error: `password must be at least ${PW_MIN} characters` });
    if (await db.getCustomerByEmail(email)) return res.status(409).json({ error_code: "email_taken", error: "a customer account with that email already exists — sign in instead" });
    const a = await db.createCustomerAccount({ id: crypto.randomUUID(), name, email, phone: phone || null, password_hash: staff.hashPassword(b.password) });
    audit({ actor: `customer:${email}`, action: "customer.signup", detail: { email } });
    // Phase E hook (Dec 3 2026): with ACCOUNTS_REQUIRE_APPROVAL on,
    // the new account waits as pending — NO session is issued until
    // a staff member approves it. Switch off (default): unchanged.
    const gate = approvals ? await approvals.onSignup("customer", a) : { pending: false };
    if (gate.pending) return res.status(201).json({ ok: true, pending: true, approval_state: "pending", customer: pub(a) });
    custAuth.issue(res, a);
    res.status(201).json({ ok: true, customer: pub(a) });
  });

  app.post("/api/customers/login", limit(8, 60e3), async (req, res) => {
    const email = String((req.body && req.body.email) || "").toLowerCase().trim();
    const pw = String((req.body && req.body.password) || "");
    const a = await db.getCustomerByEmail(email);
    if (!a || !a.active || !staff.verifyPassword(pw, a.password_hash)) {
      audit({ actor: `customer-login@${req.ip}`, action: "customer.login_failed", detail: { email } });
      return res.status(401).json({ error: "wrong email or password" });
    }
    // Phase E login gate (Dec 3 2026): a pending/declined account is
    // refused AFTER the password check, with the bilingual reason.
    if (approvals) { const block = await approvals.loginGate("customer", a.id); if (block) return res.status(block.status).json(block); }
    await db.touchCustomerLogin(a.id);
    audit({ actor: `customer:${email}`, action: "customer.login" });
    custAuth.issue(res, a);
    res.json({ ok: true, customer: pub(a) });
  });
  app.post("/api/customers/logout", (req, res) => { custAuth.clear(res); res.json({ ok: true }); });
  app.get("/api/customers/me", (req, res) => {
    const c = custAuth.customerOf(req);
    res.json(c ? { signedIn: true, customer: { email: c.email, name: c.name } } : { signedIn: false });
  });

  app.get("/api/customers/dashboard", custAuth.guard, async (req, res) => {
    const a = await db.getCustomerById(req.customer.id);
    if (!a || !a.active) return res.status(401).json({ error: "customer sign in required" });
    const summary = await db.getCustomerSellerSummary(a.email);
    res.json({ customer: pub(a), ...summary });
  });

  /* ================= forgot password — two channels ================= */
  app.post("/api/customers/recovery/start", limit(10, 10 * 60e3), async (req, res) => {
    const b = req.body || {};
    const email = String(b.email || "").toLowerCase().trim();
    const channel = b.channel === "sms" ? "sms" : "email";
    const lang = b.lang === "es" ? "es" : "en";
    if (opt.emailError(email)) return res.status(400).json({ error: "a valid email is required" });
    // SMS with no provider configured: say so plainly instead of
    // accepting the request and faking a send (dev/test exempt — the
    // code rides the response there, like the funnel's email gate).
    if (channel === "sms" && !sms.configured() && process.env.NODE_ENV === "production")
      return res.status(503).json({ error_code: "sms_unavailable", error: "Text-message recovery is not available yet — use the email option and we will send you a reset link." });
    const a = await db.getCustomerByEmail(email);
    const out = { ok: true, channel };
    if (a && a.active) {
      const id = crypto.randomUUID();
      const token = crypto.randomBytes(32).toString("hex");
      const code = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
      const expires = new Date(Date.now() + 30 * 60e3);
      await db.createCustomerRecovery({ id, account_id: a.id, channel, token_hash: sha256hex(token), code_hash: sha256hex(code), expires_at: expires.toISOString() });
      if (channel === "email") {
        const link = `${SITE_BASE()}/reset-password?t=${token}&lang=${lang}`;
        const mail = lang === "es"
          ? { subject: "DATA Patrimonio — restablece tu contraseña",
              body: `Hola ${a.name},\n\nPediste restablecer la contraseña de tu cuenta de DATA Patrimonio. Toca este enlace para crear una contraseña nueva:\n\n${link}\n\nEl enlace vence en 30 minutos y solo se puede usar una vez. Si no pediste esto, ignora este correo — tu contraseña no cambia.\n\nDATA Patrimonio` }
          : { subject: "DATA Patrimonio — reset your password",
              body: `Hi ${a.name},\n\nYou asked to reset the password on your DATA Patrimonio account. Tap this link to set a new password:\n\n${link}\n\nThe link expires in 30 minutes and can be used once. If you didn't request this, ignore this email — your password won't change.\n\nDATA Patrimonio` };
        const sent = await outbox.queue(db, { kind: "customer_password_reset", channel: "email", to_email: a.email, to_name: a.name, subject: mail.subject, body: mail.body, created_by: "customer_recovery" });
        audit({ actor: `customer:${a.email}`, action: "customer.recovery_email", detail: { id, outbox: sent && sent.id, status: sent && sent.status } });
        out.delivery = sent && sent.status;
      } else {
        if (!a.phone) {
          audit({ actor: `customer:${a.email}`, action: "customer.recovery_sms_nophone", detail: { id } });
          out.delivery = "no_phone_on_file";
        } else {
          const text = lang === "es"
            ? `DATA Patrimonio: tu código para restablecer tu contraseña es ${code}. Vence en 30 minutos. Si no pediste esto, ignora este mensaje.`
            : `DATA Patrimonio: your password reset code is ${code}. It expires in 30 minutes. If you didn't request this, ignore this message.`;
          const sent = await sms.sendSms(a.phone, text);
          audit({ actor: `customer:${a.email}`, action: "customer.recovery_sms", detail: { id, status: sent.status, sid: sent.sid || null, reason: sent.reason || null } });
          out.delivery = sent.status;   // "sent" | "stubbed" | "failed" — never dressed up
          out.phone_hint = "•••" + sms.normalizePhone(a.phone).slice(-4);
          // Local/test only: with the SMS provider unconfigured the text
          // cannot leave the building, so the code rides the response
          // (same rule as the funnel's email-verification dev_code).
          if (sent.status === "stubbed" && process.env.NODE_ENV !== "production") out.dev_code = code;
        }
      }
      out.expires_at = expires.toISOString();
    }
    res.status(202).json(out);
  });

  async function finishReset(req, res, a, recoveryId) {
    const pw = String((req.body && req.body.password) || "");
    if (pw.length < PW_MIN) return res.status(400).json({ error: `password must be at least ${PW_MIN} characters` });
    const updated = await db.updateCustomerPassword(a.id, staff.hashPassword(pw));
    if (!updated) return res.status(404).json({ error: "account not found" });
    await db.markCustomerRecoveryUsed(recoveryId);
    await db.invalidateCustomerRecoveries(a.id, recoveryId);
    audit({ actor: `customer:${a.email}`, action: "customer.password_reset", detail: { recovery: recoveryId } });
    custAuth.issue(res, updated);
    res.json({ ok: true, customer: pub(updated) });
  }

  // From the email link: /reset-password page posts the token here.
  app.post("/api/customers/recovery/reset-link", limit(10, 10 * 60e3), async (req, res) => {
    const token = String((req.body && req.body.token) || "");
    const rec = token ? await db.getCustomerRecoveryByTokenHash(sha256hex(token)) : null;
    if (!rec || rec.used_at) return res.status(400).json({ error_code: "recovery_invalid", error: "That reset link isn't valid or was already used — request a fresh one." });
    if (Date.parse(rec.expires_at) < Date.now()) return res.status(400).json({ error_code: "recovery_expired", error: "That reset link expired — request a fresh one." });
    const a = await db.getCustomerById(rec.account_id);
    if (!a || !a.active) return res.status(400).json({ error_code: "recovery_invalid", error: "That reset link isn't valid — request a fresh one." });
    return finishReset(req, res, a, rec.id);
  });

  // From the SMS code: email + 6-digit code + new password.
  app.post("/api/customers/recovery/reset-code", limit(10, 10 * 60e3), async (req, res) => {
    const b = req.body || {};
    const email = String(b.email || "").toLowerCase().trim();
    const a = await db.getCustomerByEmail(email);
    if (!a || !a.active) return res.status(400).json({ error_code: "recovery_invalid", error: "That code isn't valid — request a fresh one." });
    const rec = await db.getLatestCustomerRecovery(a.id, "sms");
    if (!rec || rec.used_at) return res.status(400).json({ error_code: "recovery_invalid", error: "That code isn't valid — request a fresh one." });
    if (Date.parse(rec.expires_at) < Date.now()) return res.status(400).json({ error_code: "recovery_expired", error: "That code expired — request a fresh one." });
    if ((rec.attempts || 0) >= 5) return res.status(429).json({ error_code: "recovery_locked", error: "Too many wrong codes — request a fresh one." });
    const given = sha256hex(String(b.code || "").trim());
    const want = rec.code_hash || "";
    if (!(want.length === given.length && crypto.timingSafeEqual(Buffer.from(want), Buffer.from(given)))) {
      await db.bumpCustomerRecoveryAttempts(rec.id);
      return res.status(400).json({ error_code: "recovery_code_mismatch", error: "That code does not match — check the text message and try again." });
    }
    return finishReset(req, res, a, rec.id);
  });

  return {};
};
