# CPH Platform: the house platform (Idea #15), land to keys to lifetime Home Record

**Final v1 (Nov 29, 2026).** This is the single codebase. It already includes the merge with the BuildToKey build: its live Hillsborough sources, the final-vs-preliminary total, and the margin audit. It extends the land layer nationwide and adds the lender module. Verify it as-is; no second merge is needed.

This is one codebase. It covers 22 modules: the 20 platform modules, the in-platform agent (21) and the lender channel (22). It ships with its own web app for builders and homeowners. It follows the house-platform pages of *Three Platforms, Full Roadmap* (Nov 29, 2026).

- **Zero runtime dependencies.** It runs on Node 22.18+ with its built-in SQLite, so there is nothing to compile.
- **41 test runs pass** (the end-to-end run alone drives every module through about 25 steps). The engine tests are joined by an end-to-end run through every module over HTTP. That run also attacks the database rules directly and restarts the server on the same database.
- **Clicked through in a real browser:** consent → land → house → design → agent → prices → approval → back office → Home Record. Checked at desktop and phone widths with no page errors.

## Run it

```bash
npm test                                            # all tests
CP_ADMIN_KEY=<16+ chars> npm run demo               # loads DEMO data, prints Coastal Pointe's owner key once
open http://localhost:3000                          # the web app: paste the key
ANTHROPIC_API_KEY=... npm run demo                  # optional: the agent uses the foundation model
```

- Data lives in `data/cph.db` and files in `data/blobs/`; override with `CP_DB` and `CP_BLOBS`.
- `CP_AGENT_MODEL` picks the model (default `claude-sonnet-5-5`).
- Without an API key, the agent runs on its built-in command parser, in English and Spanish.

## The pricing rule (verified in code)

The platform carries **zero fixed prices**:
- Every new builder gets the catalog structure (§4.1–4.16 at Entry/Mid/High, plus stairs) with every price blank, plus four pre-loaded schedules with every duration blank.
- Builders enter their own prices with their own spec-sheet reference.
- Builders set their own margin as a free entry: markup on cost or margin on price; blank means cost only.
- The tests show Builder B's stairs ($9,000 / $22,000) giving **+$13,000** while Coastal Pointe's ($15,000 / $35,000) give **+$20,000**. Same software, their numbers.

Prices carry a **state**: `unset` → `suggested` → `builder_set`.
- A suggestion (from the agent, or from the builder's cost book × margin) is labeled preliminary.
- It never overwrites a builder's price.
- It **blocks the freeze** until the builder confirms. The confirmation is written to the price history.

## Rules enforced inside the database (no app bug can break them)

| Rule | Trigger / constraint |
|---|---|
| R6: no unpriced line at approval | `r6_no_pending_at_approval` |
| R6: no unconfirmed suggestion at approval | `r6_no_suggested_at_approval` |
| R7: approved register and project are frozen | `r7_*` (change orders create a new draft) |
| Every price names its source | `CHECK` on plans and library |
| Price history is append-only | triggers |
| Delete rule: the platform copy is never deleted | `delete_rule_canonical_copy` |
| Home Record is append-only and hash-chained | triggers + chain check on every read |
| Consent history is kept | trigger |
| Brain has no customer columns | schema: no tenant/account/project/parcel column exists |

## Server-side gates

- **Consent in the code.** Nothing works until the account accepts the platform terms. The Brain only learns from builders whose owner turned on `brain_learning`.
- **Tiers.** Builder / Pro / Full are enforced on the server. A missing tier returns *402 "in the Pro/Full package"*. The tier prices ($499 / $699 / $899 or $999) are Miguel's decision and are not in the code. Checkout connects on his go.

## The modules

| # | Module | What it does |
|---|---|---|
| 01 | Land, **nationwide** | One engine, many sources: parcel, jurisdiction, zoning, future land use, flood, water, sewer and code enforcement, by state, county and municipality. The most specific source wins (municipality → county → state → national). Every layer reports *found / none here / no source / error*, never a guess. National FEMA flood (NFHL) covers every state; Hillsborough County is live (Property Appraiser, county zoning for unincorporated land, FEMA). **Adding a city or county = adding a source row** and testing it against a known parcel. Zoning rules (setbacks, height, coverage, FAR) are encoded per district and human-verified |
| 02 | Lots | Budget filter, must-haves, hidden lots shown with the reason |
| 03 | Fit | Fit by area, stories, height, footprint shape and HOA styles. **Rules switch per structural system** (wall thickness, story limits), the same plan re-tested under each |
| 04 | CAD (own engine v0) | Massing of the house on the real lot: floors, walls, quantities, parcel code check, OBJ export |
| 05 | Register | Builder library, price states, suggestions from cost × margin, preview → confirm, trim packages, tradeoffs |
| 06 | Structure | Wood / concrete / steel. **One design compared across systems**: fit, cost, certified partners, panel count |
| 07 | Approval | Freeze + fingerprint; the **Home Record is born in the same transaction**; change orders |
| 08 | Accounts | Tenants, roles (owner, staff, engineer, homeowner, sub, supplier, manufacturer), hashed keys, consents, tiers, history back page |
| 09 | Permit | Package from the approved design; only the assigned engineer can seal; portal reference; issued/rejected |
| 10 | Takeoff | Quantities from our model × the builder's cost book; gross margin and markup vs the builder's own definition. An empty book is never shown as $0 |
| 11 | Schedule | Critical-path engine on workdays; 4 pre-loaded schedules; baseline, actuals, variance; **"behind a week" shifts everything downstream**; CSV |
| 12 | Marketplace | Subs post labor and suppliers post material; posted ranges per area; orders |
| 13 | Helmet QC | Element-level checklist from the frozen register + model (each floor and wall, each option). A walk's **missing elements measure the delay → the schedule re-times → next-day list → proof in the Home Record**. Second-person approval. Plug-in point for automatic camera comparison |
| 14 | Manufacturer | Certified partners only; panels cut to the partner's own limit; referral fee slot; milestones into the Home Record |
| 15 | Storage | Metered from day one; same file stored and billed once; overage price set by Miguel |
| 16 | Delete rule | Working copy deletable; platform copy kept |
| 17 | Warranty | Tickets from the homeowner (or the agent), routed to the builder or manufacturer |
| 18 | Warranty registration | **Handover run**: the equipment list in the record → sheets generated → homeowner signs → submission recorded |
| 19 | Home Record | Owner assignment, lifetime events (owner-logged = unverified), resale report, transfer at sale |
| 20 | Brain | Anonymized observations, groups under 5 hidden, buyer style suggestions |
| 22 | Lender | Builder links an approved project to a lender's loan. Each draw is verified from the platform record: frozen price sheet, schedule with delay reasons, and photo-proved checklist items approved by a second person. Lenders see only linked loans; issued packages are sealed (database trigger). **Off until counsel review is recorded.** |
| 21 | Agent | Rented intelligence via API, or the built-in parser. Our tools do the work: show the price sheet, propose an option, shift the schedule, open a ticket, create an option (never a price), run the warranty handover. **Priced changes are only proposed; the user confirms.** Memory kept |

## Expanding to a new place

1. `POST /api/v1/admin/land-sources` with a layer, a place (state, county, municipality) and the map service URL plus field names.
2. `POST /api/v1/admin/land-sources/:id/test` against a known parcel. This marks the source verified.
3. Encode that municipality's zoning districts (`/admin/zoning-districts`) from its code, and have a person verify them.
4. `GET /api/v1/land/coverage?state=..&county=..` shows which layers are answered there and at what level.

## What is still open (on purpose)

- **CAD v0 is a massing model.** Rooms, openings and MEP come from plan drawing data. The OpenCascade kernel layer is the next step. Its plug-in point is the `MassingModel` contract in module 04.
- **Automatic 360° comparison is not built.** A freedom-to-operate review comes first, per the roadmap. The loop already runs on crew-recorded walk results, through the same code path the comparator will use.
- **Manufacturer submission and warranty submission are recorded, not sent automatically.** Partner integrations come when partners sign.
- **No public disclosure of the six mechanisms before provisionals are filed.**
- **Not yet sourced:** City of Tampa zoning, municipal boundaries, water and sewer service areas, future land use and code enforcement for Hillsborough. Each is an empty slot until a source is added and tested.
- **Demo data:** parcels, zoning, plans and HOA are DEMO SAMPLE, not real Tampa code or listings. Cost, storage and margin numbers in tests are test values.
