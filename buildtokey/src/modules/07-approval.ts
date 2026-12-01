// 07 — Price assembly + approval. Freezes the register (R7), writes it through
// the database trigger that refuses any pending price (R6), and gives birth to
// the Home Record. Changes after approval go through a change order.

import { approve, registerFor } from '../core/register.ts';
import { one, run, tx } from '../core/db.ts';
import { App, BUILDER_ROLES, HttpError, newId, now } from '../core/http.ts';
import { appendHomeEvent, catalogFor, homeForProject, loadProject, observe, saveProject, tenantSettings } from '../core/repo.ts';

function rootProjectId(db: any, id: string): string {
  let cur = id;
  for (let i = 0; i < 100; i++) {
    const r = one(db, 'SELECT parent_id FROM projects WHERE id = ?', cur);
    if (!r?.parent_id) return cur;
    cur = r.parent_id;
  }
  return cur;
}

import { poolCleared } from './33-outdoor.ts';
export function mount(app: App) {
  app.post('/projects/:id/approve', BUILDER_ROLES, (c) => {
    const p = loadProject(c.db, c.auth, c.params[0]);
    if (tenantSettings(c.db, p.builderId).pricePerPath && !p.selections.build_path) throw new HttpError(422, 'Choose the build path first', ['Choose the build path (stick-built or a panel manufacturer)']);
    if (p.selections.pool && !poolCleared(c.db, p.id)) throw new HttpError(422, 'Place the pool first', ['The pool has not passed the pool / waterfront rules for this lot — run the outdoor check']);
    const cat = catalogFor(c.db, p);
    const approved = approve(p, cat, { acknowledgeOverBudget: !!c.body.acknowledgeOverBudget });
    const reg = approved.approvedRegister!;
    return tx(c.db, () => {
      saveProject(c.db, approved);
      run(c.db, 'INSERT INTO approved_registers (project_id, tenant_id, register_json, total_cents, sha256, approved_at, approved_by) VALUES (?,?,?,?,?,?,?)',
        p.id, p.builderId, JSON.stringify(reg), reg.totalCents, approved.approvalHash, approved.approvedAt, c.auth.accountId);
      let homeId: string;
      if (p.parentId) {
        // Change order: supersede the parent; the house keeps ONE Home Record.
        run(c.db, "UPDATE projects SET status = 'superseded' WHERE id = ?", p.parentId);
        homeId = homeForProject(c.db, rootProjectId(c.db, p.id))!;
        appendHomeEvent(c.db, homeId, 'change_order_approved', { projectId: p.id, totalCents: reg.totalCents, sha256: approved.approvalHash }, c.auth.accountId, true);
      } else {
        homeId = newId('home');
        run(c.db, 'INSERT INTO home_records (id, tenant_id, parcel_id, project_id, created_at) VALUES (?,?,?,?,?)', homeId, p.builderId, p.parcelId, p.id, now());
        appendHomeEvent(c.db, homeId, 'priced_configuration', { projectId: p.id, register: reg, sha256: approved.approvalHash }, c.auth.accountId, true);
      }
      observe(c.db, c.auth.tenantId, 'approval', p.intake.area, { style: p.elevation, options: Object.keys(p.selections).length, overBudget: reg.overBudget });
      return { project: approved, homeRecordId: homeId };
    });
  });

  // Anything after approval = change order: a new draft that needs a NEW buyer approval.
  app.post('/projects/:id/change-order', BUILDER_ROLES, (c) => {
    const p = loadProject(c.db, c.auth, c.params[0]);
    if (p.status !== 'approved' || p.dbStatus === 'superseded') throw new HttpError(409, 'Only the current approved version can be changed');
    if (one(c.db, "SELECT 1 FROM projects WHERE parent_id = ? AND status = 'draft'", p.id)) throw new HttpError(409, 'A change order is already open');
    const child = { ...p, id: newId('prj'), status: 'draft' as const, approvedRegister: null, approvedAt: null, approvalHash: null };
    delete (child as any).dbStatus; delete (child as any).parentId;
    saveProject(c.db, child, p.id);
    const cat = catalogFor(c.db, child);
    return { project: child, register: registerFor(child, cat), approvedTotalCents: p.approvedRegister!.totalCents };
  });

  app.get('/projects/:id/approved-register', BUILDER_ROLES, (c) => {
    loadProject(c.db, c.auth, c.params[0]);
    const r = one(c.db, 'SELECT register_json, total_cents, sha256, approved_at, approved_by FROM approved_registers WHERE project_id = ?', c.params[0]);
    if (!r) throw new HttpError(404, 'Not approved');
    return { register: JSON.parse(r.register_json), totalCents: r.total_cents, sha256: r.sha256, approvedAt: r.approved_at, approvedBy: r.approved_by };
  });
}
