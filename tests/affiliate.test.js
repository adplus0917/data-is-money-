// ============================================================
// DATA Affiliate Program tests (Idea #16, Nov 30 2026).
//   node --test tests/affiliate.test.js
// Covers Miguel's spec points with the REAL server + the REAL
// JSON-file db layer on a throwaway DATA_DIR (the agent.test.js
// pattern — no Postgres needed):
//   - code rules + uniqueness / custom-code collision (409)
//   - the permanent stamp: first touch wins, a second ref and a
//     lead edit NEVER overwrite it
//   - accrual math at seller 60% / DATA 40% / affiliate 5 points
//     out of DATA's share (DATA nets 35%)
//   - NO accrual before a deal is marked closed + DATA paid
//   - the monthly payout flow accrued → payable → paid
//   - the affiliate cookie never satisfies staff/admin routes
// ============================================================
const { test, before, after } = require("node:test");
const assert = require("node:assert");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { checkCustomCode, generateCode, computeSplit } = require("../server/affiliate");
const opt = require("../server/options");

/* In-process copy of the JSON db layer (its own throwaway DATA_DIR,
   set BEFORE the require picks the backend) for db-level tests. */
const unitDir = fs.mkdtempSync(path.join(os.tmpdir(), "dp-aff-unit-"));
process.env.DATA_DIR = unitDir;
delete process.env.DATABASE_URL;
const unitDb = require("../server/db");

/* ---------- pure logic: code rules ---------- */
test("custom code rules: clean codes pass, junk/reserved/unclean fail", () => {
  assert.equal(checkCustomCode("miguel-305").ok, true);
  assert.equal(checkCustomCode("MIA_BOSS").code, "MIA_BOSS");
  assert.equal(checkCustomCode("ab").error_code, "code_format");
  assert.equal(checkCustomCode("bad!code").error_code, "code_format");
  assert.equal(checkCustomCode("admin").error_code, "code_reserved");
  assert.equal(checkCustomCode("xxshitxx").error_code, "code_unclean");
  assert.equal(checkCustomCode("").error_code, "code_required");
});
test("generated codes are shaped and carry the name slug", () => {
  const c = generateCode("Maria Lopez");
  assert.match(c, /^MARIA-[A-Z0-9-]*-[A-Z2-9]{4}$/);
  assert.equal(checkCustomCode(c).ok, true);
});

/* ---------- pure logic: the 60/40/5 split ---------- */
test("split math: seller 60 / DATA 40 / affiliate 5 of DATA's share / net 35", () => {
  const s = computeSplit(100000); // $1,000.00
  assert.deepEqual(
    { seller: s.seller_cents, data: s.data_share_cents, aff: s.affiliate_cents, net: s.data_net_cents },
    { seller: 60000, data: 40000, aff: 5000, net: 35000 });
  assert.equal(s.seller_cents + s.data_share_cents, s.gross_cents, "seller + DATA share = gross");
  assert.equal(s.affiliate_cents + s.data_net_cents, s.data_share_cents, "affiliate comes OUT of DATA's share");
});
test("split math: odd cents still sum exactly to the gross", () => {
  for (const g of [1, 3, 99, 101, 123457, 99999999]) {
    const s = computeSplit(g);
    assert.equal(s.seller_cents + s.affiliate_cents + s.data_net_cents, g, `gross ${g}`);
    assert.equal(s.data_share_cents, s.affiliate_cents + s.data_net_cents);
  }
  // Non-positive grosses split to zero — and the close route itself
  // refuses a non-positive amount before this is ever called.
  assert.deepEqual(computeSplit(0), { gross_cents: 0, seller_cents: 0, data_share_cents: 0, affiliate_cents: 0, data_net_cents: 0 });
  assert.equal(computeSplit(-5).gross_cents, 0);
});

/* ---------- lead validation carries the ref ---------- */
test("checkLead passes a well-shaped ref through and drops junk", () => {
  const base = { name: "Ana", company_name: "Ana Co", email: "ana@example.com", industry: "construction_trades", data_authority: "can_approve", employee_band: "20to50", years_band: "y7to10", position: "owner" };
  assert.equal(opt.checkLead({ ...base, ref: "maria-305" }).lead.affiliate_code, "MARIA-305");
  assert.equal(opt.checkLead({ ...base, ref: "!!" }).lead.affiliate_code, null);
  assert.equal(opt.checkLead(base).lead.affiliate_code, null);
});

/* ---------- db layer: stamp permanence + ledger, in-process ---------- */
test("db layer: first-touch stamp is permanent; ledger moves accrued → payable → paid", async () => {
  const crypto = require("node:crypto");
  const staff = require("../server/staff");
  const a1 = await unitDb.createAffiliate({ id: crypto.randomUUID(), name: "Unit One", email: "one@unit.test", password_hash: staff.hashPassword("long-password"), code: "UNIT-1" });
  await unitDb.createAffiliate({ id: crypto.randomUUID(), name: "Unit Two", email: "two@unit.test", password_hash: staff.hashPassword("long-password"), code: "UNIT-2" });
  const lead = await unitDb.createLead({ name: "L", company_name: "L Co", email: "l@unit.test", affiliate_code: "UNIT-1" });
  assert.equal(lead.affiliate_code, "UNIT-1");
  assert.equal(lead.affiliate_id, a1.id);
  const restamped = await unitDb.stampLeadAffiliate(lead.id, "UNIT-2");
  assert.equal(restamped.affiliate_code, "UNIT-1", "a second ref never overwrites the stamp");
  const edited = await unitDb.updateLead(lead.id, { status: "called", affiliate_code: "UNIT-2" }, "unit");
  assert.equal(edited.affiliate_code, "UNIT-1", "lead edits cannot move the stamp either");
  // No accrual exists until the close:
  assert.equal((await unitDb.listAffiliateAccruals(a1.id)).length, 0);
  const { deal, accrual } = await unitDb.closeAffiliateDeal(
    { lead_id: lead.id, affiliate_id: lead.affiliate_id, affiliate_code: lead.affiliate_code, created_by: "unit" },
    computeSplit(250000)); // $2,500.00
  assert.equal(deal.seller_cents, 150000);
  assert.equal(accrual.amount_cents, 12500);
  assert.equal(accrual.status, "accrued");
  const month = new Date().toISOString().slice(0, 7);
  const payout = await unitDb.createAffiliatePayout(a1.id, month, "unit");
  assert.equal(Number(payout.total_cents), 12500);
  assert.equal((await unitDb.affiliateTotals(a1.id)).payable_cents, 12500);
  const paid = await unitDb.markAffiliatePayoutPaid(payout.id, "unit");
  assert.equal(paid.status, "paid");
  const totals = await unitDb.affiliateTotals(a1.id);
  assert.equal(totals.paid_cents, 12500); assert.equal(totals.accrued_cents, 0);
  fs.rmSync(unitDir, { recursive: true, force: true });
});

/* ---------- integration: real server, JSON db ---------- */
const PORT = 3219;
const BASE = `http://127.0.0.1:${PORT}`;
let srv, dir;
const jar = {};
async function call(method, p, body, who) {
  const headers = { "Content-Type": "application/json" };
  if (who && jar[who]) headers.Cookie = jar[who];
  const r = await fetch(BASE + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const setCookie = r.headers.get("set-cookie");
  if (who && setCookie) jar[who] = setCookie.split(";")[0];
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
const leadBody = ref => ({ name: "Seller Sam", company_name: "Sam Builders", email: "sam.seller@gmail.com", industry: "construction_trades", data_authority: "can_approve", employee_band: "20to50", years_band: "y7to10", position: "owner", ...(ref ? { ref } : {}) });
// The Nov 30 email-proof gate: a lead is only accepted from an
// address that confirmed the verification email. No mail transport
// is configured in tests, so the start response carries dev_code —
// the same path tests/merge/regression.js uses.
async function verifyEmail(email) {
  const s = await call("POST", "/api/email-verifications", { email, lang: "en" });
  assert.equal(s.body.ok, true, "verification start: " + s.status + " " + JSON.stringify(s.body));
  const c = await call("POST", "/api/email-verifications/confirm", { id: s.body.id, code: s.body.dev_code });
  assert.equal(c.status, 200, "verification confirm");
  assert.equal(c.body.verified, true);
}

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "dp-aff-"));
  srv = spawn(process.execPath, ["server/index.js"], {
    cwd: path.join(__dirname, ".."),
    env: { ...process.env, PORT: String(PORT), DATA_DIR: dir, ADMIN_PASSWORD: "test-admin-pw", SESSION_SECRET: "aff-test-secret" },
    stdio: "ignore",
  });
  for (let i = 0; i < 50; i++) { try { const r = await fetch(BASE + "/health"); if (r.ok) return; } catch {} await new Promise(r => setTimeout(r, 200)); }
  throw new Error("server did not come up");
});
after(() => { srv && srv.kill(); if (dir) fs.rmSync(dir, { recursive: true, force: true }); });

test("signup with a custom code; collision and duplicate email are refused", async () => {
  const a = await call("POST", "/api/affiliates/signup", { name: "Maria Lopez", email: "maria@example.com", password: "long-password-1", code: "maria-305" }, "maria");
  assert.equal(a.status, 201);
  assert.equal(a.body.affiliate.code, "MARIA-305");
  assert.equal(a.body.link.endsWith("/screen?ref=MARIA-305"), true);
  const dupe = await call("POST", "/api/affiliates/signup", { name: "Other", email: "other@example.com", password: "long-password-2", code: "MARIA-305" });
  assert.equal(dupe.status, 409); assert.equal(dupe.body.error_code, "code_taken");
  const dupeMail = await call("POST", "/api/affiliates/signup", { name: "Maria Again", email: "maria@example.com", password: "long-password-3", code: "MARIA-2" });
  assert.equal(dupeMail.status, 409); assert.equal(dupeMail.body.error_code, "email_taken");
  const reserved = await call("POST", "/api/affiliates/signup", { name: "Rex", email: "rex@example.com", password: "long-password-4", code: "admin" });
  assert.equal(reserved.status, 400); assert.equal(reserved.body.error_code, "code_reserved");
  const auto = await call("POST", "/api/affiliates/signup", { name: "Joe Diaz", email: "joe@example.com", password: "long-password-5" }, "joe");
  assert.equal(auto.status, 201); assert.match(auto.body.affiliate.code, /^JOE-DIAZ-[A-Z2-9]{4}$/);
});

test("the affiliate cookie is NOT a staff/admin credential", async () => {
  const r = await call("GET", "/api/admin/console/affiliates", undefined, "maria");
  assert.equal(r.status, 401);
});

test("a ref lead is stamped; an edit never overwrites the stamp", async () => {
  await verifyEmail("sam.seller@gmail.com");
  const lead = await call("POST", "/api/leads", leadBody("MARIA-305"));
  assert.equal(lead.status, 201);
  const id = lead.body.id;
  await call("POST", "/api/admin/login", { password: "test-admin-pw" }, "admin");
  const rows = await call("GET", "/api/admin/console/leads", undefined, "admin");
  const row = rows.body.find(x => x.id === id);
  assert.equal(row.affiliate_code, "MARIA-305", "the stamp is on the lead record");
  // A staff edit — even one that TRIES to move the stamp — cannot:
  // affiliate_code is not in the update whitelist, first touch wins.
  const joe = await call("GET", "/api/affiliates/dashboard", undefined, "joe");
  const patched = await call("PATCH", `/api/admin/console/leads/${id}`, { status: "called", affiliate_code: joe.body.affiliate.code }, "admin");
  assert.equal(patched.status, 200);
  assert.equal(patched.body.status, "called");
  assert.equal(patched.body.affiliate_code, "MARIA-305", "first touch wins — never overwritten");
  // An unknown ref stamps nothing.
  await verifyEmail("noref.seller@gmail.com");
  const noRef = await call("POST", "/api/leads", { ...leadBody("GHOST-99"), email: "noref.seller@gmail.com" });
  assert.equal(noRef.status, 201);
  const rows2 = await call("GET", "/api/admin/console/leads", undefined, "admin");
  assert.equal(rows2.body.find(x => x.id === noRef.body.id).affiliate_code, null);
});

test("NO accrual exists before close+paid; the close creates it at 60/40/5", async () => {
  const dash0 = await call("GET", "/api/affiliates/dashboard", undefined, "maria");
  assert.equal(dash0.body.totals.closed_deals, 0);
  assert.equal(dash0.body.totals.accrued_cents, 0);
  assert.equal(dash0.body.leads.length >= 1, true);
  const leadId = dash0.body.leads[0].id;
  const closed = await call("POST", "/api/admin/console/affiliates/deals", { lead_id: leadId, amount: 1000, paid_at: "2026-11-30" }, "admin");
  assert.equal(closed.status, 201);
  assert.equal(closed.body.deal.gross_cents, 100000);
  assert.equal(closed.body.deal.seller_cents, 60000);
  assert.equal(closed.body.deal.data_share_cents, 40000);
  assert.equal(closed.body.accrual.amount_cents, 5000);
  assert.equal(closed.body.accrual.status, "accrued");
  const dash1 = await call("GET", "/api/affiliates/dashboard", undefined, "maria");
  assert.equal(dash1.body.totals.closed_deals, 1);
  assert.equal(dash1.body.totals.accrued_cents, 5000);
  assert.equal(dash1.body.totals.paid_cents, 0);
});

test("monthly payout flow: accrued → payable → paid", async () => {
  const list = await call("GET", "/api/admin/console/affiliates", undefined, "admin");
  const maria = list.body.find(a => a.code === "MARIA-305");
  assert.equal(maria.accrued_cents, 5000);
  const month = new Date().toISOString().slice(0, 7);
  const payout = await call("POST", "/api/admin/console/affiliates/payouts", { affiliate_id: maria.id, month }, "admin");
  assert.equal(payout.status, 201);
  assert.equal(Number(payout.body.total_cents), 5000);
  const dashMid = await call("GET", "/api/affiliates/dashboard", undefined, "maria");
  assert.equal(dashMid.body.totals.accrued_cents, 0);
  assert.equal(dashMid.body.totals.payable_cents, 5000);
  const paid = await call("POST", `/api/admin/console/affiliates/payouts/${payout.body.id}/pay`, {}, "admin");
  assert.equal(paid.status, 200); assert.equal(paid.body.status, "paid");
  const dashEnd = await call("GET", "/api/affiliates/dashboard", undefined, "maria");
  assert.equal(dashEnd.body.totals.payable_cents, 0);
  assert.equal(dashEnd.body.totals.paid_cents, 5000);
  // Bundling the same month again finds nothing left accrued.
  const again = await call("POST", "/api/admin/console/affiliates/payouts", { affiliate_id: maria.id, month }, "admin");
  assert.equal(again.status, 400);
});

test("deactivate: admin-only flag flip — login dies, history survives, code stops stamping", async () => {
  const list = await call("GET", "/api/admin/console/affiliates", undefined, "admin");
  const maria = list.body.find(a => a.code === "MARIA-305");
  assert.equal(maria.active, true);
  // Not a public or affiliate-self-service action:
  const anon = await call("POST", `/api/admin/console/affiliates/${maria.id}/deactivate`, {});
  assert.equal(anon.status, 401);
  const self = await call("POST", `/api/admin/console/affiliates/${maria.id}/deactivate`, {}, "maria");
  assert.equal(self.status, 401);
  const missing = await call("POST", "/api/admin/console/affiliates/no-such-id/deactivate", {}, "admin");
  assert.equal(missing.status, 404);
  // The admin deactivates:
  const off = await call("POST", `/api/admin/console/affiliates/${maria.id}/deactivate`, {}, "admin");
  assert.equal(off.status, 200);
  assert.equal(off.body.affiliate.active, false);
  const list2 = await call("GET", "/api/admin/console/affiliates", undefined, "admin");
  assert.equal(list2.body.find(a => a.code === "MARIA-305").active, false, "console list marks her deactivated");
  // She can no longer sign in or open her dashboard:
  const login = await call("POST", "/api/affiliates/login", { email: "maria@example.com", password: "long-password-1" });
  assert.equal(login.status, 401);
  const dash = await call("GET", "/api/affiliates/dashboard", undefined, "maria");
  assert.equal(dash.status, 401);
  // Her code no longer stamps NEW leads:
  await verifyEmail("after.deact@gmail.com");
  const lead = await call("POST", "/api/leads", { ...leadBody("MARIA-305"), email: "after.deact@gmail.com" });
  assert.equal(lead.status, 201);
  const rows = await call("GET", "/api/admin/console/leads", undefined, "admin");
  assert.equal(rows.body.find(x => x.id === lead.body.id).affiliate_code, null, "a deactivated code stamps nothing");
  // But NOTHING was deleted: detail still shows her deals and payouts.
  const d = await call("GET", `/api/admin/console/affiliates/${maria.id}/detail`, undefined, "admin");
  assert.equal(d.status, 200);
  assert.equal(d.body.affiliate.active, false);
  assert.equal(d.body.deals.length, 1, "closed-deal history survives deactivation");
  assert.equal(d.body.payouts.length, 1, "payout history survives deactivation");
  // Reactivate restores sign-in:
  const on = await call("POST", `/api/admin/console/affiliates/${maria.id}/reactivate`, {}, "admin");
  assert.equal(on.status, 200);
  assert.equal(on.body.affiliate.active, true);
  const login2 = await call("POST", "/api/affiliates/login", { email: "maria@example.com", password: "long-password-1" }, "maria");
  assert.equal(login2.status, 200);
});

test("admin detail opens one affiliate's whole world", async () => {
  const list = await call("GET", "/api/admin/console/affiliates", undefined, "admin");
  const maria = list.body.find(a => a.code === "MARIA-305");
  const d = await call("GET", `/api/admin/console/affiliates/${maria.id}/detail`, undefined, "admin");
  assert.equal(d.status, 200);
  assert.equal(d.body.link.endsWith("/screen?ref=MARIA-305"), true);
  assert.equal(d.body.leads.length >= 1, true);
  assert.equal(d.body.deals.length, 1);
  assert.equal(d.body.payouts.length, 1);
});
