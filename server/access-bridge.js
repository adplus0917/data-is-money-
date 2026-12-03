// ============================================================
// DATA Patrimonio — access bridge (Nov 29 2026, Miguel's order).
// Mounts the panel-access module (server/access) at /admin, its panel
// shell at /admin/panel, and the Phase 2 caller engine at /api/caller —
// and bridges module identity into the legacy panel guards:
//
//  - A request carrying a valid module session (dim_panel cookie) gets
//    req.staff synthesized from the module user, so staff.guard /
//    vault's panelGuard accept it with the person's own name on the
//    audit trail (actor "staff:<email>").
//  - Every /api/admin route is ALSO lane-checked server-side for module
//    sessions (tab map below); a lane that doesn't own the tab gets 403.
//  - Legacy sessions (dp_admin shared password, dp_staff accounts) keep
//    working untouched during the transition window — nobody is locked
//    out on launch morning. Retiring them is the follow-up step (D8 in
//    the integration report), after every person's module login is
//    verified person by person.
//  - Mutating panel routes are stamped into the module's append-only
//    activity feed for module sessions.
//
// Initialization is lazy (first /admin, /api/admin or /api/caller
// request): createAccess runs the module schema + lane seed against
// the live pool. A failed init answers 503 and retries on the next
// request instead of wedging the site.
// ============================================================
const path = require("path");
const express = require("express");

const EXEMPT = [/^\/login$/, /^\/logout$/, /^\/me$/, /^\/staff\/login$/, /^\/staff\/logout$/, /^\/staff\/me$/];
const TAB_RULES = [
  [/^\/staff(\/|$)/, "ceo"],                                  // staff-account admin ≈ CEO-only in module terms
  [/^\/submissions/, "submissions"], [/^\/samples\//, "submissions"], [/^\/export\./, "submissions"],
  [/^\/bookings/, "appointments"],
  [/^\/feedback/, "feedback"], [/^\/chats/, "chats"], [/^\/contact-messages/, "messages"],
  [/^\/vault(\/|$)/, "vault"],
  [/^\/console\/leads/, "leads"],
  [/^\/console\//, "crm"],
  [/^\/approvals/, "ceo"],            // Phase E queue (Dec 3 2026): account approval is a CEO-lane act
  [/^\/agreement-documents/, "ceo"],  // D1 registry: registering final paper is a CEO-lane act
];
const STAMPS = [
  ["PATCH", /^\/submissions\/([^/]+)$/, "status_change", m => m[1]],
  ["PATCH", /^\/bookings\/(\d+)$/, "booking_status", m => `booking:${m[1]}`],
  ["POST", /^\/bookings\/(\d+)\/zoom$/, "booking_zoom", m => `booking:${m[1]}`],
  ["PATCH", /^\/console\/leads\/(\d+)$/, "lead_update", m => `lead:${m[1]}`],
  ["POST", /^\/console\/leads\/(\d+)\/claim$/, "lead_claimed", m => `lead:${m[1]}`],
  ["POST", /^\/console\/files\/([^/]+)\/assign$/, "file_assign", m => m[1]],
  ["POST", /^\/vault\/corpora\/([^/]+)\/(verify|reject)$/, "vault_corpus", m => m[1]],
  ["POST", /^\/vault\/engagements$/, "vault_engagement_create", () => "engagements"],
  ["POST", /^\/approvals\/(customer|affiliate)\/([^/]+)\/(approve|decline)$/, "account_approval", m => `${m[1]}:${m[2]}:${m[3]}`],
  ["POST", /^\/agreement-documents$/, "agreement_registered", () => "agreement-documents"],
  ["POST", /^\/console\/affiliates\/([^/]+)\/documents$/, "affiliate_document_filed", m => `affiliate:${m[1]}`],
];

module.exports = function mountAccess(app, { db }) {
  if (!db.pool) { console.log("access: skipped (no Postgres pool on this instance)"); return; }
  let accessPromise = null, caller = null;

  function getAccess() {
    if (!accessPromise) {
      const p = (async () => {
        await db.init();
        const { S3Client } = require("@aws-sdk/client-s3");
        const s3 = new S3Client({
          region: process.env.S3_REGION || "us-east-2",
          endpoint: process.env.S3_ENDPOINT || undefined,
          credentials: (process.env.S3_KEY_ID && process.env.S3_SECRET)
            ? { accessKeyId: process.env.S3_KEY_ID, secretAccessKey: process.env.S3_SECRET } : undefined,
        });
        const { createAccess } = require("./access/access");
        const access = await createAccess({ pool: db.pool, s3, bucket: process.env.S3_BUCKET, secret: process.env.SESSION_SECRET });
        caller = await require("./caller-routes")({ pool: db.pool, access });
        const t = setInterval(() => caller.runAutoAssign().catch(e => console.error("auto-assign:", e.message)), 5 * 60e3);
        t.unref();
        console.log("access: module + caller engine live");
        return access;
      })();
      accessPromise = p;
      p.catch(() => { if (accessPromise === p) accessPromise = null; });   // a failed init retries next request
    }
    return accessPromise;
  }
  const initializing = res => res.status(503).json({ error: "panel access is initializing, try again in a moment" });

  /* the module panel shell (Folders / My work / Board / Activity / Team) */
  app.use("/admin/panel", express.static(path.join(__dirname, "access-public")));

  /* the module API at /admin (GET /admin itself stays the legacy panel page) */
  app.use("/admin", (req, res, next) => {
    if (req.method === "GET" && (req.path === "/" || req.path === "")) return next();
    getAccess().then(a => a.router(req, res, next)).catch(e => { console.error("access init:", e.message); initializing(res); });
  });

  /* Phase 2 caller engine */
  app.use("/api/caller", (req, res, next) => {
    getAccess().then(() => caller.router(req, res, next)).catch(e => { console.error("access init:", e.message); initializing(res); });
  });

  /* identity bridge + lane guards + activity stamps on the legacy panel API */
  app.use("/api/admin", async (req, res, next) => {
    let a;
    try { a = await getAccess(); } catch { return next(); }          // module down → legacy guards decide, site never wedges
    let u = null;
    try { u = await a.loadUser(req); } catch { u = null; }
    if (!u) return next();                                            // no module session: legacy flow, unchanged
    req.staff = { id: u.id, email: u.email, name: u.name,
      role: (u.is_ceo || u.role === "admin_work") ? "admin" : "ops",
      actor: `staff:${u.email}`, viaAccess: true };
    const p = req.path;
    if (EXEMPT.some(rx => rx.test(p))) return next();
    const rule = TAB_RULES.find(([rx]) => rx.test(p));
    if (rule) {
      const okLane = rule[1] === "ceo" ? u.is_ceo : a.tabsFor(u).includes(rule[1]);
      if (!okLane) return res.status(403).json({ error: "not your lane" });
    }
    const st = STAMPS.find(([m, rx]) => req.method === m && rx.test(p));
    if (st) {
      const m = p.match(st[1]);
      res.on("finish", () => { if (res.statusCode < 400) a.logActivity(req, st[2], st[3](m), { method: req.method }).catch(() => {}); });
    }
    next();
  });
};
