// AGENT TOOLS — RENTALS: the signed-in desk chat over module 63's proposals engine.
// "What's waiting?" returns real proposals from live leases/ledger; a drafted reply is a
// pending proposal — it does NOT send before the person confirms, and confirm sends it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { seedDemo } from '../src/demo.ts';

const ADMIN = 'test-admin-key-0123456789';
const V = '2026-11-29';

test('rentals agent chat: proposals from live data; draft sends only after confirm', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'btk-rent-agent-'));
  const a = createApp({ dbPath: join(dir, 'db'), blobDir: join(dir, 'b'), adminKey: ADMIN });
  await new Promise<void>((r) => a.server.listen(0, r));
  const base = `http://127.0.0.1:${(a.server.address() as AddressInfo).port}/api/v1`;
  const call = async (key: string, m: string, p: string, b?: unknown) => {
    const res = await fetch(base + p, { method: m, headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined });
    return { status: res.status, json: (await res.json()) as any };
  };
  const ok = (r: { status: number; json: any }) => { assert.ok(r.status < 300, `${r.status} ${JSON.stringify(r.json)}`); return r.json; };
  const day = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
  try {
    const { ownerKey: O } = seedDemo(a.db);
    ok(await call(O, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));
    const mf = ok(await call(O, 'POST', '/rentals/properties', { kind: 'multifamily', name: 'Bayshore Flats', address: '100 Bayshore Blvd, Tampa', state: 'FL', units: [{ label: '101', beds: 2, baths: 2, sqft: 980 }, { label: '102', beds: 2, baths: 2, sqft: 980 }] }));
    const u101 = mf.units.find((u: any) => u.label === '101');
    const listing = ok(await call(O, 'POST', `/rentals/units/${u101.id}/listings`, { title: 'Bayshore Flats 101', askingRentCents: 2150_00, availableOn: day(10), pets: 'Cats and dogs under 40 lb', criteria: 'Income at least 3x the rent; no evictions in 5 years; screening with consent.' }));
    const lead = ok(await call(O, 'POST', `/rentals/listings/${listing.id}/leads`, { name: 'Pat Lee', email: 'pat@x.demo', message: 'Is it still available?' }));
    const start = new Date(); start.setUTCDate(1); const startOn = start.toISOString().slice(0, 10);
    const lease = ok(await call(O, 'POST', `/rentals/units/${u101.id}/leases`, { residents: [{ name: 'Sam Cruz', email: 'sam@x.demo' }], startOn, endOn: day(60), rentCents: 2150_00, dueDay: 1, depositCents: 2150_00, depositReceivedOn: day(-1) }));
    ok(await call(O, 'POST', '/rentals/charges/run', { asOf: `${startOn.slice(0, 7)}-02` }));

    // 1) "What's waiting?" — real proposals from the live lease/ledger (open balance) + vacancy.
    const w = ok(await call(O, 'POST', '/rentals/agent/command', { text: "what's waiting?" }));
    assert.ok(w.proposals.some((p: any) => p.kind === 'rent_reminder' && p.leaseId === lease.id && p.balanceCents === 2150_00), `rent reminder from live ledger: ${JSON.stringify(w.proposals)}`);
    assert.match(w.reply, /waiting/);
    assert.equal(w.sent, false);

    // 2) Draft a reply — a pending proposal; the lead thread and the outbox stay untouched.
    const outboxBefore = (a.db.prepare('SELECT COUNT(*) AS n FROM notification_outbox').get() as any).n;
    const d = ok(await call(O, 'POST', '/rentals/agent/command', { text: `draft a reply to lead ${lead.id}: How much is the rent and do you allow dogs?` }));
    assert.ok(d.proposalId); assert.equal(d.needsConfirmation, true); assert.equal(d.sent, false);
    assert.match(d.draft, /\$2,150/); assert.match(d.draft, /Cats and dogs/);
    const leadBefore = a.db.prepare('SELECT json FROM rental_leads WHERE id = ?').get(lead.id) as any;
    assert.ok(!(JSON.parse(leadBefore.json).messages ?? []).some((m: any) => m.via === 'rentals-agent'), 'draft must not be on the thread before confirm');
    assert.equal((a.db.prepare('SELECT COUNT(*) AS n FROM notification_outbox').get() as any).n, outboxBefore, 'nothing sent before confirm');

    // 3) Confirm — now, and only now, it sends: thread entry + outbox attempt recorded.
    const cf = ok(await call(O, 'POST', `/rentals/agent/proposals/${d.proposalId}/confirm`, {}));
    assert.equal(cf.confirmed, true); assert.equal(cf.sent, true);
    const leadAfter = a.db.prepare('SELECT json FROM rental_leads WHERE id = ?').get(lead.id) as any;
    assert.ok((JSON.parse(leadAfter.json).messages ?? []).some((m: any) => m.via === 'rentals-agent'), 'sent reply lands on the lead thread after confirm');
    assert.ok((a.db.prepare('SELECT COUNT(*) AS n FROM notification_outbox').get() as any).n > outboxBefore, 'send attempt recorded in the outbox after confirm');
    // A second confirm is refused — no double send.
    assert.equal((await call(O, 'POST', `/rentals/agent/proposals/${d.proposalId}/confirm`, {})).status, 409);
  } finally { a.server.close(); a.db.close(); }
});
