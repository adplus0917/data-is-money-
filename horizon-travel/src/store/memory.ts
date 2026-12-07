import type { Booking, BookingStatus, Customer, Inquiry, InquiryStatus, LedgerEntry, PricedOption, TripRequest } from '../types.js';
import { newReferralCode, referenceFor, type CustomerPatch, type NewBooking, type NewCustomer, type NewInquiry, type NewLedger, type ObservationRow, type Store } from './index.js';
import { daysBetween, weekday } from '../brain/dates.js';

/** In-memory store for development and tests. Same behaviour as PostgresStore. */
export class MemoryStore implements Store {
  private inquiries: Inquiry[] = [];
  private events: { inquiryId: number; at: string; actor: string; note: string }[] = [];
  private searches: { id: number; req: TripRequest; source: string }[] = [];
  private obs: ObservationRow[] = [];
  private bookings: Booking[] = [];
  private customers: Customer[] = [];
  private ledger: LedgerEntry[] = [];
  private tokens = new Map<string, { customerId: number; expiresAt: Date; used: boolean }>();
  private outbox: { id: number; createdAt: string; to: string; subject: string; body: string; sentAt?: string | null; error?: string | null }[] = [];
  private founders: { email: string }[] = [];
  private alerts: { id: number; createdAt: string; advisorId?: string | null; inquiryId?: number | null; message: string; seen: boolean }[] = [];

  async createInquiry(i: NewInquiry): Promise<Inquiry> {
    const id = this.inquiries.length + 1;
    const inq: Inquiry = { id, reference: referenceFor(id), createdAt: new Date().toISOString(), status: 'new', advisorId: null, ...i, customerId: i.customerId ?? null };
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

  async recordBooking(b: NewBooking) {
    const id = this.bookings.length + 1;
    this.bookings.push({ id, createdAt: new Date().toISOString(), customerId: b.customerId ?? null, observationId: b.observationId ?? null,
      inquiryId: b.inquiryId, supplier: b.supplier, supplierConfirmation: b.supplierConfirmation ?? null, product: b.product ?? null,
      customerTotalUsd: b.customerTotalUsd, horizonMarginUsd: b.horizonMarginUsd, registeredInResortProgram: b.registeredInResortProgram,
      status: 'confirmed', travelStartDate: b.travelStartDate ?? null, travelEndDate: b.travelEndDate ?? null, creditAppliedUsd: b.creditAppliedUsd ?? 0 });
    await this.updateInquiry(b.inquiryId, { status: 'booked' }, 'desk');
    return id;
  }
  async getBooking(id: number) { return this.bookings.find(b => b.id === id); }
  async listBookings(f: { customerId?: number }) {
    return this.bookings.filter(b => f.customerId === undefined || b.customerId === f.customerId).slice().reverse();
  }
  async updateBooking(id: number, patch: { status?: BookingStatus; travelStartDate?: string; travelEndDate?: string }) {
    const b = this.bookings.find(x => x.id === id); if (!b) return undefined;
    if (patch.status) b.status = patch.status;
    if (patch.travelStartDate) b.travelStartDate = patch.travelStartDate;
    if (patch.travelEndDate) b.travelEndDate = patch.travelEndDate;
    return b;
  }

  async findOrCreateCustomer(c: NewCustomer) {
    const email = c.email.toLowerCase();
    const existing = this.customers.find(x => x.email === email);
    if (existing) {
      if (c.marketingOptIn) existing.marketingOptIn = true;
      if (!existing.phone && c.phone) existing.phone = c.phone;
      return { customer: existing, created: false };
    }
    const customer: Customer = { id: this.customers.length + 1, createdAt: new Date().toISOString(), email, name: c.name, phone: c.phone ?? null,
      language: c.language, birthday: null, notes: null, tags: [], source: c.source, referralCode: newReferralCode(),
      referredBy: c.referredBy ?? null, marketingOptIn: !!c.marketingOptIn };
    this.customers.push(customer);
    return { customer, created: true };
  }
  async getCustomer(id: number) { return this.customers.find(c => c.id === id); }
  async getCustomerByEmail(email: string) { return this.customers.find(c => c.email === email.toLowerCase()); }
  async getCustomerByReferralCode(code: string) { return this.customers.find(c => c.referralCode === code.toUpperCase()); }
  async listCustomers(q?: string) {
    const s = (q ?? '').toLowerCase();
    return this.customers.filter(c => !s || c.name.toLowerCase().includes(s) || c.email.includes(s) || (c.phone ?? '').includes(s)).slice().reverse();
  }
  async updateCustomer(id: number, patch: CustomerPatch) {
    const c = this.customers.find(x => x.id === id); if (!c) return undefined;
    Object.assign(c, Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)));
    return c;
  }
  async listInquiriesForCustomer(customerId: number) { return this.inquiries.filter(i => i.customerId === customerId).slice().reverse(); }

  async addLedger(e: NewLedger) {
    if (e.kind === 'earn' && e.bookingId && this.ledger.some(x => x.kind === 'earn' && x.bookingId === e.bookingId)) throw new Error('credit already posted for this booking');
    const entry: LedgerEntry = { id: this.ledger.length + 1, createdAt: new Date().toISOString(), bookingId: e.bookingId ?? null, expiresAt: e.expiresAt ?? null,
      customerId: e.customerId, kind: e.kind, amountUsd: e.amountUsd, note: e.note, actor: e.actor };
    this.ledger.push(entry);
    return entry;
  }
  async listLedger(customerId: number) { return this.ledger.filter(e => e.customerId === customerId); }
  /** Test helper: insert a ledger row with a chosen date. */
  pushLedger(e: LedgerEntry) { this.ledger.push(e); }

  async saveLoginToken(hash: string, customerId: number, expiresAt: Date) { this.tokens.set(hash, { customerId, expiresAt, used: false }); }
  async useLoginToken(hash: string) {
    const t = this.tokens.get(hash);
    if (!t || t.used || t.expiresAt.getTime() < Date.now()) return undefined;
    t.used = true; return t.customerId;
  }

  async addOutbox(m: { to: string; subject: string; body: string }) {
    const id = this.outbox.length + 1; this.outbox.push({ id, createdAt: new Date().toISOString(), ...m }); return id;
  }
  async markOutbox(id: number, r: { sentAt?: Date; error?: string }) {
    const m = this.outbox.find(x => x.id === id); if (!m) return;
    if (r.sentAt) m.sentAt = r.sentAt.toISOString(); if (r.error) m.error = r.error;
  }
  async listOutbox(limit = 50) { return this.outbox.slice(-limit).reverse(); }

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
