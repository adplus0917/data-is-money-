# Horizon Travel Group - website, agency desk and Horizon Brain

One Node.js app that serves:
- the public website (`/`, `/jets`, `/deals`, Spanish with `?lang=es` or `/es`)
- the agency desk for Olga and Jennifer (`/desk`)
- the Horizon Brain: supplier fan-out, price warehouse, flexible dates, ranking and margin
- the customer CRM, customer sign-in (`/account`) and the Horizon Circle rewards program (`/circle`) - see `docs/HORIZON-CIRCLE.md`

The plan behind it is in `ROADMAP.md` and the Master Plan PDF.

## Run it on a computer (5 minutes)

Needs Node.js 20 or newer.

```bash
npm install
DESK_TOKENS="olga:pick-a-long-random-token,jennifer:another-long-random-token" npm start
```

Open http://localhost:3000 for the site and http://localhost:3000/desk for the desk (sign in with the token after the colon).

Without `DATABASE_URL` it keeps everything in memory, so data is lost on restart. That is fine for trying it out, not for real use.

## Run it for real (with the price warehouse)

1. Create a PostgreSQL database (any host: Render, Railway, Supabase, AWS RDS, DigitalOcean).
2. Set these environment variables on the server:

| Variable | Example | What it does |
|---|---|---|
| `DATABASE_URL` | `postgresql://user:pass@host:5432/horizon` | The price warehouse. Tables are created automatically on start (`db/schema.sql`). |
| `DESK_TOKENS` | `olga:...,jennifer:...` | Desk logins. Use 32+ random characters each. |
| `PORT` | `3000` | Web port. |
| `JOBS` | `1` | Run the watch-list re-pricing on this server (only on one server). |
| `WATCHLIST_EVERY_HOURS` | `24` | How often. |
| `CONNECTOR_<SUPPLIER>` | `CONNECTOR_ALG_VAX=portal` | `sample`, `portal`, `live` or `off` per supplier. Default: wave-1 = sample, wave-2 = off. |
| `SUPPLIER_TIMEOUT_MS` | `8000` | A slow supplier is skipped, not waited on. |
| `PUBLIC_SEARCH_PER_MINUTE` | `10` | Public search limit per visitor. |
| `SESSION_SECRET` | 32+ random characters | Signs customer sign-in cookies. Required in production. |
| `PUBLIC_URL` | `https://horizontravelgroup.com` | Used in sign-in links in emails. |
| `RESEND_API_KEY`, `MAIL_FROM` | `re_...`, `Horizon Travel <hello@...>` | Sends emails. Without them, emails are saved in desk -> Emails, not sent. |
| `NODE_ENV` | `production` | Turns on production safety checks. |

3. `npm start`.
4. Nightly backup: `pg_dump "$DATABASE_URL" > horizon-$(date +%F).sql` (most hosts have this built in - turn it on). The warehouse data is Horizon's asset.

Supplier ids: `alg_vax, vacation_express, delta_vacations, aa_vacations, pleasant, classic, centrav, skybird, vax_air, palace, iberostar, aic, hyatt_inclusive, riu, royal_caribbean, carnival`.

## Change prices, fees and rules without a programmer

Edit `config/settings.json`, then restart. Fees, air markup band, minimum flexible saving, service-standard hours, advisors, watch list.

## Tests

```bash
npm test        # 30 tests: pricing, ranking, flexible dates, history, rewards, sign-in, API, privacy of margins
npm run typecheck
```

## How the code is laid out

```
config/settings.json      rules Olga and Jennifer can change
db/schema.sql             PostgreSQL warehouse + desk tables
src/server.ts             starts the web server (+ jobs if JOBS=1)
src/app.ts                routes, security headers, errors
src/routes/public.ts      website API - customer-safe view only
src/routes/desk.ts        desk API - margin, portal prices, bookings, history
src/connectors/           one connector per supplier; suppliers.ts holds rates and resorts
src/brain/search.ts       fan-out to all suppliers in parallel, records every price
src/brain/rank.ts         commission, net-air markup, fees, direct-vs-package, ranking
src/brain/flex.ts         flexible dates, midweek, shoulder weeks, nearby airports
src/brain/history.ts      heatmap, lead-time curve (real prices only)
src/jobs/watchlist.ts     scheduled re-pricing + price-drop alerts
public/                   website and desk pages (plain HTML, CSS, JS)
src/loyalty/engine.ts     Horizon Circle rules: levels, credit, cap, expiry (no database)
src/loyalty/service.ts    bookings, mark completed, referrals, Escape for Two, come-back list
src/auth.ts               customer sign-in links and session cookies
src/mailer.ts             email outbox + sending
src/routes/account.ts     sign-in and My Horizon API
docs/HORIZON-CIRCLE.md    the rewards program, its costs and its limits
test/                     tests
```

## Not done yet (honest list)
- **Live supplier connectors.** Every supplier runs on sample prices until its account and API access exist. Most will start as `portal`.
- **Email provider.** The code writes every email to an outbox; it only sends once `RESEND_API_KEY` and `MAIL_FROM` are set.
- **Real logo and advisor photos** (placeholders in place).
- **Deals page content** (empty until January, by design).
- Sample prices are invented for testing - they are not market prices and must never be quoted.
