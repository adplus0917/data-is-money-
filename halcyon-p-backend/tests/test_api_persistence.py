# tests/test_api_persistence.py — the API serves hub state through HubStore
# (fix #4 wiring): registrations, fleet telemetry and learned patterns
# written via the API must survive an API restart on the same store file.
from __future__ import annotations
import importlib
import sys
from datetime import datetime, timezone

from fastapi.testclient import TestClient

from halcyon.persistence import HubStore


def _import_api_fresh():
    sys.modules.pop("halcyon.api", None)
    return importlib.import_module("halcyon.api")


def _telemetry_json(aid: str) -> dict:
    return {
        "aircraft_id": aid, "line": "dark_tandem",
        "ts": datetime.now(timezone.utc).isoformat(),
        "lat": 27.95, "lon": -82.45, "alt_m": 30.0,
        "v_north": 1.0, "v_east": 0.0, "v_down": 0.0,
        "airspeed_mps": 5.0, "gps_quality": 0.9, "h2_state_pct": 90.0,
        "buffer_battery_pct": 95.0, "fuel_cell_power_w": 2600.0,
        "drum_health": [], "link_quality": {"primary": 0.9},
        "sensor_health": {}, "gps_jump_flag": False,
    }


def test_api_state_survives_restart_via_hubstore(tmp_path, monkeypatch):
    db = str(tmp_path / "hub.db")
    monkeypatch.setenv("HALCYON_HUB_DB", db)

    api = _import_api_fresh()
    client = TestClient(api.app)
    r = client.post("/aircraft/register",
                    json={"aircraft_id": "CY-01", "line": "dark_tandem",
                          "weight_kg": 20.0})
    assert r.status_code == 200
    r = client.post("/telemetry/CY-01", json=_telemetry_json("CY-01"))
    assert r.status_code == 200

    # A fresh HubStore on the same path sees what the API wrote.
    fresh = HubStore(db)
    assert fresh.load_registrations()["CY-01"]["line"] == "dark_tandem"
    assert "CY-01" in fresh.load_fleet()

    # Simulated restart: re-import the API against the same store file.
    api2 = _import_api_fresh()
    client2 = TestClient(api2.app)
    fleet = client2.get("/fleet").json()
    assert "CY-01" in fleet["aircraft"], \
        "fleet telemetry must be restored from HubStore on startup"
    health = client2.get("/health").json()
    assert health["brains"] == 1 and health["bridges"] == 1, \
        "the registry must be restored from HubStore on startup"
    # The restored brain accepts telemetry again — registry really restored.
    r = client2.post("/telemetry/CY-01", json=_telemetry_json("CY-01"))
    assert r.status_code == 200
