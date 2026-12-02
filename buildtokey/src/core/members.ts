// Per-project roles: one login, five views.
// A person's role on a project comes from (strongest first):
//   admin     the platform admin key
//   builder   staff of the builder tenant that owns the project, or a builder member
//   lender    a lender whose tenant has an application or loan on the project, or a lender member
//   homeowner the Home Record's owner account, or a homeowner member
//   sub       a sub member — subcontractors join ONLY by builder invite
//   viewer    a viewer member
// Anyone else gets "not found" (never "forbidden"), so a project's existence does not leak.

import { all, one, type DB } from './db.ts';
import { BUILDER_ROLES, HttpError, type Auth, type Role } from './http.ts';

export type ProjectRole = 'admin' | 'builder' | 'lender' | 'homeowner' | 'sub' | 'viewer';
const ORDER: ProjectRole[] = ['admin', 'builder', 'lender', 'homeowner', 'sub', 'viewer'];

export function roleOn(db: DB, auth: Auth, projectId: string): ProjectRole | null {
  const p = one(db, 'SELECT tenant_id FROM projects WHERE id = ?', projectId);
  if (!p) return null;
  if (auth.isAdmin) return 'admin';
  if (!auth.accountId) return null;
  const found = new Set<ProjectRole>();
  if (p.tenant_id === auth.tenantId && BUILDER_ROLES.includes(auth.role as Role)) found.add('builder');
  if (auth.role === 'lender' && (one(db, 'SELECT 1 FROM lend_loans WHERE project_id = ? AND lender_tenant_id = ?', projectId, auth.tenantId)
    || one(db, 'SELECT 1 FROM lend_applications WHERE project_id = ? AND lender_tenant_id = ?', projectId, auth.tenantId))) found.add('lender');
  if (one(db, 'SELECT 1 FROM home_records WHERE project_id = ? AND owner_account_id = ?', projectId, auth.accountId)) found.add('homeowner');
  const m = one(db, 'SELECT role FROM project_members WHERE project_id = ? AND account_id = ? AND removed_at IS NULL', projectId, auth.accountId);
  if (m) found.add(m.role as ProjectRole);
  return ORDER.find((r) => found.has(r)) ?? null;
}

/** The caller's role on the project, or 404. `allowed` narrows which roles may use the route. */
export function requireRole(db: DB, auth: Auth, projectId: string, allowed?: ProjectRole[]): ProjectRole {
  const r = roleOn(db, auth, projectId);
  if (!r) throw new HttpError(404, 'Project not found');
  if (allowed && r !== 'admin' && !allowed.includes(r)) throw new HttpError(403, `Not allowed for the ${r} view`);
  return r;
}

/** Every project the caller can open, with their role on it. */
export function projectsFor(db: DB, auth: Auth): Array<{ projectId: string; role: ProjectRole }> {
  const ids = new Set<string>();
  if (auth.isAdmin) for (const r of all(db, 'SELECT id FROM projects')) ids.add(r.id);
  else {
    if (BUILDER_ROLES.includes(auth.role as Role)) for (const r of all(db, 'SELECT id FROM projects WHERE tenant_id = ?', auth.tenantId)) ids.add(r.id);
    if (auth.role === 'lender') {
      for (const r of all(db, 'SELECT project_id FROM lend_loans WHERE lender_tenant_id = ?', auth.tenantId)) ids.add(r.project_id);
      for (const r of all(db, 'SELECT project_id FROM lend_applications WHERE lender_tenant_id = ?', auth.tenantId)) ids.add(r.project_id);
    }
    for (const r of all(db, 'SELECT project_id FROM home_records WHERE owner_account_id = ? AND project_id IS NOT NULL', auth.accountId)) ids.add(r.project_id);
    for (const r of all(db, 'SELECT project_id FROM project_members WHERE account_id = ? AND removed_at IS NULL', auth.accountId)) ids.add(r.project_id);
  }
  return [...ids].map((projectId) => ({ projectId, role: roleOn(db, auth, projectId)! })).filter((x) => x.role);
}

/** Accounts holding a role on a project — who gets a notice. */
export function accountsWithRole(db: DB, projectId: string, role: ProjectRole): string[] {
  const p = one(db, 'SELECT tenant_id FROM projects WHERE id = ?', projectId);
  if (!p) return [];
  const ids = new Set<string>(all(db, 'SELECT account_id FROM project_members WHERE project_id = ? AND role = ? AND removed_at IS NULL', projectId, role).map((r) => r.account_id));
  if (role === 'builder') for (const r of all(db, "SELECT id FROM accounts WHERE tenant_id = ? AND role IN ('builder_owner','builder_staff')", p.tenant_id)) ids.add(r.id);
  if (role === 'lender') for (const r of all(db, `SELECT a.id FROM accounts a WHERE a.role = 'lender' AND a.tenant_id IN
      (SELECT lender_tenant_id FROM lend_loans WHERE project_id = ? UNION SELECT lender_tenant_id FROM lend_applications WHERE project_id = ?)`, projectId, projectId)) ids.add(r.id);
  if (role === 'homeowner') for (const r of all(db, 'SELECT owner_account_id FROM home_records WHERE project_id = ? AND owner_account_id IS NOT NULL', projectId)) ids.add(r.owner_account_id);
  return [...ids];
}
