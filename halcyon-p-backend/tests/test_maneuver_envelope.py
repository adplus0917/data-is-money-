# tests/test_maneuver_envelope.py
from halcyon.maneuver_library import check_maneuver
from halcyon.models import ManeuverRequest

def test_snap_turn_refused_on_low_energy():
    req = ManeuverRequest(maneuver="snap_turn_90", requested_by="hub")
    v = check_maneuver(req, {"energy_pct": 10.0, "airspeed_mps": 0.0})
    assert not v.accepted and v.reason == "insufficient_energy"

def test_drop_profile_accepted_with_margin():
    req = ManeuverRequest(maneuver="drop_profile", requested_by="hub")
    v = check_maneuver(req, {"energy_pct": 80.0, "airspeed_mps": 15.0})
    assert v.accepted and v.envelope_margin["energy_margin"] > 0
