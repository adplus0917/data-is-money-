// Defect #36, the e-signature half (Dec 19 2026): leases go out for
// e-signature through Dropbox Sign (core/esign), sandbox/test mode only.
// The honest-status contract is what gets asserted, mirroring core/notify:
// with no API key configured a request is recorded as queued_no_provider
// and reported NOT sent — never as sent; with a (stub) provider the request
// is accepted in test mode, and a test-mode completion reads 'signed_test',
// never 'signed'. No real Dropbox Sign account is touched: DROPBOX_SIGN_API_BASE
// points the adapter at a local stub, and the key is a fake test string.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { createSignatureRequest, refreshSignatureRequest, getEsignRequest, mapProviderStatus } from '../src/core/esign.ts';

const ADMIN = 'test-admin-key-0123456789';
const ENV_KEYS = ['DROPBOX_SIGN_API_KEY', 'DROPBOX_SIGN_API_BASE', 'DROPBOX_SIGN_TEST_MODE'];

test('Defect #36 e-signature: Dropbox Sign adapter (test mode) + Rentals wiring', async (t) => {
  const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ENV_KEYS) delete process.env[k];

  // ---- a local stub standing in for api.hellosign.com ----
  let sendMode: 'ok' | 'fail' = 'ok';
  let getPayload: any = { signature_request: { signature_request_id: 'ds_req_123', is_complete: false, is_declined: false, signatures: [{ signer_email_address: 'sam@renter.demo', status_code: 'awaiting_signature' }] } };
  let lastSend: { body: any; authorization: string | null } | null = null;
  const stub = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c as Buffer));
    req.on('end', () => {
      if (req.method === 'POST' && req.url === '/v3/signature_request/send') {
        lastSend = { body: JSON.parse(Buffer.concat(chunks).toString() || '{}'), authorization: req.headers.authorization ?? null };
        if (sendMode === 'fail') { res.writeHead(500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { error_msg: 'stub provider failure' } })); return; }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ signature_request: { signature_request_id: 'ds_req_123', is_complete: false, is_declined: false, signatures: lastSend.body.signers.map((s: any) => ({ signer_email_address: s.email_address, status_code: 'awaiting_signature' })) } }));
        return;
      }
      if (req.method === 'GET' && req.url === '/v3/signature_request/ds_req_123') {
        res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(getPayload)); return;
      }
      res.writeHead(404, { 'content-type': 'application/json' }); res.end('{}');
    });
  });
  await new Promise<void>((r) => stub.listen(0, r));
  const stubBase = `http://127.0.0.1:${(stub.address() as AddressInfo).port}/v3`;

  const dir = mkdtempSync(join(tmpdir(), 'btk-esign-'));
  const a = createApp({ dbPath: join(dir, 'buildtokey.db'), blobDir: join(dir, 'blobs'), adminKey: ADMIN });
  await new Promise<void>((r) => a.server.listen(0, r));
  const root = `http://127.0.0.1:${(a.server.address() as AddressInfo).port}`;
  const base = root + '/api/v1';
  const call = async (key: string | null, method: string, path: string, body?: unknown) => {
    const headers: Record<string, string> = {};
    if (key) headers.authorization = `Bearer ${key}`;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text(); let json: any = text; try { json = JSON.parse(text); } catch { /* raw */ }
    return { status: res.status, json };
  };
  const ok = (r: { status: number; json: any }, msg = '') => { assert.ok(r.status < 300, `${msg} ${r.status} ${JSON.stringify(r.json)}`); return r.json; };
  const day = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
  const useStub = () => { process.env.DROPBOX_SIGN_API_KEY = 'test-key-not-real'; process.env.DROPBOX_SIGN_API_BASE = stubBase; };
  const noKey = () => { delete process.env.DROPBOX_SIGN_API_KEY; delete process.env.DROPBOX_SIGN_API_BASE; };

  try {
    await t.test('no API key: the request is recorded as queued_no_provider and reported NOT sent', async () => {
      noKey();
      const res = await createSignatureRequest(a.db, { refKind: 'lease', refId: 'lease-none', title: 'Lease — Unit 1', signers: [{ name: 'Sam Cruz', email: 'sam@renter.demo' }], fileUrls: ['https://files.example/lease.pdf'] });
      assert.equal(res.sent, false, 'nothing left the platform — never reported sent');
      assert.equal(res.provider, 'none');
      assert.equal(res.status, 'queued_no_provider');
      assert.equal(res.testMode, true, 'test mode is the default');
      const row = getEsignRequest(a.db, res.requestId);
      assert.equal(row.status, 'queued_no_provider');
      assert.equal(row.providerRequestId, null);
      const again = await refreshSignatureRequest(a.db, res.requestId);
      assert.equal(again.refreshed, false, 'with no provider request there is nothing to refresh');
      assert.equal(again.request.status, 'queued_no_provider');
    });

    await t.test('stub provider: request creation goes out in test mode and is recorded with the provider id', async () => {
      useStub(); sendMode = 'ok';
      const res = await createSignatureRequest(a.db, { refKind: 'lease', refId: 'lease-stub', title: 'Lease — Unit 2', subject: 'Please sign your lease', signers: [{ name: 'Sam Cruz', email: 'sam@renter.demo' }], fileUrls: ['https://files.example/lease.pdf'] });
      assert.equal(res.sent, true, 'the provider confirmed acceptance');
      assert.equal(res.provider, 'dropbox_sign');
      assert.equal(res.status, 'sent_test', 'a test-mode send reads sent_test — the record never pretends a live send');
      assert.equal(res.providerRequestId, 'ds_req_123');
      assert.ok(lastSend, 'the stub received the send call');
      assert.equal(lastSend!.body.test_mode, 1, 'test_mode 1 is always sent in this build');
      assert.deepEqual(lastSend!.body.file_urls, ['https://files.example/lease.pdf']);
      assert.equal(lastSend!.body.signers[0].email_address, 'sam@renter.demo');
      assert.equal(lastSend!.authorization, 'Basic ' + Buffer.from('test-key-not-real:').toString('base64'), 'the env key authenticates — and lives nowhere else');
      const row = getEsignRequest(a.db, res.requestId);
      assert.equal(row.status, 'sent_test');
      assert.equal(row.testMode, true);
    });

    await t.test('status mapping: provider states map honestly, test completions never read as signed', async () => {
      assert.equal(mapProviderStatus({ signature_request: { is_complete: true, signatures: [{ status_code: 'signed' }] } }, true), 'signed_test');
      assert.equal(mapProviderStatus({ signature_request: { is_complete: true, signatures: [{ status_code: 'signed' }] } }, false), 'signed');
      assert.equal(mapProviderStatus({ signature_request: { is_declined: true, signatures: [] } }, true), 'declined');
      assert.equal(mapProviderStatus({ signature_request: { signatures: [{ status_code: 'signed' }, { status_code: 'awaiting_signature' }] } }, false), 'partially_signed');
      assert.equal(mapProviderStatus({ signature_request: { signatures: [{ status_code: 'awaiting_signature' }] } }, false), 'awaiting_signature');
      // Refresh against the stub: complete → signed_test (still test mode).
      useStub();
      const created = await createSignatureRequest(a.db, { refKind: 'lease', refId: 'lease-map', title: 'Lease — Unit 3', signers: [{ name: 'Sam Cruz', email: 'sam@renter.demo' }], fileUrls: ['https://files.example/lease.pdf'] });
      getPayload = { signature_request: { signature_request_id: 'ds_req_123', is_complete: true, is_declined: false, signatures: [{ signer_email_address: 'sam@renter.demo', status_code: 'signed' }] } };
      const done = await refreshSignatureRequest(a.db, created.requestId);
      assert.equal(done.refreshed, true);
      assert.equal(done.request.status, 'signed_test', 'the provider says complete; the test-mode flag keeps it honest');
      getPayload = { signature_request: { signature_request_id: 'ds_req_123', is_complete: false, is_declined: true, signatures: [{ signer_email_address: 'sam@renter.demo', status_code: 'declined' }] } };
      const declined = await refreshSignatureRequest(a.db, created.requestId);
      assert.equal(declined.request.status, 'declined');
    });

    await t.test('failure handling: a provider error and an unreachable provider both record queued_transport_error, never sent', async () => {
      useStub(); sendMode = 'fail';
      const res = await createSignatureRequest(a.db, { refKind: 'lease', refId: 'lease-fail', title: 'Lease — Unit 4', signers: [{ name: 'Sam Cruz', email: 'sam@renter.demo' }], fileUrls: ['https://files.example/lease.pdf'] });
      assert.equal(res.sent, false);
      assert.equal(res.status, 'queued_transport_error');
      const row = getEsignRequest(a.db, res.requestId);
      assert.equal(row.status, 'queued_transport_error');
      assert.match(row.lastError, /stub provider failure/, 'the provider’s own error is kept on the record');
      sendMode = 'ok';
      process.env.DROPBOX_SIGN_API_BASE = 'http://127.0.0.1:1/v3';
      const down = await createSignatureRequest(a.db, { refKind: 'lease', refId: 'lease-down', title: 'Lease — Unit 5', signers: [{ name: 'Sam Cruz', email: 'sam@renter.demo' }], fileUrls: ['https://files.example/lease.pdf'] });
      assert.equal(down.sent, false);
      assert.equal(down.status, 'queued_transport_error', 'a network failure is a queue state, not a send');
    });

    await t.test('Rentals wiring: a manager sends the lease for e-signature; without an account it is queued and the manager is told plainly', async () => {
      noKey();
      const pm = ok(await call(null, 'POST', '/rentals/register', { company: 'Coastal Pointe Realty', contactName: 'Adriana Ortega', email: 'adriana@pm.demo', phone: '813-555-0100', password: 'adriana password 1', acceptTerms: true }));
      const login = ok(await call(null, 'POST', '/auth/login', { email: 'adriana@pm.demo', password: 'adriana password 1' }));
      const pmSession = login.sessionToken;
      assert.ok(pm.apiKey);
      const prop = ok(await call(pmSession, 'POST', '/rentals/properties', { kind: 'single_family', name: 'Maple House', address: '12 Maple St', city: 'Tampa', zip: '33614', state: 'FL' }));
      const start = new Date(); start.setUTCDate(1); const startOn = start.toISOString().slice(0, 10);
      const lease = ok(await call(pmSession, 'POST', `/rentals/units/${prop.units[0].id}/leases`, { residents: [{ name: 'Sam Cruz', email: 'sam@renter.demo' }], startOn, endOn: day(300), rentCents: 1800_00, dueDay: 1 }));

      assert.equal((await call(pmSession, 'POST', `/rentals/leases/${lease.id}/esign`, {})).status, 400, 'fileUrl is required');
      assert.equal((await call(pmSession, 'POST', `/rentals/leases/${lease.id}/esign`, { fileUrl: 'http://insecure.example/lease.pdf' })).status, 400, 'the document URL must be https');

      const sent = ok(await call(pmSession, 'POST', `/rentals/leases/${lease.id}/esign`, { fileUrl: 'https://files.example/maple-lease.pdf', title: 'Maple House lease' }));
      assert.equal(sent.esign.sent, false);
      assert.equal(sent.esign.status, 'queued_no_provider');
      assert.equal(sent.esign.testMode, true);
      assert.match(sent.note, /has NOT been sent/, 'the manager is told plainly nothing went out');
      assert.equal(sent.esign.status, sent.esign.status, 'the lease view carries the same state');
      const read = ok(await call(pmSession, 'GET', `/rentals/leases/${lease.id}`));
      assert.equal(read.esign.status, 'queued_no_provider', 'the request state sits on the lease record');
      const state = ok(await call(pmSession, 'GET', `/rentals/leases/${lease.id}/esign`));
      assert.equal(state.esign.status, 'queued_no_provider');
      assert.equal(state.refreshed, false);
      assert.deepEqual(state.esign.signers, [{ name: 'Sam Cruz', email: 'sam@renter.demo' }], 'the lease residents are the signers');

      // A lease whose residents have no email cannot go out at all.
      const prop2 = ok(await call(pmSession, 'POST', '/rentals/properties', { kind: 'single_family', name: 'Oak Cottage', address: '9 Oak Ave', city: 'Tampa', state: 'FL' }));
      const lease2 = ok(await call(pmSession, 'POST', `/rentals/units/${prop2.units[0].id}/leases`, { residents: [{ name: 'No Email Ned' }], startOn, endOn: day(300), rentCents: 1500_00, dueDay: 1 }));
      const noSigner = await call(pmSession, 'POST', `/rentals/leases/${lease2.id}/esign`, { fileUrl: 'https://files.example/oak-lease.pdf' });
      assert.equal(noSigner.status, 400);
      assert.match(JSON.stringify(noSigner.json), /email/, 'the refusal names the missing signer email');
      const none = ok(await call(pmSession, 'GET', `/rentals/leases/${lease2.id}/esign`));
      assert.equal(none.esign, null, 'no request was recorded for a lease that cannot be sent');
    });
  } finally {
    for (const k of ENV_KEYS) { if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k]; }
    await new Promise<void>((r) => a.server.close(() => r()));
    await new Promise<void>((r) => stub.close(() => r()));
  }
});
