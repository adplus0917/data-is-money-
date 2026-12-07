import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSettings } from '../src/settings.js';
import { price, rank, dedupe } from '../src/brain/rank.js';
import { MemoryStore } from '../src/store/memory.js';
import { buildConnectors } from '../src/connectors/index.js';
import { SearchService } from '../src/brain/search.js';
import { History, median, isoWeek } from '../src/brain/history.js';
import { flexibleSearch } from '../src/brain/flex.js';
import { addDays, seasonTags, isValidDate } from '../src/brain/dates.js';
import { parseTrip } from '../src/validate.js';
import type { SupplierQuote, TripRequest } from '../src/types.js';

const s = loadSettings();
const future = (n: number) => addDays(new Date().toISOString().slice(0, 10), n);
const trip = (over: Partial<TripRequest> = {}): TripRequest => ({ kind: 'package', origin: 'TPA', destination: 'PUJ', departDate: future(60),
  nights: 7, adults: 2, children: 0, flexibility: 'exact', international: true, ...over });
const q = (over: Partial<SupplierQuote> = {}): SupplierQuote => ({ supplier: 'x', supplierName: 'X', channel: 'packager', isSample: false, product: 'Resort A',
  departDate: future(60), nights: 7, airUsd: 800, landUsd: 2000, transfersUsd: 64, taxesUsd: 200, supplierTotalUsd: 3064,
  landCommissionRate: 0.15, airCommissionRate: 0.05, included: [], notIncluded: [], ...over });

test('package: customer pays the supplier total; Horizon earns land + air commission', () => {
  const o = price(q(), trip(), s);
  assert.equal(o.customerTotalUsd, 3064 + s.fees.planningFeeUsd);
  assert.equal(o.commissionUsd, 2000 * 0.15 + 800 * 0.05);
  assert.equal(o.horizonMarginUsd, o.commissionUsd + s.fees.planningFeeUsd);
});

test('net air: markup within floor/ceiling, never above published, ticketing fee per traveler', () => {
  const t = trip({ kind: 'flight' });
  const o = price(q({ channel: 'consolidator', airUsd: 1000, landUsd: 0, transfersUsd: 0, taxesUsd: 136, netAirUsd: 900, landCommissionRate: 0, airCommissionRate: 0 }), t, s);
  const expectedMarkup = Math.min(Math.max(900 * s.airMarkup.percent / 100, s.airMarkup.floorUsd), s.airMarkup.ceilingUsd);
  assert.equal(o.markupUsd, Math.min(expectedMarkup, 100));
  assert.equal(o.feesUsd, 2 * s.fees.ticketingInternationalUsd + s.fees.planningFeeUsd);
  assert.ok(o.customerTotalUsd - o.taxesUsd - o.feesUsd <= 1000, 'never above published fare');
  // Published fare just above net: markup is capped by the published fare.
  const tight = price(q({ channel: 'consolidator', airUsd: 905, landUsd: 0, transfersUsd: 0, taxesUsd: 0, netAirUsd: 900, landCommissionRate: 0, airCommissionRate: 0 }), t, s);
  assert.equal(tight.markupUsd, 5);
});

test('worked example from the plan: $5,100 net business class sold at $6,200 keeps $1,100', () => {
  const custom = { ...s, airMarkup: { ...s.airMarkup, percent: 21.57, ceilingUsd: 1100 } };
  const o = price(q({ channel: 'consolidator', airUsd: 6500, landUsd: 0, transfersUsd: 0, taxesUsd: 0, netAirUsd: 5100, landCommissionRate: 0, airCommissionRate: 0 }), trip({ kind: 'flight', adults: 1 }), custom);
  assert.equal(o.markupUsd, 1100);
  assert.equal(o.customerTotalUsd - o.feesUsd, 6200);
});

test('ranking: customer total wins over Horizon margin, and the note explains it', () => {
  const cheap = price(q({ supplier: 'a', supplierName: 'A', landCommissionRate: 0.10, supplierTotalUsd: 3000, landUsd: 1936 }), trip(), s);
  const rich = price(q({ supplier: 'b', supplierName: 'B', landCommissionRate: 0.20, supplierTotalUsd: 3200, landUsd: 2136 }), trip(), s);
  const ranked = rank([rich, cheap], s);
  assert.equal(ranked[0].supplier, 'a');
  assert.match(ranked[1].rankNote ?? '', /customer total wins/);
});

test('ranking: equal customer totals -> higher Horizon margin first', () => {
  const a = price(q({ supplier: 'a', landCommissionRate: 0.10 }), trip(), s);
  const b = price(q({ supplier: 'b', landCommissionRate: 0.15 }), trip(), s);
  assert.equal(rank([a, b], s)[0].supplier, 'b');
});

test('dedupe keeps the cheapest copy of the same offer', () => {
  const a = price(q({ supplierTotalUsd: 3000, landUsd: 1936 }), trip(), s);
  const b = price(q(), trip(), s);
  const out = dedupe([b, a]);
  assert.equal(out.length, 1);
  assert.equal(out[0].landUsd, 1936);
});

test('fan-out: package search returns packager offers and direct combos, all recorded, all labeled sample', async () => {
  const store = new MemoryStore();
  const svc = new SearchService(buildConnectors({}), store, s);
  const r = await svc.search(trip(), 'test');
  assert.equal(r.errors.length, 0);
  assert.ok(r.options.some(o => o.channel === 'packager'));
  assert.ok(r.options.some(o => o.supplier.includes('+')), 'direct resort + consolidator air combo present');
  assert.ok(r.options.every(o => o.isSample));
  for (let i = 1; i < r.options.length; i++) assert.ok(r.options[i - 1].customerTotalUsd <= r.options[i].customerTotalUsd + s.channelPreference.customerTotalToleranceUsd);
  assert.ok((await store.observations({ destination: 'PUJ' })).length >= r.options.length);
});

test('fan-out: a failing supplier does not break the search', async () => {
  const store = new MemoryStore();
  const svc = new SearchService(buildConnectors({ CONNECTOR_ALG_VAX: 'live' }), store, s);
  const r = await svc.search(trip(), 'test');
  assert.equal(r.errors.length, 1);
  assert.equal(r.errors[0].supplier, 'alg_vax');
  assert.ok(r.options.length > 0);
});

test('flexible search: anchor always shown; flexible saving is same product and >= minimum', async () => {
  const store = new MemoryStore();
  const svc = new SearchService(buildConnectors({}), store, s);
  const r = await flexibleSearch(trip({ flexibility: '7' }), svc, s, new History(store, s), 'test');
  assert.ok(r.bestExact);
  assert.ok(r.searchedDates.length >= 15);
  if (r.bestFlexible) {
    const anchor = Math.min(...r.exact.filter(o => o.product === r.bestFlexible!.product).map(o => o.customerTotalUsd));
    assert.equal(Math.round((anchor - r.bestFlexible.customerTotalUsd) * 100) / 100, r.flexibleSavingUsd);
    assert.ok(r.flexibleSavingUsd! >= s.flexibleDates.minSavingToShowUsd);
    assert.equal(r.bestFlexible.nights, 7);
    assert.ok(r.flexibleChange && r.flexibleChange.length > 0);
  }
});

test('exact search never probes other dates', async () => {
  const store = new MemoryStore();
  const svc = new SearchService(buildConnectors({}), store, s);
  const r = await flexibleSearch(trip(), svc, s, new History(store, s), 'test');
  assert.deepEqual(r.searchedDates, [trip().departDate]);
  assert.equal(r.bestFlexible, undefined);
});

test('history ignores sample prices and gates advice on enough real data', async () => {
  const store = new MemoryStore();
  const h = new History(store, s);
  const base = { observedAt: '', supplier: 'alg_vax', channel: 'packager', origin: 'TPA', destination: 'PUJ', product: 'R', nights: 7, horizonMarginUsd: 100, seasonTags: [] };
  for (let i = 0; i < 40; i++) {
    store.pushObservation({ ...base, id: i, isSample: false, departDate: '2027-05-04', departWeekday: 2, daysBeforeDeparture: i < 20 ? 95 : 20, customerTotalUsd: i < 20 ? 2800 : 3500 });
    store.pushObservation({ ...base, id: 100 + i, isSample: true, departDate: '2027-05-04', departWeekday: 2, daysBeforeDeparture: 95, customerTotalUsd: 1 });
  }
  const lt = await h.leadTimeCurve({ destination: 'PUJ' });
  assert.equal(lt.observations, 40);
  assert.equal(lt.curve[0].medianPerNightUsd, 400);
  assert.match(lt.advice ?? '', /booking early has usually beaten waiting/);
  assert.equal(lt.publicAllowed, false, 'publicClaims gate is off by default');
  const empty = await new History(new MemoryStore(), s).leadTimeCurve({ destination: 'PUJ' });
  assert.equal(empty.enoughData, false);
  assert.equal(empty.advice, null);
});

test('dates and seasons', () => {
  assert.ok(isValidDate('2027-02-28'));
  assert.ok(!isValidDate('2027-02-30'));
  assert.deepEqual(seasonTags('2027-09-10'), ['hurricane_season']);
  assert.ok(seasonTags('2027-03-15').includes('spring_break'));
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(isoWeek('2027-01-04'), 1);
});

test('validation rejects bad trips', () => {
  assert.throws(() => parseTrip({ kind: 'package', destination: 'PUJ', departDate: future(30) }), /origin is required/);
  assert.throws(() => parseTrip({ kind: 'stay', destination: 'PUJ', departDate: future(1) }), /at least 2 days/);
  assert.throws(() => parseTrip({ kind: 'stay', destination: 'Punta', departDate: future(30) }), /3-letter/);
  assert.equal(parseTrip({ kind: 'stay', destination: 'puj', departDate: future(30) }).destination, 'PUJ');
});
