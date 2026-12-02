// Module 43 — Lender access: public programs, self-serve lender registration,
// and account-key recovery by email / SMS code (Miguel, Dec 2 2026).
// Delivery honesty is tested, not assumed: with no transport configured the
// API must report the code as NOT sent, and registration must not open the
// lender channel (module 39's gate stays shut).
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

async function boot() {
  const dir = mkdtempSync(join(tmpdir(), 'cph-lendaccess-'));
  const a = createApp({ dbPath: join(dir, 'cph.db'), blobDir: join(dir, 'blobs'), adminKey: ADMIN });
  await new Promise<void>((r) => a.server.listen(0, r));
  const base = `http://127.0.0.1:${(a.server.address() as AddressInfo).port}/api/v1`;
  const call = async (key: string | null, method: string, path: string, body?: unknown) => {
    const headers: Record<string, string> = {};
    if (key) headers.authorization = `Bearer ${key}`;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(base + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let json: any = text; try { json = JSON.parse(text); } catch { /* raw */ }
    return { status: res.status, json };
  };
  const ok = (r: { status: number; json: any }, msg = '') => { assert.ok(r.status < 300, `${msg} ${r.status} ${JSON.stringify(r.json)}`); return r.json; };
  seedDemo(a.db);
  const close = async () => { a.server.closeAllConnections(); await new Promise<void>((r) => a.server.close(() => r())); };
  return { a, call, ok, close };
}

const codeFor = (a: any, email: string) => {
  const acct = a.db.prepare('SELECT id FROM accounts WHERE email = ?').get(email.toLowerCase());
  assert.ok(acct, 'account exists');
  const rows = a.db.prepare('SELECT body FROM notification_outbox WHERE to_addr IN (?, (SELECT phone FROM account_phones WHERE account_id = ?)) ORDER BY created_at DESC').all(email.toLowerCase(), acct.id);
  const m = /code is (\d{6})/.exec(rows[0]?.body ?? '');
  assert.ok(m, 'a recovery code was recorded in the outbox');
  return m[1];
};

test('programs are public, carry the five sourced product types, and quote no rate', async () => {
  delete process.env.SMARTLEND_CHANNEL_ENABLED;
  const { call, ok, close } = await boot();
  try {
    const p = ok(await call(null, 'GET', '/lend/programs'));
    assert.deepEqual(p.programs.map((x: any) => x.type), ['ground_up', 'fix_and_flip', 'bridge', 'build_to_rent', 'dscr']);
    assert.equal(p.channelEnabled, false);
    assert.match(p.channelNote, /counsel/);
    const text = JSON.stringify(p);
    assert.ok(!/\b\d+(\.\d+)?\s?%/.test(text.replace(/final 5%/i, '').replace(/5% of/i, '')), 'no rate or leverage percentages are quoted');
    assert.ok(!/85|90/.test(text), 'no LTC figures are presented as product terms');
  } finally { await close(); }
});

test('a lender registers cold, gets a key once, signs in — and the channel stays OFF', async () => {
  delete process.env.SMARTLEND_CHANNEL_ENABLED;
  const { call, ok, close } = await boot();
  try {
    const r = ok(await call(null, 'POST', '/lender/register', { legalName: 'Bay Hard Money LLC', contactName: 'Sam Bay', email: 'desk@bayhm.demo', phone: '+1 (813) 555-0142', states: ['fl', 'GA'] }));
    assert.ok(r.apiKey?.startsWith('cpk_'), 'account key issued once');
    assert.equal(r.channelEnabled, false);
    const me = ok(await call(r.apiKey, 'GET', '/me'));
    assert.equal(me.role, 'lender');
    assert.equal(me.tenant_name, 'Bay Hard Money LLC');
    ok(await call(r.apiKey, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));
    const gated = await call(r.apiKey, 'POST', '/lend/lender/apply', { legalName: 'Bay Hard Money LLC' });
    assert.equal(gated.status, 403);
    assert.equal(gated.json.error, 'channel_disabled');
    const dup = await call(null, 'POST', '/lender/register', { legalName: 'Copycat', contactName: 'X', email: 'desk@bayhm.demo', phone: '8135550142' });
    assert.equal(dup.status, 400, 'duplicate email refused');
    const badPhone = await call(null, 'POST', '/lender/register', { legalName: 'NoPhone Co', contactName: 'Y', email: 'y@nophone.demo', phone: 'call-me' });
    assert.equal(badPhone.status, 400, 'a real phone is required for SMS recovery');
  } finally { await close(); }
});

test('recovery by email: code is honestly not-sent without transport, verify rotates the key', async () => {
  delete process.env.NOTIFY_WEBHOOK_URL; delete process.env.TWILIO_ACCOUNT_SID;
  const { a, call, ok, close } = await boot();
  try {
    const r = ok(await call(null, 'POST', '/lender/register', { legalName: 'Rec Co', contactName: 'Rae', email: 'rae@rec.demo', phone: '8135550100' }));
    const oldKey = r.apiKey;
    const req = ok(await call(null, 'POST', '/auth/recover/request', { email: 'rae@rec.demo', channel: 'email' }));
    assert.equal(req.accepted, true);
    assert.equal(req.delivered, false, 'no transport configured — the code must NOT be reported sent');
    assert.equal(req.delivery, 'queued_no_transport');
    const wrong = await call(null, 'POST', '/auth/recover/verify', { email: 'rae@rec.demo', code: '000000' });
    assert.equal(wrong.status, 400);
    const code = codeFor(a, 'rae@rec.demo');
    const v = ok(await call(null, 'POST', '/auth/recover/verify', { email: 'rae@rec.demo', code }));
    assert.ok(v.apiKey && v.apiKey !== oldKey, 'a NEW key is issued');
    const stale = await call(oldKey, 'GET', '/me');
    assert.equal(stale.status, 401, 'the old key is dead');
    ok(await call(v.apiKey, 'GET', '/me'));
    const reuse = await call(null, 'POST', '/auth/recover/verify', { email: 'rae@rec.demo', code });
    assert.equal(reuse.status, 400, 'a code works once only');
  } finally { await close(); }
});

test('recovery by SMS needs the phone on file; methods endpoint is masked', async () => {
  const { a, call, ok, close } = await boot();
  try {
    const r = ok(await call(null, 'POST', '/lender/register', { legalName: 'Text Co', contactName: 'Tex', email: 'tex@text.demo', phone: '+18135550199' }));
    const methods = ok(await call(null, 'GET', '/auth/recover/methods?email=tex@text.demo'));
    assert.equal(methods.sms, true);
    assert.equal(methods.phoneHint, '•••0199');
    assert.equal(methods.smsTransportConfigured, false);
    const req = ok(await call(null, 'POST', '/auth/recover/request', { email: 'tex@text.demo', channel: 'sms' }));
    assert.equal(req.delivered, false, 'SMS provider not configured — reported, not faked');
    assert.equal(req.phoneHint, '•••0199');
    const code = codeFor(a, 'tex@text.demo');
    const v = ok(await call(null, 'POST', '/auth/recover/verify', { email: 'tex@text.demo', code }));
    assert.ok(v.apiKey !== r.apiKey);
    // An account with no phone on file (admin-created) cannot use SMS recovery.
    const t2 = ok(await call(ADMIN, 'POST', '/admin/tenants', { name: 'No Phone Lender', kind: 'lender', ownerEmail: 'np@nophone.demo' }));
    assert.ok(t2.owner.apiKey);
    const noPhone = await call(null, 'POST', '/auth/recover/request', { email: 'np@nophone.demo', channel: 'sms' });
    assert.equal(noPhone.status, 400);
    assert.match(noPhone.json.error, /No phone number is on file/);
    const ghost = ok(await call(null, 'POST', '/auth/recover/request', { email: 'ghost@nowhere.demo', channel: 'email' }));
    assert.equal(ghost.accepted, true);
    assert.equal(ghost.delivery, 'no_match');
  } finally { await close(); }
});
