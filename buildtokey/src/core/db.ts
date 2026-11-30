// SQLite (Node built-in, zero dependencies). The hard rules live HERE as triggers,
// so even a bug in app code cannot break them.
//   R6  an approved register with any unpriced line cannot be inserted
//   R7  approved registers / approved projects can never be updated or deleted
//   16  the platform's canonical copy of a stored file is never deleted
//   19  Home Record events are append-only
//   20  the Brain table has no tenant column at all

import { DatabaseSync } from 'node:sqlite';

export type DB = DatabaseSync;

const SCHEMA = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS tenants (
  id TEXT PRIMARY KEY, name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('builder','sub','supplier','manufacturer','lender')),
  settings_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id),
  email TEXT NOT NULL UNIQUE, name TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL CHECK (role IN ('builder_owner','builder_staff','engineer','homeowner','sub','supplier','manufacturer','lender')),
  api_key_hash TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL
);

-- 1. Land: our own data layer. Zoning rules per district, parcels reference them.
CREATE TABLE IF NOT EXISTS zoning_districts (
  municipality_id TEXT NOT NULL, code TEXT NOT NULL, json TEXT NOT NULL,
  source TEXT NOT NULL, source_as_of TEXT NOT NULL,
  PRIMARY KEY (municipality_id, code)
);
CREATE TABLE IF NOT EXISTS hoas (id TEXT PRIMARY KEY, json TEXT NOT NULL, source TEXT NOT NULL, source_as_of TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS parcels (
  id TEXT PRIMARY KEY, area TEXT NOT NULL, json TEXT NOT NULL,
  source TEXT NOT NULL, source_as_of TEXT NOT NULL,
  verified_by TEXT, verified_at TEXT
);
CREATE INDEX IF NOT EXISTS parcels_area ON parcels(area);

-- 3/5. Builder-owned plans and option library. Every price names its source.
CREATE TABLE IF NOT EXISTS plans (
  id TEXT NOT NULL, tenant_id TEXT NOT NULL REFERENCES tenants(id), json TEXT NOT NULL,
  price_cents INTEGER, spec_sheet_ref TEXT,
  price_state TEXT NOT NULL DEFAULT 'unset' CHECK (price_state IN ('unset','suggested','builder_set')),
  CHECK ((price_state = 'unset' AND price_cents IS NULL) OR (price_state <> 'unset' AND price_cents >= 0 AND spec_sheet_ref IS NOT NULL)),
  PRIMARY KEY (tenant_id, id)
);
CREATE TABLE IF NOT EXISTS library_items (
  id TEXT NOT NULL, tenant_id TEXT NOT NULL REFERENCES tenants(id),
  category TEXT NOT NULL, json TEXT NOT NULL,
  price_cents INTEGER, spec_sheet_ref TEXT,
  price_state TEXT NOT NULL DEFAULT 'unset' CHECK (price_state IN ('unset','suggested','builder_set')),
  CHECK ((price_state = 'unset' AND price_cents IS NULL) OR (price_state <> 'unset' AND price_cents >= 0 AND spec_sheet_ref IS NOT NULL)),
  PRIMARY KEY (tenant_id, id)
);
CREATE TABLE IF NOT EXISTS price_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT, tenant_id TEXT NOT NULL, target_kind TEXT NOT NULL, target_id TEXT NOT NULL,
  price_cents INTEGER, spec_sheet_ref TEXT, price_state TEXT NOT NULL DEFAULT 'builder_set', action TEXT NOT NULL DEFAULT 'set',
  set_by TEXT NOT NULL, set_at TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS price_history_append_only_u BEFORE UPDATE ON price_history BEGIN SELECT RAISE(ABORT, 'price history is append-only'); END;
CREATE TRIGGER IF NOT EXISTS price_history_append_only_d BEFORE DELETE ON price_history BEGIN SELECT RAISE(ABORT, 'price history is append-only'); END;

-- Projects (buyer designs). Approved projects are frozen.
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id),
  status TEXT NOT NULL CHECK (status IN ('draft','approved','superseded')),
  parent_id TEXT, json TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS r7_project_frozen BEFORE UPDATE ON projects
  WHEN OLD.status = 'approved' AND NOT (NEW.status = 'superseded' AND NEW.json = OLD.json)
  BEGIN SELECT RAISE(ABORT, 'R7: approved project is frozen — use a change order'); END;
CREATE TRIGGER IF NOT EXISTS r7_project_no_delete BEFORE DELETE ON projects
  WHEN OLD.status <> 'draft' BEGIN SELECT RAISE(ABORT, 'R7: approved project cannot be deleted'); END;

CREATE TABLE IF NOT EXISTS approved_registers (
  project_id TEXT PRIMARY KEY REFERENCES projects(id), tenant_id TEXT NOT NULL,
  register_json TEXT NOT NULL, total_cents INTEGER NOT NULL, sha256 TEXT NOT NULL,
  approved_at TEXT NOT NULL, approved_by TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS r6_no_pending_at_approval BEFORE INSERT ON approved_registers
  WHEN EXISTS (SELECT 1 FROM json_each(NEW.register_json, '$.lines') WHERE json_type(value, '$.priceCents') = 'null')
  BEGIN SELECT RAISE(ABORT, 'R6: a price-pending line blocks approval'); END;
CREATE TRIGGER IF NOT EXISTS r6_no_suggested_at_approval BEFORE INSERT ON approved_registers
  WHEN EXISTS (SELECT 1 FROM json_each(NEW.register_json, '$.lines') WHERE json_extract(value, '$.preliminary') = 1)
  BEGIN SELECT RAISE(ABORT, 'R6: a suggested price must be confirmed by the builder before approval'); END;
CREATE TRIGGER IF NOT EXISTS r7_register_no_update BEFORE UPDATE ON approved_registers
  BEGIN SELECT RAISE(ABORT, 'R7: approved register is immutable'); END;
CREATE TRIGGER IF NOT EXISTS r7_register_no_delete BEFORE DELETE ON approved_registers
  BEGIN SELECT RAISE(ABORT, 'R7: approved register cannot be deleted'); END;

-- 10. Takeoff cost book (builder costs — never shown to buyers).
CREATE TABLE IF NOT EXISTS cost_items (
  id TEXT NOT NULL, tenant_id TEXT NOT NULL REFERENCES tenants(id),
  code TEXT NOT NULL, json TEXT NOT NULL,
  cost_cents_per_unit INTEGER, spec_sheet_ref TEXT,
  CHECK (cost_cents_per_unit IS NULL OR spec_sheet_ref IS NOT NULL),
  UNIQUE (tenant_id, code),
  PRIMARY KEY (tenant_id, id)
);
CREATE TABLE IF NOT EXISTS takeoffs (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, project_id TEXT NOT NULL, json TEXT NOT NULL, created_at TEXT NOT NULL);

-- 9. Permit packages
CREATE TABLE IF NOT EXISTS permit_packages (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, project_id TEXT NOT NULL UNIQUE, json TEXT NOT NULL, updated_at TEXT NOT NULL);

-- 11. Schedules
CREATE TABLE IF NOT EXISTS schedule_templates (id TEXT NOT NULL, tenant_id TEXT NOT NULL, json TEXT NOT NULL, PRIMARY KEY (tenant_id, id));
CREATE TABLE IF NOT EXISTS schedules (project_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, json TEXT NOT NULL, updated_at TEXT NOT NULL);

-- 12. Marketplace (subs + suppliers post; builders order)
CREATE TABLE IF NOT EXISTS listings (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), area TEXT NOT NULL, category TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('labor','material')), json TEXT NOT NULL,
  price_low_cents INTEGER NOT NULL, price_high_cents INTEGER NOT NULL, active INTEGER NOT NULL DEFAULT 1,
  CHECK (price_low_cents >= 0 AND price_high_cents >= price_low_cents)
);
CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, buyer_tenant_id TEXT NOT NULL, listing_id TEXT NOT NULL REFERENCES listings(id), json TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL);

-- 13. Helmet 360 QC
CREATE TABLE IF NOT EXISTS qc_walks (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, project_id TEXT NOT NULL, json TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS qc_items (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, project_id TEXT NOT NULL, json TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('open','checked','approved','flagged')));

-- 14. Manufacturer handoffs
CREATE TABLE IF NOT EXISTS mfr_handoffs (id TEXT PRIMARY KEY, builder_tenant_id TEXT NOT NULL, manufacturer_tenant_id TEXT NOT NULL, project_id TEXT NOT NULL, json TEXT NOT NULL, status TEXT NOT NULL, updated_at TEXT NOT NULL);

-- 15/16. Storage. Canonical copies are content-addressed and never deleted.
CREATE TABLE IF NOT EXISTS storage_objects (
  sha256 TEXT NOT NULL, tenant_id TEXT NOT NULL, bytes INTEGER NOT NULL, content_type TEXT NOT NULL, created_at TEXT NOT NULL,
  PRIMARY KEY (sha256, tenant_id)
);
CREATE TRIGGER IF NOT EXISTS delete_rule_canonical_copy BEFORE DELETE ON storage_objects
  BEGIN SELECT RAISE(ABORT, 'Delete rule: the platform copy is never deleted'); END;
CREATE TABLE IF NOT EXISTS working_files (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, owner_account_id TEXT NOT NULL, sha256 TEXT NOT NULL,
  name TEXT NOT NULL, project_id TEXT, created_at TEXT NOT NULL, deleted_at TEXT
);
CREATE TABLE IF NOT EXISTS storage_usage_events (id INTEGER PRIMARY KEY AUTOINCREMENT, tenant_id TEXT NOT NULL, sha256 TEXT NOT NULL, bytes INTEGER NOT NULL, kind TEXT NOT NULL, at TEXT NOT NULL);

-- 17/18. Warranty
CREATE TABLE IF NOT EXISTS warranty_tickets (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, home_id TEXT NOT NULL, json TEXT NOT NULL, status TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS warranty_regs (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, home_id TEXT NOT NULL, json TEXT NOT NULL, created_at TEXT NOT NULL);

-- 19. Home Record: belongs to the house; events append-only and hash-chained.
CREATE TABLE IF NOT EXISTS home_records (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, parcel_id TEXT NOT NULL, project_id TEXT NOT NULL UNIQUE,
  owner_account_id TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS home_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, home_id TEXT NOT NULL REFERENCES home_records(id),
  type TEXT NOT NULL, data_json TEXT NOT NULL, actor TEXT NOT NULL, verified INTEGER NOT NULL,
  prev_hash TEXT, hash TEXT NOT NULL, at TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS home_events_no_update BEFORE UPDATE ON home_events BEGIN SELECT RAISE(ABORT, 'Home Record events are append-only'); END;
CREATE TRIGGER IF NOT EXISTS home_events_no_delete BEFORE DELETE ON home_events BEGIN SELECT RAISE(ABORT, 'Home Record events are append-only'); END;

-- Consent in the code: no use without consent; feature permissions asked when needed.
CREATE TABLE IF NOT EXISTS consents (
  id INTEGER PRIMARY KEY AUTOINCREMENT, account_id TEXT NOT NULL, tenant_id TEXT NOT NULL,
  consent_key TEXT NOT NULL, version TEXT NOT NULL, granted_at TEXT NOT NULL, revoked_at TEXT
);
CREATE TRIGGER IF NOT EXISTS consents_no_delete BEFORE DELETE ON consents BEGIN SELECT RAISE(ABORT, 'consent history is kept'); END;

-- 21. Agent: memory per account + proposals that wait for the user's confirmation.
CREATE TABLE IF NOT EXISTS agent_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, tenant_id TEXT NOT NULL, account_id TEXT NOT NULL, project_id TEXT, role TEXT NOT NULL, content TEXT NOT NULL, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS agent_proposals (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, account_id TEXT NOT NULL, project_id TEXT NOT NULL, json TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL);

-- 22. Lender channel: a builder links an approved project to a lender's loan.
CREATE TABLE IF NOT EXISTS loans (
  id TEXT PRIMARY KEY, builder_tenant_id TEXT NOT NULL, lender_tenant_id TEXT NOT NULL REFERENCES tenants(id),
  project_id TEXT NOT NULL, json TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS draw_packages (
  id TEXT PRIMARY KEY, loan_id TEXT NOT NULL REFERENCES loans(id), draw_no INTEGER NOT NULL,
  json TEXT NOT NULL, sha256 TEXT NOT NULL, issued_at TEXT NOT NULL, issued_by TEXT NOT NULL,
  decision TEXT, decision_note TEXT, decided_at TEXT, decided_by TEXT
);
CREATE TRIGGER IF NOT EXISTS draw_package_sealed BEFORE UPDATE ON draw_packages
  WHEN OLD.json <> NEW.json OR OLD.sha256 <> NEW.sha256 OR OLD.decision IS NOT NULL
  BEGIN SELECT RAISE(ABORT, 'R7: an issued draw package is sealed'); END;
CREATE TRIGGER IF NOT EXISTS draw_package_no_delete BEFORE DELETE ON draw_packages
  BEGIN SELECT RAISE(ABORT, 'R7: an issued draw package is sealed'); END;

-- 01. Nationwide land sources: one row per (layer, place). Expansion = adding rows.
CREATE TABLE IF NOT EXISTS land_sources (
  id TEXT PRIMARY KEY, layer TEXT NOT NULL, state TEXT NOT NULL, county TEXT, municipality TEXT,
  label TEXT NOT NULL, config_json TEXT NOT NULL, verified_at TEXT, added_by TEXT NOT NULL, added_at TEXT NOT NULL
);

-- 20. Brain: anonymized aggregate inputs. NO tenant, account, project or parcel ids — by design.
CREATE TABLE IF NOT EXISTS brain_observations (
  id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, area TEXT, payload_json TEXT NOT NULL, month TEXT NOT NULL
);
`;

export function openDb(path: string): DB {
  const db = new DatabaseSync(path);
  db.exec(SCHEMA);
  return db;
}

const depth = new WeakMap<DB, number>();
// Nestable: inner calls become savepoints, so module helpers can be composed.
export function tx<T>(db: DB, fn: () => T): T {
  const d = depth.get(db) ?? 0;
  const sp = `sp${d}`;
  db.exec(d === 0 ? 'BEGIN' : `SAVEPOINT ${sp}`);
  depth.set(db, d + 1);
  try {
    const out = fn();
    db.exec(d === 0 ? 'COMMIT' : `RELEASE ${sp}`);
    return out;
  } catch (e) {
    db.exec(d === 0 ? 'ROLLBACK' : `ROLLBACK TO ${sp}; RELEASE ${sp}`);
    throw e;
  } finally {
    depth.set(db, d);
  }
}

export const one = <T = any>(db: DB, sql: string, ...args: any[]) => db.prepare(sql).get(...args) as T | undefined;
export const all = <T = any>(db: DB, sql: string, ...args: any[]) => db.prepare(sql).all(...args) as T[];
export const run = (db: DB, sql: string, ...args: any[]) => db.prepare(sql).run(...args);
