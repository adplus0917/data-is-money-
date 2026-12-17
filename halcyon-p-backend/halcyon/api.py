# halcyon/api.py
from __future__ import annotations
import os
import uuid
from dataclasses import asdict
from fastapi import FastAPI, HTTPException
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from halcyon.models import Telemetry, SignedCommand, ManeuverRequest, Severity
from halcyon.crypto import KeyStore, sign_command, verify_command
from halcyon.aircraft_brain import AircraftBrain
from halcyon.fleet_hub import FleetHub
from halcyon.fc_bridge import FCBridge
from halcyon.config import AircraftConfig, LINE_ORDER
from halcyon.persistence import HubStore
from halcyon.proposal_registry import ProposalRegistry
from halcyon.return_planner import plan_return
from halcyon.milestones import status_report, next_open_gate
from halcyon.sim_ingest import SimIngest, push_proposals as _push_sim_proposals

app = FastAPI(title="Halcyon-P Smart Hub API", version="0.2.0")

# THE WIRE: Website -> API -> FleetHub -> HubStore (SQLite) — no temporary
# copy. The store is created once (HALCYON_HUB_DB overrides the path so
# tests never touch the real hub db); FleetHub loads fleet, evidence tip
# and attack patterns back out of it on boot; registrations are written
# through it in register_aircraft and _restore_state() rebuilds the
# runtime registry from it, so a hub restart loses nothing.
store = HubStore(os.environ.get("HALCYON_HUB_DB", "halcyon_hub.db"))
STORE = store
hub = FleetHub(site_id="site-001", store=store)
registry = ProposalRegistry(hub.store)
sim_ingest = SimIngest(hub.store, registry)
keystore = KeyStore()
brains: dict[str, AircraftBrain] = {}
fc_bridges: dict[str, FCBridge] = {}
configs: dict[str, AircraftConfig] = {}

def _restore_state() -> None:
    """Rebuild the in-memory runtime objects from the HubStore.

    Brains/bridges/configs are runtime objects; the store holds the
    registration facts (line + weight) they are constructed from. Fleet
    telemetry is loaded by FleetHub itself from the store on init.
    """
    for aid, payload in store.load_registrations().items():
        line = payload.get("line")
        if line not in LINE_ORDER:
            continue
        configs[aid] = AircraftConfig(line=line,
                                      weight_kg=payload.get("weight_kg", 20.0))
        brains[aid] = AircraftBrain(aircraft_id=aid, line=line)
        fc_bridges[aid] = FCBridge()
    for aid, t in store.load_fleet().items():
        hub.fleet[aid] = t

_restore_state()

class RegisterAircraft(BaseModel):
    aircraft_id: str
    line: str
    weight_kg: float = 20.0

class CommandRequest(BaseModel):
    aircraft_id: str
    payload: dict

class ManeuverBody(BaseModel):
    maneuver: str
    direction: str = "auto"
    urgency: float = 1.0

class AdvanceBody(BaseModel):
    to_stage: str
    actor: str
    note: str = ""
    health_evidence: dict | None = None

@app.post("/aircraft/register")
def register_aircraft(body: RegisterAircraft):
    if body.line not in LINE_ORDER:
        raise HTTPException(400, f"unknown line {body.line}")
    cfg = AircraftConfig(line=body.line, weight_kg=body.weight_kg)
    try:
        cfg.validate()
    except ValueError as e:
        raise HTTPException(400, str(e))
    configs[body.aircraft_id] = cfg
    brains[body.aircraft_id] = AircraftBrain(aircraft_id=body.aircraft_id, line=body.line)
    fc_bridges[body.aircraft_id] = FCBridge()
    store.save_registration(body.aircraft_id,
                            {"line": body.line, "weight_kg": body.weight_kg})
    return {"registered": body.aircraft_id, "line": body.line}

@app.post("/telemetry/{aircraft_id}")
def ingest_telemetry(aircraft_id: str, t: Telemetry):
    if aircraft_id not in brains:
        raise HTTPException(404, "aircraft not registered")
    hub.ingest(t)                                    # persists to store
    result = brains[aircraft_id].loop(t)
    hub.write_evidence({"aircraft": aircraft_id, "result": result})
    return {"aircraft_id": aircraft_id, **result}

@app.post("/command/{aircraft_id}")
def send_command(aircraft_id: str, body: CommandRequest):
    if aircraft_id not in brains:
        raise HTTPException(404, "aircraft not registered")
    cmd = sign_command(keystore, str(uuid.uuid4()), aircraft_id,
                       body.payload, str(uuid.uuid4()))
    return {"signed_command": cmd}

@app.post("/maneuver/{aircraft_id}")
def request_maneuver(aircraft_id: str, body: ManeuverBody):
    if aircraft_id not in fc_bridges:
        raise HTTPException(404, "aircraft not registered")
    req = ManeuverRequest(maneuver=body.maneuver, direction=body.direction,
                          urgency=body.urgency, requested_by="hub")
    t = hub.fleet.get(aircraft_id)
    if t is None:
        raise HTTPException(409, "no telemetry yet for aircraft")
    state = {"energy_pct": t.h2_state_pct, "airspeed_mps": t.airspeed_mps}
    return fc_bridges[aircraft_id].send_maneuver(req, state)

@app.get("/fleet")
def fleet_state():
    # reads from hub.fleet — which was loaded from the store on boot
    return {"site": hub.site_id,
            "fleet_size": len(hub.fleet),
            "aircraft": list(hub.fleet.keys()),
            "online": hub.online,
            "warnings": list(hub.attack_patterns.keys()),
            "attack_patterns": {k: len(v) for k, v in hub.attack_patterns.items()},
            "evidence_tip": hub._last_hash}

@app.get("/fleet/{aircraft_id}/return")
def return_options(aircraft_id: str):
    t = hub.fleet.get(aircraft_id)
    if t is None:
        raise HTTPException(404, "no telemetry")
    opts, best = plan_return({
        "energy_wh": t.buffer_battery_pct * 4.2,
        "energy_to_home_wh": 900.0,
        "threat_penalty": 0.2,
    })
    return {"options": [o.model_dump() for o in opts],
            "best": best.model_dump()}

@app.get("/simulations")
def simulations():
    sims = store.load_simulations()
    by_type: dict[str, int] = {}
    for rec in sims.values():
        by_type[rec["scenario_type"]] = by_type.get(rec["scenario_type"], 0) + 1
    return {"total": len(sims), "label": "SIMULATION",
            "by_scenario_type": by_type,
            "flights": [sims[fid] for fid in sorted(sims)]}

@app.get("/simulations/{flight_id}")
def simulation(flight_id: str):
    rec = store.load_simulations().get(flight_id)
    if rec is None:
        raise HTTPException(404, "simulation not ingested")
    return rec

# ----------------------------------------------------------------------
# Sim feedback loop — structured SITL ingest (SimIngest contract)
# ----------------------------------------------------------------------

@app.post("/sim/ingest")
def sim_ingest_directory(path: str):
    return sim_ingest.ingest_directory(path)

@app.get("/sim/summary")
def sim_summary():
    return sim_ingest.summary()

@app.get("/sim/proposals")
def sim_proposals():
    return {"proposals": sim_ingest.build_learning_proposals(),
            "requires_human_signoff": True}

@app.post("/sim/push-proposals")
def sim_push_proposals():
    return _push_sim_proposals(hub.store, registry)

# ----------------------------------------------------------------------
# Proposal gate — sim learning travels the same discipline as every
# other hub change: proposal -> engineer_review -> signed_release ->
# canary_aircraft -> health_gate -> fleet. Nothing self-applies.
# ----------------------------------------------------------------------

@app.get("/proposals")
def list_proposals(stage: str | None = None):
    if stage:
        return {"stage": stage,
                "proposals": [asdict(p) for p in registry.list_by_stage(stage)]}
    return {"proposals": [asdict(p) for p in registry.list_all()]}

@app.post("/proposals/{proposal_id}/advance")
def advance_proposal(proposal_id: str, body: AdvanceBody):
    try:
        entry = registry.advance(proposal_id, body.to_stage, body.actor,
                                 note=body.note, health_evidence=body.health_evidence)
        return asdict(entry)
    except (KeyError, RuntimeError, PermissionError, ValueError) as e:
        raise HTTPException(400, str(e))

@app.post("/proposals/{proposal_id}/reject")
def reject_proposal(proposal_id: str, actor: str, reason: str):
    try:
        entry = registry.reject(proposal_id, actor, reason)
        return asdict(entry)
    except KeyError:
        raise HTTPException(404, "proposal not found")

@app.get("/milestones")
def milestones():
    return {"status": status_report(), "next": next_open_gate()}

@app.post("/hub/disconnect-drill")
def disconnect_drill():
    return hub.disconnect_test_plan()

@app.get("/health")
def health():
    return {"ok": True, "brains": len(brains), "bridges": len(fc_bridges),
            "store_path": store.path, "fleet_from_store": len(hub.fleet)}

app.mount("/console", StaticFiles(directory="halcyon/static", html=True))
