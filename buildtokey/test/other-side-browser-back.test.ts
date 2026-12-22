// Piece 27 / Defect #19 (Steven Salazar): Browser Back goes to the home
// page, not the previous page. Tab switches in /app used to only re-render,
// so the browser held a single history entry for the whole app and Back
// left /app entirely. These tests read the served /app page the way a
// browser receives it and assert the history wiring is present and routed
// through one navigation function.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../src/web/index.html', import.meta.url), 'utf8');

test('tab navigation pushes a real history entry carrying the tab', () => {
  assert.match(html, /async function openTab\(tab, push\)/);
  assert.ok(html.includes("history.pushState({ btkTab: tab }, '', '#' + tab)"), 'openTab does not pushState the tab');
  assert.ok(html.includes('return openTab(b.dataset.tab, true)'), 'data-tab clicks do not route through openTab with push');
});

test('browser Back (popstate) restores the previous tab without pushing again', () => {
  assert.ok(html.includes("window.addEventListener('popstate'"), 'no popstate listener — Back would still leave the app');
  assert.ok(html.includes('openTab(tab, false)'), 'popstate does not restore the tab without pushing');
  assert.ok(html.includes('ev.state && ev.state.btkTab'), 'popstate does not read the tab from history state');
  assert.ok(html.includes('!TAB_VIEWS.includes(tab)'), 'popstate does not refuse unknown tabs');
});

test('the landing tab seeds history state so the first Back stays in the app', () => {
  assert.ok(html.includes("history.replaceState({ btkTab: 'welcome' }, '', '#welcome')"), 'boot does not replaceState the welcome landing');
});

test('the portal "open in Build" jump is also a history navigation', () => {
  assert.ok(html.includes("return openTab('build', true)"), 'portalBuild jump bypasses openTab');
});

test('public first page is not in this file and the lender channel is untouched by this piece', () => {
  // Gate 4: the public first page lives in module 28-site, not src/web/index.html.
  assert.ok(!html.includes('SMARTLEND_CHANNEL_ENABLED'), 'channel flag should not be edited here');
});
