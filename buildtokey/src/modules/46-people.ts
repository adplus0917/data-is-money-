// 46 — People: invites, project members, "my projects", inbox.
// (Kit module 43, renumbered in the v8 merge: live main already owns 43.)
//
// Sign-in itself is NOT here: the merge unified on live module 08's sign-in
// (one login, five roles) — this module only sets the first password when an
// invite is accepted, through core/session.ts's adapter over module 08's
// password store, and hands the new member a module-08 session.
//
// Decided by Miguel (2026-12-02):
//   * Subcontractors join BY BUILDER INVITE ONLY. There is no public sub sign-up route.
//   * Homeowners see budget totals; lenders see every line (enforced in 47-portals).
// Lenders are not invited in: they onboard through the lender ladder (39) and see a project once
// they hold an application or loan on it. A lender invite only links an EXISTING lender account.

import { all, one, run, tx } from '../core/db.ts';
import { App, BUILDER_ROLES, HttpError, bad, need, newApiKey, newId, now, requireFields, sha256 } from '../core/http.ts';
import { TERMS_VERSION } from '../core/gates.ts';
import { checkPassword, createSession, setPassword } from '../core/session.ts';
import { projectsFor, requireRole } from '../core/members.ts';
import { emit } from '../core/events.ts';
import { randomBytes } from 'node:crypto';
import { grantConsent } from './08-accounts.ts';

const INVITE_DAYS = 14;
const ROLES = ['homeowner', 'builder', 'sub', 'lender', 'viewer'] as const;
const emailOk = (e: unknown) => typeof e === 'string' && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) && e.length <= 200;

function projectName(db: any, projectId: string) {
  const p = one(db, 'SELECT json FROM projects WHERE id = ?', projectId);
  const j = p ? JSON.parse(p.json) : {};
  // Projects created through the intake carry the name at intake.contact —
  // without this the portal dropdown showed the raw project id (Dec 10 2026).
  return j.name ?? j.contact?.name ?? j.intake?.contact?.name ?? projectId;
}

export function mount(app: App) {
  // ---------- invites (builder → homeowner, sub, staff, viewer; links an existing lender) ----------
  app.post('/projects/:id/invites', 'any', (c) => {
    requireRole(c.db, c.auth, c.params[0], ['builder']);
    requireFields(c.body, ['email', 'role']);
    if (!ROLES.includes(c.body.role)) throw bad(`role must be one of ${ROLES.join(', ')}`);
    if (!emailOk(c.body.email)) throw bad('email is not valid');
    const email = String(c.body.email).toLowerCase();
    if (c.body.role === 'lender') {
      const acct = one(c.db, "SELECT id FROM accounts WHERE email = ? AND role = 'lender'", email);
      if (!acct) throw bad('Lenders join through the lender ladder; this invite only links an existing lender account');
    }
    const token = 'inv_' + randomBytes(20).toString('hex');
    const id = newId('inv');
    const expiresAt = new Date(Date.now() + INVITE_DAYS * 864e5).toISOString();
    run(c.db, 'INSERT INTO invites (id, token_hash, project_id, email, role, company, invited_by, created_at, expires_at) VALUES (?,?,?,?,?,?,?,?,?)',
      id, sha256(token), c.params[0], email, c.body.role, c.body.company ? String(c.body.company).slice(0, 120) : null, c.auth.accountId, now(), expiresAt);
    const tenant = one(c.db, 'SELECT tenant_id FROM projects WHERE id = ?', c.params[0]).tenant_id;
    const base = process.env.CP_PUBLIC_URL ?? 'https://buildtokey.com';
    run(c.db, 'INSERT OR IGNORE INTO outbox (id, tenant_id, project_id, kind, to_addr, subject, body, dedupe_key, status, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      newId('ob'), tenant, c.params[0], 'invite', email, `You're invited to ${projectName(c.db, c.params[0])} on BuildToKey`,
      `Accept your invite: ${base}/app#join=${token}`, `invite:${id}`, 'queued', now());
    emit(c.db, c.params[0], 'member.invited', { inviteId: id, role: c.body.role }, c.auth.accountId, 'people');
    return { inviteId: id, role: c.body.role, email, expiresAt, token, note: 'The token is shown once; it is also in the invite email.' };
  });

  const loadInvite = (db: any, token: string) => {
    const inv = need(one(db, 'SELECT * FROM invites WHERE token_hash = ?', sha256(String(token))), 'Invite');
    if (inv.accepted_at) throw new HttpError(409, 'This invite was already used');
    if (inv.expires_at < now()) throw new HttpError(410, 'This invite has expired — ask the builder for a new one');
    return inv;
  };
  app.get('/invites/:token', 'public', (c) => {
    const inv = loadInvite(c.db, c.params[0]);
    const by = one(c.db, 'SELECT name, email FROM accounts WHERE id = ?', inv.invited_by);
    return { role: inv.role, email: inv.email, company: inv.company, project: projectName(c.db, inv.project_id), invitedBy: by?.name || by?.email, expiresAt: inv.expires_at, termsVersion: TERMS_VERSION };
  });
  app.post('/invites/:token/accept', 'public', (c) => {
    const inv = loadInvite(c.db, c.params[0]);
    if (c.body.acceptTerms !== true) throw bad(`Accept the platform terms (version ${TERMS_VERSION}) to join: acceptTerms: true`);
    return tx(c.db, () => {
      let acct = one(c.db, 'SELECT id, tenant_id, role FROM accounts WHERE email = ?', inv.email);
      if (acct) {
        const signedIn = c.auth.accountId === acct.id;
        if (!signedIn && !checkPassword(c.db, acct.id, c.body.password ?? '')) throw new HttpError(401, 'This email already has an account: sign in, or send its password');
      } else {
        if (inv.role === 'lender') throw bad('Lender accounts are created through the lender ladder');
        requireFields(c.body, ['password']);
        const projectTenant = one(c.db, 'SELECT tenant_id FROM projects WHERE id = ?', inv.project_id).tenant_id;
        let tenantId = projectTenant; let role = 'builder_staff';
        if (inv.role !== 'builder') {
          tenantId = newId('ten');
          const kind = inv.role === 'sub' ? 'sub' : 'household';
          run(c.db, 'INSERT INTO tenants (id, name, kind, settings_json, created_at) VALUES (?,?,?,?,?)', tenantId, inv.company || c.body.name || inv.email, kind, '{}', now());
          role = inv.role === 'sub' ? 'sub' : 'homeowner';
        }
        const id = newId('acct');
        run(c.db, 'INSERT INTO accounts (id, tenant_id, email, name, role, api_key_hash, created_at) VALUES (?,?,?,?,?,?,?)',
          id, tenantId, inv.email, String(c.body.name ?? '').slice(0, 120), role, sha256(newApiKey()), now()); // the API key is never shown: people sign in
        setPassword(c.db, id, c.body.password);
        acct = { id, tenant_id: tenantId, role };
      }
      if (!one(c.db, "SELECT 1 FROM consents WHERE account_id = ? AND consent_key = 'platform_terms' AND revoked_at IS NULL", acct.id)) grantConsent(c.db, acct.id, acct.tenant_id, 'platform_terms');
      run(c.db, `INSERT INTO project_members (project_id, account_id, role, invited_by, since) VALUES (?,?,?,?,?)
        ON CONFLICT(project_id, account_id) DO UPDATE SET role = excluded.role, removed_at = NULL`, inv.project_id, acct.id, inv.role, inv.invited_by, now());
      // The homeowner invite also makes them the Home Record's owner when no owner is set yet.
      if (inv.role === 'homeowner') run(c.db, 'UPDATE home_records SET owner_account_id = ? WHERE project_id = ? AND owner_account_id IS NULL', acct.id, inv.project_id);
      run(c.db, 'UPDATE invites SET accepted_at = ?, accepted_account_id = ? WHERE id = ?', now(), acct.id, inv.id);
      emit(c.db, inv.project_id, 'member.joined', { accountId: acct.id, role: inv.role }, acct.id, 'people');
      const s = createSession(c.db, acct.id);
      return { projectId: inv.project_id, role: inv.role, accountId: acct.id, token: s.token, expiresAt: s.expiresAt };
    });
  });

  // ---------- members ----------
  app.get('/projects/:id/members', 'any', (c) => {
    const me = requireRole(c.db, c.auth, c.params[0]);
    const rows = all(c.db, `SELECT m.account_id, m.role, m.since, a.name, a.email FROM project_members m JOIN accounts a ON a.id = m.account_id
      WHERE m.project_id = ? AND m.removed_at IS NULL ORDER BY m.since`, c.params[0]);
    const full = me === 'builder' || me === 'admin';
    return rows.map((r) => ({ accountId: r.account_id, role: r.role, name: r.name, since: r.since, ...(full ? { email: r.email } : {}) }));
  });
  app.del('/projects/:id/members/:account', 'any', (c) => {
    requireRole(c.db, c.auth, c.params[0], ['builder']);
    const r = run(c.db, 'UPDATE project_members SET removed_at = ? WHERE project_id = ? AND account_id = ? AND removed_at IS NULL', now(), c.params[0], c.params[1]);
    if (!r.changes) throw new HttpError(404, 'Member not found');
    emit(c.db, c.params[0], 'member.removed', { accountId: c.params[1] }, c.auth.accountId, 'people');
    return { removed: true };
  });

  // ---------- me ----------
  app.get('/me/projects', 'any', (c) => projectsFor(c.db, c.auth).map((x) => ({ ...x, name: projectName(c.db, x.projectId) })));
  app.get('/me/inbox', 'any', (c) => {
    const rows = all(c.db, 'SELECT id, project_id, event_id, title, body, created_at, read_at FROM inbox WHERE account_id = ? ORDER BY id DESC LIMIT 200', c.auth.accountId);
    return { unread: rows.filter((r) => !r.read_at).length, items: rows.map((r) => ({ id: r.id, projectId: r.project_id, eventId: r.event_id, title: r.title, body: r.body, at: r.created_at, read: !!r.read_at })) };
  });
  app.post('/me/inbox/read', 'any', (c) => {
    run(c.db, 'UPDATE inbox SET read_at = ? WHERE account_id = ? AND read_at IS NULL', now(), c.auth.accountId);
    return { ok: true };
  });

  // BUILDER_ROLES import kept for parity with other modules' access lists
  void BUILDER_ROLES;
}
