# halcyon/energy.py
from __future__ import annotations
from dataclasses import dataclass

@dataclass
class EnergyIntelligence:
    fuel_cell_peak_w: float = 3600.0
    fuel_cell_efficient_band_w: tuple[float, float] = (2400.0, 3200.0)
    buffer_battery_wh: float = 420.0
    hover_power_w: float = 3150.0
    cruise_power_w: float = 2600.0
    climb_power_w: float = 3500.0
    landing_reserve_wh: float = 180.0
    learned_hover_w: float = 3150.0
    learned_cruise_w: float = 2600.0

    def fuel_cell_setpoint(self, demanded_w: float) -> float:
        lo, hi = self.fuel_cell_efficient_band_w
        return max(lo, min(hi, min(demanded_w, self.fuel_cell_peak_w)))

    def thermal_derate(self, temp_c: float) -> float:
        if temp_c <= 65.0:
            return 1.0
        if temp_c >= 95.0:
            return 0.6
        return 1.0 - (temp_c - 65.0) / 30.0 * 0.4

    def reserve_wh(self, energy_to_home_wh: float) -> float:
        return energy_to_home_wh * 1.3 + self.landing_reserve_wh

    def endurance_hours(self, usable_wh: float, cruise_w: float | None = None) -> float:
        return usable_wh / (cruise_w or self.learned_cruise_w)

    def update_learned(self, predicted_w: float, actual_w: float) -> dict:
        return {"proposal": "update_learned_power",
                "predicted_w": predicted_w, "actual_w": actual_w,
                "requires_human_signoff": True}

    def readout_proposals(self, readouts: list) -> dict:
        """Fix #3 — the EnergyReadout learning contract (models.EnergyReadout).

        A readout teaches only when it carries BOTH the prediction made
        before the flight and the measured actual. Readouts with actuals
        alone (the 973 legacy files) are counted as starved so the gap is
        visible, and never produce a proposal. Every proposal still
        requires human sign-off; nothing self-applies.
        """
        proposals, starved = [], 0
        for r in readouts:
            if r.predicted_avg_kw is None:
                starved += 1
                continue
            proposals.append({
                "proposal": "update_learned_power",
                "flight_id": r.flight_id,
                "aircraft_id": r.aircraft_id,
                "maneuver": r.maneuver,
                "predicted_w": r.predicted_avg_kw * 1000.0,
                "actual_w": r.actual_avg_kw * 1000.0,
                "delta_pct": round(
                    (r.actual_avg_kw - r.predicted_avg_kw)
                    / r.predicted_avg_kw * 100.0, 2),
                "requires_human_signoff": True,
            })
        return {"proposals": proposals, "starved_readouts": starved,
                "total_readouts": len(readouts)}

@dataclass
class EnergyReadout:
    """Contract for the 973 readout files — both predicted AND actual required."""
    flight_id: str
    predicted_hover_w: float
    actual_hover_w: float
    predicted_cruise_w: float
    actual_cruise_w: float
    fuel_cell_setpoint_w: float
    buffer_battery_wh_used: float

def propose_learning(readout: EnergyReadout, current: EnergyIntelligence) -> dict:
    """Raises if predicted or actual is missing — no proposal from starved data."""
    if (readout.predicted_hover_w is None or readout.actual_hover_w is None or
        readout.predicted_cruise_w is None or readout.actual_cruise_w is None):
        raise ValueError("readout missing predicted or actual — learning starved")
    hover_delta = readout.actual_hover_w - readout.predicted_hover_w
    cruise_delta = readout.actual_cruise_w - readout.predicted_cruise_w
    return {
        "proposal": "update_learned_power",
        "hover_delta_w": hover_delta,
        "cruise_delta_w": cruise_delta,
        "new_hover_w": current.learned_hover_w + hover_delta,
        "new_cruise_w": current.learned_cruise_w + cruise_delta,
        "requires_human_signoff": True,
        "evidence": readout.__dict__,
    }
