// ============================================================
// DATA site adapter for the smart-agent core (server/agent/core.js).
// Everything DATA-specific lives here: the standing rules Miguel set,
// the knowledge base (the SAME curated copy as the rule-based chat in
// server/chat.js — the site's own approved words, nothing invented),
// and the DATA tools/actions. The core stays site-agnostic so the
// identical agent ships on BuildToKey, HIGHGROUND, Horizon next.
//
// STANDING RULES baked into the prompt + validator:
//   • Direct buyers only — never brokers or intermediaries.
//   • ONE model only: buy a copy outright, with exclusivity; the
//     seller always keeps their own copy. No license track, no
//     revenue share, no percentages.
//   • No invented numbers: the only money figures the agent may state
//     are the published up-to ladder amounts (validator-enforced).
//   • Valuations are preliminary estimates; no upfront payment; no
//     guaranteed sale; no deals closed yet (honest launch status).
//   • DATA data stays in our system; folio details never shown in chat.
// ============================================================

const { createAgent } = require("./core");
const { answerChat, KB } = require("../chat");

const WA_LINK = "https://wa.me/18136183851";

// The published up-to ladder (public/app.js UPTO_BY_EMPBAND — display
// ceilings by employee band on /screen; the CRM keeps the engine's
// true numbers internally). These are the ONLY money amounts the
// agent may ever state.
const LADDER = [
  ["under 20 employees", "$10K"],
  ["20–50 employees", "$45K"],
  ["51–150 employees", "$200K"],
  ["151–500 employees", "$900K"],
  ["over 500 employees", "$4M"],
];

const digest = [
  "PUBLISHED UP-TO LADDER (screening page, by employee band): " + LADDER.map(([b, v]) => `${b}: up to ${v}`).join("; ") + ". Where a range is shown on the homepage there is a $40K floor. These are 'up to' ceilings, never promises.",
  ...KB.map(k => `TOPIC ${k.topic} — EN: ${k.en} ES: ${k.es}`),
].join("\n");

const SYSTEM_PROMPT = [
  "You are the built-in smart agent of DATA Patrimonio / Data Is Money (dataismoney.ai), living inside the website. Visitors ask you questions and give you commands; you answer and, when a command matches one of your tools, you use it.",
  "Answer in the visitor's language (English or Spanish). Be brief, plain and helpful — 1 to 4 short sentences unless a list is genuinely needed.",
  "KNOWLEDGE — answer ONLY from this approved knowledge base; if it does not cover a question, say so plainly and offer the handoff (WhatsApp or email). Never invent facts, numbers, terms or promises.",
  digest,
  "RULES YOU MUST OBEY:",
  "1. We deal with DIRECT BUYERS ONLY — never brokers, introducers or intermediaries.",
  "2. The ONLY way to sell is Direct purchase: we buy a copy of the seller's data outright, WITH EXCLUSIVITY, one-time payment after the quality gate. The seller ALWAYS keeps their own copy. There is NO license track, NO revenue share, NO percentage of future sales.",
  "3. The only money figures you may state are the published up-to ladder amounts above, always framed as 'up to' preliminary estimates. Never quote any other amount, range or price.",
  "4. No upfront payment, ever. No guaranteed sale. We are launching now and have NOT closed any deals yet — say so honestly if asked.",
  "5. Never show or ask for folio details, personal identifiers, or anything about a specific person's submission in chat — direct the visitor to the team with their folio number.",
  "6. Commands: if the visitor wants to start valuing their data or do the screening, call open_screening. If they want a human, call open_whatsapp (or tell them about the email option). Use lookup_knowledge before answering factual questions when you are unsure of the exact approved wording.",
].join("\n\n");

// Validator: no invented money + no forbidden promises. Any $ amount
// in the reply must appear in the knowledge digest (ladder included).
const ALLOWED_AMOUNTS = new Set((digest.match(/\$\d[\d,]*(?:\.\d+)?[KM]?/g) || []).map(s => s.replace(/,/g, "")));
const FORBIDDEN = [
  /guaranteed (sale|payment|price|offer|income)/i,
  /pago garantizado/i,
  /revenue share of/i,
  /reparto de ingresos del/i,
  /we (work|partner) with brokers/i,
  /trabajamos con (corredores|intermediarios)/i,
  /upfront payment is (available|offered|possible)/i,
  /hay pago por adelantado/i,
];
function validateReply(text) {
  const amounts = String(text).match(/\$\d[\d,]*(?:\.\d+)?[KM]?/g) || [];
  for (const a of amounts) if (!ALLOWED_AMOUNTS.has(a.replace(/,/g, ""))) return false;
  for (const re of FORBIDDEN) if (re.test(text)) return false;
  return true;
}

const TOOLS = [
  {
    name: "lookup_knowledge",
    kind: "server",
    description: "Look up the approved DATA Patrimonio knowledge base for a visitor question. Returns the curated answer and its topic. Use before answering factual questions when unsure of the exact approved wording.",
    input_schema: { type: "object", properties: { query: { type: "string", description: "The visitor's question, verbatim or lightly rephrased." } }, required: ["query"] },
    run: (input, ctx) => {
      const ans = answerChat(String((input && input.query) || ctx.message || ""), ctx.lang);
      return { topic: ans.topic, result: { topic: ans.topic, inScope: ans.inScope, answer: ans.text } };
    },
  },
  {
    name: "open_screening",
    kind: "client",
    description: "Command: take the visitor to the screening page (/screen) where they answer a few questions and see how much their data could be worth. Use when the visitor wants to start, get a quote, value their data, or sell.",
    input_schema: { type: "object", properties: {} },
    toAction: () => ({ type: "open_screen", url: "/screen", label: { en: "Start the screening", es: "Empezar la evaluación" } }),
  },
  {
    name: "open_whatsapp",
    kind: "client",
    description: "Command: hand the visitor to a human on WhatsApp. Use when they ask for a person, a phone call, or something the knowledge base does not cover.",
    input_schema: { type: "object", properties: {} },
    toAction: () => ({ type: "open_url", url: WA_LINK, label: { en: "Continue on WhatsApp", es: "Seguir por WhatsApp" } }),
  },
  {
    name: "show_contact",
    kind: "client",
    description: "Command: show the visitor the contact section (email form) of this page. Use when they prefer email over WhatsApp.",
    input_schema: { type: "object", properties: {} },
    toAction: () => ({ type: "show_contact", label: { en: "Go to contact", es: "Ir a contacto" } }),
  },
];

function createDataAgent({ model, log } = {}) {
  return createAgent({
    name: "data-patrimonio",
    systemPrompt: SYSTEM_PROMPT,
    tools: TOOLS,
    fallbackAnswer: answerChat,
    validateReply,
    ...(model ? { model } : {}),
    ...(log ? { log } : {}),
  });
}

module.exports = { createDataAgent, SYSTEM_PROMPT, TOOLS, validateReply, ALLOWED_AMOUNTS };
