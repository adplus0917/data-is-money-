// ============================================================
// Smart-agent routes — POST /api/agent/chat, GET /api/agent/status.
// The agent layer (server/agent/) is ours: rules, tools, memory,
// logging. The model is rented by the call (Anthropic, DP-Vault key
// via ANTHROPIC_API_KEY env). With no key configured the endpoint
// still answers — from the curated knowledge base — and status
// reports agentAvailable:false so the widget can show the plain
// "smart agent unavailable" note. It never crashes the site.
//
// LOGGING (standing rule: agent actions are logged): every exchange
// is written to the SAME chat tables as /api/chat (team panel →
// Chats, topic prefixed "agent:"), plus an audit entry per turn
// recording mode + emitted actions.
// ============================================================

const opt = require("./options");
const { createDataAgent } = require("./agent/data-site");

module.exports = function mountAgent(app, { db, limiter, log }) {
  const agent = createDataAgent({ log: log || (() => {}) });

  app.get("/api/agent/status", (req, res) => {
    res.json({ ok: true, agentAvailable: agent.available(), mode: agent.available() ? "agent" : "knowledge-base", tools: agent.toolNames });
  });

  app.post("/api/agent/chat", limiter(30, 10 * 60e3), async (req, res) => {
    const b = req.body || {};
    const message = opt.str(b.message, 1000);
    if (!message) return res.status(400).json({ error: "message required" });
    const lang = b.lang === "es" ? "es" : "en";
    const history = Array.isArray(b.history)
      ? b.history.slice(-6).map(h => ({ role: h && h.role === "assistant" ? "assistant" : "user", text: opt.str(h && h.text, 2000) })).filter(h => h.text)
      : [];
    try {
      let sid = Number(b.sessionId) || null;
      if (sid && !(await db.chatSessionExists(sid))) sid = null;
      const ans = await agent.runTurn({ message, lang, history });
      const v = await db.addChatMessage({ session_id: sid, role: "visitor", text: message, lang, ip: req.ip });
      sid = v.session_id;
      await db.addChatMessage({ session_id: sid, role: "bot", topic: "agent:" + ans.topic, text: ans.text, lang });
      if (log) log({ actor: "agent:data-patrimonio", action: "agent.chat", detail: { session: sid, mode: ans.mode, topic: ans.topic, actions: (ans.actions || []).map(a => a.type), ip: req.ip } });
      res.json({ sessionId: sid, reply: ans.text, topic: ans.topic, actions: ans.actions || [], mode: ans.mode, agentAvailable: ans.agentAvailable, handoff: ans.handoff });
    } catch (e) {
      console.error("agent chat failed", e);
      res.status(500).json({ error: "could not save" });
    }
  });

  return { agent };
};
