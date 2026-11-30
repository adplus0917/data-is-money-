#!/usr/bin/env bash
# start-local.sh — stand up the LOCAL test infrastructure for the DATA
# Patrimonio vault pipeline (Door 1 baseline). Idempotent: safe to re-run;
# services that are already up are left alone.
#
# What it starts (all nohup'd, logs in tests/door1/logs/):
#   PostgreSQL (embedded-postgres)  localhost:5433  user postgres, db dp2
#   s3rver (S3 stand-in)             localhost:4568  data in /tmp/dp-s3data
#   fake ClamAV (tests/vault)       localhost:3310
# Plus a `psql` shim in tests/door1/bin (embedded-postgres ships no psql
# client) — put that dir on PATH before running e2e.js / db-roles.sql.
#
# It does NOT start the web server or data room — see run-baseline.sh
# (or the README flow) for those; they must start AFTER bucket setup.
#
# RESET THE DATABASE (e2e needs a FRESH db per run — it tampers with an
# audit entry at the end by design):
#   Quick reset:  export PATH="$PWD/tests/door1/bin:$PATH"
#                 psql -h localhost -p 5433 -U postgres postgres -c "DROP DATABASE dp2"
#                 psql -h localhost -p 5433 -U postgres postgres -c "CREATE DATABASE dp2"
#                 rm -rf /tmp/dp-s3data   # wipe S3 stand-in objects too
#                 (then re-run the bootstrap: buckets, web, db-roles, dataroom)
#   Full reset:   tests/door1/stop-local.sh && rm -rf /var/tmp/dim-door1-pgdata /tmp/dp-s3data
#                 tests/door1/start-local.sh   (tests/door1/pgdata is a symlink to
#                 /var/tmp/dim-door1-pgdata — see pg-launcher.js for why)
set -u
DOOR1="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$DOOR1/../.." && pwd)"
LOGS="$DOOR1/logs"; mkdir -p "$LOGS" "$DOOR1/bin"
export PATH="$DOOR1/bin:$PATH"

port_up() { # s3rver binds ::1 only, postgres binds both — try v4 then v6
  (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null && return 0
  (exec 3<>"/dev/tcp/::1/$1") 2>/dev/null && return 0
  return 1
}
wait_port() { # $1 port, $2 name, $3 timeout-seconds
  for i in $(seq 1 "$3"); do if port_up "$1"; then echo "  ✓ $2 on :$1"; return 0; fi; sleep 1; done
  echo "  ✗ $2 did NOT come up on :$1 — see $LOGS/"; return 1
}

# ---- packages (installed --no-save into tests/door1) ----
if [ ! -d "$DOOR1/node_modules/embedded-postgres" ] || [ ! -d "$DOOR1/node_modules/s3rver" ]; then
  echo "Installing s3rver@3 + embedded-postgres (--no-save) into tests/door1 …"
  (cd "$DOOR1" && [ -f package.json ] || npm init -y >/dev/null 2>&1; npm install --no-save s3rver@3 embedded-postgres) || exit 1
fi
chmod +x "$DOOR1/bin/psql"

# ---- mirror packages + data dir onto /var/tmp (see pg-launcher.js) ----
# /home/hatch is root-only for other uids and chown-proof, so the Postgres
# child process (user `postgres`) works from this mirror instead.
# tests/door1/pgdata is a symlink to the real data dir /var/tmp/dim-door1-pgdata.
if [ ! -f /var/tmp/dim-door1-pg/node_modules/embedded-postgres/dist/index.js ]; then
  echo "Mirroring node_modules to /var/tmp/dim-door1-pg …"
  mkdir -p /var/tmp/dim-door1-pg
  cp -a "$DOOR1/node_modules" /var/tmp/dim-door1-pg/node_modules
  chmod -R a+rX /var/tmp/dim-door1-pg
fi
mkdir -p /var/tmp/dim-door1-pgdata
if [ -L "$DOOR1/pgdata" ]; then :;
elif [ -d "$DOOR1/pgdata" ] && [ ! -e "$DOOR1/pgdata/PG_VERSION" ]; then rm -rf "$DOOR1/pgdata"; ln -s /var/tmp/dim-door1-pgdata "$DOOR1/pgdata";
elif [ ! -e "$DOOR1/pgdata" ]; then ln -s /var/tmp/dim-door1-pgdata "$DOOR1/pgdata"; fi

# ---- PostgreSQL on :5433 ----
if port_up 5433; then echo "  ✓ PostgreSQL already on :5433";
else
  echo "Starting embedded PostgreSQL on :5433 (data: tests/door1/pgdata) …"
  nohup node "$DOOR1/pg-launcher.js" </dev/null >>"$LOGS/postgres.log" 2>&1 &
  echo $! >"$LOGS/postgres.pid"
  wait_port 5433 "PostgreSQL" 60 || exit 1
fi
# ensure db dp2 exists (launcher also creates it on first boot)
psql -h localhost -p 5433 -U postgres postgres -At -c "SELECT 1 FROM pg_database WHERE datname='dp2'" 2>/dev/null | grep -q 1 \
  || psql -h localhost -p 5433 -U postgres postgres -c "CREATE DATABASE dp2" >/dev/null
echo "  ✓ database dp2 present"

# ---- s3rver on :4568 (tests/vault/s3.js; s3rver resolved via NODE_PATH) ----
if port_up 4568; then echo "  ✓ s3rver already on :4568";
else
  echo "Starting s3rver on :4568 …"
  # door1/s3-launcher.js (dual-stack) instead of tests/vault/s3.js (::1-only
  # bind breaks env.sh's 127.0.0.1 VIEWING endpoint — see s3-launcher.js)
  (cd "$DOOR1" && nohup node s3-launcher.js </dev/null >>"$LOGS/s3rver.log" 2>&1 & echo $! >"$LOGS/s3rver.pid")
  wait_port 4568 "s3rver" 30 || exit 1
fi

# ---- fake ClamAV on :3310 ----
if port_up 3310; then echo "  ✓ fakeclamd already on :3310";
else
  echo "Starting fakeclamd on :3310 …"
  nohup node "$REPO/tests/vault/fakeclamd.js" </dev/null >>"$LOGS/fakeclamd.log" 2>&1 &
  echo $! >"$LOGS/fakeclamd.pid"
  wait_port 3310 "fakeclamd" 30 || exit 1
fi

echo "Local infra up: postgres :5433 (db dp2) · s3rver :4568 · fakeclamd :3310"
echo "Next (bootstrap + baseline): tests/door1/run-baseline.sh"
