// 11 — Build management / scheduling, our own engine. Critical-path method on
// workdays. Durations come from the builder's templates — a missing duration
// leaves the schedule pending, never guessed. CSV export for other tools.

import { one, run } from '../core/db.ts';
import { App, BUILDER_ROLES, HttpError, RawResponse, bad, need, newId, now, requireFields } from '../core/http.ts';
import { appendHomeEvent, homeForProject, loadProject } from '../core/repo.ts';

export interface TaskDef { key: string; name: string; durationDays: number | null; dependsOn: string[] }
export interface TaskState extends TaskDef {
  es: number | null; ef: number | null; ls: number | null; lf: number | null; float: number | null; critical: boolean;
  start: string | null; finish: string | null; actualStart: string | null; actualFinish: string | null; percent: number;
  delayDays: number; delayLog: Array<{ days: number; reason: string; at: string }>;
}
export interface Schedule {
  projectId: string; startDate: string; tasks: TaskState[]; pending: string[];
  finish: string | null; baselineFinish: string | null; baseline: Record<string, { start: string; finish: string }> | null; varianceWorkdays: number | null;
}

export function addWorkdays(isoDate: string, n: number): string {
  const d = new Date(isoDate + 'T00:00:00Z');
  const isWork = () => d.getUTCDay() !== 0 && d.getUTCDay() !== 6;
  while (!isWork()) d.setUTCDate(d.getUTCDate() + 1);
  let left = n;
  while (left > 0) { d.setUTCDate(d.getUTCDate() + 1); if (isWork()) left--; }
  return d.toISOString().slice(0, 10);
}
export function workdaysBetween(a: string, b: string): number {
  if (a === b) return 0;
  const sign = a < b ? 1 : -1;
  let [x, y] = sign > 0 ? [a, b] : [b, a];
  let n = 0;
  while (x < y) { x = addWorkdays(x, 1); n++; }
  return sign * n;
}

export function topoSort(tasks: TaskDef[]): TaskDef[] {
  const byKey = new Map(tasks.map((t) => [t.key, t]));
  for (const t of tasks) for (const d of t.dependsOn) if (!byKey.has(d)) throw bad(`Task ${t.key} depends on unknown ${d}`);
  const out: TaskDef[] = [], state = new Map<string, number>();
  const visit = (t: TaskDef) => {
    const s = state.get(t.key);
    if (s === 2) return;
    if (s === 1) throw bad(`Dependency cycle at ${t.key}`);
    state.set(t.key, 1);
    for (const d of t.dependsOn) visit(byKey.get(d)!);
    state.set(t.key, 2);
    out.push(t);
  };
  tasks.forEach(visit);
  return out;
}

export function computeSchedule(prev: Schedule | null, projectId: string, startDate: string, defs: TaskDef[], actuals: Record<string, Partial<TaskState>> = {}): Schedule {
  const order = topoSort(defs);
  const pending = order.filter((t) => t.durationDays === null).map((t) => t.key);
  const st = new Map<string, TaskState>();
  for (const t of order) {
    const a = actuals[t.key] ?? {};
    st.set(t.key, { ...t, es: null, ef: null, ls: null, lf: null, float: null, critical: false, start: null, finish: null, actualStart: a.actualStart ?? null, actualFinish: a.actualFinish ?? null, percent: a.percent ?? 0, delayDays: a.delayDays ?? 0, delayLog: a.delayLog ?? [] });
  }
  let finish: string | null = null, total = 0;
  if (!pending.length) {
    for (const t of order) {
      const s = st.get(t.key)!;
      const es = Math.max(0, ...t.dependsOn.map((d) => st.get(d)!.ef!));
      // Actuals move the plan: a started task starts when it actually started.
      const actualEs = s.actualStart ? Math.max(0, workdaysBetween(startDate, s.actualStart)) : es;
      s.es = Math.max(es, actualEs);
      const dur = s.actualStart && s.actualFinish ? workdaysBetween(s.actualStart, s.actualFinish) + 1 : t.durationDays! + s.delayDays; // inclusive
      s.ef = s.es + dur;
    }
    total = Math.max(0, ...order.map((t) => st.get(t.key)!.ef!));
    for (const t of [...order].reverse()) {
      const s = st.get(t.key)!;
      const succ = order.filter((x) => x.dependsOn.includes(t.key));
      s.lf = succ.length ? Math.min(...succ.map((x) => st.get(x.key)!.ls!)) : total;
      s.ls = s.lf - (s.ef! - s.es!);
      s.float = s.ls - s.es!;
      s.critical = s.float === 0;
      s.start = addWorkdays(startDate, s.es!);
      // Dates are inclusive: a 5-day task starting Monday finishes Friday.
      s.finish = addWorkdays(startDate, Math.max(s.es!, s.ef! - 1));
    }
    finish = addWorkdays(startDate, Math.max(0, total - 1));
  }
  const baselineFinish = prev?.baselineFinish ?? null;
  return {
    projectId, startDate, tasks: order.map((t) => st.get(t.key)!), pending, finish,
    baselineFinish, baseline: prev?.baseline ?? null,
    varianceWorkdays: baselineFinish && finish ? workdaysBetween(baselineFinish, finish) : null,
  };
}

const loadSched = (c: any, id: string): { s: Schedule; defs: TaskDef[] } => {
  loadProject(c.db, c.auth, id);
  return JSON.parse(need(one(c.db, 'SELECT json FROM schedules WHERE project_id = ? AND tenant_id = ?', id, c.auth.tenantId), 'Schedule').json);
};
const saveSched = (c: any, id: string, v: { s: Schedule; defs: TaskDef[] }) =>
  run(c.db, 'INSERT INTO schedules (project_id, tenant_id, json, updated_at) VALUES (?,?,?,?) ON CONFLICT(project_id) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at', id, c.auth.tenantId, JSON.stringify(v), now());
const actualsOf = (s: Schedule) => Object.fromEntries(s.tasks.map((t) => [t.key, { actualStart: t.actualStart, actualFinish: t.actualFinish, percent: t.percent, delayDays: t.delayDays, delayLog: t.delayLog }]));

// "Behind a week": delay a task (default: the first unfinished one); everything downstream re-times.
export function shiftSchedule(c: any, projectId: string, workdays: number, reason: string, taskKey?: string) {
  if (!Number.isInteger(workdays) || workdays === 0 || Math.abs(workdays) > 260) throw bad('workdays must be a whole number between -260 and 260');
  const v = loadSched(c, projectId);
  if (v.s.pending.length) throw new HttpError(409, `Set durations first: ${v.s.pending.join(', ')}`);
  const target = taskKey ? v.s.tasks.find((t) => t.key === taskKey) : [...v.s.tasks].filter((t) => !t.actualFinish).sort((a, b) => (a.es ?? 0) - (b.es ?? 0))[0];
  if (!target) throw bad(taskKey ? 'Unknown task' : 'Every task is finished');
  if (target.actualFinish) throw new HttpError(409, `${target.name} is already finished`);
  const act = actualsOf(v.s);
  const cur = act[target.key];
  const delay = Math.max(-(v.defs.find((d) => d.key === target.key)!.durationDays ?? 0) + 1, cur.delayDays + workdays) ;
  act[target.key] = { ...cur, delayDays: delay, delayLog: [...cur.delayLog, { days: workdays, reason: reason.slice(0, 200), at: now() }] };
  const before = v.s.finish;
  v.s = computeSchedule(v.s, v.s.projectId, v.s.startDate, v.defs, act);
  saveSched(c, projectId, v);
  return { task: target.key, taskName: target.name, shiftedWorkdays: workdays, finishBefore: before, finishAfter: v.s.finish, schedule: v.s };
}

// Spine writer (module 42): the ONLY schedule-progress writer the verify loop
// uses. Percent comes from verified evidence (23-proof via the spine), never
// from a self-report. At 100% with no flags the task is finished on the
// verified date and the whole plan re-times from that fact.
export function setTaskVerifiedProgress(c: any, projectId: string, taskKey: string, pct: number, verifiedDate: string) {
  const v = loadSched(c, projectId);
  const task = v.s.tasks.find((t) => t.key === taskKey);
  if (!task) throw bad(`Unknown task ${taskKey}`);
  const act = actualsOf(v.s);
  const cur = act[taskKey];
  const next = { ...cur, percent: Math.max(0, Math.min(100, Math.round(pct))) };
  let finishedNow = false;
  if (pct >= 100 && !cur.actualFinish) {
    next.actualStart = cur.actualStart ?? task.start ?? verifiedDate;
    next.actualFinish = verifiedDate;
    finishedNow = true;
  }
  act[taskKey] = next;
  v.s = computeSchedule(v.s, v.s.projectId, v.s.startDate, v.defs, act);
  saveSched(c, projectId, v);
  return { schedule: v.s, finishedNow };
}

export function scheduleOf(c: any, projectId: string): Schedule | null {
  const r = one(c.db, 'SELECT json FROM schedules WHERE project_id = ? AND tenant_id = ?', projectId, c.auth.tenantId);
  return r ? JSON.parse(r.json).s : null;
}

export function mount(app: App) {
  app.post('/schedule-templates', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['name', 'tasks']);
    const tasks: TaskDef[] = c.body.tasks.map((t: any) => {
      requireFields(t, ['key', 'name']);
      if (t.durationDays !== null && t.durationDays !== undefined && (!Number.isInteger(t.durationDays) || t.durationDays < 0)) throw bad(`${t.key}: durationDays must be a whole number of workdays or null`);
      return { key: t.key, name: t.name, durationDays: t.durationDays ?? null, dependsOn: t.dependsOn ?? [] };
    });
    topoSort(tasks);
    const id = c.body.id ?? newId('tpl');
    run(c.db, 'INSERT INTO schedule_templates (id, tenant_id, json) VALUES (?,?,?)', id, c.auth.tenantId, JSON.stringify({ name: c.body.name, tasks }));
    return { id };
  });

  // Four pre-loaded schedules come with every builder; set your own workday durations once.
  app.get('/schedule-templates', BUILDER_ROLES, (c) =>
    c.db.prepare('SELECT id, json FROM schedule_templates WHERE tenant_id = ?').all(c.auth.tenantId).map((r: any) => ({ id: r.id, ...JSON.parse(r.json) })));
  app.post('/schedule-templates/:id/durations', BUILDER_ROLES, (c) => {
    const row = need(one(c.db, 'SELECT json FROM schedule_templates WHERE id = ? AND tenant_id = ?', c.params[0], c.auth.tenantId), 'Template');
    const tpl = JSON.parse(row.json);
    for (const [k, d] of Object.entries(c.body.durations ?? {})) {
      const task = tpl.tasks.find((t: TaskDef) => t.key === k);
      if (!task) throw bad(`Unknown task ${k}`);
      if (d !== null && (!Number.isInteger(d) || (d as number) < 0)) throw bad(`${k}: whole workdays or null`);
      task.durationDays = d;
    }
    run(c.db, 'UPDATE schedule_templates SET json = ? WHERE id = ? AND tenant_id = ?', JSON.stringify(tpl), c.params[0], c.auth.tenantId);
    return { id: c.params[0], ...tpl, pending: tpl.tasks.filter((t: TaskDef) => t.durationDays === null).map((t: TaskDef) => t.key) };
  });

  app.post('/projects/:id/schedule/shift', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['workdays']);
    return shiftSchedule(c, c.params[0], c.body.workdays, String(c.body.reason ?? 'Builder update'), c.body.taskKey);
  });

  app.post('/projects/:id/schedule', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['startDate']);
    const p = loadProject(c.db, c.auth, c.params[0]);
    if (!c.body.templateId) {
      const parcel = p.parcelId ? c.db.prepare('SELECT json FROM parcels WHERE id = ?').get(p.parcelId) : null;
      const teardown = parcel ? JSON.parse((parcel as any).json).isTeardown : false;
      c.body.templateId = teardown ? 'tpl-teardown' : ({ wood_panel: 'tpl-wood-panel', concrete_panel: 'tpl-concrete-panel', steel: 'tpl-steel' } as any)[p.structuralSystem];
    }
    if (p.status !== 'approved') throw new HttpError(409, 'Nothing in the back end starts before signing');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(c.body.startDate)) throw bad('startDate must be YYYY-MM-DD');
    const tpl = JSON.parse(need(one(c.db, 'SELECT json FROM schedule_templates WHERE id = ? AND tenant_id = ?', c.body.templateId, c.auth.tenantId), 'Template').json);
    const s = computeSchedule(null, p.id, c.body.startDate, tpl.tasks);
    saveSched(c, p.id, { s, defs: tpl.tasks });
    return s;
  });

  app.get('/projects/:id/schedule', BUILDER_ROLES, (c) => loadSched(c, c.params[0]).s);

  app.post('/projects/:id/schedule/baseline', BUILDER_ROLES, (c) => {
    const v = loadSched(c, c.params[0]);
    if (v.s.pending.length || !v.s.finish) throw new HttpError(409, `Durations pending: ${v.s.pending.join(', ')}`);
    v.s.baselineFinish = v.s.finish;
    v.s.baseline = Object.fromEntries(v.s.tasks.map((t) => [t.key, { start: t.start!, finish: t.finish! }]));
    v.s.varianceWorkdays = 0;
    saveSched(c, c.params[0], v);
    return v.s;
  });

  app.post('/projects/:id/schedule/tasks/:key', BUILDER_ROLES, (c) => {
    const v = loadSched(c, c.params[0]);
    const def = v.defs.find((d) => d.key === c.params[1]);
    if (!def) throw bad('Unknown task');
    if (c.body.durationDays !== undefined) def.durationDays = c.body.durationDays;
    const act = actualsOf(v.s);
    act[def.key] = { ...act[def.key], ...pick(c.body, ['actualStart', 'actualFinish', 'percent']) };
    const prevFinished = v.s.tasks.find((t) => t.key === def.key)?.actualFinish;
    v.s = computeSchedule(v.s, v.s.projectId, v.s.startDate, v.defs, act);
    saveSched(c, c.params[0], v);
    const t = v.s.tasks.find((x) => x.key === def.key)!;
    if (t.actualFinish && !prevFinished) {
      const home = homeForProject(c.db, c.params[0]);
      if (home) appendHomeEvent(c.db, home, 'build_milestone', { task: t.name, finished: t.actualFinish }, c.auth.accountId, true);
    }
    return v.s;
  });

  app.get('/projects/:id/schedule.csv', BUILDER_ROLES, (c) => {
    const s = loadSched(c, c.params[0]).s;
    const q = (x: unknown) => `"${String(x ?? '').replace(/"/g, '""')}"`;
    const rows = [['Task', 'Start', 'Finish', 'Workdays', 'Predecessors', 'Critical', 'Percent'].join(',')];
    for (const t of s.tasks) rows.push([q(t.name), q(t.start), q(t.finish), q(t.durationDays), q(t.dependsOn.join(';')), q(t.critical ? 'yes' : ''), q(t.percent)].join(','));
    return new RawResponse('text/csv', rows.join('\n') + '\n');
  });
}

function pick(o: any, keys: string[]) { const r: any = {}; for (const k of keys) if (o[k] !== undefined) r[k] = o[k]; return r; }
