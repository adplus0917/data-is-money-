# halcyon/signature.py
from __future__ import annotations
from halcyon.models import SignatureBudget
from halcyon.config import LINE_ORDER

LINE_PROFILES: dict[str, dict[str, float]] = {
    "scout_flat":     dict(shape=0.99, coating=0.95, acoustic=0.98, thermal=0.90, visual=0.95, rf=0.92, behavior=0.90),
    "dark_tandem":    dict(shape=0.95, coating=0.90, acoustic=0.92, thermal=0.92, visual=0.92, rf=0.90, behavior=0.88),
    "dark_side_fans": dict(shape=0.92, coating=0.88, acoustic=0.90, thermal=0.90, visual=0.90, rf=0.88, behavior=0.95),
    "long_watch":     dict(shape=0.90, coating=0.88, acoustic=0.88, thermal=0.90, visual=0.88, rf=0.90, behavior=0.92),
    "dart":           dict(shape=0.93, coating=0.90, acoustic=0.85, thermal=0.88, visual=0.90, rf=0.92, behavior=0.94),
    "ghost":          dict(shape=0.99, coating=0.99, acoustic=0.96, thermal=0.96, visual=0.97, rf=0.97, behavior=0.99),
}

def mission_budget(line: str, mission: dict) -> SignatureBudget:
    if line not in LINE_ORDER:
        raise ValueError(line)
    base = LINE_PROFILES[line].copy()
    base["behavior"] = min(1.0, base["behavior"] + mission.get("unpredictability_bonus", 0.0))
    notes = [f"line={line}", f"mission={mission.get('id', 'unnamed')}"]
    if mission.get("coating_available", False):
        notes.append("coating_layer_active")
    else:
        base["coating"] *= 0.85
        notes.append("coating_layer_absent_penalty")
    return SignatureBudget(line=line, notes=notes, **base)
