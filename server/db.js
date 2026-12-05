// ============================================================
// Database layer — the ONLY file that talks to storage.
// Production: PostgreSQL (set DATABASE_URL).
// Local testing with no database installed: a JSON file in ./data
// (set nothing). Both expose the same functions, so nothing else
// in the app changes when you switch.
// ============================================================
const fs = require("fs");
const path = require("path");
const { scoreLead } = require("./options");
const intakeLogic = require("./intake");

const YEAR = () => new Date().getFullYear();
const folioOf = (year, n) => `DP-${year}-${String(n).padStart(4, "0")}`;

/* ---------------- PostgreSQL ---------------- */
function postgres(url) {
  const { Pool } = require("pg");
  const ssl = process.env.PGSSL === "false" ? false : (/localhost|127\.0\.0\.1/.test(url) ? false : { rejectUnauthorized: false });
  const pool = new Pool({ connectionString: url, ssl, max: 10, connectionTimeoutMillis: 10000, idleTimeoutMillis: 30000, keepAlive: true });
  // An idle-client error must never wedge or crash the process silently:
  // log it and let the pool replace the dead connection.
  pool.on("error", (e) => console.error("pg pool idle client error:", e.message));

  return {
    kind: "postgres",
    pool,
    async init() {
      await pool.query(fs.readFileSync(path.join(__dirname, "schema.sql"), "utf8"));
    },
    // Takes the next folio and saves the submission in ONE transaction.
    async createSubmission(s) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const y = YEAR();
        const { rows: [c] } = await client.query(
          `INSERT INTO folio_counters (year, n) VALUES ($1, 1)
           ON CONFLICT (year) DO UPDATE SET n = folio_counters.n + 1 RETURNING n`, [y]);
        const folio = folioOf(y, c.n);
        const { rows: [row] } = await client.query(
          `INSERT INTO submissions (folio, sector, years_in_business, employees, record_years, data_types, record_volume,
             revenue_band, format, frequency, track, estimate_low, estimate_high, estimate_point, tier, score, breakdown, engine_version,
             company_name, owner_name, email, phone, manifest_confirmed, signature_name, signature_method, signature_style, signature_data, signed_at, lang, upload_token_hash)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,now(),$28,$29)
           RETURNING *`,
          [folio, s.sector, s.years_in_business, s.employees, s.record_years, s.data_types, s.record_volume,
           s.revenue_band, s.format, s.frequency, s.track, s.estimate_low, s.estimate_high, s.estimate_point, s.tier, s.score,
           JSON.stringify(s.breakdown), s.engine_version, s.company_name, s.owner_name, s.email || null, s.phone || null,
           true, s.signature_name, s.signature_method || 'typed', s.signature_style || null, s.signature_data || null, s.lang, s.upload_token_hash]);
        await client.query(`INSERT INTO status_history (folio, status) VALUES ($1, 'Nuevo')`, [folio]);
        await client.query("COMMIT");
        return row;
      } catch (e) { await client.query("ROLLBACK"); throw e; } finally { client.release(); }
    },
    async getUploadTokenHash(folio) {
      const { rows } = await pool.query(`SELECT upload_token_hash FROM submissions WHERE folio=$1`, [folio]);
      return rows[0] ? rows[0].upload_token_hash : null;
    },
    async countSamples(folio) {
      const { rows } = await pool.query(`SELECT count(*)::int AS n FROM sample_files WHERE folio=$1`, [folio]);
      return rows[0].n;
    },
    async addSample(folio, f) {
      const { rows: [r] } = await pool.query(
        `INSERT INTO sample_files (folio, stored_name, original_name, size_bytes, mime) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [folio, f.stored_name, f.original_name, f.size_bytes, f.mime]);
      await pool.query(
        `UPDATE submissions SET sample_file_ref = (SELECT string_agg(id::text, ',' ORDER BY id) FROM sample_files WHERE folio=$1),
           status = CASE WHEN status='Nuevo' THEN 'Muestra recibida' ELSE status END WHERE folio=$1`, [folio]);
      return r.id;
    },
    async addFeedback(f) {
      const { rows: [r] } = await pool.query(
        `INSERT INTO feedback (step, folio, comment, lang) VALUES ($1,$2,$3,$4) RETURNING id, created_at`,
        [f.step, f.folio, f.comment, f.lang]);
      return r;
    },
    // Live chat: pass session_id=null on the first message of a conversation;
    // a session row is created and its id returned with the message row.
    async addChatMessage(m) {
      let sid = m.session_id;
      if (!sid) {
        const { rows: [s] } = await pool.query(`INSERT INTO chat_sessions (lang, ip) VALUES ($1,$2) RETURNING id`, [m.lang || null, m.ip || null]);
        sid = s.id;
      }
      const { rows: [r] } = await pool.query(
        `INSERT INTO chat_messages (session_id, role, topic, text) VALUES ($1,$2,$3,$4) RETURNING id, created_at`,
        [sid, m.role, m.topic || null, m.text]);
      return { ...r, session_id: sid };
    },
    async chatSessionExists(id) {
      const { rows } = await pool.query(`SELECT id FROM chat_sessions WHERE id=$1`, [id]);
      return rows.length > 0;
    },
    async listChats() {
      const { rows } = await pool.query(
        `SELECT s.id, s.created_at, s.lang,
           COALESCE((SELECT json_agg(json_build_object('role',m.role,'topic',m.topic,'text',m.text,'at',m.created_at) ORDER BY m.id)
             FROM chat_messages m WHERE m.session_id=s.id), '[]') AS messages
         FROM chat_sessions s ORDER BY s.created_at DESC LIMIT 500`);
      return rows;
    },
    async addContactMessage(m) {
      const { rows: [r] } = await pool.query(
        `INSERT INTO contact_messages (name, email, message, lang, track) VALUES ($1,$2,$3,$4,$5) RETURNING id, created_at`,
        [m.name || null, m.email, m.message, m.lang || null, m.track || null]);
      return r;
    },
    async listContactMessages() {
      const { rows } = await pool.query(`SELECT * FROM contact_messages ORDER BY created_at DESC LIMIT 5000`);
      return rows;
    },
    /* ----- funnel leads (qualifier questionnaire → CRM calling list) ----- */
    // Affiliate stamp (Idea #16): a ref code resolves to a real, active
    // affiliate at creation and is written ONCE. Nothing ever updates it
    // afterwards (updateLead's whitelist excludes it on purpose).
    async resolveAffiliate(code) {
      const c = String(code || "").trim().toUpperCase();
      if (!/^[A-Z0-9][A-Z0-9_-]{3,19}$/.test(c)) return null;
      const { rows } = await pool.query(`SELECT id, code FROM affiliates WHERE code=$1 AND active=true`, [c]);
      return rows[0] || null;
    },
    async createLead(l) {
      const aff = l.affiliate_code ? await this.resolveAffiliate(l.affiliate_code) : null;
      const { rows: [r] } = await pool.query(
        `INSERT INTO leads (source, name, company_name, email, phone, website, industry, data_authority, employee_band, years_band, position, lang, lead_score, affiliate_code, affiliate_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *`,
        [l.source || "site_gate", l.name, l.company_name, l.email, l.phone || null, l.website || null,
         l.industry || null, l.data_authority || null, l.employee_band || null, l.years_band || null, l.position || null, l.lang || null,
         scoreLead(l), aff ? aff.code : null, aff ? aff.id : null]);
      return r;
    },
    // First-touch stamp for a lead captured without a ref that later
    // proves to carry one: writes ONLY when the stamp is still empty.
    async stampLeadAffiliate(id, code) {
      const aff = await this.resolveAffiliate(code);
      if (!aff) return null;
      const { rows: [r] } = await pool.query(
        `UPDATE leads SET affiliate_code=$2, affiliate_id=$3 WHERE id=$1 AND affiliate_code IS NULL RETURNING *`, [id, aff.code, aff.id]);
      if (r) return r;
      const { rows } = await pool.query(`SELECT * FROM leads WHERE id=$1`, [id]);
      return rows[0] || null;
    },
    async listLeads(f = {}) {
      const where = [], v = [];
      if (f.status) { v.push(f.status); where.push(`l.status=$${v.length}`); }
      if (f.affiliate_code) { v.push(String(f.affiliate_code).toUpperCase()); where.push(`l.affiliate_code=$${v.length}`); }
      if (f.unassigned) where.push(`l.assigned_to IS NULL`);
      else if (f.assigned_to) { v.push(f.assigned_to); where.push(`l.assigned_to=$${v.length}`); }
      const { rows } = await pool.query(
        `SELECT l.*, b.folio AS bk_folio, b.appt_date::text AS bk_date, b."window" AS bk_window, b.profile AS bk_profile,
                s.folio AS sub_folio, s.estimate_low AS sub_low, s.estimate_high AS sub_high
         FROM leads l
         LEFT JOIN bookings b ON b.id = l.booking_id AND b.status <> 'cancelled'
         LEFT JOIN LATERAL (SELECT folio, estimate_low, estimate_high FROM submissions
                            WHERE lower(email) = lower(l.email) ORDER BY created_at DESC LIMIT 1) s ON true
         ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY l.created_at DESC LIMIT 5000`, v);
      for (const r of rows) {
        if (r.lead_score == null) r.lead_score = scoreLead(r);
        const prof = r.bk_profile && typeof r.bk_profile === "object" ? r.bk_profile : {};
        r.crm = {
          folio: r.bk_folio || r.sub_folio || null,
          worth_low: prof.estimate_low != null ? prof.estimate_low : (r.sub_low != null ? Number(r.sub_low) : null),
          worth_high: prof.estimate_high != null ? prof.estimate_high : (r.sub_high != null ? Number(r.sub_high) : null),
          booked: !!r.booking_id,
          appt_date: r.bk_date || null,
          window: r.bk_window || null,
        };
        delete r.bk_folio; delete r.bk_date; delete r.bk_window; delete r.bk_profile;
        delete r.sub_folio; delete r.sub_low; delete r.sub_high;
      }
      return rows;
    },
    async getLead(id) {
      const { rows } = await pool.query(`SELECT * FROM leads WHERE id=$1`, [id]);
      return rows[0] || null;
    },
    // Caller updates: status and/or assigned_to and/or booking_id. A status
    // change stamps who/when so the console shows the last touch.
    async updateLead(id, p) {
      const sets = [], v = [];
      for (const k of ["status", "assigned_to", "booking_id"]) if (p[k] !== undefined) { v.push(p[k]); sets.push(`${k}=$${v.length}`); }
      if (!sets.length) return null;
      if (p.status !== undefined) { sets.push("status_updated_at = now()"); if (p.updated_by) { v.push(p.updated_by); sets.push(`status_updated_by=$${v.length}`); } }
      v.push(id);
      const { rows: [r] } = await pool.query(`UPDATE leads SET ${sets.join(", ")} WHERE id=$${v.length} RETURNING *`, v);
      return r || null;
    },
    // When a lead books the Zoom, flip the newest open lead with that email
    // to booked and link the appointment. Best-effort by design (the booking
    // itself is the record of truth).
    async markLeadBooked(email, bookingId, actor) {
      const { rows: [r] } = await pool.query(
        `UPDATE leads SET status='booked', booking_id=$2, status_updated_at=now(), status_updated_by=$3
         WHERE id = (SELECT id FROM leads WHERE lower(email)=lower($1) AND status <> 'booked' ORDER BY created_at DESC LIMIT 1)
         RETURNING *`, [email, bookingId, actor || "funnel"]);
      return r || null;
    },
    /* ----- DATA affiliate program (Idea #16, Nov 30 2026) -----
       Self-service affiliate accounts, the close-only accrual ledger
       and monthly payout records. Record-keeping only: no money moves
       through this layer. Split math lives in server/affiliate.js. */
    async createAffiliate(a) {
      const { rows: [r] } = await pool.query(
        `INSERT INTO affiliates (id, name, email, password_hash, code, w9_on_file) VALUES ($1,$2,$3,$4,$5,$6)
         RETURNING id, name, email, code, active, w9_on_file, created_at`,
        [a.id, a.name, String(a.email).toLowerCase(), a.password_hash, a.code, !!a.w9_on_file]);
      return r;
    },
    async getAffiliateByEmail(email) {
      const { rows } = await pool.query(`SELECT * FROM affiliates WHERE email=$1`, [String(email || "").toLowerCase()]);
      return rows[0] || null;
    },
    async getAffiliateByCode(code) {
      const { rows } = await pool.query(`SELECT * FROM affiliates WHERE code=$1`, [String(code || "").toUpperCase()]);
      return rows[0] || null;
    },
    async getAffiliateById(id) {
      const { rows } = await pool.query(`SELECT * FROM affiliates WHERE id=$1`, [id]);
      return rows[0] || null;
    },
    // Deactivate/reactivate (Dec 1 2026): flips the active flag ONLY.
    // The affiliate row, its stamped leads, deals and ledger rows are
    // never deleted, so attribution history survives intact.
    async setAffiliateActive(id, active) {
      const { rows: [r] } = await pool.query(
        `UPDATE affiliates SET active=$2 WHERE id=$1
         RETURNING id, name, email, code, active, w9_on_file, created_at`, [id, !!active]);
      return r || null;
    },
    async listAffiliates() {
      const { rows } = await pool.query(
        `SELECT a.id, a.name, a.email, a.code, a.active, a.w9_on_file, a.created_at,
           (SELECT count(*)::int FROM leads l WHERE l.affiliate_id=a.id) AS leads_count,
           (SELECT count(*)::int FROM affiliate_deals d WHERE d.affiliate_id=a.id) AS closed_deals,
           (SELECT coalesce(sum(amount_cents),0)::bigint FROM affiliate_accruals ac WHERE ac.affiliate_id=a.id AND ac.status='accrued') AS accrued_cents,
           (SELECT coalesce(sum(amount_cents),0)::bigint FROM affiliate_accruals ac WHERE ac.affiliate_id=a.id AND ac.status='payable') AS payable_cents,
           (SELECT coalesce(sum(amount_cents),0)::bigint FROM affiliate_accruals ac WHERE ac.affiliate_id=a.id AND ac.status='paid') AS paid_cents
         FROM affiliates a ORDER BY a.created_at`);
      return rows.map(r => ({ ...r, accrued_cents: Number(r.accrued_cents), payable_cents: Number(r.payable_cents), paid_cents: Number(r.paid_cents) }));
    },
    async affiliateTotals(id) {
      const { rows: [r] } = await pool.query(
        `SELECT
           (SELECT count(*)::int FROM leads WHERE affiliate_id=$1) AS leads_count,
           (SELECT count(*)::int FROM affiliate_deals WHERE affiliate_id=$1) AS closed_deals,
           (SELECT coalesce(sum(amount_cents),0)::bigint FROM affiliate_accruals WHERE affiliate_id=$1 AND status='accrued') AS accrued_cents,
           (SELECT coalesce(sum(amount_cents),0)::bigint FROM affiliate_accruals WHERE affiliate_id=$1 AND status='payable') AS payable_cents,
           (SELECT coalesce(sum(amount_cents),0)::bigint FROM affiliate_accruals WHERE affiliate_id=$1 AND status='paid') AS paid_cents`, [id]);
      return { leads_count: r.leads_count, closed_deals: r.closed_deals, accrued_cents: Number(r.accrued_cents), payable_cents: Number(r.payable_cents), paid_cents: Number(r.paid_cents) };
    },
    // THE close: an admin marks a deal closed AND DATA paid. The deal
    // row and (when the lead carries an affiliate) its accrual are
    // written in ONE transaction — before this moment no accrual can
    // exist for the deal.
    async closeAffiliateDeal(d, split) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const { rows: [deal] } = await client.query(
          `INSERT INTO affiliate_deals (lead_id, folio, affiliate_id, affiliate_code, gross_cents, seller_cents, data_share_cents, affiliate_cents, data_net_cents, paid_at, note, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
          [d.lead_id || null, d.folio || null, d.affiliate_id || null, d.affiliate_code || null,
           split.gross_cents, split.seller_cents, split.data_share_cents, split.affiliate_cents, split.data_net_cents,
           d.paid_at || null, d.note || null, d.created_by || null]);
        let accrual = null;
        if (d.affiliate_id) {
          const { rows: [ac] } = await client.query(
            `INSERT INTO affiliate_accruals (affiliate_id, deal_id, amount_cents) VALUES ($1,$2,$3) RETURNING *`,
            [d.affiliate_id, deal.id, split.affiliate_cents]);
          accrual = ac;
        }
        await client.query("COMMIT");
        return { deal, accrual };
      } catch (e) { await client.query("ROLLBACK"); throw e; } finally { client.release(); }
    },
    async listAffiliateDeals(f = {}) {
      const w = [], v = [];
      if (f.affiliate_id) { v.push(f.affiliate_id); w.push(`affiliate_id=$${v.length}`); }
      if (f.lead_id) { v.push(f.lead_id); w.push(`lead_id=$${v.length}`); }
      const { rows } = await pool.query(`SELECT * FROM affiliate_deals ${w.length ? "WHERE " + w.join(" AND ") : ""} ORDER BY created_at DESC LIMIT 1000`, v);
      return rows;
    },
    async listAffiliateAccruals(affiliateId) {
      const { rows } = await pool.query(`SELECT * FROM affiliate_accruals WHERE affiliate_id=$1 ORDER BY id`, [affiliateId]);
      return rows;
    },
    // Monthly payout: bundle the month's 'accrued' entries into one
    // payout record and flip them to 'payable'. Null when the month
    // has nothing accrued.
    async createAffiliatePayout(affiliateId, month, by) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const { rows: entries } = await client.query(
          `SELECT * FROM affiliate_accruals WHERE affiliate_id=$1 AND status='accrued'
             AND to_char(accrued_at, 'YYYY-MM')=$2 FOR UPDATE`, [affiliateId, month]);
        if (!entries.length) { await client.query("ROLLBACK"); return null; }
        const total = entries.reduce((s, e) => s + Number(e.amount_cents), 0);
        const { rows: [p] } = await client.query(
          `INSERT INTO affiliate_payouts (affiliate_id, period_month, total_cents, created_by) VALUES ($1,$2,$3,$4) RETURNING *`,
          [affiliateId, month, total, by || null]);
        await client.query(`UPDATE affiliate_accruals SET status='payable', payout_id=$1 WHERE id = ANY($2::bigint[])`, [p.id, entries.map(e => e.id)]);
        await client.query("COMMIT");
        return p;
      } catch (e) { await client.query("ROLLBACK"); throw e; } finally { client.release(); }
    },
    async markAffiliatePayoutPaid(id, by) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const { rows: [p] } = await client.query(
          `UPDATE affiliate_payouts SET status='paid', paid_at=now(), paid_by=$2 WHERE id=$1 AND status='pending' RETURNING *`, [id, by || null]);
        if (!p) { await client.query("ROLLBACK"); return null; }
        await client.query(`UPDATE affiliate_accruals SET status='paid' WHERE payout_id=$1 AND status='payable'`, [id]);
        await client.query("COMMIT");
        return p;
      } catch (e) { await client.query("ROLLBACK"); throw e; } finally { client.release(); }
    },
    async listAffiliatePayouts(affiliateId) {
      const { rows } = affiliateId
        ? await pool.query(`SELECT * FROM affiliate_payouts WHERE affiliate_id=$1 ORDER BY id DESC`, [affiliateId])
        : await pool.query(`SELECT * FROM affiliate_payouts ORDER BY id DESC LIMIT 1000`);
      return rows;
    },
    /* ----- affiliate documents / paperwork vault (P2, additions) ----- */
    async listAffiliateDocuments(affiliateId) {
      const { rows } = await pool.query(
        `SELECT id, affiliate_id, kind, title, version, note, (body IS NOT NULL) AS has_text, created_by, created_at, accepted_by, accepted_at
         FROM affiliate_documents WHERE affiliate_id=$1 ORDER BY created_at DESC`, [affiliateId]);
      return rows;
    },
    async getAffiliateDocument(id) {
      const { rows } = await pool.query(`SELECT * FROM affiliate_documents WHERE id=$1`, [id]);
      return rows[0] || null;
    },
    async addAffiliateDocument(d) {
      const { rows: [r] } = await pool.query(
        `INSERT INTO affiliate_documents (id, affiliate_id, kind, title, version, note, body, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [d.id, d.affiliate_id, d.kind, d.title, d.version || null, d.note || null, d.body || null, d.created_by || null]);
      return r;
    },
    async acceptAffiliateDocument(id, by) {
      const { rows: [r] } = await pool.query(
        `UPDATE affiliate_documents SET accepted_by=$2, accepted_at=now()
         WHERE id=$1 AND accepted_at IS NULL RETURNING *`, [id, by]);
      return r || null;
    },
    /* ----- account approval state (Phase E / P3, Dec 3 2026) -----
       One state machine over BOTH self-serve doors. Table names are
       fixed by the kind map — never from request input. A missing
       column value (rows created before the migration) reads as
       'approved': nobody who exists today is ever gated. */
    async getAccountApproval(kind, id) {
      const table = kind === "affiliate" ? "affiliates" : "customer_accounts";
      const { rows } = await pool.query(`SELECT approval_state FROM ${table} WHERE id=$1`, [id]);
      return rows[0] ? (rows[0].approval_state || "approved") : null;
    },
    async setAccountPending(kind, id) {
      const table = kind === "affiliate" ? "affiliates" : "customer_accounts";
      const { rows: [r] } = await pool.query(
        `UPDATE ${table} SET approval_state='pending', approval_requested_at=now() WHERE id=$1 RETURNING id, email, name`, [id]);
      return r || null;
    },
    async decideAccountApproval(kind, id, state, by, note) {
      const table = kind === "affiliate" ? "affiliates" : "customer_accounts";
      const { rows: [r] } = await pool.query(
        `UPDATE ${table} SET approval_state=$2, approval_decided_by=$3, approval_decided_at=now(), approval_note=$4
         WHERE id=$1 AND coalesce(approval_state,'approved') <> $2 RETURNING id, email, name`, [id, state, by, note || null]);
      return r || null;
    },
    async listAccountApprovals(kind, state) {
      const table = kind === "affiliate" ? "affiliates" : "customer_accounts";
      const { rows } = await pool.query(
        `SELECT id, email, name, coalesce(approval_state,'approved') AS approval_state, approval_requested_at, approval_decided_by, approval_decided_at, approval_note
         FROM ${table} WHERE coalesce(approval_state,'approved') = $1
         ORDER BY coalesce(approval_requested_at, approval_decided_at) DESC NULLS LAST LIMIT 500`, [state]);
      return rows;
    },
    /* ----- appointment bookings (screening profile rides along) ----- */
    async createBooking(bk) {
      const q = bk.qualifiers || {};
      const { rows: [r] } = await pool.query(
        `INSERT INTO bookings (name, company_name, email, phone, appt_date, "window", note, lang, folio, profile, zoom_invitees, industry, data_authority, employee_band, years_band, position)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING *, appt_date::text AS appt_date`,
        [bk.name, bk.company_name || null, bk.email, bk.phone || null, bk.appt_date, bk.window, bk.note || null, bk.lang || null, bk.folio || null,
         JSON.stringify(bk.profile), bk.zoom_invitees || [],
         q.industry || bk.industry || null, q.data_authority || bk.data_authority || null, q.employee_band || bk.employee_band || null,
         q.years_band || bk.years_band || null, q.position || bk.position || null]);
      return r;
    },
    async listBookings() {
      const { rows } = await pool.query(`SELECT *, appt_date::text AS appt_date FROM bookings ORDER BY bookings.appt_date, bookings.created_at DESC LIMIT 5000`);
      return rows;
    },
    async getBooking(id) {
      const { rows } = await pool.query(`SELECT *, appt_date::text AS appt_date FROM bookings WHERE id=$1`, [id]);
      return rows[0] || null;
    },
    async updateBookingStatus(id, status) {
      const { rows: [r] } = await pool.query(`UPDATE bookings SET status=$2 WHERE id=$1 RETURNING *, appt_date::text AS appt_date`, [id, status]);
      return r || null;
    },
    async setBookingFolio(id, folio) {
      const { rowCount } = await pool.query(`UPDATE bookings SET folio=$2 WHERE id=$1 AND folio IS NULL`, [id, folio]);
      return rowCount > 0;
    },
    async updateBookingZoom(id, z) {
      const sets = [], v = [];
      for (const k of ["zoom_status", "zoom_meeting_id", "zoom_join_url", "zoom_start_url", "zoom_invitees", "zoom_note"]) if (z[k] !== undefined) { v.push(z[k]); sets.push(`${k}=$${v.length}`); }
      if (z.zoom_status === "created") sets.push("zoom_created_at = now()");
      if (!sets.length) return null;
      v.push(id);
      const { rows: [r] } = await pool.query(`UPDATE bookings SET ${sets.join(", ")} WHERE id=$${v.length} RETURNING *, appt_date::text AS appt_date`, v);
      return r || null;
    },
    async listSubmissions() {
      const { rows } = await pool.query(
        `SELECT s.*, COALESCE((SELECT json_agg(json_build_object('id',f.id,'name',f.original_name,'size',f.size_bytes) ORDER BY f.id)
           FROM sample_files f WHERE f.folio=s.folio), '[]') AS samples
         FROM submissions s ORDER BY created_at DESC LIMIT 5000`);
      return rows.map(r => { delete r.upload_token_hash; return r; });
    },
    async listFeedback() {
      const { rows } = await pool.query(`SELECT * FROM feedback ORDER BY created_at DESC LIMIT 5000`);
      return rows;
    },
    async updateStatus(folio, status) {
      const { rowCount } = await pool.query(`UPDATE submissions SET status=$2 WHERE folio=$1`, [folio, status]);
      if (rowCount) await pool.query(`INSERT INTO status_history (folio, status) VALUES ($1,$2)`, [folio, status]);
      return rowCount > 0;
    },
    async getSample(id) {
      const { rows } = await pool.query(`SELECT * FROM sample_files WHERE id=$1`, [id]);
      return rows[0] || null;
    },
    /* ----- owner CRM: staff accounts ----- */
    async listStaff() {
      const { rows } = await pool.query(`SELECT id, email, name, role, active, created_by, created_at FROM staff_users ORDER BY created_at`);
      return rows;
    },
    async getStaffByEmail(email) {
      const { rows } = await pool.query(`SELECT * FROM staff_users WHERE email=$1`, [String(email || "").toLowerCase()]);
      return rows[0] || null;
    },
    async getStaffById(id) {
      const { rows } = await pool.query(`SELECT * FROM staff_users WHERE id=$1`, [id]);
      return rows[0] || null;
    },
    async createStaff(s) {
      const { rows: [r] } = await pool.query(
        `INSERT INTO staff_users (id, email, name, role, password_hash, created_by) VALUES ($1,$2,$3,$4,$5,$6)
         RETURNING id, email, name, role, active, created_by, created_at`,
        [s.id, s.email, s.name, s.role, s.password_hash, s.created_by || null]);
      return r;
    },
    async updateStaff(id, p) {
      const sets = [], v = [];
      for (const k of ["name", "role", "active", "password_hash"]) if (p[k] !== undefined) { v.push(p[k]); sets.push(`${k}=$${v.length}`); }
      if (!sets.length) return null;
      v.push(id);
      const { rows: [r] } = await pool.query(`UPDATE staff_users SET ${sets.join(", ")} WHERE id=$${v.length} RETURNING id, email, name, role, active, created_at`, v);
      return r || null;
    },
    /* ----- owner CRM: email outbox (queued until a transport confirms) ----- */
    async addOutbox(m) {
      const { rows: [r] } = await pool.query(
        `INSERT INTO email_outbox (kind, channel, to_email, to_name, subject, body, folio, engagement_id, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
        [m.kind, m.channel || "email", m.to_email || null, m.to_name || null, m.subject || null, m.body, m.folio || null, m.engagement_id || null, m.created_by || null]);
      return r;
    },
    async listOutbox(limit = 300) {
      const { rows } = await pool.query(`SELECT * FROM email_outbox ORDER BY id DESC LIMIT $1`, [limit]);
      return rows;
    },
    async getOutbox(id) {
      const { rows } = await pool.query(`SELECT * FROM email_outbox WHERE id=$1`, [id]);
      return rows[0] || null;
    },
    async markOutbox(id, status, note) {
      const { rows: [r] } = await pool.query(
        `UPDATE email_outbox SET status=$2, transport_note=$3, sent_at = CASE WHEN $2='sent' THEN now() ELSE sent_at END WHERE id=$1 RETURNING *`,
        [id, status, note || null]);
      return r || null;
    },
    /* ----- funnel email verification (Nov 30 2026) ----- */
    async createEmailVerification(v) {
      const { rows: [r] } = await pool.query(
        `INSERT INTO email_verifications (id, email, token_hash, code_hash, lang, expires_at)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [v.id, v.email, v.token_hash, v.code_hash || null, v.lang || null, v.expires_at]);
      return r;
    },
    async getEmailVerificationById(id) {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(id || ""))) return null;
      const { rows } = await pool.query(`SELECT * FROM email_verifications WHERE id=$1`, [id]);
      return rows[0] || null;
    },
    async getEmailVerificationByTokenHash(hash) {
      const { rows } = await pool.query(`SELECT * FROM email_verifications WHERE token_hash=$1`, [hash]);
      return rows[0] || null;
    },
    async markEmailVerified(id) {
      const { rows: [r] } = await pool.query(
        `UPDATE email_verifications SET verified_at=now() WHERE id=$1 AND verified_at IS NULL RETURNING *`, [id]);
      if (r) return r;
      const { rows } = await pool.query(`SELECT * FROM email_verifications WHERE id=$1`, [id]);
      return rows[0] || null;
    },
    async bumpVerificationAttempts(id) {
      await pool.query(`UPDATE email_verifications SET attempts=attempts+1 WHERE id=$1`, [id]);
    },
    async hasVerifiedEmail(email) {
      const { rows } = await pool.query(
        `SELECT 1 FROM email_verifications WHERE lower(email)=lower($1) AND verified_at IS NOT NULL AND verified_at > now() - interval '24 hours' LIMIT 1`,
        [String(email || "")]);
      return rows.length > 0;
    },
    /* ----- owner CRM: offer board ----- */
    async addOffer(o) {
      const { rows: [r] } = await pool.query(
        `INSERT INTO offers (folio, engagement_id, partner_name, partner_email, amount, currency, terms_note, recorded_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [o.folio || null, o.engagement_id || null, o.partner_name, o.partner_email || null, o.amount, o.currency || "USD", o.terms_note || null, o.recorded_by || null]);
      return r;
    },
    async listOffers(f = {}) {
      const w = [], v = [];
      if (f.folio) { v.push(f.folio); w.push(`folio=$${v.length}`); }
      if (f.engagement_id) { v.push(f.engagement_id); w.push(`engagement_id=$${v.length}`); }
      const { rows } = await pool.query(`SELECT * FROM offers ${w.length ? "WHERE " + w.join(" AND ") : ""} ORDER BY created_at DESC LIMIT 1000`, v);
      return rows;
    },
    async decideOffer(id, status, by) {
      const { rows: [r] } = await pool.query(
        `UPDATE offers SET status=$2, decided_by=$3, decided_at=now() WHERE id=$1 AND status='open' RETURNING *`, [id, status, by]);
      return r || null;
    },
    /* ----- owner CRM: partner queue + per-file thread ----- */
    async addPartnerMessage(m) {
      const { rows: [r] } = await pool.query(
        `INSERT INTO partner_messages (engagement_id, folio, direction, channel, author, text) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [m.engagement_id || null, m.folio || null, m.direction, m.channel || "email", m.author || null, m.text]);
      return r;
    },
    async listPartnerMessages(engagementId) {
      const { rows } = engagementId
        ? await pool.query(`SELECT * FROM partner_messages WHERE engagement_id=$1 ORDER BY id`, [engagementId])
        : await pool.query(`SELECT * FROM partner_messages ORDER BY id DESC LIMIT 500`);
      return rows;
    },
    async addFileMessage(m) {
      const { rows: [r] } = await pool.query(
        `INSERT INTO file_messages (folio, direction, kind, author, text) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
        [m.folio, m.direction, m.kind || "note", m.author || null, m.text]);
      return r;
    },
    async listFileMessages(folio) {
      const { rows } = await pool.query(`SELECT * FROM file_messages WHERE folio=$1 ORDER BY id`, [folio]);
      return rows;
    },
    /* ----- owner CRM: checklist, stuck note, assignment, history ----- */
    async listChecklist(folio) {
      const { rows } = await pool.query(`SELECT * FROM checklist_items WHERE folio=$1 ORDER BY id`, [folio]);
      return rows;
    },
    async addChecklistItem(i) {
      const { rows: [r] } = await pool.query(
        `INSERT INTO checklist_items (folio, source, label, expect, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
        [i.folio, i.source || "staff", i.label, i.expect || null, i.created_by || null]);
      return r;
    },
    async updateChecklistItem(id, p) {
      const sets = [], v = [];
      for (const k of ["label", "expect", "status", "satisfied_by_file"]) if (p[k] !== undefined) { v.push(p[k]); sets.push(`${k}=$${v.length}`); }
      if (!sets.length) return null;
      if (p.status === "requested") sets.push("requested_at = now()");
      if (p.status === "received") sets.push("received_at = now()");
      sets.push("updated_at = now()");
      v.push(id);
      const { rows: [r] } = await pool.query(`UPDATE checklist_items SET ${sets.join(", ")} WHERE id=$${v.length} RETURNING *`, v);
      return r || null;
    },
    async getFileNote(folio) {
      const { rows } = await pool.query(`SELECT * FROM file_notes WHERE folio=$1`, [folio]);
      return rows[0] || null;
    },
    async setFileNote(folio, n) {
      const { rows: [r] } = await pool.query(
        `INSERT INTO file_notes (folio, reason_category, note, next_action, action_owner, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (folio) DO UPDATE SET reason_category=$2, note=$3, next_action=$4, action_owner=$5, updated_by=$6, updated_at=now()
         RETURNING *`,
        [folio, n.reason_category || null, n.note || null, n.next_action || null, n.action_owner || null, n.updated_by || null]);
      return r;
    },
    async setAssignment(folio, email) {
      const { rowCount } = await pool.query(`UPDATE submissions SET assigned_to=$2 WHERE folio=$1`, [folio, email || null]);
      return rowCount > 0;
    },
    async listStatusHistory(folio) {
      const { rows } = await pool.query(`SELECT status, changed_at FROM status_history WHERE folio=$1 ORDER BY id`, [folio]);
      return rows;
    },
    /* ----- seller intake backend (Dec 5 2026, blueprint Part 3) -----
       One intake = one folio from the SAME counter as submissions,
       so the team works one queue. The state machine and the
       signed-agreement gate live in server/intake.js and are
       re-checked HERE (transitionIntake / createTransfer) so no
       caller can move an intake — or move data — past the gate
       by writing states directly. */
    async createIntake(v) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const y = YEAR();
        const { rows: [c] } = await client.query(
          `INSERT INTO folio_counters (year, n) VALUES ($1, 1)
           ON CONFLICT (year) DO UPDATE SET n = folio_counters.n + 1 RETURNING n`, [y]);
        const folio = folioOf(y, c.n);
        const { rows: [row] } = await client.query(
          `INSERT INTO intakes (id, folio, company_name, contact_name, email, phone, lang, token_hash, details)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
          [v.id, folio, v.company_name, v.contact_name, v.email, v.phone || null, v.lang || null, v.token_hash, JSON.stringify(v.details || {})]);
        await client.query(`INSERT INTO intake_history (intake_id, folio, from_state, to_state, actor) VALUES ($1,$2,NULL,'draft',$3)`,
          [v.id, folio, v.actor || "seller"]);
        await client.query("COMMIT");
        return row;
      } catch (e) { await client.query("ROLLBACK"); throw e; } finally { client.release(); }
    },
    async getIntakeById(id) {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(id || ""))) return null;
      const { rows } = await pool.query(`SELECT * FROM intakes WHERE id=$1`, [id]);
      return rows[0] || null;
    },
    async getIntakeByFolio(folio) {
      const { rows } = await pool.query(`SELECT * FROM intakes WHERE folio=$1`, [folio]);
      return rows[0] || null;
    },
    async listIntakes(f = {}) {
      const w = [], v = [];
      if (f.state) { v.push(f.state); w.push(`state=$${v.length}`); }
      const { rows } = await pool.query(`SELECT * FROM intakes ${w.length ? "WHERE " + w.join(" AND ") : ""} ORDER BY created_at DESC LIMIT 5000`, v);
      return rows;
    },
    // Save-as-you-go: details are writable ONLY while the intake
    // is a draft — once it is in review the record is what our
    // side valued, and it no longer moves under the seller.
    async saveIntakeDetails(id, details) {
      const { rows: [r] } = await pool.query(
        `UPDATE intakes SET details=$2, updated_at=now() WHERE id=$1 AND state='draft' RETURNING *`,
        [id, JSON.stringify(details || {})]);
      return r || null;
    },
    // Returns { intake } on success, { error } when the state
    // machine or the agreement gate refuses, null when missing.
    async transitionIntake(id, to, actor, detail = {}, patch = {}) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const { rows: [row] } = await client.query(`SELECT * FROM intakes WHERE id=$1 FOR UPDATE`, [id]);
        if (!row) { await client.query("ROLLBACK"); return null; }
        const { rows: [agr] } = await client.query(`SELECT * FROM intake_agreements WHERE intake_id=$1`, [id]);
        const chk = intakeLogic.assertTransition(row, to, agr || null);
        if (!chk.ok) { await client.query("ROLLBACK"); return { error: chk }; }
        const sets = ["state=$2", "updated_at=now()"], v = [id, to];
        for (const k of ["terms_note", "terms_amount", "terms_by", "qc_note", "buyer_note", "clawback_note", "assigned_to"])
          if (patch[k] !== undefined) { v.push(patch[k]); sets.push(`${k}=$${v.length}`); }
        if (to === "terms_sent") sets.push("terms_at=now()");
        const { rows: [r] } = await client.query(`UPDATE intakes SET ${sets.join(", ")} WHERE id=$1 RETURNING *`, v);
        await client.query(`INSERT INTO intake_history (intake_id, folio, from_state, to_state, actor, detail) VALUES ($1,$2,$3,$4,$5,$6)`,
          [id, row.folio, row.state, to, actor || null, JSON.stringify(detail || {})]);
        await client.query("COMMIT");
        return { intake: r };
      } catch (e) { await client.query("ROLLBACK"); throw e; } finally { client.release(); }
    },
    async listIntakeHistory(folio) {
      const { rows } = await pool.query(`SELECT * FROM intake_history WHERE folio=$1 ORDER BY id`, [folio]);
      return rows;
    },
    /* ----- the purchase-agreement record (the gate) ----- */
    async getAgreement(intakeId) {
      const { rows } = await pool.query(`SELECT * FROM intake_agreements WHERE intake_id=$1`, [intakeId]);
      return rows[0] || null;
    },
    async upsertAgreement(a) {
      const { rows: [r] } = await pool.query(
        `INSERT INTO intake_agreements (id, intake_id, folio, status, document_ref)
         VALUES ($1,$2,$3,'draft',$4)
         ON CONFLICT (intake_id) DO UPDATE SET document_ref = COALESCE(EXCLUDED.document_ref, intake_agreements.document_ref), updated_at = now()
         RETURNING *`,
        [a.id, a.intake_id, a.folio, a.document_ref || null]);
      return r;
    },
    async setAgreementStatus(intakeId, status, f = {}) {
      const { rows: [r] } = await pool.query(
        `UPDATE intake_agreements SET status=$2,
           document_ref = COALESCE($3, document_ref),
           sent_at   = CASE WHEN $2='sent'   THEN now() ELSE sent_at END,
           signed_at = CASE WHEN $2='signed' THEN now() ELSE signed_at END,
           signer_name = COALESCE($4, signer_name),
           signed_by   = CASE WHEN $2='signed' THEN $5 ELSE signed_by END,
           updated_at = now()
         WHERE intake_id=$1 RETURNING *`,
        [intakeId, status, f.document_ref || null, f.signer_name || null, f.signed_by || null]);
      return r || null;
    },
    /* ----- connector slots (interface records only) ----- */
    async upsertConnector(c) {
      const { rows: [r] } = await pool.query(
        `INSERT INTO intake_connectors (id, intake_id, folio, category, provider, status, external_ref, note)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (intake_id, category, provider) DO UPDATE SET
           status = EXCLUDED.status, external_ref = COALESCE(EXCLUDED.external_ref, intake_connectors.external_ref),
           note = COALESCE(EXCLUDED.note, intake_connectors.note), updated_at = now()
         RETURNING *`,
        [c.id, c.intake_id, c.folio, c.category, c.provider, c.status || "slot_open", c.external_ref || null, c.note || null]);
      return r;
    },
    async getConnector(id) {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(id || ""))) return null;
      const { rows } = await pool.query(`SELECT * FROM intake_connectors WHERE id=$1`, [id]);
      return rows[0] || null;
    },
    async listConnectors(folio) {
      const { rows } = await pool.query(`SELECT * FROM intake_connectors WHERE folio=$1 ORDER BY created_at`, [folio]);
      return rows;
    },
    /* ----- transfers (opened ONLY behind the signed gate) ----- */
    async createTransfer(t) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const { rows: [row] } = await client.query(`SELECT * FROM intakes WHERE id=$1 FOR UPDATE`, [t.intake_id]);
        if (!row) { await client.query("ROLLBACK"); return null; }
        const { rows: [agr] } = await client.query(`SELECT * FROM intake_agreements WHERE intake_id=$1`, [t.intake_id]);
        if (!agr || agr.status !== "signed") {
          await client.query("ROLLBACK");
          return { error: { ok: false, error_code: "agreement_not_signed", error: "no data moves before the purchase agreement is signed" } };
        }
        if (!["agreement_signed", "transfer_ready", "transfer_in_progress"].includes(row.state)) {
          await client.query("ROLLBACK");
          return { error: { ok: false, error_code: "bad_transition", error: `cannot open a transfer while the intake is ${row.state}` } };
        }
        const paths = intakeLogic.drivePairPaths(row.folio);
        const { rows: [r] } = await client.query(
          `INSERT INTO intake_transfers (id, intake_id, folio, method, connector_id, redaction_state, drive_original_path, drive_show_path, note, opened_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
          [t.id, t.intake_id, row.folio, t.method, t.connector_id || null, t.redaction_state || "pending",
           paths.original, paths.show, t.note || null, t.opened_by || null]);
        await client.query("COMMIT");
        return { transfer: r };
      } catch (e) { await client.query("ROLLBACK"); throw e; } finally { client.release(); }
    },
    async updateTransfer(id, p) {
      const sets = [], v = [];
      for (const k of ["state", "redaction_state", "drive_original_id", "drive_show_id", "note"])
        if (p[k] !== undefined) { v.push(p[k]); sets.push(`${k}=$${v.length}`); }
      if (!sets.length) return null;
      sets.push("updated_at = now()");
      v.push(id);
      const { rows: [r] } = await pool.query(`UPDATE intake_transfers SET ${sets.join(", ")} WHERE id=$${v.length} RETURNING *`, v);
      return r || null;
    },
    async listTransfers(folio) {
      const { rows } = await pool.query(`SELECT * FROM intake_transfers WHERE folio=$1 ORDER BY created_at DESC`, [folio]);
      return rows;
    },
    /* ----- customer accounts + recovery (Dec 2 2026) ----- */
    async createCustomerAccount(a) {
      const { rows: [r] } = await pool.query(
        `INSERT INTO customer_accounts (id, name, email, phone, password_hash) VALUES ($1,$2,$3,$4,$5)
         RETURNING id, name, email, phone, active, created_at, last_login_at`,
        [a.id, a.name, String(a.email).toLowerCase(), a.phone || null, a.password_hash]);
      return r;
    },
    async getCustomerByEmail(email) {
      const { rows } = await pool.query(`SELECT * FROM customer_accounts WHERE email=$1`, [String(email || "").toLowerCase()]);
      return rows[0] || null;
    },
    async getCustomerById(id) {
      const { rows } = await pool.query(`SELECT * FROM customer_accounts WHERE id=$1`, [id]);
      return rows[0] || null;
    },
    async updateCustomerPassword(id, password_hash) {
      const { rows: [r] } = await pool.query(
        `UPDATE customer_accounts SET password_hash=$2 WHERE id=$1 RETURNING id, name, email, phone, active, created_at, last_login_at`, [id, password_hash]);
      return r || null;
    },
    async touchCustomerLogin(id) {
      await pool.query(`UPDATE customer_accounts SET last_login_at=now() WHERE id=$1`, [id]);
    },
    // The seller picture under one email: newest signed submission
    // (folio + pipeline status), newest lead, newest booking.
    async getCustomerSellerSummary(email) {
      const e = String(email || "").toLowerCase();
      const [sub, lead, bk] = await Promise.all([
        pool.query(`SELECT folio, company_name, status, created_at FROM submissions WHERE lower(email)=$1 ORDER BY created_at DESC LIMIT 1`, [e]),
        pool.query(`SELECT id, company_name, status, created_at FROM leads WHERE lower(email)=$1 ORDER BY created_at DESC LIMIT 1`, [e]),
        pool.query(`SELECT id, appt_date::text AS appt_date, "window", status, zoom_status FROM bookings WHERE lower(email)=$1 ORDER BY created_at DESC LIMIT 1`, [e]),
      ]);
      return { submission: sub.rows[0] || null, lead: lead.rows[0] || null, booking: bk.rows[0] || null };
    },
    async createCustomerRecovery(v) {
      const { rows: [r] } = await pool.query(
        `INSERT INTO customer_recovery (id, account_id, channel, token_hash, code_hash, expires_at)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [v.id, v.account_id, v.channel, v.token_hash, v.code_hash || null, v.expires_at]);
      return r;
    },
    async getCustomerRecoveryByTokenHash(hash) {
      const { rows } = await pool.query(`SELECT * FROM customer_recovery WHERE token_hash=$1`, [hash]);
      return rows[0] || null;
    },
    async getLatestCustomerRecovery(accountId, channel) {
      const { rows } = await pool.query(
        `SELECT * FROM customer_recovery WHERE account_id=$1 AND channel=$2 AND used_at IS NULL ORDER BY created_at DESC LIMIT 1`, [accountId, channel]);
      return rows[0] || null;
    },
    async markCustomerRecoveryUsed(id) {
      const { rows: [r] } = await pool.query(
        `UPDATE customer_recovery SET used_at=now() WHERE id=$1 AND used_at IS NULL RETURNING *`, [id]);
      if (r) return r;
      const { rows } = await pool.query(`SELECT * FROM customer_recovery WHERE id=$1`, [id]);
      return rows[0] || null;
    },
    async invalidateCustomerRecoveries(accountId, exceptId) {
      await pool.query(`UPDATE customer_recovery SET used_at=now() WHERE account_id=$1 AND used_at IS NULL AND id <> $2`, [accountId, exceptId]);
    },
    async bumpCustomerRecoveryAttempts(id) {
      await pool.query(`UPDATE customer_recovery SET attempts=attempts+1 WHERE id=$1`, [id]);
    },
    /* ----- seller pipeline (Dec 2 2026, roadmap build) ----- */
    async getSellerPipeline(accountId) {
      const { rows } = await pool.query(`SELECT * FROM seller_pipeline WHERE account_id=$1`, [accountId]);
      return rows[0] || null;
    },
    async upsertSellerPipeline(accountId, patch) {
      const cur = (await this.getSellerPipeline(accountId)) || {
        account_id: accountId, ref_code: null, application: null, data_details: null,
        agreement: null, connections: null, extraction: null, payout: null, documents: [],
      };
      const next = { ...cur };
      for (const k of ["ref_code", "application", "data_details", "agreement", "connections", "extraction", "payout", "documents"])
        if (patch[k] !== undefined) next[k] = patch[k];
      const { rows: [r] } = await pool.query(
        `INSERT INTO seller_pipeline (account_id, ref_code, application, data_details, agreement, connections, extraction, payout, documents)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         ON CONFLICT (account_id) DO UPDATE SET ref_code=EXCLUDED.ref_code, application=EXCLUDED.application,
           data_details=EXCLUDED.data_details, agreement=EXCLUDED.agreement, connections=EXCLUDED.connections,
           extraction=EXCLUDED.extraction, payout=EXCLUDED.payout, documents=EXCLUDED.documents, updated_at=now()
         RETURNING *`,
        [accountId, next.ref_code, JSON.stringify(next.application), JSON.stringify(next.data_details), JSON.stringify(next.agreement), JSON.stringify(next.connections), JSON.stringify(next.extraction), JSON.stringify(next.payout), JSON.stringify(next.documents || [])]);
      return r;
    },
    async listSellerPipelines() {
      const { rows } = await pool.query(
        `SELECT p.*, a.email AS account_email, a.name AS account_name FROM seller_pipeline p
         JOIN customer_accounts a ON a.id = p.account_id ORDER BY p.updated_at DESC`);
      return rows;
    },
    /* ----- agreement document registry (Dec 3 2026, D1) ----- */
    async getAgreementDocument(key) {
      const { rows } = await pool.query(`SELECT * FROM agreement_documents WHERE key=$1`, [key]);
      return rows[0] || null;
    },
    async listAgreementDocuments() {
      const { rows } = await pool.query(`SELECT * FROM agreement_documents ORDER BY key`);
      return rows;
    },
    async upsertAgreementDocument(rec) {
      const { rows: [r] } = await pool.query(
        `INSERT INTO agreement_documents (key, title, version, text, final, registered_by, sha256, approved_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (key) DO UPDATE SET title=EXCLUDED.title, version=EXCLUDED.version,
           text=EXCLUDED.text, final=EXCLUDED.final, registered_by=EXCLUDED.registered_by,
           sha256=EXCLUDED.sha256, approved_by=EXCLUDED.approved_by, updated_at=now()
         RETURNING *`,
        [rec.key, rec.title, rec.version, rec.text, rec.final === true, rec.registered_by || null, rec.sha256 || null, rec.approved_by || null]);
      return r;
    },
    async close() { await pool.end(); },
  };
}

/* ---------------- JSON file (local testing only) ---------------- */
function jsonFile(dir) {
  const file = path.join(dir, "db.json");
  let chain = Promise.resolve();
  const locked = fn => (chain = chain.then(fn, fn));            // one write at a time
  const load = () => { let d; try { d = JSON.parse(fs.readFileSync(file, "utf8")); } catch { d = {}; }
    return Object.assign({ counters: {}, submissions: [], samples: [], feedback: [], history: [], ids: 0, chatSessions: [], chatMessages: [], contactMessages: [], bookings: [], leads: [], staffUsers: [], outbox: [], offers: [], partnerMessages: [], fileMessages: [], checklist: [], fileNotes: {}, emailVerifications: [], affiliates: [], affiliateDeals: [], affiliateAccruals: [], affiliatePayouts: [], intakes: [], intakeAgreements: [], intakeConnectors: [], intakeTransfers: [], intakeHistory: [], customerAccounts: [], customerRecovery: [], sellerPipelines: [], agreementDocuments: [], affiliateDocuments: [] }, d); };
  const save = d => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file + ".tmp", JSON.stringify(d, null, 1)); fs.renameSync(file + ".tmp", file); };
  const strip = s => { const { upload_token_hash, ...r } = s; return r; };
  const jsonResolve = async (d, code) => {
    const c = String(code || "").trim().toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9_-]{3,19}$/.test(c)) return null;
    const a = (d.affiliates || []).find(x => x.code === c && x.active !== false);
    return a ? { id: a.id, code: a.code } : null;
  };

  return {
    kind: "json-file",
    async init() { fs.mkdirSync(dir, { recursive: true }); if (!fs.existsSync(file)) save(load()); },
    createSubmission: s => locked(() => {
      const d = load(), y = YEAR();
      d.counters[y] = (d.counters[y] || 0) + 1;
      const row = { id: ++d.ids, folio: folioOf(y, d.counters[y]), created_at: new Date().toISOString(), ...s,
        manifest_confirmed: true, signed_at: new Date().toISOString(), sample_file_ref: null, status: "Nuevo", assigned_to: null };
      d.submissions.push(row); d.history.push({ folio: row.folio, status: "Nuevo", changed_at: row.created_at });
      save(d); return strip(row);
    }),
    async getUploadTokenHash(folio) { const s = load().submissions.find(x => x.folio === folio); return s ? s.upload_token_hash : null; },
    async countSamples(folio) { return load().samples.filter(x => x.folio === folio).length; },
    addSample: (folio, f) => locked(() => {
      const d = load(), id = ++d.ids;
      d.samples.push({ id, folio, ...f, created_at: new Date().toISOString() });
      const s = d.submissions.find(x => x.folio === folio);
      s.sample_file_ref = d.samples.filter(x => x.folio === folio).map(x => x.id).join(",");
      if (s.status === "Nuevo") s.status = "Muestra recibida";
      save(d); return id;
    }),
    addFeedback: f => locked(() => {
      const d = load(), r = { id: ++d.ids, created_at: new Date().toISOString(), ...f };
      d.feedback.push(r); save(d); return r;
    }),
    async listSubmissions() {
      const d = load();
      return d.submissions.slice().reverse().map(s => ({ ...strip(s),
        samples: d.samples.filter(x => x.folio === s.folio).map(x => ({ id: x.id, name: x.original_name, size: x.size_bytes })) }));
    },
    async listFeedback() { return load().feedback.slice().reverse(); },
    addChatMessage: m => locked(() => {
      const d = load();
      let sid = m.session_id;
      if (!sid || !d.chatSessions.some(s => s.id === sid)) {
        sid = ++d.ids;
        d.chatSessions.push({ id: sid, created_at: new Date().toISOString(), lang: m.lang || null, ip: m.ip || null });
      }
      const r = { id: ++d.ids, session_id: sid, created_at: new Date().toISOString(), role: m.role, topic: m.topic || null, text: m.text };
      d.chatMessages.push(r); save(d); return r;
    }),
    async chatSessionExists(id) { return load().chatSessions.some(s => s.id === Number(id)); },
    async listChats() {
      const d = load();
      return d.chatSessions.slice().reverse().map(s => ({ ...s,
        messages: d.chatMessages.filter(m => m.session_id === s.id).map(m => ({ role: m.role, topic: m.topic, text: m.text, at: m.created_at })) }));
    },
    addContactMessage: m => locked(() => {
      const d = load(), r = { id: ++d.ids, created_at: new Date().toISOString(), name: m.name || null, email: m.email, message: m.message, lang: m.lang || null, track: m.track || null };
      d.contactMessages.push(r); save(d); return r;
    }),
    async listContactMessages() { return load().contactMessages.slice().reverse(); },
    /* ----- funnel leads (JSON-file mirrors) ----- */
    async resolveAffiliate(code) {
      const c = String(code || "").trim().toUpperCase();
      if (!/^[A-Z0-9][A-Z0-9_-]{3,19}$/.test(c)) return null;
      const a = (load().affiliates || []).find(x => x.code === c && x.active !== false);
      return a ? { id: a.id, code: a.code } : null;
    },
    createLead: l => locked(async () => {
      const d = load();
      const aff = l.affiliate_code ? await jsonResolve(d, l.affiliate_code) : null;
      const r = { id: ++d.ids, created_at: new Date().toISOString(), source: l.source || "site_gate",
        name: l.name, company_name: l.company_name, email: l.email, phone: l.phone || null, website: l.website || null,
        industry: l.industry || null, data_authority: l.data_authority || null, employee_band: l.employee_band || null,
        years_band: l.years_band || null, position: l.position || null, lang: l.lang || null, lead_score: scoreLead(l),
        affiliate_code: aff ? aff.code : null, affiliate_id: aff ? aff.id : null,
        status: "new", assigned_to: null, booking_id: null, status_updated_at: null, status_updated_by: null };
      d.leads.push(r); save(d); return r;
    }),
    stampLeadAffiliate: (id, code) => locked(async () => {
      const d = load(), r = d.leads.find(x => x.id === Number(id));
      if (!r) return null;
      if (!r.affiliate_code) {
        const aff = await jsonResolve(d, code);
        if (aff) { r.affiliate_code = aff.code; r.affiliate_id = aff.id; save(d); }
      }
      return r;
    }),
    async listLeads(f = {}) {
      const d = load();
      return d.leads.slice().reverse().filter(l =>
        (!f.status || l.status === f.status) &&
        (!f.affiliate_code || l.affiliate_code === String(f.affiliate_code).toUpperCase()) &&
        (f.unassigned ? !l.assigned_to : !f.assigned_to || l.assigned_to === f.assigned_to)).map(l => {
        const bk = d.bookings.find(b => b.id === l.booking_id && b.status !== "cancelled") || null;
        const sub = d.submissions.slice().reverse().find(s => (s.email || "").toLowerCase() === l.email.toLowerCase()) || null;
        const prof = bk && bk.profile ? bk.profile : {};
        return { ...l,
          lead_score: l.lead_score != null ? l.lead_score : scoreLead(l),
          crm: {
            folio: (bk && bk.folio) || (sub && sub.folio) || null,
            worth_low: prof.estimate_low != null ? prof.estimate_low : (sub ? sub.estimate_low : null),
            worth_high: prof.estimate_high != null ? prof.estimate_high : (sub ? sub.estimate_high : null),
            booked: !!bk || l.status === "booked",
            appt_date: bk ? bk.appt_date : null,
            window: bk ? bk.window : null,
          } };
      });
    },
    async getLead(id) { return load().leads.find(x => x.id === Number(id)) || null; },
    updateLead: (id, p) => locked(() => {
      const d = load(), r = d.leads.find(x => x.id === Number(id));
      if (!r) return null;
      for (const k of ["status", "assigned_to", "booking_id"]) if (p[k] !== undefined) r[k] = p[k];
      if (p.status !== undefined) { r.status_updated_at = new Date().toISOString(); r.status_updated_by = p.updated_by || null; }
      save(d); return r;
    }),
    markLeadBooked: (email, bookingId, actor) => locked(() => {
      const d = load(), r = d.leads.slice().reverse().find(x => x.email.toLowerCase() === String(email).toLowerCase() && x.status !== "booked");
      if (!r) return null;
      r.status = "booked"; r.booking_id = bookingId; r.status_updated_at = new Date().toISOString(); r.status_updated_by = actor || "funnel";
      save(d); return r;
    }),
    /* ----- DATA affiliate program (JSON-file mirrors, Idea #16) ----- */
    createAffiliate: a => locked(() => {
      const d = load();
      const r = { id: a.id, name: a.name, email: String(a.email).toLowerCase(), password_hash: a.password_hash, code: a.code,
        active: true, w9_on_file: !!a.w9_on_file, created_at: new Date().toISOString() };
      (d.affiliates = d.affiliates || []).push(r); save(d);
      const { password_hash, ...pub } = r; return pub;
    }),
    async getAffiliateByEmail(email) { return (load().affiliates || []).find(x => x.email === String(email || "").toLowerCase()) || null; },
    async getAffiliateByCode(code) { return (load().affiliates || []).find(x => x.code === String(code || "").toUpperCase()) || null; },
    async getAffiliateById(id) { return (load().affiliates || []).find(x => x.id === id) || null; },
    setAffiliateActive: (id, active) => locked(() => {
      const d = load(), a = (d.affiliates || []).find(x => x.id === id);
      if (!a) return null;
      a.active = !!active; save(d);
      const { password_hash, ...pub } = a; return pub;
    }),
    async affiliateTotals(id) {
      const d = load(), ac = (d.affiliateAccruals || []).filter(x => x.affiliate_id === id);
      const sum = st => ac.filter(x => x.status === st).reduce((s, x) => s + Number(x.amount_cents || 0), 0);
      return {
        leads_count: d.leads.filter(l => l.affiliate_id === id).length,
        closed_deals: (d.affiliateDeals || []).filter(x => x.affiliate_id === id).length,
        accrued_cents: sum("accrued"), payable_cents: sum("payable"), paid_cents: sum("paid"),
      };
    },
    async listAffiliates() {
      const d = load(), out = [];
      for (const a of d.affiliates || []) {
        const { password_hash, ...pub } = a;
        out.push({ ...pub, ...(await this.affiliateTotals(a.id)) });
      }
      return out;
    },
    closeAffiliateDeal: (deal, split) => locked(() => {
      const d = load();
      const row = { id: ++d.ids, created_at: new Date().toISOString(),
        lead_id: deal.lead_id || null, folio: deal.folio || null, affiliate_id: deal.affiliate_id || null, affiliate_code: deal.affiliate_code || null,
        gross_cents: split.gross_cents, seller_cents: split.seller_cents, data_share_cents: split.data_share_cents,
        affiliate_cents: split.affiliate_cents, data_net_cents: split.data_net_cents,
        paid_at: deal.paid_at || null, note: deal.note || null, created_by: deal.created_by || null };
      (d.affiliateDeals = d.affiliateDeals || []).push(row);
      let accrual = null;
      if (deal.affiliate_id) {
        accrual = { id: ++d.ids, affiliate_id: deal.affiliate_id, deal_id: row.id, amount_cents: split.affiliate_cents,
          status: "accrued", accrued_at: row.created_at, payout_id: null };
        (d.affiliateAccruals = d.affiliateAccruals || []).push(accrual);
      }
      save(d); return { deal: row, accrual };
    }),
    async listAffiliateDeals(f = {}) {
      return (load().affiliateDeals || []).filter(x => (!f.affiliate_id || x.affiliate_id === f.affiliate_id) && (!f.lead_id || x.lead_id === Number(f.lead_id))).slice().reverse();
    },
    async listAffiliateAccruals(affiliateId) { return (load().affiliateAccruals || []).filter(x => x.affiliate_id === affiliateId); },
    createAffiliatePayout: (affiliateId, month, by) => locked(() => {
      const d = load();
      const entries = (d.affiliateAccruals || []).filter(x => x.affiliate_id === affiliateId && x.status === "accrued" && String(x.accrued_at).slice(0, 7) === month);
      if (!entries.length) return null;
      const p = { id: ++d.ids, affiliate_id: affiliateId, period_month: month,
        total_cents: entries.reduce((s, x) => s + Number(x.amount_cents || 0), 0),
        status: "pending", created_by: by || null, created_at: new Date().toISOString(), paid_at: null, paid_by: null };
      (d.affiliatePayouts = d.affiliatePayouts || []).push(p);
      for (const e of entries) { e.status = "payable"; e.payout_id = p.id; }
      save(d); return p;
    }),
    markAffiliatePayoutPaid: (id, by) => locked(() => {
      const d = load(), p = (d.affiliatePayouts || []).find(x => x.id === Number(id));
      if (!p || p.status !== "pending") return null;
      p.status = "paid"; p.paid_at = new Date().toISOString(); p.paid_by = by || null;
      for (const e of d.affiliateAccruals || []) if (e.payout_id === p.id && e.status === "payable") e.status = "paid";
      save(d); return p;
    }),
    async listAffiliatePayouts(affiliateId) {
      return (load().affiliatePayouts || []).filter(x => !affiliateId || x.affiliate_id === affiliateId).slice().reverse();
    },
    /* ----- affiliate documents / paperwork vault (P2, JSON mirrors) ----- */
    async listAffiliateDocuments(affiliateId) {
      return (load().affiliateDocuments || []).filter(x => x.affiliate_id === affiliateId)
        .map(({ body, ...r }) => ({ ...r, has_text: !!body })).slice().reverse();
    },
    async getAffiliateDocument(id) { return (load().affiliateDocuments || []).find(x => x.id === id) || null; },
    addAffiliateDocument: d => locked(() => {
      const data = load(); data.affiliateDocuments = data.affiliateDocuments || [];
      const row = { accepted_by: null, accepted_at: null, created_at: new Date().toISOString(), ...d };
      data.affiliateDocuments.push(row); save(data); return row;
    }),
    acceptAffiliateDocument: (id, by) => locked(() => {
      const data = load(), r = (data.affiliateDocuments || []).find(x => x.id === id);
      if (!r || r.accepted_at) return null;
      r.accepted_by = by; r.accepted_at = new Date().toISOString(); save(data); return r;
    }),
    /* ----- account approval state (Phase E / P3, JSON mirrors) ----- */
    async getAccountApproval(kind, id) {
      const rows = kind === "affiliate" ? (load().affiliates || []) : (load().customerAccounts || []);
      const a = rows.find(x => x.id === id);
      return a ? (a.approval_state || "approved") : null;
    },
    setAccountPending: (kind, id) => locked(() => {
      const d = load(), rows = kind === "affiliate" ? (d.affiliates = d.affiliates || []) : (d.customerAccounts = d.customerAccounts || []);
      const a = rows.find(x => x.id === id);
      if (!a) return null;
      a.approval_state = "pending"; a.approval_requested_at = new Date().toISOString(); save(d);
      return { id: a.id, email: a.email, name: a.name };
    }),
    decideAccountApproval: (kind, id, state, by, note) => locked(() => {
      const d = load(), rows = kind === "affiliate" ? (d.affiliates = d.affiliates || []) : (d.customerAccounts = d.customerAccounts || []);
      const a = rows.find(x => x.id === id);
      if (!a || (a.approval_state || "approved") === state) return null;
      a.approval_state = state; a.approval_decided_by = by; a.approval_decided_at = new Date().toISOString(); a.approval_note = note || null; save(d);
      return { id: a.id, email: a.email, name: a.name };
    }),
    async listAccountApprovals(kind, state) {
      const rows = kind === "affiliate" ? (load().affiliates || []) : (load().customerAccounts || []);
      return rows.filter(x => (x.approval_state || "approved") === state)
        .map(x => ({ id: x.id, email: x.email, name: x.name, approval_state: x.approval_state || "approved",
          approval_requested_at: x.approval_requested_at || null, approval_decided_by: x.approval_decided_by || null,
          approval_decided_at: x.approval_decided_at || null, approval_note: x.approval_note || null }))
        .slice().reverse().slice(0, 500);
    },
    /* ----- appointment bookings (JSON-file mirrors) ----- */
    createBooking: bk => locked(() => {
      const d = load(), q = bk.qualifiers || {}, r = { id: ++d.ids, created_at: new Date().toISOString(), status: "pending",
        zoom_status: "none", zoom_meeting_id: null, zoom_join_url: null, zoom_start_url: null, zoom_created_at: null, zoom_note: null,
        name: bk.name, company_name: bk.company_name || null, email: bk.email, phone: bk.phone || null, appt_date: bk.appt_date, window: bk.window, note: bk.note || null,
        industry: q.industry || bk.industry || null, data_authority: q.data_authority || bk.data_authority || null,
        employee_band: q.employee_band || bk.employee_band || null, years_band: q.years_band || bk.years_band || null, position: q.position || bk.position || null,
        lang: bk.lang || null, folio: bk.folio || null, profile: bk.profile, zoom_invitees: bk.zoom_invitees || [] };
      d.bookings.push(r); save(d); return r;
    }),
    async listBookings() { return load().bookings.slice().sort((a, b) => (a.appt_date < b.appt_date ? -1 : a.appt_date > b.appt_date ? 1 : b.id - a.id)); },
    async getBooking(id) { return load().bookings.find(x => x.id === Number(id)) || null; },
    updateBookingStatus: (id, status) => locked(() => {
      const d = load(), r = d.bookings.find(x => x.id === Number(id));
      if (!r) return null;
      r.status = status; save(d); return r;
    }),
    setBookingFolio: (id, folio) => locked(() => {
      const d = load(), r = d.bookings.find(x => x.id === Number(id));
      if (!r || r.folio) return false;
      r.folio = folio; save(d); return true;
    }),
    updateBookingZoom: (id, z) => locked(() => {
      const d = load(), r = d.bookings.find(x => x.id === Number(id));
      if (!r) return null;
      for (const k of ["zoom_status", "zoom_meeting_id", "zoom_join_url", "zoom_start_url", "zoom_invitees", "zoom_note"]) if (z[k] !== undefined) r[k] = z[k];
      if (z.zoom_status === "created") r.zoom_created_at = new Date().toISOString();
      save(d); return r;
    }),
    updateStatus: (folio, status) => locked(() => {
      const d = load(), s = d.submissions.find(x => x.folio === folio);
      if (!s) return false;
      s.status = status; d.history.push({ folio, status, changed_at: new Date().toISOString() }); save(d); return true;
    }),
    async getSample(id) { return load().samples.find(x => x.id === Number(id)) || null; },
    /* ----- owner CRM (JSON-file mirrors of the Postgres methods) ----- */
    async listStaff() { return load().staffUsers.map(({ password_hash, ...u }) => u); },
    async getStaffByEmail(email) { return load().staffUsers.find(u => u.email === String(email || "").toLowerCase()) || null; },
    async getStaffById(id) { return load().staffUsers.find(u => u.id === id) || null; },
    createStaff: s => locked(() => {
      const d = load();
      const r = { id: s.id, email: s.email, name: s.name, role: s.role, password_hash: s.password_hash, active: true, created_by: s.created_by || null, created_at: new Date().toISOString() };
      d.staffUsers.push(r); save(d);
      const { password_hash, ...pub } = r; return pub;
    }),
    updateStaff: (id, p) => locked(() => {
      const d = load(), u = d.staffUsers.find(x => x.id === id);
      if (!u) return null;
      for (const k of ["name", "role", "active", "password_hash"]) if (p[k] !== undefined) u[k] = p[k];
      save(d);
      const { password_hash, ...pub } = u; return pub;
    }),
    addOutbox: m => locked(() => {
      const d = load(), r = { id: ++d.ids, created_at: new Date().toISOString(), status: "queued", transport_note: null, sent_at: null,
        kind: m.kind, channel: m.channel || "email", to_email: m.to_email || null, to_name: m.to_name || null, subject: m.subject || null,
        body: m.body, folio: m.folio || null, engagement_id: m.engagement_id || null, created_by: m.created_by || null };
      d.outbox.push(r); save(d); return r;
    }),
    async listOutbox(limit = 300) { return load().outbox.slice().reverse().slice(0, limit); },
    async getOutbox(id) { return load().outbox.find(x => x.id === Number(id)) || null; },
    markOutbox: (id, status, note) => locked(() => {
      const d = load(), r = d.outbox.find(x => x.id === Number(id));
      if (!r) return null;
      r.status = status; r.transport_note = note || null; if (status === "sent") r.sent_at = new Date().toISOString();
      save(d); return r;
    }),
    /* ----- funnel email verification (JSON-file mirrors, Nov 30 2026) ----- */
    createEmailVerification: v => locked(() => {
      const d = load(), r = { id: v.id, created_at: new Date().toISOString(), email: v.email, token_hash: v.token_hash,
        code_hash: v.code_hash || null, lang: v.lang || null, attempts: 0, expires_at: v.expires_at, verified_at: null };
      (d.emailVerifications = d.emailVerifications || []).push(r); save(d); return r;
    }),
    async getEmailVerificationById(id) { return (load().emailVerifications || []).find(x => x.id === String(id)) || null; },
    async getEmailVerificationByTokenHash(hash) { return (load().emailVerifications || []).find(x => x.token_hash === hash) || null; },
    markEmailVerified: id => locked(() => {
      const d = load(), r = (d.emailVerifications || []).find(x => x.id === String(id));
      if (!r) return null;
      if (!r.verified_at) { r.verified_at = new Date().toISOString(); save(d); }
      return r;
    }),
    bumpVerificationAttempts: id => locked(() => {
      const d = load(), r = (d.emailVerifications || []).find(x => x.id === String(id));
      if (r) { r.attempts = (r.attempts || 0) + 1; save(d); }
    }),
    async hasVerifiedEmail(email) {
      const e = String(email || "").toLowerCase();
      return (load().emailVerifications || []).some(x => x.email.toLowerCase() === e && x.verified_at && (Date.now() - Date.parse(x.verified_at)) < 24 * 3600e3);
    },
    addOffer: o => locked(() => {
      const d = load(), r = { id: ++d.ids, created_at: new Date().toISOString(), status: "open", decided_by: null, decided_at: null,
        folio: o.folio || null, engagement_id: o.engagement_id || null, partner_name: o.partner_name, partner_email: o.partner_email || null,
        amount: o.amount, currency: o.currency || "USD", terms_note: o.terms_note || null, recorded_by: o.recorded_by || null };
      d.offers.push(r); save(d); return r;
    }),
    async listOffers(f = {}) {
      return load().offers.filter(o => (!f.folio || o.folio === f.folio) && (!f.engagement_id || o.engagement_id === f.engagement_id)).slice().reverse();
    },
    decideOffer: (id, status, by) => locked(() => {
      const d = load(), r = d.offers.find(x => x.id === Number(id));
      if (!r || r.status !== "open") return null;
      r.status = status; r.decided_by = by; r.decided_at = new Date().toISOString(); save(d); return r;
    }),
    addPartnerMessage: m => locked(() => {
      const d = load(), r = { id: ++d.ids, created_at: new Date().toISOString(), engagement_id: m.engagement_id || null, folio: m.folio || null,
        direction: m.direction, channel: m.channel || "email", author: m.author || null, text: m.text };
      d.partnerMessages.push(r); save(d); return r;
    }),
    async listPartnerMessages(engagementId) {
      const all = load().partnerMessages;
      return engagementId ? all.filter(m => m.engagement_id === engagementId) : all.slice().reverse().slice(0, 500);
    },
    addFileMessage: m => locked(() => {
      const d = load(), r = { id: ++d.ids, created_at: new Date().toISOString(), folio: m.folio, direction: m.direction, kind: m.kind || "note", author: m.author || null, text: m.text };
      d.fileMessages.push(r); save(d); return r;
    }),
    async listFileMessages(folio) { return load().fileMessages.filter(m => m.folio === folio); },
    async listChecklist(folio) { return load().checklist.filter(i => i.folio === folio); },
    addChecklistItem: i => locked(() => {
      const d = load(), now = new Date().toISOString();
      const r = { id: ++d.ids, created_at: now, updated_at: now, status: "missing", satisfied_by_file: null, requested_at: null, received_at: null,
        folio: i.folio, source: i.source || "staff", label: i.label, expect: i.expect || null, created_by: i.created_by || null };
      d.checklist.push(r); save(d); return r;
    }),
    updateChecklistItem: (id, p) => locked(() => {
      const d = load(), r = d.checklist.find(x => x.id === Number(id));
      if (!r) return null;
      for (const k of ["label", "expect", "status", "satisfied_by_file"]) if (p[k] !== undefined) r[k] = p[k];
      if (p.status === "requested") r.requested_at = new Date().toISOString();
      if (p.status === "received") r.received_at = new Date().toISOString();
      r.updated_at = new Date().toISOString(); save(d); return r;
    }),
    async getFileNote(folio) { return load().fileNotes[folio] || null; },
    setFileNote: (folio, n) => locked(() => {
      const d = load();
      const r = { folio, reason_category: n.reason_category || null, note: n.note || null, next_action: n.next_action || null,
        action_owner: n.action_owner || null, updated_by: n.updated_by || null, updated_at: new Date().toISOString() };
      d.fileNotes[folio] = r; save(d); return r;
    }),
    setAssignment: (folio, email) => locked(() => {
      const d = load(), s = d.submissions.find(x => x.folio === folio);
      if (!s) return false;
      s.assigned_to = email || null; save(d); return true;
    }),
    async listStatusHistory(folio) { return load().history.filter(h => h.folio === folio).map(h => ({ status: h.status, changed_at: h.changed_at })); },
    /* ----- seller intake backend (JSON-file mirrors, Dec 5 2026) ----- */
    createIntake: v => locked(() => {
      const d = load(), y = YEAR();
      d.counters[y] = (d.counters[y] || 0) + 1;
      const now = new Date().toISOString();
      const r = { id: v.id, folio: folioOf(y, d.counters[y]), created_at: now, updated_at: now, state: "draft",
        company_name: v.company_name, contact_name: v.contact_name, email: v.email, phone: v.phone || null,
        lang: v.lang || null, token_hash: v.token_hash, details: v.details || {},
        terms_note: null, terms_amount: null, terms_at: null, terms_by: null,
        qc_note: null, buyer_note: null, clawback_note: null, assigned_to: null };
      d.intakes.push(r);
      d.intakeHistory.push({ id: ++d.ids, intake_id: v.id, folio: r.folio, from_state: null, to_state: "draft", actor: v.actor || "seller", detail: {}, created_at: now });
      save(d); return r;
    }),
    async getIntakeById(id) { return (load().intakes || []).find(x => x.id === String(id)) || null; },
    async getIntakeByFolio(folio) { return (load().intakes || []).find(x => x.folio === folio) || null; },
    async listIntakes(f = {}) { return (load().intakes || []).filter(x => !f.state || x.state === f.state).slice().reverse(); },
    saveIntakeDetails: (id, details) => locked(() => {
      const d = load(), r = (d.intakes || []).find(x => x.id === String(id));
      if (!r || r.state !== "draft") return null;
      r.details = details || {}; r.updated_at = new Date().toISOString(); save(d); return r;
    }),
    transitionIntake: (id, to, actor, detail = {}, patch = {}) => locked(() => {
      const d = load(), r = (d.intakes || []).find(x => x.id === String(id));
      if (!r) return null;
      const agr = (d.intakeAgreements || []).find(a => a.intake_id === r.id) || null;
      const chk = intakeLogic.assertTransition(r, to, agr);
      if (!chk.ok) return { error: chk };
      const from = r.state;
      r.state = to;
      for (const k of ["terms_note", "terms_amount", "terms_by", "qc_note", "buyer_note", "clawback_note", "assigned_to"])
        if (patch[k] !== undefined) r[k] = patch[k];
      if (to === "terms_sent") r.terms_at = new Date().toISOString();
      r.updated_at = new Date().toISOString();
      d.intakeHistory.push({ id: ++d.ids, intake_id: r.id, folio: r.folio, from_state: from, to_state: to, actor: actor || null, detail: detail || {}, created_at: r.updated_at });
      save(d); return { intake: r };
    }),
    async listIntakeHistory(folio) { return (load().intakeHistory || []).filter(h => h.folio === folio); },
    async getAgreement(intakeId) { return (load().intakeAgreements || []).find(a => a.intake_id === String(intakeId)) || null; },
    upsertAgreement: a => locked(() => {
      const d = load();
      let r = (d.intakeAgreements || []).find(x => x.intake_id === a.intake_id);
      if (r) { if (a.document_ref) r.document_ref = a.document_ref; r.updated_at = new Date().toISOString(); }
      else {
        const now = new Date().toISOString();
        r = { id: a.id, intake_id: a.intake_id, folio: a.folio, status: "draft", document_ref: a.document_ref || null,
          sent_at: null, signed_at: null, signer_name: null, signed_by: null, created_at: now, updated_at: now };
        d.intakeAgreements.push(r);
      }
      save(d); return r;
    }),
    setAgreementStatus: (intakeId, status, f = {}) => locked(() => {
      const d = load(), r = (d.intakeAgreements || []).find(x => x.intake_id === String(intakeId));
      if (!r) return null;
      const now = new Date().toISOString();
      r.status = status;
      if (f.document_ref) r.document_ref = f.document_ref;
      if (status === "sent") r.sent_at = now;
      if (status === "signed") { r.signed_at = now; r.signed_by = f.signed_by || null; }
      if (f.signer_name) r.signer_name = f.signer_name;
      r.updated_at = now; save(d); return r;
    }),
    upsertConnector: c => locked(() => {
      const d = load();
      let r = (d.intakeConnectors || []).find(x => x.intake_id === c.intake_id && x.category === c.category && x.provider === c.provider);
      if (r) {
        r.status = c.status || r.status;
        if (c.external_ref) r.external_ref = c.external_ref;
        if (c.note) r.note = c.note;
        r.updated_at = new Date().toISOString();
      } else {
        const now = new Date().toISOString();
        r = { id: c.id, intake_id: c.intake_id, folio: c.folio, category: c.category, provider: c.provider,
          status: c.status || "slot_open", external_ref: c.external_ref || null, note: c.note || null, created_at: now, updated_at: now };
        d.intakeConnectors.push(r);
      }
      save(d); return r;
    }),
    async getConnector(id) { return (load().intakeConnectors || []).find(x => x.id === String(id)) || null; },
    async listConnectors(folio) { return (load().intakeConnectors || []).filter(x => x.folio === folio); },
    createTransfer: t => locked(() => {
      const d = load(), r = (d.intakes || []).find(x => x.id === t.intake_id);
      if (!r) return null;
      const agr = (d.intakeAgreements || []).find(a => a.intake_id === r.id) || null;
      if (!agr || agr.status !== "signed")
        return { error: { ok: false, error_code: "agreement_not_signed", error: "no data moves before the purchase agreement is signed" } };
      if (!["agreement_signed", "transfer_ready", "transfer_in_progress"].includes(r.state))
        return { error: { ok: false, error_code: "bad_transition", error: `cannot open a transfer while the intake is ${r.state}` } };
      const paths = intakeLogic.drivePairPaths(r.folio);
      const now = new Date().toISOString();
      const row = { id: t.id, intake_id: r.id, folio: r.folio, method: t.method, connector_id: t.connector_id || null,
        state: "opened", redaction_state: t.redaction_state || "pending",
        drive_original_path: paths.original, drive_show_path: paths.show,
        drive_original_id: null, drive_show_id: null, note: t.note || null, opened_by: t.opened_by || null,
        created_at: now, updated_at: now };
      d.intakeTransfers.push(row); save(d); return { transfer: row };
    }),
    updateTransfer: (id, p) => locked(() => {
      const d = load(), r = (d.intakeTransfers || []).find(x => x.id === String(id));
      if (!r) return null;
      for (const k of ["state", "redaction_state", "drive_original_id", "drive_show_id", "note"]) if (p[k] !== undefined) r[k] = p[k];
      r.updated_at = new Date().toISOString(); save(d); return r;
    }),
    async listTransfers(folio) { return (load().intakeTransfers || []).filter(x => x.folio === folio).slice().reverse(); },
    /* ----- customer accounts + recovery (JSON-file mirrors, Dec 2 2026) ----- */
    createCustomerAccount: a => locked(() => {
      const d = load();
      const r = { id: a.id, name: a.name, email: String(a.email).toLowerCase(), phone: a.phone || null, password_hash: a.password_hash,
        active: true, created_at: new Date().toISOString(), last_login_at: null };
      (d.customerAccounts = d.customerAccounts || []).push(r); save(d);
      const { password_hash, ...pub } = r; return pub;
    }),
    async getCustomerByEmail(email) { return (load().customerAccounts || []).find(x => x.email === String(email || "").toLowerCase()) || null; },
    async getCustomerById(id) { return (load().customerAccounts || []).find(x => x.id === id) || null; },
    updateCustomerPassword: (id, password_hash) => locked(() => {
      const d = load(), r = (d.customerAccounts || []).find(x => x.id === id);
      if (!r) return null;
      r.password_hash = password_hash; save(d);
      const { password_hash: _ph, ...pub } = r; return pub;
    }),
    touchCustomerLogin: id => locked(() => {
      const d = load(), r = (d.customerAccounts || []).find(x => x.id === id);
      if (r) { r.last_login_at = new Date().toISOString(); save(d); }
    }),
    async getCustomerSellerSummary(email) {
      const d = load(), e = String(email || "").toLowerCase();
      const sub = d.submissions.slice().reverse().find(s => (s.email || "").toLowerCase() === e) || null;
      const lead = d.leads.slice().reverse().find(l => (l.email || "").toLowerCase() === e) || null;
      const bk = d.bookings.slice().reverse().find(b => (b.email || "").toLowerCase() === e) || null;
      return {
        submission: sub ? { folio: sub.folio, company_name: sub.company_name, status: sub.status, created_at: sub.created_at } : null,
        lead: lead ? { id: lead.id, company_name: lead.company_name, status: lead.status, created_at: lead.created_at } : null,
        booking: bk ? { id: bk.id, appt_date: bk.appt_date, window: bk.window, status: bk.status, zoom_status: bk.zoom_status } : null,
      };
    },
    createCustomerRecovery: v => locked(() => {
      const d = load(), r = { id: v.id, created_at: new Date().toISOString(), account_id: v.account_id, channel: v.channel,
        token_hash: v.token_hash, code_hash: v.code_hash || null, attempts: 0, expires_at: v.expires_at, used_at: null };
      (d.customerRecovery = d.customerRecovery || []).push(r); save(d); return r;
    }),
    async getCustomerRecoveryByTokenHash(hash) { return (load().customerRecovery || []).find(x => x.token_hash === hash) || null; },
    async getLatestCustomerRecovery(accountId, channel) {
      return (load().customerRecovery || []).filter(x => x.account_id === accountId && x.channel === channel && !x.used_at).slice().reverse()[0] || null;
    },
    markCustomerRecoveryUsed: id => locked(() => {
      const d = load(), r = (d.customerRecovery || []).find(x => x.id === String(id));
      if (!r) return null;
      if (!r.used_at) { r.used_at = new Date().toISOString(); save(d); }
      return r;
    }),
    invalidateCustomerRecoveries: (accountId, exceptId) => locked(() => {
      const d = load();
      for (const r of d.customerRecovery || []) if (r.account_id === accountId && !r.used_at && r.id !== exceptId) r.used_at = new Date().toISOString();
      save(d);
    }),
    bumpCustomerRecoveryAttempts: id => locked(() => {
      const d = load(), r = (d.customerRecovery || []).find(x => x.id === String(id));
      if (r) { r.attempts = (r.attempts || 0) + 1; save(d); }
    }),
    /* ----- seller pipeline (JSON-file mirrors, Dec 2 2026) ----- */
    async getSellerPipeline(accountId) { return (load().sellerPipelines || []).find(x => x.account_id === accountId) || null; },
    upsertSellerPipeline: (accountId, patch) => locked(() => {
      const d = load();
      let r = (d.sellerPipelines = d.sellerPipelines || []).find(x => x.account_id === accountId);
      if (!r) {
        r = { account_id: accountId, ref_code: null, application: null, data_details: null, agreement: null,
          connections: null, extraction: null, payout: null, documents: [], created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
        d.sellerPipelines.push(r);
      }
      for (const k of ["ref_code", "application", "data_details", "agreement", "connections", "extraction", "payout", "documents"])
        if (patch[k] !== undefined) r[k] = patch[k];
      r.updated_at = new Date().toISOString(); save(d); return r;
    }),
    async listSellerPipelines() {
      const d = load();
      return (d.sellerPipelines || []).slice().reverse().map(p => {
        const a = (d.customerAccounts || []).find(x => x.id === p.account_id) || {};
        return { ...p, account_email: a.email || null, account_name: a.name || null };
      });
    },
    /* ----- agreement document registry (JSON-file mirrors, Dec 3 2026, D1) ----- */
    async getAgreementDocument(key) { return (load().agreementDocuments || []).find(x => x.key === key) || null; },
    async listAgreementDocuments() { return (load().agreementDocuments || []).slice(); },
    upsertAgreementDocument: (rec) => locked(() => {
      const d = load();
      let r = (d.agreementDocuments = d.agreementDocuments || []).find(x => x.key === rec.key);
      const now = new Date().toISOString();
      if (!r) { r = { key: rec.key, registered_at: now }; d.agreementDocuments.push(r); }
      Object.assign(r, { title: rec.title, version: rec.version, text: rec.text, final: rec.final === true, registered_by: rec.registered_by || null, sha256: rec.sha256 || null, approved_by: rec.approved_by || null, updated_at: now });
      save(d); return r;
    }),
    async close() {},
  };
}

module.exports = process.env.DATABASE_URL
  ? postgres(process.env.DATABASE_URL)
  : jsonFile(process.env.DATA_DIR || path.join(__dirname, "..", "data"));
