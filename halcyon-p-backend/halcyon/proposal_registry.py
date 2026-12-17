# halcyon/proposal_registry.py
from __future__ import annotations
import hashlib, json, uuid
from dataclasses import dataclass, field, asdict
from datetime import datetime, timezone
from typing import Literal, Optional

from halcyon.persistence import HubStore

Stage = Literal[
    "proposal", "engineer_review", "signed_release",
    "canary_aircraft", "health_gate", "fleet", "rejected"
]

STAGE_ORDER = [
    "proposal", "engineer_review", "signed_release",
    "canary_aircraft", "health_gate", "fleet",
]

@dataclass
class ProposalEntry:
    proposal_id: str
    kind: str                       # "energy_learning" | "maneuver_tuning" | ...
    payload: dict
    stage: str = "proposal"
    created_ts: str = field(default_factory=lambda: datetime.now(timezone.utc).isoformat())
    history: list[dict] = field(default_factory=list)
    requires_human_signoff: bool = True
    source: str = "sim_ingest"
    evidence_hash: str = ""

class ProposalRegistry:
    """One gate for every learning proposal — sim or flight. Human sign-off required at each stage."""

    def __init__(self, store: HubStore):
        self.store = store
        self._ensure_schema()

    def _ensure_schema(self) -> None:
        self.store.db.execute("""CREATE TABLE IF NOT EXISTS proposals (
            proposal_id TEXT PRIMARY KEY,
            kind TEXT, payload TEXT, stage TEXT,
            created_ts TEXT, history TEXT,
            requires_human_signoff INTEGER,
            source TEXT, evidence_hash TEXT)""")
        self.store.db.commit()

    # ------------------------------------------------------------------
    # create
    # ------------------------------------------------------------------
    def create(self, kind: str, payload: dict, source: str = "sim_ingest") -> ProposalEntry:
        pid = f"{kind}:{uuid.uuid4().hex[:12]}"
        blob = json.dumps(payload, sort_keys=True, default=str)
        eh = hashlib.sha256(blob.encode()).hexdigest()
        entry = ProposalEntry(
            proposal_id=pid, kind=kind, payload=payload,
            stage="proposal", source=source, evidence_hash=eh,
            history=[{"stage": "proposal",
                      "ts": datetime.now(timezone.utc).isoformat(),
                      "actor": source}],
        )
        with self.store._lock:
            self.store.db.execute(
                "INSERT INTO proposals VALUES (?,?,?,?,?,?,?,?,?)",
                (entry.proposal_id, entry.kind, json.dumps(payload, default=str),
                 entry.stage, entry.created_ts, json.dumps(entry.history),
                 int(entry.requires_human_signoff), entry.source, entry.evidence_hash))
            self.store.db.commit()
        return entry

    # ------------------------------------------------------------------
    # read
    # ------------------------------------------------------------------
    def get(self, proposal_id: str) -> Optional[ProposalEntry]:
        with self.store._lock:
            row = self.store.db.execute(
                "SELECT * FROM proposals WHERE proposal_id=?", (proposal_id,)).fetchone()
        if not row:
            return None
        return ProposalEntry(
            proposal_id=row[0], kind=row[1], payload=json.loads(row[2]),
            stage=row[3], created_ts=row[4], history=json.loads(row[5]),
            requires_human_signoff=bool(row[6]), source=row[7], evidence_hash=row[8])

    def list_by_stage(self, stage: str) -> list[ProposalEntry]:
        with self.store._lock:
            rows = self.store.db.execute(
                "SELECT proposal_id FROM proposals WHERE stage=?", (stage,)).fetchall()
        return [self.get(r[0]) for r in rows if self.get(r[0])]

    def list_all(self) -> list[ProposalEntry]:
        with self.store._lock:
            rows = self.store.db.execute(
                "SELECT proposal_id FROM proposals ORDER BY created_ts DESC").fetchall()
        return [self.get(r[0]) for r in rows if self.get(r[0])]

    # ------------------------------------------------------------------
    # advance — the only way a stage moves, and every stage needs a human actor
    # ------------------------------------------------------------------
    def advance(self, proposal_id: str, to_stage: str, actor: str,
                note: str = "", health_evidence: Optional[dict] = None) -> ProposalEntry:
        entry = self.get(proposal_id)
        if entry is None:
            raise KeyError(proposal_id)
        if entry.stage == "rejected":
            raise RuntimeError("proposal already rejected")
        if to_stage not in STAGE_ORDER:
            raise ValueError(f"unknown stage {to_stage}")

        cur_i = STAGE_ORDER.index(entry.stage)
        tgt_i = STAGE_ORDER.index(to_stage)
        if tgt_i != cur_i + 1:
            raise RuntimeError(
                f"cannot jump from {entry.stage} to {to_stage} — must go in order")

        if entry.requires_human_signoff and not actor:
            raise PermissionError("human actor required — no anonymous advance")

        # health_gate requires explicit evidence (canary health + rollback readiness)
        if to_stage == "health_gate":
            if not health_evidence or not health_evidence.get("canary_health_ok"):
                raise PermissionError("health_gate requires canary_health_ok evidence")
            if not health_evidence.get("rollback_ready"):
                raise PermissionError("health_gate requires rollback_ready flag")
            entry.history.append({"stage": to_stage,
                                  "ts": datetime.now(timezone.utc).isoformat(),
                                  "actor": actor, "note": note,
                                  "health_evidence": health_evidence})
        else:
            entry.history.append({"stage": to_stage,
                                  "ts": datetime.now(timezone.utc).isoformat(),
                                  "actor": actor, "note": note})

        entry.stage = to_stage
        with self.store._lock:
            self.store.db.execute(
                "UPDATE proposals SET stage=?, history=? WHERE proposal_id=?",
                (entry.stage, json.dumps(entry.history), proposal_id))
            self.store.db.commit()
        return entry

    def reject(self, proposal_id: str, actor: str, reason: str) -> ProposalEntry:
        entry = self.get(proposal_id)
        if entry is None:
            raise KeyError(proposal_id)
        entry.stage = "rejected"
        entry.history.append({
            "stage": "rejected",
            "ts": datetime.now(timezone.utc).isoformat(),
            "actor": actor, "reason": reason})
        with self.store._lock:
            self.store.db.execute(
                "UPDATE proposals SET stage=?, history=? WHERE proposal_id=?",
                (entry.stage, json.dumps(entry.history), proposal_id))
            self.store.db.commit()
        return entry
