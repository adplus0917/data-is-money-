import type { Inquiry, InquiryStatus, PricedOption, TripRequest } from '../types.js';
import { referenceFor, type NewInquiry, type ObservationRow, type Store } from './index.js';
import { daysBetween, weekday } from '../brain/dates.js';

/** In-memory store for development and tests. Same behaviour as PostgresStore. */
export class MemoryStore implements Store {
  private inquiries: Inquiry[] = [];
  private events: { inquiryId: number; at: string; actor: string; note: string }[] = [];
  private searches: { id: number; req: TripRequest; source: string }[] = [];
  private obs: ObservationRow[] = [];
  private bookings: unknown[] = [];
  private founders: { email: string }[] = [];
  private alerts: { id: number; createdAt: string; advisorId?: string | null; inquiryId?: number | null; message: string; seen: boolean }[] = [];

  async createInquiry(i: NewInquiry): Promise<Inquiry> {
    const id = this.inquiries.length + 1;
    const inq: Inquiry = { id, reference: referenceFor(id), createdAt: new Date().toISOString(), status: 'new', advisorId: null, ...i };
    this.inquiries.push(inq);
    this.events.push({ inquiryId: id, at: inq.createdAt, actor: 'website', note: 'Inquiry received' });
    return inq;
  }
  async listInquiries(status?: InquiryStatus) {
    return this.inquiries.filter(i => !status || i.status === status).slice().reverse();
  }
  async getInquiry(id: number) { return this.inquiries.find(i => i.id === id); }
  async updateInquiry(id: number, patch: { status?: InquiryStatus; advisorId?: string }, actor: string) {
    const inq = this.inquiries.find(i => i.id === id);
    if (!inq) return undefined;
    if (patch.status && patch.status !== inq.status) {
      this.events.push({ inquiryId: id, at: new Date().toISOString(), actor, note: `Status ${inq.status} -> ${patch.status}` });
      inq.status = patch.status;
    }
    if (patch.advisorId && patch.advisorId !== inq.advisorId) {
      this.events.push({ inquiryId: id, at: new Date().toISOString(), actor, note: `Assigned to ${patch.advisorId}` });
      inq.advisorId = patch.advisorId;
    }
    return inq;
  }
  async listEvents(inquiryId: number) {
    return this.events.filter(e => e.inquiryId === inquiryId).map(({ at, actor, note }) => ({ at, actor, note }));
  }

  async recordSearch(req: TripRequest, source: string) {
    const id = this.searches.length + 1;
    this.searches.push({ id, req, source });
    return id;
  }
  async recordObservation(_searchId: number, req: TripRequest, o: PricedOption, seasonTags: string[]) {
    const id = this.obs.length + 1;
    this.obs.push({
      id, observedAt: new Date().toISOString(), supplier: o.supplier, channel: o.channel, isSample: o.isSample,
      origin: req.origin ?? null, destination: req.destination, product: o.product,
      departDate: o.departDate, departWeekday: weekday(o.departDate), nights: o.nights,
      daysBeforeDeparture: daysBetween(new Date().toISOString().slice(0, 10), o.departDate),
      customerTotalUsd: o.customerTotalUsd, horizonMarginUsd: o.horizonMarginUsd, seasonTags,
    });
    return id;
  }
  async observations(f: { destination: string; origin?: string; product?: string }) {
    return this.obs.filter(o => o.destination === f.destination && (!f.origin || o.origin === f.origin) && (!f.product || o.product === f.product));
  }
  /** Test helper: insert an observation with a chosen date and lead time. */
  pushObservation(row: ObservationRow) { this.obs.push(row); }

  async recordBooking(b: Parameters<Store['recordBooking']>[0]) {
    this.bookings.push(b);
    await this.updateInquiry(b.inquiryId, { status: 'booked' }, 'desk');
    return this.bookings.length;
  }

  async addFoundingTraveler(t: { name: string; email: string; interest?: string; language: string }) {
    const email = t.email.toLowerCase();
    if (this.founders.some(f => f.email === email)) return 'exists' as const;
    this.founders.push({ email });
    return 'added' as const;
  }
  async countFoundingTravelers() { return this.founders.length; }

  async addAlert(a: { advisorId?: string | null; inquiryId?: number | null; message: string }) {
    this.alerts.push({ id: this.alerts.length + 1, createdAt: new Date().toISOString(), seen: false, ...a });
  }
  async listAlerts(advisorId?: string) {
    return this.alerts.filter(a => !advisorId || a.advisorId === advisorId).slice().reverse();
  }
  async close() {}
}
