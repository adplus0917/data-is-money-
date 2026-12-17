# tests/test_signature_budget.py
from halcyon.signature import mission_budget

def test_ghost_outranks_scout_on_coating():
    g = mission_budget("ghost", {"id": "m1", "coating_available": True})
    s = mission_budget("scout_flat", {"id": "m1", "coating_available": True})
    assert g.coating >= s.coating and g.behavior >= s.behavior

def test_missing_coating_penalized():
    b = mission_budget("dark_tandem", {"id": "m2", "coating_available": False})
    assert "coating_layer_absent_penalty" in b.notes and b.coating < 0.9
