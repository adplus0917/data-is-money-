# Halcyon Task — 90-Degree Evasive Shift (Laser-Dwell Breaker)
Issued: Dec 18, 2026 (Miguel, Instagram chat) · For: Nick (build lead/PI) + Halcyon engineers

## Miguel's requirement (his words)
"Make our drones actually can shift 90 degree — so laser can't get them."

## Engineering read
A laser countermeasure does not miss because the target dodges the beam (light is instant) — it fails when it cannot hold a sustained dwell on one spot long enough to burn through, and when its tracking solution keeps breaking. A rapid, hard 90-degree heading change ("jink") is the maneuver that breaks dwell and track. This card turns Miguel's requirement into a studied, simulated flight capability for the Cyclone (25 kg BWB, two lift drums, four front pusher props, Layout A tandem).

## Questions the team must answer (simulation first, no flight claims)
1. **Achievable turn:** fastest 90-degree heading change the current configuration can execute at cruise and at hover/low speed — turn rate (deg/sec), time to complete, radius.
2. **Control authority:** what produces the turn — differential drum thrust, roll-control vanes (bench gate already set at 7.5 N·m/drum before flight prints), pusher differential, or a combination. State the limiting factor.
3. **Loads:** peak load factor (g) in the maneuver vs the airframe's structural margin; any component that fails the margin gets named, not smoothed over.
4. **Energy cost:** power spike during the maneuver vs the fuel-cell/battery budget — recall the hybrid profile (battery lifts, hydrogen cruises, battery reserve lands): can the battery buffer supply the spike without eating the landing reserve? Cost per maneuver in endurance minutes.
5. **Repeatability:** back-to-back jinks (left-right-left) — the tracking problem compounds; state sustainable repetition rate and thermal/power limits.
6. **Signature trade:** the maneuver's acoustic and visual signature spike vs the quiet profile — a loud jink that breaks a laser track but feeds the acoustic arrays (see acoustic task card) is a trade to state plainly, not hide.

## Rules
- Simulation and bench math only at this stage; nothing here is a flight claim until measured.
- Parts, 24.948 kg limit, and spec scope unchanged — this is a flight-performance/layout study under Miguel's standing rule.
- Deadline: rides the Dec 18, 1 PM package; first output (items 1–3 with numbers) due in the Dec 18, 8 PM package. Watchdog: Atlas, deadline +5, verified against files on disk.

## Assignment (added Dec 18, 9:12 AM ET — card was unassigned in SEAT-BRIEFS-2026-12-18)
- Items 1–2 (turn rate, control authority): seat-11 Propulsion/Aero — owner
- Item 3 (g loads vs structure): seat-13 Structures/Composites
- Items 4–5 (energy cost, repeatability): seat-14 Power Systems
- Item 6 (acoustic signature trade): seat-12 Aeroacoustics
- Integration + verification against files: seat-10 Chief Engineer (Aircraft Watchdog)
- Deadline unchanged: rides Dec 18, 1 PM package; items 1–3 with numbers due Dec 18, 8 PM package. Watchdog Atlas at deadline +5.

## First-pass physics (Atlas, Dec 18 — SIMULATION/estimate only, cruise speed to be confirmed by seat-11)
Coordinated turn: turn rate = g·tan(bank)/airspeed. Slower = faster heading change.
- At 20 m/s: 30° bank → 16.2°/s, 90° in 5.6 s, 1.15 g; 45° → 28.1°/s, 3.2 s, 1.41 g; 60° → 48.7°/s, 1.9 s, 2.00 g.
- At 25 m/s: 45° → 22.5°/s, 4.0 s; 60° → 38.9°/s, 2.3 s, 2.00 g.
- At 15 m/s: 45° → 37.5°/s, 2.4 s; 60° → 64.9°/s, 1.4 s, 2.00 g.
- Hover/low-speed lateral shift (tilt, accelerate/decelerate): 30° tilt shifts 10 m in ~2.7 s; 45° tilt in ~2.0 s.
Open unknowns seat-11/13/14 must close: actual cruise speed, roll-in time (differential drum vs 7.5 N·m/drum vanes), structural g margin, power spike vs 3 kW continuous cell + battery buffer, acoustic spike at 1.4–2.0 g.
Design implication to test: the fastest dwell-break may be slow down + hard bank, or a lateral drum-thrust shift, not a cruise-speed turn — quantify both.

## Maneuver 2 — Duck Down (added by Miguel, Dec 18, 2026, 9:28 AM ET)
Miguel: "duck down." A rapid descent as the second evasive maneuver, studied alongside the 90-degree shift:
1. **Descent rate:** fastest controlled drop the drum configuration can execute (m/s), and altitude lost in the first 1 and 2 seconds — the laser's dwell breaks when the target leaves the predicted point vertically, and a drop can also put terrain or structures between the drone and the shooter (line-of-sight break, the strongest outcome).
2. **The pull-out is the cost:** descent itself is cheap (gravity works, drums throttle down) — the energy and g questions sit in the recovery. State pull-out g vs structural margin and the power spike vs cell + landing reserve, same accounting as the shift.
3. **Floor rule:** minimum safe altitude for the maneuver by environment (open field vs urban) — a duck that trades a laser for the ground is a failure; the brain must know the floor before it needs it.
4. **Combined profile:** duck + shift together (drop while turning) as the full evasive sequence, and the acoustic signature of the descent (drums unloading may actually go quieter — verify in sim, don't assume).
Seats: same owners as the shift (11 aero, 13 structures, 14 energy, 12 acoustics, 10 verify). First numbers due in the Dec 18, 8 PM package with the shift results.
