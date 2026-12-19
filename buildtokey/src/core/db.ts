// SQLite (Node built-in, zero dependencies). The hard rules live HERE as triggers,
// so even a bug in app code cannot break them.
//   R6  an approved register with any unpriced line cannot be inserted
//   R7  approved registers / approved projects can never be updated or deleted
//   16  the platform's canonical copy of a stored file is never deleted
//   19  Home Record events are append-only
//   20  the Brain table has no tenant column at all

import { DatabaseSync } from 'node:sqlite';
import { SCHEMA_V8 } from './schema-v8.ts';

export type DB = DatabaseSync;

const SCHEMA = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS tenants (
  id TEXT PRIMARY KEY, name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('builder','sub','supplier','manufacturer','lender','vendor','household','management')),
  settings_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id),
  email TEXT NOT NULL UNIQUE, phone TEXT, name TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL CHECK (role IN ('builder_owner','builder_staff','engineer','homeowner','sub','supplier','manufacturer','lender','vendor','manager_owner','manager_staff')),
  api_key_hash TEXT NOT NULL UNIQUE, password_hash TEXT, created_at TEXT NOT NULL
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
CREATE TABLE IF NOT EXISTS permit_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL, tenant_id TEXT NOT NULL, account_id TEXT NOT NULL, role TEXT NOT NULL, text TEXT NOT NULL, at TEXT NOT NULL);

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
  -- project_id is NULL for an existing home claimed by its owner (no build on the platform)
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, parcel_id TEXT NOT NULL, project_id TEXT UNIQUE,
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

-- Land gaps + cited rule packs (ported from the v7.1 package, Dec 1 2026 integration).
-- Every gap a real search hits is counted, so the busiest places get rules first.
CREATE TABLE IF NOT EXISTS land_gaps (
  state TEXT NOT NULL, county TEXT NOT NULL, municipality TEXT NOT NULL, layer TEXT NOT NULL,
  hits INTEGER NOT NULL, first_seen TEXT NOT NULL, last_seen TEXT NOT NULL,
  PRIMARY KEY (state, county, municipality, layer)
);
-- Cited rule packs. Proposed → grounding check → a different person signs off → live in zoning_districts.
CREATE TABLE IF NOT EXISTS land_rules (
  id TEXT PRIMARY KEY, municipality_id TEXT NOT NULL, code TEXT NOT NULL, json TEXT NOT NULL,
  citation_url TEXT NOT NULL, excerpt TEXT NOT NULL, source_as_of TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft','verified','rejected','superseded')),
  grounding_json TEXT NOT NULL, proposed_by TEXT NOT NULL, proposed_at TEXT NOT NULL,
  reviewed_by TEXT, reviewer_credential TEXT, reviewed_at TEXT, reason TEXT
);
CREATE INDEX IF NOT EXISTS land_rules_district ON land_rules(municipality_id, code);
CREATE TRIGGER IF NOT EXISTS land_rules_no_delete BEFORE DELETE ON land_rules
  BEGIN SELECT RAISE(ABORT, 'Rule packs are kept: supersede, never delete'); END;
CREATE TRIGGER IF NOT EXISTS land_rules_closed BEFORE UPDATE ON land_rules
  WHEN OLD.status IN ('rejected','superseded') OR (OLD.status = 'verified' AND NEW.status <> 'superseded')
    OR NEW.json <> OLD.json OR NEW.excerpt <> OLD.excerpt OR NEW.citation_url <> OLD.citation_url
  BEGIN SELECT RAISE(ABORT, 'A reviewed rule pack is closed: propose a new one'); END;
CREATE TRIGGER IF NOT EXISTS land_rules_two_people BEFORE UPDATE ON land_rules
  WHEN NEW.status = 'verified' AND (NEW.reviewed_by IS NULL OR NEW.reviewed_by = OLD.proposed_by)
  BEGIN SELECT RAISE(ABORT, 'The person who proposed a rule pack cannot verify it'); END;

-- 23. Proof lock (G3): every job photo/video is tied to ONE lot and ONE permit.
CREATE TABLE IF NOT EXISTS proofs (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, project_id TEXT NOT NULL, sha256 TEXT NOT NULL,
  status TEXT NOT NULL, json TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS proofs_sha ON proofs(sha256);
CREATE TRIGGER IF NOT EXISTS proof_one_lot_only BEFORE INSERT ON proofs
  WHEN NEW.status = 'locked' AND EXISTS (SELECT 1 FROM proofs WHERE sha256 = NEW.sha256 AND status = 'locked' AND project_id <> NEW.project_id)
  BEGIN SELECT RAISE(ABORT, 'Photo lock: this file is already proof for another lot'); END;
CREATE TRIGGER IF NOT EXISTS proofs_no_update BEFORE UPDATE ON proofs BEGIN SELECT RAISE(ABORT, 'Photo lock: proof records are append-only'); END;
CREATE TRIGGER IF NOT EXISTS proofs_no_delete BEFORE DELETE ON proofs BEGIN SELECT RAISE(ABORT, 'Photo lock: proof records are append-only'); END;

-- 24. Inspections (G4 + G7)
CREATE TABLE IF NOT EXISTS municipal_inspections (
  municipality_id TEXT PRIMARY KEY, json TEXT NOT NULL, source TEXT NOT NULL, source_as_of TEXT NOT NULL, verified_at TEXT
);
CREATE TABLE IF NOT EXISTS inspection_templates (id TEXT NOT NULL, tenant_id TEXT NOT NULL, json TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (tenant_id, id));
CREATE TABLE IF NOT EXISTS project_inspections (
  project_id TEXT NOT NULL, code TEXT NOT NULL, tenant_id TEXT NOT NULL, json TEXT NOT NULL, status TEXT NOT NULL,
  updated_at TEXT NOT NULL, PRIMARY KEY (project_id, code)
);
CREATE TABLE IF NOT EXISTS inspection_events (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL, code TEXT NOT NULL, json TEXT NOT NULL, at TEXT NOT NULL);
CREATE TRIGGER IF NOT EXISTS inspection_events_append_only_u BEFORE UPDATE ON inspection_events BEGIN SELECT RAISE(ABORT, 'Inspection gate: history is append-only'); END;
CREATE TRIGGER IF NOT EXISTS inspection_events_append_only_d BEFORE DELETE ON inspection_events BEGIN SELECT RAISE(ABORT, 'Inspection gate: history is append-only'); END;

-- 25. Liens + waivers (G5)
CREATE TABLE IF NOT EXISTS liens (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, project_id TEXT NOT NULL, json TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('open','released')), created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TRIGGER IF NOT EXISTS liens_no_delete BEFORE DELETE ON liens BEGIN SELECT RAISE(ABORT, 'Ledger: lien records are kept'); END;
CREATE TABLE IF NOT EXISTS lien_waivers (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, project_id TEXT NOT NULL, json TEXT NOT NULL, created_at TEXT NOT NULL);

-- 26/27. Purchasing + accounting (G1, G2): PO, bill and job cost are ONE record chain.
CREATE TABLE IF NOT EXISTS purchase_orders (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, project_id TEXT NOT NULL, json TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS bills (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, project_id TEXT NOT NULL, po_id TEXT, json TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('open','approved','paid','void')), created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS invoices (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, project_id TEXT NOT NULL, json TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('sent','paid','void')), created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS journal (
  id INTEGER PRIMARY KEY AUTOINCREMENT, tenant_id TEXT NOT NULL, project_id TEXT, entry_id TEXT NOT NULL,
  account TEXT NOT NULL, cost_code TEXT, debit_cents INTEGER NOT NULL DEFAULT 0, credit_cents INTEGER NOT NULL DEFAULT 0,
  memo TEXT, ref_kind TEXT NOT NULL, ref_id TEXT NOT NULL, at TEXT NOT NULL,
  CHECK (debit_cents >= 0 AND credit_cents >= 0 AND (debit_cents = 0 OR credit_cents = 0))
);
CREATE TRIGGER IF NOT EXISTS journal_no_update BEFORE UPDATE ON journal BEGIN SELECT RAISE(ABORT, 'Ledger: journal entries are append-only — post a reversing entry'); END;
CREATE TRIGGER IF NOT EXISTS journal_no_delete BEFORE DELETE ON journal BEGIN SELECT RAISE(ABORT, 'Ledger: journal entries are append-only — post a reversing entry'); END;

-- 09. Per-municipality permit document checklists (G14)
CREATE TABLE IF NOT EXISTS municipal_permit_checklists (municipality_id TEXT PRIMARY KEY, json TEXT NOT NULL, source TEXT NOT NULL, source_as_of TEXT NOT NULL, verified_at TEXT);

-- 06. Build path commit (G15): the branch happens AFTER the permit is issued.
CREATE TABLE IF NOT EXISTS build_path_commits (project_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, path TEXT NOT NULL, committed_at TEXT NOT NULL, committed_by TEXT NOT NULL);
CREATE TRIGGER IF NOT EXISTS build_path_commit_final BEFORE UPDATE ON build_path_commits BEGIN SELECT RAISE(ABORT, 'R7: the committed build path is final — use a change order'); END;

-- 28. Platform settings (Miguel's decisions: tier prices, storage per tier) + leads
CREATE TABLE IF NOT EXISTS platform_settings (key TEXT PRIMARY KEY, json TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS leads (id TEXT PRIMARY KEY, json TEXT NOT NULL, created_at TEXT NOT NULL);

-- 40. Homeowner intake (Welcome Hub homeowner journey): one record per
-- homeowner account; the answers carry forward to the Smart Land match.
-- 42. The Spine (Clean Flow, Miguel Dec 1 2026): ONE lot record and ONE ledger
-- that every module reads and writes. The lot row is the working record; the
-- ledger and the event log are append-only in the database itself — the same
-- hard-rule pattern as the journal and the Home Record events.
CREATE TABLE IF NOT EXISTS spine_lots (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, project_id TEXT, account_id TEXT,
  json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS spine_lots_project ON spine_lots(project_id);
CREATE INDEX IF NOT EXISTS spine_lots_account ON spine_lots(account_id);
CREATE TABLE IF NOT EXISTS spine_ledger (
  id TEXT PRIMARY KEY, lot_id TEXT NOT NULL REFERENCES spine_lots(id), tenant_id TEXT NOT NULL,
  cost_major TEXT NOT NULL, cost_minor TEXT NOT NULL,
  generation TEXT NOT NULL CHECK (generation IN ('model_estimate','lot_anchor','revised','selling','etc')),
  bucket TEXT NOT NULL CHECK (bucket IN ('base','option','variance')),
  amount_cents INTEGER NOT NULL, source_document TEXT NOT NULL,
  immutable INTEGER NOT NULL DEFAULT 0, json TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS spine_ledger_no_update BEFORE UPDATE ON spine_ledger BEGIN SELECT RAISE(ABORT, 'Spine ledger is append-only — post a reversing entry'); END;
CREATE TRIGGER IF NOT EXISTS spine_ledger_no_delete BEFORE DELETE ON spine_ledger BEGIN SELECT RAISE(ABORT, 'Spine ledger is append-only'); END;
CREATE TABLE IF NOT EXISTS spine_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, lot_id TEXT NOT NULL, type TEXT NOT NULL,
  json TEXT NOT NULL, actor TEXT NOT NULL, at TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS spine_events_no_update BEFORE UPDATE ON spine_events BEGIN SELECT RAISE(ABORT, 'Spine event log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS spine_events_no_delete BEFORE DELETE ON spine_events BEGIN SELECT RAISE(ABORT, 'Spine event log is append-only'); END;
-- The Anchor's SQL backstop (ported from the v7.1 package's anchor_immutable, Dec 1 2026
-- integration). Live's anchor lives in the spine: the Lot Anchor Budget entries sit in
-- spine_ledger, which is already append-only above (no UPDATE, no DELETE, ever), and the
-- freeze stamp lives on the lot record. Once anchorFrozenAt is stamped (loan approval +
-- lot purchase, Miguel's ruling), neither the stamp nor the freeze pair can be rewritten
-- at the database level, whatever the app code does.
CREATE TRIGGER IF NOT EXISTS anchor_immutable BEFORE UPDATE ON spine_lots
  WHEN json_extract(OLD.json, '$.anchorFrozenAt') IS NOT NULL
    AND (json_extract(NEW.json, '$.anchorFrozenAt') IS NOT json_extract(OLD.json, '$.anchorFrozenAt')
      OR json_extract(NEW.json, '$.anchorFreeze.loanApprovedAt') IS NOT json_extract(OLD.json, '$.anchorFreeze.loanApprovedAt')
      OR json_extract(NEW.json, '$.anchorFreeze.lotPurchasedAt') IS NOT json_extract(OLD.json, '$.anchorFreeze.lotPurchasedAt'))
  BEGIN SELECT RAISE(ABORT, 'The anchor is frozen forever: changes go through a variance PO'); END;

CREATE TABLE IF NOT EXISTS home_intakes (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, account_id TEXT NOT NULL UNIQUE, json TEXT NOT NULL, updated_at TEXT NOT NULL);

-- G8. Warranty programs on a home (e.g. a 2-10 structural warranty). Builder enters the terms.
CREATE TABLE IF NOT EXISTS warranty_programs (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, home_id TEXT NOT NULL, json TEXT NOT NULL, created_at TEXT NOT NULL);
-- G9. Job close-outs (cost per sq ft source) — builder's own; the Brain only gets an anonymous band.
CREATE TABLE IF NOT EXISTS job_closeouts (project_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, json TEXT NOT NULL, created_at TEXT NOT NULL);
-- G16. Render jobs queued by the agent or the builder.
CREATE TABLE IF NOT EXISTS render_jobs (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, project_id TEXT NOT NULL, json TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS design_notes (id INTEGER PRIMARY KEY AUTOINCREMENT, tenant_id TEXT NOT NULL, project_id TEXT NOT NULL, category TEXT NOT NULL, note TEXT NOT NULL, account_id TEXT NOT NULL, created_at TEXT NOT NULL);

-- 29. Vendor network, products, bookings, the split at the click (G18, G19, G21, G25)
CREATE TABLE IF NOT EXISTS vendor_profiles (tenant_id TEXT PRIMARY KEY, json TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS products (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, category TEXT NOT NULL, json TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS project_products (project_id TEXT NOT NULL, category TEXT NOT NULL, product_id TEXT NOT NULL, quantity REAL, set_at TEXT NOT NULL, PRIMARY KEY (project_id, category));
CREATE TABLE IF NOT EXISTS bookings (id TEXT PRIMARY KEY, service TEXT NOT NULL, buyer_tenant_id TEXT NOT NULL, buyer_account_id TEXT NOT NULL, vendor_tenant_id TEXT NOT NULL,
  project_id TEXT, home_id TEXT, status TEXT NOT NULL, json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS seal_requests (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, tenant_id TEXT NOT NULL, discipline TEXT NOT NULL, status TEXT NOT NULL, json TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS permit_routes (project_id TEXT PRIMARY KEY, route TEXT NOT NULL, booking_id TEXT, set_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS payment_splits (id TEXT PRIMARY KEY, ref_kind TEXT NOT NULL, ref_id TEXT NOT NULL, payer_tenant_id TEXT NOT NULL, vendor_tenant_id TEXT NOT NULL,
  amount_cents INTEGER NOT NULL, platform_fee_cents INTEGER NOT NULL, vendor_cents INTEGER NOT NULL, royalty_bps INTEGER NOT NULL, contract_ref TEXT NOT NULL,
  provider TEXT NOT NULL, provider_ref TEXT NOT NULL, status TEXT NOT NULL, at TEXT NOT NULL, CHECK (platform_fee_cents + vendor_cents = amount_cents));
CREATE TRIGGER IF NOT EXISTS payment_splits_append_only_u BEFORE UPDATE ON payment_splits BEGIN SELECT RAISE(ABORT, 'Payment splits are append-only'); END;
CREATE TRIGGER IF NOT EXISTS payment_splits_append_only_d BEFORE DELETE ON payment_splits BEGIN SELECT RAISE(ABORT, 'Payment splits are append-only'); END;
CREATE TABLE IF NOT EXISTS rebate_accruals (id INTEGER PRIMARY KEY AUTOINCREMENT, manufacturer_tenant_id TEXT NOT NULL, product_id TEXT NOT NULL, ref_kind TEXT NOT NULL, ref_id TEXT NOT NULL,
  purchase_cents INTEGER NOT NULL, rebate_cents INTEGER NOT NULL, rebate_bps INTEGER NOT NULL, contract_ref TEXT NOT NULL, at TEXT NOT NULL);
-- 30. Energy pre-check (G20)
CREATE TABLE IF NOT EXISTS energy_limits (jurisdiction TEXT PRIMARY KEY, json TEXT NOT NULL, source TEXT NOT NULL, source_as_of TEXT NOT NULL, verified_at TEXT);
CREATE TABLE IF NOT EXISTS energy_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL, json TEXT NOT NULL, at TEXT NOT NULL);
-- 31. Field: crews + outbox (G22), site orders + CO (G23), warranty walks (G24)
CREATE TABLE IF NOT EXISTS task_crews (project_id TEXT NOT NULL, task_key TEXT NOT NULL, json TEXT NOT NULL, last_told_start TEXT, PRIMARY KEY (project_id, task_key));
CREATE TABLE IF NOT EXISTS outbox (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, project_id TEXT, kind TEXT NOT NULL, to_addr TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL,
  dedupe_key TEXT NOT NULL UNIQUE, status TEXT NOT NULL, provider_ref TEXT, error TEXT, created_at TEXT NOT NULL, sent_at TEXT);
CREATE TABLE IF NOT EXISTS site_orders (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, json TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS certificates_of_occupancy (project_id TEXT PRIMARY KEY, json TEXT NOT NULL, recorded_at TEXT NOT NULL);
CREATE TRIGGER IF NOT EXISTS co_final BEFORE UPDATE ON certificates_of_occupancy BEGIN SELECT RAISE(ABORT, 'A recorded CO is final'); END;
CREATE TABLE IF NOT EXISTS warranty_walks (id TEXT PRIMARY KEY, home_id TEXT NOT NULL, tenant_id TEXT NOT NULL, kind TEXT NOT NULL, json TEXT NOT NULL, status TEXT NOT NULL);
-- 44. Warranty & Service Desk: the visit chain on a claim (booked → reminder → on my way →
-- working → evidence + owner verification → review), with cancellation backfill.
CREATE TABLE IF NOT EXISTS warranty_visits (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, home_id TEXT NOT NULL, ticket_id TEXT NOT NULL, json TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
-- 32. Maintenance marketplace (G25)
CREATE TABLE IF NOT EXISTS home_products (id TEXT PRIMARY KEY, home_id TEXT NOT NULL, json TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS maintenance_log (id INTEGER PRIMARY KEY AUTOINCREMENT, home_id TEXT NOT NULL, home_product_id TEXT NOT NULL, task TEXT NOT NULL, done_on TEXT NOT NULL, json TEXT NOT NULL, at TEXT NOT NULL);
CREATE TRIGGER IF NOT EXISTS maintenance_log_append_only BEFORE UPDATE ON maintenance_log BEGIN SELECT RAISE(ABORT, 'Maintenance log is append-only'); END;
CREATE TABLE IF NOT EXISTS service_plans (id TEXT PRIMARY KEY, vendor_tenant_id TEXT NOT NULL, json TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS plan_subscriptions (id TEXT PRIMARY KEY, home_id TEXT NOT NULL, plan_id TEXT NOT NULL, vendor_tenant_id TEXT NOT NULL, json TEXT NOT NULL, created_at TEXT NOT NULL);
-- 33. Outdoor living (G26)
CREATE TABLE IF NOT EXISTS outdoor_rules (municipality_id TEXT PRIMARY KEY, json TEXT NOT NULL, source TEXT NOT NULL, source_as_of TEXT NOT NULL, verified_at TEXT);
CREATE TABLE IF NOT EXISTS outdoor_checks (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL, json TEXT NOT NULL, at TEXT NOT NULL);
-- 34. Free door
CREATE TABLE IF NOT EXISTS email_verifications (token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL, created_at TEXT NOT NULL, verified_at TEXT);

-- 35. Claim your home (existing houses)
CREATE TABLE IF NOT EXISTS claims (id TEXT PRIMARY KEY, parcel_key TEXT NOT NULL, account_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','disputed','verified','rejected')), json TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS claim_leads (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, json TEXT NOT NULL, created_at TEXT NOT NULL, resolved_at TEXT, resolution TEXT);
-- 36. Resale report: the owner shares; buyers pay for timed access
CREATE TABLE IF NOT EXISTS report_shares (home_id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, enabled INTEGER NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS report_sales (id TEXT PRIMARY KEY, home_id TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, json TEXT NOT NULL, expires_at TEXT NOT NULL, created_at TEXT NOT NULL);
-- Brain guard: what was refused (key + reason only — never the refused value)
CREATE TABLE IF NOT EXISTS brain_quarantine (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, problems_json TEXT NOT NULL, at TEXT NOT NULL);
-- 37. Smart Design: cited code packs (append-only with valid-from / valid-to), one versioned model per house,
-- the check audit, and the demand queue for packs.
CREATE TABLE IF NOT EXISTS code_packs (jurisdiction_id TEXT PRIMARY KEY, json TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS code_records (id INTEGER PRIMARY KEY AUTOINCREMENT, jurisdiction_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('requirement','workflow_step')),
  key TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('UNVERIFIED','VERIFIED')), json TEXT NOT NULL, valid_from TEXT NOT NULL, valid_to TEXT, created_at TEXT NOT NULL);
-- A record is never edited: the only change allowed is closing it (valid_to), once.
CREATE TRIGGER IF NOT EXISTS code_records_append_only BEFORE UPDATE ON code_records
  WHEN OLD.valid_to IS NOT NULL OR NEW.json IS NOT OLD.json OR NEW.status IS NOT OLD.status OR NEW.key IS NOT OLD.key OR NEW.jurisdiction_id IS NOT OLD.jurisdiction_id
  BEGIN SELECT RAISE(ABORT, 'Code records are append-only — a change is a new record'); END;
CREATE TRIGGER IF NOT EXISTS code_records_no_delete BEFORE DELETE ON code_records BEGIN SELECT RAISE(ABORT, 'Code records are append-only'); END;
CREATE TABLE IF NOT EXISTS design_models (project_id TEXT NOT NULL, version INTEGER NOT NULL, json TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('CURRENT','SUPERSEDED')), created_at TEXT NOT NULL, PRIMARY KEY (project_id, version));
CREATE TRIGGER IF NOT EXISTS design_models_kept BEFORE DELETE ON design_models BEGIN SELECT RAISE(ABORT, 'Model versions are kept, never deleted'); END;
CREATE TABLE IF NOT EXISTS design_checks (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL, model_version INTEGER NOT NULL, json TEXT NOT NULL, at TEXT NOT NULL);
CREATE TRIGGER IF NOT EXISTS design_checks_append_only BEFORE UPDATE ON design_checks BEGIN SELECT RAISE(ABORT, 'Design checks are append-only'); END;
CREATE TABLE IF NOT EXISTS design_coverage (jurisdiction_id TEXT NOT NULL, pack_kind TEXT NOT NULL, project_id TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (jurisdiction_id, pack_kind, project_id));

-- 20. Brain: anonymized aggregate inputs. NO tenant, account, project or parcel ids — by design.
CREATE TABLE IF NOT EXISTS brain_observations (
  id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, area TEXT, payload_json TEXT NOT NULL, month TEXT NOT NULL
);

-- The Brain's team (ported from the v7.1 package, Dec 1 2026 integration): agent runs,
-- findings, lessons, simulations, settings. A person accepts or dismisses a finding;
-- nothing an agent writes changes a price, a rule, a draw or a stage.
CREATE TABLE IF NOT EXISTS agent_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, agent TEXT NOT NULL, started_at TEXT NOT NULL, finished_at TEXT,
  status TEXT NOT NULL CHECK (status IN ('running','ok','error')), summary TEXT, findings INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS agent_runs_agent ON agent_runs(agent, started_at);
CREATE TABLE IF NOT EXISTS agent_findings (
  id TEXT PRIMARY KEY, agent TEXT NOT NULL, kind TEXT NOT NULL, severity TEXT NOT NULL CHECK (severity IN ('info','warn','block')),
  subject TEXT NOT NULL, detail_json TEXT NOT NULL, signature TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open','accepted','dismissed')), resolved_by TEXT, resolution TEXT,
  created_at TEXT NOT NULL, resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS agent_findings_open ON agent_findings(status, signature);
CREATE TRIGGER IF NOT EXISTS agent_findings_kept BEFORE DELETE ON agent_findings
  BEGIN SELECT RAISE(ABORT, 'Findings are kept: resolve them, never delete'); END;
CREATE TRIGGER IF NOT EXISTS agent_findings_closed BEFORE UPDATE ON agent_findings
  WHEN OLD.status <> 'open' OR NEW.detail_json <> OLD.detail_json OR NEW.signature <> OLD.signature
    OR (NEW.status <> 'open' AND (NEW.resolved_by IS NULL OR trim(NEW.resolved_by) = '' OR NEW.resolution IS NULL OR trim(NEW.resolution) = ''))
  BEGIN SELECT RAISE(ABORT, 'A finding is closed once by a named person with a reason'); END;
-- What the Brain has learned: every recurring mistake, by signature.
CREATE TABLE IF NOT EXISTS brain_lessons (
  signature TEXT PRIMARY KEY, kind TEXT NOT NULL, count INTEGER NOT NULL, first_seen TEXT NOT NULL, last_seen TEXT NOT NULL,
  example_json TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('open','fixed')), fixed_by TEXT, fixed_note TEXT
);
-- Every end-to-end simulation: one synthetic lot through the whole platform, its file kept.
CREATE TABLE IF NOT EXISTS sim_runs (
  id TEXT PRIMARY KEY, seed INTEGER NOT NULL, scenario_json TEXT NOT NULL, started_at TEXT NOT NULL, finished_at TEXT NOT NULL,
  steps INTEGER NOT NULL, passed INTEGER NOT NULL, failed INTEGER NOT NULL, file TEXT NOT NULL, failures_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS land_rule_watch (
  rule_id TEXT PRIMARY KEY, status TEXT NOT NULL CHECK (status IN ('ok','changed','unreachable')), checked_at TEXT NOT NULL, detail TEXT
);
CREATE TABLE IF NOT EXISTS brain_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, set_by TEXT NOT NULL, set_at TEXT NOT NULL);
-- The worker's own pulse: written every tick (ported from the v7.3 package, Dec 2 2026).
-- If it stops, the watchdog says WORKER DOWN. One row, ever.
CREATE TABLE IF NOT EXISTS worker_heartbeat (id INTEGER PRIMARY KEY CHECK (id = 1), pid INTEGER NOT NULL, beat_at TEXT NOT NULL, started_at TEXT NOT NULL);

-- Receipt confirmations (Miguel, Dec 1 2026: portal only. Ported from the v7.2 package,
-- Dec 1 2026 second integration). Every crew notice is confirmed in the portal by a named
-- person; unconfirmed notices are chased by the Brain's stall watcher. A confirmation is
-- a record: the triggers below refuse any UPDATE or DELETE, so it can never be rewritten.
CREATE TABLE IF NOT EXISTS message_receipts (
  msg_id TEXT PRIMARY KEY, confirmed_by TEXT NOT NULL CHECK (trim(confirmed_by) <> ''), via TEXT NOT NULL, confirmed_at TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS message_receipts_kept BEFORE UPDATE ON message_receipts
  BEGIN SELECT RAISE(ABORT, 'A receipt confirmation is a record: it is not changed'); END;
CREATE TRIGGER IF NOT EXISTS message_receipts_no_delete BEFORE DELETE ON message_receipts
  BEGIN SELECT RAISE(ABORT, 'A receipt confirmation is a record: it is not deleted'); END;

-- 38. The Issues Box (ported from the v7.1 package, Dec 1 2026 integration; gated OFF for
-- the public by module 38 itself — admin + builder owners only, CP_ISSUES_BOX=public opens it).
CREATE TABLE IF NOT EXISTS issues (id TEXT PRIMARY KEY, tenant_id TEXT, project_id TEXT, reporter_account_id TEXT, reporter_role TEXT NOT NULL, module TEXT NOT NULL, category TEXT NOT NULL,
  severity TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('NEW','TRIAGED','FIXING','RESOLVED','ESCALATED')), title TEXT NOT NULL, detail TEXT NOT NULL, json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS issue_resolutions (id INTEGER PRIMARY KEY AUTOINCREMENT, issue_id TEXT NOT NULL, module TEXT NOT NULL, category TEXT NOT NULL, severity TEXT NOT NULL,
  resolution TEXT NOT NULL, resolved_by TEXT NOT NULL, reporter_role TEXT NOT NULL, at TEXT NOT NULL);
CREATE TRIGGER IF NOT EXISTS issue_resolutions_append_only BEFORE UPDATE ON issue_resolutions BEGIN SELECT RAISE(ABORT, 'The resolution log is append-only'); END;

-- 39. Smart Lend (gated off). No table holds loan funds — by design.
CREATE TABLE IF NOT EXISTS lend_lenders (tenant_id TEXT PRIMARY KEY, json TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('APPLIED','UNDER_REVIEW','APPROVED_TEST','ACTIVE','SUSPENDED')), created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS lend_products (id TEXT PRIMARY KEY, lender_tenant_id TEXT NOT NULL, json TEXT NOT NULL, published INTEGER NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS lend_applications (id TEXT PRIMARY KEY, lender_tenant_id TEXT NOT NULL, product_id TEXT NOT NULL, project_id TEXT NOT NULL, builder_tenant_id TEXT NOT NULL, json TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('RECEIVED','IN_REVIEW','TERM_SHEET_ISSUED','APPROVED','DECLINED','CLOSED','PAID_OFF')), created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS lend_loans (id TEXT PRIMARY KEY, application_id TEXT NOT NULL, lender_tenant_id TEXT NOT NULL, builder_tenant_id TEXT NOT NULL, project_id TEXT NOT NULL, json TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('ACTIVE','PAID_OFF')), created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS lend_draws (id TEXT PRIMARY KEY, loan_id TEXT NOT NULL, json TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('SUBMITTED','EVIDENCE_CHECK','INSPECTION','LENDER_REVIEW','APPROVED','FUNDED','REJECTED')), created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS lend_inspections (id TEXT PRIMARY KEY, loan_id TEXT NOT NULL, draw_id TEXT NOT NULL, json TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('ORDERED','COMPLETED','FAILED')), created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS lend_vault (id INTEGER PRIMARY KEY AUTOINCREMENT, loan_id TEXT NOT NULL, name TEXT NOT NULL, doc_type TEXT NOT NULL, version INTEGER NOT NULL, sha256 TEXT NOT NULL,
  uploaded_by TEXT NOT NULL, expires_on TEXT, at TEXT NOT NULL);
CREATE TRIGGER IF NOT EXISTS lend_vault_append_only BEFORE UPDATE ON lend_vault BEGIN SELECT RAISE(ABORT, 'The loan vault is append-only — a correction is a new version'); END;
CREATE TRIGGER IF NOT EXISTS lend_vault_no_delete BEFORE DELETE ON lend_vault BEGIN SELECT RAISE(ABORT, 'The loan vault is append-only'); END;
CREATE TABLE IF NOT EXISTS lend_quotes (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, json TEXT NOT NULL, created_at TEXT NOT NULL);
-- Overrides MUST carry officer + reason: an audit row with an officer and no reason cannot be inserted.
CREATE TABLE IF NOT EXISTS lend_audit (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, entity TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '',
  officer TEXT, reason TEXT, CHECK (officer IS NULL OR (reason IS NOT NULL AND length(trim(reason)) > 0)));
CREATE TRIGGER IF NOT EXISTS lend_audit_append_only BEFORE UPDATE ON lend_audit BEGIN SELECT RAISE(ABORT, 'The lender audit log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS lend_audit_no_delete BEFORE DELETE ON lend_audit BEGIN SELECT RAISE(ABORT, 'The lender audit log is append-only'); END;
-- Account access (module 43): the phone on file for SMS recovery, one-time
-- recovery codes (hashed, expiring, single-use), and the notification outbox.
-- A notification row is only ever marked 'sent' by a transport confirmation —
-- with no transport configured it stays 'queued_no_transport', never 'sent'.
CREATE TABLE IF NOT EXISTS account_phones (account_id TEXT PRIMARY KEY REFERENCES accounts(id), phone TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS account_recoveries (id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id), channel TEXT NOT NULL CHECK (channel IN ('email','sms')),
  code_hash TEXT NOT NULL, expires_at TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, used_at TEXT, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS notification_outbox (id TEXT PRIMARY KEY, channel TEXT NOT NULL CHECK (channel IN ('email','sms')), to_addr TEXT NOT NULL,
  subject TEXT NOT NULL DEFAULT '', body TEXT NOT NULL, provider TEXT NOT NULL DEFAULT 'none', status TEXT NOT NULL DEFAULT 'queued_no_transport', created_at TEXT NOT NULL);
-- E-signature requests (Defect #36, core/esign — Dropbox Sign). A row is only
-- ever marked sent/signed by a provider confirmation: with no API key it
-- stays 'queued_no_provider', and test-mode completions read 'signed_test',
-- never 'signed'. The provider's own request id is kept for status refresh.
CREATE TABLE IF NOT EXISTS esign_requests (id TEXT PRIMARY KEY, ref_kind TEXT NOT NULL, ref_id TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'none', provider_request_id TEXT, status TEXT NOT NULL DEFAULT 'queued_no_provider',
  test_mode INTEGER NOT NULL DEFAULT 1, signers TEXT NOT NULL DEFAULT '[]', title TEXT NOT NULL DEFAULT '',
  last_error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
-- A line paid up front can never be drawn again — enforced at the database level
-- (ported verbatim from the v7.1 package, Dec 1 2026 integration). Any UPDATE to a loan
-- whose drawn-by-line would exceed budget minus prepaid on any line is refused, app bug or not.
-- Where a line carries no prepaid amount, the same check caps drawn at the line's budget.
CREATE TRIGGER IF NOT EXISTS prepaid_never_drawn BEFORE UPDATE ON lend_loans
  WHEN EXISTS (SELECT 1 FROM json_each(NEW.json, '$.drawnByLine') d
    WHERE d.value > 0 AND d.value > COALESCE(json_extract(NEW.json, '$.budget."' || d.key || '"'), 0)
      - COALESCE(json_extract(NEW.json, '$.prepaidByLine."' || d.key || '"'), 0))
  BEGIN SELECT RAISE(ABORT, 'A line paid up front cannot be drawn again: drawn would exceed budget minus prepaid'); END;

-- 40. Sign-in recovery (Dec 2 2026, Miguel's order): the sign-in screen's
-- "Forgot your login?" door, with BOTH ways back in — a one-time, expiring
-- token is emailed to the address already on the account (accounts.email is
-- NOT NULL UNIQUE — every account has one) or texted to the phone on the
-- account (accounts.phone, added above; accounts created before it existed
-- have none until the owner adds one — PUT /me/phone — or registers with
-- one). The token exchanges for a freshly issued account key; the old key's
-- hash is replaced in the same step, so the old key dies at recovery.
-- Only the token's hash is stored, never the token itself.
CREATE TABLE IF NOT EXISTS login_recovery_tokens (
  id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id),
  token_hash TEXT NOT NULL UNIQUE, expires_at TEXT NOT NULL,
  used_at TEXT, created_at TEXT NOT NULL
);

-- Email + password sign-in (Dec 2 2026): a login mints a session token;
-- only its hash is stored, and it authenticates exactly like the account's
-- API key without ever rotating or exposing that key. Sessions expire.
CREATE TABLE IF NOT EXISTS login_sessions (
  token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id),
  expires_at TEXT NOT NULL, created_at TEXT NOT NULL
);
`;

export function openDb(path: string): DB {
  const db = new DatabaseSync(path);
  db.exec(SCHEMA);
  if (migrate(db)) db.exec(SCHEMA); // re-create triggers and indexes on rebuilt tables
  db.exec(SCHEMA_V8); // v8 merge: project members, invites, project event log + taps, intake, inbox, work orders, walks
  return db;
}

// ---------- Migrations ----------
// CREATE TABLE IF NOT EXISTS never changes a table that already exists, so a database made by
// an earlier version keeps its old rules (e.g. the v1 test site's tenants table rejects 'vendor').
// For these tables, when the stored definition differs from the current one, the table is rebuilt
// with the current definition and every row copied over (SQLite's documented 12-step procedure).
const REBUILDABLE = ['tenants', 'accounts', 'home_records'];
// After an ALTER TABLE ... RENAME, SQLite stores the table's name quoted
// (CREATE TABLE "home_records" (...)), so the header is unquoted here — without
// this the comparison never converges and the table rebuilds on every boot.
const norm = (s: string) => s.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').replace(/ IF NOT EXISTS/i, '').trim().replace(/;$/, '').replace(/^CREATE TABLE "?(\w+)"?/, 'CREATE TABLE $1');

export function migrate(db: DB): string[] {
  const plan: { table: string; want: string }[] = [];
  for (const table of REBUILDABLE) {
    const want = SCHEMA.match(new RegExp(`CREATE TABLE IF NOT EXISTS ${table} \\([\\s\\S]*?\\n\\);`))?.[0];
    const have = (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as any)?.sql;
    if (!want || !have || norm(want) === norm(have)) continue;
    plan.push({ table, want });
  }
  if (!plan.length) return [];
  // A rebuild drops the table and renames its replacement into place, and SQLite
  // validates every trigger that references the dropped table during the rename.
  // The v8 taps (schema-v8.ts) sit on OTHER tables but read home_records, so with
  // the taps in place the rename dies: "error in trigger tap_warranty_filed: no
  // such table: main.home_records" — the boot crash that took buildtokey.com down
  // on Dec 2 2026 (first v8 boot rebuilt fine, every later boot crashed). Park
  // all triggers for the duration of the rebuild and put them back after; every
  // trigger in SCHEMA and SCHEMA_V8 is CREATE TRIGGER IF NOT EXISTS and openDb
  // re-runs both schemas after migrate, so a restore that misses one is healed
  // on the same boot.
  const triggers = (db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND sql IS NOT NULL").all() as any[])
    .map((t) => ({ name: String(t.name), sql: String(t.sql) }));
  for (const t of triggers) db.exec(`DROP TRIGGER IF EXISTS "${t.name.replace(/"/g, '""')}"`);
  const rebuilt: string[] = [];
  try {
    for (const { table, want } of plan) {
      const oldCols = (db.prepare(`PRAGMA table_info(${table})`).all() as any[]).map((c) => c.name);
      db.exec('PRAGMA foreign_keys = OFF');
      try {
        db.exec('BEGIN');
        db.exec(norm(want).replace(`CREATE TABLE ${table} (`, `CREATE TABLE ${table}__new (`));
        const newCols = new Set((db.prepare(`PRAGMA table_info(${table}__new)`).all() as any[]).map((c) => c.name));
        const cols = oldCols.filter((c) => newCols.has(c)).join(', ');
        db.exec(`INSERT INTO ${table}__new (${cols}) SELECT ${cols} FROM ${table}`);
        db.exec(`DROP TABLE ${table}`);
        db.exec(`ALTER TABLE ${table}__new RENAME TO ${table}`);
        const bad = db.prepare('PRAGMA foreign_key_check').all();
        if (bad.length) throw new Error(`Migration of ${table} broke ${bad.length} references`);
        db.exec('COMMIT');
        rebuilt.push(table);
      } catch (e) { db.exec('ROLLBACK'); throw e; }
      finally { db.exec('PRAGMA foreign_keys = ON'); }
    }
  } finally {
    for (const t of triggers) { try { db.exec(t.sql); } catch { /* healed by the schema re-runs in openDb */ } }
  }
  return rebuilt;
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
