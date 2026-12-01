// Seed data for Phase 1.
// PRICES: only the two stair prices are Miguel's. Every other option is null =
// "price pending — from spec sheet" until Miguel loads his sheets (R6).
// PARCELS: fictional DEMO SAMPLE parcels shaped like South Tampa lots so the
// envelope math can be exercised. Replace with the licensed feed (Regrid) import.

import type { LibraryItem, Level, Parcel, Plan } from './types.ts';
import type { Catalog } from './register.ts';

export const BUILDER = 'coastal-pointe';

const DEMO = { source: 'DEMO SAMPLE — not real parcel data', sourceAsOf: '2026-11-29' };

export const parcels: Parcel[] = [
  {
    ...DEMO, id: 'p-a', apn: 'DEMO-0001', address: 'Sample Lot A, South Tampa', area: 'south-tampa',
    lotWidthFt: 60, lotDepthFt: 130, listPriceCents: 30_000_000, isTeardown: false, demolitionPriceCents: null,
    zoning: 'RS-60', singleFamilyAllowed: true, municipalityId: 'city-of-tampa',
    setbacksFt: { front: 25, rear: 20, side: 7 }, maxHeightFt: 35, maxStories: 2, maxCoveragePct: 45, maxFar: null,
    water: 'public', sewer: 'public', floodZone: 'AE', baseFloodElevationFt: 11, hoaId: null, hoaAllowedStyles: null,
    futureLandUse: 'Residential-10', easementsSqFt: 0, demolishable: null,
  },
  {
    ...DEMO, id: 'p-b', apn: 'DEMO-0002', address: 'Sample Teardown B, South Tampa', area: 'south-tampa',
    lotWidthFt: 75, lotDepthFt: 150, listPriceCents: null, isTeardown: true, demolitionPriceCents: null,
    zoning: 'RS-75', singleFamilyAllowed: true, municipalityId: 'city-of-tampa',
    setbacksFt: { front: 25, rear: 35, side: 7 }, maxHeightFt: 35, maxStories: 2, maxCoveragePct: 40, maxFar: null,
    water: 'public', sewer: 'public', floodZone: 'X', baseFloodElevationFt: null, hoaId: null, hoaAllowedStyles: null,
    futureLandUse: 'Residential-6', easementsSqFt: 0, demolishable: true,
  },
  {
    ...DEMO, id: 'p-c', apn: 'DEMO-0003', address: 'Sample Lot C (HOA), South Tampa', area: 'south-tampa',
    lotWidthFt: 50, lotDepthFt: 110, listPriceCents: null, isTeardown: false, demolitionPriceCents: null,
    zoning: 'RS-50', singleFamilyAllowed: true, municipalityId: 'city-of-tampa',
    setbacksFt: { front: 20, rear: 15, side: 5 }, maxHeightFt: 30, maxStories: 2, maxCoveragePct: 40, maxFar: 0.6,
    water: 'public', sewer: 'public', floodZone: 'X', baseFloodElevationFt: null, hoaId: 'hoa-demo', hoaAllowedStyles: ['coastal', 'traditional'],
    futureLandUse: 'Residential-10', easementsSqFt: 150, demolishable: null,
  },
  {
    ...DEMO, id: 'p-d', apn: 'DEMO-0004', address: 'Sample Parcel D (commercial zoning)', area: 'south-tampa',
    lotWidthFt: 80, lotDepthFt: 120, listPriceCents: null, isTeardown: false, demolitionPriceCents: null,
    zoning: 'CG', singleFamilyAllowed: false, municipalityId: 'city-of-tampa',
    setbacksFt: { front: 10, rear: 10, side: 0 }, maxHeightFt: 45, maxStories: 3, maxCoveragePct: 80, maxFar: null,
    water: 'public', sewer: 'public', floodZone: 'X', baseFloodElevationFt: null, hoaId: null, hoaAllowedStyles: null,
    futureLandUse: 'Community Commercial', easementsSqFt: 0, demolishable: null,
  },
];

const ALL_STYLES = ['modern', 'contemporary', 'coastal', 'mediterranean', 'farmhouse', 'ranch', 'traditional'];

export const plans: Plan[] = [
  { id: 'pl-1', builderId: BUILDER, name: 'The Bayshore', elevations: ALL_STYLES, sqFt: 3400, footprintSqFt: 1900, footprintWidthFt: 40, footprintDepthFt: 48,
    beds: 4, bathsFull: 3, bathsHalf: 1, stories: 2, heightFt: 32, garageCars: 2, primaryOnMain: false, baseBuildPriceCents: null, specSheetRef: null },
  { id: 'pl-2', builderId: BUILDER, name: 'The Palma Ceia', elevations: ALL_STYLES, sqFt: 4600, footprintSqFt: 2600, footprintWidthFt: 52, footprintDepthFt: 50,
    beds: 5, bathsFull: 4, bathsHalf: 1, stories: 2, heightFt: 34, garageCars: 3, primaryOnMain: true, baseBuildPriceCents: null, specSheetRef: null },
  { id: 'pl-3', builderId: BUILDER, name: 'The Davis', elevations: ['coastal', 'traditional', 'farmhouse'], sqFt: 2400, footprintSqFt: 1250, footprintWidthFt: 34, footprintDepthFt: 37,
    beds: 3, bathsFull: 2, bathsHalf: 1, stories: 2, heightFt: 28, garageCars: 2, primaryOnMain: false, baseBuildPriceCents: null, specSheetRef: null },
  { id: 'pl-4', builderId: BUILDER, name: 'The Ballast Point (one story)', elevations: ['modern', 'ranch', 'mediterranean'], sqFt: 2900, footprintSqFt: 2900, footprintWidthFt: 58, footprintDepthFt: 50,
    beds: 4, bathsFull: 3, bathsHalf: 0, stories: 1, heightFt: 22, garageCars: 2, primaryOnMain: true, baseBuildPriceCents: null, specSheetRef: null },
];

// Question catalog sections → categories. Names describe the level only;
// brands/models come from Miguel's sheets, never invented.
const CATS: Array<{ section: string; category: string; title: string; names?: Record<Level, string> }> = [
  { section: '4.1', category: 'kitchen', title: 'Kitchen package' },
  { section: '4.2', category: 'primary_bath', title: 'Primary bathroom' },
  { section: '4.2', category: 'smart_mirror', title: 'Primary bath mirror', names: { entry: 'Standard mirror', mid: 'LED mirror + defogger', high: 'Smart mirror with display + scenes' } },
  { section: '4.3', category: 'secondary_baths', title: 'Secondary baths + powder' },
  { section: '4.4', category: 'flooring', title: 'Tile & flooring', names: { entry: 'Standard tile / LVP', mid: 'Large-format tile / premium LVP / engineered wood', high: 'Stone / high-end wood / designer tile' } },
  { section: '4.5', category: 'cabinets', title: 'Cabinets', names: { entry: 'Stock cabinets', mid: 'Semi-custom soft-close', high: 'Full custom' } },
  { section: '4.6', category: 'countertops', title: 'Countertops', names: { entry: 'Laminate / entry solid surface', mid: 'Quartz or granite', high: 'Premium quartz, quartzite, marble, waterfall' } },
  { section: '4.7', category: 'doors_trim', title: 'Interior doors, trim & hardware' },
  { section: '4.8', category: 'railing', title: 'Stair railing', names: { entry: 'Standard railing', mid: 'Metal / mixed railing', high: 'Glass / custom railing' } },
  { section: '4.9', category: 'smart_home', title: 'Smart home', names: { entry: 'Standard', mid: 'Smart thermostat, lighting, doorbell, locks', high: 'Whole-home integrated' } },
  { section: '4.10', category: 'lighting', title: 'Lighting & electrical' },
  { section: '4.11', category: 'appliances', title: 'Appliances' },
  { section: '4.12', category: 'exterior', title: 'Exterior finishes' },
  { section: '4.13', category: 'roof', title: 'Roof', names: { entry: 'Architectural shingle', mid: 'Upgraded shingle or standard metal', high: 'Premium metal, tile, slate-look' } },
  { section: '4.14', category: 'windows', title: 'Windows & patio doors' },
  { section: '4.15', category: 'pool', title: 'Pool', names: { entry: 'Standard pool, finish, equipment', mid: 'Upgraded finish + water feature or spa + decking', high: 'Custom design, integrated spa, premium finishes, lighting + automation' } },
  { section: '4.15', category: 'outdoor_kitchen', title: 'Outdoor kitchen', names: { entry: 'Grill station', mid: 'Built-in grill + counter + refrigeration', high: 'Full outdoor kitchen' } },
  { section: '4.15', category: 'outdoor_living', title: 'Outdoor living (VIP outdoor design)', names: { entry: 'Covered patio + lighting', mid: 'Summer pavilion, fire feature, landscape lighting', high: 'Full VIP outdoor design: pavilion, fire + water features, landscape, audio' } },
  { section: '4.16', category: 'paint', title: 'Paint & interior finishes' },
];

export const CATEGORY_TITLES: Record<string, string> = { stairs: 'Stairs', build_path: 'Build path', ...Object.fromEntries(CATS.map((c) => [c.category, c.title])) };

const LEVEL_WORD: Record<Level, string> = { entry: 'Entry', mid: 'Mid', high: 'High' };

export const library: LibraryItem[] = [
  // The only two option prices Miguel has set.
  { id: 'stairs-regular', builderId: BUILDER, section: '4.8', category: 'stairs', name: 'Regular stairs', level: 'entry', priceCents: 1_500_000, isDefault: true, specSheetRef: 'Miguel, Nov 29 2026' },
  // The four build paths as price lines — used only when a builder turns on per-path pricing.
  ...(['stick_built', 'wood_panel', 'concrete_panel', 'steel'] as const).map((p): LibraryItem => ({
    id: `build_path-${p}`, builderId: BUILDER, section: '12C', category: 'build_path',
    name: ({ stick_built: 'Build it yourself (stick-built)', wood_panel: 'Wood-panel manufacturer', concrete_panel: 'Concrete-panel manufacturer', steel: 'All-metal manufacturer' } as const)[p],
    level: 'entry', priceCents: null, isDefault: false, specSheetRef: null,
  })),
  { id: 'stairs-floating', builderId: BUILDER, section: '4.8', category: 'stairs', name: 'Floating stairs', level: 'high', priceCents: 3_500_000, isDefault: false, specSheetRef: 'Miguel, Nov 29 2026' },
  ...CATS.flatMap((c) =>
    (['entry', 'mid', 'high'] as Level[]).map((level): LibraryItem => ({
      id: `${c.category}-${level}`,
      builderId: BUILDER,
      section: c.section,
      category: c.category,
      name: c.names ? c.names[level] : `${c.title} — ${LEVEL_WORD[level]}`,
      level,
      priceCents: null,
      isDefault: level === 'entry',
      specSheetRef: null,
    })),
  ),
];

export function makeCatalog(): Catalog {
  return {
    parcels: new Map(parcels.map((p) => [p.id, structuredClone(p)])),
    plans: new Map(plans.map((p) => [p.id, structuredClone(p)])),
    library: new Map(library.map((i) => [i.id, structuredClone(i)])),
  };
}
