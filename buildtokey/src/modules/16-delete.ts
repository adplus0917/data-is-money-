// 16 — The Delete Rule. A user can delete THEIR working copy (it disappears from
// their file list). The platform's canonical copy is never deleted — a database
// trigger refuses it, so no code path can purge it.
// LEGAL NOTE (see README): a lawyer should confirm this rule against privacy and
// litigation-hold obligations before launch.

import { all, one, run } from '../core/db.ts';
import { App, HttpError, forbidden, need, now } from '../core/http.ts';

export function mount(app: App) {
  app.del('/files/:id', 'any', (c) => {
    const f = need(one(c.db, 'SELECT id, tenant_id, owner_account_id, deleted_at FROM working_files WHERE id = ?', c.params[0]), 'File');
    if (f.tenant_id !== c.auth.tenantId) throw new HttpError(404, 'File not found');
    if (f.owner_account_id !== c.auth.accountId && c.auth.role !== 'builder_owner') throw forbidden();
    if (f.deleted_at) return { id: f.id, deletedAt: f.deleted_at };
    const at = now();
    run(c.db, 'UPDATE working_files SET deleted_at = ? WHERE id = ?', at, f.id);
    return { id: f.id, deletedAt: at, platformCopy: 'kept (Delete Rule)' };
  });

  app.get('/files/deleted', ['builder_owner'], (c) =>
    all(c.db, 'SELECT id, name, sha256, owner_account_id, deleted_at FROM working_files WHERE tenant_id = ? AND deleted_at IS NOT NULL', c.auth.tenantId));
}
