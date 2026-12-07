import pg from 'pg';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Inquiry, InquiryStatus, PricedOption, TripRequest } from '../types.js';
import { referenceFor, type NewInquiry, type ObservationRow, type Store } from './index.js';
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
      `INSERT INTO bookings (inquiry_id, observation_id, supplier, supplier_confirmation, customer_total_usd, horizon_margin_usd, registered_in_resort_program)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [b.inquiryId, b.observationId ?? null, b.supplier, b.supplierConfirmation ?? null, b.customerTotalUsd, b.horizonMarginUsd, b.registeredInResortProgram]);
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
