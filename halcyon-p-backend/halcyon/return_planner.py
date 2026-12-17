# halcyon/return_planner.py
from __future__ import annotations
from halcyon.models import ReturnOption
from halcyon.energy import EnergyIntelligence

def _reserve_wh(energy_to_home_wh: float) -> float:
    return EnergyIntelligence().reserve_wh(energy_to_home_wh)

def plan_return(state: dict) -> tuple[list[ReturnOption], ReturnOption]:
    home_wh = state["energy_to_home_wh"]
    energy_wh = state["energy_wh"]
    threat = state.get("threat_penalty", 0.0)
    rally_wh = state.get("energy_to_rally_wh", home_wh * 1.2)

    options: list[ReturnOption] = []

    def add(name, cost, penalty, feasible, reason):
        score = 100.0 - cost * 0.5 - penalty * 40.0 - (0 if feasible else 1000)
        options.append(ReturnOption(name=name, score=score, energy_cost_wh=cost,
                                    threat_penalty=penalty, feasible=feasible, reason=reason))

    add("direct", home_wh, threat, energy_wh >= _reserve_wh(home_wh),
        "reserve_ok" if energy_wh >= _reserve_wh(home_wh) else "reserve_violated")
    add("retrace", home_wh * 1.15, threat * 1.1,
        energy_wh >= _reserve_wh(home_wh * 1.15), "reserve_checked")
    add("climb_then_direct", home_wh * 1.25, threat * 0.7,
        energy_wh >= _reserve_wh(home_wh * 1.25), "reserve_checked")
    add("rally_point", rally_wh, threat * 0.5,
        energy_wh >= _reserve_wh(rally_wh), "reserve_checked")
    add("land_here", 0.0, 0.4, energy_wh > EnergyIntelligence().landing_reserve_wh, "local_landing")

    feasible = [o for o in options if o.feasible]
    if not feasible:
        raise RuntimeError("no feasible return option — emergency latch required")
    best = max(feasible, key=lambda o: o.score)
    return options, best
