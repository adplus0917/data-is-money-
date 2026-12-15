// The other side of the fence — piece 7: HOMEOWNER SELECTIONS + HOMEOWNER
// VPO CONFIRMATION (other-side-design.md §3.4). My Selections as a read
// projection of the ONE lot record (status selected → ordered → installed
// via builder-side writes naming the human; price effect as recorded by
// the builder — never a platform price), and a selection change after the
// Anchor freeze as a Variance: builder proposes a homeowner VPO, the
// homeowner reads its price effect + the new Selling Budget total BEFORE
// confirming, and confirms in the portal only — receipt-class, bound to
// the lot's homeowner account, final, decline needs a reason. A pending
// VPO moves no Selling Budget projection; an accepted one does. A stage
// verified complete locks its selections.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { seedDemo } from '../src/demo.ts';
import { run } from '../src/core/db.ts';
import { createAccount } from '../src/modules/08-accounts.ts';
import { getLot, saveLot } from '../src/spine/store.ts';

const ADMIN = 'test-admin-key-0123456789';
const V = '2026-11-29';
const PIN = { lat: 27.9506, lon: -82.4572 };

async function boot() {
  const dir = mkdtempSync(join(tmpdir(), 'cph-otherside-selections-'));
  const a = createApp({ dbPath: join(dir, 'cph.db'), blobDir: join(dir, 'blobs'), adminKey: ADMIN });
  await new Promise<void>((r) => a.server.listen(0, r));
  const base = `http://127.0.0.1:${(a.server.address() as AddressInfo).port}/api/v1`;
  const call = async (key: string | null, method: string, path: string, body?: unknown) => {
    const headers: Record<string, string> = {};
    if (key) headers.authorization = `Bearer ${key}`;
    let payload: any;
    if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    const res = await fetch(base + path, { method, headers, body: payload });
    const text = await res.text();
    let json: any = text; try { json = JSON.parse(text); } catch { /* raw */ }
    return { status: res.status, json };
  };
  const ok = (r: { status: number; json: any }, msg = '') => { assert.ok(r.status < 300, `${msg} ${r.status} ${JSON.stringify(r.json)}`); return r.json; };
  const agree = async (key: string) => ok(await call(key, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));
  return { a, call, ok, agree, close: () => a.server.close() };
}

test('other side, piece 7: homeowner selections + homeowner VPO confirmation — Selling Budget shown before confirm, portal-only, bound homeowner, stage lock', async (t) => {
  const s = await boot(); t.after(() => s.close());
  const { ownerKey: O } = seedDemo(s.a.db);
  await s.agree(O);
  run(s.a.db, 'INSERT INTO tenants (id, name, kind, settings_json, created_at) VALUES (?,?,?,?,?)', 'tile-co', 'Tile Co', 'sub', '{}', '2026-12-01T00:00:00.000Z');
  const tiler = createAccount(s.a.db, 'tile-co', 'tim@tile.demo', 'Tim Tiler', 'sub'); await s.agree(tiler.apiKey);
  const ho = s.ok(await s.call(O, 'POST', '/accounts', { email: 'sel@home.demo', role: 'homeowner', name: 'Harriet Homeowner' }));
  await s.agree(ho.apiKey);
  const stranger = s.ok(await s.call(O, 'POST', '/accounts', { email: 'sel-stranger@home.demo', role: 'homeowner', name: 'Sam Stranger' }));
  await s.agree(stranger.apiKey);

  const pid = s.ok(await s.call(O, 'POST', '/projects', { budgetCents: 100_000_000, area: 'south-tampa', contact: { name: 'Buyer', email: 'b@x.com', phone: '1' } })).project.id;
  const lotId = s.ok(await s.call(O, 'GET', `/projects/${pid}/spine`)).lot.id;
  const lot0 = getLot(s.a.db, lotId)!; (lot0 as any).accountId = ho.id; saveLot(s.a.db, lot0);

  // The Selling Budget of record: the builder's own selling-generation
  // ledger lines (every dollar names its source document).
  s.ok(await s.call(O, 'POST', `/spine/lots/${lotId}/ledger`, { costCode: { major: '09', minor: 'finishes' }, generation: 'selling', bucket: 'base', amountCents: 40_000_000, sourceDocument: 'selling-budget:v1' }));

  // --- My Selections: builder records, status moves forward by name ---
  const sel = s.ok(await s.call(O, 'POST', `/spine/lots/${lotId}/selections`, { name: 'Quartz waterfall island', category: 'countertops', taskKey: 'finishes', priceEffectCents: 850_000, recordedBy: 'Builder Bob' })).selection;
  assert.equal(sel.status, 'selected');
  assert.equal(sel.priceEffectCents, 850_000, 'price effect is the builder-recorded number');
  const tileSel = s.ok(await s.call(O, 'POST', `/spine/lots/${lotId}/selections`, { name: 'Porcelain tile — matte', category: 'tile', taskKey: 'tile', priceEffectCents: 320_000, recordedBy: 'Builder Bob' })).selection;
  assert.ok((await s.call(tiler.apiKey, 'POST', `/spine/lots/${lotId}/selections`, { name: 'X', category: 'tile', taskKey: 'tile', priceEffectCents: 1, recordedBy: 'Tim Tiler' })).status >= 400, 'a sub recorded a selection');

  const ordered = s.ok(await s.call(O, 'POST', `/spine/lots/${lotId}/selections/${sel.id}/status`, { status: 'ordered', changedBy: 'Builder Bob' })).selection;
  assert.equal(ordered.status, 'ordered'); assert.equal(ordered.statusBy, 'Builder Bob');
  assert.equal((await s.call(O, 'POST', `/spine/lots/${lotId}/selections/${sel.id}/status`, { status: 'ordered', changedBy: 'Builder Bob' })).status, 409, 'a non-forward status move was recorded');
  s.ok(await s.call(O, 'POST', `/spine/lots/${lotId}/selections/${sel.id}/status`, { status: 'installed', changedBy: 'Builder Bob' }));

  // The homeowner reads My Selections; a stranger homeowner gets 404.
  const view = s.ok(await s.call(ho.apiKey, 'GET', `/spine/lots/${lotId}/selections`));
  assert.equal(view.sellingBudgetCents, 40_000_000);
  assert.equal(view.selections.length, 2);
  const vs = view.selections.find((x: any) => x.selectionId === sel.id);
  assert.equal(vs.status, 'installed'); assert.equal(vs.category, 'countertops'); assert.equal(vs.priceEffectCents, 850_000);
  assert.equal(vs.locked, false);
  assert.equal((await s.call(stranger.apiKey, 'GET', `/spine/lots/${lotId}/selections`)).status, 404, 'a stranger homeowner read My Selections');

  // --- Homeowner VPO: proposed with its effect + new total up front ---
  const proposed = s.ok(await s.call(O, 'POST', `/spine/lots/${lotId}/homeowner-vpos`, { selectionId: sel.id, label: 'Upgrade to quartzite island', amountCents: 234_000 }));
  const vpo = proposed.vpo;
  assert.equal(vpo.state, 'pending');
  assert.equal(proposed.detail.priceEffectCents, 234_000);
  assert.equal(proposed.detail.baseSellingBudgetCents, 40_000_000);
  assert.equal(proposed.detail.newSellingBudgetCents, 40_234_000, 'the new Selling Budget total is computed at proposal');

  // An unaccepted VPO does NOT change the Selling Budget projection.
  const before = s.ok(await s.call(ho.apiKey, 'GET', `/spine/lots/${lotId}/selections`));
  assert.equal(before.sellingBudgetCents, 40_000_000, 'a pending VPO moved the Selling Budget projection');

  // BEFORE confirming, the homeowner reads the pending VPO with its effect.
  const read = s.ok(await s.call(ho.apiKey, 'GET', `/spine/homeowner-vpos/${vpo.id}`));
  assert.equal(read.detail.priceEffectCents, 234_000);
  assert.equal(read.detail.newSellingBudgetCents, 40_234_000);
  assert.equal(read.detail.currentSellingBudgetCents, 40_000_000);

  // --- Confirmation discipline: portal only, bound homeowner only ---
  const sms = await s.call(ho.apiKey, 'POST', `/spine/homeowner-vpos/${vpo.id}/receipt`, { action: 'accept', confirmedBy: 'Harriet Homeowner', channel: 'sms' });
  assert.ok(sms.status >= 400 && JSON.stringify(sms.json).includes('receipts_portal_only'), 'a non-portal confirmation was not refused receipts_portal_only');
  assert.equal((await s.call(stranger.apiKey, 'POST', `/spine/homeowner-vpos/${vpo.id}/receipt`, { action: 'accept', confirmedBy: 'Sam Stranger' })).status, 404, 'a different homeowner confirmed the VPO');
  assert.equal((await s.call(tiler.apiKey, 'POST', `/spine/homeowner-vpos/${vpo.id}/receipt`, { action: 'accept', confirmedBy: 'Tim Tiler' })).status, 404, 'a sub confirmed the VPO');
  assert.equal((await s.call(O, 'POST', `/spine/homeowner-vpos/${vpo.id}/receipt`, { action: 'accept', confirmedBy: 'Builder Bob' })).status, 404, 'the builder confirmed the homeowner VPO');

  // Decline without a reason is refused; the VPO stays pending.
  assert.equal((await s.call(ho.apiKey, 'POST', `/spine/homeowner-vpos/${vpo.id}/receipt`, { action: 'decline', confirmedBy: 'Harriet Homeowner' })).status, 400, 'a decline with no reason was accepted');

  // The homeowner confirms in the portal; the response returns the effect.
  const confirmed = s.ok(await s.call(ho.apiKey, 'POST', `/spine/homeowner-vpos/${vpo.id}/receipt`, { action: 'accept', confirmedBy: 'Harriet Homeowner' }));
  assert.equal(confirmed.vpo.state, 'accepted');
  assert.equal(confirmed.vpo.receiptBy, 'Harriet Homeowner');
  assert.equal(confirmed.detail.priceEffectCents, 234_000);
  assert.equal(confirmed.detail.newSellingBudgetCents, 40_234_000);

  // An accepted VPO DOES change the Selling Budget projection.
  const after = s.ok(await s.call(ho.apiKey, 'GET', `/spine/lots/${lotId}/selections`));
  assert.equal(after.sellingBudgetCents, 40_234_000, 'an accepted VPO did not move the Selling Budget projection');

  // Accept/decline are final: a second response is a 409.
  assert.equal((await s.call(ho.apiKey, 'POST', `/spine/homeowner-vpos/${vpo.id}/receipt`, { action: 'accept', confirmedBy: 'Harriet Homeowner' })).status, 409, 'a second confirmation was accepted');
  assert.equal((await s.call(ho.apiKey, 'POST', `/spine/homeowner-vpos/${vpo.id}/receipt`, { action: 'decline', confirmedBy: 'Harriet Homeowner', reason: 'changed my mind' })).status, 409, 'a post-accept decline was accepted');

  // A declined VPO (with reason) is final too and moves no budget.
  const vpo2 = s.ok(await s.call(O, 'POST', `/spine/lots/${lotId}/homeowner-vpos`, { selectionId: sel.id, label: 'Add waterfall edge', amountCents: 95_000 })).vpo;
  const declined = s.ok(await s.call(ho.apiKey, 'POST', `/spine/homeowner-vpos/${vpo2.id}/receipt`, { action: 'decline', confirmedBy: 'Harriet Homeowner', reason: 'Keeping the original edge' }));
  assert.equal(declined.vpo.state, 'declined'); assert.equal(declined.vpo.declineReason, 'Keeping the original edge');
  assert.equal(s.ok(await s.call(ho.apiKey, 'GET', `/spine/lots/${lotId}/selections`)).sellingBudgetCents, 40_234_000, 'a declined VPO moved the Selling Budget projection');

  // --- Stage lock: the tile stage verifies complete → its selections lock ---
  const lot1 = getLot(s.a.db, lotId)!;
  (lot1 as any).verified = { ...(lot1.verified ?? {}), tile: { stage: 'tile', pct: 100, evidenceRefs: ['sha:tile-done'], flags: [], updatedAt: '2026-12-02T00:00:00.000Z' } };
  saveLot(s.a.db, lot1);
  const lockedView = s.ok(await s.call(ho.apiKey, 'GET', `/spine/lots/${lotId}/selections`));
  assert.equal(lockedView.selections.find((x: any) => x.selectionId === tileSel.id).locked, true, 'the verified-complete stage selection does not show locked');
  const locked = await s.call(O, 'POST', `/spine/lots/${lotId}/homeowner-vpos`, { selectionId: tileSel.id, label: 'Swap tile to marble', amountCents: 410_000 });
  assert.equal(locked.status, 409, 'a VPO against a locked-stage selection was proposed');
  assert.match(JSON.stringify(locked.json), /selection_locked/, 'the refusal does not name the lock');
  assert.match(JSON.stringify(locked.json), /verified complete/, 'the refusal does not say the stage is verified complete');
  // The unlocked-stage selection still accepts a VPO.
  s.ok(await s.call(O, 'POST', `/spine/lots/${lotId}/homeowner-vpos`, { selectionId: sel.id, label: 'Add under-counter lighting', amountCents: 60_000 }));

  // Verified % was written only by the direct record setup above — no
  // selection/VPO action in this piece writes one (checked via the chain:
  // no 'verified' events at all in this test's flow).
  const spine = s.ok(await s.call(O, 'GET', `/projects/${pid}/spine`));
  assert.equal(spine.events.filter((e: any) => e.type === 'verified').length, 0, 'a selection/VPO action wrote a verified % — only 23 may verify');
  assert.ok(spine.events.some((e: any) => e.type === 'homeowner_selection_recorded' && e.selectionId === sel.id));
  assert.equal(spine.events.filter((e: any) => e.type === 'homeowner_selection_status_changed').length, 2);
  assert.equal(spine.events.filter((e: any) => e.type === 'homeowner_vpo_proposed').length, 3);
  assert.equal(spine.events.filter((e: any) => e.type === 'homeowner_vpo_receipt').length, 2);
  const receiptEvents = spine.events.filter((e: any) => e.type === 'homeowner_vpo_receipt');
  assert.deepEqual(receiptEvents.map((e: any) => e.state).sort(), ['accepted', 'declined']);
  void PIN;
});
