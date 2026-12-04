// 21 — The in-platform agent. "We rent the intelligence, we own the tools,
// the rules and the data." A foundation model (via API, when ANTHROPIC_API_KEY is
// set) decides which tool to call; OUR code executes it and enforces every rule.
// Without a key, a built-in command parser handles the common requests, so the
// agent works offline and in tests.
// Hard limits: the agent never writes a price and never confirms a priced change —
// it PROPOSES; the user confirms (R3). Every turn is kept as memory.

import { all, one, run } from '../core/db.ts';
import { App, BUILDER_ROLES, HttpError, bad, forbidden, need, newId, now, requireFields } from '../core/http.ts';
import { configure, previewChange, registerFor } from '../core/register.ts';
import { appendHomeEvent, catalogFor, loadProject, observe, saveProject } from '../core/repo.ts';
import { homeAccess } from './19-home-record.ts';
import { shiftSchedule } from './11-schedule.ts';
import { runWarrantyHandover } from './18-warranty-reg.ts';
import { watch } from './25-liens.ts';
import { ensureModel, submitRender } from './37-design.ts';
import type { Level } from '../core/types.ts';

// ---------- Tools: the only things the agent can do ----------
export const TOOLS = [
  { name: 'show_register', description: 'Show the live price sheet (register) of a project: lines, total, budget, pending prices.', input_schema: { type: 'object', properties: { projectId: { type: 'string' } }, required: ['projectId'] } },
  { name: 'propose_option', description: 'Propose changing one design category to a level (entry, mid, high) or a specific library item. Returns the price change; the buyer must confirm it.', input_schema: { type: 'object', properties: { projectId: { type: 'string' }, category: { type: 'string' }, level: { type: 'string', enum: ['entry', 'mid', 'high'] }, itemId: { type: 'string' } }, required: ['projectId', 'category'] } },
  { name: 'shift_schedule', description: 'Move the build schedule by a number of workdays (positive = behind). A week is 5 workdays.', input_schema: { type: 'object', properties: { projectId: { type: 'string' }, workdays: { type: 'integer' }, reason: { type: 'string' }, taskKey: { type: 'string' } }, required: ['projectId', 'workdays', 'reason'] } },
  { name: 'open_warranty_ticket', description: 'Open a warranty ticket on a home for the homeowner.', input_schema: { type: 'object', properties: { homeId: { type: 'string' }, category: { type: 'string' }, description: { type: 'string' } }, required: ['homeId', 'category', 'description'] } },
  { name: 'create_option', description: 'Create a new option in the builder library (never with a price — the builder prices it).', input_schema: { type: 'object', properties: { category: { type: 'string' }, section: { type: 'string' }, name: { type: 'string' }, level: { type: 'string', enum: ['entry', 'mid', 'high'] } }, required: ['category', 'name', 'level'] } },
  { name: 'set_finish_detail', description: 'Write a design note on one category of a project (color, finish, placement). Never a price — if the note changes cost the builder must price it.', input_schema: { type: 'object', properties: { projectId: { type: 'string' }, category: { type: 'string' }, note: { type: 'string' } }, required: ['projectId', 'category', 'note'] } },
  { name: 'request_render', description: 'Queue a rendering of the current design (exterior or a room) for the builder to produce.', input_schema: { type: 'object', properties: { projectId: { type: 'string' }, view: { type: 'string' }, note: { type: 'string' } }, required: ['projectId', 'view'] } },
  { name: 'run_permit_lien_watch', description: 'Check a project for permit, inspection and lien problems and list anything that blocks a draw.', input_schema: { type: 'object', properties: { projectId: { type: 'string' } }, required: ['projectId'] } },
  { name: 'run_warranty_handover', description: 'At handover, generate every missing warranty registration sheet for a home and queue it for signature.', input_schema: { type: 'object', properties: { homeId: { type: 'string' } }, required: ['homeId'] } },
] as const;

type ToolName = (typeof TOOLS)[number]['name'];

// ---------- Home Record page agent (Dec 3, 2026) ----------
// The /home-record "describe the problem" entry runs over THIS module's
// real warranty tool + module 19's homeAccess — the same creation path
// the in-app agent (/agent/command) and the model use. The page entry is
// propose -> confirm: describing a problem stores a PENDING proposal and
// opens NOTHING; only the confirm route creates the ticket, which then
// shows on the home's record (warranty_opened event + the Warranty desk).
export function createWarrantyTicket(c: any, homeId: string, category: string, description: string): { ticketId: string; routedTo: string } {
  const isBuilder = c.auth.isAdmin || BUILDER_ROLES.includes(c.auth.role);
  const { home, isOwner } = homeAccess(c.db, c.auth, homeId);
  if (!isOwner && !isBuilder) throw forbidden();
  const id = newId('wt');
  const data = { category: String(category).slice(0, 40), description: String(description).slice(0, 4000), photoSha256: null, openedBy: c.auth.accountId, routedTo: 'builder', manufacturerTenantId: null, resolution: null, openedVia: 'agent' };
  run(c.db, 'INSERT INTO warranty_tickets (id, tenant_id, home_id, json, status, updated_at) VALUES (?,?,?,?,?,?)', id, home.tenant_id, home.id, JSON.stringify(data), 'open', now());
  appendHomeEvent(c.db, home.id, 'warranty_opened', { ticketId: id, category: data.category, via: 'agent' }, c.auth.accountId, isBuilder);
  observe(c.db, home.tenant_id, 'warranty_ticket', null, { category: data.category });
  return { ticketId: id, routedTo: 'builder' };
}

const HOME_PROBLEM_CATS: Array<[RegExp, string]> = [[/roof|techo|shingle/, 'roof'], [/leak|plumb|pipe|toilet|faucet|drip|fuga|agua/, 'plumbing'], [/electric|outlet|breaker|spark|luz/, 'electrical'], [/\bac\b|a\/c|hvac|air condition|aire|cooling|heating/, 'hvac'], [/appliance|fridge|refrigerator|oven|dishwasher|washer|dryer/, 'appliance'], [/crack|wall|ceiling|floor|door|window/, 'general']];
export function warrantyCategoryFor(text: string): string {
  const t = String(text ?? '').toLowerCase();
  return HOME_PROBLEM_CATS.find(([re]) => re.test(t))?.[1] ?? 'general';
}
export function isHomeProblem(text: string): boolean {
  const t = String(text ?? '').toLowerCase();
  return /leak|broken|not working|doesn.t work|won.t|no cold|not cooling|not heating|crack|drip|flood|stain|spark|damage|problem|issue|repair|warranty|ticket|claim|fuga|roto|no funciona/.test(t);
}
export function homeRecordProblemAnswer(text: string): string {
  const category = warrantyCategoryFor(text);
  return `I'm the Home Record agent, working on this home's own record. That sounds like a ${category} problem, and the way it opens here is: signed in, describe the problem and I propose a warranty ticket on the home's record — nothing is opened until you confirm it, and only the confirm creates the ticket the Warranty desk and the home's record show. Signed out, I cannot open a ticket for you: sign in on this page so the ticket lands on YOUR home's record, then describe the problem and confirm. No ticket has been opened yet, and I will not invent one.`;
}

function execTool(c: any, name: ToolName, input: any): any {
  const isBuilder = c.auth.isAdmin || BUILDER_ROLES.includes(c.auth.role);
  switch (name) {
    case 'show_register': {
      if (!isBuilder) throw forbidden();
      const p = loadProject(c.db, c.auth, input.projectId);
      const r = registerFor(p, catalogFor(c.db, p));
      return { totalCents: r.totalCents, budgetCents: r.budgetCents, remainingCents: r.remainingCents, pending: r.pendingLabels, preliminary: r.preliminaryLabels, lines: r.lines.map((l) => ({ label: l.label, priceCents: l.priceCents })) };
    }
    case 'propose_option': {
      if (!isBuilder) throw forbidden();
      const p = loadProject(c.db, c.auth, input.projectId);
      const cat = catalogFor(c.db, p);
      const item = input.itemId ? cat.library.get(input.itemId) : [...cat.library.values()].find((i) => i.category === input.category && i.level === input.level);
      if (!item) return { error: `No ${input.level ?? ''} option in ${input.category}` };
      if (p.selections[item.category] === item.id) return { info: `${item.name} is already picked` };
      const pv = previewChange(p, cat, item.category, item.id);
      const id = newId('prop');
      run(c.db, 'INSERT INTO agent_proposals (id, tenant_id, account_id, project_id, json, status, created_at) VALUES (?,?,?,?,?,?,?)', id, c.auth.tenantId, c.auth.accountId, p.id, JSON.stringify({ category: item.category, itemId: item.id, name: item.name, preview: pv }), 'pending', now());
      return { proposalId: id, change: `${item.name} (${item.level})`, delta: pv.deltaLabel, newTotalCents: pv.newTotalCents, needsConfirmation: true };
    }
    case 'shift_schedule': {
      if (!isBuilder) throw forbidden();
      const r = shiftSchedule(c, input.projectId, input.workdays, String(input.reason ?? 'Agent command'), input.taskKey);
      return { task: r.taskName, shiftedWorkdays: r.shiftedWorkdays, finishBefore: r.finishBefore, finishAfter: r.finishAfter };
    }
    case 'open_warranty_ticket': {
      return createWarrantyTicket(c, input.homeId, input.category, input.description);
    }
    case 'create_option': {
      if (!isBuilder) throw forbidden();
      const id = newId('item');
      run(c.db, 'INSERT INTO library_items (id, tenant_id, category, json) VALUES (?,?,?,?)', id, c.auth.tenantId, input.category,
        JSON.stringify({ section: input.section ?? '', name: input.name, level: input.level, isDefault: false }));
      return { itemId: id, price: 'unset — the builder sets it from their spec sheet' };
    }
    case 'set_finish_detail': {
      if (!isBuilder) throw forbidden();
      const p = loadProject(c.db, c.auth, input.projectId);
      const cat = String(input.category).slice(0, 40), note = String(input.note).slice(0, 1000);
      if (/\$\s?\d|\d+\s?(dollars|usd)/i.test(note)) return { error: 'Design notes never carry prices — the builder prices any change' };
      run(c.db, 'INSERT INTO design_notes (tenant_id, project_id, category, note, account_id, created_at) VALUES (?,?,?,?,?,?)', c.auth.tenantId, p.id, cat, note, c.auth.accountId, now());
      return { saved: true, category: cat, note, price: 'unchanged — if this note changes cost, the builder prices it' };
    }
    case 'request_render': {
      if (!isBuilder) throw forbidden();
      const p = loadProject(c.db, c.auth, input.projectId);
      ensureModel(c.db, c.auth, p.id); // a render is always of a model version
      const job = submitRender(c.db, c.auth.tenantId, p.id, 'PRODUCTION', `${String(input.view).slice(0, 60)}${input.note ? ': ' + String(input.note).slice(0, 200) : ''}`);
      return { renderJobId: job.id, status: job.status, modelVersion: job.modelVersion };
    }
    case 'run_permit_lien_watch': {
      if (!isBuilder) throw forbidden();
      const p = loadProject(c.db, c.auth, input.projectId);
      return watch(c.db, p.id, c.auth.tenantId);
    }
    case 'run_warranty_handover': {
      if (!isBuilder) throw forbidden();
      const r = runWarrantyHandover(c, input.homeId);
      return { generated: r.generated.length, items: r.items };
    }
  }
}

// ---------- Built-in command parser (no model needed) ----------
const NUM: Record<string, number> = { a: 1, an: 1, one: 1, una: 1, un: 1, two: 2, dos: 2, three: 3, tres: 3, four: 4, cuatro: 4 };
const LEVEL_WORDS: Array<[RegExp, Level]> = [[/\b(entry|basic|base|standard|b[aá]sic[oa])\b/, 'entry'], [/\b(mid|middle|medio|media)\b/, 'mid'], [/\b(high|top|premium|luxury|high-end|alto|alta|lujo)\b/, 'high']];
const WARRANTY_CATS: Array<[RegExp, string]> = [[/leak|plumb|pipe|toilet|faucet|fuga|agua/, 'plumbing'], [/electric|outlet|breaker|light|luz/, 'electrical'], [/\bac\b|a\/c|hvac|air|aire/, 'hvac'], [/roof|techo/, 'roof'], [/appliance|fridge|oven|dishwasher|washer|dryer/, 'appliance']];

export function parseCommand(text: string, ctx: { projectId?: string; homeId?: string; categories: string[] }): Array<{ name: ToolName; input: any }> {
  const t = text.toLowerCase();
  const calls: Array<{ name: ToolName; input: any }> = [];
  const sched = t.match(/\b(behind|ahead|atrasad[oa]s?|adelantad[oa]s?)\b[^.]*?\b(\d+|a|an|one|two|three|four|una|un|dos|tres|cuatro)\s+(week|weeks|day|days|semana|semanas|d[ií]a|d[ií]as)\b/);
  if (sched && ctx.projectId) {
    const n = Number(sched[2]) || NUM[sched[2]] || 1;
    const perWeek = /week|semana/.test(sched[3]) ? 5 : 1;
    const sign = /ahead|adelantad/.test(sched[1]) ? -1 : 1;
    calls.push({ name: 'shift_schedule', input: { projectId: ctx.projectId, workdays: sign * n * perWeek, reason: text.slice(0, 200) } });
  }
  if (ctx.projectId && /\b(floating|regular)\s+stairs?\b|escaleras?\s+(flotantes?|normal(es)?|regular(es)?)/.test(t)) {
    calls.push({ name: 'propose_option', input: { projectId: ctx.projectId, category: 'stairs', itemId: /floating|flotante/.test(t) ? 'stairs-floating' : 'stairs-regular' } });
  } else if (ctx.projectId) {
    const level = LEVEL_WORDS.find(([re]) => re.test(t))?.[1];
    const words = t.replace(/[^a-z_ ]/g, ' ');
    const category = ctx.categories.find((cat) => cat.split('_').every((w) => words.includes(w.replace(/s$/, ''))));
    if (level && category) calls.push({ name: 'propose_option', input: { projectId: ctx.projectId, category, level } });
  }
  if (ctx.homeId && /warranty|garant[ií]a|leak|broken|not working|fuga|roto|no funciona|ticket/.test(t)) {
    const category = WARRANTY_CATS.find(([re]) => re.test(t))?.[1] ?? 'general';
    calls.push({ name: 'open_warranty_ticket', input: { homeId: ctx.homeId, category, description: text.slice(0, 4000) } });
  }
  if (ctx.projectId && /\b(render|rendering|renderizado)\b/.test(t)) {
    const view = /kitchen|cocina/.test(t) ? 'kitchen' : /bath|baño/.test(t) ? 'bathroom' : /living|sala/.test(t) ? 'living room' : 'exterior';
    calls.push({ name: 'request_render', input: { projectId: ctx.projectId, view, note: text.slice(0, 200) } });
  }
  if (ctx.projectId && /\b(permit|lien|inspection|draw|permiso|grav[aá]men|inspecci[oó]n|desembolso)\b/.test(t) && /\b(check|watch|status|problem|revisa|estado|problema)/.test(t)) {
    calls.push({ name: 'run_permit_lien_watch', input: { projectId: ctx.projectId } });
  }
  const fin = t.match(/\b(?:make|paint|set|pon|pinta|haz)\s+(?:the\s+|el\s+|la\s+|los\s+|las\s+)?([a-zñ]+)\s+(?:in\s+|en\s+|to\s+)?(.{3,80})$/);
  if (ctx.projectId && fin && !calls.length) {
    const cat = ctx.categories.find((k) => k.startsWith(fin[1].replace(/s$/, ''))) ?? fin[1];
    calls.push({ name: 'set_finish_detail', input: { projectId: ctx.projectId, category: cat, note: fin[2].trim() } });
  }
  if (ctx.homeId && /handover|registration|registro/.test(t) && !calls.length) calls.push({ name: 'run_warranty_handover', input: { homeId: ctx.homeId } });
  if (ctx.projectId && !calls.length && /\b(price|total|register|cost|precio|cu[aá]nto)\b/.test(t)) calls.push({ name: 'show_register', input: { projectId: ctx.projectId } });
  return calls;
}

// ---------- Model transport (rented intelligence) ----------
export type Transport = (body: any) => Promise<any>;
let transport: Transport | null = null;
export const setAgentTransport = (t: Transport | null) => { transport = t; };

function defaultTransport(): Transport | null {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return null;
  return async (body) => {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' }, body: JSON.stringify(body),
    });
    if (!res.ok) throw new HttpError(502, `Model API error ${res.status}`);
    return res.json();
  };
}

const SYSTEM = `You are the agent inside a homebuilding platform. Use the tools to act. Rules you must follow:
- Never state a price that a tool did not return. Never invent prices, durations or codes.
- Design changes are only PROPOSED; tell the user the price change and that they must confirm it.
- A week behind = 5 workdays. Keep replies short and plain. Reply in the user's language.`;

async function runModel(c: any, t: Transport, text: string, ctx: any) {
  const history = all(c.db, 'SELECT role, content FROM agent_messages WHERE account_id = ? AND COALESCE(project_id, \'\') = ? ORDER BY id DESC LIMIT 10', c.auth.accountId, ctx.projectId ?? '').reverse();
  const messages: any[] = [...history.map((h) => ({ role: h.role, content: h.content })), { role: 'user', content: `${text}\n\n[context: projectId=${ctx.projectId ?? 'none'} homeId=${ctx.homeId ?? 'none'}]` }];
  const actions: any[] = [];
  for (let turn = 0; turn < 6; turn++) {
    const resp = await t({ model: process.env.CP_AGENT_MODEL ?? 'claude-sonnet-5-5', max_tokens: 1024, system: SYSTEM, tools: TOOLS, messages });
    messages.push({ role: 'assistant', content: resp.content });
    const uses = (resp.content ?? []).filter((b: any) => b.type === 'tool_use');
    if (!uses.length) return { reply: (resp.content ?? []).filter((b: any) => b.type === 'text').map((b: any) => b.text).join('\n').trim(), actions };
    const results = uses.map((u: any) => {
      let out: any;
      try { out = TOOLS.some((x) => x.name === u.name) ? execTool(c, u.name, u.input) : { error: 'unknown tool' }; }
      catch (e: any) { out = { error: e.message }; }
      actions.push({ tool: u.name, input: u.input, result: out });
      return { type: 'tool_result', tool_use_id: u.id, content: JSON.stringify(out) };
    });
    messages.push({ role: 'user', content: results });
  }
  return { reply: 'Stopped after too many steps.', actions };
}

function describe(a: { tool: string; result: any }): string {
  const r = a.result;
  if (r?.error) return `Couldn't do that: ${r.error}.`;
  switch (a.tool) {
    case 'propose_option': return r.info ?? `${r.change}: ${r.delta}. Confirm to apply it.`;
    case 'shift_schedule': return `Moved "${r.task}" by ${r.shiftedWorkdays} workdays. Finish: ${r.finishBefore} → ${r.finishAfter}.`;
    case 'open_warranty_ticket': return `Warranty ticket opened and sent to the builder.`;
    case 'show_register': return `Total ${money(r.totalCents)} of ${money(r.budgetCents)} budget${r.pending.length ? `; ${r.pending.length} price(s) pending` : ''}.`;
    case 'create_option': return `Option created. Price is unset until you enter it from your spec sheet.`;
    case 'run_warranty_handover': return `${r.generated} registration sheet(s) generated and waiting for signature.`;
    case 'set_finish_detail': return `Noted on ${r.category}: "${r.note}". Price unchanged — the builder prices any change.`;
    case 'request_render': return `Rendering queued (${r.renderJobId}).`;
    case 'run_permit_lien_watch': { const bl = r.filter((f: any) => f.severity === 'block'); return bl.length ? `${bl.length} thing(s) block a draw: ${bl.map((f: any) => f.message).join('; ')}.` : 'Nothing blocks a draw right now.'; }
    default: return 'Done.';
  }
}
const money = (c: number) => '$' + Math.round(c / 100).toLocaleString('en-US');

export function mount(app: App) {
  app.post('/agent/command', 'any', async (c) => {
    requireFields(c.body, ['text']);
    const text = String(c.body.text).slice(0, 4000);
    const ctx = { projectId: c.body.projectId, homeId: c.body.homeId, categories: [] as string[] };
    if (ctx.projectId) {
      const p = loadProject(c.db, c.auth, ctx.projectId);
      ctx.categories = [...new Set([...catalogFor(c.db, p).library.values()].map((i) => i.category))];
    }
    if (ctx.homeId) homeAccess(c.db, c.auth, ctx.homeId);
    const t = transport ?? defaultTransport();
    let out: { reply: string; actions: any[] };
    if (t) out = await runModel(c, t, text, ctx);
    else {
      const actions = parseCommand(text, ctx).map((call) => {
        let result: any;
        try { result = execTool(c, call.name, call.input); } catch (e: any) { result = { error: e.message }; }
        return { tool: call.name, input: call.input, result };
      });
      out = { reply: actions.length ? actions.map(describe).join(' ') : 'I can change a design level, move the schedule ("behind a week"), show the price sheet, or open a warranty ticket.', actions };
    }
    for (const [role, content] of [['user', text], ['assistant', out.reply]]) {
      run(c.db, 'INSERT INTO agent_messages (tenant_id, account_id, project_id, role, content, at) VALUES (?,?,?,?,?,?)', c.auth.tenantId, c.auth.accountId, ctx.projectId ?? null, role, content, now());
    }
    return { ...out, engine: t ? 'model' : 'built-in' };
  });

  // Only the user turns a proposal into a change (R3).
  app.post('/agent/proposals/:id/confirm', BUILDER_ROLES, (c) => {
    const pr = need(one(c.db, 'SELECT id, project_id, json, status, tenant_id FROM agent_proposals WHERE id = ?', c.params[0]), 'Proposal');
    if (pr.tenant_id !== c.auth.tenantId) throw forbidden();
    if (pr.status !== 'pending') throw new HttpError(409, `Proposal is ${pr.status}`);
    const d = JSON.parse(pr.json);
    let p: import("../core/types.ts").Project = loadProject(c.db, c.auth, pr.project_id);
    if (p.status !== 'draft') throw new HttpError(409, 'R7: approved project is frozen — open a change order');
    const cat = catalogFor(c.db, p);
    const fresh = previewChange(p, cat, d.category, d.itemId);
    if (fresh.deltaCents !== d.preview.deltaCents) throw new HttpError(409, `The price changed since the proposal (now ${fresh.deltaLabel}) — ask again`);
    p = configure(p, cat, d.category, d.itemId);
    saveProject(c.db, p);
    run(c.db, "UPDATE agent_proposals SET status = 'confirmed' WHERE id = ?", pr.id);
    return { confirmed: true, register: registerFor(p, cat) };
  });

  // Home Record agent command (Dec 3, 2026): the /home-record panel's
  // "describe the problem" entry. Propose -> confirm only: this route
  // stores a PENDING proposal and opens NO ticket; only the confirm
  // route below creates it, through createWarrantyTicket (module 21's
  // warranty tool + module 19's homeAccess).
  app.post('/home-record/agent/command', 'any', (c) => {
    requireFields(c.body, ['text']);
    const text = String(c.body.text).slice(0, 4000);
    let homeId = c.body.homeId ? String(c.body.homeId) : '';
    if (!homeId) {
      const rows = all(c.db, "SELECT id FROM home_records WHERE owner_account_id = ? OR (tenant_id = ? AND ? IN ('builder_owner','builder_staff')) ORDER BY created_at DESC LIMIT 2", c.auth.accountId, c.auth.tenantId, c.auth.role);
      if (rows.length === 1) homeId = rows[0].id;
      else if (!rows.length) return { reply: 'I’m the Home Record agent. There is no home on your record yet, so there is nowhere for a warranty ticket to land — once your home’s record is on BuildToKey and assigned to you, describe the problem here and I’ll propose the ticket on it. Nothing was opened, and I won’t invent a home or a ticket.', sent: false, noHome: true };
      else return { reply: 'I’m the Home Record agent. You have more than one home on this record — open the right home’s record and describe the problem there, so the ticket lands on the right house. Nothing was opened.', sent: false, needsHome: true };
    }
    const { home } = homeAccess(c.db, c.auth, homeId);
    if (!isHomeProblem(text)) {
      const open = all(c.db, "SELECT id, json, status FROM warranty_tickets WHERE home_id = ? AND status NOT IN ('closed','resolved') ORDER BY updated_at DESC", home.id)
        .map((r) => { const d = JSON.parse(r.json); return `${r.id} (${d.category ?? 'general'}: ${String(d.description ?? '').slice(0, 80)})`; });
      return { reply: `I’m the Home Record agent, working on home ${home.id}’s own record. ${open.length ? `Open warranty tickets on this record: ${open.join('; ')}.` : 'There are no open warranty tickets on this record right now.'} Describe a problem with the home and I’ll propose a warranty ticket — nothing opens until you confirm it.`, sent: false, homeId: home.id, openTickets: open.length };
    }
    const category = warrantyCategoryFor(text);
    const id = newId('prop');
    run(c.db, 'INSERT INTO agent_proposals (id, tenant_id, account_id, project_id, json, status, created_at) VALUES (?,?,?,?,?,?,?)',
      id, c.auth.tenantId, c.auth.accountId, '', JSON.stringify({ kind: 'home_record_warranty_ticket', homeId: home.id, category, description: text }), 'pending', now());
    return { reply: `I can open a ${category} warranty ticket on home ${home.id}’s record for: “${text.slice(0, 200)}”. Review, then confirm: no ticket exists yet — only your confirm opens it, and then it shows on the home’s record and the Warranty desk.`, proposalId: id, needsConfirmation: true, sent: false, homeId: home.id, category };
  });

  app.post('/home-record/agent/proposals/:id/confirm', 'any', (c) => {
    const pr = need(one(c.db, 'SELECT * FROM agent_proposals WHERE id = ?', c.params[0]), 'Proposal');
    if (pr.tenant_id !== c.auth.tenantId || pr.account_id !== c.auth.accountId) throw forbidden();
    if (pr.status !== 'pending') throw new HttpError(409, `Proposal is ${pr.status}`);
    const d = JSON.parse(pr.json);
    if (d.kind !== 'home_record_warranty_ticket') throw bad('That proposal is not a Home Record warranty ticket');
    const r = createWarrantyTicket(c, d.homeId, d.category, d.description);
    run(c.db, "UPDATE agent_proposals SET status = 'confirmed' WHERE id = ?", pr.id);
    return { confirmed: true, sent: true, ticketId: r.ticketId, homeId: d.homeId, next: `Warranty ticket ${r.ticketId} is open on the home’s record — the Warranty desk and the home’s record both show it.` };
  });

  app.get('/agent/history', 'any', (c) =>
    all(c.db, 'SELECT role, content, at FROM agent_messages WHERE account_id = ? AND COALESCE(project_id, \'\') = ? ORDER BY id', c.auth.accountId, c.url.searchParams.get('projectId') ?? ''));
}


