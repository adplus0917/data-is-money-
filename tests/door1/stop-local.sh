#!/usr/bin/env bash
# stop-local.sh — stop everything start-local.sh / run-baseline.sh started:
# web (:3100), data room (:4100), s3rver (:4568), fakeclamd (:3310) and the
# embedded PostgreSQL launcher (:5433; SIGTERM lets it stop the cluster
# cleanly — data in tests/door1/pgdata is kept).
set -u
DOOR1="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LOGS="$DOOR1/logs"

stop_pidfile() { # $1 name, $2 pidfile
  if [ -f "$2" ]; then
    pid=$(cat "$2" 2>/dev/null || true)
    if [ -n "${pid:-}" ] && kill -0 "$pid" 2>/dev/null; then kill "$pid" 2>/dev/null && echo "  stopped $1 (pid $pid)"; fi
    rm -f "$2"
  fi
}
stop_pidfile "web"       "$LOGS/web.pid"
stop_pidfile "dataroom"  "$LOGS/dataroom.pid"
stop_pidfile "s3rver"    "$LOGS/s3rver.pid"
stop_pidfile "fakeclamd" "$LOGS/fakeclamd.pid"
stop_pidfile "postgres"  "$LOGS/postgres.pid"

# Fallbacks by port pattern (in case a pidfile was lost): kill listeners
# started from this repo's test paths only.
for pat in "server/index.js" "vault/dataroom/server.js" "tests/vault/s3.js" "door1/s3-launcher.js" "tests/vault/fakeclamd.js" "door1/pg-launcher.js"; do
  pkill -f "$pat" 2>/dev/null || true
done
sleep 2
echo "Stopped. (Postgres data kept in tests/door1/pgdata; S3 stand-in data kept in /tmp/dp-s3data.)"
