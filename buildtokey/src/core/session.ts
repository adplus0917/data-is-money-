// People sign-in — UNIFIED with live module 08 (v8 merge, Dec 2 2026).
//
// The merge kit shipped a parallel sign-in (its own credentials + sessions
// tables and cps_ tokens) whose /auth/login and /auth/logout routes collided
// with module 08's. The merge does NOT stack two systems: there is ONE
// sign-in — module 08's. Passwords live in accounts.password_hash (module
// 08's scrypt format) and sessions in login_sessions, resolved by
// core/http.ts exactly like an account key. This file is only the kit
// modules' adapter over that one system: same exported names the kit was
// written against, no second credential store, no second token type.
// API keys stay for machines and integrations.

import { one, run, type DB } from './db.ts';
import { newApiKey, now, sha256 } from './http.ts';
import { checkPasswordStrength, hashPassword, verifyPassword } from '../modules/08-accounts.ts';

const DAYS = 30; // same session lifetime as module 08's sign-in

export function setPassword(db: DB, accountId: string, password: string) {
  const pw = checkPasswordStrength(password); // module 08's rule: at least 10 characters
  run(db, 'UPDATE accounts SET password_hash = ? WHERE id = ?', hashPassword(pw), accountId);
}

export function checkPassword(db: DB, accountId: string, password: string): boolean {
  const a = one(db, 'SELECT password_hash FROM accounts WHERE id = ?', accountId);
  return verifyPassword(typeof password === 'string' ? password : '', a?.password_hash);
}

export function createSession(db: DB, accountId: string): { token: string; expiresAt: string } {
  const token = newApiKey();
  const expiresAt = new Date(Date.now() + DAYS * 864e5).toISOString();
  run(db, 'INSERT INTO login_sessions (token_hash, account_id, expires_at, created_at) VALUES (?,?,?,?)', sha256(token), accountId, expiresAt, now());
  return { token, expiresAt };
}

export function revokeSession(db: DB, token: string) {
  run(db, 'DELETE FROM login_sessions WHERE token_hash = ?', sha256(token));
}
