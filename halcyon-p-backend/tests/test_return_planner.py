# tests/test_return_planner.py (fix #2 & #3 applied)
import pytest
from halcyon.return_planner import plan_return
from halcyon.energy import EnergyIntelligence

def test_reserve_rule_never_violated():
    e = EnergyIntelligence()
    opts, best = plan_return({"energy_wh": 400.0, "energy_to_home_wh": 100.0,
                              "threat_penalty": 0.1})
    assert best.feasible
    assert best.energy_cost_wh * 1.3 + e.landing_reserve_wh <= 400.0

def test_no_feasible_raises():
    with pytest.raises(RuntimeError):
        plan_return({"energy_wh": 5.0, "energy_to_home_wh": 200.0,
                     "threat_penalty": 0.1})
