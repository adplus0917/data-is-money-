// ============================================================
// Front-door redo tests (Dec 3 2026) —
// run: node --test tests/front-door.test.js
// Boots the real server on a throwaway JSON database and walks:
//   GET /        → the WELCOME front page: the NEW approved front
//                  door (Miguel, Dec 4 2026 ~7:21 AM "Let's approve
//                  it now" — ship of the approved sample in
//                  data-sample-colors-2026-12-04/final): "Data Is
//                  Money" brand, money headline, approved lion
//                  emblem, EN/ES toggle, the one CTA pointing at
//                  /screen, buyer + affiliate side doors, and NO
//                  on-page funnel (no #panel, no data-view="valua").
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
    // welcome front page: the NEW approved front door (Dec 4 2026)
    assert.match(home, /<title>Data Is Money — Your company's data is money<\/title>/);
    assert.ok(home.includes("Your company's data is money. We buy a copy — outright."), "new money headline present, exactly");
    assert.ok(!/patrim/i.test(home), "patrimony/patrimonio appear nowhere on the page (count 0)");
    assert.ok(!home.includes("DATA Patrimonio"), "brand is Data Is Money everywhere");
    assert.ok(home.includes('src="data:image/png;base64,') && home.includes("Gold lion emblem of Data Is Money"), "approved live lion emblem present (inlined data URI)");
    assert.ok(home.includes('id="lang-es"'), "EN/ES toggle present");
    // ONE call to action, named the same everywhere, pointing at /screen
    const ctas = [...home.matchAll(/<a class="cta" href="([^"]+)">([^<]+)<\/a>/g)];
    assert.equal(ctas.length, 3, "three CTA placements (hero, worth, close)");
    for (const [, href, label] of ctas) {
      assert.equal(href, "/screen", "CTA points at the /screen funnel");
      assert.equal(label, "How Much Is Your Data Worth?", "CTA name is the same everywhere");
    }
    // two quiet side doors: buyer contact path + affiliate door
    assert.ok(home.includes("Buying data? Talk to our team"), "buyer side door present");
    assert.ok(home.includes('href="mailto:hola@dataismoney.ai"'), "buyer door links the existing contact path");
    assert.ok(home.includes("Refer sellers — earn 5%"), "affiliate side door present");
    assert.ok(home.includes('href="/affiliate"'), "affiliate door links the existing /affiliate page");
    assert.ok(!home.includes('href="/buyers"'), "no dead /buyers link");
    // money line said once
    assert.equal(home.split('class="money-line"').length - 1, 1, "money line said once (one money-line element)");
    assert.ok(home.includes("$40,000") && home.includes("$4M"), "$40K floor / up to $4M present");
    assert.ok(!home.includes("Preview — for approval only"), "no preview banner on the live page");
    assert.ok(!home.includes("Sample — preview only"), "no sample note on the live page");
    // NO on-page funnel anymore
    assert.ok(!home.includes('id="panel"'), "no funnel panel on the home page");
    assert.ok(!home.includes('data-view="valua"'), "no funnel view on the home page");
    assert.ok(!home.includes('id="start"'), "no funnel main on the home page");
    // public-copy rules: marketplace model stated, no split shown;
    // broker/aggregator appear ONLY inside the approved negations
    // ("never a broker", "never an aggregator")
    assert.ok(/marketplace/i.test(home), "marketplace model stated");
    const stripped = home.replace(/never an? (broker|aggregator)/gi, "");
    assert.ok(!/broker|aggregator/i.test(stripped), "broker/aggregator only ever negated");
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
