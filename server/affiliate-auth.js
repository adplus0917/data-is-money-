// ============================================================
// Affiliate sign-in (Idea #16, Nov 30 2026). Affiliates are NOT
// staff and NOT workers: their signed HttpOnly cookie (dp_affiliate)
// carries only their affiliate identity and satisfies no admin or
// worker route — the same separation worker-routes keeps. Passwords
// are the staff scrypt hashes (server/staff.js), stored on the
// affiliates table, never in the cookie.
// ============================================================
const crypto = require("crypto");

const SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString("hex");
const HOURS = 12;
const PROD = process.env.NODE_ENV === "production";
const COOKIE = "dp_affiliate";
const sign = v => crypto.createHmac("sha256", SECRET).update(v).digest("hex");

function issue(res, a) {
  const payload = Buffer.from(JSON.stringify({
    aid: a.id, email: a.email, name: a.name, code: a.code,
    exp: Date.now() + HOURS * 3600e3,
  })).toString("base64url");
  res.setHeader("Set-Cookie", `${COOKIE}=${payload}.${sign(payload)}; HttpOnly; Path=/; Max-Age=${HOURS * 3600}; SameSite=Strict${PROD ? "; Secure" : ""}`);
}
function clear(res) {
  res.setHeader("Set-Cookie", `${COOKIE}=; HttpOnly; Path=/; Max-Age=0; SameSite=Strict${PROD ? "; Secure" : ""}`);
}
// Returns {id, email, name, code, actor} for a valid affiliate cookie,
// else null. Never throws on a malformed cookie.
function affiliateOf(req) {
  try {
    const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`).exec(req.headers.cookie || "");
    if (!m) return null;
    const [payload, sig] = m[1].split(".");
    if (!payload || !sig || !/^[0-9a-f]{64}$/.test(sig)) return null;
    const given = Buffer.from(sig, "hex"), expected = Buffer.from(sign(payload), "hex");
    if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!data.aid || !data.email || !data.code || Number(data.exp) <= Date.now()) return null;
    return { id: data.aid, email: data.email, name: data.name, code: data.code, actor: `affiliate:${data.code}` };
  } catch { return null; }
}
function guard(req, res, next) {
  const a = affiliateOf(req);
  if (!a) return res.status(401).json({ error: "affiliate sign in required" });
  req.affiliate = a;
  next();
}

module.exports = { issue, clear, affiliateOf, guard };
