# CPH Platform: the house platform (Idea #15), land to keys to lifetime Home Record — v4 + Smart Design, 37 modules

**Final v4 (Nov 30, 2026).** This is the single codebase. It builds on the v1 codebase of record (Nov 29, 2026): the BuildToKey build with its live Hillsborough sources, the final-vs-preliminary total, and the margin audit, the land layer nationwide, and the lender module. v4 adds modules 23–36, a vendor "My desk", "Claim your home" (35) and the resale report (36), and in-place database migrations so a v1-shaped database upgrades without losing rows. Verify it as-is; no second merge is needed.

This is one codebase. It covers 37 modules: the 22 modules of v1 plus proof (23), inspections (24), liens (25), purchasing (26), accounting (27), site (28), vendors (29), energy (30), field (31), maintenance (32), outdoor (33), free tier (34), claim (35), report (36) and Smart Design (37) — cited code packs with a grounding-checked factory and licensed sign-off, design tiers A–D, an item-by-item checker that never certifies or seals, one versioned model per house, and the four-tier render queue (AI walkthroughs marketing-only in the data). It ships with its own web app for builders and homeowners. It follows the house-platform pages of *Three Platforms, Full Roadmap* (Nov 29, 2026).

- **Zero runtime dependencies.** It runs on Node 22.18+ with its built-in SQLite, so there is nothing to compile.
- **72 tests pass** (the end-to-end run alone drives every module through about 25 steps). The engine tests are joined by an end-to-end run through every module over HTTP. That run also attacks the database rules directly and restarts the server on the same database.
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
- **Tiers.** Builder / Pro / Full are enforced on the server. A missing tier returns *402 "in the Pro/Full package"*. Tier prices and storage per tier are not in the code: the platform admin sets them (`PUT /admin/site`), and the sales page and storage meter read them from there. Checkout records an intent; payment connects on Miguel's go.
- **Front door (G11).** `/` is the front page and `/app` is the app. `CP_SITE_MODE` defaults to `private`: no search indexing, nothing about how the platform works, sign-in only. Switch it to `public` after the patent filings.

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
| 21 | Agent | Rented intelligence via API, or the built-in parser. Our tools do the work: show the price sheet, propose an option, shift the schedule, open a ticket, create an option (never a price), run the warranty handover, write a finish note (never a price), queue a rendering, run the permit/lien watch. **Priced changes are only proposed; the user confirms.** Memory kept |
| 23 | Photo lock (G3) | A photo counts as proof only when its GPS is within the lock radius of the lot, its capture time falls after signing and isn't in the future, a permit is issued, and the file isn't already proof for another lot. Video and 360 walks are kept but don't count toward a draw yet. Radius is admin-only |
| 24 | Inspections (G4, G7) | The city's required inspections are loaded per municipality, with their source. An inspection closes only by a pass with the city's record reference, a not-required letter, or a private-provider report. **No pass, no draw.** Builders upload their own stage checklists (JSON or CSV), and the inspection report is built from them |
| 25 | Liens (G5) | Liens and conditional/unconditional waivers. A watch flags open liens, failed or overdue inspections, permit problems, and vendors paid without a waiver. A draw is issued only with no blocking flags |
| 26 | Purchasing (G1) | One purchase order per takeoff line, with its needed-by date from the schedule. Vendor or marketplace listing → send → acknowledge → receive (partial; never more than ordered) |
| 27 | Accounting (G2) | Double-entry journal (append-only), bills against POs (duplicate and over-PO checks), owner approval and payment record, invoices, job cost vs budget, trial balance. Records payments; never moves money |
| 28 | Site (G11) | Front page and sales page (private by default), checkout intent, leads, and the admin's tier price and storage settings |
| 29 | Vendor network (G18, G19, G21) | Engineers, permit filers, inspectors, 360 partners and service companies sign up as vendors; **preferred** = listed + a signed contract recorded by the admin. Bookings: request → the vendor's own quote → the buyer pays → **the platform's royalty is split at the click** (`core/payments.ts`, processor plugged in at startup; none connected = nothing charged). Manufacturers list real products (rating-label specs, life expectancy with its source, maintenance routine); products called out on a project lock at permit submission; rebates accrue on paid bills. **Civil, structural, truss and energy seals are required before the permit is submitted**; the customer picks self-filing, a third-party filer or a preferred vendor |
| 30 | Energy pre-check (G20) | Called-out windows/doors/assemblies vs the jurisdiction's limits (loaded with their source): U×A against the code house plus the SHGC cap. Changing a product voids the energy seal. The engineer seals the official calculation |
| 31 | Field (G22–G24) | A crew on each task; daily run sends *due tomorrow*, *your date moved* and *didn't show — why* (never twice); outbox when no email/SMS provider. Stop-work / code-enforcement / penalty orders block every draw; **the final draw waits for the Certificate of Occupancy**. Warranty walks: move-in punch at closing and the final walk at 11.5 months |
| 32 | Maintenance marketplace (G25) | Products move from the project into the home; life expectancy and maintenance clocks; *due soon* and *wearing out* with up to five preferred companies; service companies' Gold / Platinum / Diamond plans at their own prices; the homeowner subscribes and the split happens at the click |
| 33 | Outdoor living (G26) | Pool / waterfront rules per municipality (pool setbacks ≠ house setbacks, seawall distance, coverage and impervious math, barrier code, separate permit). No rules loaded = no placement. A project with a pool can't be approved until the placement passes. Outdoor kitchen, pool and VIP outdoor design are in the catalog, unpriced |
| 34 | Free door | Self-serve signup (owner-builder, builder, vendor, manufacturer) when the admin opens it; terms accepted in the same call; email verification code; free tier = Builder tools with an admin-set project limit; **an owner-builder's own Home Record and maintenance are free**; separate opt-in for de-identified aggregate data; full export of everything a customer put in (`GET /export`); admin growth numbers |
| 35 | Claim your home | Any existing house: the owner signs up free, the address must match the county's own parcel source (no match = a lead a person follows up, never a guess), a person reviews the proof, then the Home Record + maintenance calendar open. A home with an owner on record goes to dispute review, never to a second claimant. The proof stays out of the record |
| 36 | Resale report | The paid moment of the free record: the owner turns sharing on (consent on record) and gives a code; a buyer, agent, lender or insurer pays the admin-set price for timed access; no owner identity in the report; the owner can stop it any time |
| v4 | Fixes | **Database migrations**: the tenants, accounts and Home Record tables rebuild in place when their rules changed (the live v1 database rejected the v3 vendor account type). **Tier split by role**: an owner-builder (attested) builds their one own home end to end free; a professional builder on free designs but signing a client is paid. **Brain guard** checks values as well as keys (ids, addresses, contact details, parcel numbers) and quarantines the reason, never the value. **Pool permit items** come from the municipality's pool rules and a separate pool permit number is required where the city issues one. **Full tier** can be shown as "coming" and not sold. **Vendor desk** and **claim** screens in the app |
| + | Also added | Permit corrections and resubmittal, with re-seal when the structural design changes (G13), plus each city's own permit checklist and a portal adapter slot (G14). Stick-built path and per-path pricing; the build path is committed after the permit, and switching it needs a change order (G12/G15). Named warranty programs such as a 2-10, with builder-entered terms (G8). Job close-out → cost per sq ft, with the market band hidden under 5 jobs (G9). Builder-named trim packages with no package price (G17) |

## Expanding to a new place

1. `POST /api/v1/admin/land-sources` with a layer, a place (state, county, municipality) and the map service URL plus field names.
2. `POST /api/v1/admin/land-sources/:id/test` against a known parcel. This marks the source verified.
3. Encode that municipality's zoning districts (`/admin/zoning-districts`) from its code, and have a person verify them.
4. `GET /api/v1/land/coverage?state=..&county=..` shows which layers are answered there and at what level.

## What is still open (on purpose)

- **CAD v0 is a massing model.** Rooms, openings and MEP come from plan drawing data. The OpenCascade kernel layer is the next step. Its plug-in point is the `MassingModel` contract in module 04.
- **G6, automatic 360° comparison, is not built on purpose.** A freedom-to-operate review comes first. The loop already runs on crew-recorded walk results, through the same code path the comparator will use.
- **Manufacturer submission and warranty submission are recorded, not sent automatically.** Partner integrations come when partners sign.
- **No public disclosure of the six mechanisms before provisionals are filed.**
- **Not yet sourced:** City of Tampa zoning, municipal boundaries, water and sewer service areas, future land use and code enforcement for Hillsborough. Each is an empty slot until a source is added and tested.
- **G10 is data, not code:** City of Tampa zoning, water/sewer, future land use and code enforcement get added as source rows.
- **Miguel's decisions (G17), stored as settings with no defaults in code:** tier prices, storage per tier, package names and count, Home Record standalone, launch scope, plan licensing, design sign-off.
- **Plugs waiting on a choice:** payment processor (marketplace split product), email/SMS provider, AI model key, city portals and inspection records, county lien search, parcel licence (Regrid), 360 partner, rendering engine. Each is a seam in the code; nothing is faked when one is missing.
- **City connections:** inspection records, permit portals and county lien search are adapter slots (they return 501 until a city or county is connected).
- **Demo data:** parcels, zoning, plans and HOA are DEMO SAMPLE, not real Tampa code or listings. Cost, storage and margin numbers in tests are test values.
