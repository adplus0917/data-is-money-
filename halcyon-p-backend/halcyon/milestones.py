# halcyon/milestones.py
from dataclasses import dataclass
from datetime import date

@dataclass
class Gate:
    name: str
    due: date
    requires: list[str]
    status: str = "open"

PHASES = [
    Gate("phase0_afwerx_ready", date(2027, 1, 5),
         ["operating_agreement_51_49", "sam_gov_active", "uei_cage",
          "sbir_gov_registry", "dsip_profile", "dark_tandem_cad"]),
    Gate("phase1_internal_prototype", date(2027, 1, 30),
         ["dark_tandem_airframe", "roll_vane_bench_gate_7.5Nm",
          "merged_brain_T7_sitl", "hub_architecture_onepager",
          "filament_sample_in_hand"]),
    Gate("phase2_pitch_ready_prototype", date(2027, 3, 31),
         ["prototype_flying", "side_fans_maneuver_library",
          "coating_on_silent_flat", "patent_package_off_finished_cad"]),
    Gate("phase3_launch_prototypes", date(2027, 4, 15),
         ["lines_1_3_flyable", "long_watch_dart_design_complete",
          "ghost_study_begun"]),
    Gate("phase4_field_trials", date(2027, 6, 30),
         ["hub_qa_seat_staffed", "disconnect_drills_proven",
          "agency_demos_with_certificated_operators"]),
]

def status_report(today: date | None = None) -> list[dict]:
    today = today or date.today()
    return [{"gate": g.name, "due": g.due.isoformat(),
             "requires": g.requires, "open": g.status == "open",
             "overdue": today > g.due and g.status == "open"}
            for g in PHASES]

def can_advance(gate_name: str, completed: set[str]) -> bool:
    gate = next(g for g in PHASES if g.name == gate_name)
    return set(gate.requires).issubset(completed)

def next_open_gate(today: date | None = None) -> str | None:
    report = status_report(today)
    open_gates = [r for r in report if r["open"]]
    return open_gates[0]["gate"] if open_gates else None
