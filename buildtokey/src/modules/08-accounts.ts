// 08 — Accounts, tenants and roles. API keys are shown once and stored hashed.
// The tenant always comes from the key, never from the request.

import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { all, one, run, tx } from '../core/db.ts';
import { App, HttpError, bad, forbidden, need, newApiKey, newId, now, requireFields, sha256, type Role } from '../core/http.ts';
import { CONSENT_KEYS, TERMS_VERSION, TIERS, tierOf, type ConsentKey } from '../core/gates.ts';
import { templateLibrary, templateSchedules } from '../core/templates.ts';
import { sendSms } from '../core/sms.ts';

// Phone numbers are stored in E.164 form (+1XXXXXXXXXX for US numbers) so
// the sign-in recovery lookup matches however the number was typed.
export function normalizePhone(raw: unknown): string | null {
  const d = String(raw ?? '').replace(/\D/g, '');
  if (d.length === 10) return '+1' + d;
  if (d.length >= 11 && d.length <= 15) return '+' + d;
  return null;
}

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
  management: ['manager_owner', 'manager_staff'],
};
export const OWNER_ROLE: Record<string, Role> = { builder: 'builder_owner', sub: 'sub', supplier: 'supplier', manufacturer: 'manufacturer', lender: 'lender', vendor: 'vendor', household: 'homeowner', management: 'manager_owner' };

// ---------- Passwords (Dec 2 2026: email + password sign-in) ----------
// scrypt with a per-account salt, stored as scrypt:<salt>:<hash> (base64).
// The password is never stored or logged in any other form.
export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  return `scrypt:${salt.toString('base64')}:${scryptSync(password, salt, 64).toString('base64')}`;
}
export function verifyPassword(password: string, stored: string | null | undefined): boolean {
  if (!stored || !stored.startsWith('scrypt:')) return false;
  const [, saltB64, hashB64] = stored.split(':');
  const want = Buffer.from(hashB64 ?? '', 'base64');
  if (!want.length) return false;
  const got = scryptSync(password, Buffer.from(saltB64 ?? '', 'base64'), want.length);
  return timingSafeEqual(got, want);
}
export function checkPasswordStrength(password: unknown): string {
  const pw = String(password ?? '');
  if (pw.length < 10) throw bad('Password must be at least 10 characters');
  return pw;
}

export function createAccount(db: any, tenantId: string, email: string, name: string, role: Role, phone?: string | null, password?: string | null) {
  const key = newApiKey();
  const id = newId('acct');
  if (one(db, 'SELECT 1 FROM accounts WHERE email = ?', email.toLowerCase())) throw bad('Email already has an account');
  run(db, 'INSERT INTO accounts (id, tenant_id, email, phone, name, role, api_key_hash, password_hash, created_at) VALUES (?,?,?,?,?,?,?,?,?)', id, tenantId, email.toLowerCase(), normalizePhone(phone), name, role, sha256(key), password ? hashPassword(password) : null, now());
  return { id, email: email.toLowerCase(), role, apiKey: key, note: 'Store this key now — it is not shown again.' };
}

// Sign-in attempts are rate-limited per source, like the public site doors.
const loginHits = new Map<string, number[]>();
function loginRateLimit(ip: string) {
  const t = Date.now(), list = (loginHits.get(ip) ?? []).filter((x) => t - x < 60_000);
  if (list.length >= 10) throw new HttpError(429, 'Too many sign-in attempts — wait a minute and try again');
  list.push(t); loginHits.set(ip, list);
}

export function mount(app: App) {
  // ---- Sign-in doors (Dec 2 2026, Miguel's order) ----
  // The sign-in screen has TWO doors — "New customer" and "Sign in" — plus a
  // "Forgot your login?" link. Registration used to be admin-only; a new
  // customer now opens their own account here (builder or household — the
  // trade and lender kinds still start through Coastal Pointe). Forgot-login
  // emails a one-time recovery link to the address already on the account
  // (accounts.email is NOT NULL UNIQUE, so every account has one); using it
  // issues a NEW account key and kills the old one in the same step. The mail
  // rides the platform's existing outbox (module 31's queueMessage, loaded
  // lazily to avoid an import cycle): with no email provider connected the
  // message waits in the outbox, exactly like every other platform notice.
  app.post('/auth/register', 'public', (c) => {
    requireFields(c.body, ['name', 'email', 'tenantName', 'kind']);
    if (!['builder', 'household'].includes(c.body.kind)) throw bad('kind must be builder or household — lender and trade accounts start at their own hubs');
    const password = c.body.password ? checkPasswordStrength(c.body.password) : null;
    return tx(c.db, () => {
      const id = newId('ten');
      run(c.db, 'INSERT INTO tenants (id, name, kind, settings_json, created_at) VALUES (?,?,?,?,?)', id, String(c.body.tenantName).slice(0, 120), c.body.kind, JSON.stringify(c.body.kind === 'builder' ? { tier: 'builder' } : {}), now());
      if (c.body.kind === 'builder') installTemplates(c.db, id);
      return { tenantId: id, owner: createAccount(c.db, id, c.body.email, c.body.name, OWNER_ROLE[c.body.kind], c.body.phone, password) };
    });
  });

  // Email + password sign-in (Dec 2 2026, Miguel's order): the back-end
  // sign-in a person expects — email and password, a session that persists,
  // and the user lands inside the platform. The session token authenticates
  // exactly like the account key (core/http.ts) but never rotates it, so a
  // key saved elsewhere keeps working. The account key door stays as the
  // alternative on the same screen.
  app.post('/auth/login', 'public', (c) => {
    loginRateLimit(String(c.headers['x-forwarded-for'] ?? 'local').split(',')[0]);
    requireFields(c.body, ['email', 'password']);
    const email = String(c.body.email).toLowerCase();
    const acct = one(c.db, 'SELECT id, tenant_id, role, password_hash FROM accounts WHERE email = ?', email);
    if (!acct) throw new HttpError(401, 'Email or password does not match an account.');
    if (!acct.password_hash) throw new HttpError(401, 'This account has no password yet — sign in with your account key, or use “Forgot your login?” to recover, then set a password under your account.');
    if (!verifyPassword(String(c.body.password), acct.password_hash)) throw new HttpError(401, 'Email or password does not match an account.');
    const token = newApiKey();
    run(c.db, 'INSERT INTO login_sessions (token_hash, account_id, expires_at, created_at) VALUES (?,?,?,?)', sha256(token), acct.id, new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(), now());
    return { sessionToken: token, email, role: acct.role, tenantId: acct.tenant_id, note: 'Signed in for 30 days on this device.' };
  });

  // Set or change the sign-in password (signed-in accounts; the admin key
  // has no account row and no password — it IS the credential).
  app.post('/auth/set-password', 'any', (c) => {
    if (c.auth.isAdmin) throw bad('The platform admin signs in with the admin key — there is no account password to set');
    const password = checkPasswordStrength(c.body.password);
    run(c.db, 'UPDATE accounts SET password_hash = ? WHERE id = ?', hashPassword(password), c.auth.accountId);
    return { ok: true, note: 'Password set — you can now sign in with your email and password.' };
  });

  // Sign out: the presented session token dies. Account keys are unaffected.
  app.post('/auth/logout', 'any', (c) => {
    const h = String(c.headers.authorization ?? '');
    const token = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
    if (token) run(c.db, 'DELETE FROM login_sessions WHERE token_hash = ?', sha256(token));
    return { ok: true };
  });

  app.post('/auth/forgot-login', 'public', async (c) => {
    // Text-message door (Miguel, Dec 2 2026 — both ways back in, same as he
    // specified for Data Patrimonio): the recovery link also goes by SMS to
    // the phone on the account. The attempt is recorded in the outbox and
    // marked 'sent' ONLY when a provider actually accepted the text — with
    // no SMS provider configured (core/sms.ts) it lands as 'failed' with
    // the reason, and the generic answer below never claims otherwise.
    if (c.body.phone && !c.body.email) {
      const phone = normalizePhone(c.body.phone);
      const acct = phone ? one(c.db, 'SELECT id, tenant_id FROM accounts WHERE phone = ?', phone) : undefined;
      if (acct && phone) {
        const token = newApiKey();
        const tokenId = newId('lrt');
        const base = process.env.CP_PUBLIC_URL ?? 'https://buildtokey.com';
        run(c.db, 'DELETE FROM login_recovery_tokens WHERE account_id = ? AND used_at IS NULL', acct.id);
        run(c.db, 'INSERT INTO login_recovery_tokens (id, account_id, token_hash, expires_at, created_at) VALUES (?,?,?,?,?)', tokenId, acct.id, sha256(token), new Date(Date.now() + 60 * 60 * 1000).toISOString(), now());
        const text = `BuildToKey sign-in recovery: open this link within 60 minutes to get a new account key: ${base}/app#recover=${token} The link works once and your old key stops working.`;
        const { queueMessage } = await import('./31-field.ts');
        queueMessage(c.db, acct.tenant_id, null, 'login_recovery_sms', phone, 'Sign-in recovery text', text, `login-recovery-sms:${tokenId}`);
        const r = await sendSms(phone, text);
        if (r.sent) run(c.db, "UPDATE outbox SET status = 'sent', provider_ref = ?, sent_at = ? WHERE dedupe_key = ?", `sms:${r.reference ?? ''}`, now(), `login-recovery-sms:${tokenId}`);
        else run(c.db, "UPDATE outbox SET status = 'failed', error = ? WHERE dedupe_key = ?", r.reason ?? 'SMS send failed', `login-recovery-sms:${tokenId}`);
      }
      // Same generic answer whether or not the number has an account.
      return { ok: true, note: 'If that number has an account, a recovery text is on its way to it.' };
    }
    requireFields(c.body, ['email']);
    const email = String(c.body.email).toLowerCase();
    const acct = one(c.db, 'SELECT id, tenant_id FROM accounts WHERE email = ?', email);
    if (acct) {
      const token = newApiKey();
      const tokenId = newId('lrt');
      const base = process.env.CP_PUBLIC_URL ?? 'https://buildtokey.com';
      run(c.db, 'DELETE FROM login_recovery_tokens WHERE account_id = ? AND used_at IS NULL', acct.id);
      run(c.db, 'INSERT INTO login_recovery_tokens (id, account_id, token_hash, expires_at, created_at) VALUES (?,?,?,?,?)', tokenId, acct.id, sha256(token), new Date(Date.now() + 60 * 60 * 1000).toISOString(), now());
      const { queueMessage } = await import('./31-field.ts');
      queueMessage(c.db, acct.tenant_id, null, 'login_recovery', email,
        'Your BuildToKey sign-in recovery link',
        `You asked to recover your BuildToKey sign-in.\n\nOpen this link within 60 minutes to get a new account key:\n${base}/app#recover=${token}\n\nThe link works once. When you use it, your old account key stops working and a new one is shown — store it somewhere safe.\n\nIf you did not ask for this, ignore this email; your sign-in does not change.`,
        `login-recovery:${tokenId}`);
    }
    // The same answer whether or not the email has an account — the response
    // never confirms which addresses are registered.
    return { ok: true, note: 'If that email has an account, a recovery link is on its way to it.' };
  });

  app.post('/auth/recover', 'public', (c) => {
    requireFields(c.body, ['token']);
    return tx(c.db, () => {
      const row = need(one(c.db, 'SELECT id, account_id, expires_at, used_at FROM login_recovery_tokens WHERE token_hash = ?', sha256(String(c.body.token))), 'Recovery link');
      if (row.used_at) throw bad('This recovery link was already used — request a new one from the sign-in screen.');
      if (row.expires_at < now()) throw bad('This recovery link has expired — request a new one from the sign-in screen.');
      const key = newApiKey();
      run(c.db, 'UPDATE accounts SET api_key_hash = ? WHERE id = ?', sha256(key), row.account_id);
      run(c.db, 'UPDATE login_recovery_tokens SET used_at = ? WHERE id = ?', now(), row.id);
      const acct = one(c.db, 'SELECT email FROM accounts WHERE id = ?', row.account_id);
      return { apiKey: key, email: acct?.email, note: 'Store this key now — it is not shown again. Your old key no longer works.' };
    });
  });

  app.post('/admin/tenants', 'admin', (c) => {
    requireFields(c.body, ['name', 'kind', 'ownerEmail']);
    if (!(c.body.kind in OWNER_ROLE)) throw bad('kind must be builder, sub, supplier, manufacturer, lender, vendor or management');
    return tx(c.db, () => {
      const id = c.body.id ?? newId('ten');
      const settings = { ...(c.body.settings ?? {}), ...(c.body.kind === 'builder' ? { tier: TIERS.includes(c.body.tier) ? c.body.tier : 'builder' } : {}) };
      run(c.db, 'INSERT INTO tenants (id, name, kind, settings_json, created_at) VALUES (?,?,?,?,?)', id, c.body.name, c.body.kind, JSON.stringify(settings), now());
      if (c.body.kind === 'builder') installTemplates(c.db, id);
      return { tenantId: id, owner: createAccount(c.db, id, c.body.ownerEmail, c.body.ownerName ?? '', OWNER_ROLE[c.body.kind], c.body.ownerPhone) };
    });
  });

  // Owners add staff, engineers and homeowner accounts in their own tenant.
  app.post('/accounts', ['builder_owner', 'sub', 'supplier', 'manufacturer', 'lender', 'manager_owner'], (c) => {
    requireFields(c.body, ['email', 'role']);
    const kind = c.auth.tenantKind;
    if (!ROLES_BY_KIND[kind]?.includes(c.body.role)) throw bad(`A ${kind} tenant cannot create ${c.body.role} accounts`);
    if (c.body.role === 'builder_owner' && c.auth.role !== 'builder_owner') throw forbidden();
    return createAccount(c.db, c.auth.tenantId, c.body.email, c.body.name ?? '', c.body.role, c.body.phone);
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

  // The phone on the account is where the sign-in recovery text goes.
  // Accounts created before the phone field existed have none until the
  // owner adds one here (or re-registers) — the SMS door cannot reach them.
  app.put('/me/phone', 'any', (c) => {
    if (c.auth.isAdmin) throw bad('The platform admin key has no account phone');
    const phone = normalizePhone(c.body.phone);
    if (!phone) throw bad('Enter a valid phone number');
    run(c.db, 'UPDATE accounts SET phone = ? WHERE id = ?', phone, c.auth.accountId);
    return { phone };
  });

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
