# tests/test_fc_signed_maneuver.py — T7 gate: signed commands + FC bridge paths
from __future__ import annotations
from datetime import datetime, timezone
from types import SimpleNamespace

from pymavlink import mavutil

from halcyon.crypto import KeyStore, sign_command, verify_command
from halcyon.fc_bridge import FCBridge, AP_MODE
from halcyon.models import ManeuverRequest


class FakeMAV:
    def __init__(self):
        self.mode_calls = []
        self.attitude_calls = []

    def set_mode_send(self, target_system, mode_flag, custom_mode):
        self.mode_calls.append((target_system, mode_flag, custom_mode))

    def set_attitude_target_send(self, *args):
        self.attitude_calls.append(args)


class FakeMaster:
    def __init__(self, msg=None):
        self.mav = FakeMAV()
        self.target_system = 1
        self.target_component = 1
        self._msg = msg

    def recv_match(self, type=None, blocking=False, timeout=None):
        return self._msg


def make_bridge(msg=None) -> FCBridge:
    bridge = object.__new__(FCBridge)
    bridge.master = FakeMaster(msg)
    bridge.last_heartbeat = 0.0
    bridge.fc_authority = True
    return bridge


def test_signed_command_roundtrip_and_replay():
    ks = KeyStore()
    cmd = sign_command(ks, "cmd-1", "CY-01", {"maneuver": "hold"}, nonce="n-1")
    ok, reason = verify_command(ks, cmd)
    assert ok and reason == "ok"
    # same nonce again = replay, rejected
    ok2, reason2 = verify_command(ks, cmd)
    assert not ok2 and reason2 == "replayed_nonce"


def test_forged_signature_rejected():
    ks = KeyStore()
    cmd = sign_command(ks, "cmd-2", "CY-01", {"maneuver": "hold"}, nonce="n-2")
    cmd["payload"] = {"maneuver": "return"}  # tamper after signing
    ok, reason = verify_command(ks, cmd)
    assert not ok and reason == "bad_signature"


def test_hold_routes_to_loiter_not_attitude():
    bridge = make_bridge()
    req = ManeuverRequest(maneuver="hold", requested_by="operator", reason="t7_test")
    out = bridge.send_maneuver(req, {"energy_pct": 80.0, "airspeed_mps": 0.0})
    assert out["sent"] is True and out["mode"] == "LOITER"
    assert bridge.master.mav.mode_calls, "hold must send a mode change"
    _, _, custom_mode = bridge.master.mav.mode_calls[0]
    assert custom_mode == AP_MODE["hold"] == mavutil.mavlink.COPTER_MODE_LOITER
    assert bridge.master.mav.attitude_calls == [], \
        "hold must never fall through to the attitude-target path"


def test_telemetry_timestamp_is_hub_wall_clock():
    msg = SimpleNamespace(
        get_type=lambda: "GLOBAL_POSITION_INT",
        time_boot_ms=123456, lat=279500000, lon=-824500000,
        alt=30000, vx=100, vy=0, vz=0)
    bridge = make_bridge(msg)
    before = datetime.now(timezone.utc)
    t = bridge.read_telemetry("CY-01", "dark_tandem")
    after = datetime.now(timezone.utc)
    assert t is not None
    assert isinstance(t.ts, datetime), "ts must be a datetime, never a float"
    assert before <= t.ts <= after, "ts is the hub wall clock at receipt"
    assert t.ts.year > 2000, "time_boot_ms must never become a 1970 date"
    assert t.time_boot_ms == 123456, "boot ms kept only as metadata"
