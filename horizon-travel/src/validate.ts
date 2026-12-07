import type { Flexibility, Kind, TripRequest } from './types.js';
import { isValidDate, daysBetween } from './brain/dates.js';
import { DESTINATIONS } from './connectors/suppliers.js';

export class BadRequest extends Error {}

const KINDS: Kind[] = ['package', 'flight', 'stay', 'cruise'];
const FLEX: Flexibility[] = ['exact', '3', '7', 'month'];
const IATA = /^[A-Z]{3}$/;

const str = (v: unknown, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const int = (v: unknown, min: number, max: number, dflt: number) => {
  const n = v === undefined || v === '' ? dflt : Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new BadRequest(`must be a whole number from ${min} to ${max}`);
  return n;
};

export function parseTrip(b: any, today = new Date().toISOString().slice(0, 10)): TripRequest {
  const kind = str(b.kind) as Kind;
  if (!KINDS.includes(kind)) throw new BadRequest('kind must be package, flight, stay or cruise');
  const destination = str(b.destination).toUpperCase();
  if (!IATA.test(destination)) throw new BadRequest('destination must be a 3-letter airport code, e.g. PUJ');
  const origin = str(b.origin).toUpperCase() || undefined;
  if (origin && !IATA.test(origin)) throw new BadRequest('origin must be a 3-letter airport code, e.g. TPA');
  if ((kind === 'package' || kind === 'flight') && !origin) throw new BadRequest('origin is required for packages and flights');
  const departDate = str(b.departDate);
  if (!isValidDate(departDate)) throw new BadRequest('departDate must be YYYY-MM-DD');
  const lead = daysBetween(today, departDate);
  if (lead < 2) throw new BadRequest('departDate must be at least 2 days from today');
  if (lead > 360) throw new BadRequest('departDate must be within the next 360 days');
  const flexibility = (str(b.flexibility) || 'exact') as Flexibility;
  if (!FLEX.includes(flexibility)) throw new BadRequest('flexibility must be exact, 3, 7 or month');
  let nights: number, adults: number, children: number;
  try { nights = int(b.nights, 1, 30, 7); } catch (e) { throw new BadRequest('nights ' + (e as Error).message); }
  try { adults = int(b.adults, 1, 9, 2); } catch (e) { throw new BadRequest('adults ' + (e as Error).message); }
  try { children = int(b.children, 0, 8, 0); } catch (e) { throw new BadRequest('children ' + (e as Error).message); }
  return { kind, origin, destination, departDate, nights, adults, children, flexibility,
    international: DESTINATIONS[destination]?.international ?? (b.international !== false) };
}

const SERVICES = ['cruise', 'package', 'stay', 'jet', 'group', 'flight'];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function parseInquiry(b: any) {
  const name = str(b.name, 120);
  const email = str(b.email, 200).toLowerCase();
  if (!name) throw new BadRequest('name is required');
  if (!EMAIL.test(email)) throw new BadRequest('a valid email is required');
  const service = str(b.service) || 'package';
  if (!SERVICES.includes(service)) throw new BadRequest(`service must be one of ${SERVICES.join(', ')}`);
  const departDate = str(b.departDate) || undefined;
  const returnDate = str(b.returnDate) || undefined;
  if (departDate && !isValidDate(departDate)) throw new BadRequest('departDate must be YYYY-MM-DD');
  if (returnDate && !isValidDate(returnDate)) throw new BadRequest('returnDate must be YYYY-MM-DD');
  if (departDate && returnDate && returnDate < departDate) throw new BadRequest('returnDate is before departDate');
  const flexibility = (str(b.flexibility) || 'exact') as Flexibility;
  if (!FLEX.includes(flexibility)) throw new BadRequest('flexibility must be exact, 3, 7 or month');
  return {
    service, name, email, phone: str(b.phone, 40) || undefined, language: str(b.language) === 'es' ? 'es' : 'en',
    destination: str(b.destination, 60) || undefined, origin: str(b.origin, 10).toUpperCase() || undefined,
    departDate, returnDate, adults: int(b.adults, 1, 99, 2), children: int(b.children, 0, 99, 0), flexibility,
    notes: str(b.notes, 2000) || undefined,
  };
}

export { str, EMAIL };
