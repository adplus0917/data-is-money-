-- ============================================================
-- DATA IS MONEY — panel access: who logs in, who sees what.
-- Everything lives in its own Postgres schema "access" so it never collides
-- with the panel's existing tables (submissions, leads, bookings, ...).
-- Roles, lanes, teams and folder rules are DATA: a new lane, team or manager
-- is rows, never a code change. Safe to run on every start (idempotent).
-- ============================================================
CREATE SCHEMA IF NOT EXISTS access;

-- Lanes. tabs = which panel tabs render for this role (absent, not greyed out).
CREATE TABLE IF NOT EXISTS access.roles (
  key          text PRIMARY KEY CHECK (key ~ '^[a-z][a-z0-9_]{1,39}$'),
  label        text NOT NULL,
  tabs         text[] NOT NULL DEFAULT '{}',
  is_ceo       boolean NOT NULL DEFAULT false,      -- passes every check, sees everything
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS access.teams (
  id           serial PRIMARY KEY,
  name         text UNIQUE NOT NULL,
  manager_id   int,                                 -- FK added after users exists
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS access.users (
  id               serial PRIMARY KEY,
  email            text UNIQUE NOT NULL CHECK (email = lower(email)),
  name             text NOT NULL,
  role             text NOT NULL REFERENCES access.roles(key),
  team_id          int REFERENCES access.teams(id),
  manager_id       int REFERENCES access.users(id),
  password_hash    text NOT NULL,                   -- scrypt
  must_change_pw   boolean NOT NULL DEFAULT true,   -- temporary passwords must be replaced at first login
  active           boolean NOT NULL DEFAULT true,
  session_version  int NOT NULL DEFAULT 1,          -- bump = every open session of this person ends now
  failed_logins    int NOT NULL DEFAULT 0,
  locked_until     timestamptz,
  last_login_at    timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       int REFERENCES access.users(id)
);
DO $$ BEGIN
  ALTER TABLE access.teams ADD CONSTRAINT teams_manager_fk FOREIGN KEY (manager_id) REFERENCES access.users(id);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Folder rules. pattern = an S3 prefix with optional "*" segments, always ending in "/":
--   'legal/'                 the legal folder and everything under it
--   'clients/*/marketing/'   every client's marketing folder
--   ''                       the whole bucket (only ever for the CEO role, who passes anyway)
CREATE TABLE IF NOT EXISTS access.role_folders (
  role     text REFERENCES access.roles(key) ON DELETE CASCADE,
  pattern  text NOT NULL CHECK (pattern = '' OR pattern ~ '^([^/*]+/|\*/)+$'),
  access   text NOT NULL CHECK (access IN ('view','edit')),
  PRIMARY KEY (role, pattern)
);
CREATE TABLE IF NOT EXISTS access.team_folders (           -- a team's shared folders
  team_id  int REFERENCES access.teams(id) ON DELETE CASCADE,
  pattern  text NOT NULL CHECK (pattern = '' OR pattern ~ '^([^/*]+/|\*/)+$'),
  access   text NOT NULL CHECK (access IN ('view','edit')),
  PRIMARY KEY (team_id, pattern)
);
CREATE TABLE IF NOT EXISTS access.folder_grants (          -- extra folders for one person
  user_id    int REFERENCES access.users(id) ON DELETE CASCADE,
  pattern    text NOT NULL CHECK (pattern = '' OR pattern ~ '^([^/*]+/|\*/)+$'),
  access     text NOT NULL CHECK (access IN ('view','edit')),
  granted_by int REFERENCES access.users(id),
  expires_at timestamptz,                                  -- optional: temporary access
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, pattern)
);

-- A manager hands work to a person. A 'folder' assignment also opens that folder
-- (edit) for the person while it is not done.
CREATE TABLE IF NOT EXISTS access.assignments (
  id           serial PRIMARY KEY,
  target_type  text NOT NULL CHECK (target_type IN ('submission','lead','folder','booking','task')),
  target_id    text NOT NULL,
  title        text,
  note         text,
  assigned_to  int NOT NULL REFERENCES access.users(id),
  assigned_by  int NOT NULL REFERENCES access.users(id),
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open','working','done','stuck')),
  due_at       timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (target_type <> 'folder' OR target_id ~ '^([^/*]+/)+$')
);
CREATE INDEX IF NOT EXISTS assignments_to ON access.assignments (assigned_to, status);

-- The "who is working" feed. Append-only: nobody can edit or delete a row, not even the CEO.
CREATE TABLE IF NOT EXISTS access.activity_log (
  id          bigserial PRIMARY KEY,
  user_id     int REFERENCES access.users(id),
  user_name   text,                 -- name at the time (stays readable if the person is renamed)
  action      text NOT NULL,        -- login, login_failed, folder_view, file_open, file_download, upload, status_change, ...
  target      text,                 -- folio, folder, file key, user id
  detail      jsonb NOT NULL DEFAULT '{}',
  ip          text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS activity_user_time ON access.activity_log (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS activity_time ON access.activity_log (created_at DESC);
CREATE OR REPLACE FUNCTION access.activity_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'activity_log is append-only'; END $$;
DROP TRIGGER IF EXISTS activity_no_update ON access.activity_log;
CREATE TRIGGER activity_no_update BEFORE UPDATE OR DELETE ON access.activity_log FOR EACH ROW EXECUTE FUNCTION access.activity_append_only();
DROP TRIGGER IF EXISTS activity_no_truncate ON access.activity_log;
CREATE TRIGGER activity_no_truncate BEFORE TRUNCATE ON access.activity_log FOR EACH STATEMENT EXECUTE FUNCTION access.activity_append_only();
