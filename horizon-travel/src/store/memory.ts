import type { Customer, Inquiry, InquiryStatus, LedgerEntry, PricedOption, SavedSearch, TripRequest } from '../types.js';
import { referenceFor, type NewCustomer, type NewInquiry, type ObservationRow, type Store } from './index.js';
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
  private customers: (Customer & { passwordHash: string })[] = [];
  private sessions = new Map<string, { customerId: number; expiresAt: string }>();
  private ledger: LedgerEntry[] = [];
  private savedSearches: SavedSearch[] = [];
  private customerAlerts: { id: number; createdAt: string; customerId: number; message: string; seen: boolean }[] = [];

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

  async recordBooking(b: Parameters<Store['recordBooking']>[0] & { customerId?: number }) {
    this.bookings.push({ ...b, id: this.bookings.length + 1, createdAt: new Date().toISOString(), customerId: b.customerId ?? null });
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

  // ---- Horizon Circle ----
  private pub(c: Customer & { passwordHash: string }): Customer {
    const { passwordHash: _drop, ...rest } = c;
    return rest;
  }
  async createCustomer(c: NewCustomer): Promise<Customer> {
    const cust: Customer & { passwordHash: string } = {
      id: this.customers.length + 1, createdAt: new Date().toISOString(),
      name: c.name, email: c.email.toLowerCase(), phone: c.phone ?? null, homeAirport: c.homeAirport ?? null,
      birthday: c.birthday ?? null, language: c.language, referralCode: c.referralCode,
      referredBy: c.referredBy ?? null, passwordHash: c.passwordHash,
    };
    this.customers.push(cust);
    return this.pub(cust);
  }
  async getCustomerByEmail(email: string) {
    const c = this.customers.find(x => x.email === email.toLowerCase());
    return c ? { ...this.pub(c), passwordHash: c.passwordHash } : undefined;
  }
  async getCustomerById(id: number) { const c = this.customers.find(x => x.id === id); return c ? this.pub(c) : undefined; }
  async getCustomerByReferralCode(code: string) { const c = this.customers.find(x => x.referralCode === code.toUpperCase()); return c ? this.pub(c) : undefined; }
  async updateCustomerProfile(id: number, patch: { name?: string; phone?: string; homeAirport?: string; birthday?: string; language?: string }) {
    const c = this.customers.find(x => x.id === id);
    if (!c) return undefined;
    if (patch.name !== undefined) c.name = patch.name;
    if (patch.phone !== undefined) c.phone = patch.phone || null;
    if (patch.homeAirport !== undefined) c.homeAirport = patch.homeAirport || null;
    if (patch.birthday !== undefined) c.birthday = patch.birthday || null;
    if (patch.language !== undefined) c.language = patch.language;
    return this.pub(c);
  }
  async listCustomers() { return this.customers.map(c => this.pub(c)); }

  async createCustomerSession(tokenHash: string, customerId: number, expiresAt: string) {
    this.sessions.set(tokenHash, { customerId, expiresAt });
  }
  async customerForSession(tokenHash: string) {
    const s = this.sessions.get(tokenHash);
    if (!s || s.expiresAt <= new Date().toISOString()) return undefined;
    return this.getCustomerById(s.customerId);
  }
  async deleteCustomerSession(tokenHash: string) { this.sessions.delete(tokenHash); }

  async addLedgerCredit(e: Parameters<Store['addLedgerCredit']>[0]): Promise<LedgerEntry> {
    const row: LedgerEntry = {
      id: this.ledger.length + 1, createdAt: new Date().toISOString(), customerId: e.customerId, kind: e.kind,
      points: e.points, pointsRemaining: e.points, spendUsd: e.spendUsd ?? null, bookingId: e.bookingId ?? null,
      note: e.note ?? null, expiresAt: e.expiresAt ?? null,
    };
    this.ledger.push(row);
    return row;
  }
  async addLedgerDebit(e: Parameters<Store['addLedgerDebit']>[0]): Promise<LedgerEntry> {
    let left = e.points;
    for (const row of this.ledger.filter(l => l.customerId === e.customerId && (l.pointsRemaining ?? 0) > 0)) {
      if (left <= 0) break;
      const take = Math.min(left, row.pointsRemaining ?? 0);
      row.pointsRemaining = (row.pointsRemaining ?? 0) - take;
      left -= take;
    }
    const row: LedgerEntry = {
      id: this.ledger.length + 1, createdAt: new Date().toISOString(), customerId: e.customerId, kind: e.kind,
      points: -e.points, pointsRemaining: null, spendUsd: null, bookingId: null, note: e.note ?? null, expiresAt: null,
    };
    this.ledger.push(row);
    return row;
  }
  async listLedger(customerId: number) { return this.ledger.filter(l => l.customerId === customerId).slice().reverse(); }
  async expirePoints(customerId: number, nowIso: string) {
    let expired = 0;
    for (const row of this.ledger.filter(l => l.customerId === customerId && (l.pointsRemaining ?? 0) > 0 && l.expiresAt && l.expiresAt <= nowIso)) {
      const pts = row.pointsRemaining ?? 0;
      row.pointsRemaining = 0;
      expired += pts;
      this.ledger.push({
        id: this.ledger.length + 1, createdAt: nowIso, customerId, kind: 'expire', points: -pts,
        pointsRemaining: null, spendUsd: null, bookingId: null, note: 'Points expired (24 months)', expiresAt: null,
      });
    }
    return expired;
  }
  async circleStats(customerId: number, nowIso: string) {
    const since = new Date(nowIso); since.setUTCFullYear(since.getUTCFullYear() - 1);
    const soon = new Date(nowIso); soon.setUTCDate(soon.getUTCDate() + 60);
    const mine = this.ledger.filter(l => l.customerId === customerId);
    const rollingSpendUsd = mine.filter(l => l.kind === 'earn' && l.createdAt >= since.toISOString())
      .reduce((a, l) => a + (l.spendUsd ?? 0), 0);
    const pointsBalance = mine.reduce((a, l) => a + l.points, 0);
    const pointsExpiringSoon = mine.filter(l => (l.pointsRemaining ?? 0) > 0 && l.expiresAt && l.expiresAt > nowIso && l.expiresAt <= soon.toISOString())
      .reduce((a, l) => a + (l.pointsRemaining ?? 0), 0);
    const trips = (this.bookings as any[]).filter(b => b.customerId === customerId);
    const lastTripAt = trips.length ? trips.map(b => b.createdAt as string).sort().at(-1) ?? null : null;
    return { rollingSpendUsd, pointsBalance, pointsExpiringSoon, lastTripAt };
  }
  async hasLedgerKind(customerId: number, kind: LedgerEntry['kind']) {
    return this.ledger.some(l => l.customerId === customerId && l.kind === kind);
  }
  async lastLedgerKindAt(customerId: number, kind: LedgerEntry['kind']) {
    const rows = this.ledger.filter(l => l.customerId === customerId && l.kind === kind);
    return rows.length ? rows.map(r => r.createdAt).sort().at(-1) ?? null : null;
  }

  async createSavedSearch(customerId: number, params: TripRequest): Promise<SavedSearch> {
    const s: SavedSearch = { id: this.savedSearches.length + 1, createdAt: new Date().toISOString(), customerId, params, lastBestUsd: null, lastCheckedAt: null, lastAlertedUsd: null };
    this.savedSearches.push(s);
    return s;
  }
  async listSavedSearches(customerId?: number) {
    return this.savedSearches.filter(s => !customerId || s.customerId === customerId);
  }
  async updateSavedSearch(id: number, patch: { lastBestUsd?: number; lastCheckedAt?: string; lastAlertedUsd?: number }) {
    const s = this.savedSearches.find(x => x.id === id);
    if (!s) return;
    if (patch.lastBestUsd !== undefined) s.lastBestUsd = patch.lastBestUsd;
    if (patch.lastCheckedAt !== undefined) s.lastCheckedAt = patch.lastCheckedAt;
    if (patch.lastAlertedUsd !== undefined) s.lastAlertedUsd = patch.lastAlertedUsd;
  }
  async deleteSavedSearch(customerId: number, id: number) {
    const i = this.savedSearches.findIndex(s => s.id === id && s.customerId === customerId);
    if (i < 0) return false;
    this.savedSearches.splice(i, 1);
    return true;
  }

  async addCustomerAlert(customerId: number, message: string) {
    this.customerAlerts.push({ id: this.customerAlerts.length + 1, createdAt: new Date().toISOString(), customerId, message, seen: false });
  }
  async listCustomerAlerts(customerId: number) {
    return this.customerAlerts.filter(a => a.customerId === customerId).slice().reverse()
      .map(({ id, createdAt, message, seen }) => ({ id, createdAt, message, seen }));
  }

  async linkBookingCustomer(bookingId: number, customerId: number) {
    const b = (this.bookings as any[]).find(x => x.id === bookingId);
    if (b) b.customerId = customerId;
  }
  async customerBookings(customerId: number) {
    return (this.bookings as any[]).filter(b => b.customerId === customerId).map(b => {
      const inq = this.inquiries.find(i => i.id === b.inquiryId);
      return { id: b.id, createdAt: b.createdAt, supplier: b.supplier, customerTotalUsd: b.customerTotalUsd, destination: inq?.destination ?? null, departDate: inq?.departDate ?? null };
    });
  }

  async close() {}
}
