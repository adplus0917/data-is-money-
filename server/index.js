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
require("./console-routes")(app, { db, limiter, log });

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
    res.status(201).json({ folio: row.folio, valuation: v, uploadToken });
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
app.get("/api/admin/me", (req, res) => res.json({ signedIn: auth.isAdmin(req) }));

/* Panel guard for the data routes below (Nov 29 2026, panel-views fix):
   the legacy shared-password cookie OR the staff identity the access
   bridge synthesized from a module session (req.staff — same pattern
   staff.who() already accepts for the console/vault routers). The
   bridge runs before these routes and has ALREADY lane-checked the
   request against the module user's tabs (403 "not your lane"), so a
   module session only ever reaches the routes its lane owns. Legacy
   sessions and staff-cookie behavior are unchanged. */
const panelGuard = (req, res, next) => {
  if (auth.isAdmin(req) || (req.staff && req.staff.actor)) return next();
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
