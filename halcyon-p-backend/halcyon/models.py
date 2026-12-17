# halcyon/models.py
from __future__ import annotations
from datetime import datetime
from enum import Enum
from typing import Literal, Optional
from pydantic import BaseModel, Field

class Severity(str, Enum):
    NOMINAL = "nominal"
    CAUTION = "caution"
    DEGRADED = "degraded"
    EMERGENCY = "emergency"
    LOST_LINK = "lost_link"

class SensorHealth(str, Enum):
    HEALTHY = "healthy"
    STALE = "stale"
    FAILED = "failed"
    MISSING = "missing"
    DEGRADED = "degraded"   # fix #1 applied

class DrumHealth(BaseModel):
    drum_id: int
    rpm: float
    vibration: float
    temp_c: float
    vane_deg: float
    power_draw_w: float
    health: SensorHealth = SensorHealth.HEALTHY

class Telemetry(BaseModel):
    aircraft_id: str
    line: str
    ts: datetime
    # FC-internal metadata only (ms since FC boot) — NEVER a calendar date.
    # The evidence timestamp is `ts`, the hub wall clock at receipt (fix #1).
    time_boot_ms: Optional[int] = None
    lat: float; lon: float; alt_m: float
    v_north: float; v_east: float; v_down: float
    airspeed_mps: float
    gps_quality: float = Field(ge=0.0, le=1.0)
    gps_jump_flag: bool = False
    doppler_velocity_mps: Optional[float] = None
    h2_state_pct: float = Field(ge=0.0, le=100.0)
    buffer_battery_pct: float = Field(ge=0.0, le=100.0)
    fuel_cell_power_w: float
    drum_health: list[DrumHealth]
    link_quality: dict[str, float]
    sensor_health: dict[str, SensorHealth]
    latched_severity: Severity = Severity.NOMINAL

class EnergyReadout(BaseModel):
    """One flight's energy readout — the learning contract (fix #3).

    A readout only teaches when BOTH the prediction made before the flight
    and the measured actual are present. Readouts carrying actuals alone
    (the 973 legacy files) are counted as starved, never silently used.
    """
    flight_id: str
    aircraft_id: str
    ts: datetime
    duration_s: float
    actual_avg_kw: float
    predicted_avg_kw: Optional[float] = None
    maneuver: Optional[str] = None


class SignedCommand(BaseModel):
    command_id: str
    aircraft_id: str
    issued_at: datetime
    nonce: str
    payload: dict
    signature: str

class ManeuverRequest(BaseModel):
    maneuver: Literal["snap_turn_90", "snap_turn_45", "reversal_180", "drop_profile", "jink_left", "jink_right", "hold", "return"]
    direction: Literal["left", "right", "up", "down", "auto"] = "auto"
    urgency: float = Field(default=1.0, ge=0.0, le=1.0)
    requested_by: str
    preconditions_ok: bool = True

class ManeuverVerdict(BaseModel):
    maneuver: str
    accepted: bool
    reason: str
    envelope_margin: dict[str, float]

class ReturnOption(BaseModel):
    name: Literal["direct", "retrace", "climb_then_direct", "rally_point", "land_here"]
    score: float
    energy_cost_wh: float
    threat_penalty: float
    feasible: bool
    reason: str

class SignatureBudget(BaseModel):
    line: str
    shape: float = 1.0
    coating: float = 1.0
    acoustic: float = 1.0
    thermal: float = 1.0
    visual: float = 1.0
    rf: float = 1.0
    behavior: float = 1.0
    notes: list[str] = []

Telemetry.model_rebuild()
