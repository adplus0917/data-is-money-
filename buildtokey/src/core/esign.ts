// E-signature for lease documents (Defect #36, the sending half): Dropbox
// Sign (formerly HelloSign) is the provider, plugged in behind this adapter
// the same way core/notify plugs in mail/SMS transports.
//
// HONEST STATUS RULE (the platform's rule everywhere): a signature request
// is only reported SENT when Dropbox Sign confirms it accepted the request,
// and only reported SIGNED when Dropbox Sign reports the request complete.
// Every attempt is recorded in esign_requests first. With no API key
// configured the row stays 'queued_no_provider' and the caller is told
// sent: false — a request that never left is never described as sent, and a
// lease is never described as signed off the back of a test-mode request:
// rows carry test_mode, and a test-mode completion reads 'signed_test',
// never 'signed'.
//
// SANDBOX / TEST MODE ONLY in this build: every request is sent with
// test_mode 1, so Dropbox Sign does not email real signers and nothing is
// legally binding. Going live is Miguel's money-gate step, not a code
// change someone can slip in: it needs BOTH a paid Dropbox Sign account's
// API key in DROPBOX_SIGN_API_KEY and DROPBOX_SIGN_TEST_MODE=0 set
// deliberately in the environment. The key is read from the environment
// only — never stored in the database, never in code.
//
// DROPBOX_SIGN_API_BASE overrides the API base URL (used by the test suite
// to point the adapter at a local stub); it defaults to the real API.

import { all, one, run } from './db.ts';
import { newId, now } from './http.ts';

export type EsignSigner = { name: string; email: string };
export type EsignResult = { sent: boolean; provider: string; status: string; testMode: boolean; requestId: string; providerRequestId: string | null };

export const esignConfigured = () => !!process.env.DROPBOX_SIGN_API_KEY;
// Test mode is the default and stays on unless it is switched off on purpose
// AND a key exists (see the header: live mode is Miguel's gate).
export const esignTestMode = () => !(process.env.DROPBOX_SIGN_TEST_MODE === '0' && esignConfigured());
const apiBase = () => (process.env.DROPBOX_SIGN_API_BASE ?? 'https://api.hellosign.com/v3').replace(/\/$/, '');
const authHeader = () => 'Basic ' + Buffer.from(`${process.env.DROPBOX_SIGN_API_KEY}:`).toString('base64');

/** Map a Dropbox Sign signature_request payload onto the platform's states.
 *  Test-mode completions stay visibly test ('signed_test') — never 'signed'. */
export function mapProviderStatus(payload: any, testMode: boolean): string {
  const sr = payload?.signature_request ?? payload ?? {};
  if (sr.is_declined) return 'declined';
  if (sr.is_complete) return testMode ? 'signed_test' : 'signed';
  const codes: string[] = (sr.signatures ?? []).map((s: any) => String(s.status_code ?? ''));
  if (codes.length && codes.every((c) => c === 'signed')) return testMode ? 'signed_test' : 'signed';
  if (codes.some((c) => c === 'signed')) return 'partially_signed';
  if (codes.some((c) => c === 'error')) return 'provider_error';
  return testMode ? 'sent_test' : 'awaiting_signature';
}

const rowView = (r: any) => r && ({ id: r.id, refKind: r.ref_kind, refId: r.ref_id, provider: r.provider, providerRequestId: r.provider_request_id,
  status: r.status, testMode: !!r.test_mode, signers: JSON.parse(r.signers), title: r.title, lastError: r.last_error, createdAt: r.created_at, updatedAt: r.updated_at });

export const getEsignRequest = (db: any, id: string) => rowView(one(db, 'SELECT * FROM esign_requests WHERE id = ?', id));
export const latestEsignForRef = (db: any, refKind: string, refId: string) =>
  rowView(one(db, 'SELECT * FROM esign_requests WHERE ref_kind = ? AND ref_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1', refKind, refId));
export const listEsignForRef = (db: any, refKind: string, refId: string) =>
  all(db, 'SELECT * FROM esign_requests WHERE ref_kind = ? AND ref_id = ? ORDER BY created_at DESC, rowid DESC', refKind, refId).map(rowView);

/** Create a signature request. The attempt is recorded before any network
 *  call; without a configured key nothing leaves and the row says so. */
export async function createSignatureRequest(db: any, o: { refKind: string; refId: string; title: string; subject?: string; message?: string; signers: EsignSigner[]; fileUrls: string[] }): Promise<EsignResult> {
  const id = newId('esg');
  const testMode = esignTestMode();
  run(db, 'INSERT INTO esign_requests (id, ref_kind, ref_id, provider, provider_request_id, status, test_mode, signers, title, last_error, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
    id, o.refKind, o.refId, esignConfigured() ? 'dropbox_sign' : 'none', null, 'queued_no_provider', testMode ? 1 : 0,
    JSON.stringify(o.signers), o.title, null, now(), now());
  if (!esignConfigured()) return { sent: false, provider: 'none', status: 'queued_no_provider', testMode, requestId: id, providerRequestId: null };
  try {
    const r = await fetch(`${apiBase()}/signature_request/send`, {
      method: 'POST',
      headers: { authorization: authHeader(), 'content-type': 'application/json' },
      body: JSON.stringify({
        test_mode: testMode ? 1 : 0,
        title: o.title,
        subject: o.subject ?? o.title,
        message: o.message ?? '',
        signers: o.signers.map((s, i) => ({ email_address: s.email, name: s.name, order: i })),
        file_urls: o.fileUrls,
      }),
    });
    const payload = await r.json().catch(() => null);
    if (!r.ok || !payload?.signature_request?.signature_request_id) {
      const err = payload?.error?.error_msg ?? `Dropbox Sign answered HTTP ${r.status}`;
      run(db, "UPDATE esign_requests SET status = 'queued_transport_error', last_error = ?, updated_at = ? WHERE id = ?", String(err).slice(0, 300), now(), id);
      return { sent: false, provider: 'dropbox_sign', status: 'queued_transport_error', testMode, requestId: id, providerRequestId: null };
    }
    const status = mapProviderStatus(payload, testMode);
    run(db, 'UPDATE esign_requests SET provider_request_id = ?, status = ?, updated_at = ? WHERE id = ?',
      payload.signature_request.signature_request_id, status, now(), id);
    return { sent: true, provider: 'dropbox_sign', status, testMode, requestId: id, providerRequestId: payload.signature_request.signature_request_id };
  } catch (e) {
    run(db, "UPDATE esign_requests SET status = 'queued_transport_error', last_error = ?, updated_at = ? WHERE id = ?", String((e as Error)?.message ?? e).slice(0, 300), now(), id);
    return { sent: false, provider: 'dropbox_sign', status: 'queued_transport_error', testMode, requestId: id, providerRequestId: null };
  }
}

/** Re-read a request's state from Dropbox Sign and record what it says.
 *  Without a key or a provider id there is nothing to ask — the recorded
 *  state is returned unchanged and refreshed: false says so. */
export async function refreshSignatureRequest(db: any, id: string): Promise<{ request: any; refreshed: boolean }> {
  const before = getEsignRequest(db, id);
  if (!before) return { request: null, refreshed: false };
  if (!esignConfigured() || !before.providerRequestId) return { request: before, refreshed: false };
  try {
    const r = await fetch(`${apiBase()}/signature_request/${encodeURIComponent(before.providerRequestId)}`, { headers: { authorization: authHeader() } });
    const payload = await r.json().catch(() => null);
    if (!r.ok || !payload?.signature_request) return { request: before, refreshed: false };
    const status = mapProviderStatus(payload, before.testMode);
    if (status !== before.status) run(db, 'UPDATE esign_requests SET status = ?, updated_at = ? WHERE id = ?', status, now(), id);
    return { request: getEsignRequest(db, id), refreshed: true };
  } catch { return { request: before, refreshed: false }; }
}
