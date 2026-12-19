// 65 — Rentals access: the property-management company's own front door
// (Miguel, Dec 17 2026). Modeled on module 43 (the lender door): a property
// management company registers ITSELF here — its own tenant, kind
// 'management', its owner holding the 'manager_owner' role — and lands
// directly in the Rentals desk (/rentals/sign-in → /rentals/desk). It is
// NOT created inside a builder company and gets no builder surface: module
// 63's manager side is what it works, nothing else.
//
// Team seats: the company's owner invites its own people (e.g. five) from
// the desk's Team page. A seat is property management only. One person keeps
// ONE account (accounts.email is unique): a new person gets their account
// under the management company; a person who already has a BuildToKey
// account proves it is theirs with their existing password and the seat is
// added to that same account as a tenant_members row — the claim pattern of
// modules 46/63, one level up (company seat instead of property seat).
//
// Registration grants the platform terms at the door (the registration form
// carries the acceptance), so the desk works at first sign-in — the same
// treatment module 63's invite-accept gives residents and owners.

import { randomBytes } from 'node:crypto';
import { all, one, run, tx } from '../core/db.ts';
import { App, HttpError, bad, forbidden, need, newId, now, requireFields, sha256 } from '../core/http.ts';
import { checkPasswordStrength, createAccount, grantConsent, verifyPassword } from './08-accounts.ts';
import { createSession } from '../core/session.ts';
import { sendEmail } from '../core/notify.ts';

const SEAT_ROLES = ['manager_owner', 'manager_staff'] as const;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

// The company whose team is being worked: the caller's own company unless a
// seated co-owner names the company they hold their seat on. Only a
// management company's owner (home account or seated) runs its team.
function teamTenant(c: any) {
  const want = String(c.body?.tenantId ?? c.url.searchParams.get('tenantId') ?? c.auth.tenantId);
  const t = need(one(c.db, 'SELECT * FROM tenants WHERE id = ?', want), 'Company');
  if (t.kind !== 'management') throw bad('Team seats live on a property-management company');
  if (c.auth.isAdmin) return t;
  if (c.auth.tenantId === want && c.auth.role === 'manager_owner') return t;
  const seat = one(c.db, 'SELECT role FROM tenant_members WHERE tenant_id = ? AND account_id = ?', want, c.auth.accountId);
  if (seat?.role === 'manager_owner') return t;
  throw forbidden();
}

export function mount(app: App) {
  // ---------- property-management self-registration ----------
  app.post('/rentals/register', 'public', async (c) => {
    requireFields(c.body, ['company', 'contactName', 'email', 'phone', 'password']);
    const email = String(c.body.email).toLowerCase().trim();
    if (!EMAIL_RE.test(email)) throw bad('A valid email is required — it is the account’s recovery address');
    const phone = String(c.body.phone).replace(/[\s()\-]/g, '');
    if (!/^\+?\d{7,15}$/.test(phone)) throw bad('A valid phone number is required — it is how text-message recovery reaches you');
    if (c.body.acceptTerms !== true) throw bad('Accept the BuildToKey terms to register — the same platform terms every account accepts');
    if (one(c.db, 'SELECT id FROM accounts WHERE email = ?', email)) {
      throw new HttpError(409, 'That email already has a BuildToKey account — one person keeps one account. Sign in with it; a property-management seat is added to the same account from the company’s Team page.');
    }
    const password = checkPasswordStrength(c.body.password);
    const company = String(c.body.company).slice(0, 160);
    const contactName = String(c.body.contactName).slice(0, 120);
    const out = tx(c.db, () => {
      const tenantId = newId('ten');
      const settings = { pmRegistration: { company, contactName, phone, source: 'self_serve', registeredAt: now() } };
      run(c.db, 'INSERT INTO tenants (id, name, kind, settings_json, created_at) VALUES (?,?,?,?,?)', tenantId, company, 'management', JSON.stringify(settings), now());
      const owner = createAccount(c.db, tenantId, email, contactName, 'manager_owner', phone, password);
      run(c.db, 'INSERT INTO account_phones (account_id, phone, updated_at) VALUES (?,?,?)', owner.id, phone, now());
      grantConsent(c.db, owner.id, tenantId, 'platform_terms');
      return { tenantId, owner };
    });
    // The welcome email carries NO key — the key is shown once, in this
    // response only, exactly like every account creation on the platform.
    const welcome = await sendEmail(c.db, email, 'Your BuildToKey property-management account',
      `Welcome to BuildToKey, ${contactName}.\n\nYour property-management company ${company} is registered. Sign in at https://buildtokey.com/rentals/sign-in with this email and the password you just set — you land in the Rentals desk as its manager, and your team seats are added from the desk's Team page.\n\nYour account key was shown once when you registered — store it. Lost it? Use "Forgot your login?" on the sign-in screen to recover access.\n\nBuildToKey never holds rent or deposits; money moves through your own accounts, recorded on the ledger.`);
    return { tenantId: out.tenantId, account: { id: out.owner.id, email: out.owner.email, role: 'manager_owner' }, apiKey: out.owner.apiKey,
      note: 'Store this key now — it is not shown again.', signIn: '/rentals/sign-in', desk: '/rentals/desk', welcomeEmail: welcome };
  });

  // ---------- the team: members, seats, invites ----------
  app.get('/rentals/team', 'any', (c) => {
    const t = teamTenant(c);
    const home = all(c.db, 'SELECT id, email, name, role, created_at FROM accounts WHERE tenant_id = ? ORDER BY created_at', t.id)
      .map((a) => ({ accountId: a.id, email: a.email, name: a.name, role: a.role, seat: 'company', since: a.created_at }));
    const homeIds = new Set(home.map((m) => m.accountId));
    const seats = all(c.db, `SELECT m.account_id, m.role, m.since, a.email, a.name FROM tenant_members m JOIN accounts a ON a.id = m.account_id WHERE m.tenant_id = ? ORDER BY m.since`, t.id)
      .filter((m) => !homeIds.has(m.account_id))
      .map((m) => ({ accountId: m.account_id, email: m.email, name: m.name, role: m.role, seat: 'invited', since: m.since }));
    const invites = all(c.db, 'SELECT id, email, role, created_at, expires_at FROM team_invites WHERE tenant_id = ? AND accepted_at IS NULL AND expires_at > ? ORDER BY created_at', t.id, now())
      .map((i) => ({ id: i.id, email: i.email, role: i.role, invitedAt: i.created_at, expiresAt: i.expires_at, delivery: teamInviteDelivery(c.db, i.id) }));
    return { tenantId: t.id, company: t.name, members: [...home, ...seats], pendingInvites: invites };
  });

  // Defect #39 (Adriana Ortega, Dec 18 2026): a team invite used to be created
  // and NEVER emailed — the owner was handed a token to pass on herself and
  // had no way to tell whether anything reached the person. Creating an
  // invite now sends the email through core/notify; the delivery result rides
  // back in the response and stays readable on the team list (GET
  // /rentals/team → pendingInvites[].delivery). Honest-delivery rule: with no
  // mail transport configured the mail is queued in the outbox and the owner
  // is told plainly it has NOT left — never reported as sent.
  const teamInviteDelivery = (db: any, inviteId: string) => {
    const r = one(db, "SELECT status, provider, created_at FROM notification_outbox WHERE channel = 'email' AND body LIKE ? ORDER BY created_at DESC", `%Invite reference: ${inviteId}%`);
    return r ? { delivered: r.status === 'sent', status: r.status, provider: r.provider, at: r.created_at } : null;
  };
  const sendTeamInviteEmail = async (db: any, company: string, inv: { id: string; email: string; role: string }, token: string) => {
    const body = `Hello,\n\n${company} has invited you to join its property-management team on BuildToKey Rentals (seat: ${inv.role === 'manager_owner' ? 'co-owner' : 'team member'}).\n\nOpen https://buildtokey.com/rentals/register and paste this invite token in the "Have a team invite?" box:\n\n${token}\n\nYou will set your own password — or, if you already have a BuildToKey account, sign in with its password and the seat is added to that same account (one person keeps one account). The invite expires in 14 days.\n\nInvite reference: ${inv.id}`;
    return sendEmail(db, inv.email, `Your BuildToKey team invitation — ${company}`, body);
  };

  app.post('/rentals/team/invites', 'any', async (c) => {
    const t = teamTenant(c);
    requireFields(c.body, ['email']);
    const email = String(c.body.email).toLowerCase().trim();
    if (!EMAIL_RE.test(email)) throw bad('email is not valid');
    const role = String(c.body.role ?? 'manager_staff');
    if (!(SEAT_ROLES as readonly string[]).includes(role)) throw bad('role is manager_staff or manager_owner');
    const token = 'tinv_' + randomBytes(20).toString('hex');
    const id = newId('tinv');
    run(c.db, 'INSERT INTO team_invites (id, token_hash, tenant_id, email, role, created_at, expires_at) VALUES (?,?,?,?,?,?,?)',
      id, sha256(token), t.id, email, role, now(), new Date(Date.now() + 14 * 864e5).toISOString());
    const delivery = await sendTeamInviteEmail(c.db, t.name, { id, email, role }, token);
    return { token, role, email, delivery, note: delivery.delivered
      ? 'Invitation email sent. They join from the Rentals register page (“Have a team invite?”) and set a password — or sign in with the password of the account they already have.'
      : 'The invite was created but the email has NOT left the platform — no mail transport is configured, so it is queued in the outbox. Send the person the token yourself for now; it is also what the register page asks for.' };
  });

  // Resend a team invite: tokens are stored only as hashes, so a resend
  // rotates the token (the old one stops working) and emails the new one.
  app.post('/rentals/team/invites/:id/resend', 'any', async (c) => {
    const inv = need(one(c.db, 'SELECT * FROM team_invites WHERE id = ?', c.params[0]), 'Invite');
    const t = teamTenant(c);
    if (inv.tenant_id !== t.id) throw new HttpError(404, 'Invite not found');
    if (inv.accepted_at) throw new HttpError(409, 'This invite was already accepted');
    const token = 'tinv_' + randomBytes(20).toString('hex');
    run(c.db, 'UPDATE team_invites SET token_hash = ?, expires_at = ? WHERE id = ?', sha256(token), new Date(Date.now() + 14 * 864e5).toISOString(), inv.id);
    const delivery = await sendTeamInviteEmail(c.db, t.name, inv, token);
    return { token, email: inv.email, role: inv.role, delivery, note: delivery.delivered ? 'Invitation email sent again (new token — the old one no longer works).' : 'Resent, but the email has NOT left the platform — no mail transport is configured, so it is queued in the outbox. Send the person the new token yourself.' };
  });

  // The claim: match-or-create the account by the invite's email, exactly
  // like module 63's property invites — an existing account proves itself
  // with its password and keeps its one record; the seat is added to it.
  app.post('/rentals/team/invites/:token/accept', 'public', (c) => {
    const inv = need(one(c.db, 'SELECT * FROM team_invites WHERE token_hash = ?', sha256(String(c.params[0]))), 'Invite');
    if (inv.accepted_at) throw new HttpError(409, 'This invite was already used');
    if (inv.expires_at < now()) throw new HttpError(410, 'This invite has expired — ask the company to send a new one');
    if (c.body.acceptTerms !== true) throw bad('Accept the BuildToKey terms to join — they are the platform terms every account accepts');
    let acct = one(c.db, 'SELECT * FROM accounts WHERE email = ?', inv.email);
    if (acct) {
      if (!c.body.password || !verifyPassword(String(c.body.password), acct.password_hash)) {
        throw new HttpError(401, 'That email already has a BuildToKey account — enter its password to add this property-management seat to the same account.');
      }
    } else {
      requireFields(c.body, ['name', 'password']);
      const created = createAccount(c.db, inv.tenant_id, inv.email, String(c.body.name).slice(0, 120), inv.role as 'manager_owner' | 'manager_staff', null, checkPasswordStrength(c.body.password));
      acct = one(c.db, 'SELECT * FROM accounts WHERE id = ?', created.id);
    }
    // A seat row is the hat for an account whose home is another company;
    // an account created under this company already carries the role at home.
    if (acct.tenant_id !== inv.tenant_id) {
      run(c.db, 'INSERT OR IGNORE INTO tenant_members (tenant_id, account_id, role, since) VALUES (?,?,?,?)', inv.tenant_id, acct.id, inv.role, now());
    }
    run(c.db, 'UPDATE team_invites SET accepted_at = ? WHERE id = ?', now(), inv.id);
    if (!one(c.db, "SELECT 1 FROM consents WHERE account_id = ? AND consent_key = 'platform_terms' AND revoked_at IS NULL", acct.id)) grantConsent(c.db, acct.id, acct.tenant_id, 'platform_terms');
    const s = createSession(c.db, acct.id);
    return { token: s.token, tenantId: inv.tenant_id, role: inv.role, desk: '/rentals/desk',
      note: 'Seat accepted. Sign in at /rentals/sign-in — the Rentals desk opens on the company’s properties. This seat works in property management only.' };
  });

  // Remove an invited seat (a company account itself is closed by an admin,
  // never from here).
  app.del('/rentals/team/members/:accountId', 'any', (c) => {
    const t = teamTenant(c);
    const r = run(c.db, 'DELETE FROM tenant_members WHERE tenant_id = ? AND account_id = ?', t.id, c.params[0]);
    if (!Number((r as any).changes ?? 0)) throw new HttpError(404, 'No invited seat for that account on this company');
    return { removed: true, tenantId: t.id, accountId: c.params[0] };
  });
}
