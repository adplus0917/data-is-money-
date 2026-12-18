# Evasive maneuvers — coding map + GitHub truth check
Dec 18, 2026, ~9:36 AM ET · Miguel's orders: 90° shift (9:06 AM), put it on GitHub so the brain simulates/fixes (9:24 AM), "duck down" (9:28 AM)

## Correction 1 — the coding DOES partly exist (Atlas told Miguel it did not)
`halcyon-p-backend/halcyon/maneuver_library.py` already holds commanded primitives:
- `snap_turn_90` — 90° heading, 350 ms duration, 3.0 m altitude loss, min energy 25%, drum differential 0.60, vane snap 22°, pusher burst 0.40
- `drop_profile` (= Duck Down) — 0° heading, 500 ms, 30.0 m altitude loss, min energy 40%, drum differential 0.40, vane 10°, pusher 0.80
- `jink_left` / `jink_right` — ±25°, 160 ms, 1.0 m loss, min energy 18%, min airspeed 4 m/s
Envelope check (`check_maneuver`) gates on energy %, airspeed, preconditions. SITL harness (`sitl/harness.py`) exercises signed command → verify → FC bridge → drum actuator timing, labelled sitl_only / flight_claim=false.

## Correction 2 — Duck Down is NOT on GitHub yet, and the shift card may not be either
Local repo `halcyon-deploy-2026-12-16` at check time: branch main **ahead 2, behind 2** vs origin/main; the Duck Down edit to `halcyon-p-backend/tasks/evasive-shift-90-task-2026-12-18.md` is **modified, uncommitted**; local commits b5d8e1b (shift card) + 9de7a7a are not in the last-known origin/main (7363329). A fetch/push from this private session was denied (read-only egress), so nothing was pushed here. The 9:26 AM "pushed and verified" and 9:28 AM "pushed to GitHub (verified commit)" claims do not match the disk. Fix in main chat: reconcile divergence (origin already has README/ROADMAP/sitl commit 7363329; local copies are untracked duplicates), commit Duck Down + this map, push, read back from GitHub, report commit hash.

## The real issue the sims must fix — primitive numbers vs physics
- `snap_turn_90` at 350 ms implies ~257°/s. Coordinated-turn physics: fastest case studied (15 m/s, 60° bank, 2.0 g) = 64.9°/s, 90° in 1.39 s; cruise 20 m/s/45° = 28.1°/s, 3.2 s. The primitive is ~4–9× faster than the airframe math allows — it is a commanded placeholder, not a capability.
- `drop_profile` 30 m in 500 ms implies 60 m/s descent with no floor rule, no pull-out g, no recovery power. Duck Down needs: descent rate, altitude lost at 1 s/2 s, pull-out g vs structure, power spike vs 3 kW cell + landing reserve, minimum safe altitude by environment.
- Neither primitive carries roll-in time, structural g margin, acoustic spike, or repeatability — card items 2,3,5,6.

## Mapping (Miguel's words → code → sim scenario → owner)
| Maneuver | Code primitive | Scenario IDs (JSON beside this file) | Owners | Due |
|---|---|---|---|---|
| Shift 90° | snap_turn_90 (+ jink L/R chained) | EV-SHIFT-15-60, EV-SHIFT-20-45, EV-SHIFT-25-60, EV-LATERAL-10M | seat-11 aero, 13 g, 14 energy, 12 acoustic, 10 verify | items 1–3 numbers Dec 18, 8 PM pkg, watchdog +5 |
| Duck Down | drop_profile | EV-DUCK-OPEN, EV-DUCK-URBAN | same seats | first numbers Dec 18, 8 PM pkg |
| Duck + shift | drop_profile → snap_turn_90 sequence (not yet coded as a sequence) | EV-DUCK-SHIFT | same seats | first numbers Dec 18, 8 PM pkg |

## How results enter the brain
Sim outputs must land as scenario-result JSON in the `SimIngest.ingest_directory` shape ({scenarios:[{scenario, passed, maneuvers:[{maneuver, predicted/actual heading, altitude loss, energy}]}]}) so they write to HubStore `sim_flights` and can form learning proposals — proposals only, human sign-off, nothing self-applies. The JSON beside this file is the PREDICTED/input side only (status NOT_RUN, no actuals, no passed claim) — seats replace predicted-vs-actual with measured sim values; nobody ingests predictions as results.

## Answer to Miguel's 9:28 AM question, unchanged
No — the drone cannot yet be claimed to make a laser miss. Math says a 1.4–3.2 s shift / duck is the right dwell-breaker; code placeholders overclaim it; sims tonight + bench + prototype decide what this airframe actually does.
