# halcyon/drum_brain.py — millisecond execution contract
from __future__ import annotations
import time
from dataclasses import dataclass
from halcyon.models import DrumHealth, SensorHealth

@dataclass
class DrumBrain:
    drum_id: int
    vane_deg: float = 0.0
    thrust_nm: float = 0.0
    rpm: float = 0.0
    last_cmd_us: int = 0

    def execute_step(self, vane_deg: float, thrust_nm: float,
                     limit_deg: float = 35.0, bench_gate_nm: float = 7.5) -> int:
        """Local execution — returns latency in microseconds."""
        t0 = time.perf_counter_ns()
        self.vane_deg = max(-limit_deg, min(limit_deg, vane_deg))
        self.thrust_nm = max(-bench_gate_nm, min(bench_gate_nm, thrust_nm))
        self.last_cmd_us = (time.perf_counter_ns() - t0) // 1000
        return self.last_cmd_us

    def health(self, vibration: float, temp_c: float, power_w: float,
               commanded_rpm: float = 0.0, report_age_s: float = 0.0) -> DrumHealth:
        if report_age_s > 0.5:
            status = SensorHealth.STALE
        elif vibration > 0.8 or temp_c > 95.0 or power_w > 900.0:
            status = SensorHealth.DEGRADED
        elif commanded_rpm > 500.0 and self.rpm < 50.0:
            status = SensorHealth.FAILED
        else:
            status = SensorHealth.HEALTHY
        return DrumHealth(
            drum_id=self.drum_id, rpm=self.rpm, vibration=vibration,
            temp_c=temp_c, vane_deg=self.vane_deg,
            power_draw_w=power_w, health=status,
        )

    def apply_vane(self, deg: float, limit_deg: float = 35.0) -> float:
        self.vane_deg = max(-limit_deg, min(limit_deg, deg))
        return self.vane_deg

    def apply_thrust(self, nm: float, bench_gate_nm: float = 7.5) -> float:
        self.thrust_nm = max(-bench_gate_nm, min(bench_gate_nm, nm))
        return self.thrust_nm
