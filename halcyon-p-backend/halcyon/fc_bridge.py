# halcyon/fc_bridge.py
from __future__ import annotations
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pymavlink import mavutil
from halcyon.models import Telemetry, DrumHealth, SensorHealth, ManeuverRequest
from halcyon.maneuver_library import check_maneuver, coordinated_request

AP_MODE = {
    "hold":   mavutil.mavlink.COPTER_MODE_LOITER,
    "return": mavutil.mavlink.COPTER_MODE_RTL,
}

@dataclass
class FCBridge:
    conn_str: str = "udp:127.0.0.1:14550"
    master: mavutil.mavfile = field(init=False)
    last_heartbeat: float = 0.0
    fc_authority: bool = True
    _gps_fix_type: int = 3

    def connect(self) -> None:
        self.master = mavutil.mavlink_connection(self.conn_str)
        self.master.wait_heartbeat(timeout=10)
        self.last_heartbeat = time.time()

    def read_telemetry(self, aircraft_id: str, line: str) -> Telemetry | None:
        msg = self.master.recv_match(
            type=["HEARTBEAT", "GLOBAL_POSITION_INT", "GPS_RAW_INT"],
            blocking=False)
        if msg is None:
            return None
        if msg.get_type() == "HEARTBEAT":
            self.last_heartbeat = time.time()
            return None
        if msg.get_type() == "GPS_RAW_INT":
            self._gps_fix_type = msg.fix_type
            return None
        if msg.get_type() == "GLOBAL_POSITION_INT":
            # MERGE NOTE: gps_quality derives from the last GPS fix type
            # (package version); time_boot_ms stays as FC-internal
            # metadata only (pre-package fix #1, covered by tests).
            fix = getattr(self, "_gps_fix_type", 3)
            gps_quality = min(1.0, fix / 3.0) if fix >= 3 else 0.0
            return Telemetry(
                aircraft_id=aircraft_id, line=line,
                # Fix #1: hub wall clock at receipt — never convert
                # time_boot_ms into a calendar date (it lands in 1970 and
                # poisons the evidence chain).
                ts=datetime.now(timezone.utc),   # hub wall clock on receipt
                time_boot_ms=getattr(msg, "time_boot_ms", None),
                lat=msg.lat / 1e7, lon=msg.lon / 1e7,
                alt_m=msg.alt / 1000.0,
                v_north=msg.vx / 100.0, v_east=msg.vy / 100.0, v_down=msg.vz / 100.0,
                airspeed_mps=0.0, gps_quality=gps_quality,
                h2_state_pct=100.0, buffer_battery_pct=100.0,
                fuel_cell_power_w=0.0,
                drum_health=[
                    DrumHealth(drum_id=1, rpm=0, vibration=0, temp_c=0,
                               vane_deg=0, power_draw_w=0),
                    DrumHealth(drum_id=2, rpm=0, vibration=0, temp_c=0,
                               vane_deg=0, power_draw_w=0)],
                link_quality={"primary": 0.9},
                sensor_health={"gps": SensorHealth.HEALTHY},
            )
        return None

    def send_maneuver(self, req: ManeuverRequest, state: dict) -> dict:
        verdict = check_maneuver(req, state)
        if not verdict.accepted:
            return {"sent": False, "reason": verdict.reason}
        fc_req = coordinated_request(req)
        if req.maneuver == "hold":
            # Fix #2: hold routes explicitly through Loiter mode — it must
            # never fall through to the attitude-target path.
            self.master.mav.set_mode_send(
                self.master.target_system,
                mavutil.mavlink.MAV_MODE_FLAG_CUSTOM_MODE_ENABLED,
                AP_MODE["hold"])
            return {"sent": True, "mode": "LOITER", "fc_may_refuse": True}
        if req.maneuver == "return":
            self.master.mav.set_mode_send(
                self.master.target_system,
                mavutil.mavlink.MAV_MODE_FLAG_CUSTOM_MODE_ENABLED,
                AP_MODE["return"])
            return {"sent": True, "mode": "RTL", "fc_may_refuse": True}
        yaw_rate = 0.0
        if req.maneuver == "snap_turn_90":
            yaw_rate = 1.5 if req.direction in ("right", "auto") else -1.5
        self.master.mav.set_attitude_target_send(
            int(time.time() * 1000),
            self.master.target_system, self.master.target_component,
            0b00000111, [1.0, 0.0, 0.0, 0.0], 0.0, 0.0, yaw_rate, 0.5)
        return {"sent": True, "fc_request": fc_req, "fc_may_refuse": True}

    def heartbeat_ok(self, timeout_s: float = 2.0) -> bool:
        return (time.time() - self.last_heartbeat) < timeout_s
