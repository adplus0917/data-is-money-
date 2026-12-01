// Smart Land v0.1 — TypeScript port of the Python engine (smartland/ package:
// rules/packs.py + rules/engine.py), wired behind the existing public parcel
// check (module 28). The platform is zero-dependency Node/TypeScript, so the
// engine is ported, not embedded: same pack format (rule_packs/*.json, the
// files validate against the original pydantic models), same honesty rules:
//
//   1. A number is only ever stated from a VERIFIED record with a citation.
//      Anything else comes back NO_SOURCE — never a guess.
//   2. A lot smaller than its district's table minimum is flagged
//      NEEDS_REVIEW ("existing-lot provisions govern") — the table minimum
//      alone never decides whether an existing lot can be built on.
//   3. A modifier whose condition cannot be evaluated from what we know
//      (e.g. corner-lot yards when corner status is unknown) surfaces BOTH
//      numbers as NEEDS_REVIEW instead of silently picking one.
//   4. Screening layers are labeled screening; the authority (e.g. EPC for
//      Hillsborough wetlands) is named in the pack records themselves.
//
// Coverage tiers (Smart Land design): A = verified cited pack · B = vendor
// data (not used by this port — no vendor feed is connected) · C = district
// known, no cited numbers · D = parcel + base layers only · UNZONED = a
// verified record says the jurisdiction has no zoning ordinance.

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface Citation { ordinance: string; section: string; url: string; retrieved: string; reviewer?: string | null }
export interface RuleRecord { key: string; value: unknown; unit?: string | null; citation?: Citation | null; status: string; note?: string | null }
export interface Modifier extends RuleRecord { when: Record<string, unknown> }
export interface DistrictPack { aliases: string[]; standards: RuleRecord[]; modifiers: Modifier[] }
export interface WorkflowStep { step: string; question: string; citation?: Citation | null; status: string; auto_layer_url?: string | null }
export interface CodeNote { id: string; applies_to?: string; rule: string; value: unknown; citation?: Citation | null; status: string; note?: string }
export interface RulePack {
  jurisdiction_id: string; name: string; code_url?: string | null;
  governed_by?: string | null; unzoned?: RuleRecord | null;
  districts: Record<string, DistrictPack>; provisions: Record<string, RuleRecord>;
  wetland_buffers: RuleRecord[]; water_sewer_workflow: WorkflowStep[]; code_notes?: CodeNote[];
}

export type CoverageTier = 'A' | 'B' | 'C' | 'D' | 'UNZONED';
export type FactStatus = 'VERIFIED' | 'OFFICIAL_DATA' | 'VENDOR' | 'SCREENING' | 'NEEDS_REVIEW' | 'NO_SOURCE';
export interface SmartFact { key: string; value: unknown; unit: string | null; status: FactStatus; citation: Citation | null; message: string | null }

const usable = (r: RuleRecord | null | undefined): boolean => !!r && r.status === 'VERIFIED' && r.citation != null;
export const normCode = (code: string): string => code.replace(/[\s\-_.]/g, '').toUpperCase();

// Keys that always get a fact (VERIFIED or NO_SOURCE) when a district matches.
// max_impervious_pct is the lot-coverage companion Miguel asked for: it stays
// a DISTINCT key from max_lot_coverage_pct (building coverage) — the two are
// never conflated.
const CORE_KEYS = [
  'min_lot_sqft', 'min_lot_width_ft', 'setback_front_ft', 'setback_side_ft',
  'setback_rear_ft', 'max_height_ft', 'max_lot_coverage_pct', 'max_impervious_pct', 'max_far',
];

// ---------- Pack loading (PackStore equivalent) ----------
let packCache: Map<string, RulePack> | null = null;

export function defaultPackDir(): string {
  // src/modules/smartland/engine.ts -> <root>/rule_packs
  return join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'rule_packs');
}

export function loadRulePacks(dir: string = process.env.SMARTLAND_PACK_DIR || defaultPackDir()): Map<string, RulePack> {
  if (packCache && dir === (process.env.SMARTLAND_PACK_DIR || defaultPackDir())) return packCache;
  const packs = new Map<string, RulePack>();
  if (existsSync(dir)) {
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.json')).sort()) {
      try {
        const p = JSON.parse(readFileSync(join(dir, f), 'utf8')) as RulePack;
        if (p && p.jurisdiction_id) packs.set(p.jurisdiction_id, p);
      } catch { /* a malformed pack file never takes the endpoint down */ }
    }
  }
  if (dir === (process.env.SMARTLAND_PACK_DIR || defaultPackDir())) packCache = packs;
  return packs;
}

export function findDistrict(pack: RulePack, code: string | null | undefined): { code: string; district: DistrictPack } | null {
  if (!code) return null;
  const n = normCode(code);
  for (const [k, d] of Object.entries(pack.districts)) {
    if (normCode(k) === n || (d.aliases ?? []).some((a) => normCode(a) === n)) return { code: k, district: d };
  }
  return null;
}

// Which pack governs a parcel, from the platform's own jurisdiction signals.
// 'hillsborough-unincorporated' is the county layer's municipality id;
// 'city-of-tampa' is the city id used by the jurisdiction layer/tests.
export function packIdForMunicipality(municipalityId: string | null | undefined): string | null {
  if (!municipalityId) return null;
  const m = municipalityId.toLowerCase();
  if (m === 'hillsborough-unincorporated' || m === 'us-fl-hillsborough-county') return 'us-fl-hillsborough-county';
  if (m === 'city-of-tampa' || m === 'us-fl-tampa' || (m.includes('tampa') && !m.includes('unincorporated'))) return 'us-fl-tampa';
  return null;
}

export interface EvalInput { zoningCode: string | null; lotSqFt: number | null; cornerLot?: boolean | null }
export interface EvalResult {
  tier: CoverageTier; jurisdictionId: string; jurisdictionName: string;
  district: string | null; facts: SmartFact[]; warnings: string[];
  codeNotes: CodeNote[]; wetlandBuffers: RuleRecord[]; waterSewerWorkflow: WorkflowStep[];
  provisions: Record<string, RuleRecord>;
}

const noSource = (key: string, msg: string): SmartFact => ({ key, value: null, unit: null, status: 'NO_SOURCE', citation: null, message: msg });

// ---------- The engine (rules/engine.py equivalent): a pure function ----------
export function evaluatePack(pack: RulePack, input: EvalInput): EvalResult {
  const warnings: string[] = [];
  const result: EvalResult = {
    tier: 'D', jurisdictionId: pack.jurisdiction_id, jurisdictionName: pack.name,
    district: null, facts: [], warnings,
    codeNotes: [], wetlandBuffers: pack.wetland_buffers.filter(usable),
    waterSewerWorkflow: pack.water_sewer_workflow.filter((s) => s.status === 'VERIFIED' && s.citation != null),
    provisions: Object.fromEntries(Object.entries(pack.provisions).filter(([, r]) => usable(r))),
  };

  // A verified "this place has no zoning" record outranks everything.
  if (usable(pack.unzoned)) { result.tier = 'UNZONED'; return result; }

  const found = findDistrict(pack, input.zoningCode);
  if (!found) {
    result.tier = input.zoningCode ? 'C' : 'D';
    return result;
  }
  result.district = found.code;
  const { district } = found;
  const byKey = new Map<string, RuleRecord>();
  for (const r of district.standards) if (!byKey.has(r.key)) byKey.set(r.key, r);

  const factFor = (r: RuleRecord): SmartFact => ({
    key: r.key, value: r.value, unit: r.unit ?? null, status: 'VERIFIED',
    citation: r.citation ?? null, message: r.note ?? null,
  });

  // Core keys: a cited number or an explicit NO_SOURCE — never silence.
  for (const key of CORE_KEYS) {
    const r = byKey.get(key);
    if (usable(r)) result.facts.push(factFor(r!));
    else result.facts.push(noSource(key, `No verified source carries ${key} for district ${found.code} in ${pack.name} yet.`));
  }
  // Any extra cited standards the district carries (area per dwelling unit,
  // corner yards, …) ride along as VERIFIED facts.
  for (const r of district.standards) {
    if (!CORE_KEYS.includes(r.key) && usable(r)) result.facts.push(factFor(r));
  }

  // Modifiers: conditions we cannot evaluate surface BOTH numbers for review.
  const parcelFacts: Record<string, unknown> = { corner_lot: input.cornerLot ?? null };
  for (const mod of district.modifiers ?? []) {
    if (!usable(mod)) continue;
    const entries = Object.entries(mod.when ?? {});
    const unknown = entries.filter(([k]) => parcelFacts[k] == null);
    const holds = entries.every(([k, v]) => parcelFacts[k] === v);
    if (unknown.length) {
      const base = byKey.get(mod.key);
      result.facts.push({
        key: mod.key, value: mod.value, unit: mod.unit ?? null, status: 'NEEDS_REVIEW', citation: mod.citation ?? null,
        message: `Depends on ${unknown.map(([k]) => k).join(', ')}, which this check does not know: base value ${base ? `${base.value}${base.unit ? ' ' + base.unit : ''}` : '—'}, conditional value ${mod.value}${mod.unit ? ' ' + mod.unit : ''}. A survey / the parcel record decides.`,
      });
    } else if (holds) {
      const i = result.facts.findIndex((f) => f.key === mod.key);
      const f = factFor(mod);
      if (i >= 0) result.facts[i] = f; else result.facts.push(f);
    }
  }

  // Guard: a lot below the table minimum is a review flag, never a verdict.
  const minLot = byKey.get('min_lot_sqft');
  if (usable(minLot) && typeof minLot!.value === 'number' && input.lotSqFt != null && input.lotSqFt < (minLot!.value as number)) {
    const msg = `Lot is ${Math.round(input.lotSqFt).toLocaleString('en-US')} sq ft; the ${found.code} table minimum is ${(minLot!.value as number).toLocaleString('en-US')} sq ft. Existing-lot provisions govern parcels like this — the table minimum alone never decides whether an existing lot can be built on. Flagged for review, not decided here.`;
    result.facts.push({ key: 'lot_vs_table_minimum', value: input.lotSqFt, unit: 'sqft', status: 'NEEDS_REVIEW', citation: minLot!.citation ?? null, message: msg });
    warnings.push(msg);
  }

  // Code notes that apply to this district (ALL, or naming the district).
  const code = found.code.toUpperCase();
  result.codeNotes = (pack.code_notes ?? []).filter((n) => {
    if (n.status !== 'VERIFIED' || !n.citation) return false;
    const applies = String(n.applies_to ?? '').toUpperCase();
    if (applies.includes('ALL')) return true;
    return applies.split(/[^A-Z0-9-]+/).includes(code);
  });

  result.tier = result.facts.some((f) => f.status === 'VERIFIED') ? 'A' : 'C';
  return result;
}

// Resolve the governing pack for a parcel from the platform's signals, then
// evaluate. Falls back to a district match that exists in exactly ONE loaded
// pack (codes like CN/CG/CI exist in both packs and stay ambiguous -> null).
export function evaluateForParcel(
  packs: Map<string, RulePack>,
  signals: { municipalityId: string | null; zoningSourceMunicipality: string | null; zoningCode: string | null; lotSqFt: number | null; cornerLot?: boolean | null },
): EvalResult | null {
  let pack: RulePack | undefined;
  const pid = packIdForMunicipality(signals.zoningSourceMunicipality) ?? packIdForMunicipality(signals.municipalityId);
  if (pid) pack = packs.get(pid);
  if (!pack && signals.zoningCode) {
    const matches = [...packs.values()].filter((p) => findDistrict(p, signals.zoningCode));
    if (matches.length === 1) pack = matches[0];
  }
  if (!pack) return null;
  return evaluatePack(pack, { zoningCode: signals.zoningCode, lotSqFt: signals.lotSqFt, cornerLot: signals.cornerLot ?? null });
}
