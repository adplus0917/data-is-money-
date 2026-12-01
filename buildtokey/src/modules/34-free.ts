// 34 — The free door: self-serve signup, free-tier limits, and data export.
//
// Strategy (Miguel, Nov 30): give the platform away to homeowners / owner-builders and small
// builders so the users and the house data come to us; earn from the vendors who plug in
// (royalty at the click), manufacturer rebates, and the paid builder tiers.
//
// Trust is what makes people hand over their house data, so:
//   * terms are accepted in the signup call itself (no account without consent on record);
//   * aggregate (de-identified) data use is a SEPARATE opt-in (consent key aggregate_data);
//   * every customer can export everything they put in, any time (GET /export);
//   * limits (projects, storage) are admin settings, not code.

import { all, one, run, tx } from '../core/db.ts';
import { App, HttpError, bad, newId, now, requireFields, sha256 } from '../core/http.ts';
import { TERMS_VERSION } from '../core/gates.ts';
import { createAccount, grantConsent, installTemplates } from './08-accounts.ts';
import { siteConfig } from './28-site.ts';
import { queueMessage } from './31-field.ts';
import { randomBytes } from 'node:crypto';

const hits = new Map<string, number[]>();
function rateLimit(ip: string) {
  const t = Date.now(), list = (hits.get(ip) ?? []).filter((x) => t - x < 3_600_000);
  if (list.length >= 10) throw new HttpError(429, 'Too many sign-ups from here — try again later');
  list.push(t); hits.set(ip, list);
}

export function assertFreeLimit(db: any, tenantId: string) {
  const s = JSON.parse(one(db, 'SELECT settings_json FROM tenants WHERE id = ?', tenantId)?.settings_json ?? '{}');
  if (s.tier !== 'free') return;
  if (!s.ownerBuilder) return; // professional builders may design freely; signing a client is paid (gate on /approve)
  const limit = siteConfig(db).free?.projectLimit ?? null;
  if (limit === null) return;
  const n = one(db, 'SELECT COUNT(*) AS n FROM projects WHERE tenant_id = ? AND parent_id IS NULL', tenantId).n;
  if (n >= limit) throw new HttpError(402, `The free plan includes ${limit} project${limit === 1 ? '' : 's'} — upgrade to add more`, { tier: 'free', limit });
}

const KINDS: Record<string, { tenantKind: string; label: string }> = {
  homeowner: { tenantKind: 'household', label: 'I own a home (claim it, keep its record)' },
  owner_builder: { tenantKind: 'builder', label: 'Homeowner building my own house' },
  builder: { tenantKind: 'builder', label: 'Builder' },
  vendor: { tenantKind: 'vendor', label: 'Engineer, permit filer, inspector or service company' },
  manufacturer: { tenantKind: 'manufacturer', label: 'Manufacturer' },
};

export function mount(app: App) {
  app.post('/public/signup', 'public', (c) => {
    const cfg = siteConfig(c.db);
    if (!cfg.free?.signupOpen) throw new HttpError(403, 'Sign-ups are by invitation right now');
    rateLimit(String(c.headers['x-forwarded-for'] ?? 'local').split(',')[0]);
    requireFields(c.body, ['kind', 'name', 'email', 'acceptTerms']);
    const k = KINDS[c.body.kind];
    if (!k) throw bad(`kind must be ${Object.keys(KINDS).join(', ')}`);
    if (c.body.kind === 'owner_builder' && c.body.ownerBuilderAttestation !== true) throw bad('Owner-builders confirm they are building their own home on land they own (ownerBuilderAttestation: true)');
    if (c.body.acceptTerms !== TERMS_VERSION) throw bad(`Accept the current terms (${TERMS_VERSION}) to create an account`);
    const email = String(c.body.email).trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw bad('Enter a valid email');
    if (one(c.db, 'SELECT 1 FROM accounts WHERE email = ?', email)) throw bad('That email already has an account — sign in instead');
    const company = String(c.body.company ?? '').trim().slice(0, 120) || String(c.body.name).slice(0, 120);
    return tx(c.db, () => {
      const tenantId = newId('t');
      const settings = k.tenantKind === 'builder' ? { tier: 'free', ownerBuilder: c.body.kind === 'owner_builder', ...(c.body.kind === 'owner_builder' ? { ownerBuilderAttestation: { at: now(), text: 'Building my own home on land I own' } } : {}), signup: { at: now(), kind: c.body.kind } } : { signup: { at: now(), kind: c.body.kind } };
      run(c.db, 'INSERT INTO tenants (id, name, kind, settings_json, created_at) VALUES (?,?,?,?,?)', tenantId, company, k.tenantKind, JSON.stringify(settings), now());
      if (k.tenantKind === 'builder') installTemplates(c.db, tenantId);
      const role = k.tenantKind === 'builder' ? 'builder_owner' : k.tenantKind === 'vendor' ? 'vendor' : k.tenantKind === 'household' ? 'homeowner' : 'manufacturer';
      const acct = createAccount(c.db, tenantId, email, String(c.body.name).slice(0, 120), role as any);
      grantConsent(c.db, acct.id, tenantId, 'platform_terms');
      if (c.body.aggregateData === true) grantConsent(c.db, acct.id, tenantId, 'aggregate_data');
      const token = randomBytes(24).toString('hex');
      run(c.db, 'INSERT INTO email_verifications (token_hash, account_id, created_at) VALUES (?,?,?)', sha256(token), acct.id, now());
      queueMessage(c.db, tenantId, null, 'verify_email', email, 'Confirm your email', `Welcome to ${cfg.brand}. Confirm your email with this code: ${token}`, `verify:${acct.id}`);
      return { tenantId, account: { id: acct.id, email, role }, apiKey: acct.apiKey, tier: k.tenantKind === 'builder' ? 'free' : null,
        next: 'Store your key — it is shown once. We sent a code to confirm your email.' };
    });
  });

  app.post('/public/verify-email', 'public', (c) => {
    requireFields(c.body, ['token']);
    const r = one(c.db, 'SELECT account_id, verified_at FROM email_verifications WHERE token_hash = ?', sha256(String(c.body.token)));
    if (!r) throw bad('That code is not valid');
    if (!r.verified_at) run(c.db, 'UPDATE email_verifications SET verified_at = ? WHERE token_hash = ?', now(), sha256(String(c.body.token)));
    return { verified: true };
  });

  app.put('/admin/free', 'admin', (c) => {
    const cfg = siteConfig(c.db);
    const lim = c.body.projectLimit;
    if (lim !== undefined && lim !== null && !(Number.isInteger(lim) && lim >= 0)) throw bad('projectLimit must be a whole number or null');
    cfg.free = { signupOpen: c.body.signupOpen ?? cfg.free?.signupOpen ?? false, projectLimit: lim === undefined ? cfg.free?.projectLimit ?? null : lim };
    run(c.db, "INSERT INTO platform_settings (key, json, updated_at) VALUES ('site', ?, ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at", JSON.stringify(cfg), now());
    return cfg.free;
  });

  // Growth numbers for the admin: who signed up, how many projects and home records exist.
  app.get('/admin/growth', 'admin', (c) => ({
    tenantsByKind: Object.fromEntries(all(c.db, 'SELECT kind, COUNT(*) AS n FROM tenants GROUP BY kind').map((r) => [r.kind, Number(r.n)])),
    builderTiers: Object.fromEntries(all(c.db, "SELECT json_extract(settings_json, '$.tier') AS t, COUNT(*) AS n FROM tenants WHERE kind = 'builder' GROUP BY t").map((r) => [r.t ?? 'builder', Number(r.n)])),
    projects: one(c.db, 'SELECT COUNT(*) AS n FROM projects').n, homeRecords: one(c.db, 'SELECT COUNT(*) AS n FROM home_records').n,
    verifiedEmails: one(c.db, 'SELECT COUNT(*) AS n FROM email_verifications WHERE verified_at IS NOT NULL').n,
    aggregateDataOptIns: one(c.db, "SELECT COUNT(DISTINCT tenant_id) AS n FROM consents WHERE consent_key = 'aggregate_data' AND revoked_at IS NULL").n,
  }));

  // Everything a customer put in, any time. Homeowners get their homes; a company owner gets the company's data.
  app.get('/export', 'any', (c) => {
    if (c.auth.isAdmin) throw bad('Export belongs to a customer account');
    const t = c.auth.tenantId;
    const parse = (rows: any[], k = 'json') => rows.map((r) => ({ ...r, [k]: r[k] ? JSON.parse(r[k]) : null }));
    if (c.auth.role === 'homeowner') {
      const homes = all(c.db, 'SELECT id, parcel_id, project_id, created_at FROM home_records WHERE owner_account_id = ?', c.auth.accountId);
      return { exportedAt: now(), account: c.auth.accountId, homes: homes.map((h) => ({ ...h,
        events: parse(all(c.db, 'SELECT type, data_json, verified, at, hash FROM home_events WHERE home_id = ? ORDER BY id', h.id), 'data_json'),
        products: parse(all(c.db, 'SELECT id, json FROM home_products WHERE home_id = ?', h.id)),
        maintenance: parse(all(c.db, 'SELECT task, done_on, json FROM maintenance_log WHERE home_id = ?', h.id)) })) };
    }
    if (!['builder_owner', 'vendor', 'manufacturer', 'sub', 'supplier', 'lender'].includes(c.auth.role)) throw new HttpError(403, 'The account owner exports the company’s data');
    return {
      exportedAt: now(), tenantId: t,
      tenant: one(c.db, 'SELECT id, name, kind, created_at FROM tenants WHERE id = ?', t),
      accounts: all(c.db, 'SELECT id, email, name, role, created_at FROM accounts WHERE tenant_id = ?', t),
      projects: parse(all(c.db, 'SELECT id, status, json, updated_at FROM projects WHERE tenant_id = ?', t)),
      library: parse(all(c.db, 'SELECT id, category, json, price_cents, spec_sheet_ref, price_state FROM library_items WHERE tenant_id = ?', t)),
      priceHistory: all(c.db, 'SELECT * FROM price_history WHERE tenant_id = ?', t),
      homeRecords: all(c.db, 'SELECT id, project_id, parcel_id, created_at FROM home_records WHERE tenant_id = ?', t),
      files: all(c.db, 'SELECT sha256, bytes, content_type, created_at FROM storage_objects WHERE tenant_id = ?', t),
      bookings: parse(all(c.db, 'SELECT id, service, status, json FROM bookings WHERE buyer_tenant_id = ? OR vendor_tenant_id = ?', t, t)),
      products: parse(all(c.db, 'SELECT id, category, json FROM products WHERE tenant_id = ?', t)),
    };
  });
}
