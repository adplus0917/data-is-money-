# HALCYON-P — MILITARY LINE ROADMAP
*Internal document — nothing here is public copy.*

## 0. The Split
Halcyon-P = military only. Work-side classes (25/55/75/100 kg) live in AeroQuiet / Clean-Works and never enter this roadmap, deck, or AFWERX package.

## 1. The Threat
C-UAS chain: Detect → Track → Classify → Decide → Neutralize.
Our premise: hard to detect → hard to classify → slow to engage; keeps flying jammed/denied.

## 2. Locked Facts
- Drum, not duct. Six motors on the 25 kg Cyclone.
- Layout A tandem locked: 1.30 m apart, fuel cell between, H₂ cylinder per wing root.
- Roll-vane bench gate ≥7.5 N·m per drum before any flight drum prints.
- Weight limit 24.95 kg. Parts never change to fit design.
- Hydrogen fuel cell + buffer battery; real budget 3.6 kW peak / 3.15 kW hover / 2.6 kW cruise / 180 Wh landing reserve.
- Hydrogen reserve rule: energy-to-home × 1.3 + 180 Wh, never violated.
- Exactly two cameras: front + rear 360 turrets.
- Patents wait for finished CAD + design report.

## 3. Six Family Lines (smallest → fastest)
1. SCOUT FLAT — quietest, recon/perimeter.
2. DARK TANDEM (baseline Cyclone) — workhorse; first to fly Jan 30, 2027; first CAD; first patent.
3. DARK SIDE-FANS — agility study; 90° snap, 180° reversal, drop profiles.
4. LONG WATCH — 5 hr endurance as weapon.
5. DART — fastest cruise, keeps VTOL.
6. GHOST — flagship for contested environment; full signature stack + full maneuver library.

## 4. Smart Hub (three layers)
- Layer 1 Drum brains: millisecond layer; stale/missing/degraded/commanded-but-stopped caught locally.
- Layer 2 Aircraft brain: SENSE → DEFEND → DECIDE → ACT; LEARN on ground only; FC keeps final authority.
- Layer 3 Fleet hub: offline-first site appliance; attack-pattern memory; non-repeating routes; update discipline (proposal → engineer_review → signed_release → canary_aircraft → health_gate → fleet).

## 5. Signature Stack (seven layers)
Shape · coating · acoustic · thermal · visual · RF discipline · behavior · survivability.

## 6. Phased Build Order
- Phase 0 → Jan 5, 2027: AFWERX readiness (SAM active, SBIR.gov, DSIP, 51/49 op agreement, Dark Tandem CAD).
- Phase 1 → Jan 30, 2027: dark tandem airframe; roll-vane bench gate; T7 SITL; hub onepager; filament sample.
- Phase 2 → Q1 2027: prototype flying; Side-Fans maneuver library in brain; coating on Silent Flat; patents off finished CAD.
- Phase 3 → early Q2 2027: Lines 1–3 flyable; Long Watch/Dart studies; Ghost study begins.
- Phase 4 → field trials: hub QA seat; disconnect drills live; agency demos.

## 7. Honesty Rule (§8)
Verified against artifact, never claim. Sims teach, nothing self-applies in flight.
Human sign-off is enforced by code in `proposal_registry.py`.
