// ============================================================
// Front-door redo tests (Dec 3 2026) —
// run: node --test tests/front-door.test.js
// Boots the real server on a throwaway JSON database and walks:
//   GET /        → the WELCOME front page: approved hero (rain
//                  canvas + hero video), welcome title, hero CTA
//                  pointing at /screen, and NO on-page funnel
//                  (no #panel, no data-view="valua" main).
//   GET /screen  → the funnel's own page: it HAS #panel/#start
//                  (the funnel moved here, behind the CTA).
//   GET /app.js  → the CTA handler navigates to /screen carrying
//                  the referral code (first-touch survives).
//   GET /seller, /affiliate → the signed-in doors still serve.
// ============================================================
delete process.env.DATABASE_URL;
process.env.NODE_ENV = "development";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const ROOT = path.join(__dirname, "..");

async function boot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dp-frontdoor-"));
  const port = 19300 + Math.floor(Math.random() * 200);
  const env = { ...process.env, PORT: String(port), DATA_DIR: dir, NODE_ENV: "development", ADMIN_PASSWORD: "test-admin-pass-123", SESSION_SECRET: "test-secret-0123456789abcdef" };
  delete env.DATABASE_URL;
  const child = spawn(process.execPath, ["server/index.js"], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
  let err = "";
  child.stderr.on("data", d => { err += d; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(base + "/api/affiliates/me"); if (r.ok) return { child, base, dir }; } catch { /* not up */ }
    await new Promise(r => setTimeout(r, 250));
  }
  child.kill();
  throw new Error("server did not come up: " + err.slice(-800));
}

test("front door is the welcome page; the funnel lives at /screen", async () => {
  const { child, base } = await boot();
  try {
    const home = await (await fetch(base + "/")).text();
    // welcome front page: approved hero pieces + welcome title
    assert.match(home, /<title>Your Data Is Your Legacy \| DATA Patrimonio<\/title>/);
    assert.ok(home.includes('id="hero-canvas"'), "data-rain canvas present");
    assert.ok(home.includes("/assets/hero-owner.mp4"), "hero video present");
    assert.ok(home.includes('href="/screen" id="ctaBtn"'), "hero CTA points at /screen");
    // NO on-page funnel anymore
    assert.ok(!home.includes('id="panel"'), "no funnel panel on the home page");
    assert.ok(!home.includes('data-view="valua"'), "no funnel view on the home page");
    assert.ok(!home.includes('id="start"'), "no funnel main on the home page");
    // public-copy rules: marketplace model stated, no split, no broker/aggregator
    assert.ok(!/broker|aggregator/i.test(home), "no broker/aggregator wording");

    const screen = await (await fetch(base + "/screen")).text();
    assert.ok(screen.includes('id="panel"'), "funnel panel lives at /screen");
    assert.ok(screen.includes('id="start"'), "funnel main lives at /screen");

    const appjs = await (await fetch(base + "/app.js")).text();
    assert.ok(appjs.includes('location.href = "/screen" + (DP_REF ? "?ref=" + encodeURIComponent(DP_REF) : "")'), "CTA navigates to /screen carrying the ref code");

    for (const p of ["/seller", "/affiliate", "/login"]) {
      const r = await fetch(base + p);
      assert.equal(r.status, 200, p + " serves");
    }
  } finally { child.kill(); }
});
