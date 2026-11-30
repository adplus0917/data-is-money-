#!/usr/bin/env bash
# run-baseline.sh — the README bootstrap on top of start-local.sh, then the
# baseline e2e. Assumes a FRESH database dp2 (see the reset instructions in
# start-local.sh — the e2e tampers with an audit entry at the end by design).
# Full output is captured to tests/door1/baseline-e2e-output.txt.
#
# Flow (mirrors tests/vault/README.md):
#   1. generate test files (ar-aging.xlsx / contrato.pdf / eicar.txt)
#   2. create buckets: staging master viewing quarantine
#   3. web server on :3100 (STAGING keys only, ADMIN_PASSWORD from README)
#   4. ops/db-roles.sql (dp_ingest / dp_builder / dp_dataroom logins)
#   5. data room on :4100 (as dp_dataroom)
#   6. node tests/vault/e2e.js   (ingest/builder workers are run by the
#      e2e itself via --once, as dp_ingest / dp_builder)
set -u
DOOR1="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$DOOR1/../.." && pwd)"
LOGS="$DOOR1/logs"; mkdir -p "$LOGS"
export PATH="$DOOR1/bin:$PATH"
cd "$REPO"

wait_http() { # $1 url, $2 name
  for i in $(seq 1 30); do
    if curl -s -o /dev/null "$1" 2>/dev/null; then echo "  ✓ $2 up ($1)"; return 0; fi; sleep 1
  done; echo "  ✗ $2 did not come up — see $LOGS/"; return 1
}

echo "== 1. test files =="
node tests/vault/make-files.js || exit 1

echo "== 2. buckets =="
bash -c '. tests/vault/env.sh; st; ma; vi; qu; node ops/setup-buckets.js staging master viewing quarantine' || exit 1

echo "== 3. web server on :3100 =="
bash -c '. tests/vault/env.sh; st; export ADMIN_PASSWORD=test-password-123 PORT=3100 CLAMD_HOST=localhost DATAROOM_URL=http://localhost:4100; nohup node server/index.js </dev/null >>"'"$LOGS"'/web.log" 2>&1 & echo $! >"'"$LOGS"'/web.pid"'
wait_http http://localhost:3100/health "web" || exit 1

echo "== 4. db roles =="
psql -h localhost -p 5433 -U postgres dp2 -f ops/db-roles.sql || exit 1

echo "== 5. data room on :4100 =="
bash -c '. tests/vault/env.sh; vi; export DATABASE_URL=postgres://dp_dataroom@localhost:5433/dp2 DATAROOM_PORT=4100 DATAROOM_MAX_PAGES_PER_MIN=12; nohup node vault/dataroom/server.js </dev/null >>"'"$LOGS"'/dataroom.log" 2>&1 & echo $! >"'"$LOGS"'/dataroom.pid"'
wait_http http://localhost:4100/health "dataroom" || exit 1

echo "== 6. e2e =="
node tests/vault/e2e.js 2>&1 | tee "$DOOR1/baseline-e2e-output.txt"
exit "${PIPESTATUS[0]}"
