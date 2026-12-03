// ============================================================
// Seller pipeline (Dec 2 2026, Miguel's roadmap order — mounted
// by server/index.js). The connected seller journey for a
// customer account (dp_customer cookie, server/customer-auth.js):
//
//   Stage 1 Application → Stage 2 Data Details (5 steps,
//   save-as-you-go) → Stage 3 Agreement (DRAFT documents,
//   server/seller-documents.js — final paper is Andrew Manie's;
//   D1 Dec 3 2026: drafts cannot be accepted — acceptance opens
//   only for a registered text an admin has marked final)
//   → Stage 4 Connect Tools (locked until the purchase
//   agreement is accepted; a "connect" records a connection
//   REQUEST that the DATA team completes with the seller —
//   nothing is read and no OAuth is faked) → Stage 5 Extraction
//   (admin-driven status) → Stage 6 Payout (admin-driven
//   status; banking/tax details are NEVER collected here).
//
// One record per account (db seller_pipeline). Every status
// change queues an email from hola@dataismoney.ai (outbox).
// Admin board: GET/POST /api/admin/seller-pipeline (staff).
// ============================================================
const crypto = require("crypto");
const opt = require("./options");
const outbox = require("./outbox");
const custAuth = require("./customer-auth");
const staff = require("./staff");
const docs = require("./seller-documents");

const TOOLS = ["Google Calendar", "Gmail", "Google Drive", "Zoom"];
const cap = (v, n = 200000) => {
  if (v == null) return null;
  const s = typeof v === "string" ? v : JSON.stringify(v);
  if (s.length > n) return undefined; // too big — caller 400s
  return typeof v === "string" ? v : JSON.parse(s);
};
const obj = v => (v && typeof v === "object" && !Array.isArray(v) ? v : {});

function dataDetailsPercent(dd) {
  if (!dd || !dd.steps) return 0;
  let filled = 0;
  for (const n of ["1", "2", "3", "4"]) {
    const s = dd.steps[n];
    if (s && Object.keys(s).length) filled++;
  }
  return dd.sent_at ? 100 : Math.round((filled / 4) * 100);
}

function computeStages(p) {
  const app = !!(p.application && p.application.submitted_at);
  const sent = !!(p.data_details && p.data_details.sent_at);
  const signed = !!(p.agreement && p.agreement.purchase && p.agreement.purchase.accepted_at);
  const connected = Array.isArray(p.connections) && p.connections.some(c => c.state === "pending_team" || c.state === "connected");
  const extDone = !!(p.extraction && p.extraction.status === "complete");
  const paid = !!(p.payout && p.payout.status === "paid");
  const st = (n, key, label, done, unlocked, reason) => ({
    n, key, label,
    state: done ? "done" : unlocked ? "current" : "locked",
    reason: done || unlocked ? null : reason,
  });
  return [
    st(1, "application", "Application", app, true, null),
    st(2, "data_details", "Data Details", sent, app, "Submit your Application first."),
    st(3, "agreement", "Agreement", signed, sent, "Send your Data Details first."),
    st(4, "connect", "Connect Tools", connected, signed, "Connections open once the purchase agreement is accepted."),
    st(5, "extraction", "Extraction", extDone, connected, "Connect at least one tool first."),
    st(6, "payout", "Payout", paid, extDone, "Payout opens after extraction and the quality gate are complete."),
  ];
}

function publicPipeline(p, account) {
  const dd = p.data_details || null;
  return {
    customer: { name: account.name, email: account.email },
    stages: computeStages(p),
    ref_code: p.ref_code || null,
    application: p.application || null,
    dataDetails: dd ? { steps: dd.steps || {}, percent: dataDetailsPercent(dd), sent: !!dd.sent_at, sent_at: dd.sent_at || null } : { steps: {}, percent: 0, sent: false, sent_at: null },
    agreement: p.agreement || { nda: null, purchase: null },
    connections: Array.isArray(p.connections) ? p.connections : TOOLS.map(t => ({ tool: t, state: "not_started" })),
    extraction: p.extraction || { status: "not_started" },
    payout: p.payout || { status: "not_started" },
    documents: Array.isArray(p.documents) ? p.documents : [],
    updated_at: p.updated_at || null,
  };
}

module.exports = function mount(app, { db, limiter, log }) {
  const audit = entry => (log ? log(entry) : Promise.resolve());
  const limit = typeof limiter === "function" ? limiter : ((req, res, next) => next());
  const mail = async (a, kind, subject, body) => {
    try { await outbox.queue(db, { kind, channel: "email", to_email: a.email, to_name: a.name, subject, body, created_by: "seller_pipeline" }); }
    catch (e) { audit({ actor: "seller_pipeline", action: "seller.mail_failed", detail: { email: a.email, kind, error: e.message } }); }
  };
  const load = async req => {
    const a = await db.getCustomerById(req.customer.id);
    if (!a || !a.active) return null;
    const p = (await db.getSellerPipeline(a.id)) || { account_id: a.id, ref_code: null, application: null, data_details: null, agreement: null, connections: null, extraction: null, payout: null, documents: [] };
    return { a, p };
  };

  app.get("/api/seller/pipeline", custAuth.guard, async (req, res) => {
    const ctx = await load(req);
    if (!ctx) return res.status(401).json({ error: "customer sign in required" });
    res.json({ pipeline: publicPipeline(ctx.p, ctx.a) });
  });

  app.post("/api/seller/application", custAuth.guard, limit(10, 10 * 60e3), async (req, res) => {
    const ctx = await load(req);
    if (!ctx) return res.status(401).json({ error: "customer sign in required" });
    const b = obj(req.body);
    const fields = {};
    for (const k of ["legal_name", "description", "contact_name", "contact_title", "email", "phone", "headquarters", "website", "industry", "team_size", "data_since", "funding", "revenue_stage", "trading_status", "heard_from"])
      if (b[k] !== undefined) fields[k] = opt.str(b[k], k === "description" ? 180 : 300);
    if (!fields.legal_name || !fields.description) return res.status(400).json({ error: "legal company name and a one-sentence description are required" });
    const application = { ...fields, submitted_at: new Date().toISOString() };
    const patch = { application };
    if (b.ref_code && !ctx.p.ref_code) {
      const aff = await db.resolveAffiliate(String(b.ref_code));
      if (aff) patch.ref_code = aff.code;
    }
    const documents = [...(ctx.p.documents || []), { id: crypto.randomUUID(), kind: "application", title: "Seller Application", version: "1", created_at: application.submitted_at }];
    const p = await db.upsertSellerPipeline(ctx.a.id, { ...patch, documents });
    audit({ actor: req.customer.actor, action: "seller.application_submitted", detail: { email: ctx.a.email } });
    await mail(ctx.a, "seller_application_received", "DATA — Application received", `Hello ${ctx.a.name},\n\nWe received your seller application. Your next step is Data Details: tell us what data your company has, system by system. It saves as you go.\n\nSign in: https://dataismoney.ai/seller\n\n— Data Is Money`);
    res.json({ ok: true, pipeline: publicPipeline(p, ctx.a) });
  });

  app.post("/api/seller/data-details", custAuth.guard, limit(30, 10 * 60e3), async (req, res) => {
    const ctx = await load(req);
    if (!ctx) return res.status(401).json({ error: "customer sign in required" });
    if (!ctx.p.application || !ctx.p.application.submitted_at) return res.status(409).json({ error: "submit your Application first" });
    const step = String((req.body || {}).step || "");
    if (!["1", "2", "3", "4"].includes(step)) return res.status(400).json({ error: "step must be 1, 2, 3 or 4" });
    const data = cap(obj((req.body || {}).data));
    if (data === undefined) return res.status(400).json({ error: "step data too large" });
    const dd = { steps: { ...((ctx.p.data_details || {}).steps || {}), [step]: data }, sent_at: (ctx.p.data_details || {}).sent_at || null };
    const p = await db.upsertSellerPipeline(ctx.a.id, { data_details: dd });
    res.json({ ok: true, pipeline: publicPipeline(p, ctx.a) });
  });

  app.post("/api/seller/data-details/send", custAuth.guard, limit(10, 10 * 60e3), async (req, res) => {
    const ctx = await load(req);
    if (!ctx) return res.status(401).json({ error: "customer sign in required" });
    const dd = ctx.p.data_details;
    if (!dd || dataDetailsPercent(dd) < 100) return res.status(409).json({ error: "complete all four Data Details steps first" });
    const sent_at = new Date().toISOString();
    const documents = [...(ctx.p.documents || []), { id: crypto.randomUUID(), kind: "data_manifest", title: "Data Details — signed data manifest", version: "1", created_at: sent_at }];
    const p = await db.upsertSellerPipeline(ctx.a.id, { data_details: { ...dd, sent_at }, documents });
    audit({ actor: req.customer.actor, action: "seller.data_details_sent", detail: { email: ctx.a.email } });
    await mail(ctx.a, "seller_data_details_received", "DATA — Data Details received, review started", `Hello ${ctx.a.name},\n\nWe received your Data Details and our review has started. Your next step is the Agreement stage.\n\nSign in: https://dataismoney.ai/seller\n\n— Data Is Money`);
    res.json({ ok: true, pipeline: publicPipeline(p, ctx.a) });
  });

  // D1 (Miguel, Dec 3 2026): the effective document for a key is the
  // registered record (db agreement_documents) when one exists, else
  // the built-in DRAFT placeholder. A document is acceptable only
  // when its registered record is explicitly marked final by an
  // admin action; drafts are never final, so acceptance stays
  // blocked until Andrew Manie's final text is registered as final.
  const effectiveDocs = async () => {
    const registered = await db.listAgreementDocuments();
    return docs.DOCUMENTS.map(base => {
      const r = (registered || []).find(x => x.key === base.key);
      if (!r) return { ...base };
      return {
        key: base.key, title: r.title || base.title, optional: base.optional,
        version: r.version, text: r.text,
        draft: r.final === true ? false : true, final: r.final === true,
        registered_by: r.registered_by || null, registered_at: r.registered_at || null,
        sha256: r.sha256 || null, approved_by: r.approved_by || null,
      };
    });
  };

  app.get("/api/seller/agreement", custAuth.guard, async (req, res) => {
    const ctx = await load(req);
    if (!ctx) return res.status(401).json({ error: "customer sign in required" });
    const ag = ctx.p.agreement || {};
    const effective = await effectiveDocs();
    res.json({
      draft_banner: docs.BANNER,
      pending_message: docs.PENDING_MESSAGE,
      documents: effective.map(d => {
        const accepted = ag[d.key] ? { by: ag[d.key].signer_name, title: ag[d.key].signer_title, at: ag[d.key].accepted_at, version: ag[d.key].version, draft: ag[d.key].draft === true } : null;
        // Non-final paper is NOT put in front of sellers (D1): no text,
        // no accept form — the step shows the pending message instead.
        if (!docs.isFinal(d)) return { key: d.key, title: d.title, optional: d.optional, version: d.version, draft: true, final: false, pending: true, text: null, accepted };
        // Final paper carries its fingerprint: sha256 of the exact
        // text + who cleared it, so the acceptance is provable.
        return { key: d.key, title: d.title, optional: d.optional, version: d.version, draft: false, final: true, pending: false, text: d.text, accepted, sha256: d.sha256 || null, approved_by: d.approved_by || null };
      }),
    });
  });

  app.post("/api/seller/agreement/accept", custAuth.guard, limit(10, 10 * 60e3), async (req, res) => {
    const ctx = await load(req);
    if (!ctx) return res.status(401).json({ error: "customer sign in required" });
    if (!ctx.p.data_details || !ctx.p.data_details.sent_at) return res.status(409).json({ error: "send your Data Details first" });
    const key = String((req.body || {}).key || "");
    const d = (await effectiveDocs()).find(x => x.key === key) || null;
    if (!d) return res.status(400).json({ error: "unknown document" });
    // D1 gate: refuse acceptance of any text not registered as final.
    if (!docs.isFinal(d)) {
      audit({ actor: req.customer.actor, action: "seller.agreement_accept_blocked", detail: { email: ctx.a.email, doc: d.key, version: d.version, reason: "agreement_not_final" } });
      return res.status(403).json({ error: docs.PENDING_MESSAGE, reason: "agreement_not_final" });
    }
    const signer_name = opt.str((req.body || {}).signer_name, 160);
    const signer_title = opt.str((req.body || {}).signer_title, 160);
    if (!signer_name) return res.status(400).json({ error: "signer name is required" });
    const accepted_at = new Date().toISOString();
    // SHA-256 of the exact text accepted (ported from the kit's
    // agreement-lock, Dec 3 2026): the acceptance record proves
    // WHICH text was accepted, not just which version label.
    const sha256 = crypto.createHash("sha256").update(String(d.text), "utf8").digest("hex");
    const record = { signer_name, signer_title: signer_title || null, accepted_at, version: d.version, draft: false, sha256 };
    const agreement = { ...(ctx.p.agreement || {}), [d.key]: record };
    const documents = [...(ctx.p.documents || []), { id: crypto.randomUUID(), kind: `agreement_${d.key}`, title: `${d.title} — accepted copy`, version: d.version, sha256, created_at: accepted_at }];
    const p = await db.upsertSellerPipeline(ctx.a.id, { agreement, documents });
    audit({ actor: req.customer.actor, action: "seller.agreement_accepted", detail: { email: ctx.a.email, doc: d.key, version: d.version, draft: false, sha256 } });
    await mail(ctx.a, "seller_agreement_accepted", `DATA — ${d.title} accepted`, `Hello ${ctx.a.name},\n\nYour acceptance of the ${d.title} (version ${d.version}) was recorded at ${accepted_at}. A copy is in your paperwork in the seller portal.\n\nSign in: https://dataismoney.ai/seller\n\n— Data Is Money`);
    res.json({ ok: true, pipeline: publicPipeline(p, ctx.a) });
  });

  /* ----- admin: agreement document registry (D1) ----- */
  app.get("/api/admin/agreement-documents", staff.guard, async (req, res) => {
    const effective = await effectiveDocs();
    res.json({
      documents: effective.map(d => ({
        key: d.key, title: d.title, version: d.version, final: docs.isFinal(d), draft: !docs.isFinal(d),
        source: d.registered_at ? "registered" : "builtin_draft",
        registered_by: d.registered_by || null, registered_at: d.registered_at || null,
        sha256: d.sha256 || null, approved_by: d.approved_by || null,
      })),
    });
  });

  // Registering a text is an admin action; marking it final
  // (final: true in the body) is the explicit act that opens
  // acceptance. Omitting final (or false) keeps acceptance blocked.
  // Ports from the kit's agreement-lock (Dec 3 2026): a final
  // registration must name who cleared the paper (approved_by) and
  // can never carry a text that still says DRAFT; a final text is
  // frozen under its version — changing it takes a new version.
  app.post("/api/admin/agreement-documents", staff.guard, staff.requireAdminRole, async (req, res) => {
    const b = obj(req.body);
    const base = docs.byKey(String(b.key || ""));
    if (!base) return res.status(400).json({ error: "unknown document" });
    const text = typeof b.text === "string" ? b.text : "";
    if (!text.trim()) return res.status(400).json({ error: "document text is required" });
    const version = opt.str(b.version, 80);
    if (!version) return res.status(400).json({ error: "version is required" });
    const approved_by = opt.str(b.approved_by, 160) || null;
    if (b.final === true) {
      if (!approved_by) return res.status(400).json({ error: "a final version needs approved_by (who cleared the paper)" });
      if (/\bDRAFT\b|PENDING FINAL LEGAL REVIEW/i.test(text)) return res.status(400).json({ error: "this text still says DRAFT — it cannot be registered as final" });
      const cur = (await effectiveDocs()).find(x => x.key === base.key);
      if (cur && docs.isFinal(cur) && cur.text !== text && cur.version === version)
        return res.status(400).json({ error: "a final text is frozen under its version — register the changed text under a new version" });
    }
    const sha256 = crypto.createHash("sha256").update(text, "utf8").digest("hex");
    const rec = await db.upsertAgreementDocument({
      key: base.key,
      title: opt.str(b.title, 200) || base.title,
      version, text, final: b.final === true,
      registered_by: req.staff ? req.staff.actor : null,
      sha256, approved_by,
    });
    audit({ actor: req.staff.actor, action: "admin.agreement_document_registered", detail: { doc: rec.key, version: rec.version, final: rec.final === true, sha256, approved_by } });
    res.json({ ok: true, document: { key: rec.key, title: rec.title, version: rec.version, final: rec.final === true, registered_by: rec.registered_by, registered_at: rec.registered_at, sha256: rec.sha256 || sha256, approved_by: rec.approved_by || null } });
  });

  app.post("/api/seller/connect", custAuth.guard, limit(20, 10 * 60e3), async (req, res) => {
    const ctx = await load(req);
    if (!ctx) return res.status(401).json({ error: "customer sign in required" });
    const signed = !!(ctx.p.agreement && ctx.p.agreement.purchase && ctx.p.agreement.purchase.accepted_at);
    if (!signed) return res.status(403).json({ error: "connections open once the purchase agreement is accepted", reason: "agreement_not_accepted" });
    const tool = String((req.body || {}).tool || "");
    if (!TOOLS.includes(tool)) return res.status(400).json({ error: "unknown tool" });
    const cur = Array.isArray(ctx.p.connections) && ctx.p.connections.length ? ctx.p.connections : TOOLS.map(t => ({ tool: t, state: "not_started" }));
    const connections = cur.map(c => c.tool === tool ? { tool, state: "pending_team", at: new Date().toISOString() } : c);
    const p = await db.upsertSellerPipeline(ctx.a.id, { connections });
    audit({ actor: req.customer.actor, action: "seller.connect_requested", detail: { email: ctx.a.email, tool } });
    res.json({ ok: true, pipeline: publicPipeline(p, ctx.a) });
  });

  app.get("/api/seller/documents", custAuth.guard, async (req, res) => {
    const ctx = await load(req);
    if (!ctx) return res.status(401).json({ error: "customer sign in required" });
    res.json({ documents: Array.isArray(ctx.p.documents) ? ctx.p.documents : [] });
  });

  /* ----- admin: pipeline board + extraction/payout driving ----- */
  app.get("/api/admin/seller-pipeline", staff.guard, async (req, res) => {
    const rows = await db.listSellerPipelines();
    res.json(rows.map(r => ({ account_id: r.account_id, email: r.account_email, name: r.account_name, ref_code: r.ref_code, stages: computeStages(r), updated_at: r.updated_at })));
  });

  app.post("/api/admin/seller-pipeline/:accountId/status", staff.guard, staff.requireAdminRole, limit(30, 10 * 60e3), async (req, res) => {
    const account = await db.getCustomerById(req.params.accountId);
    if (!account) return res.status(404).json({ error: "account not found" });
    const cur = (await db.getSellerPipeline(account.id)) || { documents: [] };
    const patch = {};
    for (const k of ["extraction", "payout"]) {
      if ((req.body || {})[k] !== undefined) {
        const v = cap(obj(req.body[k]), 20000);
        if (v === undefined) return res.status(400).json({ error: `${k} too large` });
        patch[k] = { ...(cur[k] || {}), ...v, updated_by: req.staff ? req.staff.email : "staff", updated_at: new Date().toISOString() };
      }
    }
    if (!Object.keys(patch).length) return res.status(400).json({ error: "nothing to update" });
    const p = await db.upsertSellerPipeline(account.id, patch);
    audit({ actor: req.staff ? `staff:${req.staff.email}` : "staff", action: "seller.pipeline_status", detail: { email: account.email, keys: Object.keys(patch) } });
    await mail(account, "seller_status_update", "DATA — Your file has moved", `Hello ${account.name},\n\nYour seller file was updated. Sign in to see where you are in the pipeline and what the next step is:\n\nhttps://dataismoney.ai/seller\n\n— Data Is Money`);
    res.json({ ok: true, pipeline: publicPipeline(p, account) });
  });
};
