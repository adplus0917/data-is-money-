# halcyon/family_lines.py
from halcyon.config import LINE_ORDER

LINE_SPECS = {
    "scout_flat":     dict(order=1, role="close-in recon / perimeter watch",
                           agility="hover precision, station-keeping",
                           maneuvers=["hold"],
                           signature_focus="quietest in every band"),
    "dark_tandem":    dict(order=2, role="all-mission workhorse",
                           agility="split-vane roll + differential drum thrust",
                           maneuvers=["snap_turn_90", "hold"],
                           note="first to fly Jan 30 2027; first CAD; first patent package"),
    "dark_side_fans": dict(order=3, role="urban / shipboard maneuvering",
                           agility="widest control moment arm; develops maneuver library",
                           maneuvers=["snap_turn_90", "reversal_180", "drop_profile"]),
    "long_watch":     dict(order=4, role="border / maritime persistence",
                           agility="energy-aware maneuvering",
                           maneuvers=["hold", "return"]),
    "dart":           dict(order=5, role="rapid response / courier",
                           agility="speed as signature; vertical ends only",
                           maneuvers=["snap_turn_90", "return"]),
    "ghost":          dict(order=6, role="contested environment flagship",
                           agility="full maneuver library; non-repeating profiles",
                           maneuvers=["snap_turn_90", "reversal_180",
                                      "drop_profile", "return"]),
}

def all_lines() -> list[dict]:
    return [{"line": k, **LINE_SPECS[k]} for k in LINE_ORDER]
