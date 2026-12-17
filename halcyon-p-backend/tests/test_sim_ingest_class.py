# tests/test_sim_ingest_class.py — Miguel's class-based SimIngest contract:
# structured SITL JSON results -> sim_flights table -> gated proposals.
# Lives alongside the markdown readout ingest (tests/test_sim_ingest.py);
# both feeds write into the same HubStore.
from __future__ import annotations
import json

from halcyon.persistence import HubStore
from halcyon.sim_ingest import SimFlightRecord, SimIngest


def _rec(fid="run1:snap_turn_90", **kw) -> SimFlightRecord:
    base = dict(
        flight_id=fid, scenario="T7", maneuver="snap_turn_90",
        predicted_heading_deg=90.0, actual_heading_deg=88.0,
        predicted_alt_loss_m=3.0, actual_alt_loss_m=3.6,
        predicted_energy_w=3000.0, actual_energy_w=3150.0,
        passed=True, source_path="fixture.json")
    base.update(kw)
    return SimFlightRecord(**base)


def test_ingest_one_is_idempotent(tmp_path):
    si = SimIngest(HubStore(str(tmp_path / "hub.db")))
    si.ingest_one(_rec())
    si.ingest_one(_rec())
    assert si.count() == 1, "INSERT OR REPLACE: same flight twice stays one row"


def test_summary_math(tmp_path):
    si = SimIngest(HubStore(str(tmp_path / "hub.db")))
    si.ingest_one(_rec("run1:a"))  # heading err 2.0, alt err 0.6, passed
    si.ingest_one(_rec("run1:b", actual_heading_deg=86.0,
                       actual_alt_loss_m=4.2, passed=False))
    # heading err 4.0, alt err 1.2
    s = si.summary()
    assert s["total_flights_in_store"] == 2
    assert s["passed"] == 1
    assert s["avg_heading_error_deg"] == 3.0
    assert s["avg_altitude_error_m"] == 0.9


def test_ingest_directory_json_fixture(tmp_path):
    results = tmp_path / "results"
    results.mkdir()
    (results / "t7-run.json").write_text(json.dumps({
        "scenarios": [{
            "scenario": "T7", "passed": True,
            "maneuvers": [
                {"maneuver": "snap_turn_90",
                 "predicted_heading_deg": 90.0, "actual_heading_deg": 89.0,
                 "predicted_alt_loss_m": 3.0, "actual_alt_loss_m": 3.2,
                 "predicted_energy_w": 3000.0, "actual_energy_w": 3100.0},
                {"maneuver": "hold",
                 "predicted_heading_deg": 0.0, "actual_heading_deg": 1.0,
                 "predicted_alt_loss_m": 0.5, "actual_alt_loss_m": 0.5,
                 "predicted_energy_w": 3150.0, "actual_energy_w": 3150.0},
            ]}]}))
    (results / "broken.json").write_text("{not json")

    si = SimIngest(HubStore(str(tmp_path / "hub.db")))
    out = si.ingest_directory(results)
    assert out == {"flights_ingested": 2, "total_in_store": 2}
    # re-running the directory ingest must not duplicate flights
    out2 = si.ingest_directory(results)
    assert out2["total_in_store"] == 2


def test_push_proposals_dedupes_by_evidence_hash(tmp_path):
    store = HubStore(str(tmp_path / "hub.db"))
    si = SimIngest(store)
    si.ingest_one(_rec())
    first = si.push_proposals()
    assert first["proposals_created"] == 1
    assert first["total_in_store"] == 1
    second = si.push_proposals()
    assert second["proposals_created"] == 0
    assert second["duplicates_skipped"] == 1
    # proposals are created at the gate's first stage, never advanced
    stages = {e.stage for e in si.registry.list_all()}
    assert stages == {"proposal"}
