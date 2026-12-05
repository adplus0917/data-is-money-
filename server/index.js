// ============================================================
// DATA Patrimonio — web server
// Serves the seller site (public/), the team panel (public/admin.html)
// and the API the pages call. Start with:  npm start
// ============================================================
const path = require("path");
const crypto = require("crypto");
const dns = require("dns").promises;
const fs = require("fs");
const express = require("express");
const multer = require("multer");

const db = require("./db");
const storage = require("./storage");
const auth = require("./auth");
const staff = require("./staff");
const { valueDataset, ENGINE_VERSION } = require("./engine");
const opt = require("./options");
const zoom = require("./zoom");
const outbox = require("./outbox");
const { answerChat } = require("./chat");

const app = express();
const PORT = Number(process.env.PORT || 3000);
const PUBLIC = path.join(__dirname, "..", "public");

app.set("trust proxy", 1);           // correct client IPs behind Render/Railway's proxy
app.disable("x-powered-by");

/* ---------- security headers on every response ---------- */
const STAGING_ORIGIN = (() => {
  if (process.env.STAGING_PUBLIC_ORIGIN) return process.env.STAGING_PUBLIC_ORIGIN;
  try { return process.env.STAGING_S3_ENDPOINT ? new URL(process.env.STAGING_S3_ENDPOINT).origin : (process.env.STAGING_BUCKET ? "https://*.amazonaws.com" : ""); } catch (e) { return ""; }
})();
app.use((req, res, next) => {
  res.setHeader("Content-Security-Policy", [
    "default-src 'self'",
    // Turnstile origins are allowed ONLY when a site key is configured;
    // with no key set the CSP is byte-identical to before (gate inert).
    "script-src 'self'" + (process.env.TURNSTILE_SITE_KEY ? " https://challenges.cloudflare.com" : ""),
    ...(process.env.TURNSTILE_SITE_KEY ? ["frame-src https://challenges.cloudflare.com"] : []),
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src https://fonts.gstatic.com",
    "img-src 'self' data:",
    "connect-src 'self'" + (STAGING_ORIGIN ? " " + STAGING_ORIGIN : ""),   // large uploads go straight to the staging bucket
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; "));
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "same-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  if (process.env.NODE_ENV === "production") res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  next();
});

/* ---------- simple per-IP rate limits (in memory) ---------- */
function limiter(max, windowMs) {
  const hits = new Map();
  setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (v.reset < now) hits.delete(k); }, windowMs).unref();
  return (req, res, next) => {
    const now = Date.now(), k = req.ip;
    const h = hits.get(k) || { n: 0, reset: now + windowMs };
    if (h.reset < now) { h.n = 0; h.reset = now + windowMs; }
    h.n++; hits.set(k, h);
    if (h.n > max) return res.status(429).json({ error: "too many requests, try again later" });
    next();
  };
}

app.use("/api/submissions", express.json({ limit: "2mb" }));   // a drawn signature travels as a PNG data URL
app.use(express.json({ limit: "100kb" }));

/* ---------- pages ---------- */
app.get("/engine.js", (req, res) => res.type("application/javascript").sendFile(path.join(__dirname, "engine.js")));
app.get("/admin", (req, res) => res.sendFile(path.join(PUBLIC, "admin.html")));
app.use(express.static(PUBLIC, { extensions: ["html"], maxAge: "1h", setHeaders: (res, filePath) => { if (filePath.endsWith(".html")) { res.setHeader("Cache-Control", "no-cache"); } } }));
app.get("/health", (req, res) => res.json({ ok: true, db: db.kind, engine: ENGINE_VERSION }));

/* ---------- panel access module + caller engine (Nov 29 2026) ----------
   Mounted BEFORE the vault/console routers so its /api/admin bridge runs
   first: module sessions get req.staff synthesized + lane checks + activity
   stamps; legacy sessions pass through untouched. See server/access-bridge.js. */
require("./access-bridge")(app, { db });

/* ---------- vault: uploads to the staging bucket + team vault API (when configured) ---------- */
const vault = require("./vault-routes")(app, { db, auth, limiter });
/* ---------- Door 1: one-link cloud connect (seller's own Drive/Dropbox,
   read-only OAuth, server-to-server pull into staging). Mounts disabled
   unless DOOR1_ENABLED=1 + token/state secrets are set. ---------- */
require("./cloud/routes")(app, { db, limiter });
const { audit } = require("../vault/lib/audit");
const log = (entry) => (db.pool ? audit(db.pool, entry).catch(e => console.error("audit", e.message)) : Promise.resolve());
/* Account approval queue (Phase E / P3, Dec 3 2026): one switch
   (ACCOUNTS_REQUIRE_APPROVAL, default OFF — D-P3 is Miguel's word)
   gates BOTH self-serve doors. The hooks ride into the customer
   and affiliate mounts below; the staff queue mounts here. */
const approvals = require("./approvals-routes").createApprovals({ db, log });
approvals.mount(app, { limiter });
require("./console-routes")(app, { db, limiter, log });
// DATA Affiliate Program (Idea #16): self-service affiliate accounts,
// the permanent ref stamp on leads, and the close-only accrual ledger.
// Its admin endpoints live under /api/admin/console/affiliates/* and
// render in their OWN "Affiliates" tab of the team panel — separate
// from the leads/CRM tabs by Miguel's direction (Nov 30 2026).

/* ---------- seller intake backend (Dec 5 2026, on the Dec 4
   blueprint Part 3): details first → agreement second →
   connect-and-pull last. The intake rides the same folio model;
   the signed-agreement gate is enforced in server/intake.js,
   server/db.js and server/intake-routes.js. ---------- */
require("./intake-routes")(app, { db, limiter, log });
require("./affiliate-routes")(app, { db, limiter, log, approvals });
// Referrer paperwork vault (P2, Dec 3 2026): the referrer's own
// documents (agreement copy once legal issues it, tax/payment
// records) under /api/affiliates/documents + the console tab.
require("./affiliate-documents-routes")(app, { db, limiter, log });
// Customer accounts (Dec 2 2026, Miguel's order): the public Login tab
// leads here — customer signup/login (dp_customer cookie, separate
// from staff/affiliate/worker sessions) and forgot-password recovery
// over TWO channels: a reset link by email, or a 6-digit code by SMS
// to the phone on file (server/sms.js provider interface).
require("./customer-routes")(app, { db, limiter, log, approvals });
// Seller pipeline (Dec 2 2026, Miguel's roadmap order): the
// connected journey on the customer account — Application →
// Data Details → Agreement (draft paper) → Connect Tools →
// Extraction → Payout — at /seller, APIs under /api/seller/*,
// admin board under /api/admin/seller-pipeline.
require("./seller-routes")(app, { db, limiter, log });

/* ---------- built-in smart agent (Nov 30 2026, Miguel's direction:
   every site we build carries the same agent inside it) ----------
   POST /api/agent/chat + GET /api/agent/status — see
   server/agent-routes.js and server/agent/ (core + DATA adapter). */
require("./agent-routes")(app, { db, limiter, log });

/* ---------- crew uploads: public /u/<token> photo/video upload links
   into the Backblaze B2 crewuploads bucket (isolated router; disabled
   unless UPLOAD_COMPANIES + B2_* env are set — see server/crew-upload.js) ---------- */
require("./crew-upload")(app, { limiter, db });

/* ---------- worker (non-admin) data-room accounts + per-customer folders
   (Nov 27 2026): workers sign in at /work, see only assigned customers,
   can never open masters, every open logged — see server/worker-routes.js ---------- */
const workerApi = require("./worker-routes")(app, { db, limiter, log });
app.get("/api/config", (req, res) => res.json({ vault: vault.enabled, maxSampleMb: storage.MAX_MB, maxDirectGb: Number(process.env.MAX_DIRECT_UPLOAD_GB || 5) }));

/* ---------- public API (used by the seller funnel) ---------- */

// Step 4 preview. The browser also computes this locally with the same engine file.
app.post("/api/valuation", limiter(120, 60e3), (req, res) => {
  const a = opt.checkAnswers(req.body && req.body.answers);
  if (!a.ok) return res.status(400).json({ error: a.error });
  res.json(valueDataset(opt.toEngineInput(a.answers)));
});

// Step 5 submit: validate, recompute the estimate on the server, assign folio, save.
app.post("/api/submissions", limiter(20, 10 * 60e3), async (req, res) => {
  try {
    const b = req.body || {};
    const a = opt.checkAnswers(b.answers);
    if (!a.ok) return res.status(400).json({ error: a.error });
    const c = opt.checkContact(b.contact);
    if (!c.ok) return res.status(400).json({ error: c.error });
    if (!Array.isArray(b.manifest) || b.manifest.length !== opt.MANIFEST_ITEMS || !b.manifest.every(x => x === true))
      return res.status(400).json({ error: "every manifest item must be confirmed" });
    // Email proof (Nov 30 2026): signed paperwork is only accepted under
    // an address that confirmed the verification email at the gate.
    if (c.contact.email && !(await db.hasVerifiedEmail(c.contact.email)))
      return res.status(403).json({ error_code: "email_not_verified", error: "Please confirm your email address first: we sent a confirmation link and a code to that address at the valuation step. Open the link (or enter the code), then submit again." });

    const v = valueDataset(opt.toEngineInput(a.answers));
    const uploadToken = crypto.randomBytes(24).toString("hex");
    const row = await db.createSubmission({
      ...a.answers, ...c.contact,
      estimate_low: v.low, estimate_high: v.high, estimate_point: v.point, tier: v.tier, score: v.score,
      breakdown: v.breakdown, engine_version: ENGINE_VERSION,
      lang: b.lang === "es" ? "es" : "en",
      upload_token_hash: crypto.createHash("sha256").update(uploadToken).digest("hex"),
    });
    notify(row).catch(() => {});
    // Miguel's fixed per-customer folder set (intake / incoming /
    // verified master / working copy / buyer view / contracts /
    // correspondence / offers) is created with the customer.
    if (workerApi && workerApi.ensureFolders) workerApi.ensureFolders(row.folio).catch(() => {});
    // If this seller booked an appointment earlier in the same session,
    // tie the booking to the folio so the team sees one connected record.
    if (Number(b.booking_id)) { try { await db.setBookingFolio(Number(b.booking_id), row.folio); } catch (e) { /* booking link is best-effort */ } }
    log({ actor: "seller:" + row.folio, action: "submission.signed", folio: row.folio, detail: { track: row.track, estimate: [row.estimate_low, row.estimate_high], ip: req.ip } });
    // Seller confirmation (Nov 30 2026, Miguel's order — the root-cause
    // fix for Andrea's silent run: this route emailed the TEAM via
    // notify() but NEVER the submitter, and the done screen carried no
    // receipt). The submitter now gets a receipt email from hola@ via
    // the outbox (folio + what was received + next steps + the honest
    // timeline; NO prices or promises), and the response carries a
    // confirmation object the done screen renders as the on-screen
    // receipt. Best-effort like the booking confirmation: the
    // submission is the record of truth and never fails on email.
    let confirmation = null;
    if (row.email) {
      confirmation = { folio: row.folio, email: row.email, company: row.company_name, email_status: null };
      try {
        const es = row.lang === "es";
        const mail = es
          ? { subject: `DATA Patrimonio — recibimos tu documentación (folio ${row.folio})`,
              body: `Hola ${row.owner_name},\n\nRecibimos tu documentación. Este correo es tu comprobante.\n\nReferencia (folio): ${row.folio}\nEmpresa: ${row.company_name}\nLo que recibimos: tu registro firmado de intención de compra, tu manifiesto de datos confirmado y tus respuestas de la valoración.\n\nQué sigue:\n1. Nuestro equipo revisa todo lo que enviaste.\n2. Te contactamos para pedirte una muestra pequeña de tus datos.\n3. Si la muestra confirma lo que declaraste, envías la entrega completa — el pago se hace cuando se apruebe la entrega completa, no solo la muestra.\n\nTiempos, con honestidad: revisamos cada archivo personalmente y no sabemos cuánto vale tu data hasta revisarla toda. Quien te dé un precio antes de verla, tampoco lo sabe.\n\nPara enviar tu muestra, usa el enlace privado de carga en tu pantalla de confirmación en dataismoney.ai. Si lo pierdes, responde a este correo y te lo reenviamos.\n\nGracias,\nDATA Patrimonio` }
          : { subject: `DATA Patrimonio — we received your paperwork (folio ${row.folio})`,
              body: `Hi ${row.owner_name},\n\nWe received your paperwork. This email is your receipt.\n\nReference (folio): ${row.folio}\nCompany: ${row.company_name}\nWhat we received: your signed purchase-intent record, your confirmed data manifest, and your screening answers.\n\nWhat happens next:\n1. Our team reviews everything you sent.\n2. We contact you to ask for a small sample of your data.\n3. If the sample confirms what you declared, you send the full delivery — payment follows approval of the FULL delivery, not just the sample.\n\nHonest timing: we review every file personally, and we don't know what your data is worth until we go through all of it. Anyone who names a price before looking doesn't know either.\n\nTo send your sample, use the private upload link on your confirmation screen at dataismoney.ai. If you lose it, reply to this email and we will resend it.\n\nThank you,\nDATA Patrimonio` };
        const sent = await outbox.queue(db, { kind: "submission_confirmation", channel: "email", to_email: row.email, to_name: row.owner_name, subject: mail.subject, body: mail.body, folio: row.folio, created_by: "submission" });
        confirmation.email_status = sent && sent.status;
        log({ actor: "system", action: "submission.confirmation_email", folio: row.folio, detail: { outbox: sent && sent.id, status: sent && sent.status } });
      } catch (e) { console.error("submission confirmation email failed", e); }
    }
    res.status(201).json({ folio: row.folio, valuation: v, uploadToken, confirmation });
  } catch (e) {
    console.error("submission failed", e);
    res.status(500).json({ error: "could not save, please try again" });
  }
});

// Step 6 sample upload. Needs the private token returned at submit.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: storage.MAX_MB * 1048576, files: 10 },
  fileFilter: (req, file, cb) => cb(null, storage.allowed(file.originalname)),
});
app.post("/api/submissions/:folio/samples", limiter(40, 10 * 60e3), (req, res, next) => {
  upload.array("files", 10)(req, res, err => {
    if (err) return res.status(400).json({ error: err.code === "LIMIT_FILE_SIZE" ? `file too large (max ${storage.MAX_MB} MB)` : "upload failed" });
    next();
  });
}, async (req, res) => {
  try {
    const folio = String(req.params.folio);
    const token = String(req.get("X-Upload-Token") || "");
    const hash = await db.getUploadTokenHash(folio);
    const given = crypto.createHash("sha256").update(token).digest("hex");
    if (!hash || hash.length !== given.length || !crypto.timingSafeEqual(Buffer.from(hash), Buffer.from(given)))
      return res.status(403).json({ error: "upload link not valid" });
    const files = req.files || [];
    if (!files.length) return res.status(400).json({ error: "no accepted files (allowed: " + storage.ALLOWED.join(" ") + ")" });
    if ((await db.countSamples(folio)) + files.length > 10) return res.status(400).json({ error: "max 10 sample files per folio" });
    const saved = [];
    for (const f of files) {
      const stored = await storage.save(f);
      const id = await db.addSample(folio, { stored_name: stored, original_name: opt.str(f.originalname, 200), size_bytes: f.size, mime: f.mimetype });
      saved.push({ id, name: f.originalname, size: f.size });
    }
    res.status(201).json({ saved });
  } catch (e) {
    console.error("upload failed", e);
    res.status(500).json({ error: "upload failed" });
  }
});

// Feedback box on every step — plus step "general" for the prominent
// top-of-page "Déjanos tu comentario" button (soft launch, Nov 24 2026).
app.post("/api/feedback", limiter(30, 10 * 60e3), async (req, res) => {
  const b = req.body || {};
  const comment = opt.str(b.comment, 500);
  const step = String(b.step || "").slice(0, 10);
  if (!comment || !(/^[1-6]$/.test(step) || step === "general")) return res.status(400).json({ error: "comment and step required" });
  const folio = /^DP-\d{4}-\d{4,}$/.test(b.folio || "") ? b.folio : null;
  try { await db.addFeedback({ step, folio, comment, lang: b.lang === "es" ? "es" : "en" }); res.status(201).json({ ok: true }); }
  catch (e) { console.error(e); res.status(500).json({ error: "could not save" }); }
});

/* ---------- live chat (soft launch) ----------
   Answers come ONLY from server/chat.js's curated knowledge base (the site's
   own approved copy). Out-of-scope questions get a plain hand-off to
   WhatsApp/email — never an invented answer. Every exchange is logged and
   readable in the team panel. */
app.post("/api/chat", limiter(60, 10 * 60e3), async (req, res) => {
  const b = req.body || {};
  const message = opt.str(b.message, 1000);
  if (!message) return res.status(400).json({ error: "message required" });
  const lang = b.lang === "es" ? "es" : "en";
  try {
    let sid = Number(b.sessionId) || null;
    if (sid && !(await db.chatSessionExists(sid))) sid = null;
    const ans = answerChat(message, lang);
    const v = await db.addChatMessage({ session_id: sid, role: "visitor", text: message, lang, ip: req.ip });
    sid = v.session_id;
    await db.addChatMessage({ session_id: sid, role: "bot", topic: ans.topic, text: ans.text, lang });
    res.json({ sessionId: sid, reply: ans.text, topic: ans.topic, inScope: ans.inScope, handoff: ans.handoff });
  } catch (e) { console.error("chat failed", e); res.status(500).json({ error: "could not save" }); }
});

// "Send by email" — the chat's email escape and the Contact window form.
// The visitor's email is checked with the SAME validator as the funnel
// (server/options.js emailError — a ".jet" ending is rejected).
app.post("/api/contact", limiter(20, 10 * 60e3), async (req, res) => {
  const b = req.body || {};
  const email = opt.str(b.email, 200);
  const message = opt.str(b.message, 2000);
  const name = opt.str(b.name, 160);
  // Deal track, sent by the price gate with the lead (single value since
  // Nov 25 2026: compra_directa). Optional for the plain contact form.
  const track = b.track == null || b.track === "" ? null : (opt.TRACKS.includes(b.track) ? b.track : undefined);
  if (track === undefined) return res.status(400).json({ error: "unknown track" });
  if (!message) return res.status(400).json({ error: "message required" });
  const err = opt.emailError(email);
  if (err === "tld") return res.status(400).json({ error_code: "email_tld", error: "That email ending is not a real domain — for example, .jet is not valid. Did you mean .com? Check the ending (.com, .net, .org…)" });
  if (err) return res.status(400).json({ error_code: "email_format", error: "That email is not in a valid format. It should look like name@company.com, with no spaces." });
  try { await db.addContactMessage({ name, email, message, lang: b.lang === "es" ? "es" : "en", track }); res.status(201).json({ ok: true }); }
  catch (e) { console.error(e); res.status(500).json({ error: "could not save" }); }
});

/* ---------- funnel lead capture (Nov 26 2026, Miguel's direct order) ----------
   The price gate now saves a structured LEAD (not just a message): name,
   company name, email, optional WhatsApp/phone, and the five qualifier
   answers (industry, data-sharing authority, employee band, years band,
   position — the competitor questionnaire Miguel walked). The lead lands
   in the leads table, which is the CRM calling list the Panama team
   works from the staff console (status + assignee + Unassigned queue).
   The gate ALSO writes the legacy contact_messages row (the client sends
   the same human-readable summary lines it always did, extended with the
   qualifier answers) so the panel's Messages tab is unchanged. */
/* ---------- lead intake guards (Nov 27 2026, Miguel's reviewed package) ----------
   Layer 2 email check: DNS MX lookup on the lead's domain, AFTER the
   options.js format+TLD check (which stays first and untouched). Reject
   ONLY on a definitive negative — ENOTFOUND, ENODATA, or an empty MX
   list. A timeout (~3s cap) or any transient DNS error ACCEPTS the lead
   and logs, so a DNS hiccup never costs a real lead.
   Turnstile: verified ONLY when TURNSTILE_SECRET_KEY is set in env;
   with no key configured the check is skipped entirely (inert). */
async function emailDomainVerdict(email) {
  const domain = String(email || "").split("@")[1];
  if (!domain) return "bad";
  let timer;
  try {
    const mx = await Promise.race([
      dns.resolveMx(domain),
      new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error("mx timeout"), { code: "ETIMEOUT" })), 3000); }),
    ]);
    return Array.isArray(mx) && mx.length > 0 ? "ok" : "bad";
  } catch (e) {
    if (e && (e.code === "ENOTFOUND" || e.code === "ENODATA")) return "bad";
    return "unknown";
  } finally { clearTimeout(timer); }
}
async function turnstileOk(token, ip) {
  const secret = process.env.TURNSTILE_SECRET_KEY || "";
  if (!secret) return true; // gate unset — inert by design
  if (!token) return false;
  try {
    const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ secret, response: String(token), remoteip: ip || "" }),
      signal: AbortSignal.timeout(5000),
    });
    const j = await r.json().catch(() => ({}));
    return j.success === true;
  } catch (e) { console.error("turnstile verify failed", e); return false; }
}
// Public runtime config for the funnel pages (site key only — never secrets).
app.get("/api/config/public", (req, res) => res.json({ turnstileSiteKey: process.env.TURNSTILE_SITE_KEY || null }));

/* ---------- funnel email verification (Nov 30 2026, Miguel's order) ----------
   At the price gate the visitor ENTERS their email; before anything else
   is accepted from that address, the site must prove the address works:
   a confirmation email goes out FROM hola@dataismoney.ai (the outbox's
   proven SMTP path) with a one-tap link AND a 6-digit code. /api/leads
   and /api/submissions refuse an email with no confirmed verification
   (valid 24h). This closes the silent-failure class Andrea hit: a typo'd
   or dead address is discovered at the front door, not at the end. */
const sha256hex = s => crypto.createHash("sha256").update(String(s)).digest("hex");
const SITE_BASE = () => (process.env.SITE_BASE_URL || process.env.DOOR1_PUBLIC_BASE_URL || "https://dataismoney.ai").replace(/\/+$/, "");

app.post("/api/email-verifications", limiter(10, 10 * 60e3), async (req, res) => {
  const b = req.body || {};
  const email = opt.str(b.email, 200);
  const lang = b.lang === "es" ? "es" : "en";
  const err = opt.emailError(email);
  if (err === "tld") return res.status(400).json({ error_code: "email_tld", error: "That email ending is not a real domain — for example, .jet is not valid. Did you mean .com? Check the ending (.com, .net, .org…)" });
  if (err) return res.status(400).json({ error_code: "email_format", error: "That email is not in a valid format. It should look like name@company.com, with no spaces." });
  const verdict = await emailDomainVerdict(email);
  if (verdict === "bad") return res.status(400).json({ error_code: "email_domain_invalid", error: "That email domain does not exist or cannot receive email. Please check for typos." });
  try {
    const id = crypto.randomUUID();
    const token = crypto.randomBytes(32).toString("hex");
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
    const expires = new Date(Date.now() + 30 * 60e3);
    await db.createEmailVerification({ id, email, token_hash: sha256hex(token), code_hash: sha256hex(code), lang, expires_at: expires.toISOString() });
    const link = `${SITE_BASE()}/verify-email?t=${token}`;
    const mail = lang === "es"
      ? { subject: "DATA Patrimonio — confirma tu correo",
          body: `Hola,\n\nToca este enlace para confirmar tu correo y continuar con tu valoración:\n\n${link}\n\nO escribe este código en la página de valoración: ${code}\n\nEl enlace y el código vencen en 30 minutos. Si no pediste esto, ignora este correo.\n\nDATA Patrimonio` }
      : { subject: "DATA Patrimonio — confirm your email",
          body: `Hi,\n\nTap this link to confirm your email address and continue your valuation:\n\n${link}\n\nOr enter this code on the screening page: ${code}\n\nThe link and code expire in 30 minutes. If you didn't request this, ignore this email.\n\nDATA Patrimonio` };
    const sent = await outbox.queue(db, { kind: "email_verification", channel: "email", to_email: email, subject: mail.subject, body: mail.body, created_by: "funnel_gate" });
    log({ actor: "visitor:" + email, action: "email_verification.sent", detail: { id, outbox: sent && sent.id, status: sent && sent.status, ip: req.ip } });
    const out = { ok: true, id, expires_at: expires.toISOString(), email_status: sent && sent.status };
    // Local/test only: with NO mail transport configured the email cannot
    // leave the building, so the code rides the response (the test
    // harnesses confirm with it). Production has SMTP configured and
    // NODE_ENV=production, so this never fires there.
    if (outbox.transportStatus() === "none" && process.env.NODE_ENV !== "production") out.dev_code = code;
    res.status(201).json(out);
  } catch (e) { console.error("email verification send failed", e); res.status(500).json({ error: "could not send, please try again" }); }
});

app.get("/api/email-verifications/status", async (req, res) => {
  const rec = await db.getEmailVerificationById(String(req.query.id || ""));
  if (!rec) return res.status(404).json({ error: "not found" });
  res.json({ ok: true, verified: !!rec.verified_at, expired: !rec.verified_at && Date.parse(rec.expires_at) < Date.now() });
});

app.post("/api/email-verifications/confirm", limiter(20, 10 * 60e3), async (req, res) => {
  const b = req.body || {};
  const rec = await db.getEmailVerificationById(String(b.id || ""));
  if (!rec) return res.status(404).json({ error: "not found" });
  if (rec.verified_at) return res.json({ ok: true, verified: true });
  if (Date.parse(rec.expires_at) < Date.now()) return res.status(400).json({ error_code: "verification_expired", error: "That code has expired — request a fresh confirmation email." });
  if ((rec.attempts || 0) >= 5) return res.status(429).json({ error_code: "verification_locked", error: "Too many wrong codes — request a fresh confirmation email." });
  const given = sha256hex(String(b.code || "").trim());
  const want = rec.code_hash || "";
  if (!(want.length === given.length && crypto.timingSafeEqual(Buffer.from(want), Buffer.from(given)))) {
    await db.bumpVerificationAttempts(rec.id);
    return res.status(400).json({ error_code: "verification_code_mismatch", error: "That code does not match — check the email and try again." });
  }
  await db.markEmailVerified(rec.id);
  log({ actor: "visitor:" + rec.email, action: "email_verification.confirmed", detail: { id: rec.id, via: "code" } });
  res.json({ ok: true, verified: true });
});

// The one-tap landing for the confirmation link. Marks the address
// verified and tells the visitor to go back to the screening tab (which
// polls the status endpoint and continues by itself).
app.get("/verify-email", async (req, res) => {
  const token = String(req.query.t || "");
  const rec = token ? await db.getEmailVerificationByTokenHash(sha256hex(token)) : null;
  let state = "invalid";
  if (rec) {
    if (rec.verified_at) state = "already";
    else if (Date.parse(rec.expires_at) < Date.now()) state = "expired";
    else { await db.markEmailVerified(rec.id); state = "ok"; log({ actor: "visitor:" + rec.email, action: "email_verification.confirmed", detail: { id: rec.id, via: "link" } }); }
  }
  const es = !!(rec && rec.lang === "es");
  const T = {
    ok: es ? ["✓ Correo confirmado", "Tu correo quedó confirmado. Vuelve a la pestaña de la valoración — continúa sola. Ya puedes cerrar esta página."]
           : ["✓ Email confirmed", "Your email is confirmed. Go back to the screening tab — it continues by itself. You can close this page."],
    already: es ? ["✓ Correo ya confirmado", "Este correo ya estaba confirmado. Vuelve a la pestaña de la valoración para continuar."]
                : ["✓ Email already confirmed", "This email was already confirmed. Go back to the screening tab to continue."],
    expired: es ? ["Este enlace venció", "El enlace de confirmación venció (30 minutos). Vuelve a la página de valoración y pide un correo nuevo."]
                : ["This link expired", "The confirmation link expired (30 minutes). Go back to the screening page and request a fresh email."],
    invalid: es ? ["Enlace no válido", "Este enlace de confirmación no es válido. Vuelve a la página de valoración y pide un correo nuevo."]
                : ["Invalid link", "This confirmation link isn't valid. Go back to the screening page and request a fresh email."],
  }[state];
  res.type("html").send(`<!DOCTYPE html><html lang="${es ? "es" : "en"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>DATA Patrimonio — ${T[0]}</title></head><body style="margin:0;font-family:system-ui,sans-serif;background:#0b1a33;color:#f4f1e8;display:flex;min-height:100vh;align-items:center;justify-content:center"><main style="max-width:520px;padding:32px 24px;text-align:center"><h1 style="color:#e6c452;font-size:26px">${T[0]}</h1><p style="font-size:17px;line-height:1.55">${T[1]}</p><p style="margin-top:28px"><a href="${SITE_BASE()}/screen" style="color:#e6c452">dataismoney.ai/screen</a></p></main></body></html>`);
});

app.post("/api/leads", limiter(20, 10 * 60e3), async (req, res) => {
  const b = req.body || {};
  const track = b.track == null || b.track === "" ? null : (opt.TRACKS.includes(b.track) ? b.track : undefined);
  if (track === undefined) return res.status(400).json({ error: "unknown track" });
  const chk = opt.checkLead(b, { requireQualifiers: true });
  if (!chk.ok) return res.status(400).json({ error: chk.error, ...(chk.error_code ? { error_code: chk.error_code } : {}) });
  if (!(await turnstileOk(b.turnstileToken, req.ip))) return res.status(403).json({ error: "Bot check failed. Please refresh and try again." });
  const verdict = await emailDomainVerdict(chk.lead.email);
  if (verdict === "bad") return res.status(400).json({ error_code: "email_domain_invalid", error: "That email domain does not exist or cannot receive email. Please check for typos." });
  if (verdict === "unknown") console.error("mx check inconclusive, accepting lead", chk.lead.email);
  // Email proof (Nov 30 2026): no lead is accepted from an address that
  // has not confirmed the verification email sent at this same gate.
  if (!(await db.hasVerifiedEmail(chk.lead.email))) return res.status(403).json({ error_code: "email_not_verified", error: "Please confirm your email address first: we sent a confirmation link and a code to that address. Open the link (or enter the code), then continue." });
  try {
    const row = await db.createLead({ ...chk.lead, source: "site_gate", lang: b.lang === "es" ? "es" : "en" });
    const message = opt.str(b.message, 2000);
    if (message) { try { await db.addContactMessage({ name: chk.lead.name, email: chk.lead.email, message, lang: b.lang === "es" ? "es" : "en", track }); } catch (e) { console.error("lead contact mirror failed", e); } }
    log({ actor: "visitor:" + row.email, action: "lead.created", detail: { lead: row.id, source: row.source, company: row.company_name, industry: row.industry, ip: req.ip } });
    res.status(201).json({ ok: true, id: row.id });
  } catch (e) { console.error("lead failed", e); res.status(500).json({ error: "could not save" }); }
});

/* ---------- Meta instant-form intake (Nov 26 2026) ----------
   When the Florida ad runs, Meta's native lead form pre-fills the
   visitor's contact info from their Facebook/Instagram profile and the
   five qualifiers ride as custom questions. Those leads land in the
   SAME leads table with source 'meta_instant_form'. Guarded by the
   LEAD_INTAKE_TOKEN env var (Render, sync:false — set by hand, never in
   the repo): send it as the X-Intake-Token header or an Authorization
   Bearer token. The GET route answers Meta's webhook verification
   handshake (hub.challenge) with the same token as hub.verify_token.
   Accepts normalized JSON (name/full_name, email/email_address,
   phone/phone_number, company_name/company, website, and the five
   qualifier codes flat or under `qualifiers`). A raw Meta webhook
   payload carries only a leadgen_id — resolving it needs a Graph API
   pull with a page token, which is wired when the ad account is set up;
   this endpoint is the intake side only (no Meta app is created here). */
const intakeTokenOk = req => {
  const t = process.env.LEAD_INTAKE_TOKEN || "";
  if (!t) return false;
  const given = req.get("X-Intake-Token") || (req.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const a = Buffer.from(String(given)), c = Buffer.from(t);
  return a.length === c.length && crypto.timingSafeEqual(a, c);
};
app.get("/api/intake/meta", (req, res) => {
  const q = req.query || {};
  const t = process.env.LEAD_INTAKE_TOKEN || "";
  if (q["hub.mode"] === "subscribe" && t && q["hub.verify_token"] === t && q["hub.challenge"]) return res.status(200).send(String(q["hub.challenge"]));
  return res.status(403).json({ error: "verification failed" });
});
app.post("/api/intake/meta", limiter(60, 10 * 60e3), async (req, res) => {
  if (!process.env.LEAD_INTAKE_TOKEN) return res.status(503).json({ error: "intake not configured (LEAD_INTAKE_TOKEN is not set)" });
  if (!intakeTokenOk(req)) return res.status(401).json({ error: "bad intake token" });
  const chk = opt.checkLead(req.body || {}, { requireQualifiers: false });
  if (!chk.ok) return res.status(400).json({ error: chk.error, ...(chk.error_code ? { error_code: chk.error_code } : {}) });
  try {
    const row = await db.createLead({ ...chk.lead, source: "meta_instant_form", lang: (req.body || {}).lang === "es" ? "es" : "en" });
    log({ actor: "meta-intake", action: "lead.created", detail: { lead: row.id, source: row.source, company: row.company_name, industry: row.industry } });
    res.status(201).json({ ok: true, id: row.id });
  } catch (e) { console.error("meta intake failed", e); res.status(500).json({ error: "could not save" }); }
});

/* ---------- appointment booking (Nov 25 2026; single 2 PM slot +
   company name + qualifiers Nov 26 2026) ----------
   The step after the valuation: the seller picks one of the next 10 ET
   business days (Mon–Fri) for the ONE daily slot — 2:00 PM ET, 30-minute
   Zoom (Miguel's Nov 26 decision; replaces the two-window every-day
   offer). Company name is required (it comes from the price-gate lead)
   so the team can follow back up with the company. The booking stores
   the FULL screening profile (answers + the SERVER-computed estimate —
   the client's numbers are never trusted) plus the qualifier answers,
   so the team panel shows the whole company picture next to the
   appointment. The meeting type is Zoom: the team creates it from the
   panel (one-click Create Zoom → server/zoom.js); the seller's
   confirmation names Zoom and the join link is emailed once the meeting
   exists. No email/SMS is sent from this route. When the booking lands,
   the matching open lead (same email) flips to status 'booked'.
   CONFIRMATION (Tyler fix, Nov 29 2026): the seller-facing status is
   ONE thing — "pending team confirmation" — and the booking now
   emails the seller that confirmation at booking time via the outbox
   (SMTP attempt at queue time). Before this fix the route sent no
   email at all, and the page mixed "booked!" with "we'll confirm":
   Tyler's test booking produced silence. The Zoom join link still
   follows separately, once the team creates/confirms the meeting. */
app.post("/api/bookings", limiter(20, 10 * 60e3), async (req, res) => {
  const chk = opt.checkBooking(req.body || {});
  if (!chk.ok) return res.status(400).json({ error: chk.error, ...(chk.error_code ? { error_code: chk.error_code } : {}) });
  try {
    const bk = chk.booking;
    const v = valueDataset(opt.toEngineInput(bk.answers));
    const profile = { ...bk.answers, estimate_low: v.low, estimate_high: v.high, estimate_point: v.point, tier: v.tier, score: v.score, engine_version: ENGINE_VERSION };
    const row = await db.createBooking({
      name: bk.name, company_name: bk.company_name, email: bk.email, phone: bk.phone, note: bk.note,
      appt_date: bk.appt_date, window: bk.window, qualifiers: bk.qualifiers,
      lang: (req.body || {}).lang === "es" ? "es" : "en",
      profile, zoom_invitees: opt.ZOOM_INVITEES,
    });
    // Flip the matching open lead to booked (best-effort: the booking is
    // the record of truth, a missing lead must never fail the booking).
    try { await db.markLeadBooked(row.email, row.id, "funnel"); } catch (e) { console.error("lead book-flip failed", e); }
    // Seller confirmation email — one status (pending team confirmation),
    // in the seller's language. Best-effort like the lead flip: the
    // booking is the record of truth and must never fail on email.
    try {
      const es = row.lang === "es";
      const mail = es
        ? { subject: "DATA Patrimonio — solicitud de cita recibida (pendiente de confirmación)",
            body: `Hola ${row.name},\n\nRecibimos tu solicitud de cita para el ${row.appt_date} a las 2:00 PM ET — una videollamada por Zoom de 30 minutos con nuestro equipo.\n\nEstado: pendiente de confirmación del equipo. Cuando nuestro equipo confirme tu cita, te enviaremos el enlace de Zoom por este correo. No necesitas hacer nada por ahora.\n\nSi necesitas cambiar algo, responde a este correo.\n\nDATA Patrimonio` }
        : { subject: "DATA Patrimonio — appointment request received (pending confirmation)",
            body: `Hi ${row.name},\n\nWe received your appointment request for ${row.appt_date} at 2:00 PM ET — a 30-minute Zoom video call with our team.\n\nStatus: pending team confirmation. Once our team confirms your appointment, we will email you the Zoom join link. No action is needed from you now.\n\nIf you need to change anything, just reply to this email.\n\nDATA Patrimonio` };
      const sent = await outbox.queue(db, { kind: "appointment_confirmation", channel: "email", to_email: row.email, to_name: row.name, subject: mail.subject, body: mail.body, created_by: "booking" });
      log({ actor: "system", action: "booking.confirmation_email", detail: { booking: row.id, outbox: sent && sent.id, status: sent && sent.status } });
    } catch (e) { console.error("booking confirmation email failed", e); }
    log({ actor: "visitor:" + row.email, action: "booking.created", detail: { booking: row.id, company: row.company_name, date: row.appt_date, window: row.window, estimate: [v.low, v.high], ip: req.ip } });
    res.status(201).json({ ok: true, id: row.id, date: row.appt_date, window: row.window, slot_time: opt.BOOKING_SLOT.time, meeting_type: "zoom", zoom_status: row.zoom_status });
  } catch (e) { console.error("booking failed", e); res.status(500).json({ error: "could not save, please try again" }); }
});
// The offered days + the single daily slot, so the client and the team
// see the same list the server validates against (single source:
// server/options.js bookingDays / BOOKING_SLOT).
app.get("/api/bookings/days", (req, res) => res.json({ days: opt.bookingDays(), windows: opt.BOOKING_WINDOWS, slot: opt.BOOKING_SLOT, tz: opt.BOOKING_TZ }));

/* ---------- team panel API (password protected) ---------- */
app.post("/api/admin/login", limiter(8, 60e3), (req, res) => {
  if (!auth.configured()) return res.status(503).json({ error: "ADMIN_PASSWORD is not set on the server" });
  if (!auth.passwordOk((req.body && req.body.password) || "")) { log({ actor: `admin@${req.ip}`, action: "admin.login_failed" }); return res.status(401).json({ error: "wrong password" }); }
  log({ actor: `admin@${req.ip}`, action: "admin.login" });
  auth.issue(res); res.json({ ok: true });
});
app.post("/api/admin/logout", (req, res) => { auth.clear(res); res.json({ ok: true }); });
/* "Am I signed in?" for the panel: an individual staff session counts,
   not just the legacy shared-password cookie (Dec 1 2026 login fix). */
app.get("/api/admin/me", (req, res) => { const w = staff.who(req); res.json(w ? { signedIn: true, staff: { email: w.email, name: w.name, role: w.role, legacy: !!w.legacy } } : { signedIn: false }); });

/* Panel guard for the data routes below (Nov 29 2026, panel-views fix):
   the legacy shared-password cookie OR the staff identity the access
   bridge synthesized from a module session (req.staff — same pattern
   staff.who() already accepts for the console/vault routers). The
   bridge runs before these routes and has ALREADY lane-checked the
   request against the module user's tabs (403 "not your lane"), so a
   module session only ever reaches the routes its lane owns. Legacy
   sessions and staff-cookie behavior are unchanged. */
const panelGuard = (req, res, next) => {
  if (auth.isAdmin(req)) return next();
  /* Individual staff sessions (dp_staff cookie) count too — Dec 1 2026:
     the panel sign-in is per-person now, so the data routes must accept
     the person's own session, not only the legacy shared password.
     staff.who() also covers the bridge-synthesized req.staff above. */
  const w = staff.who(req);
  if (w) { req.staff = w; return next(); }
  res.status(401).json({ error: "sign in required" });
};

app.get("/api/admin/submissions", panelGuard, async (req, res) => res.json(await db.listSubmissions()));
app.get("/api/admin/feedback", panelGuard, async (req, res) => res.json(await db.listFeedback()));
app.get("/api/admin/chats", panelGuard, async (req, res) => res.json(await db.listChats()));
app.get("/api/admin/contact-messages", panelGuard, async (req, res) => res.json(await db.listContactMessages()));
app.get("/api/admin/bookings", panelGuard, async (req, res) => res.json(await db.listBookings()));
app.patch("/api/admin/bookings/:id", panelGuard, async (req, res) => {
  const status = req.body && req.body.status;
  if (!opt.BOOKING_STATUSES.includes(status)) return res.status(400).json({ error: "unknown status" });
  const row = await db.updateBookingStatus(Number(req.params.id), status);
  if (row) log({ actor: `admin@${req.ip}`, action: "booking.status", detail: { booking: row.id, status } });
  row ? res.json({ ok: true, booking: row }) : res.status(404).json({ error: "booking not found" });
});
/* One-click Zoom (Miguel's rule: meeting on HIS account, invitees Gil +
   Tyler + Miguel, cloud auto-recording + transcript at creation).
   If the Zoom S2S credentials are not wired on this server yet, the
   click only QUEUES the intent (zoom_status='queued', invitees on the
   record) — it never invents a meeting link. When configured, the
   meeting is created for real and the seller's invite is queued in the
   email outbox (queued ≠ sent, like every outbox row). */
app.post("/api/admin/bookings/:id/zoom", panelGuard, async (req, res) => {
  const bk = await db.getBooking(Number(req.params.id));
  if (!bk) return res.status(404).json({ error: "booking not found" });
  if (bk.zoom_status === "created" && bk.zoom_join_url) return res.json({ ok: true, booking: bk, already: true });
  if (!zoom.configured()) {
    const row = await db.updateBookingZoom(bk.id, { zoom_status: "queued", zoom_invitees: opt.ZOOM_INVITEES, zoom_note: "Queued from the panel — Zoom API credentials (ZOOM_ACCOUNT_ID / ZOOM_CLIENT_ID / ZOOM_CLIENT_SECRET) are not wired on this server yet." });
    log({ actor: `admin@${req.ip}`, action: "booking.zoom_queued", detail: { booking: bk.id, invitees: opt.ZOOM_INVITEES } });
    return res.json({ ok: true, queued: true, configured: false, booking: row });
  }
  try {
    const m = await zoom.createMeetingForBooking(bk);
    const row = await db.updateBookingZoom(bk.id, { zoom_status: "created", zoom_meeting_id: m.meeting_id, zoom_join_url: m.join_url, zoom_start_url: m.start_url, zoom_invitees: opt.ZOOM_INVITEES, zoom_note: m.recording_on === true ? "Cloud auto-recording verified ON at read-back." : "Created; recording setting could not be verified at read-back — host confirms recording at start." });
    // outbox.queue (not addOutbox): queue ATTEMPTS delivery over SMTP at
    // write time. The old addOutbox-only write left the invite 'queued'
    // forever — no drain loop exists — so the seller never got the link.
    await outbox.queue(db, { kind: "appointment_zoom", channel: "email", to_email: bk.email, to_name: bk.name,
      subject: bk.lang === "es" ? "DATA Patrimonio — tu cita por Zoom" : "DATA Patrimonio — your Zoom appointment",
      body: bk.lang === "es"
        ? `Hola ${bk.name},\n\nTu cita con DATA Patrimonio quedó confirmada. Únete por Zoom aquí:\n${m.join_url}\n\nSi necesitas cambiar el horario, responde a este correo.\n\nDATA Patrimonio`
        : `Hi ${bk.name},\n\nYour DATA Patrimonio appointment is confirmed. Join by Zoom here:\n${m.join_url}\n\nIf you need to reschedule, just reply to this email.\n\nDATA Patrimonio`,
      created_by: "panel:zoom" }).catch(() => {});
    log({ actor: `admin@${req.ip}`, action: "booking.zoom_created", detail: { booking: bk.id, meeting: m.meeting_id, recording_on: m.recording_on, invitees: opt.ZOOM_INVITEES } });
    res.json({ ok: true, configured: true, booking: row });
  } catch (e) {
    console.error("zoom create failed", e);
    const row = await db.updateBookingZoom(bk.id, { zoom_status: "failed", zoom_note: String(e.message || e).slice(0, 300) });
    res.status(502).json({ error: "zoom creation failed", booking: row });
  }
});
app.patch("/api/admin/submissions/:folio", panelGuard, async (req, res) => {
  const status = req.body && req.body.status;
  if (!opt.STATUSES.includes(status)) return res.status(400).json({ error: "unknown status" });
  const ok = await db.updateStatus(String(req.params.folio), status);
  if (ok) log({ actor: `admin@${req.ip}`, action: "admin.status", folio: String(req.params.folio), detail: { status } });
  ok ? res.json({ ok: true }) : res.status(404).json({ error: "folio not found" });
});
app.get("/api/admin/samples/:id", panelGuard, async (req, res) => {
  const s = await db.getSample(req.params.id);
  const p = s && storage.pathOf(s.stored_name);
  if (!p) return res.status(404).json({ error: "file not found" });
  res.download(p, s.original_name);
});

const SUBCOLS = ["folio","created_at","sector","years_in_business","employees","record_years","data_types","record_volume","revenue_band","format","frequency","track","estimate_low","estimate_high","estimate_point","tier","score","breakdown","company_name","owner_name","email","phone","manifest_confirmed","signature_name","signature_method","signature_style","signed_at","sample_file_ref","status"];
const csvCell = v => {
  v = v == null ? "" : v instanceof Date ? v.toISOString() : typeof v === "object" ? JSON.stringify(v) : String(v);
  if (/^[=+\-@\t\r]/.test(v)) v = "'" + v;            // stop spreadsheet formula injection
  return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
};
app.get("/api/admin/export.:fmt", panelGuard, async (req, res) => {
  const [subs, fb, chats, contact, bookings] = await Promise.all([db.listSubmissions(), db.listFeedback(), db.listChats(), db.listContactMessages(), db.listBookings()]);
  const day = new Date().toISOString().slice(0, 10);
  if (req.params.fmt === "json") {
    res.setHeader("Content-Disposition", `attachment; filename="data-patrimonio-${day}.json"`);
    return res.json({ submissions: subs.map(r => Object.fromEntries(SUBCOLS.map(c => [c, r[c] ?? null]))), feedback: fb, chats, contact_messages: contact, bookings });
  }
  if (req.params.fmt === "csv") {
    const which = ["feedback", "contact"].includes(req.query.table) ? req.query.table : "submissions";
    const cols = which === "feedback" ? ["id","created_at","step","folio","comment"] : which === "contact" ? ["id","created_at","name","email","track","message"] : SUBCOLS;
    const rows = which === "feedback" ? fb : which === "contact" ? contact : subs;
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="data-patrimonio-${which}-${day}.csv"`);
    return res.send("﻿" + [cols.join(","), ...rows.map(r => cols.map(c => csvCell(r[c])).join(","))].join("\n"));
  }
  res.status(404).end();
});

/* ---------- optional alert on every new submission ---------- */
// Set NOTIFY_WEBHOOK_URL to a Slack incoming webhook, Zapier or Make hook,
// and the team gets a message the moment a seller signs.
async function notify(row) {
  const url = process.env.NOTIFY_WEBHOOK_URL;
  if (!url) return;
  const text = `Nueva solicitud ${row.folio}: ${row.company_name} (${row.owner_name}) · ${row.track} · $${row.estimate_low.toLocaleString("en-US")}–$${row.estimate_high.toLocaleString("en-US")} · ${row.tier}`;
  await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text, folio: row.folio }) });
}

/* ---------- start ---------- */
async function start() {
  if (process.env.NODE_ENV === "production") {
    if (!process.env.ADMIN_PASSWORD || process.env.ADMIN_PASSWORD.length < 12) throw new Error("Set ADMIN_PASSWORD (12+ characters) before going live.");
    if (!process.env.SESSION_SECRET) throw new Error("Set SESSION_SECRET before going live.");
    if (!process.env.DATABASE_URL) throw new Error("Set DATABASE_URL (PostgreSQL) before going live.");
  }
  await db.init();
  app.listen(PORT, () => console.log(`DATA Patrimonio running on http://localhost:${PORT}  (database: ${db.kind})`));
}
if (require.main === module) start().catch(e => { console.error(e.message); process.exit(1); });

module.exports = { app, start };
