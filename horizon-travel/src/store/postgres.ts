import pg from 'pg';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Customer, Inquiry, InquiryStatus, LedgerEntry, PricedOption, TripRequest } from '../types.js';
import { referenceFor, type NewCustomer, type NewInquiry, type ObservationRow, type Store } from './index.js';

const toCustomer = (r: any): Customer => ({
  id: r.id, createdAt: new Date(r.created_at).toISOString(), name: r.name, email: r.email, phone: r.phone,
  homeAirport: r.home_airport, birthday: r.birthday, language: r.language, referralCode: r.referral_code, referredBy: r.referred_by,
});
const toLedger = (r: any): LedgerEntry => ({
  id: r.id, createdAt: new Date(r.created_at).toISOString(), customerId: r.customer_id, kind: r.kind, points: r.points,
  pointsRemaining: r.points_remaining, spendUsd: r.spend_usd, bookingId: r.booking_id, note: r.note,
  expiresAt: r.expires_at ? new Date(r.expires_at).toISOString() : null,
});
import { daysBetween, weekday } from '../brain/dates.js';

// Return DATE columns as plain YYYY-MM-DD strings, never shifted by timezone.
pg.types.setTypeParser(1082, (v: string) => v);
// NUMERIC -> number
pg.types.setTypeParser(1700, (v: string) => Number(v));

const toInquiry = (r: any): Inquiry => ({
  id: r.id, reference: r.reference, createdAt: new Date(r.created_at).toISOString(), status: r.status,
  advisorId: r.advisor_id, service: r.service, name: r.name, email: r.email, phone: r.phone, language: r.language,
  destination: r.destination, origin: r.origin, departDate: r.depart_date, returnDate: r.return_date,
  adults: r.adults, children: r.children, flexibility: r.flexibility, notes: r.notes,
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
           depart_date, return_date, adults, children, flexibility, notes)
         VALUES ('pending', $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
        [i.service, i.name, i.email, i.phone ?? null, i.language, i.destination ?? null, i.origin ?? null,
         i.departDate ?? null, i.returnDate ?? null, i.adults, i.children, i.flexibility, i.notes ?? null]);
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

  async recordBooking(b: Parameters<Store['recordBooking']>[0]) {
    const { rows } = await this.pool.query(
      `INSERT INTO bookings (inquiry_id, observation_id, supplier, supplier_confirmation, customer_total_usd, horizon_margin_usd, registered_in_resort_program, customer_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [b.inquiryId, b.observationId ?? null, b.supplier, b.supplierConfirmation ?? null, b.customerTotalUsd, b.horizonMarginUsd, b.registeredInResortProgram, b.customerId ?? null]);
    await this.updateInquiry(b.inquiryId, { status: 'booked' }, 'desk');
    return rows[0].id as number;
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

  // ---- Horizon Circle ----
  async createCustomer(c: NewCustomer): Promise<Customer> {
    const { rows } = await this.pool.query(
      `INSERT INTO customers (name, email, phone, home_airport, birthday, language, password_hash, referral_code, referred_by)
       VALUES ($1, lower($2), $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
      [c.name, c.email, c.phone ?? null, c.homeAirport ?? null, c.birthday ?? null, c.language, c.passwordHash, c.referralCode, c.referredBy ?? null]);
    return toCustomer(rows[0]);
  }
  async getCustomerByEmail(email: string) {
    const { rows } = await this.pool.query(`SELECT * FROM customers WHERE email=lower($1)`, [email]);
    return rows[0] ? { ...toCustomer(rows[0]), passwordHash: rows[0].password_hash as string } : undefined;
  }
  async getCustomerById(id: number) {
    const { rows } = await this.pool.query(`SELECT * FROM customers WHERE id=$1`, [id]);
    return rows[0] ? toCustomer(rows[0]) : undefined;
  }
  async getCustomerByReferralCode(code: string) {
    const { rows } = await this.pool.query(`SELECT * FROM customers WHERE referral_code=$1`, [code.toUpperCase()]);
    return rows[0] ? toCustomer(rows[0]) : undefined;
  }
  async updateCustomerProfile(id: number, patch: { name?: string; phone?: string; homeAirport?: string; birthday?: string; language?: string }) {
    const cur = await this.getCustomerById(id);
    if (!cur) return undefined;
    const { rows } = await this.pool.query(
      `UPDATE customers SET name=$1, phone=$2, home_airport=$3, birthday=$4, language=$5 WHERE id=$6 RETURNING *`,
      [patch.name ?? cur.name, patch.phone !== undefined ? (patch.phone || null) : cur.phone,
       patch.homeAirport !== undefined ? (patch.homeAirport || null) : cur.homeAirport,
       patch.birthday !== undefined ? (patch.birthday || null) : cur.birthday,
       patch.language ?? cur.language, id]);
    return toCustomer(rows[0]);
  }
  async listCustomers() {
    const { rows } = await this.pool.query(`SELECT * FROM customers ORDER BY id`);
    return rows.map(toCustomer);
  }

  async createCustomerSession(tokenHash: string, customerId: number, expiresAt: string) {
    await this.pool.query(`INSERT INTO customer_sessions (token_hash, customer_id, expires_at) VALUES ($1,$2,$3)`, [tokenHash, customerId, expiresAt]);
  }
  async customerForSession(tokenHash: string) {
    const { rows } = await this.pool.query(
      `SELECT c.* FROM customer_sessions s JOIN customers c ON c.id=s.customer_id WHERE s.token_hash=$1 AND s.expires_at > now()`, [tokenHash]);
    return rows[0] ? toCustomer(rows[0]) : undefined;
  }
  async deleteCustomerSession(tokenHash: string) {
    await this.pool.query(`DELETE FROM customer_sessions WHERE token_hash=$1`, [tokenHash]);
  }

  async addLedgerCredit(e: Parameters<Store['addLedgerCredit']>[0]): Promise<LedgerEntry> {
    const { rows } = await this.pool.query(
      `INSERT INTO points_ledger (customer_id, kind, points, points_remaining, spend_usd, booking_id, note, expires_at)
       VALUES ($1,$2,$3,$3,$4,$5,$6,$7) RETURNING *`,
      [e.customerId, e.kind, e.points, e.spendUsd ?? null, e.bookingId ?? null, e.note ?? null, e.expiresAt ?? null]);
    return toLedger(rows[0]);
  }
  async addLedgerDebit(e: Parameters<Store['addLedgerDebit']>[0]): Promise<LedgerEntry> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const lots = await client.query(
        `SELECT id, points_remaining FROM points_ledger WHERE customer_id=$1 AND points_remaining > 0 ORDER BY expires_at ASC NULLS LAST, id ASC FOR UPDATE`,
        [e.customerId]);
      let left = e.points;
      for (const lot of lots.rows) {
        if (left <= 0) break;
        const take = Math.min(left, lot.points_remaining);
        await client.query(`UPDATE points_ledger SET points_remaining = points_remaining - $1 WHERE id=$2`, [take, lot.id]);
        left -= take;
      }
      const { rows } = await client.query(
        `INSERT INTO points_ledger (customer_id, kind, points, note) VALUES ($1,$2,$3,$4) RETURNING *`,
        [e.customerId, e.kind, -e.points, e.note ?? null]);
      await client.query('COMMIT');
      return toLedger(rows[0]);
    } catch (err) { await client.query('ROLLBACK'); throw err; } finally { client.release(); }
  }
  async listLedger(customerId: number) {
    const { rows } = await this.pool.query(`SELECT * FROM points_ledger WHERE customer_id=$1 ORDER BY id DESC`, [customerId]);
    return rows.map(toLedger);
  }
  async expirePoints(customerId: number, nowIso: string) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const lots = await client.query(
        `SELECT id, points_remaining FROM points_ledger WHERE customer_id=$1 AND points_remaining > 0 AND expires_at <= $2 FOR UPDATE`,
        [customerId, nowIso]);
      let expired = 0;
      for (const lot of lots.rows) {
        await client.query(`UPDATE points_ledger SET points_remaining=0 WHERE id=$1`, [lot.id]);
        await client.query(
          `INSERT INTO points_ledger (customer_id, kind, points, note) VALUES ($1,'expire',$2,'Points expired (24 months)')`,
          [customerId, -lot.points_remaining]);
        expired += lot.points_remaining;
      }
      await client.query('COMMIT');
      return expired;
    } catch (err) { await client.query('ROLLBACK'); throw err; } finally { client.release(); }
  }
  async circleStats(customerId: number, nowIso: string) {
    const spend = await this.pool.query(
      `SELECT COALESCE(SUM(spend_usd),0) AS s FROM points_ledger WHERE customer_id=$1 AND kind='earn' AND created_at >= $2::timestamptz - interval '12 months'`,
      [customerId, nowIso]);
    const bal = await this.pool.query(`SELECT COALESCE(SUM(points),0) AS b FROM points_ledger WHERE customer_id=$1`, [customerId]);
    const soon = await this.pool.query(
      `SELECT COALESCE(SUM(points_remaining),0) AS s FROM points_ledger WHERE customer_id=$1 AND points_remaining > 0 AND expires_at > $2::timestamptz AND expires_at <= $2::timestamptz + interval '60 days'`,
      [customerId, nowIso]);
    const trip = await this.pool.query(`SELECT MAX(created_at) AS t FROM bookings WHERE customer_id=$1`, [customerId]);
    return {
      rollingSpendUsd: Number(spend.rows[0].s), pointsBalance: Number(bal.rows[0].b),
      pointsExpiringSoon: Number(soon.rows[0].s),
      lastTripAt: trip.rows[0].t ? new Date(trip.rows[0].t).toISOString() : null,
    };
  }
  async hasLedgerKind(customerId: number, kind: LedgerEntry['kind']) {
    const { rows } = await this.pool.query(`SELECT 1 FROM points_ledger WHERE customer_id=$1 AND kind=$2 LIMIT 1`, [customerId, kind]);
    return rows.length > 0;
  }
  async lastLedgerKindAt(customerId: number, kind: LedgerEntry['kind']) {
    const { rows } = await this.pool.query(`SELECT MAX(created_at) AS t FROM points_ledger WHERE customer_id=$1 AND kind=$2`, [customerId, kind]);
    return rows[0].t ? new Date(rows[0].t).toISOString() : null;
  }

  async createSavedSearch(customerId: number, params: TripRequest) {
    const { rows } = await this.pool.query(
      `INSERT INTO saved_searches (customer_id, params) VALUES ($1, $2) RETURNING *`, [customerId, JSON.stringify(params)]);
    return { id: rows[0].id, createdAt: new Date(rows[0].created_at).toISOString(), customerId, params: rows[0].params, lastBestUsd: rows[0].last_best_usd, lastCheckedAt: rows[0].last_checked_at ? new Date(rows[0].last_checked_at).toISOString() : null, lastAlertedUsd: rows[0].last_alerted_usd };
  }
  async listSavedSearches(customerId?: number) {
    const { rows } = customerId
      ? await this.pool.query(`SELECT * FROM saved_searches WHERE customer_id=$1 ORDER BY id`, [customerId])
      : await this.pool.query(`SELECT * FROM saved_searches ORDER BY id`);
    return rows.map(r => ({ id: r.id, createdAt: new Date(r.created_at).toISOString(), customerId: r.customer_id, params: r.params, lastBestUsd: r.last_best_usd, lastCheckedAt: r.last_checked_at ? new Date(r.last_checked_at).toISOString() : null, lastAlertedUsd: r.last_alerted_usd }));
  }
  async updateSavedSearch(id: number, patch: { lastBestUsd?: number; lastCheckedAt?: string; lastAlertedUsd?: number }) {
    await this.pool.query(
      `UPDATE saved_searches SET last_best_usd=COALESCE($1, last_best_usd), last_checked_at=COALESCE($2::timestamptz, last_checked_at), last_alerted_usd=COALESCE($3, last_alerted_usd) WHERE id=$4`,
      [patch.lastBestUsd ?? null, patch.lastCheckedAt ?? null, patch.lastAlertedUsd ?? null, id]);
  }
  async deleteSavedSearch(customerId: number, id: number) {
    const r = await this.pool.query(`DELETE FROM saved_searches WHERE id=$1 AND customer_id=$2`, [id, customerId]);
    return (r.rowCount ?? 0) > 0;
  }

  async addCustomerAlert(customerId: number, message: string) {
    await this.pool.query(`INSERT INTO customer_alerts (customer_id, message) VALUES ($1,$2)`, [customerId, message]);
  }
  async listCustomerAlerts(customerId: number) {
    const { rows } = await this.pool.query(`SELECT * FROM customer_alerts WHERE customer_id=$1 ORDER BY id DESC LIMIT 100`, [customerId]);
    return rows.map(r => ({ id: r.id, createdAt: new Date(r.created_at).toISOString(), message: r.message, seen: r.seen }));
  }

  async linkBookingCustomer(bookingId: number, customerId: number) {
    await this.pool.query(`UPDATE bookings SET customer_id=$1 WHERE id=$2`, [customerId, bookingId]);
  }
  async customerBookings(customerId: number) {
    const { rows } = await this.pool.query(
      `SELECT b.id, b.created_at, b.supplier, b.customer_total_usd, i.destination, i.depart_date
       FROM bookings b JOIN inquiries i ON i.id=b.inquiry_id WHERE b.customer_id=$1 ORDER BY b.id DESC`, [customerId]);
    return rows.map(r => ({ id: r.id, createdAt: new Date(r.created_at).toISOString(), supplier: r.supplier, customerTotalUsd: r.customer_total_usd, destination: r.destination, departDate: r.depart_date }));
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
