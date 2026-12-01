// Handoff gaps G1–G5, G7–G9, G11–G17 end to end: photo lock, municipal inspection gate,
// liens + waivers, purchasing, accounting, permit corrections, build-path commit, a lender
// draw that passes every gate, warranty programs, cost benchmarks, packages, agent tools,
// and the private front door.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { seedDemo } from '../src/demo.ts';
import { jpegWithExif } from './helpers/jpeg.ts';
import { stage3 } from './helpers/stage3.ts';

const ADMIN = 'test-admin-key-0123456789';
const LOT = { lat: 27.9301, lon: -82.5102 };

test('handoff gaps: no pass, no draw, no pay — and everything around it', async (t) => {
  delete process.env.CP_SITE_MODE;
  const dir = mkdtempSync(join(tmpdir(), 'cph-gates-'));
  const a = createApp({ dbPath: join(dir, 'cph.db'), blobDir: join(dir, 'blobs'), adminKey: ADMIN });
  await new Promise<void>((r) => a.server.listen(0, r));
  const root = `http://127.0.0.1:${(a.server.address() as AddressInfo).port}`;
  const base = root + '/api/v1';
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
  const agree = async (key: string, k = 'platform_terms') => ok(await call(key, 'POST', '/consents', { consentKey: k, version: '2026-11-29' }));
  const upload = async (key: string, name: string, data: string) => ok(await call(key, 'POST', '/files', undefined, { data: Buffer.from(data), type: 'application/pdf', headers: { 'x-file-name': name } }));
  const photo = (o: { lat?: number; lon?: number; salt: string; when?: Date }) =>
    jpegWithExif({ lat: o.lat, lon: o.lon, gpsUtc: (o.when ?? new Date()).toISOString(), salt: o.salt });
  const sendPhoto = async (key: string, pid: string, buf: Buffer, task = 'interior_trim', type = 'image/jpeg') =>
    call(key, 'POST', `/projects/${pid}/proofs`, undefined, { data: buf, type, headers: { 'x-capture-kind': type.startsWith('video') ? 'walkthrough_video' : 'photo', 'x-task-key': task, 'x-file-name': 'p.jpg' } });

  try {
    const { ownerKey: O } = seedDemo(a.db);
    await agree(O); await agree(O, 'brain_learning');
    a.db.prepare(`UPDATE parcels SET json = json_set(json, '$.centroid', json(?)) WHERE id = 'p-a'`).run(JSON.stringify(LOT));
    const staff = ok(await call(O, 'POST', '/accounts', { email: 'qc2@cp.demo', role: 'builder_staff' })).apiKey;
    await agree(staff);
    const eng = ok(await call(O, 'POST', '/accounts', { email: 'pe@eng.demo', role: 'engineer', name: 'PE' }));
    await agree(eng.apiKey);

    // ---------- a signed project ----------
    let pid = '', homeId = '';
    await t.test('signed project on a lot with a map position', async () => {
      const p = ok(await call(O, 'POST', '/projects', { budgetCents: 100_000_000, area: 'south-tampa', contact: { name: 'Buyer', email: 'b@x.com', phone: '1' } }));
      pid = p.project.id;
      ok(await call(O, 'POST', `/projects/${pid}/select`, { parcelId: 'p-a' }));
      ok(await call(O, 'POST', `/projects/${pid}/select`, { planId: 'pl-1' }));
      ok(await call(O, 'POST', `/projects/${pid}/configure`, { category: 'stairs', itemId: 'stairs-regular', confirm: true }));
      ok(await call(O, 'POST', '/prices', { kind: 'plan', id: 'pl-1', priceCents: 60_000_000, specSheetRef: 'TEST spec' }));
      ok(await call(O, 'POST', `/projects/${pid}/structure`, { system: 'stick_built' }));
      const ap = ok(await call(O, 'POST', `/projects/${pid}/approve`, {}));
      homeId = ap.homeRecordId;
    });

    // ---------- G3: photo lock ----------
    let lockedSha = '';
    await t.test('G3 photo lock: GPS + time + lot + permit, or it does not count', async () => {
      const early = ok(await sendPhoto(O, pid, photo({ ...LOT, salt: 'early' })));
      assert.equal(early.status, 'no_permit_yet');
      const far = ok(await sendPhoto(O, pid, photo({ lat: LOT.lat + 0.01, lon: LOT.lon, salt: 'far' })));
      assert.equal(far.status, 'location_mismatch');
      const nogps = ok(await sendPhoto(O, pid, photo({ salt: 'nogps' })));
      assert.equal(nogps.status, 'no_gps');
      const vid = ok(await sendPhoto(O, pid, Buffer.from('mp4-bytes'), 'interior_trim', 'video/mp4'));
      assert.equal(vid.status, 'not_a_photo');
    });

    // ---------- G13/G14: permit corrections + re-seal ----------
    await t.test('G13/G14 permit: city comments → corrections → re-seal → resubmit → issued', async () => {
      ok(await call(ADMIN, 'POST', '/admin/municipal-permit-checklists', { municipalityId: 'tampa-test', documents: ['site_plan'], source: 'TEST', sourceAsOf: '2026-11-01' }));
      const cl = ok(await call(O, 'GET', '/municipal-permit-checklists'));
      assert.ok(JSON.stringify(cl).includes('structural_wind_design'), 'wind design always required');
      ok(await call(O, 'POST', `/projects/${pid}/permit-package`, {}));
      for (const doc of ['site_plan', 'floor_plans', 'elevations', 'energy_calculations', 'product_approvals']) {
        const f = await upload(O, `${doc}.pdf`, `DOC ${doc}`);
        ok(await call(O, 'POST', `/projects/${pid}/permit-package/attach`, { doc, sha256: f.sha256 }));
      }
      ok(await call(O, 'POST', `/projects/${pid}/permit-package/engineer`, { accountId: eng.id }));
      const s1 = await upload(eng.apiKey, 'wind-v1.pdf', 'WIND v1');
      ok(await call(eng.apiKey, 'POST', `/projects/${pid}/permit-package/seal`, { licenseNumber: 'PE1', sealedDesignSha256: s1.sha256 }));
      await stage3({ call, admin: ADMIN, owner: O, engKey: eng.apiKey, engId: eng.id, pid, parcelId: 'p-a', tag: 'gt' });
      ok(await call(O, 'POST', `/projects/${pid}/permit-package/submitted`, { portalReference: 'P-1' }));
      const pk = ok(await call(O, 'POST', `/projects/${pid}/permit-package/comments`, { comments: [{ text: 'Show uplift connectors', discipline: 'structural' }] }));
      assert.equal(pk.status, 'corrections_requested');
      const cid = pk.cycles[0].comments[0].id;
      assert.equal((await call(O, 'POST', `/projects/${pid}/permit-package/resubmit`, { portalReference: 'P-2' })).status, 409, 'comment still open');
      const v2 = await upload(O, 'wind-v2.pdf', 'WIND v2');
      const res = ok(await call(O, 'POST', `/projects/${pid}/permit-package/comments/${cid}/resolve`, { resolution: 'Added straps', doc: 'structural_wind_design', sha256: v2.sha256 }));
      assert.equal(res.needsReseal, true);
      assert.equal((await call(O, 'POST', `/projects/${pid}/permit-package/resubmit`, { portalReference: 'P-2' })).status, 409, 'needs re-seal');
      const s2 = await upload(eng.apiKey, 'wind-v2-sealed.pdf', 'WIND v2 SEALED');
      ok(await call(eng.apiKey, 'POST', `/projects/${pid}/permit-package/seal`, { licenseNumber: 'PE1', sealedDesignSha256: s2.sha256 }));
      ok(await call(O, 'POST', `/projects/${pid}/permit-package/resubmit`, { portalReference: 'P-2' }));
      assert.equal(ok(await call(O, 'POST', `/projects/${pid}/permit-package/decision`, { result: 'issued', permitNumber: 'BLD-9' })).status, 'issued');
    });

    await t.test('G3 after permit: the on-lot photo locks; the same file cannot prove another lot', async () => {
      const buf = photo({ lat: LOT.lat + 0.0003, lon: LOT.lon, salt: 'good' });
      const r = ok(await sendPhoto(O, pid, buf));
      assert.equal(r.status, 'locked', JSON.stringify(r.reasons));
      assert.equal(r.permitNumber, 'BLD-9');
      lockedSha = r.sha256;
      assert.throws(() => a.db.prepare("UPDATE proofs SET status = 'locked' WHERE status = 'location_mismatch'").run());
    });

    // ---------- G12/G15 ----------
    await t.test('G15 build path committed after permit; a different path needs a change order', async () => {
      assert.equal((await call(O, 'POST', `/projects/${pid}/build-path/commit`, { path: 'steel' })).status, 409);
      assert.equal(ok(await call(O, 'POST', `/projects/${pid}/build-path/commit`, {})).path, 'stick_built');
      assert.equal((await call(O, 'POST', `/projects/${pid}/build-path/commit`, {})).status, 409, 'final');
    });

    // ---------- schedule + QC with the locked photo ----------
    let item: any;
    await t.test('QC item checked with the locked photo, approved by a second person', async () => {
      const tpl = ok(await call(O, 'POST', '/schedule-templates', { name: 'G', tasks: [
        { key: 'foundation', name: 'Foundation', durationDays: 5 }, { key: 'structure', name: 'Framing', durationDays: 10, dependsOn: ['foundation'] },
        { key: 'dry_in', name: 'Dry-in', durationDays: 5, dependsOn: ['structure'] }, { key: 'interior_trim', name: 'Trim', durationDays: 4, dependsOn: ['dry_in'] }] }));
      ok(await call(O, 'POST', `/projects/${pid}/schedule`, { templateId: tpl.id, startDate: '2026-12-07' }));
      const list = ok(await call(O, 'POST', `/projects/${pid}/qc/checklist`, {}));
      item = list.find((i: any) => i.taskKey) ?? list[0];
      assert.ok(item?.taskKey, 'a checklist item tied to a schedule task');
      assert.equal(ok(await call(O, 'POST', `/qc/items/${item.id}/check`, { photoSha256: lockedSha })).proofLocked, true);
      ok(await call(staff, 'POST', `/qc/items/${item.id}/approve`, {}));
    });

    // ---------- G4 + G7 ----------
    let muni = '';
    await t.test('G4 municipal inspections: passed, letter, private provider; G7 builder checklist + report', async () => {
      muni = ok(await call(O, 'GET', '/parcels/p-a/intel')).parcel.municipalityId;
      assert.equal((await call(O, 'POST', `/projects/${pid}/inspections/init`, {})).status, 409, 'no list loaded yet');
      ok(await call(ADMIN, 'POST', '/admin/municipal-inspections', { municipalityId: muni, source: 'TEST city list', sourceAsOf: '2026-11-01', verified: true, inspections: [
        { code: 'stage', name: 'Stage inspection', taskKeys: [item.taskKey] }, { code: 'footing', name: 'Footing', taskKeys: ['foundation'] }, { code: 'other', name: 'Other', taskKeys: ['zzz'] }] }));
      assert.equal(ok(await call(O, 'POST', `/projects/${pid}/inspections/init`, {})).length, 3);
      let gate = ok(await call(O, 'GET', `/projects/${pid}/inspection-gate?taskKeys=${item.taskKey}`));
      assert.equal(gate.ok, false);
      ok(await call(O, 'POST', `/projects/${pid}/inspections/stage/result`, { result: 'passed', cityRecordRef: 'CITY-77', inspectedOn: '2026-12-20' }));
      const letter = await upload(O, 'not-required.pdf', 'LETTER');
      assert.equal(ok(await call(O, 'POST', `/projects/${pid}/inspections/other/not-required`, { letterSha256: letter.sha256 })).status, 'not_required');
      const rep = await upload(eng.apiKey, 'pp.pdf', 'PRIVATE PROVIDER REPORT');
      assert.equal(ok(await call(eng.apiKey, 'POST', `/projects/${pid}/inspections/footing/private-provider`, { providerName: 'PP Inc', licenseNumber: 'PP1', reportSha256: rep.sha256, result: 'passed', inspectedOn: '2026-12-15' })).status, 'passed');
      assert.equal((await call(O, 'POST', `/projects/${pid}/inspections/stage/verify`, {})).status, 501, 'no city records connection: stays builder-reported');
      const tplCsv = ok(await call(O, 'POST', '/inspection-templates', undefined, { data: Buffer.from('stage,taskKey,item\nFraming,structure,Straps every truss\nFraming,structure,Sheathing nailed 6/12\n'), type: 'text/csv', headers: { 'x-template-name': 'Our framing list' } }));
      ok(await call(O, 'POST', `/projects/${pid}/inspection-templates/${tplCsv.id}/apply`, {}));
      const md = await fetch(`${base}/projects/${pid}/inspection-report?templateId=${tplCsv.id}&format=md`, { headers: { authorization: `Bearer ${O}` } });
      const text = await md.text();
      assert.ok(text.includes('Straps every truss') && text.includes('Framing'));
    });

    // ---------- G1 purchasing ----------
    let po: any;
    await t.test('G1 purchasing: takeoff → POs dated from the schedule → send → partial receive', async () => {
      ok(await call(O, 'POST', '/cost-items', { id: 'c-frame', code: 'FRAME', name: 'Framing package', unit: 'sqft_conditioned', taskKey: 'structure' }));
      ok(await call(O, 'POST', '/prices', { kind: 'cost', id: 'c-frame', priceCents: 1_000, specSheetRef: 'TEST cost' }));
      ok(await call(O, 'POST', `/projects/${pid}/takeoff`, {}));
      const gen = ok(await call(O, 'POST', `/projects/${pid}/purchase-orders/generate`, {}));
      po = gen.purchaseOrders.find((x: any) => x.code === 'FRAME');
      assert.ok(po.neededBy, 'needed-by date from the schedule');
      assert.equal((await call(O, 'POST', `/purchase-orders/${po.id}/send`, {})).status, 409, 'needs a vendor');
      ok(await call(O, 'PUT', `/purchase-orders/${po.id}/vendor`, { vendorName: 'Bay Lumber' }));
      ok(await call(O, 'POST', `/purchase-orders/${po.id}/send`, {}));
      const list = ok(await call(O, 'GET', `/projects/${pid}/purchase-orders`));
      const qty = list.find((x: any) => x.id === po.id).qty;
      assert.equal(ok(await call(O, 'POST', `/purchase-orders/${po.id}/receive`, { qty: 1 })).status, 'partially_received');
      assert.equal((await call(O, 'POST', `/purchase-orders/${po.id}/receive`, { qty: qty + 5 })).status, 422, 'no over-receiving');
    });

    // ---------- G2 accounting + G5 waivers ----------
    await t.test('G2 accounting + G5 liens/waivers: paid vendor needs an unconditional waiver; ledger balances; journal append-only', async () => {
      const bill = ok(await call(O, 'POST', `/purchase-orders/${po.id}/bills`, { invoiceNo: 'BL-1', amountCents: 500_000, invoiceDate: '2026-12-20' }));
      assert.equal((await call(O, 'POST', `/purchase-orders/${po.id}/bills`, { invoiceNo: 'BL-1', amountCents: 500_000, invoiceDate: '2026-12-20' })).status >= 400, true, 'duplicate invoice');
      assert.equal((await call(staff, 'POST', `/bills/${bill.id}/approve`, {})).status, 403, 'owner approves');
      ok(await call(O, 'POST', `/bills/${bill.id}/approve`, {}));
      ok(await call(O, 'POST', `/bills/${bill.id}/pay`, { paidOn: '2026-12-21', method: 'ach', reference: 'ACH-1' }));
      let w = ok(await call(O, 'GET', `/projects/${pid}/watch`)).flags;
      assert.ok(w.some((f: any) => f.area === 'waiver' && f.severity === 'block'));
      const doc = await upload(O, 'waiver.pdf', 'UNCONDITIONAL WAIVER');
      ok(await call(O, 'POST', `/projects/${pid}/lien-waivers`, { vendor: 'Bay Lumber', type: 'unconditional', throughDate: '2026-12-21', amountCents: 500_000, docSha256: doc.sha256 }));
      w = ok(await call(O, 'GET', `/projects/${pid}/watch`)).flags;
      assert.ok(!w.some((f: any) => f.area === 'waiver'));
      const lien = ok(await call(O, 'POST', `/projects/${pid}/liens`, { claimant: 'Unpaid Sub LLC', recordedOn: '2026-12-22', instrumentRef: 'OR 123/45', amountCents: 100_000 }));
      w = ok(await call(O, 'GET', `/projects/${pid}/watch`)).flags;
      assert.ok(w.some((f: any) => f.area === 'lien' && f.severity === 'block'));
      ok(await call(O, 'POST', `/liens/${lien.id}/release`, { releaseRef: 'OR 124/1', releasedOn: '2026-12-23' }));
      assert.equal((await call(O, 'POST', `/projects/${pid}/liens/research`, {})).status, 501, 'no county lien search connected');
      const inv = ok(await call(O, 'POST', `/projects/${pid}/invoices`, { description: 'Draw 1', amountCents: 800_000, billTo: 'buyer' }));
      ok(await call(O, 'POST', `/invoices/${inv.id}/receive`, { receivedOn: '2026-12-24', method: 'wire', reference: 'W-1' }));
      const tb = ok(await call(O, 'GET', '/ledger/trial-balance'));
      assert.equal(tb.balanced ?? (tb.totalDebitCents === tb.totalCreditCents), true);
      const jc = ok(await call(O, 'GET', `/projects/${pid}/job-cost`));
      assert.equal(jc.totals.paidCents, 500_000);
      assert.equal(jc.grossProfitToDateCents, 300_000);
      assert.throws(() => a.db.prepare('UPDATE journal SET debit_cents = 0').run());
    });

    // ---------- G4/G5 → module 22: a draw that passes every gate ----------
    await t.test('lender draw: every gate clean → sealed package with locked proof', async () => {
      const lender = ok(await call(ADMIN, 'POST', '/admin/tenants', { name: 'Gate Lending', kind: 'lender', ownerEmail: 'l@gate.demo' }));
      const LK = lender.owner.apiKey; await agree(LK);
      ok(await call(ADMIN, 'PUT', '/admin/tenants/coastal-pointe/lender-channel', { enabled: true, counselReviewRef: 'TEST memo' }));
      const loan = ok(await call(O, 'POST', `/projects/${pid}/loans`, { lenderTenantId: lender.tenantId, loanNumber: 'G-1', borrowerAuthorizationRef: 'TEST auth',
        draws: [{ name: 'Stage', taskKeys: [item.taskKey], amountCents: null }, { name: 'Final 5%', taskKeys: [item.taskKey], amountCents: null }] }));
      // A new open lien blocks it.
      const l2 = ok(await call(LK, 'POST', `/projects/${pid}/liens`, { claimant: 'Late Sub', recordedOn: '2026-12-25', instrumentRef: 'OR 9/9' }));
      assert.equal((await call(O, 'POST', `/loans/${loan.id}/draws/1/issue`, {})).status, 409);
      ok(await call(LK, 'POST', `/liens/${l2.id}/release`, { releaseRef: 'OR 10/1', releasedOn: '2026-12-26' }));
      const iss = ok(await call(O, 'POST', `/loans/${loan.id}/draws/1/issue`, {}));
      assert.equal(iss.package.gates.ok, true);
      assert.ok(iss.package.evidence.percentVerified > 0, 'only the locked-proof items count, shown honestly as a percent');
      assert.equal(iss.package.evidence.verified[0].photoSha256, lockedSha);
      assert.equal((await call(LK, 'GET', `/loans/${loan.id}/proofs/${lockedSha}`)).status, 200);
      ok(await call(LK, 'POST', `/loans/${loan.id}/draws/1/decision`, { decision: 'approved' }));
      // G23: a stop-work order blocks every draw; the final draw also waits for the CO.
      const so = ok(await call(LK, 'POST', `/projects/${pid}/site-orders`, { type: 'stop_work', reference: 'SWO-1', issuedOn: '2026-12-27' }));
      let fin = await call(O, 'POST', `/loans/${loan.id}/draws/2/issue`, {});
      assert.equal(fin.status, 409);
      assert.match(JSON.stringify(fin.json), /stop-work/);
      assert.match(JSON.stringify(fin.json), /Certificate of Occupancy/);
      ok(await call(O, 'POST', `/site-orders/${so.id}/clear`, { clearedRef: 'REL-1', clearedOn: '2026-12-28' }));
      assert.equal((await call(O, 'POST', `/loans/${loan.id}/draws/2/issue`, {})).status, 409, 'still no CO');
      const coDoc = await upload(O, 'co.pdf', 'CERTIFICATE OF OCCUPANCY');
      ok(await call(O, 'POST', `/projects/${pid}/certificate-of-occupancy`, { coNumber: 'CO-55', issuedOn: '2027-02-01', documentSha256: coDoc.sha256 }));
      assert.equal(ok(await call(O, 'POST', `/loans/${loan.id}/draws/2/issue`, {})).package.gates.ok, true);
    });

    // ---------- G8 ----------
    await t.test('G8 warranty programs: a named 2-10 with builder-entered terms', async () => {
      assert.equal((await call(O, 'POST', `/homes/${homeId}/warranty-programs`, { name: '2-10', provider: 'X', startsOn: '2027-03-01', coverages: [] })).status, 400);
      ok(await call(O, 'POST', `/homes/${homeId}/warranty-programs`, { name: '2-10 Home Buyers Warranty', provider: 'TEST provider', policyNumber: 'POL-1', startsOn: '2027-03-01',
        coverages: [{ component: 'Workmanship', years: 1 }, { component: 'Systems', years: 2 }, { component: 'Structural', years: 10 }] }));
      const list = ok(await call(O, 'GET', `/homes/${homeId}/warranty-programs?asOf=2028-06-01`));
      const cov = Object.fromEntries(list[0].coverages.map((x: any) => [x.component, x]));
      assert.equal(cov.Structural.expiresOn, '2037-03-01');
      assert.equal(cov.Workmanship.active, false);
      assert.equal(cov.Structural.active, true);
    });

    // ---------- G9 ----------
    await t.test('G9 close-out → cost per sq ft; the market band is K-suppressed', async () => {
      const co = ok(await call(O, 'POST', `/projects/${pid}/close-out`, {}));
      assert.ok(co.costPerSqFtCents > 0);
      assert.equal(co.sharedWithBrain, 'anonymous band only');
      const b = ok(await call(O, 'GET', '/brain/benchmarks'));
      assert.equal(b.yours.stick_built.jobs, 1);
      assert.equal(b.market.stick_built.suppressed, true);
      assert.equal((await call(O, 'POST', `/projects/${pid}/close-out`, {})).status, 409);
      const raw = a.db.prepare("SELECT payload_json FROM brain_observations WHERE kind = 'cost_per_sqft'").all() as any[];
      assert.ok(!JSON.stringify(raw).includes(pid) && !JSON.stringify(raw).includes('coastal'), 'no identity reaches the Brain');
    });

    // ---------- G17 ----------
    await t.test('G17 builder-named packages, no package price of their own', async () => {
      assert.equal((await call(O, 'PUT', '/settings', { packages: [{ name: 'Coastal', itemIds: ['stairs-regular'], priceCents: 1 }] })).status, 400);
      assert.equal((await call(O, 'PUT', '/settings', { packages: [{ name: 'Bad', itemIds: ['nope'] }] })).status, 400);
      ok(await call(O, 'PUT', '/settings', { packages: [{ id: 'coastal', name: 'Coastal Signature', itemIds: ['stairs-floating', 'countertops-high'] }] }));
      const pk = ok(await call(O, 'GET', '/packages'));
      assert.equal(pk[0].name, 'Coastal Signature');
      const np = ok(await call(O, 'POST', '/projects', { budgetCents: 100_000_000, area: 'south-tampa', contact: { name: 'B2', email: 'b2@x.com', phone: '1' } }));
      const pv = ok(await call(O, 'POST', `/projects/${np.project.id}/package`, { packageId: 'coastal' }));
      assert.equal(pv.preview.packageName, 'Coastal Signature');
      assert.equal(pv.preview.itemsSet, 2);
    });

    // ---------- G16 ----------
    await t.test('G16 agent: finish note (no price), render queued, permit/lien watch', async () => {
      const r1 = ok(await call(O, 'POST', '/agent/command', { projectId: pid, text: 'render the kitchen' }));
      assert.equal(r1.actions[0].tool, 'request_render');
      assert.equal(r1.actions[0].result.status, 'queued');
      const r2 = ok(await call(O, 'POST', '/agent/command', { projectId: pid, text: 'check permit and lien status' }));
      assert.equal(r2.actions[0].tool, 'run_permit_lien_watch');
      const r3 = ok(await call(O, 'POST', '/agent/command', { projectId: pid, text: 'paint the cabinets in sage green' }));
      assert.equal(r3.actions[0].tool, 'set_finish_detail');
      assert.equal(r3.actions[0].result.saved, true);
      const r4 = ok(await call(O, 'POST', '/agent/command', { projectId: pid, text: 'paint the cabinets for $500 more' }));
      assert.ok(r4.actions[0].result.error, 'the agent never writes a price');
    });

    // ---------- tiers on new routes ----------
    await t.test('tiers: purchasing/accounting are Pro, liens/watch are Full', async () => {
      const b = ok(await call(ADMIN, 'POST', '/admin/tenants', { name: 'Small Builder', kind: 'builder', ownerEmail: 's@small.demo' }));
      await agree(b.owner.apiKey);
      assert.equal((await call(b.owner.apiKey, 'GET', '/ledger/trial-balance')).status, 402);
      assert.equal((await call(b.owner.apiKey, 'GET', '/projects/x/watch')).status, 402);
      ok(await call(ADMIN, 'PUT', `/admin/tenants/${b.tenantId}/tier`, { tier: 'pro' }));
      assert.equal((await call(b.owner.apiKey, 'GET', '/ledger/trial-balance')).status, 200);
      assert.equal((await call(b.owner.apiKey, 'GET', '/projects/x/watch')).status, 402);
    });

    // ---------- G11 ----------
    await t.test('G11 front door: private by default, prices only from admin config', async () => {
      const home = await fetch(root + '/');
      assert.equal(home.headers.get('x-robots-tag'), 'noindex, nofollow');
      const html = await home.text();
      assert.ok(html.includes('noindex') && !/register|photo lock|lender/i.test(html.replace(/<style[\s\S]*?<\/style>/, '')), 'private mode discloses nothing');
      assert.equal((await fetch(root + '/app')).status, 200);
      assert.equal((await call(null, 'POST', '/public/checkout-intent', { name: 'A', email: 'a@b.co', tier: 'pro' })).status, 403);
      let cfg = ok(await call(null, 'GET', '/public/site-config'));
      assert.equal(cfg.tiers.pro.monthlyCents, null, 'no price in code');
      ok(await call(ADMIN, 'PUT', '/admin/site', { tiers: { pro: { monthlyCents: 99_900, includedGb: 250 } } }));
      cfg = ok(await call(null, 'GET', '/public/site-config'));
      assert.equal(cfg.tiers.pro.monthlyCents, 99_900);
      process.env.CP_SITE_MODE = 'public';
      const pricing = await (await fetch(root + '/pricing')).text();
      assert.ok(pricing.includes('$999'));
      ok(await call(null, 'POST', '/public/checkout-intent', { name: 'A Builder', email: 'a@b.co', tier: 'pro' }));
      assert.equal((await call(null, 'POST', '/public/checkout-intent', { name: 'x', email: 'bad', tier: 'pro' })).status, 400);
      assert.equal(ok(await call(ADMIN, 'GET', '/admin/leads')).length, 1);
    });
  } finally {
    delete process.env.CP_SITE_MODE;
    a.server.closeAllConnections();
    await new Promise<void>((r) => a.server.close(() => r()));
  }
});
