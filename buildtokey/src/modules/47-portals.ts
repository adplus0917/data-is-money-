// 47 — The back door: one project, a different view per role.
// (Kit module 44, renumbered in the v8 merge: live main already owns 44.)
//
//   homeowner  budget TOTALS only (Miguel, 2026-12-02), progress, inspections, photos count,
//              warranty requests, what's next
//   builder    everything on the job
//   lender     EVERY line item (budget, prepaid, drawn, remaining, verified %, walk %), draws with
//              their conditions and clocks, inspections, CO
//   sub        only their own work orders and the dates that touch them
//   admin      everything (and the admin desk, module 49)
// Every view reads the shared core; nothing here keeps its own copy of the project.

import { all, one } from '../core/db.ts';
import { App, HttpError } from '../core/http.ts';
import { requireRole, type ProjectRole } from '../core/members.ts';
import { eventsFor } from '../core/events.ts';
import { ledgerFor, lotByProject } from '../spine/store.ts';
import { conditionsFor, fundingClock, loanLines } from './48-lender-door.ts';
import { walkProgress } from './52-walk.ts';

// The ten stops of the journey, in the roadmap's fixed order (land and design first, then the
// permit package as its own stage, then the build), read from the event log.
const STOPS: Array<{ stop: string; reachedBy: string[] }> = [
  { stop: 'Welcome Hub', reachedBy: [] },
  { stop: 'Smart Land', reachedBy: ['land.determined'] },
  { stop: 'Lending', reachedBy: ['loan.approved', 'budget.frozen'] },
  { stop: 'Studio Design', reachedBy: ['design.approved', 'design.locked'] },
  { stop: 'Smart Path', reachedBy: ['permit.issued'] },
  { stop: 'Build', reachedBy: ['inspection.passed', 'work.verified', 'walk.captured', 'photo.verified'] },
  { stop: 'Your Personal CFO', reachedBy: ['draw.funded'] },
  // Rentals takes its seat after Smart Path and before Warranty (Miguel, Dec 3 2026).
  // Positional for now: no project event marks a home becoming a rental yet.
  { stop: 'Rentals', reachedBy: [] },
  { stop: 'Warranty & Service', reachedBy: ['co.issued'] },
  { stop: 'Home Record', reachedBy: ['warranty.closed', 'warranty.completed'] },
];

export function journey(db: any, projectId: string) {
  const types = new Set(all(db, 'SELECT DISTINCT type FROM project_events WHERE project_id = ?', projectId).map((r) => r.type));
  const p = one(db, 'SELECT json FROM projects WHERE id = ?', projectId);
  const hasLand = !!(p && JSON.parse(p.json).parcelId);
  const stops = STOPS.map((s, i) => ({ stop: s.stop, reached: i === 0 || (i === 1 && hasLand) || s.reachedBy.some((t) => types.has(t)) }));
  const current = [...stops].reverse().find((s) => s.reached)?.stop ?? 'Welcome Hub';
  return { current, stops };
}

/** What the Brain already knows about the lot — the status strip under every hero. */
function landStrip(db: any, projectId: string) {
  const p = JSON.parse(one(db, 'SELECT json FROM projects WHERE id = ?', projectId).json);
  if (!p.parcelId) return null;
  const parcel = one(db, 'SELECT json, source, verified_at FROM parcels WHERE id = ?', p.parcelId);
  if (!parcel) return { parcelId: p.parcelId };
  const j = JSON.parse(parcel.json);
  return { parcelId: p.parcelId, address: j.address ?? null, zoning: j.zoning ?? null, floodZone: j.floodZone ?? null, source: parcel.source, verified: !!parcel.verified_at };
}

// Money comes from the Spine lot (live's anchor): the Lot Anchor Budget entries in the append-only
// ledger, the freeze stamp, and the approved amount of record — plus what the loans have drawn.
function money(db: any, projectId: string) {
  const lot = lotByProject(db, projectId);
  const anchorLines = lot ? ledgerFor(db, lot.id).filter((e) => e.generation === 'lot_anchor') : [];
  const anchor = lot ? { lotId: lot.id, frozenAt: lot.anchorFrozenAt ?? null, amountOfRecordCents: lot.anchorAmountCents ?? null,
    totalCents: anchorLines.reduce((s, e) => s + e.amountCents, 0), lines: anchorLines.map((e) => ({ costCode: e.costCode, bucket: e.bucket, amountCents: e.amountCents, sourceDocument: e.sourceDocument })) } : null;
  const loans = all(db, 'SELECT id, json FROM lend_loans WHERE project_id = ?', projectId).map((r) => ({ id: r.id, data: JSON.parse(r.json) }));
  const drawn = loans.reduce((s, l) => s + Object.values((l.data.drawnByLine ?? {}) as Record<string, number>).reduce((a, b) => a + b, 0), 0);
  return { anchor, loans, drawn };
}

export function view(db: any, role: ProjectRole, accountId: string, projectId: string) {
  const base = { projectId, myRole: role, journey: journey(db, projectId), lot: landStrip(db, projectId) };
  const inspections = () => all(db, 'SELECT code, status, updated_at FROM project_inspections WHERE project_id = ? ORDER BY updated_at', projectId).map((r) => ({ code: r.code, status: r.status, updatedAt: r.updated_at }));
  const coOnFile = !!one(db, 'SELECT 1 FROM certificates_of_occupancy WHERE project_id = ?', projectId);
  const lockedPhotos = one(db, "SELECT COUNT(*) AS n FROM proofs WHERE project_id = ? AND status = 'locked'", projectId).n;
  const workOrders = (sub?: string) => all(db, `SELECT id, kind, status, sub_account_id, json FROM work_orders WHERE project_id = ? ${sub ? 'AND sub_account_id = ?' : ''} ORDER BY created_at`, ...(sub ? [projectId, sub] : [projectId]))
    .map((w) => { const j = JSON.parse(w.json); return { id: w.id, kind: w.kind, status: w.status, subAccountId: w.sub_account_id, title: j.title, dueDate: j.dueDate, scheduledFor: j.scheduledFor }; });
  const tickets = () => all(db, 'SELECT t.id, t.status, t.json FROM warranty_tickets t JOIN home_records h ON h.id = t.home_id WHERE h.project_id = ? ORDER BY t.updated_at DESC', projectId)
    .map((t) => { const j = JSON.parse(t.json); return { id: t.id, status: t.status, category: j.category, visitOn: j.visitOn ?? null }; });

  if (role === 'sub') return { ...base, lot: base.lot ? { address: base.lot.address } : null, workOrders: workOrders(accountId) };

  const { anchor, loans, drawn } = money(db, projectId);
  if (role === 'homeowner') {
    // Totals only: no line items, no prepaid detail, no lender terms.
    const total = anchor?.amountOfRecordCents ?? anchor?.totalCents ?? null;
    return { ...base, budget: anchor ? { totalCents: total, drawnCents: drawn, remainingCents: total === null ? null : total - drawn, frozenAt: anchor.frozenAt } : null,
      inspections: inspections(), lockedPhotos, coOnFile, warranty: tickets(), walk: { lastWalkAt: walkProgress(db, projectId).lastWalkAt } };
  }
  if (role === 'lender' || role === 'builder' || role === 'admin') {
    const loanViews = loans.map((l) => {
      const r = one(db, 'SELECT lender_tenant_id, project_id FROM lend_loans WHERE id = ?', l.id);
      const k = conditionsFor(db, r.lender_tenant_id);
      const draws = all(db, 'SELECT id, state, json, created_at FROM lend_draws WHERE loan_id = ? ORDER BY created_at', l.id).map((d) => {
        const j = JSON.parse(d.json); return { id: d.id, state: d.state, amountCents: j.amountCents, violations: j.violations, clock: fundingClock(k, j), createdAt: d.created_at };
      });
      return { loanId: l.id, commitmentCents: l.data.commitmentCents, paymentStatus: l.data.paymentStatus ?? null, conditions: k, lines: loanLines(db, { project_id: projectId, data: l.data }), draws };
    });
    const out: any = { ...base, budget: anchor, loans: loanViews, inspections: inspections(), lockedPhotos, coOnFile, walk: walkProgress(db, projectId) };
    if (role !== 'lender') {
      out.workOrders = workOrders();
      out.punch = all(db, 'SELECT status, COUNT(*) AS n FROM punch_items WHERE project_id = ? GROUP BY status', projectId);
      out.warranty = tickets();
      out.members = all(db, 'SELECT m.account_id, m.role, a.name, a.email FROM project_members m JOIN accounts a ON a.id = m.account_id WHERE m.project_id = ? AND m.removed_at IS NULL', projectId)
        .map((m) => ({ accountId: m.account_id, role: m.role, name: m.name, email: m.email }));
    }
    return out;
  }
  return { ...base, coOnFile }; // viewer
}

export function mount(app: App) {
  app.get('/portal/projects/:id', 'any', (c) => {
    const role = requireRole(c.db, c.auth, c.params[0]);
    return view(c.db, role, c.auth.accountId, c.params[0]);
  });
  app.get('/portal/projects/:id/events', 'any', (c) => {
    const role = requireRole(c.db, c.auth, c.params[0]);
    const since = Number(c.url.searchParams.get('since') ?? 0) || 0;
    return eventsFor(c.db, role, c.auth.accountId, c.params[0], since);
  });
  // Budget, by role: homeowner totals; builder/lender/admin every line; subs none.
  app.get('/portal/projects/:id/budget', 'any', (c) => {
    const role = requireRole(c.db, c.auth, c.params[0]);
    if (role === 'sub' || role === 'viewer') throw new HttpError(403, 'The budget is not part of this view');
    const v: any = view(c.db, role, c.auth.accountId, c.params[0]);
    return role === 'homeowner' ? { view: 'totals', ...v.budget } : { view: 'lines', anchor: v.budget, loans: v.loans.map((l: any) => ({ loanId: l.loanId, lines: l.lines })) };
  });
}
