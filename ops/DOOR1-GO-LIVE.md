# Door 1 — One-Link Cloud Connect: Go-Live Runbook

Door 1 lets a seller connect their own Google Drive / Dropbox with a
**read-only** grant; our pull worker copies the folders they pick
server-to-server into the vault staging bucket, and the existing
ingest pipeline (SHA-256 → ClamAV → master / quarantine) takes over.
Spec: `seller-intake-multidoor-spec-2026-11-25.md` (workspace
`new-ideas/idea-2-data-brokerage/`). Code: `server/cloud/`
(providers.js, tokens.js, routes.js, pull-worker.js), seller UI in
`public/deliver.html` / `public/deliver.js`.

**Status (Nov 29, 2026): built and end-to-end tested locally with the
mock provider. NOT deployed. Nothing below has been done yet.**

## The gate that does not move

Andrew Manie's rule binds Door 1 exactly like the other doors: **no
connection, browsing, or transfer for a real seller until their
signed purchase paper is on file.** In code, the submission status
must be `Firmado` or beyond (`Muestra recibida`, `Verificado`,
`Pagado`, `En el vault`). The bypass that exists for testing
(`DOOR1_TEST_MODE=1` + folio listed in `DOOR1_TEST_FOLIOS`) must
never be set on the production service.

## Step 1 — OAuth apps (Miguel's accounts only; ~30–45 min)

These must be created under Miguel's own Google / Dropbox accounts.
Jarvis cannot create them (they are tied to his identity and, for
Google, to a verification review).

### Google Drive
1. Google Cloud Console → create project "DATA Patrimonio".
2. Enable the **Google Drive API**.
3. OAuth consent screen: External, app name "DATA Patrimonio",
   support email hola@dataismoney.ai. Scope: add ONLY
   `https://www.googleapis.com/auth/drive.readonly`.
4. Credentials → OAuth client ID (Web application).
   Authorized redirect URI:
   `https://dataismoney.ai/cloud/callback/google`
5. Copy the client ID + secret → Render env (Step 3).
6. **Verification:** `drive.readonly` is a *restricted* scope. Until
   Google verifies the app, the consent screen shows a warning and
   the app is capped at **100 test users** — add each pilot seller
   as a test user in the consent screen for the pilot phase. Full
   verification (privacy policy URL, demo video, possibly a CASA
   security assessment) is required before opening Door 1 to
   sellers at large. Start it early; it takes weeks.

### Dropbox
1. Dropbox App Console → Create app → "Scoped access", type
   "Full Dropbox" (access type only — the *scopes* stay read-only).
2. Permissions tab: enable ONLY `files.metadata.read` and
   `files.content.read`. Never enable any `.write` scope.
3. Settings: redirect URI `https://dataismoney.ai/cloud/callback/dropbox`.
4. Copy App key + App secret → Render env.
5. Development mode allows up to 5 linked users — enough for the
   pilot. Apply for production mode before opening to sellers.

## Step 2 — Secrets (generate, paste into Render, never into git)

```
DOOR1_TOKEN_KEY    = openssl rand -base64 32
DOOR1_STATE_SECRET = node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```
`render.yaml` already carries all Door 1 keys as `sync: false`
placeholders; set the values in the Render dashboard for the
`data-patrimonio` service.

## Step 3 — Deploy (MIDNIGHT WINDOW ONLY)

Site rule (Miguel, Nov 26): deploys happen **12:00 AM–5:00 AM ET**.
1. Push the Door 1 commits to the repo Render deploys from.
2. In Render, set: `DOOR1_ENABLED=1`, `DOOR1_PUBLIC_BASE_URL=https://dataismoney.ai`,
   `DOOR1_TOKEN_KEY`, `DOOR1_STATE_SECRET`, `GOOGLE_OAUTH_CLIENT_ID`,
   `GOOGLE_OAUTH_CLIENT_SECRET`, `DROPBOX_APP_KEY`, `DROPBOX_APP_SECRET`.
   Do NOT set `DOOR1_TEST_MODE` / `DOOR1_TEST_FOLIOS` / `DOOR1_MOCK_ROOT`.
3. Deploy inside the window; watch the boot log for
   `door1: cloud connect enabled · providers: google, dropbox`.
4. Smoke test with a TEST folio + a test Google account added as a
   consent-screen test user: connect → browse → pull a small folder
   → confirm the files land via the team panel (Vault tab) and the
   corpus stays locked until verified.
5. Confirm the existing delivery page and `/u/` crew links still work.

## How it behaves (for the team)

- The pull worker runs inside the web service and claims
  `cloud_pull` jobs from the shared jobs queue. Files land in
  staging exactly like direct uploads; ingest treats them the same.
- The seller's progress lives on their delivery page (files copied /
  total, per-file states) and advances only on real events.
- Disconnect (seller, anytime) wipes our token copy and halts a
  running pull at the next file boundary. Data already in the
  master vault is governed by the signed paper, not the connection.
- Google-native files (Docs/Sheets/Slides) are **skipped with a
  plain-language note** in v1 — they are not exported. Sellers are
  told to export as PDF/Office and upload, or ask the team.
- Audit actions: `cloud.connected`, `cloud.pull_created`,
  `cloud.pull_started`, `cloud.file_staged`, `cloud.file_failed`,
  `cloud.pull_done`, `cloud.pull_failed`, `cloud.pull_halted`,
  `cloud.disconnected`, `cloud.connect_failed`.
