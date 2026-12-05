// ============================================================
// DATA Is Money AI — seller intake BACKEND logic (Dec 5 2026,
// built on the Dec 4 blueprint, Part 3 — Miguel's ruling).
//
// The adopted order, enforced here as a state machine:
//   details first → agreement second → connect-and-pull LAST.
//   Nothing moves before the purchase paper is signed.
//
// DATA's model, never blended with anyone else's:
//   * We buy a complete copy OUTRIGHT, with full rights. This
//     module never uses licensing language — not in codes, not
//     in seller-facing copy.
//   * Redaction is the headline posture: identifiers are
//     stripped/muted by the seller before transfer, or redacted
//     on our side under the written agreement. That posture is
//     a field on every intake (redaction_basis) and a state on
//     every transfer (redaction_state).
//   * One module, one job: intake records ride the SAME folio
//     model as the rest of the pipeline (DP-YYYY-NNNN, one
//     counter) and the intake states map onto the folio status
//     vocabulary the team already reads (Nuevo / Muestra
//     recibida / Verificado …) via INTAKE_TO_FOLIO_STATUS.
//
// This file is pure logic: validation, the state machine, the
// signed-agreement gate, the Drive folder-pair paths and the
// connector-slot registry. Storage lives in server/db.js;
// HTTP lives in server/intake-routes.js.
// ============================================================
const opt = require("./options");

/* ---------- the 8 data categories (blueprint Part 3, step 1) ----------
   Mirrors the categories the blueprint adopted. A seller ticks
   the tools they run; "other" always carries a free-text name. */
const TOOL_CATEGORIES = {
  email:            { label: "Email",            tools: ["Gmail", "Outlook / Microsoft 365", "Other"] },
  messaging:        { label: "Messaging",        tools: ["Slack", "Microsoft Teams", "WhatsApp Business", "Other"] },
  project_mgmt:     { label: "Project management", tools: ["Jira", "Asana", "Linear", "Monday.com", "ClickUp", "Other"] },
  crm:              { label: "CRM",              tools: ["Salesforce", "HubSpot", "Pipedrive", "Zoho CRM", "Other"] },
  code:             { label: "Code",             tools: ["GitHub", "GitLab", "Bitbucket", "Other"] },
  support:          { label: "Support",          tools: ["Zendesk", "Intercom", "Freshdesk", "Help Scout", "Other"] },
  finance:          { label: "Finance",          tools: ["QuickBooks", "Xero", "Stripe", "NetSuite", "Other"] },
  cloud_storage:    { label: "Cloud storage",    tools: ["Google Drive", "Dropbox", "Box", "OneDrive", "SharePoint", "Amazon S3", "Other"] },
};
const COUNT_METHODS = ["exact", "estimate", "not_sure"];       // how the count was obtained (blueprint Part 2 pattern)
const CONTAINS_PERSONAL = ["none", "personal", "sensitive_regulated", "not_sure"];
const YES_NO = ["yes", "no"];
const REDACTION_BASES = ["seller_strips", "data_redacts_under_agreement", "no_identifiers_present"];
const LANGUAGE_CODES = ["en", "es", "pt", "fr", "de", "it", "zh", "ja", "ko", "other"];

/* ---------- the intake state machine ----------
   Seller fills details (draft) → our side reviews (in_review)
   → terms go back (terms_sent) → purchase agreement goes out
   (agreement_pending) → signed (agreement_signed, THE GATE) →
   transfer opens (transfer_ready → transfer_in_progress) →
   sample QC (sample_qc) → buyer approval (buyer_review →
   approved) → payout (payout_ready → paid). A corpus that
   proves materially false can be flagged clawback from any
   post-approval state (the standing quality gate). */
const INTAKE_STATES = [
  "draft", "in_review", "terms_sent", "agreement_pending", "agreement_signed",
  "transfer_ready", "transfer_in_progress", "sample_qc", "buyer_review",
  "approved", "payout_ready", "paid", "clawback", "rejected", "cancelled",
];
const TRANSITIONS = {
  draft:              ["in_review", "cancelled"],
  in_review:          ["terms_sent", "draft", "rejected"],
  terms_sent:         ["agreement_pending", "rejected", "cancelled"],
  agreement_pending:  ["agreement_signed", "cancelled"],
  agreement_signed:   ["transfer_ready"],
  transfer_ready:     ["transfer_in_progress", "cancelled"],
  transfer_in_progress: ["sample_qc", "cancelled"],
  sample_qc:          ["buyer_review", "transfer_in_progress", "rejected"],
  buyer_review:       ["approved", "rejected"],
  approved:           ["payout_ready", "clawback"],
  payout_ready:       ["paid", "clawback"],
  paid:               ["clawback"],
  clawback:           [],
  rejected:           [],
  cancelled:          [],
};
/* States that move DATA. Every one of them sits behind the gate. */
const TRANSFER_STATES = ["transfer_ready", "transfer_in_progress", "sample_qc"];
/* How an intake state reads in the folio vocabulary the team
   already works (submissions.status). Display mapping only —
   intake rows keep their own state column. */
const INTAKE_TO_FOLIO_STATUS = {
  draft: "Nuevo", in_review: "Nuevo", terms_sent: "Contactado",
  agreement_pending: "Papel enviado", agreement_signed: "Firmado",
  transfer_ready: "Firmado", transfer_in_progress: "Firmado",
  sample_qc: "Muestra recibida", buyer_review: "Muestra recibida",
  approved: "Verificado", payout_ready: "Verificado", paid: "Pagado",
  clawback: "Verificado", rejected: "Nuevo", cancelled: "Nuevo",
};

const isState = s => INTAKE_STATES.includes(s);
const canTransition = (from, to) => isState(from) && isState(to) && (TRANSITIONS[from] || []).includes(to);

/* THE GATE (blueprint Part 3, step 3→4): a transfer state is
   reachable only when the intake's agreement record is signed.
   The agreement_signed state itself is reachable only through
   a signed agreement record — never by a bare state write. */
function assertTransition(intake, to, agreement) {
  if (!intake || !isState(intake.state)) return { ok: false, error_code: "intake_state_unknown", error: "intake is in an unknown state" };
  if (!isState(to)) return { ok: false, error_code: "unknown_state", error: "unknown intake state: " + String(to) };
  const signed = !!agreement && agreement.status === "signed";
  // The gate is checked BEFORE the step order for gated targets:
  // "the paper is not signed" is the refusal that matters, whether
  // or not the step order would also have refused the move.
  if (to === "agreement_signed" && !signed)
    return { ok: false, error_code: "agreement_not_signed", error: "the purchase agreement is not signed yet — the agreement record must be marked signed first" };
  if (TRANSFER_STATES.includes(to) && !signed)
    return { ok: false, error_code: "agreement_not_signed", error: "no data moves before the purchase agreement is signed" };
  if (!canTransition(intake.state, to))
    return { ok: false, error_code: "bad_transition", error: `cannot move an intake from ${intake.state} to ${to}` };
  return { ok: true };
}

/* ---------- details validation (blueprint Part 3, step 1) ---------- */
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

function checkToolEntry(t) {
  if (!t || typeof t !== "object") return null;
  const cat = TOOL_CATEGORIES[t.category] ? t.category : null;
  if (!cat) return null;
  const known = TOOL_CATEGORIES[cat].tools;
  let tool = opt.str(t.tool, 80);
  if (!known.includes(tool)) tool = "Other";
  const tool_other = tool === "Other" ? opt.str(t.tool_other || t.tool_name, 80) : "";
  if (tool === "Other" && !tool_other) return null;
  const count = t.record_count == null || t.record_count === "" ? null : Number(t.record_count);
  if (count != null && (!Number.isFinite(count) || count < 0 || count > 1e12)) return null;
  const volume_text = opt.str(t.volume_text, 120);
  if (count == null && !volume_text) return null;                    // a count or a volume description — one of the two
  const from = MONTH.test(String(t.coverage_from || "")) ? String(t.coverage_from) : null;
  const still = t.still_in_use === true;
  const to = still ? null : (MONTH.test(String(t.coverage_to || "")) ? String(t.coverage_to) : null);
  if (!from || (!still && !to)) return null;                         // coverage is required: a from, and a to or "still in use"
  if (to && to < from) return null;
  const langs = Array.isArray(t.languages)
    ? [...new Set(t.languages.map(x => String(x || "").toLowerCase()).filter(x => LANGUAGE_CODES.includes(x)))].slice(0, 6)
    : [];
  return {
    category: cat, tool, tool_other: tool_other || null,
    record_count: count, volume_text: volume_text || null,
    count_method: COUNT_METHODS.includes(t.count_method) ? t.count_method : "estimate",
    coverage_from: from, coverage_to: to, still_in_use: still,
    languages: langs,
    exclusions: opt.str(t.exclusions, 300) || null,                  // "anything left out?" (blueprint Part 2)
  };
}

function checkLegal(l) {
  l = l && typeof l === "object" ? l : {};
  const out = {
    legal_name: opt.str(l.legal_name, 200),
    signer_name: opt.str(l.signer_name, 160),
    signer_title: opt.str(l.signer_title, 120),
    ownership_attested: l.ownership_attested === true,               // "this data is ours"
    right_to_sell: l.right_to_sell === true,                         // "we have the right to sell a copy outright"
    sold_before: YES_NO.includes(l.sold_before) ? l.sold_before : null,
    restrictions: YES_NO.includes(l.restrictions) ? l.restrictions : null,
    restrictions_note: opt.str(l.restrictions_note, 400) || null,
    contains_personal: CONTAINS_PERSONAL.includes(l.contains_personal) ? l.contains_personal : null,
    redaction_basis: REDACTION_BASES.includes(l.redaction_basis) ? l.redaction_basis : null,
  };
  const missing = [];
  if (!out.legal_name) missing.push("legal_name");
  if (!out.signer_name) missing.push("signer_name");
  if (!out.ownership_attested) missing.push("ownership_attested");
  if (!out.right_to_sell) missing.push("right_to_sell");
  if (!out.sold_before) missing.push("sold_before");
  if (!out.restrictions) missing.push("restrictions");
  if (!out.contains_personal) missing.push("contains_personal");
  if (!out.redaction_basis) missing.push("redaction_basis");
  return { legal: out, missing };
}

/* The full details payload. Drafts may be partial (save-as-you-go);
   submit requires complete=true. Returns { ok, details } or
   { ok:false, error, missing[] }. */
function checkDetails(d, { complete = false } = {}) {
  d = d && typeof d === "object" ? d : {};
  const toolsIn = Array.isArray(d.tools) ? d.tools.slice(0, 40) : [];
  const tools = toolsIn.map(checkToolEntry).filter(Boolean);
  const { legal, missing: legalMissing } = checkLegal(d.legal);
  const details = {
    tools,
    legal,
    company_size: opt.EMPLOYEE_BANDS.includes(d.company_size) ? d.company_size : null,
    company_description: opt.str(d.company_description, 300) || null,
    based_in: opt.str(d.based_in, 160) || null,
    notes: opt.str(d.notes, 1000) || null,
  };
  if (!complete) return { ok: true, details, complete: false };
  const missing = [];
  if (toolsIn.length && tools.length !== toolsIn.length) missing.push("tools_invalid");
  if (!tools.length) missing.push("tools");
  if (!details.company_size) missing.push("company_size");
  missing.push(...legalMissing.map(x => "legal." + x));
  if (missing.length) return { ok: false, error: "intake details are incomplete: " + missing.join(", "), missing, details };
  return { ok: true, details, complete: true };
}

/* The contact that opens a draft. Email format is checked with
   the funnel's own validator; the verification GATE (Nov 30
   rule) is enforced at submit time in the routes, not here. */
function checkIntakeContact(b) {
  b = b && typeof b === "object" ? b : {};
  const contact = {
    company_name: opt.str(b.company_name || b.company, 200),
    contact_name: opt.str(b.contact_name || b.name, 160),
    email: opt.str(b.email, 200),
    phone: opt.str(b.phone, 40) || null,
    lang: b.lang === "es" ? "es" : "en",
  };
  if (!contact.company_name) return { ok: false, error: "company_name is required" };
  if (!contact.contact_name) return { ok: false, error: "contact_name is required" };
  const err = opt.emailError(contact.email);
  if (err === "tld") return { ok: false, error_code: "email_tld", error: "That email ending is not a real domain — for example, .jet is not valid. Did you mean .com? Check the ending (.com, .net, .org…)" };
  if (err) return { ok: false, error_code: "email_format", error: "That email is not in a valid format. It should look like name@company.com, with no spaces." };
  return { ok: true, contact };
}

/* ---------- Drive folder pair (Dec 3 client-folder regulation) ----------
   Every client gets exactly two folders: ORIGINAL — Locked
   Masters (nobody touches) and SHOW — Watermarked Data Room
   (safe to send and show). The pair paths are derived from the
   folio only — the transfer step creates/uses THIS pair and
   never an open public link. */
const DRIVE_PAIR_ROOT = process.env.DATA_DRIVE_CLIENTS_ROOT || "Data Is Money AI — Clients";
function drivePairPaths(folio) {
  const base = `${DRIVE_PAIR_ROOT}/${folio}`;
  return {
    base,
    original: `${base}/ORIGINAL — Locked Masters`,
    show: `${base}/SHOW — Watermarked Data Room`,
  };
}
const REDACTION_STATES = ["pending", "stripped_by_seller", "redacted_by_data", "verified_clean"];

/* ---------- connector slots (transfer, connect-and-pull) ----------
   The interface a real connector will fill later: a provider
   registers an implementation with capabilities + a pull()
   that streams the seller's selected sources server-to-server
   into staging. Until credentials exist, every slot resolves
   to the not-configured implementation, whose pull() refuses
   honestly instead of pretending to move data. Slots can only
   be OPENED behind the signed gate (assertTransition). */
const connectorRegistry = new Map();
function registerConnector(provider, impl) {
  if (!provider || !impl || typeof impl.pull !== "function") throw new Error("a connector needs a provider name and a pull() function");
  connectorRegistry.set(String(provider), impl);
}
function connectorFor(provider) {
  return connectorRegistry.get(String(provider || "")) || {
    provider: String(provider || "unknown"),
    configured: false,
    capabilities: [],
    async pull() { throw Object.assign(new Error("connector not configured — no credentials wired for this provider yet"), { code: "connector_not_configured" }); },
  };
}
const CONNECTOR_PROVIDERS = ["google_drive", "dropbox", "box", "onedrive", "s3", "sftp", "manual_upload"];
const TRANSFER_METHODS = ["connect_pull", "drive_pair_upload"];
const TRANSFER_STATES_FLOW = ["opened", "in_progress", "received", "failed", "cancelled"];

module.exports = {
  TOOL_CATEGORIES, COUNT_METHODS, CONTAINS_PERSONAL, REDACTION_BASES, LANGUAGE_CODES,
  INTAKE_STATES, TRANSITIONS, TRANSFER_STATES, INTAKE_TO_FOLIO_STATUS,
  isState, canTransition, assertTransition,
  checkToolEntry, checkLegal, checkDetails, checkIntakeContact,
  DRIVE_PAIR_ROOT, drivePairPaths, REDACTION_STATES,
  registerConnector, connectorFor, CONNECTOR_PROVIDERS, TRANSFER_METHODS, TRANSFER_STATES_FLOW,
};
