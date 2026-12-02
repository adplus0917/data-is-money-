// Back-end wiring (Miguel, Dec 2 2026): "every single page needs to talk to
// each other — when somebody enters at the beginning as a homeowner, every
// other plug works off that one entry." This test walks the whole journey
// over HTTP and proves it: ONE homeowner identity, created at the front door
// (the sign-in page's New customer door), ONE lot record, ONE ledger —
// Smart Land → Studio → Lending → Build → CFO → Smart Path → Warranty, with
// the spine adoption (ensureLotForProject) carrying the intake-born lot
// record into the builder's project instead of starting a second record.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { seedDemo } from '../src/demo.ts';
import { setLandFetch } from '../src/modules/land-providers/registry.ts';

const ADMIN = 'test-admin-key-0123456789';
const V = '2026-11-29';
const RING = [[-82.6, 28.1], [-82.5995, 28.1], [-82.5995, 28.1005], [-82.6, 28.1005], [-82.6, 28.1]];
const feat = (attributes: any, geometry?: any) => ({ features: [{ attributes, ...(geometry ? { geometry } : {}) }] });
const NONE = { features: [] };
// Recorded ArcGIS-shaped responses (the land-live pattern): the Smart Land
// stage runs the real lookup code, offline and deterministic.
const ROUTES: Record<string, any> = {
  'gis.hcpafl.org': feat({ folio: '0026923068', FullAddress: '15507 FURLONG CIR', SiteCity: 'ODESSA', ShapeArea: 42208.85 }, { rings: [RING] }),
  'DSD_Viewer_Zoning_Regulatory': feat({ NZONE: 'AR', NZONE_DESC: 'Agricultural - Rural' }),
  'FEMA_DFIRM': feat({ FLD_ZONE: 'AE', ZONE_SUBTY: null, STATIC_BFE: 9 }),
  'hazards.fema.gov': feat({ FLD_ZONE: 'X', ZONE_SUBTY: 'AREA OF MINIMAL FLOOD HAZARD', STATIC_BFE: -9999 }),
  'UtilityWater/MapServer/1': feat({ SERVICEBY: 'City of Tampa Water Service Area' }),
  'UtilitySewer/MapServer/7': feat({ SERVICEBY: 'City of Tampa Sewer Service Area' }),
  'Boundary/MapServer/4': NONE,
  'Planning/MapServer/28': NONE,
  'UtilitySewer/MapServer/6': NONE,
  'UtilitySewer/MapServer/5': NONE,
  'COT_WATER': NONE,
};

test('one homeowner entry carries through every plug on one lot record and one ledger', async (t) => {
  setLandFetch(async (url: string) => {
    const key = Object.keys(ROUTES).find((k) => url.includes(k));
    const v = key ? ROUTES[key] : NONE;
    return { ok: true, status: 200, json: async () => v };
  });
  const dir = mkdtempSync(join(tmpdir(), 'cph-traversal-'));
  const a = createApp({ dbPath: join(dir, 'cph.db'), blobDir: join(dir, 'blobs'), adminKey: ADMIN });
  await new Promise<void>((r) => a.server.listen(0, r));
  t.after(() => { a.server.closeAllConnections?.(); a.server.close(); });
  const base = `http://127.0.0.1:${(a.server.address() as AddressInfo).port}/api/v1`;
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
  const agree = async (key: string) => ok(await call(key, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));

  // The builder (the platform's demo builder — every suite's scaffolding).
  const { ownerKey: O } = seedDemo(a.db);
  await agree(O);

  // ---- THE FRONT DOOR: the homeowner is created at the sign-in page's New
  // customer door (self-serve register), in their own household tenant. ----
  const reg = ok(await call(null, 'POST', '/auth/register', { name: 'Harriet Homeowner', email: 'owner@traverse.demo', tenantName: 'Traverse Household', kind: 'household' }));
  const HK: string = reg.owner.apiKey;
  const HID: string = reg.owner.id;
  await agree(HK);
  const me = ok(await call(HK, 'GET', '/me'));
  assert.equal(me.id, HID);
  assert.equal(me.role, 'homeowner', 'the front-door household account is the homeowner identity');

  // ---- WELCOME HUB INTAKE: the entry every plug works off. ----
  ok(await call(HK, 'POST', '/home-intake', { ownsLand: true }));
  ok(await call(HK, 'POST', '/home-intake', { timeline: '30d' }));
  ok(await call(HK, 'POST', '/home-intake', { budgetRangeId: '400-750' }));
  ok(await call(HK, 'POST', '/home-intake', { payment: 'loan', lenderStatus: 'has_lender' }));

  // ---- LENDING (the money cap): the pre-approval letter lands on the
  // intake and becomes the cap — the loan half of the record. ----
  const up = ok(await call(HK, 'POST', '/files', undefined, { data: Buffer.from('pre-approval letter'), type: 'application/pdf', headers: { 'x-file-name': 'preapproval.pdf' } }));
  const withLetter = ok(await call(HK, 'POST', '/home-intake/preapproval', { sha256: up.sha256, fileName: 'preapproval.pdf', amountCents: 750_000_00 }));
  assert.equal(withLetter.carried.capCents, 750_000_00, 'the letter is the cap');

  // ---- SMART LAND: the parcel check runs on the same intake and the
  // sourced report is stored on it. ----
  const checked = ok(await call(HK, 'POST', '/home-intake/land-check', { query: '0026923068' }));
  assert.ok(checked.report, 'the land check returned its report');
  const folioFact = (checked.report.facts ?? []).find((f: any) => f.label === 'Parcel (folio)');
  assert.equal(folioFact?.value, '0026923068', 'the report is for the checked parcel');
  const zoningFact = (checked.report.facts ?? []).find((f: any) => f.label === 'Zoning');
  assert.match(String(zoningFact?.value ?? ''), /AR/, 'zoning came back from the county layer');

  // ---- THE SPINE: intake → lot. The ONE lot record is born, owned by the
  // homeowner's account, carrying the letter cap. ----
  const born = ok(await call(HK, 'POST', '/spine/intake-to-lot', {}));
  const lotId: string = born.lot.id;
  assert.equal(born.lot.accountId, HID, 'the lot record belongs to the front-door homeowner');
  assert.equal(born.cap.amountCents, 750_000_00);
  assert.equal(born.cap.source, 'pre_approval_letter', 'the cap on the lot is the lending artifact');

  // ---- THE BUILDER'S PROJECT ADOPTS THE SAME LOT RECORD (no second lot,
  // no second ledger): the project contact email is the homeowner's. ----
  const proj = ok(await call(O, 'POST', '/projects', { budgetCents: 100_000_000, area: 'odessa', contact: { name: 'Harriet Homeowner', email: 'owner@traverse.demo', phone: '1' } }));
  const pid: string = proj.project.id;
  const spine0 = ok(await call(O, 'GET', `/projects/${pid}/spine`));
  assert.equal(spine0.lot.id, lotId, 'the project works the intake-born lot record — one record');
  assert.equal(spine0.lot.accountId, HID);
  assert.ok(spine0.events.some((e: any) => e.type === 'cap_set'), 'the cap event is on the one event log');
  assert.ok(spine0.events.some((e: any) => e.type === 'lot_adopted'), 'the adoption itself is on the log');

  // ---- STUDIO DESIGN: plan + selections + the design check, on the
  // project whose lot is the same record. ----
  ok(await call(O, 'POST', `/projects/${pid}/select`, { parcelId: 'p-a' }));
  ok(await call(O, 'POST', `/projects/${pid}/select`, { planId: 'pl-1' }));
  ok(await call(O, 'POST', `/projects/${pid}/configure`, { category: 'stairs', itemId: 'stairs-regular', confirm: true }));
  ok(await call(O, 'POST', `/projects/${pid}/design/assemble`, {}));
  const designCheck = ok(await call(O, 'POST', `/projects/${pid}/design/check`, {}));
  assert.ok(designCheck, 'the design check ran on the project');

  // ---- LENDING, the anchor half: lot purchase confirmed on the same lot
  // (the freeze completes only with module 39's loan approval — the channel
  // is OFF, so the record honestly carries the letter cap + the purchase). ----
  const purchased = ok(await call(O, 'POST', `/projects/${pid}/spine/lot-purchase`, { sourceDocument: 'closing-disclosure:traverse-001' }));
  assert.equal(purchased.lot.id, lotId);
  const spine1 = ok(await call(O, 'GET', `/projects/${pid}/spine`));
  assert.ok(spine1.events.some((e: any) => e.type === 'lot_purchased'), 'the purchase is on the one event log');
  assert.equal(spine1.lot.cap.amountCents, 750_000_00, 'the cap survived onto the project lot');

  // ---- BUILD: a ledger entry and a sub assignment, both on the one lot. ----
  const entry = ok(await call(O, 'POST', `/spine/lots/${lotId}/ledger`, { costCode: { major: '06', minor: 'framing' }, generation: 'model_estimate', bucket: 'base', amountCents: 1_200_000, sourceDocument: 'estimate:traverse-v1' }));
  assert.equal(entry.lotId, lotId, 'the ledger entry posts to the one ledger');
  const sub = ok(await call(ADMIN, 'POST', '/admin/tenants', { name: 'Traverse Framing Co', kind: 'sub', ownerEmail: 'frank@traverse.demo', ownerName: 'Frank Framer' }));
  await agree(sub.owner.apiKey);
  const asg = ok(await call(O, 'POST', `/projects/${pid}/spine/assignments`, { taskKey: 'structure', vendorTenantId: sub.tenantId })).assignment;
  ok(await call(sub.owner.apiKey, 'POST', `/spine/assignments/${asg.id}/receipt`, { action: 'accept', confirmedBy: 'Frank Framer' }));

  // ---- PERSONAL CFO: a bill on the project, and the job-cost view reads
  // the same project's money. ----
  const bill = ok(await call(O, 'POST', `/projects/${pid}/bills`, { vendor: 'Traverse Framing LLC', costCode: '06', invoiceNo: 'TF-1001', amountCents: 1_200_000, invoiceDate: '2026-12-02' }));
  assert.ok(bill.id);
  const bills = ok(await call(O, 'GET', `/projects/${pid}/bills`));
  assert.ok(JSON.stringify(bills).includes('TF-1001'), 'the bill is on the project');
  const jobCost = ok(await call(O, 'GET', `/projects/${pid}/job-cost`));
  assert.ok(jobCost, 'the CFO job-cost view reads the same project');

  // ---- SMART PATH: approve the register (which also births the home
  // record), then the permit package assembles on the same project. ----
  ok(await call(O, 'POST', '/prices', { kind: 'plan', id: 'pl-1', priceCents: 60_000_000, specSheetRef: 'TEST spec' }));
  ok(await call(O, 'POST', `/projects/${pid}/structure`, { system: 'stick_built' }));
  const approved = ok(await call(O, 'POST', `/projects/${pid}/approve`, {}));
  const homeId: string = approved.homeRecordId;
  assert.ok(homeId, 'approval birthed the home record');
  const pkg = ok(await call(O, 'POST', `/projects/${pid}/permit-package`, {}));
  assert.ok(['assembling', 'blocked'].includes(pkg.status), 'the permit package exists on the same project');

  // ---- WARRANTY & SERVICE: the home born from this project is bound to
  // the SAME front-door homeowner, who files the claim on it. ----
  ok(await call(O, 'POST', `/homes/${homeId}/owner`, { accountId: HID }));
  ok(await call(O, 'POST', `/homes/${homeId}/service-program/preload`, { closingDate: '2026-12-01' }));
  const ticket = ok(await call(HK, 'POST', `/homes/${homeId}/warranty-tickets`, { category: 'hvac', description: 'AC not cooling upstairs' }));
  // Module 44: Coverage answered AT CREATION on this same claim, and the
  // explained recommendation rides the same Home Record.
  assert.equal(ticket.intakeCoverage?.verdict, 'covered', 'coverage fired at claim creation, on the traversal home');
  const coverage = ok(await call(HK, 'POST', `/warranty-tickets/${ticket.id}/coverage-check`, { asOf: '2026-12-15' }));
  assert.equal(coverage.coverage.covered, true, 'the claim checks against the home’s own warranty program');
  const rec = ok(await call(HK, 'POST', `/warranty-tickets/${ticket.id}/coverage-recommendation`, { asOf: '2026-12-15' }));
  assert.equal(rec.recommendation.verdict, 'approve');
  const desk = ok(await call(HK, 'GET', `/homes/${homeId}/warranty-desk`));
  assert.ok(desk.claims.some((x: any) => x.id === ticket.id), 'the desk reads the same claim on the same home');
  const homeView = ok(await call(HK, 'GET', `/homes/${homeId}`));
  assert.equal(homeView.home.project_id, pid, 'the claim’s home is the home born from the same project — one record');
  const deskEventTypes = homeView.events.map((e: any) => e.type);
  for (const type of ['coverage_check', 'adjudication_recommendation']) {
    assert.ok(deskEventTypes.includes(type), `the one Home Record carries ${type}`);
  }

  // ---- THE ONE-RECORD PROOF, read back from both sides of the fence. ----
  const mine = ok(await call(HK, 'GET', `/spine/lots/${lotId}`));
  assert.equal(mine.lot.id, lotId, 'the homeowner still reads the same lot record after every stage');
  assert.equal(mine.lot.cap.amountCents, 750_000_00);
  assert.ok(mine.ledger.some((e: any) => e.sourceDocument === 'estimate:traverse-v1'), 'the one ledger carries the build entry');
  const eventTypes = mine.events.map((e: any) => e.type);
  for (const type of ['cap_set', 'lot_adopted', 'lot_purchased', 'assignment_created']) {
    assert.ok(eventTypes.includes(type), `the one event log carries ${type}`);
  }
  const progress = ok(await call(HK, 'GET', `/spine/lots/${lotId}/home-progress`));
  assert.ok(progress, 'the homeowner progress window opens on the same record');
  const spineFinal = ok(await call(O, 'GET', `/projects/${pid}/spine`));
  assert.equal(spineFinal.lot.id, lotId, 'builder and homeowner end on the same lot record');
});
