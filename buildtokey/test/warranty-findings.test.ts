// 44 — Warranty findings (best-package merge): the double-booking guard, the
// dispute path, and the rule that completed work is verified or disputed —
// never cancelled. Restores the coverage named in the Dec 3 comparison
// (warranty-best-comparison-2026-12-03.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { seedDemo } from '../src/demo.ts';
import { jpegWithExif } from '../src/testkit/jpeg.ts';

const ADMIN = 'test-admin-key-0123456789';
const V = '2026-11-29';

test('44 warranty findings: window guard, dispute path, no cancelling completed work', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'btk-findings-'));
  const a = createApp({ dbPath: join(dir, 'buildtokey.db'), blobDir: join(dir, 'blobs'), adminKey: ADMIN });
  await new Promise<void>((r) => a.server.listen(0, r));
  const base = `http://127.0.0.1:${(a.server.address() as AddressInfo).port}/api/v1`;
  const call = async (key: string | null, method: string, path: string, body?: unknown, raw?: { data: Buffer; type: string; headers?: Record<string, string> }) => {
    const headers: Record<string, string> = {};
    if (key) headers.authorization = `Bearer ${key}`;
    let payload: any;
    if (raw) { headers['content-type'] = raw.type; Object.assign(headers, raw.headers ?? {}); payload = raw.data; }
    else if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    const res = await fetch(base + path, { method, headers, body: payload });
    const text = await res.text();
    let json: any = text; try { json = JSON.parse(text); } catch { /* raw */ }
    return { status: res.status, json };
  };
  const ok = (r: { status: number; json: any }, msg = '') => { assert.ok(r.status < 300, `${msg} ${r.status} ${JSON.stringify(r.json)}`); return r.json; };
  const agree = async (key: string) => ok(await call(key, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));
  const events = async (key: string, homeId: string) => ok(await call(key, 'GET', `/homes/${homeId}`)).events.map((e: any) => e.type);

  try {
    const { ownerKey: O } = seedDemo(a.db);
    const LOT = { lat: 27.9378, lon: -82.5136 };
    { const r: any = a.db.prepare("SELECT json FROM parcels WHERE id = 'p-a'").get(); const j = JSON.parse(r.json); j.centroid = LOT; a.db.prepare("UPDATE parcels SET json = ? WHERE id = 'p-a'").run(JSON.stringify(j)); }
    await agree(O);
    const p = ok(await call(O, 'POST', '/projects', { budgetCents: 100_000_000, area: 'south-tampa', contact: { name: 'Buyer', email: 'b@x.com', phone: '1' } }));
    const pid = p.project.id;
    ok(await call(O, 'POST', `/projects/${pid}/select`, { parcelId: 'p-a' }));
    ok(await call(O, 'POST', `/projects/${pid}/select`, { planId: 'pl-1' }));
    ok(await call(O, 'POST', `/projects/${pid}/configure`, { category: 'stairs', itemId: 'stairs-regular', confirm: true }));
    ok(await call(O, 'POST', '/prices', { kind: 'plan', id: 'pl-1', priceCents: 60_000_000, specSheetRef: 'TEST spec' }));
    ok(await call(O, 'POST', `/projects/${pid}/structure`, { system: 'stick_built' }));
    const homeId = ok(await call(O, 'POST', `/projects/${pid}/approve`, {})).homeRecordId;
    const ho = ok(await call(O, 'POST', '/accounts', { email: 'buyer@home.demo', role: 'homeowner' }));
    await agree(ho.apiKey);
    ok(await call(O, 'POST', `/homes/${homeId}/owner`, { accountId: ho.id }));
    ok(await call(O, 'POST', `/homes/${homeId}/service-program/preload`, { closingDate: '2026-06-01' }));

    const hv = ok(await call(ADMIN, 'POST', '/admin/tenants', { name: 'Cool Air Pros', kind: 'vendor', ownerEmail: 'hvac@x.demo' }));
    await agree(hv.owner.apiKey);
    ok(await call(hv.owner.apiKey, 'PUT', '/vendor/profile', { services: ['maintenance_hvac', 'maintenance_plumbing'], areas: [], licenses: [] }));
    ok(await call(ADMIN, 'PUT', `/admin/vendors/${hv.tenantId}/contract`, { royaltyBps: 3333, contractRef: 'TEST service contract — one third', payoutAccountRef: 'acct_hvac' }));

    const dispatchedClaim = async (desc: string) => {
      const tk = ok(await call(ho.apiKey, 'POST', `/homes/${homeId}/warranty-tickets`, { category: 'hvac', description: desc }));
      ok(await call(O, 'POST', `/warranty-tickets/${tk.id}/decision`, { decision: 'approved' }));
      ok(await call(O, 'POST', `/warranty-tickets/${tk.id}/dispatch`, { vendorTenantId: hv.tenantId }));
      return tk;
    };

    let visitId = '';
    let claimOneId = '';
    await t.test('double-booking guard: the same trade cannot hold two overlapping windows', async () => {
      const a1 = await dispatchedClaim('Claim one — first booking');
      claimOneId = a1.id;
      const v1 = ok(await call(O, 'POST', `/warranty-tickets/${a1.id}/visits`, { windowStart: '2030-12-10T09:00', windowEnd: '2030-12-10T12:00' }));
      visitId = v1.id;
      const a2 = await dispatchedClaim('Claim two — overlapping booking');
      const clash = await call(O, 'POST', `/warranty-tickets/${a2.id}/visits`, { windowStart: '2030-12-10T11:00', windowEnd: '2030-12-10T13:00' });
      assert.equal(clash.status, 409, 'an overlapping window for the same trade is refused');
      const fine = ok(await call(O, 'POST', `/warranty-tickets/${a2.id}/visits`, { windowStart: '2030-12-10T13:00', windowEnd: '2030-12-10T15:00' }));
      assert.equal(fine.status, 'booked', 'a non-overlapping window books normally');
    });

    await t.test('completed work is verified or disputed — it cannot be cancelled', async () => {
      ok(await call(hv.owner.apiKey, 'POST', `/warranty-visits/${visitId}/remind`, {}));
      ok(await call(hv.owner.apiKey, 'POST', `/warranty-visits/${visitId}/on-my-way`, {}));
      ok(await call(hv.owner.apiKey, 'POST', `/warranty-visits/${visitId}/start`, {}));
      const ev = ok(await call(hv.owner.apiKey, 'POST', '/files', undefined, { data: jpegWithExif({ lat: LOT.lat + 0.0002, lon: LOT.lon, gpsUtc: '2030-12-10T10:30:00Z', salt: 'findings' }), type: 'image/jpeg', headers: { 'x-file-name': 'fixed.jpg' } }));
      const done = ok(await call(hv.owner.apiKey, 'POST', `/warranty-visits/${visitId}/complete`, { evidenceSha256: [ev.sha256], note: 'Contactor replaced' }));
      assert.equal(done.status, 'awaiting_verification');
      assert.equal((await call(hv.owner.apiKey, 'POST', `/warranty-visits/${visitId}/cancel`, { reason: 'Changed our mind' })).status, 409, 'the trade cannot cancel completed work');
      assert.equal((await call(O, 'POST', `/warranty-visits/${visitId}/cancel`, { reason: 'Changed our mind' })).status, 409, 'the builder cannot cancel completed work either');
    });

    await t.test('dispute path: the homeowner disputes, the claim re-queues at the head', async () => {
      assert.equal((await call(O, 'POST', `/warranty-visits/${visitId}/dispute`, { reason: 'Builder trying' })).status, 403, 'the dispute is the homeowner’s step');
      const d = ok(await call(ho.apiKey, 'POST', `/warranty-visits/${visitId}/dispute`, { reason: 'Still blowing warm air' }));
      assert.equal(d.status, 'disputed');
      assert.ok((await events(O, homeId)).includes('visit_disputed'), 'the dispute is a Home Record event');
      const queue = ok(await call(O, 'GET', '/warranty/waiting-queue'));
      assert.equal(queue.queue[0].rebookFirst, true, 'the disputed claim stands first for a return visit');
      assert.equal(queue.queue[0].ticketId, claimOneId, 'the head of the queue is the disputed claim');
    });
  } finally {
    a.server.close();
  }
});
