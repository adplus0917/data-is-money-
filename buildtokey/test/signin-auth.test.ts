// Sign-in doors (Dec 2 2026 redesign): the /app sign-in page renders the
// corporate split screen with TWO doors (Sign in / New customer) and a
// "Forgot your login?" link; registration is self-serve for builder and
// household accounts; forgot-login queues a one-time recovery link to the
// email on the account through the platform outbox, and the link exchanges
// for a NEW account key while the old key dies.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Script } from 'node:vm';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { one } from '../src/core/db.ts';
import { setSmsProvider } from '../src/core/sms.ts';

const ADMIN = 'test-admin-key-0123456789';

async function boot(dir: string) {
  const a = createApp({ dbPath: join(dir, 'cph.db'), blobDir: join(dir, 'blobs'), adminKey: ADMIN });
  await new Promise<void>((r) => a.server.listen(0, r));
  const origin = `http://127.0.0.1:${(a.server.address() as AddressInfo).port}`;
  const base = origin + '/api/v1';
  const call = async (key: string | null, method: string, path: string, body?: unknown) => {
    const headers: Record<string, string> = {};
    if (key) headers.authorization = `Bearer ${key}`;
    let payload: any;
    if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    const res = await fetch(base + path, { method, headers, body: payload });
    const text = await res.text();
    let json: any = text;
    try { json = JSON.parse(text); } catch { /* raw */ }
    return { status: res.status, json };
  };
  return { ...a, call, origin };
}

test('sign-in page: branded split screen, two doors, forgot link, script parses', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cph-signin-'));
  const s = await boot(dir);
  t.after(() => { s.server.closeAllConnections?.(); s.server.close(); });
  const res = await fetch(s.origin + '/app');
  assert.equal(res.status, 200);
  const html = await res.text();
  for (const needle of ['COASTAL POINTE HOMES', 'CPH Platform', 'auth-visual', 'New customer', 'Forgot your login?', 'id="registerForm"', 'id="forgotForm"', 'id="forgotSmsForm"', 'Text me a link', 'id="rg-phone"', 'id="loginForm"']) {
    assert.ok(html.includes(needle), `sign-in page is missing: ${needle}`);
  }
  const script = html.split('<script>')[1]?.split('</script>')[0] ?? '';
  assert.ok(script.length > 1000, 'app script block found');
  new Script(script); // throws on any parse error — the blank-page failure mode
});

test('new customer door: self-serve register issues a working account key, once', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cph-signin-'));
  const s = await boot(dir);
  t.after(() => { s.server.closeAllConnections?.(); s.server.close(); });
  const r = await s.call(null, 'POST', '/auth/register', { name: 'Pat Builder', email: 'pat@example.com', tenantName: 'Pat Homes LLC', kind: 'builder' });
  assert.ok(r.status < 300, JSON.stringify(r.json));
  assert.match(r.json.owner.apiKey, /^cpk_[0-9a-f]{48}$/);
  const me = await s.call(r.json.owner.apiKey, 'GET', '/me');
  assert.equal(me.status, 200);
  assert.equal(me.json.email, 'pat@example.com');
  const dup = await s.call(null, 'POST', '/auth/register', { name: 'Pat Again', email: 'pat@example.com', tenantName: 'Other LLC', kind: 'builder' });
  assert.equal(dup.status, 400, 'duplicate email refused');
  const trade = await s.call(null, 'POST', '/auth/register', { name: 'Len Lender', email: 'len@example.com', tenantName: 'Len Capital', kind: 'lender' });
  assert.equal(trade.status, 400, 'lender accounts are not self-serve');
});

test('forgot your login: recovery link is emailed via the outbox and swaps the key', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cph-signin-'));
  const s = await boot(dir);
  t.after(() => { s.server.closeAllConnections?.(); s.server.close(); });
  const reg = await s.call(null, 'POST', '/auth/register', { name: 'Sam Owner', email: 'sam@example.com', tenantName: 'Sam Household', kind: 'household' });
  const oldKey = reg.json.owner.apiKey;

  const f = await s.call(null, 'POST', '/auth/forgot-login', { email: 'sam@example.com' });
  assert.ok(f.status < 300, JSON.stringify(f.json));
  assert.equal(f.json.ok, true);
  const msg = one(s.db, "SELECT to_addr, subject, body, status FROM outbox WHERE kind = 'login_recovery' AND to_addr = 'sam@example.com'");
  assert.ok(msg, 'recovery message queued in the outbox');
  assert.equal(msg.status, 'queued');
  const token = /#recover=(\S+)/.exec(msg.body)?.[1];
  assert.ok(token, 'recovery link carries the token');

  const rec = await s.call(null, 'POST', '/auth/recover', { token });
  assert.ok(rec.status < 300, JSON.stringify(rec.json));
  assert.match(rec.json.apiKey, /^cpk_[0-9a-f]{48}$/);
  assert.notEqual(rec.json.apiKey, oldKey);
  assert.equal((await s.call(oldKey, 'GET', '/me')).status, 401, 'old key dies at recovery');
  assert.equal((await s.call(rec.json.apiKey, 'GET', '/me')).status, 200, 'new key signs in');
  assert.equal((await s.call(null, 'POST', '/auth/recover', { token })).status, 400, 'recovery link works once only');

  // Unknown email: same generic answer, and nothing is queued for it.
  const g = await s.call(null, 'POST', '/auth/forgot-login', { email: 'nobody@example.com' });
  assert.ok(g.status < 300, JSON.stringify(g.json));
  assert.equal(g.json.ok, true);
  assert.equal(one(s.db, "SELECT 1 AS x FROM outbox WHERE to_addr = 'nobody@example.com'"), undefined);
});

test('forgot by text, NO SMS provider configured: honest failed record, token still recovers', async (t) => {
  const saved = { sid: process.env.CP_SMS_TWILIO_SID, tok: process.env.CP_SMS_TWILIO_TOKEN, from: process.env.CP_SMS_FROM };
  delete process.env.CP_SMS_TWILIO_SID; delete process.env.CP_SMS_TWILIO_TOKEN; delete process.env.CP_SMS_FROM;
  t.after(() => { if (saved.sid) process.env.CP_SMS_TWILIO_SID = saved.sid; if (saved.tok) process.env.CP_SMS_TWILIO_TOKEN = saved.tok; if (saved.from) process.env.CP_SMS_FROM = saved.from; });
  const dir = mkdtempSync(join(tmpdir(), 'cph-signin-'));
  const s = await boot(dir);
  t.after(() => { s.server.closeAllConnections?.(); s.server.close(); });
  const reg = await s.call(null, 'POST', '/auth/register', { name: 'Tex Ter', email: 'tex@example.com', phone: '(813) 555-0142', tenantName: 'Tex Household', kind: 'household' });
  assert.ok(reg.status < 300, JSON.stringify(reg.json));
  assert.equal(one(s.db, "SELECT phone FROM accounts WHERE email = 'tex@example.com'")?.phone, '+18135550142', 'phone stored normalized');

  const f = await s.call(null, 'POST', '/auth/forgot-login', { phone: '813-555-0142' });
  assert.ok(f.status < 300, JSON.stringify(f.json));
  assert.equal(f.json.ok, true);
  const msg = one(s.db, "SELECT to_addr, body, status, error FROM outbox WHERE kind = 'login_recovery_sms' AND to_addr = '+18135550142'");
  assert.ok(msg, 'SMS attempt recorded in the outbox');
  assert.equal(msg.status, 'failed', 'no provider configured — the record must NOT claim sent');
  assert.match(msg.error, /No SMS provider configured/);
  const token = /#recover=(\S+)/.exec(msg.body)?.[1];
  assert.ok(token, 'the text body carries the recovery link');
  const rec = await s.call(null, 'POST', '/auth/recover', { token });
  assert.ok(rec.status < 300, JSON.stringify(rec.json));
  assert.equal((await s.call(reg.json.owner.apiKey, 'GET', '/me')).status, 401, 'old key dies at recovery');
  assert.equal((await s.call(rec.json.apiKey, 'GET', '/me')).status, 200, 'new key signs in');

  const g = await s.call(null, 'POST', '/auth/forgot-login', { phone: '+1 212 555 0199' });
  assert.equal(g.json.ok, true, 'unknown number gets the same generic answer');
  assert.equal(one(s.db, "SELECT 1 AS x FROM outbox WHERE to_addr = '+12125550199'"), undefined);
});

test('forgot by text WITH a provider plugged in: the text is sent and recorded sent', async (t) => {
  const sentTo: Array<{ to: string; body: string }> = [];
  setSmsProvider({ name: 'test-double', send: async (m) => { sentTo.push(m); return { reference: 'SM-test-1' }; } });
  t.after(() => setSmsProvider(null));
  const dir = mkdtempSync(join(tmpdir(), 'cph-signin-'));
  const s = await boot(dir);
  t.after(() => { s.server.closeAllConnections?.(); s.server.close(); });
  const reg = await s.call(null, 'POST', '/auth/register', { name: 'Pro Vider', email: 'pro@example.com', phone: '+1 (305) 555-0117', tenantName: 'Pro Household', kind: 'household' });
  assert.ok(reg.status < 300, JSON.stringify(reg.json));
  const f = await s.call(null, 'POST', '/auth/forgot-login', { phone: '3055550117' });
  assert.equal(f.json.ok, true);
  assert.equal(sentTo.length, 1, 'provider received exactly one text');
  assert.equal(sentTo[0].to, '+13055550117');
  assert.match(sentTo[0].body, /#recover=/);
  const msg = one(s.db, "SELECT status, provider_ref FROM outbox WHERE kind = 'login_recovery_sms' AND to_addr = '+13055550117'");
  assert.equal(msg.status, 'sent');
  assert.equal(msg.provider_ref, 'sms:SM-test-1');
});

test('phone added later (PUT /me/phone) enables the text door for older accounts', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cph-signin-'));
  const s = await boot(dir);
  t.after(() => { s.server.closeAllConnections?.(); s.server.close(); });
  const reg = await s.call(null, 'POST', '/auth/register', { name: 'Old Timer', email: 'old@example.com', tenantName: 'Old Household', kind: 'household' });
  assert.ok(reg.status < 300, JSON.stringify(reg.json));
  assert.equal(one(s.db, "SELECT phone FROM accounts WHERE email = 'old@example.com'")?.phone, null, 'no phone on file yet');
  await s.call(reg.json.owner.apiKey, 'POST', '/consents', { consentKey: 'platform_terms', version: '2026-11-29' });
  const put = await s.call(reg.json.owner.apiKey, 'PUT', '/me/phone', { phone: '(727) 555-0130' });
  assert.ok(put.status < 300, JSON.stringify(put.json));
  assert.equal(put.json.phone, '+17275550130');
  const f = await s.call(null, 'POST', '/auth/forgot-login', { phone: '7275550130' });
  assert.equal(f.json.ok, true);
  assert.ok(one(s.db, "SELECT 1 AS x FROM outbox WHERE kind = 'login_recovery_sms' AND to_addr = '+17275550130'"), 'recovery text attempted for the added phone');
});
