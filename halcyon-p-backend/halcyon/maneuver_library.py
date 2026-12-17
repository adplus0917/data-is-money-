# halcyon/maneuver_library.py — extended primitives
from __future__ import annotations
from dataclasses import dataclass
from halcyon.models import ManeuverRequest, ManeuverVerdict

@dataclass(frozen=True)
class ManeuverPrimitive:
    name: str
    duration_ms: int              # commanded sequence length (local execution)
    heading_delta_deg: float      # achieved in SITL, not claimed in air
    altitude_loss_m: float
    min_energy_pct: float
    min_airspeed_mps: float
    drum_differential: float      # -1..1
    vane_snap_deg: float
    pusher_burst: float           # 0..1
    fc_may_refuse: bool = True

LIBRARY: dict[str, ManeuverPrimitive] = {
    "snap_turn_90":   ManeuverPrimitive("snap_turn_90",   350,  90.0, 3.0, 25.0, 0.0, 0.60, 22.0, 0.40),
    "snap_turn_45":   ManeuverPrimitive("snap_turn_45",   220,  45.0, 1.5, 20.0, 0.0, 0.45, 16.0, 0.25),
    "reversal_180":   ManeuverPrimitive("reversal_180",   700, 180.0, 8.0, 35.0, 0.0, 0.75, 28.0, 0.65),
    "drop_profile":   ManeuverPrimitive("drop_profile",   500,   0.0,30.0, 40.0, 0.0, 0.40, 10.0, 0.80),
    "jink_left":      ManeuverPrimitive("jink_left",      160,  25.0, 1.0, 18.0, 4.0, 0.50, 18.0, 0.30),
    "jink_right":     ManeuverPrimitive("jink_right",     160, -25.0, 1.0, 18.0, 4.0,-0.50,-18.0, 0.30),
    "hold":           ManeuverPrimitive("hold",             0,   0.0, 0.5, 10.0, 0.0, 0.00,  0.0, 0.00),
    "return":         ManeuverPrimitive("return",           0,   0.0,15.0, 30.0, 0.0, 0.00,  0.0, 0.00),
}

def check_maneuver(req: ManeuverRequest, state: dict) -> ManeuverVerdict:
    prim = LIBRARY.get(req.maneuver)
    if prim is None:
        return ManeuverVerdict(maneuver=req.maneuver, accepted=False,
                               reason="unknown_maneuver", envelope_margin={})
    energy = state.get("energy_pct", 0.0)
    airspeed = state.get("airspeed_mps", 0.0)
    margin = {
        "energy_margin": energy - prim.min_energy_pct,
        "airspeed_margin": airspeed - prim.min_airspeed_mps,
    }
    if energy < prim.min_energy_pct:
        return ManeuverVerdict(maneuver=req.maneuver, accepted=False,
                               reason="insufficient_energy", envelope_margin=margin)
    if airspeed < prim.min_airspeed_mps:
        return ManeuverVerdict(maneuver=req.maneuver, accepted=False,
                               reason="insufficient_airspeed", envelope_margin=margin)
    if not req.preconditions_ok:
        return ManeuverVerdict(maneuver=req.maneuver, accepted=False,
                               reason="preconditions_failed", envelope_margin=margin)
    return ManeuverVerdict(maneuver=req.maneuver, accepted=True,
                           reason="envelope_ok", envelope_margin=margin)

def coordinated_request(req: ManeuverRequest) -> dict:
    prim = LIBRARY.get(req.maneuver)
    if prim is None:
        return {"fc_may_refuse": True}
    d = 1.0
    if req.direction in ("left",):
        d = -1.0
    if req.maneuver in ("jink_left",):
        d = 1.0
    if req.maneuver in ("jink_right",):
        d = -1.0
    return {
        "maneuver": prim.name,
        "duration_ms": prim.duration_ms,
        "vanes": [d * prim.vane_snap_deg, -d * prim.vane_snap_deg],
        "drum_differential": d * prim.drum_differential,
        "pusher_burst": prim.pusher_burst,
        "heading_target_deg": prim.heading_delta_deg * d,
        "fc_may_refuse": True,
    }
