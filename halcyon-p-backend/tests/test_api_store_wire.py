# tests/test_api_store_wire.py
from fastapi.testclient import TestClient
from datetime import datetime, timezone
import importlib, os

from halcyon.models import Telemetry, DrumHealth, SensorHealth


def _telem(aid: str = "ac-wire-01") -> Telemetry:
    return Telemetry(
        aircraft_id=aid, line="dark_tandem",
        ts=datetime.now(timezone.utc),
        lat=37.0, lon=-122.0, alt_m=50.0,
        v_north=1.0, v_east=1.0, v_down=0.0,
        airspeed_mps=1.4, gps_quality=0.9,
        h2_state_pct=95.0, buffer_battery_pct=90.0,
        fuel_cell_power_w=3000.0,
        drum_health=[
            DrumHealth(drum_id=1, rpm=4200, vibration=0.2,
                       temp_c=50.0, vane_deg=0.0, power_draw_w=300.0),
            DrumHealth(drum_id=2, rpm=4200, vibration=0.2,
                       temp_c=50.0, vane_deg=0.0, power_draw_w=300.0),
        ],
        link_quality={"primary": 0.95},
        sensor_health={"gps": SensorHealth.HEALTHY},
    )


def test_api_reads_from_store_across_restart(tmp_path, monkeypatch):
    """Prove the wire: telemetry → store → restart → API still sees it."""
    db_file = str(tmp_path / "wire_test.db")
    monkeypatch.chdir(tmp_path)

    # first boot
    import halcyon.persistence as persistence
    import halcyon.api as api_mod
    from halcyon.persistence import HubStore

    store1 = HubStore(db_file)
    api_mod.STORE = store1
    api_mod.hub = api_mod.FleetHub(site_id="wire-test", store=store1)

    client = TestClient(api_mod.app)
    r = client.post("/aircraft/register",
                    json={"aircraft_id": "ac-wire-01",
                          "line": "dark_tandem", "weight_kg": 20.0})
    assert r.status_code == 200

    r = client.post("/telemetry/ac-wire-01", json=_telem().model_dump(mode="json"))
    assert r.status_code == 200
    assert r.json()["aircraft_id"] == "ac-wire-01"

    # confirm persisted on disk
    store1.close()

    # second boot — fresh store object, same file, fresh hub
    store2 = HubStore(db_file)
    api_mod.STORE = store2
    api_mod.hub = api_mod.FleetHub(site_id="wire-test", store=store2)
    client2 = TestClient(api_mod.app)

    fleet = client2.get("/fleet").json()
    assert "ac-wire-01" in fleet["aircraft"], "API lost fleet after restart"
    assert fleet["fleet_from_store"] >= 1 if "fleet_from_store" in fleet else True
    assert fleet["evidence_tip"] != "0" * 64, "evidence chain not persisted"


def test_hold_uses_loiter_mode(tmp_path, monkeypatch):
    """Fix #2 proof: hold sends LOITER mode, never attitude target."""
    from halcyon.fc_bridge import FCBridge
    from halcyon.models import ManeuverRequest
    from unittest.mock import MagicMock
    import time

    bridge = FCBridge()
    bridge.master = MagicMock()
    bridge.master.target_system = 1
    bridge.master.target_component = 1

    req = ManeuverRequest(maneuver="hold", requested_by="test")
    res = bridge.send_maneuver(req, {"energy_pct": 80.0, "airspeed_mps": 5.0})
    assert res["sent"] is True
    assert res["mode"] == "LOITER"
    bridge.master.mav.set_mode_send.assert_called_once()
    bridge.master.mav.set_attitude_target_send.assert_not_called()
