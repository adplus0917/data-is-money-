// ============================================================
// DATA Patrimonio — Phase 2: the Panama caller engine.
// Built ON the access module (server/access): lanes, sessions and the
// append-only activity feed are the module's; this file adds the calls
// table, the caller work queue, click-to-call (Twilio), dispositions
// that drive the follow-up cadence through access.assignments, and the
// round-robin auto-assigner for new leads.
//
// TELEPHONY GATE: live dialing activates only when the Twilio env vars
// are present (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_CALLER_ID,
// TWILIO_TWIML_APP_SID, TWILIO_API_KEY_SID, TWILIO_API_KEY_SECRET).
// Without them the queue / claim / call-record / disposition surfaces
// are fully live (a caller can dial on any phone and log the outcome),
// and the telephony endpoints answer a clean 503 "telephony not
// configured". No credentials are ever invented here.
//
// Fixes vs the Nov 29 pasted draft (per review):
//  - the Twilio status/recording/voice webhooks validate
//    X-Twilio-Signature and reject unsigned posts;
//  - the dialed number ALWAYS comes from the lead record server-side,
//    never from the request body, and the caller must own the lead;
//  - dispositions schedule follow-ups in access.assignments (the
//    module's table) — no parallel tasks table;
//  - the TwiML voice endpoint plays the recording-consent announcement
//    to BOTH legs (Florida is a two-party-consent state) and bridges
//    the browser client through a capability token;
//  - folder access is not re-implemented here at all — the module's
//    whole-name matching engine is the only folder gate.
// ============================================================
const express = require("express");

const DISPOSITIONS = ["answered", "no_answer", "callback", "not_interested", "qualified"];
const TWILIO_STATUS = { initiated: "initiated", ringing: "ringing", "in-progress": "in-progress", queued: "ringing", completed: "completed", busy: "busy", failed: "failed", "no-answer": "no-answer", canceled: "failed" };
const CONSENT_LINE = "This call may be recorded for quality and training purposes.";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS access.calls (
  id               bigserial PRIMARY KEY,
  lead_id          bigint NOT NULL REFERENCES leads(id),
  caller_id        int NOT NULL REFERENCES access.users(id),
  twilio_call_sid  text UNIQUE,
  status           text NOT NULL DEFAULT 'initiated'
                   CHECK (status IN ('initiated','ringing','in-progress','completed','busy','failed','no-answer','manual')),
  disposition      text CHECK (disposition IN ('answered','no_answer','callback','not_interested','qualified')),
  duration_seconds int,
  recording_url    text,
  note             text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS calls_lead_idx ON access.calls (lead_id, id DESC);
CREATE INDEX IF NOT EXISTS calls_caller_idx ON access.calls (caller_id, created_at DESC);
ALTER TABLE leads ADD COLUMN IF NOT EXISTS assigned_user_id int REFERENCES access.users(id);
ALTER TABLE leads ADD COLUMN IF NOT EXISTS next_touch_at timestamptz;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS call_attempts integer NOT NULL DEFAULT 0;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS first_contact_at timestamptz;
CREATE INDEX IF NOT EXISTS leads_assigned_user_idx ON leads (assigned_user_id, status);
CREATE TABLE IF NOT EXISTS access.assign_counter (id int PRIMARY KEY, n bigint NOT NULL DEFAULT 0);
INSERT INTO access.assign_counter (id, n) VALUES (1, 0) ON CONFLICT (id) DO NOTHING;
`;

module.exports = async function createCaller({ pool, access }) {
  await pool.query(SCHEMA);

  const twilioOn = () => !!(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_CALLER_ID
    && process.env.TWILIO_TWIML_APP_SID && process.env.TWILIO_API_KEY_SID && process.env.TWILIO_API_KEY_SECRET);
  const base = () => (process.env.PUBLIC_URL || "https://dataismoney.ai").replace(/\/$/, "");
  const deny = (res, code, error) => res.status(code).json({ error });
  const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
  const owns = (u, lead) => u.is_ceo || lead.assigned_user_id === u.id;

  /* ---------- Twilio signature gate (webhooks carry no session) ---------- */
  function sigOk(req) {
    const token = process.env.TWILIO_AUTH_TOKEN;
    const sig = req.get("X-Twilio-Signature");
    if (!token || !sig) return false;
    try { return require("twilio").validateRequest(token, sig, base() + req.originalUrl, req.body || {}); }
    catch { return false; }
  }

  /* ---------- round-robin auto-assigner ----------
     Persistent counter (access.assign_counter), single-instance via a
     Postgres advisory lock, unassigned NEW leads only. Every assignment
     is stamped into the module's append-only activity feed. */
  async function runAutoAssign() {
    const client = await pool.connect();
    try {
      const { rows: [lk] } = await client.query(`SELECT pg_try_advisory_lock(727271) AS ok`);
      if (!lk.ok) return { assigned: 0, skipped: "another instance is assigning" };
      try {
        const { rows: callers } = await client.query(`SELECT id, email, name FROM access.users WHERE role = 'cold_caller' AND active ORDER BY id`);
        if (!callers.length) return { assigned: 0, reason: "no active cold callers" };
        const { rows: leads } = await client.query(
          `SELECT id, company_name FROM leads WHERE assigned_user_id IS NULL AND status = 'new'
            ORDER BY lead_score DESC NULLS LAST, created_at ASC LIMIT 500`);
        let n = 0;
        for (const lead of leads) {
          const { rows: [c] } = await client.query(`UPDATE access.assign_counter SET n = n + 1 WHERE id = 1 RETURNING n`);
          const caller = callers[(Number(c.n) - 1) % callers.length];
          const { rowCount } = await client.query(
            `UPDATE leads SET assigned_user_id = $1, assigned_to = $2 WHERE id = $3 AND assigned_user_id IS NULL`,
            [caller.id, caller.email, lead.id]);
          if (!rowCount) continue;
          await client.query(
            `INSERT INTO access.activity_log (user_id, user_name, action, target, detail) VALUES ($1,$2,'lead_auto_assigned',$3,$4)`,
            [caller.id, caller.name, `lead:${lead.id}`, JSON.stringify({ company: lead.company_name, engine: "round-robin" })]);
          n++;
        }
        return { assigned: n };
      } finally { await client.query(`SELECT pg_advisory_unlock(727271)`); }
    } finally { client.release(); }
  }

  const r = express.Router();
  r.use(express.json({ limit: "100kb" }));
  r.use(["/voice", "/twilio"], express.urlencoded({ extended: false }));

  /* ================= My Work: the caller's queue ================= */
  r.get("/queue", ...access.requireTab("leads"), wrap(async (req, res) => {
    const { rows } = await pool.query(
      `SELECT l.id, l.created_at, l.source, l.name, l.company_name, l.email, l.phone, l.industry,
              l.employee_band, l.lead_score, l.status, l.call_attempts, l.next_touch_at, l.first_contact_at,
              (SELECT count(*)::int FROM access.calls c WHERE c.lead_id = l.id) AS call_count,
              (SELECT c.disposition FROM access.calls c WHERE c.lead_id = l.id AND c.disposition IS NOT NULL ORDER BY c.id DESC LIMIT 1) AS last_disposition,
              (l.next_touch_at IS NOT NULL AND l.next_touch_at < now()) AS overdue_touch
         FROM leads l
        WHERE l.assigned_user_id = $1 AND l.status IN ('new','called')
        ORDER BY l.lead_score DESC NULLS LAST, l.next_touch_at ASC NULLS FIRST, l.created_at DESC
        LIMIT 500`, [req.user.id]);
    const { rows: [u] } = await pool.query(`SELECT count(*)::int AS n FROM leads WHERE assigned_user_id IS NULL AND status = 'new'`);
    res.json({ leads: rows, unassigned: u.n, telephony: twilioOn() });
  }));

  /* Claim an unassigned lead from the shared queue (Salesforce idea #10). */
  r.post("/leads/:id/claim", ...access.requireTab("leads"), wrap(async (req, res) => {
    const id = Number(req.params.id);
    const { rowCount } = await pool.query(
      `UPDATE leads SET assigned_user_id = $1, assigned_to = $2 WHERE id = $3 AND assigned_user_id IS NULL`,
      [req.user.id, req.user.email, id]);
    if (!rowCount) {
      const { rows: [l] } = await pool.query(`SELECT id FROM leads WHERE id = $1`, [id]);
      return deny(res, l ? 400 : 404, l ? "lead already claimed" : "lead not found");
    }
    await access.logActivity(req, "lead_claimed", `lead:${id}`);
    res.json({ ok: true });
  }));

  /* ================= Start a call =================
     Creates the call record FIRST (the record is the tracking). With
     telephony configured, the browser then connects via /voice-token +
     the Voice JS SDK, passing this call's id; the number dialed comes
     from the lead record in the /voice TwiML — never from the client. */
  r.post("/call", ...access.requireTab("crm"), wrap(async (req, res) => {
    const leadId = Number(req.body && req.body.lead_id);
    if (!leadId) return deny(res, 400, "lead_id required");
    const { rows: [lead] } = await pool.query(`SELECT * FROM leads WHERE id = $1`, [leadId]);
    if (!lead) return deny(res, 404, "lead not found");
    if (!owns(req.user, lead)) return deny(res, 403, "not your lead");
    if (!lead.phone) return deny(res, 400, "this lead has no phone number on file");
    const { rows: [call] } = await pool.query(
      `INSERT INTO access.calls (lead_id, caller_id, status) VALUES ($1,$2,$3) RETURNING *`,
      [leadId, req.user.id, twilioOn() ? "initiated" : "manual"]);
    await pool.query(
      `UPDATE leads SET call_attempts = call_attempts + 1, first_contact_at = coalesce(first_contact_at, now()),
              status = CASE WHEN status = 'new' THEN 'called' ELSE status END WHERE id = $1`, [leadId]);
    await access.logActivity(req, "call_initiated", `lead:${leadId}`, { call: call.id, telephony: twilioOn() });
    res.json({ ok: true, call, telephony: twilioOn(),
      ...(twilioOn() ? {} : { message: "telephony not configured — call record created; dial the lead and log the disposition" }) });
  }));

  /* Browser capability token for the Voice JS SDK. */
  r.get("/voice-token", ...access.requireTab("crm"), wrap(async (req, res) => {
    if (!twilioOn()) return deny(res, 503, "telephony not configured");
    const twilio = require("twilio");
    const token = new twilio.jwt.AccessToken(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_API_KEY_SID, process.env.TWILIO_API_KEY_SECRET, { identity: `u${req.user.id}`, ttl: 3600 });
    token.addGrant(new twilio.jwt.AccessToken.VoiceGrant({ outgoingApplicationSid: process.env.TWILIO_TWIML_APP_SID, incomingAllow: false }));
    res.json({ token: token.toJwt(), identity: `u${req.user.id}` });
  }));

  /* ================= Disposition — drives the cadence =================
     No disposition = the call didn't happen (spec rule). The outcome
     schedules the next touch as an access.assignments follow-up and
     moves the lead inside the LIVE status vocabulary
     ('new','called','booked','not_interested'). */
  r.post("/disposition", ...access.requireTab("crm"), wrap(async (req, res) => {
    const b = req.body || {}, callId = Number(b.call_id), disp = String(b.disposition || "");
    if (!callId || !DISPOSITIONS.includes(disp)) return deny(res, 400, "call_id and a valid disposition are required");
    const { rows: [call] } = await pool.query(`SELECT * FROM access.calls WHERE id = $1`, [callId]);
    if (!call) return deny(res, 404, "call not found");
    if (!req.user.is_ceo && call.caller_id !== req.user.id) return deny(res, 403, "not your call");
    const callbackAt = b.callback_at && !isNaN(Date.parse(b.callback_at)) ? new Date(b.callback_at) : null;
    await pool.query(`UPDATE access.calls SET disposition = $2, note = coalesce($3, note),
        status = CASE WHEN status = 'manual' THEN 'manual' ELSE status END, updated_at = now() WHERE id = $1`,
      [callId, disp, b.note ? String(b.note).slice(0, 2000) : null]);
    const { rows: [lead] } = await pool.query(`SELECT * FROM leads WHERE id = $1`, [call.lead_id]);
    const { rows: [caller] } = await pool.query(`SELECT manager_id FROM access.users WHERE id = $1`, [call.caller_id]);
    const assignedBy = (caller && caller.manager_id) || call.caller_id;
    const plus = days => new Date(Date.now() + days * 86400e3);
    let nextTouch = null, status = lead.status === "new" ? "called" : lead.status;
    if (disp === "answered") nextTouch = callbackAt || plus(3);
    else if (disp === "no_answer") nextTouch = lead.call_attempts >= 3 ? plus(3) : plus(1);
    else if (disp === "callback") nextTouch = callbackAt || plus(1);
    else if (disp === "not_interested") { status = "not_interested"; nextTouch = null; }
    else if (disp === "qualified") {
      await pool.query(`INSERT INTO access.assignments (target_type, target_id, title, note, assigned_to, assigned_by, due_at)
        VALUES ('lead', $1, $2, $3, $4, $5, now())`,
        [String(lead.id), `Qualified lead — book the screening Zoom: ${lead.company_name}`, b.note ? String(b.note).slice(0, 500) : null, call.caller_id, assignedBy]);
      await access.logActivity(req, "lead_qualified", `lead:${lead.id}`, { call: callId });
    }
    await pool.query(`UPDATE leads SET status = $2, next_touch_at = $3 WHERE id = $1`, [lead.id, status, nextTouch]);
    if (nextTouch) await pool.query(`INSERT INTO access.assignments (target_type, target_id, title, note, assigned_to, assigned_by, due_at)
        VALUES ('lead', $1, $2, $3, $4, $5, $6)`,
      [String(lead.id), `Follow-up call — ${lead.company_name}`, null, call.caller_id, assignedBy, nextTouch]);
    await access.logActivity(req, "call_disposition", `lead:${lead.id}`, { call: callId, disposition: disp, next_touch_at: nextTouch });
    res.json({ ok: true, disposition: disp, lead_status: status, next_touch_at: nextTouch });
  }));

  /* CEO trigger: run one auto-assignment pass right now. */
  r.post("/admin/auto-assign", ...access.requireCeo, wrap(async (req, res) => res.json(await runAutoAssign())));

  /* ================= Twilio webhooks (signature-gated) ================= */
  r.post("/voice", wrap(async (req, res) => {
    if (!sigOk(req)) return res.status(403).type("text/plain").send("invalid signature");
    const twilio = require("twilio");
    const vr = new twilio.twiml.VoiceResponse();
    const callId = Number((req.body && (req.body.call_id || req.body.CallId)) || req.query.call_id);
    const { rows: [call] } = callId ? await pool.query(`SELECT * FROM access.calls WHERE id = $1`, [callId]) : { rows: [] };
    const { rows: [lead] } = call ? await pool.query(`SELECT phone FROM leads WHERE id = $1`, [call.lead_id]) : { rows: [] };
    if (!call || !lead || !lead.phone) { vr.say(CONSENT_LINE); vr.say("This call cannot be completed."); vr.hangup(); return res.type("text/xml").send(vr.toString()); }
    if (req.body.CallSid) await pool.query(`UPDATE access.calls SET twilio_call_sid = $2, status = 'ringing', updated_at = now() WHERE id = $1`, [call.id, req.body.CallSid]);
    vr.say(CONSENT_LINE);   // caller leg hears the recording notice before the dial
    const dial = vr.dial({ callerId: process.env.TWILIO_CALLER_ID, record: "record-from-answer-dual",
      recordingStatusCallback: base() + "/api/caller/twilio/recording", recordingStatusCallbackMethod: "POST" });
    dial.number({ statusCallback: base() + "/api/caller/twilio/status", statusCallbackMethod: "POST",
      url: base() + "/api/caller/twilio/consent", method: "POST" }, lead.phone);   // callee leg gets the consent whisper via /twilio/consent
    res.type("text/xml").send(vr.toString());
  }));

  r.post("/twilio/consent", (req, res) => {
    if (!sigOk(req)) return res.status(403).type("text/plain").send("invalid signature");
    const vr = new (require("twilio").twiml.VoiceResponse)();
    vr.say(CONSENT_LINE);
    res.type("text/xml").send(vr.toString());
  });

  r.post("/twilio/status", wrap(async (req, res) => {
    if (!sigOk(req)) return res.status(403).type("text/plain").send("invalid signature");
    const b = req.body || {};
    if (b.CallSid) await pool.query(`UPDATE access.calls SET status = $2, duration_seconds = coalesce($3, duration_seconds), updated_at = now() WHERE twilio_call_sid = $1`,
      [b.CallSid, TWILIO_STATUS[b.CallStatus] || "in-progress", b.CallDuration ? Number(b.CallDuration) : null]);
    res.type("text/plain").send("");
  }));

  r.post("/twilio/recording", wrap(async (req, res) => {
    if (!sigOk(req)) return res.status(403).type("text/plain").send("invalid signature");
    const b = req.body || {};
    if (b.CallSid && b.RecordingUrl && b.RecordingStatus === "completed")
      await pool.query(`UPDATE access.calls SET recording_url = $2, updated_at = now() WHERE twilio_call_sid = $1`, [b.CallSid, b.RecordingUrl + ".mp3"]);
    res.type("text/plain").send("");
  }));

  r.use((err, req, res, next) => { console.error("caller error:", err); deny(res, 500, "something went wrong"); });

  return { router: r, runAutoAssign };
};
