#!/usr/bin/env bash
# One command for builder A's tests: unit tests (no DB) + DB tests against a LOCAL Postgres.
# Never points at Supabase. See docs/v2/TESTING_backend-core.md.
set -euo pipefail
cd "$(dirname "$0")"

export PGHOST="${PGHOST:-127.0.0.1}" PGPORT="${PGPORT:-5437}" PGUSER="${PGUSER:-postgres}" PGDATABASE="${PGDATABASE:-shoperks_test}"
case "$PGHOST" in *supabase*) echo "refusing to run against $PGHOST" >&2; exit 2;; esac

PGBIN="${PGBIN:-/usr/lib/postgresql/16/bin}"
PGDIR="${PGDIR:-/tmp/pg-core}"

if ! pg_isready -h "$PGHOST" -p "$PGPORT" -q; then
  echo "starting local Postgres on $PGPORT (data in $PGDIR)"
  if [ ! -d "$PGDIR/data" ]; then
    mkdir -p "$PGDIR" && chown postgres "$PGDIR"
    su postgres -c "$PGBIN/initdb -D $PGDIR/data -A trust -U postgres >/dev/null"
    cat >> "$PGDIR/data/postgresql.conf" <<EOF
port=$PGPORT
listen_addresses='127.0.0.1'
unix_socket_directories='$PGDIR'
max_connections=200
shared_preload_libraries='pg_cron'
cron.database_name='$PGDATABASE'
EOF
  fi
  su postgres -c "$PGBIN/pg_ctl -D $PGDIR/data -l $PGDIR/log -w start" >/dev/null
fi
psql -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d postgres -tAc "select 1 from pg_database where datname = '$PGDATABASE'" | grep -q 1 \
  || psql -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d postgres -qc "create database $PGDATABASE"

[ -d node_modules/pg ] || npm install --no-audit --no-fund --silent

node --test --test-concurrency=1 unit/*.test.ts db/*.test.ts "$@"
