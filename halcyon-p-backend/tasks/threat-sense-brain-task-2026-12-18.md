# Halcyon Task — Threat Sense for the Brain (Miguel, Dec 18, 2026)
Miguel's words: "We need to make something in our brains that can tell the danger of equipment like this."

## The capability
A brain module that recognizes counter-UAS equipment around the Cyclone, grades the danger, and picks the right response — instead of one generic alarm. Detection, classification, and response selection live in the brain; the Smart Hub holds the threat library and updates it through the human gate (nothing self-applies).

## Threat classes and the honest detectability verdict (starting point — engineers verify and extend)
1. **Acoustic detection arrays** (New Ark / anti-drone vendors) — PASSIVE, emit nothing. The brain CANNOT detect being heard. Defense is the signature itself (quiet design + acoustic card) and route discipline. Threat Sense's job here: none possible in flight — say so, don't fake a sensor.
2. **Radar trackers** — ACTIVE RF emitters. Detectable with an RF receiver: presence, band, bearing trend, closing or not. Feeds standoff decisions.
3. **EO/IR trackers** — passive optics. Not directly detectable. Laser rangefinders/designators paired with them ARE detectable (laser warning — scattered-light photodiodes, the standard LWR principle).
4. **Laser countermeasures** — warning = laser-warning receiver + tracker-break response: the 90-degree shift / duck card is the playbook this module triggers.
5. **RF jammers** — loud by definition. Detectable instantly (noise floor, link/GNSS degradation). Response already in brain doctrine: GPS-denied return, spoof checks (v0.3 layers) — Threat Sense names the cause instead of treating it as generic signal loss.
6. **High-power microwave (HPM)** — the burst itself gives no usable warning. Defense = detecting its tracking radar before firing + standoff distance (power falls fast with range) + the Faraday/shielding line. Threat Sense's job: recognize the tracker, command range, report.
7. **Interceptor drones** (Powerus class) — detectable: the two 360 cameras + acoustics; classification = closing speed/geometry; response = evasive set + speed + descent to terrain masking.

## Deliverables
1. **Threat-class table (v1):** per class — emission signature, detectable or not (with the physics reason), sensor required, weight/power cost of that sensor against the 24.948 kg limit and the 3 kW cell budget, danger grade scale, and the mapped response from existing playbooks (evasive card, GPS-denied doctrine, acoustic card). No sensor gets listed without its weight and power priced in.
2. **Sensor fit study:** RF receiver (SDR-class), laser-warning photodiodes, camera-based detection using the EXISTING two 360 cameras (no new camera — the 2-camera ruling stands). Fit / no-fit per design, Dark Tandem first.
3. **Response-selection logic (sim):** given a classified threat, the brain selects the playbook and states why; tested in sim scenarios alongside the evasive-maneuver scenarios already queued. Simulation only — no flight claims.
4. **Library discipline:** the threat library lives in the Hub, versioned, human-gated updates (same rule as sim learning). Vendor claims (ranges, capabilities) are labeled UNVERIFIED in the library, exactly as in the acoustic card.

## Seats and deadline
Owner: brain seat with seat-12 (sensing/acoustics) and seat-11 (aero/responses); seat-13 prices structural/shielding interfaces (Faraday line); seat-10 verifies against files. Card rides the Dec 18, 1 PM package; Deliverable 1 (threat-class table with detectability verdicts and sensor costs) due in the Dec 18, 8 PM package with the evasive results. Watchdog: Atlas, deadline +5, verified against files on disk and on GitHub.
