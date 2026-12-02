// 43 — Lender access: the front door of the Lending Hub (Miguel, Dec 2 2026).
//
// Modeled on the journey every top lending platform runs (benchmark: Kiavi,
// Builders Capital, Lima One — see the Dec 1 2026 lender-tab research):
//   programs first → register → receive an account key → sign in → recover
//   access when the key is lost. A lender arriving cold can do all of that
//   here, in the open, without an admin creating their account by hand.
//
// WHAT THIS MODULE IS NOT: it does not open the lender channel. Registration
// creates the lender's platform account and nothing more — every /lend/*
// working route stays behind module 39's channel gate (counsel review +
// Miguel's pilot approval), and this module never touches that flag.
//
// Recovery fits the platform's auth: accounts sign in with an account KEY
// (module 08), so "forgot your login" means a new key is issued. The user
// proves control of the email or phone on file with a one-time 6-digit code
// (hashed, 15-minute life, 5 attempts, single use); verifying rotates the
// key — the old key stops working the moment the new one is issued.
// Delivery is honest (core/notify.ts): a code is only reported sent when a
// transport confirms it; with no transport configured the request is
// recorded and reported as not sent, never dressed up as sent.

import { randomInt } from 'node:crypto';
import { all, one, run, tx } from '../core/db.ts';
import { App, HttpError, bad, need, newApiKey, newId, now, requireFields, sha256 } from '../core/http.ts';
import { checkPasswordStrength, createAccount } from './08-accounts.ts';
import { emailTransportConfigured, sendEmail, sendSms, smsTransportConfigured } from '../core/notify.ts';
import { channelEnabled } from './39-lend.ts';

const CODE_TTL_MS = 15 * 60 * 1000;
const CODE_COOLDOWN_MS = 60 * 1000;
const MAX_ATTEMPTS = 5;

// ---------- the loan-program catalog ----------
// Product types are module 39's own list (PRODUCT_TYPES) and the lender-tab
// spec §2 (Dec 1 2026). Descriptions state what each program IS and how it
// runs on this platform's mechanics (module 39 + the spine rulings). No
// rates, no points, no leverage numbers appear here: each lender sets its
// own pricing on its own products, and the platform never quotes (spec §0.3).
export const LOAN_PROGRAMS = [
  { type: 'ground_up', name: 'Ground-Up Construction', short: 'New construction, financed against a verified project record.',
    what: 'Construction loans for new builds — the platform’s home ground. The application is assembled from the project’s own verified record: the land and its sourced rules, the design, the permit package with its seals, and the priced line-item takeoff. No re-collecting documents the platform already verified.',
    howHere: ['The approved budget locks at closing and draws run against its line items (schedule of values).', 'Draws release only up to independently verified completion — never beyond it.', 'The final 5% of the fundable budget releases only with the Certificate of Occupancy on file.'] },
  { type: 'fix_and_flip', name: 'Fix & Flip', short: 'Purchase plus rehab, drawn as the rehab is verified.',
    what: 'Short-term loans that fund the purchase and the renovation of a property held for resale. Rehab money sits in a construction holdback and is released as work is completed and verified.',
    howHere: ['Rehab draws attach the platform’s evidence pack automatically — GPS-locked photos, 360 walks, invoices, lien waivers.', 'A draw whose evidence passes every check can fund on the verified amount under the lender’s quick-draw setting.'] },
  { type: 'bridge', name: 'Bridge', short: 'Short-term money that carries a project to its next stage.',
    what: 'Interim loans that hold a property or project while the next step — a construction loan, a sale, or a long-term rental loan — is put in place.',
    howHere: ['The project record carries over: land, design and permit history stay attached to the same file when the next loan opens.'] },
  { type: 'build_to_rent', name: 'Build-to-Rent', short: 'Construction that rolls toward a rental hold.',
    what: 'Ground-up construction intended from the start to be kept as a rental — the build loan and the rental exit planned as one file instead of two unrelated loans.',
    howHere: ['At payoff or conversion the sealed loan file joins the home’s lifetime record, so the rental’s history starts with its construction record attached.'] },
  { type: 'dscr', name: 'DSCR Rental', short: 'Long-term rental loans sized on the property’s rent.',
    what: 'Term loans for finished rental property, underwritten on the property’s rental income covering its debt service (the debt-service coverage ratio) rather than the borrower’s personal income.',
    howHere: ['For homes built on the platform, the lender sees the full construction and inspection history behind the finished property — not just the rent roll.'] },
];

// Platform rules a lender reads before registering — all of them are code or
// Miguel's recorded rulings, not marketing copy (module 39 header; spine
// rulings Dec 1 2026; lender-tab spec §0/§4).
export const PLATFORM_RULES = [
  'BuildToKey is the platform, never the lender: you lend your own money, under your own licenses, on your own paper. The platform never quotes a rate, issues a commitment, or holds loan funds.',
  'Your pricing is yours: leverage, rates, points and fees live on your own products, in your name. A product cannot publish without its fee schedule and required-document list.',
  'Leverage steps by the borrower’s verified experience: completed projects on the platform count toward your experience tiers automatically.',
  'A loan’s anchor freezes when the loan is approved and the lot purchase is confirmed; the permit starts Day 0 and locks the permitted square footage draws are measured against.',
  'Change orders need lender approval before the changed work is done — work done first is not drawable.',
  'Every gate override takes a named officer and a written reason, written to the audit log first. The Certificate-of-Occupancy gate cannot be overridden at all.',
];

// The lender journey, in order — the same steps the standalone Lending page
// (module 28, /lending) walks a cold visitor through.
export const LENDER_JOURNEY = ['Read the loan programs', 'Register your lending company', 'Receive your account key (shown once — store it)', 'Sign in and complete your lender profile', 'When the channel opens: publish your products and run your pipeline here'];

const audit = (db: any, actor: string, action: string, entity: string, detail = '') =>
  run(db, 'INSERT INTO lend_audit (at, actor, action, entity, detail) VALUES (?,?,?,?,?)', now(), actor, action, entity, String(detail).slice(0, 1000));

const phoneOf = (db: any, accountId: string) => one(db, 'SELECT phone FROM account_phones WHERE account_id = ?', accountId)?.phone ?? null;
const maskPhone = (p: string) => p.length < 4 ? '•••' : '•••' + p.slice(-4);

export function mount(app: App) {
  // ---------- the programs page data: public, so a cold visitor reads it first ----------
  app.get('/lend/programs', 'public', () => ({
    programs: LOAN_PROGRAMS,
    platformRules: PLATFORM_RULES,
    channelEnabled: channelEnabled(),
    channelNote: channelEnabled()
      ? 'The lender channel is open.'
      : 'Registration, sign-in and account recovery are open now. The lending channel itself — lender workspaces, products and loan pipelines — opens only after counsel clears the channel design and Miguel approves a pilot lender. Registering today puts your account first in line; it does not activate lending.',
    journey: LENDER_JOURNEY,
    recovery: { email: emailTransportConfigured(), sms: smsTransportConfigured() },
  }));

  // ---------- lender self-registration: tenant + owner account + phone on file ----------
  app.post('/lender/register', 'public', (c) => {
    requireFields(c.body, ['legalName', 'contactName', 'email', 'phone']);
    const email = String(c.body.email).toLowerCase().trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw bad('A valid email is required — it is the account’s recovery address');
    const phone = String(c.body.phone).replace(/[\s()\-]/g, '');
    if (!/^\+?\d{7,15}$/.test(phone)) throw bad('A valid phone number is required — it is how text-message recovery reaches you');
    const states = (c.body.states ?? []).map((s: string) => String(s).toUpperCase().slice(0, 2)).filter((s: string) => /^[A-Z]{2}$/.test(s));
    const out = tx(c.db, () => {
      const tenantId = newId('ten');
      const settings = { lenderRegistration: { legalName: String(c.body.legalName).slice(0, 160), contactName: String(c.body.contactName).slice(0, 120), phone, states, source: 'self_serve', registeredAt: now() } };
      run(c.db, 'INSERT INTO tenants (id, name, kind, settings_json, created_at) VALUES (?,?,?,?,?)', tenantId, String(c.body.legalName).slice(0, 160), 'lender', JSON.stringify(settings), now());
      const owner = createAccount(c.db, tenantId, email, String(c.body.contactName).slice(0, 120), 'lender', phone, c.body.password ? checkPasswordStrength(c.body.password) : null);
      run(c.db, 'INSERT INTO account_phones (account_id, phone, updated_at) VALUES (?,?,?)', owner.id, phone, now());
      return { tenantId, owner };
    });
    audit(c.db, email, 'lender.registered', out.tenantId, String(c.body.legalName).slice(0, 160));
    // The welcome email carries NO key — the key is shown once, in this
    // response only, exactly like every account creation on the platform.
    return sendEmail(c.db, email, 'Your BuildToKey lender account',
      `Welcome to BuildToKey, ${String(c.body.contactName)}.\n\nYour lender account for ${String(c.body.legalName)} is created. Sign in at the Lending Hub with the account key shown when you registered — it is shown once, so store it now. Lost it? Use "Forgot your login?" at the Lending Hub sign-in: a one-time code to this email (or by text to the phone you registered) issues a new key.\n\nRegistration creates your account only. The lending channel opens after counsel review and a pilot approval; your lender profile and onboarding continue inside the Lending Hub.`)
      .then((welcome) => ({ tenantId: out.tenantId, account: { id: out.owner.id, email: out.owner.email, role: 'lender' }, apiKey: out.owner.apiKey,
        note: 'Store this key now — it is not shown again.', welcomeEmail: welcome, channelEnabled: channelEnabled() }));
  });

  // ---------- recovery: request a one-time code by email or text ----------
  app.post('/auth/recover/request', 'public', async (c) => {
    requireFields(c.body, ['email', 'channel']);
    const email = String(c.body.email).toLowerCase().trim();
    const channel = c.body.channel === 'sms' ? 'sms' : 'email';
    const acct = one(c.db, 'SELECT id FROM accounts WHERE email = ?', email);
    // The answer never confirms whether the email has an account; the
    // delivery field reports the transport fact only (see notify.ts).
    if (!acct) return { accepted: true, channel, delivery: 'no_match', transportConfigured: channel === 'sms' ? smsTransportConfigured() : emailTransportConfigured() };
    const last = one(c.db, 'SELECT created_at FROM account_recoveries WHERE account_id = ? ORDER BY created_at DESC LIMIT 1', acct.id);
    if (last && Date.now() - Date.parse(last.created_at) < CODE_COOLDOWN_MS) throw new HttpError(429, 'A code was just sent for this account — wait a minute and try again');
    let to = email;
    if (channel === 'sms') {
      const phone = phoneOf(c.db, acct.id);
      if (!phone) throw bad('No phone number is on file for this account — use email recovery, or ask your account admin to add a phone');
      to = phone;
    }
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    run(c.db, 'UPDATE account_recoveries SET used_at = ? WHERE account_id = ? AND used_at IS NULL', now(), acct.id);
    run(c.db, 'INSERT INTO account_recoveries (id, account_id, channel, code_hash, expires_at, created_at) VALUES (?,?,?,?,?,?)',
      newId('rcv'), acct.id, channel, sha256(code), new Date(Date.now() + CODE_TTL_MS).toISOString(), now());
    const body = `Your BuildToKey recovery code is ${code}. It works for 15 minutes and can be used once. Verifying it issues a NEW account key and switches the old one off. If you did not ask for this, ignore this message — your key has not changed.`;
    const d = channel === 'sms' ? await sendSms(c.db, to, body) : await sendEmail(c.db, to, 'Your BuildToKey recovery code', body);
    audit(c.db, email, 'account.recovery_requested', acct.id, `${channel}; delivery ${d.status}`);
    return { accepted: true, channel, delivery: d.status, delivered: d.delivered, transportConfigured: channel === 'sms' ? smsTransportConfigured() : emailTransportConfigured(),
      ...(channel === 'sms' ? { phoneHint: maskPhone(to) } : {}), expiresInMinutes: 15 };
  });

  // ---------- recovery: verify the code, receive a NEW key (the old one dies) ----------
  app.post('/auth/recover/verify', 'public', (c) => {
    requireFields(c.body, ['email', 'code']);
    const email = String(c.body.email).toLowerCase().trim();
    const acct = need(one(c.db, 'SELECT id FROM accounts WHERE email = ?', email), 'Account');
    const r = one(c.db, 'SELECT * FROM account_recoveries WHERE account_id = ? AND used_at IS NULL ORDER BY created_at DESC LIMIT 1', acct.id);
    if (!r) throw bad('No live recovery code for this account — request a new one');
    if (Date.parse(r.expires_at) < Date.now()) { run(c.db, 'UPDATE account_recoveries SET used_at = ? WHERE id = ?', now(), r.id); throw bad('That code has expired — request a new one'); }
    if (r.attempts >= MAX_ATTEMPTS) throw bad('Too many tries on that code — request a new one');
    run(c.db, 'UPDATE account_recoveries SET attempts = attempts + 1 WHERE id = ?', r.id);
    if (sha256(String(c.body.code).trim()) !== r.code_hash) throw bad('That code does not match — check it and try again');
    const key = newApiKey();
    tx(c.db, () => {
      run(c.db, 'UPDATE account_recoveries SET used_at = ? WHERE id = ?', now(), r.id);
      run(c.db, 'UPDATE accounts SET api_key_hash = ? WHERE id = ?', sha256(key), acct.id);
    });
    audit(c.db, email, 'account.key_recovered', acct.id, `via ${r.channel}`);
    return { apiKey: key, note: 'This is your new account key — store it now, it is not shown again. Your old key no longer works.' };
  });

  // Which recovery channels this account can actually use (masked, no secrets).
  app.get('/auth/recover/methods', 'public', (c) => {
    const email = String(c.url.searchParams.get('email') ?? '').toLowerCase().trim();
    const acct = email ? one(c.db, 'SELECT id FROM accounts WHERE email = ?', email) : null;
    const phone = acct ? phoneOf(c.db, acct.id) : null;
    return { email: true, sms: !!phone, phoneHint: phone ? maskPhone(phone) : null, smsTransportConfigured: smsTransportConfigured(), emailTransportConfigured: emailTransportConfigured() };
  });
}
