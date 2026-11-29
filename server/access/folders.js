// ============================================================
// Folder rules: which S3 prefixes a person may see, and how.
// Levels:  none < browse < view < edit
//   browse = may open this folder only to walk down toward a folder they own
//            (they see only the subfolders on that path, never the files here)
//   view   = may list and open files
//   edit   = view + upload / create folders
// A pattern covers a prefix when every pattern segment equals the prefix
// segment at that depth ("*" = any one segment). Segments are compared whole,
// so 'clients/acme/' never matches 'clients/acme-two/'.
// ============================================================
const RANK = { none: 0, browse: 1, view: 2, edit: 3 };

// '' (bucket root) or 'a/b/' — no '..', no '.', no empty segments, no backslash, no control characters
const SEG = /^(?!\.\.?$)[^/\\\x00-\x1f\x7f]{1,200}$/;
function normPrefix(p) {
  p = String(p ?? "");
  if (p === "") return "";
  if (p.length > 900 || !p.endsWith("/")) return null;
  const segs = p.slice(0, -1).split("/");
  return segs.every(s => SEG.test(s) && s !== "*") ? p : null;
}
function normKey(k) {
  k = String(k ?? "");
  if (!k || k.endsWith("/") || k.length > 1000) return null;
  const segs = k.split("/");
  return segs.every(s => SEG.test(s)) ? k : null;
}
function normPattern(p) {
  p = String(p ?? "").trim();
  if (p === "") return "";
  if (!p.endsWith("/")) p += "/";
  const segs = p.slice(0, -1).split("/");
  return segs.every(s => s === "*" || (SEG.test(s) && !s.includes("*"))) ? p : null;
}
const segs = p => p === "" ? [] : p.slice(0, -1).split("/");
const parentOf = key => key.includes("/") ? key.slice(0, key.lastIndexOf("/") + 1) : "";
const segOk = (pat, s) => pat === "*" || pat === s;

// does the rule pattern cover this prefix (prefix is the pattern's folder or below it)?
function covers(pattern, prefix) {
  const p = segs(pattern), q = segs(prefix);
  return q.length >= p.length && p.every((s, i) => segOk(s, q[i]));
}
// is this prefix on the path down to the pattern (an ancestor of it)?
function leadsTo(prefix, pattern) {
  const p = segs(pattern), q = segs(prefix);
  return q.length < p.length && q.every((s, i) => segOk(p[i], s));
}

// rules: [{pattern, access}] → level for a prefix
function levelFor(rules, prefix) {
  let lvl = "none";
  for (const r of rules) {
    if (covers(r.pattern, prefix)) { if (RANK[r.access] > RANK[lvl]) lvl = r.access; }
    else if (lvl === "none" && leadsTo(prefix, r.pattern)) lvl = "browse";
  }
  return lvl;
}
const atLeast = (lvl, need) => RANK[lvl] >= RANK[need];

module.exports = { RANK, normPrefix, normKey, normPattern, parentOf, covers, leadsTo, levelFor, atLeast };
