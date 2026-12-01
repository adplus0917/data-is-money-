// 26 — Purchasing department (G1). The takeoff generates a purchase order for
// EVERY line item, using the builder's own cost book. Each PO line is tracked
// draft → sent → acknowledged → partially received → received (or cancelled),
// with a "needed by" date from the live schedule. Bills in module 27 attach to
// these POs, so the PO, the bill and the job cost are one record chain.

import { all, one, run, tx } from '../core/db.ts';
import { App, BUILDER_ROLES, HttpError, bad, need, newId, now, requireFields } from '../core/http.ts';
import { loadProject } from '../core/repo.ts';
import { scheduleOf } from './11-schedule.ts';

export interface PoLine { code: string; name: string; unit: string; qty: number; unitCostCents: number | null; totalCents: number | null; taskKey: string | null; neededBy: string | null; receivedQty: number }
export interface Po { takeoffId: string; vendor: { name: string; listingId: string | null } | null; line: PoLine; marketplaceOrderId: string | null; events: Array<{ at: string; status: string; by: string; note?: string }> }

export function loadPo(db: any, tenantId: string, id: string): { id: string; projectId: string; status: string; po: Po } {
  const r = need(one(db, 'SELECT id, project_id, status, json FROM purchase_orders WHERE id = ? AND tenant_id = ?', id, tenantId), 'Purchase order');
  return { id: r.id, projectId: r.project_id, status: r.status, po: JSON.parse(r.json) };
}
function savePo(db: any, id: string, status: string, po: Po) {
  run(db, 'UPDATE purchase_orders SET status = ?, json = ?, updated_at = ? WHERE id = ?', status, JSON.stringify(po), now(), id);
}

export function mount(app: App) {
  app.post('/projects/:id/purchase-orders/generate', BUILDER_ROLES, (c) => {
    const p = loadProject(c.db, c.auth, c.params[0]);
    if (p.status !== 'approved') throw new HttpError(409, 'Purchasing starts after the buyer signs');
    const tk = one(c.db, 'SELECT id, json FROM takeoffs WHERE project_id = ? AND tenant_id = ? ORDER BY created_at DESC LIMIT 1', p.id, c.auth.tenantId);
    if (!tk) throw new HttpError(409, 'Run the takeoff first — purchase orders come from its lines');
    if (one(c.db, "SELECT 1 FROM purchase_orders WHERE project_id = ? AND json_extract(json,'$.takeoffId') = ?", p.id, tk.id)) throw new HttpError(409, 'Purchase orders for this takeoff already exist');
    const t = JSON.parse(tk.json);
    const sched = scheduleOf(c, p.id);
    const costs = new Map(all(c.db, 'SELECT code, json FROM cost_items WHERE tenant_id = ?', c.auth.tenantId).map((r) => [r.code, JSON.parse(r.json)]));
    const made = tx(c.db, () => t.lines.map((l: any) => {
      const taskKey = costs.get(l.code)?.taskKey ?? null;
      const neededBy = taskKey && sched ? sched.tasks.find((x) => x.key === taskKey)?.start ?? null : null;
      const po: Po = { takeoffId: tk.id, vendor: null, marketplaceOrderId: null,
        line: { code: l.code, name: l.name, unit: l.unit, qty: l.qty, unitCostCents: l.unitCostCents, totalCents: l.totalCents, taskKey, neededBy, receivedQty: 0 },
        events: [{ at: now(), status: 'draft', by: c.auth.accountId }] };
      const id = newId('po');
      run(c.db, 'INSERT INTO purchase_orders (id, tenant_id, project_id, json, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?)', id, c.auth.tenantId, p.id, JSON.stringify(po), 'draft', now(), now());
      return { id, code: l.code, totalCents: l.totalCents, neededBy };
    }));
    return { takeoffId: tk.id, purchaseOrders: made };
  });

  app.get('/projects/:id/purchase-orders', BUILDER_ROLES, (c) => {
    loadProject(c.db, c.auth, c.params[0]);
    return all(c.db, 'SELECT id, status, json FROM purchase_orders WHERE project_id = ? AND tenant_id = ? ORDER BY created_at', c.params[0], c.auth.tenantId)
      .map((r) => { const po: Po = JSON.parse(r.json); return { id: r.id, status: r.status, vendor: po.vendor?.name ?? null, ...po.line }; });
  });

  app.put('/purchase-orders/:id/vendor', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['vendorName']);
    const x = loadPo(c.db, c.auth.tenantId, c.params[0]);
    if (x.status !== 'draft') throw new HttpError(409, 'Vendor is set before the PO is sent');
    if (c.body.listingId && !one(c.db, 'SELECT 1 FROM listings WHERE id = ? AND active = 1', c.body.listingId)) throw new HttpError(404, 'Listing not found');
    x.po.vendor = { name: String(c.body.vendorName).slice(0, 120), listingId: c.body.listingId ?? null };
    savePo(c.db, x.id, x.status, x.po);
    return { id: x.id, vendor: x.po.vendor };
  });

  app.post('/purchase-orders/:id/send', BUILDER_ROLES, (c) => {
    const x = loadPo(c.db, c.auth.tenantId, c.params[0]);
    if (x.status !== 'draft') throw new HttpError(409, `PO is ${x.status}`);
    if (!x.po.vendor) throw new HttpError(409, 'Pick the vendor first');
    if (x.po.line.totalCents === null) throw new HttpError(409, 'This line has no cost in your cost book yet');
    if (x.po.vendor.listingId) {
      const oid = newId('ord');
      run(c.db, 'INSERT INTO orders (id, buyer_tenant_id, listing_id, json, status, created_at) VALUES (?,?,?,?,?,?)', oid, c.auth.tenantId, x.po.vendor.listingId,
        JSON.stringify({ qty: x.po.line.qty, projectId: x.projectId, purchaseOrderId: x.id, note: x.po.line.name }), 'requested', now());
      x.po.marketplaceOrderId = oid;
    }
    x.po.events.push({ at: now(), status: 'sent', by: c.auth.accountId });
    savePo(c.db, x.id, 'sent', x.po);
    return { id: x.id, status: 'sent', marketplaceOrderId: x.po.marketplaceOrderId };
  });

  app.post('/purchase-orders/:id/acknowledge', BUILDER_ROLES, (c) => {
    const x = loadPo(c.db, c.auth.tenantId, c.params[0]);
    if (x.status !== 'sent') throw new HttpError(409, `PO is ${x.status}`);
    x.po.events.push({ at: now(), status: 'acknowledged', by: c.auth.accountId, note: c.body.note });
    savePo(c.db, x.id, 'acknowledged', x.po);
    return { id: x.id, status: 'acknowledged' };
  });

  app.post('/purchase-orders/:id/receive', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['qty']);
    const x = loadPo(c.db, c.auth.tenantId, c.params[0]);
    if (!['sent', 'acknowledged', 'partially_received'].includes(x.status)) throw new HttpError(409, `PO is ${x.status}`);
    const q = Number(c.body.qty);
    if (!(q > 0)) throw bad('qty must be positive');
    const left = x.po.line.qty - x.po.line.receivedQty;
    if (q > left + 1e-9) throw new HttpError(422, `Only ${left} ${x.po.line.unit} left to receive on this PO`);
    x.po.line.receivedQty = Math.round((x.po.line.receivedQty + q) * 1000) / 1000;
    const status = x.po.line.receivedQty >= x.po.line.qty - 1e-9 ? 'received' : 'partially_received';
    x.po.events.push({ at: now(), status, by: c.auth.accountId, note: `${q} ${x.po.line.unit}${c.body.note ? ' — ' + String(c.body.note).slice(0, 200) : ''}` });
    savePo(c.db, x.id, status, x.po);
    return { id: x.id, status, receivedQty: x.po.line.receivedQty, qty: x.po.line.qty };
  });

  app.post('/purchase-orders/:id/cancel', BUILDER_ROLES, (c) => {
    const x = loadPo(c.db, c.auth.tenantId, c.params[0]);
    if (x.po.line.receivedQty > 0 || ['received', 'cancelled'].includes(x.status)) throw new HttpError(409, 'Received or cancelled POs stay as they are');
    if (one(c.db, "SELECT 1 FROM bills WHERE po_id = ? AND status <> 'void'", x.id)) throw new HttpError(409, 'Void the bills on this PO first');
    x.po.events.push({ at: now(), status: 'cancelled', by: c.auth.accountId, note: c.body.reason });
    savePo(c.db, x.id, 'cancelled', x.po);
    return { id: x.id, status: 'cancelled' };
  });
}
