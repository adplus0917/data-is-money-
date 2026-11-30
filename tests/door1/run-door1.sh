#!/usr/bin/env bash
# run-door1.sh — Door 1 (one-link cloud connect) end-to-end test driver.
# Uses the local harness from start-local.sh (embedded Postgres :5433,
# s3rver :4568, fake ClamAV :3310) and the MOCK cloud provider — no real
# OAuth accounts. Proves: signed-paper gate → connect (OAuth-shaped flow)
# → browse → server-to-server pull into staging → existing ingest
# pipeline (master / quarantine / checksum-mismatch) → verification
# gate → viewing copy → revocation halting a pull mid-flight.
set -u
DOOR1="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$DOOR1/../.." && pwd)"
export PATH="$DOOR1/bin:$PATH"
cd "$REPO"
OUT="$DOOR1/door1-e2e-output.txt"
exec > >(tee "$OUT") 2>&1

wait_http() { for i in $(seq 1 30); do if curl -s -o /dev/null "$1" 2>/dev/null; then echo "  ✓ $2 up"; return 0; fi; sleep 1; done; echo "  ✗ $2 did not come up"; return 1; }

echo "== 0. local harness (postgres, s3rver, fakeclamd) =="
# NOTE: s3rver binds "localhost" (::1 only), so start-local.sh's IPv4
# port check false-negatives on it; check/start each service directly.
psql -h localhost -p 5433 -U postgres dp2 -At -c "select 1" >/dev/null 2>&1 || { bash tests/door1/start-local.sh || exit 1; }
echo "  ✓ PostgreSQL on :5433 (db dp2)"
if ! curl -s -o /dev/null --max-time 3 http://localhost:4568/; then
  ( export NODE_PATH="$DOOR1/node_modules"; nohup node tests/vault/s3.js > "$DOOR1/logs/s3rver.log" 2>&1 & )
  for i in $(seq 1 20); do curl -s -o /dev/null --max-time 2 http://localhost:4568/ && break; sleep 1; done
fi
echo "  ✓ s3rver on :4568"
if ! (exec 3<>/dev/tcp/127.0.0.1/3310) 2>/dev/null; then
  nohup node tests/vault/fakeclamd.js > "$DOOR1/logs/fakeclamd.log" 2>&1 &
  for i in $(seq 1 20); do (exec 3<>/dev/tcp/127.0.0.1/3310) 2>/dev/null && break; sleep 1; done
fi
echo "  ✓ fakeclamd on :3310"
( . tests/vault/env.sh; st; ma; vi; qu; node ops/setup-buckets.js staging master viewing quarantine ) || exit 1
echo "  ✓ buckets created (staging master viewing quarantine)"

echo "== 1. mock seller cloud =="
node tests/door1/make-mockcloud.js || exit 1
[ -f "$DOOR1/.token-key" ] || node -e "require('fs').writeFileSync('$DOOR1/.token-key', require('crypto').randomBytes(32).toString('base64'))"
export DOOR1_TOKEN_KEY="$(cat "$DOOR1/.token-key")"
rm -f "$DOOR1/state.json"

WEBPID=""
kill_port3100() {
  local p
  p="$(ss -ltnp 2>/dev/null | grep ':3100' | grep -o 'pid=[0-9]*' | head -1 | cut -d= -f2)"
  if [ -n "$p" ]; then
    kill "$p" 2>/dev/null
    for i in $(seq 1 15); do curl -s -o /dev/null --max-time 2 http://localhost:3100/health 2>/dev/null || break; sleep 1; done
    kill -9 "$p" 2>/dev/null; sleep 1
  fi
}
trap 'kill "$WEBPID" 2>/dev/null' EXIT
kill_port3100   # a previous run may have left a web behind — never test against a stale server
start_web() { # $1 = DOOR1_TEST_FOLIOS, $2 = DOOR1_MOCK_SLOW_MS
  kill_port3100
  (
    . tests/vault/env.sh; st
    export PORT=3100 ADMIN_PASSWORD=test-password-123 SESSION_SECRET=door1-test-secret UPLOAD_DIR=/tmp/door1-uploads
    export DOOR1_ENABLED=1 DOOR1_TEST_MODE=1 DOOR1_MOCK_ROOT="$DOOR1/mockcloud"
    export DOOR1_PUBLIC_BASE_URL=http://localhost:3100
    export DOOR1_TOKEN_KEY="$DOOR1_TOKEN_KEY" DOOR1_STATE_SECRET=door1-test-state-secret
    export DOOR1_TEST_FOLIOS="$1" DOOR1_MOCK_SLOW_MS="$2"
    exec node server/index.js
  ) > "$DOOR1/logs/web-door1.log" 2>&1 &
  WEBPID=$!
  wait_http http://localhost:3100/health "web (door1 env)" || { tail -20 "$DOOR1/logs/web-door1.log"; exit 1; }
  grep -m1 "door1: cloud connect enabled" "$DOOR1/logs/web-door1.log" || true
}

echo "== 2. phase A — signed-paper gate closed =="
start_web "" ""
node tests/door1/e2e-door1.js A || exit 1
FOLIO="$(node -pe "JSON.parse(require('fs').readFileSync('tests/door1/state.json','utf8')).folio")"
echo "  test folio: $FOLIO"

echo "== 3. phase B — connect, browse, pull =="
start_web "$FOLIO" ""
node tests/door1/e2e-door1.js B || exit 1

echo "== 4. tamper one staged file (checksum-mismatch proof) =="
KEY="$(psql -h localhost -p 5433 -U postgres dp2 -At -c "select staging_key from upload_files where folio='$FOLIO' and original_name='clientes.csv'")"
( . tests/vault/env.sh; st; node tests/door1/tamper.js "$KEY" ) || exit 1

echo "== 5. ingest worker (existing vault pipeline) =="
( . tests/vault/env.sh; st; ma; qu; export CLAMD_HOST=localhost; node vault/ingest-worker.js --once ) || exit 1

echo "== 6. phase B2 — pipeline outcomes + verification gate =="
node tests/door1/e2e-door1.js B2 || exit 1

echo "== 7. viewing builder =="
( . tests/vault/env.sh; ma; vi; node vault/viewing-builder.js --once ) || exit 1
node tests/door1/e2e-door1.js B3 || exit 1

echo "== 8. phase C — revocation halts a pull mid-flight =="
start_web "$FOLIO" "700"
node tests/door1/e2e-door1.js C || exit 1

kill "$WEBPID" 2>/dev/null
echo "== Door 1 e2e complete =="
