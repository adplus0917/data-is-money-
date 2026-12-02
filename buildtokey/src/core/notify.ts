// Outbound notifications for account access (module 43): recovery codes and
// the lender welcome message.
//
// HONEST DELIVERY RULE (the platform's rule everywhere): a message is only
// reported SENT when a configured transport confirms it. Every attempt is
// recorded in notification_outbox first; with no transport configured the row
// stays 'queued_no_transport' and the caller is told delivered: false. A code
// that was never delivered is never described as sent.
//
// Transports, in order:
//   email — NOTIFY_WEBHOOK_URL: a mail relay / automation hook that accepts
//           {channel:'email', to, subject, body} JSON and sends the mail.
//   sms   — Twilio: TWILIO_ACCOUNT_SID + TWILIO_AUTH_TOKEN + TWILIO_FROM_NUMBER.
// To turn delivery on, configure one of those; nothing else changes.

import { run } from './db.ts';
import { newId, now } from './http.ts';

export type Delivery = { delivered: boolean; provider: string; status: string };

const record = (db: any, channel: string, to: string, subject: string, body: string, provider: string, status: string) =>
  run(db, 'INSERT INTO notification_outbox (id, channel, to_addr, subject, body, provider, status, created_at) VALUES (?,?,?,?,?,?,?,?)',
    newId('ntf'), channel, to, subject, body, provider, status, now());

export const emailTransportConfigured = () => !!process.env.NOTIFY_WEBHOOK_URL;
export const smsTransportConfigured = () => !!(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_FROM_NUMBER);

export async function sendEmail(db: any, to: string, subject: string, body: string): Promise<Delivery> {
  const hook = process.env.NOTIFY_WEBHOOK_URL;
  if (!hook) { record(db, 'email', to, subject, body, 'none', 'queued_no_transport'); return { delivered: false, provider: 'none', status: 'queued_no_transport' }; }
  try {
    const r = await fetch(hook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ channel: 'email', to, subject, body }) });
    const status = r.ok ? 'sent' : 'queued_transport_error';
    record(db, 'email', to, subject, body, 'webhook', status);
    return { delivered: r.ok, provider: 'webhook', status };
  } catch { record(db, 'email', to, subject, body, 'webhook', 'queued_transport_error'); return { delivered: false, provider: 'webhook', status: 'queued_transport_error' }; }
}

export async function sendSms(db: any, to: string, body: string): Promise<Delivery> {
  const sid = process.env.TWILIO_ACCOUNT_SID, token = process.env.TWILIO_AUTH_TOKEN, from = process.env.TWILIO_FROM_NUMBER;
  if (!sid || !token || !from) { record(db, 'sms', to, '', body, 'none', 'queued_no_transport'); return { delivered: false, provider: 'none', status: 'queued_no_transport' }; }
  try {
    const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
      method: 'POST',
      headers: { authorization: 'Basic ' + Buffer.from(`${sid}:${token}`).toString('base64'), 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ To: to, From: from, Body: body }).toString(),
    });
    const status = r.ok ? 'sent' : 'queued_transport_error';
    record(db, 'sms', to, '', body, 'twilio', status);
    return { delivered: r.ok, provider: 'twilio', status };
  } catch { record(db, 'sms', to, '', body, 'twilio', 'queued_transport_error'); return { delivered: false, provider: 'twilio', status: 'queued_transport_error' }; }
}
