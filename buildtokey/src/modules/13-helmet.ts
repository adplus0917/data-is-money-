// 13 — Helmet 360° QC. The checklist is generated from the frozen register and
// the CAD model, so the site is checked against exactly what the buyer approved.
// v1: crew checks items with a photo; a second person approves; proof goes to
// the Home Record. Automatic 360-vs-plan comparison plugs into the Comparator seam.

import { all, one, run } from '../core/db.ts';
import { App, BUILDER_ROLES, HttpError, bad, forbidden, need, newId, now, requireFields } from '../core/http.ts';
import { appendHomeEvent, assertTenantHasBlob, homeForProject, loadProject, observe, putBlob } from '../core/repo.ts';
import { modelForProject } from './04-cad.ts';
import { isLockedProof } from './23-proof.ts';
import { QC_TASK_MAP } from '../core/templates.ts';
import { scheduleOf, shiftSchedule, workdaysBetween } from './11-schedule.ts';

// The closed loop (patent candidate 2 — freedom-to-operate review gated before the deep CV build):
// missing elements in a walk → measured delay per schedule task → schedule re-computed →
// next-day checklist → proof sealed into the Home Record.
export function applyWalkResult(c: any, projectId: string, walkId: string, missing: string[], incorrect: string[], walkDate: string) {
  const all_ = items(c.db, c.auth.tenantId, projectId);
  const byId = new Map(all_.map((i: any) => [i.id, i]));
  for (const id of [...missing, ...incorrect]) if (!byId.has(id)) throw bad(`Unknown checklist item ${id}`);
  for (const id of missing) flag(c, id, 'missing', `walk:${walkId}`);
  for (const id of incorrect) flag(c, id, 'incorrect', `walk:${walkId}`);
  // Measure: a missing element whose task should already be finished proves the task is late.
  const sched = scheduleOf(c, projectId);
  const late: Record<string, number> = {};
  if (sched && !sched.pending.length) {
    for (const id of missing) {
      const task = sched.tasks.find((t) => t.key === byId.get(id).taskKey);
      if (!task || task.actualFinish || !task.finish || task.finish > walkDate) continue;
      late[task.key] = Math.max(late[task.key] ?? 0, workdaysBetween(task.finish, walkDate) + 1);
    }
  }
  const shifts = Object.entries(late).map(([key, days]) => shiftSchedule(c, projectId, days, `Measured by helmet walk ${walkId}: missing elements`, key));
  const home = homeForProject(c.db, projectId);
  if (home) appendHomeEvent(c.db, home, 'qc_walk_verified', { walkId, walkDate, missing: missing.length, incorrect: incorrect.length, measuredDelayWorkdays: late }, c.auth.accountId, true);
  const after = scheduleOf(c, projectId);
  return {
    walkId, measuredDelayWorkdays: late,
    schedule: after ? { finish: after.finish, baselineFinish: after.baselineFinish, varianceWorkdays: after.varianceWorkdays } : null,
    nextDayChecklist: items(c.db, c.auth.tenantId, projectId).filter((i: any) => i.status === 'flagged'),
    shifts: shifts.map((s) => ({ task: s.task, workdays: s.shiftedWorkdays, finishAfter: s.finishAfter })),
  };
}

export interface Comparator {
  /** Compare a capture against the plan; return checklist item ids to flag, with a reason code. */
  compare(walkBlobSha256: string, projectId: string, openItemIds: string[]): Promise<Array<{ itemId: string; reasonCode: string }>>;
}
let comparator: Comparator | null = null;
export const setComparator = (c: Comparator | null) => { comparator = c; };

const items = (db: any, tenantId: string, projectId: string) =>
  all(db, 'SELECT id, status, json FROM qc_items WHERE tenant_id = ? AND project_id = ?', tenantId, projectId).map((r) => ({ id: r.id, status: r.status, ...JSON.parse(r.json) }));

export function mount(app: App) {
  app.post('/projects/:id/qc/checklist', BUILDER_ROLES, (c) => {
    const m = modelForProject(c, c.params[0]);
    if (m.project.status !== 'approved') throw new HttpError(409, 'QC checklist comes from the approved register');
    if (one(c.db, 'SELECT 1 FROM qc_items WHERE project_id = ?', m.project.id)) return items(c.db, c.auth.tenantId, m.project.id);
    const list: Array<{ label: string; source: string; category: string | null }> = [];
    for (const f of m.model.floors) list.push({ label: `Floor ${f.level} framed to plan (${f.grossAreaSqFt} sq ft)`, source: 'cad_model', category: 'structure' });
    for (const w of m.model.walls) list.push({ label: `Wall ${w.id} in place (${w.lengthFt} ft)`, source: 'cad_model', category: 'structure' });
    for (const l of m.project.approvedRegister!.lines) {
      if (l.kind === 'option') list.push({ label: `Installed: ${l.label}`, source: 'register', category: l.category ?? null });
      if (l.kind === 'included') list.push({ label: `Verified: ${l.label}`, source: 'register', category: 'code_required' });
    }
    for (const it of list) run(c.db, 'INSERT INTO qc_items (id, tenant_id, project_id, json, status) VALUES (?,?,?,?,?)', newId('qci'), c.auth.tenantId, m.project.id,
      JSON.stringify({ ...it, taskKey: it.category ? QC_TASK_MAP[it.category] ?? null : null, createdAt: now() }), 'open');
    return items(c.db, c.auth.tenantId, m.project.id);
  });

  // Upload today's walk (raw body). Runs the comparator if one is configured.
  app.post('/projects/:id/qc/walks', BUILDER_ROLES, async (c) => {
    loadProject(c.db, c.auth, c.params[0]);
    if (!c.raw?.length) throw bad('Send the capture as the raw request body');
    const blob = putBlob(c.db, c.blobDir, c.auth.tenantId, c.raw, String(c.headers['content-type'] ?? 'application/octet-stream'), 'qc_walk');
    const open = items(c.db, c.auth.tenantId, c.params[0]).filter((i) => i.status === 'open').map((i) => i.id);
    const flags = comparator ? await comparator.compare(blob.sha256, c.params[0], open) : [];
    const id = newId('walk');
    run(c.db, 'INSERT INTO qc_walks (id, tenant_id, project_id, json, created_at) VALUES (?,?,?,?,?)', id, c.auth.tenantId, c.params[0],
      JSON.stringify({ sha256: blob.sha256, bytes: blob.bytes, capturedAt: String(c.headers['x-captured-at'] ?? now()), comparator: comparator ? 'on' : 'not configured', flags }), now());
    const loop = flags.length ? applyWalkResult(c, c.params[0], id, flags.filter((f) => f.reasonCode === 'missing').map((f) => f.itemId), flags.filter((f) => f.reasonCode !== 'missing').map((f) => f.itemId), now().slice(0, 10)) : null;
    return { id, ...blob, flags, loop, comparator: comparator ? 'on' : 'not configured — record the walk result from the crew' };
  });

  // Walk result (from the comparator, or recorded by the crew/supervisor while the CV build is gated).
  app.post('/projects/:id/qc/walks/:walkId/result', BUILDER_ROLES, (c) => {
    loadProject(c.db, c.auth, c.params[0]);
    need(one(c.db, 'SELECT 1 FROM qc_walks WHERE id = ? AND project_id = ? AND tenant_id = ?', c.params[1], c.params[0], c.auth.tenantId), 'Walk');
    const walkDate = c.body.walkDate ?? now().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(walkDate)) throw bad('walkDate must be YYYY-MM-DD');
    return applyWalkResult(c, c.params[0], c.params[1], c.body.missing ?? [], c.body.incorrect ?? [], walkDate);
  });

  app.get('/projects/:id/qc/next-day', BUILDER_ROLES, (c) => {
    loadProject(c.db, c.auth, c.params[0]);
    const all_ = items(c.db, c.auth.tenantId, c.params[0]);
    return { flagged: all_.filter((i) => i.status === 'flagged'), open: all_.filter((i) => i.status === 'open'), awaitingApproval: all_.filter((i) => i.status === 'checked'), done: all_.filter((i) => i.status === 'approved').length, total: all_.length };
  });

  app.post('/qc/items/:id/check', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['photoSha256']);
    const it = getItem(c);
    if (!['open', 'flagged'].includes(it.status)) throw new HttpError(409, `Item is ${it.status}`);
    assertTenantHasBlob(c.db, c.auth.tenantId, c.body.photoSha256);
    const locked = isLockedProof(c.db, it.projectId, c.body.photoSha256);
    update(c, it, 'checked', { photoSha256: c.body.photoSha256, proofLocked: locked, note: c.body.note ?? '', checkedBy: c.auth.accountId, checkedAt: now() });
    return { id: it.id, status: 'checked', proofLocked: locked, note: locked ? 'Photo is locked to this lot and permit' : 'Photo is not locked proof — it will not count toward a lender draw' };
  });

  app.post('/qc/items/:id/approve', BUILDER_ROLES, (c) => {
    const it = getItem(c);
    if (it.status !== 'checked') throw new HttpError(409, 'Check the item with a photo first');
    if (it.checkedBy === c.auth.accountId) throw forbidden(); // a second person signs off
    update(c, it, 'approved', { approvedBy: c.auth.accountId, approvedAt: now() });
    const home = homeForProject(c.db, it.projectId);
    if (home) appendHomeEvent(c.db, home, 'qc_verified', { item: it.label, photoSha256: it.photoSha256 }, c.auth.accountId, true);
    return { id: it.id, status: 'approved' };
  });

  app.post('/qc/items/:id/flag', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['reasonCode']);
    flag(c, c.params[0], String(c.body.reasonCode), c.auth.accountId);
    return { id: c.params[0], status: 'flagged' };
  });
}

function getItem(c: any) {
  const r = need(one(c.db, 'SELECT id, project_id, status, json FROM qc_items WHERE id = ? AND tenant_id = ?', c.params[0], c.auth.tenantId), 'QC item');
  return { id: r.id, projectId: r.project_id, status: r.status, ...JSON.parse(r.json) };
}
function update(c: any, it: any, status: string, extra: object) {
  const { id, projectId, status: _s, ...rest } = it;
  run(c.db, 'UPDATE qc_items SET status = ?, json = ? WHERE id = ?', status, JSON.stringify({ ...rest, ...extra }), id);
}
function flag(c: any, itemId: string, reasonCode: string, by: string) {
  const r = one(c.db, 'SELECT id, project_id, status, json FROM qc_items WHERE id = ? AND tenant_id = ?', itemId, c.auth.tenantId);
  if (!r) throw new HttpError(404, 'QC item not found');
  const it = { id: r.id, projectId: r.project_id, status: r.status, ...JSON.parse(r.json) };
  update(c, it, 'flagged', { reasonCode: reasonCode.slice(0, 40), flaggedBy: by, flaggedAt: now() });
  observe(c.db, c.auth.tenantId, 'helmet_flag', null, { category: it.category, reasonCode: reasonCode.slice(0, 40) });
}
