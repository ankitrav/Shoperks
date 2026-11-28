#!/usr/bin/env bash
# Shoperks: run a staging command only if it cannot reach production (docs/v2/STAGING.md 4.8).
#
#   scripts/guard-prod.sh <command> [args...]
#
# Refuses (exit 1) when:
#   - the command line, VERCEL_PROJECT_ID or SUPABASE_PROJECT_REF contains a production identifier: the
#     Supabase ref, the Shopify client id, the reviewer's store, the production Vercel project (name, or
#     id from PROD_VERCEL_PROJECT_ID in .env.staging);
#   - `shopify ...` does not name --config, or the config is not the Shoperks Dev app from .env.staging,
#     still has placeholders, or (dev/deploy) the extension staging endpoint is not filled in;
#   - `supabase ...` (anything that is not purely local) targets a project other than STAGING_SUPABASE_REF
#     (--project-ref, --db-url, or the linked project in supabase/.temp/project-ref);
#   - `vercel ...` runs without VERCEL_PROJECT_ID = STAGING_VERCEL_PROJECT_ID, or deploys a folder that
#     contains a production identifier.
# SHOPERKS_I_MEAN_PROD=1, set by a person, skips every check. GUARD_DRY_RUN=1 checks and prints instead of
# running (tests; GUARD_EXTENSION_JSX overrides the extension path). Settings file: .env.staging (SHOPERKS_STAGING_ENV overrides the path).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${SHOPERKS_STAGING_ENV:-$ROOT/.env.staging}"
PROD_REF="uaokecumrzewyrtxzxov"
PROD_CLIENT_ID="f8fafa2631a520fdb037fa9649af2d95"
PROD_STORE="shoperks-dtpxf0et"
PROD_VERCEL_NAME="shoperks-website"

die() { echo "guard-prod: REFUSED: $*" >&2; exit 1; }
[ $# -gt 0 ] || { echo "usage: scripts/guard-prod.sh <command> [args...]" >&2; exit 2; }

run() {
  if [ "${GUARD_DRY_RUN:-0}" = "1" ]; then echo "guard-prod: ok (dry run): $*"; exit 0; fi
  echo "guard-prod: ok: $*" >&2
  exec "$@"
}

if [ "${SHOPERKS_I_MEAN_PROD:-}" = "1" ]; then
  echo "guard-prod: SHOPERKS_I_MEAN_PROD=1: production checks skipped" >&2
  run "$@"
fi

env_get() { # KEY -> value from the settings file ("" when missing)
  [ -f "$ENV_FILE" ] || { echo ""; return; }
  local v
  v=$(grep -E "^[[:space:]]*$1=" "$ENV_FILE" | tail -1 | cut -d= -f2- || true)
  v="${v%%#*}"; v="$(echo "$v" | tr -d '[:space:]')"; v="${v%\"}"; v="${v#\"}"; v="${v%\'}"; v="${v#\'}"
  echo "$v"
}

STG_REF="$(env_get STAGING_SUPABASE_REF)"
STG_KEY="$(env_get STAGING_SHOPIFY_API_KEY)"
STG_VERCEL="$(env_get STAGING_VERCEL_PROJECT_ID)"
STG_HOST_STORE="$(env_get STAGING_HOST_STORE)"
STG_ADV_STORE="$(env_get STAGING_ADV_STORE)"
PROD_VERCEL_ID="$(env_get PROD_VERCEL_PROJECT_ID)"

# 1. Deny-list over the whole command line and the env vars the CLIs read.
deny_check() { # text, where
  local text lc
  text="$1"; lc="$(echo "$text" | tr '[:upper:]' '[:lower:]')"
  for p in "$PROD_REF" "$PROD_CLIENT_ID" "$PROD_STORE" "$PROD_VERCEL_NAME" ${PROD_VERCEL_ID:+"$PROD_VERCEL_ID"}; do
    local plc; plc="$(echo "$p" | tr '[:upper:]' '[:lower:]')"
    case "$lc" in *"$plc"*) die "$2 contains the production identifier '$p'";; esac
  done
}
deny_check "$*" "the command line"
deny_check "${VERCEL_PROJECT_ID:-}" "VERCEL_PROJECT_ID"
deny_check "${SUPABASE_PROJECT_REF:-}" "SUPABASE_PROJECT_REF"

need_env() {
  [ -f "$ENV_FILE" ] || die "no $ENV_FILE (copy .env.staging.example and fill it in, STAGING.md 2)"
}
valid_ref() {
  [[ "$STG_REF" =~ ^[a-z]{20}$ ]] || die "STAGING_SUPABASE_REF in $ENV_FILE is not set or not a project ref"
  [ "$STG_REF" != "$PROD_REF" ] || die "STAGING_SUPABASE_REF is the production ref"
}

# Value of an option: opt_value <long> <short or ""> args...
opt_value() {
  local long="$1" short="$2"; shift 2
  while [ $# -gt 0 ]; do
    case "$1" in
      "$long"=*) echo "${1#*=}"; return;;
      "$long") echo "${2:-}"; return;;
      *) if [ -n "$short" ] && [ "$1" = "$short" ]; then echo "${2:-}"; return; fi;;
    esac
    shift
  done
  echo ""
}
has_arg() { local a="$1"; shift; for x in "$@"; do [ "$x" = "$a" ] && return 0; done; return 1; }

# The tool, skipping package runners (npx shopify ..., pnpm exec supabase ...).
args=("$@")
i=0
while [ $i -lt ${#args[@]} ]; do
  case "$(basename "${args[$i]}")" in
    npx|pnpm|yarn|bunx|exec|dlx|--) i=$((i + 1));;
    *) break;;
  esac
done
TOOL="$(basename "${args[$i]:-}")"
TARGS=("${args[@]:$((i + 1))}")

case "$TOOL" in
  shopify)
    if [ ${#TARGS[@]} -eq 0 ] || has_arg version "${TARGS[@]}" || has_arg --version "${TARGS[@]}" || has_arg help "${TARGS[@]}"; then run "$@"; fi
    need_env
    [[ "$STG_KEY" =~ ^[0-9a-f]{32}$ ]] || die "STAGING_SHOPIFY_API_KEY in $ENV_FILE is not set"
    [ "$STG_KEY" != "$PROD_CLIENT_ID" ] || die "STAGING_SHOPIFY_API_KEY is the production client id"
    cfg="$(opt_value --config -c "${TARGS[@]}")"
    [ -n "$cfg" ] || die "shopify commands must name --config (the default config may be the live app)"
    toml=""
    for c in "$ROOT/shopify-app/shopify.app.$cfg.toml" "$ROOT/shopify-app/$cfg" "$cfg"; do
      [ -f "$c" ] && { toml="$c"; break; }
    done
    [ -n "$toml" ] || die "app config '$cfg' not found"
    deny_check "$(cat "$toml")" "$toml"
    grep -qE "^client_id[[:space:]]*=[[:space:]]*\"$STG_KEY\"" "$toml" || die "$toml is not the Shoperks Dev app ($STG_KEY)"
    if grep -qE 'REPLACE_WITH|STAGING_SUPABASE_REF' "$toml"; then die "$toml still has placeholders (run scripts/staging-fill.sh)"; fi
    cid="$(opt_value --client-id "" "${TARGS[@]}")"
    [ -z "$cid" ] || [ "$cid" = "$STG_KEY" ] || die "--client-id is not the Shoperks Dev app"
    store="$(opt_value --store -s "${TARGS[@]}")"
    if [ -n "$store" ]; then
      store="${store%.myshopify.com}"
      [ "$store" = "${STG_HOST_STORE%.myshopify.com}" ] || { [ -n "$STG_ADV_STORE" ] && [ "$store" = "${STG_ADV_STORE%.myshopify.com}" ]; } \
        || die "--store $store is not a staging store from $ENV_FILE"
    fi
    if has_arg dev "${TARGS[@]}" || has_arg deploy "${TARGS[@]}"; then
      valid_ref
      grep -q "https://$STG_REF.supabase.co/" "$toml" || die "$toml does not point its webhooks at the staging project $STG_REF"
      if grep -qE '^[[:space:]]*automatically_update_urls_on_dev[[:space:]]*=[[:space:]]*true' "$toml"; then
        die "$toml has automatically_update_urls_on_dev = true"
      fi
      jsx="${GUARD_EXTENSION_JSX:-$ROOT/shopify-app/extensions/thank-you-perks/src/ThankYou.jsx}"
      grep -q "https://$STG_REF.supabase.co/functions/v1" "$jsx" || die "extension staging endpoint is not $STG_REF (run scripts/staging-fill.sh)"
    fi
    run "$@";;

  supabase)
    sub="${TARGS[0]:-}"; sub2="${TARGS[1]:-}"
    case "$sub" in
      ""|start|stop|status|init|help|--help|-h|--version|-v|bootstrap) run "$@";;
    esac
    if has_arg --local "${TARGS[@]}" || { [ "$sub" = functions ] && [ "$sub2" = serve ]; } \
       || { [ "$sub" = migration ] && [ "$sub2" = new ]; } \
       || { [ "$sub" = db ] && [ "$sub2" = reset ] && ! has_arg --linked "${TARGS[@]}" && [ -z "$(opt_value --db-url "" "${TARGS[@]}")" ]; }; then
      run "$@"
    fi
    need_env; valid_ref
    target="$(opt_value --project-ref "" "${TARGS[@]}")"
    if [ -z "$target" ]; then
      url="$(opt_value --db-url "" "${TARGS[@]}")"
      if [ -n "$url" ]; then
        target="$(echo "$url" | grep -oE '(db\.|postgres\.)[a-z]{20}' | head -1 | cut -d. -f2 || true)"
        [ -n "$target" ] || die "cannot tell which project --db-url points at"
      elif [ -f "$ROOT/supabase/.temp/project-ref" ]; then
        target="$(tr -d '[:space:]' < "$ROOT/supabase/.temp/project-ref")"
      fi
    fi
    [ -n "$target" ] || die "supabase command without --project-ref and no linked project"
    [ "$target" = "$STG_REF" ] || die "supabase targets '$target', not the staging project $STG_REF"
    run "$@";;

  vercel)
    if [ ${#TARGS[@]} -gt 0 ] && { has_arg --version "${TARGS[@]}" || has_arg help "${TARGS[@]}" || has_arg --help "${TARGS[@]}"; }; then run "$@"; fi
    need_env
    [ -n "$STG_VERCEL" ] || die "STAGING_VERCEL_PROJECT_ID in $ENV_FILE is not set"
    [ -z "$PROD_VERCEL_ID" ] || [ "$STG_VERCEL" != "$PROD_VERCEL_ID" ] || die "STAGING_VERCEL_PROJECT_ID is the production project"
    [ "${VERCEL_PROJECT_ID:-}" = "$STG_VERCEL" ] || die "VERCEL_PROJECT_ID must be the staging project ($STG_VERCEL)"
    [ -n "${VERCEL_ORG_ID:-}" ] || die "VERCEL_ORG_ID must be set (with VERCEL_PROJECT_ID the CLI ignores any linked project)"
    for a in "${TARGS[@]}"; do
      if [ -d "$a" ] && grep -rqF -e "$PROD_REF" -e "$PROD_CLIENT_ID" "$a" 2>/dev/null; then
        die "folder $a contains a production identifier (deploy dist-staging from scripts/build-staging.sh)"
      fi
    done
    run "$@";;

  *)
    run "$@";;
esac
