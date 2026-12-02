// The event log: how the hubs talk.
// Existing hubs write events through database taps (schema-v8.ts). New v8 modules call emit().
// Hubs never call each other: they write an event, and whoever cares reads it. That is what lets
// one page be rebuilt or switched off without breaking the rest.
//
// Each role sees only its slice of the log (VISIBLE), and pump() fans events out to the inbox of
// the people who should hear about them (NOTIFY). pump() runs after every request; it is cheap
// (a cursor) and safe to run twice.

import { all, one, run, type DB } from './db.ts';
import { accountsWithRole, type ProjectRole } from './members.ts';

const ts = () => new Date().toISOString();

export function emit(db: DB, projectId: string, type: string, payload: Record<string, unknown> = {}, actor = 'system', source = 'core') {
  run(db, 'INSERT INTO project_events (project_id, type, payload_json, actor, source, at) VALUES (?,?,?,?,?,?)', projectId, type, JSON.stringify(payload), actor, source, ts());
}

const starts = (prefixes: string[]) => (t: string) => prefixes.some((p) => t === p || t.startsWith(p));
export const VISIBLE: Record<ProjectRole, (type: string, payload: any, accountId: string) => boolean> = {
  admin: () => true,
  builder: () => true,
  lender: (t) => starts(['loan.', 'lot.', 'budget.', 'permit.', 'photo.', 'inspection.', 'draw.', 'co.', 'walk.', 'element.', 'punch.', 'stall.', 'work.verified', 'schedule.moved', 'billing.'])(t),
  homeowner: (t) => starts(['land.determined', 'design.', 'budget.frozen', 'permit.', 'inspection.passed', 'work.verified', 'draw.funded', 'co.', 'warranty.', 'walk.captured', 'member.joined'])(t),
  sub: (t, p, me) => (t.startsWith('workorder.') && p?.subAccountId === me) || ['permit.issued', 'inspection.passed'].includes(t),
  viewer: (t) => starts(['design.', 'permit.issued', 'co.'])(t),
};

// Who gets a notice in their inbox, per event type.
const NOTIFY: Record<string, { roles: ProjectRole[]; title: string; toSub?: boolean }> = {
  'loan.approved': { roles: ['builder', 'homeowner'], title: 'Loan approved' },
  'budget.frozen': { roles: ['builder', 'lender', 'homeowner'], title: 'Budget frozen — the anchor is set' },
  'permit.issued': { roles: ['builder', 'homeowner', 'lender', 'sub'], title: 'Permit issued — Day 0' },
  'inspection.passed': { roles: ['builder', 'lender'], title: 'Inspection passed' },
  'draw.requested': { roles: ['lender'], title: 'Draw requested' },
  'draw.approved': { roles: ['builder'], title: 'Draw approved' },
  'draw.funded': { roles: ['builder', 'homeowner'], title: 'Draw funded — wire confirmed' },
  'draw.rejected': { roles: ['builder'], title: 'Draw rejected' },
  'co.issued': { roles: ['builder', 'homeowner', 'lender'], title: 'Certificate of Occupancy issued' },
  'workorder.issued': { roles: [], title: 'New work order', toSub: true },
  'workorder.completed': { roles: ['builder'], title: 'Work order completed' },
  'warranty.claim_filed': { roles: ['builder'], title: 'Warranty request filed' },
  'warranty.approved': { roles: ['homeowner'], title: 'Warranty claim approved' },
  'warranty.denied': { roles: ['homeowner'], title: 'Warranty claim not covered' },
  'warranty.dispatched': { roles: ['homeowner'], title: 'Warranty request sent to a trade' },
  'warranty.visit_scheduled': { roles: ['homeowner'], title: 'Warranty visit scheduled' },
  'warranty.slot_backfilled': { roles: ['homeowner'], title: 'An earlier warranty visit opened up' },
  'warranty.completed': { roles: ['builder'], title: 'Warranty work verified by the homeowner' },
  'punch.opened': { roles: ['builder'], title: 'Punch item opened from the job walk' },
  'stall.flagged': { roles: ['builder', 'lender'], title: 'Job flagged as stalled' },
};

export function eventsFor(db: DB, role: ProjectRole, accountId: string, projectId: string, sinceId = 0, limit = 200) {
  return all(db, 'SELECT id, type, payload_json, actor, source, at FROM project_events WHERE project_id = ? AND id > ? ORDER BY id LIMIT ?', projectId, sinceId, Math.min(limit, 1000))
    .map((e) => ({ id: e.id, type: e.type, payload: JSON.parse(e.payload_json), actor: e.actor, source: e.source, at: e.at }))
    .filter((e) => VISIBLE[role](e.type, e.payload, accountId));
}

export function pump(db: DB): number {
  const cur = one(db, "SELECT last_id FROM event_cursor WHERE name = 'inbox'")?.last_id ?? 0;
  const evs = all(db, 'SELECT id, project_id, type, payload_json FROM project_events WHERE id > ? ORDER BY id LIMIT 500', cur);
  if (!evs.length) return 0;
  for (const e of evs) {
    const n = NOTIFY[e.type];
    if (!n || !one(db, 'SELECT 1 FROM projects WHERE id = ?', e.project_id)) continue;
    const payload = JSON.parse(e.payload_json);
    const to = new Set<string>();
    for (const r of n.roles) for (const a of accountsWithRole(db, e.project_id, r)) to.add(a);
    if (n.toSub && payload.subAccountId) to.add(payload.subAccountId);
    for (const a of to) run(db, 'INSERT INTO inbox (account_id, project_id, event_id, title, body, created_at) VALUES (?,?,?,?,?,?)', a, e.project_id, e.id, n.title, '', ts());
  }
  run(db, "INSERT INTO event_cursor (name, last_id) VALUES ('inbox', ?) ON CONFLICT(name) DO UPDATE SET last_id = excluded.last_id", evs.at(-1).id);
  return evs.length;
}
