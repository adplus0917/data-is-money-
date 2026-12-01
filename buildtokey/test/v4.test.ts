// v4: upgrading the live v1 database, claim your home, the paid resale report,
// the Brain write guard, the vendor desk, and the Full tier held back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { seedDemo } from '../src/demo.ts';
import { setLandFetch } from '../src/modules/land-providers/registry.ts';
import { setPaymentProvider } from '../src/core/payments.ts';
import { observe } from '../src/core/repo.ts';

const ADMIN = 'test-admin-key-0123456789';
const V = '2026-11-29';
const RING = [[-82.6, 28.1], [-82.5995, 28.1], [-82.5995, 28.1005], [-82.6, 28.1005], [-82.6, 28.1]];

test('migration: a database made by v1 upgrades in place — rows kept, new rules in force', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cph-mig-'));
  const path = join(dir, 'cph.db');
  // The v1 shapes of the three tables whose rules changed, with data in them.
  const old = new DatabaseSync(path);
  old.exec(`PRAGMA foreign_keys = ON;
    CREATE TABLE tenants (id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('builder','sub','supplier','manufacturer','lender')), settings_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL);
    CREATE TABLE accounts (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), email TEXT NOT NULL UNIQUE, name TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL CHECK (role IN ('builder_owner','builder_staff','engineer','homeowner','sub','supplier','manufacturer','lender')), api_key_hash TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL);
    CREATE TABLE home_records (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, parcel_id TEXT NOT NULL, project_id TEXT NOT NULL UNIQUE, owner_account_id TEXT, created_at TEXT NOT NULL);
    INSERT INTO tenants VALUES ('t1','Old Builder','builder','{"tier":"full"}','2026-11-01');
    INSERT INTO accounts VALUES ('a1','t1','o@old.demo','','builder_owner','hash1','2026-11-01');
    INSERT INTO home_records VALUES ('h1','t1','p-a','proj1',NULL,'2026-11-02');`);
  old.close();
  const a = createApp({ dbPath: path, blobDir: join(dir, 'blobs'), adminKey: ADMIN });
  try {
    const db = a.db;
    assert.equal((db.prepare('SELECT name FROM tenants WHERE id = ?').get('t1') as any).name, 'Old Builder', 'rows kept');
    assert.equal((db.prepare('SELECT email FROM accounts WHERE id = ?').get('a1') as any).email, 'o@old.demo');
    db.prepare("INSERT INTO tenants (id, name, kind, settings_json, created_at) VALUES ('v1','Vendor','vendor','{}','now')").run();
    db.prepare("INSERT INTO home_records (id, tenant_id, parcel_id, project_id, owner_account_id, created_at) VALUES ('h2','t1','fl-x-1',NULL,NULL,'now')").run();
    assert.throws(() => db.prepare("INSERT INTO accounts (id, tenant_id, email, role, api_key_hash, created_at) VALUES ('a9','nope','x@x.x','vendor','h9','now')").run(), /FOREIGN KEY/, 'references still enforced');
    assert.throws(() => db.prepare("INSERT INTO tenants (id, name, kind, created_at) VALUES ('z','Z','alien','now')").run(), /CHECK/);
    // the home event chain on a migrated record still appends and still refuses edits
    db.prepare("INSERT INTO home_events (home_id, type, data_json, actor, verified, prev_hash, hash, at) VALUES ('h1','note','{}','x',0,NULL,'h','now')").run();
    assert.throws(() => db.prepare("UPDATE home_events SET data_json = '{}'").run(), /append-only/);
  } finally { a.server.close(); }
});

test('v4: claim your home, resale report, Brain guard, vendor desk, Full held back', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cph-v4-'));
  const a = createApp({ dbPath: join(dir, 'cph.db'), blobDir: join(dir, 'blobs'), adminKey: ADMIN });
  await new Promise<void>((r) => a.server.listen(0, r));
  const root = `http://127.0.0.1:${(a.server.address() as AddressInfo).port}`, base = root + '/api/v1';
  const call = async (key: string | null, method: string, path: string, body?: unknown, raw?: { data: Buffer; type: string; headers?: Record<string, string> }) => {
    const headers: Record<string, string> = {};
    if (key) headers.authorization = `Bearer ${key}`;
    let payload: any;
    if (raw) { headers['content-type'] = raw.type; Object.assign(headers, raw.headers ?? {}); payload = raw.data; }
    else if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    const res = await fetch(base + path, { method, headers, body: payload });
    const text = await res.text();
    let json: any = text; try { json = JSON.parse(text); } catch { /* raw */ }
    return { status: res.status, json };
  };
  const ok = (r: { status: number; json: any }, msg = '') => { assert.ok(r.status < 300, `${msg} ${r.status} ${JSON.stringify(r.json)}`); return r.json; };
  const upload = async (key: string, name: string, data: string) => ok(await call(key, 'POST', '/files', undefined, { data: Buffer.from(data), type: 'application/pdf', headers: { 'x-file-name': name } }));
  // county parcel service, offline: one known folio; everything else answers "nothing here"
  setLandFetch(async (url: string) => {
    if (url.includes('gis.hcpafl.org') && /0026923068|FURLONG/i.test(decodeURIComponent(url)))
      return { ok: true, status: 200, json: async () => ({ features: [{ attributes: { folio: '0026923068', FullAddress: '15507 FURLONG CIR', SiteCity: 'ODESSA', ShapeArea: 42208.85 }, geometry: { rings: [RING] } }] }) };
    return { ok: true, status: 200, json: async () => ({ features: [] }) };
  });
  const paid: any[] = [];

  try {
    seedDemo(a.db);
    ok(await call(ADMIN, 'PUT', '/admin/free', { signupOpen: true }));
    const signup = async (email: string) => ok(await call(null, 'POST', '/public/signup', { kind: 'homeowner', name: 'Owner', email, acceptTerms: V }));

    let HK = '', homeId = '';
    await t.test('claim: county match → person reviews → free Home Record; no match → lead; second claimant → dispute', async () => {
      const s = await signup('maria@home.demo');
      HK = s.apiKey;
      assert.equal(s.tier, null);
      const proof = await upload(HK, 'deed.pdf', 'DEED maria');
      const lead = ok(await call(HK, 'POST', '/claims', { state: 'FL', county: 'hillsborough', address: '1 Nowhere Ln', proofSha256: proof.sha256, proofKind: 'deed' }));
      assert.equal(lead.status, 'address_queued', 'no county match → a lead, never a guess');
      const cl = ok(await call(HK, 'POST', '/claims', { state: 'FL', county: 'hillsborough', parcelId: '0026923068', proofSha256: proof.sha256, proofKind: 'deed' }));
      assert.equal(cl.status, 'pending');
      assert.equal(cl.address, '15507 FURLONG CIR');
      assert.equal((await call(HK, 'POST', '/claims', { state: 'FL', county: 'hillsborough', parcelId: '0026923068', proofSha256: proof.sha256, proofKind: 'deed' })).status, 409);
      assert.equal((await call(HK, 'GET', '/homes')).json.length, 0, 'nothing until a person verifies');
      const q = ok(await call(ADMIN, 'GET', '/admin/claims'));
      assert.equal(q.claims.length, 1); assert.equal(q.leads.length, 1);
      const pr = await fetch(`${base}/admin/claims/${cl.id}/proof`, { headers: { authorization: `Bearer ${ADMIN}` } });
      assert.equal(await pr.text(), 'DEED maria');
      const v = ok(await call(ADMIN, 'POST', `/admin/claims/${cl.id}/decide`, { decision: 'verified', note: 'Deed matches county owner' }));
      homeId = v.homeId;
      const homes = ok(await call(HK, 'GET', '/homes'));
      assert.equal(homes.length, 1);
      const rec = ok(await call(HK, 'GET', `/homes/${homeId}`));
      assert.equal(rec.events[0].type, 'claim_verified'); assert.equal(rec.events[0].verified, true);
      assert.ok(!JSON.stringify(rec.events).includes(proof.sha256), 'the proof document stays out of the record');
      // owner adds the house's products → maintenance calendar works on a claimed home
      ok(await call(HK, 'POST', `/homes/${homeId}/products`, { category: 'hvac', name: 'AC 4-ton', installedOn: '2015-06-01', lifeYears: 15, lifeSource: 'Maker spec sheet', maintenance: [{ task: 'Change filter', everyMonths: 3 }] }));
      const m = ok(await call(HK, 'GET', `/homes/${homeId}/maintenance?asOf=2027-01-01`));
      assert.ok(m.wearingOut.some((w: any) => w.product === 'AC 4-ton'));
      // someone else claims the same house → dispute, never an automatic handover
      const s2 = await signup('other@home.demo');
      const p2 = await upload(s2.apiKey, 'bill.pdf', 'BILL other');
      const c2 = ok(await call(s2.apiKey, 'POST', '/claims', { state: 'FL', county: 'hillsborough', parcelId: '0026923068', proofSha256: p2.sha256, proofKind: 'utility_bill' }));
      assert.equal(c2.status, 'disputed');
      assert.equal((await call(ADMIN, 'POST', `/admin/claims/${c2.id}/decide`, { decision: 'verified' })).status, 409, 'needs a recorded ownership change');
      ok(await call(ADMIN, 'POST', `/admin/claims/${c2.id}/decide`, { decision: 'rejected', note: 'Utility bill is not proof of ownership here' }));
      assert.equal((await call(s2.apiKey, 'GET', `/homes/${homeId}`)).status, 403);
    });

    await t.test('resale report: owner opts in; buyer pays the admin price; no owner identity; owner can stop it', async () => {
      assert.equal((await call(HK, 'PUT', `/homes/${homeId}/report-sharing`, { enabled: true })).status, 403, 'sharing needs the owner’s consent on record');
      ok(await call(HK, 'POST', '/consents', { consentKey: 'home_record_sharing', version: V }));
      const sh = ok(await call(HK, 'PUT', `/homes/${homeId}/report-sharing`, { enabled: true }));
      const teaser = ok(await call(null, 'GET', `/public/reports/${sh.shareCode}`));
      assert.equal(teaser.priceCents, null);
      assert.equal((await call(null, 'POST', `/public/reports/${sh.shareCode}/buy`, { email: 'agent@realty.demo', buyerKind: 'agent' })).status, 503, 'no price set → nothing sold');
      ok(await call(ADMIN, 'PUT', '/admin/report-pricing', { priceCents: 4_900, accessDays: 30 }));
      assert.equal((await call(null, 'POST', `/public/reports/${sh.shareCode}/buy`, { email: 'agent@realty.demo', buyerKind: 'agent' })).status, 503, 'no processor → nothing charged');
      setPaymentProvider({ name: 'test', charge: async (r) => { paid.push(r); return { reference: 'ch_r', status: 'succeeded' }; } });
      const buy = ok(await call(null, 'POST', `/public/reports/${sh.shareCode}/buy`, { email: 'agent@realty.demo', buyerKind: 'agent' }));
      assert.equal(paid[0].platformFeeCents, 4_900, 'the platform keeps the whole sale');
      const rep = ok(await call(null, 'GET', `/public/reports/view/${buy.accessToken}`));
      assert.equal(rep.claimedExistingHome, true);
      assert.ok(rep.products.some((p: any) => p.name === 'AC 4-ton'));
      const txt = JSON.stringify(rep);
      assert.ok(!txt.includes('maria') && !txt.includes(homeId), 'no owner identity, no internal ids');
      ok(await call(HK, 'PUT', `/homes/${homeId}/report-sharing`, { enabled: false }));
      assert.equal((await call(null, 'GET', `/public/reports/view/${buy.accessToken}`)).status, 404, 'the owner can stop it at any time');
    });

    await t.test('Brain guard: values that point at a house, a person or an account are refused; quarantine keeps no values', () => {
      ok({ status: 200, json: null });
      a.db.prepare("UPDATE tenants SET settings_json = json_set(settings_json, '$.x', 1) WHERE id = 'coastal-pointe'").run();
      const owner = a.db.prepare("SELECT id FROM accounts WHERE tenant_id = 'coastal-pointe' AND role = 'builder_owner'").get() as any;
      a.db.prepare("INSERT INTO consents (account_id, tenant_id, consent_key, version, granted_at) VALUES (?, 'coastal-pointe', 'brain_learning', ?, 'now')").run(owner.id, V);
      const bad = [{ note: '4422 W Euclid Ave' }, { ref: 'proj_0123456789abcdef0123' }, { who: 'maria@home.demo' }, { tag: '0026923068-01' }, { nested: { a: 1 } as any }, { ownerTag: 'x' }];
      for (const p of bad) assert.throws(() => observe(a.db, 'coastal-pointe', 'design_choice', 'south-tampa', p as any), /refused/, JSON.stringify(p));
      assert.equal(observe(a.db, 'coastal-pointe', 'design_choice', 'south-tampa', { category: 'kitchen', level: 'mid', style: 'coastal', basis: 'gross_margin' }), true);
      const q = JSON.stringify(a.db.prepare('SELECT problems_json FROM brain_quarantine').all());
      assert.ok(q.includes('looks like an address') && !q.includes('Euclid') && !q.includes('maria'), 'reason kept, value not');
    });

    await t.test('vendor desk: contract status, requests to quote, earnings with the platform cut shown', async () => {
      const v = ok(await call(null, 'POST', '/public/signup', { kind: 'vendor', name: 'Ray', email: 'ray@roof.demo', company: 'Ray Roofing', acceptTerms: V }));
      ok(await call(v.apiKey, 'PUT', '/vendor/profile', { services: ['maintenance_roof'], areas: [] }));
      let d = ok(await call(v.apiKey, 'GET', '/vendor/dashboard'));
      assert.equal(d.contract.signed, false);
      ok(await call(ADMIN, 'PUT', `/admin/vendors/${v.tenantId}/contract`, { royaltyBps: 800, contractRef: 'TEST roof', payoutAccountRef: 'acct_roof' }));
      const bk = ok(await call(HK, 'POST', '/bookings', { vendorTenantId: v.tenantId, service: 'maintenance_roof', homeId, note: 'Roof inspection' }));
      d = ok(await call(v.apiKey, 'GET', '/vendor/dashboard'));
      assert.equal(d.contract.royaltyPercent, 8); assert.equal(d.toQuote.length, 1);
      ok(await call(v.apiKey, 'POST', `/bookings/${bk.id}/quote`, { amountCents: 25_000, scope: 'Inspection + report' }));
      ok(await call(HK, 'POST', `/bookings/${bk.id}/accept`, {}));
      d = ok(await call(v.apiKey, 'GET', '/vendor/dashboard'));
      assert.equal(d.toDo.length, 1);
      assert.deepEqual([d.earnings.grossCents, d.earnings.platformFeeCents, d.earnings.yoursCents], [25_000, 2_000, 23_000]);
    });

    await t.test('Full tier held back until the lender channel: shown as coming, not sold', async () => {
      ok(await call(ADMIN, 'PUT', '/admin/site', { tiers: { builder: { monthlyCents: 49_900 }, pro: { monthlyCents: 89_900 }, full: { offered: false, note: 'Comes with the lender channel' } } }));
      const cfg = ok(await call(null, 'GET', '/public/site-config'));
      assert.equal(cfg.tiers.full.offered, false); assert.equal(cfg.tiers.full.monthlyCents, null);
      process.env.CP_SITE_MODE = 'public';
      const html = await (await fetch(root + '/pricing')).text();
      assert.ok(html.includes('Comes with the lender channel') && html.includes('$499') && html.includes('$899'));
      assert.equal((await call(null, 'POST', '/public/checkout-intent', { name: 'A', email: 'a@b.co', tier: 'full' })).status, 400);
    });
  } finally {
    delete process.env.CP_SITE_MODE;
    setLandFetch(null); setPaymentProvider(null);
    a.server.closeAllConnections();
    await new Promise<void>((r) => a.server.close(() => r()));
  }
});
