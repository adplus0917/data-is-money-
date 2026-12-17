# tests/test_persistence_and_readouts.py — fix #4 (persistence) + fix #3 (readouts)
from __future__ import annotations
from datetime import datetime, timezone

from halcyon.energy import EnergyIntelligence
from halcyon.fleet_hub import FleetHub
from halcyon.models import EnergyReadout, Telemetry
from halcyon.persistence import HubStore


def _telemetry(aid: str, gps_jump: bool) -> Telemetry:
    return Telemetry(
        aircraft_id=aid, line="dark_tandem", ts=datetime.now(timezone.utc),
        lat=27.95, lon=-82.45, alt_m=30.0, v_north=1.0, v_east=0.0, v_down=0.0,
        airspeed_mps=5.0, gps_quality=0.9, h2_state_pct=90.0,
        buffer_battery_pct=95.0, fuel_cell_power_w=2600.0,
        drum_health=[], link_quality={"primary": 0.9}, sensor_health={},
        gps_jump_flag=gps_jump)


def test_attack_patterns_survive_restart(tmp_path):
    db = str(tmp_path / "hub.db")
    hub = FleetHub(site_id="site-001", store=HubStore(db))
    hub.ingest(_telemetry("CY-01", gps_jump=True))
    assert len(hub.attack_patterns["gps_jump"]) == 1

    hub2 = FleetHub(site_id="site-001", store=HubStore(db))
    assert len(hub2.attack_patterns["gps_jump"]) == 1, \
        "patterns must load back on __init__ (fix #4)"
    out = hub2.ingest(_telemetry("CY-02", gps_jump=True))
    assert "gps_jump_pattern_fleet_wide" in out["warnings"]


def test_readout_contract_starves_actual_only(tmp_path):
    ei = EnergyIntelligence()
    now = datetime.now(timezone.utc)
    paired = EnergyReadout(flight_id="F-1", aircraft_id="CY-01", ts=now,
                           duration_s=120.0, actual_avg_kw=2.9,
                           predicted_avg_kw=2.6, maneuver="snap_turn_45")
    starved = EnergyReadout(flight_id="F-2", aircraft_id="CY-01", ts=now,
                            duration_s=120.0, actual_avg_kw=3.1)
    result = ei.readout_proposals([paired, starved])
    assert result["total_readouts"] == 2
    assert result["starved_readouts"] == 1
    assert len(result["proposals"]) == 1
    p = result["proposals"][0]
    assert p["requires_human_signoff"] is True
    assert p["predicted_w"] == 2600.0 and p["actual_w"] == 2900.0
