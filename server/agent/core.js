// ============================================================
// Smart-agent CORE — site-agnostic, reusable across every site we
// build (DATA today, BuildToKey next). This is the layer WE own:
//   • the rules (each site's system prompt + reply validator),
//   • the tools/actions the agent may use inside that site,
//   • the memory it is handed (short conversation history),
//   • the log hook (every turn is recorded by the caller).
// The foundation model is rented by the call (server/agent/model.js)
// and is swappable: createAgent accepts any { available, createMessage }.
//
// COMMAND-STYLE ACTIONS (the Gamma-style part): tools come in two kinds.
//   kind "server" — executed here, result fed back to the model
//                   (e.g. lookup_knowledge).
//   kind "client" — NOT executed here. The core validates the call
//                   against the site's registered tool list (an
//                   allowlist by construction: unregistered tools can
//                   never produce an action) and returns a structured
//                   action directive the page executes, e.g.
//                   { type: "open_screen", url: "/screen" }.
// BuildToKey plugs in the same way: register client tools like
// set_tile_pattern / set_cabinet_style / set_color / request_render
// whose directives its configurator executes — no core changes.
//
// GRACEFUL DEGRADATION: no model key, a model error, an empty reply
// or a reply that fails the site's validator → the site's curated
// fallback answer is returned with mode "knowledge-base". The core
// never throws to the route.
// ============================================================

const defaultModel = require("./model");

function createAgent(opts) {
  const {
    name = "site-agent",
    systemPrompt = "",
    tools = [],
    fallbackAnswer,                 // (message, lang) → { topic, inScope, handoff, text }
    validateReply = null,           // (text, ctx) → true | false
    model = defaultModel,
    maxToolRounds = 3,
    log = () => {},
  } = opts || {};
  if (typeof fallbackAnswer !== "function") throw new Error("createAgent: fallbackAnswer is required");

  const serverTools = tools.filter(t => t.kind === "server");
  const clientTools = tools.filter(t => t.kind === "client");
  const apiTools = tools.map(t => ({ name: t.name, description: t.description, input_schema: t.input_schema || { type: "object", properties: {} } }));

  const fallback = (message, lang, why) => {
    const ans = fallbackAnswer(message, lang);
    return { text: ans.text, topic: ans.topic, inScope: ans.inScope, handoff: ans.handoff, actions: [], mode: "knowledge-base", agentAvailable: model.available(), ...(why ? { degraded: why } : {}) };
  };

  // runTurn({ message, lang, history }) → { text, topic, inScope, handoff, actions, mode, agentAvailable }
  async function runTurn({ message, lang = "en", history = [] }) {
    const l = lang === "es" ? "es" : "en";
    if (!model.available()) return fallback(message, l, "no_model_key");
    try {
      const messages = [];
      for (const h of (history || []).slice(-6)) {
        if (h && (h.role === "user" || h.role === "assistant") && typeof h.text === "string" && h.text.trim())
          messages.push({ role: h.role, content: h.text.slice(0, 2000) });
      }
      messages.push({ role: "user", content: String(message) });

      const actions = [];
      let topic = "agent";
      for (let round = 0; round <= maxToolRounds; round++) {
        const resp = await model.createMessage({ system: systemPrompt, messages, tools: apiTools });
        const blocks = Array.isArray(resp.content) ? resp.content : [];
        const toolUses = blocks.filter(b => b && b.type === "tool_use");
        const text = blocks.filter(b => b && b.type === "text").map(b => b.text).join("\n").trim();

        if (!toolUses.length) {
          if (!text) return fallback(message, l, "empty_model_reply");
          if (validateReply && !validateReply(text, { lang: l, message })) {
            log({ action: "agent.reply_rejected", detail: { agent: name, reason: "validator" } });
            return fallback(message, l, "reply_rejected");
          }
          return { text, topic, inScope: true, handoff: actions.some(a => a.type === "handoff"), actions, mode: "agent", agentAvailable: true };
        }

        messages.push({ role: "assistant", content: blocks });
        const results = [];
        for (const tu of toolUses) {
          const st = serverTools.find(t => t.name === tu.name);
          const ct = clientTools.find(t => t.name === tu.name);
          if (st) {
            let out;
            try { out = await st.run(tu.input || {}, { lang: l, message }); }
            catch (e) { out = { error: String((e && e.message) || e) }; }
            if (out && out.topic) topic = out.topic;
            results.push({ type: "tool_result", tool_use_id: tu.id, content: JSON.stringify(out && out.result !== undefined ? out.result : out).slice(0, 4000) });
          } else if (ct) {
            const action = ct.toAction ? ct.toAction(tu.input || {}, { lang: l, message }) : null;
            if (action && action.type) actions.push(action);
            results.push({ type: "tool_result", tool_use_id: tu.id, content: JSON.stringify({ ok: !!action, action: action || null }) });
          } else {
            // Unregistered tool: refused, never executed, never emitted.
            log({ action: "agent.tool_refused", detail: { agent: name, tool: tu.name } });
            results.push({ type: "tool_result", tool_use_id: tu.id, content: JSON.stringify({ error: "tool not available on this site" }) });
          }
        }
        messages.push({ role: "user", content: results });
      }
      return fallback(message, l, "tool_rounds_exceeded");
    } catch (e) {
      log({ action: "agent.model_error", detail: { agent: name, error: String((e && e.message) || e).slice(0, 200) } });
      return fallback(message, l, "model_error");
    }
  }

  return { name, runTurn, available: () => model.available(), toolNames: tools.map(t => t.name) };
}

module.exports = { createAgent };
