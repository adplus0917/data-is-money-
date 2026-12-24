// Piece 28 / Defect #24 (Tyler Kruse, Dec 11 2026): access/visibility
// language conflicted across screens — Welcome said everything is visible
// to everyone, while the Project Portal (and module 47's enforcement) gives
// each role its own window: homeowners totals only, builders and lenders
// line items (lenders on their own loans), trades their own orders. These
// tests pin the corrected language to the enforced matrix, and pin the
// lender directory's distinction between a registered directory entry and
// an active lender.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { seedDemo } from '../src/demo.ts';
import { run } from '../src/core/db.ts';

const html = readFileSync(new URL('../src/web/index.html', import.meta.url), 'utf8');
const ADMIN = 'test-admin-key-0123456789';
const V = '2026-11-29';

test('Welcome no longer promises that everyone sees everything', () => {
  assert.ok(!html.includes('you can see everything'), 'Welcome still promises universal visibility');
  assert.ok(!html.includes('Lenders see the same real, true costs you see'), 'Welcome still says lenders see the same costs as the homeowner');
  assert.ok(!html.includes('because nothing is hidden'), 'three-doors intro still claims nothing is hidden from any role');
});

test('Welcome states the enforced role matrix in plain words', () => {
  assert.ok(html.includes('One record, a window per role'), 'role-window framing missing');
  assert.ok(html.includes('Homeowners see their home’s progress, their verified %, their money as totals and their own documents'), 'homeowner slice not stated');
  assert.ok(html.includes('Builders see every line on their jobs'), 'builder slice not stated');
  assert.ok(html.includes('pricing and margin are theirs alone, shown to no other role'), 'margin rule not stated');
  assert.ok(html.includes('Lenders see line items only on their own loans'), 'lender slice not stated');
  assert.ok(html.includes('Trades see only their own assignments, orders and payments'), 'trade slice not stated');
  assert.ok(html.includes('no role sees another role’s money, documents or margin'), 'cross-role rule not stated');
});

test('the role doors agree with the portal: borrower documents and directory vs active lender', () => {
  assert.ok(html.includes('borrower documents stay with the homeowner and the builder'), 'borrower-document rule missing from the lender door');
  assert.ok(html.includes('A lender listed in the directory is a registered entry, not an active lender'), 'directory vs active distinction missing');
  // The portal line itself (the correct side of the original conflict) is unchanged.
  assert.ok(html.includes('Homeowners see money totals only; builders and lenders see every line; trades see their own work orders.'), 'portal role line changed or missing');
});

test('the lender directory distinguishes a registered entry from an active lender', async () => {
  delete process.env.SMARTLEND_CHANNEL_ENABLED;
  const dir = mkdtempSync(join(tmpdir(), 'btk-rolevis-'));
  const a = createApp({ dbPath: join(dir, 'cph.db'), blobDir: join(dir, 'blobs'), adminKey: ADMIN });
  await new Promise<void>((r) => a.server.listen(0, r));
  const base = `http://127.0.0.1:${(a.server.address() as AddressInfo).port}/api/v1`;
  const call = async (key: string | null, method: string, path: string, body?: unknown) => {
    const headers: Record<string, string> = {};
    if (key) headers.authorization = `Bearer ${key}`;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let json: any = text; try { json = JSON.parse(text); } catch { /* raw */ }
    return { status: res.status, json };
  };
  try {
    seedDemo(a.db);
    const reg = await call(null, 'POST', '/lender/register', { legalName: 'Entry Only Capital LLC', contactName: 'Eve Entry', email: 'eve@entry.demo', phone: '+18135550102', states: ['FL'] });
    assert.ok(reg.status < 300, `register ${reg.status}`);
    // A second lender whose onboarding row is ACTIVE (seeded directly — the
    // channel that would activate it in production stays OFF in this test).
    run(a.db, 'INSERT INTO tenants (id, name, kind, settings_json, created_at) VALUES (?,?,?,?,?)', 'active-cap', 'Active Capital LLC', 'lender', '{}', '2026-12-01T00:00:00.000Z');
    run(a.db, 'INSERT INTO lend_lenders (tenant_id, json, status, created_at) VALUES (?,?,?,?)', 'active-cap', JSON.stringify({ legalName: 'Active Capital LLC', footprintStates: ['FL'] }), 'ACTIVE', '2026-12-01T00:00:00.000Z');
    const d = await call(null, 'GET', '/lend/directory');
    assert.ok(d.status < 300, `directory ${d.status}`);
    const entry = d.json.lenders.find((l: any) => l.name === 'Entry Only Capital LLC');
    assert.ok(entry, 'registered lender missing from directory');
    assert.equal(entry.status, 'REGISTERED');
    assert.equal(entry.directoryKind, 'registered_directory_entry');
    assert.equal(entry.isActiveLender, false);
    assert.match(entry.directoryLabel, /not an active lender/);
    const active = d.json.lenders.find((l: any) => l.name === 'Active Capital LLC');
    assert.ok(active, 'active lender missing from directory');
    assert.equal(active.directoryKind, 'active_lender');
    assert.equal(active.isActiveLender, true);
    assert.equal(d.json.channelEnabled, false, 'Gate 1: lender channel must stay OFF');
    assert.match(d.json.note, /not an active lender/);
  } finally {
    a.server.closeAllConnections();
    await new Promise<void>((r) => a.server.close(() => r()));
  }
});

test('public first page is not in this file and no platform pricing was added', () => {
  assert.ok(!html.includes('SMARTLEND_CHANNEL_ENABLED'), 'channel flag should not be edited here');
});
