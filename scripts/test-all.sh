#!/usr/bin/env bash
# Shoperks v2: every test suite in one command, then a summary. LOCAL ONLY: nothing here talks to
# Supabase, Shopify or Vercel. See docs/v2/TESTING.md.
#
#   scripts/test-all.sh                 run everything
#   SKIP=e2e,ui scripts/test-all.sh     skip suites (backend, api, extension, ui, e2e)
#   UPDATE_SHOTS=1 scripts/test-all.sh  also refresh committed screenshots (docs/v2/ui, docs/v2/e2e)
set -uo pipefail
cd "$(dirname "$0")/.."
REPO="$PWD"
LOGDIR="$(mktemp -d /tmp/shoperks-test-all.XXXX)"
SKIP="${SKIP:-}"
export PLAYWRIGHT_PATH="${PLAYWRIGHT_PATH:-$( [ -d /opt/node-tools/node_modules/playwright ] && echo /opt/node-tools/node_modules/playwright || echo playwright )}"
SHOTS_TMP="$LOGDIR/shots"; mkdir -p "$SHOTS_TMP/ui" "$SHOTS_TMP/e2e"
if [ "${UPDATE_SHOTS:-0}" != "1" ]; then export CHECK_SHOTS_DIR="$SHOTS_TMP/ui" E2E_SHOTS_DIR="$SHOTS_TMP/e2e"; fi

declare -a NAMES RESULTS
FAILED=0

tap_counts() { # pass/total from node --test TAP output
  local p f
  p=$(grep -E '^# pass ' "$1" | awk '{s+=$3} END {print s+0}')
  f=$(grep -E '^# fail ' "$1" | awk '{s+=$3} END {print s+0}')
  echo "$p/$((p + f))"
}

run() { # name, counter, command...
  local name="$1" counter="$2"; shift 2
  if [[ ",$SKIP," == *",$name,"* ]]; then NAMES+=("$name"); RESULTS+=("SKIP"); return; fi
  echo "== $name"
  local log="$LOGDIR/$name.log" status=0 counts
  ( "$@" ) >"$log" 2>&1 || status=$?
  counts=$($counter "$log")
  NAMES+=("$name")
  if [ $status -eq 0 ]; then RESULTS+=("PASS  $counts"); else RESULTS+=("FAIL  $counts  (log: $log)"); FAILED=1; tail -25 "$log"; fi
}

ui_counts() { # typecheck + budget + check.mjs screens + portal-check.mjs screens
  local ok total
  ok=$(grep -cE '^ok ' "$1"); total=$(grep -cE '^(ok|FAIL|fail) ' "$1")
  local budget; budget=$(grep -m1 -oE '[0-9.]+ KB gzip \(budget' "$1" | awk '{print $1}')
  echo "$ok/$total screens, typecheck ok, JS ${budget:-?} KB gzip"
}
e2e_counts() { grep -oE 'flows=[0-9]+ passed=[0-9]+' "$1" | awk -F'[= ]' '{print $4"/"$2" flows"}' || echo "0/?"; }

ensure_deps() { [ -d "$1/node_modules" ] || (cd "$1" && npm ci --no-audit --no-fund --loglevel=error); }

backend() { supabase/tests/run.sh; }                    # starts PG16 + pg_cron on 5437 if needed
api() { # same local server as backend (supabase/tests/run.sh starts it)
  pg_isready -h "${PGHOST:-127.0.0.1}" -p "${PGPORT:-5437}" -q || { echo "Postgres on ${PGPORT:-5437} is not running: run the backend suite first"; return 1; }
  ensure_deps supabase/tests && ensure_deps supabase/functions/api/test && cd supabase/functions/api/test && npm test; }
extension() { ensure_deps shopify-app && cd shopify-app && npm test; }
ui() {
  # Legal texts: hashes current, published pages current, portal privacy policy = the final U2 text.
  node "$REPO/scripts/consent-hash.mjs" --check && node "$REPO/scripts/render-legal.mjs" --check &&
  cmp -s "$REPO/docs/v2/compliance/rewards-privacy.u2.html" "$REPO/portal-site/rewards-privacy.html" &&
  ensure_deps admin-app && cd admin-app &&
  npm run --silent typecheck &&
  node build.mjs &&                                         # production build, fails over 60 KB gzip
  node build.mjs --mock && node check.mjs &&
  node "$REPO/e2e/portal-check.mjs" || return 1            # WP18: buyer portal pages (rewards, unsubscribe), 1280 + 390 px
  # A failure above must fail the suite: before 2026-12-12 the "|| true" below also swallowed check failures.
  git -C "$REPO" diff --quiet -- portal-site/app || echo "note: portal-site/app rebuilt (commit it)"
}
e2e() { e2e/run.sh; }

run backend   tap_counts backend
run api       tap_counts api
run extension tap_counts extension
run ui        ui_counts  ui
run e2e       e2e_counts e2e

echo
echo "Shoperks v2 test summary ($(date -u +%Y-%m-%dT%H:%MZ), logs in $LOGDIR)"
for i in "${!NAMES[@]}"; do printf '  %-10s %s\n' "${NAMES[$i]}" "${RESULTS[$i]}"; done
[ $FAILED -eq 0 ] && echo "ALL SUITES PASSED" || echo "SOME SUITES FAILED"
exit $FAILED
