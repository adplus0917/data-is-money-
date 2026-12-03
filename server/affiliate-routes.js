// ============================================================
// DATA Affiliate Program routes (Idea #16, Nov 30 2026, Miguel's
// spec — mounted by server/index.js).
//
// Public:  POST /api/affiliates/signup   self-service account +
//          POST /api/affiliates/login    their OWN personal code
//          GET  /api/affiliates/check-code?code=   availability
// Affiliate (dp_affiliate cookie):
//          GET  /api/affiliates/me, GET /api/affiliates/dashboard
// Admin (staff session, console pattern of server/console-routes.js):
//          GET  /api/admin/console/affiliates
//          GET  /api/admin/console/affiliates/:id/leads
//          POST /api/admin/console/affiliates/deals     mark closed+paid
//          POST /api/admin/console/affiliates/payouts   bundle a month
//          POST /api/admin/console/affiliates/payouts/:id/pay
//          POST /api/admin/console/affiliates/:id/deactivate
//          POST /api/admin/console/affiliates/:id/reactivate
//
// Commission accrues ONLY at the close (deal closed AND DATA paid),
// at the split in server/affiliate.js: seller 60% / DATA 40% /
// affiliate 5 points out of DATA's share. Payouts are records —
// no money moves through this module.
// ============================================================
const crypto = require("crypto");
const staff = require("./staff");
const opt = require("./options");
const affAuth = require("./affiliate-auth");
const { checkCustomCode, generateCode, computeSplit, codeShaped, normalizeCode, MONTH_RE } = require("./affiliate");

const pub = a => a && ({ id: a.id, name: a.name, email: a.email, code: a.code, active: a.active, w9_on_file: a.w9_on_file, created_at: a.created_at });
const linkFor = (req, code) => {
  const base = (process.env.SITE_BASE_URL || process.env.DOOR1_PUBLIC_BASE_URL || "https://dataismoney.ai").replace(/\/+$/, "");
  return `${base}/screen?ref=${encodeURIComponent(code)}`;
};

module.exports = function mount(app, { db, limiter, log, approvals }) {
  const audit = entry => (log ? log(entry) : Promise.resolve());
  const limit = typeof limiter === "function" ? limiter : ((req, res, next) => next());

  /* ================= public: self-service signup ================= */
  app.get("/api/affiliates/check-code", limit(60, 60e3), async (req, res) => {
    const chk = checkCustomCode(String(req.query.code || ""));
    if (!chk.ok) return res.json({ available: false, error_code: chk.error_code, error: chk.error });
    const taken = await db.getAffiliateByCode(chk.code);
    res.json(taken ? { available: false, error_code: "code_taken", error: "that code is taken — pick another" } : { available: true, code: chk.code });
  });

  app.post("/api/affiliates/signup", limit(10, 10 * 60e3), async (req, res) => {
    const b = req.body || {};
    const name = opt.str(b.name, 120);
    const email = String(b.email || "").toLowerCase().trim();
    if (!name || opt.emailError(email)) return res.status(400).json({ error: "name and a valid email are required" });
    if (!b.password || String(b.password).length < 10) return res.status(400).json({ error: "password must be at least 10 characters" });
    if (await db.getAffiliateByEmail(email)) return res.status(409).json({ error_code: "email_taken", error: "an affiliate account with that email already exists — sign in instead" });
    let code;
    if (b.code != null && String(b.code).trim() !== "") {
      const chk = checkCustomCode(b.code);
      if (!chk.ok) return res.status(400).json({ error_code: chk.error_code, error: chk.error });
      if (await db.getAffiliateByCode(chk.code)) return res.status(409).json({ error_code: "code_taken", error: "that code is taken — pick another" });
      code = chk.code;
    } else {
      // Generated code: name slug + random suffix, retried on collision.
      for (let i = 0; i < 6 && !code; i++) {
        const cand = generateCode(name);
        if (!(await db.getAffiliateByCode(cand))) code = cand;
      }
      if (!code) return res.status(500).json({ error: "could not allocate a code, please try again" });
    }
    const a = await db.createAffiliate({ id: crypto.randomUUID(), name, email, code, password_hash: staff.hashPassword(b.password), w9_on_file: !!b.w9_on_file });
    audit({ actor: `affiliate:${a.code}`, action: "affiliate.signup", detail: { email, code, custom: !!(b.code && String(b.code).trim()) } });
    // Phase E hook (Dec 3 2026): the referrer door is gated by the
    // SAME approval switch as the seller door — with it on, the new
    // referrer waits as pending and gets NO session until approved.
    const gate = approvals ? await approvals.onSignup("affiliate", a) : { pending: false };
    if (gate.pending) return res.status(201).json({ ok: true, pending: true, approval_state: "pending", affiliate: pub(a), link: linkFor(req, a.code) });
    affAuth.issue(res, a);
    res.status(201).json({ ok: true, affiliate: pub(a), link: linkFor(req, a.code) });
  });

  app.post("/api/affiliates/login", limit(8, 60e3), async (req, res) => {
    const email = String((req.body && req.body.email) || "").toLowerCase().trim();
    const pw = String((req.body && req.body.password) || "");
    const a = await db.getAffiliateByEmail(email);
    if (!a || !a.active || !staff.verifyPassword(pw, a.password_hash)) {
      audit({ actor: `affiliate-login@${req.ip}`, action: "affiliate.login_failed", detail: { email } });
      return res.status(401).json({ error: "wrong email or password" });
    }
    // Phase E login gate (Dec 3 2026): pending/declined referrers
    // are refused after the password check, like sellers.
    if (approvals) { const block = await approvals.loginGate("affiliate", a.id); if (block) return res.status(block.status).json(block); }
    audit({ actor: `affiliate:${a.code}`, action: "affiliate.login" });
    affAuth.issue(res, a);
    res.json({ ok: true, affiliate: pub(a), link: linkFor(req, a.code) });
  });
  app.post("/api/affiliates/logout", (req, res) => { affAuth.clear(res); res.json({ ok: true }); });
  app.get("/api/affiliates/me", (req, res) => {
    const a = affAuth.affiliateOf(req);
    res.json(a ? { signedIn: true, affiliate: { email: a.email, name: a.name, code: a.code } } : { signedIn: false });
  });

  /* ================= affiliate dashboard ================= */
  app.get("/api/affiliates/dashboard", affAuth.guard, async (req, res) => {
    const a = await db.getAffiliateById(req.affiliate.id);
    if (!a || !a.active) return res.status(401).json({ error: "affiliate sign in required" });
    const [totals, leads, accruals, payouts, deals] = await Promise.all([
      db.affiliateTotals(a.id), db.listLeads({ affiliate_code: a.code }), db.listAffiliateAccruals(a.id), db.listAffiliatePayouts(a.id), db.listAffiliateDeals({ affiliate_id: a.id }),
    ]);
    res.json({
      affiliate: pub(a),
      link: linkFor(req, a.code),
      totals: {
        leads: totals.leads_count, closed_deals: totals.closed_deals,
        accrued_cents: totals.accrued_cents, payable_cents: totals.payable_cents, paid_cents: totals.paid_cents,
      },
      // The affiliate sees their own referred leads' shape — company,
      // date, calling status — never the seller's contact details.
      leads: leads.slice(0, 200).map(l => ({ id: l.id, company_name: l.company_name, created_at: l.created_at, status: l.status })),
      accruals: accruals.map(x => ({ id: x.id, deal_id: x.deal_id, amount_cents: Number(x.amount_cents), status: x.status, accrued_at: x.accrued_at })),
      // The referrer's own closed deals, linked to their leads so the
      // portal can show Confirmed/Paid per company. ONLY the
      // referrer's own commission is exposed — never the deal gross
      // or any other party's share (public-wording rule, Dec 1 2026).
      deals: deals.map(d => ({ id: d.id, lead_id: d.lead_id, folio: d.folio, affiliate_cents: Number(d.affiliate_cents || 0), paid_at: d.paid_at || null, created_at: d.created_at })),
      payouts: payouts.map(p => ({ id: p.id, period_month: p.period_month, total_cents: Number(p.total_cents), status: p.status, paid_at: p.paid_at })),
    });
  });

  /* ================= admin (staff console pattern) ================= */
  app.get("/api/admin/console/affiliates", staff.guard, async (req, res) => res.json(await db.listAffiliates()));

  // One affiliate's whole world — what the admin Affiliates tab opens
  // when an affiliate is clicked: code, link, stamped leads, closed
  // deals, accruals and payouts. Nothing affiliate is managed from
  // the leads/CRM tabs; this tab is the management home.
  app.get("/api/admin/console/affiliates/:id/detail", staff.guard, async (req, res) => {
    const a = await db.getAffiliateById(req.params.id);
    if (!a) return res.status(404).json({ error: "affiliate not found" });
    const [totals, leads, deals, accruals, payouts] = await Promise.all([
      db.affiliateTotals(a.id), db.listLeads({ affiliate_code: a.code }),
      db.listAffiliateDeals({ affiliate_id: a.id }), db.listAffiliateAccruals(a.id), db.listAffiliatePayouts(a.id),
    ]);
    res.json({ affiliate: pub(a), link: linkFor(req, a.code), totals, leads, deals, accruals, payouts });
  });

  // Deactivate / reactivate (Dec 1 2026): status flag ONLY — the
  // affiliate row, its stamped leads, deals and ledger are never
  // deleted, so attribution history survives. A deactivated affiliate
  // cannot sign in (login + dashboard check `active`), and its code
  // stops resolving for NEW lead stamps (db.resolveAffiliate requires
  // active) — leads already stamped keep their stamp. Admin role
  // only, audit-logged, same pattern as the deals/payouts routes.
  app.post("/api/admin/console/affiliates/:id/deactivate", staff.guard, staff.requireAdminRole, async (req, res) => {
    const a = await db.getAffiliateById(req.params.id);
    if (!a) return res.status(404).json({ error: "affiliate not found" });
    const updated = await db.setAffiliateActive(a.id, false);
    audit({ actor: staff.actorOf(req), action: "affiliate.deactivated", detail: { affiliate: a.id, code: a.code } });
    res.json({ ok: true, affiliate: pub(updated) });
  });

  app.post("/api/admin/console/affiliates/:id/reactivate", staff.guard, staff.requireAdminRole, async (req, res) => {
    const a = await db.getAffiliateById(req.params.id);
    if (!a) return res.status(404).json({ error: "affiliate not found" });
    const updated = await db.setAffiliateActive(a.id, true);
    audit({ actor: staff.actorOf(req), action: "affiliate.reactivated", detail: { affiliate: a.id, code: a.code } });
    res.json({ ok: true, affiliate: pub(updated) });
  });

  app.get("/api/admin/console/affiliates/:id/leads", staff.guard, async (req, res) => {
    const a = await db.getAffiliateById(req.params.id);
    if (!a) return res.status(404).json({ error: "affiliate not found" });
    res.json(await db.listLeads({ affiliate_code: a.code }));
  });

  // THE close: this is the ONLY route that creates an accrual, and it
  // is only for a deal that has closed AND been paid to DATA.
  app.post("/api/admin/console/affiliates/deals", staff.guard, staff.requireAdminRole, async (req, res) => {
    const b = req.body || {};
    const amount = Number(b.amount);
    if (!(amount > 0)) return res.status(400).json({ error: "amount (the full amount DATA received, in dollars) must be positive" });
    let lead = null;
    if (b.lead_id) {
      lead = await db.getLead(Number(b.lead_id));
      if (!lead) return res.status(404).json({ error: "lead not found" });
    }
    const folio = b.folio ? opt.str(b.folio, 40) : (lead && lead.crm && lead.crm.folio) || null;
    const split = computeSplit(Math.round(amount * 100));
    const out = await db.closeAffiliateDeal({
      lead_id: lead ? lead.id : null, folio,
      affiliate_id: lead ? lead.affiliate_id || null : null,
      affiliate_code: lead ? lead.affiliate_code || null : null,
      paid_at: b.paid_at ? String(b.paid_at).slice(0, 10) : null,
      note: opt.str(b.note, 1000) || null, created_by: staff.actorOf(req),
    }, split);
    audit({ actor: staff.actorOf(req), action: "affiliate.deal_closed_paid", folio: folio || undefined,
      detail: { deal: out.deal.id, lead: lead ? lead.id : null, gross_cents: split.gross_cents, affiliate_code: out.deal.affiliate_code, affiliate_cents: out.accrual ? split.affiliate_cents : 0 } });
    res.status(201).json(out);
  });

  app.post("/api/admin/console/affiliates/payouts", staff.guard, staff.requireAdminRole, async (req, res) => {
    const b = req.body || {};
    const month = String(b.month || "");
    if (!MONTH_RE.test(month)) return res.status(400).json({ error: "month must be YYYY-MM" });
    const a = b.affiliate_id ? await db.getAffiliateById(String(b.affiliate_id)) : null;
    if (!a) return res.status(404).json({ error: "affiliate not found" });
    const p = await db.createAffiliatePayout(a.id, month, staff.actorOf(req));
    if (!p) return res.status(400).json({ error: "no accrued commissions for that affiliate in that month" });
    audit({ actor: staff.actorOf(req), action: "affiliate.payout_created", detail: { payout: p.id, affiliate: a.code, month, total_cents: Number(p.total_cents) } });
    res.status(201).json(p);
  });

  app.post("/api/admin/console/affiliates/payouts/:id/pay", staff.guard, staff.requireAdminRole, async (req, res) => {
    const p = await db.markAffiliatePayoutPaid(Number(req.params.id), staff.actorOf(req));
    if (!p) return res.status(404).json({ error: "payout not found or already paid" });
    audit({ actor: staff.actorOf(req), action: "affiliate.payout_paid", detail: { payout: p.id, total_cents: Number(p.total_cents) } });
    res.json(p);
  });

  app.get("/api/admin/console/affiliates/payouts/all", staff.guard, async (req, res) => res.json(await db.listAffiliatePayouts(null)));

  return {};
};
