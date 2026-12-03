// ============================================================
// Account approval queue (Phase E / P3 — Roadmap v2, Dec 3 2026;
// adapted from the outside builder's additions package — see
// 07-backend-additions-review.md for the piece-by-piece verdict).
// Covers BOTH self-serve doors: seller/customer signup AND
// referrer signup (Rule 8: invite-only, human-gated).
//
// SWITCH: ACCOUNTS_REQUIRE_APPROVAL=true turns it on. Default OFF
// (decision D-P3 is Miguel's, not a deploy), so wiring this in
// changes nothing until he says the word:
//   off → signups stay active immediately, exactly as today
//   on  → new signups wait as "pending" and cannot sign in until
//         a staff member approves them from the console queue
// Accounts that exist before the switch read as "approved" and
// keep working. A DECLINED account stays blocked even if the
// switch is later turned off.
//
// Adaptations from the kit version: real ids are UUIDs (the kit
// assumed numeric); state lives behind the site's db layer (both
// engines — the kit took a raw pg pool); mail goes through
// outbox.queue; audit through the site's log(); guards are
// staff.guard / staff.requireAdminRole.
//
// Hooks (called from customer-routes.js / affiliate-routes.js):
//   await approvals.onSignup("customer", account)   after insert
//     → { pending: bool } — when pending, the caller must NOT
//       issue a session for the new account.
//   const block = await approvals.loginGate(kind, account.id)
//     → null (may sign in) or { status, state, error, error_es }
// ============================================================
const outbox = require("./outbox");
const staff = require("./staff");
const opt = require("./options");

const KINDS = {
  customer: { label: "Seller" },
  affiliate: { label: "Referrer" },
};
const STATES = ["pending", "approved", "declined"];
const isOn = () => process.env.ACCOUNTS_REQUIRE_APPROVAL === "true";

// Email texts. Plain, no promises, no money lines. EN + ES (public DATA surfaces are bilingual).
const MAIL = {
  received: (name) => ({
    subject: "We received your request — DATA / Recibimos tu solicitud — DATA",
    body: `Hi ${name || ""},\n\nThanks for your request. A person on the DATA team reviews every new account. We'll email you from this address as soon as it's approved.\n\n—\n\nHola ${name || ""}:\n\nGracias por tu solicitud. Una persona del equipo de DATA revisa cada cuenta nueva. Te escribiremos desde esta dirección en cuanto quede aprobada.\n\nDATA · hola@dataismoney.ai`,
  }),
  approved: (name, kind) => ({
    subject: "Your DATA account is approved / Tu cuenta de DATA está aprobada",
    body: `Hi ${name || ""},\n\nYour ${kind === "affiliate" ? "referrer" : "seller"} account is approved. You can sign in now at https://dataismoney.ai/login with the email and password you chose.\n\n—\n\nHola ${name || ""}:\n\nTu cuenta de ${kind === "affiliate" ? "referidor" : "vendedor"} está aprobada. Ya puedes entrar en https://dataismoney.ai/login con el correo y la contraseña que elegiste.\n\nDATA · hola@dataismoney.ai`,
  }),
  declined: (name) => ({
    subject: "About your DATA account request / Sobre tu solicitud de cuenta en DATA",
    body: `Hi ${name || ""},\n\nThanks for your interest. We're not able to open an account right now. If you think this is a mistake, just reply to this email.\n\n—\n\nHola ${name || ""}:\n\nGracias por tu interés. Por ahora no podemos abrir una cuenta. Si crees que es un error, responde a este correo.\n\nDATA · hola@dataismoney.ai`,
  }),
};

function createApprovals({ db, log }) {
  const audit = entry => (log ? log(entry) : Promise.resolve());
  const mail = async (to_email, to_name, kind, m, created_by) => {
    try { await outbox.queue(db, { kind, channel: "email", to_email, to_name, subject: m.subject, body: m.body, created_by: created_by || "approvals" }); }
    catch (e) { audit({ actor: "approvals", action: "approval.mail_failed", detail: { email: to_email, kind, error: e.message } }); }
  };

  async function onSignup(kind, account) {
    if (!KINDS[kind] || !account) return { pending: false };
    if (!isOn()) return { pending: false };
    const a = await db.setAccountPending(kind, account.id);
    if (!a) return { pending: false };
    await mail(a.email, a.name, "account_request_received", MAIL.received(a.name));
    audit({ actor: "system", action: "account.pending", detail: { kind, email: a.email } });
    return { pending: true };
  }

  // null = may sign in. A declined account stays blocked even if
  // the switch is later turned off (kit semantics, kept).
  async function loginGate(kind, id) {
    const state = await db.getAccountApproval(kind, id);
    if (!state) return null;
    if (state === "declined")
      return { status: 403, state: "declined", error: "This account is not active. Reply to our email if you think this is a mistake.", error_es: "Esta cuenta no está activa. Responde a nuestro correo si crees que es un error." };
    if (state === "pending" && isOn())
      return { status: 403, state: "pending", error: "Your account is waiting for approval by the DATA team. We'll email you from hola@dataismoney.ai.", error_es: "Tu cuenta está esperando la aprobación del equipo de DATA. Te escribiremos desde hola@dataismoney.ai." };
    return null;
  }

  function mount(app, { limiter } = {}) {
    const limit = typeof limiter === "function" ? limiter : ((req, res, next) => next());

    // the queue: GET /api/admin/approvals?state=pending&kind=customer|affiliate
    app.get("/api/admin/approvals", staff.guard, async (req, res) => {
      const state = STATES.includes(req.query.state) ? req.query.state : "pending";
      const kinds = KINDS[req.query.kind] ? [req.query.kind] : Object.keys(KINDS);
      const items = [];
      for (const kind of kinds) {
        const rows = await db.listAccountApprovals(kind, state);
        items.push(...rows.map(x => ({ kind, kind_label: KINDS[kind].label, ...x })));
      }
      res.json({ switch_on: isOn(), state, items });
    });

    // decide: POST /api/admin/approvals/:kind/:id/approve | decline  { note? } — admin role, audited, emails from hola@
    app.post("/api/admin/approvals/:kind/:id/:decision", staff.guard, staff.requireAdminRole, limit(30, 10 * 60e3), async (req, res) => {
      const { kind, decision } = req.params, id = String(req.params.id);
      if (!KINDS[kind] || !["approve", "decline"].includes(decision)) return res.status(400).json({ error: "bad request" });
      const to = decision === "approve" ? "approved" : "declined";
      const note = opt.str((req.body || {}).note, 500) || null;
      const a = await db.decideAccountApproval(kind, id, to, req.staff.actor, note);
      if (!a) return res.status(409).json({ error: `not found, or already ${to}` });
      await mail(a.email, a.name, "account_" + to, to === "approved" ? MAIL.approved(a.name, kind) : MAIL.declined(a.name));
      audit({ actor: req.staff.actor, action: "account." + to, detail: { kind, email: a.email, note } });
      res.json({ ok: true, kind, id, state: to });
    });
  }

  return { onSignup, loginGate, mount, isOn };
}

module.exports = { createApprovals, MAIL };
