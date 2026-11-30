// What every new builder starts with: the STRUCTURE of the catalog and four
// pre-loaded schedules — never a price, never a duration. The platform carries
// zero fixed prices; each builder fills their own book.

import { library } from './seed.ts';
import type { TaskDef } from '../modules/11-schedule.ts';

// §4.1–4.16 at Entry / Mid / High + stairs, with every price removed.
export function templateLibrary() {
  return library.map(({ priceCents: _p, specSheetRef: _r, builderId: _b, ...rest }) => rest);
}

const t = (key: string, name: string, dependsOn: string[] = []): TaskDef => ({ key, name, durationDays: null, dependsOn });

// Sequence and dependencies only. Durations are the builder's (null = pending).
const FINISH: TaskDef[] = [
  t('rough_plumbing', 'Rough plumbing', ['dry_in']),
  t('rough_electrical', 'Rough electrical + low voltage', ['dry_in']),
  t('rough_hvac', 'Rough HVAC', ['dry_in']),
  t('rough_inspection', 'Rough inspections', ['rough_plumbing', 'rough_electrical', 'rough_hvac']),
  t('insulation', 'Insulation', ['rough_inspection']),
  t('drywall', 'Drywall', ['insulation']),
  t('interior_trim', 'Interior doors, trim + stairs', ['drywall']),
  t('cabinets_counters', 'Cabinets + countertops', ['drywall']),
  t('flooring_tile', 'Flooring + tile', ['cabinets_counters']),
  t('paint', 'Paint', ['interior_trim', 'flooring_tile']),
  t('fixtures_appliances', 'Fixtures, lighting + appliances', ['paint']),
  t('exterior_finishes', 'Exterior finishes', ['dry_in']),
  t('pool_outdoor', 'Pool + outdoor living', ['foundation']),
  t('landscaping', 'Driveway + landscaping', ['exterior_finishes', 'pool_outdoor']),
  t('final_inspections', 'Final inspections + CO', ['fixtures_appliances', 'landscaping']),
  t('closing', 'Walkthrough + keys', ['final_inspections']),
];

function shell(structure: TaskDef[], start: TaskDef[] = []): TaskDef[] {
  return [
    ...start,
    t('site_prep', 'Site prep + layout', start.length ? [start[start.length - 1].key] : []),
    t('foundation', 'Foundation / slab (to flood elevation if required)', ['site_prep']),
    ...structure,
    t('dry_in', 'Roof + windows + doors (dry-in)', [structure[structure.length - 1].key]),
    ...FINISH,
  ];
}

export function templateSchedules(): Array<{ id: string; name: string; tasks: TaskDef[] }> {
  return [
    { id: 'tpl-wood-panel', name: 'Wood panel home', tasks: shell([t('panel_delivery', 'Wood panel delivery', ['foundation']), t('structure', 'Set wall panels + floor/roof framing', ['panel_delivery'])]) },
    { id: 'tpl-concrete-panel', name: 'Concrete panel home', tasks: shell([t('panel_delivery', 'Concrete panel delivery', ['foundation']), t('structure', 'Crane-set concrete panels + roof structure', ['panel_delivery'])]) },
    { id: 'tpl-steel', name: 'Steel panel / framed home', tasks: shell([t('panel_delivery', 'Steel panel delivery', ['foundation']), t('structure', 'Set steel panels / framing + roof structure', ['panel_delivery'])]) },
    { id: 'tpl-teardown', name: 'Teardown + rebuild (wood panel)', tasks: shell(
      [t('panel_delivery', 'Wood panel delivery', ['foundation']), t('structure', 'Set wall panels + floor/roof framing', ['panel_delivery'])],
      [t('demo_permit', 'Demolition permit'), t('utility_disconnect', 'Utility disconnects', ['demo_permit']), t('demolition', 'Demolition + haul-off', ['utility_disconnect'])],
    ) },
  ];
}

// Which schedule task each checklist category belongs to (QC → schedule link).
export const QC_TASK_MAP: Record<string, string> = {
  structure: 'structure', stairs: 'interior_trim', railing: 'interior_trim', doors_trim: 'interior_trim',
  kitchen: 'cabinets_counters', cabinets: 'cabinets_counters', countertops: 'cabinets_counters',
  flooring: 'flooring_tile', primary_bath: 'fixtures_appliances', secondary_baths: 'fixtures_appliances', smart_mirror: 'fixtures_appliances',
  lighting: 'fixtures_appliances', appliances: 'fixtures_appliances', smart_home: 'rough_electrical', paint: 'paint',
  exterior: 'exterior_finishes', roof: 'dry_in', windows: 'dry_in', pool: 'pool_outdoor', outdoor_kitchen: 'pool_outdoor', code_required: 'foundation',
};
