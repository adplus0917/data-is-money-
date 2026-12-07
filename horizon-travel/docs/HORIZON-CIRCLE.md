# Horizon Circle - CRM, customer sign-in and rewards

## What a customer gets

| Level | Completed trips in a calendar year | Back as travel credit | Extra |
|---|---|---|---|
| Explorer | first trip | 1% | Named advisor, birthday / anniversary trip ideas |
| Voyager | $10,000+ | 1.5% | Horizon ticketing fees waived, first look at deals |
| Navigator | $25,000+ | 2% | Fees waived, welcome amenity requested at every resort, priority replies |
| Horizon | $50,000+ | 2% | **Escape for Two** once a year: up to $1,200 toward a 3-night all-inclusive for two |

- **Bring a friend:** when a friend joins with your link and comes home from their first trip, you each get $100 credit.
- You join automatically with your first inquiry. Nothing to sign up for.
- Credit is posted **after the trip is completed**, never before. It lasts 24 months. Escape for Two lasts 12 months.
- Status is kept for all of the next calendar year.
- Every number above lives in `config/settings.json` -> `loyalty` and can be changed without a programmer.

## Why it pays for itself

Two guardrails are in the code:
1. **Credit only after travel.** A cancelled booking earns nothing, and credit used on a cancelled booking goes back to the customer.
2. **Cap per trip:** the % credit on any one trip is never more than **35% of what Horizon actually earned** on that trip (`maxShareOfMarginPct`). A thin-margin trip (for example an air-only ticket) cannot give away more than it made.

What it costs, assuming Horizon earns about 9% of a package total (10-15% commission on the resort part):

| Customer spends in a year | Horizon earns (about 9%) | Rewards cost | Share of Horizon's earnings |
|---|---|---|---|
| $5,000 (Explorer) | $450 | $50 | 11% |
| $15,000 (Voyager) | $1,350 | $225 | 17% |
| $30,000 (Navigator) | $2,700 | $600 | 22% |
| $50,000 (Horizon) | $4,500 | $1,000 + up to $1,200 Escape* | about 46% |
| $80,000 (Horizon) | $7,200 | $1,600 + up to $1,200 Escape* | about 37% |

\* Horizon books the Escape for Two through a packager, so it earns commission on that trip too. The real cost is about $1,080, not $1,200.

**The decision for Miguel:** the top level is generous right at $50,000. Two ways to tighten it, if wanted: lower `escapeForTwoUsd` to $1,000, or raise the Horizon level to $60,000. A "free trip for two" in full (about $2,500-$3,500 for flights and a resort) would cost more than half of what a $50,000 customer earns Horizon, so the code gives a credit with a cap instead.

## Rules that limit what we can offer

- **Cruise lines.** Royal Caribbean and Celebrity ban agency rebates. Carnival bans advertising them, and that ban covers phone calls and in-person talks too. So in the code, Royal Caribbean and Carnival trips **count toward status but earn no credit, and credit cannot be used on them** (`noCreditEarnOrRedeemSuppliers`). Confirm each line's current policy in CruisingPower / GoCCL at registration. The rules quoted here are from news reports, not the lines' current agent agreements.
- **Florida.** Florida's seller-of-travel law has strict rules for promotional "vacation certificates": ads that use words like "free" or "prize" must say "THIS IS NOT A FREE OFFER", and it is illegal to tell someone they won a prize unless it is true. Escape for Two is an earned credit on a customer's own account, not a certificate offered to the public. The wording on the site never says "free trip" or "prize". The master plan's flag still applies: review this with a lawyer before marketing to Florida residents.
- **Credit has no cash value** and is only used on trips booked through Horizon (this is in the small print on `/circle`).

## The CRM (desk -> Customers)

- **Every inquiry and every Founding Traveler signup creates or updates a customer record**, matched by email.
- Each record shows: level, money spent this year and last year, lifetime spend and lifetime Horizon margin, credit balance, trips, inquiries, who referred them, notes, tags and birthday.
- **Booking flow:** in the inquiry, Record the booking (supplier, trip, total, margin, dates, any credit used). After the trip, press **Mark completed**. That posts the credit, checks for Escape for Two and pays any referral credit, then emails the customer.
- **Manual credit changes** need a reason and are capped at $250. Larger amounts need Miguel's approval (`maxManualAdjustUsd`).

## The "Come back" list (desk -> Come back)

Who to contact this week, and why:
- birthday in the next 30 days
- about a year since their last trip, with nothing booked (rebook)
- more than a year since their last trip (check in)
- credit expiring in the next 60 days
- within 20% of the next level this year
- Escape for Two not used yet

## Customer sign-in (My Horizon, `/account`)

- No passwords. The customer types their email and gets a one-time sign-in link, valid for 20 minutes.
- The form gives the same answer for every email, so it never reveals who is a customer.
- Only a scrambled (hashed) copy of each link is stored. Sessions are signed cookies that last 30 days.
- My Horizon shows: level and progress to the next one, credit (and what is expiring), Escape for Two, trips, requests, credit activity, their friend link, and their details (birthday, phone, opt-in for deals).
- Customers never see Horizon's margin, net fares or the advisors' notes. A test checks this.

## What has to be set up before it is live

| Item | Setting |
|---|---|
| Email provider (needed for sign-in links and "welcome home" emails) | `RESEND_API_KEY`, `MAIL_FROM` (any provider works - only `src/mailer.ts` changes) |
| Session secret | `SESSION_SECRET` - 32+ random characters, required in production |
| Site address used in emails | `PUBLIC_URL`, e.g. `https://horizontravelgroup.com` |
| Until email is set up | Emails are saved in desk -> Emails and marked "not sent" |
