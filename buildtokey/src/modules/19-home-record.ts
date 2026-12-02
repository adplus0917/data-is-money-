// 19 — Home Record ("Carfax for houses"). Born complete at approval; owners,
// builders, inspectors and insurers add events for life; the chain is
// tamper-evident; it belongs to the house and transfers at sale.

import { all, one, run, tx } from '../core/db.ts';
import { App, BUILDER_ROLES, bad, forbidden, need, now, requireFields, sha256, type Auth } from '../core/http.ts';
import { appendHomeEvent, assertTenantHasBlob, observe } from '../core/repo.ts';
import { createAccount } from './08-accounts.ts';

export const OWNER_EVENT_TYPES = ['remodel', 'repaint', 'repair', 'roof', 'flood', 'insurance_claim', 'inspection', 'appliance', 'note'];

export function homeAccess(db: any, auth: Auth, homeId: string) {
  const h = need(one(db, 'SELECT id, tenant_id, parcel_id, project_id, owner_account_id, created_at FROM home_records WHERE id = ?', homeId), 'Home Record');
  const isBuilder = auth.isAdmin || (h.tenant_id === auth.tenantId && ['builder_owner', 'builder_staff'].includes(auth.role));
  const isOwner = h.owner_account_id && h.owner_account_id === auth.accountId;
  if (!auth.isAdmin && !isBuilder && !isOwner) throw forbidden();
  return { home: h, isBuilder, isOwner: !!isOwner };
}

export function verifyChain(db: any, homeId: string) {
  const ev = all(db, 'SELECT id, type, data_json, actor, prev_hash, hash, at FROM home_events WHERE home_id = ? ORDER BY id', homeId);
  let prev: string | null = null;
  for (const e of ev) {
    const expect = sha256(`${prev ?? ''}|${e.type}|${e.data_json}|${e.actor}|${e.at}`);
    if (e.prev_hash !== prev || e.hash !== expect) return { valid: false, brokenAt: e.id, events: ev.length };
    prev = e.hash;
  }
  return { valid: true, events: ev.length, head: prev };
}

const events = (db: any, homeId: string) =>
  all(db, 'SELECT id, type, data_json, actor, verified, hash, at FROM home_events WHERE home_id = ? ORDER BY id', homeId)
    .map((e) => ({ id: e.id, type: e.type, data: JSON.parse(e.data_json), actor: e.actor, verified: !!e.verified, hash: e.hash, at: e.at }));

export function mount(app: App) {
  app.get('/homes', 'any', (c) =>
    c.auth.isAdmin
      ? all(c.db, 'SELECT id, parcel_id, project_id, owner_account_id, created_at FROM home_records ORDER BY created_at DESC LIMIT 200')
      : all(c.db, 'SELECT id, parcel_id, project_id, owner_account_id, created_at FROM home_records WHERE (tenant_id = ? AND ? IN (\'builder_owner\',\'builder_staff\')) OR owner_account_id = ?', c.auth.tenantId, c.auth.role, c.auth.accountId));

  app.get('/homes/:id', 'any', (c) => {
    const { home } = homeAccess(c.db, c.auth, c.params[0]);
    return { home, chain: verifyChain(c.db, home.id), events: events(c.db, home.id) };
  });

  // Builder hands the record to the buyer at closing.
  app.post('/homes/:id/owner', BUILDER_ROLES, (c) => {
    const { home, isBuilder } = homeAccess(c.db, c.auth, c.params[0]);
    if (!isBuilder) throw forbidden();
    // One homeowner entry carries through every plug (Miguel, Dec 2 2026):
    // the buyer may be an account in the builder's tenant OR a front-door
    // household account — a homeowner who entered at the sign-in page's New
    // customer door, in their own household tenant. Either binds; any other
    // tenant's account does not.
    const found = one(c.db, "SELECT id, tenant_id FROM accounts WHERE id = ? AND role = 'homeowner'", c.body.accountId);
    const inHouse = !!found && found.tenant_id === home.tenant_id;
    const frontDoor = !!found && !!one(c.db, "SELECT 1 FROM tenants WHERE id = ? AND kind = 'household'", found.tenant_id);
    const acct = need(inHouse || frontDoor ? found : undefined, 'Homeowner account');
    run(c.db, 'UPDATE home_records SET owner_account_id = ? WHERE id = ?', acct.id, home.id);
    appendHomeEvent(c.db, home.id, 'owner_assigned', { accountId: acct.id }, c.auth.accountId, true);
    return { id: home.id, ownerAccountId: acct.id };
  });

  // Lifetime events. Builder-logged = verified; owner-logged = unverified until documented.
  app.post('/homes/:id/events', 'any', (c) => {
    requireFields(c.body, ['type']);
    const { home, isBuilder } = homeAccess(c.db, c.auth, c.params[0]);
    if (!OWNER_EVENT_TYPES.includes(c.body.type)) throw bad(`type must be one of ${OWNER_EVENT_TYPES.join(', ')}`);
    if (c.body.fileSha256) assertTenantHasBlob(c.db, c.auth.isAdmin ? home.tenant_id : c.auth.tenantId, c.body.fileSha256);
    const ev = appendHomeEvent(c.db, home.id, c.body.type, { summary: String(c.body.summary ?? '').slice(0, 2000), costCents: c.body.costCents ?? null, fileSha256: c.body.fileSha256 ?? null, date: c.body.date ?? null }, c.auth.accountId, isBuilder || c.auth.isAdmin);
    if (['flood', 'roof', 'insurance_claim'].includes(c.body.type)) observe(c.db, c.auth.tenantId, 'home_event', null, { type: c.body.type });
    return ev;
  });

  // Sale: the record goes with the house. Current owner or builder initiates.
  app.post('/homes/:id/transfer', 'any', (c) => {
    requireFields(c.body, ['newOwnerEmail']);
    const { home, isBuilder, isOwner } = homeAccess(c.db, c.auth, c.params[0]);
    if (!isBuilder && !isOwner) throw forbidden();
    return tx(c.db, () => {
      const existing = one(c.db, "SELECT id FROM accounts WHERE email = ? AND role = 'homeowner' AND tenant_id = ?", String(c.body.newOwnerEmail).toLowerCase(), home.tenant_id);
      const created = existing ? null : createAccount(c.db, home.tenant_id, c.body.newOwnerEmail, c.body.newOwnerName ?? '', 'homeowner');
      const toId = existing?.id ?? created!.id;
      run(c.db, 'UPDATE home_records SET owner_account_id = ? WHERE id = ?', toId, home.id);
      appendHomeEvent(c.db, home.id, 'transfer', { fromAccountId: home.owner_account_id, toAccountId: toId, at: now() }, c.auth.accountId, true);
      return { id: home.id, newOwnerAccountId: toId, newOwnerApiKey: created?.apiKey ?? null };
    });
  });

  // Resale report — where the record pays, as with Carfax.
  app.get('/homes/:id/report', 'any', (c) => homeReport(c.db, homeAccess(c.db, c.auth, c.params[0]).home));
}

/** The resale report ("Carfax for the house"). Never carries the owner's identity. */
export function homeReport(db: any, home: any) {
  {
    const ev = events(db, home.id);
    const byType: Record<string, number> = {};
    for (const e of ev) byType[e.type] = (byType[e.type] ?? 0) + 1;
    const origin = ev.find((e) => e.type === 'priced_configuration');
    return {
      homeId: home.id, parcelId: home.parcel_id, builtFromProject: home.project_id, recordStarted: home.created_at,
      chain: verifyChain(db, home.id), claimedExistingHome: !home.project_id,
      bornAtBuild: !!origin, originalTotalCents: origin?.data.register?.totalCents ?? null,
      counts: byType, verifiedShare: ev.length ? Math.round((ev.filter((e) => e.verified).length / ev.length) * 100) : 0,
      alerts: ev.filter((e) => ['flood', 'insurance_claim', 'roof'].includes(e.type)).map((e) => ({ type: e.type, at: e.at, verified: e.verified, summary: e.data.summary })),
      timeline: ev.map((e) => ({ at: e.at, type: e.type, verified: e.verified })),
    };
  }
}
