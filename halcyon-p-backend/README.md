# Halcyon-P Technologies — Military Line Backend

Six family lines, one intelligent hub, one signature discipline.

## Quickstart
1. pip install -e .
2. pytest -q
3. uvicorn halcyon.api:app --host 0.0.0.0 --port 8000
4. Open http://localhost:8000/console

## The Loop
Website → API → FleetHub → HubStore (SQLite) → ProposalRegistry → human sign-off → fleet
Sims teach. Nothing self-applies in flight.

## Locked facts
24.95 kg weight limit · drums 1.30 m apart · ≥7.5 N·m roll-vane bench gate ·
hydrogen reserve = energy-to-home × 1.3 + 180 Wh · exactly two 360 turrets ·
work-side classes (25/55/75/100 kg) never cross into the military line.
