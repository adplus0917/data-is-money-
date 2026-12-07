import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';

/**
 * Customer sign-in without passwords: the customer types their email, gets a one-time link
 * (valid loginLinkMinutes, usable once), and the link sets a signed session cookie.
 * Only a hash of the link token is stored, so a database leak does not leak working links.
 */

const COOKIE = 'htg_s';

let secret = process.env.SESSION_SECRET ?? '';
if (secret.length < 32) {
  if (process.env.NODE_ENV === 'production') throw new Error('SESSION_SECRET (32+ characters) is required in production');
  secret = randomBytes(32).toString('hex');
  if (process.env.NODE_ENV !== 'test') console.warn('[auth] SESSION_SECRET not set - using a temporary one; customers are signed out on restart.');
}

export const hashToken = (t: string) => createHash('sha256').update(t).digest('hex');
export const newToken = () => randomBytes(32).toString('base64url');

const sign = (v: string) => createHmac('sha256', secret).update(v).digest('base64url');

export function setSession(res: Response, customerId: number, days: number, secure: boolean) {
  const exp = Date.now() + days * 86_400_000;
  const v = `${customerId}.${exp}`;
  res.cookie(COOKIE, `${v}.${sign(v)}`, { httpOnly: true, sameSite: 'lax', secure, maxAge: days * 86_400_000, path: '/' });
}

export function clearSession(res: Response) { res.clearCookie(COOKIE, { path: '/' }); }

function readCookie(req: Request, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
}

export function sessionCustomerId(req: Request): number | undefined {
  const raw = readCookie(req, COOKIE);
  if (!raw) return;
  const [id, exp, sig] = raw.split('.');
  if (!id || !exp || !sig) return;
  const expect = sign(`${id}.${exp}`);
  if (sig.length !== expect.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(expect))) return;
  if (Number(exp) < Date.now()) return;
  const n = Number(id);
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

export function requireCustomer(req: Request, res: Response, next: NextFunction) {
  const id = sessionCustomerId(req);
  if (!id) return res.status(401).json({ error: 'Please sign in' });
  (req as any).customerId = id;
  next();
}

/** Same-origin check for cookie-authenticated writes (blocks cross-site form posts). */
export function sameOrigin(req: Request, res: Response, next: NextFunction) {
  if (req.method === 'GET' || req.method === 'HEAD') return next();
  const origin = req.headers.origin;
  if (origin && new URL(origin).host !== req.headers.host) return res.status(403).json({ error: 'Cross-site request blocked' });
  next();
}
