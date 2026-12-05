// ============================================================
// Seller intake BACKEND tests (Dec 5 2026, blueprint Part 3).
//   node --test tests/intake.test.js
// Covers, with the REAL server + the REAL JSON-file db layer on
// a throwaway DATA_DIR (the affiliate.test.js pattern):
//   - the details form validation (8 categories, per-tool
//     counts/coverage/language split, the legal block)
//   - save-as-you-go drafts behind the seller's private token
//   - the email-verification gate at submit (Nov 30 rule)
//   - the state machine order: details → review → terms →
//     agreement → transfer → sample QC → buyer approval →
//     payout → clawback
//   - THE GATE: transfer states and transfer records are
//     UNREACHABLE before the agreement record is signed —
//     at the pure-logic layer, the db layer AND over HTTP
//   - connector slots are interface records (not configured)
//   - the Drive pair paths ride a drive_pair_upload transfer
//     (ORIGINAL locked / SHOW watermarked, Dec 3 regulation)
// ============================================================
const { test, before, after } = require("node:test");
const assert = require("node:assert");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const intake = require("../server/intake");

/* In-process copy of the JSON db layer (throwaway DATA_DIR set
   BEFORE the require picks the backend) for db-level tests. */
const unitDir = fs.mkdtempSync(path.join(os.tmpdir(), "dp-intake-unit-"));
process.env.DATA_DIR = unitDir;
delete process.env.DATABASE_URL;
const unitDb = require("../server/db");

const FULL_DETAILS = {
  tools: [
    { category: "email", tool: "Gmail", record_count: 184000, count_method: "exact", coverage_from: "2016-01", still_in_use: true, languages: ["en", "es"] },
    { category: "cloud_storage", tool: "Google Drive", volume_text: "about 1.2 TB of scans and documents", coverage_from: "2014-06", coverage_to: "2026-11", languages: ["es"] },
    { category: "support", tool: "Other", tool_other: "Freshdesk (legacy)", record_count: 9200, coverage_from: "2019-03", still_in_use: true },
  ],
  legal: {
    legal_name: "Acme Call Centers LLC", signer_name: "Ana Acme", signer_title: "Owner",
    ownership_attested: true, right_to_sell: true, sold_before: "no", restrictions: "no",
    contains_personal: "personal", redaction_basis: "data_redacts_under_agreement",
  },
  company_size: "51to150",
  company_description: "Bilingual call center, Tampa.",
};

/* ---------- pure logic: validation ---------- */
test("details: the full blueprint payload passes complete validation", () => {
  const chk = intake.checkDetails(FULL_DETAILS, { complete: true });
  assert.equal(chk.ok, true);
  assert.equal(chk.details.tools.length, 3);
  assert.equal(chk.details.tools[0].languages.join(","), "en,es");
  assert.equal(chk.details.legal.redaction_basis, "data_redacts_under_agreement");
});
test("details: incomplete payloads name what is missing", () => {
  const chk = intake.checkDetails({ tools: [], legal: {} }, { complete: true });
  assert.equal(chk.ok, false);
  assert.ok(chk.missing.includes("tools"));
  assert.ok(chk.missing.includes("legal.ownership_attested"));
  assert.ok(chk.missing.includes("legal.right_to_sell"));
  assert.ok(chk.missing.includes("legal.redaction_basis"));
});
test("details: a tool entry needs a count or a volume, and real coverage", () => {
  assert.equal(intake.checkToolEntry({ category: "email", tool: "Gmail", coverage_from: "2020-01", still_in_use: true }), null);
  assert.equal(intake.checkToolEntry({ category: "email", tool: "Gmail", record_count: 5, coverage_from: "2020-13", still_in_use: true }), null);
  assert.equal(intake.checkToolEntry({ category: "email", tool: "Gmail", record_count: 5, coverage_from: "2021-01", coverage_to: "2020-01" }), null);
  assert.equal(intake.checkToolEntry({ category: "nope", tool: "Gmail", record_count: 5, coverage_from: "2020-01", still_in_use: true }), null);
  const ok = intake.checkToolEntry({ category: "crm", tool: "HubSpot", record_count: 4200, coverage_from: "2018-05", still_in_use: true });
  assert.equal(ok.tool, "HubSpot");
});
test("details: drafts may be partial, and junk tool rows are dropped, never stored", () => {
  const chk = intake.checkDetails({ tools: [{ category: "email", tool: "Gmail" }] }, { complete: false });
  assert.equal(chk.ok, true);
  assert.equal(chk.details.tools.length, 0);
});

/* ---------- pure logic: the state machine + THE GATE ---------- */
test("gate: transfer is unreachable before the agreement is signed", () => {
  const unsigned = { state: "agreement_pending" };
  assert.equal(intake.assertTransition(unsigned, "agreement_signed", null).error_code, "agreement_not_signed");
  assert.equal(intake.assertTransition(unsigned, "agreement_signed", { status: "sent" }).error_code, "agreement_not_signed");
  assert.equal(intake.assertTransition({ state: "agreement_signed" }, "transfer_ready", { status: "sent" }).error_code, "agreement_not_signed");
  assert.equal(intake.assertTransition({ state: "agreement_signed" }, "transfer_ready", { status: "signed" }).ok, true);
  assert.equal(intake.assertTransition({ state: "transfer_ready" }, "transfer_in_progress", null).error_code, "agreement_not_signed");
  assert.equal(intake.assertTransition({ state: "transfer_ready" }, "transfer_in_progress", { status: "signed" }).ok, true);
});
test("state machine: the order holds — no skipping steps", () => {
  assert.equal(intake.canTransition("draft", "transfer_ready"), false);
  assert.equal(intake.canTransition("draft", "in_review"), true);
  assert.equal(intake.canTransition("in_review", "agreement_signed"), false);
  assert.equal(intake.canTransition("paid", "clawback"), true);
  assert.equal(intake.canTransition("clawback", "paid"), false);
  assert.equal(intake.assertTransition({ state: "draft" }, "paid", { status: "signed" }).error_code, "bad_transition");
  assert.equal(intake.assertTransition({ state: "draft" }, "transfer_ready", null).error_code, "agreement_not_signed", "the gate answers before the step order");
  assert.equal(intake.assertTransition({ state: "draft" }, "transfer_ready", { status: "signed" }).error_code, "bad_transition", "signed, but the step order still refuses the skip");
});
test("drive pair: the Dec 3 regulation paths, derived from the folio only", () => {
  const p = intake.drivePairPaths("DP-2026-0007");
  assert.match(p.original, /DP-2026-0007\/ORIGINAL — Locked Masters$/);
  assert.match(p.show, /DP-2026-0007\/SHOW — Watermarked Data Room$/);
});
test("connector slots: an unwired provider refuses honestly", async () => {
  const impl = intake.connectorFor("google_drive");
  assert.equal(impl.configured, false);
  await assert.rejects(() => impl.pull(), /not configured/);
});

/* ---------- db layer: the gate holds without the routes ---------- */
test("db: folio comes from the shared counter; the gate holds at the db layer", async () => {
  const row = await unitDb.createIntake({
    id: "11111111-1111-4111-8111-111111111111", company_name: "Unit Co", contact_name: "Uli Unit",
    email: "unit@example.com", token_hash: "x".repeat(64), details: {}, actor: "test",
  });
  assert.match(row.folio, /^DP-\d{4}-\d{4}$/);
  assert.equal(row.state, "draft");

  // No transfer before signature (the gate answers first); with a
  // signed paper the step order itself still refuses the skip.
  const skip = await unitDb.transitionIntake(row.id, "transfer_ready", "test");
  assert.equal(skip.error.error_code, "agreement_not_signed");
  const early = await unitDb.createTransfer({ id: "22222222-2222-4222-8222-222222222222", intake_id: row.id, method: "drive_pair_upload" });
  assert.equal(early.error.error_code, "agreement_not_signed");

  // Walk the order properly.
  for (const to of ["in_review", "terms_sent", "agreement_pending"])
    assert.equal((await unitDb.transitionIntake(row.id, to, "test")).intake.state, to);
  const blocked = await unitDb.transitionIntake(row.id, "agreement_signed", "test");
  assert.equal(blocked.error.error_code, "agreement_not_signed");

  await unitDb.upsertAgreement({ id: "33333333-3333-4333-8333-333333333333", intake_id: row.id, folio: row.folio, document_ref: "drive://agreements/unit.pdf" });
  await unitDb.setAgreementStatus(row.id, "sent", {});
  const stillBlocked = await unitDb.transitionIntake(row.id, "agreement_signed", "test");
  assert.equal(stillBlocked.error.error_code, "agreement_not_signed");
  await unitDb.setAgreementStatus(row.id, "signed", { signer_name: "Uli Unit", signed_by: "test" });
  assert.equal((await unitDb.transitionIntake(row.id, "agreement_signed", "test")).intake.state, "agreement_signed");

  const opened = await unitDb.createTransfer({ id: "44444444-4444-4444-8444-444444444444", intake_id: row.id, method: "drive_pair_upload", redaction_state: "stripped_by_seller" });
  assert.equal(opened.transfer.state, "opened");
  assert.match(opened.transfer.drive_original_path, /ORIGINAL — Locked Masters$/);
  const hist = await unitDb.listIntakeHistory(row.folio);
  assert.deepEqual(hist.map(h => h.to_state), ["draft", "in_review", "terms_sent", "agreement_pending", "agreement_signed"]);
});

/* ---------- HTTP: the whole flow against the real server ---------- */
const PORT = 3227;
const BASE = `http://127.0.0.1:${PORT}`;
let srv, httpDir, adminCookie = "";

async function call(method, p, body, headers = {}) {
  const r = await fetch(BASE + p, {
    method, headers: { "Content-Type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, body: json, headers: r.headers };
}
async function verifyEmail(email) {
  const s = await call("POST", "/api/email-verifications", { email, lang: "en" });
  assert.equal(s.status, 201);
  assert.ok(s.body.dev_code, "test server must surface dev_code (no mail transport configured)");
  const c = await call("POST", "/api/email-verifications/confirm", { id: s.body.id, code: s.body.dev_code });
  assert.equal(c.body.verified, true);
}

before(async () => {
  httpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dp-intake-http-"));
  srv = spawn(process.execPath, ["server/index.js"], {
    cwd: path.join(__dirname, ".."),
    env: { ...process.env, PORT: String(PORT), DATA_DIR: httpDir, DATABASE_URL: "", ADMIN_PASSWORD: "test-admin-pw", SESSION_SECRET: "intake-test-secret" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  srv.stderr.on("data", d => process.stderr.write("[srv] " + d));
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + "/health"); if (r.ok) return; } catch { /* not up yet */ }
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error("server did not come up");
});
after(() => { if (srv) srv.kill("SIGTERM"); });

test("http: draft → gated submit → review → terms → agreement gate → transfer → QC → buyer → payout → clawback", async () => {
  const email = "seller@acme.example.com";
  // Open a draft.
  const created = await call("POST", "/api/intake", { company_name: "Acme Call Centers LLC", contact_name: "Ana Acme", email });
  assert.equal(created.status, 201);
  const { id, folio, intakeToken } = created.body;
  assert.match(folio, /^DP-\d{4}-\d{4}$/);
  const sellerH = { "X-Intake-Token": intakeToken };

  // The token guards the record.
  assert.equal((await call("GET", `/api/intake/${id}`)).status, 403);
  assert.equal((await call("GET", `/api/intake/${id}`, undefined, sellerH)).status, 200);

  // Save-as-you-go, then the email gate stops the submit.
  assert.equal((await call("PATCH", `/api/intake/${id}`, { details: { tools: [FULL_DETAILS.tools[0]] } }, sellerH)).status, 200);
  const gated = await call("POST", `/api/intake/${id}/submit`, {}, sellerH);
  assert.equal(gated.status, 403);
  assert.equal(gated.body.error_code, "email_not_verified");

  // Verify the email; now completeness stops the submit instead.
  await verifyEmail(email);
  const incomplete = await call("POST", `/api/intake/${id}/submit`, {}, sellerH);
  assert.equal(incomplete.status, 400);
  assert.ok(incomplete.body.missing.includes("legal.right_to_sell"));

  // Full details → submitted.
  assert.equal((await call("PATCH", `/api/intake/${id}`, { details: FULL_DETAILS }, sellerH)).status, 200);
  const submitted = await call("POST", `/api/intake/${id}/submit`, {}, sellerH);
  assert.equal(submitted.status, 200);
  assert.equal(submitted.body.intake.state, "in_review");
  // A submitted record no longer moves under the seller.
  assert.equal((await call("PATCH", `/api/intake/${id}`, { details: FULL_DETAILS }, sellerH)).status, 409);

  // Team side: sign in with the legacy admin password.
  const login = await call("POST", "/api/admin/login", { password: "test-admin-pw" });
  assert.equal(login.status, 200);
  adminCookie = (login.headers.getSetCookie()[0] || "").split(";")[0];
  assert.ok(adminCookie);
  const adm = { Cookie: adminCookie };
  const queue = await call("GET", "/api/admin/intake", undefined, adm);
  assert.ok(queue.body.some(r => r.folio === folio && !("token_hash" in r)), "queue lists the intake without its token hash");

  const move = (to, extra = {}) => call("POST", `/api/admin/intake/${folio}/transition`, { to, ...extra }, adm);
  assert.equal((await move("terms_sent", { terms_amount: 45000, terms_note: "Outright purchase of a complete copy; redaction on our side under the agreement." })).status, 200);
  assert.equal((await move("agreement_pending")).status, 200);

  // THE GATE over HTTP: no transfer state, no transfer record.
  const jump = await move("transfer_ready");
  assert.equal(jump.status, 403);
  assert.equal(jump.body.error_code, "agreement_not_signed");
  const earlyTransfer = await call("POST", `/api/admin/intake/${folio}/transfers`, { method: "drive_pair_upload" }, adm);
  assert.equal(earlyTransfer.status, 403);
  assert.equal(earlyTransfer.body.error_code, "agreement_not_signed");

  // The agreement record: create → sent → signed (order enforced).
  assert.equal((await call("POST", `/api/admin/intake/${folio}/agreement`, { document_ref: "drive://agreements/acme.pdf" }, adm)).status, 201);
  const signTooEarly = await call("POST", `/api/admin/intake/${folio}/agreement/status`, { status: "signed", signer_name: "Ana Acme" }, adm);
  assert.equal(signTooEarly.status, 409);
  assert.equal((await call("POST", `/api/admin/intake/${folio}/agreement/status`, { status: "sent" }, adm)).status, 200);
  const signed = await call("POST", `/api/admin/intake/${folio}/agreement/status`, { status: "signed", signer_name: "Ana Acme" }, adm);
  assert.equal(signed.status, 200);
  assert.equal(signed.body.agreement.status, "signed");

  const rec = await call("GET", `/api/admin/intake/${folio}`, undefined, adm);
  assert.equal(rec.body.intake.state, "agreement_signed", "marking the paper signed moves the intake through the gate");

  // Behind the gate: slots + transfers open.
  assert.equal((await move("transfer_ready")).status, 200);
  const slot = await call("POST", `/api/admin/intake/${folio}/connectors`, { category: "cloud_storage", provider: "google_drive" }, adm);
  assert.equal(slot.status, 201);
  assert.equal(slot.body.configured, false);
  assert.equal(slot.body.connector.status, "credentials_pending");
  const pull = await call("POST", `/api/admin/intake/${folio}/transfers`, { method: "connect_pull", connector_id: slot.body.connector.id }, adm);
  assert.equal(pull.status, 201);
  const pair = await call("POST", `/api/admin/intake/${folio}/transfers`, { method: "drive_pair_upload", redaction_state: "redacted_by_data" }, adm);
  assert.equal(pair.status, 201);
  assert.equal(pair.body.transfer.pair_state, "pending_configuration");
  assert.match(pair.body.transfer.drive_show_path, /SHOW — Watermarked Data Room$/);

  // The rest of the pipeline: transfer → sample QC → buyer → payout → clawback.
  assert.equal((await move("transfer_in_progress")).status, 200);
  assert.equal((await move("sample_qc")).status, 200);
  assert.equal((await move("buyer_review")).status, 200);
  assert.equal((await move("approved", { buyer_note: "Buyer approved the sample." })).status, 200);
  assert.equal((await move("payout_ready")).status, 200);
  assert.equal((await move("paid")).status, 200);
  const claw = await move("clawback", { clawback_note: "Corpus proved materially false on audit." });
  assert.equal(claw.status, 200);
  assert.equal(claw.body.intake.state, "clawback");
  // Terminal: nothing leaves clawback.
  assert.equal((await move("paid")).status, 409);
});
