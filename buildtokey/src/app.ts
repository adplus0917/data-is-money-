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
import * as m23 from './modules/23-proof.ts';
import * as m24 from './modules/24-inspections.ts';
import * as m25 from './modules/25-liens.ts';
import * as m26 from './modules/26-purchasing.ts';
import * as m27 from './modules/27-accounting.ts';
import * as m28 from './modules/28-site.ts';
import { SITE_IMAGES } from './site-images.ts';
import { WALK_IMAGES } from './site-walk-images.ts';
import { HERO_MP4_B64, HERO_POSTER_JPG_B64, HERO_BUILD_MP4_B64 } from './site-video.ts';
import * as m29 from './modules/29-vendors.ts';
import * as m30 from './modules/30-energy.ts';
import * as m31 from './modules/31-field.ts';
import * as m32 from './modules/32-maintenance.ts';
import * as m33 from './modules/33-outdoor.ts';
import * as m34 from './modules/34-free.ts';
import * as m35 from './modules/35-claim.ts';
import * as m36 from './modules/36-report.ts';
import * as m37 from './modules/37-design.ts';
import * as m38 from './modules/38-issues.ts';
import * as m39 from './modules/39-lend.ts';
import * as brain from './brain/routes.ts';
import { seedBrainDefaults } from './brain/team.ts';
import * as m40 from './modules/40-home-intake.ts';
import * as m41 from './modules/41-warranty-service.ts';
import * as m42 from './modules/42-spine.ts';
import * as m43 from './modules/43-lender-access.ts';
import * as m44 from './modules/44-warranty-desk.ts';
import * as m46 from './modules/46-people.ts';
import * as m47 from './modules/47-portals.ts';
import * as m48 from './modules/48-lender-door.ts';
import * as m49 from './modules/49-admin.ts';
import * as m50 from './modules/50-intake.ts';
import * as m51 from './modules/51-workflow.ts';
import * as m52 from './modules/52-walk.ts';
import * as m60 from './modules/60-smart-land-site.ts';
import * as m61 from './modules/61-build-ops.ts';
import * as m62 from './modules/62-build-site.ts';
import * as m63 from './modules/63-rentals.ts';
import * as m64 from './modules/64-rentals-site.ts';
import * as m65 from './modules/65-rentals-access.ts';
import { pump } from './core/events.ts';

// 45 is intentionally absent: it is reserved for the NetSuite CFO plug on its own branch.
// The v8 merge kit's modules landed at 46–52 (kit 43–49 renumbered — live main already owned 43/44).
export const MODULES = [m01, m02, m03, m04, m05, m06, m07, m08, m09, m10, m11, m12, m13, m14, m15, m16, m17, m18, m19, m20, m21, m22, m23, m24, m25, m26, m27, m28, m29, m30, m31, m32, m33, m34, m35, m36, m37, m38, m39, m40, m41, m42, m43, m44, m46, m47, m48, m49, m50, m51, m52, m60, m61, m62, m63, m64, m65];

// Smart Land tile proxy cache (see the /tiles route in createApp).
const tileCache = new Map<string, Buffer>();

export function createApp(opts: { dbPath: string; blobDir: string; adminKey: string }) {
  if (!opts.adminKey || opts.adminKey.length < 16) throw new Error('CP_ADMIN_KEY must be set (16+ characters)');
  mkdirSync(opts.blobDir, { recursive: true });
  const db = openDb(opts.dbPath);
  seedSources(db);
  seedBrainDefaults(db); // Miguel's launch decisions (stall 15, receipts portal) — INSERT OR IGNORE, desk edits survive
  const app = new App(db, opts.blobDir, opts.adminKey);
  app.after.push(pump); // v8: every event fans out to the inboxes of the people who should hear it
  app.get('/health', 'public', () => ({ ok: true, modules: MODULES.length }));
  // Register specific paths before parameterized ones that could shadow them.
  m16.mount(app);
  for (const m of MODULES) if (m !== m16) m.mount(app);
  brain.mount(app); // the Brain's desk: agents, findings, simulations, lessons (/api/v1/admin/brain)
  const webPath = fileURLToPath(new URL('./web/index.html', import.meta.url));
  const server = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0];
    const mode = process.env.CP_SITE_MODE === 'public' ? 'public' : 'private';
    const PAGES: Record<string, m28.SitePage> = { '/': 'home', '/pricing': 'pricing', '/land': 'land', '/design': 'design', '/build': 'build', '/permitting': 'permitting', '/contact': 'contact', '/mission': 'mission', '/locations': 'locations', '/smart-land': 'smartland', '/studio': 'studio', '/lending': 'lending', '/warranty-service': 'warrantyservice', '/cfo': 'cfo', '/home-record': 'homerecord', '/welcome': 'welcomehub', '/platform': 'platform' };
    if (req.method === 'GET' && path === '/accounting') {
      // The old accounting tab page retired the night the CFO standalone
      // shipped (Dec 2 2026): the tab strip points at /cfo now, and this
      // address permanently redirects there so bookmarks land on the books.
      res.writeHead(301, { location: '/cfo' });
      res.end();
      return;
    }
    if (req.method === 'GET' && path === '/warranty') {
      // The old warranty tab page retired the night the Warranty & Service
      // standalone got its working desk (Dec 2 2026): the tab strip points
      // at /warranty-service now, and this address permanently redirects
      // there so bookmarks land on the desk.
      res.writeHead(301, { location: '/warranty-service' });
      res.end();
      return;
    }
    if (req.method === 'GET' && path === '/smart-path') {
      // Smart Path is the public name of the permitting stage: every hub
      // link, the Brain orbit and the journey rails point at /permitting
      // (module 09's desk), and this address permanently redirects there so
      // the Smart Path stop resolves instead of 404ing (Dec 3 2026 sweep).
      res.writeHead(301, { location: '/permitting' });
      res.end();
      return;
    }
    if (req.method === 'GET' && ((path.replace(/\/$/, '') || '/') in m60.LAND_PATHS)) {
      // Smart Land's own pages (module 60 — Miguel's Dec 3 2026 upload, merged
      // from his v8.4 kit): a standalone section with its own top bar, served
      // ahead of the 28-site pages. While the site is private it shows the
      // same locked home page as every other path, unless CP_LAND_PREVIEW=1
      // for the team (the pages themselves carry noindex then). Default off:
      // the switch is Miguel's to turn on. The locked home page does not move.
      const slPath = (path.replace(/\/$/, '') || '/') as keyof typeof m60.LAND_PATHS;
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'x-frame-options': 'DENY', ...(mode === 'private' ? { 'x-robots-tag': 'noindex, nofollow' } : {}), 'content-security-policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self'; connect-src 'self'" });
      res.end(m60.landVisible() ? m60.renderLand(db, m60.LAND_PATHS[slPath]) : m28.renderSite(db, mode, 'home'));
      return;
    }
    // BuildToKey Build: its own pages (private until launch), its sign-in and the signed-in Build desk (module 62, merged from Miguel's v8.5 kit Dec 3 2026 by manual diff).
    const buildPath = path.length > 10 && path.endsWith('/') ? path.slice(0, -1) : path;
    if (req.method === 'GET' && buildPath in m62.BUILD_PATHS) {
      const page = m62.BUILD_PATHS[buildPath];
      const show = m62.ALWAYS_SERVED.includes(page) || m62.buildVisible();
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'x-frame-options': 'DENY', ...(mode === 'private' || m62.ALWAYS_SERVED.includes(page) ? { 'x-robots-tag': 'noindex, nofollow' } : {}), 'content-security-policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'" });
      res.end(show ? m62.renderBuild(page) : m28.renderSite(db, mode, 'home'));
      return;
    }
    // BuildToKey Rentals — Property Management · AI Rentals (modules 63/64, from Miguel's Dec 3 2026
    // rentals package): its own pages, sign-in and signed-in desk, served like the Build section's.
    // While the site is private the public pages show the locked home page unless CP_RENTALS_PREVIEW=1
    // for the team; the sign-in and the desk are always served (never indexed).
    const rentalsPath = path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
    if (req.method === 'GET' && rentalsPath in m64.RENTALS_PATHS) {
      const page = m64.RENTALS_PATHS[rentalsPath];
      const show = m64.RENTALS_ALWAYS.includes(page) || m63.rentalsPublic();
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'x-frame-options': 'DENY', ...(mode === 'private' || m64.RENTALS_ALWAYS.includes(page) ? { 'x-robots-tag': 'noindex, nofollow' } : {}), 'content-security-policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'" });
      res.end(show ? m64.renderRentals(page) : m28.renderSite(db, mode, 'home'));
      return;
    }
    if (req.method === 'GET' && path in PAGES) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'x-frame-options': 'DENY', ...(mode === 'private' ? { 'x-robots-tag': 'noindex, nofollow' } : {}), 'content-security-policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self'; connect-src 'self'" });
      // Lending team-preview switch (one of Miguel's five lending decisions,
      // Dec 3 2026): while the site is private every page stays locked —
      // unless CP_LENDING_PREVIEW=1 is set, in which case /lending alone
      // renders for the team's review. Default off: a private site stays
      // locked until the switch is deliberately set.
      res.end(m28.renderSite(db, mode, mode === 'public' ? PAGES[path] : (path === '/lending' && process.env.CP_LENDING_PREVIEW === '1' ? 'lending' : 'home')));
      return;
    }
    if (req.method === 'GET' && (path === '/app' || path === '/index.html')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'x-frame-options': 'DENY', 'x-robots-tag': 'noindex, nofollow', 'content-security-policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'" });
      res.end(readFileSync(webPath));
      return;
    }
    if (req.method === 'GET' && mode === 'public' && /^\/tiles\/\d{1,2}\/\d+\/\d+\.png$/.test(path)) {
      // Smart Land street-map tiles, proxied through this origin so the
      // site's CSP stays 'self' — the browser never contacts a tile host.
      // OpenStreetMap data © OpenStreetMap contributors (attribution is
      // printed on the map itself). Small in-memory cache; a failed tile
      // answers 404 and the map draws its parcel fabric over the blank.
      const [, , z, x, y] = path.split('/').map((s) => s.replace('.png', ''));
      const zn = Number(z), xn = Number(x), yn = Number(y);
      if (zn > 19 || xn >= 2 ** zn || yn >= 2 ** zn) { res.writeHead(404); res.end(); return; }
      const key = `${zn}/${xn}/${yn}`;
      const hit = tileCache.get(key);
      if (hit) { res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400' }); res.end(hit); return; }
      fetch(`https://tile.openstreetmap.org/${key}.png`, { headers: { 'user-agent': 'BuildToKey/1.0 (https://buildtokey.com)' }, signal: (AbortSignal as any).timeout(10000) })
        .then(async (r) => {
          if (!r.ok) { res.writeHead(404); res.end(); return; }
          const buf = Buffer.from(await r.arrayBuffer());
          if (tileCache.size > 600) tileCache.clear();
          tileCache.set(key, buf);
          res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400' });
          res.end(buf);
        })
        .catch(() => { if (!res.headersSent) { res.writeHead(404); res.end(); } });
      return;
    }
    if (req.method === 'GET' && path.startsWith('/assets/')) {
      // Public site media (home hero video + poster, site photography), served
      // from src/assets. Whitelisted names only — no path traversal, no other files.
      const name = path.slice('/assets/'.length);
      if (/^[a-z0-9][a-z0-9-]*\.(jpg|mp4)$/.test(name)) {
        const isVideo = name.endsWith('.mp4');
        // A real file in src/assets wins when present; otherwise the embedded
        // copy ships in code (site-images.ts / site-video.ts) because the
        // GitHub push route carries UTF-8 text only.
        let buf: Buffer | null = null;
        try { buf = readFileSync(fileURLToPath(new URL(`./assets/${name}`, import.meta.url))); } catch { /* embedded copy below */ }
        if (!buf && isVideo && name === 'hero.mp4') buf = Buffer.from(HERO_MP4_B64, 'base64');
        if (!buf && isVideo && name === 'hero-build.mp4') buf = Buffer.from(HERO_BUILD_MP4_B64, 'base64');
        if (!buf && name === 'hero-poster.jpg') buf = Buffer.from(HERO_POSTER_JPG_B64, 'base64');
        if (!buf && SITE_IMAGES[name]) buf = Buffer.from(SITE_IMAGES[name], 'base64');
        if (!buf && WALK_IMAGES[name]) buf = Buffer.from(WALK_IMAGES[name], 'base64');
        if (buf) {
          if (isVideo) {
            // Range support so browsers can stream/seek the hero.
            const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
            if (range && (range[1] || range[2])) {
              const start = range[1] ? Number(range[1]) : 0;
              const end = range[2] ? Math.min(Number(range[2]), buf.length - 1) : buf.length - 1;
              res.writeHead(206, { 'content-type': 'video/mp4', 'content-range': `bytes ${start}-${end}/${buf.length}`, 'accept-ranges': 'bytes', 'content-length': end - start + 1, 'cache-control': 'public, max-age=86400' });
              res.end(buf.subarray(start, end + 1));
              return;
            }
            res.writeHead(200, { 'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'cache-control': 'public, max-age=86400' });
            res.end(buf);
            return;
          }
          res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'public, max-age=86400' });
          res.end(buf);
          return;
        }
      }
    }
    if (req.method === 'GET' && path === '/robots.txt') {
      // Public mode: the landing + pricing pages are indexable; the app and
      // the API stay out of the index. Private mode: nothing is indexable.
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(mode === 'public'
        ? 'User-agent: *\nAllow: /\nDisallow: /app\nDisallow: /index.html\nDisallow: /api/\n\nSitemap: https://buildtokey.com/sitemap.xml\n'
        : 'User-agent: *\nDisallow: /\n');
      return;
    }
    if (req.method === 'GET' && path === '/sitemap.xml') {
      res.writeHead(200, { 'content-type': 'application/xml; charset=utf-8' });
      res.end('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
        + '<url><loc>https://buildtokey.com/</loc></url>\n'
        + '<url><loc>https://buildtokey.com/pricing</loc></url>\n'
        + '<url><loc>https://buildtokey.com/smart-land</loc></url>\n'
        + '<url><loc>https://buildtokey.com/studio</loc></url>\n'
        + '<url><loc>https://buildtokey.com/build</loc></url>\n'
        + '<url><loc>https://buildtokey.com/cfo</loc></url>\n'
        + '<url><loc>https://buildtokey.com/lending</loc></url>\n'
        + '<url><loc>https://buildtokey.com/warranty-service</loc></url>\n'
        + '<url><loc>https://buildtokey.com/welcome</loc></url>\n'
        + '<url><loc>https://buildtokey.com/permitting</loc></url>\n'
        + '<url><loc>https://buildtokey.com/home-record</loc></url>\n'
        + '<url><loc>https://buildtokey.com/platform</loc></url>\n'
        + '</urlset>\n');
      return;
    }
    void app.handle(req, res);
  });
  return { app, db, server };
}
