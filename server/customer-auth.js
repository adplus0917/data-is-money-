// ============================================================
// Customer sign-in (Dec 2 2026, Miguel's order). Customers are
// sellers with their OWN account (customer_accounts) — NOT staff,
// NOT affiliates, NOT workers: their signed HttpOnly cookie
// (dp_customer) carries only their customer identity and satisfies
// no admin, affiliate or worker route. Passwords are the staff
// scrypt hashes (server/staff.js), stored on the account row,
// never in the cookie. Same separation affiliate-auth.js keeps.
// ============================================================
const crypto = require("crypto");

const SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString("hex");
const HOURS = 12;
const PROD = process.env.NODE_ENV === "production";
const COOKIE = "dp_customer";
const sign = v => crypto.createHmac("sha256", SECRET).update(v).digest("hex");

function issue(res, a) {
  const payload = Buffer.from(JSON.stringify({
    cid: a.id, email: a.email, name: a.name,
    exp: Date.now() + HOURS * 3600e3,
  })).toString("base64url");
  res.setHeader("Set-Cookie", `${COOKIE}=${payload}.${sign(payload)}; HttpOnly; Path=/; Max-Age=${HOURS * 3600}; SameSite=Strict${PROD ? "; Secure" : ""}`);
}
function clear(res) {
  res.setHeader("Set-Cookie", `${COOKIE}=; HttpOnly; Path=/; Max-Age=0; SameSite=Strict${PROD ? "; Secure" : ""}`);
}
// Returns {id, email, name, actor} for a valid customer cookie,
// else null. Never throws on a malformed cookie.
function customerOf(req) {
  try {
    const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`).exec(req.headers.cookie || "");
    if (!m) return null;
    const [payload, sig] = m[1].split(".");
    if (!payload || !sig || !/^[0-9a-f]{64}$/.test(sig)) return null;
    const given = Buffer.from(sig, "hex"), expected = Buffer.from(sign(payload), "hex");
    if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!data.cid || !data.email || Number(data.exp) <= Date.now()) return null;
    return { id: data.cid, email: data.email, name: data.name, actor: `customer:${data.email}` };
  } catch { return null; }
}
function guard(req, res, next) {
  const c = customerOf(req);
  if (!c) return res.status(401).json({ error: "customer sign in required" });
  req.customer = c;
  next();
}

module.exports = { issue, clear, customerOf, guard };
