// 52 — Job Walk: the 360 job walk, inside Build. (Named Job Walk since
// Miguel's Dec 2 2026 one-name rule: "Smart Path" is permitting only.)
// (Kit module 49, renumbered in the v8 merge.)
//
// A walk is a set of 360 frames that are ALREADY locked to this lot by the proof module (23):
// GPS inside the lot, one lot per file. A walk from another site cannot be registered.
// Findings per room and element (verified / missing / out of place) are append-only; missing or
// out-of-place items become DRAFT punch items the builder confirms before any sub sees them.
// Percent complete per task comes from the latest walk and is shown to the schedule and to the
// lender as EVIDENCE — it never changes a draw, and a draw still needs the passed inspection.
//
// AUTOMATED RECOGNITION IS ON HOLD for the freedom-to-operate review. Findings can be recorded by
// the builder ("manual"). An engine can be plugged in with registerWalkEngine(), but the route
// refuses unless CP_WALK_RECOGNITION=1 — which counsel, not code, decides.

import { all, one, run, tx } from '../core/db.ts';
import { App, HttpError, bad, need, newId, now, requireFields } from '../core/http.ts';
import { requireRole } from '../core/members.ts';
import { emit } from '../core/events.ts';

export type Finding = { room: string; element: string; taskKey?: string | null; status: 'verified' | 'missing' | 'out_of_place'; frameSha256: string };
type Engine = (frames: string[]) => Finding[];
let engine: Engine | null = null;
export const registerWalkEngine = (e: Engine | null) => { engine = e; };
export const recognitionEnabled = () => String(process.env.CP_WALK_RECOGNITION ?? '0').trim() === '1';
const STATUSES = ['verified', 'missing', 'out_of_place'];

/** Percent complete per task from the LATEST walk that covered it. */
export function walkProgress(db: any, projectId: string) {
  const rows = all(db, `SELECT e.task_key, e.room, e.element, e.status, w.created_at FROM walk_elements e JOIN walks w ON w.id = e.walk_id
    WHERE e.project_id = ? AND e.task_key IS NOT NULL ORDER BY w.created_at, e.id`, projectId);
  const latest = new Map<string, any>(); // per task+room+element: the newest finding wins
  for (const r of rows) latest.set(`${r.task_key}|${r.room}|${r.element}`, r);
  const byTask: Record<string, { verified: number; total: number; pct: number }> = {};
  for (const r of latest.values()) {
    const t = (byTask[r.task_key] ??= { verified: 0, total: 0, pct: 0 });
    t.total++; if (r.status === 'verified') t.verified++;
  }
  for (const t of Object.values(byTask)) t.pct = t.total ? Math.round((t.verified / t.total) * 100) : 0;
  const lastWalk = one(db, 'SELECT id, created_at FROM walks WHERE project_id = ? ORDER BY created_at DESC LIMIT 1', projectId);
  return { projectId, lastWalkId: lastWalk?.id ?? null, lastWalkAt: lastWalk?.created_at ?? null, byTask };
}

function record(db: any, walk: any, findings: Finding[], source: 'manual' | 'engine', by: string) {
  const frames = new Set<string>(JSON.parse(walk.json).frames);
  for (const f of findings) {
    if (!f || typeof f.room !== 'string' || typeof f.element !== 'string' || !STATUSES.includes(f.status)) throw bad('each finding needs room, element and status (verified | missing | out_of_place)');
    if (!frames.has(f.frameSha256)) throw bad(`frame ${f.frameSha256} is not part of this walk`);
  }
  let missing = 0, verified = 0;
  tx(db, () => {
    for (const f of findings) {
      run(db, 'INSERT INTO walk_elements (walk_id, project_id, room, element, task_key, status, frame_sha256, source, by, at) VALUES (?,?,?,?,?,?,?,?,?,?)',
        walk.id, walk.project_id, f.room.slice(0, 80), f.element.slice(0, 120), f.taskKey ?? null, f.status, f.frameSha256, source, by, now());
      if (f.status === 'verified') verified++;
      else {
        missing++;
        run(db, 'INSERT INTO punch_items (id, project_id, walk_id, json, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?)', newId('punch'), walk.project_id, walk.id,
          JSON.stringify({ room: f.room, element: f.element, taskKey: f.taskKey ?? null, problem: f.status, frameSha256: f.frameSha256, source }), 'draft', now(), now());
      }
    }
  });
  if (verified) emit(db, walk.project_id, 'element.verified', { walkId: walk.id, count: verified }, by, 'smart-path');
  if (missing) emit(db, walk.project_id, 'element.missing', { walkId: walk.id, count: missing }, by, 'smart-path');
  return { verified, missing, draftPunchItems: missing };
}

export function mount(app: App) {
  app.post('/projects/:id/walks', 'any', (c) => {
    requireRole(c.db, c.auth, c.params[0], ['builder']);
    requireFields(c.body, ['frameSha256s']);
    const frames = c.body.frameSha256s;
    if (!Array.isArray(frames) || !frames.length || frames.length > 2000) throw bad('frameSha256s: 1–2000 frames');
    for (const f of frames) if (!one(c.db, "SELECT 1 FROM proofs WHERE project_id = ? AND sha256 = ? AND status = 'locked'", c.params[0], f))
      throw new HttpError(409, `Walk frames must be locked to this lot first (proof module): ${String(f).slice(0, 16)}…`);
    const id = newId('walk');
    run(c.db, 'INSERT INTO walks (id, project_id, json, created_by, created_at) VALUES (?,?,?,?,?)', id, c.params[0], JSON.stringify({ frames, note: String(c.body.note ?? '').slice(0, 500) }), c.auth.accountId, now());
    emit(c.db, c.params[0], 'walk.captured', { walkId: id, frames: frames.length }, c.auth.accountId, 'smart-path');
    return { walkId: id, frames: frames.length };
  });
  const loadWalk = (c: any) => {
    const w = need(one(c.db, 'SELECT * FROM walks WHERE id = ?', c.params[0]), 'Walk');
    requireRole(c.db, c.auth, w.project_id, ['builder']);
    return w;
  };
  app.post('/walks/:id/findings', 'any', (c) => {
    const w = loadWalk(c);
    if (!Array.isArray(c.body.findings) || !c.body.findings.length) throw bad('findings: a list');
    return record(c.db, w, c.body.findings, 'manual', c.auth.accountId);
  });
  app.post('/walks/:id/recognize', 'any', (c) => {
    const w = loadWalk(c);
    if (!recognitionEnabled()) throw new HttpError(403, 'recognition_on_hold: automated recognition waits for the freedom-to-operate review');
    if (!engine) throw new HttpError(409, 'No recognition engine is plugged in');
    return record(c.db, w, engine(JSON.parse(w.json).frames), 'engine', 'engine');
  });
  app.get('/projects/:id/walk-progress', 'any', (c) => {
    requireRole(c.db, c.auth, c.params[0], ['builder', 'lender', 'homeowner']);
    return { ...walkProgress(c.db, c.params[0]), note: 'Evidence from GPS-locked frames, not approval. Draws still need the passed inspection.' };
  });

  // ---------- punch list: draft → builder confirms → assigned via a work order ----------
  app.get('/projects/:id/punch-items', 'any', (c) => {
    const role = requireRole(c.db, c.auth, c.params[0], ['builder', 'lender']);
    return all(c.db, `SELECT id, walk_id, json, status, created_at FROM punch_items WHERE project_id = ? ${role === 'lender' ? "AND status <> 'draft'" : ''} ORDER BY created_at`, c.params[0])
      .map((r) => ({ id: r.id, walkId: r.walk_id, status: r.status, createdAt: r.created_at, ...JSON.parse(r.json) }));
  });
  const loadPunch = (c: any) => {
    const p = need(one(c.db, 'SELECT * FROM punch_items WHERE id = ?', c.params[0]), 'Punch item');
    requireRole(c.db, c.auth, p.project_id, ['builder']);
    return { ...p, data: JSON.parse(p.json) };
  };
  app.post('/punch-items/:id/confirm', 'any', (c) => {
    const p = loadPunch(c);
    if (p.status !== 'draft') throw new HttpError(409, `Punch item is ${p.status}`);
    run(c.db, "UPDATE punch_items SET status = 'open', updated_at = ? WHERE id = ?", now(), p.id);
    emit(c.db, p.project_id, 'punch.opened', { punchId: p.id, room: p.data.room, element: p.data.element }, c.auth.accountId, 'smart-path');
    return { id: p.id, status: 'open' };
  });
  app.post('/punch-items/:id/dismiss', 'any', (c) => {
    const p = loadPunch(c);
    requireFields(c.body, ['reason']);
    if (!['draft', 'open'].includes(p.status)) throw new HttpError(409, `Punch item is ${p.status}`);
    p.data.dismissReason = String(c.body.reason).slice(0, 500);
    run(c.db, "UPDATE punch_items SET status = 'dismissed', json = ?, updated_at = ? WHERE id = ?", JSON.stringify(p.data), now(), p.id);
    return { id: p.id, status: 'dismissed' };
  });
}
