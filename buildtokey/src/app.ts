// Wires all 20 modules into one API.

import { createServer } from 'node:http';
import { mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { openDb } from './core/db.ts';
import { seedSources } from './modules/land-providers/registry.ts';
import { App } from './core/http.ts';
import * as m01 from './modules/01-land.ts';
import * as m02 from './modules/02-lots.ts';
import * as m03 from './modules/03-fit.ts';
import * as m04 from './modules/04-cad.ts';
import * as m05 from './modules/05-register.ts';
import * as m06 from './modules/06-structure.ts';
import * as m07 from './modules/07-approval.ts';
import * as m08 from './modules/08-accounts.ts';
import * as m09 from './modules/09-permit.ts';
import * as m10 from './modules/10-takeoff.ts';
import * as m11 from './modules/11-schedule.ts';
import * as m12 from './modules/12-marketplace.ts';
import * as m13 from './modules/13-helmet.ts';
import * as m14 from './modules/14-manufacturer.ts';
import * as m15 from './modules/15-storage.ts';
import * as m16 from './modules/16-delete.ts';
import * as m17 from './modules/17-warranty.ts';
import * as m18 from './modules/18-warranty-reg.ts';
import * as m19 from './modules/19-home-record.ts';
import * as m20 from './modules/20-brain.ts';
import * as m21 from './modules/21-agent.ts';
import * as m22 from './modules/22-lender.ts';

export const MODULES = [m01, m02, m03, m04, m05, m06, m07, m08, m09, m10, m11, m12, m13, m14, m15, m16, m17, m18, m19, m20, m21, m22];

export function createApp(opts: { dbPath: string; blobDir: string; adminKey: string }) {
  if (!opts.adminKey || opts.adminKey.length < 16) throw new Error('CP_ADMIN_KEY must be set (16+ characters)');
  mkdirSync(opts.blobDir, { recursive: true });
  const db = openDb(opts.dbPath);
  seedSources(db);
  const app = new App(db, opts.blobDir, opts.adminKey);
  app.get('/health', 'public', () => ({ ok: true, modules: MODULES.length }));
  // Register specific paths before parameterized ones that could shadow them.
  m16.mount(app);
  for (const m of MODULES) if (m !== m16) m.mount(app);
  const webPath = fileURLToPath(new URL('./web/index.html', import.meta.url));
  const server = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0];
    if (req.method === 'GET' && (path === '/' || path === '/app' || path === '/index.html')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'x-frame-options': 'DENY', 'content-security-policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'" });
      res.end(readFileSync(webPath));
      return;
    }
    void app.handle(req, res);
  });
  return { app, db, server };
}
