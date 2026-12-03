// ============================================================
// Referrer paperwork vault routes (P2 — additions package,
// Dec 3 2026; mounted by server/index.js beside affiliate-routes).
//
// Miguel's Dec 2 referrer order, fourth quarter: every referrer
// has "their own paper in the back." The seller side has a vault
// (GET /api/seller/documents); referrers had none. This module
// mirrors that pattern onto the affiliates record:
//
// Affiliate (dp_affiliate cookie, server/affiliate-auth.js):
//   GET  /api/affiliates/documents          own list (no bodies)
//   GET  /api/affiliates/documents/:id      own document, with text
//   POST /api/affiliates/documents/:id/accept
//        agreement acceptance — records who/when/version,
//        exactly like the seller Agreement stage; queues a
//        confirmation email from hola@ (outbox).
// Admin (staff session, console pattern of affiliate-routes.js):
//   GET  /api/admin/console/affiliates/:id/documents
//   POST /api/admin/console/affiliates/:id/documents   (admin role)
//
// NO placeholder legal text ships in this module: a document
// exists only when staff file it, and the referrer agreement is
// filed only when Andrew Manie's final paper is registered.
// Until then the referrer's vault is honestly empty. A referrer
// can only ever see their OWN documents — every affiliate read
// is scoped to req.affiliate.id, never to a parameter.
// ============================================================
const crypto = require("crypto");
const staff = require("./staff");
const opt = require("./options");
const affAuth = require("./affiliate-auth");
const outbox = require("./outbox");

const KINDS = ["agreement", "tax", "payment", "other"];
const pubDoc = d => d && ({
  id: d.id, kind: d.kind, title: d.title, version: d.version || null, note: d.note || null,
  has_text: !!(d.has_text ?? d.body), created_at: d.created_at,
  accepted: d.accepted_at ? { by: d.accepted_by, at: d.accepted_at, version: d.version || null } : null,
});

module.exports = function mount(app, { db, limiter, log }) {
  const audit = entry => (log ? log(entry) : Promise.resolve());
  const limit = typeof limiter === "function" ? limiter : ((req, res, next) => next());
  const own = async req => {
    const a = await db.getAffiliateById(req.affiliate.id);
    return a && a.active ? a : null;
  };

  /* ================= affiliate: own paperwork ================= */
  app.get("/api/affiliates/documents", affAuth.guard, async (req, res) => {
    const a = await own(req);
    if (!a) return res.status(401).json({ error: "affiliate sign in required" });
    res.json({ documents: (await db.listAffiliateDocuments(a.id)).map(pubDoc) });
  });

  app.get("/api/affiliates/documents/:id", affAuth.guard, async (req, res) => {
    const a = await own(req);
    if (!a) return res.status(401).json({ error: "affiliate sign in required" });
    const d = await db.getAffiliateDocument(String(req.params.id));
    if (!d || d.affiliate_id !== a.id) return res.status(404).json({ error: "document not found" });
    res.json({ document: { ...pubDoc(d), body: d.body || null } });
  });

  app.post("/api/affiliates/documents/:id/accept", affAuth.guard, limit(10, 10 * 60e3), async (req, res) => {
    const a = await own(req);
    if (!a) return res.status(401).json({ error: "affiliate sign in required" });
    const d = await db.getAffiliateDocument(String(req.params.id));
    if (!d || d.affiliate_id !== a.id) return res.status(404).json({ error: "document not found" });
    if (d.kind !== "agreement" || !d.body) return res.status(400).json({ error: "only an issued agreement can be accepted" });
    if (d.accepted_at) return res.status(409).json({ error: "already accepted" });
    const updated = await db.acceptAffiliateDocument(d.id, a.name);
    if (!updated) return res.status(409).json({ error: "already accepted" });
    audit({ actor: `affiliate:${a.code}`, action: "affiliate.agreement_accepted", detail: { email: a.email, doc: d.id, version: d.version || null } });
    try {
      await outbox.queue(db, { kind: "affiliate_agreement_accepted", channel: "email", to_email: a.email, to_name: a.name,
        subject: "DATA — Referrer agreement accepted",
        body: `Hello ${a.name},\n\nYour acceptance of the ${d.title}${d.version ? ` (version ${d.version})` : ""} was recorded at ${updated.accepted_at}. A copy is in your paperwork in the referrer portal.\n\nSign in: https://dataismoney.ai/affiliate\n\n— Data Is Money`,
        created_by: "affiliate_documents" });
    } catch (e) { audit({ actor: "affiliate_documents", action: "affiliate.mail_failed", detail: { email: a.email, error: e.message } }); }
    res.json({ ok: true, document: pubDoc(updated) });
  });

  /* ================= admin: per-referrer vault ================= */
  app.get("/api/admin/console/affiliates/:id/documents", staff.guard, async (req, res) => {
    const a = await db.getAffiliateById(req.params.id);
    if (!a) return res.status(404).json({ error: "affiliate not found" });
    res.json((await db.listAffiliateDocuments(a.id)).map(pubDoc));
  });

  app.post("/api/admin/console/affiliates/:id/documents", staff.guard, staff.requireAdminRole, limit(20, 10 * 60e3), async (req, res) => {
    const a = await db.getAffiliateById(req.params.id);
    if (!a) return res.status(404).json({ error: "affiliate not found" });
    const b = req.body || {};
    const kind = String(b.kind || "");
    if (!KINDS.includes(kind)) return res.status(400).json({ error: "kind must be agreement, tax, payment or other" });
    const title = opt.str(b.title, 200);
    if (!title) return res.status(400).json({ error: "title is required" });
    const body = b.body == null ? null : String(b.body);
    if (body != null && body.length > 200000) return res.status(400).json({ error: "document text too large" });
    const d = await db.addAffiliateDocument({
      id: crypto.randomUUID(), affiliate_id: a.id, kind, title,
      version: b.version ? opt.str(b.version, 60) : null,
      note: b.note ? opt.str(b.note, 1000) : null,
      body, created_by: staff.actorOf(req),
    });
    audit({ actor: staff.actorOf(req), action: "affiliate.document_filed", detail: { affiliate: a.id, code: a.code, doc: d.id, kind, has_text: !!body } });
    res.status(201).json(pubDoc(d));
  });

  return {};
};
