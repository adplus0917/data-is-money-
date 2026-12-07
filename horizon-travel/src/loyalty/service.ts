import type { Settings } from '../settings.js';
import type { NewBooking, Store } from '../store/index.js';
import type { Booking, Customer, LedgerEntry } from '../types.js';
import { addMonths, balance, blockedSupplier, earnFor, status, tierForSpend, qualifyingSpend } from './engine.js';
import { BadRequest } from '../validate.js';
import type { Mailer } from '../mailer.js';

const today = () => new Date().toISOString().slice(0, 10);
const r2 = (n: number) => Math.round(n * 100) / 100;

/** Horizon Circle + CRM actions that touch the database. Rules live in engine.ts. */
export class LoyaltyService {
  constructor(private store: Store, private settings: Settings, private mailer: Mailer) {}
  private get L() { return this.settings.loyalty; }

  async summary(customerId: number, on = today()) {
    const customer = await this.store.getCustomer(customerId);
    if (!customer) return undefined;
    const [bookings, ledger, inquiries] = await Promise.all([
      this.store.listBookings({ customerId }), this.store.listLedger(customerId), this.store.listInquiriesForCustomer(customerId)]);
    return { customer, status: status(bookings, this.L, on), balance: balance(ledger, on), bookings, ledger, inquiries };
  }

  /** A new booking. Optional travel credit / Escape for Two is applied and recorded as used. */
  async book(b: NewBooking & { escapeAppliedUsd?: number }, actor: string): Promise<number> {
    const credit = r2(b.creditAppliedUsd ?? 0), escape = r2(b.escapeAppliedUsd ?? 0);
    if (credit < 0 || escape < 0) throw new BadRequest('credit cannot be negative');
    if ((credit || escape) && !b.customerId) throw new BadRequest('credit needs a customer');
    if ((credit || escape) && blockedSupplier(b.supplier, this.L)) throw new BadRequest('travel credit cannot be used on this cruise line (its rules forbid it)');
    if (credit + escape > b.customerTotalUsd) throw new BadRequest('credit is more than the trip total');
    if (credit || escape) {
      const bal = balance(await this.store.listLedger(b.customerId!), today());
      if (credit > bal.creditUsd) throw new BadRequest(`only $${bal.creditUsd.toFixed(2)} travel credit available`);
      if (escape > bal.escapeUsd) throw new BadRequest(`only $${bal.escapeUsd.toFixed(2)} Escape for Two available`);
    }
    const id = await this.store.recordBooking({ ...b, creditAppliedUsd: credit + escape });
    if (credit) await this.store.addLedger({ customerId: b.customerId!, kind: 'redeem', amountUsd: -credit, bookingId: id, note: `Used on booking #${id}`, actor });
    if (escape) await this.store.addLedger({ customerId: b.customerId!, kind: 'escape_used', amountUsd: -escape, bookingId: id, note: `Escape for Two used on booking #${id}`, actor });
    return id;
  }

  /**
   * The trip is over: count it toward status, post the travel credit, grant Escape for Two if the
   * customer just reached that tier this year, and pay referral credit on a referred customer's first trip.
   */
  async markTraveled(bookingId: number, actor: string, travelEndDate?: string): Promise<{ booking: Booking; posted: LedgerEntry[] }> {
    const b = await this.store.getBooking(bookingId);
    if (!b) throw new BadRequest('unknown booking');
    if (b.status === 'cancelled') throw new BadRequest('booking is cancelled');
    if (b.status === 'traveled') throw new BadRequest('already marked as traveled');
    const end = travelEndDate ?? b.travelEndDate;
    if (!end) throw new BadRequest('travel end date is needed');
    if (end > today()) throw new BadRequest('the trip has not ended yet - credit is posted after travel');
    const booking = (await this.store.updateBooking(bookingId, { status: 'traveled', travelEndDate: end }))!;
    const posted: LedgerEntry[] = [];
    if (!booking.customerId) return { booking, posted };

    const all = await this.store.listBookings({ customerId: booking.customerId });
    const st = status(all, this.L, today());
    const earn = earnFor(booking, st.tier, this.L);
    if (earn.amountUsd > 0) {
      posted.push(await this.store.addLedger({ customerId: booking.customerId, kind: 'earn', amountUsd: earn.amountUsd, bookingId,
        expiresAt: addMonths(today(), this.L.creditExpiresMonths), note: `Trip #${bookingId}: ${earn.reason}`, actor }));
    }

    // Escape for Two: once per calendar year in which the qualifying tier was reached.
    const year = Number(end.slice(0, 4));
    const yearTier = tierForSpend(qualifyingSpend(all, year), this.L.tiers);
    const ledger = await this.store.listLedger(booking.customerId);
    if (yearTier.escapeForTwoUsd > 0 && !ledger.some(e => e.kind === 'escape' && e.note.startsWith(`Escape for Two ${year}`))) {
      posted.push(await this.store.addLedger({ customerId: booking.customerId, kind: 'escape', amountUsd: yearTier.escapeForTwoUsd,
        expiresAt: addMonths(today(), this.L.escapeExpiresMonths), note: `Escape for Two ${year} - ${yearTier.name} status reached`, actor }));
    }

    // Referral: both people get credit when the referred customer completes a first trip.
    const customer = (await this.store.getCustomer(booking.customerId))!;
    const firstTrip = all.filter(x => x.status === 'traveled').length === 1;
    if (customer.referredBy && firstTrip && this.L.referralCreditUsd > 0 && !ledger.some(e => e.kind === 'referral')) {
      const exp = addMonths(today(), this.L.creditExpiresMonths);
      const referrer = await this.store.getCustomer(customer.referredBy);
      posted.push(await this.store.addLedger({ customerId: customer.id, kind: 'referral', amountUsd: this.L.referralCreditUsd, expiresAt: exp,
        note: `Welcome credit - referred by ${referrer?.name ?? 'a Horizon traveler'}`, actor }));
      if (referrer) {
        await this.store.addLedger({ customerId: referrer.id, kind: 'referral', amountUsd: this.L.referralCreditUsd, expiresAt: exp,
          note: `Thank you - ${customer.name} completed a first trip`, actor });
        await this.mailer.send(referrer.email, `You earned $${this.L.referralCreditUsd} Horizon travel credit`,
          `Hi ${referrer.name},\n\n${customer.name} just finished their first trip with Horizon Travel Group. Thank you for the introduction - $${this.L.referralCreditUsd} travel credit is now in your account.\n\nOlga & Jennifer`);
      }
    }

    if (posted.length) {
      const total = posted.filter(p => p.customerId === customer.id).reduce((s, p) => s + p.amountUsd, 0);
      await this.mailer.send(customer.email, `Welcome home - $${total.toFixed(0)} added to your Horizon account`,
        `Hi ${customer.name},\n\nWelcome home. Your trip is complete and we added $${total.toFixed(2)} to your Horizon account (${posted.map(p => p.note).join('; ')}).\n\nSee your status and credit any time: sign in at our website with this email address.\n\nOlga & Jennifer`);
    }
    return { booking, posted };
  }

  async cancel(bookingId: number) {
    const b = await this.store.getBooking(bookingId);
    if (!b) throw new BadRequest('unknown booking');
    if (b.status === 'traveled') throw new BadRequest('a completed trip cannot be cancelled here');
    const updated = await this.store.updateBooking(bookingId, { status: 'cancelled' });
    // Give back any credit that was used on it.
    if (b.customerId && b.creditAppliedUsd > 0) {
      const used = (await this.store.listLedger(b.customerId)).filter(e => e.bookingId === bookingId && (e.kind === 'redeem' || e.kind === 'escape_used'));
      for (const e of used) {
        await this.store.addLedger({ customerId: b.customerId, kind: e.kind === 'redeem' ? 'adjust' : 'escape', amountUsd: -e.amountUsd,
          expiresAt: addMonths(today(), e.kind === 'redeem' ? this.L.creditExpiresMonths : this.L.escapeExpiresMonths),
          note: e.kind === 'redeem' ? `Credit returned - booking #${bookingId} cancelled` : `Returned Escape for Two - booking #${bookingId} cancelled`, actor: 'system' });
      }
    }
    return updated;
  }

  async adjust(customerId: number, amountUsd: number, note: string, actor: string) {
    if (!note.trim()) throw new BadRequest('a reason is required');
    if (!Number.isFinite(amountUsd) || amountUsd === 0) throw new BadRequest('amount must be a number other than 0');
    if (Math.abs(amountUsd) > this.L.maxManualAdjustUsd) throw new BadRequest(`manual changes above $${this.L.maxManualAdjustUsd} need Miguel's approval`);
    if (amountUsd < 0) {
      const bal = balance(await this.store.listLedger(customerId), today());
      if (-amountUsd > bal.creditUsd) throw new BadRequest('cannot remove more than the available credit');
    }
    return this.store.addLedger({ customerId, kind: 'adjust', amountUsd: r2(amountUsd), note, actor,
      expiresAt: amountUsd > 0 ? addMonths(today(), this.L.creditExpiresMonths) : undefined });
  }

  /**
   * The "come back" list for the desk: who to contact this week and why.
   */
  async reminders(on = today()) {
    const out: { customerId: number; name: string; email: string; reason: string; kind: string }[] = [];
    const customers = await this.store.listCustomers();
    const md = (d: string) => d.slice(5);
    const in30 = new Set<string>();
    for (let i = 0; i <= 30; i++) in30.add(md(new Date(Date.parse(on + 'T00:00:00Z') + i * 86_400_000).toISOString().slice(0, 10)));
    for (const c of customers) {
      const s = await this.summary(c.id, on);
      if (!s) continue;
      const push = (kind: string, reason: string) => out.push({ customerId: c.id, name: c.name, email: c.email, kind, reason });
      if (c.birthday && in30.has(c.birthday)) push('birthday', `Birthday ${c.birthday} - send a birthday trip idea`);
      const traveled = s.bookings.filter(b => b.status === 'traveled' && b.travelEndDate).sort((a, b) => b.travelEndDate!.localeCompare(a.travelEndDate!));
      const upcoming = s.bookings.some(b => b.status === 'confirmed');
      const last = traveled[0];
      if (last && !upcoming) {
        const months = (Date.parse(on) - Date.parse(last.travelEndDate!)) / (30.44 * 86_400_000);
        if (months >= 10 && months <= 13) push('anniversary', `About a year since ${last.product ?? 'their last trip'} - time to plan the next one`);
        else if (months > 13 && months <= 24) push('lapsed', `No trip in over a year (last: ${last.travelEndDate}) - check in`);
      }
      for (const x of s.balance.expiringSoon) push('expiring', `$${x.amountUsd.toFixed(0)} ${x.pool === 'escape' ? 'Escape for Two' : 'travel credit'} expires ${x.expiresAt}`);
      if (s.status.next && s.status.next.remainingUsd > 0 && s.status.next.remainingUsd <= s.status.next.tier.minSpendUsd * 0.2)
        push('near_tier', `$${s.status.next.remainingUsd.toFixed(0)} away from ${s.status.next.tier.name} this year`);
      if (s.balance.escapeUsd > 0 && !upcoming) push('escape', `Has $${s.balance.escapeUsd.toFixed(0)} Escape for Two unused - offer dates`);
    }
    return out;
  }

  /** Public description of the program (for /circle and the account page). */
  program() {
    return { name: this.L.programName, tiers: this.L.tiers, creditExpiresMonths: this.L.creditExpiresMonths,
      escapeExpiresMonths: this.L.escapeExpiresMonths, referralCreditUsd: this.L.referralCreditUsd };
  }

  /** Inquiry or signup from the website -> find or create the customer record (the CRM). */
  async customerFor(i: { email: string; name: string; phone?: string; language: string; source: string; referralCode?: string; marketingOptIn?: boolean }): Promise<Customer> {
    let referredBy: number | undefined;
    if (i.referralCode) referredBy = (await this.store.getCustomerByReferralCode(i.referralCode))?.id;
    const { customer } = await this.store.findOrCreateCustomer({ email: i.email, name: i.name, phone: i.phone, language: i.language, source: i.source, referredBy, marketingOptIn: i.marketingOptIn });
    return customer;
  }
}
