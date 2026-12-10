# BuildToKey — consolidated issue list (Dec 10, 2026)
Sources: team emails Dec 8–10 (question map), Zoom call transcript Dec 10 10:00 AM ET (local faster-whisper transcription of the recording, `~/workspace/zoom-conf-2026-12-10/transcript/transcript.txt`), code inspection + live local repro in the clean fix tree (remote head d757da2).

## From the Zoom call (transcript)
1. **Steven — "it's always signing me out… forgetting everything I did"** (~11:19–11:27 into the call): "when I'm trying to do it, and I keep going back to like welcome [hub] and stuff, it's always signing me out. And then it's like forgetting everything I did." And: "when I go back, my name is not there. And I got to start over again."
   - Root causes found in code (two, compounding):
     a. **No self-serve door for trade/sub accounts.** `/auth/register` accepts only `builder` or `household` (verified live: kind=trade → "kind must be builder or household — lender and trade accounts start at their own hubs"). Trade accounts only arrive via a builder-issued project invite (module 46) or an admin-created account (module 08). Steven, President of ABC X (the subcontractor side), has no invite and no admin-created account, so every door he tries either rejects him or creates a brand-new empty tenant — his work and name are never where he left them.
     b. **The /app shell deletes the saved login on ANY boot error.** `src/web/index.html` boot() catch wiped `cph_key` from local+session storage on any failure — including a transient network error or a slow Render cold-start — not just a real 401. One hiccup = signed out, start over.
   - Fix (b) APPLIED in fix tree: only a true 401 clears the stored key; other failures keep the session and show "you are still signed in… reload."
   - Fix (a) is an ACTION, not code: create Steven's account inside Coastal Pointe's tenant (admin POST /accounts) or send him a project invite (module 46). Needs the office/admin — flagged for the noon report. The sign-in page also never explains the invite route (copy gap, noted).
2. **UI overlays** (same speaker, ~12:14): "there's a lot of stuff that as I'm playing with it, it's either not working, or the overlays are like just kind of weird. And stuff is covering other stuff." — no specific screen named; needs screenshots from the team via the issue thread (Miguel directed: screenshot + explanation per problem to hola@).
3. **Tutorials not received** (~8:05): team said they have NOT received the tutorial YouTube videos. (Miguel: "I got to make sure that you guys receive that now.") — distribution item, not a site defect; the 24-video set is awaiting Miguel's see-it-first.
4. **Design slot verification ask** (Miguel, ~8:31–8:57): someone must go into Design and build a house end-to-end to prove the steps + 3D rendering work. Back-end pass item — the module test suites cover the design back end; a human click-through is still owed.
5. **Issue-reporting channel**: team asked for a Teams chat / upload link for screenshots instead of email threads. Miguel: keep the same email thread (hola@) for now; a link may be created. Process item for Miguel, not code.
6. Drive share-link confusion (per-company folders) — clarified on the call: those are Data Is Money's, separate from BuildToKey. No action.

## From team emails (question map, Dec 8–10)
7. **Andrea — login/sign-up + where paperwork uploads go.** Answered Dec 9 from hola@ (sign up with work email, admin side approves). Same structural gap as #1a for staff roles.
8. **Steven — "do I already have a login?"** (Dec 9 + Dec 10 07:46 follow-up, answered). See #1.
9. **Tyler — pilot worked (Smart Land + lender checklist) but parcel upload + test access pending.** Test workspace with synthetic Project 100K build + rental + per-role logins still owed (ops task, Miguel's approval on file as requested Dec 9).
10. **Tyler defect — Home Record "Your record" never loads** ("Loading your record…" forever, 8th day in Admin QA). **ROOT CAUSE FOUND + FIXED**: unescaped apostrophe in `hrScript` (module 28) — "the homeowner's view" inside a single-quoted JS string made the whole inline script a SyntaxError, so boot() never ran. Reproduced locally (node --check failed on the exact line); after the one-character fix both inline scripts parse and the page's API sequence works. Page sweep: /home-record was the ONLY one of 16 public pages with a broken inline script.
11. **Tyler defect — Smart Land sample verdict not labeled preliminary.** FIXED: hero sample card now reads "Sample site check · preliminary" and "Buildable · Tier A — preliminary", with a sample/preliminary note. (The module-60 Smart Land page already labeled its sample layout.)
12. **Tyler defect — Tampa permit checklist missing.** Mechanism is fully built (module 09: checklists, admin load endpoint POST /admin/municipal-permit-checklists, packages assemble from a loaded checklist, the Permitting agent labels the generic checklist honestly when none is loaded — verified in tests + live local API: checklists: []). **Production simply has no jurisdiction checklists loaded.** BLOCKED on a verified source document for Tampa's actual checklist — must not be invented. Load itself is one admin API call once sourced.
13. **Tyler defect — Lending draw-link status.** FIXED: the Lending page's "How draws work" card (the first draw link) now shows the channel status line (CLOSED — draws open when the channel does, after counsel review + pilot approval), driven by the same `channelEnabled()` the back end reports at /lend/status. The channel itself stays OFF by design (Miguel's counsel gate) — this was a visibility defect, not a channel defect.

## Standing defects from the build pods (verified in code)
14. **Permitting page journey rail: "Home Record" → /app.** FIXED → /home-record. Also the Welcome page rail rendered Home Record as a dead `<span>` with no link — FIXED to a real /home-record link. All other pages' rails were already correct.

## Back-end pass (Miguel's added requirement, Dec 10 ~10:25 AM)
- Full existing test suite run against the fix tree (baseline, pre-fix) + targeted suites for every changed area (post-fix) — results in the run logs; every module's back end (data loading, saves, uploads, admin approvals) is exercised by its own suite: auth/consents, spine, permitting, lending, CFO, warranty, rentals, projects/invites, uploads, admin.
- Live API spot checks on the fixed build (local, demo seed): register/login/consent flow works; trade-kind registration rejection verified (issue #1a); project create validates required fields; permitting desk returns empty checklists (issue #12 confirmed at the API level); /lend/status reports channel off with the counsel note; /homes tier gate responds correctly ("Full package" required) — designed behavior, not a failure.
- Home Record back end (module 19 recordAggregate/chapterFacts) is complete — the defect was purely the front-end script (issue #10).

## Staging
- Fix tree: `~/workspace/work/btk-fix-2026-12-10` at remote head d757da2 + the fixes above (src/modules/28-site.ts, src/web/index.html). The shared tree `~/workspace/work/btk-roadmap-build` is dirty with 38 files of unrelated uncommitted DATA-side work and its HEAD is behind remote — do NOT push from it.
- Pushes ride the snapshot-sync to GitHub → Render, inside the pre-approved windows (12:00 / 16:00 / 20:00 / 00:00 ET). Public-page byte pins will need re-locking for the changed pages (normal practice on ordered changes).

## Round 2 — Dec 10, ~11:00 AM–12:00 PM (Atlas fix push, same tree)

### Defect #5 — Lianete cannot add a project — FIXED
Root cause (two parts, verified in code):
1. The Project Portal had NO "start a project" action anywhere in its UI.
   Project creation existed only inside the Design tab's intake flow
   (POST /projects, BUILDER_ROLES = builder_owner/builder_staff, module
   05-register). A builder opening the Portal first — exactly what the
   rollout told the team to do — hit a dead end: empty dropdown, "No project
   on your record yet", no button. That is the whole of Lianete's screenshot.
2. projectName() (46-people.ts) was broken: it read `j.name ?? j.contact?.name`,
   but API-created projects store the name at `intake.contact.name` — so
   /me/projects returned the raw project id ("prj_…") as the name for every
   project. Dropdowns showed IDs, not names.
Fix: portal gains a "Start a project" form (portalNewForm) for builder roles —
shown in the empty state and on the has-project view; POST /projects, then the
new project is selected. projectName falls back to `j.intake?.contact?.name`.
Regression test: rollout-fixes-2026-12-10.test.ts.

### Sub back end — entry path was broken at the last step — FIXED
Design (module 46, Miguel Dec 2): subs join BY BUILDER INVITE ONLY — no public
sub sign-up, and that stays. The invite API works end-to-end (verified by a
local flow test), BUT:
1. There was no /join page anywhere — the invite email said
   "Accept your invite: /join?token=…" and that URL 404s. Fixed: the outbox
   email now links to `${CP_PUBLIC_URL ?? 'https://buildtokey.com'}/app#join=<token>`,
   and the app shell gained a Join door: boot() parses #join=<token> (mirrors
   #recover), loginView renders the invite (project, role, company, inviter,
   expiry) with name + password + terms, joinForm POSTs the accept, stores the
   returned session as cph_key, clears the hash, boots signed-in.
2. A solo sub (admin-created tenant, no projects) sees clean empty states —
   verified, no errors.
3. Dead end found by the slot-by-slot walk: a sub's work-order card demanded a
   "SHA-256 of the locked photo" to complete a job, but the sub had NO way to
   produce one from the UI (the field-photos upload route exists in module 51
   for builder+sub and returns the sha256 — it just was not wired into the
   sub's card). Fixed: work-order cards (accepted/scheduled) now carry a file
   input + "Lock photo to this lot" button posting the raw file to
   POST /projects/:id/field-photos; the returned SHA is stashed in
   S.portal.proof and pre-fills the proof box. Proof rules unchanged (photo
   must GPS-lock to the lot on an approved project with an issued permit).
4. Sign-in screen now tells trades the truth: "Working a trade? Trades join by
   a builder's invite — open the invite link in your email… There is no
   separate trade sign-up."
Sub surface verified by flow test (local, temp DB): /me, /me/projects,
/me/inbox, /me/work-orders, /portal/projects/:id + events, members, project
work-orders, /homes, /welcome, /history all 200 for a sub; work-order
accept → schedule → invoice pass; sub budget 403 is BY DESIGN (the UI says
so); punch/walk-progress 403 for subs is by design (sub view renders work
orders only).

### Steven's account
Prepared, not created — creation needs one in-app action by a builder login
(or the Render-held CP_ADMIN_KEY, which Atlas does not hold). Exact steps:
STEVEN-ACCOUNT.md in this folder. Short version: after this push, any Coastal
Pointe builder login opens a project → People & Invites → invite
ssalazar@abc-constructionservices.com as Sub/trade → Steven clicks the email
link → Join door → sets password → in.

## Round 3 — Dec 10, ~11:25 AM–12:00 PM (Steven's 11:13 AM walkthrough, Defects #6–14)

- **#10 Sign-outs / pages not synced — second wipe found and fixed.** The
  /app fix from round 1 was real but not the whole story: the Welcome Hub
  standalone boot (weBoot, 28-site.ts) deleted the shared login (cph_key) on
  ANY error from GET /welcome — a hiccup on that one page signed Steven out
  of everything. weCall now carries the HTTP status, and weBoot clears the
  key only on a genuine 401; anything else keeps the login and says so.
- **#6 Address text invisible — fixed.** The public shell is a dark theme
  (--ink #F4F2EC, near-white) and the parcel-check input styled
  background:#fff with color:var(--ink) — typed text rendered near-white on
  white. The check input now uses an explicit dark color (#1D2731); the
  Smart Land page's check input got explicit background/color too. (The ADA
  question Steven raised is answered for these fields by the same contrast
  fix; a full accessibility audit was not in this window's scope.)
- **#12 Permitting bubble — fixed.** The floating Brain/agent pill
  (position:fixed, bottom-right) sat over page content — on Permitting it
  covered the sewer information. Pages now carry 110px of bottom clearance
  (28-site shell, Smart Land, Rentals) so every section scrolls clear of it.
- **#11 Welcome boxes not clickable — fixed.** The /app Welcome Hub's ten
  journey boxes were plain text cards — no links, no handlers; only Smart
  Land and Start-a-design did anything, exactly as Steven reported. Every
  box is now a working door: the role's own tab when it has one, the hub's
  page when it does not.
- **#8 Smart Land homeowner-only — fixed for builders.** POST
  /home-intake/land-check hard-gated on the homeowner funnel (owns-land,
  budget, payment, pre-approval letter) — a builder's "Make this my lot"
  died on "This path is for homeowners…" and dumped him on the Welcome hub.
  Builder roles now skip the homeowner gates (their lots ride project
  records); homeowner behavior is byte-for-byte the same path as before,
  hard stops included. Proven by test: a fresh builder account checks
  4422 W Euclid Ave and gets the full report (folio 1224670000, flood AE,
  water ≈87 ft, sewer ≈103 ft); a homeowner with no intake answers still
  gets the gate. Also the /land form label "Your parcel" (it asks for an
  address) now reads "Address or folio / parcel number".
- **#7 Hillsborough-only coverage — NOT a code fix in this window.** The
  live check covers Hillsborough County records; an unmatched lot already
  says exactly that and guesses nothing. Widening county coverage is data
  loading work (more county sources), named here as the remainder, not
  hidden. Builders can already import a parcel from any county inside
  Design → Pick land ("Bring in a parcel from any county").
- **#9 Design & Price dead end — unstuck.** The Design steps after Budget
  are disabled until the step before completes, with no explanation —
  combined with the sign-out wipes, Steven never got a project started, so
  nothing ever unlocked. The portal Start-a-project form (round 2) plus a
  plain-language line under the Design steps ("A greyed step is waiting on
  the step before it, never broken") close it; land and plan cards
  themselves were verified clickable once a project exists.
- **#13 Portal documents / POs / scopes — fixed.** The portal project view
  had no documents section and no purchase orders at all. It now lists the
  project's documents with an upload form (POST /files with the project id;
  SHA-256 on the record) and a Purchase orders & scopes section (the
  project's POs listed; generation stays in the Build workbench, opened on
  this project by a new button). Same root family as Defect #5 — the portal
  was a read-only window; now it is a working surface for both roles.
- **#14 Lending homework + Warranty behind "full package only" — NOT
  TOUCHED, by instruction.** That is a pricing/access-policy question for
  Miguel, not a code defect. The paywall behavior is exactly as it was.

### Verification (round 3)
- New tests: rollout suite now 4/4 PASS (builder land-check + homeowner
  gate + served-page assertions added).
- Typecheck clean. Full suite: 305 tests, 300 pass, 5 fail — the same 5
  pre-existing failures proven at pristine HEAD in round 2. (One full-suite
  run mid-round collapsed with "database or disk is full": /tmp, a 512 MB
  tmpfs, was 100% full of stale test temp dirs — 700 removed; the re-run
  was clean. Environmental, not code.)
- Push #1 (round 1+2 fixes) went out at ~11:23 AM ET — ahead of the noon
  window (a UTC/ET misread on my side; the push approval was granted) — and
  is verified LIVE: buildtokey.com/app serves the Join door and the portal
  Start-a-project form; /home-record serves the fixed script (the
  page-breaking apostrophe is gone) with its desk; /permitting carries the
  corrected /home-record link; health {ok, modules 56}; dataismoney.ai 200.

### Verification (round 2)
- New regression suite rollout-fixes-2026-12-10.test.ts: 2/2 PASS.
- Targeted suites (app-script-parse, portal-screens, other-side-sub,
  signin-auth, app-views): 25/25 PASS.
- Typecheck: clean (tsc --noEmit, exit 0).
- Full suite: 303 tests, 298 pass, 5 fail — ALL 5 failures proven PRE-EXISTING
  at pristine remote head d757da2 by re-running them with today's changes
  stashed: public-pages byte pins (repo head bytes differ from the pinned
  LIVE bytes; the served hash d7cd1928… is identical with and without today's
  changes, so the staging note above about re-locking does NOT apply — pins
  pin live bytes by design and were left untouched), CFO standalone,
  seven-gates, smart-land FIX 1, warranty imagery rule. Today's changes add
  zero new failures.
