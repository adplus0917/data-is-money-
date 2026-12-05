// ============================================================
// DATA Is Money AI — seller intake BACKEND routes (Dec 5 2026,
// on the Dec 4 blueprint, Part 3 — Miguel's ruling).
//
//   details first → agreement second → connect-and-pull LAST.
//   Nothing moves before the purchase paper is signed.
//
// Seller side (private intake token, the submissions pattern):
//   POST  /api/intake                 open a draft (folio assigned)
//   GET   /api/intake/:id             read own draft / status
//   PATCH /api/intake/:id             save-as-you-go details
//   POST  /api/intake/:id/submit      the email-verification gate
//                                     + complete-details check →
//                                     the record enters review
//
// Team side (staff session — server/staff.js guard):
//   GET   /api/admin/intake           the intake queue (one list
//                                     with the folios)
//   GET   /api/admin/intake/:folio    full record + agreement +
//                                     connectors + transfers +
//                                     history
//   POST  /api/admin/intake/:folio/transition
//         review outcomes, terms, QC verdict, buyer approval,
//         payout marks, clawback flag — every move checked by
//         the state machine AND the agreement gate
//   POST  /api/admin/intake/:folio/agreement
//         create the agreement record / attach the paper ref
//   POST  /api/admin/intake/:folio/agreement/status
//         sent → signed (signed is what opens the gate)
//   POST  /api/admin/intake/:folio/connectors
//         open a connector slot (interface only — no real
//         third-party connection exists in this build)
//   POST  /api/admin/intake/:folio/transfers
//         open a transfer — REFUSED unless the agreement
//         record is signed (the gate, enforced again in db.js)
//   PATCH /api/admin/intake/transfers/:id
//         transfer progress + redaction state + Drive pair ids
//
// The Drive pair: a transfer opened with method
// drive_pair_upload carries the client's pair paths (ORIGINAL —
// Locked Masters / SHOW — Watermarked Data Room, the Dec 3
// regulation). When a Google Drive client is configured on the
// server (INTAKE_DRIVE_CLIENT module), ensureDrivePair creates
// the pair and records the folder ids; until then the paths are
// the record and the pair state stays 'pending_configuration'.
// There is never an open public upload link.
// ============================================================
const crypto = require("crypto");
const staff = require("./staff");
const opt = require("./options");
const intake = require("./intake");

const sha256hex = s => crypto.createHash("sha256").update(String(s)).digest("hex");

/* The Drive pair, behind an injectable client so the real
   Google Drive wiring lands in ONE place later. Default: no
   client configured — paths recorded, ids stay null. */
let driveClient = null;
try { driveClient = require(process.env.INTAKE_DRIVE_CLIENT || "./intake-drive"); } catch (e) { driveClient = null; }
async function ensureDrivePair(transfer) {
  const paths = intake.drivePairPaths(transfer.folio);
  if (!driveClient || typeof driveClient.ensurePair !== "function")
    return { pair_state: "pending_configuration", original_id: null, show_id: null, ...paths };
  const ids = await driveClient.ensurePair(paths);
  return { pair_state: "created", original_id: ids.original_id || null, show_id: ids.show_id || null, ...paths };
}

module.exports = function mount(app, { db, limiter, log }) {
  const audit = entry => (log ? log(entry) : Promise.resolve());
  const pub = r => { if (!r) return null; const { token_hash, ...rest } = r; return rest; };
  const gateError = (res, chk) => res.status(403).json({ error_code: chk.error_code || "agreement_not_signed", error: chk.error });

  /* ================= seller side ================= */
  async function sellerIntake(req, res, next) {
    const rec = await db.getIntakeById(String(req.params.id || ""));
    if (!rec) return res.status(404).json({ error: "intake not found" });
    const token = String(req.get("X-Intake-Token") || req.query.token || "");
    const given = sha256hex(token);
    const want = rec.token_hash || "";
    if (!token || want.length !== given.length || !crypto.timingSafeEqual(Buffer.from(want), Buffer.from(given)))
      return res.status(403).json({ error: "intake link not valid" });
    req.intake = rec;
    next();
  }

  app.post("/api/intake", limiter(20, 10 * 60e3), async (req, res) => {
    const chk = intake.checkIntakeContact(req.body || {});
    if (!chk.ok) return res.status(400).json({ error: chk.error, ...(chk.error_code ? { error_code: chk.error_code } : {}) });
    try {
      const token = crypto.randomBytes(24).toString("hex");
      const row = await db.createIntake({
        id: crypto.randomUUID(), ...chk.contact, token_hash: sha256hex(token), details: {}, actor: "seller",
      });
      audit({ actor: "seller:" + row.folio, action: "intake.created", folio: row.folio, detail: { company: row.company_name, ip: req.ip } });
      res.status(201).json({ ok: true, id: row.id, folio: row.folio, state: row.state, intakeToken: token });
    } catch (e) { console.error("intake create failed", e); res.status(500).json({ error: "could not save, please try again" }); }
  });

  app.get("/api/intake/:id", sellerIntake, async (req, res) => {
    res.json({ intake: pub(req.intake), folio_status: intake.INTAKE_TO_FOLIO_STATUS[req.intake.state] || null });
  });

  app.patch("/api/intake/:id", limiter(60, 10 * 60e3), sellerIntake, async (req, res) => {
    if (req.intake.state !== "draft") return res.status(409).json({ error_code: "intake_locked", error: "these details are already with our team — reply to our email if something needs to change" });
    const chk = intake.checkDetails((req.body || {}).details || req.body || {}, { complete: false });
    if (!chk.ok) return res.status(400).json({ error: chk.error });
    const row = await db.saveIntakeDetails(req.intake.id, chk.details);
    if (!row) return res.status(409).json({ error_code: "intake_locked", error: "these details are already with our team" });
    res.json({ ok: true, intake: pub(row) });
  });

  app.post("/api/intake/:id/submit", limiter(20, 10 * 60e3), sellerIntake, async (req, res) => {
    if (req.intake.state !== "draft") return res.status(409).json({ error_code: "intake_locked", error: "this intake was already submitted" });
    // Email proof (Nov 30 2026 rule, the funnel's own gate): the
    // address must have confirmed the verification email before
    // the record is accepted into review.
    if (!(await db.hasVerifiedEmail(req.intake.email)))
      return res.status(403).json({ error_code: "email_not_verified", error: "Please confirm your email address first: we sent a confirmation link and a code to that address. Open the link (or enter the code), then submit again." });
    const chk = intake.checkDetails(req.intake.details || {}, { complete: true });
    if (!chk.ok) return res.status(400).json({ error: chk.error, missing: chk.missing || [] });
    const out = await db.transitionIntake(req.intake.id, "in_review", "seller:" + req.intake.folio, { ip: req.ip });
    if (!out) return res.status(404).json({ error: "intake not found" });
    if (out.error) return gateError(res, out.error);
    audit({ actor: "seller:" + req.intake.folio, action: "intake.submitted", folio: req.intake.folio, detail: { tools: chk.details.tools.length } });
    res.json({ ok: true, intake: pub(out.intake) });
  });

  /* ================= team side ================= */
  app.get("/api/admin/intake", staff.guard, async (req, res) => {
    const rows = await db.listIntakes({ state: intake.isState(req.query.state) ? req.query.state : undefined });
    res.json(rows.map(pub));
  });

  app.get("/api/admin/intake/:folio", staff.guard, async (req, res) => {
    const rec = await db.getIntakeByFolio(String(req.params.folio));
    if (!rec) return res.status(404).json({ error: "intake not found" });
    const [agreement, connectors, transfers, history] = await Promise.all([
      db.getAgreement(rec.id), db.listConnectors(rec.folio), db.listTransfers(rec.folio), db.listIntakeHistory(rec.folio),
    ]);
    res.json({ intake: pub(rec), agreement, connectors, transfers, history });
  });

  app.post("/api/admin/intake/:folio/transition", staff.guard, async (req, res) => {
    const rec = await db.getIntakeByFolio(String(req.params.folio));
    if (!rec) return res.status(404).json({ error: "intake not found" });
    const b = req.body || {};
    const to = String(b.to || "");
    if (!intake.isState(to)) return res.status(400).json({ error: "unknown state: " + to });
    const patch = {};
    for (const k of ["terms_note", "qc_note", "buyer_note", "clawback_note", "assigned_to"]) if (b[k] !== undefined) patch[k] = opt.str(b[k], 2000) || null;
    if (b.terms_amount !== undefined) { const n = Number(b.terms_amount); if (!Number.isFinite(n) || n < 0) return res.status(400).json({ error: "terms_amount must be a non-negative number" }); patch.terms_amount = n; }
    if (to === "terms_sent") patch.terms_by = staff.actorOf(req);
    const out = await db.transitionIntake(rec.id, to, staff.actorOf(req), { note: b.note ? opt.str(b.note, 500) : undefined }, patch);
    if (!out) return res.status(404).json({ error: "intake not found" });
    if (out.error) return out.error.error_code === "agreement_not_signed" ? gateError(res, out.error) : res.status(409).json({ error_code: out.error.error_code, error: out.error.error });
    audit({ actor: staff.actorOf(req), action: "intake.transition", folio: rec.folio, detail: { from: rec.state, to } });
    res.json({ ok: true, intake: pub(out.intake) });
  });

  /* ----- the agreement record (the gate) ----- */
  app.post("/api/admin/intake/:folio/agreement", staff.guard, async (req, res) => {
    const rec = await db.getIntakeByFolio(String(req.params.folio));
    if (!rec) return res.status(404).json({ error: "intake not found" });
    const row = await db.upsertAgreement({ id: crypto.randomUUID(), intake_id: rec.id, folio: rec.folio, document_ref: opt.str((req.body || {}).document_ref, 500) || null });
    audit({ actor: staff.actorOf(req), action: "intake.agreement_record", folio: rec.folio, detail: { document_ref: row.document_ref } });
    res.status(201).json({ ok: true, agreement: row });
  });

  app.post("/api/admin/intake/:folio/agreement/status", staff.guard, async (req, res) => {
    const rec = await db.getIntakeByFolio(String(req.params.folio));
    if (!rec) return res.status(404).json({ error: "intake not found" });
    const b = req.body || {};
    const status = String(b.status || "");
    if (!["sent", "signed", "void"].includes(status)) return res.status(400).json({ error: "status must be sent, signed or void" });
    const agr = await db.getAgreement(rec.id);
    if (!agr) return res.status(409).json({ error_code: "no_agreement_record", error: "create the agreement record first" });
    if (status === "signed" && agr.status !== "sent" && agr.status !== "signed")
      return res.status(409).json({ error_code: "agreement_not_sent", error: "the purchase agreement must be sent before it can be marked signed" });
    const row = await db.setAgreementStatus(rec.id, status, {
      document_ref: opt.str(b.document_ref, 500) || null,
      signer_name: opt.str(b.signer_name, 160) || null,
      signed_by: staff.actorOf(req),
    });
    audit({ actor: staff.actorOf(req), action: "intake.agreement_" + status, folio: rec.folio, detail: { signer: row && row.signer_name } });
    // Marking the paper signed moves the intake itself to
    // agreement_signed — through the same gated transition.
    if (status === "signed" && rec.state === "agreement_pending") {
      const out = await db.transitionIntake(rec.id, "agreement_signed", staff.actorOf(req), {});
      if (out && out.error) return gateError(res, out.error);
    }
    res.json({ ok: true, agreement: row });
  });

  /* ----- connector slots (interface only) ----- */
  app.post("/api/admin/intake/:folio/connectors", staff.guard, async (req, res) => {
    const rec = await db.getIntakeByFolio(String(req.params.folio));
    if (!rec) return res.status(404).json({ error: "intake not found" });
    const b = req.body || {};
    if (!intake.TOOL_CATEGORIES[b.category]) return res.status(400).json({ error: "unknown category" });
    if (!intake.CONNECTOR_PROVIDERS.includes(b.provider)) return res.status(400).json({ error: "unknown provider" });
    const impl = intake.connectorFor(b.provider);
    const row = await db.upsertConnector({
      id: crypto.randomUUID(), intake_id: rec.id, folio: rec.folio, category: b.category, provider: b.provider,
      status: impl.configured ? "slot_open" : "credentials_pending",
      external_ref: opt.str(b.external_ref, 300) || null, note: opt.str(b.note, 500) || null,
    });
    audit({ actor: staff.actorOf(req), action: "intake.connector_slot", folio: rec.folio, detail: { category: row.category, provider: row.provider, configured: impl.configured } });
    res.status(201).json({ ok: true, connector: row, configured: impl.configured });
  });

  /* ----- transfers (behind the gate) ----- */
  app.post("/api/admin/intake/:folio/transfers", staff.guard, async (req, res) => {
    const rec = await db.getIntakeByFolio(String(req.params.folio));
    if (!rec) return res.status(404).json({ error: "intake not found" });
    const b = req.body || {};
    if (!intake.TRANSFER_METHODS.includes(b.method)) return res.status(400).json({ error: "method must be connect_pull or drive_pair_upload" });
    if (b.redaction_state !== undefined && !intake.REDACTION_STATES.includes(b.redaction_state)) return res.status(400).json({ error: "unknown redaction_state" });
    let connectorId = null;
    if (b.method === "connect_pull") {
      if (!b.connector_id) return res.status(400).json({ error: "connect_pull needs a connector slot (connector_id)" });
      const slot = await db.getConnector(String(b.connector_id));
      if (!slot || slot.intake_id !== rec.id) return res.status(400).json({ error: "connector slot not found for this intake" });
      connectorId = slot.id;
    }
    const out = await db.createTransfer({
      id: crypto.randomUUID(), intake_id: rec.id, method: b.method, connector_id: connectorId,
      redaction_state: b.redaction_state, note: opt.str(b.note, 500) || null, opened_by: staff.actorOf(req),
    });
    if (!out) return res.status(404).json({ error: "intake not found" });
    if (out.error) return gateError(res, out.error);
    let transfer = out.transfer;
    if (b.method === "drive_pair_upload") {
      try {
        const pair = await ensureDrivePair(transfer);
        if (pair.pair_state === "created")
          transfer = await db.updateTransfer(transfer.id, { drive_original_id: pair.original_id, drive_show_id: pair.show_id }) || transfer;
        transfer = { ...transfer, pair_state: pair.pair_state };
      } catch (e) { console.error("drive pair ensure failed", e); transfer = { ...transfer, pair_state: "failed" }; }
    }
    audit({ actor: staff.actorOf(req), action: "intake.transfer_opened", folio: rec.folio, detail: { method: b.method, transfer: transfer.id } });
    res.status(201).json({ ok: true, transfer });
  });

  app.patch("/api/admin/intake/transfers/:id", staff.guard, async (req, res) => {
    const b = req.body || {};
    const p = {};
    if (b.state !== undefined) { if (!intake.TRANSFER_STATES_FLOW.includes(b.state)) return res.status(400).json({ error: "unknown transfer state" }); p.state = b.state; }
    if (b.redaction_state !== undefined) { if (!intake.REDACTION_STATES.includes(b.redaction_state)) return res.status(400).json({ error: "unknown redaction_state" }); p.redaction_state = b.redaction_state; }
    for (const k of ["drive_original_id", "drive_show_id", "note"]) if (b[k] !== undefined) p[k] = opt.str(b[k], 500) || null;
    if (!Object.keys(p).length) return res.status(400).json({ error: "nothing to update" });
    const row = await db.updateTransfer(String(req.params.id), p);
    if (!row) return res.status(404).json({ error: "transfer not found" });
    audit({ actor: staff.actorOf(req), action: "intake.transfer_update", folio: row.folio, detail: { transfer: row.id, ...p } });
    res.json({ ok: true, transfer: row });
  });

  return { ensureDrivePair };
};
