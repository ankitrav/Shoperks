#!/usr/bin/env bash
# Shoperks v2 local end-to-end run (Update 1 and Update 2 flows). LOCAL ONLY (refuses Supabase hosts).
#  1. Starts its own Postgres 16 + pg_cron on 127.0.0.1:5438 (data in /tmp/pg-e2e) if not running.
#  2. Builds the production SPA (admin-app -> portal-site/app).
#  3. Starts e2e/server.ts (admin + api handlers on Node, real migrations, seeded fixtures) on :4180.
#  4. Drives the SPA with Playwright (e2e/flows.mjs) with a fake App Bridge session token.
# Screenshots: docs/v2/e2e/screenshots/ (or E2E_SHOTS_DIR). Env: E2E_PGPORT, E2E_PORT, PLAYWRIGHT_PATH, CHROME_PATH.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO="$PWD"

export PGHOST=127.0.0.1 PGPORT="${E2E_PGPORT:-5438}" PGUSER=postgres PGDATABASE=shoperks_e2e
export E2E_PORT="${E2E_PORT:-4180}"
PGBIN="${PGBIN:-/usr/lib/postgresql/16/bin}"
PGDIR="${E2E_PGDIR:-/tmp/pg-e2e}"

if ! pg_isready -h "$PGHOST" -p "$PGPORT" -q; then
  echo "starting e2e Postgres on $PGPORT (data in $PGDIR)"
  if [ ! -d "$PGDIR/data" ]; then
    mkdir -p "$PGDIR" && chown postgres "$PGDIR"
    su postgres -c "$PGBIN/initdb -D $PGDIR/data -A trust -U postgres >/dev/null"
    cat >> "$PGDIR/data/postgresql.conf" <<EOF
port=$PGPORT
listen_addresses='127.0.0.1'
unix_socket_directories='$PGDIR'
shared_preload_libraries='pg_cron'
cron.database_name='$PGDATABASE'
EOF
  fi
  su postgres -c "$PGBIN/pg_ctl -D $PGDIR/data -l $PGDIR/log -w start" >/dev/null
fi
psql -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d postgres -tAc "select 1 from pg_database where datname = '$PGDATABASE'" | grep -q 1 \
  || psql -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d postgres -qc "create database $PGDATABASE"

[ -d supabase/tests/node_modules/pg ] || (cd supabase/tests && npm install --no-audit --no-fund --silent)
[ -d admin-app/node_modules/esbuild ] || (cd admin-app && npm install --no-audit --no-fund --silent)
(cd admin-app && node build.mjs >/dev/null)

LOG="$(mktemp)"
node e2e/server.ts >"$LOG" 2>&1 &
SERVER=$!
trap 'kill $SERVER 2>/dev/null || true; rm -f "$LOG"' EXIT
for _ in $(seq 1 60); do grep -q "e2e server ready" "$LOG" && break; kill -0 $SERVER 2>/dev/null || { cat "$LOG"; exit 1; }; sleep 0.5; done
grep -q "e2e server ready" "$LOG" || { cat "$LOG"; exit 1; }

E2E_BASE="http://127.0.0.1:$E2E_PORT" node e2e/flows.mjs
