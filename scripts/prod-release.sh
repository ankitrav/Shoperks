#!/usr/bin/env bash
# Shoperks: PRODUCTION release of Update 1 + 2, one step at a time. Run only by the founder, on his Mac,
# in the order of docs/v2/ROLLOUT_PROD_U1U2.md.
#
#   scripts/prod-release.sh check       read only: tools, login, branch, target
#   scripts/prod-release.sh backup      downloads the live api and gdpr code to ~/shoperks-rollback
#   scripts/prod-release.sh secrets     edge function secrets + Vault (asks for the LIVE app's client secret)
#   scripts/prod-release.sh db          lists the pending migrations, then applies them
#   scripts/prod-release.sh legal       loads the published legal texts (after the website is live)
#   scripts/prod-release.sh functions   deploys gdpr, webhooks, jobs, admin, api
#   scripts/prod-release.sh scopes      after the Shopify release: requires read_orders in the admin
#
# Never changes which project the Supabase CLI is linked to (that stays staging). Asks for the word PROD before
# every change. Never prints a secret value.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REF="uaokecumrzewyrtxzxov"
CLIENT_ID="f8fafa2631a520fdb037fa9649af2d95"
SITE="https://www.shoperks.in"
SUPABASE="${SUPABASE_BIN:-supabase}"
CURL="${CURL_BIN:-curl}"
STEP="${1:-}"

die()  { echo "prod-release: STOP: $*" >&2; exit 1; }
info() { echo "prod-release: $*"; }
confirm() {
  echo
  echo "This changes PRODUCTION ($REF): $1"
  local a; read -r -p "Type PROD to go ahead: " a
  [ "$a" = "PROD" ] || die "not confirmed, nothing changed"
}
command -v "$SUPABASE" >/dev/null 2>&1 || die "Supabase CLI not found"

umask 077
TMPD="$(mktemp -d)"
trap 'rm -rf "$TMPD"' EXIT

secret_names() { (cd "$ROOT" && "$SUPABASE" secrets list --project-ref "$REF" 2>/dev/null) || die "cannot list the production secrets. Run: supabase login"; }
has() { printf '%s\n' "$NAMES" | grep -qE "(^|[^A-Z_])$1([^A-Z_]|$)"; }

case "$STEP" in
check)
  cd "$ROOT"
  info "branch $(git rev-parse --abbrev-ref HEAD) at $(git rev-parse --short HEAD)"
  [ -z "$(git status --porcelain -- supabase shopify-app docs/v2/compliance)" ] || die "uncommitted changes in supabase/, shopify-app/ or docs/v2/compliance/"
  node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=8)?0:1)' || die "Node 22.8 or newer is needed (you have $(node -v))"
  grep -q "client_id = \"$CLIENT_ID\"" shopify-app/shopify.app.shoperks.toml || die "shopify.app.shoperks.toml is not the live app"
  node scripts/consent-hash.mjs --check >/dev/null || die "legal texts do not match their hashes"
  NAMES="$(secret_names)"
  info "production secrets now set: $(for n in SHOPIFY_API_SECRET SHOPIFY_API_KEY TOKEN_ENC_KEY JOBS_SECRET IP_HASH_SALT UNSUB_SECRET PORTAL_BASE PUBLIC_API_BASE EMAIL_PROVIDER SHOPIFY_REQUIRED_SCOPES; do has "$n" && printf '%s ' "$n"; done; true)"
  if has SHOPERKS_ENV; then die "SHOPERKS_ENV is set on production. Remove it: supabase secrets unset SHOPERKS_ENV --project-ref $REF"; fi
  info "check: ok"
  ;;

backup)
  DEST="$HOME/shoperks-rollback/$(date +%Y%m%d-%H%M)"
  mkdir -p "$DEST/supabase/functions"
  for f in api gdpr; do "$SUPABASE" --workdir "$DEST" functions download "$f" --project-ref "$REF" --use-api; done
  [ -n "$(ls -A "$DEST/supabase/functions")" ] || die "nothing was downloaded"
  info "backup: ok -> $DEST"
  ;;

secrets)
  NAMES="$(secret_names)"
  confirm "set the edge function secrets and the Vault entries"
  ENVF="$TMPD/secrets.env"; SQL="$TMPD/vault.sql"; : > "$ENVF"; : > "$SQL"
  echo
  echo "Paste the client secret of the LIVE app \"Shoperks\" (Dev Dashboard > Shoperks > Settings), not Shoperks Dev."
  echo "Nothing is shown while you paste."
  if has SHOPIFY_API_SECRET; then echo "One is already set: press Enter to keep it."; fi
  IFS= read -r -s -p "Client secret: " CS; echo
  CS="$(printf '%s' "$CS" | tr -d '[:space:]')"
  if [ -n "$CS" ]; then
    [ "${#CS}" -ge 32 ] || die "too short for a client secret, nothing changed"
    [ "$CS" != "$CLIENT_ID" ] || die "that is the client ID, not the secret, nothing changed"
    printf 'SHOPIFY_API_SECRET=%s\n' "$CS" >> "$ENVF"
  else
    has SHOPIFY_API_SECRET || die "no client secret given and none is set, nothing changed"
  fi
  unset CS
  JOBS=""
  for n in TOKEN_ENC_KEY JOBS_SECRET IP_HASH_SALT UNSUB_SECRET; do
    if has "$n"; then info "$n is already set, kept"; continue; fi
    if [ "$n" = "TOKEN_ENC_KEY" ]; then v="$(openssl rand -base64 32 | tr -d '\n')"; else v="$(openssl rand -hex 32 | tr -d '\n')"; fi
    [ -n "$v" ] || die "openssl made no value for $n, nothing changed"
    printf '%s=%s\n' "$n" "$v" >> "$ENVF"
    if [ "$n" = "JOBS_SECRET" ]; then JOBS="$v"; fi
  done
  {
    echo "SHOPIFY_API_KEY=$CLIENT_ID"
    echo "PORTAL_BASE=$SITE"
    echo "PUBLIC_API_BASE=https://$REF.supabase.co/functions/v1/api"
    echo "EMAIL_PROVIDER=mock"
  } >> "$ENVF"
  vault() {
    cat >> "$SQL" <<SQLEOF
do \$\$
declare v uuid;
begin
  select id into v from vault.secrets where name = '$1';
  if v is null then perform vault.create_secret('$2', '$1');
  else perform vault.update_secret(v, '$2'); end if;
end \$\$;
SQLEOF
  }
  vault functions_base "https://$REF.supabase.co/functions/v1/"
  [ -z "$JOBS" ] || vault jobs_secret "$JOBS"
  # Vault first: if it fails, JOBS_SECRET is not set yet and a rerun makes a fresh matching pair.
  (cd "$ROOT" && "$SUPABASE" db query "--remote=$REF" --yes -f "$SQL") >"$TMPD/out" 2>&1 || die "Vault step failed. Run the step again; if it fails twice, tell Claude"
  (cd "$ROOT" && "$SUPABASE" secrets set --yes --project-ref "$REF" --env-file "$ENVF") >"$TMPD/out" 2>&1 || die "setting the secrets failed. Run the step again; if it fails twice, tell Claude"
  NAMES="$(secret_names)"
  for n in SHOPIFY_API_SECRET SHOPIFY_API_KEY TOKEN_ENC_KEY JOBS_SECRET IP_HASH_SALT UNSUB_SECRET PORTAL_BASE PUBLIC_API_BASE EMAIL_PROVIDER; do has "$n" || die "$n is missing after the step"; done
  info "secrets: ok (9 names set, Vault written)"
  ;;

db)
  # The three July 2026 migrations are in production's history but not in this repo (they are the v1 schema). db push
  # needs files with those versions, so it runs from a throwaway folder that adds empty ones.
  W="$TMPD/db"; mkdir -p "$W/supabase/migrations"
  cp "$ROOT/supabase/config.toml" "$W/supabase/"
  cp "$ROOT"/supabase/migrations/*.sql "$W/supabase/migrations/"
  for v in 20260709112203_shoperks_core_schema 20260709112250_fn_allocate_coupon 20260709115642_fn_allocate_coupon_search_path; do
    echo "-- applied in production in July 2026" > "$W/supabase/migrations/$v.sql"
  done
  "$SUPABASE" --workdir "$W" db push "--remote=$REF" --dry-run
  confirm "apply the migrations listed above"
  "$SUPABASE" --workdir "$W" db push "--remote=$REF" --yes
  info "db: ok"
  ;;

legal)
  for p in rewards-privacy.html legal/host-terms-2026-12-01.html legal/advertiser-terms-2026-12-01.html; do
    c="$("$CURL" -s -o /dev/null -w '%{http_code}' "$SITE/$p" || true)"
    [ "$c" = "200" ] || die "$SITE/$p answers $c. Publish the website first"
  done
  confirm "load the legal texts that are now published"
  (cd "$ROOT" && "$SUPABASE" db query "--remote=$REF" --yes -f "$ROOT/docs/v2/compliance/t_legal_doc.sql")
  info "legal: ok"
  ;;

functions)
  confirm "deploy the functions gdpr, webhooks, jobs, admin and api"
  (cd "$ROOT" && "$SUPABASE" functions deploy gdpr webhooks jobs admin api --project-ref "$REF" --use-api --yes)
  B="https://$REF.supabase.co/functions/v1"
  h="$("$CURL" -s "$B/api/health" || true)"
  printf '%s' "$h" | grep -q '"v":7' || die "api health answers '$h', expected v 7"
  for f in gdpr webhooks; do
    c="$("$CURL" -s -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' -d '{}' "$B/$f" || true)"
    [ "$c" = "401" ] || die "$f answers $c to an unsigned request, expected 401"
  done
  c="$("$CURL" -s -o /dev/null -w '%{http_code}' "$SITE/api/admin/bootstrap" || true)"
  [ "$c" = "401" ] || die "$SITE/api/admin/bootstrap answers $c, expected 401 (is the website live?)"
  info "functions: ok (api v7, unsigned requests refused, admin reachable through the website)"
  ;;

scopes)
  confirm "set SHOPIFY_REQUIRED_SCOPES=read_orders (only after the new app version is released)"
  (cd "$ROOT" && "$SUPABASE" secrets set --yes --project-ref "$REF" SHOPIFY_REQUIRED_SCOPES=read_orders)
  info "scopes: ok"
  ;;

*) sed -n '2,17p' "$0"; exit 2;;
esac
