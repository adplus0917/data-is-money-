import { test } from 'node:test';
import assert from 'node:assert/strict';
import { envelope, planFits } from '../src/core/envelope.ts';
import { approve, canApprove, configure, previewChange, registerFor, tradeoffs, ApprovalBlocked } from '../src/core/register.ts';
import { BUILDER, makeCatalog } from '../src/core/seed.ts';
import type { Project } from '../src/core/types.ts';

function draft(over: Partial<Project> = {}): Project {
  return {
    id: 't1', builderId: BUILDER,
    intake: { budgetCents: 100_000_000, intent: 'new_construction', area: 'south-tampa', ownsLand: false, timeline: '12 months',
      financing: 'construction_loan_approved', homeFor: 'family', builtBefore: false, contact: { name: 'T', email: 't@x', phone: '0' } },
    parcelId: 'p-a', planId: 'pl-1', elevation: 'modern', structuralSystem: 'wood_panel', selections: {},
    status: 'draft', approvedRegister: null, approvedAt: null, approvalHash: null, ...over,
  };
}

// Miguel's worked example: $1M budget, land ~$300K, house ~$600K.
function pricedCatalog() {
  const cat = makeCatalog();
  cat.plans.get('pl-1')!.baseBuildPriceCents = 60_000_000;
  return cat;
}

test('REQUIRED: stairs regular $15,000 -> floating $35,000 shows +$20,000 BEFORE confirm (R3)', () => {
  const cat = pricedCatalog();
  let p = configure(draft(), cat, 'stairs', 'stairs-regular');
  const before = registerFor(p, cat).totalCents;
  const pv = previewChange(p, cat, 'stairs', 'stairs-floating');
  assert.equal(pv.deltaCents, 2_000_000);
  assert.equal(pv.deltaLabel, '+$20,000');
  assert.equal(registerFor(p, cat).totalCents, before, 'preview must not change the register');
  p = configure(p, cat, 'stairs', 'stairs-floating');
  assert.equal(registerFor(p, cat).totalCents - before, 2_000_000);
  assert.equal(previewChange(p, cat, 'stairs', 'stairs-regular').deltaLabel, '−$20,000');
});

test('REQUIRED: a price-pending line blocks approval (R6)', () => {
  const cat = pricedCatalog();
  let p = configure(draft(), cat, 'stairs', 'stairs-regular');
  p = configure(p, cat, 'countertops', 'countertops-mid'); // no spec-sheet price yet
  const check = canApprove(p, cat);
  assert.equal(check.ok, false);
  assert.ok(check.problems.some((x) => x.includes('Price pending') && x.includes('Quartz')));
  assert.throws(() => approve(p, cat), ApprovalBlocked);
  // Pending lines never count toward the total.
  assert.equal(registerFor(p, cat).totalCents, 30_000_000 + 60_000_000 + 1_500_000);
});

test('REQUIRED: a plan that must NOT fit a parcel is rejected', () => {
  const cat = makeCatalog();
  const lotC = cat.parcels.get('p-c')!; // 50x110, FAR 0.6, HOA coastal/traditional
  const env = envelope(lotC);
  const big = planFits(cat.plans.get('pl-2')!, env, lotC); // 4,600 sq ft, 52 ft wide
  assert.equal(big.fits, false);
  assert.ok(big.reasons.some((r) => r.includes('sq ft')));
  const oneStory = planFits(cat.plans.get('pl-4')!, env, lotC); // 2,900 sq ft footprint
  assert.equal(oneStory.fits, false);
  const small = planFits(cat.plans.get('pl-3')!, env, lotC);
  assert.equal(small.fits, true, small.reasons.join(' '));
});

test('area alone is not enough: footprint shape must physically fit the building area', () => {
  const cat = makeCatalog();
  const lot = cat.parcels.get('p-a')!; // building area 46 x 85
  const plan = { ...cat.plans.get('pl-1')!, footprintSqFt: 1900, footprintWidthFt: 95, footprintDepthFt: 20 };
  const r = planFits(plan, envelope(lot), lot);
  assert.equal(r.fits, false);
  assert.ok(r.reasons.some((x) => x.includes('does not fit')));
});

test('envelope: setbacks, coverage and FAR caps, with plain-language reasons', () => {
  const cat = makeCatalog();
  const a = envelope(cat.parcels.get('p-a')!); // 60x130, setbacks 25/20/7, 45%
  assert.equal(a.maxFootprintSqFt, Math.min(46 * 85, Math.floor(7800 * 0.45))); // 3510
  assert.equal(a.maxTotalSqFt, 3510 * 2);
  assert.ok(a.reasons.some((r) => r.includes('Flood zone AE')));
  const c = envelope(cat.parcels.get('p-c')!);
  assert.equal(c.maxTotalSqFt, Math.floor(5500 * 0.6));
  const d = envelope(cat.parcels.get('p-d')!);
  assert.equal(d.buildable, false);
  assert.ok(d.blockers[0].includes('does not allow a single-family'));
});

test('HOA filters exterior styles before the buyer sees them (P2.9)', () => {
  const cat = makeCatalog();
  const lot = cat.parcels.get('p-c')!;
  const r = planFits(cat.plans.get('pl-3')!, envelope(lot), lot);
  assert.deepEqual(r.allowedElevations, ['coastal', 'traditional']);
});

test('code-required items are inside base build, labeled included, $0 (R4)', () => {
  const cat = pricedCatalog();
  const r = registerFor(draft(), cat);
  const flood = r.lines.find((l) => l.kind === 'included');
  assert.ok(flood && flood.priceCents === 0 && flood.label.includes('flood'));
  assert.equal(r.lines.filter((l) => l.kind === 'option').length, 0, 'nothing added the buyer did not pick');
});

test('two-story house cannot be approved until the buyer picks stairs', () => {
  const cat = pricedCatalog();
  const check = canApprove(draft(), cat);
  assert.ok(check.problems.some((x) => x.includes('stairs')));
});

test('over budget offers priced tradeoffs and needs explicit confirmation (R5)', () => {
  const cat = pricedCatalog();
  let p = draft({ intake: { ...draft().intake, budgetCents: 91_000_000 } });
  p = configure(p, cat, 'stairs', 'stairs-floating'); // 300k + 600k + 35k = 935k
  const r = registerFor(p, cat);
  assert.equal(r.overBudget, true);
  assert.equal(r.remainingCents, -2_500_000);
  const t = tradeoffs(p, cat);
  assert.deepEqual(t[0], { category: 'stairs', from: 'Floating stairs', to: 'Regular stairs', savesCents: 2_000_000 });
  assert.ok(canApprove(p, cat).problems.some((x) => x.includes('Over budget')));
  assert.equal(canApprove(p, cat, { acknowledgeOverBudget: true }).ok, true);
});

test('approval freezes the register; later changes are refused (R7)', () => {
  const cat = pricedCatalog();
  let p = configure(draft(), cat, 'stairs', 'stairs-floating');
  p = approve(p, cat, { now: '2026-11-29T12:00:00Z' });
  assert.equal(p.status, 'approved');
  assert.equal(p.approvedRegister!.totalCents, 30_000_000 + 60_000_000 + 3_500_000);
  assert.match(p.approvalHash!, /^[0-9a-f]{64}$/);
  assert.ok(Object.isFrozen(p.approvedRegister));
  assert.throws(() => configure(p, cat, 'stairs', 'stairs-regular'), /frozen/);
  // A later price change in the library does not move an approved register.
  cat.library.get('stairs-floating')!.priceCents = 9_900_000;
  assert.equal(registerFor(p, cat).totalCents, 93_500_000);
});

test('teardown: demolition line sits with land and blocks approval until priced (P2.12)', () => {
  const cat = pricedCatalog();
  const p = draft({ parcelId: 'p-b' });
  const r = registerFor(p, cat);
  const demo = r.lines.find((l) => l.kind === 'demolition');
  assert.ok(demo);
  assert.equal(demo!.priceCents, null);
});

test('money is integer cents only', () => {
  const cat = makeCatalog();
  for (const i of cat.library.values()) if (i.priceCents !== null) assert.ok(Number.isSafeInteger(i.priceCents));
});

test('no invented option prices: only the two stair prices are set in seed data', () => {
  const cat = makeCatalog();
  const priced = [...cat.library.values()].filter((i) => i.priceCents !== null).map((i) => i.id).sort();
  assert.deepEqual(priced, ['stairs-floating', 'stairs-regular']);
  for (const plan of cat.plans.values()) assert.equal(plan.baseBuildPriceCents, null);
});

test('final total stays null while anything is unpriced or only suggested; preliminary is labeled separately', () => {
  const cat = makeCatalog();
  cat.plans.get('pl-1')!.baseBuildPriceCents = 60_000_000;
  let p = configure(draft(), cat, 'stairs', 'stairs-regular');
  let r = registerFor(p, cat);
  assert.equal(r.finalTotalCents, 91_500_000);
  assert.equal(r.preliminaryTotalCents, null);
  cat.library.get('countertops-mid')!.priceCents = 1_000_000;
  cat.library.get('countertops-mid')!.priceState = 'suggested';
  p = configure(p, cat, 'countertops', 'countertops-mid');
  r = registerFor(p, cat);
  assert.equal(r.finalTotalCents, null, 'a suggestion never makes a final total');
  assert.equal(r.preliminaryTotalCents, 92_500_000);
  p = configure(p, cat, 'kitchen', 'kitchen-mid');
  assert.equal(registerFor(p, cat).finalTotalCents, null);
});
