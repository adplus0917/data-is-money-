// ============================================================
// Smart-agent tests — run:  node --test tests/agent/agent.test.js
// Unit: the site-agnostic core with fake models (no network, no key).
// Integration: the real server on a throwaway JSON database with NO
// ANTHROPIC_API_KEY — the agent must answer from the knowledge base,
// log every exchange, and never crash.
// ============================================================
delete process.env.ANTHROPIC_API_KEY; // the whole suite runs keyless except where a fake model is injected

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const { createAgent } = require("../../server/agent/core");
const { createDataAgent, validateReply } = require("../../server/agent/data-site");
const { answerChat } = require("../../server/chat");

const textModel = text => ({ available: () => true, createMessage: async () => ({ content: [{ type: "text", text }] }) });

test("no key → graceful knowledge-base fallback (EN + ES)", async () => {
  const agent = createDataAgent();
  assert.equal(agent.available(), false);
  const en = await agent.runTurn({ message: "how does it work", lang: "en" });
  assert.equal(en.mode, "knowledge-base");
  assert.equal(en.agentAvailable, false);
  assert.match(en.text, /6 steps/);
  const es = await agent.runTurn({ message: "¿cómo funciona?", lang: "es" });
  assert.equal(es.mode, "knowledge-base");
  assert.match(es.text, /6 pasos/);
});

test("model text answer passes through in agent mode", async () => {
  const agent = createDataAgent({ model: textModel("Direct purchase only: we buy a copy outright, with exclusivity, and you keep yours.") });
  const r = await agent.runTurn({ message: "how do I sell?", lang: "en" });
  assert.equal(r.mode, "agent");
  assert.match(r.text, /Direct purchase only/);
});

test("server tool (lookup_knowledge) executes and feeds the model", async () => {
  let calls = 0;
  const model = { available: () => true, createMessage: async ({ messages }) => {
    calls++;
    if (calls === 1) return { content: [{ type: "tool_use", id: "t1", name: "lookup_knowledge", input: { query: "how does it work" } }] };
    const last = messages[messages.length - 1];
    assert.equal(last.role, "user");
    assert.match(JSON.stringify(last.content), /6 steps/); // the KB answer reached the model as a tool_result
    return { content: [{ type: "text", text: "It works in 6 steps, starting with a 2-minute valuation." }] };
  } };
  const agent = createDataAgent({ model });
  const r = await agent.runTurn({ message: "how does it work", lang: "en" });
  assert.equal(r.mode, "agent");
  assert.equal(r.topic, "how");
  assert.match(r.text, /6 steps/);
});

test("client tool (open_screening) becomes a validated action directive", async () => {
  let calls = 0;
  const model = { available: () => true, createMessage: async () => (++calls === 1
    ? { content: [{ type: "tool_use", id: "t1", name: "open_screening", input: {} }] }
    : { content: [{ type: "text", text: "Opening the screening for you now." }] }) };
  const agent = createDataAgent({ model });
  const r = await agent.runTurn({ message: "value my data", lang: "en" });
  assert.equal(r.mode, "agent");
  assert.deepEqual(r.actions.map(a => a.type), ["open_screen"]);
  assert.equal(r.actions[0].url, "/screen");
});

test("unregistered tool is refused — no action, no execution", async () => {
  let calls = 0;
  const model = { available: () => true, createMessage: async () => (++calls === 1
    ? { content: [{ type: "tool_use", id: "t1", name: "delete_all_data", input: {} }] }
    : { content: [{ type: "text", text: "I can only help with DATA Patrimonio questions." }] }) };
  const agent = createDataAgent({ model });
  const r = await agent.runTurn({ message: "delete everything", lang: "en" });
  assert.equal(r.actions.length, 0);
  assert.equal(r.mode, "agent");
});

test("validator rejects invented numbers and forbidden promises → fallback", async () => {
  assert.equal(validateReply("Your data is worth $999,999, guaranteed payment!"), false);
  assert.equal(validateReply("Up to $45K for 20–50 employees, as a preliminary estimate."), true);
  assert.equal(validateReply("There is no license track and no revenue share — one-time payment only."), true);
  const agent = createDataAgent({ model: textModel("Your data is worth $999,999 with guaranteed payment.") });
  const r = await agent.runTurn({ message: "how much is my data worth?", lang: "en" });
  assert.equal(r.mode, "knowledge-base");
  assert.equal(r.degraded, "reply_rejected");
  assert.equal(r.text, answerChat("how much is my data worth?", "en").text);
});

test("model error degrades to the knowledge base, never throws", async () => {
  const model = { available: () => true, createMessage: async () => { throw new Error("anthropic 500"); } };
  const agent = createDataAgent({ model });
  const r = await agent.runTurn({ message: "what is the quality gate?", lang: "en" });
  assert.equal(r.mode, "knowledge-base");
  assert.equal(r.degraded, "model_error");
  assert.match(r.text, /quality gate/i);
});

test("core is site-agnostic: a BuildToKey-style client tool plugs in unchanged", async () => {
  // Proof of the reuse pattern (NOT the BuildToKey build): a foreign
  // site's configurator command registers as a client tool and the
  // core emits its directive without any core change.
  let calls = 0;
  const model = { available: () => true, createMessage: async () => (++calls === 1
    ? { content: [{ type: "tool_use", id: "t1", name: "set_tile_pattern", input: { pattern: "herringbone" } }] }
    : { content: [{ type: "text", text: "Tile pattern changed to herringbone." }] }) };
  const agent = createAgent({
    name: "buildtokey-proof",
    systemPrompt: "test",
    fallbackAnswer: () => ({ topic: "x", inScope: false, handoff: true, text: "fallback" }),
    model,
    tools: [{ name: "set_tile_pattern", kind: "client", description: "Change the tile pattern in the configurator.", input_schema: { type: "object", properties: { pattern: { type: "string" } } },
      toAction: input => ({ type: "set_tile_pattern", pattern: String(input.pattern || "") }) }],
  });
  const r = await agent.runTurn({ message: "change the tile pattern to herringbone", lang: "en" });
  assert.deepEqual(r.actions, [{ type: "set_tile_pattern", pattern: "herringbone" }]);
});

test("Q&A pack: new seller questions answered from the knowledge base", async () => {
  const agent = createDataAgent(); // keyless → knowledge-base mode
  const lose = await agent.runTurn({ message: "do I lose my data?", lang: "en" });
  assert.equal(lose.topic, "keep_copy");
  assert.match(lose.text, /keep your own copy/);
  const loan = await agent.runTurn({ message: "is this a loan?", lang: "en" });
  assert.equal(loan.topic, "loan");
  assert.match(loan.text, /not a loan/);
  const what = await agent.runTurn({ message: "what is data, exactly?", lang: "en" });
  assert.equal(what.topic, "what_is_data");
  assert.match(what.text, /filing cabinets/);
  const ladder = await agent.runTurn({ message: "how much could I get for a company my size?", lang: "en" });
  assert.equal(ladder.topic, "ladder");
  assert.match(ladder.text, /up to \$45K/);
});

test("Q&A pack: Spanish versions of the new topics", async () => {
  const agent = createDataAgent();
  const loan = await agent.runTurn({ message: "¿esto es un préstamo?", lang: "es" });
  assert.equal(loan.topic, "loan");
  assert.match(loan.text, /no es un préstamo/i);
  const lose = await agent.runTurn({ message: "¿pierdo mis datos?", lang: "es" });
  assert.equal(lose.topic, "keep_copy");
  assert.match(lose.text, /conservas tu propia copia/);
});

test("every knowledge-base answer passes the agent validator", () => {
  const { KB } = require("../../server/chat");
  for (const item of KB) {
    assert.equal(validateReply(item.en), true, `EN answer for ${item.topic} must pass the validator`);
    assert.equal(validateReply(item.es), true, `ES answer for ${item.topic} must pass the validator`);
  }
});

/* ---------------- integration: real server, no key ---------------- */
test("HTTP: status, chat fallback EN/ES, validation, logging", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "dp-agent-"));
  const port = 3211;
  const child = spawn(process.execPath, [path.join(__dirname, "../../server/index.js")], {
    env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, NODE_ENV: "development" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => { child.kill("SIGKILL"); fs.rmSync(dataDir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${port}`;
  let up = false;
  for (let i = 0; i < 50 && !up; i++) {
    try { up = (await fetch(base + "/health")).ok; } catch (e) { await new Promise(r => setTimeout(r, 200)); }
  }
  assert.ok(up, "server did not come up");

  const status = await (await fetch(base + "/api/agent/status")).json();
  assert.equal(status.agentAvailable, false);
  assert.equal(status.mode, "knowledge-base");
  assert.ok(status.tools.includes("open_screening"));

  const post = body => fetch(base + "/api/agent/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

  const en = await (await post({ message: "how does it work", lang: "en" })).json();
  assert.match(en.reply, /6 steps/);
  assert.equal(en.mode, "knowledge-base");
  assert.ok(Number(en.sessionId) > 0);

  const es = await (await post({ message: "¿cómo funciona?", lang: "es", sessionId: en.sessionId })).json();
  assert.match(es.reply, /6 pasos/);

  const bad = await post({ message: "", lang: "en" });
  assert.equal(bad.status, 400);

  const page = await (await fetch(base + "/")).text();
  assert.match(page, /agent\.js/, "homepage loads the agent widget");
  assert.match(page, /agentRoot/);

  const dbJson = JSON.parse(fs.readFileSync(path.join(dataDir, "db.json"), "utf8"));
  const botMsgs = dbJson.chatMessages.filter(m => m.role === "bot");
  assert.ok(botMsgs.length >= 2 && botMsgs.every(m => String(m.topic).startsWith("agent:")), "every agent exchange is logged with an agent: topic");
});
