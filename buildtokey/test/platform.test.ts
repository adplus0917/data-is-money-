// End-to-end: all 20 modules over HTTP, plus direct attacks on the database rules.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { seedDemo } from '../src/demo.ts';
import { stage3 } from './helpers/stage3.ts';

const ADMIN = 'test-admin-key-0123456789';

async function boot(dir: string) {
  const a = createApp({ dbPath: join(dir, 'cph.db'), blobDir: join(dir, 'blobs'), adminKey: ADMIN });
  await new Promise<void>((r) => a.server.listen(0, r));
  const base = `http://127.0.0.1:${(a.server.address() as AddressInfo).port}/api/v1`;
  const call = async (key: string | null, method: string, path: string, body?: unknown, raw?: { data: Buffer; type: string; headers?: Record<string, string> }) => {
    const headers: Record<string, string> = {};
    if (key) headers.authorization = `Bearer ${key}`;
    let payload: any;
    if (raw) { headers['content-type'] = raw.type; Object.assign(headers, raw.headers ?? {}); payload = raw.data; }
    else if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    const res = await fetch(base + path, { method, headers, body: payload });
    const text = await res.text();
    let json: any = text;
    try { json = JSON.parse(text); } catch { /* raw */ }
    return { status: res.status, json };
  };
  return { ...a, call };
}

test('all modules, land to keys to lifetime record', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cph-'));
  let s = await boot(dir);
  const { ownerKey } = seedDemo(s.db);
  const O = ownerKey;
  const ok = (r: { status: number; json: any }, msg = '') => { assert.ok(r.status < 300, `${msg} ${r.status} ${JSON.stringify(r.json)}`); return r.json; };
  const agree = async (key: string, consentKey = 'platform_terms') => ok(await s.call(key, 'POST', '/consents', { consentKey, version: '2026-11-29' }));
  await agree(O);
  await agree(O, 'brain_learning');

  await t.test('health + auth', async () => {
    assert.equal(ok(await s.call(null, 'GET', '/health')).modules, 57); // 57 = 54 after the v8.5 merge (see git history) + modules 63 (rentals) and 64 (rentals site) from the rentals package, Dec 3 2026 + module 65 (rentals access: the property-management door), Dec 17 2026
    assert.equal((await s.call(null, 'GET', '/lots')).status, 401);
    assert.equal((await s.call('cpk_wrong', 'GET', '/lots')).status, 401);
  });

  // ---------- 01 land, 02 lots, 03 fit ----------
  await t.test('01-03 land, lots, fit', async () => {
    const lots = ok(await s.call(O, 'GET', '/lots?area=south-tampa&budgetCents=100000000'));
    assert.ok(lots.hidden.some((h: any) => h.id === 'p-d' && h.reason.includes('single-family')));
    const intel = ok(await s.call(O, 'GET', '/parcels/p-a/intel'));
    assert.equal(intel.verified, false);
    assert.ok(intel.provenance.source.includes('DEMO SAMPLE'));
    assert.equal(ok(await s.call(O, 'POST', '/parcels/p-a/verify', {})).verified, true);
    const fit = ok(await s.call(O, 'GET', '/plans/fit?parcelId=p-c'));
    assert.ok(fit.doesNotFit.some((x: any) => x.plan.id === 'pl-2'));
    assert.ok(fit.fits.some((x: any) => x.plan.id === 'pl-3'));
  });

  // ---------- 05 register ----------
  let pid = '';
  await t.test('05 register: R3 preview, R6 pending, prices need a source', async () => {
    const p = ok(await s.call(O, 'POST', '/projects', { budgetCents: 100_000_000, area: 'south-tampa', contact: { name: 'Buyer', email: 'b@x.com', phone: '1' } }));
    pid = p.project.id;
    ok(await s.call(O, 'POST', `/projects/${pid}/select`, { parcelId: 'p-c' }));
    assert.equal((await s.call(O, 'POST', `/projects/${pid}/select`, { planId: 'pl-2' })).status, 422);
    ok(await s.call(O, 'POST', `/projects/${pid}/select`, { parcelId: 'p-a' }));
    ok(await s.call(O, 'POST', `/projects/${pid}/select`, { planId: 'pl-1' }));
    ok(await s.call(O, 'POST', `/projects/${pid}/configure`, { category: 'stairs', itemId: 'stairs-regular', confirm: true }));
    const pv = ok(await s.call(O, 'POST', `/projects/${pid}/configure`, { category: 'stairs', itemId: 'stairs-floating' }));
    assert.equal(pv.preview.deltaCents, 2_000_000);
    assert.equal(pv.preview.deltaLabel, '+$20,000');
    ok(await s.call(O, 'POST', `/projects/${pid}/configure`, { category: 'stairs', itemId: 'stairs-floating', confirm: true }));
    const blocked = await s.call(O, 'POST', `/projects/${pid}/approve`, {});
    assert.equal(blocked.status, 422);
    assert.ok(blocked.json.problems.some((x: string) => x.includes('Base build')));
    assert.equal((await s.call(O, 'POST', '/prices', { kind: 'plan', id: 'pl-1', priceCents: 60_000_000 })).status, 400);
    ok(await s.call(O, 'POST', '/prices', { kind: 'plan', id: 'pl-1', priceCents: 60_000_000, specSheetRef: 'Worked example Nov 29' }));
    const hist = ok(await s.call(O, 'GET', '/prices/history'));
    assert.equal(hist[0].spec_sheet_ref, 'Worked example Nov 29');
  });

  await t.test('DB trigger R6: a pending line cannot be written as approved, even bypassing the app', () => {
    s.db.prepare("INSERT INTO projects (id, tenant_id, status, json, updated_at) VALUES ('x1','coastal-pointe','draft','{}','now')").run();
    assert.throws(() => s.db.prepare("INSERT INTO approved_registers VALUES ('x1','coastal-pointe',?,0,'h','now','me')").run(JSON.stringify({ lines: [{ label: 'Quartz', priceCents: null }] })), /R6/);
  });

  // ---------- 06 structure, 07 approval ----------
  let homeId = '';
  await t.test('06-07 structure + approval freeze + Home Record birth', async () => {
    assert.equal((await s.call(O, 'POST', `/projects/${pid}/structure`, { system: 'bamboo' })).status, 400);
    ok(await s.call(O, 'POST', `/projects/${pid}/structure`, { system: 'wood_panel' }));
    const a = ok(await s.call(O, 'POST', `/projects/${pid}/approve`, {}));
    assert.equal(a.project.approvedRegister.totalCents, 93_500_000);
    homeId = a.homeRecordId;
    assert.equal((await s.call(O, 'POST', `/projects/${pid}/configure`, { category: 'stairs', itemId: 'stairs-regular', confirm: true })).status, 409);
    assert.throws(() => s.db.prepare('UPDATE approved_registers SET total_cents = 1 WHERE project_id = ?').run(pid), /R7/);
    assert.throws(() => s.db.prepare("UPDATE projects SET json = '{}' WHERE id = ?").run(pid), /R7/);
    // A later price change never moves an approved total.
    ok(await s.call(O, 'POST', '/prices', { kind: 'item', id: 'stairs-floating', priceCents: 9_900_000, specSheetRef: 'test' }));
    assert.equal(ok(await s.call(O, 'GET', `/projects/${pid}/approved-register`)).totalCents, 93_500_000);
    ok(await s.call(O, 'POST', '/prices', { kind: 'item', id: 'stairs-floating', priceCents: 3_500_000, specSheetRef: 'Miguel, Nov 29 2026' }));
  });

  // ---------- 08 accounts + tenant isolation ----------
  let staff2 = '', engKey = '', engId = '', hoKey = '';
  await t.test('08 accounts + tenant isolation', async () => {
    const other = ok(await s.call(ADMIN, 'POST', '/admin/tenants', { name: 'Other Builder', kind: 'builder', ownerEmail: 'o@other.com' }));
    const blocked = await s.call(other.owner.apiKey, 'GET', '/lots');
    assert.equal(blocked.status, 403, 'no use without consent');
    assert.equal(blocked.json.error, 'consent_required');
    await agree(other.owner.apiKey);
    assert.equal((await s.call(other.owner.apiKey, 'GET', '/projects/x/model')).status, 402, 'Pro feature on the Builder tier');
    assert.equal((await s.call(other.owner.apiKey, 'GET', `/projects/${pid}`)).status, 404, 'other builder cannot see our project');
    assert.equal((await s.call(other.owner.apiKey, 'GET', `/homes/${homeId}`)).status, 402, 'Home Records are in the Full package');
    ok(await s.call(ADMIN, 'PUT', `/admin/tenants/${other.tenantId}/tier`, { tier: 'full' }));
    assert.equal((await s.call(other.owner.apiKey, 'GET', `/homes/${homeId}`)).status, 403, 'and even on Full, not our home');
    staff2 = ok(await s.call(O, 'POST', '/accounts', { email: 'staff2@cp.demo', role: 'builder_staff' })).apiKey;
    await agree(staff2);
    const eng = ok(await s.call(O, 'POST', '/accounts', { email: 'pe@engineer.demo', role: 'engineer', name: 'PE' }));
    engKey = eng.apiKey; engId = eng.id;
    await agree(engKey);
    assert.equal((await s.call(staff2, 'POST', '/accounts', { email: 'z@z.com', role: 'builder_staff' })).status, 403);
  });

  // ---------- zero platform prices, price states, tiers, systems, agent ----------
  await t.test('zero platform prices: Builder B gets the template with no prices and sets its own', async () => {
    const b = ok(await s.call(ADMIN, 'POST', '/admin/tenants', { name: 'Builder B', kind: 'builder', ownerEmail: 'b@builderb.demo', tier: 'pro' }));
    const BK = b.owner.apiKey;
    await agree(BK);
    const lib = ok(await s.call(BK, 'GET', '/library'));
    const items = lib.flatMap((g: any) => g.items);
    assert.ok(items.length > 50);
    assert.equal(items.filter((i: any) => i.priceCents !== null).length, 0, 'the platform carries zero prices');
    ok(await s.call(BK, 'POST', '/prices', { kind: 'item', id: 'stairs-regular', priceCents: 900_000, specSheetRef: 'Builder B sheet' }));
    ok(await s.call(BK, 'POST', '/prices', { kind: 'item', id: 'stairs-floating', priceCents: 2_200_000, specSheetRef: 'Builder B sheet' }));
    ok(await s.call(BK, 'POST', '/plans', { id: 'b-plan', name: 'B Plan', elevations: ['modern'], sqFt: 3000, footprintSqFt: 1600, footprintWidthFt: 40, footprintDepthFt: 40, beds: 4, bathsFull: 3, bathsHalf: 0, stories: 2, heightFt: 30, garageCars: 2 }));
    const p = ok(await s.call(BK, 'POST', '/projects', { budgetCents: 100_000_000, area: 'south-tampa', contact: { name: 'X', email: 'x@x.com', phone: '1' } }));
    ok(await s.call(BK, 'POST', `/projects/${p.project.id}/select`, { parcelId: 'p-a' }));
    ok(await s.call(BK, 'POST', `/projects/${p.project.id}/select`, { planId: 'b-plan' }));
    ok(await s.call(BK, 'POST', `/projects/${p.project.id}/configure`, { category: 'stairs', itemId: 'stairs-regular', confirm: true }));
    const pv = ok(await s.call(BK, 'POST', `/projects/${p.project.id}/configure`, { category: 'stairs', itemId: 'stairs-floating' }));
    assert.equal(pv.preview.deltaLabel, '+$13,000', "Builder B's numbers, not Coastal Pointe's");
    assert.equal((await s.call(O, 'GET', `/projects/${p.project.id}`)).status, 404);
  });

  await t.test('price state machine: a suggestion is preliminary and blocks freezing until the builder confirms', async () => {
    const p = ok(await s.call(O, 'POST', '/projects', { budgetCents: 100_000_000, area: 'south-tampa', contact: { name: 'S', email: 's@x.com', phone: '1' } }));
    const id = p.project.id;
    ok(await s.call(O, 'POST', `/projects/${id}/select`, { parcelId: 'p-a' }));
    ok(await s.call(O, 'POST', `/projects/${id}/select`, { planId: 'pl-1' }));
    ok(await s.call(O, 'POST', `/projects/${id}/configure`, { category: 'stairs', itemId: 'stairs-regular', confirm: true }));
    ok(await s.call(O, 'POST', `/projects/${id}/configure`, { category: 'countertops', itemId: 'countertops-mid', confirm: true }));
    ok(await s.call(O, 'POST', '/prices/suggest', { kind: 'item', id: 'countertops-mid', priceCents: 1_200_000, basis: 'test suggestion' }));
    const reg = ok(await s.call(O, 'GET', `/projects/${id}/register`));
    assert.ok(reg.register.lines.find((l: any) => l.category === 'countertops').preliminary);
    const blocked = await s.call(O, 'POST', `/projects/${id}/approve`, {});
    assert.equal(blocked.status, 422);
    assert.ok(blocked.json.problems.some((x: string) => x.includes('Suggested price not yet confirmed')));
    assert.throws(() => s.db.prepare("INSERT INTO approved_registers VALUES ('x1','coastal-pointe',?,0,'h','now','me')").run(JSON.stringify({ lines: [{ label: 'Quartz', priceCents: 100, preliminary: true }] })), /suggested price/);
    // A suggestion never overwrites a builder's own price.
    assert.equal(ok(await s.call(O, 'POST', '/prices/suggest', { kind: 'item', id: 'stairs-regular', priceCents: 1, basis: 'x' })).skipped, 'builder already set this price');
    ok(await s.call(O, 'POST', '/prices/confirm', { kind: 'item', id: 'countertops-mid' }));
    assert.equal(ok(await s.call(O, 'POST', `/projects/${id}/approve`, {})).project.approvedRegister.totalCents, 30_000_000 + 60_000_000 + 1_500_000 + 1_200_000);
    const hist = ok(await s.call(O, 'GET', '/prices/history'));
    assert.deepEqual(hist.filter((h: any) => h.target_id === 'countertops-mid').map((h: any) => h.action), ['confirm', 'suggest']);
    // Suggestions from the builder's OWN cost book + OWN margin (free entry).
    ok(await s.call(O, 'POST', '/cost-items', { id: 'c-quartzite', code: 'CT-HIGH', name: 'Quartzite (test cost)', unit: 'per_option', libraryItemId: 'countertops-high' }));
    ok(await s.call(O, 'POST', '/prices', { kind: 'cost', id: 'c-quartzite', priceCents: 1_000_000, specSheetRef: 'TEST cost' }));
    ok(await s.call(O, 'PUT', '/settings', { margin: { basis: 'markup', targetPct: 25, mode: 'target' } }));
    const sug = ok(await s.call(O, 'POST', '/prices/suggest-from-costs', {}));
    assert.equal(sug.results[0].priceCents, 1_250_000);
    assert.equal(sug.results[0].priceState, 'suggested');
    ok(await s.call(O, 'PUT', '/settings', { margin: { basis: null, targetPct: null, mode: 'target' } }));
    const audit = ok(await s.call(O, 'GET', '/prices/history')).filter((h: any) => h.action === 'margin_setting');
    assert.equal(audit.length, 2, 'every margin change is in the price history');
  });

  // ---------- 04 CAD ----------
  await t.test('04 CAD: our own massing + code check + OBJ', async () => {
    const m = ok(await s.call(O, 'GET', `/projects/${pid}/model`));
    assert.equal(m.codeCheck.ok, true, JSON.stringify(m.codeCheck));
    assert.equal(m.model.floors.length, 2);
    assert.equal(m.model.walls.length, 8);
    assert.equal(m.model.finishedFloorElevationFt, null, 'freeboard not encoded → not guessed');
    assert.ok(m.codeCheck.warnings.some((w: string) => w.includes('freeboard')));
    const obj = await s.call(O, 'GET', `/projects/${pid}/model.obj`);
    assert.ok(String(obj.json).includes('g floor_2'));
  });

  await t.test('06 one design, many structural systems — fit rules switch per system', async () => {
    ok(await s.call(O, 'PUT', '/settings', { systemRules: { concrete_panel: { exteriorWallThicknessIn: 48, maxStories: null }, steel: { exteriorWallThicknessIn: null, maxStories: 1 } } }));
    const cmp = ok(await s.call(O, 'GET', `/projects/${pid}/systems`));
    const by = Object.fromEntries(cmp.map((x: any) => [x.system, x]));
    assert.equal(by.wood_panel.fits, true);
    assert.equal(by.concrete_panel.fits, false, 'thicker walls push the footprint past the setbacks');
    assert.equal(by.steel.fits, false);
    assert.ok(by.steel.fitReasons.some((r: string) => r.includes('limited to 1 story')));
    const fit = ok(await s.call(O, 'GET', '/plans/fit?parcelId=p-a&system=concrete_panel'));
    assert.ok(fit.doesNotFit.some((x: any) => x.plan.id === 'pl-1'));
  });

  await t.test('21 agent: proposes priced changes, never applies them; model transport via API', async () => {
    const p = ok(await s.call(O, 'POST', '/projects', { budgetCents: 100_000_000, area: 'south-tampa', contact: { name: 'A', email: 'a@x.com', phone: '1' } }));
    const id = p.project.id;
    ok(await s.call(O, 'POST', `/projects/${id}/select`, { parcelId: 'p-a' }));
    ok(await s.call(O, 'POST', `/projects/${id}/select`, { planId: 'pl-1' }));
    ok(await s.call(O, 'POST', `/projects/${id}/configure`, { category: 'stairs', itemId: 'stairs-regular', confirm: true }));
    const r = ok(await s.call(O, 'POST', '/agent/command', { text: 'Switch us to floating stairs', projectId: id }));
    assert.equal(r.actions[0].result.delta, '+$20,000');
    assert.ok(r.reply.includes('Confirm'));
    assert.equal(ok(await s.call(O, 'GET', `/projects/${id}/register`)).register.totalCents, 30_000_000 + 60_000_000 + 1_500_000, 'nothing applied yet');
    const conf = ok(await s.call(O, 'POST', `/agent/proposals/${r.actions[0].result.proposalId}/confirm`, {}));
    assert.equal(conf.register.totalCents, 30_000_000 + 60_000_000 + 3_500_000);
    const ct = ok(await s.call(O, 'POST', '/agent/command', { text: 'make the countertops premium', projectId: id }));
    assert.equal(ct.actions[0].input.level, 'high');
    // Rented intelligence: a model (mocked here) decides; our code executes the tool.
    const { setAgentTransport } = await import('../src/modules/21-agent.ts');
    let turn = 0;
    setAgentTransport(async (body: any) => {
      assert.ok(body.tools.some((x: any) => x.name === 'show_register'));
      turn++;
      return turn === 1
        ? { content: [{ type: 'tool_use', id: 'tu1', name: 'show_register', input: { projectId: id } }] }
        : { content: [{ type: 'text', text: 'Your total is in the price sheet.' }] };
    });
    const m = ok(await s.call(O, 'POST', '/agent/command', { text: 'what is my total?', projectId: id }));
    setAgentTransport(null);
    assert.equal(m.engine, 'model');
    assert.equal(m.actions[0].result.totalCents, 30_000_000 + 60_000_000 + 3_500_000);
    assert.ok(ok(await s.call(O, 'GET', `/agent/history?projectId=${id}`)).length >= 6, 'agent keeps memory');
  });

  // ---------- 10 takeoff ----------
  await t.test('10 takeoff + margin vs the 30% definition', async () => {
    const empty = ok(await s.call(O, 'POST', `/projects/${pid}/takeoff`, {}));
    assert.equal(empty.costCents, null, 'an empty cost book is never $0 cost / 100% margin');
    assert.equal(empty.grossMarginPct, null);
    ok(await s.call(O, 'POST', '/cost-items', { id: 'c-shell', code: 'SHELL', name: 'Shell (test value)', unit: 'sqft_conditioned' }));
    let tk = ok(await s.call(O, 'POST', `/projects/${pid}/takeoff`, {}));
    assert.equal(tk.meets, null);
    assert.deepEqual(tk.pendingCostCodes, ['SHELL']);
    ok(await s.call(O, 'POST', '/prices', { kind: 'cost', id: 'c-shell', priceCents: 15_000, specSheetRef: 'TEST cost book' }));
    tk = ok(await s.call(O, 'POST', `/projects/${pid}/takeoff`, {}));
    assert.equal(tk.costCents, 3400 * 15_000);
    assert.equal(tk.revenueCents, 93_500_000 - 30_000_000);
    assert.equal(tk.meets, null, '30% definition not set yet');
    ok(await s.call(O, 'PUT', '/settings', { margin: { basis: 'gross_margin', targetPct: 30, mode: 'target' } }));
    tk = ok(await s.call(O, 'POST', `/projects/${pid}/takeoff`, {}));
    assert.equal(tk.grossMarginPct, 19.69);
    assert.equal(tk.meets, false);
  });

  // ---------- 15/16 storage + delete rule ----------
  let fileId = '', photoSha = '';
  const upload = async (key: string, name: string, data: string) =>
    ok(await s.call(key, 'POST', '/files', undefined, { data: Buffer.from(data), type: 'application/pdf', headers: { 'x-file-name': name } }));
  await t.test('15-16 storage metering + the Delete Rule', async () => {
    const f = await upload(O, 'site-plan.pdf', 'SITE PLAN v1');
    fileId = f.id; photoSha = f.sha256;
    const again = await upload(O, 'copy.pdf', 'SITE PLAN v1');
    assert.equal(again.sha256, f.sha256);
    let m = ok(await s.call(O, 'GET', '/storage/meter'));
    assert.equal(m.bytesUsed, 12, 'same bytes stored and billed once');
    assert.equal(m.overageCents, null);
    ok(await s.call(ADMIN, 'PUT', '/admin/tenants/coastal-pointe/storage-plan', { bytesIncluded: 10, overagePriceCentsPerGb: 1, specSheetRef: 'TEST plan' }));
    m = ok(await s.call(O, 'GET', '/storage/meter'));
    assert.equal(m.overageBytes, 2);
    ok(await s.call(O, 'DELETE', `/files/${fileId}`));
    assert.ok(!ok(await s.call(O, 'GET', '/files')).some((x: any) => x.id === fileId));
    assert.equal((await s.call(O, 'GET', `/files/${f.sha256}/content`)).status, 200, 'platform copy kept');
    assert.throws(() => s.db.prepare('DELETE FROM storage_objects').run(), /Delete rule/);
  });

  // ---------- 09 permit ----------
  await t.test('09 permit: assemble → engineer seals → submitted → issued', async () => {
    const pkg = ok(await s.call(O, 'POST', `/projects/${pid}/permit-package`, {}));
    assert.equal(pkg.status, 'assembling');
    for (const doc of ['site_plan', 'floor_plans', 'elevations', 'energy_calculations', 'product_approvals']) {
      const f = await upload(O, `${doc}.pdf`, `DOC ${doc}`);
      ok(await s.call(O, 'POST', `/projects/${pid}/permit-package/attach`, { doc, sha256: f.sha256 }));
    }
    assert.equal((await s.call(engKey, 'POST', `/projects/${pid}/permit-package/seal`, { licenseNumber: 'PE00000', sealedDesignSha256: photoSha })).status, 403, 'not assigned yet');
    assert.equal(ok(await s.call(O, 'POST', `/projects/${pid}/permit-package/engineer`, { accountId: engId })).status, 'ready_for_seal');
    assert.equal((await s.call(O, 'POST', `/projects/${pid}/permit-package/seal`, { licenseNumber: 'x', sealedDesignSha256: photoSha })).status, 403, 'builder cannot seal');
    const sealed = await upload(engKey, 'structural-sealed.pdf', 'SEALED WIND DESIGN');
    assert.equal(ok(await s.call(engKey, 'POST', `/projects/${pid}/permit-package/seal`, { licenseNumber: 'PE00000', sealedDesignSha256: sealed.sha256 })).status, 'sealed');
    assert.equal((await s.call(O, 'POST', `/projects/${pid}/permit-package/submitted`, { portalReference: 'PORTAL-123' })).status, 409, 'no civil/truss/energy seals, no submission');
    await stage3({ call: s.call, admin: ADMIN, owner: O, engKey, engId, pid, parcelId: 'p-a', tag: 'pt' });
    ok(await s.call(O, 'POST', `/projects/${pid}/permit-package/submitted`, { portalReference: 'PORTAL-123' }));
    assert.equal(ok(await s.call(O, 'POST', `/projects/${pid}/permit-package/decision`, { result: 'issued', permitNumber: 'BLD-1' })).status, 'issued');
  });

  // ---------- 11 schedule ----------
  await t.test('11 schedule: pre-loaded templates, critical path, baseline, variance, agent "behind a week", CSV', async () => {
    const pre = ok(await s.call(O, 'GET', '/schedule-templates'));
    assert.equal(pre.filter((x: any) => x.preloaded).length, 4, 'four pre-loaded schedules');
    assert.ok(pre.every((x: any) => x.tasks.every((t: any) => t.durationDays === null)), 'no invented durations');
    const tpl = ok(await s.call(O, 'POST', '/schedule-templates', { name: 'Test', tasks: [
      { key: 'foundation', name: 'Foundation', durationDays: 5 },
      { key: 'structure', name: 'Panels + framing', durationDays: null, dependsOn: ['foundation'] },
      { key: 'dry_in', name: 'Dry-in', durationDays: 3, dependsOn: ['structure'] },
      { key: 'pool_outdoor', name: 'Pool shell', durationDays: 2, dependsOn: ['foundation'] },
      { key: 'interior_trim', name: 'Trim + stairs', durationDays: 4, dependsOn: ['dry_in'] },
    ] }));
    assert.equal((await s.call(O, 'POST', '/schedule-templates', { name: 'Loop', tasks: [{ key: 'a', name: 'A', dependsOn: ['b'] }, { key: 'b', name: 'B', dependsOn: ['a'] }] })).status, 400);
    let sch = ok(await s.call(O, 'POST', `/projects/${pid}/schedule`, { templateId: tpl.id, startDate: '2026-12-07' }));
    assert.deepEqual(sch.pending, ['structure']);
    sch = ok(await s.call(O, 'POST', `/projects/${pid}/schedule/tasks/structure`, { durationDays: 10 }));
    assert.equal(sch.finish, '2027-01-05'); // 22 workdays from Mon Dec 7, inclusive
    assert.deepEqual(sch.tasks.filter((x: any) => x.critical).map((x: any) => x.key), ['foundation', 'structure', 'dry_in', 'interior_trim']);
    ok(await s.call(O, 'POST', `/projects/${pid}/schedule/baseline`, {}));
    sch = ok(await s.call(O, 'POST', `/projects/${pid}/schedule/tasks/foundation`, { actualStart: '2026-12-07', actualFinish: '2026-12-16' }));
    assert.equal(sch.varianceWorkdays, 3); // foundation took 8 workdays instead of 5
    assert.equal(sch.tasks.find((x: any) => x.key === 'foundation').finish, '2026-12-16');
    const ag = ok(await s.call(O, 'POST', '/agent/command', { text: "We're behind a week because of rain", projectId: pid }));
    assert.equal(ag.engine, 'built-in');
    assert.equal(ag.actions[0].tool, 'shift_schedule');
    assert.equal(ag.actions[0].input.workdays, 5);
    assert.equal(ok(await s.call(O, 'GET', `/projects/${pid}/schedule`)).varianceWorkdays, 8);
    const es = ok(await s.call(O, 'POST', '/agent/command', { text: 'Vamos atrasados dos días', projectId: pid }));
    assert.equal(es.actions[0].input.workdays, 2);
    assert.equal(ok(await s.call(O, 'GET', `/projects/${pid}/schedule`)).varianceWorkdays, 10);
    const csv = await s.call(O, 'GET', `/projects/${pid}/schedule.csv`);
    assert.ok(String(csv.json).startsWith('Task,Start,Finish'));
  });

  // ---------- 12 marketplace ----------
  await t.test('12 marketplace: suppliers post, builders order', async () => {
    const sup = ok(await s.call(ADMIN, 'POST', '/admin/tenants', { name: 'Bay Tile Supply', kind: 'supplier', ownerEmail: 'sales@baytile.demo' }));
    await agree(sup.owner.apiKey);
    const l = ok(await s.call(sup.owner.apiKey, 'POST', '/listings', { area: 'south-tampa', category: 'tile', unit: 'sqft', priceLowCents: 50, priceHighCents: 75 }));
    assert.equal(l.kind, 'material');
    assert.equal((await s.call(O, 'POST', '/listings', { area: 'x', category: 'y', unit: 'z', priceLowCents: 1, priceHighCents: 2 })).status, 403);
    const mk = ok(await s.call(O, 'GET', '/marketplace?area=south-tampa&category=tile'));
    assert.deepEqual(mk[0].postedRangeCents, [50, 75]);
    const o = ok(await s.call(O, 'POST', '/orders', { listingId: l.id, qty: 3400, projectId: pid }));
    assert.equal(ok(await s.call(sup.owner.apiKey, 'POST', `/orders/${o.id}/status`, { status: 'accepted' })).status, 'accepted');
    assert.equal((await s.call(O, 'POST', `/orders/${o.id}/status`, { status: 'accepted' })).status, 403);
  });

  // ---------- 13 helmet ----------
  await t.test('13 helmet QC: checklist from register, photo proof, second-person approval', async () => {
    const list = ok(await s.call(O, 'POST', `/projects/${pid}/qc/checklist`, {}));
    assert.ok(list.some((i: any) => i.label.includes('Floating stairs')));
    assert.ok(list.some((i: any) => i.label.includes('flood elevation')));
    const walk = ok(await s.call(O, 'POST', `/projects/${pid}/qc/walks`, undefined, { data: Buffer.from('360-video-bytes'), type: 'video/mp4' }));
    assert.ok(walk.comparator.includes('not configured'));
    const item = list.find((i: any) => i.label.includes('Floating stairs'));
    assert.equal((await s.call(O, 'POST', `/qc/items/${item.id}/approve`, {})).status, 409);
    ok(await s.call(O, 'POST', `/qc/items/${item.id}/check`, { photoSha256: walk.sha256 }));
    assert.equal((await s.call(O, 'POST', `/qc/items/${item.id}/approve`, {})).status, 403, 'checker cannot self-approve');
    ok(await s.call(staff2, 'POST', `/qc/items/${item.id}/approve`, {}));
    const nd = ok(await s.call(O, 'GET', `/projects/${pid}/qc/next-day`));
    assert.equal(nd.done, 1);
    // The closed loop: a walk 3 workdays after framing should have finished finds Floor 1 missing →
    // the delay is measured from the evidence and the schedule re-times automatically.
    const before = ok(await s.call(O, 'GET', `/projects/${pid}/schedule`));
    const structure = before.tasks.find((x: any) => x.key === 'structure');
    const { addWorkdays } = await import('../src/modules/11-schedule.ts');
    const walkDate = addWorkdays(structure.finish, 3);
    const floor1 = list.find((i: any) => i.label.startsWith('Floor 1 framed'));
    assert.equal(floor1.taskKey, 'structure');
    const loop = ok(await s.call(O, 'POST', `/projects/${pid}/qc/walks/${walk.id}/result`, { missing: [floor1.id], walkDate }));
    assert.equal(loop.measuredDelayWorkdays.structure, 4);
    assert.equal(loop.schedule.varianceWorkdays, before.varianceWorkdays + 4);
    assert.ok(loop.nextDayChecklist.some((i: any) => i.id === floor1.id));
  });

  // ---------- 14 manufacturer ----------
  await t.test('14 manufacturer: certified partner only, panels within partner limit', async () => {
    const mf = ok(await s.call(ADMIN, 'POST', '/admin/tenants', { name: 'Panel Partner', kind: 'manufacturer', ownerEmail: 'ops@panel.demo' }));
    const MK = mf.owner.apiKey;
    await agree(MK);
    assert.equal((await s.call(O, 'POST', `/projects/${pid}/handoff`, { manufacturerId: mf.tenantId })).status, 409, 'no DBPR certification');
    ok(await s.call(MK, 'PUT', '/settings', { systems: ['wood_panel'], dbprCertification: 'TEST-CERT', maxPanelLengthFt: 20 }));
    const h = ok(await s.call(O, 'POST', `/projects/${pid}/handoff`, { manufacturerId: mf.tenantId }));
    assert.ok(h.panels.every((p: any) => p.lengthFt <= 20));
    assert.equal(h.referral.feeCents, null);
    const total = h.panels.reduce((a: number, p: any) => a + p.lengthFt, 0);
    assert.ok(Math.abs(total - 2 * 2 * (40 + 48)) < 0.1, 'panels cover every wall');
    assert.equal(ok(await s.call(MK, 'POST', `/handoffs/${h.id}/status`, { status: 'shipped' })).status, 'shipped');
    assert.equal((await s.call(O, 'POST', `/handoffs/${h.id}/status`, { status: 'shipped' })).status, 403);
  });

  await t.test('22 lender: off until counsel review; draws verified from the platform record; sealed packages', async () => {
    const lender = ok(await s.call(ADMIN, 'POST', '/admin/tenants', { name: 'Bay Construction Lending', kind: 'lender', ownerEmail: 'loans@baylending.demo' }));
    const LK = lender.owner.apiKey;
    await agree(LK);
    const body = { lenderTenantId: lender.tenantId, loanNumber: 'CL-1001', borrowerAuthorizationRef: 'Signed borrower authorization (test)',
      draws: [{ name: 'Foundation + structure', taskKeys: ['foundation', 'structure'], amountCents: null }, { name: 'Trim + stairs', taskKeys: ['interior_trim'], amountCents: null }, { name: 'Final (retainage)', taskKeys: ['interior_trim'], amountCents: null }] };
    const off = await s.call(O, 'POST', `/projects/${pid}/loans`, body);
    assert.equal(off.status, 403, 'channel is off by default');
    assert.equal((await s.call(ADMIN, 'PUT', '/admin/tenants/coastal-pointe/lender-channel', { enabled: true })).status, 400, 'needs a counsel review reference');
    ok(await s.call(ADMIN, 'PUT', '/admin/tenants/coastal-pointe/lender-channel', { enabled: true, counselReviewRef: 'TEST counsel memo' }));
    const loan = ok(await s.call(O, 'POST', `/projects/${pid}/loans`, body));
    assert.equal(ok(await s.call(LK, 'GET', '/loans')).length, 1);
    const other = ok(await s.call(ADMIN, 'POST', '/admin/tenants', { name: 'Other Lender', kind: 'lender', ownerEmail: 'x@otherlender.demo' }));
    await agree(other.owner.apiKey);
    assert.equal((await s.call(other.owner.apiKey, 'GET', `/loans/${loan.id}/draws/1/evidence`)).status, 404, 'a lender sees only loans linked to it');
    const d1 = ok(await s.call(LK, 'GET', `/loans/${loan.id}/draws/1/evidence`));
    assert.ok(d1.evidence.flagged.some((f: any) => f.reason === 'missing'), 'the missing framing shows up');
    assert.ok(d1.tasks.find((t: any) => t.key === 'structure').delays.some((d: any) => d.reason.includes('helmet walk')), 'delay reasons travel with the draw');
    // No pass, no draw, no pay: without the city's inspection list the draw is blocked.
    const blocked = await s.call(O, 'POST', `/loans/${loan.id}/draws/2/issue`, {});
    assert.equal(blocked.status, 409);
    assert.match(JSON.stringify(blocked.json), /no pass, no draw/);
    const muni = ok(await s.call(O, 'GET', '/parcels/p-a/intel')).parcel.municipalityId;
    ok(await s.call(ADMIN, 'POST', '/admin/municipal-inspections', { municipalityId: muni, source: 'TEST list', sourceAsOf: '2026-11-01', verified: true,
      inspections: [{ code: 'trim', name: 'Final trim', taskKeys: ['interior_trim'] }, { code: 'footing', name: 'Footing', taskKeys: ['foundation'] }] }));
    ok(await s.call(O, 'POST', `/projects/${pid}/inspections/init`, {}));
    assert.equal((await s.call(O, 'POST', `/loans/${loan.id}/draws/2/issue`, {})).status, 409, 'inspection not passed yet');
    ok(await s.call(O, 'POST', `/projects/${pid}/inspections/trim/result`, { result: 'passed', cityRecordRef: 'TPA-INSP-1', inspectedOn: '2026-11-20' }));
    const iss = ok(await s.call(O, 'POST', `/loans/${loan.id}/draws/2/issue`, {}));
    assert.equal(iss.package.evidence.percentVerified, 0, 'a QC video is not a GPS-locked photo — it does not count');
    assert.ok(iss.package.evidence.approvedWithoutLockedProof.length >= 1);
    assert.equal((await s.call(O, 'POST', `/loans/${loan.id}/draws/2/issue`, {})).status, 409, 'one package waits at a time');
    assert.equal((await s.call(LK, 'GET', `/loans/${loan.id}/proofs/${'0'.repeat(64)}`)).status, 404);
    assert.equal((await s.call(O, 'POST', `/loans/${loan.id}/draws/2/decision`, { decision: 'approved' })).status, 403, 'only the lender decides');
    ok(await s.call(LK, 'POST', `/loans/${loan.id}/draws/2/decision`, { decision: 'approved', note: 'Released' }));
    assert.equal((await s.call(LK, 'POST', `/loans/${loan.id}/draws/2/decision`, { decision: 'returned' })).status, 404);
    assert.throws(() => s.db.prepare("UPDATE draw_packages SET json = '{}'").run(), /sealed/);
    const types = ok(await s.call(O, 'GET', `/homes/${homeId}`)).events.map((e: any) => e.type);
    assert.ok(types.includes('loan_linked') && types.includes('draw_package_issued') && types.includes('draw_decision'));
  });

  // ---------- 17/18/19 warranty + Home Record ----------
  await t.test('17-19 warranty + Home Record ownership, events, report, transfer', async () => {
    const ho = ok(await s.call(O, 'POST', '/accounts', { email: 'buyer@home.demo', role: 'homeowner' }));
    await agree(ho.apiKey);
    hoKey = ho.apiKey;
    assert.equal((await s.call(ho.apiKey, 'GET', `/homes/${homeId}`)).status, 403, 'not the owner yet');
    ok(await s.call(O, 'POST', `/homes/${homeId}/owner`, { accountId: ho.id }));
    const tk = ok(await s.call(ho.apiKey, 'POST', `/homes/${homeId}/warranty-tickets`, { category: 'plumbing', description: 'Leak under kitchen sink' }));
    ok(await s.call(O, 'POST', `/warranty-tickets/${tk.id}/route`, { to: 'builder' }));
    ok(await s.call(O, 'POST', `/warranty-tickets/${tk.id}/close`, { resolution: 'Fitting replaced' }));
    const wr = ok(await s.call(O, 'POST', `/homes/${homeId}/warranty-registrations`, { equipment: 'AC condenser', manufacturerName: 'TestCo', serial: 'SN1' }));
    assert.equal((await s.call(O, 'POST', `/warranty-registrations/${wr.id}/sent`, { method: 'portal', reference: 'R1' })).status, 409);
    ok(await s.call(ho.apiKey, 'POST', `/homes/${homeId}/events`, { type: 'flood', summary: 'Water in garage after storm' }));
    const rec = ok(await s.call(ho.apiKey, 'GET', `/homes/${homeId}`));
    assert.equal(rec.chain.valid, true);
    const flood = rec.events.find((e: any) => e.type === 'flood');
    assert.equal(flood.verified, false, 'owner-logged = unverified');
    const types = rec.events.map((e: any) => e.type);
    for (const ty of ['priced_configuration', 'permit_submitted', 'permit_issued', 'build_milestone', 'qc_verified', 'manufacturer_routed', 'manufacturer_shipped', 'warranty_opened', 'warranty_closed', 'warranty_registered'])
      assert.ok(types.includes(ty), `missing ${ty}`);
    assert.throws(() => s.db.prepare("UPDATE home_events SET data_json = '{}'").run(), /append-only/);
    const rep = ok(await s.call(ho.apiKey, 'GET', `/homes/${homeId}/report`));
    assert.equal(rep.bornAtBuild, true);
    assert.equal(rep.originalTotalCents, 93_500_000);
    assert.equal(rep.alerts[0].type, 'flood');
    // Handover: equipment in the record → sheets generated → homeowner signs → submission recorded.
    const run_ = ok(await s.call(O, 'POST', `/homes/${homeId}/handover/warranty-run`, {}));
    assert.equal(run_.generated.length, 1);
    assert.equal(run_.items[0].status, 'awaiting_signature');
    ok(await s.call(ho.apiKey, 'POST', `/warranty-registrations/${wr.id}/sign`, { signedName: 'Sample Buyer' }));
    assert.equal(ok(await s.call(O, 'POST', `/warranty-registrations/${wr.id}/sent`, { method: 'manufacturer portal', reference: 'REG-1' })).sent.reference, 'REG-1');
    assert.equal(ok(await s.call(O, 'POST', `/homes/${homeId}/handover/warranty-run`, {})).items[0].status, 'submitted');
    // Agent for the homeowner: plain words → ticket.
    const ag = ok(await s.call(ho.apiKey, 'POST', '/agent/command', { text: 'The AC is not working upstairs', homeId }));
    assert.equal(ag.actions[0].tool, 'open_warranty_ticket');
    assert.equal(ag.actions[0].input.category, 'hvac');
    const tr = ok(await s.call(ho.apiKey, 'POST', `/homes/${homeId}/transfer`, { newOwnerEmail: 'next@owner.demo' }));
    assert.equal((await s.call(ho.apiKey, 'GET', `/homes/${homeId}`)).status, 403, 'old owner loses access');
    await agree(tr.newOwnerApiKey);
    assert.equal(ok(await s.call(tr.newOwnerApiKey, 'GET', `/homes/${homeId}/report`)).homeId, homeId, 'new owner inherits the full history');
  });

  // ---------- 07 change order ----------
  await t.test('07 change order: new approval, parent superseded, one Home Record', async () => {
    const co = ok(await s.call(O, 'POST', `/projects/${pid}/change-order`, {}));
    ok(await s.call(O, 'POST', `/projects/${co.project.id}/configure`, { category: 'stairs', itemId: 'stairs-regular', confirm: true }));
    const a = ok(await s.call(O, 'POST', `/projects/${co.project.id}/approve`, {}));
    assert.equal(a.homeRecordId, homeId);
    assert.equal(a.project.approvedRegister.totalCents, 91_500_000);
    assert.equal(s.db.prepare('SELECT status FROM projects WHERE id = ?').get(pid)!.status, 'superseded');
  });

  // ---------- 20 brain ----------
  await t.test('20 brain: no tenant data, small groups suppressed, buyer suggestions', async () => {
    const cols = s.db.prepare('PRAGMA table_info(brain_observations)').all().map((c: any) => c.name);
    assert.ok(!cols.some((c: string) => /tenant|account|project|parcel/.test(c)));
    let b = ok(await s.call(O, 'GET', '/brain/styles?style=modern'));
    assert.equal(b.categories.countertops.suppressed, true, 'one countertop pick so far — under K');
    for (let i = 0; i < 5; i++) {
      const p = ok(await s.call(O, 'POST', '/projects', { budgetCents: 100_000_000, area: 'south-tampa', contact: { name: 'B', email: 'b@x.com', phone: '1' } }));
      ok(await s.call(O, 'POST', `/projects/${p.project.id}/select`, { parcelId: 'p-a' }));
      ok(await s.call(O, 'POST', `/projects/${p.project.id}/select`, { planId: 'pl-1' }));
      ok(await s.call(O, 'POST', `/projects/${p.project.id}/configure`, { category: 'countertops', itemId: 'countertops-high', confirm: true }));
    }
    b = ok(await s.call(O, 'GET', '/brain/styles?style=modern'));
    assert.equal(b.categories.countertops.levels.high, 83); // 5 of 6 picks
    const p = ok(await s.call(O, 'POST', '/projects', { budgetCents: 100_000_000, area: 'south-tampa', contact: { name: 'B', email: 'b@x.com', phone: '1' } }));
    ok(await s.call(O, 'POST', `/projects/${p.project.id}/select`, { parcelId: 'p-a' }));
    ok(await s.call(O, 'POST', `/projects/${p.project.id}/select`, { planId: 'pl-1' }));
    const sug = ok(await s.call(O, 'GET', `/projects/${p.project.id}/suggestions`));
    assert.equal(sug.suggestions.find((x: any) => x.category === 'countertops').suggestedLevel, 'high');
  });

  await t.test('history back page', async () => {
    const h = ok(await s.call(O, 'GET', '/history'));
    assert.equal(h.tier, 'full');
    assert.ok(h.approvals.length >= 2 && h.uploads.length >= 1 && h.consents.length === 2);
  });

  await t.test('restart on the same database keeps everything (no crash on second boot)', async () => {
    s.server.closeAllConnections(); s.server.close();
    s.db.close();
    s = await boot(dir);
    assert.equal(ok(await s.call(O, 'GET', `/projects/${pid}/approved-register`)).totalCents, 93_500_000);
    assert.equal(ok(await s.call(O, 'GET', `/homes/${homeId}`)).chain.valid, true);
  });

  s.server.closeAllConnections(); s.server.close();
});
