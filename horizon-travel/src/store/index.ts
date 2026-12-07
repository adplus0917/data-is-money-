import type { Inquiry, InquiryStatus, PricedOption, TripRequest } from '../types.js';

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
    customerTotalUsd: number; horizonMarginUsd: number; registeredInResortProgram: boolean }): Promise<number>;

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
