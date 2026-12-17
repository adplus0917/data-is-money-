# tests/test_proposal_routing.py
import pytest
from halcyon.persistence import HubStore
from halcyon.proposal_registry import ProposalRegistry

def test_proposal_starts_at_proposal_stage_and_requires_human(tmp_path):
    store = HubStore(str(tmp_path / "p.db"))
    reg = ProposalRegistry(store)
    p = reg.create("energy_learning", {"hover_delta_w": 45.0, "cruise_delta_w": 12.0})
    assert p.stage == "proposal"
    assert p.requires_human_signoff is True

def test_advance_requires_human_actor(tmp_path):
    store = HubStore(str(tmp_path / "p.db"))
    reg = ProposalRegistry(store)
    p = reg.create("energy_learning", {"hover_delta_w": 45.0})
    with pytest.raises(PermissionError):
        reg.advance(p.proposal_id, "engineer_review", actor="")
    ok = reg.advance(p.proposal_id, "engineer_review", actor="engineer_01")
    assert ok.stage == "engineer_review"

def test_cannot_skip_stages(tmp_path):
    store = HubStore(str(tmp_path / "p.db"))
    reg = ProposalRegistry(store)
    p = reg.create("energy_learning", {"hover_delta_w": 45.0})
    with pytest.raises(RuntimeError):
        reg.advance(p.proposal_id, "fleet", actor="engineer_01")  # skip

def test_health_gate_requires_evidence(tmp_path):
    store = HubStore(str(tmp_path / "p.db"))
    reg = ProposalRegistry(store)
    p = reg.create("energy_learning", {"hover_delta_w": 45.0})
    reg.advance(p.proposal_id, "engineer_review", actor="engineer_01")
    reg.advance(p.proposal_id, "signed_release", actor="release_mgr")
    reg.advance(p.proposal_id, "canary_aircraft", actor="ops")
    # health_gate without evidence must fail
    with pytest.raises(PermissionError):
        reg.advance(p.proposal_id, "health_gate", actor="ops")
    # with evidence, it passes
    ok = reg.advance(p.proposal_id, "health_gate", actor="ops",
                     health_evidence={"canary_health_ok": True, "rollback_ready": True})
    assert ok.stage == "health_gate"

def test_full_path_to_fleet_and_reject_path(tmp_path):
    store = HubStore(str(tmp_path / "p.db"))
    reg = ProposalRegistry(store)
    p = reg.create("energy_learning", {"hover_delta_w": 45.0})
    for stage, actor in [
        ("engineer_review", "e1"), ("signed_release", "rm"),
        ("canary_aircraft", "ops"),
    ]:
        reg.advance(p.proposal_id, stage, actor=actor)
    reg.advance(p.proposal_id, "health_gate", actor="ops",
                health_evidence={"canary_health_ok": True, "rollback_ready": True})
    final = reg.advance(p.proposal_id, "fleet", actor="ops")
    assert final.stage == "fleet"

    p2 = reg.create("energy_learning", {"hover_delta_w": -10.0})
    rej = reg.reject(p2.proposal_id, actor="engineer_01", reason="delta too small")
    assert rej.stage == "rejected"
