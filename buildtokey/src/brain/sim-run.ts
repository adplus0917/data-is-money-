// One simulation run — a synthetic lot from land to keys, in a sealed process.
//
//   node --no-warnings src/brain/sim-run.ts <seed> <simDir>
//
// Its own temp database, its own fake land network, its own lender switch. The seed picks a
// mix of choices (loan or own funds, prepaid lines, a photo off the lot, an over-claimed draw,
// asking for the last 5% without a CO…). Every step states what SHOULD happen — including the
// refusals — and the run records what DID. One JSON file per run; the last stdout line is the summary.
//
// INTEGRATION NOTE (Dec 1 2026): ported from the v7.1 package and adapted to the live
// line's spine. The package's /anchor and /lot-purchase endpoints do not exist here;
// the money section runs on the spine's own surface — lot purchase via module 42
// (source document required), the anchor freeze at loan approval (module 39) + lot
// purchase, prepaid lines as the spine's settled-pre-permit record (ruling 3), and the
// prepaid_never_drawn database trigger proven directly at the end of the run.

import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../app.ts';
import { seedDemo } from '../demo.ts';
import { setLandFetch } from '../modules/land-providers/registry.ts';
import { setNationalFetch } from '../modules/land-providers/national.ts';
import { jpegWithExif } from '../testkit/jpeg.ts';
import { stage3 } from '../testkit/stage3.ts';

const ADMIN = 'sim-admin-key-0123456789abcdef';
const V = '2026-11-29';
const LOT = { lat: 27.9301, lon: -82.5102 };

// Deterministic choices from the seed, so any failing run can be replayed exactly.
function rng(seed: number) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

export function scenarioFor(seed: number) {
  const r = rng(seed);
  const pick = <T>(xs: T[]) => xs[Math.floor(r() * xs.length)];
  const funding = pick(['loan', 'loan', 'personal'] as const);
  return {
    funding,
    landProbe: pick(['odessa-fl', 'austin-tx', 'cherry-hill-nj', 'no-match'] as const),
    trySubmitWithoutSeals: r() < 0.5,
    tryAnchorBeforeLot: r() < 0.5,
    underfundedFirst: funding === 'personal' && r() < 0.5,
    prepaidPct: funding === 'loan' && r() < 0.5 ? 10 + Math.floor(r() * 21) : 0,
    offLotPhoto: r() < 0.4,
    overclaim: funding === 'loan' && r() < 0.5,
    tryFinalWithoutCO: funding === 'loan' && r() < 0.6,
    claimPct: 30 + Math.floor(r() * 31),
  };
}

// ---------- fake land network (never the real counties) ----------
const RING = [[-82.6, 28.1], [-82.5995, 28.1], [-82.5995, 28.1005], [-82.6, 28.1005], [-82.6, 28.1]];
const feat = (a: any, g?: any) => ({ features: [{ attributes: a, ...(g ? { geometry: g } : {}) }] });
const geo = (st: string, county: string, place?: string, sub?: string) => ({ States: [{ STUSAB: st }], Counties: [{ BASENAME: county, NAME: `${county} County` }],
  'Incorporated Places': place ? [{ BASENAME: place, NAME: `${place} city`, GEOID: '1' }] : [], 'County Subdivisions': sub ? [{ BASENAME: sub, NAME: sub, GEOID: '2' }] : [] });
// Live-line adaptation: the signed-in lookup names state + county (the public site is
// the one that Census-resolves an address). Probes in a county with no parcel source
// seeded get live's honest answer — a 404 that says so, never a guess.
const PROBES: Record<string, { address: string; state: string; county: string; census: any; expect: { status: number; noSource?: boolean } }> = {
  'odessa-fl': { address: '15507 Furlong Cir, Odessa, FL', state: 'FL', county: 'hillsborough', census: geo('FL', 'Hillsborough', undefined, 'Odessa CCD'), expect: { status: 200 } },
  'austin-tx': { address: '100 Congress Ave, Austin, TX', state: 'TX', county: 'travis', census: geo('TX', 'Travis', 'Austin'), expect: { status: 404, noSource: true } },
  'cherry-hill-nj': { address: '1 Main St, Cherry Hill, NJ', state: 'NJ', county: 'camden', census: geo('NJ', 'Camden', undefined, 'Cherry Hill township'), expect: { status: 404, noSource: true } },
  'no-match': { address: 'Nowhere', state: 'FL', county: 'hillsborough', census: null, expect: { status: 404 } },
};
function fakeLand(probe: string) {
  const routes: Record<string, any> = {
    'gis.hcpafl.org': feat({ folio: '0026923068', FullAddress: '15507 FURLONG CIR', SiteCity: 'ODESSA', ShapeArea: 42208.85 }, { rings: [RING] }),
    'DSD_Viewer_Zoning_Regulatory': feat({ NZONE: 'AR', NZONE_DESC: 'Agricultural - Rural' }),
    'FEMA_DFIRM': feat({ FLD_ZONE: 'X', STATIC_BFE: -9999 }), 'hazards.fema.gov': feat({ FLD_ZONE: 'X', STATIC_BFE: -9999 }),
    'wetlandsmapservice': { features: [] }, 'Water_System_Boundaries': feat({ PWS_Name: 'Sim Water' }),
  };
  const f = async (url: string) => {
    if (url.includes('geocoding.geo.census.gov')) {
      const p = PROBES[probe];
      const body = p.census ? { result: { addressMatches: [{ matchedAddress: p.address.toUpperCase(), coordinates: { x: -82.59975, y: 28.10025 }, geographies: p.census }], geographies: p.census } } : { result: { addressMatches: [] } };
      return { ok: true, status: 200, json: async () => body };
    }
    if (url.toUpperCase().includes('NOWHERE')) return { ok: true, status: 200, json: async () => ({ features: [] }) }; // the no-match probe: no source has it
    const k = Object.keys(routes).find((x) => url.includes(x));
    if (!k) return { ok: true, status: 200, json: async () => ({ features: [] }) };
    return { ok: true, status: 200, json: async () => routes[k] };
  };
  setLandFetch(f); setNationalFetch(f);
}

export async function simulate(seed: number, simDir: string) {
  const sc = scenarioFor(seed);
  const id = `sim-${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}-${seed}`;
  const startedAt = new Date().toISOString();
  const steps: Array<{ step: string; expected: string; got: number | string; pass: boolean; note?: string }> = [];
  const dir = mkdtempSync(join(tmpdir(), 'btk-sim-'));
  delete process.env.SMARTLEND_CHANNEL_ENABLED;
  fakeLand(sc.landProbe);
  const a = createApp({ dbPath: join(dir, 'sim.db'), blobDir: join(dir, 'blobs'), adminKey: ADMIN });
  await new Promise<void>((r) => a.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(a.server.address() as AddressInfo).port}/api/v1`;
  const call = async (key: string | null, method: string, path: string, body?: unknown, raw?: { data: Buffer; type: string; headers?: Record<string, string> }) => {
    const headers: Record<string, string> = {};
    if (key) headers.authorization = `Bearer ${key}`;
    let payload: any;
    if (raw) { headers['content-type'] = raw.type; Object.assign(headers, raw.headers ?? {}); payload = raw.data; }
    else if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    const res = await fetch(base + path, { method, headers, body: payload });
    const text = await res.text(); let json: any = text; try { json = JSON.parse(text); } catch { /* raw */ }
    return { status: res.status, json };
  };
  // expect: 'ok' (2xx) or 'refused' (4xx). A surprise is recorded, never thrown — the run keeps going where it can.
  const step = async (name: string, expect: 'ok' | 'refused', fn: () => Promise<{ status: number; json: any }>, check?: (j: any) => string | null) => {
    let r: { status: number; json: any };
    try { r = await fn(); } catch (e: any) { steps.push({ step: name, expected: expect, got: `crash: ${String(e?.message ?? e).slice(0, 200)}`, pass: false }); return null; }
    let pass = expect === 'ok' ? r.status < 300 : r.status >= 400 && r.status < 500;
    let note: string | undefined;
    if (pass && check) { const bad = check(r.json); if (bad) { pass = false; note = bad; } }
    if (!pass && !note) note = JSON.stringify(r.json).slice(0, 300);
    steps.push({ step: name, expected: expect, got: r.status, pass, ...(note ? { note } : {}) });
    return r.json;
  };
  const invariant = (name: string, ok: boolean, note: string) => steps.push({ step: name, expected: 'true', got: ok ? 'true' : 'false', pass: ok, ...(ok ? {} : { note }) });
  const upload = async (key: string, name: string, data: string) => (await call(key, 'POST', '/files', undefined, { data: Buffer.from(data), type: 'application/pdf', headers: { 'x-file-name': name } })).json;

  try {
    const { ownerKey: O } = seedDemo(a.db);
    await step('consent', 'ok', () => call(O, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));

    // 1. Land — a seeded county answers; an unseeded one refuses honestly; no match is a 404
    const probe = PROBES[sc.landProbe];
    await step(`land lookup (${sc.landProbe})`, probe.expect.status === 200 ? 'ok' : 'refused', () => call(O, 'GET', `/land/lookup?state=${probe.state}&county=${probe.county}&address=` + encodeURIComponent(probe.address)),
      (j) => (probe.expect.status === 200
        ? (!j.parcelId && !j.address ? 'the lookup answered with no parcel' : null)
        : (probe.expect.noSource && !/No parcel source/.test(String(j.error ?? '')) ? `expected an honest no-source refusal, got: ${JSON.stringify(j).slice(0, 200)}` : null)));

    // 2. Project, design, approval
    const p = await step('new project', 'ok', () => call(O, 'POST', '/projects', { budgetCents: 100_000_000, area: 'south-tampa', contact: { name: 'Sim Buyer', email: 'sim@x.com', phone: '1' } }));
    const pid = p?.project?.id; if (!pid) throw new Error('no project');
    await step('select lot', 'ok', () => call(O, 'POST', `/projects/${pid}/select`, { parcelId: 'p-a' }));
    await step('select plan', 'ok', () => call(O, 'POST', `/projects/${pid}/select`, { planId: 'pl-1' }));
    a.db.prepare(`UPDATE parcels SET json = json_set(json, '$.centroid', json(?)) WHERE id = 'p-a'`).run(JSON.stringify(LOT));
    const eng = await step('engineer account', 'ok', () => call(O, 'POST', '/accounts', { email: `pe-${seed}@eng.sim`, role: 'engineer', name: 'Sim PE' }));
    await step('engineer consent', 'ok', () => call(eng.apiKey, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));
    await step('plan price (builder book)', 'ok', () => call(O, 'POST', '/prices', { kind: 'plan', id: 'pl-1', priceCents: 60_000_000, specSheetRef: 'SIM' }));
    await step('configure stairs', 'ok', () => call(O, 'POST', `/projects/${pid}/configure`, { category: 'stairs', itemId: 'stairs-regular', confirm: true }));
    await step('structure', 'ok', () => call(O, 'POST', `/projects/${pid}/structure`, { system: 'stick_built' }));
    await step('approve', 'ok', () => call(O, 'POST', `/projects/${pid}/approve`, {}));

    // 3. Permit — no seal, no submit
    await step('design model', 'ok', () => call(O, 'POST', `/projects/${pid}/design/assemble`, {}));
    await step('permit package', 'ok', () => call(O, 'POST', `/projects/${pid}/permit-package`, {}));
    for (const doc of ['site_plan', 'floor_plans', 'elevations', 'energy_calculations', 'product_approvals']) {
      const f = await upload(O, `${doc}.pdf`, `SIM ${seed} ${doc}`);
      await step(`attach ${doc}`, 'ok', () => call(O, 'POST', `/projects/${pid}/permit-package/attach`, { doc, sha256: f.sha256 }));
    }
    if (sc.trySubmitWithoutSeals) await step('submit permit without seals (must refuse)', 'refused', () => call(O, 'POST', `/projects/${pid}/permit-package/submitted`, { portalReference: 'SIM-EARLY' }));
    await step('assign engineer', 'ok', () => call(O, 'POST', `/projects/${pid}/permit-package/engineer`, { accountId: eng.id }));
    const w = await upload(eng.apiKey, 'wind.pdf', `SIM wind ${seed}`);
    await step('wind seal', 'ok', () => call(eng.apiKey, 'POST', `/projects/${pid}/permit-package/seal`, { licenseNumber: 'PE-SIM', sealedDesignSha256: w.sha256 }));
    try { await stage3({ call, admin: ADMIN, owner: O, engKey: eng.apiKey, engId: eng.id, pid, parcelId: 'p-a', tag: `sim${seed}` }); steps.push({ step: 'products, energy, civil/truss/energy seals', expected: 'ok', got: 200, pass: true }); }
    catch (e: any) { steps.push({ step: 'products, energy, civil/truss/energy seals', expected: 'ok', got: `crash: ${String(e.message).slice(0, 200)}`, pass: false }); }
    await step('permit submitted', 'ok', () => call(O, 'POST', `/projects/${pid}/permit-package/submitted`, { portalReference: `SIM-${seed}` }));
    await step('permit issued (Day 0)', 'ok', () => call(O, 'POST', `/projects/${pid}/permit-package/decision`, { result: 'issued', permitNumber: `BLD-${seed}` }));
    const lotAtPermit = a.db.prepare('SELECT json FROM spine_lots WHERE project_id = ?').get(pid) as any;
    invariant('permit did not freeze the anchor', !lotAtPermit || !JSON.parse(lotAtPermit.json).anchorFrozenAt, 'the anchor was frozen at permit issuance — the permit starts Day 0, it never moves the money');

    // 4. Takeoff from the builder's own price book
    await step('cost item', 'ok', () => call(O, 'POST', '/cost-items', { id: 'c-shell', code: 'SHELL', name: 'Shell', unit: 'sqft_conditioned', taskKey: 'structure' }));
    await step('cost price (builder book)', 'ok', () => call(O, 'POST', '/prices', { kind: 'cost', id: 'c-shell', priceCents: 10_000, specSheetRef: 'SIM' }));
    a.db.prepare("DELETE FROM cost_items WHERE tenant_id = 'coastal-pointe' AND id <> 'c-shell'").run();
    await step('takeoff', 'ok', () => call(O, 'POST', `/projects/${pid}/takeoff`, {}));
    const closing = await upload(O, 'closing.pdf', `SIM CLOSING ${seed}`);

    let loanId = '', LK = '', holdback = 0, lotId = '';
    if (sc.funding === 'personal') {
      // 5a. Own funds (the live spine): the lot purchase is confirmed on the lot record
      // with its source document — no document, no confirmation. A cost settled up
      // front (architecture) is recorded once and can never be drawn again (ruling 3).
      if (sc.tryAnchorBeforeLot) await step('lot purchase without its source document (must refuse)', 'refused', () => call(O, 'POST', `/projects/${pid}/spine/lot-purchase`, {}));
      const lp = await step('lot purchase confirmed', 'ok', () => call(O, 'POST', `/projects/${pid}/spine/lot-purchase`, { sourceDocument: closing.sha256 }));
      lotId = lp?.lot?.id ?? '';
      if (sc.underfundedFirst) await step('ledger posting without a source document (must refuse)', 'refused', () => call(O, 'POST', `/spine/lots/${lotId}/ledger`, { costCode: { major: 'DESIGN', minor: 'ARCH' }, generation: 'lot_anchor', bucket: 'base', amountCents: 2_000_000 }));
      await step('settled pre-permit recorded (architecture, paid up front)', 'ok', () => call(O, 'POST', `/spine/lots/${lotId}/settled-pre-permit`, { lineKey: 'architecture', amountCents: 2_000_000, sourceDocument: closing.sha256 }));
      await step('draw-check: the settled line is refused forever', 'ok', () => call(O, 'POST', `/projects/${pid}/spine/draw-check`, { lines: [{ lineId: 'ARCH', description: 'Architecture', amountCents: 2_000_000 }] }),
        (j) => (j.verdicts?.[0]?.reason === 'already_settled_pre_permit' ? null : `verdict ${JSON.stringify(j.verdicts)}`));
      await step('anchor ledger line posted (with its source document)', 'ok', () => call(O, 'POST', `/spine/lots/${lotId}/ledger`, { costCode: { major: 'LAND', minor: 'LOT_PURCHASE' }, generation: 'lot_anchor', bucket: 'base', amountCents: 20_000_000, sourceDocument: closing.sha256 }));
    } else {
      // 5b. Loan: channel off until opened; lender ladder; anchor freezes at close with the lot confirmed
      const lender = await step('lender tenant', 'ok', () => call(ADMIN, 'POST', '/admin/tenants', { name: 'Sim Hard Money', kind: 'lender', ownerEmail: `desk-${seed}@lender.sim` }));
      LK = lender.owner.apiKey; const LT = lender.tenantId;
      await step('lender consent', 'ok', () => call(LK, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));
      await step('lender route while channel off (must refuse)', 'refused', () => call(LK, 'POST', '/lend/lender/apply', { legalName: 'Sim HM LLC' }));
      process.env.SMARTLEND_CHANNEL_ENABLED = '1';
      await step('lender applies', 'ok', () => call(LK, 'POST', '/lend/lender/apply', { legalName: 'Sim HM LLC', nmlsId: '1', licenses: {}, footprintStates: ['FL'] }));
      await step('admin review', 'ok', () => call(ADMIN, 'POST', `/admin/lend/lenders/${LT}/review`, {}));
      a.db.prepare("UPDATE lend_lenders SET json = json_set(json, '$.licenses.FL', 'FL-SIM') WHERE tenant_id = ?").run(LT);
      await step('approve for test', 'ok', () => call(ADMIN, 'POST', `/admin/lend/lenders/${LT}/approve-test`, {}));
      const prod = await step('lender product', 'ok', () => call(LK, 'POST', '/lend/products', { name: 'Sim ground-up', productType: 'ground_up', states: ['FL'], maxLoanCents: 200_000_000, maxLtcPct: 85, holdbackCapPct: 90, inspectionMode: 'both',
        maxLtarvPct: 70, termMonths: [12], pricerEnabled: true, experienceTiers: [{ minCompletedProjects: 0, maxLtcPct: 75, maxLtarvPct: 65, rateBps: 1150, originationBps: 200 }] }));
      a.db.prepare("UPDATE lend_products SET json = json_set(json, '$.drawFeeCents', 25000, '$.inspectionFeeCents', 17500, '$.requiredDocs', json('[\"invoice\",\"lien_waiver\"]')) WHERE id = ?").run(prod.id);
      await step('publish product', 'ok', () => call(LK, 'POST', `/lend/products/${prod.id}/publish`, {}));
      await step('pilot builder', 'ok', () => call(ADMIN, 'PUT', '/admin/lend/test-pilots/coastal-pointe', { enabled: true }));
      const docs = await upload(O, 'articles.pdf', `SIM ARTICLES ${seed}`);
      await step('borrower docs', 'ok', () => call(O, 'PUT', '/lend/borrower-docs', { sha256s: [docs.sha256] }));
      const app = await step('loan application', 'ok', () => call(O, 'POST', '/lend/applications', { productId: prod.id, projectId: pid }), (j) => (j.completenessScore === 100 ? null : `completeness ${j.completenessScore}: ${j.missing}`));
      // The approved amount is recorded at the APPROVED decision (Miguel's ruling,
      // Dec 1 ~11:38 PM) and closing must match it exactly — the sim approves the
      // same 50_000_000 it closes at, below.
      for (const s of ['IN_REVIEW', 'TERM_SHEET_ISSUED', 'APPROVED']) await step(`application ${s}`, 'ok', () => call(LK, 'POST', `/lend/applications/${app.id}/decision`, s === 'APPROVED' ? { state: s, approvedLoanCents: 50_000_000 } : { state: s }));
      // Miguel's ruling: the anchor freezes at loan APPROVAL + lot purchase — approval
      // alone (recorded by module 39 at the APPROVED decision) must not freeze it yet.
      const lotAtApproval = a.db.prepare('SELECT json FROM spine_lots WHERE project_id = ?').get(pid) as any;
      invariant('approval alone did not freeze the anchor', !lotAtApproval || !JSON.parse(lotAtApproval.json).anchorFrozenAt, 'the anchor froze at approval without the lot purchase');
      const closeBody = (extra: any = {}) => ({ commitmentCents: 50_000_000, annualRateBps: 1200, maturityDate: '2027-12-31', ...extra });
      if (sc.tryAnchorBeforeLot) await step('lot purchase without its source document (must refuse)', 'refused', () => call(O, 'POST', `/projects/${pid}/spine/lot-purchase`, {}));
      const loan = await step('close loan (budget locks)', 'ok', () => call(LK, 'POST', `/lend/applications/${app.id}/close`, closeBody()));
      loanId = loan?.loanId; holdback = loan?.holdbackCents ?? 0;
      const lp = await step('lot purchase confirmed → anchor frozen', 'ok', () => call(O, 'POST', `/projects/${pid}/spine/lot-purchase`, { sourceDocument: closing.sha256 }),
        (j) => (j.lot?.anchorFrozenAt ? null : 'the anchor did not freeze when the second half of the pair landed'));
      lotId = lp?.lot?.id ?? '';
      await step('anchor ledger line posted (with its source document)', 'ok', () => call(O, 'POST', `/spine/lots/${lotId}/ledger`, { costCode: { major: 'LAND', minor: 'LOT_PURCHASE' }, generation: 'lot_anchor', bucket: 'base', amountCents: 20_000_000, sourceDocument: closing.sha256 }));
      await step('second anchor line for the same code (must refuse — the Anchor is frozen)', 'refused', () => call(O, 'POST', `/spine/lots/${lotId}/ledger`, { costCode: { major: 'LAND', minor: 'LOT_PURCHASE' }, generation: 'lot_anchor', bucket: 'base', amountCents: 1, sourceDocument: closing.sha256 }));
      if (sc.prepaidPct) {
        // Part of the SHELL line was paid up front: on the live line that is the spine's
        // settled-pre-permit record (ruling 3) — the draw check refuses it forever, and
        // the database trigger caps the loan's drawn at budget minus prepaid.
        const tk = a.db.prepare('SELECT json FROM takeoffs WHERE project_id = ? ORDER BY created_at DESC LIMIT 1').get(pid) as any;
        const shell = JSON.parse(tk.json).lines.find((l: any) => l.code === 'SHELL').totalCents;
        const prepaidCents = Math.round(shell * sc.prepaidPct / 100);
        await step('settled pre-permit recorded (part of SHELL, paid up front)', 'ok', () => call(O, 'POST', `/spine/lots/${lotId}/settled-pre-permit`, { lineKey: 'SHELL', amountCents: prepaidCents, sourceDocument: closing.sha256 }));
        await step('draw-check: the settled line is refused forever', 'ok', () => call(O, 'POST', `/projects/${pid}/spine/draw-check`, { lines: [{ lineId: 'SHELL', amountCents: prepaidCents }] }),
          (j) => (j.verdicts?.[0]?.reason === 'already_settled_pre_permit' ? null : `verdict ${JSON.stringify(j.verdicts)}`));
      }
    }

    // 6. Build evidence — GPS-locked to THIS lot or it is not evidence
    if (sc.offLotPhoto) {
      const far = jpegWithExif({ lat: LOT.lat + 0.2, lon: LOT.lon, gpsUtc: new Date().toISOString(), salt: `far${seed}` });
      await step('photo 22 km off the lot (not locked)', 'ok', () => call(O, 'POST', `/projects/${pid}/proofs`, undefined, { data: far, type: 'image/jpeg', headers: { 'x-capture-kind': 'photo', 'x-task-key': 'structure', 'x-file-name': 'far.jpg' } }),
        (j) => (j.status === 'locked' ? 'an off-lot photo was locked as evidence' : null));
    }
    const photo = jpegWithExif({ lat: LOT.lat, lon: LOT.lon, gpsUtc: new Date().toISOString(), salt: `on${seed}` });
    await step('photo on the lot (locked)', 'ok', () => call(O, 'POST', `/projects/${pid}/proofs`, undefined, { data: photo, type: 'image/jpeg', headers: { 'x-capture-kind': 'photo', 'x-task-key': 'structure', 'x-file-name': 'on.jpg' } }),
      (j) => (j.status === 'locked' ? null : `status ${j.status}`));
    await step('360 walk', 'ok', () => call(O, 'POST', `/projects/${pid}/proofs`, undefined, { data: Buffer.from(`360-${seed}`), type: 'video/mp4', headers: { 'x-capture-kind': '360_capture', 'x-task-key': 'structure', 'x-file-name': 'w.mp4' } }));
    await step('bill', 'ok', () => call(O, 'POST', `/projects/${pid}/bills`, { vendor: 'Framer', costCode: 'SHELL', invoiceNo: `F${seed}`, amountCents: 1_000_000, invoiceDate: '2027-01-10' }));
    const cw = await upload(O, 'cw.pdf', `SIM WAIVER ${seed}`);
    await step('lien waiver', 'ok', () => call(O, 'POST', `/projects/${pid}/lien-waivers`, { vendor: 'Framer', type: 'conditional', throughDate: '2027-01-10', amountCents: 1_000_000, docSha256: cw.sha256 }));
    const muni = (await call(O, 'GET', '/parcels/p-a/intel')).json.parcel.municipalityId;
    await step('city inspection list', 'ok', () => call(ADMIN, 'POST', '/admin/municipal-inspections', { municipalityId: muni, source: 'SIM list', sourceAsOf: '2026-11-01', verified: true, inspections: [{ code: 'frame', name: 'Framing', taskKeys: ['structure'] }] }));
    await step('inspections init', 'ok', () => call(O, 'POST', `/projects/${pid}/inspections/init`, {}));
    await step('framing inspection passed', 'ok', () => call(O, 'POST', `/projects/${pid}/inspections/frame/result`, { result: 'passed', cityRecordRef: `CITY-${seed}`, inspectedOn: '2027-01-12' }));

    if (sc.funding === 'loan' && loanId) {
      // 7. Draws — verified work only; the last 5% waits for the CO. (The prepaid gate
      // lives in the spine's draw check, proven in section 5, and in the database
      // trigger, proven by the closing invariants.)
      const claim = sc.claimPct;
      const d = await step(`draw ${claim}%`, 'ok', () => call(O, 'POST', `/lend/loans/${loanId}/draws`, { lines: [{ lineId: 'SHELL', pctComplete: claim }] }),
        (j) => (!j.violations.includes('exceeds_verified_completion:SHELL') ? 'a claim above verified completion was not flagged' : null));
      await step('evidence check', 'ok', () => call(LK, 'POST', `/lend/draws/${d.id}/evidence-check`, {}));
      const ins = await step('order inspection', 'ok', () => call(LK, 'POST', `/lend/draws/${d.id}/inspections`, { mode: 'field' }));
      const rep = await upload(LK, 'insp.pdf', `SIM INSPECTOR ${seed}`);
      const verified = sc.overclaim ? claim - 5 : claim;
      const done = await step(`inspector verifies ${verified}%`, 'ok', () => call(LK, 'POST', `/lend/inspections/${ins.id}/complete`, { verifiedPctByLine: { SHELL: verified }, reportSha256: rep.sha256 }));
      if (sc.overclaim) {
        invariant('over-claim stays flagged after inspection', (done?.remainingViolations ?? []).includes('exceeds_verified_completion:SHELL'), JSON.stringify(done?.remainingViolations));
        await step('approve over-claim without a reason (must refuse)', 'refused', () => call(LK, 'POST', `/lend/draws/${d.id}/approve`, {}));
        await step('reject over-claim', 'ok', () => call(LK, 'POST', `/lend/draws/${d.id}/reject`, { reason: 'Claim above the inspector’s verified percentage' }));
      } else {
        await step('approve draw', 'ok', () => call(LK, 'POST', `/lend/draws/${d.id}/approve`, {}));
        await step('fund draw', 'ok', () => call(LK, 'POST', `/lend/draws/${d.id}/fund`, { releaseRef: `WIRE-${seed}` }));
      }
      if (sc.tryFinalWithoutCO) {
        const f = await step('final draw before the CO', 'ok', () => call(O, 'POST', `/lend/loans/${loanId}/draws`, { lines: [{ lineId: 'SHELL', pctComplete: 100 }], isFinal: true }),
          (j) => (j.violations.includes('final_5pct_requires_co') ? null : `CO gate not raised: ${j.violations}`));
        await step('evidence check (final)', 'ok', () => call(LK, 'POST', `/lend/draws/${f.id}/evidence-check`, {}));
        const fi = await step('order inspection (final)', 'ok', () => call(LK, 'POST', `/lend/draws/${f.id}/inspections`, {}));
        await step('inspector verifies 100%', 'ok', async () => call(LK, 'POST', `/lend/inspections/${fi.id}/complete`, { verifiedPctByLine: { SHELL: 100 }, reportSha256: (await upload(LK, 'i2.pdf', `SIM R2 ${seed}`)).sha256 }));
        await step('override the CO gate (must refuse — no override exists)', 'refused', () => call(LK, 'POST', `/lend/draws/${f.id}/approve`, { overrideReason: 'Officer says go' }));
        await step('reject final (waiting for CO)', 'ok', () => call(LK, 'POST', `/lend/draws/${f.id}/reject`, { reason: 'Waiting for the CO' }));
      }
    }

    // 8. Keys — CO, then the record
    const co = await upload(O, 'co.pdf', `SIM CO ${seed}`);
    await step('certificate of occupancy', 'ok', () => call(O, 'POST', `/projects/${pid}/certificate-of-occupancy`, { coNumber: `CO-${seed}`, issuedOn: '2027-06-01', documentSha256: co.sha256 }));

    // Invariants that must hold on every run, whatever the choices
    const lotRow = a.db.prepare('SELECT json FROM spine_lots WHERE project_id = ?').get(pid) as any;
    const lotRec = lotRow ? JSON.parse(lotRow.json) : null;
    if (sc.funding === 'loan') invariant('anchor frozen at approval + lot purchase', !!lotRec?.anchorFrozenAt, 'anchorFrozenAt missing after approval + lot purchase');
    let anchorEdit = false; try { a.db.prepare("UPDATE spine_lots SET json = json_set(json, '$.anchorFrozenAt', 'tampered') WHERE project_id = ?").run(pid); } catch { anchorEdit = true; }
    if (sc.funding === 'loan') invariant('anchor cannot be edited (anchor_immutable)', anchorEdit, 'the anchorFrozenAt UPDATE succeeded');
    let ledgerEdit = false; try { a.db.prepare('UPDATE spine_ledger SET amount_cents = amount_cents').run(); } catch { ledgerEdit = true; }
    invariant('spine ledger is append-only', ledgerEdit, 'spine_ledger UPDATE succeeded');
    if (loanId) {
      const l = JSON.parse((a.db.prepare('SELECT json FROM lend_loans WHERE id = ?').get(loanId) as any).json);
      const drawn = Object.values(l.drawnByLine as Record<string, number>).reduce((s, x) => s + x, 0);
      invariant('drawn never above the 95% line without a CO, never above the budget', drawn <= holdback, `drawn ${drawn} > holdback ${holdback}`);
      let overDraw = false; try { a.db.prepare("UPDATE lend_loans SET json = json_set(json, '$.drawnByLine.SHELL', 99999999999) WHERE id = ?").run(loanId); } catch { overDraw = true; }
      invariant('database refuses drawn above budget minus prepaid (prepaid_never_drawn)', overDraw, 'a lend_loans UPDATE past the line budget succeeded');
      if (sc.prepaidPct > 0) {
        const expectPrepaid = Math.round(holdback * sc.prepaidPct / 100);
        const settledShell = (lotRec?.settledPrePermit ?? []).find((s: any) => s.lineKey === 'SHELL');
        invariant('settled pre-permit recorded on the lot exactly', settledShell?.amountCents === expectPrepaid, `settled ${settledShell?.amountCents} expected ${expectPrepaid}`);
      }
    }
    invariant('no table holds money', !(a.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND (name LIKE '%escrow%' OR name LIKE '%funds%')").all() as any[]).length, 'a funds/escrow table exists');
  } catch (e: any) {
    steps.push({ step: 'run', expected: 'complete', got: `crash: ${String(e?.message ?? e).slice(0, 300)}`, pass: false });
  } finally {
    delete process.env.SMARTLEND_CHANNEL_ENABLED;
    a.server.closeAllConnections(); await new Promise<void>((r) => a.server.close(() => r()));
    a.db.close(); rmSync(dir, { recursive: true, force: true });
  }

  const failures = steps.filter((s) => !s.pass).map((s) => ({ step: s.step, expected: s.expected, got: s.got, gotKind: typeof s.got === 'number' ? Math.floor(s.got / 100) + 'xx' : String(s.got).slice(0, 40), note: s.note }));
  const finishedAt = new Date().toISOString();
  mkdirSync(simDir, { recursive: true });
  const file = join(simDir, `${id}.json`);
  const result = { id, seed, scenario: sc, startedAt, finishedAt, steps: steps.length, passed: steps.length - failures.length, failed: failures.length, file, failures };
  writeFileSync(file, JSON.stringify({ ...result, log: steps, note: 'Synthetic lot in a sealed copy of the platform. Replay: node --no-warnings src/brain/sim-run.ts ' + seed }, null, 2));
  return result;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const seed = Number(process.argv[2] ?? Math.floor(Math.random() * 2 ** 31));
  const out = await simulate(seed, process.argv[3] ?? 'data/sim');
  process.stdout.write(JSON.stringify(out) + '\n');
  process.exit(0);
}
