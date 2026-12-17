// Minimal router with tenant-scoped auth. Tenant always comes from the API key,
// never from the request body.

import type { IncomingMessage, ServerResponse } from 'node:http';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { one, type DB } from './db.ts';
import { gate } from './gates.ts';

export type Role = 'builder_owner' | 'builder_staff' | 'engineer' | 'homeowner' | 'sub' | 'supplier' | 'manufacturer' | 'lender' | 'vendor' | 'manager_owner' | 'manager_staff';
export const BUILDER_ROLES: Role[] = ['builder_owner', 'builder_staff'];
// Property management (module 65, Dec 17 2026): a management company's owner
// and its team seats. Manager-side in Rentals (module 63) and nowhere else.
export const MANAGER_ROLES: Role[] = ['manager_owner', 'manager_staff'];

export interface Auth {
  isAdmin: boolean;
  accountId: string;
  tenantId: string;
  tenantKind: string;
  role: Role | 'platform_admin';
}

export interface Ctx {
  db: DB;
  blobDir: string;
  url: URL;
  params: string[];
  body: any;
  raw: Buffer | null;
  auth: Auth;
  headers: IncomingMessage['headers'];
}

export type Access = 'public' | 'admin' | 'any' | Role[];
type Handler = (c: Ctx) => unknown | Promise<unknown>;

export class HttpError extends Error {
  status: number;
  extra?: unknown;
  constructor(status: number, msg: string, extra?: unknown) { super(msg); this.status = status; this.extra = extra; }
}

export const bad = (msg: string) => new HttpError(400, msg);
export const notFound = (what: string) => new HttpError(404, `${what} not found`);
export const forbidden = () => new HttpError(403, 'Not allowed for this account');

export const newId = (prefix: string) => `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
export const newApiKey = () => 'cpk_' + randomBytes(24).toString('hex');
export const sha256 = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
export const now = () => new Date().toISOString();

export function need<T>(v: T, what: string): NonNullable<T> {
  if (v === undefined || v === null) throw notFound(what);
  return v as NonNullable<T>;
}

export function requireFields(body: any, fields: string[]) {
  if (!body || typeof body !== 'object') throw bad('JSON body required');
  const missing = fields.filter((f) => body[f] === undefined || body[f] === null || body[f] === '');
  if (missing.length) throw bad(`Missing: ${missing.join(', ')}`);
}

export function cents(v: unknown, field: string): number {
  if (!Number.isSafeInteger(v) || (v as number) < 0) throw bad(`${field} must be non-negative integer cents`);
  return v as number;
}

export class App {
  routes: Array<{ method: string; re: RegExp; access: Access; h: Handler }> = [];
  db: DB;
  blobDir: string;
  adminKey: string;
  /** Run after every successful request (v8: event fan-out to inboxes). Failures never fail the request. */
  after: Array<(db: DB) => void> = [];

  constructor(db: DB, blobDir: string, adminKey: string) { this.db = db; this.blobDir = blobDir; this.adminKey = adminKey; }

  on(method: string, path: string, access: Access, h: Handler) {
    this.routes.push({ method, re: new RegExp('^/api/v1' + path.replace(/:\w+/g, '([^/]+)') + '$'), access, h });
  }
  get(p: string, a: Access, h: Handler) { this.on('GET', p, a, h); }
  post(p: string, a: Access, h: Handler) { this.on('POST', p, a, h); }
  put(p: string, a: Access, h: Handler) { this.on('PUT', p, a, h); }
  del(p: string, a: Access, h: Handler) { this.on('DELETE', p, a, h); }

  authenticate(req: IncomingMessage): Auth | null {
    const h = req.headers.authorization ?? '';
    const key = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
    if (!key) return null;
    if (key === this.adminKey) return { isAdmin: true, accountId: 'platform', tenantId: '', tenantKind: 'platform', role: 'platform_admin' };
    const row = one(this.db, `SELECT a.id, a.tenant_id, a.role, t.kind FROM accounts a JOIN tenants t ON t.id = a.tenant_id WHERE a.api_key_hash = ?`, sha256(key));
    if (row) return { isAdmin: false, accountId: row.id, tenantId: row.tenant_id, tenantKind: row.kind, role: row.role };
    // Email + password sign-in sessions (module 08): the bearer is a session
    // token, not the account key — same identity, resolved from its hash.
    const sess = one(this.db, `SELECT s.account_id, a.tenant_id, a.role, t.kind FROM login_sessions s JOIN accounts a ON a.id = s.account_id JOIN tenants t ON t.id = a.tenant_id WHERE s.token_hash = ? AND s.expires_at > ?`, sha256(key), new Date().toISOString());
    if (!sess) return null;
    return { isAdmin: false, accountId: sess.account_id, tenantId: sess.tenant_id, tenantKind: sess.kind, role: sess.role };
  }

  async handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://x');
    try {
      const route = this.routes.find((r) => r.method === req.method && r.re.test(url.pathname));
      if (!route) throw new HttpError(404, 'Not found');
      const auth = this.authenticate(req);
      if (route.access !== 'public') {
        if (!auth) throw new HttpError(401, 'API key required (Authorization: Bearer ...)');
        if (route.access === 'admin' && !auth.isAdmin) throw forbidden();
        if (Array.isArray(route.access) && !auth.isAdmin && !route.access.includes(auth.role as Role)) throw forbidden();
        gate(this.db, auth, url.pathname);
      }
      const chunks: Buffer[] = [];
      if (req.method !== 'GET') for await (const c of req) chunks.push(c as Buffer);
      const buf = Buffer.concat(chunks);
      const isJson = (req.headers['content-type'] ?? '').includes('json') || (buf.length && !req.headers['content-type']);
      let body: any = {};
      let raw: Buffer | null = null;
      if (buf.length) {
        if (isJson) {
          try { body = JSON.parse(buf.toString('utf8')); } catch { throw bad('Invalid JSON'); }
        } else raw = buf;
      }
      const out = await route.h({
        db: this.db, blobDir: this.blobDir, url, params: url.pathname.match(route.re)!.slice(1).map(decodeURIComponent),
        body, raw, auth: auth ?? { isAdmin: false, accountId: '', tenantId: '', tenantKind: '', role: 'homeowner' }, headers: req.headers,
      });
      if (out instanceof RawResponse) {
        res.writeHead(200, { 'content-type': out.contentType });
        res.end(out.body);
      } else send(res, req.method === 'POST' ? 201 : 200, out ?? { ok: true });
      for (const f of this.after) { try { f(this.db); } catch (e) { if (process.env.CP_DEBUG) console.error(e); } }
    } catch (e: any) {
      if (e instanceof HttpError) send(res, e.status, { error: e.message, ...(e.extra ? { details: e.extra } : {}) });
      else if (typeof e?.message === 'string' && /^(R\d|Delete rule|Home Record|price history|consent history|Photo lock|Ledger|Inspection gate)/.test(e.message)) send(res, 409, { error: e.message });
      else if (Array.isArray(e?.problems)) send(res, 422, { error: 'approval_blocked', problems: e.problems });
      else if (typeof e?.message === 'string' && e.message.includes('constraint failed')) send(res, 409, { error: e.message });
      else { send(res, 500, { error: 'internal error' }); if (process.env.CP_DEBUG) console.error(e); }
    }
  }
}

export class RawResponse {
  contentType: string;
  body: string | Buffer;
  constructor(contentType: string, body: string | Buffer) { this.contentType = contentType; this.body = body; }
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body, null, 2));
}

export const isBuilder = (a: Auth) => a.isAdmin || BUILDER_ROLES.includes(a.role as Role);
