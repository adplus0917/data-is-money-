# halcyon/sim_ingest.py — simulation feedback loop into the Smart Hub.
#
# Miguel's order (Dec 16, 2026): the 1,000+ SITL flights already flown
# must feed directly into the brain (HubStore) so the hub knows about
# them and the parts start communicating with each other. This module is
# the loop: it reads the ai-stack per-flight readout markdown files plus
# the RD-DISCLOSURE-LOG running totals, and writes one record per flight
# into HubStore's simulations table.
#
# Standing rule: ingested sims INFORM the hub only. A simulation record
# is history, not a learned change — nothing here forms a proposal and
# nothing self-applies to flight behavior (learning proposals live in
# learning/proposals.jsonl and require human sign-off).
#
# Every endurance figure is SIMULATION (energy model + SITL) until
# hardware flies, and is labeled as such on every record.
#
# Idempotent: records are keyed on the readout's flight identity
# (INSERT OR REPLACE in HubStore), so re-running the ingest — the normal
# way future flights are added — never duplicates a flight.
from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

from halcyon.energy import EnergyIntelligence, EnergyReadout, propose_learning
from halcyon.persistence import HubStore
from halcyon.proposal_registry import ProposalRegistry

WORKSPACE = Path.home() / "workspace"
DEFAULT_READOUTS_DIR = WORKSPACE / "drone-halcyon" / "ai-stack" / "readouts"
DEFAULT_DISCLOSURE_LOG = (WORKSPACE / "drone-halcyon" / "ai-stack"
                          / "RD-DISCLOSURE-LOG.md")

_TEST_RE = re.compile(r"^\*\*Test:\*\*\s*(.+?)\s*$", re.M)
_TCODE_RE = re.compile(r"^(T\d+[a-z]?)\b")
_TOTAL_RE = re.compile(r"Logged sim flights, running total:\**\s*(\d+)")
_BEST_ENDURANCE_RE = re.compile(
    r"Best endurance demonstrated \(simulation only\):\**\s*(.+?)\s*$", re.M)

# Readouts whose Test line reads "(unspecified test)" are classified
# from the readout name instead — the ai-stack naming is scenario-true
# (smoke = T1 baseline, quadplane = T4, energy = T5, wind/gust = T2
# family, the *fail cases = T3 family). Marked as inferred, never hidden.
_NAME_FALLBACK = (
    (re.compile(r"^sitl-smoke"), "T1"),
    (re.compile(r"^sitl-(wind|gust)"), "T2"),
    (re.compile(r"^sitl-(motorfail|gpsfail|gyrofail|accelfail)"), "T3"),
    (re.compile(r"^sitl-quadplane"), "T4"),
    (re.compile(r"^sitl-energy"), "T5"),
)


def _num(value: str):
    """Coerce a readout table value to int/float when it plainly is one."""
    try:
        return int(value)
    except ValueError:
        pass
    try:
        return float(value)
    except ValueError:
        return value


def _scenario_type(flight_id: str, test_line: str) -> tuple[str, str]:
    m = _TCODE_RE.match(test_line)
    if m:
        return m.group(1), "readout"
    for pattern, code in _NAME_FALLBACK:
        if pattern.match(flight_id):
            return code, "readout_name"
    return "unknown", "unclassified"


def _headline(scenario: str, key_numbers: dict, anomalies: list[str]) -> str:
    """One-line result summary composed only of facts in the readout."""
    parts = [scenario]
    duration = key_numbers.get("duration_s")
    energy = key_numbers.get("energy_used_mah")
    att = key_numbers.get("att_err_rms_deg")
    if duration is not None:
        parts.append(f"{duration} s")
    if energy is not None:
        parts.append(f"{energy} mAh")
    if att is not None:
        parts.append(f"att RMS {att} deg")
    headline = " — ".join([parts[0], ", ".join(parts[1:])]) if len(parts) > 1 \
        else parts[0]
    if anomalies:
        headline += f"; flags: {len(anomalies)}"
    return headline + " (SIMULATION)"


def parse_readout(path: Path) -> dict:
    """Parse one ai-stack readout markdown file into a hub record."""
    text = path.read_text()
    m = re.search(r"^# Readout —\s*(\S+)\s*$", text, re.M)
    flight_id = m.group(1) if m else path.name.removesuffix("-readout.md")

    test_m = _TEST_RE.search(text)
    scenario = test_m.group(1) if test_m else "(unspecified test)"
    scenario_type, scenario_source = _scenario_type(flight_id, scenario)

    key_numbers: dict = {}
    in_table = False
    for line in text.splitlines():
        if line.strip() == "## Key numbers":
            in_table = True
            continue
        if in_table:
            if line.startswith("## "):
                break
            row = re.match(r"^\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|$", line)
            if row and row.group(1) != "Metric" \
                    and not set(row.group(1)) <= {"-", " "}:
                key_numbers[row.group(1)] = _num(row.group(2))

    anomalies: list[str] = []
    flags_m = re.search(r"^## Anomalies / flags\s*\n(.*?)(?=^## |\Z)",
                        text, re.M | re.S)
    if flags_m:
        anomalies = [ln[2:].strip() for ln in flags_m.group(1).splitlines()
                     if ln.startswith("- ")]

    return {
        "flight_id": flight_id,
        "scenario": scenario,
        "scenario_type": scenario_type,
        "scenario_type_source": scenario_source,
        "headline": _headline(scenario, key_numbers, anomalies),
        "key_numbers": key_numbers,
        "anomalies": anomalies,
        "endurance": {
            "duration_s": key_numbers.get("duration_s"),
            "energy_used_mah": key_numbers.get("energy_used_mah"),
            "label": "SIMULATION",
        },
        "label": "SIMULATION",
        "source": str(path),
    }


def read_disclosure_totals(path: Path = DEFAULT_DISCLOSURE_LOG) -> dict:
    """Running totals from RD-DISCLOSURE-LOG.md (report-only context)."""
    if not path.exists():
        return {"disclosure_log_total": None, "best_endurance_simulation": None}
    text = path.read_text()
    total_m = _TOTAL_RE.search(text)
    best_m = _BEST_ENDURANCE_RE.search(text)
    return {
        "disclosure_log_total": int(total_m.group(1)) if total_m else None,
        "best_endurance_simulation": best_m.group(1) if best_m else None,
    }


def ingest_simulations(store: HubStore,
                       readouts_dir: Path = DEFAULT_READOUTS_DIR,
                       disclosure_log: Path = DEFAULT_DISCLOSURE_LOG) -> dict:
    """Ingest every readout in readouts_dir into the store's sim table.

    Repeatable entry point for the feedback loop: run it after new
    flights land and only the store changes — existing flights are
    replaced in place under the same flight_id, never duplicated.
    Returns a summary including the disclosure-log comparison so a gap
    between readouts on disk and the logged total is stated, not hidden.
    """
    files = sorted(Path(readouts_dir).glob("*-readout.md"))
    ingested = 0
    for f in files:
        record = parse_readout(f)
        store.save_simulation(record["flight_id"], record)
        ingested += 1
    totals = read_disclosure_totals(Path(disclosure_log))
    stored = store.count_simulations()
    summary = {
        "readout_files_found": len(files),
        "flights_ingested_this_run": ingested,
        "flights_in_store": stored,
        **totals,
    }
    if totals["disclosure_log_total"] is not None:
        summary["gap_disclosure_total_minus_readouts"] = \
            totals["disclosure_log_total"] - len(files)
    return summary


def main() -> dict:
    import os
    store = HubStore(os.environ.get("HALCYON_HUB_DB", "halcyon_hub.db"))
    return ingest_simulations(store)


# ----------------------------------------------------------------------
# Class-based ingest — Miguel's SimIngest contract (Dec 16, 2026).
#
# RECONCILIATION: the markdown path above writes per-flight records into
# HubStore's `simulations` table (flight_id -> JSON payload) and is what
# test_sim_ingest.py covers. This class is a SECOND, structured feed: SITL
# scenario-result JSON files land in a typed `sim_flights` table. Both
# feeds write into the same HubStore; neither replaces the other.
# ----------------------------------------------------------------------

@dataclass
class SimFlightRecord:
    flight_id: str
    scenario: str
    maneuver: str
    predicted_heading_deg: float
    actual_heading_deg: float
    predicted_alt_loss_m: float
    actual_alt_loss_m: float
    predicted_energy_w: float
    actual_energy_w: float
    passed: bool
    source_path: str


class SimIngest:
    """Structured SITL results -> sim_flights table -> learning proposals.

    Sims create proposals in the ProposalRegistry — never applied. The
    gate (engineer review -> signed release -> canary -> health gate ->
    fleet) is a human's to walk, enforced by ProposalRegistry.advance().
    """

    def __init__(self, store: HubStore, registry: ProposalRegistry | None = None):
        self.store = store
        self.registry = registry or ProposalRegistry(store)
        self._count = 0
        self._ensure_schema()

    def _ensure_schema(self) -> None:
        with self.store._lock:
            self.store.db.execute("""CREATE TABLE IF NOT EXISTS sim_flights (
                flight_id TEXT PRIMARY KEY,
                scenario TEXT, maneuver TEXT,
                predicted_heading_deg REAL, actual_heading_deg REAL,
                predicted_alt_loss_m REAL, actual_alt_loss_m REAL,
                predicted_energy_w REAL, actual_energy_w REAL,
                passed INTEGER, source_path TEXT, ingested_ts TEXT)""")
            self.store.db.commit()

    # ------------------------------------------------------------------
    # ingest
    # ------------------------------------------------------------------
    def ingest_one(self, rec: SimFlightRecord) -> None:
        with self.store._lock:
            self.store.db.execute(
                "INSERT OR REPLACE INTO sim_flights VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
                (rec.flight_id, rec.scenario, rec.maneuver,
                 rec.predicted_heading_deg, rec.actual_heading_deg,
                 rec.predicted_alt_loss_m, rec.actual_alt_loss_m,
                 rec.predicted_energy_w, rec.actual_energy_w,
                 int(rec.passed), rec.source_path,
                 datetime.now(timezone.utc).isoformat()))
            self.store.db.commit()
        self._count = self.count()

    def ingest_directory(self, path) -> dict:
        """Bulk-load *.json scenario-result files from a directory.

        File shape: {scenarios: [{scenario, passed, maneuvers: [{maneuver,
        predicted_heading_deg, actual_heading_deg, predicted_alt_loss_m,
        actual_alt_loss_m, predicted_energy_w, actual_energy_w}]}]}.
        One flight per maneuver, flight_id = "<file_stem>:<maneuver>".
        Bad files are skipped with a printed reason, never fatal.
        """
        ingested = 0
        for f in sorted(Path(path).glob("*.json")):
            try:
                data = json.loads(f.read_text())
                for sc in data["scenarios"]:
                    for m in sc["maneuvers"]:
                        self.ingest_one(SimFlightRecord(
                            flight_id=f"{f.stem}:{m['maneuver']}",
                            scenario=sc["scenario"],
                            maneuver=m["maneuver"],
                            predicted_heading_deg=m.get("predicted_heading_deg"),
                            actual_heading_deg=m.get("actual_heading_deg"),
                            predicted_alt_loss_m=m.get("predicted_alt_loss_m"),
                            actual_alt_loss_m=m.get("actual_alt_loss_m"),
                            predicted_energy_w=m.get("predicted_energy_w"),
                            actual_energy_w=m.get("actual_energy_w"),
                            passed=bool(sc["passed"]),
                            source_path=str(f)))
                        ingested += 1
            except Exception as e:
                print(f"sim_ingest: skipping {f}: {e}")
        return {"flights_ingested": ingested, "total_in_store": self.count()}

    # ------------------------------------------------------------------
    # read
    # ------------------------------------------------------------------
    def count(self) -> int:
        with self.store._lock:
            return self.store.db.execute(
                "SELECT COUNT(*) FROM sim_flights").fetchone()[0]

    def summary(self) -> dict:
        with self.store._lock:
            total, passed, herr, aerr = self.store.db.execute(
                """SELECT COUNT(*),
                          COALESCE(SUM(passed), 0),
                          AVG(ABS(actual_heading_deg - predicted_heading_deg)),
                          AVG(ABS(actual_alt_loss_m - predicted_alt_loss_m))
                   FROM sim_flights""").fetchone()
        return {
            "total_flights_in_store": total,
            "passed": passed,
            "avg_heading_error_deg": round(herr, 3) if herr is not None else 0.0,
            "avg_altitude_error_m": round(aerr, 3) if aerr is not None else 0.0,
        }

    def _rows(self) -> list[dict]:
        with self.store._lock:
            rows = self.store.db.execute(
                """SELECT flight_id, predicted_energy_w, actual_energy_w
                   FROM sim_flights""").fetchall()
        return [{"flight_id": r[0], "predicted_energy_w": r[1],
                 "actual_energy_w": r[2]} for r in rows]

    # ------------------------------------------------------------------
    # learning proposals — created only, never applied
    # ------------------------------------------------------------------
    def build_learning_proposals(self, energy: EnergyIntelligence | None = None) -> list[dict]:
        """One propose_learning() dict per sim flight with a usable pair.

        The sim_flights schema carries a single energy channel, so it
        feeds both the hover and cruise slots of the EnergyReadout
        contract. Rows with predicted energy None/0 (no prediction was
        made) or missing actuals are starved — propose_learning raises
        and they are skipped, never silently used.
        """
        ei = energy or EnergyIntelligence()
        proposals = []
        for row in self._rows():
            pred = row["predicted_energy_w"]
            if pred is None or pred == 0:
                continue
            actual = row["actual_energy_w"]
            readout = EnergyReadout(
                flight_id=row["flight_id"],
                predicted_hover_w=pred, actual_hover_w=actual,
                predicted_cruise_w=pred, actual_cruise_w=actual,
                fuel_cell_setpoint_w=ei.fuel_cell_setpoint(actual or pred),
                buffer_battery_wh_used=0.0)
            try:
                proposals.append(propose_learning(readout, ei))
            except ValueError:
                continue
        return proposals

    def push_proposals(self) -> dict:
        """Convert sim deltas into proposals in the registry — never applied.

        Deduped by evidence hash: re-pushing the same flights creates no
        duplicate proposals (the registry's create() alone does not
        dedupe, so the check lives here).
        """
        raw = self.build_learning_proposals()
        existing = {e.evidence_hash for e in self.registry.list_all()}
        created = skipped = 0
        for p in raw:
            h = hashlib.sha256(
                json.dumps(p, sort_keys=True, default=str).encode()).hexdigest()
            if h in existing:
                skipped += 1
                continue
            self.registry.create(kind="energy_learning", payload=p,
                                 source="sim_ingest")
            existing.add(h)
            created += 1
        return {"proposals_created": created,
                "duplicates_skipped": skipped,
                "total_in_store": self.count(),
                "note": "all proposals require human sign-off; none applied"}


def push_proposals(store: HubStore, registry: ProposalRegistry | None = None) -> dict:
    """Module-level entry point shared by the API's /sim/push-proposals.

    Only the structured sim_flights feed can form proposals — the
    markdown readout records carry no predicted/actual energy pair, so
    they stay history-only by design (see module header).
    """
    return SimIngest(store, registry).push_proposals()


if __name__ == "__main__":
    import json
    print(json.dumps(main(), indent=2))
