// Create the first logins from people.json (copy people.example.json, fill real emails).
//   DATABASE_URL=... node scripts/seed-users.js people.json
// Prints each temporary password ONCE. Give each person their own password directly
// (in person or by phone) — never in a group chat. Each must set their own at first login.
// Running it again skips anyone who already has a login.
const fs = require("fs");
const crypto = require("crypto");
const { Pool } = require("pg");
const { hashPw } = require("../server/access/access");

(async () => {
  const file = process.argv[2];
  if (!file || !process.env.DATABASE_URL) { console.error("usage: DATABASE_URL=... node scripts/seed-users.js people.json"); process.exit(1); }
  const people = JSON.parse(fs.readFileSync(file, "utf8"));
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const { rows: roles } = await pool.query(`SELECT key FROM access.roles`).catch(() => { console.error("Start the panel once first (it creates the access tables)."); process.exit(1); });
  const known = new Set(roles.map(r => r.key));
  const ids = {};
  for (const p of people) {
    const email = String(p.email || "").trim().toLowerCase();
    if (!email || email.includes("example.com")) { console.log(`skip ${p.name}: fill a real email`); continue; }
    if (!known.has(p.role)) { console.log(`skip ${p.name}: unknown lane "${p.role}" (known: ${[...known].join(", ")})`); continue; }
    let teamId = null;
    if (p.team) teamId = (await pool.query(`INSERT INTO access.teams (name) VALUES ($1) ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [p.team])).rows[0].id;
    const temp = crypto.randomBytes(9).toString("base64url");
    const { rows: [u] } = await pool.query(`INSERT INTO access.users (email, name, role, team_id, password_hash) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT (email) DO NOTHING RETURNING id`, [email, p.name, p.role, teamId, await hashPw(temp)]);
    if (!u) { console.log(`exists  ${p.name} <${email}>`); ids[p.name] = (await pool.query(`SELECT id FROM access.users WHERE email=$1`, [email])).rows[0].id; continue; }
    ids[p.name] = u.id;
    console.log(`created ${p.name.padEnd(10)} ${p.role.padEnd(16)} ${email.padEnd(32)} temporary password: ${temp}`);
  }
  for (const p of people) if (p.manages && ids[p.name]) {          // "manages": "Work team" → that team's manager
    await pool.query(`UPDATE access.teams SET manager_id = $1 WHERE name = $2`, [ids[p.name], p.manages]);
    console.log(`${p.name} now manages ${p.manages}`);
  }
  await pool.end();
})();
