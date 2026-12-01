// ============================================================
// DATA Affiliate Program — pure logic (Idea #16, Nov 30 2026,
// Miguel's spec). No I/O here: code rules, generated codes and
// the money split live in this one file so the routes, the DB
// layer and the tests all use the exact same numbers.
//
// THE SPLIT (Miguel, decided Nov 30 2026 — stated identically in
// every public place, no exceptions): of the full amount DATA
// receives on a closed deal, the SELLER gets 60%, DATA keeps 40%,
// and the AFFILIATE gets 5 points out of DATA's 40 — so DATA
// nets 35%. Commission accrues ONLY when a deal has closed AND
// DATA has been paid. Nothing here moves money: the ledger is
// record-keeping for monthly payouts.
// ============================================================
const crypto = require("crypto");

const SPLIT = { sellerPct: 60, dataPct: 40, affiliatePctOfTotal: 5, dataNetPct: 35 };
// The one public sentence, EN + ES. Any copy about the split uses this.
const SPLIT_COPY = {
  en: "How the money splits on a closed deal: the seller gets 60%, DATA keeps 40%, and the affiliate earns 5 points out of DATA's 40% share — DATA nets 35%. Commission is earned only when a deal closes and DATA has been paid.",
  es: "Cómo se reparte el dinero en un trato cerrado: el vendedor recibe 60%, DATA se queda con 40%, y el afiliado gana 5 puntos de la parte de 40% de DATA — DATA neto 35%. La comisión se gana solo cuando un trato cierra y DATA ha recibido el pago.",
};

/* ---------------- affiliate codes ----------------
   A code is the affiliate's public handle: it rides in their link
   (/screen?ref=CODE), gets stamped on every lead it brings, and
   must be clean enough to print on social posts. Rules: 4–20
   chars, letters/numbers/dash/underscore, starts with a letter or
   number, uppercased. Custom codes are first-come; a taken or
   unclean code is refused, never silently changed. */
const CODE_RE = /^[A-Z0-9][A-Z0-9_-]{3,19}$/;
const RESERVED = new Set([
  "ADMIN", "SUPPORT", "HELP", "STAFF", "TEAM", "OFFICIAL", "DATA", "DATAPATRIMONIO",
  "DATAISMONEY", "MIGUEL", "OWNER", "SYSTEM", "NULL", "NONE", "TEST", "SCREEN", "REF",
]);
// A short blocklist keeps codes clean for public posts (substring match).
const BLOCKED_WORDS = ["FUCK", "SHIT", "BITCH", "PORN", "SEX", "SCAM", "FRAUD"];

function normalizeCode(raw) {
  return String(raw || "").trim().toUpperCase().replace(/\s+/g, "");
}
// Returns { ok:true, code } or { ok:false, error_code, error }.
function checkCustomCode(raw) {
  const code = normalizeCode(raw);
  if (!code) return { ok: false, error_code: "code_required", error: "choose a code" };
  if (!CODE_RE.test(code)) return { ok: false, error_code: "code_format", error: "code must be 4–20 characters: letters, numbers, dash or underscore, starting with a letter or number" };
  if (RESERVED.has(code)) return { ok: false, error_code: "code_reserved", error: "that code is reserved — pick another" };
  if (BLOCKED_WORDS.some(w => code.includes(w))) return { ok: false, error_code: "code_unclean", error: "that code isn't allowed — pick a clean one" };
  return { ok: true, code };
}
// Is this string shaped like a code at all? (Used for incoming ?ref=
// values: a malformed ref is ignored, never stored.)
const codeShaped = raw => CODE_RE.test(normalizeCode(raw));

// Generated code: a slug from the affiliate's name + a random suffix
// from an unambiguous alphabet (no 0/O/1/I), e.g. MARIA-LOPEZ-X7K2.
const SUFFIX_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
function generateCode(name) {
  const slug = String(name || "partner").normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 10).replace(/-+$/g, "") || "PARTNER";
  let suffix = "";
  for (let i = 0; i < 4; i++) suffix += SUFFIX_ALPHABET[crypto.randomInt(SUFFIX_ALPHABET.length)];
  return `${slug}-${suffix}`;
}

/* ---------------- the split ----------------
   All money is integer cents. seller = 60% (rounded), DATA's share
   is the remainder (exactly 40% up to rounding), the affiliate's 5
   points come OUT of DATA's share, DATA nets the rest. The parts
   always sum back to the gross. */
function computeSplit(grossCents) {
  const g = Math.max(0, Math.round(Number(grossCents) || 0));
  const seller = Math.round(g * SPLIT.sellerPct / 100);
  const dataShare = g - seller;
  const affiliate = Math.round(g * SPLIT.affiliatePctOfTotal / 100);
  const dataNet = dataShare - affiliate;
  return { gross_cents: g, seller_cents: seller, data_share_cents: dataShare, affiliate_cents: affiliate, data_net_cents: dataNet };
}

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

module.exports = { SPLIT, SPLIT_COPY, CODE_RE, normalizeCode, checkCustomCode, codeShaped, generateCode, computeSplit, MONTH_RE };
