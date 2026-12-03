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
  lender: (t) => starts(['loan.', 'lot.', 'budget.', 'permit.', 'photo.', 'inspection.', 'draw.', 'co.', 'walk.', 'element.', 'punch.', 'stall.', 'work.verified', 'schedule.moved', 'billing.', 'build.dailylog_submitted'])(t),
  homeowner: (t) => starts(['land.determined', 'design.', 'budget.frozen', 'permit.', 'inspection.passed', 'work.verified', 'draw.funded', 'co.', 'warranty.', 'walk.captured', 'member.joined', 'build.dailylog_submitted', 'build.drawing_issued'])(t),
  sub: (t, p, me) => (t.startsWith('workorder.') && p?.subAccountId === me) || ['permit.issued', 'inspection.passed', 'build.drawing_issued'].includes(t)
    || ((t.startsWith('build.bid_') || t.startsWith('build.rfi_') || t.startsWith('build.submittal_')) && (p?.subAccountId === me || (Array.isArray(p?.parties) && p.parties.includes(me)))),
  viewer: (t) => starts(['design.', 'permit.issued', 'co.'])(t),
};

// Who gets a notice in their inbox, per event type.
const NOTIFY: Record<string, { roles: ProjectRole[]; title: string; toSub?: boolean; toParties?: boolean }> = {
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
  'warranty.visit_rebooked': { roles: ['homeowner'], title: 'Your warranty visit was moved to a new time' },
  'warranty.on_my_way': { roles: ['homeowner'], title: 'The technician is on the way' },
  'warranty.visit_awaiting_verification': { roles: ['homeowner'], title: 'Warranty work finished — please verify it or say it is not fixed' },
  'warranty.visit_cancelled': { roles: ['homeowner', 'builder'], title: 'A warranty visit was cancelled' },
  'warranty.coverage_ending': { roles: ['homeowner', 'builder'], title: 'Warranty coverage on your home ends soon' },
  'warranty.visit_disputed': { roles: ['builder'], title: 'Homeowner says the warranty repair is not fixed' },
  'build.bid_invited': { roles: [], title: 'You are invited to bid', toSub: true },
  'build.bid_submitted': { roles: ['builder'], title: 'A bid came in' },
  'build.bid_awarded': { roles: [], title: 'Your bid was awarded', toSub: true },
  'build.bid_not_awarded': { roles: [], title: 'A bid package was awarded to another company', toSub: true },
  'build.rfi_opened': { roles: ['builder'], title: 'New RFI', toParties: true },
  'build.rfi_answered': { roles: ['builder'], title: 'RFI answered', toParties: true },
  'build.submittal_submitted': { roles: ['builder'], title: 'Submittal waiting for review' },
  'build.submittal_reviewed': { roles: [], title: 'Your submittal was reviewed', toParties: true },
  'build.drawing_issued': { roles: ['builder', 'sub'], title: 'New drawing revision issued' },
  'build.dailylog_submitted': { roles: ['homeowner'], title: 'Today’s job log is in' },
  'build.delivery_confirmed': { roles: ['builder'], title: 'Supplier confirmed a delivery date' },
  'build.delivery_late': { roles: ['builder'], title: 'A delivery is promised after the date it is needed' },
  'build.delivery_made': { roles: ['builder'], title: 'Supplier marked a delivery made' },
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
    if (n.toParties && Array.isArray(payload.parties)) for (const a of payload.parties) if (a && a !== payload.by) to.add(a);
    for (const a of to) run(db, 'INSERT INTO inbox (account_id, project_id, event_id, title, body, created_at) VALUES (?,?,?,?,?,?)', a, e.project_id, e.id, n.title, '', ts());
  }
  run(db, "INSERT INTO event_cursor (name, last_id) VALUES ('inbox', ?) ON CONFLICT(name) DO UPDATE SET last_id = excluded.last_id", evs.at(-1).id);
  return evs.length;
}
