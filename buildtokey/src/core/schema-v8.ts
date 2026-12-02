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
`;
