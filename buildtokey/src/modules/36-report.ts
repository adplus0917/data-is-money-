// 36 — The resale report: where the free Home Record pays (the "Carfax" moment).
// The OWNER decides: sharing is off until the owner turns it on (and has the
// home_record_sharing consent on record). A buyer, agent, lender or insurer then buys
// access with the share code the owner gives them. The price is the admin's setting —
// none in code. The report never shows who the owner is; owner-typed entries are marked
// unverified; private documents are never included.

import { one, run } from '../core/db.ts';
import { App, HttpError, bad, need, newId, now, requireFields, sha256 } from '../core/http.ts';
import { hasConsent } from '../core/gates.ts';
import { chargePlatform } from '../core/payments.ts';
import { homeAccess, homeReport } from './19-home-record.ts';
import { maintenanceView } from './32-maintenance.ts';
import { siteConfig } from './28-site.ts';
import { randomBytes } from 'node:crypto';

const BUYER_KINDS = ['buyer', 'agent', 'lender', 'insurer', 'inspector'] as const;

function fullReport(db: any, homeId: string) {
  const home = one(db, 'SELECT id, tenant_id, parcel_id, project_id, owner_account_id, created_at FROM home_records WHERE id = ?', homeId);
  const r = homeReport(db, home);
  const m = maintenanceView(db, home.id, now().slice(0, 10), null);
  const { homeId: _h, parcelId: _p, builtFromProject: _b, ...rest } = r as any;
  return {
    ...rest,
    products: m.products.map((p: any) => ({ category: p.category, name: p.name, installedOn: p.installedOn, life: p.life, maintenanceUpToDate: p.tasks.every((t: any) => !t.overdue) })),
    wearingOut: m.wearingOut.map((w: any) => ({ product: w.product, yearsLeft: w.yearsLeft })),
    generatedAt: now(), note: 'Owner identity is not part of this report. Entries marked unverified were typed by an owner, not confirmed by a builder, inspector or booked company.',
  };
}

export function mount(app: App) {
  app.put('/homes/:id/report-sharing', 'any', (c) => {
    const { home, isOwner } = homeAccess(c.db, c.auth, c.params[0]);
    if (!isOwner) throw new HttpError(403, 'Only the owner shares the report');
    if (c.body.enabled && !hasConsent(c.db, c.auth.accountId, 'home_record_sharing')) throw new HttpError(403, 'consent_required', { consentKey: 'home_record_sharing' });
    const cur = one(c.db, 'SELECT code FROM report_shares WHERE home_id = ?', home.id);
    if (!c.body.enabled) { run(c.db, 'UPDATE report_shares SET enabled = 0 WHERE home_id = ?', home.id); return { enabled: false }; }
    const code = cur?.code ?? randomBytes(6).toString('hex').toUpperCase();
    run(c.db, 'INSERT INTO report_shares (home_id, code, enabled, created_at) VALUES (?,?,1,?) ON CONFLICT(home_id) DO UPDATE SET enabled = 1', home.id, code, now());
    return { enabled: true, shareCode: code, note: 'Give this code to your buyer, agent, lender or insurer. You can turn it off at any time.' };
  });

  app.get('/public/reports/:code', 'public', (c) => {
    const s = one(c.db, 'SELECT home_id FROM report_shares WHERE code = ? AND enabled = 1', String(c.params[0]).toUpperCase());
    if (!s) throw new HttpError(404, 'No shared report with that code');
    const r = homeReport(c.db, one(c.db, 'SELECT * FROM home_records WHERE id = ?', s.home_id));
    const price = siteConfig(c.db).reportPriceCents ?? null;
    return { available: true, events: r.timeline.length, verifiedShare: r.verifiedShare, recordStarted: r.recordStarted, priceCents: price, note: price === null ? 'Report sales open soon' : null };
  });

  app.post('/public/reports/:code/buy', 'public', async (c) => {
    requireFields(c.body, ['email', 'buyerKind']);
    if (!(BUYER_KINDS as readonly string[]).includes(c.body.buyerKind)) throw bad(`buyerKind must be ${BUYER_KINDS.join(', ')}`);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(c.body.email))) throw bad('Enter a valid email');
    const s = one(c.db, 'SELECT home_id FROM report_shares WHERE code = ? AND enabled = 1', String(c.params[0]).toUpperCase());
    if (!s) throw new HttpError(404, 'No shared report with that code');
    const price = siteConfig(c.db).reportPriceCents ?? null;
    const id = newId('rpt');
    const pay = await chargePlatform(c.db, { amountCents: price, refKind: 'resale_report', refId: id, description: 'Home resale report', payerRef: String(c.body.email).toLowerCase() });
    const token = randomBytes(24).toString('hex');
    const days = siteConfig(c.db).reportAccessDays ?? 30;
    run(c.db, 'INSERT INTO report_sales (id, home_id, token_hash, json, expires_at, created_at) VALUES (?,?,?,?,?,?)', id, s.home_id, sha256(token),
      JSON.stringify({ email: String(c.body.email).toLowerCase(), buyerKind: c.body.buyerKind, payment: pay }), new Date(Date.now() + days * 86_400_000).toISOString(), now());
    return { reportId: id, accessToken: token, expiresInDays: days, view: `/api/v1/public/reports/view/${token}` };
  });

  app.get('/public/reports/view/:token', 'public', (c) => {
    const s = one(c.db, 'SELECT home_id, expires_at FROM report_sales WHERE token_hash = ?', sha256(String(c.params[0])));
    if (!s || s.expires_at < now()) throw new HttpError(404, 'This report link is not valid or has expired');
    if (!one(c.db, 'SELECT 1 FROM report_shares WHERE home_id = ? AND enabled = 1', s.home_id)) throw new HttpError(404, 'The owner has stopped sharing this report');
    return fullReport(c.db, s.home_id);
  });

  app.put('/admin/report-pricing', 'admin', (c) => {
    const v = c.body.priceCents;
    if (v !== null && !(Number.isSafeInteger(v) && v > 0)) throw bad('priceCents must be a positive whole number, or null to stop sales');
    const days = c.body.accessDays ?? 30;
    if (!(Number.isInteger(days) && days >= 1 && days <= 365)) throw bad('accessDays must be 1–365');
    const cfg = siteConfig(c.db);
    cfg.reportPriceCents = v; cfg.reportAccessDays = days;
    run(c.db, "INSERT INTO platform_settings (key, json, updated_at) VALUES ('site', ?, ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at", JSON.stringify(cfg), now());
    return { priceCents: v, accessDays: days };
  });
}
