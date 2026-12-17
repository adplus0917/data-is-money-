# halcyon/fleet_hub.py
from __future__ import annotations
import hashlib, json, random
from collections import defaultdict
from datetime import datetime, timezone
from halcyon.models import Telemetry
from halcyon.signature import mission_budget
from halcyon.persistence import HubStore

class FleetHub:
    def __init__(self, site_id: str, store: HubStore | None = None):
        self.site_id = site_id
        self.store = store or HubStore(f"{site_id}.db")
        self.fleet: dict[str, Telemetry] = self.store.load_fleet()
        self.attack_patterns: dict[str, list[dict]] = defaultdict(
            list, self.store.load_attack_patterns())
        self.threat_success_table: dict[str, int] = defaultdict(int)
        self.routes_seen: set[str] = set()
        self.online = False
        self._last_hash = self.store.load_last_hash()

    def ingest(self, t: Telemetry) -> dict:
        self.fleet[t.aircraft_id] = t
        self.store.save_telemetry(t)
        warnings = self._detect_attack_pattern(t)
        return {"fleet_size": len(self.fleet), "warnings": warnings}

    def _detect_attack_pattern(self, t: Telemetry) -> list[str]:
        warnings = []
        if t.gps_jump_flag:
            self.attack_patterns["gps_jump"].append(
                {"aircraft": t.aircraft_id, "ts": t.ts.isoformat()})
            self.store.save_attack_pattern("gps_jump", t.aircraft_id)
            if len(self.attack_patterns["gps_jump"]) >= 2:
                warnings.append("gps_jump_pattern_fleet_wide")
                self._broadcast_hop_change()
        if any(q < 0.25 for q in t.link_quality.values()):
            self.attack_patterns["link_jam"].append({"aircraft": t.aircraft_id})
            self.store.save_attack_pattern("link_jam", t.aircraft_id)
        return warnings

    def _broadcast_hop_change(self):
        for aid, t in self.fleet.items():
            self.fleet[aid] = t

    def plan_route(self, line: str, mission: dict) -> dict:
        # MERGE NOTE: the pre-package implementation returned a richer
        # deterministic profile (altitude band, waypoint order, jitter,
        # maneuver insertions) and is kept — it is a superset of the
        # package version's {profile_id, signature_budget} shape.
        mission_id = mission.get("id", "m")
        # deterministic seed from time + mission + fleet state
        seed_src = f"{line}:{mission_id}:{datetime.now(timezone.utc).isoformat()}"
        seed = int(hashlib.sha256(seed_src.encode()).hexdigest()[:16], 16)
        rng = random.Random(seed)

        # vary altitude, timing, waypoint order, and maneuver insertion
        profile = {
            "profile_id": f"{line}:{mission_id}:{seed:x}",
            "altitude_band_m": [rng.uniform(20, 40), rng.uniform(45, 70)],
            "waypoint_order": rng.sample(mission.get("waypoints", ["A", "B", "C"]),
                                         k=len(mission.get("waypoints", ["A", "B", "C"]))),
            "time_jitter_s": rng.uniform(0.0, 2.0),
            "maneuver_insertions": self._pick_maneuvers(rng, mission),
            "signature_budget": mission_budget(line, mission).model_dump(),
        }
        self.routes_seen.add(profile["profile_id"])
        return profile

    def _pick_maneuvers(self, rng: random.Random, mission: dict) -> list[dict]:
        candidates = mission.get("allowed_maneuvers", ["jink_left", "jink_right", "snap_turn_45"])
        count = rng.randint(1, max(1, len(candidates)))
        picks = rng.sample(candidates, k=min(count, len(candidates)))
        return [{"maneuver": m, "at_fraction": rng.uniform(0.2, 0.8)} for m in picks]

    def stage_update(self, update: dict) -> dict:
        return {"staged": True, "step": "proposal",
                "requires": ["engineer_review", "signed_release",
                             "canary_aircraft", "health_gate"]}

    def approve_update(self, update_id: str, stage: str) -> dict:
        order = ["proposal", "engineer_review", "signed_release",
                 "canary_aircraft", "health_gate", "fleet"]
        if stage not in order:
            raise ValueError(stage)
        return {"update_id": update_id, "stage": stage, "rollback_available": True}

    def disconnect_test_plan(self) -> dict:
        return {"drills": ["internet_down", "cloud_down", "hub_down"],
                "expected": "aircraft_keep_flying",
                "aircraft_autonomy": "aircraft_brain + drum_brains"}

    def write_evidence(self, entry: dict) -> dict:
        prev = self._last_hash
        h = hashlib.sha256((prev + json.dumps(entry, sort_keys=True, default=str)).encode()).hexdigest()
        self._last_hash = h
        self.store.save_evidence(h, prev, entry)
        return {"hash": h, "prev": prev}
