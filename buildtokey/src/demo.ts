// Demo data: DEMO SAMPLE parcels and zoning (NOT real Tampa code) and Coastal
// Pointe as the first builder. Coastal Pointe starts from the same price-free
// template as every builder, then enters ITS OWN two stair prices — the only
// prices anywhere in the demo, and they belong to Coastal Pointe's book.

import { run, tx, type DB } from './core/db.ts';
import { now } from './core/http.ts';
import { importDistricts, importHoas, importParcels } from './modules/01-land.ts';
import { createAccount, installTemplates } from './modules/08-accounts.ts';
import { parcels, plans } from './core/seed.ts';

export function seedLand(db: DB) {
  const src = 'DEMO SAMPLE — not real zoning code';
  const districts = new Map<string, any>();
  for (const p of parcels) districts.set(`${p.municipalityId}/${p.zoning}`, {
    municipalityId: p.municipalityId, code: p.zoning, source: src, sourceAsOf: '2026-11-29',
    singleFamilyAllowed: p.singleFamilyAllowed, setbacksFt: p.setbacksFt, maxHeightFt: p.maxHeightFt, maxStories: p.maxStories, maxCoveragePct: p.maxCoveragePct, maxFar: p.maxFar,
  });
  importDistricts(db, [...districts.values()]);
  importHoas(db, [{ id: 'hoa-demo', allowedStyles: ['coastal', 'traditional'], source: src, sourceAsOf: '2026-11-29' }]);
  importParcels(db, parcels.map((p) => ({
    id: p.id, apn: p.apn, address: p.address, area: p.area, municipalityId: p.municipalityId, zoning: p.zoning,
    lotWidthFt: p.lotWidthFt, lotDepthFt: p.lotDepthFt, listPriceCents: p.listPriceCents, isTeardown: p.isTeardown, demolitionPriceCents: null,
    demolishable: p.demolishable, water: p.water, sewer: p.sewer, floodZone: p.floodZone, baseFloodElevationFt: p.baseFloodElevationFt,
    hoaId: p.hoaId, futureLandUse: p.futureLandUse, easementsSqFt: p.easementsSqFt, source: p.source, sourceAsOf: p.sourceAsOf,
  })));
}

export function seedDemo(db: DB, ownerEmail = 'owner@coastalpointe.demo') {
  const tenantId = 'coastal-pointe';
  return tx(db, () => {
    run(db, 'INSERT INTO tenants (id, name, kind, settings_json, created_at) VALUES (?,?,?,?,?)', tenantId, 'Coastal Pointe Homes', 'builder', JSON.stringify({ tier: 'full' }), now());
    installTemplates(db, tenantId);
    const owner = createAccount(db, tenantId, ownerEmail, 'Miguel', 'builder_owner');
    seedLand(db);
    for (const pl of plans) {
      const { builderId: _b, baseBuildPriceCents: _p, specSheetRef: _r, ...rest } = pl;
      run(db, 'INSERT INTO plans (id, tenant_id, json) VALUES (?,?,?)', pl.id, tenantId, JSON.stringify(rest));
    }
    // Coastal Pointe's own book: the two prices Miguel set.
    const ref = 'Miguel, Nov 29 2026';
    for (const [id, cents] of [['stairs-regular', 1_500_000], ['stairs-floating', 3_500_000]] as const) {
      run(db, "UPDATE library_items SET price_cents = ?, spec_sheet_ref = ?, price_state = 'builder_set' WHERE id = ? AND tenant_id = ?", cents, ref, id, tenantId);
      run(db, "INSERT INTO price_history (tenant_id, target_kind, target_id, price_cents, spec_sheet_ref, price_state, action, set_by, set_at) VALUES (?,?,?,?,?,'builder_set','set',?,?)", tenantId, 'item', id, cents, ref, owner.id, now());
    }
    return { tenantId, ownerKey: owner.apiKey, ownerId: owner.id };
  });
}
