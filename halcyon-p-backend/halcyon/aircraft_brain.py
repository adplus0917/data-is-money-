# halcyon/aircraft_brain.py
from __future__ import annotations
from dataclasses import dataclass, field
from halcyon.models import (Telemetry, SensorHealth, Severity,
                            ManeuverRequest, SignedCommand)
from halcyon.crypto import KeyStore, verify_command
from halcyon.maneuver_library import check_maneuver, coordinated_request
from halcyon.return_planner import plan_return
from halcyon.energy import EnergyIntelligence

@dataclass
class AircraftBrain:
    aircraft_id: str
    line: str
    keystore: KeyStore = field(default_factory=KeyStore)
    energy: EnergyIntelligence = field(default_factory=EnergyIntelligence)
    latched: Severity = Severity.NOMINAL
    flight_log: list[dict] = field(default_factory=list)

    def sense(self, t: Telemetry) -> dict:
        unhealthy = [k for k, v in t.sensor_health.items()
                     if v in (SensorHealth.STALE, SensorHealth.FAILED,
                              SensorHealth.MISSING, SensorHealth.DEGRADED)]
        return {"healthy": not unhealthy, "unhealthy": unhealthy,
                "gps_ok": t.gps_quality > 0.6 and not t.gps_jump_flag}

    def defend(self, t: Telemetry, cmd: SignedCommand | None) -> dict:
        verdict = {"accept_command": False, "gps_spoof": False, "gps_jammed": False}
        if cmd is not None:
            ok, reason = verify_command(self.keystore, cmd.model_dump())
            verdict["accept_command"] = ok
            verdict["command_reason"] = reason
            if reason in ("replayed_nonce", "bad_signature"):
                self.keystore.rotate()
                verdict["keys_rotated"] = True
        if t.gps_jump_flag:
            verdict["gps_spoof"] = True
        if t.doppler_velocity_mps is not None:
            pos_v = (t.v_north**2 + t.v_east**2) ** 0.5
            if abs(pos_v - t.doppler_velocity_mps) > 5.0:
                verdict["gps_spoof"] = True
        if t.gps_quality <= 0.2:
            verdict["gps_jammed"] = True
        return verdict

    def decide(self, sensed: dict, defended: dict, t: Telemetry) -> Severity:
        sev = self.latched
        if defended.get("gps_spoof") or defended.get("gps_jammed"):
            sev = max(sev, Severity.DEGRADED, key=_sev_rank)
        if not sensed["healthy"]:
            sev = max(sev, Severity.CAUTION, key=_sev_rank)
        for d in t.drum_health:
            if d.health != SensorHealth.HEALTHY:
                sev = max(sev, Severity.CAUTION, key=_sev_rank)
        if t.h2_state_pct < 15.0 or t.buffer_battery_pct < 10.0:
            sev = max(sev, Severity.EMERGENCY, key=_sev_rank)
        self.latched = sev
        return sev

    def act(self, req: ManeuverRequest, state: dict) -> dict:
        verdict = check_maneuver(req, state)
        if not verdict.accepted:
            return {"accepted": False, "reason": verdict.reason,
                    "verdict": verdict.model_dump()}
        return {"accepted": True, "fc_request": coordinated_request(req),
                "verdict": verdict.model_dump()}

    def loop(self, t: Telemetry, cmd: SignedCommand | None = None,
             req: ManeuverRequest | None = None) -> dict:
        sensed = self.sense(t)
        defended = self.defend(t, cmd)
        sev = self.decide(sensed, defended, t)
        state = {"energy_pct": t.h2_state_pct, "airspeed_mps": t.airspeed_mps}
        act = self.act(req or ManeuverRequest(maneuver="hold", requested_by="auto"),
                       state) if sev != Severity.EMERGENCY else None
        ret_opts, ret_best = None, None
        if sev in (Severity.DEGRADED, Severity.EMERGENCY):
            ret_opts, ret_best = plan_return({
                "energy_wh": t.buffer_battery_pct * 4.2,
                "energy_to_home_wh": 900.0,
                "threat_penalty": 0.6 if defended["gps_jammed"] else 0.2,
            })
        self.flight_log.append({
            "ts": t.ts.isoformat(), "severity": sev.value,
            "sensed": sensed, "defended": defended,
            "return_best": ret_best.name if ret_best else None,
        })
        return {"severity": sev.value, "sensed": sensed, "defended": defended,
                "action": act,
                "return_best": ret_best.model_dump() if ret_best else None}

def _sev_rank(s: Severity) -> int:
    return {"nominal": 0, "caution": 1, "degraded": 2,
            "emergency": 3, "lost_link": 4}[s.value]
