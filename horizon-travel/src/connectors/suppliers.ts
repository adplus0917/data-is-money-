import type { Channel, Kind } from '../types.js';

/**
 * Every supplier in the master plan, with the commission levels published as of December 2026.
 * Rates are confirmed at registration - update them here when each account is approved.
 *
 * mode:
 *   sample - not registered yet; returns clearly-labeled sample prices so the site and desk can be built and tested
 *   portal - registered, but the supplier offers no API: advisors type the portal price into the desk
 *   live   - an API/feed connector is configured (set the env vars listed in `liveEnv`)
 */
export interface SupplierDef {
  id: string;
  name: string;
  channel: Channel;
  kinds: Kind[];
  landCommissionRate: number;
  airCommissionRate: number;
  wave: 1 | 2;
  notes: string;
  liveEnv?: string[];
}

export const SUPPLIERS: SupplierDef[] = [
  // Packagers - they build the one-price package and issue the air tickets
  { id: 'alg_vax', name: 'ALG Vacations (VAX)', channel: 'packager', kinds: ['package', 'stay'], landCommissionRate: 0.14, airCommissionRate: 0.05, wave: 1,
    notes: 'Funjet, Apple, Travel Impressions, United, Southwest Vacations. 13-15% international land. Register first.', liveEnv: ['ALG_VAX_API_URL', 'ALG_VAX_API_KEY'] },
  { id: 'vacation_express', name: 'Vacation Express', channel: 'packager', kinds: ['package', 'stay'], landCommissionRate: 0.11, airCommissionRate: 0.03, wave: 1,
    notes: '11%; 20% on rotating monthly promo resorts. Purpose-built for Mexico / Caribbean all-inclusives.' },
  { id: 'delta_vacations', name: 'Delta Vacations', channel: 'packager', kinds: ['package'], landCommissionRate: 0.10, airCommissionRate: 0, wave: 1,
    notes: 'Tiered, not published - 10% is a placeholder until the account shows the real tier. Fastest approval (~48h).' },
  { id: 'aa_vacations', name: 'AA Vacations', channel: 'packager', kinds: ['package'], landCommissionRate: 0.10, airCommissionRate: 0.03, wave: 1,
    notes: '10% hotel / 3% air. Accounting onboarding takes 2-3 weeks - start in week one.' },
  { id: 'pleasant', name: 'Pleasant Holidays', channel: 'packager', kinds: ['package'], landCommissionRate: 0.12, airCommissionRate: 0, wave: 2, notes: 'February, second wave. 10-15%, ~12% typical.' },
  { id: 'classic', name: 'Classic Vacations', channel: 'packager', kinds: ['package'], landCommissionRate: 0.15, airCommissionRate: 0, wave: 2, notes: 'February, luxury tier. Up to 15%.' },

  // Consolidators - standalone air; they issue the ticket, Horizon keeps the markup over net
  { id: 'centrav', name: 'Centrav', channel: 'consolidator', kinds: ['flight'], landCommissionRate: 0, airCommissionRate: 0, wave: 1,
    notes: 'Free; CLIA or TRUE. 77+ airlines. Commission ~14 days after ticketing.' },
  { id: 'skybird', name: 'Sky Bird (WINGS)', channel: 'consolidator', kinds: ['flight'], landCommissionRate: 0, airCommissionRate: 0, wave: 1,
    notes: 'Free; built for new agents. 90+ airlines. Weekly commission. Your quoted price is your selling price.' },
  { id: 'vax_air', name: 'VAX Consolidator Air', channel: 'consolidator', kinds: ['flight'], landCommissionRate: 0, airCommissionRate: 0, wave: 1,
    notes: 'Comes with the ALG account.' },

  // Resort advisor programs - book direct, and register packager bookings for rewards
  { id: 'palace', name: 'Palace PRO Agents', channel: 'resort_direct', kinds: ['stay', 'package'], landCommissionRate: 0.15, airCommissionRate: 0, wave: 1, notes: 'Base ~15%, tiered up to 20%.' },
  { id: 'iberostar', name: 'IberostarPro', channel: 'resort_direct', kinds: ['stay', 'package'], landCommissionRate: 0.14, airCommissionRate: 0, wave: 1, notes: '14% from start; 16% at JOIA; +1% after $5,000.' },
  { id: 'aic', name: 'AIC allinagents', channel: 'resort_direct', kinds: ['stay', 'package'], landCommissionRate: 0.15, airCommissionRate: 0, wave: 1, notes: 'Hard Rock Punta Cana, UNICO, AVA. 15%.' },
  { id: 'hyatt_inclusive', name: 'Hyatt Inclusive (AMRAgents)', channel: 'resort_direct', kinds: ['stay', 'package'], landCommissionRate: 0.10, airCommissionRate: 0, wave: 1, notes: 'Secrets, Dreams, Breathless. 10% direct; rewards stack.' },
  { id: 'riu', name: 'RIU Partner Club', channel: 'resort_direct', kinds: ['stay', 'package'], landCommissionRate: 0.10, airCommissionRate: 0, wave: 1, notes: 'Minimum 10%; points to free nights.' },

  // Cruise lines (CLIA-based registrations). Commission rate here is a planning placeholder - confirm at registration.
  { id: 'royal_caribbean', name: 'Royal Caribbean (CruisingPower)', channel: 'cruise_line', kinds: ['cruise'], landCommissionRate: 0.10, airCommissionRate: 0, wave: 1, notes: 'Rate placeholder - confirm in CruisingPower.' },
  { id: 'carnival', name: 'Carnival (GoCCL)', channel: 'cruise_line', kinds: ['cruise'], landCommissionRate: 0.10, airCommissionRate: 0, wave: 1, notes: 'Rate placeholder - confirm in GoCCL.' },
];

export const supplierById = (id: string) => SUPPLIERS.find(s => s.id === id);

/** Resorts, which brand program sells them direct, and which packagers carry them. */
export interface ResortDef { name: string; destination: string; brand: string; packagers: string[]; baseNightlyPerPerson: number }

export const RESORTS: ResortDef[] = [
  { name: 'Iberostar Selection Bavaro', destination: 'PUJ', brand: 'iberostar', packagers: ['alg_vax', 'vacation_express', 'delta_vacations'], baseNightlyPerPerson: 165 },
  { name: 'Hard Rock Hotel Punta Cana', destination: 'PUJ', brand: 'aic', packagers: ['alg_vax', 'vacation_express', 'aa_vacations'], baseNightlyPerPerson: 190 },
  { name: 'Riu Palace Punta Cana', destination: 'PUJ', brand: 'riu', packagers: ['alg_vax', 'vacation_express', 'delta_vacations', 'aa_vacations'], baseNightlyPerPerson: 150 },
  { name: 'Secrets Royal Beach Punta Cana', destination: 'PUJ', brand: 'hyatt_inclusive', packagers: ['alg_vax', 'delta_vacations'], baseNightlyPerPerson: 215 },
  { name: 'Moon Palace Cancun', destination: 'CUN', brand: 'palace', packagers: ['alg_vax', 'vacation_express', 'delta_vacations', 'aa_vacations'], baseNightlyPerPerson: 230 },
  { name: 'Iberostar Paraiso Maya', destination: 'CUN', brand: 'iberostar', packagers: ['alg_vax', 'vacation_express'], baseNightlyPerPerson: 155 },
  { name: 'Dreams Tulum', destination: 'CUN', brand: 'hyatt_inclusive', packagers: ['alg_vax', 'delta_vacations', 'aa_vacations'], baseNightlyPerPerson: 185 },
  { name: 'Riu Playacar', destination: 'CUN', brand: 'riu', packagers: ['alg_vax', 'vacation_express', 'aa_vacations'], baseNightlyPerPerson: 135 },
];

export const DESTINATIONS: Record<string, { name: string; international: boolean }> = {
  PUJ: { name: 'Punta Cana', international: true },
  CUN: { name: 'Cancun / Riviera Maya / Tulum', international: true },
  NAS: { name: 'Nassau, Bahamas', international: true },
  MBJ: { name: 'Montego Bay, Jamaica', international: true },
};

/** Departure airports a customer might realistically use instead. */
export const NEARBY_AIRPORTS: Record<string, string[]> = {
  TPA: ['PIE', 'SRQ', 'MCO'], MCO: ['TPA', 'SFB'], MIA: ['FLL', 'PBI'], FLL: ['MIA', 'PBI'], PBI: ['FLL', 'MIA'],
  JFK: ['EWR', 'LGA'], EWR: ['JFK', 'LGA'], LGA: ['JFK', 'EWR'], ORD: ['MDW'], MDW: ['ORD'],
  ATL: [], DFW: ['DAL'], IAH: ['HOU'], LAX: ['BUR', 'LGB', 'SNA'], BOS: ['PVD'],
};
