// Piece 26 / Defect #15 (Steven Salazar): Welcome Hub readability —
// contrast, visible logo, no overlapping words/boxes in the Builders box.
// The /app page is a static file; these tests read it the way a browser
// receives it and compute WCAG contrast for the hub's box colours.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../src/web/index.html', import.meta.url), 'utf8');

function lum(hex: string): number {
  const h = hex.replace('#', '');
  const f = (c: number) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  return 0.2126 * f(parseInt(h.slice(0, 2), 16) / 255) + 0.7152 * f(parseInt(h.slice(2, 4), 16) / 255) + 0.0722 * f(parseInt(h.slice(4, 6), 16) / 255);
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

test('welcome navbox no longer falls back to white with light inherited text', () => {
  assert.ok(!html.includes('background:var(--surface,#fff)'), 'white fallback still present');
  assert.match(html, /\.offer\.navbox\{[^}]*background:#F4F2EC/);
  assert.match(html, /\.offer\.navbox\{[^}]*color:#223140/);
  assert.ok(contrast('#223140', '#F4F2EC') >= 4.5, 'heading contrast below AA');
  assert.ok(contrast('#33465A', '#F4F2EC') >= 4.5, 'caption contrast below AA');
});

test('welcome hub boxes (incl. Builders door) are paper with dark ink', () => {
  assert.match(html, /\.welcome-hub \.offer\{[^}]*background:#F4F2EC/);
  assert.match(html, /\.welcome-hub \.offer \.cap\{color:#33465A\}/);
  assert.ok(html.includes('<b>Builders</b>'), 'builders door missing');
});

test('welcome hub shows the BuildToKey logo and boxes cannot overlap text', () => {
  assert.match(html, /class="wrap welcome-hub"/);
  assert.match(html, /<img class="shell-logo" src="\/assets\/buildtokey-logo\.jpg" alt="BuildToKey logo">Welcome to BuildToKey/);
  assert.match(html, /\.welcome-hub \.offer\{[^}]*overflow-wrap:anywhere/);
  assert.match(html, /\.offer\.navbox\{[^}]*overflow-wrap:anywhere/);
});

test('public first page is not in this file and lender channel is untouched by this piece', () => {
  // Gate 4: the public first page lives in module 28-site, not src/web/index.html.
  assert.ok(!html.includes('SMARTLEND_CHANNEL_ENABLED'), 'channel flag should not be edited here');
});
