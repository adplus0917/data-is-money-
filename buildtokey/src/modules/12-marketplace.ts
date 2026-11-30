// 12 — Subs & suppliers marketplace. Subs post labor prices, suppliers post
// material prices; builders see the posted ranges per area and order inside.
// Every number shown was posted by a seller — the platform invents none.

import { all, one, run } from '../core/db.ts';
import { App, BUILDER_ROLES, HttpError, bad, cents, forbidden, need, newId, now, requireFields } from '../core/http.ts';

export function mount(app: App) {
  app.post('/listings', ['sub', 'supplier'], (c) => {
    requireFields(c.body, ['area', 'category', 'unit', 'priceLowCents', 'priceHighCents']);
    const kind = c.auth.role === 'sub' ? 'labor' : 'material';
    const lo = cents(c.body.priceLowCents, 'priceLowCents'), hi = cents(c.body.priceHighCents, 'priceHighCents');
    if (hi < lo) throw bad('priceHighCents must be ≥ priceLowCents');
    const id = newId('lst');
    run(c.db, 'INSERT INTO listings (id, tenant_id, area, category, kind, json, price_low_cents, price_high_cents) VALUES (?,?,?,?,?,?,?,?)',
      id, c.auth.tenantId, c.body.area, c.body.category, kind, JSON.stringify({ unit: c.body.unit, description: c.body.description ?? '', postedAt: now() }), lo, hi);
    return { id, kind };
  });

  app.post('/listings/:id/deactivate', ['sub', 'supplier'], (c) => {
    const r = run(c.db, 'UPDATE listings SET active = 0 WHERE id = ? AND tenant_id = ?', c.params[0], c.auth.tenantId);
    if (!r.changes) throw new HttpError(404, 'Listing not found');
    return { ok: true };
  });

  // Top local sellers per category: ranked by builder orders, then lowest posted price.
  app.get('/marketplace', 'any', (c) => {
    const area = c.url.searchParams.get('area'), category = c.url.searchParams.get('category');
    if (!area) throw bad('area is required');
    const rows = all(c.db, `SELECT l.id, l.category, l.kind, l.json, l.price_low_cents, l.price_high_cents, t.name AS seller,
        (SELECT COUNT(*) FROM orders o WHERE o.listing_id = l.id AND o.status <> 'cancelled') AS orders
      FROM listings l JOIN tenants t ON t.id = l.tenant_id
      WHERE l.active = 1 AND l.area = ? ${category ? 'AND l.category = ?' : ''}
      ORDER BY orders DESC, l.price_low_cents ASC`, ...(category ? [area, category] : [area]));
    const byCat: Record<string, any> = {};
    for (const r of rows) {
      const g = (byCat[r.category] ??= { category: r.category, postedRangeCents: [r.price_low_cents, r.price_high_cents], sellers: [] });
      g.postedRangeCents = [Math.min(g.postedRangeCents[0], r.price_low_cents), Math.max(g.postedRangeCents[1], r.price_high_cents)];
      g.sellers.push({ listingId: r.id, seller: r.seller, kind: r.kind, ...JSON.parse(r.json), priceLowCents: r.price_low_cents, priceHighCents: r.price_high_cents, orders: r.orders });
    }
    return Object.values(byCat);
  });

  app.post('/orders', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['listingId', 'qty']);
    if (!(Number(c.body.qty) > 0)) throw bad('qty must be positive');
    need(one(c.db, 'SELECT 1 FROM listings WHERE id = ? AND active = 1', c.body.listingId), 'Listing');
    const id = newId('ord');
    run(c.db, 'INSERT INTO orders (id, buyer_tenant_id, listing_id, json, status, created_at) VALUES (?,?,?,?,?,?)', id, c.auth.tenantId, c.body.listingId,
      JSON.stringify({ qty: Number(c.body.qty), projectId: c.body.projectId ?? null, note: c.body.note ?? '' }), 'requested', now());
    return { id, status: 'requested' };
  });

  app.post('/orders/:id/status', ['sub', 'supplier'], (c) => {
    const o = need(one(c.db, 'SELECT o.id, l.tenant_id FROM orders o JOIN listings l ON l.id = o.listing_id WHERE o.id = ?', c.params[0]), 'Order');
    if (o.tenant_id !== c.auth.tenantId) throw forbidden();
    if (!['accepted', 'delivered', 'cancelled'].includes(c.body.status)) throw bad('status must be accepted, delivered or cancelled');
    run(c.db, 'UPDATE orders SET status = ? WHERE id = ?', c.body.status, o.id);
    return { id: o.id, status: c.body.status };
  });

  app.get('/orders', [...BUILDER_ROLES, 'sub', 'supplier'], (c) =>
    all(c.db, `SELECT o.id, o.status, o.json, o.created_at, l.category, l.kind, o.buyer_tenant_id FROM orders o JOIN listings l ON l.id = o.listing_id
      WHERE o.buyer_tenant_id = ? OR l.tenant_id = ? ORDER BY o.created_at DESC`, c.auth.tenantId, c.auth.tenantId)
      .map((r) => ({ ...r, json: undefined, ...JSON.parse(r.json) })));
}
