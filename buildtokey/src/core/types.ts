// Core data model — Coastal Pointe Platform, Phase 1.
// Rules carried from the master package:
//  - Money is integer cents. Never floats.
//  - Every data row carries provenance (source/sourceAsOf or specSheetRef).
//  - builderId on every tenant-owned row (multi-tenant from day one).

export type Money = number; // integer cents

export type Level = 'entry' | 'mid' | 'high';

// The four build paths (spec 12C): stick-built on site, or plans sent to a concrete-panel,
// all-metal or wood-panel manufacturer.
export type StructuralSystem = 'stick_built' | 'wood_panel' | 'concrete_panel' | 'steel';

export interface Provenance {
  source: string;     // e.g. "Regrid parcel feed", "Hillsborough County LDC", "DEMO SAMPLE"
  sourceAsOf: string; // ISO date
}

export interface Parcel extends Provenance {
  id: string;
  apn: string;
  address: string;
  area: string;                 // launch-area key, e.g. "south-tampa"
  // Phase 1 geometry: rectangular lot. Phase 2 swaps in a PostGIS polygon
  // with an inward buffer per setback edge (see db/schema.sql).
  lotWidthFt: number;
  lotDepthFt: number;
  listPriceCents: Money | null; // null = land price unknown -> blocks approval
  isTeardown: boolean;
  demolitionPriceCents: Money | null; // only meaningful when isTeardown
  zoning: string;
  singleFamilyAllowed: boolean; // P2.1
  municipalityId: string;       // P2.2
  setbacksFt: { front: number; rear: number; side: number }; // P2.3
  maxHeightFt: number;          // P2.4
  maxStories: number;           // P2.4
  maxCoveragePct: number;       // P2.5  (0-100)
  maxFar: number | null;        // P2.5  floor-area ratio, null if the code has none
  water: 'public' | 'well_required' | 'unknown';          // P2.6
  sewer: 'public' | 'septic_feasible' | 'septic_infeasible' | 'unknown'; // P2.7
  floodZone: string;            // P2.8
  baseFloodElevationFt: number | null; // P2.8
  hoaId: string | null;         // P2.9
  hoaAllowedStyles: string[] | null; // P2.9, null = no restriction
  futureLandUse: string;        // P2.10 info only
  easementsSqFt: number;        // P2.11 area lost to easements inside the buildable zone
  demolishable: boolean | null; // P2.12 teardown only
}

export interface BuildableEnvelope {
  parcelId: string;
  buildable: boolean;           // false = parcel removed/flagged
  maxFootprintSqFt: number;
  maxTotalSqFt: number;
  maxStories: number;
  maxHeightFt: number;
  poolFits: boolean;
  rearYardFt: number;
  allowedStyles: string[] | null;
  reasons: string[];            // plain language, shown to the buyer
  blockers: string[];           // plain language, why it can't be built
}

export interface Plan {
  id: string;
  builderId: string;
  name: string;
  // Interior layout is the plan. Elevations (exterior styles) swap on top of it.
  elevations: string[];         // e.g. ['modern','coastal','mediterranean']
  sqFt: number;
  footprintSqFt: number;
  footprintWidthFt: number;
  footprintDepthFt: number;
  beds: number;
  bathsFull: number;
  bathsHalf: number;
  stories: number;
  heightFt: number;
  garageCars: number;
  primaryOnMain: boolean;
  baseBuildPriceCents: Money | null; // null = price pending (R6)
  priceState?: PriceState;
  specSheetRef: string | null;
}

export interface LibraryItem {
  id: string;
  builderId: string;
  section: string;   // '4.8' etc. from the question catalog
  category: string;  // 'stairs' | 'countertops' | ...
  name: string;
  level: Level;
  priceCents: Money | null;       // null = "price pending — from spec sheet" (R6)
  isDefault: boolean;             // the base-build choice in this category, $0 delta
  specSheetRef: string | null;
  priceState?: PriceState;        // 'suggested' = preliminary, blocks freeze until the builder confirms
}

// Price state machine (patent candidate 4): unset -> suggested -> builder_set.
// Only builder_set prices can be frozen into an approved register.
export type PriceState = 'unset' | 'suggested' | 'builder_set';

export type LineKind = 'land' | 'demolition' | 'base_build' | 'included' | 'option';

export interface RegisterLine {
  kind: LineKind;
  label: string;
  priceCents: Money | null;   // null blocks approval
  itemId?: string;
  preliminary?: boolean;      // suggested price, not yet confirmed by the builder — blocks approval
  category?: string;
  level?: Level;
  note?: string;
}

export interface Register {
  projectId: string;
  lines: RegisterLine[];
  totalCents: Money;          // sum of priced lines so far (incl. suggested) — a running figure, never "the price"
  finalTotalCents: Money | null;       // null while any line is unpriced or only suggested
  preliminaryTotalCents: Money | null; // set only when suggested prices are in the sum — always shown labeled
  pendingCount: number;
  pendingLabels: string[];
  preliminaryLabels: string[];
  budgetCents: Money;
  remainingCents: Money;
  overBudget: boolean;
  frozen: boolean;
}

export interface Intake {
  budgetCents: Money;               // Q1.1 — the gate
  intent: 'new_construction' | 'teardown_rebuild' | 'build_on_my_land' | 'not_sure'; // Q1.2
  area: string;                     // where to live
  ownsLand: boolean;
  timeline: string;
  financing: 'cash' | 'construction_loan_approved' | 'not_started' | 'mortgage_after_build' | 'not_sure';
  homeFor: string;
  builtBefore: boolean;
  contact: { name: string; email: string; phone: string };
}

export interface Project {
  id: string;
  builderId: string;
  intake: Intake;
  parcelId: string | null;
  planId: string | null;
  elevation: string | null;
  structuralSystem: StructuralSystem;
  selections: Record<string, string>; // category -> libraryItemId
  status: 'draft' | 'approved';
  approvedRegister: Register | null;
  approvedAt: string | null;
  approvalHash: string | null;
}

export interface Tradeoff {
  category: string;
  from: string;
  to: string;
  savesCents: Money;
}
