// Standalone pages (Miguel, Dec 2 2026): every BuildToKey page is built as
// its own standalone, fully-coded, active page — not a tab off one shell.
// Smart Land (/smart-land) is module 60 (Miguel's Dec 3 2026 upload, merged
// from his v8.4 kit): its own top bar (What it answers / Coverage / How it
// works / FAQ), the "Check a parcel" card on the existing live check, an
// honest Coverage page and a "Request your county" door — no demo door
// anywhere (Miguel ruled "Request demo" out). It replaced the Dec 2
// 28-site smartland page on this route. Lending (/lending) follows the
// top-lender pattern (program-led hero; Loan Types / Why / About /
// Partnerships / Reviews / Resources; Login + Get Started; a working
// lender-registration entry). The existing /land page and the locked
// public home page do not move.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Script } from 'node:vm';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { renderSite } from '../src/modules/28-site.ts';
import { renderLand } from '../src/modules/60-smart-land-site.ts';

const ADMIN = 'test-admin-key-0123456789';
const V = '2026-11-29';

async function bootPublic(t: any) {
  process.env.CP_SITE_MODE = 'public';
  t.after(() => { delete process.env.CP_SITE_MODE; });
  const dir = mkdtempSync(join(tmpdir(), 'cph-standalone-'));
  const a = createApp({ dbPath: join(dir, 'cph.db'), blobDir: join(dir, 'blobs'), adminKey: ADMIN });
  await new Promise<void>((r) => a.server.listen(0, r));
  t.after(() => { a.server.closeAllConnections?.(); a.server.close(); });
  const origin = `http://127.0.0.1:${(a.server.address() as AddressInfo).port}`;
  const page = async (path: string) => { const res = await fetch(origin + path); return { status: res.status, html: await res.text() }; };
  const call = async (key: string | null, method: string, path: string, body?: unknown) => {
    const headers: Record<string, string> = {};
    if (key) headers.authorization = `Bearer ${key}`;
    let payload: any;
    if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    const res = await fetch(origin + '/api/v1' + path, { method, headers, body: payload });
    const text = await res.text();
    let json: any = text; try { json = JSON.parse(text); } catch { /* raw */ }
    return { status: res.status, json };
  };
  return { a, origin, page, call };
}

const scriptsOf = (html: string) => [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
const assertScriptsParse = (html: string) => {
  const scripts = scriptsOf(html);
  assert.ok(scripts.length >= 1, 'page carries at least one script');
  for (const s of scripts) new Script(s); // throws on any parse error — the Dec 2 blank-page failure mode
};

test('Smart Land standalone: own route, own top bar, check card, no demo door (module 60)', async (t) => {
  const s = await bootPublic(t);
  const { status, html } = await s.page('/smart-land');
  assert.equal(status, 200);
  assert.equal(html, renderLand(s.a.db, 'overview'), 'the route serves the module 60 Smart Land renderer');
  for (const needle of ['BuildToKey<span>Smart Land</span>', 'href="/smart-land/what-it-answers"', 'href="/smart-land/coverage"',
    'href="/smart-land/how-it-works"', 'href="/smart-land/faq"', 'Know what a lot allows before you buy it',
    'Check a parcel', 'id="check"', 'Sample layout', 'not a survey, a title search, a zoning verification letter or legal advice',
    'href="/app"', 'Sign in', 'Request your county', '/api/v1/public/parcel-check']) {
    assert.ok(html.includes(needle), `Smart Land standalone is missing: ${needle}`);
  }
  assert.ok(!html.includes('Request a demo'), 'no demo door — Miguel ruled it out Dec 3 2026');
  assertScriptsParse(html);
});

test('Build standalone: own route, company sub-nav, the board in the page, four lanes', async (t) => {
  const s = await bootPublic(t);
  const { status, html } = await s.page('/build');
  assert.equal(status, 200);
  assert.equal(html, renderSite(s.a.db, 'public', 'build'), 'the route serves the standalone Build renderer');
  for (const needle of ['sa-subnav', '>Build<small>by BuildToKey</small>', 'href="#board"', 'href="#how"', 'href="#platform"', 'href="#company"',
    'id="bdApp"', 'The board', 'How a job runs',
    'Received', 'To Do', 'Pending Approval', 'Complete',
    'work-orders', 'purchase-orders', 'job-cost', 'punch-items', 'walk-progress',
    '4211 W Waters Ave',
    // Public front fill (Dec 3 2026): logo lockup, photo hero, lane cards,
    // the never list, the journey rail and the next stop.
    '/assets/buildtokey-logo.jpg', '/assets/build.jpg', 'Every job, run in the open',
    'href="#lanes"', 'id="lanes"', "The board's four lanes", 'Lane 1', 'Lane 4',
    'href="#never"', 'id="never"', 'What Build never does', 'It never moves money on a promise',
    'id="next"', 'Next stop: Your Personal CFO', 'you are here — the job, run in the open']) {
    assert.ok(html.includes(needle), `Build standalone is missing: ${needle}`);
  }
  assert.ok(!html.includes('CPH'), 'no CPH wording anywhere on the page');
  assertScriptsParse(html);
});

test('Studio standalone: Smart Design is presented, not dumped — cited check items, tiers, engines', async (t) => {
  const s = await bootPublic(t);
  const { status, html } = await s.page('/studio');
  assert.equal(status, 200);
  for (const needle of ['Design brief', 'Assemble the model', 'Check the model', 'Queue a rendering', 'My renderings',
    'id="stTier"', 'AI walkthrough — marketing only', 'design/models', '/design/engines',
    'NO SOURCE', 'NEEDS REVIEW', 'never a blanket', 'Design tier']) {
    assert.ok(html.includes(needle), `Studio Smart Design presentation is missing: ${needle}`);
  }
  assert.ok(!html.includes('designOut'), 'the raw JSON dump state is gone');
  assert.ok(!html.includes('JSON.stringify(r,null,1)'), 'design results are no longer stringified into a pre block');
  assertScriptsParse(html);
});

test('CFO standalone: own route, company sub-nav, the books in the page, five generations', async (t) => {
  const s = await bootPublic(t);
  const { status, html } = await s.page('/cfo');
  assert.equal(status, 200);
  assert.equal(html, renderSite(s.a.db, 'public', 'cfo'), 'the route serves the standalone CFO renderer');
  for (const needle of ['sa-subnav', '>Your Personal CFO<small>by BuildToKey</small>', 'href="#books"', 'href="#how"', 'id="cfApp"', 'Open the books',
    'Five generations, one direction', 'lot anchor', 'Extra money has one door', 'Double-entry, append-only',
    'trial-balance', '/ledger/journal', 'job-cost', '4211 W Waters Ave']) {
    assert.ok(html.includes(needle), `CFO standalone is missing: ${needle}`);
  }
  assert.ok(!html.includes('CPH'), 'no CPH wording anywhere on the page');
  assert.ok(!/\$\s?\d/.test(html.replace(/\$0/g, '')), 'no published pricing on the CFO page');
  assertScriptsParse(html);
  const sm = await s.page('/sitemap.xml');
  assert.ok(sm.html.includes('https://buildtokey.com/cfo'), 'sitemap lists the CFO standalone');
});

test('CFO tab lands on the standalone: nav points at /cfo and /accounting 301-redirects there', async (t) => {
  const s = await bootPublic(t);
  const home = await s.page('/');
  assert.equal(home.status, 200);
  assert.ok(home.html.includes('href="/cfo"'), 'the home journey / tiles point at the CFO standalone');
  assert.ok(!home.html.includes('href="/accounting"'), 'no surface still links the retired accounting page');
  const platform = await s.page('/platform');
  assert.equal(platform.status, 200);
  assert.ok(platform.html.includes('<strong>Your Personal CFO</strong>') && platform.html.includes('href="/cfo"'), 'the Platform page tile opens the CFO standalone (hybrid front page, Dec 4 2026)');
  const res = await fetch(s.origin + '/accounting', { redirect: 'manual' });
  assert.equal(res.status, 301, 'the old address permanently redirects');
  assert.equal(res.headers.get('location'), '/cfo');
  const followed = await s.page('/accounting');
  assert.equal(followed.status, 200);
  assert.ok(followed.html.includes('id="cfApp"'), 'following the redirect lands on the books');
});

test('the /land tab page and the public home page are unchanged by the standalone pages', async (t) => {
  const s = await bootPublic(t);
  const land = await s.page('/land');
  assert.equal(land.status, 200);
  assert.equal(land.html, renderSite(s.a.db, 'public', 'land'));
  assert.ok(!land.html.includes('sa-subnav'), 'the tab page did not grow the standalone sub-nav');
  const home = await s.page('/');
  assert.equal(home.status, 200);
  assert.equal(home.html, renderSite(s.a.db, 'public', 'home'));
  assert.ok(!home.html.includes('sa-subnav') && !home.html.includes('ldForm'), 'home carries no standalone-page furniture');
  const sitemap = await s.page('/sitemap.xml');
  assert.ok(sitemap.html.includes('https://buildtokey.com/smart-land'), 'sitemap lists Smart Land standalone');
  assert.ok(sitemap.html.includes('https://buildtokey.com/lending'), 'sitemap lists Lending standalone');
  assert.ok(sitemap.html.includes('https://buildtokey.com/warranty-service'), 'sitemap lists Warranty & Service standalone');
});

test('Warranty & Service standalone: own route, both doors, the three agents, no invented pricing', async (t) => {
  const s = await bootPublic(t);
  const { status, html } = await s.page('/warranty-service');
  assert.equal(status, 200);
  assert.equal(html, renderSite(s.a.db, 'public', 'warrantyservice'), 'the route serves the standalone renderer');
  for (const needle of ['sa-subnav', 'Warranty &amp; Service', 'href="#coverage"', 'href="#how"', 'href="#visit"', 'href="#builders"', 'href="#reviews"', 'href="#resources"',
    'href="/app"', 'Login', 'Request service', 'id="request"', 'id="svc"',
    'Intake', 'Coverage', 'Service Desk', 'on my way', 'Year-1 Closeout', 'final warranty walk',
    'href="#desk"', 'href="#never"', 'id="wdApp"', 'Loading the desk', 'What it never does', 'It never dispatches before Coverage',
    'Home Warranty Management Software', 'Renewals', 'Work order — HVAC system', 'Renewal workflow',
    'href="#packages"', 'id="packages"', 'Builder 1-2-10', 'Partner administrator to be announced', 'Price to be set — not published',
    'Talk to Your AI Agent', 'File a claim', 'id="agent"', 'Your Warranty AI Agent', 'Most popular', 'buildtokey-logo.jpg',
    'No service reviews yet', '4211 W Waters Ave']) {
    assert.ok(html.includes(needle), `Warranty & Service standalone is missing: ${needle}`);
  }
  assert.ok(!/\$\s?\d/.test(html), 'no dollar pricing anywhere on the page');
  assertScriptsParse(html);
});

test('Warranty tab lands on the standalone: nav points at /warranty-service and /warranty 301-redirects there', async (t) => {
  const s = await bootPublic(t);
  const home = await s.page('/');
  assert.equal(home.status, 200);
  assert.ok(home.html.includes('href="/warranty-service"'), 'the home journey / tiles point at the Warranty standalone');
  assert.ok(!home.html.includes('href="/warranty"'), 'no surface still links the retired warranty page');
  const platform = await s.page('/platform');
  assert.equal(platform.status, 200);
  assert.ok(platform.html.includes('<strong>Warranty &amp; Service</strong>') && platform.html.includes('href="/warranty-service"'), 'the Platform page tile opens the Warranty standalone (hybrid front page, Dec 4 2026)');
  const res = await fetch(s.origin + '/warranty', { redirect: 'manual' });
  assert.equal(res.status, 301, 'the old address permanently redirects');
  assert.equal(res.headers.get('location'), '/warranty-service');
  const followed = await s.page('/warranty');
  assert.equal(followed.status, 200);
  assert.ok(followed.html.includes('id="wdApp"'), 'following the redirect lands on the desk');
});

test('Smart Path resolves: /smart-path 301-redirects to the Permitting standalone', async (t) => {
  const s = await bootPublic(t);
  const res = await fetch(s.origin + '/smart-path', { redirect: 'manual' });
  assert.equal(res.status, 301, 'the Smart Path address permanently redirects instead of 404ing');
  assert.equal(res.headers.get('location'), '/permitting');
  const followed = await s.page('/smart-path');
  assert.equal(followed.status, 200);
  assert.ok(followed.html.includes('id="pmApp"'), 'following the redirect lands on the Smart Path (permitting) desk');
});

test('Lending standalone: program-led, all sections, honest reviews, no invented rates', async (t) => {
  const s = await bootPublic(t);
  const { status, html } = await s.page('/lending');
  assert.equal(status, 200);
  assert.equal(html, renderSite(s.a.db, 'public', 'lending'), 'the route serves the standalone renderer');
  for (const needle of ['sa-subnav', 'BuildToKey Lending', 'href="#loan-types"', 'Loan Types', 'href="#draws"', 'How draws work', 'Draws follow verified work', 'The final 5% waits for the CO', 'Certificate of Occupancy', 'funding clock', 'Work done first is not drawable', 'Why BuildToKey', 'About', 'Partnerships', 'Reviews', 'Resources',
    'Get Started', 'id="ldForm"', 'href="/app"', 'Login',
    'Ground-Up Construction', 'Fix &amp; Flip', 'Bridge', 'Build-to-Rent', 'DSCR Rental',
    'opens only after counsel clears the channel design', 'No lender reviews yet',
    // The Dec 2 late pass (Miguel, ~11:43–11:55 PM): the real logo in the
    // corner, the AI-agent door, Kiavi's first question, the agent section,
    // the lender directory, the working desk, Archwest product tabs.
    'sa-logo', '/assets/buildtokey-logo.jpg', 'Talk to Your AI Agent',
    'What kind of real estate investment are you considering?', 'data-intent="bridge_fix_flip"', 'data-intent="new_construction"', 'data-intent="rental_individual"', 'data-intent="not_sure"',
    'Rental — Individual (1 property, 1 loan)', 'id="fqGo"', 'id="fqProject"',
    'Your Lending AI Agent', 'Lender directory', 'Draw rules on file', 'Your lender here',
    'id="lnApp"', 'The desk', 'data-filter="ground_up"', 'data-type="ground_up"', 'Ground-Up Investment Loans',
    // The Dec 3 merge with Miguel's own landing build: the readiness check,
    // the channel note card in the hero (Dec 3, ~1:26 AM: Miguel's target
    // screenshot of the approved layout — the note sits in the hero as a
    // "Please note:" card; the old yellow strip under the bar is gone), the
    // waitlist lead form, and the not-a-lender footer — his landing's
    // strongest pieces, on our hub.
    'id="readiness"', 'Readiness check', 'data-rd="lot"', 'data-rd="permit"', 'id="rdOut"', 'nothing is scored, and it is not a loan decision',
    'ld-notecard', 'Please note:', 'ld-fqcard',
    'id="waitlist"', 'id="wlForm"', 'Get on the list', 'ln-foot', 'It is not a lender, does not make loans', 'never holds or moves funds']) {
    assert.ok(html.includes(needle), `Lending standalone is missing: ${needle}`);
  }
  // Miguel's Dec 3 2026 ruling (~12:37 AM): no outside lender names on the
  // public landing — BuildToKey branding only. The directory section stays;
  // the names are gone (name-strip push 5139f4c8).
  assert.ok(!html.includes('Truly Investor Capital') && !html.includes('Kiavi'), 'no outside lender names on the public landing');
  // No invented pricing: the loan-types section quotes no rate or leverage
  // figure (the two mechanism percentages in module 43's own catalog copy —
  // the final-5%-at-CO rule — are mechanics, not pricing).
  const section = html.split('id="loan-types"')[1]?.split('id="get-started"')[0] ?? '';
  assert.ok(section.length > 500, 'loan-types section found');
  const scrubbed = section.replace(/final 5%/gi, '').replace(/5% of/gi, '');
  assert.ok(!/\b\d+(\.\d+)?\s?%/.test(scrubbed), 'no rate or leverage percentages are quoted');
  assert.ok(!/LTC|APR/.test(section), 'no LTC or APR figures are presented');
  assertScriptsParse(html);
});

test('Lending standalone doors are real: registration issues a key, and the channel stays OFF', async (t) => {
  const s = await bootPublic(t);
  const reg = await s.call(null, 'POST', '/lender/register', { legalName: 'Standalone Capital LLC', contactName: 'Lee Lender', email: 'lee@standalone.demo', phone: '+18135550100', states: ['FL'] });
  assert.ok(reg.status < 300, JSON.stringify(reg.json));
  assert.match(reg.json.apiKey, /^cpk_[0-9a-f]{48}$/, 'registration on the standalone flow issues the account key');
  assert.equal(reg.json.channelEnabled, false);
  await s.call(reg.json.apiKey, 'POST', '/consents', { consentKey: 'platform_terms', version: V });
  const apply = await s.call(reg.json.apiKey, 'POST', '/lend/lender/apply', {});
  assert.equal(apply.status, 403, 'the lender channel stays OFF');
  assert.equal(apply.json.error, 'channel_disabled');
  const programs = await s.call(null, 'GET', '/lend/programs');
  assert.equal(programs.json.channelEnabled, false);
  assert.equal(programs.json.programs.length, 5, 'the page and the API serve the same five-program catalog');
});
test('Welcome Hub standalone: own route, three doors, the front desk, no invented pricing', async (t) => {
  const s = await bootPublic(t);
  const { status, html } = await s.page('/welcome');
  assert.equal(status, 200);
  assert.equal(html, renderSite(s.a.db, 'public', 'welcomehub'), 'the route serves the standalone renderer');
  for (const needle of ['sa-subnav', 'Welcome Hub', 'buildtokey-logo.jpg', 'href="#doors"', 'href="#how"', 'href="#desk"', 'href="#platform"', 'href="#company"',
    'Three doors. One record.', 'Enter as a homeowner', 'Enter as a builder', 'Straight to the Lending Hub', 'href="/lending"',
    'How entry flows', 'Put the paper on the record', 'id="weApp"', 'Loading the front desk',
    'What the Welcome Hub never does', 'Never lends or holds funds', 'Next stop: Smart Land', 'Home Record', '4211 W Waters Ave']) {
    assert.ok(html.includes(needle), `Welcome Hub standalone is missing: ${needle}`);
  }
  assert.ok(!/\$\s?\d/.test(html), 'no dollar pricing anywhere on the page');
  assertScriptsParse(html);
});

test('Welcome Hub tab lands on the standalone: nav, tile and Brain hub point at /welcome', async (t) => {
  const s = await bootPublic(t);
  const home = await s.page('/');
  assert.equal(home.status, 200);
  // Hybrid front page (Dec 4 2026): Welcome is no longer a public hub
  // card on the home page — it is the signed-in dashboard. The tile that
  // points at the standalone now lives on the Platform page.
  const platform = await s.page('/platform');
  assert.equal(platform.status, 200);
  assert.ok(platform.html.includes('href="/welcome"'), 'the Platform page tile points at the Welcome Hub standalone');
  assert.ok(platform.html.includes('tab-welcome-umbrella.jpg'), 'the Platform page carries the Welcome Hub umbrella tile');
  const landed = await s.page('/welcome');
  assert.equal(landed.status, 200);
  assert.ok(landed.html.includes('id="weApp"'), 'the tab target is the standalone page with its front desk');
});
