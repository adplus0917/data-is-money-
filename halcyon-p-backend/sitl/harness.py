# sitl/harness.py — T7 SITL rehearsal harness (SITL evidence ONLY)
#
# Exercises the real halcyon package flow end to end, in-process, with a
# fake MAVLink master standing in for ArduPilot SITL:
#
#   signed command (halcyon.crypto) -> verify -> FCBridge.send_maneuver
#   (halcyon.fc_bridge + halcyon.maneuver_library envelope check)
#   -> DrumBrain.execute_step local actuator/ESC command timing
#   (halcyon.drum_brain)
#
# Honesty contract (do not weaken):
#   * Every result dict carries sitl_only=True and flight_claim=False.
#   * The only latency claimed is the LOCAL actuator/ESC command latency
#     returned by DrumBrain.execute_step (microseconds). The harness
#     asserts that value is < 10 ms where the contract supports it.
#   * No body-rotation time is claimed: heading deltas come from the
#     maneuver library's commanded primitives and are labelled SITL
#     commanded values, never measured flight performance.
from __future__ import annotations

import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from types import SimpleNamespace

from halcyon.crypto import KeyStore, sign_command, verify_command
from halcyon.drum_brain import DrumBrain
from halcyon.energy import EnergyIntelligence
from halcyon.fc_bridge import FCBridge
from halcyon.maneuver_library import LIBRARY, check_maneuver, coordinated_request
from halcyon.models import ManeuverRequest

SITL_ONLY = True
FLIGHT_CLAIM = False
# Local actuator/ESC command latency budget supported by
# DrumBrain.execute_step (a local clamp + timestamp, microseconds).
ACTUATOR_LATENCY_BUDGET_MS = 10.0


class FakeMAV:
    """Records MAVLink sends instead of transmitting them (SITL stand-in)."""

    def __init__(self) -> None:
        self.mode_calls: list = []
        self.attitude_calls: list = []

    def set_mode_send(self, target_system, mode_flag, custom_mode):
        self.mode_calls.append((target_system, mode_flag, custom_mode))

    def set_attitude_target_send(self, *args):
        self.attitude_calls.append(args)


class FakeMaster:
    def __init__(self, msg=None) -> None:
        self.mav = FakeMAV()
        self.target_system = 1
        self.target_component = 1
        self._msg = msg

    def recv_match(self, type=None, blocking=False, timeout=None):
        return self._msg


def make_bridge(msg=None) -> FCBridge:
    """Build an FCBridge wired to the fake master (same pattern as
    tests/test_fc_signed_maneuver.py)."""
    bridge = object.__new__(FCBridge)
    bridge.master = FakeMaster(msg)
    bridge.last_heartbeat = 0.0
    bridge.fc_authority = True
    return bridge


def _flags() -> dict:
    return {"sitl_only": SITL_ONLY, "flight_claim": FLIGHT_CLAIM}


@dataclass
class SitlHarness:
    aircraft_id: str = "CY-01"
    line: str = "dark_tandem"
    keystore: KeyStore = field(default_factory=KeyStore)
    bridge: FCBridge = field(default_factory=make_bridge)
    drums: list = field(
        default_factory=lambda: [DrumBrain(drum_id=1), DrumBrain(drum_id=2)]
    )
    energy: EnergyIntelligence = field(default_factory=EnergyIntelligence)
    _nonce_seq: int = 0
    _cmd_seq: int = 0

    # -- signed-command flow -------------------------------------------------
    def _next_ids(self) -> tuple[str, str]:
        self._nonce_seq += 1
        self._cmd_seq += 1
        return f"t7-cmd-{self._cmd_seq}", f"t7-nonce-{self._nonce_seq}"

    def signed_dispatch(self, maneuver: str, state: dict,
                        direction: str = "auto") -> dict:
        """Sign -> verify -> bridge. Mirrors the T7 gate test flow."""
        cmd_id, nonce = self._next_ids()
        cmd = sign_command(
            self.keystore, cmd_id, self.aircraft_id,
            {"maneuver": maneuver}, nonce=nonce,
        )
        ok, reason = verify_command(self.keystore, cmd)
        if not ok:
            return {**_flags(), "maneuver": maneuver, "sent": False,
                    "stage": "verify", "reason": reason}
        req = ManeuverRequest(maneuver=maneuver, direction=direction,
                              requested_by="sitl_harness", reason="t7_rehearsal")
        out = self.bridge.send_maneuver(req, state)
        return {**_flags(), "maneuver": maneuver,
                "command_id": cmd_id, "verify": reason, **out}

    # -- local actuator step ---------------------------------------------------
    def actuator_step(self, maneuver: str) -> dict:
        """Run DrumBrain.execute_step for both drums using the coordinated
        request for this maneuver; report LOCAL command latency only."""
        prim_req = ManeuverRequest(maneuver=maneuver, requested_by="sitl_harness")
        coord = coordinated_request(prim_req)
        vanes = coord.get("vanes", [0.0, 0.0])
        # Differential thrust proxy within the 7.5 N·m bench gate.
        thrust_nm = abs(coord.get("drum_differential", 0.0)) * 7.5
        latencies_us: list[int] = []
        for drum, vane in zip(self.drums, vanes):
            latencies_us.append(drum.execute_step(vane_deg=vane,
                                                  thrust_nm=thrust_nm))
        max_ms = max(latencies_us) / 1000.0 if latencies_us else 0.0
        return {
            **_flags(),
            "maneuver": maneuver,
            "actuator_latency_us": latencies_us,
            "actuator_command_latency_ms": round(max_ms, 4),
            "actuator_latency_under_10ms": max_ms < ACTUATOR_LATENCY_BUDGET_MS,
            "latency_scope": "local_actuator_esc_command_only",
            "body_rotation_claim_ms": None,
        }

    # -- one maneuver rehearsal ------------------------------------------------
    def rehearse_maneuver(self, maneuver: str, state: dict,
                          direction: str = "auto") -> dict:
        prim = LIBRARY.get(maneuver)
        req = ManeuverRequest(maneuver=maneuver, direction=direction,
                              requested_by="sitl_harness")
        verdict = check_maneuver(req, state)
        dispatch = self.signed_dispatch(maneuver, state, direction=direction)
        step = self.actuator_step(maneuver) if verdict.accepted else None
        return {
            **_flags(),
            "maneuver": maneuver,
            "primitive": None if prim is None else {
                "duration_ms_commanded": prim.duration_ms,
                "heading_delta_deg_commanded_sitl": prim.heading_delta_deg,
                "altitude_loss_m_modelled": prim.altitude_loss_m,
                "min_energy_pct": prim.min_energy_pct,
                "min_airspeed_mps": prim.min_airspeed_mps,
            },
            "envelope": {
                "accepted": verdict.accepted,
                "reason": verdict.reason,
                "margin": verdict.envelope_margin,
            },
            "dispatch": dispatch,
            "actuator_step": step,
            "passed": bool(verdict.accepted and dispatch.get("sent")
                           and step is not None
                           and step["actuator_latency_under_10ms"]),
        }

    # -- security negatives (same checks as the T7 gate test) ------------------
    def security_checks(self) -> dict:
        results: dict = {}
        # Replay: second verify of the same nonce must be rejected.
        ks = KeyStore()
        cmd = sign_command(ks, "t7-sec-1", self.aircraft_id,
                           {"maneuver": "hold"}, nonce="t7-sec-nonce-1")
        ok1, _ = verify_command(ks, cmd)
        ok2, reason2 = verify_command(ks, cmd)
        results["replay_rejected"] = bool(ok1 and not ok2
                                          and reason2 == "replayed_nonce")
        # Forgery: tampering after signing must be rejected.
        ks2 = KeyStore()
        cmd2 = sign_command(ks2, "t7-sec-2", self.aircraft_id,
                            {"maneuver": "hold"}, nonce="t7-sec-nonce-2")
        cmd2["payload"] = {"maneuver": "return"}
        ok3, reason3 = verify_command(ks2, cmd2)
        results["forgery_rejected"] = bool(not ok3 and reason3 == "bad_signature")
        # Hold routing: hold must go to LOITER mode, never attitude target.
        bridge = make_bridge()
        req = ManeuverRequest(maneuver="hold", requested_by="sitl_harness")
        out = bridge.send_maneuver(req, {"energy_pct": 80.0, "airspeed_mps": 0.0})
        results["hold_routes_to_loiter"] = bool(
            out.get("sent") is True and out.get("mode") == "LOITER"
            and bridge.master.mav.mode_calls
            and bridge.master.mav.attitude_calls == [])
        return {**_flags(), **results,
                "passed": all(results.values())}

    # -- telemetry wall-clock check --------------------------------------------
    def telemetry_check(self) -> dict:
        msg = SimpleNamespace(
            get_type=lambda: "GLOBAL_POSITION_INT",
            time_boot_ms=123456, lat=279500000, lon=-824500000,
            alt=30000, vx=100, vy=0, vz=0)
        bridge = make_bridge(msg)
        before = datetime.now(timezone.utc)
        t = bridge.read_telemetry(self.aircraft_id, self.line)
        after = datetime.now(timezone.utc)
        ok = bool(t is not None and isinstance(t.ts, datetime)
                  and before <= t.ts <= after and t.time_boot_ms == 123456)
        return {**_flags(), "telemetry_wall_clock_ok": ok, "passed": ok}

    # -- full T7 sequence ---------------------------------------------------------
    def run_t7(self, state: dict | None = None) -> dict:
        state = state or {"energy_pct": 85.0, "airspeed_mps": 12.0}
        sequence = ["hold", "snap_turn_45", "snap_turn_90", "reversal_180",
                    "drop_profile", "jink_left", "jink_right", "return"]
        t0 = time.perf_counter()
        steps = [self.rehearse_maneuver(m, state) for m in sequence]
        # Negative envelope case: reversal on low energy must be refused.
        low = self.rehearse_maneuver(
            "reversal_180", {"energy_pct": 10.0, "airspeed_mps": 12.0})
        negative_ok = bool(not low["envelope"]["accepted"]
                           and low["envelope"]["reason"] == "insufficient_energy"
                           and not low["dispatch"].get("sent"))
        security = self.security_checks()
        telemetry = self.telemetry_check()
        wall_ms = round((time.perf_counter() - t0) * 1000.0, 3)
        passed = bool(all(s["passed"] for s in steps) and negative_ok
                      and security["passed"] and telemetry["passed"])
        return {
            **_flags(),
            "test_id": "T7",
            "kind": "sitl_rehearsal",
            "aircraft_id": self.aircraft_id,
            "line": self.line,
            "generated_at": datetime.now(timezone.utc).isoformat(),
            "state_used": state,
            "steps": steps,
            "negative_envelope_check": {
                **_flags(), "maneuver": "reversal_180",
                "expected": "insufficient_energy_refusal",
                "result": low["envelope"], "passed": negative_ok,
            },
            "security_checks": security,
            "telemetry_check": telemetry,
            "latency_claim": {
                "scope": "local_actuator_esc_command_only",
                "budget_ms": ACTUATOR_LATENCY_BUDGET_MS,
                "body_rotation_claimed": False,
            },
            "harness_wall_time_ms": wall_ms,
            "passed": passed,
        }
