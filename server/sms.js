// ============================================================
// SMS sending — provider interface (Dec 2 2026).
//
// The app already depends on the `twilio` package and already
// carries Twilio credentials for VOICE calling (server/
// caller-routes.js: TWILIO_ACCOUNT_SID / TWILIO_AUTH_TOKEN /
// TWILIO_CALLER_ID / TWILIO_TWIML_APP_SID / TWILIO_API_KEY_SID /
// TWILIO_API_KEY_SECRET). Voice credentials do NOT send SMS:
// outbound texting additionally needs a number (or Messaging
// Service) that is SMS-capable.
//
// CONFIGURED when ALL of these are present:
//   TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and one sender:
//   TWILIO_MESSAGING_SERVICE_SID  (preferred)  or  TWILIO_SMS_FROM
//   (a Twilio phone number in E.164, e.g. +13074201843)
//
// NOT configured → the STUB answers: it records the intent,
// reports { status: "stubbed", reason: "sms_not_configured" } and
// NEVER claims a message was sent. Callers must surface that
// status honestly (the recovery route does — in production the
// SMS option reports the channel as unavailable instead of
// pretending a code went out).
// ============================================================

function config() {
  const sid = process.env.TWILIO_ACCOUNT_SID || "";
  const token = process.env.TWILIO_AUTH_TOKEN || "";
  const messagingServiceSid = process.env.TWILIO_MESSAGING_SERVICE_SID || "";
  const from = process.env.TWILIO_SMS_FROM || "";
  if (!sid || !token || (!messagingServiceSid && !from)) return null;
  return { sid, token, messagingServiceSid, from };
}
const configured = () => !!config();

// Normalize to E.164-ish: keep a leading +, strip spaces/dashes/parens.
// A bare 10-digit US number gets +1. Anything else is passed through
// and the provider (or stub) reports the failure — never rewritten silently.
function normalizePhone(p) {
  const s = String(p || "").replace(/[\s\-().]/g, "");
  if (/^\+\d{8,15}$/.test(s)) return s;
  if (/^\d{10}$/.test(s)) return "+1" + s;
  if (/^1\d{10}$/.test(s)) return "+" + s;
  return s;
}

// sendSms(to, body) → { status: "sent", sid } | { status: "stubbed", reason } | { status: "failed", reason }
async function sendSms(to, body) {
  const cfg = config();
  const dest = normalizePhone(to);
  if (!cfg) return { status: "stubbed", reason: "sms_not_configured", to: dest };
  if (!/^\+\d{8,15}$/.test(dest)) return { status: "failed", reason: "bad_destination_number", to: dest };
  try {
    const twilio = require("twilio");
    const client = twilio(cfg.sid, cfg.token);
    const msg = { body: String(body), to: dest };
    if (cfg.messagingServiceSid) msg.messagingServiceSid = cfg.messagingServiceSid; else msg.from = cfg.from;
    const r = await client.messages.create(msg);
    return { status: "sent", sid: r.sid, to: dest };
  } catch (e) {
    return { status: "failed", reason: String((e && e.message) || e).slice(0, 200), to: dest };
  }
}

module.exports = { configured, sendSms, normalizePhone };
