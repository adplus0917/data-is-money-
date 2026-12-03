// 50 — Intake + the Welcome Hub.
// (Kit module 47, renumbered in the v8 merge.)
// Whatever a visitor types on any public page (an address on Smart Land, a scenario on Lending,
// a role on the Welcome Hub) lands on ONE intake record. When they sign up or sign in, they claim
// it with the token the page kept, and the Welcome Hub opens on their next step — never a blank
// dashboard. Signed in, the full home intake (live module 40) carries on from there. Each page works alone; the intake record is how they connect.

import { all, one, run } from '../core/db.ts';
import { emit } from '../core/events.ts';
import { App, HttpError, bad, forbidden, need, newId, now, requireFields, sha256 } from '../core/http.ts';
import { projectsFor, type ProjectRole } from '../core/members.ts';
import { journey } from './47-portals.ts';
import { capCents, evaluateMatch, intakeStatus, preApprovalTotalCents, proofCoverage, type HomeIntake } from './40-home-intake.ts';
import { randomBytes } from 'node:crypto';

const KINDS = ['land', 'lending', 'design', 'role', 'warranty', 'contact'];

// The next step per role, from where the project is on the journey. Keys are the platform's REAL
// stop names — the same STOPS list 47-portals reads the journey from (the kit's blueprint names
// 'Design', 'Schedule', 'Smart Camera', 'CFO', 'Warranty' matched nothing; fixed in the v8 merge).
const NEXT: Record<string, Partial<Record<ProjectRole, string>>> = {
  'Welcome Hub': { builder: 'Add the lot: run Smart Land on the address', homeowner: 'Your builder is setting up the lot' },
  'Smart Land': { builder: 'Design on the lot and get the buyer to approve it', homeowner: 'Make your design choices' },
  'Studio Design': { builder: 'Send the construction loan application', homeowner: 'Your builder is arranging the loan', lender: 'Review the application' },
  Lending: { builder: 'Submit the permit', homeowner: 'The budget is set — the permit comes next', lender: 'Budget frozen; watch for the permit' },
  'Smart Path': { builder: 'Run the Job Walk and request the draw for the passed work', homeowner: 'Inspections are passing', lender: 'Review the draw evidence', sub: 'Upload photos for your completed work' },
  Build: { builder: 'Book the first inspection', homeowner: 'Construction has started', lender: 'Day 0 — first draw follows the first passed inspection', sub: 'Check your work orders' },
  'Your Personal CFO': { builder: 'Keep building; next draw after the next inspection', homeowner: 'A draw was funded', lender: 'Watch the holdback' },
  Rentals: { builder: 'Open the Rentals desk — leases, rent and requests run on this record', homeowner: 'Your home’s rentals desk — your lease, rent and requests' },
  'Warranty & Service': { builder: 'Hand over the Home Record', homeowner: 'You have the keys — report anything through Warranty', lender: 'Final 5% can release with the CO' },
  'Home Record': { builder: 'Home Record handed over; warranty runs from here', homeowner: 'Your Home Record is live — the final walk comes at about 11.5 months' },
};

// ---------- The Welcome agent's conversational intake start (Dec 3, 2026) ----------
// ONE creation path: the public POST /intake route, the door-entry form on
// /welcome, the public brain-chat and the signed-in agent command all write
// intake_records through createIntakeRecord — the same records the desk
// queue (GET /admin/welcome/queue, below) reads as door entries. Nothing
// anywhere else inserts into intake_records.
export function createIntakeRecord(db: any, input: { kind: string; data: Record<string, unknown>; email?: string | null; claimedBy?: string | null }) {
  if (!KINDS.includes(input.kind)) throw bad(`kind must be one of ${KINDS.join(', ')}`);
  if (typeof input.data !== 'object' || Array.isArray(input.data)) throw bad('data must be an object');
  const json = JSON.stringify(input.data);
  if (json.length > 8000) throw bad('data is too large (8 KB max)');
  const email = typeof input.email === 'string' && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(input.email) ? input.email.toLowerCase() : null;
  const id = newId('intake'); const claimToken = 'clm_' + randomBytes(16).toString('hex');
  const at = now();
  run(db, 'INSERT INTO intake_records (id, claim_hash, kind, data_json, email, claimed_by, claimed_at, created_at) VALUES (?,?,?,?,?,?,?,?)',
    id, sha256(claimToken), input.kind, json, email, input.claimedBy ?? null, input.claimedBy ? at : null, at);
  return { intakeId: id, claimToken };
}

export const WELCOME_DOORS = ['homeowner', 'builder', 'lender'] as const;
export type WelcomeDoor = (typeof WELCOME_DOORS)[number];

// What a conversational start carries: does the person actually want to
// start, and which of the intake fields did THEY supply? Fields are never
// invented — whatever is missing is named in `missing` and asked for.
export function extractIntakeStart(raw: unknown): { wantsStart: boolean; door: WelcomeDoor | null; email: string | null; name: string | null; missing: string[] } {
  const text = String(raw ?? '').slice(0, 2000);
  const wantsStart = /\b(start|begin|open|create)\b[^.?!]{0,60}\b(intake|entry|record|project)\b/i.test(text)
    || /\bget started\b/i.test(text) || /\bsign me up\b/i.test(text)
    || /\bi (?:want|would like|'d like|need) to (?:start|begin)\b/i.test(text)
    || /\bstart (?:my|a|the) (?:intake|entry|project)\b/i.test(text);
  const doorRaw = text.match(/\b(home\s?owner|builder|lender)\b/i)?.[1]?.toLowerCase().replace(/\s/g, '') ?? null;
  const door = (doorRaw === 'homeowner' || doorRaw === 'builder' || doorRaw === 'lender' ? doorRaw : null) as WelcomeDoor | null;
  const email = text.match(/[^\s@]+@[^\s@]+\.[^\s@]+/)?.[0]?.toLowerCase().replace(/[,.;:!?]+$/, '') ?? null;
  const named = text.match(/\bmy name is\s+([A-Za-z][A-Za-z'’-]+(?:\s+[A-Za-z][A-Za-z'’-]+){0,2})/i)?.[1]
    ?? text.match(/\bI(?:'m| am)\s+([A-Z][a-z'’-]+(?:\s+[A-Z][a-z'’-]+){0,2})(?=[\s,.—-]|$)/)?.[1] ?? null;
  const name = named ? named.replace(/\s+(and|a|the)$/i, '').trim() : null;
  const missing: string[] = [];
  if (!door) missing.push('which door is yours — homeowner, builder, or lender');
  if (!name) missing.push('your name');
  if (!email) missing.push('your email, so the team can reach you and you can claim this entry when you create your account');
  return { wantsStart, door, email, name, missing };
}

// The conversational ask when a start is missing fields: name exactly what
// is still needed. No record has been created at this point — saying so is
// part of the answer.
export function welcomeIntakeAsk(missing: string[]): string {
  return `Yes — let's start your intake record right here. I still need ${missing.join('; ')}. Tell me those and I will create the record on the spot — nothing has been created yet, and I never fill in details you did not give me. If you would rather, the front desk on this page takes the same door entry, and signed in I can start it from your account instead.`;
}

// The answer once a record really exists: its id, its door, and the next
// step from the hub's own NEXT map (the journey in module 47).
export function welcomeIntakeStartedAnswer(rec: { intakeId: string; claimToken?: string }, door: WelcomeDoor): string {
  const claim = rec.claimToken ? ` Your claim code is ${rec.claimToken} — keep it; creating your account with it claims this entry, so nothing is typed twice.` : '';
  const next = door === 'lender' ? 'Head to the Lending Hub — one first question routes your file' : NEXT['Welcome Hub']?.[door === 'builder' ? 'builder' : 'homeowner'];
  return `Your intake record is started — record ${rec.intakeId}, ${door} door. It is on the Welcome Hub desk queue now, where the team works every entry.${claim} Next step: ${next}.`;
}

export function mount(app: App) {
  app.post('/intake', 'public', (c) => {
    requireFields(c.body, ['kind', 'data']);
    const r = createIntakeRecord(c.db, { kind: String(c.body.kind), data: c.body.data, email: c.body.email });
    return { ...r, next: 'Keep this token in the page; send it when the visitor signs up or signs in.' };
  });
  app.post('/intake/:id/claim', 'any', (c) => {
    if (c.auth.isAdmin) throw bad('Intake belongs to a person');
    requireFields(c.body, ['claimToken']);
    const r = need(one(c.db, 'SELECT * FROM intake_records WHERE id = ?', c.params[0]), 'Intake');
    if (r.claim_hash !== sha256(String(c.body.claimToken))) throw new HttpError(404, 'Intake not found');
    if (r.claimed_by && r.claimed_by !== c.auth.accountId) throw new HttpError(409, 'Already claimed');
    run(c.db, 'UPDATE intake_records SET claimed_by = ?, claimed_at = ? WHERE id = ?', c.auth.accountId, now(), r.id);
    return { intakeId: r.id, kind: r.kind, data: JSON.parse(r.data_json) };
  });

  // The Welcome Hub after sign-in: my projects with my role and next step, what I typed before, my inbox count.
  app.get('/welcome', 'any', (c) => {
    const projects = projectsFor(c.db, c.auth).map(({ projectId, role }) => {
      const j = journey(c.db, projectId);
      return { projectId, role, stage: j.current, nextStep: NEXT[j.current]?.[role] ?? 'Open the project', journey: j.stops };
    });
    const intake = c.auth.isAdmin ? [] : all(c.db, 'SELECT id, kind, data_json, created_at FROM intake_records WHERE claimed_by = ? ORDER BY created_at DESC LIMIT 20', c.auth.accountId)
      .map((r) => ({ intakeId: r.id, kind: r.kind, data: JSON.parse(r.data_json), at: r.created_at }));
    const unread = c.auth.isAdmin ? 0 : one(c.db, 'SELECT COUNT(*) AS n FROM inbox WHERE account_id = ? AND read_at IS NULL', c.auth.accountId).n;
    // Live module 40's signed-in home intake (budget, funding, proof) — the Welcome Hub picks it up.
    const hi = c.auth.isAdmin ? null : one(c.db, 'SELECT updated_at FROM home_intakes WHERE account_id = ?', c.auth.accountId);
    const start = !projects.length ? (intake[0] ? `Pick up where you left off: your ${intake[0].kind} from the public page` : 'Start with Smart Land: check your lot') : null;
    return { projects, intake, homeIntake: hi ? { started: true, updatedAt: hi.updated_at, open: 'GET /home-intake' } : { started: false }, unread, start };
  });

  mountWelcomeDesk(app);
  mountWelcomeAgent(app);
}

// ---------- 3. The signed-in Welcome chat command ----------
// The shell's signed-in Welcome talk runs on the SAME intake the desk
// queue reads. Starting a record is a write, so it is propose -> confirm
// (the Lending/Rentals pattern): the command stores a PENDING proposal in
// agent_proposals and creates NO intake record; only
// POST /welcome/agent/proposals/:id/confirm creates it — already claimed
// by the signed-in account, so GET /welcome and the desk queue both show
// it. Name and email come from the account itself, never from chat text.
export function mountWelcomeAgent(app: App) {
  app.post('/welcome/agent/command', 'any', (c) => {
    if (c.auth.isAdmin) throw bad('The platform admin works entries from the Welcome back page — the agent start belongs to the entrant');
    requireFields(c.body, ['text']);
    const text = String(c.body.text).slice(0, 4000);
    const acct = need(one(c.db, 'SELECT name, email, role FROM accounts WHERE id = ?', c.auth.accountId), 'Account');
    const existing = one(c.db, 'SELECT id, kind, data_json, created_at FROM intake_records WHERE claimed_by = ? ORDER BY created_at DESC LIMIT 1', c.auth.accountId);
    if (existing) {
      const d = JSON.parse(existing.data_json);
      return { reply: `Your intake record is already started — record ${existing.id} (${existing.kind}${d.door ? `, ${d.door} door` : ''}, started ${existing.created_at}). It is on the Welcome Hub desk queue, and your entry state is at the front desk on this page. I did not start a second record — one entry, one record.`, sent: false, alreadyStarted: true, intakeId: existing.id };
    }
    const ex = extractIntakeStart(text);
    const door: WelcomeDoor | null = ex.door
      ?? (acct.role === 'lender' ? 'lender' : acct.role === 'homeowner' ? 'homeowner' : (acct.role === 'builder_owner' || acct.role === 'builder_staff') ? 'builder' : null);
    if (!door) return { reply: 'I can start your intake record — first, which door is yours: homeowner, builder, or lender? Nothing has been created yet.', sent: false, needsDoor: true };
    const id = newId('prop');
    run(c.db, 'INSERT INTO agent_proposals (id, tenant_id, account_id, project_id, json, status, created_at) VALUES (?,?,?,?,?,?,?)',
      id, c.auth.tenantId, c.auth.accountId, '', JSON.stringify({ kind: 'welcome_intake_start', door, name: acct.name || ex.name || '', email: acct.email }), 'pending', now());
    return { reply: `I can start your intake record — ${door} door, under ${acct.name || acct.email} (${acct.email}). Review, then confirm: nothing is on the record yet.`, proposalId: id, needsConfirmation: true, sent: false };
  });

  app.post('/welcome/agent/proposals/:id/confirm', 'any', (c) => {
    const pr = need(one(c.db, 'SELECT * FROM agent_proposals WHERE id = ?', c.params[0]), 'Proposal');
    if (pr.tenant_id !== c.auth.tenantId || pr.account_id !== c.auth.accountId) throw forbidden();
    if (pr.status !== 'pending') throw new HttpError(409, `Proposal is ${pr.status}`);
    const d = JSON.parse(pr.json);
    if (d.kind !== 'welcome_intake_start') throw bad('That proposal is not a Welcome intake start');
    const rec = createIntakeRecord(c.db, { kind: 'role', email: d.email, claimedBy: c.auth.accountId, data: { door: d.door, name: d.name, source: 'welcome-agent-chat' } });
    run(c.db, "UPDATE agent_proposals SET status = 'confirmed' WHERE id = ?", pr.id);
    return { confirmed: true, sent: true, intakeId: rec.intakeId, next: welcomeIntakeStartedAnswer({ intakeId: rec.intakeId }, d.door as WelcomeDoor) };
  });
}

// ---------- 2. The hub thread + the Welcome Hub's own admin back page ----------
// (Miguel's per-hub admin rule, Dec 2 2026: every hub gets its own admin
// back page — staff do the paperwork there, go through everything, and
// talk to the customer through the hub. Lending's back page lives in
// module 39; Warranty runs its desk in module 44; the Welcome Hub's lives
// here, in the hub's own module.)
//
// The thread is the same mechanism as Lending's hub thread (module 39):
// messages are events on the append-only log, keyed per entrant —
// 'welcome:<accountId>' in the project_id slot, since an entrant may not
// have a project yet. The entrant reads and writes only their own thread
// (the key is derived from their sign-in, never sent by the client); the
// admin back page reads and answers every thread.
//
// The queue is read off the records the front door already writes:
// accounts (sign-ups), intake_records (door entries — what a visitor typed
// on a public page before signing up), and home_intakes (module 40's
// entry: side, stage, carried cap, and the proof / pre-approval letters
// as the document queue). Stages and caps are module 40's own functions —
// the back page never re-derives them.

const WELCOME_THREAD_PREFIX = 'welcome:';
export const welcomeThreadKey = (accountId: string) => WELCOME_THREAD_PREFIX + accountId;

const readWelcomeThread = (db: any, key: string) => all(db, "SELECT id, payload_json, actor, at FROM project_events WHERE project_id = ? AND type = 'welcome.message' ORDER BY id", key)
  .map((e) => { const p = JSON.parse(e.payload_json); return { id: e.id, from: p.from, text: p.text, at: e.at }; });

function postWelcomeMessage(c: any, accountId: string, from: 'entrant' | 'staff') {
  const text = String(c.body?.text ?? '').trim().slice(0, 2000);
  if (!text) throw bad('Write the message first');
  emit(c.db, welcomeThreadKey(accountId), 'welcome.message', { from, text }, from === 'staff' ? 'platform_admin' : accountId, 'welcome');
  return { posted: true, thread: readWelcomeThread(c.db, welcomeThreadKey(accountId)) };
}

const DAY_MS = 864e5;
const ageDays = (iso: string) => Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / DAY_MS));

// One entrant row for the back page: who they are, which side they took,
// where they are in the flow (module 40's own stage), the cap their own
// documents set, and what paperwork is on file.
function entrantRow(db: any, row: any) {
  const i = JSON.parse(row.json) as HomeIntake;
  const acct = one(db, 'SELECT email, role FROM accounts WHERE id = ?', row.account_id);
  const coverage = proofCoverage(i);
  return {
    accountId: row.account_id,
    email: acct?.email ?? null,
    role: acct?.role ?? null,
    side: i.ownsLand === null ? 'not answered' : i.ownsLand ? 'has a lot' : 'looking for a lot',
    timeline: i.timeline,
    payment: i.payment,
    stage: intakeStatus(i),
    capCents: capCents(i),
    match: evaluateMatch(i),
    proof: { count: i.proofs.length, totalCents: coverage.totalCents, covered: coverage.covered, floorCents: coverage.floorCents },
    preApproval: { count: i.preApprovals.length, totalCents: preApprovalTotalCents(i) },
    updatedAt: row.updated_at,
    ageDays: ageDays(row.updated_at),
  };
}

export function mountWelcomeDesk(app: App) {
  // The entrant's own thread with the team, through this hub.
  app.get('/welcome/thread', 'any', (c) => {
    if (c.auth.isAdmin) throw bad('The entrant thread belongs to the entrant — the admin back page reads every thread');
    return { thread: readWelcomeThread(c.db, welcomeThreadKey(c.auth.accountId)) };
  });
  app.post('/welcome/messages', 'any', (c) => {
    if (c.auth.isAdmin) throw bad('The entrant thread belongs to the entrant — answer from the admin back page');
    return postWelcomeMessage(c, c.auth.accountId, 'entrant');
  });

  // The back page itself: counts first, then the queues.
  app.get('/admin/welcome/queue', 'admin', (c) => {
    const entrants = all(c.db, 'SELECT account_id, json, updated_at FROM home_intakes ORDER BY updated_at DESC LIMIT 200').map((r) => entrantRow(c.db, r));
    const documents: any[] = [];
    for (const e of entrants) {
      const row = one(c.db, 'SELECT json FROM home_intakes WHERE account_id = ?', e.accountId);
      const i = JSON.parse(row.json) as HomeIntake;
      for (const p of i.proofs) documents.push({ kind: 'proof_of_funds', accountId: e.accountId, email: e.email, fileName: p.fileName, amountCents: p.amountCents, uploadedAt: p.uploadedAt, covered: e.proof.covered, floorCents: e.proof.floorCents });
      for (const p of i.preApprovals) documents.push({ kind: 'pre_approval_letter', accountId: e.accountId, email: e.email, fileName: p.fileName, amountCents: p.amountCents, uploadedAt: p.uploadedAt, covered: null, floorCents: null });
    }
    documents.sort((a, b) => String(b.uploadedAt).localeCompare(String(a.uploadedAt)));
    const open = entrants.filter((e) => !['ready_for_match', 'lot_picked'].includes(e.stage));
    const stalled = (days: number) => open.filter((e) => e.ageDays >= days).length;
    return {
      counts: {
        signUps: one(c.db, 'SELECT COUNT(*) AS n FROM accounts').n,
        doorEntries: one(c.db, 'SELECT COUNT(*) AS n FROM intake_records').n,
        unclaimedEntries: one(c.db, 'SELECT COUNT(*) AS n FROM intake_records WHERE claimed_by IS NULL').n,
        entrants: entrants.length,
        documents: documents.length,
        waitingPreapproval: entrants.filter((e) => ['waiting_preapproval', 'lender_redirect'].includes(e.stage)).length,
        stoppedShortfall: entrants.filter((e) => e.stage === 'stopped_shortfall').length,
        readyForMatch: entrants.filter((e) => e.stage === 'ready_for_match').length,
        stalled15: stalled(15), stalled30: stalled(30), stalled45: stalled(45),
      },
      signUps: all(c.db, 'SELECT id, email, role, created_at FROM accounts ORDER BY created_at DESC LIMIT 20')
        .map((a) => ({ accountId: a.id, email: a.email, role: a.role, at: a.created_at })),
      doorEntries: all(c.db, 'SELECT id, kind, email, claimed_by, created_at FROM intake_records ORDER BY created_at DESC LIMIT 50')
        .map((r) => ({ intakeId: r.id, kind: r.kind, email: r.email, claimed: !!r.claimed_by, at: r.created_at })),
      entrants,
      documents,
    };
  });

  app.get('/admin/welcome/entrants/:accountId/thread', 'admin', (c) => {
    need(one(c.db, 'SELECT 1 FROM accounts WHERE id = ?', c.params[0]), 'Account');
    return { accountId: c.params[0], messages: readWelcomeThread(c.db, welcomeThreadKey(c.params[0])) };
  });
  app.post('/admin/welcome/entrants/:accountId/messages', 'admin', (c) => {
    need(one(c.db, 'SELECT 1 FROM accounts WHERE id = ?', c.params[0]), 'Account');
    return postWelcomeMessage(c, c.params[0], 'staff');
  });
}
