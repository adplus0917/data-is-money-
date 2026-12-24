// v8 — the back door and the wiring (merged onto live main @ 723f766 in the v8 merge, Dec 2 2026).
//
//  * project_members   per-project roles: one login, five views (homeowner, builder, sub, lender, admin)
//  * invites           subs and homeowners join by builder invite only. People sign in with live
//                      module 08's ONE sign-in (accounts.password_hash + login_sessions) — the kit's
//                      parallel credentials/sessions tables were dropped in the merge, not stacked.
//  * project_events    the event log every hub writes and every portal reads. Append-only.
//  * EVENT TAPS        triggers on the tables the hubs ALREADY write, so every existing hub talks
//                      without one line of its code changing. A hub can be rebuilt or switched off
//                      and the rest keeps working.
//  * intake_records    whatever a visitor typed on a public page, carried into sign-up
//  * inbox             per-person notices fanned out from events
//  * work_orders       one work-order shape for build tasks, punch items and warranty visits
//  * walks / walk_elements / punch_items   Smart Path 360 job walk (recognition gated: FTO review)

export const SCHEMA_V8 = `
CREATE TABLE IF NOT EXISTS project_members (
  project_id TEXT NOT NULL, account_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('homeowner','builder','sub','lender','viewer')),
  invited_by TEXT NOT NULL, since TEXT NOT NULL, removed_at TEXT,
  PRIMARY KEY (project_id, account_id)
);
CREATE INDEX IF NOT EXISTS project_members_acct ON project_members(account_id);

CREATE TABLE IF NOT EXISTS invites (
  id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, project_id TEXT NOT NULL, email TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('homeowner','builder','sub','lender','viewer')),
  company TEXT, invited_by TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, accepted_at TEXT, accepted_account_id TEXT
);

CREATE TABLE IF NOT EXISTS project_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL, type TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}', actor TEXT NOT NULL DEFAULT 'system', source TEXT NOT NULL, at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS project_events_p ON project_events(project_id, id);
CREATE TRIGGER IF NOT EXISTS project_events_no_update BEFORE UPDATE ON project_events BEGIN SELECT RAISE(ABORT, 'The event log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS project_events_no_delete BEFORE DELETE ON project_events BEGIN SELECT RAISE(ABORT, 'The event log is append-only'); END;
CREATE TABLE IF NOT EXISTS event_cursor (name TEXT PRIMARY KEY, last_id INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS inbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT, account_id TEXT NOT NULL, project_id TEXT, event_id INTEGER,
  title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, read_at TEXT
);
CREATE INDEX IF NOT EXISTS inbox_acct ON inbox(account_id, id);

-- Home Record hub messages (Home Record pass, Dec 3 2026): the conversation
-- between the home's people and the builder's staff, held inside the hub —
-- per-hub admin rule (Miguel, Dec 2 2026). Messages are correspondence, not
-- record events: they never enter the tamper-evident home_events chain.
CREATE TABLE IF NOT EXISTS home_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT, home_id TEXT NOT NULL REFERENCES home_records(id),
  tenant_id TEXT NOT NULL, from_account_id TEXT NOT NULL, from_role TEXT NOT NULL,
  body TEXT NOT NULL, at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS home_messages_home ON home_messages(home_id, id);

CREATE TABLE IF NOT EXISTS intake_records (
  id TEXT PRIMARY KEY, claim_hash TEXT NOT NULL, kind TEXT NOT NULL, data_json TEXT NOT NULL,
  email TEXT, created_at TEXT NOT NULL, claimed_by TEXT, claimed_at TEXT
);

CREATE TABLE IF NOT EXISTS work_orders (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('build','punch','warranty')),
  ref_id TEXT, sub_account_id TEXT NOT NULL, json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('issued','accepted','scheduled','completed','cancelled')),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS work_orders_sub ON work_orders(sub_account_id, status);

CREATE TABLE IF NOT EXISTS walks (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, json TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS walk_elements (
  id INTEGER PRIMARY KEY AUTOINCREMENT, walk_id TEXT NOT NULL, project_id TEXT NOT NULL, room TEXT NOT NULL, element TEXT NOT NULL,
  task_key TEXT, status TEXT NOT NULL CHECK (status IN ('verified','missing','out_of_place')),
  frame_sha256 TEXT NOT NULL, source TEXT NOT NULL CHECK (source IN ('manual','engine')), by TEXT NOT NULL, at TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS walk_elements_no_update BEFORE UPDATE ON walk_elements BEGIN SELECT RAISE(ABORT, 'Walk findings are append-only: a new walk records the change'); END;
CREATE TRIGGER IF NOT EXISTS walk_elements_no_delete BEFORE DELETE ON walk_elements BEGIN SELECT RAISE(ABORT, 'Walk findings are append-only'); END;
CREATE TABLE IF NOT EXISTS punch_items (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL, walk_id TEXT, json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft','open','assigned','fixed','closed','dismissed')), created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

-- ================= EVENT TAPS: the existing hubs talk through these =================
CREATE TRIGGER IF NOT EXISTS tap_loan_approved AFTER UPDATE OF state ON lend_applications
  WHEN NEW.state = 'APPROVED' AND OLD.state <> 'APPROVED'
  BEGIN INSERT INTO project_events (project_id, type, payload_json, source, at) VALUES (NEW.project_id, 'loan.approved', json_object('applicationId', NEW.id, 'lenderTenantId', NEW.lender_tenant_id), 'lending', strftime('%Y-%m-%dT%H:%M:%fZ','now')); END;
CREATE TRIGGER IF NOT EXISTS tap_design_approved AFTER UPDATE OF status ON projects
  WHEN NEW.status = 'approved' AND OLD.status <> 'approved'
  BEGIN INSERT INTO project_events (project_id, type, source, at) VALUES (NEW.id, 'design.approved', 'design', strftime('%Y-%m-%dT%H:%M:%fZ','now')); END;
CREATE TRIGGER IF NOT EXISTS tap_permit_issued AFTER UPDATE ON permit_packages
  WHEN json_extract(NEW.json, '$.status') = 'issued' AND COALESCE(json_extract(OLD.json, '$.status'), '') <> 'issued'
  BEGIN INSERT INTO project_events (project_id, type, payload_json, source, at) VALUES (NEW.project_id, 'permit.issued', json_object('permitNumber', json_extract(NEW.json, '$.permitNumber')), 'schedule', strftime('%Y-%m-%dT%H:%M:%fZ','now')); END;
CREATE TRIGGER IF NOT EXISTS tap_photo_verified AFTER INSERT ON proofs
  WHEN NEW.status = 'locked'
  BEGIN INSERT INTO project_events (project_id, type, payload_json, source, at) VALUES (NEW.project_id, 'photo.verified', json_object('sha256', NEW.sha256, 'kind', json_extract(NEW.json, '$.kind')), 'camera', strftime('%Y-%m-%dT%H:%M:%fZ','now')); END;
CREATE TRIGGER IF NOT EXISTS tap_inspection_passed AFTER UPDATE OF status ON project_inspections
  WHEN NEW.status = 'passed' AND OLD.status <> 'passed'
  BEGIN INSERT INTO project_events (project_id, type, payload_json, source, at) VALUES (NEW.project_id, 'inspection.passed', json_object('code', NEW.code), 'schedule', strftime('%Y-%m-%dT%H:%M:%fZ','now')); END;
CREATE TRIGGER IF NOT EXISTS tap_draw_requested AFTER INSERT ON lend_draws
  BEGIN INSERT INTO project_events (project_id, type, payload_json, source, at) SELECT l.project_id, 'draw.requested', json_object('drawId', NEW.id, 'loanId', NEW.loan_id, 'amountCents', json_extract(NEW.json, '$.amountCents')), 'build', strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM lend_loans l WHERE l.id = NEW.loan_id; END;
CREATE TRIGGER IF NOT EXISTS tap_draw_state AFTER UPDATE OF state ON lend_draws
  WHEN NEW.state IN ('APPROVED','FUNDED','REJECTED') AND OLD.state <> NEW.state
  BEGIN INSERT INTO project_events (project_id, type, payload_json, source, at) SELECT l.project_id, 'draw.' || lower(NEW.state), json_object('drawId', NEW.id, 'loanId', NEW.loan_id, 'amountCents', json_extract(NEW.json, '$.amountCents'), 'releaseRef', json_extract(NEW.json, '$.releaseRef')), 'lending', strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM lend_loans l WHERE l.id = NEW.loan_id; END;
CREATE TRIGGER IF NOT EXISTS tap_co_issued AFTER INSERT ON certificates_of_occupancy
  BEGIN INSERT INTO project_events (project_id, type, payload_json, source, at) VALUES (NEW.project_id, 'co.issued', json_object('coNumber', json_extract(NEW.json, '$.coNumber')), 'schedule', strftime('%Y-%m-%dT%H:%M:%fZ','now')); END;
CREATE TRIGGER IF NOT EXISTS tap_po_issued AFTER INSERT ON purchase_orders
  BEGIN INSERT INTO project_events (project_id, type, payload_json, source, at) VALUES (NEW.project_id, 'po.created', json_object('poId', NEW.id), 'build', strftime('%Y-%m-%dT%H:%M:%fZ','now')); END;
CREATE TRIGGER IF NOT EXISTS tap_warranty_filed AFTER INSERT ON warranty_tickets
  BEGIN INSERT INTO project_events (project_id, type, payload_json, source, at) SELECT COALESCE(h.project_id, 'home:' || h.id), 'warranty.claim_filed', json_object('ticketId', NEW.id, 'homeId', NEW.home_id, 'category', json_extract(NEW.json, '$.category')), 'warranty', strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM home_records h WHERE h.id = NEW.home_id; END;
CREATE TRIGGER IF NOT EXISTS tap_work_order AFTER UPDATE OF status ON work_orders
  WHEN NEW.status <> OLD.status
  BEGIN INSERT INTO project_events (project_id, type, payload_json, source, at) VALUES (NEW.project_id, 'workorder.' || NEW.status, json_object('workOrderId', NEW.id, 'kind', NEW.kind, 'subAccountId', NEW.sub_account_id), 'build', strftime('%Y-%m-%dT%H:%M:%fZ','now')); END;
CREATE TRIGGER IF NOT EXISTS tap_work_order_new AFTER INSERT ON work_orders
  BEGIN INSERT INTO project_events (project_id, type, payload_json, source, at) VALUES (NEW.project_id, 'workorder.issued', json_object('workOrderId', NEW.id, 'kind', NEW.kind, 'subAccountId', NEW.sub_account_id), 'build', strftime('%Y-%m-%dT%H:%M:%fZ','now')); END;
-- The Spine's own event log (lot-scoped, live since Dec 1) mirrors into the ONE project log, with
-- the roadmap's names. loan_approved and permit_issued are skipped here: the lending and permit
-- taps already write them, so nothing is counted twice.
CREATE TRIGGER IF NOT EXISTS tap_spine_mirror AFTER INSERT ON spine_events
  WHEN NEW.type NOT IN ('loan_approved','permit_issued') AND (SELECT project_id FROM spine_lots WHERE id = NEW.lot_id) IS NOT NULL
  BEGIN INSERT INTO project_events (project_id, type, payload_json, actor, source, at)
    SELECT l.project_id, CASE NEW.type
      WHEN 'lot_purchased' THEN 'lot.purchased' WHEN 'anchor_frozen' THEN 'budget.frozen' WHEN 'stall_flagged' THEN 'stall.flagged'
      WHEN 'land_checked' THEN 'land.determined' WHEN 'design_ready' THEN 'design.locked' WHEN 'cap_set' THEN 'intake.cap_set'
      WHEN 'evidence_uploaded' THEN 'photo.uploaded' WHEN 'verified' THEN 'work.verified' WHEN 'schedule_moved' THEN 'schedule.moved'
      WHEN 'draw_capped' THEN 'draw.capped' WHEN 'billing_capped' THEN 'billing.capped' WHEN 'draw_line_rejected' THEN 'draw.line_rejected'
      ELSE 'spine.' || NEW.type END,
      NEW.json, NEW.actor, 'spine', NEW.at FROM spine_lots l WHERE l.id = NEW.lot_id; END;
-- Warranty (live module 41's claim flow) talks through its ticket row: every status change and
-- the first coverage check become events. Visits + slot backfill are added by module 48.
CREATE TRIGGER IF NOT EXISTS tap_warranty_status AFTER UPDATE OF status ON warranty_tickets
  WHEN NEW.status <> OLD.status
  BEGIN INSERT INTO project_events (project_id, type, payload_json, source, at) SELECT COALESCE(h.project_id, 'home:' || h.id), 'warranty.' || NEW.status, json_object('ticketId', NEW.id, 'homeId', NEW.home_id), 'warranty', strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM home_records h WHERE h.id = NEW.home_id; END;
CREATE TRIGGER IF NOT EXISTS tap_warranty_coverage AFTER UPDATE OF json ON warranty_tickets
  WHEN json_extract(NEW.json, '$.coverage') IS NOT NULL AND json_extract(OLD.json, '$.coverage') IS NULL
  BEGIN INSERT INTO project_events (project_id, type, payload_json, source, at) SELECT COALESCE(h.project_id, 'home:' || h.id), 'warranty.coverage_checked', json_object('ticketId', NEW.id, 'covered', json_extract(NEW.json, '$.coverage.covered')), 'warranty', strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM home_records h WHERE h.id = NEW.home_id; END;
-- Build operations (module 61): bids, daily logs, RFIs, submittals, drawing versions.
CREATE TABLE IF NOT EXISTS bid_packages (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, tenant_id TEXT NOT NULL, json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open','awarded','cancelled')), created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS bids (id TEXT PRIMARY KEY, package_id TEXT NOT NULL, project_id TEXT NOT NULL, sub_account_id TEXT NOT NULL, json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('invited','submitted','declined','awarded','lost')), created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE (package_id, sub_account_id));
CREATE TABLE IF NOT EXISTS daily_logs (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, tenant_id TEXT NOT NULL, log_date TEXT NOT NULL, json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft','submitted')), created_by TEXT NOT NULL, created_at TEXT NOT NULL, submitted_at TEXT, UNIQUE (project_id, log_date));
-- A submitted daily log is the record of that day: it is never changed or deleted.
CREATE TRIGGER IF NOT EXISTS daily_logs_locked BEFORE UPDATE ON daily_logs WHEN OLD.status = 'submitted'
  BEGIN SELECT RAISE(ABORT, 'A submitted daily log is locked — add a note to the next day instead'); END;
CREATE TRIGGER IF NOT EXISTS daily_logs_no_delete BEFORE DELETE ON daily_logs WHEN OLD.status = 'submitted'
  BEGIN SELECT RAISE(ABORT, 'A submitted daily log is kept'); END;
CREATE TABLE IF NOT EXISTS rfis (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, tenant_id TEXT NOT NULL, number INTEGER NOT NULL, json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open','answered','closed')), ball_in_court TEXT, due_on TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE (project_id, number));
CREATE TABLE IF NOT EXISTS submittals (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, tenant_id TEXT NOT NULL, number INTEGER NOT NULL, revision INTEGER NOT NULL, json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('submitted','approved','approved_as_noted','revise_resubmit','rejected')), submitted_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE (project_id, number));
CREATE TABLE IF NOT EXISTS drawings (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, tenant_id TEXT NOT NULL, sheet TEXT NOT NULL, revision INTEGER NOT NULL, json TEXT NOT NULL, sha256 TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('current','superseded')), issued_by TEXT NOT NULL, issued_at TEXT NOT NULL, UNIQUE (project_id, sheet, revision));
-- A drawing revision is never edited or deleted; the only change is current -> superseded, once.
CREATE TRIGGER IF NOT EXISTS drawings_append_only BEFORE UPDATE ON drawings
  WHEN NOT (OLD.status = 'current' AND NEW.status = 'superseded' AND NEW.json IS OLD.json AND NEW.sha256 IS OLD.sha256 AND NEW.revision IS OLD.revision AND NEW.sheet IS OLD.sheet)
  BEGIN SELECT RAISE(ABORT, 'Drawing revisions are append-only — issue a new revision'); END;
CREATE TRIGGER IF NOT EXISTS drawings_no_delete BEFORE DELETE ON drawings BEGIN SELECT RAISE(ABORT, 'Drawing revisions are kept'); END;

-- Rentals (module 63): properties, units, listings, leads, applications, leases, the rent ledger,
-- maintenance requests, invites for residents and owners.
CREATE TABLE IF NOT EXISTS rental_properties (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('single_family','multifamily')), json TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS rental_units (id TEXT PRIMARY KEY, property_id TEXT NOT NULL, label TEXT NOT NULL, json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('vacant','occupied','notice','offline')), status_since TEXT NOT NULL, UNIQUE (property_id, label));
CREATE TABLE IF NOT EXISTS rental_members (property_id TEXT NOT NULL, account_id TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('owner','resident')), lease_id TEXT, since TEXT NOT NULL, PRIMARY KEY (property_id, account_id, role));
CREATE TABLE IF NOT EXISTS rental_invites (id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, property_id TEXT NOT NULL, lease_id TEXT, email TEXT NOT NULL, role TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, accepted_at TEXT);
-- Company team seats (module 65): a seat is a hat on the person's ONE account — the account's
-- home stays its own company; the seat makes it a rentals manager for the seating company.
-- team_invites is the claim door (token shown once, 14 days, single use), like rental_invites
-- one level up: company-scoped instead of property-scoped.
CREATE TABLE IF NOT EXISTS tenant_members (tenant_id TEXT NOT NULL, account_id TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('manager_owner','manager_staff')), since TEXT NOT NULL, PRIMARY KEY (tenant_id, account_id));
CREATE TABLE IF NOT EXISTS team_invites (id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, tenant_id TEXT NOT NULL, email TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('manager_owner','manager_staff')), created_at TEXT NOT NULL, expires_at TEXT NOT NULL, accepted_at TEXT);
CREATE TABLE IF NOT EXISTS rental_listings (id TEXT PRIMARY KEY, unit_id TEXT NOT NULL, property_id TEXT NOT NULL, json TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('open','closed')), created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS rental_leads (id TEXT PRIMARY KEY, listing_id TEXT NOT NULL, json TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS rental_applications (id TEXT PRIMARY KEY, listing_id TEXT NOT NULL, json TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('submitted','screening','approved','denied','withdrawn')), created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS leases (id TEXT PRIMARY KEY, unit_id TEXT NOT NULL, property_id TEXT NOT NULL, json TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('active','ended')), created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
-- The rent ledger is append-only: a mistake is fixed with a credit or a reversing entry, never an edit.
CREATE TABLE IF NOT EXISTS rent_ledger (id INTEGER PRIMARY KEY AUTOINCREMENT, lease_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('charge','late_fee','payment','credit','deposit_received','deposit_returned','deposit_claim')),
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0), period TEXT, memo TEXT, ref TEXT, at TEXT NOT NULL, by TEXT NOT NULL);
CREATE TRIGGER IF NOT EXISTS rent_ledger_no_update BEFORE UPDATE ON rent_ledger BEGIN SELECT RAISE(ABORT, 'The rent ledger is append-only — post a credit or a reversing entry'); END;
CREATE TRIGGER IF NOT EXISTS rent_ledger_no_delete BEFORE DELETE ON rent_ledger BEGIN SELECT RAISE(ABORT, 'The rent ledger is append-only'); END;
CREATE TABLE IF NOT EXISTS rental_requests (id TEXT PRIMARY KEY, unit_id TEXT NOT NULL, property_id TEXT NOT NULL, json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('new','assigned','completed','confirmed','sent_to_warranty','cancelled')), created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
-- Defects #49/#48 (Adriana Ortega, Dec 23 2026): community announcements per property, and the
-- resident's own profile record (the account row carries name/email/phone; the rest lives here).
CREATE TABLE IF NOT EXISTS rental_announcements (id TEXT PRIMARY KEY, property_id TEXT NOT NULL, json TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS account_profiles (account_id TEXT PRIMARY KEY, json TEXT NOT NULL, updated_at TEXT NOT NULL);

`;

