// Smart Design (37) — lifted from cph-platform-v5 (module 37 only; the Issues
// Box and Smart Lend tests from that package were NOT carried over).
// Ported from the v0.1 Python starter onto the one codebase, wired to the
// platform's own records.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { seedDemo } from '../src/demo.ts';
import { registerDesignEngine, clearDesignEngines, setRenderWorker, groundingCheck } from '../src/modules/37-design.ts';

const ADMIN = 'test-admin-key-0123456789';
const V = '2026-11-29';
const FBC = 'Florida Building Code, Residential, 8th Edition (2023). Sec. R301.2.1 Wind design criteria: ultimate design wind speed 140 mph for this area. Submittal checklist item 4: Signed and sealed structural plans by a Florida PE.';

async function boot() {
  const dir = mkdtempSync(join(tmpdir(), 'cph-sd-'));
  const a = createApp({ dbPath: join(dir, 'cph.db'), blobDir: join(dir, 'blobs'), adminKey: ADMIN });
  await new Promise<void>((r) => a.server.listen(0, r));
  const base = `http://127.0.0.1:${(a.server.address() as AddressInfo).port}/api/v1`;
  const call = async (key: string | null, method: string, path: string, body?: unknown) => {
    const headers: Record<string, string> = {};
    if (key) headers.authorization = `Bearer ${key}`;
    let payload: any;
    if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    const res = await fetch(base + path, { method, headers, body: payload });
    const text = await res.text();
    let json: any = text; try { json = JSON.parse(text); } catch { /* raw */ }
    return { status: res.status, json };
  };
  const ok = (r: { status: number; json: any }, msg = '') => { assert.ok(r.status < 300, `${msg} ${r.status} ${JSON.stringify(r.json)}`); return r.json; };
  const { ownerKey: O } = seedDemo(a.db);
  ok(await call(O, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));
  const project = async () => {
    const p = ok(await call(O, 'POST', '/projects', { budgetCents: 100_000_000, area: 'south-tampa', contact: { name: 'B', email: 'b@x.com', phone: '1' } }));
    const pid = p.project.id;
    ok(await call(O, 'POST', `/projects/${pid}/select`, { parcelId: 'p-a' }));
    ok(await call(O, 'POST', `/projects/${pid}/select`, { planId: 'pl-1' }));
    return pid;
  };
  const close = async () => { a.server.closeAllConnections(); await new Promise<void>((r) => a.server.close(() => r())); };
  return { a, call, ok, O, project, close };
}

test('Smart Design: cited packs, tiers, item-by-item check, one versioned model, render loop', async (t) => {
  const { a, call, ok, O, project, close } = await boot();
  try {
    const pid = await project();
    await t.test('no verified source anywhere → tier D, every gate and pack item says NO_SOURCE, demand queued', async () => {
      const b = ok(await call(O, 'GET', `/projects/${pid}/design/brief`));
      assert.equal(b.designTier, 'D');
      assert.ok(b.gates.every((g: any) => g.status === 'NO_SOURCE'), 'demo land data never counts as verified');
      ok(await call(O, 'POST', `/projects/${pid}/design/assemble`, {}));
      const r = ok(await call(O, 'POST', `/projects/${pid}/design/check`, {}));
      assert.equal(r.certification, null);
      assert.ok(r.items.every((i: any) => i.outcome === 'NO_SOURCE'));
      assert.ok(!JSON.stringify(r).toLowerCase().includes('compliant"'), 'no compliance stamp');
      const q = ok(await call(ADMIN, 'GET', '/admin/design/coverage'));
      assert.ok(q.some((x: any) => x.packKind === 'code') && q.some((x: any) => x.packKind === 'permit_workflow'));
    });
    await t.test('factory: grounding rejects invented values; verify needs a named, licensed reviewer; unverified never used', async () => {
      assert.deepEqual(groundingCheck({ section: 'Sec. R301.2.1', value: 140 }, FBC).ok, true);
      assert.deepEqual(groundingCheck({ section: 'Sec. R301.2.1', value: 150 }, FBC).ok, false);
      assert.deepEqual(groundingCheck({ section: 'Sec. R999', value: 140 }, FBC).ok, false);
      const muni = ok(await call(O, 'GET', '/parcels/p-a/intel')).parcel.municipalityId;
      ok(await call(ADMIN, 'PUT', `/admin/code-packs/${muni}`, { name: 'City pack', level: 'municipal' }));
      const rec = ok(await call(ADMIN, 'POST', `/admin/code-packs/${muni}/records`, { document: 'Florida Building Code, Residential', url: 'https://example.gov/fbc', sourceText: FBC, records: [
        { kind: 'requirement', key: 'design_wind_speed_mph', value: 140, unit: 'mph', section: 'Sec. R301.2.1' },
        { kind: 'requirement', key: 'design_wind_speed_mph', value: 175, unit: 'mph', section: 'Sec. R301.2.1' },
        { kind: 'requirement', key: 'code_edition', value: 'Florida Building Code, Residential, 8th Edition (2023)', section: 'Sec. R301.2.1' },
        { kind: 'workflow_step', step: 'seal_check', description: 'Structural plans signed and sealed', requiresSeal: true, sealBy: 'PE (structural)', section: 'Submittal checklist item 4' },
      ] }));
      assert.equal(rec.accepted.length, 3); assert.equal(rec.rejected.length, 1);
      assert.match(rec.rejected[0].why, /not printed/);
      assert.equal(ok(await call(O, 'GET', `/projects/${pid}/design/brief`)).designTier, 'D', 'unverified records are ignored');
      assert.equal((await call(ADMIN, 'POST', `/admin/code-packs/${muni}/verify`, { reviewer: 'Jane Doe', credential: 'intern', recordIds: rec.accepted.map((x: any) => x.id) })).status, 400);
      ok(await call(ADMIN, 'POST', `/admin/code-packs/${muni}/verify`, { reviewer: 'Jane Doe', credential: 'PE', recordIds: rec.accepted.map((x: any) => x.id) }));
      assert.throws(() => a.db.prepare("UPDATE code_records SET json = '{}' WHERE status = 'VERIFIED'").run(), /append-only/);
      assert.equal(ok(await call(O, 'GET', `/projects/${pid}/design/brief`)).designTier, 'A');
    });
    await t.test('verified land gates: placed setbacks, height and coverage checked with citations; engine silence = NO_SOURCE', async () => {
      a.db.prepare("UPDATE parcels SET verified_at = 'now', json = json_set(json, '$.source', 'County parcel record (test)') WHERE id = 'p-a'").run();
      a.db.prepare("UPDATE zoning_districts SET source = 'City code (test)'").run();
      ok(await call(O, 'POST', `/projects/${pid}/design/assemble`, {}));
      const r = ok(await call(O, 'POST', `/projects/${pid}/design/check`, {}));
      const it = Object.fromEntries(r.items.map((i: any) => [i.key, i]));
      for (const k of ['height_vs_gate', 'coverage_vs_gate', 'setback_front', 'setback_side', 'setback_rear']) assert.equal(it[k].outcome, 'PASS', k);
      assert.equal(it.impervious_vs_gate.outcome, 'NO_SOURCE', 'no verified impervious cap');
      assert.equal(it.design_wind_speed.outcome, 'NO_SOURCE', 'our massing engine does not claim a wind speed');
      assert.equal(it.design_wind_speed.limit, 140);
      assert.match(it['permit.seal_check'].message, /never by this system/);
      assert.equal(it['permit.seal_check'].outcome, 'NEEDS_REVIEW');
    });
    await t.test('plugged engine: a wind design below the cited limit FAILS; another edition NEEDS_REVIEW; unconnected engines refuse', async () => {
      assert.equal((await call(O, 'POST', `/projects/${pid}/design/assemble`, { engine: 'higharc' })).status, 409);
      registerDesignEngine({ name: 'snaptrude', defaultCodeEdition: 'IRC 2021', assemble: async () => ({ engine: 'snaptrude', engineModelRef: 'snp-1', heightFt: 50, stories: 2, footprintSqFt: 2000, lotCoveragePct: 30, imperviousPct: null, setbacksFt: { front: 25, side: 5, rear: 20 }, designWindSpeedMph: 130, codeEditionUsed: 'IRC 2021', ifcSha256: null }) });
      ok(await call(O, 'POST', `/projects/${pid}/design/assemble`, { engine: 'snaptrude' }));
      const it = Object.fromEntries(ok(await call(O, 'POST', `/projects/${pid}/design/check`, {})).items.map((i: any) => [i.key, i]));
      assert.equal(it.design_wind_speed.outcome, 'FAIL');
      assert.equal(it.code_edition.outcome, 'NEEDS_REVIEW');
      assert.equal(it.height_vs_gate.outcome, 'FAIL');
      clearDesignEngines();
      ok(await call(O, 'POST', `/projects/${pid}/design/assemble`, {}));
    });
    await t.test('renders: stamped with the model version; AI walkthrough is marketing-only; a finish change versions up, supersedes, re-renders', async () => {
      const ai = ok(await call(O, 'POST', `/projects/${pid}/renders`, { tier: 'AI_WALKTHROUGH' }));
      assert.equal(ai.marketingOnly, true);
      const prod = ok(await call(O, 'POST', `/projects/${pid}/renders`, { tier: 'HERO' }));
      assert.ok(prod.missingMaterials.length === 0 || Array.isArray(prod.missingMaterials));
      const spec = ok(await call(O, 'GET', `/renders/${prod.id}/blender-spec`));
      assert.equal(spec.engine, 'CYCLES');
      const sim = ok(await call(O, 'POST', `/projects/${pid}/renders/run`, {}));
      assert.ok(sim.worked.outputs[0].startsWith('simulated://'), 'no worker → clearly simulated');
      const seen: any[] = [];
      setRenderWorker(async (s) => { seen.push(s); return { outputs: [`gpu://${s.outputPrefix}.png`] }; });
      const real = ok(await call(O, 'POST', `/projects/${pid}/renders/run`, {}));
      assert.equal(seen.length, 1); assert.ok(real.worked.outputs[0].startsWith('gpu://'));
      setRenderWorker(null);
      const before = ok(await call(O, 'GET', `/projects/${pid}/design/models`)).length;
      ok(await call(O, 'PUT', '/library/stairs-floating/material', { sku: 'STR-FL-01', renderMaterial: 'mat/stairs/floating_oak' }));
      const cf = ok(await call(O, 'POST', `/projects/${pid}/configure`, { category: 'stairs', itemId: 'stairs-floating', confirm: true }));
      assert.equal(cf.design.modelVersion, before + 1);
      assert.ok(cf.design.supersededRenders >= 1);
      const renders = ok(await call(O, 'GET', `/projects/${pid}/renders`));
      assert.ok(renders.filter((r: any) => r.status === 'SUPERSEDED').length >= 2);
      assert.equal(renders.find((r: any) => r.id === cf.design.renderJobId).modelVersion, before + 1);
      const models = ok(await call(O, 'GET', `/projects/${pid}/design/models`));
      assert.equal(models.filter((m: any) => m.status === 'CURRENT').length, 1, 'one current model per house');
      assert.throws(() => a.db.prepare('DELETE FROM design_models').run(), /never deleted/);
    });
  } finally { clearDesignEngines(); setRenderWorker(null); await close(); }
});
