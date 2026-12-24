// Piece 29 / Defect #25 (Tyler Kruse, Dec 11 2026): the payoff sample did
// not explain the product's $175 inspection fee — the demo product lists a
// $175 inspection fee, but the $33,250 payoff sample ($30,000 drawn + $3,000
// illustrative annual interest + $250 fees) never said whether that fee was
// paid, waived or excluded. The servicing API already states the disposition
// (module 39: EXCLUDED, $0 included, never collected through the platform,
// not waived); these tests pin the demo sample to that same statement so the
// two surfaces cannot drift apart again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../src/web/index.html', import.meta.url), 'utf8');
const lend = readFileSync(new URL('../src/modules/39-lend.ts', import.meta.url), 'utf8');

test('the demo product still lists the $175 inspection fee the sample must explain', () => {
  assert.ok(html.includes('<th>Inspection fee</th>'), 'product table lost its inspection-fee column');
  assert.ok(html.includes('${dlr(175)}'), 'the $175 inspection fee is no longer shown anywhere');
});

test('the payoff sample states its arithmetic in full', () => {
  assert.ok(html.includes('${dlr(33250)} = ${dlr(30000)} drawn + ${dlr(3000)} accrued interest + ${dlr(250)} lender fees'), 'payoff sample does not break $33,250 into drawn + interest + fees');
});

test('the payoff sample explains the inspection fee: excluded, $0 included, not waived', () => {
  assert.ok(html.includes('${dlr(175)} per inspection'), 'sample does not name the per-inspection fee');
  assert.ok(html.includes('EXCLUDED from this payoff total'), 'sample does not state the fee is excluded');
  assert.ok(html.includes('$0 of it is in the ${dlr(33250)}'), 'sample does not state $0 of the fee is in the total');
  assert.ok(html.includes('it was not collected through this platform at any draw'), 'sample does not state the platform never collected it');
  assert.ok(html.includes('it is not waived by this sample'), 'sample does not rule out waived');
  assert.ok(html.includes("on the lender's own statement, outside this total"), 'sample does not say where the fee would be charged');
});

test('the sample statement matches the servicing API disposition (no drift)', () => {
  assert.ok(lend.includes("disposition: 'excluded_from_payoff_total'"), 'API disposition changed — re-check the sample against it');
  assert.ok(lend.includes('includedInPayoffCents: 0'), 'API no longer records $0 included — re-check the sample against it');
  assert.ok(lend.includes('it is not waived by this statement'), 'API no longer rules out waived — re-check the sample against it');
});

test('gates hold: public first page untouched by this piece, no platform pricing added', () => {
  assert.ok(!html.includes('SMARTLEND_CHANNEL_ENABLED'), 'channel flag should not be edited here');
  // The $175 is the demo lender's own product fee, already listed in the
  // product table — this piece adds no platform-set price anywhere.
  assert.ok(html.includes('the lender’s own numbers') || html.includes("the lender's own numbers"), 'product table no longer attributes its numbers to the lender');
});
