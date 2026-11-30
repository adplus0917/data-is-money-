// ============================================================
// Agent model provider — Anthropic Messages API, rented by the call.
// The key is read from the environment ONLY (ANTHROPIC_API_KEY — on
// Render this is the DP-Vault key Miguel created in his own account
// and connected Nov 30 2026). Never hardcode a key here.
// No key (or no fetch) → available() is false and the agent core
// degrades to the site's curated knowledge base. This module never
// throws at load time and never crashes the site.
// Model name: ANTHROPIC_MODEL env, default claude-sonnet-4-5.
// ============================================================

const API_URL = "https://api.anthropic.com/v1/messages";
const API_VERSION = "2023-06-01";

function available() {
  return !!(process.env.ANTHROPIC_API_KEY && process.env.ANTHROPIC_API_KEY.trim());
}

function modelName() {
  return process.env.ANTHROPIC_MODEL || "claude-sonnet-4-5";
}

// One Messages API call. Returns the parsed response JSON
// ({ content: [ {type:"text",...} | {type:"tool_use",...} ], stop_reason }).
// Throws on HTTP/ network failure — the core catches and falls back.
async function createMessage({ system, messages, tools, maxTokens = 1024 }) {
  if (!available()) throw new Error("model unavailable: ANTHROPIC_API_KEY is not set");
  const body = { model: modelName(), max_tokens: maxTokens, system, messages };
  if (tools && tools.length) body.tools = tools;
  const r = await fetch(API_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": process.env.ANTHROPIC_API_KEY,
      "anthropic-version": API_VERSION,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error("anthropic " + r.status + ": " + ((j.error && j.error.message) || "request failed"));
  return j;
}

module.exports = { available, modelName, createMessage };
