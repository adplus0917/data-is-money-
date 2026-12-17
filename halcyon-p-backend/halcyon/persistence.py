# halcyon/persistence.py
from __future__ import annotations
import json, sqlite3, threading
from datetime import datetime, timezone
from halcyon.models import Telemetry

class HubStore:
    """Thread-safe SQLite store for the Hub. Survives restart."""

    def __init__(self, path: str = "halcyon_hub.db"):
        self.path = path
        self._lock = threading.Lock()
        self.db = sqlite3.connect(path, check_same_thread=False)
        self.db.execute("PRAGMA journal_mode=WAL;")
        self.db.execute("PRAGMA synchronous=NORMAL;")
        self._migrate_legacy()
        self.db.execute("""CREATE TABLE IF NOT EXISTS fleet (
            aircraft_id TEXT PRIMARY KEY, line TEXT, ts TEXT, payload TEXT)""")
        self.db.execute("""CREATE TABLE IF NOT EXISTS evidence (
            hash TEXT PRIMARY KEY, prev TEXT, ts TEXT, entry TEXT)""")
        self.db.execute("""CREATE TABLE IF NOT EXISTS attack_patterns (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            pattern TEXT, aircraft TEXT, ts TEXT)""")
        # Additive tables carried over from tonight's wiring + sim-loop
        # builds — the package's HubStore replacement must not kill the
        # registrations (API restart restore) or simulations (feedback
        # loop) stores that were verified against the previous HubStore.
        self.db.execute("""CREATE TABLE IF NOT EXISTS registrations (
            aircraft_id TEXT PRIMARY KEY, payload TEXT, ts TEXT)""")
        self.db.execute("""CREATE TABLE IF NOT EXISTS simulations (
            flight_id TEXT PRIMARY KEY, payload TEXT, ts TEXT)""")
        self.db.commit()

    def _migrate_legacy(self) -> None:
        """One-time schema migration for hub dbs written by the previous
        HubStore (fleet: id/payload/ts; attack_patterns: kind -> JSON list).
        No-op on fresh dbs and on dbs already in the current schema."""
        def _cols(table: str) -> list[str]:
            return [r[1] for r in
                    self.db.execute(f"PRAGMA table_info({table})").fetchall()]

        fleet_cols = _cols("fleet")
        if fleet_cols and "line" not in fleet_cols:
            rows = self.db.execute(
                "SELECT aircraft_id, payload, ts FROM fleet").fetchall()
            self.db.execute("DROP TABLE fleet")
            self.db.execute("""CREATE TABLE fleet (
                aircraft_id TEXT PRIMARY KEY, line TEXT, ts TEXT, payload TEXT)""")
            for aid, payload, ts in rows:
                try:
                    line = json.loads(payload).get("line", "")
                except Exception:
                    line = ""
                self.db.execute("INSERT OR REPLACE INTO fleet VALUES (?,?,?,?)",
                                (aid, line, ts, payload))

        ap_cols = _cols("attack_patterns")
        if ap_cols and "kind" in ap_cols:
            rows = self.db.execute(
                "SELECT kind, payload, ts FROM attack_patterns").fetchall()
            self.db.execute("DROP TABLE attack_patterns")
            self.db.execute("""CREATE TABLE attack_patterns (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                pattern TEXT, aircraft TEXT, ts TEXT)""")
            for kind, payload, ts in rows:
                try:
                    entries = json.loads(payload)
                except Exception:
                    entries = []
                for entry in entries:
                    self.db.execute(
                        "INSERT INTO attack_patterns (pattern, aircraft, ts) "
                        "VALUES (?,?,?)",
                        (kind, entry.get("aircraft", ""),
                         entry.get("ts", ts)))
        self.db.commit()

    # --- fleet ---
    def save_telemetry(self, t: Telemetry) -> None:
        with self._lock:
            self.db.execute(
                "INSERT OR REPLACE INTO fleet VALUES (?,?,?,?)",
                (t.aircraft_id, t.line, t.ts.isoformat(), t.model_dump_json()))
            self.db.commit()

    def load_fleet(self) -> dict[str, Telemetry]:
        with self._lock:
            rows = self.db.execute("SELECT payload FROM fleet").fetchall()
        return {json.loads(r[0])["aircraft_id"]: Telemetry.model_validate_json(r[0])
                for r in rows}

    # --- evidence chain ---
    def save_evidence(self, h: str, prev: str, entry: dict) -> None:
        with self._lock:
            self.db.execute(
                "INSERT INTO evidence VALUES (?,?,?,?)",
                (h, prev, datetime.now(timezone.utc).isoformat(),
                 json.dumps(entry, sort_keys=True, default=str)))
            self.db.commit()

    def load_last_hash(self) -> str:
        with self._lock:
            row = self.db.execute(
                "SELECT hash FROM evidence ORDER BY rowid DESC LIMIT 1").fetchone()
        return row[0] if row else "0" * 64

    # --- attack patterns (loaded back on init — fix #4b) ---
    def save_attack_pattern(self, pattern: str, aircraft: str) -> None:
        with self._lock:
            self.db.execute(
                "INSERT INTO attack_patterns (pattern, aircraft, ts) VALUES (?,?,?)",
                (pattern, aircraft, datetime.now(timezone.utc).isoformat()))
            self.db.commit()

    def load_attack_patterns(self) -> dict[str, list[dict]]:
        from collections import defaultdict
        out: dict[str, list[dict]] = defaultdict(list)
        with self._lock:
            rows = self.db.execute(
                "SELECT pattern, aircraft, ts FROM attack_patterns").fetchall()
        for pattern, aircraft, ts in rows:
            out[pattern].append({"aircraft": aircraft, "ts": ts})
        return dict(out)

    # --- registrations (additive — tonight's wiring build) ---
    def save_registration(self, aircraft_id: str, payload: dict) -> None:
        with self._lock:
            self.db.execute(
                "INSERT OR REPLACE INTO registrations VALUES (?,?,?)",
                (aircraft_id, json.dumps(payload),
                 datetime.now(timezone.utc).isoformat()))
            self.db.commit()

    def load_registrations(self) -> dict:
        with self._lock:
            rows = self.db.execute(
                "SELECT aircraft_id, payload FROM registrations").fetchall()
        return {aid: json.loads(p) for aid, p in rows}

    # --- simulations (additive — sim feedback loop build) ---
    def save_simulation(self, flight_id: str, payload: dict) -> None:
        with self._lock:
            self.db.execute(
                "INSERT OR REPLACE INTO simulations VALUES (?,?,?)",
                (flight_id, json.dumps(payload),
                 datetime.now(timezone.utc).isoformat()))
            self.db.commit()

    def load_simulations(self) -> dict:
        with self._lock:
            rows = self.db.execute(
                "SELECT flight_id, payload FROM simulations").fetchall()
        return {fid: json.loads(p) for fid, p in rows}

    def count_simulations(self) -> int:
        with self._lock:
            return self.db.execute(
                "SELECT COUNT(*) FROM simulations").fetchone()[0]

    def close(self) -> None:
        with self._lock:
            self.db.close()
