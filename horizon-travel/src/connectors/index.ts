import type { SupplierQuote, TripRequest } from '../types.js';
import { SUPPLIERS, type SupplierDef } from './suppliers.js';
import { SampleConnector } from './sample.js';

/**
 * One small connector per supplier. Each sends the search in the supplier's format and returns
 * prices in the Brain's common format (SupplierQuote). Adding a supplier = adding one connector.
 */
export interface Connector {
  def: SupplierDef;
  mode: 'sample' | 'live' | 'portal';
  search(req: TripRequest): Promise<SupplierQuote[]>;
}

/**
 * Template for a live connector. Each supplier's API contract is only available after registration,
 * so the request/response mapping is written then. The rules every live connector must follow:
 *   - never scrape a portal against the supplier's terms
 *   - return isSample: false only for prices the supplier just returned
 *   - time out (the fan-out gives each connector SUPPLIER_TIMEOUT_MS) rather than hang the search
 */
export class LiveConnectorNotConfigured implements Connector {
  mode = 'live' as const;
  constructor(public def: SupplierDef) {}
  async search(): Promise<SupplierQuote[]> {
    throw new Error(`${this.def.name}: live connector not written yet - set CONNECTOR_${this.def.id.toUpperCase()}=sample or portal until the API contract is in hand`);
  }
}

/** Portal-only suppliers return nothing automatically: the advisor records the portal price in the desk. */
export class PortalConnector implements Connector {
  mode = 'portal' as const;
  constructor(public def: SupplierDef) {}
  async search(): Promise<SupplierQuote[]> { return []; }
}

/**
 * Mode per supplier comes from env: CONNECTOR_ALG_VAX=live|portal|sample|off
 * Default: sample for wave-1 suppliers, off for wave-2 (they register in February).
 */
export function buildConnectors(env: NodeJS.ProcessEnv = process.env): Connector[] {
  const out: Connector[] = [];
  for (const def of SUPPLIERS) {
    const mode = (env[`CONNECTOR_${def.id.toUpperCase()}`] ?? (def.wave === 1 ? 'sample' : 'off')).toLowerCase();
    if (mode === 'off') continue;
    if (mode === 'sample') out.push(new SampleConnector(def));
    else if (mode === 'portal') out.push(new PortalConnector(def));
    else if (mode === 'live') out.push(new LiveConnectorNotConfigured(def));
    else throw new Error(`CONNECTOR_${def.id.toUpperCase()} has unknown mode "${mode}"`);
  }
  return out;
}
