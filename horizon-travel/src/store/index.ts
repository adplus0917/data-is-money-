import type { Customer, Inquiry, InquiryStatus, LedgerEntry, LedgerKind, PricedOption, SavedSearch, TripRequest } from '../types.js';

export interface NewCustomer {
  name: string; email: string; phone?: string; homeAirport?: string; birthday?: string;
  language: string; passwordHash: string; referralCode: string; referredBy?: number;
}

export interface CircleStats {
  rollingSpendUsd: number;   // booked spend credited in the last 12 months
  pointsBalance: number;
  pointsExpiringSoon: number; // unspent points expiring within 60 days
  lastTripAt?: string | null; // most recent booking credited to this customer
}

export interface NewInquiry {
  service: string; name: string; email: string; phone?: string; language: string;
  destination?: string; origin?: string; departDate?: string; returnDate?: string;
  adults: number; children: number; flexibility: Inquiry['flexibility']; notes?: string;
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

  recordBooking(b: { inquiryId: number; observationId?: number; supplier: string; supplierConfirmation?: string;
    customerTotalUsd: number; horizonMarginUsd: number; registeredInResortProgram: boolean; customerId?: number }): Promise<number>;

  addFoundingTraveler(t: { name: string; email: string; interest?: string; language: string }): Promise<'added' | 'exists'>;
  countFoundingTravelers(): Promise<number>;

  addAlert(a: { advisorId?: string | null; inquiryId?: number | null; message: string }): Promise<void>;
  listAlerts(advisorId?: string): Promise<{ id: number; createdAt: string; advisorId?: string | null; inquiryId?: number | null; message: string; seen: boolean }[]>;

  // ---- Horizon Circle ----
  createCustomer(c: NewCustomer): Promise<Customer>;
  getCustomerByEmail(email: string): Promise<(Customer & { passwordHash: string }) | undefined>;
  getCustomerById(id: number): Promise<Customer | undefined>;
  getCustomerByReferralCode(code: string): Promise<Customer | undefined>;
  updateCustomerProfile(id: number, patch: { name?: string; phone?: string; homeAirport?: string; birthday?: string; language?: string }): Promise<Customer | undefined>;
  listCustomers(): Promise<Customer[]>;

  createCustomerSession(tokenHash: string, customerId: number, expiresAt: string): Promise<void>;
  customerForSession(tokenHash: string): Promise<Customer | undefined>;
  deleteCustomerSession(tokenHash: string): Promise<void>;

  /** Credit rows carry pointsRemaining + expiresAt; debit rows consume the oldest credits first (FIFO). */
  addLedgerCredit(e: { customerId: number; kind: LedgerKind; points: number; spendUsd?: number; bookingId?: number; note?: string; expiresAt?: string }): Promise<LedgerEntry>;
  addLedgerDebit(e: { customerId: number; kind: LedgerKind; points: number; note?: string }): Promise<LedgerEntry>;
  listLedger(customerId: number): Promise<LedgerEntry[]>;
  /** Writes 'expire' rows for credit lots past expiry that still hold points. Returns points expired. */
  expirePoints(customerId: number, nowIso: string): Promise<number>;
  circleStats(customerId: number, nowIso: string): Promise<CircleStats>;
  hasLedgerKind(customerId: number, kind: LedgerKind): Promise<boolean>;
  lastLedgerKindAt(customerId: number, kind: LedgerKind): Promise<string | null>;

  createSavedSearch(customerId: number, params: TripRequest): Promise<SavedSearch>;
  listSavedSearches(customerId?: number): Promise<SavedSearch[]>;
  updateSavedSearch(id: number, patch: { lastBestUsd?: number; lastCheckedAt?: string; lastAlertedUsd?: number }): Promise<void>;
  deleteSavedSearch(customerId: number, id: number): Promise<boolean>;

  addCustomerAlert(customerId: number, message: string): Promise<void>;
  listCustomerAlerts(customerId: number): Promise<{ id: number; createdAt: string; message: string; seen: boolean }[]>;

  linkBookingCustomer(bookingId: number, customerId: number): Promise<void>;
  customerBookings(customerId: number): Promise<{ id: number; createdAt: string; supplier: string; customerTotalUsd: number; destination?: string | null; departDate?: string | null }[]>;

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
