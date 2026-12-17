# halcyon/config.py
from dataclasses import dataclass, field
from typing import Literal

WEIGHT_LIMIT_KG = 24.95
DRUM_SEPARATION_M = 1.30
ROLL_VANE_BENCH_GATE_NM = 7.5
HYDROGEN_RESERVE_FACTOR = 1.3
EXACTLY_TWO_TURRETS = 2
CYCLONE_ACOUSTIC_TARGET_DBA = 55

WORK_SIDE_WEIGHT_CLASSES_KG = (25, 55, 75, 100)

LineName = Literal[
    "scout_flat", "dark_tandem", "dark_side_fans",
    "long_watch", "dart", "ghost"
]

LINE_ORDER: tuple[LineName, ...] = (
    "scout_flat", "dark_tandem", "dark_side_fans",
    "long_watch", "dart", "ghost",
)

@dataclass
class AircraftConfig:
    line: LineName
    weight_kg: float = 20.0
    drum_count: int = 2
    pusher_count: int = 4
    has_buffer_battery: bool = True
    has_hydrogen: bool = True
    signature_budget: dict = field(default_factory=dict)

    def validate(self) -> None:
        if self.weight_kg > WEIGHT_LIMIT_KG:
            raise ValueError(f"weight {self.weight_kg} exceeds locked limit {WEIGHT_LIMIT_KG}")
        if self.line not in LINE_ORDER:
            raise ValueError(f"unknown line {self.line}")
        if int(round(self.weight_kg)) in WORK_SIDE_WEIGHT_CLASSES_KG and self.line != "dark_tandem":
            raise ValueError("work-side weight class detected in military line")
