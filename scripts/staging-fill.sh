#!/usr/bin/env bash
# Shoperks: fill the staging placeholders in the two tracked files that cannot read env vars (STAGING.md 5):
#   shopify-app/shopify.app.shoperks-dev.toml             client_id, webhook URLs, portal origin
#   shopify-app/extensions/thank-you-perks/src/ThankYou.jsx  ENDPOINTS.staging
# from .env.staging (SHOPERKS_STAGING_ENV overrides). Local file edit only; review and commit the diff.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${SHOPERKS_STAGING_ENV:-$ROOT/.env.staging}"
TOML="${STAGING_TOML:-$ROOT/shopify-app/shopify.app.shoperks-dev.toml}"
JSX="${STAGING_JSX:-$ROOT/shopify-app/extensions/thank-you-perks/src/ThankYou.jsx}"
DEFAULT_ORIGIN="https://shoperks-staging.vercel.app"

die() { echo "staging-fill: $*" >&2; exit 1; }
[ -f "$ENV_FILE" ] || die "no $ENV_FILE (copy .env.staging.example)"
env_get() {
  local v
  v=$(grep -E "^[[:space:]]*$1=" "$ENV_FILE" | tail -1 | cut -d= -f2- || true)
  v="${v%%#*}"; v="$(echo "$v" | tr -d '[:space:]')"; v="${v%\"}"; v="${v#\"}"
  echo "$v"
}
REF="$(env_get STAGING_SUPABASE_REF)"
KEY="$(env_get STAGING_SHOPIFY_API_KEY)"
ORIGIN="$(env_get STAGING_PORTAL_ORIGIN)"; ORIGIN="${ORIGIN:-$DEFAULT_ORIGIN}"; ORIGIN="${ORIGIN%/}"
[[ "$REF" =~ ^[a-z]{20}$ ]] && [ "$REF" != "uaokecumrzewyrtxzxov" ] || die "STAGING_SUPABASE_REF is not a staging project ref"
[[ "$KEY" =~ ^[0-9a-f]{32}$ ]] && [ "$KEY" != "f8fafa2631a520fdb037fa9649af2d95" ] || die "STAGING_SHOPIFY_API_KEY is not the Shoperks Dev client id"
[[ "$ORIGIN" =~ ^https://[a-z0-9.-]+\.[a-z]{2,}$ ]] && [[ "$ORIGIN" != *shoperks.in* ]] || die "STAGING_PORTAL_ORIGIN must be an https origin that is not shoperks.in"

for f in "$TOML" "$JSX"; do
  [ -f "$f" ] || die "missing $f"
  sed -i.bak -e "s#https://STAGING_SUPABASE_REF\.supabase\.co#https://$REF.supabase.co#g" \
         -e "s#$DEFAULT_ORIGIN#$ORIGIN#g" "$f" && rm -f "$f.bak"  # -i.bak: GNU and macOS sed
done
sed -i.bak -E "s#^client_id = \".*\"#client_id = \"$KEY\"#" "$TOML" && rm -f "$TOML.bak"
grep -q "https://$REF.supabase.co/functions/v1\"" "$JSX" || die "ThankYou.jsx staging entry does not use $REF (already filled with another ref? edit it by hand)"
grep -q "https://$REF.supabase.co/functions/v1/" "$TOML" || die "$TOML webhooks do not use $REF (edit by hand)"
echo "staging-fill: ok (ref $REF, origin $ORIGIN). Review: git diff -- shopify-app"
