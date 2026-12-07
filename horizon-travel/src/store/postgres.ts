import pg from 'pg';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Booking, BookingStatus, Customer, Inquiry, InquiryStatus, LedgerEntry, PricedOption, TripRequest } from '../types.js';
import { newReferralCode, referenceFor, type CustomerPatch, type NewBooking, type NewCustomer, type NewInquiry, type NewLedger, type ObservationRow, type Store } from './index.js';
import { daysBetween, weekday } from '../brain/dates.js';

// Return DATE columns as plain YYYY-MM-DD strings, never shifted by timezone.
pg.types.setTypeParser(1082, (v: string) => v);
// NUMERIC -> number
pg.types.setTypeParser(1700, (v: string) => Number(v));

const toInquiry = (r: any): Inquiry => ({
  id: r.id, reference: r.reference, createdAt: new Date(r.created_at).toISOString(), status: r.status,
  advisorId: r.advisor_id, service: r.service, name: r.name, email: r.email, phone: r.phone, language: r.language,
  destination: r.destination, origin: r.origin, departDate: r.depart_date, returnDate: r.return_date,
  adults: r.adults, children: r.children, flexibility: r.flexibility, notes: r.notes, customerId: r.customer_id,
});
const toCustomer = (r: any): Customer => ({
  id: r.id, createdAt: new Date(r.created_at).toISOString(), email: r.email, name: r.name, phone: r.phone, language: r.language,
  birthday: r.birthday, notes: r.notes, tags: r.tags ?? [], source: r.source, referralCode: r.referral_code,
  referredBy: r.referred_by, marketingOptIn: r.marketing_opt_in,
});
const toBooking = (r: any): Booking => ({
  id: r.id, createdAt: new Date(r.created_at).toISOString(), inquiryId: r.inquiry_id, customerId: r.customer_id, observationId: r.observation_id,
  supplier: r.supplier, supplierConfirmation: r.supplier_confirmation, product: r.product, customerTotalUsd: r.customer_total_usd,
  horizonMarginUsd: r.horizon_margin_usd, registeredInResortProgram: r.registered_in_resort_program, status: r.status,
  travelStartDate: r.travel_start_date, travelEndDate: r.travel_end_date, creditAppliedUsd: r.credit_applied_usd,
});
const toLedger = (r: any): LedgerEntry => ({
  id: r.id, createdAt: new Date(r.created_at).toISOString(), customerId: r.customer_id, kind: r.kind, amountUsd: r.amount_usd,
  bookingId: r.booking_id, expiresAt: r.expires_at, note: r.note, actor: r.actor,
});

export class PostgresStore implements Store {
  private constructor(private pool: pg.Pool) {}

  static async connect(url: string): Promise<PostgresStore> {
    const pool = new pg.Pool({ connectionString: url });
    const schema = readFileSync(join(process.cwd(), 'db', 'schema.sql'), 'utf8');
    await pool.query(schema); // idempotent: CREATE ... IF NOT EXISTS
    return new PostgresStore(pool);
  }

  async createInquiry(i: NewInquiry): Promise<Inquiry> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query(
        `INSERT INTO inquiries (reference, service, name, email, phone, language, destination, origin,
           depart_date, return_date, adults, children, flexibility, notes, customer_id)
         VALUES ('pending', $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
        [i.service, i.name, i.email, i.phone ?? null, i.language, i.destination ?? null, i.origin ?? null,
         i.departDate ?? null, i.returnDate ?? null, i.adults, i.children, i.flexibility, i.notes ?? null, i.customerId ?? null]);
      const id = rows[0].id;
      const res = await client.query(`UPDATE inquiries SET reference=$1 WHERE id=$2 RETURNING *`, [referenceFor(id), id]);
      await client.query(`INSERT INTO inquiry_events (inquiry_id, actor, note) VALUES ($1,'website','Inquiry received')`, [id]);
      await client.query('COMMIT');
      return toInquiry(res.rows[0]);
    } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
  }

  async listInquiries(status?: InquiryStatus) {
    const { rows } = status
      ? await this.pool.query(`SELECT * FROM inquiries WHERE status=$1 ORDER BY id DESC`, [status])
      : await this.pool.query(`SELECT * FROM inquiries ORDER BY id DESC`);
    return rows.map(toInquiry);
  }
  async getInquiry(id: number) {
    const { rows } = await this.pool.query(`SELECT * FROM inquiries WHERE id=$1`, [id]);
    return rows[0] ? toInquiry(rows[0]) : undefined;
  }
  async updateInquiry(id: number, patch: { status?: InquiryStatus; advisorId?: string }, actor: string) {
    const cur = await this.getInquiry(id);
    if (!cur) return undefined;
    if (patch.status && patch.status !== cur.status) {
      await this.pool.query(`UPDATE inquiries SET status=$1 WHERE id=$2`, [patch.status, id]);
      await this.pool.query(`INSERT INTO inquiry_events (inquiry_id, actor, note) VALUES ($1,$2,$3)`, [id, actor, `Status ${cur.status} -> ${patch.status}`]);
    }
    if (patch.advisorId && patch.advisorId !== cur.advisorId) {
      await this.pool.query(`UPDATE inquiries SET advisor_id=$1 WHERE id=$2`, [patch.advisorId, id]);
      await this.pool.query(`INSERT INTO inquiry_events (inquiry_id, actor, note) VALUES ($1,$2,$3)`, [id, actor, `Assigned to ${patch.advisorId}`]);
    }
    return this.getInquiry(id);
  }
  async listEvents(inquiryId: number) {
    const { rows } = await this.pool.query(`SELECT at, actor, note FROM inquiry_events WHERE inquiry_id=$1 ORDER BY id`, [inquiryId]);
    return rows.map(r => ({ at: new Date(r.at).toISOString(), actor: r.actor, note: r.note }));
  }

  async recordSearch(req: TripRequest, source: string, inquiryId?: number) {
    const { rows } = await this.pool.query(
      `INSERT INTO searches (inquiry_id, source, kind, origin, destination, depart_date, nights, adults, children, flexibility)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
      [inquiryId ?? null, source, req.kind, req.origin ?? null, req.destination, req.departDate, req.nights, req.adults, req.children, req.flexibility]);
    return rows[0].id as number;
  }

  async recordObservation(searchId: number, req: TripRequest, o: PricedOption, seasonTags: string[]) {
    const today = new Date().toISOString().slice(0, 10);
    const { rows } = await this.pool.query(
      `INSERT INTO price_observations (search_id, supplier, channel, is_sample, entered_by, kind, origin, destination, product,
         room_or_fare, depart_date, depart_weekday, nights, days_before_departure, adults, children,
         air_usd, land_usd, transfers_usd, taxes_usd, supplier_total_usd, net_air_usd, commission_usd, fees_usd,
         customer_total_usd, horizon_margin_usd, season_tags)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27) RETURNING id`,
      [searchId, o.supplier, o.channel, o.isSample, o.enteredBy ?? null, req.kind, req.origin ?? null, req.destination, o.product,
       o.roomOrFare ?? null, o.departDate, weekday(o.departDate), o.nights, daysBetween(today, o.departDate), req.adults, req.children,
       o.airUsd, o.landUsd, o.transfersUsd, o.taxesUsd, o.supplierTotalUsd, o.netAirUsd ?? null, o.commissionUsd, o.feesUsd,
       o.customerTotalUsd, o.horizonMarginUsd, seasonTags]);
    return rows[0].id as number;
  }

  async observations(f: { destination: string; origin?: string; product?: string }): Promise<ObservationRow[]> {
    const where = ['destination=$1']; const args: unknown[] = [f.destination];
    if (f.origin) { args.push(f.origin); where.push(`origin=$${args.length}`); }
    if (f.product) { args.push(f.product); where.push(`product=$${args.length}`); }
    const { rows } = await this.pool.query(`SELECT * FROM price_observations WHERE ${where.join(' AND ')}`, args);
    return rows.map(r => ({
      id: r.id, observedAt: new Date(r.observed_at).toISOString(), supplier: r.supplier, channel: r.channel, isSample: r.is_sample,
      origin: r.origin, destination: r.destination, product: r.product, departDate: r.depart_date, departWeekday: r.depart_weekday,
      nights: r.nights, daysBeforeDeparture: r.days_before_departure, customerTotalUsd: r.customer_total_usd,
      horizonMarginUsd: r.horizon_margin_usd, seasonTags: r.season_tags,
    }));
  }

  async recordBooking(b: NewBooking) {
    const { rows } = await this.pool.query(
      `INSERT INTO bookings (inquiry_id, customer_id, observation_id, supplier, supplier_confirmation, product, customer_total_usd, horizon_margin_usd,
         registered_in_resort_program, travel_start_date, travel_end_date, credit_applied_usd)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
      [b.inquiryId, b.customerId ?? null, b.observationId ?? null, b.supplier, b.supplierConfirmation ?? null, b.product ?? null, b.customerTotalUsd,
       b.horizonMarginUsd, b.registeredInResortProgram, b.travelStartDate ?? null, b.travelEndDate ?? null, b.creditAppliedUsd ?? 0]);
    await this.updateInquiry(b.inquiryId, { status: 'booked' }, 'desk');
    return rows[0].id as number;
  }
  async getBooking(id: number) {
    const { rows } = await this.pool.query(`SELECT * FROM bookings WHERE id=$1`, [id]);
    return rows[0] ? toBooking(rows[0]) : undefined;
  }
  async listBookings(f: { customerId?: number }) {
    const { rows } = f.customerId !== undefined
      ? await this.pool.query(`SELECT * FROM bookings WHERE customer_id=$1 ORDER BY id DESC`, [f.customerId])
      : await this.pool.query(`SELECT * FROM bookings ORDER BY id DESC`);
    return rows.map(toBooking);
  }
  async updateBooking(id: number, patch: { status?: BookingStatus; travelStartDate?: string; travelEndDate?: string }) {
    await this.pool.query(
      `UPDATE bookings SET status=COALESCE($2,status), travel_start_date=COALESCE($3,travel_start_date), travel_end_date=COALESCE($4,travel_end_date) WHERE id=$1`,
      [id, patch.status ?? null, patch.travelStartDate ?? null, patch.travelEndDate ?? null]);
    return this.getBooking(id);
  }

  async findOrCreateCustomer(c: NewCustomer) {
    const email = c.email.toLowerCase();
    const found = await this.getCustomerByEmail(email);
    if (found) {
      await this.pool.query(`UPDATE customers SET marketing_opt_in = marketing_opt_in OR $2, phone = COALESCE(phone, $3) WHERE id=$1`,
        [found.id, !!c.marketingOptIn, c.phone ?? null]);
      return { customer: (await this.getCustomer(found.id))!, created: false };
    }
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const { rows } = await this.pool.query(
          `INSERT INTO customers (email, name, phone, language, source, referral_code, referred_by, marketing_opt_in)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (email) DO NOTHING RETURNING *`,
          [email, c.name, c.phone ?? null, c.language, c.source, newReferralCode(), c.referredBy ?? null, !!c.marketingOptIn]);
        if (rows[0]) return { customer: toCustomer(rows[0]), created: true };
        return { customer: (await this.getCustomerByEmail(email))!, created: false }; // created by a parallel request
      } catch (e: any) { if (e.code !== '23505') throw e; } // referral code clash - try another
    }
    throw new Error('could not create customer');
  }
  async getCustomer(id: number) {
    const { rows } = await this.pool.query(`SELECT * FROM customers WHERE id=$1`, [id]); return rows[0] ? toCustomer(rows[0]) : undefined;
  }
  async getCustomerByEmail(email: string) {
    const { rows } = await this.pool.query(`SELECT * FROM customers WHERE email=lower($1)`, [email]); return rows[0] ? toCustomer(rows[0]) : undefined;
  }
  async getCustomerByReferralCode(code: string) {
    const { rows } = await this.pool.query(`SELECT * FROM customers WHERE referral_code=upper($1)`, [code]); return rows[0] ? toCustomer(rows[0]) : undefined;
  }
  async listCustomers(q?: string) {
    const { rows } = q
      ? await this.pool.query(`SELECT * FROM customers WHERE name ILIKE $1 OR email ILIKE $1 OR phone ILIKE $1 ORDER BY id DESC LIMIT 500`, ['%' + q.replace(/[%_]/g, '') + '%'])
      : await this.pool.query(`SELECT * FROM customers ORDER BY id DESC LIMIT 500`);
    return rows.map(toCustomer);
  }
  async updateCustomer(id: number, p: CustomerPatch) {
    const cols: [string, unknown][] = [['name', p.name], ['phone', p.phone], ['language', p.language], ['birthday', p.birthday],
      ['notes', p.notes], ['tags', p.tags], ['marketing_opt_in', p.marketingOptIn]];
    const set = cols.filter(([, v]) => v !== undefined);
    if (set.length) await this.pool.query(`UPDATE customers SET ${set.map(([c], i) => `${c}=$${i + 2}`).join(', ')} WHERE id=$1`, [id, ...set.map(([, v]) => v)]);
    return this.getCustomer(id);
  }
  async listInquiriesForCustomer(customerId: number) {
    const { rows } = await this.pool.query(`SELECT * FROM inquiries WHERE customer_id=$1 ORDER BY id DESC`, [customerId]);
    return rows.map(toInquiry);
  }

  async addLedger(e: NewLedger) {
    try {
      const { rows } = await this.pool.query(
        `INSERT INTO loyalty_ledger (customer_id, kind, amount_usd, booking_id, expires_at, note, actor) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
        [e.customerId, e.kind, e.amountUsd, e.bookingId ?? null, e.expiresAt ?? null, e.note, e.actor]);
      return toLedger(rows[0]);
    } catch (err: any) {
      if (err.code === '23505') throw new Error('credit already posted for this booking');
      throw err;
    }
  }
  async listLedger(customerId: number) {
    const { rows } = await this.pool.query(`SELECT * FROM loyalty_ledger WHERE customer_id=$1 ORDER BY id`, [customerId]);
    return rows.map(toLedger);
  }

  async saveLoginToken(hash: string, customerId: number, expiresAt: Date) {
    await this.pool.query(`DELETE FROM login_tokens WHERE expires_at < now() - interval '1 day'`);
    await this.pool.query(`INSERT INTO login_tokens (token_hash, customer_id, expires_at) VALUES ($1,$2,$3)`, [hash, customerId, expiresAt]);
  }
  async useLoginToken(hash: string) {
    const { rows } = await this.pool.query(
      `UPDATE login_tokens SET used_at=now() WHERE token_hash=$1 AND used_at IS NULL AND expires_at > now() RETURNING customer_id`, [hash]);
    return rows[0]?.customer_id as number | undefined;
  }

  async addOutbox(m: { to: string; subject: string; body: string }) {
    const { rows } = await this.pool.query(`INSERT INTO outbox (to_email, subject, body) VALUES ($1,$2,$3) RETURNING id`, [m.to, m.subject, m.body]);
    return rows[0].id as number;
  }
  async markOutbox(id: number, r: { sentAt?: Date; error?: string }) {
    await this.pool.query(`UPDATE outbox SET sent_at=COALESCE($2, sent_at), error=COALESCE($3, error) WHERE id=$1`, [id, r.sentAt ?? null, r.error ?? null]);
  }
  async listOutbox(limit = 50) {
    const { rows } = await this.pool.query(`SELECT * FROM outbox ORDER BY id DESC LIMIT $1`, [limit]);
    return rows.map(r => ({ id: r.id, createdAt: new Date(r.created_at).toISOString(), to: r.to_email, subject: r.subject, body: r.body,
      sentAt: r.sent_at ? new Date(r.sent_at).toISOString() : null, error: r.error }));
  }

  async addFoundingTraveler(t: { name: string; email: string; interest?: string; language: string }) {
    const r = await this.pool.query(
      `INSERT INTO founding_travelers (name, email, interest, language) VALUES ($1, lower($2), $3, $4) ON CONFLICT (email) DO NOTHING`,
      [t.name, t.email, t.interest ?? null, t.language]);
    return r.rowCount ? 'added' as const : 'exists' as const;
  }
  async countFoundingTravelers() {
    const { rows } = await this.pool.query(`SELECT count(*)::int AS n FROM founding_travelers`);
    return rows[0].n as number;
  }

  async addAlert(a: { advisorId?: string | null; inquiryId?: number | null; message: string }) {
    await this.pool.query(`INSERT INTO alerts (advisor_id, inquiry_id, message) VALUES ($1,$2,$3)`, [a.advisorId ?? null, a.inquiryId ?? null, a.message]);
  }
  async listAlerts(advisorId?: string) {
    const { rows } = advisorId
      ? await this.pool.query(`SELECT * FROM alerts WHERE advisor_id=$1 ORDER BY id DESC LIMIT 100`, [advisorId])
      : await this.pool.query(`SELECT * FROM alerts ORDER BY id DESC LIMIT 100`);
    return rows.map(r => ({ id: r.id, createdAt: new Date(r.created_at).toISOString(), advisorId: r.advisor_id, inquiryId: r.inquiry_id, message: r.message, seen: r.seen }));
  }
  async close() { await this.pool.end(); }
}
