import type { Booking, BookingStatus, Customer, Inquiry, InquiryStatus, LedgerEntry, LedgerKind, PricedOption, TripRequest } from '../types.js';

export interface NewInquiry {
  service: string; name: string; email: string; phone?: string; language: string;
  destination?: string; origin?: string; departDate?: string; returnDate?: string;
  adults: number; children: number; flexibility: Inquiry['flexibility']; notes?: string;
  customerId?: number;
}

export interface NewCustomer { email: string; name: string; phone?: string; language: string; source: string; referredBy?: number; marketingOptIn?: boolean }
export interface CustomerPatch { name?: string; phone?: string | null; language?: string; birthday?: string | null; notes?: string | null; tags?: string[]; marketingOptIn?: boolean }
export interface NewBooking {
  inquiryId: number; customerId?: number; observationId?: number; supplier: string; supplierConfirmation?: string; product?: string;
  customerTotalUsd: number; horizonMarginUsd: number; registeredInResortProgram: boolean;
  travelStartDate?: string; travelEndDate?: string; creditAppliedUsd?: number;
}
export interface NewLedger { customerId: number; kind: LedgerKind; amountUsd: number; bookingId?: number; expiresAt?: string; note: string; actor: string }

/** Random, readable referral code (no 0/O/1/I). */
export function newReferralCode(): string {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(7));
  return 'HZ' + [...bytes].map(b => abc[b % abc.length]).join('');
}

export interface ObservationRow {
  id: number; observedAt: string; supplier: string; channel: string; isSample: boolean;
  origin?: string | null; destination: string; product: string;
  departDate: string; departWeekday: number; nights: number; daysBeforeDeparture: number;
  customerTotalUsd: number; horizonMarginUsd: number; seasonTags: string[];
}

export interface Store {
  createInquiry(i: NewInquiry): Promise<Inquiry>;
  listInquiries(status?: InquiryStatus): Promise<Inquiry[]>;
  getInquiry(id: number): Promise<Inquiry | undefined>;
  updateInquiry(id: number, patch: { status?: InquiryStatus; advisorId?: string }, actor: string): Promise<Inquiry | undefined>;
  listEvents(inquiryId: number): Promise<{ at: string; actor: string; note: string }[]>;

  recordSearch(req: TripRequest, source: string, inquiryId?: number): Promise<number>;
  recordObservation(searchId: number, req: TripRequest, o: PricedOption, seasonTags: string[]): Promise<number>;
  observations(filter: { destination: string; origin?: string; product?: string }): Promise<ObservationRow[]>;

  recordBooking(b: NewBooking): Promise<number>;
  getBooking(id: number): Promise<Booking | undefined>;
  listBookings(f: { customerId?: number }): Promise<Booking[]>;
  updateBooking(id: number, patch: { status?: BookingStatus; travelStartDate?: string; travelEndDate?: string }): Promise<Booking | undefined>;

  // CRM
  findOrCreateCustomer(c: NewCustomer): Promise<{ customer: Customer; created: boolean }>;
  getCustomer(id: number): Promise<Customer | undefined>;
  getCustomerByEmail(email: string): Promise<Customer | undefined>;
  getCustomerByReferralCode(code: string): Promise<Customer | undefined>;
  listCustomers(q?: string): Promise<Customer[]>;
  updateCustomer(id: number, patch: CustomerPatch): Promise<Customer | undefined>;
  listInquiriesForCustomer(customerId: number): Promise<Inquiry[]>;

  // Horizon Circle ledger
  addLedger(e: NewLedger): Promise<LedgerEntry>;
  listLedger(customerId: number): Promise<LedgerEntry[]>;

  // Customer sign-in
  saveLoginToken(tokenHash: string, customerId: number, expiresAt: Date): Promise<void>;
  useLoginToken(tokenHash: string): Promise<number | undefined>;

  // Email outbox
  addOutbox(m: { to: string; subject: string; body: string }): Promise<number>;
  markOutbox(id: number, r: { sentAt?: Date; error?: string }): Promise<void>;
  listOutbox(limit?: number): Promise<{ id: number; createdAt: string; to: string; subject: string; body: string; sentAt?: string | null; error?: string | null }[]>;

  addFoundingTraveler(t: { name: string; email: string; interest?: string; language: string }): Promise<'added' | 'exists'>;
  countFoundingTravelers(): Promise<number>;

  addAlert(a: { advisorId?: string | null; inquiryId?: number | null; message: string }): Promise<void>;
  listAlerts(advisorId?: string): Promise<{ id: number; createdAt: string; advisorId?: string | null; inquiryId?: number | null; message: string; seen: boolean }[]>;

  close(): Promise<void>;
}

export function referenceFor(id: number, year = new Date().getFullYear()): string {
  return `HTG-${year}-${String(id).padStart(4, '0')}`;
}

export async function openStore(): Promise<Store> {
  if (process.env.DATABASE_URL) {
    const { PostgresStore } = await import('./postgres.js');
    return PostgresStore.connect(process.env.DATABASE_URL);
  }
  const { MemoryStore } = await import('./memory.js');
  console.warn('[store] DATABASE_URL not set - using in-memory store. Data is lost on restart. Do not run production like this.');
  return new MemoryStore();
}
