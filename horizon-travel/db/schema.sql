-- Horizon Travel Group - price warehouse and agency desk
-- PostgreSQL 14+. Run once:  psql "$DATABASE_URL" -f db/schema.sql
-- The data in these tables is Horizon's asset. Back up nightly (see README).

CREATE TABLE IF NOT EXISTS inquiries (
  id            SERIAL PRIMARY KEY,
  reference     TEXT UNIQUE NOT NULL,            -- e.g. HTG-2027-0001
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  status        TEXT NOT NULL DEFAULT 'new'
                CHECK (status IN ('new','quoted','booked','closed')),
  advisor_id    TEXT,                            -- 'olga' | 'jennifer'
  service       TEXT NOT NULL,                   -- cruise | package | stay | jet | group | flight
  name          TEXT NOT NULL,
  email         TEXT NOT NULL,
  phone         TEXT,
  language      TEXT NOT NULL DEFAULT 'en',
  destination   TEXT,
  origin        TEXT,
  depart_date   DATE,
  return_date   DATE,
  adults        INT NOT NULL DEFAULT 2,
  children      INT NOT NULL DEFAULT 0,
  flexibility   TEXT NOT NULL DEFAULT 'exact',   -- exact | 3 | 7 | month
  notes         TEXT
);

CREATE TABLE IF NOT EXISTS inquiry_events (
  id          SERIAL PRIMARY KEY,
  inquiry_id  INT NOT NULL REFERENCES inquiries(id) ON DELETE CASCADE,
  at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  actor       TEXT NOT NULL,
  note        TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS searches (
  id           SERIAL PRIMARY KEY,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  inquiry_id   INT REFERENCES inquiries(id),
  source       TEXT NOT NULL,                    -- public | desk | watchlist
  kind         TEXT NOT NULL,                    -- package | flight | stay | cruise
  origin       TEXT,
  destination  TEXT NOT NULL,
  depart_date  DATE NOT NULL,
  nights       INT NOT NULL,
  adults       INT NOT NULL,
  children     INT NOT NULL DEFAULT 0,
  flexibility  TEXT NOT NULL
);

-- One row for every price any supplier ever returned (or an advisor typed from a portal).
CREATE TABLE IF NOT EXISTS price_observations (
  id               SERIAL PRIMARY KEY,
  observed_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  search_id        INT REFERENCES searches(id),
  supplier         TEXT NOT NULL,                -- alg_vax | vacation_express | delta_vacations | ...
  channel          TEXT NOT NULL,                -- packager | consolidator | resort_direct | cruise_line
  is_sample        BOOLEAN NOT NULL,             -- TRUE until the supplier connector is live
  entered_by       TEXT,                         -- advisor id when typed from a portal
  kind             TEXT NOT NULL,
  origin           TEXT,
  destination      TEXT NOT NULL,
  product          TEXT NOT NULL,                -- resort / ship / flight description
  room_or_fare     TEXT,
  depart_date      DATE NOT NULL,
  depart_weekday   INT NOT NULL,                 -- 0 = Sunday
  nights           INT NOT NULL,
  days_before_departure INT NOT NULL,
  adults           INT NOT NULL,
  children         INT NOT NULL DEFAULT 0,
  air_usd          NUMERIC(10,2) NOT NULL DEFAULT 0,
  land_usd         NUMERIC(10,2) NOT NULL DEFAULT 0,
  transfers_usd    NUMERIC(10,2) NOT NULL DEFAULT 0,
  taxes_usd        NUMERIC(10,2) NOT NULL DEFAULT 0,
  supplier_total_usd NUMERIC(10,2) NOT NULL,     -- what the supplier charges
  net_air_usd      NUMERIC(10,2),                -- consolidator net fare, never shown to customers
  commission_usd   NUMERIC(10,2) NOT NULL DEFAULT 0,
  fees_usd         NUMERIC(10,2) NOT NULL DEFAULT 0,
  customer_total_usd NUMERIC(10,2) NOT NULL,
  horizon_margin_usd NUMERIC(10,2) NOT NULL,
  season_tags      TEXT[] NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS price_obs_route ON price_observations (destination, origin, depart_date);
CREATE INDEX IF NOT EXISTS price_obs_product ON price_observations (product, depart_date);

CREATE TABLE IF NOT EXISTS bookings (
  id               SERIAL PRIMARY KEY,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  inquiry_id       INT NOT NULL REFERENCES inquiries(id),
  observation_id   INT REFERENCES price_observations(id),
  supplier         TEXT NOT NULL,
  supplier_confirmation TEXT,
  customer_total_usd NUMERIC(10,2) NOT NULL,
  horizon_margin_usd NUMERIC(10,2) NOT NULL,
  registered_in_resort_program BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE IF NOT EXISTS founding_travelers (
  id          SERIAL PRIMARY KEY,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  name        TEXT NOT NULL,
  email       TEXT UNIQUE NOT NULL,
  interest    TEXT,
  language    TEXT NOT NULL DEFAULT 'en'
);

CREATE TABLE IF NOT EXISTS alerts (
  id           SERIAL PRIMARY KEY,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  advisor_id   TEXT,
  inquiry_id   INT REFERENCES inquiries(id),
  message      TEXT NOT NULL,
  seen         BOOLEAN NOT NULL DEFAULT FALSE
);

-- ---------------------------------------------------------------------------
-- Horizon Circle: customer accounts, points, tiers, referrals, saved searches.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS customers (
  id            SERIAL PRIMARY KEY,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  name          TEXT NOT NULL,
  email         TEXT UNIQUE NOT NULL,            -- stored lower-cased
  phone         TEXT,
  home_airport  TEXT,                            -- IATA, e.g. TPA
  birthday      DATE,
  language      TEXT NOT NULL DEFAULT 'en',
  password_hash TEXT NOT NULL,                   -- scrypt, "salt:hash" hex
  referral_code TEXT UNIQUE NOT NULL,
  referred_by   INT REFERENCES customers(id)
);

CREATE TABLE IF NOT EXISTS customer_sessions (
  token_hash  TEXT PRIMARY KEY,                  -- sha256 of the bearer token
  customer_id INT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at  TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS customer_sessions_customer ON customer_sessions (customer_id);

-- One row per points movement. Credit rows (earn/bonus/referral/adjust+) carry
-- points_remaining so redemptions and expiry consume the oldest points first.
CREATE TABLE IF NOT EXISTS points_ledger (
  id              SERIAL PRIMARY KEY,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  customer_id     INT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  kind            TEXT NOT NULL CHECK (kind IN ('earn','redeem','expire','bonus','referral','adjust')),
  points          INT NOT NULL,                  -- signed: credits +, debits -
  points_remaining INT,                          -- credit rows only: unspent remainder
  spend_usd       NUMERIC(10,2),                 -- earn rows: the booking spend that earned them
  booking_id      INT REFERENCES bookings(id),
  note            TEXT,
  expires_at      TIMESTAMPTZ                    -- credit rows: 24 months after earning
);
CREATE INDEX IF NOT EXISTS points_ledger_customer ON points_ledger (customer_id, created_at);

CREATE TABLE IF NOT EXISTS saved_searches (
  id              SERIAL PRIMARY KEY,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  customer_id     INT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  params          JSONB NOT NULL,                -- the TripRequest
  last_best_usd   NUMERIC(10,2),                 -- best real (non-sample) total seen
  last_checked_at TIMESTAMPTZ,
  last_alerted_usd NUMERIC(10,2)
);
CREATE INDEX IF NOT EXISTS saved_searches_customer ON saved_searches (customer_id);

-- Price-drop and account notices for customers. Also the email outbox record:
-- when SMTP is configured these are emailed; until then they wait in-account.
CREATE TABLE IF NOT EXISTS customer_alerts (
  id          SERIAL PRIMARY KEY,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  customer_id INT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  message     TEXT NOT NULL,
  seen        BOOLEAN NOT NULL DEFAULT FALSE,
  emailed_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS customer_alerts_customer ON customer_alerts (customer_id);

-- Bookings can be credited to a Circle customer (desk does this in v1).
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS customer_id INT REFERENCES customers(id);
