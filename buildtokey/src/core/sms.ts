// SMS sending seam (Dec 2 2026) — used by the sign-in screen's
// "Forgot your login?" text-message door (module 08).
//
// ⚠️ NO SMS PROVIDER IS CONFIGURED IN THIS CODEBASE TODAY. Until one is,
// sendSms() sends NOTHING and honestly reports { sent: false } — callers
// record that outcome; nobody is told a text went out when it did not.
//
// To turn SMS on, either:
//   (a) plug a provider in at server startup with setSmsProvider(), or
//   (b) set all three env vars and the built-in Twilio provider activates:
//         CP_SMS_TWILIO_SID    — Twilio Account SID
//         CP_SMS_TWILIO_TOKEN  — Twilio Auth Token
//         CP_SMS_FROM          — the sending number, E.164 (e.g. +18135550100)
//       That needs a Twilio account and a purchased phone number
//       (roughly $1.15/month for a US number + about $0.008 per outbound
//       US text, plus A2P 10DLC registration for business messaging —
//       check current Twilio pricing before relying on these figures).

export interface SmsProvider {
  name: string;
  send(m: { to: string; body: string }): Promise<{ reference: string }>;
}

let explicit: SmsProvider | null = null;
export const setSmsProvider = (p: SmsProvider | null) => { explicit = p; };

function twilioFromEnv(): SmsProvider | null {
  const sid = process.env.CP_SMS_TWILIO_SID, token = process.env.CP_SMS_TWILIO_TOKEN, from = process.env.CP_SMS_FROM;
  if (!sid || !token || !from) return null;
  return {
    name: 'twilio',
    async send(m) {
      const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
        method: 'POST',
        headers: { authorization: 'Basic ' + Buffer.from(`${sid}:${token}`).toString('base64'), 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ To: m.to, From: from, Body: m.body }).toString(),
      });
      const json: any = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(`Twilio ${res.status}: ${json?.message ?? 'send failed'}`);
      return { reference: String(json.sid ?? '') };
    },
  };
}

export function smsProvider(): SmsProvider | null {
  return explicit ?? twilioFromEnv();
}

export function smsStatus(): { configured: boolean; provider: string | null } {
  const p = smsProvider();
  return { configured: !!p, provider: p?.name ?? null };
}

export async function sendSms(to: string, body: string): Promise<{ sent: boolean; reference?: string; reason?: string }> {
  const p = smsProvider();
  if (!p) return { sent: false, reason: 'No SMS provider configured (set CP_SMS_TWILIO_SID, CP_SMS_TWILIO_TOKEN and CP_SMS_FROM, or plug one in with setSmsProvider)' };
  try {
    const r = await p.send({ to, body });
    return { sent: true, reference: r.reference };
  } catch (e: any) {
    return { sent: false, reason: String(e?.message ?? e).slice(0, 300) };
  }
}
