// ============================================================
// DATA IS MONEY — panel access module (drop-in for the existing Express panel)
//
//   const { createAccess } = require("./access/server/access");
//   const access = await createAccess({ pool, s3, bucket: process.env.S3_BUCKET, secret: process.env.SESSION_SECRET });
//   app.use("/admin", access.router);                                      // login, me, folders, activity, team, work
//   app.get("/admin/api/leads", access.requireTab("leads"), access.stamp("leads_view"), existingHandler);   // wrap every existing route
//
// Principle: the server holds the only AWS keys. People log into the panel, never into AWS.
// Every request re-reads the person from the database, so a deactivated person
// or a changed role takes effect on their very next click.
// ============================================================
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const express = require("express");
const { ListObjectsV2Command, GetObjectCommand, PutObjectCommand, HeadObjectCommand } = require("@aws-sdk/client-s3");
const { getSignedUrl } = require("@aws-sdk/s3-request-presigner");
const F = require("./folders");
const { ROLES, ALL_TABS, ACCESS_TABS } = require("./lanes");

const MAX_UPLOAD = 5 * 1024 ** 3;          // single presigned PUT; bigger files use the panel's existing multipart flow
const LINK_SECONDS = 120;                   // presigned view/download links live 2 minutes (roadmap said 15; shorter = a copied link dies fast)

/* ---------------- passwords ---------------- */
const hashPw = pw => new Promise((ok, no) => { const salt = crypto.randomBytes(16); crypto.scrypt(pw, salt, 64, { N: 16384 }, (e, k) => e ? no(e) : ok(`scrypt$${salt.toString("hex")}$${k.toString("hex")}`)); });
const checkPw = (pw, stored) => new Promise(ok => {
  const [alg, s, h] = String(stored || "").split("$");
  if (alg !== "scrypt" || !s || !h) return ok(false);
  crypto.scrypt(String(pw), Buffer.from(s, "hex"), 64, { N: 16384 }, (e, k) => ok(!e && crypto.timingSafeEqual(k, Buffer.from(h, "hex"))));
});
const DUMMY_HASH = "scrypt$" + "00".repeat(16) + "$" + "00".repeat(64);
const tempPassword = () => crypto.randomBytes(9).toString("base64url");          // 12 characters, shown once to the CEO
const pwRule = pw => typeof pw === "string" && pw.length >= 12 && pw.length <= 200;

async function createAccess({ pool, s3, bucket, secret, cookieName = "dim_panel", secure = process.env.NODE_ENV === "production", hours = 12 }) {
  if (!pool || !s3 || !bucket) throw new Error("createAccess needs pool, s3 and bucket");
  if (!secret || secret.length < 32) throw new Error("createAccess needs a SESSION_SECRET of 32+ characters");

  /* ---------------- schema + seed lanes ---------------- */
  await pool.query(fs.readFileSync(path.join(__dirname, "schema.sql"), "utf8"));
  for (const r of ROLES) {
    const { rowCount } = await pool.query(`INSERT INTO access.roles (key, label, tabs, is_ceo) VALUES ($1,$2,$3,$4) ON CONFLICT (key) DO NOTHING`, [r.key, r.label, r.tabs, !!r.is_ceo]);
    if (rowCount) for (const [p, a] of r.folders) await pool.query(`INSERT INTO access.role_folders VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [r.key, p, a]);
  }

  /* ---------------- cookies ---------------- */
  const sign = payload => crypto.createHmac("sha256", secret).update("panel:" + payload).digest("hex");
  function issue(res, user) {
    const payload = Buffer.from(JSON.stringify({ uid: user.id, v: user.session_version, exp: Date.now() + hours * 3600e3 })).toString("base64url");
    res.cookie(cookieName, `${payload}.${sign(payload)}`, { httpOnly: true, sameSite: "strict", secure, path: "/", maxAge: hours * 3600e3 });
  }
  function readCookie(req) {
    try {
      const m = new RegExp(`(?:^|;\\s*)${cookieName}=([^;]*)`).exec(req.headers.cookie || "");
      if (!m) return null;
      const [payload, sig] = m[1].split(".");
      if (!payload || !/^[0-9a-f]{64}$/.test(sig || "")) return null;
      if (!crypto.timingSafeEqual(Buffer.from(sig, "hex"), Buffer.from(sign(payload), "hex"))) return null;
      const d = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
      return d && Number.isInteger(d.uid) && Number.isInteger(d.v) && typeof d.exp === "number" && d.exp > Date.now() ? d : null;
    } catch { return null; }
  }

  /* ---------------- who is this ---------------- */
  async function loadUser(req) {
    if (req.user !== undefined) return req.user;
    req.user = null;
    const c = readCookie(req);
    if (!c) return null;
    const { rows: [u] } = await pool.query(
      `SELECT u.id, u.email, u.name, u.role, u.team_id, u.manager_id, u.active, u.session_version, u.must_change_pw,
              r.label AS role_label, r.tabs, r.is_ceo, t.name AS team_name
         FROM access.users u JOIN access.roles r ON r.key = u.role LEFT JOIN access.teams t ON t.id = u.team_id
        WHERE u.id = $1`, [c.uid]);
    if (!u || !u.active || u.session_version !== c.v) return null;
    u.manages = (await pool.query(`SELECT id, name FROM access.teams WHERE manager_id = $1 ORDER BY name`, [u.id])).rows;
    u.isManager = u.is_ceo || u.manages.length > 0;
    req.user = u;
    return u;
  }
  // tabs this person sees. Board and Activity also appear for anyone who manages a team.
  function tabsFor(u) {
    if (u.is_ceo) return ALL_TABS.slice();
    const t = new Set(u.tabs);
    t.delete("team");                                   // user management is CEO-only, whatever a role row says
    if (u.manages.length) { t.add("board"); t.add("activity"); t.add("mywork"); }
    else { t.delete("board"); t.delete("activity"); }
    return ALL_TABS.filter(x => t.has(x));
  }
  // people whose work and activity this person may see
  async function visibleUserIds(u) {
    if (u.is_ceo) return null;                          // null = everyone
    if (!u.manages.length) return [u.id];
    const { rows } = await pool.query(
      `SELECT id FROM access.users WHERE id = $1 OR team_id = ANY($2::int[]) OR manager_id = $1`, [u.id, u.manages.map(t => t.id)]);
    return rows.map(r => r.id);
  }
  async function folderRules(u) {
    if (u.is_ceo) return [{ pattern: "", access: "edit" }];
    if (u._rules) return u._rules;
    const teamIds = [u.team_id, ...u.manages.map(t => t.id)].filter(Boolean);
    const { rows } = await pool.query(
      `SELECT pattern, access FROM access.role_folders WHERE role = $1
       UNION ALL SELECT pattern, access FROM access.team_folders WHERE team_id = ANY($2::int[])
       UNION ALL SELECT pattern, access FROM access.folder_grants WHERE user_id = $3 AND (expires_at IS NULL OR expires_at > now())
       UNION ALL SELECT target_id, 'edit' FROM access.assignments WHERE target_type = 'folder' AND assigned_to = $3 AND status <> 'done'
       UNION ALL SELECT a.target_id, 'view' FROM access.assignments a JOIN access.users p ON p.id = a.assigned_to
                  WHERE a.target_type = 'folder' AND a.status <> 'done' AND p.team_id = ANY($4::int[])`,
      [u.role, teamIds, u.id, u.manages.map(t => t.id)]);
    return (u._rules = rows);
  }

  /* ---------------- activity ---------------- */
  async function logActivity(req, action, target = null, detail = {}) {
    const u = req.user || null;
    await pool.query(`INSERT INTO access.activity_log (user_id, user_name, action, target, detail, ip) VALUES ($1,$2,$3,$4,$5,$6)`,
      [u ? u.id : null, u ? u.name : (detail.email || null), action, target, detail, req.ip || null]);
  }

  /* ---------------- guards ---------------- */
  const deny = (res, code, error, extra = {}) => res.status(code).json({ error, ...extra });
  const requireLogin = async (req, res, next) => {
    try {
      const u = await loadUser(req);
      if (!u) return deny(res, 401, "login required");
      if (u.must_change_pw && !req.allowMustChange) return deny(res, 403, "set your own password first", { must_change: true });
      next();
    } catch (e) { next(e); }
  };
  // a tab the role does not have answers 403 — the server enforces it, hiding it in the panel is only cosmetic
  const requireTab = tab => [requireLogin, (req, res, next) => tabsFor(req.user).includes(tab) ? next() : deny(res, 403, "not your lane")];
  const requireCeo = [requireLogin, (req, res, next) => req.user.is_ceo ? next() : deny(res, 403, "CEO only")];
  // stamp a route in the activity feed: app.post("/admin/api/status", ...requireTab("submissions"), stamp("status_change", req => req.body.folio), handler)
  const stamp = (action, targetOf) => (req, res, next) => {
    res.on("finish", () => {
      if (res.statusCode < 400) logActivity(req, action, targetOf ? safe(() => targetOf(req)) : req.originalUrl.split("?")[0],
        { method: req.method }).catch(e => console.error("activity log failed:", e.message));
    });
    next();
  };
  const safe = f => { try { return String(f() ?? "") || null; } catch { return null; } };
  const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
  // POST/PUT/PATCH must be JSON: a plain HTML form on another site cannot send that, so it can't act as a logged-in person
  const jsonOnly = (req, res, next) => !["POST", "PUT", "PATCH"].includes(req.method) || req.is("application/json") ? next() : deny(res, 415, "send JSON");

  /* ---------------- login throttle ----------------
     Only FAILED attempts count (a whole office shares one internet address, so
     successful logins must never lock it out): 20 failures a minute per address.
     Each account also locks for 15 minutes after 8 wrong passwords in a row. */
  const fails = new Map();
  const recent = key => (fails.get(key) || []).filter(t => Date.now() - t < 60e3);
  const tooMany = key => recent(key).length >= 20;
  const failed = key => { const h = recent(key); h.push(Date.now()); fails.set(key, h); if (fails.size > 5000) for (const [k] of fails) if (!recent(k).length) fails.delete(k); };

  const r = express.Router();
  r.use(express.json({ limit: "100kb" }), jsonOnly);

  /* ================= login / me / password ================= */
  r.post("/login", wrap(async (req, res) => {
    if (tooMany(req.ip)) return deny(res, 429, "too many wrong attempts from this connection, wait a minute");
    const email = String(req.body.email || "").trim().toLowerCase(), pw = String(req.body.password || "");
    const { rows: [u] } = await pool.query(`SELECT * FROM access.users WHERE email = $1`, [email]);
    const good = await checkPw(pw, u ? u.password_hash : DUMMY_HASH);      // same work whether or not the email exists
    if (u && u.locked_until && u.locked_until > new Date()) { failed(req.ip); return deny(res, 423, "too many wrong passwords — try again in 15 minutes or ask Miguel to reset it"); }
    if (!u || !good || !u.active) {
      if (u) await pool.query(`UPDATE access.users SET failed_logins = failed_logins + 1,
            locked_until = CASE WHEN failed_logins + 1 >= 8 THEN now() + interval '15 minutes' END WHERE id = $1`, [u.id]);
      failed(req.ip);
      await logActivity(req, "login_failed", u ? String(u.id) : null, { email });
      return deny(res, 401, "wrong email or password");
    }
    await pool.query(`UPDATE access.users SET failed_logins = 0, locked_until = NULL, last_login_at = now() WHERE id = $1`, [u.id]);
    issue(res, u); req.user = { id: u.id, name: u.name };
    await logActivity(req, "login", String(u.id));
    res.json({ ok: true, must_change: u.must_change_pw });
  }));
  r.post("/logout", wrap(async (req, res) => {
    const u = await loadUser(req);
    if (u) await logActivity(req, "logout", String(u.id));
    res.clearCookie(cookieName, { path: "/" }); res.json({ ok: true });
  }));
  r.post("/password", (req, res, next) => { req.allowMustChange = true; next(); }, requireLogin, wrap(async (req, res) => {
    const { current, next: pw } = req.body;
    const { rows: [row] } = await pool.query(`SELECT password_hash FROM access.users WHERE id = $1`, [req.user.id]);
    if (!await checkPw(current, row.password_hash)) return deny(res, 401, "current password is wrong");
    if (!pwRule(pw)) return deny(res, 400, "use at least 12 characters");
    if (pw === current) return deny(res, 400, "choose a new password");
    const { rows: [u] } = await pool.query(`UPDATE access.users SET password_hash = $2, must_change_pw = false, session_version = session_version + 1 WHERE id = $1 RETURNING *`, [req.user.id, await hashPw(pw)]);
    issue(res, u);                                                         // other open sessions of this person end
    await logActivity(req, "password_changed", String(u.id));
    res.json({ ok: true });
  }));
  r.get("/me", (req, res, next) => { req.allowMustChange = true; next(); }, requireLogin, (req, res) => {
    const u = req.user;
    res.json({ id: u.id, name: u.name, email: u.email, role: u.role, role_label: u.role_label, is_ceo: u.is_ceo,
      team: u.team_id ? { id: u.team_id, name: u.team_name } : null, manages: u.manages, must_change: u.must_change_pw, tabs: tabsFor(u) });
  });

  /* ================= Folders: the bucket, through the panel ================= */
  const FOLDERS = requireTab("folders");
  r.get("/folders", FOLDERS, wrap(async (req, res) => {
    const prefix = F.normPrefix(req.query.prefix);
    if (prefix === null) return deny(res, 400, "bad folder name");
    const rules = await folderRules(req.user), level = F.levelFor(rules, prefix);
    if (level === "none") { await logActivity(req, "folder_denied", prefix); return deny(res, 403, "not your folder"); }
    const out = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, Delimiter: "/", MaxKeys: 1000,
      ContinuationToken: req.query.token ? String(req.query.token) : undefined }));
    const folders = (out.CommonPrefixes || []).map(p => p.Prefix).filter(p => F.levelFor(rules, p) !== "none")
      .map(p => ({ prefix: p, name: p.slice(prefix.length, -1), access: F.levelFor(rules, p) }));
    const files = level === "browse" ? [] : (out.Contents || []).filter(o => o.Key !== prefix)
      .map(o => ({ key: o.Key, name: o.Key.slice(prefix.length), size: o.Size, modified: o.LastModified }));
    await logActivity(req, "folder_view", prefix || "/");
    res.json({ prefix, access: level, folders, files, next: out.IsTruncated ? out.NextContinuationToken : null });
  }));
  r.get("/file", FOLDERS, wrap(async (req, res) => {
    const key = F.normKey(req.query.key), mode = req.query.mode === "download" ? "download" : "view";
    if (!key) return deny(res, 400, "bad file name");
    if (!F.atLeast(F.levelFor(await folderRules(req.user), F.parentOf(key)), "view")) { await logActivity(req, "file_denied", key); return deny(res, 403, "not your folder"); }
    const name = key.slice(key.lastIndexOf("/") + 1).replace(/["\\\r\n]/g, "_");
    const url = await getSignedUrl(s3, new GetObjectCommand({ Bucket: bucket, Key: key,
      ResponseContentDisposition: `${mode === "download" ? "attachment" : "inline"}; filename="${name}"` }), { expiresIn: LINK_SECONDS });
    await logActivity(req, mode === "download" ? "file_download" : "file_open", key);
    res.json({ url, expires_in: LINK_SECONDS });
  }));
  r.post("/upload", FOLDERS, wrap(async (req, res) => {
    const prefix = F.normPrefix(req.body.prefix), name = String(req.body.name || "").trim(), size = Number(req.body.size);
    if (prefix === null || !F.normKey(prefix + name) || name.includes("/")) return deny(res, 400, "bad folder or file name");
    if (!(size > 0 && size <= MAX_UPLOAD)) return deny(res, 400, "file must be 1 byte to 5 GB (use the big-file uploader above that)");
    if (!F.atLeast(F.levelFor(await folderRules(req.user), prefix), "edit")) return deny(res, 403, "you can view this folder but not add to it");
    const key = prefix + name;
    const exists = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key })).then(() => true, e => (e.$metadata && e.$metadata.httpStatusCode === 404) || e.name === "NotFound" ? false : Promise.reject(e));
    if (exists) return deny(res, 409, "a file with that name is already there — rename it; the panel never overwrites");
    const contentType = String(req.body.contentType || "application/octet-stream").slice(0, 120);
    // unhoistableHeaders (shake-out fix, Nov 29): without it the presigner
    // hoists x-amz-meta-uploaded-by into the query string, and S3 then
    // rejects the browser's PUT ("headers present which were not signed").
    const url = await getSignedUrl(s3, new PutObjectCommand({ Bucket: bucket, Key: key, ContentType: contentType,
      Metadata: { "uploaded-by": String(req.user.id) } }), { expiresIn: 900, unhoistableHeaders: new Set(["x-amz-meta-uploaded-by"]) });
    await logActivity(req, "upload_started", key, { size });
    res.json({ url, key, headers: { "Content-Type": contentType, "x-amz-meta-uploaded-by": String(req.user.id) } });
  }));
  r.post("/upload/complete", FOLDERS, wrap(async (req, res) => {
    const key = F.normKey(req.body.key);
    if (!key || !F.atLeast(F.levelFor(await folderRules(req.user), F.parentOf(key)), "edit")) return deny(res, 403, "not your folder");
    const h = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key })).catch(() => null);
    if (!h) return deny(res, 404, "the file did not arrive");
    await logActivity(req, "upload", key, { size: h.ContentLength });
    res.json({ ok: true, size: h.ContentLength });
  }));
  r.post("/folder", FOLDERS, wrap(async (req, res) => {
    const prefix = F.normPrefix(req.body.prefix), name = String(req.body.name || "").trim();
    const full = prefix === null ? null : F.normPrefix(prefix + name + "/");
    if (!full || name.includes("/")) return deny(res, 400, "bad folder name");
    if (!F.atLeast(F.levelFor(await folderRules(req.user), prefix), "edit")) return deny(res, 403, "you can view this folder but not add to it");
    await s3.send(new PutObjectCommand({ Bucket: bucket, Key: full, Body: "" }));
    await logActivity(req, "folder_created", full);
    res.json({ ok: true, prefix: full });
  }));

  /* ================= My work · Board · Assignments ================= */
  const ASSIGN_COLS = `a.*, t.name AS assigned_to_name, b.name AS assigned_by_name, (a.due_at < now() AND a.status <> 'done') AS overdue`;
  r.get("/work", requireTab("mywork"), wrap(async (req, res) => {
    const { rows } = await pool.query(`SELECT ${ASSIGN_COLS} FROM access.assignments a JOIN access.users t ON t.id = a.assigned_to JOIN access.users b ON b.id = a.assigned_by
      WHERE a.assigned_to = $1 ORDER BY (a.status = 'done'), a.due_at NULLS LAST, a.created_at DESC LIMIT 500`, [req.user.id]);
    res.json(rows);
  }));
  r.get("/board", requireTab("board"), wrap(async (req, res) => {
    const ids = await visibleUserIds(req.user);
    const { rows: people } = await pool.query(`
      SELECT u.id, u.name, u.role, u.team_id, tm.name AS team_name, u.active,
        count(a.*) FILTER (WHERE a.status = 'open') AS open, count(a.*) FILTER (WHERE a.status = 'working') AS working,
        count(a.*) FILTER (WHERE a.status = 'stuck') AS stuck, count(a.*) FILTER (WHERE a.status <> 'done' AND a.due_at < now()) AS overdue,
        (SELECT max(created_at) FROM access.activity_log l WHERE l.user_id = u.id AND l.action NOT IN ('login_failed')) AS last_active
      FROM access.users u LEFT JOIN access.teams tm ON tm.id = u.team_id LEFT JOIN access.assignments a ON a.assigned_to = u.id
      WHERE ($1::int[] IS NULL OR u.id = ANY($1)) AND u.active GROUP BY u.id, tm.name ORDER BY tm.name NULLS LAST, u.name`, [ids]);
    const { rows: items } = await pool.query(`SELECT ${ASSIGN_COLS} FROM access.assignments a JOIN access.users t ON t.id = a.assigned_to JOIN access.users b ON b.id = a.assigned_by
      WHERE a.status <> 'done' AND ($1::int[] IS NULL OR a.assigned_to = ANY($1)) ORDER BY a.due_at NULLS LAST LIMIT 2000`, [ids]);
    res.json({ people, items });
  }));
  async function canDirect(u, userId) {                  // may u hand work to / change work of this person?
    if (u.is_ceo) return true;
    if (!u.manages.length) return false;
    const ids = await visibleUserIds(u);
    return ids.includes(Number(userId));
  }
  r.post("/assignments", requireLogin, wrap(async (req, res) => {
    const b = req.body, type = String(b.target_type || "task");
    let target = String(b.target_id || "").trim();
    if (!await canDirect(req.user, b.assigned_to)) return deny(res, 403, "you can only hand work to people on your team");
    if (type === "folder") {
      target = F.normPrefix(target.endsWith("/") ? target : target + "/");
      if (!target) return deny(res, 400, "bad folder");
      if (!req.user.is_ceo && !F.atLeast(F.levelFor(await folderRules(req.user), target), "edit")) return deny(res, 403, "you can only hand out folders you can edit");
    }
    if (!target && type !== "task") return deny(res, 400, "what is the work? (folio, lead, folder…)");
    const { rows: [a] } = await pool.query(`INSERT INTO access.assignments (target_type, target_id, title, note, assigned_to, assigned_by, due_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`, [type, target || "-", b.title || null, b.note || null, Number(b.assigned_to), req.user.id, b.due_at || null])
      .catch(e => { if (/check constraint|foreign key|invalid input/.test(e.message)) return { rows: [null] }; throw e; });
    if (!a) return deny(res, 400, "check the work type, person and due date");
    await logActivity(req, "assigned", `${type}:${a.target_id}`, { assignment: a.id, to: a.assigned_to, due: a.due_at });
    res.json(a);
  }));
  r.patch("/assignments/:id", requireLogin, wrap(async (req, res) => {
    const { rows: [a] } = await pool.query(`SELECT * FROM access.assignments WHERE id = $1`, [Number(req.params.id) || 0]);
    if (!a) return deny(res, 404, "not found");
    const mine = a.assigned_to === req.user.id, boss = await canDirect(req.user, a.assigned_to);
    if (!mine && !boss) return deny(res, 404, "not found");
    const b = req.body, sets = [], vals = [a.id];
    if (b.status !== undefined) { if (!["open", "working", "done", "stuck"].includes(b.status)) return deny(res, 400, "bad status"); vals.push(b.status); sets.push(`status = $${vals.length}`); }
    if (boss) for (const k of ["title", "note", "due_at"]) if (b[k] !== undefined) { vals.push(b[k] || null); sets.push(`${k} = $${vals.length}`); }
    if (boss && b.assigned_to !== undefined) { if (!await canDirect(req.user, b.assigned_to)) return deny(res, 403, "you can only hand work to people on your team"); vals.push(Number(b.assigned_to)); sets.push(`assigned_to = $${vals.length}`); }
    if (!sets.length) return deny(res, 400, "nothing to change");
    const { rows: [n] } = await pool.query(`UPDATE access.assignments SET ${sets.join(", ")}, updated_at = now() WHERE id = $1 RETURNING *`, vals);
    await logActivity(req, b.status && b.status !== a.status ? "work_" + b.status : "work_updated", `${n.target_type}:${n.target_id}`, { assignment: n.id, from: a.status, to: n.status });
    res.json(n);
  }));

  /* ================= Activity feed ================= */
  r.get("/activity", requireTab("activity"), wrap(async (req, res) => {
    const ids = await visibleUserIds(req.user), q = req.query, vals = [ids];
    let where = `($1::int[] IS NULL OR l.user_id = ANY($1))`;
    if (q.user) { vals.push(Number(q.user)); where += ` AND l.user_id = $${vals.length}`; }
    if (q.action) { vals.push(String(q.action)); where += ` AND l.action = $${vals.length}`; }
    if (q.target) { vals.push(String(q.target) + "%"); where += ` AND l.target LIKE $${vals.length}`; }
    if (q.before) { vals.push(Number(q.before)); where += ` AND l.id < $${vals.length}`; }
    if (!ids) { /* CEO also sees failed logins of unknown emails (user_id NULL) */ } else where += ` AND l.user_id IS NOT NULL`;
    const { rows } = await pool.query(`SELECT l.id, l.user_id, l.user_name, l.action, l.target, l.detail, l.ip, l.created_at FROM access.activity_log l
      WHERE ${where} ORDER BY l.id DESC LIMIT 200`, vals);
    res.json(rows);
  }));

  /* ================= Team (CEO only): people, lanes, teams, grants ================= */
  const userCols = `u.id, u.email, u.name, u.role, u.team_id, u.manager_id, u.active, u.must_change_pw, u.last_login_at, u.created_at, t.name AS team_name, m.name AS manager_name`;
  r.get("/team/users", requireCeo, wrap(async (req, res) => res.json((await pool.query(
    `SELECT ${userCols} FROM access.users u LEFT JOIN access.teams t ON t.id = u.team_id LEFT JOIN access.users m ON m.id = u.manager_id ORDER BY u.active DESC, u.name`)).rows)));
  r.post("/team/users", requireCeo, wrap(async (req, res) => {
    const b = req.body, email = String(b.email || "").trim().toLowerCase(), name = String(b.name || "").trim();
    if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(email) || !name) return deny(res, 400, "name and a valid email are needed");
    const temp = tempPassword();
    const { rows: [u] } = await pool.query(`INSERT INTO access.users (email, name, role, team_id, manager_id, password_hash, created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, email, name, role`, [email, name, b.role, b.team_id || null, b.manager_id || null, await hashPw(temp), req.user.id])
      .catch(e => { if (e.code === "23505") return { rows: [{ dup: true }] }; if (e.code === "23503") return { rows: [{ badref: true }] }; throw e; });
    if (u.dup) return deny(res, 409, "that email already has a login");
    if (u.badref) return deny(res, 400, "unknown role, team or manager");
    await logActivity(req, "user_created", String(u.id), { email, role: u.role });
    res.json({ ...u, temporary_password: temp, note: "Shown once. Give it to the person directly; they must set their own at first login." });
  }));
  r.patch("/team/users/:id", requireCeo, wrap(async (req, res) => {
    const id = Number(req.params.id), b = req.body, sets = [], vals = [id];
    for (const k of ["name", "role", "team_id", "manager_id"]) if (b[k] !== undefined) { vals.push(b[k] === "" ? null : b[k]); sets.push(`${k} = $${vals.length}`); }
    if (b.active !== undefined) { vals.push(!!b.active); sets.push(`active = $${vals.length}`); }
    if (!sets.length) return deny(res, 400, "nothing to change");
    if (b.manager_id !== undefined && Number(b.manager_id) === id) return deny(res, 400, "a person cannot manage themselves");
    if ((b.role !== undefined || b.active === false) && await wouldRemoveLastCeo(id, b)) return deny(res, 400, "there must always be one active CEO login");
    const { rows: [u] } = await pool.query(`UPDATE access.users SET ${sets.join(", ")}, session_version = session_version + ${b.active === false || b.role !== undefined ? 1 : 0}
      WHERE id = $1 RETURNING id, email, name, role, team_id, manager_id, active`, vals)
      .catch(e => { if (e.code === "23503" || e.code === "22P02") return { rows: [{ badref: true }] }; throw e; });
    if (!u) return deny(res, 404, "not found");
    if (u.badref) return deny(res, 400, "unknown role, team or manager");
    await logActivity(req, b.active === false ? "user_deactivated" : "user_changed", String(id), { changes: b });
    res.json(u);
  }));
  async function wouldRemoveLastCeo(id, b) {
    const { rows } = await pool.query(`SELECT u.id FROM access.users u JOIN access.roles r ON r.key = u.role WHERE r.is_ceo AND u.active`);
    const ceos = rows.map(r => r.id);
    if (!ceos.includes(id)) return false;
    let staysCeo = b.active !== false;
    if (staysCeo && b.role !== undefined) staysCeo = !!(await pool.query(`SELECT 1 FROM access.roles WHERE key = $1 AND is_ceo`, [b.role])).rowCount;
    return !staysCeo && ceos.length === 1;
  }
  r.post("/team/users/:id/reset-password", requireCeo, wrap(async (req, res) => {
    const temp = tempPassword();
    const { rowCount } = await pool.query(`UPDATE access.users SET password_hash = $2, must_change_pw = true, failed_logins = 0, locked_until = NULL,
      session_version = session_version + 1 WHERE id = $1`, [Number(req.params.id), await hashPw(temp)]);
    if (!rowCount) return deny(res, 404, "not found");
    await logActivity(req, "password_reset", String(req.params.id));
    res.json({ temporary_password: temp, note: "Shown once. Every open session of this person has ended." });
  }));

  r.get("/team/roles", requireCeo, wrap(async (req, res) => {
    const { rows } = await pool.query(`SELECT r.*, coalesce(json_agg(json_build_object('pattern', f.pattern, 'access', f.access) ORDER BY f.pattern)
      FILTER (WHERE f.pattern IS NOT NULL), '[]') AS folders, (SELECT count(*) FROM access.users u WHERE u.role = r.key AND u.active) AS people
      FROM access.roles r LEFT JOIN access.role_folders f ON f.role = r.key GROUP BY r.key ORDER BY r.is_ceo DESC, r.key`);
    res.json({ roles: rows, all_tabs: ALL_TABS });
  }));
  // create or update a lane: { label, tabs: [...], folders: [{pattern, access}] }
  r.put("/team/roles/:key", requireCeo, wrap(async (req, res) => {
    const key = String(req.params.key), b = req.body;
    if (!/^[a-z][a-z0-9_]{1,39}$/.test(key)) return deny(res, 400, "lane key: lowercase letters, digits and _");
    const { rows: [cur] } = await pool.query(`SELECT * FROM access.roles WHERE key = $1`, [key]);
    if (cur && cur.is_ceo) return deny(res, 400, "the CEO lane always sees everything and cannot be edited");
    const tabs = (Array.isArray(b.tabs) ? b.tabs : []).filter(t => ALL_TABS.includes(t) && t !== "team");
    const folders = [];
    for (const f of Array.isArray(b.folders) ? b.folders : []) {
      const p = F.normPattern(f.pattern);
      if (p === null || p === "" || !["view", "edit"].includes(f.access)) return deny(res, 400, `bad folder rule: ${f.pattern}`);
      folders.push([p, f.access]);
    }
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      await c.query(`INSERT INTO access.roles (key, label, tabs) VALUES ($1,$2,$3) ON CONFLICT (key) DO UPDATE SET label = EXCLUDED.label, tabs = EXCLUDED.tabs`,
        [key, String(b.label || key).slice(0, 80), tabs]);
      await c.query(`DELETE FROM access.role_folders WHERE role = $1`, [key]);
      for (const [p, a] of folders) await c.query(`INSERT INTO access.role_folders VALUES ($1,$2,$3)`, [key, p, a]);
      await c.query("COMMIT");
    } catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
    await logActivity(req, cur ? "lane_changed" : "lane_created", key, { tabs, folders });
    res.json({ ok: true });
  }));

  r.get("/team/teams", requireCeo, wrap(async (req, res) => res.json((await pool.query(`SELECT t.*, m.name AS manager_name,
      (SELECT count(*) FROM access.users u WHERE u.team_id = t.id AND u.active) AS people,
      coalesce((SELECT json_agg(json_build_object('pattern', f.pattern, 'access', f.access)) FROM access.team_folders f WHERE f.team_id = t.id), '[]') AS folders
      FROM access.teams t LEFT JOIN access.users m ON m.id = t.manager_id ORDER BY t.name`)).rows)));
  r.post("/team/teams", requireCeo, wrap(async (req, res) => {
    const name = String(req.body.name || "").trim();
    if (!name) return deny(res, 400, "team name needed");
    const { rows: [t] } = await pool.query(`INSERT INTO access.teams (name, manager_id) VALUES ($1,$2) RETURNING *`, [name, req.body.manager_id || null])
      .catch(e => { if (e.code === "23505") return { rows: [{ dup: true }] }; if (e.code === "23503") return { rows: [{ badref: true }] }; throw e; });
    if (t.dup) return deny(res, 409, "that team exists"); if (t.badref) return deny(res, 400, "unknown manager");
    await logActivity(req, "team_created", String(t.id), { name, manager_id: t.manager_id });
    res.json(t);
  }));
  r.put("/team/teams/:id", requireCeo, wrap(async (req, res) => {
    const id = Number(req.params.id), b = req.body;
    const { rows: [t] } = await pool.query(`UPDATE access.teams SET name = coalesce($2, name), manager_id = CASE WHEN $4 THEN $3::int ELSE manager_id END WHERE id = $1 RETURNING *`,
      [id, b.name || null, b.manager_id || null, b.manager_id !== undefined]).catch(e => { if (e.code === "23503") return { rows: [{ badref: true }] }; throw e; });
    if (!t) return deny(res, 404, "not found"); if (t.badref) return deny(res, 400, "unknown manager");
    if (Array.isArray(b.folders)) {
      await pool.query(`DELETE FROM access.team_folders WHERE team_id = $1`, [id]);
      for (const f of b.folders) { const p = F.normPattern(f.pattern); if (p && ["view", "edit"].includes(f.access)) await pool.query(`INSERT INTO access.team_folders VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [id, p, f.access]); }
    }
    await logActivity(req, "team_changed", String(id), { changes: b });
    res.json(t);
  }));

  r.get("/team/users/:id/grants", requireCeo, wrap(async (req, res) => res.json((await pool.query(
    `SELECT g.*, b.name AS granted_by_name FROM access.folder_grants g LEFT JOIN access.users b ON b.id = g.granted_by WHERE g.user_id = $1 ORDER BY g.pattern`, [Number(req.params.id)])).rows)));
  r.put("/team/users/:id/grants", requireCeo, wrap(async (req, res) => {
    const p = F.normPattern(req.body.pattern), access = req.body.access;
    if (!p || !["view", "edit"].includes(access)) return deny(res, 400, "folder like clients/acme/ and access view or edit");
    await pool.query(`INSERT INTO access.folder_grants (user_id, pattern, access, granted_by, expires_at) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT (user_id, pattern) DO UPDATE SET access = EXCLUDED.access, granted_by = EXCLUDED.granted_by, expires_at = EXCLUDED.expires_at`,
      [Number(req.params.id), p, access, req.user.id, req.body.expires_at || null]).catch(e => { if (e.code === "23503") throw Object.assign(new Error("unknown person"), { status: 404 }); throw e; });
    await logActivity(req, "grant_set", p, { user: Number(req.params.id), access, expires_at: req.body.expires_at || null });
    res.json({ ok: true });
  }));
  r.delete("/team/users/:id/grants", requireCeo, wrap(async (req, res) => {
    const p = F.normPattern(req.query.pattern);
    const { rowCount } = await pool.query(`DELETE FROM access.folder_grants WHERE user_id = $1 AND pattern = $2`, [Number(req.params.id), p]);
    if (rowCount) await logActivity(req, "grant_removed", p, { user: Number(req.params.id) });
    res.json({ ok: true, removed: rowCount });
  }));

  r.use((err, req, res, next) => {
    if (err.status && err.status < 500) return deny(res, err.status, err.message);
    if (err.type === "entity.parse.failed") return deny(res, 400, "bad JSON");
    if (/^22/.test(err.code || "")) return deny(res, 400, "a value has the wrong format (date, number…)");
    console.error("access error:", err);
    deny(res, 500, "something went wrong");
  });

  return { router: r, requireLogin, requireTab, requireCeo, stamp, logActivity, loadUser, tabsFor, folderRules, hashPw };
}

module.exports = { createAccess, hashPw, ACCESS_TABS };
