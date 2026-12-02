// 08 — Accounts, tenants and roles. API keys are shown once and stored hashed.
// The tenant always comes from the key, never from the request.

import { all, one, run, tx } from '../core/db.ts';
import { App, HttpError, bad, forbidden, need, newApiKey, newId, now, requireFields, sha256, type Role } from '../core/http.ts';
import { CONSENT_KEYS, TERMS_VERSION, TIERS, tierOf, type ConsentKey } from '../core/gates.ts';
import { templateLibrary, templateSchedules } from '../core/templates.ts';

// Every new builder starts with the catalog STRUCTURE and four schedules — no prices, no durations.
export function installTemplates(db: any, tenantId: string) {
  for (const it of templateLibrary()) {
    const { id, category, ...rest } = it;
    run(db, 'INSERT INTO library_items (id, tenant_id, category, json) VALUES (?,?,?,?)', id, tenantId, category, JSON.stringify(rest));
  }
  for (const tpl of templateSchedules()) {
    run(db, 'INSERT INTO schedule_templates (id, tenant_id, json) VALUES (?,?,?)', tpl.id, tenantId, JSON.stringify({ name: tpl.name, tasks: tpl.tasks, preloaded: true }));
  }
}

export function grantConsent(db: any, accountId: string, tenantId: string, key: ConsentKey) {
  run(db, 'INSERT INTO consents (account_id, tenant_id, consent_key, version, granted_at) VALUES (?,?,?,?,?)', accountId, tenantId, key, TERMS_VERSION, now());
}

const ROLES_BY_KIND: Record<string, Role[]> = {
  builder: ['builder_owner', 'builder_staff', 'engineer', 'homeowner'],
  sub: ['sub'], supplier: ['supplier'], manufacturer: ['manufacturer'], lender: ['lender'], vendor: ['vendor'], household: ['homeowner'],
};
export const OWNER_ROLE: Record<string, Role> = { builder: 'builder_owner', sub: 'sub', supplier: 'supplier', manufacturer: 'manufacturer', lender: 'lender', vendor: 'vendor', household: 'homeowner' };

export function createAccount(db: any, tenantId: string, email: string, name: string, role: Role) {
  const key = newApiKey();
  const id = newId('acct');
  if (one(db, 'SELECT 1 FROM accounts WHERE email = ?', email.toLowerCase())) throw bad('Email already has an account');
  run(db, 'INSERT INTO accounts (id, tenant_id, email, name, role, api_key_hash, created_at) VALUES (?,?,?,?,?,?,?)', id, tenantId, email.toLowerCase(), name, role, sha256(key), now());
  return { id, email: email.toLowerCase(), role, apiKey: key, note: 'Store this key now — it is not shown again.' };
}

export function mount(app: App) {
  app.post('/admin/tenants', 'admin', (c) => {
    requireFields(c.body, ['name', 'kind', 'ownerEmail']);
    if (!(c.body.kind in OWNER_ROLE)) throw bad('kind must be builder, sub, supplier, manufacturer, lender or vendor');
    return tx(c.db, () => {
      const id = c.body.id ?? newId('ten');
      const settings = { ...(c.body.settings ?? {}), ...(c.body.kind === 'builder' ? { tier: TIERS.includes(c.body.tier) ? c.body.tier : 'builder' } : {}) };
      run(c.db, 'INSERT INTO tenants (id, name, kind, settings_json, created_at) VALUES (?,?,?,?,?)', id, c.body.name, c.body.kind, JSON.stringify(settings), now());
      if (c.body.kind === 'builder') installTemplates(c.db, id);
      return { tenantId: id, owner: createAccount(c.db, id, c.body.ownerEmail, c.body.ownerName ?? '', OWNER_ROLE[c.body.kind]) };
    });
  });

  // Owners add staff, engineers and homeowner accounts in their own tenant.
  app.post('/accounts', ['builder_owner', 'sub', 'supplier', 'manufacturer', 'lender'], (c) => {
    requireFields(c.body, ['email', 'role']);
    const kind = c.auth.tenantKind;
    if (!ROLES_BY_KIND[kind]?.includes(c.body.role)) throw bad(`A ${kind} tenant cannot create ${c.body.role} accounts`);
    if (c.body.role === 'builder_owner' && c.auth.role !== 'builder_owner') throw forbidden();
    return createAccount(c.db, c.auth.tenantId, c.body.email, c.body.name ?? '', c.body.role);
  });

  // Subscription tier (Builder / Pro / Full). Prices for tiers are Miguel's; checkout connects on his go.
  app.put('/admin/tenants/:id/tier', 'admin', (c) => {
    if (!TIERS.includes(c.body.tier)) throw bad('tier must be builder, pro or full');
    const t = need(one(c.db, "SELECT settings_json FROM tenants WHERE id = ? AND kind = 'builder'", c.params[0]), 'Builder tenant');
    const s = { ...JSON.parse(t.settings_json), tier: c.body.tier };
    run(c.db, 'UPDATE tenants SET settings_json = ? WHERE id = ?', JSON.stringify(s), c.params[0]);
    return { tenantId: c.params[0], tier: c.body.tier };
  });

  // Consent in the code: shown at first use; feature permissions asked when the feature needs them.
  app.get('/consents', 'any', (c) => ({
    termsVersion: TERMS_VERSION,
    available: CONSENT_KEYS,
    mine: all(c.db, 'SELECT consent_key, version, granted_at, revoked_at FROM consents WHERE account_id = ? ORDER BY id', c.auth.accountId),
  }));
  app.post('/consents', 'any', (c) => {
    if (c.auth.isAdmin) throw bad('Consents belong to customer accounts');
    if (!CONSENT_KEYS.includes(c.body.consentKey)) throw bad(`consentKey must be one of ${CONSENT_KEYS.join(', ')}`);
    if (['brain_learning', 'aggregate_data'].includes(c.body.consentKey) && !['builder_owner', 'sub', 'supplier', 'manufacturer', 'vendor'].includes(c.auth.role)) throw forbidden();
    if (c.body.revoke) {
      if (c.body.consentKey === 'platform_terms') throw new HttpError(409, 'To withdraw from the platform terms, close the account');
      run(c.db, 'UPDATE consents SET revoked_at = ? WHERE account_id = ? AND consent_key = ? AND revoked_at IS NULL', now(), c.auth.accountId, c.body.consentKey);
      return { consentKey: c.body.consentKey, revoked: true };
    }
    if (c.body.version !== TERMS_VERSION) throw bad(`Accept the current version: ${TERMS_VERSION}`);
    grantConsent(c.db, c.auth.accountId, c.auth.tenantId, c.body.consentKey);
    return { consentKey: c.body.consentKey, version: TERMS_VERSION, granted: true };
  });

  // The back page: one place with the customer's whole history.
  app.get('/history', 'any', (c) => {
    const a = c.auth;
    const builder = ['builder_owner', 'builder_staff'].includes(a.role);
    return {
      uploads: all(c.db, 'SELECT id, name, sha256, created_at, deleted_at FROM working_files WHERE owner_account_id = ? ORDER BY created_at DESC', a.accountId),
      projects: builder ? all(c.db, 'SELECT id, status, updated_at FROM projects WHERE tenant_id = ? ORDER BY updated_at DESC', a.tenantId) : [],
      approvals: builder ? all(c.db, 'SELECT project_id, total_cents, sha256, approved_at FROM approved_registers WHERE tenant_id = ? ORDER BY approved_at DESC', a.tenantId) : [],
      homes: all(c.db, 'SELECT id, parcel_id, created_at FROM home_records WHERE owner_account_id = ? OR (tenant_id = ? AND ?)', a.accountId, a.tenantId, builder ? 1 : 0),
      orders: all(c.db, 'SELECT o.id, o.status, o.created_at FROM orders o JOIN listings l ON l.id = o.listing_id WHERE o.buyer_tenant_id = ? OR l.tenant_id = ?', a.tenantId, a.tenantId),
      consents: all(c.db, 'SELECT consent_key, version, granted_at, revoked_at FROM consents WHERE account_id = ?', a.accountId),
      tier: a.tenantKind === 'builder' ? tierOf(c.db, a.tenantId) : null,
    };
  });

  app.get('/accounts', ['builder_owner'], (c) => all(c.db, 'SELECT id, email, name, role, created_at FROM accounts WHERE tenant_id = ?', c.auth.tenantId));

  app.get('/me', 'any', (c) => {
    // Issues Box visibility (Miguel, Dec 1 2026): off for the public — platform admin and
    // each builder's owner see it; CP_ISSUES_BOX=public opens it to everyone. Module 38
    // enforces the same rule on its routes (issuesBoxOpenTo).
    if (c.auth.isAdmin) return { role: 'platform_admin', issuesBox: true };
    const a = one(c.db, 'SELECT a.id, a.email, a.name, a.role, t.id AS tenant_id, t.name AS tenant_name, t.kind FROM accounts a JOIN tenants t ON t.id = a.tenant_id WHERE a.id = ?', c.auth.accountId);
    return a ? { ...a, issuesBox: String(process.env.CP_ISSUES_BOX ?? '').trim() === 'public' || a.role === 'builder_owner' } : a;
  });

  // Tenant settings: margin definition, freeboard per municipality, storage plan, manufacturer rules.
  app.put('/settings', ['builder_owner', 'manufacturer'], (c) => {
    const cur = JSON.parse(one(c.db, 'SELECT settings_json FROM tenants WHERE id = ?', c.auth.tenantId).settings_json);
    const allowed = c.auth.role === 'manufacturer'
      ? ['systems', 'dbprCertification', 'maxPanelLengthFt', 'exportFormat', 'referralContractRef']
      : ['margin', 'freeboardFt', 'systemRules', 'permitChecklist', 'pricePerPath', 'packages'];
    const next = { ...cur };
    for (const k of allowed) if (k in c.body) next[k] = c.body[k];
    if (next.margin) {
      const m = next.margin;
      if (m.basis !== null && !['gross_margin', 'markup'].includes(m.basis)) throw bad('margin.basis must be gross_margin, markup or null');
      if (m.mode && !['target', 'floor'].includes(m.mode)) throw bad('margin.mode must be target or floor');
    }
    if ('packages' in c.body) {
      // Named trim packages: the builder chooses how many and what they are called. No prices here —
      // a package total is the sum of the builder's own item prices.
      if (!Array.isArray(next.packages) || next.packages.length > 12) throw bad('packages must be a list (up to 12)');
      const lib = new Set(all(c.db, 'SELECT id FROM library_items WHERE tenant_id = ?', c.auth.tenantId).map((r) => r.id));
      next.packages = next.packages.map((x: any, i: number) => {
        if (!x?.name || !Array.isArray(x.itemIds)) throw bad('Each package needs a name and itemIds');
        const missing = x.itemIds.filter((id: string) => !lib.has(id));
        if (missing.length) throw bad(`Package "${x.name}" has items that are not in your library: ${missing.slice(0, 3).join(', ')}`);
        if ('priceCents' in x) throw bad('A package has no price of its own — its total comes from your item prices');
        return { id: String(x.id ?? `pkg-${i + 1}`).slice(0, 40), name: String(x.name).slice(0, 60), description: String(x.description ?? '').slice(0, 300), itemIds: x.itemIds };
      });
    }
    run(c.db, 'UPDATE tenants SET settings_json = ? WHERE id = ?', JSON.stringify(next), c.auth.tenantId);
    // The builder's margin entry is part of their pricing: every change goes to the append-only history.
    if ('margin' in c.body && JSON.stringify(cur.margin ?? null) !== JSON.stringify(next.margin ?? null)) {
      run(c.db, "INSERT INTO price_history (tenant_id, target_kind, target_id, price_cents, spec_sheet_ref, price_state, action, set_by, set_at) VALUES (?,?,?,?,?,'builder_set','margin_setting',?,?)",
        c.auth.tenantId, 'settings', 'margin', null, JSON.stringify({ from: cur.margin ?? null, to: next.margin ?? null }).slice(0, 500), c.auth.accountId, now());
    }
    return next;
  });
}
