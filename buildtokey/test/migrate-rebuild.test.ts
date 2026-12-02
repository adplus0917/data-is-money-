// Regression for the Dec 2 2026 buildtokey.com outage: the first v8-era boot
// rebuilt home_records (its stored name came back quoted after the RENAME, so
// the definition comparison never converged and it rebuilt again on the next
// boot) — and the second boot died in migrate() with "error in trigger
// tap_warranty_filed: no such table: main.home_records", because the v8 tap
// triggers sit on warranty_tickets but read home_records, and SQLite validates
// them while home_records is dropped mid-rebuild. Every later boot crashed the
// same way and Render served 502 on every path.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, migrate } from '../src/core/db.ts';

test('boot survives an old-format home_records with the v8 taps installed, and migration converges', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cph-migrate-'));
  const path = join(dir, 'cph.db');

  // Seed the production state: current schema + v8 taps, then home_records
  // rewritten to a pre-owner_account_id definition (taps parked only for the
  // seeding surgery, restored after — the state Render's disk was in).
  let db = openDb(path);
  const taps = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND sql LIKE '%home_records%'").all() as any[];
  assert.ok(taps.length >= 3, 'expected the warranty taps to reference home_records');
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('BEGIN');
  for (const t of taps) db.exec(`DROP TRIGGER IF EXISTS ${t.name}`);
  db.exec(`CREATE TABLE home_records_old (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, parcel_id TEXT NOT NULL, project_id TEXT UNIQUE, created_at TEXT NOT NULL)`);
  db.exec(`INSERT INTO home_records_old (id, tenant_id, parcel_id, project_id, created_at) VALUES ('home-1', 't1', 'p1', NULL, '2026-01-01T00:00:00Z')`);
  db.exec('DROP TABLE home_records');
  db.exec('ALTER TABLE home_records_old RENAME TO home_records');
  for (const t of taps) db.exec(t.sql);
  db.exec('COMMIT');
  db.exec('PRAGMA foreign_keys = ON');
  db.close();

  // The boot that killed the site: must not throw.
  db = openDb(path);
  const cols = (db.prepare('PRAGMA table_info(home_records)').all() as any[]).map((c) => c.name);
  assert.ok(cols.includes('owner_account_id'), 'home_records rebuilt to the current definition');
  const row = db.prepare('SELECT id, tenant_id FROM home_records').get() as any;
  assert.equal(row?.id, 'home-1', 'existing rows survive the rebuild');
  const tapNames = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'tap_warranty%' ORDER BY name").all() as any[]).map((r) => r.name);
  assert.deepEqual(tapNames, ['tap_warranty_coverage', 'tap_warranty_filed', 'tap_warranty_status'], 'warranty taps restored after the rebuild');
  assert.deepEqual(migrate(db), [], 'migration converges: a later boot rebuilds nothing');
  db.close();

  // And a third boot is a clean no-op.
  db = openDb(path);
  db.close();
});
