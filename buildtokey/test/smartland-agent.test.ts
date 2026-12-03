// AGENT TOOLS — SMART LAND (Dec 3, 2026): the page agent in the shell runs
// the REAL public parcel check from a conversational address and explains
// the sourced result in plain words — Tier, setbacks, flood, what can be
// built, sources named, honest no-source gaps. County services are faked
// with the same stub pattern as smartland.test.ts; the check code path is
// the exact one the /land + /smart-land forms use (runParcelCheck).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { setLandFetch } from '../src/modules/land-providers/registry.ts';
import { extractParcelQuery } from '../src/modules/28-site.ts';

const RING = [[-82.6, 28.1], [-82.5995, 28.1], [-82.5995, 28.1005], [-82.6, 28.1005], [-82.6, 28.1]];
const feat = (attributes: any, geometry?: any) => ({ features: [{ attributes, ...(geometry ? { geometry } : {}) }] });

test('extractParcelQuery: conversational address, bare address, folio, none', () => {
  assert.equal(extractParcelQuery('Check the lot at 4422 W Euclid Ave, Tampa FL — what does it allow?'), '4422 W Euclid Ave, Tampa FL');
  assert.equal(extractParcelQuery('4422 W Euclid Ave, Tampa, FL 33629'), '4422 W Euclid Ave, Tampa, FL 33629');
  assert.equal(extractParcelQuery('15507 Furlong Circle'), '15507 Furlong Circle');
  assert.equal(extractParcelQuery('check folio 0026923068 please'), '0026923068');
  assert.equal(extractParcelQuery('what can you do, agent?'), null);
  assert.equal(extractParcelQuery('how do the hubs talk together?'), null);
});

test('smart land agent: chat address runs the real sourced parcel check', async () => {
  process.env.CP_SITE_MODE = 'public';
  setLandFetch(async (rawUrl: string) => {
    const url = decodeURIComponent(rawUrl);
    let body: any;
    if (url.includes('geocoding.geo.census.gov')) body = { result: { addressMatches: [] } };
    else if (url.includes('gis.hcpafl.org')) body = feat({ folio: '0026923068', FullAddress: '15507 FURLONG CIR', SiteCity: 'ODESSA', ShapeArea: 42208.85 }, { rings: [RING] });
    else if (url.includes('DSD_Viewer_Zoning_Regulatory')) body = feat({ NZONE: 'AR', NZONE_DESC: 'Agricultural - Rural' });
    else if (url.includes('FEMA_DFIRM') || url.includes('hazards.fema.gov')) body = feat({ FLD_ZONE: 'X', ZONE_SUBTY: 'AREA OF MINIMAL FLOOD HAZARD', STATIC_BFE: -9999 });
    else body = { features: [] };
    return { ok: true, status: 200, json: async () => body };
  });
  const dir = mkdtempSync(join(tmpdir(), 'btk-sl-agent-'));
  const a = createApp({ dbPath: join(dir, 'db'), blobDir: join(dir, 'b'), adminKey: 'test-admin-key-0123456789' });
  await new Promise<void>((r) => a.server.listen(0, r));
  const base = `http://127.0.0.1:${(a.server.address() as AddressInfo).port}/api/v1`;
  const chat = async (question: string, page = 'land', path = '/smart-land') => {
    const res = await fetch(`${base}/public/brain-chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ question, page, path }) });
    return { status: res.status, json: (await res.json()) as any };
  };
  try {
    // The watchdog's failing case, on the stubbed parcel: a conversational
    // address must return the REAL sourced check — not the generic guide.
    const r = await chat('Check the lot at 15507 Furlong Circle, Odessa FL — what does it allow?');
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.equal(r.json.hub, 'land');
    assert.match(r.json.answer, /real check for 15507 FURLONG CIR/);
    assert.match(r.json.answer, /Coverage Tier A/);
    assert.match(r.json.answer, /folio 0026923068/);
    assert.match(r.json.answer, /Setbacks: Front 50 ft · rear 50 ft · sides 25 ft/);
    assert.match(r.json.answer, /Sec\. 6\.01\.01/, 'setback citation named as the source');
    assert.match(r.json.answer, /Flood zone: X/);
    assert.match(r.json.answer, /What it allows:/);
    assert.doesNotMatch(r.json.answer, /Land is step one/);

    // A bare address works too.
    const bare = await chat('15507 Furlong Circle');
    assert.equal(bare.status, 201);
    assert.match(bare.json.answer, /Coverage Tier A/);

    // A folio named in chat runs the same check.
    const byFolio = await chat('check folio 0026923068');
    assert.equal(byFolio.status, 201);
    assert.match(byFolio.json.answer, /Coverage Tier A/);

    // No parcel in the question → the page-aware guide answer, unchanged.
    const guide = await chat('what can you do, agent?');
    assert.equal(guide.status, 201);
    assert.match(guide.json.answer, /Smart Land agent/);

    // The parcel-check route itself still answers (shared code path).
    const direct = await fetch(`${base}/public/parcel-check`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: '0026923068' }) });
    const dj = (await direct.json()) as any;
    assert.equal(direct.status, 201);
    assert.equal(dj.found, true);
    assert.equal(dj.coverageTier, 'A');
  } finally {
    a.server.close();
    setLandFetch(null);
  }
});
