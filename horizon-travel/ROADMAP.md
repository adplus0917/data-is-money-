# Horizon Travel Group - Build Roadmap (code)

This is the coding side of the Master Plan (December 7, 2026). It covers the website, the agency desk and the Horizon Brain. The business steps (CLIA, TRUE, supplier registrations) are in the Master Plan PDF.

## What is built now (Phase 0 - December 2026)

| Piece | Status | Where |
|---|---|---|
| Public website, English + Spanish | Built | `public/index.html`, `jets.html`, `deals.html`, `js/i18n.js` |
| Trip search with the flexibility selector ("Not married to those dates?") | Built | `public/js/home.js`, `POST /api/search` |
| Inquiry form, a reference number for every request (HTG-2027-0001) | Built | `POST /api/inquiries` |
| Founding Travelers list | Built | `POST /api/founding-travelers` |
| Agency desk: inquiries new -> quoted -> booked, assign Olga / Jennifer, history | Built | `public/desk.html`, `/api/desk/*` |
| Brain fan-out to every supplier in parallel, with timeouts | Built | `src/brain/search.ts` |
| One connector per supplier (16 suppliers from the plan) | Built in **sample** mode | `src/connectors/` |
| Price warehouse (PostgreSQL): searches, every price, bookings | Built | `db/schema.sql` |
| Ranking + margin engine: customer total first, then Horizon margin | Built | `src/brain/rank.ts` |
| "Book it direct" check: resort brand program + consolidator air vs the packager | Built | `directCombos()` in `rank.ts` |
| Net air markup with floor / ceiling, never above published fare | Built | `rank.ts` |
| Ticketing fee per traveler as its own line | Built | `config/settings.json` |
| Flexible dates: +/-3, +/-7, whole month, midweek, shoulder weeks, nearby airports | Built | `src/brain/flex.ts` |
| "Record portal price" for suppliers with no API | Built | desk tab, `POST /api/desk/portal-price` |
| Historical price map: best-day heatmap, lead-time curve | Built (fills from January) | `src/brain/history.ts` |
| Watch-list re-pricing + price-drop alerts to the owning advisor | Built | `src/jobs/watchlist.ts` |
| Settings file Olga and Jennifer can edit (fees, markup, minimum saving) | Built | `config/settings.json` |
| Customer CRM: every inquiry / signup becomes a customer record; trips, spend, margin, notes, tags | Built | desk -> Customers |
| Customer sign-in by email link, My Horizon page | Built (needs an email provider to send links) | `/account` |
| Horizon Circle rewards: 4 levels, travel credit, Escape for Two, friend referrals | Built | `/circle`, `docs/HORIZON-CIRCLE.md` |
| "Come back" list: birthdays, one year since last trip, expiring credit, close to next level | Built | desk -> Come back |
| Tests | 30 passing | `npm test` |

### Rules written into the code
- **No made-up prices.** Every price is either a live supplier return or marked `sample`. The website labels sample prices: "Sample pricing - confirmed by your advisor within one business day."
- **History never sets a price.** It only decides which dates to check first. Sample prices are kept out of history.
- **The customer's total wins.** A channel that pays Horizon more only ranks first when the customer pays the same. The desk shows why a higher-paying channel ranked lower.
- **Same trip only.** A flexible saving compares the same resort / ship / route and the same number of nights. A cheaper different resort does not count as a date saving.
- **Customers never see** net fares, commission, markup or margin. A test checks this.
- **Public claims gate.** No "book early" advice is shown to customers until the data supports it and `publicClaims.showHistoricalAdvice` is turned on.
- **No scraping.** Suppliers with only a portal stay in `portal` mode and an advisor types the price in.

## Phase 1 - January 2027 (registrations land)

Turn each supplier on in the order its account is approved. For each one:

1. Put the real commission rate from the approved account into `src/connectors/suppliers.ts`.
2. Set its mode in the server environment:
   - `CONNECTOR_<ID>=portal` if it only has a website portal (most of them at first). Advisors use "Record portal price".
   - `CONNECTOR_<ID>=live` only after the supplier gives API access. Then write its connector (one file) from the `LiveConnectorNotConfigured` template in `src/connectors/index.ts`.
3. Once every wave-1 supplier is `portal` or `live`, turn sample mode off for good.

Order (Master Plan p. 5-7): ALG / VAX -> Vacation Express -> Delta Vacations -> Centrav -> Sky Bird -> AA Vacations -> CruisingPower / GoCCL -> resort programs.

Also in January:
- Week 1: put the site live on a host with PostgreSQL (see README), real desk logins, nightly backup.
- Week 2: publish the ticketing-fee schedule in `settings.json` (now $35 domestic / $75 international per ticket - inside the plan's $25-50 / $50-100 bands).
- Week 3: first live quotes end to end; check that the warehouse is recording (`price_observations` where `is_sample = false`).
- Week 4: flexible-date display on for destinations with live connectors; first "Deals, honestly" page.

## Phase 2 - February to March 2027
- Wave-2 suppliers: Pleasant Holidays, Classic Vacations, Picasso, more resort-direct programs (`CONNECTOR_PLEASANT=portal` etc.).
- "Deals, honestly" page fed from the desk: an advisor picks a real booked-able option and it is published, itemized, with her name on it.
- Email: connect the email provider (sign-in links and welcome-home emails already use it); add the inquiry confirmation and a new-inquiry alert to the desk.
- Group pages: one page per group with guest registration.

## Phase 3 - Spring 2027
- Heatmaps and lead-time advice from Horizon's own data (already in the desk; switch on for customers only when the data supports the exact wording).
- Price-drop alerts running daily (`JOBS=1` or cron `npm run jobs`).
- Forecasting models: decide then, on the data Horizon actually has.
- ARC review: only if air volume makes the math work (Master Plan p. 9).

## Decisions still needed before launch
| Item | Where to change it | Now set to |
|---|---|---|
| Reply time in the published service standard | `settings.json` -> `serviceStandard.replyWithinBusinessHours` | 4 business hours (placeholder) |
| Ticketing fees | `settings.json` -> `fees` | $35 domestic / $75 international |
| Air markup band | `settings.json` -> `airMarkup` | 8%, floor $25, ceiling $400 |
| Minimum flexible saving worth showing | `settings.json` -> `flexibleDates.minSavingToShowUsd` | $50 |
| Public email and phone | `settings.json` -> `company` | placeholder email |
| Logo | save as `public/img/logo.svg`, set `USE_LOGO_FILE = true` in `public/js/site.js` | simple placeholder mark |
| Advisor photos | add images and swap the initials circles in `home.js` | initials |
| Cruise-line commission rates | `suppliers.ts` | 10% placeholder |
| Delta Vacations tier | `suppliers.ts` | 10% placeholder (not published) |
| Horizon Circle levels, credit %, Escape for Two amount | `settings.json` -> `loyalty` | 1% / 1.5% / 2% / 2%; $10k / $25k / $50k; Escape $1,200 |
| Cruise lines' rebate rules | `settings.json` -> `loyalty.noCreditEarnOrRedeemSuppliers` | Royal Caribbean, Carnival excluded from credit |
| Email provider + session secret | server environment | not set |
