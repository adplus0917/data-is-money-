-- DATA Patrimonio — database schema (follows 03-data-model.md)
-- Safe to run more than once.

-- One row per year; the folio number is taken from here inside a transaction,
-- so two sellers signing at the same moment can never get the same folio.
CREATE TABLE IF NOT EXISTS folio_counters (
  year integer PRIMARY KEY,
  n    integer NOT NULL
);

CREATE TABLE IF NOT EXISTS submissions (
  id                 bigserial PRIMARY KEY,
  folio              text UNIQUE NOT NULL,              -- DP-2026-0001
  created_at         timestamptz NOT NULL DEFAULT now(),
  -- step 1
  sector             text NOT NULL,
  years_in_business  text NOT NULL,
  employees          text NOT NULL,
  -- step 2
  record_years       text NOT NULL,
  data_types         text[] NOT NULL,
  record_volume      text NOT NULL,
  -- step 3
  revenue_band       text NOT NULL,
  format             text NOT NULL,
  frequency          text NOT NULL CHECK (frequency IN ('ongoing','static')),
  track              text NOT NULL CHECK (track IN ('compra_directa','licencia')),
  -- step 4 (computed by the SERVER with server/engine.js)
  estimate_low       integer NOT NULL,
  estimate_high      integer NOT NULL,
  estimate_point     integer NOT NULL,
  tier               text NOT NULL,
  score              integer NOT NULL CHECK (score BETWEEN 0 AND 100),
  breakdown          jsonb NOT NULL,
  engine_version     text,
  -- step 5
  company_name       text NOT NULL,
  owner_name         text NOT NULL,
  email              text,
  phone              text,
  manifest_confirmed boolean NOT NULL DEFAULT false,
  signature_name     text NOT NULL,
  signature_method   text NOT NULL DEFAULT 'typed',
  signature_style    text,
  signature_data     text,
  signed_at          timestamptz NOT NULL,
  lang               text,
  -- step 6
  sample_file_ref    text,                               -- ids of stored samples, comma-separated
  upload_token_hash  text,                               -- sha256 of the seller's private upload token
  status             text NOT NULL DEFAULT 'Nuevo' CHECK (status IN
                     ('Nuevo','Contactado','Papel enviado','Firmado','Muestra recibida','Verificado','Pagado','En el vault'))
);
CREATE INDEX IF NOT EXISTS submissions_created_idx ON submissions (created_at DESC);

-- Each uploaded sample file (the file itself lives in private storage, never in a public folder)
CREATE TABLE IF NOT EXISTS sample_files (
  id            bigserial PRIMARY KEY,
  folio         text NOT NULL REFERENCES submissions(folio) ON DELETE CASCADE,
  stored_name   text NOT NULL,
  original_name text NOT NULL,
  size_bytes    integer NOT NULL,
  mime          text,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS feedback (
  id         bigserial PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  step       text NOT NULL,          -- 1–6, which funnel step the comment came from
  folio      text,                   -- null if the seller has no folio yet
  comment    text NOT NULL,
  lang       text
);
CREATE INDEX IF NOT EXISTS feedback_created_idx ON feedback (created_at DESC);

-- Live chat (soft launch): every visitor/bot exchange is logged so the team
-- can read what people asked. Sessions group the messages of one visitor.
CREATE TABLE IF NOT EXISTS chat_sessions (
  id         bigserial PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  lang       text,
  ip         text
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id         bigserial PRIMARY KEY,
  session_id bigint NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  role       text NOT NULL CHECK (role IN ('visitor','bot')),
  topic      text,                   -- knowledge-base topic the bot answered (bot rows)
  text       text NOT NULL
);
CREATE INDEX IF NOT EXISTS chat_messages_session_idx ON chat_messages (session_id, id);

-- "Send by email" form inside the chat (and the Contact window):
-- a message from a visitor with the email the team replies to.
CREATE TABLE IF NOT EXISTS contact_messages (
  id         bigserial PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  name       text,
  email      text NOT NULL,
  message    text NOT NULL,
  lang       text,
  track      text                    -- deal track captured with a price-gate lead (single value: compra_directa)
);
CREATE INDEX IF NOT EXISTS contact_messages_created_idx ON contact_messages (created_at DESC);
ALTER TABLE contact_messages ADD COLUMN IF NOT EXISTS track text;

-- Audit trail: every status change the team makes
CREATE TABLE IF NOT EXISTS status_history (
  id         bigserial PRIMARY KEY,
  folio      text NOT NULL REFERENCES submissions(folio) ON DELETE CASCADE,
  status     text NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT now()
);

-- =====================================================================
-- VAULT (storage pipeline). Metadata only: file CONTENTS never live in
-- this database. Contents live in: staging bucket (cloud, 7 days) →
-- master bucket (vault rack) → per-engagement viewing copies (vault rack).
-- =====================================================================

-- Every file a seller sends (sample or full corpus)
CREATE TABLE IF NOT EXISTS upload_files (
  id             uuid PRIMARY KEY,
  folio          text NOT NULL REFERENCES submissions(folio) ON DELETE RESTRICT,
  kind           text NOT NULL DEFAULT 'sample' CHECK (kind IN ('sample','corpus')),
  original_name  text NOT NULL,
  ext            text NOT NULL,
  size_bytes     bigint,
  staging_key    text UNIQUE NOT NULL,
  sha256_upload  text,                       -- computed by the web server (small files) or null (direct uploads)
  sha256_staging text,                       -- computed by the ingest worker reading staging
  sha256_master  text,                       -- re-read from master after copy; must equal staging
  scan_status    text NOT NULL DEFAULT 'pending' CHECK (scan_status IN ('pending','clean','infected','format_mismatch','skipped','error')),
  scan_detail    text,
  status         text NOT NULL DEFAULT 'awaiting_upload' CHECK (status IN ('awaiting_upload','in_staging','ingested','quarantined','failed')),
  master_key     text,
  quarantine_key text,
  profile        jsonb,                      -- stats only (type, rows, columns, pages): what the team sees to verify
  created_at     timestamptz NOT NULL DEFAULT now(),
  staged_at      timestamptz,
  ingested_at    timestamptz,
  claimed_by     text,                       -- ingest worker currently processing it
  claimed_at     timestamptz
);
CREATE INDEX IF NOT EXISTS upload_files_status_idx ON upload_files (status, staged_at);
CREATE INDEX IF NOT EXISTS upload_files_folio_idx ON upload_files (folio);

-- One corpus per folio. Locked until an admin verifies it.
CREATE TABLE IF NOT EXISTS corpora (
  folio        text PRIMARY KEY REFERENCES submissions(folio) ON DELETE RESTRICT,
  status       text NOT NULL DEFAULT 'locked' CHECK (status IN ('locked','verified','rejected')),
  file_count   integer NOT NULL DEFAULT 0,
  total_bytes  bigint NOT NULL DEFAULT 0,
  verified_at  timestamptz,
  verified_by  text,
  note         text
);

-- One row per ingest run of a file batch
CREATE TABLE IF NOT EXISTS ingest_records (
  id          bigserial PRIMARY KEY,
  folio       text NOT NULL,
  started_at  timestamptz NOT NULL,
  finished_at timestamptz NOT NULL DEFAULT now(),
  files       jsonb NOT NULL,   -- [{id,name,size,sha256,master_key|quarantine_key,result}]
  result      text NOT NULL
);

-- A buyer/lab engagement = one viewing copy, one watermark identity, one expiry
CREATE TABLE IF NOT EXISTS engagements (
  id              uuid PRIMARY KEY,
  kind            text NOT NULL DEFAULT 'buyer' CHECK (kind IN ('buyer','internal_review')),
  buyer_name      text NOT NULL,
  folios          text[] NOT NULL,
  redaction       jsonb NOT NULL DEFAULT '{"mode":"pii"}',
  expires_at      timestamptz NOT NULL,
  status          text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','building','ready','failed','expired','revoked')),
  viewing_prefix  text NOT NULL,
  manifest        jsonb,         -- [{id,name,type,viewing_key,pages}] built by the builder
  withheld        jsonb,         -- files left out of the viewing copy and why
  created_by      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  built_at        timestamptz,
  closed_at       timestamptz,
  last_error      text
);

CREATE TABLE IF NOT EXISTS viewers (
  id                uuid PRIMARY KEY,
  engagement_id     uuid NOT NULL REFERENCES engagements(id) ON DELETE CASCADE,
  name              text NOT NULL,
  email             text NOT NULL,
  invite_hash       text UNIQUE NOT NULL,   -- sha256 of the invite link token
  code_hash         text NOT NULL,          -- sha256 of the access code sent separately
  created_at        timestamptz NOT NULL DEFAULT now(),
  revoked_at        timestamptz,
  failed_logins     integer NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS viewer_sessions (
  id            uuid PRIMARY KEY,
  viewer_id     uuid NOT NULL REFERENCES viewers(id) ON DELETE CASCADE,
  engagement_id uuid NOT NULL REFERENCES engagements(id) ON DELETE CASCADE,
  token_hash    text UNIQUE NOT NULL,
  started_at    timestamptz NOT NULL DEFAULT now(),
  last_seen     timestamptz NOT NULL DEFAULT now(),
  ended_at      timestamptz,
  end_reason    text,
  ip            text,
  user_agent    text,
  page_views    integer NOT NULL DEFAULT 0,
  warnings      integer NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS viewer_sessions_open_idx ON viewer_sessions (engagement_id) WHERE ended_at IS NULL;

-- Work queue for the vault workers (claimed with FOR UPDATE SKIP LOCKED)
CREATE TABLE IF NOT EXISTS jobs (
  id         bigserial PRIMARY KEY,
  type       text NOT NULL,
  payload    jsonb NOT NULL DEFAULT '{}',
  status     text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','done','failed')),
  run_after  timestamptz NOT NULL DEFAULT now(),
  attempts   integer NOT NULL DEFAULT 0,
  locked_by  text,
  locked_at  timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS jobs_queue_idx ON jobs (status, run_after);

-- Append-only, hash-chained audit log. Each row's hash covers the previous
-- row's hash, so editing or deleting any past row breaks the chain.
CREATE TABLE IF NOT EXISTS audit_log (
  id            bigserial PRIMARY KEY,
  at            timestamptz NOT NULL DEFAULT clock_timestamp(),
  actor         text NOT NULL,           -- 'admin', 'seller:<folio>', 'viewer:<id>', 'worker:ingest', ...
  action        text NOT NULL,           -- e.g. ingest.ok, view.page, room.cut, admin.verify
  folio         text,
  engagement_id uuid,
  detail        jsonb NOT NULL DEFAULT '{}',
  prev_hash     text,
  hash          text NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS audit_log_folio_idx ON audit_log (folio, id);
CREATE INDEX IF NOT EXISTS audit_log_action_idx ON audit_log (action, id);

-- =====================================================================
-- OWNER CRM + STAFF CONSOLE (Nov 24 2026). The team panel is ONE owner
-- CRM: staff accounts, the per-file record (assignment, stuck reason,
-- missing-items checklist, conversation thread), the email outbox and
-- the offer board. Metadata only — file contents never live here.
-- =====================================================================

-- Who is working on a file (staff email; null = unassigned)
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS assigned_to text;

-- Individual staff logins (the shared ADMIN_PASSWORD remains only as a
-- bootstrap / emergency admin). Passwords are scrypt hashes, never plain.
CREATE TABLE IF NOT EXISTS staff_users (
  id            uuid PRIMARY KEY,
  email         text UNIQUE NOT NULL,
  name          text NOT NULL,
  role          text NOT NULL DEFAULT 'ops' CHECK (role IN ('admin','ops')),
  password_hash text NOT NULL,
  active        boolean NOT NULL DEFAULT true,
  created_by    text,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- Email outbox: every outbound message is written here FIRST. A row is
-- 'queued' until a real transport (OUTBOX_WEBHOOK_URL) confirms delivery;
-- nothing is ever marked sent without that confirmation.
CREATE TABLE IF NOT EXISTS email_outbox (
  id            bigserial PRIMARY KEY,
  kind          text NOT NULL,               -- partner_invite | seller_missing_items | seller_status | manual
  channel       text NOT NULL DEFAULT 'email' CHECK (channel IN ('email','whatsapp')),
  to_email      text,
  to_name       text,
  subject       text,
  body          text NOT NULL,
  folio         text,
  engagement_id uuid,
  status        text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sent','failed')),
  transport_note text,
  created_by    text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  sent_at       timestamptz
);
CREATE INDEX IF NOT EXISTS email_outbox_created_idx ON email_outbox (created_at DESC);

-- Email verification (Nov 30 2026, Miguel's order): the funnel proves the
-- visitor's email actually works — confirmation link + 6-digit code sent
-- from hola@dataismoney.ai at the moment the email is entered — BEFORE a
-- lead or a signed submission is accepted with that address. Only hashes
-- of the token/code are stored. A verification stays valid for the
-- funnel for 24 hours after it is confirmed.
CREATE TABLE IF NOT EXISTS email_verifications (
  id          uuid PRIMARY KEY,
  email       text NOT NULL,
  token_hash  text NOT NULL,
  code_hash   text,
  lang        text,
  attempts    int NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  verified_at timestamptz
);
CREATE INDEX IF NOT EXISTS email_verifications_email_idx ON email_verifications (lower(email));

-- Offer board: every partner offer on a corpus, recorded by staff.
-- Accepting/rejecting is a HUMAN decision; the system never accepts.
CREATE TABLE IF NOT EXISTS offers (
  id            bigserial PRIMARY KEY,
  folio         text,
  engagement_id uuid,
  partner_name  text NOT NULL,
  partner_email text,
  amount        numeric NOT NULL,
  currency      text NOT NULL DEFAULT 'USD',
  terms_note    text,
  status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open','accepted','rejected')),
  recorded_by   text,
  decided_by    text,
  decided_at    timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS offers_folio_idx ON offers (folio, created_at DESC);
CREATE INDEX IF NOT EXISTS offers_engagement_idx ON offers (engagement_id, created_at DESC);

-- Partner conversation queue: replies/questions tied to an engagement.
CREATE TABLE IF NOT EXISTS partner_messages (
  id            bigserial PRIMARY KEY,
  engagement_id uuid,
  folio         text,
  direction     text NOT NULL CHECK (direction IN ('in','out')),
  channel       text NOT NULL DEFAULT 'email' CHECK (channel IN ('email','whatsapp')),
  author        text,
  text          text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS partner_messages_eng_idx ON partner_messages (engagement_id, id);

-- The per-file conversation thread: missing-items requests, seller
-- replies and automatic system entries (uploads received) — the whole
-- back-and-forth lives on the file record, not scattered across inboxes.
CREATE TABLE IF NOT EXISTS file_messages (
  id         bigserial PRIMARY KEY,
  folio      text NOT NULL,
  direction  text NOT NULL CHECK (direction IN ('in','out','system')),
  kind       text NOT NULL DEFAULT 'note',   -- missing_request | reply | checklist_received | note
  author     text,
  text       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS file_messages_folio_idx ON file_messages (folio, id);

-- Missing-items checklist per file: the 5 manifest items plus anything
-- the analysis flags. An item flips to 'received' automatically when a
-- matching file finishes ingest (match hint in `expect`: a substring of
-- the file name, or its extension).
CREATE TABLE IF NOT EXISTS checklist_items (
  id              bigserial PRIMARY KEY,
  folio           text NOT NULL,
  source          text NOT NULL DEFAULT 'staff' CHECK (source IN ('manifest','analysis','staff')),
  label           text NOT NULL,
  expect          text,
  status          text NOT NULL DEFAULT 'missing' CHECK (status IN ('missing','requested','received')),
  satisfied_by_file uuid,
  requested_at    timestamptz,
  received_at     timestamptz,
  created_by      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS checklist_folio_idx ON checklist_items (folio, id);

-- The structured "why is this file stuck / why hasn't it sold" record.
CREATE TABLE IF NOT EXISTS file_notes (
  folio          text PRIMARY KEY,
  reason_category text CHECK (reason_category IN ('waiting_seller_docs','in_analysis','out_with_buyers','offers_too_low','buyer_questions_pending','other')),
  note           text,
  next_action    text,
  action_owner   text,
  updated_by     text,
  updated_at     timestamptz NOT NULL DEFAULT now()
);

-- Engagements: the partner contact for outreach, and the staff file
-- selection. selected_files NULL = every ingested file of the folios;
-- an array = ONLY those upload_files ids go into the viewing copy, the
-- rest are recorded as withheld ("not selected by the team").
ALTER TABLE engagements ADD COLUMN IF NOT EXISTS selected_files jsonb;
ALTER TABLE engagements ADD COLUMN IF NOT EXISTS partner_name text;
ALTER TABLE engagements ADD COLUMN IF NOT EXISTS partner_email text;

-- =====================================================================
-- APPOINTMENT BOOKINGS (Nov 25 2026). A seller who finished the
-- screening + valuation books a call: a day (ET business day) + a
-- morning/afternoon window. The FULL screening profile rides along as
-- jsonb so the team sees the whole company picture with the appointment.
-- The Zoom handoff lives on the same row: zoom_status tracks the
-- meeting state ('none' until staff trigger it, 'queued' when the
-- one-click was pressed before the Zoom API credentials were wired,
-- 'created' once server/zoom.js made the meeting on Miguel's account).
-- =====================================================================
CREATE TABLE IF NOT EXISTS bookings (
  id              bigserial PRIMARY KEY,
  created_at      timestamptz NOT NULL DEFAULT now(),
  name            text NOT NULL,               -- from the price-gate lead
  company_name    text,                        -- from the price-gate lead (Nov 26 2026: required at capture)
  email           text NOT NULL,
  phone           text,                        -- WhatsApp, optional
  appt_date       date NOT NULL,               -- the chosen day (America/New_York)
  "window"        text NOT NULL CHECK ("window" IN ('morning','afternoon')),
  note            text,
  lang            text,
  folio           text,                        -- set if the seller later signs (same session)
  profile         jsonb NOT NULL,              -- screening answers + server-computed estimate
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','done')),
  zoom_status     text NOT NULL DEFAULT 'none' CHECK (zoom_status IN ('none','queued','created','failed')),
  zoom_meeting_id text,
  zoom_join_url   text,
  zoom_start_url  text,
  zoom_invitees   text[] NOT NULL DEFAULT '{}',
  zoom_created_at timestamptz,
  zoom_note       text
);
CREATE INDEX IF NOT EXISTS bookings_created_idx ON bookings (created_at DESC);
CREATE INDEX IF NOT EXISTS bookings_appt_idx ON bookings (appt_date, "window");
-- Company name on the booking (Nov 26 2026) for databases created before it.
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS company_name text;

-- =====================================================================
-- FUNNEL LEADS + QUALIFIER QUESTIONNAIRE (Nov 26 2026, Miguel's direct
-- order). One leads object for every inbound lead, whatever the door:
-- the site price gate (source 'site_gate'), Meta instant-form ads
-- (source 'meta_instant_form', via the token-guarded intake endpoint),
-- or a manual console entry later ('manual'). The five qualifier answers
-- (industry / data-sharing authority / employee band / years band /
-- position) mirror the competitor intake Miguel walked; codes are
-- validated in server/options.js. Callers (Panama team; Gil/Tyler are
-- sales-lane admins) work this list: status is caller-updatable and
-- assigned_to holds a staff email (NULL = the Unassigned queue anyone
-- can claim from). When the lead books the 2 PM Zoom, booking_id links
-- the appointment and status flips to 'booked'. The same five columns
-- also ride on bookings so the appointments view shows them.
-- =====================================================================
CREATE TABLE IF NOT EXISTS leads (
  id                bigserial PRIMARY KEY,
  created_at        timestamptz NOT NULL DEFAULT now(),
  source            text NOT NULL DEFAULT 'site_gate' CHECK (source IN ('site_gate','meta_instant_form','manual')),
  name              text NOT NULL,
  company_name      text NOT NULL,
  email             text NOT NULL,
  phone             text,
  website           text,
  industry          text,
  data_authority    text,
  employee_band     text,
  years_band        text,
  position          text,
  lang              text,
  status            text NOT NULL DEFAULT 'new' CHECK (status IN ('new','called','booked','not_interested')),
  assigned_to       text,
  booking_id        bigint,
  status_updated_at timestamptz,
  status_updated_by text
);
CREATE INDEX IF NOT EXISTS leads_created_idx ON leads (created_at DESC);
CREATE INDEX IF NOT EXISTS leads_queue_idx ON leads (assigned_to, status, created_at DESC);
CREATE INDEX IF NOT EXISTS leads_email_idx ON leads (lower(email));
-- Lead score 1-10 (Nov 27 2026, Miguel's order): computed by
-- server/options.js scoreLead at lead creation so the CRM can be worked
-- by tier (10s first). NULL only on rows from before this column; the
-- db layer computes those on read so the panel never shows a blank.
ALTER TABLE leads ADD COLUMN IF NOT EXISTS lead_score integer;
-- CRM query indexes (Nov 27 2026, from Miguel's reviewed upgrade package,
-- adapted to the real schema: status already exists as text, score column
-- is lead_score; created_at DESC is covered by leads_created_idx above).
CREATE INDEX IF NOT EXISTS leads_email_plain_idx ON leads (email);
CREATE INDEX IF NOT EXISTS leads_status_idx ON leads (status);
CREATE INDEX IF NOT EXISTS leads_score_idx ON leads (lead_score DESC);
-- Qualifier answers on the booking row as well (Nov 26 2026).
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS industry text;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS data_authority text;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS employee_band text;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS years_band text;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS position text;

CREATE OR REPLACE FUNCTION audit_log_chain() RETURNS trigger AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(727274);           -- one writer at a time keeps the chain linear
  SELECT hash INTO NEW.prev_hash FROM audit_log ORDER BY id DESC LIMIT 1;
  NEW.at := clock_timestamp();
  NEW.hash := encode(sha256(convert_to(
      coalesce(NEW.prev_hash,'') || '|' || to_char(NEW.at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US') || '|' ||
      NEW.actor || '|' || NEW.action || '|' || coalesce(NEW.folio,'') || '|' ||
      coalesce(NEW.engagement_id::text,'') || '|' || NEW.detail::text, 'UTF8')), 'hex');
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION audit_log_readonly() RETURNS trigger AS $$
BEGIN RAISE EXCEPTION 'audit_log is append-only'; END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS audit_log_chain_t ON audit_log;
CREATE TRIGGER audit_log_chain_t BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION audit_log_chain();
DROP TRIGGER IF EXISTS audit_log_ro_t ON audit_log;
CREATE TRIGGER audit_log_ro_t BEFORE UPDATE OR DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION audit_log_readonly();
DROP TRIGGER IF EXISTS audit_log_trunc_t ON audit_log;
CREATE TRIGGER audit_log_trunc_t BEFORE TRUNCATE ON audit_log FOR EACH STATEMENT EXECUTE FUNCTION audit_log_readonly();

-- ============================================================
-- Worker (non-admin) data-room accounts + per-customer folders
-- (Nov 27 2026, Miguel's order; server/worker-routes.js).
-- Every customer (submission folio) gets the same fixed folder set;
-- worker accounts see only assigned customers and can never open
-- master files; every open is logged in worker_access_log (and in
-- the hash-chained audit_log via the route layer).
-- ============================================================
CREATE TABLE IF NOT EXISTS worker_users (
  id            SERIAL PRIMARY KEY,
  username      TEXT UNIQUE NOT NULL,
  name          TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  active        BOOLEAN NOT NULL DEFAULT true,
  created_by    TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_login_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS customer_folders (
  folio      TEXT NOT NULL,
  folder     TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (folio, folder)
);
CREATE TABLE IF NOT EXISTS worker_assignments (
  id          SERIAL PRIMARY KEY,
  worker_id   INTEGER NOT NULL REFERENCES worker_users(id) ON DELETE CASCADE,
  folio       TEXT NOT NULL,
  assigned_by TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (worker_id, folio)
);
CREATE TABLE IF NOT EXISTS folder_files (
  id          SERIAL PRIMARY KEY,
  folio       TEXT NOT NULL,
  folder      TEXT NOT NULL,
  name        TEXT NOT NULL,
  storage     TEXT NOT NULL DEFAULT 'staging',
  storage_key TEXT NOT NULL,
  size        BIGINT NOT NULL DEFAULT 0,
  mime        TEXT,
  uploaded_by TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS folder_files_folio_idx ON folder_files (folio, folder);
CREATE TABLE IF NOT EXISTS worker_access_log (
  id         SERIAL PRIMARY KEY,
  worker_id  INTEGER,
  username   TEXT,
  folio      TEXT,
  folder     TEXT,
  file_id    INTEGER,
  file_name  TEXT,
  action     TEXT NOT NULL,
  ip         TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS worker_access_log_worker_idx ON worker_access_log (worker_id, created_at DESC);
-- file_id must hold BOTH folder_files serial ids and upload_files UUIDs
-- (a refused master open carries the vault file's UUID); INTEGER silently
-- dropped those rows from worker_access_log (Nov 27 2026 verification fix).
ALTER TABLE worker_access_log ALTER COLUMN file_id TYPE text;

-- ============================================================
-- DOOR 1 — one-link cloud connect (Nov 29 2026). A seller connects
-- their own Google Drive / Dropbox with READ-ONLY OAuth; our pull
-- worker copies the selected folders server-to-server into staging,
-- after which the standard vault pipeline (ingest → master /
-- quarantine) takes over via ordinary upload_files rows.
-- Tokens are stored ONLY as AES-256-GCM ciphertext (server/cloud/
-- tokens.js); never in plaintext, never in logs.
-- ============================================================
CREATE TABLE IF NOT EXISTS cloud_connections (
  id            uuid PRIMARY KEY,
  folio         text NOT NULL REFERENCES submissions(folio) ON DELETE RESTRICT,
  provider      text NOT NULL CHECK (provider IN ('google','dropbox','mock')),
  account_label text,
  status        text NOT NULL DEFAULT 'connected' CHECK (status IN ('connected','revoked','error')),
  token_cipher  text NOT NULL DEFAULT '',
  scopes        text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  last_pull_at  timestamptz,
  UNIQUE (folio, provider)
);
CREATE TABLE IF NOT EXISTS cloud_pulls (
  id           uuid PRIMARY KEY,
  folio        text NOT NULL REFERENCES submissions(folio) ON DELETE RESTRICT,
  connection_id uuid NOT NULL REFERENCES cloud_connections(id) ON DELETE RESTRICT,
  status       text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','done','failed','halted')),
  total_files  integer NOT NULL DEFAULT 0,
  total_bytes  bigint NOT NULL DEFAULT 0,
  done_files   integer NOT NULL DEFAULT 0,
  done_bytes   bigint NOT NULL DEFAULT 0,
  error        text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  started_at   timestamptz,
  finished_at  timestamptz
);
CREATE INDEX IF NOT EXISTS cloud_pulls_folio_idx ON cloud_pulls (folio, created_at DESC);
-- The transfer manifest for a pull: one row per source file, with the
-- SHA-256 computed while the bytes streamed server-to-server. Ingest
-- re-computes the hash from staging and must match sha256_upload —
-- the same three-hash rule as every other door.
CREATE TABLE IF NOT EXISTS cloud_pull_files (
  id             uuid PRIMARY KEY,
  pull_id        uuid NOT NULL REFERENCES cloud_pulls(id) ON DELETE CASCADE,
  source_id      text NOT NULL,
  source_path    text NOT NULL,
  name           text NOT NULL,
  ext            text NOT NULL DEFAULT '',
  size_bytes     bigint,
  state          text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','copying','staged','skipped','failed')),
  detail         text,
  upload_file_id uuid,
  sha256         text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS cloud_pull_files_pull_idx ON cloud_pull_files (pull_id, state, created_at);

-- ============================================================
-- DATA AFFILIATE PROGRAM (Idea #16, Nov 30 2026, Miguel's spec).
-- Self-service affiliates with their OWN personal code; a lead
-- that arrives through /screen?ref=CODE is stamped with the code
-- PERMANENTLY (first touch — the column is written at creation
-- and no update path touches it). Commission accrues ONLY when
-- an admin marks a deal closed AND DATA paid, at the decided
-- split of the full amount DATA receives: seller 60% / DATA 40%
-- / affiliate 5 points out of DATA's 40 (DATA nets 35%). The
-- ledger below is record-keeping for monthly payouts — no money
-- moves through the system.
-- ============================================================
CREATE TABLE IF NOT EXISTS affiliates (
  id            uuid PRIMARY KEY,
  name          text NOT NULL,
  email         text UNIQUE NOT NULL,
  password_hash text NOT NULL,               -- scrypt, same as staff_users
  code          text UNIQUE NOT NULL,        -- the personal code, uppercased
  active        boolean NOT NULL DEFAULT true,
  w9_on_file    boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE leads ADD COLUMN IF NOT EXISTS affiliate_code text;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS affiliate_id uuid REFERENCES affiliates(id);
CREATE INDEX IF NOT EXISTS leads_affiliate_idx ON leads (affiliate_code, created_at DESC);

-- One row per deal an admin marks closed + DATA paid. The split
-- columns are integer cents computed by server/affiliate.js.
CREATE TABLE IF NOT EXISTS affiliate_deals (
  id               bigserial PRIMARY KEY,
  lead_id          bigint REFERENCES leads(id),
  folio            text,
  affiliate_id     uuid REFERENCES affiliates(id),
  affiliate_code   text,                     -- snapshot of the stamp at close
  gross_cents      bigint NOT NULL,          -- full amount DATA received
  seller_cents     bigint NOT NULL,          -- 60%
  data_share_cents bigint NOT NULL,          -- 40%
  affiliate_cents  bigint NOT NULL,          -- 5 points out of DATA's share
  data_net_cents   bigint NOT NULL,          -- DATA's share minus the affiliate's 5
  paid_at          date,                     -- the day DATA was paid
  note             text,
  created_by       text,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS affiliate_deals_aff_idx ON affiliate_deals (affiliate_id, created_at DESC);

-- The accrual ledger: one entry per closed deal with an affiliate.
-- accrued → payable (bundled into a monthly payout) → paid.
CREATE TABLE IF NOT EXISTS affiliate_accruals (
  id           bigserial PRIMARY KEY,
  affiliate_id uuid NOT NULL REFERENCES affiliates(id),
  deal_id      bigint NOT NULL UNIQUE REFERENCES affiliate_deals(id),
  amount_cents bigint NOT NULL,
  status       text NOT NULL DEFAULT 'accrued' CHECK (status IN ('accrued','payable','paid')),
  accrued_at   timestamptz NOT NULL DEFAULT now(),
  payout_id    bigint
);
CREATE INDEX IF NOT EXISTS affiliate_accruals_aff_idx ON affiliate_accruals (affiliate_id, status);

-- Monthly payout records (record-keeping only).
CREATE TABLE IF NOT EXISTS affiliate_payouts (
  id           bigserial PRIMARY KEY,
  affiliate_id uuid NOT NULL REFERENCES affiliates(id),
  period_month text NOT NULL,                -- YYYY-MM the payout covers
  total_cents  bigint NOT NULL,
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid')),
  created_by   text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  paid_at      timestamptz,
  paid_by      text
);
ALTER TABLE affiliate_accruals ADD COLUMN IF NOT EXISTS payout_id bigint;
DO $$ BEGIN
  BEGIN ALTER TABLE affiliate_accruals ADD CONSTRAINT affiliate_accruals_payout_fk FOREIGN KEY (payout_id) REFERENCES affiliate_payouts(id);
  EXCEPTION WHEN duplicate_object THEN NULL; END;
END $$;

-- ============================================================
-- SELLER INTAKE BACKEND (Dec 5 2026, on the Dec 4 blueprint
-- Part 3 — Miguel's ruling: details first → agreement second →
-- connect-and-pull LAST; nothing moves before the paper is
-- signed). One intake = one folio from the SAME folio_counters
-- the submissions use, so the team's queue stays one list.
-- The intake state machine lives in server/intake.js; the
-- agreement gate is enforced in the route + db layers: a
-- transfer row can only be opened when the intake's agreement
-- record is 'signed'. DATA buys a copy outright with full
-- rights — there is no license concept anywhere in this model.
-- ============================================================
CREATE TABLE IF NOT EXISTS intakes (
  id            uuid PRIMARY KEY,
  folio         text UNIQUE NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  state         text NOT NULL DEFAULT 'draft' CHECK (state IN
                ('draft','in_review','terms_sent','agreement_pending','agreement_signed',
                 'transfer_ready','transfer_in_progress','sample_qc','buyer_review',
                 'approved','payout_ready','paid','clawback','rejected','cancelled')),
  company_name  text NOT NULL,
  contact_name  text NOT NULL,
  email         text NOT NULL,
  phone         text,
  lang          text,
  token_hash    text NOT NULL,               -- sha256 of the seller's private intake token
  details       jsonb NOT NULL DEFAULT '{}', -- tools[] + legal{} + company block (server/intake.js)
  terms_note    text,                        -- the terms our side returned at review (step 2)
  terms_amount  numeric,
  terms_at      timestamptz,
  terms_by      text,
  qc_note       text,                        -- sample verification note (step 5)
  buyer_note    text,                        -- buyer approval note (step 5)
  clawback_note text,                        -- why the corpus proved materially false
  assigned_to   text
);
CREATE INDEX IF NOT EXISTS intakes_state_idx ON intakes (state, created_at DESC);
CREATE INDEX IF NOT EXISTS intakes_email_idx ON intakes (lower(email));

-- Intake state history: every transition, who made it, when.
CREATE TABLE IF NOT EXISTS intake_history (
  id         bigserial PRIMARY KEY,
  intake_id  uuid NOT NULL REFERENCES intakes(id) ON DELETE CASCADE,
  folio      text NOT NULL,
  from_state text,
  to_state   text NOT NULL,
  actor      text,
  detail     jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS intake_history_folio_idx ON intake_history (folio, id);

-- The purchase-agreement record. The paper itself is drafted by
-- Andrew Manie (full-disclosure purchase paper); this row is the
-- GATE: status flips draft → sent → signed, and only 'signed'
-- unlocks the transfer step. document_ref points at the paper
-- wherever it is stored — no legal text lives in this table.
CREATE TABLE IF NOT EXISTS intake_agreements (
  id            uuid PRIMARY KEY,
  intake_id     uuid UNIQUE NOT NULL REFERENCES intakes(id) ON DELETE CASCADE,
  folio         text NOT NULL,
  status        text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','sent','signed','void')),
  document_ref  text,
  sent_at       timestamptz,
  signed_at     timestamptz,
  signer_name   text,
  signed_by     text,                        -- staff actor who recorded the signature
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- Connector slots: one row per seller system our side may pull
-- from AFTER the gate. A slot is an interface record only —
-- 'credentials_pending' until a real connector is wired; no
-- third-party connection exists in this build.
CREATE TABLE IF NOT EXISTS intake_connectors (
  id            uuid PRIMARY KEY,
  intake_id     uuid NOT NULL REFERENCES intakes(id) ON DELETE CASCADE,
  folio         text NOT NULL,
  category      text NOT NULL,               -- one of the 8 intake categories
  provider      text NOT NULL,               -- google_drive | dropbox | box | onedrive | s3 | sftp | manual_upload
  status        text NOT NULL DEFAULT 'slot_open' CHECK (status IN
                ('slot_open','credentials_pending','connected','pulling','done','failed','revoked')),
  external_ref  text,
  note          text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (intake_id, category, provider)
);
CREATE INDEX IF NOT EXISTS intake_connectors_folio_idx ON intake_connectors (folio);

-- Transfers: opened only behind the signed gate. Two methods:
-- connect_pull (through a connector slot) and drive_pair_upload
-- (structured upload into the client's Drive folder pair —
-- ORIGINAL locked masters / SHOW watermarked copies, the Dec 3
-- regulation; never an open public link). Redaction state rides
-- every transfer: identifiers are stripped by the seller before
-- transfer, or redacted on our side under the agreement.
CREATE TABLE IF NOT EXISTS intake_transfers (
  id            uuid PRIMARY KEY,
  intake_id     uuid NOT NULL REFERENCES intakes(id) ON DELETE CASCADE,
  folio         text NOT NULL,
  method        text NOT NULL CHECK (method IN ('connect_pull','drive_pair_upload')),
  connector_id  uuid REFERENCES intake_connectors(id),
  state         text NOT NULL DEFAULT 'opened' CHECK (state IN ('opened','in_progress','received','failed','cancelled')),
  redaction_state text NOT NULL DEFAULT 'pending' CHECK (redaction_state IN
                ('pending','stripped_by_seller','redacted_by_data','verified_clean')),
  drive_original_path text,                  -- the pair paths (server/intake.js drivePairPaths)
  drive_show_path     text,
  drive_original_id   text,                  -- folder ids once a Drive client creates the pair
  drive_show_id       text,
  note          text,
  opened_by     text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS intake_transfers_folio_idx ON intake_transfers (folio, created_at DESC);
-- CUSTOMER ACCOUNTS + PASSWORD RECOVERY (Dec 2 2026, Miguel's order).
-- Sellers/customers get their OWN login (email + scrypt password,
-- server/customer-auth.js), separate from staff (staff_users),
-- affiliates (affiliates) and workers (worker_users). An account
-- links to the seller's records by email: the newest submission
-- (folio + status), lead and booking under that address.
-- Recovery runs over TWO channels from the phone/email ON FILE:
-- email carries a one-tap reset link; SMS carries a 6-digit code.
-- Only hashes of tokens/codes are stored (same rule as
-- email_verifications). A recovery is single-use and expires.
-- ============================================================
CREATE TABLE IF NOT EXISTS customer_accounts (
  id            uuid PRIMARY KEY,
  name          text NOT NULL,
  email         text UNIQUE NOT NULL,
  phone         text,
  password_hash text NOT NULL,               -- scrypt, same as staff_users
  active        boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_login_at timestamptz
);
CREATE INDEX IF NOT EXISTS customer_accounts_email_idx ON customer_accounts (lower(email));

CREATE TABLE IF NOT EXISTS customer_recovery (
  id          uuid PRIMARY KEY,
  account_id  uuid NOT NULL REFERENCES customer_accounts(id) ON DELETE CASCADE,
  channel     text NOT NULL CHECK (channel IN ('email','sms')),
  token_hash  text NOT NULL,                 -- sha256 of the reset-link token
  code_hash   text,                          -- sha256 of the 6-digit code (SMS channel)
  attempts    int NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz
);
CREATE INDEX IF NOT EXISTS customer_recovery_account_idx ON customer_recovery (account_id, created_at DESC);

-- ============================================================
-- SELLER PIPELINE (Dec 2 2026, Miguel's roadmap order — the
-- connected seller journey: Application → Data Details →
-- Agreement → Connect Tools → Extraction → Payout, one record
-- per customer account). Stage payloads are JSON documents so
-- the 5-step Data Details form can save-as-you-go per step.
-- Agreement documents are DRAFTS pending Andrew Manie's final
-- legal paper (server/seller-documents.js) — acceptance records
-- store doc key + version + signer + timestamp.
-- ============================================================
CREATE TABLE IF NOT EXISTS seller_pipeline (
  account_id  uuid PRIMARY KEY REFERENCES customer_accounts(id) ON DELETE CASCADE,
  ref_code    text,                          -- affiliate code that brought this seller in (first-touch)
  application jsonb,
  data_details jsonb,
  agreement   jsonb,
  connections jsonb,
  extraction  jsonb,
  payout      jsonb,
  documents   jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- ============================================================
-- Agreement document registry (Dec 3 2026, D1 ruling).
-- The built-in texts in server/seller-documents.js are DRAFT
-- placeholders. A seller may ACCEPT a document only when a
-- registered record here is explicitly marked final by an
-- admin action (final = true). No row, or final = false, means
-- acceptance is blocked and the seller sees "Your agreement
-- will appear here once it is issued."
-- ============================================================
CREATE TABLE IF NOT EXISTS agreement_documents (
  key           text PRIMARY KEY,            -- 'nda' | 'purchase'
  title         text NOT NULL,
  version       text NOT NULL,
  text          text NOT NULL,
  final         boolean NOT NULL DEFAULT false,
  registered_by text,
  registered_at timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- ============================================================
-- Back-end additions (Dec 3 2026 — Roadmap v2 wiring card).
-- (a) Phase E / P3 approval state on BOTH self-serve doors
--     (customer_accounts + affiliates). Additive; the DEFAULT
--     'approved' means every existing account keeps working and
--     the ACCOUNTS_REQUIRE_APPROVAL switch (default OFF) decides
--     whether NEW signups are flipped to 'pending' by the
--     approvals hook. D-P3 is Miguel's decision, not a deploy.
-- (b) D1 lock ports: agreement_documents gains the SHA-256 of
--     the registered text and who cleared the paper.
-- (c) P2 referrer paperwork vault table (04-additions §B1).
-- ============================================================
ALTER TABLE customer_accounts ADD COLUMN IF NOT EXISTS approval_state text NOT NULL DEFAULT 'approved';
ALTER TABLE customer_accounts ADD COLUMN IF NOT EXISTS approval_decided_by text;
ALTER TABLE customer_accounts ADD COLUMN IF NOT EXISTS approval_decided_at timestamptz;
ALTER TABLE customer_accounts ADD COLUMN IF NOT EXISTS approval_note text;
ALTER TABLE customer_accounts ADD COLUMN IF NOT EXISTS approval_requested_at timestamptz;
ALTER TABLE affiliates ADD COLUMN IF NOT EXISTS approval_state text NOT NULL DEFAULT 'approved';
ALTER TABLE affiliates ADD COLUMN IF NOT EXISTS approval_decided_by text;
ALTER TABLE affiliates ADD COLUMN IF NOT EXISTS approval_decided_at timestamptz;
ALTER TABLE affiliates ADD COLUMN IF NOT EXISTS approval_note text;
ALTER TABLE affiliates ADD COLUMN IF NOT EXISTS approval_requested_at timestamptz;
ALTER TABLE agreement_documents ADD COLUMN IF NOT EXISTS sha256 text;
ALTER TABLE agreement_documents ADD COLUMN IF NOT EXISTS approved_by text;

-- Referrer paperwork vault (P2, Dec 3 2026 — additions package).
-- One row per document on file for one referrer: their agreement
-- copy (once legal issues the final paper), tax/payment records,
-- anything DATA files for them. Mirrors the seller vault's
-- document records (seller_pipeline.documents) onto the
-- affiliates record. `body` holds the issued text for documents
-- the referrer must be able to read/download (their agreement);
-- it is NEVER returned in list views, and a referrer can only
-- ever read their OWN rows (routes enforce affiliate_id = the
-- signed-in affiliate). Acceptance mirrors the seller Agreement
-- stage: who accepted, when, which version.
CREATE TABLE IF NOT EXISTS affiliate_documents (
  id            uuid PRIMARY KEY,
  affiliate_id  uuid NOT NULL REFERENCES affiliates(id),
  kind          text NOT NULL CHECK (kind IN ('agreement','tax','payment','other')),
  title         text NOT NULL,
  version       text,
  note          text,
  body          text,
  created_by    text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  accepted_by   text,
  accepted_at   timestamptz
);
CREATE INDEX IF NOT EXISTS affiliate_documents_aff_idx ON affiliate_documents (affiliate_id, created_at DESC);
