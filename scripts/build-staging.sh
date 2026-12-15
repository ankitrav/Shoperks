#!/usr/bin/env bash
# Shoperks: build the static site for the STAGING Vercel project (docs/v2/STAGING.md 4.4). Local only:
# builds files, deploys nothing. Output: dist-staging/ (git-ignored; DIST_STAGING overrides).
#   app/                    admin SPA built with the Shoperks Dev client id
#   rewards.html, ...       portal pages with the API URL pointed at the staging Supabase project
#   legal/                  the published terms pages
#   vercel.json             /api/admin rewrite to the staging admin function, noindex
#   _redirects, _headers    the same for Netlify (docs/v2/MIGRATE_NETLIFY.md)
# Fails if any output file contains the production Supabase ref or the production client id.
# Settings: .env.staging (SHOPERKS_STAGING_ENV overrides the path).
# Deploy (a person): VERCEL_ORG_ID=<org> VERCEL_PROJECT_ID=<staging id> scripts/guard-prod.sh vercel deploy dist-staging --prod
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${SHOPERKS_STAGING_ENV:-$ROOT/.env.staging}"
OUT="${DIST_STAGING:-$ROOT/dist-staging}"
PROD_REF="uaokecumrzewyrtxzxov"
PROD_CLIENT_ID="f8fafa2631a520fdb037fa9649af2d95"

die() { echo "build-staging: $*" >&2; exit 1; }
[ -f "$ENV_FILE" ] || die "no $ENV_FILE (copy .env.staging.example, STAGING.md 2)"
env_get() {
  local v
  v=$(grep -E "^[[:space:]]*$1=" "$ENV_FILE" | tail -1 | cut -d= -f2- || true)
  v="${v%%#*}"; v="$(echo "$v" | tr -d '[:space:]')"; v="${v%\"}"; v="${v#\"}"
  echo "$v"
}
REF="$(env_get STAGING_SUPABASE_REF)"
KEY="$(env_get STAGING_SHOPIFY_API_KEY)"
[[ "$REF" =~ ^[a-z]{20}$ ]] && [ "$REF" != "$PROD_REF" ] || die "STAGING_SUPABASE_REF is not set to a staging project ref"
[[ "$KEY" =~ ^[0-9a-f]{32}$ ]] && [ "$KEY" != "$PROD_CLIENT_ID" ] || die "STAGING_SHOPIFY_API_KEY is not set to the Shoperks Dev client id"
mkdir -p "$(dirname "$OUT")"
OUT="$(cd "$(dirname "$OUT")" && pwd)/$(basename "$OUT")"
case "$OUT" in "$ROOT"|"$ROOT/portal-site"*|"$ROOT/admin-app"*|/) die "refusing to write into $OUT";; esac

rm -rf "$OUT"
mkdir -p "$OUT"

# 1. Admin SPA with the dev client id.
[ -d "$ROOT/admin-app/node_modules" ] || (cd "$ROOT/admin-app" && npm ci --no-audit --no-fund --loglevel=error)
SHOPIFY_API_KEY="$KEY" OUT_DIR="$OUT/app" node "$ROOT/admin-app/build.mjs"

# 2. Portal pages, API pointed at staging.
for f in rewards.html rewards-privacy.html unsubscribe.html gift-icon.png logo-final.png; do
  if [ -f "$ROOT/portal-site/$f" ]; then cp "$ROOT/portal-site/$f" "$OUT/$f"; else echo "note: portal-site/$f not in the repo, skipped"; fi
done
for f in "$OUT"/*.html; do
  sed -i.bak "s#https://$PROD_REF\.supabase\.co/functions/v1/#https://$REF.supabase.co/functions/v1/#g" "$f" && rm -f "$f.bak"  # -i.bak: GNU and macOS sed
done
grep -q "\"https://$REF.supabase.co/functions/v1/api\"" "$OUT/rewards.html" || die "rewards.html API URL was not rewritten"
[ -d "$ROOT/portal-site/legal" ] && cp -R "$ROOT/portal-site/legal" "$OUT/legal"

# 3. vercel.json for the staging project.
node - "$ROOT/portal-site/vercel.json" "$OUT/vercel.json" "$REF" "$PROD_REF" <<'JS'
const fs = require('node:fs');
const [src, dst, ref, prodRef] = process.argv.slice(2);
const v = JSON.parse(fs.readFileSync(src, 'utf8'));
const admin = v.rewrites.find((r) => r.source === '/api/admin/:path*');
if (!admin) throw new Error('no /api/admin rewrite in portal-site/vercel.json');
admin.destination = `https://${ref}.supabase.co/functions/v1/admin/:path*`;
const text = JSON.stringify(v);
if (text.includes(prodRef)) throw new Error('vercel.json still points at production');
v.headers.push({ source: '/(.*)', headers: [{ key: 'X-Robots-Tag', value: 'noindex' }] });
fs.writeFileSync(dst, JSON.stringify(v, null, 2) + '\n');
JS

# 3b. Netlify: _redirects pointed at the staging admin function, _headers plus noindex.
sed "s#https://$PROD_REF\.supabase\.co/functions/v1/admin/#https://$REF.supabase.co/functions/v1/admin/#" \
  "$ROOT/portal-site/_redirects" > "$OUT/_redirects"
grep -q "https://$REF.supabase.co/functions/v1/admin/:splat" "$OUT/_redirects" || die "_redirects admin proxy was not rewritten"
{ cat "$ROOT/portal-site/_headers"; printf '\n/*\n  X-Robots-Tag: noindex\n'; } > "$OUT/_headers"

# 4. No production identifier anywhere in the output.
if hits=$(grep -rlF -e "$PROD_REF" -e "$PROD_CLIENT_ID" "$OUT"); then
  rm -rf "$OUT"
  die "production identifier found in: $hits (output deleted)"
fi
echo "build-staging: ok -> $OUT (api https://$REF.supabase.co, client id $KEY)"
