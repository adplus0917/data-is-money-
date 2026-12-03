// ============================================================
// Seller agreement documents (Dec 2 2026, roadmap build).
//
// *** DRAFTS — NOT FINAL LEGAL PAPER ***
// These texts are ENGINEERING PLACEHOLDERS built by the website
// team so the Agreement stage (container, acceptance records,
// vault copies, gating) can be built and tested end to end.
// They are NOT approved legal documents. Andrew Manie (legal)
// supplies the final Mutual NDA and DATA Purchase Agreement
// text; Miguel approves before any seller is asked to accept a
// final version. The draft banner is rendered on the page, in
// the downloadable copy, and in the acceptance record itself.
// The business-model language mirrors the already-public,
// Miguel-approved homepage FAQ (buy a copy outright, full
// rights, seller keeps their copy, payment after the quality
// gate) — no new legal promises are invented here.
// ============================================================

const VERSION = "draft-2026-12-02";
const BANNER = "DRAFT — PENDING FINAL LEGAL REVIEW BY DATA'S LEGAL COUNSEL (ANDREW MANIE). THIS TEXT IS NOT FINAL AND IS NOT YET IN EFFECT.";

const NDA = {
  key: "nda",
  title: "Mutual Non-Disclosure Agreement",
  optional: true,
  version: VERSION,
  draft: true,
  final: false,
  text: `${BANNER}

MUTUAL NON-DISCLOSURE AGREEMENT (DRAFT)

Between Data Is Money LLC ("DATA") and the company identified in the
signed acceptance record (the "Company"). DATA and the Company are
each a "Party."

1. Purpose. The Parties wish to discuss a possible purchase by DATA
   of a copy of the Company's business data (the "Purpose").
2. Confidential Information. Non-public business, technical,
   financial and personal information disclosed by either Party in
   connection with the Purpose, including the existence and content
   of data inventories, counts, samples and valuations.
3. Obligations. Each Party will use the other's Confidential
   Information only for the Purpose, protect it with reasonable
   care, and disclose it only to representatives with a need to
   know who are bound by confidentiality.
4. Exclusions. Information that is public, independently developed,
   received from another source without restriction, or already
   known is not Confidential Information.
5. Legal compulsion. A Party may disclose Confidential Information
   when legally compelled, giving notice where the law allows.
6. Ownership. No ownership or license in the other Party's
   Confidential Information is transferred by this draft agreement.
7. Term. [TO BE COMPLETED IN THE FINAL VERSION BY LEGAL COUNSEL —
   term and survival periods are counsel's to set.]

${BANNER}`,
};

const PURCHASE = {
  key: "purchase",
  title: "DATA Purchase Agreement",
  optional: false,
  version: VERSION,
  draft: true,
  final: false,
  text: `${BANNER}

DATA PURCHASE AGREEMENT (DRAFT)

Between Data Is Money LLC ("DATA") and the company identified in
the signed acceptance record (the "Seller").

1. What DATA buys. DATA purchases a COPY of the Seller's business
   data outright, with full rights to copy it, use it for AI,
   technology and robotics training, and license or resell it.
   The Seller keeps its own copy and may keep using it in its
   business. There is no license track and no revenue share.
2. What the Seller declares. The Seller represents that it owns or
   controls the data, that it has the right to sell a copy on these
   terms, and that the data matches the inventory declared in the
   Seller's Data Details (the signed data manifest).
3. The quality gate. Payment is made only after the Seller's
   delivery is verified against what was declared and approved.
   There is no upfront payment. If a delivered corpus proves
   materially false, DATA may claw back amounts paid for it.
4. Personal and sensitive data. The Parties will handle personal
   or sensitive information as declared in the Data Details and as
   the final version of this agreement provides.
5. Remaining terms. [TO BE COMPLETED IN THE FINAL VERSION BY LEGAL
   COUNSEL — including exclusivity position, payment timing and
   rails, governing law, and remedies. The website team does not
   fill these in.]

${BANNER}`,
};

const DOCUMENTS = [NDA, PURCHASE];

// D1 (Miguel, Dec 3 2026): a document can be ACCEPTED only when its
// registered record is explicitly marked final by an admin action
// (POST /api/admin/agreement-documents). Built-in texts are drafts
// and are never final. Until a final text is registered, the seller
// Agreement step shows PENDING_MESSAGE and the accept endpoint
// refuses — the draft paper is not put in front of sellers.
const PENDING_MESSAGE = "Your agreement will appear here once it is issued.";
const isFinal = d => !!(d && d.final === true && d.draft !== true);

module.exports = { VERSION, BANNER, DOCUMENTS, PENDING_MESSAGE, isFinal, byKey: k => DOCUMENTS.find(d => d.key === k) || null };
