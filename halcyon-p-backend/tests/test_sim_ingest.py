# tests/test_sim_ingest.py — the simulation feedback loop: ai-stack
# readouts ingest into HubStore (idempotently) and are readable back
# through the store and the API. All endurance figures stay SIMULATION.
from __future__ import annotations
import importlib
import sys

from fastapi.testclient import TestClient

from halcyon.persistence import HubStore
from halcyon.sim_ingest import ingest_simulations, parse_readout

READOUT = """# Readout — {fid}

**Test:** {test}
**Dataset:** `log-pipeline/datasets/processed/{fid}/`

## Key numbers

| Metric | Value |
|---|---|
| duration_s | 103.59 |
| att_err_rms_deg | 1.98 |
| energy_used_mah | 464.0 |
| motor_imbalance_pct | 0.5 |

## Anomalies / flags

- ESC telemetry is static (RPM identically 0) — SITL stub
"""


def _write_readout(dirpath, fid, test):
    p = dirpath / f"{fid}-readout.md"
    p.write_text(READOUT.format(fid=fid, test=test))
    return p


def _corpus(tmp_path):
    readouts = tmp_path / "readouts"
    readouts.mkdir()
    _write_readout(readouts, "sitl-wind10-00000001",
                   "T2b wind 10 m/s, no turbulence")
    _write_readout(readouts, "sitl-quadplane7-00000001",
                   "T4 QuadPlane transition repeat x7")
    _write_readout(readouts, "sitl-energy29-00000001", "(unspecified test)")
    log = tmp_path / "RD-DISCLOSURE-LOG.md"
    log.write_text(
        "## RUNNING TOTALS\n\n"
        "- **Logged sim flights, running total:** 3\n"
        "- **Best endurance demonstrated (simulation only):** 3.06 h "
        "with the drag/speed package\n")
    return readouts, log


def test_parse_readout_extracts_facts():
    import tempfile, pathlib
    with tempfile.TemporaryDirectory() as d:
        p = _write_readout(pathlib.Path(d), "sitl-wind10-00000001",
                           "T2b wind 10 m/s, no turbulence")
        rec = parse_readout(p)
    assert rec["flight_id"] == "sitl-wind10-00000001"
    assert rec["scenario_type"] == "T2b"
    assert rec["scenario_type_source"] == "readout"
    assert rec["key_numbers"]["duration_s"] == 103.59
    assert rec["key_numbers"]["energy_used_mah"] == 464.0
    assert rec["endurance"] == {"duration_s": 103.59,
                                 "energy_used_mah": 464.0,
                                 "label": "SIMULATION"}
    assert rec["label"] == "SIMULATION"
    assert len(rec["anomalies"]) == 1
    assert rec["headline"].endswith("(SIMULATION)")


def test_ingest_is_idempotent_and_retrievable(tmp_path):
    readouts, log = _corpus(tmp_path)
    store = HubStore(str(tmp_path / "hub.db"))

    first = ingest_simulations(store, readouts, log)
    assert first["readout_files_found"] == 3
    assert first["flights_in_store"] == 3
    assert first["disclosure_log_total"] == 3
    assert first["gap_disclosure_total_minus_readouts"] == 0
    assert "3.06 h" in first["best_endurance_simulation"]

    second = ingest_simulations(store, readouts, log)
    assert second["flights_in_store"] == 3, \
        "re-running the ingest must never duplicate a flight"

    sims = store.load_simulations()
    assert set(sims) == {"sitl-wind10-00000001", "sitl-quadplane7-00000001",
                         "sitl-energy29-00000001"}
    assert sims["sitl-quadplane7-00000001"]["scenario_type"] == "T4"
    # The "(unspecified test)" readout is classified from its name, openly.
    energy = sims["sitl-energy29-00000001"]
    assert energy["scenario_type"] == "T5"
    assert energy["scenario_type_source"] == "readout_name"


def test_ingested_flight_readable_through_api(tmp_path, monkeypatch):
    readouts, log = _corpus(tmp_path)
    db = str(tmp_path / "hub.db")
    monkeypatch.setenv("HALCYON_HUB_DB", db)

    ingest_simulations(HubStore(db), readouts, log)

    sys.modules.pop("halcyon.api", None)
    api = importlib.import_module("halcyon.api")
    client = TestClient(api.app)

    summary = client.get("/simulations")
    assert summary.status_code == 200
    body = summary.json()
    assert body["total"] == 3
    assert body["label"] == "SIMULATION"
    assert body["by_scenario_type"] == {"T2b": 1, "T4": 1, "T5": 1}

    one = client.get("/simulations/sitl-wind10-00000001")
    assert one.status_code == 200
    rec = one.json()
    assert rec["scenario_type"] == "T2b"
    assert rec["endurance"]["label"] == "SIMULATION"
    assert rec["key_numbers"]["duration_s"] == 103.59

    missing = client.get("/simulations/sitl-nope-00000001")
    assert missing.status_code == 404
