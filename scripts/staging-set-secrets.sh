#!/usr/bin/env bash
# Shoperks: set the edge function secrets and the Vault secrets of the STAGING Supabase project
# (docs/v2/STAGING.md section 2, "Staging Supabase secrets" and "Vault"). Run by the founder on his Mac.
#
#   scripts/staging-set-secrets.sh --dry-run   # checks everything, prompts for nothing, changes nothing
#   scripts/staging-set-secrets.sh             # sets the secrets (asks for the Shoperks Dev client secret)
#   scripts/staging-set-secrets.sh --rotate    # also replaces secrets that already exist (see below)
#
# What it does:
#   1. Refuses unless .env.staging names the staging project xkzvpkompvtdgudtxmls. Every Supabase command
#      runs through scripts/guard-prod.sh, which refuses anything that targets production.
#   2. Links the Supabase CLI to the staging project (supabase/.temp/project-ref, git-ignored).
#   3. Generates TOKEN_ENC_KEY, JOBS_SECRET, IP_HASH_SALT, UNSUB_SECRET locally with openssl, only for the ones
#      the project does not have yet (--rotate: all four. Rotating TOKEN_ENC_KEY makes stored shop tokens
#      unreadable, so every staging store must open the app again afterwards).
#   4. Asks for the Shoperks Dev client secret (hidden input) and stores it as SHOPIFY_API_SECRET. Press Enter
#      to keep the one already set.
#   5. Sets the non-secret settings: SHOPIFY_API_KEY (Shoperks Dev client id), SHOPERKS_ENV=staging, PORTAL_BASE,
#      PUBLIC_API_BASE, EMAIL_PROVIDER=mock, EMAIL_FROM, EMAIL_ALLOWLIST (optional, asked).
#   6. Writes the Vault secrets functions_base (always) and jobs_secret (same value as JOBS_SECRET, whenever
#      JOBS_SECRET is new) with `supabase db query`.
#   7. Prints the secret NAMES that are now set. It never prints a secret value. Values pass only through
#      private temporary files (mode 600) that are deleted on exit.
#
# One-time prerequisites (docs/v2/STAGING_RUNBOOK.md):
#   - Supabase CLI, recent enough to have `supabase db query` (brew install supabase/tap/supabase, or
#     brew upgrade supabase), logged in: `supabase login`.
#   - Node 22.8 or newer (`node -v`), needed by the Shopify CLI later.
#   - openssl (built into macOS).
#   - Shopify CLI login is not needed by this script, only by `npm run deploy:staging` afterwards.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${SHOPERKS_STAGING_ENV:-$ROOT/.env.staging}"
GUARD="$ROOT/scripts/guard-prod.sh"
EXPECTED_REF="xkzvpkompvtdgudtxmls"
DEV_CLIENT_ID="638b85987e4955599379b57b398ed873"
PROD_REF="uaokecumrzewyrtxzxov"
PROD_CLIENT_ID="f8fafa2631a520fdb037fa9649af2d95"
SUPABASE="${SUPABASE_BIN:-supabase}"

DRY_RUN=0
ROTATE=0
for a in "$@"; do
  case "$a" in
    --dry-run|-n) DRY_RUN=1;;
    --rotate) ROTATE=1;;
    -h|--help) sed -n '2,30p' "$0"; exit 0;;
    *) echo "unknown option: $a (use --dry-run, --rotate or --help)" >&2; exit 2;;
  esac
done

die()  { echo "staging-set-secrets: STOP: $*" >&2; exit 1; }
info() { echo "staging-set-secrets: $*"; }

# ---- 1. Target checks -------------------------------------------------------------------------------------
[ -f "$ENV_FILE" ] || die "no $ENV_FILE. Run: cp .env.staging.example .env.staging"
env_get() {
  local v
  v=$(grep -E "^[[:space:]]*$1=" "$ENV_FILE" | tail -1 | cut -d= -f2- || true)
  v="${v%%#*}"; v="$(echo "$v" | tr -d '[:space:]')"; v="${v%\"}"; v="${v#\"}"
  echo "$v"
}
REF="$(env_get STAGING_SUPABASE_REF)"
KEY="$(env_get STAGING_SHOPIFY_API_KEY)"
ORIGIN="$(env_get STAGING_PORTAL_ORIGIN)"; ORIGIN="${ORIGIN:-https://shoperks-staging.vercel.app}"; ORIGIN="${ORIGIN%/}"

[ "$REF" = "$EXPECTED_REF" ] || die "STAGING_SUPABASE_REF in $ENV_FILE is '$REF'; this script only runs against $EXPECTED_REF"
[ "$REF" != "$PROD_REF" ] || die "that is the production project"
[ "$KEY" = "$DEV_CLIENT_ID" ] || die "STAGING_SHOPIFY_API_KEY in $ENV_FILE is not the Shoperks Dev client id $DEV_CLIENT_ID"
[[ "$ORIGIN" =~ ^https://[a-z0-9.-]+$ ]] && [[ "$ORIGIN" != *shoperks.in* ]] || die "STAGING_PORTAL_ORIGIN must be an https origin that is not shoperks.in"
[ -n "${SUPABASE_PROJECT_REF:-}" ] && [ "${SUPABASE_PROJECT_REF}" != "$REF" ] && die "SUPABASE_PROJECT_REF is set to another project in your shell; unset it"
[ "${SHOPERKS_I_MEAN_PROD:-}" != "1" ] || die "SHOPERKS_I_MEAN_PROD=1 is set in your shell; this script never runs with it. Run: unset SHOPERKS_I_MEAN_PROD"
[ -x "$GUARD" ] || die "missing $GUARD"

# Every Supabase call goes through the guard. In dry run the guard only checks and prints.
sb() { "$GUARD" "$SUPABASE" "$@"; }
sb_check() { GUARD_DRY_RUN=1 "$GUARD" "$SUPABASE" "$@" >/dev/null || die "guard refused: supabase $*"; }

# ---- 2. Prerequisites -------------------------------------------------------------------------------------
command -v "$SUPABASE" >/dev/null 2>&1 || die "Supabase CLI not found. Install: brew install supabase/tap/supabase"
command -v openssl >/dev/null 2>&1 || die "openssl not found"
"$SUPABASE" db query --help >/dev/null 2>&1 || die "your Supabase CLI has no 'db query'. Update it: brew upgrade supabase"
if command -v node >/dev/null 2>&1; then
  NODE_V="$(node -v | tr -d v)"; NODE_MAJ="${NODE_V%%.*}"; NODE_MIN="$(echo "$NODE_V" | cut -d. -f2)"
  if [ "$NODE_MAJ" -lt 22 ] || { [ "$NODE_MAJ" -eq 22 ] && [ "$NODE_MIN" -lt 8 ]; }; then
    info "warning: Node $NODE_V found; the Shopify CLI needs 22.8 or newer (CLAUDE.md lesson 4). Not needed by this script."
  fi
else
  info "warning: node not found; the Shopify CLI needs Node 22.8 or newer. Not needed by this script."
fi

# ---- private temp files, deleted on exit ------------------------------------------------------------------
umask 077
TMPD="$(mktemp -d)"
trap 'rm -rf "$TMPD"' EXIT

# ---- 3. Link the CLI to staging ---------------------------------------------------------------------------
sb_check link --project-ref "$REF"
LINKED=""
[ -f "$ROOT/supabase/.temp/project-ref" ] && LINKED="$(tr -d '[:space:]' < "$ROOT/supabase/.temp/project-ref")"
if [ "$DRY_RUN" = "1" ]; then
  info "dry run: would link the Supabase CLI to $REF (now linked: ${LINKED:-nothing})"
elif [ "$LINKED" != "$REF" ]; then
  info "linking the Supabase CLI to $REF (if it asks for the database password, press Enter to skip)"
  (cd "$ROOT" && sb link --project-ref "$REF")
  LINKED="$(tr -d '[:space:]' < "$ROOT/supabase/.temp/project-ref")"
  [ "$LINKED" = "$REF" ] || die "link did not record $REF"
fi

# ---- 4. Which secrets exist already (names only) ----------------------------------------------------------
sb_check secrets list --project-ref "$REF"
EXISTING=""
if EXISTING="$(cd "$ROOT" && sb secrets list --project-ref "$REF" 2>/dev/null)"; then :; else
  [ "$DRY_RUN" = "1" ] && { info "dry run: could not list secrets (logged in? run: supabase login)"; EXISTING=""; } \
    || die "could not list the staging secrets. Run: supabase login"
fi
has_secret() { echo "$EXISTING" | grep -qE "(^|[^A-Z_])$1([^A-Z_]|$)"; }

GENERATED=()
KEPT=()
declare -a LINES=()
gen_value() { # name -> random value
  case "$1" in
    TOKEN_ENC_KEY) openssl rand -base64 32 | tr -d '\n';;   # AES-256 key, base64 of 32 bytes
    *) openssl rand -hex 32 | tr -d '\n';;
  esac
}
JOBS_NEW=""
for name in TOKEN_ENC_KEY JOBS_SECRET IP_HASH_SALT UNSUB_SECRET; do
  if has_secret "$name" && [ "$ROTATE" = "0" ]; then
    KEPT+=("$name")
  else
    GENERATED+=("$name")
    if [ "$DRY_RUN" = "0" ]; then
      v="$(gen_value "$name")"
      [ -n "$v" ] || die "openssl produced no value for $name"
      LINES+=("$name=$v")
      [ "$name" = "JOBS_SECRET" ] && JOBS_NEW="$v"
    fi
  fi
done
if [ "$ROTATE" = "1" ] && has_secret TOKEN_ENC_KEY; then
  info "note: TOKEN_ENC_KEY is rotated; open the app again on every staging store afterwards"
fi

# ---- 5. Shoperks Dev client secret ------------------------------------------------------------------------
if [ "$DRY_RUN" = "1" ]; then
  info "dry run: would ask for the Shoperks Dev client secret (hidden) for SHOPIFY_API_SECRET"
else
  echo
  echo "Paste the Shoperks Dev client secret (Dev Dashboard > Shoperks Dev > Settings > Client secret)."
  echo "Not the live Shoperks app. Nothing is shown while you paste."
  has_secret SHOPIFY_API_SECRET && echo "SHOPIFY_API_SECRET is already set: press Enter to keep it."
  IFS= read -r -s -p "Client secret: " CLIENT_SECRET; echo
  CLIENT_SECRET="$(printf '%s' "$CLIENT_SECRET" | tr -d '[:space:]')"
  if [ -z "$CLIENT_SECRET" ]; then
    has_secret SHOPIFY_API_SECRET || die "no client secret given and none is set yet"
    KEPT+=("SHOPIFY_API_SECRET")
  else
    [ "${#CLIENT_SECRET}" -ge 32 ] || die "that does not look like a client secret (too short)"
    [ "$CLIENT_SECRET" != "$DEV_CLIENT_ID" ] || die "that is the client ID, not the client secret"
    [[ "$CLIENT_SECRET" == shpss_* ]] || info "note: Shopify client secrets usually start with shpss_; using it anyway"
    LINES+=("SHOPIFY_API_SECRET=$CLIENT_SECRET")
    GENERATED+=("SHOPIFY_API_SECRET (pasted)")
  fi
  unset CLIENT_SECRET
fi

# ---- non-secret settings ----------------------------------------------------------------------------------
ALLOWLIST="${EMAIL_ALLOWLIST:-}"
if [ "$DRY_RUN" = "0" ] && [ -z "$ALLOWLIST" ] && ! has_secret EMAIL_ALLOWLIST; then
  read -r -p "Your own test email addresses for EMAIL_ALLOWLIST (comma separated, Enter to skip): " ALLOWLIST
  ALLOWLIST="$(printf '%s' "$ALLOWLIST" | tr -d '[:space:]')"
fi
LINES+=(
  "SHOPIFY_API_KEY=$DEV_CLIENT_ID"
  "SHOPERKS_ENV=staging"
  "PORTAL_BASE=$ORIGIN"
  "PUBLIC_API_BASE=https://$REF.supabase.co/functions/v1/api"
  "EMAIL_PROVIDER=mock"
  "EMAIL_FROM=\"Shoperks Rewards (staging) <rewards@mail.shoperks.in>\""
)
[ -n "$ALLOWLIST" ] && LINES+=("EMAIL_ALLOWLIST=$ALLOWLIST")
SETTINGS="SHOPIFY_API_KEY SHOPERKS_ENV PORTAL_BASE PUBLIC_API_BASE EMAIL_PROVIDER EMAIL_FROM${ALLOWLIST:+ EMAIL_ALLOWLIST}"

# Last line of defence: nothing that points at production.
for l in "${LINES[@]}"; do
  case "$l" in *"$PROD_REF"*|*"$PROD_CLIENT_ID"*|*shoperks-dtpxf0et*) die "a value contains a production identifier";; esac
done

SECRETS_FILE="$TMPD/secrets.env"
: > "$SECRETS_FILE"
for l in "${LINES[@]}"; do printf '%s\n' "$l" >> "$SECRETS_FILE"; done
sb_check secrets set --yes --project-ref "$REF" --env-file "$SECRETS_FILE"

# ---- 6. Vault SQL -----------------------------------------------------------------------------------------
FUNCTIONS_BASE="https://$REF.supabase.co/functions/v1/"
VAULT_SQL="$TMPD/vault.sql"
vault_upsert() { # name value (values are hex or a URL: no quotes inside)
  cat >> "$VAULT_SQL" <<SQL
do \$\$
declare v uuid;
begin
  select id into v from vault.secrets where name = '$1';
  if v is null then perform vault.create_secret('$2', '$1');
  else perform vault.update_secret(v, '$2'); end if;
end \$\$;
SQL
}
: > "$VAULT_SQL"
vault_upsert functions_base "$FUNCTIONS_BASE"
[ -n "$JOBS_NEW" ] && vault_upsert jobs_secret "$JOBS_NEW"
if [ "$DRY_RUN" = "0" ] || [ "$LINKED" = "$REF" ]; then
  sb_check db query --remote --yes -f "$VAULT_SQL"
else
  info "dry run: the Vault step is checked by the guard after the link (the real run links first)"
fi

if [ "$DRY_RUN" = "1" ]; then
  echo
  info "DRY RUN, nothing changed. Target: $REF. All guard checks passed."
  info "would generate: ${GENERATED[*]:-nothing}"
  info "would keep:     ${KEPT[*]:-nothing}"
  info "would set:      SHOPIFY_API_SECRET (asked), $SETTINGS"
  info "would write Vault: functions_base = $FUNCTIONS_BASE$( [[ " ${GENERATED[*]:-} " == *" JOBS_SECRET "* ]] && echo ", jobs_secret = (new JOBS_SECRET)")"
  exit 0
fi

# ---- apply --------------------------------------------------------------------------------------------------
mask() { # hide every secret value in a command's output before showing it
  local out="$1" l v
  for l in "${LINES[@]}"; do v="${l#*=}"; [ ${#v} -ge 16 ] && out="${out//"$v"/****}"; done
  printf '%s\n' "$out"
}
info "setting edge function secrets on $REF"
if ! OUT="$(cd "$ROOT" && sb secrets set --yes --project-ref "$REF" --env-file "$SECRETS_FILE" 2>&1)"; then
  mask "$OUT" >&2; die "supabase secrets set failed"
fi

info "writing Vault secrets (functions_base$( [ -n "$JOBS_NEW" ] && echo ", jobs_secret"))"
if ! OUT="$(cd "$ROOT" && sb db query --remote --yes -f "$VAULT_SQL" 2>&1)"; then
  mask "$OUT" >&2; die "Vault update failed (is the database loaded? see docs/v2/STAGING_RUNBOOK.md)"
fi
if has_secret JOBS_SECRET && [ -z "$JOBS_NEW" ]; then
  info "JOBS_SECRET was kept, so Vault jobs_secret was left as it is (run with --rotate to renew both together)"
fi

# ---- 7. Verify (names only) -------------------------------------------------------------------------------
EXISTING="$(cd "$ROOT" && sb secrets list --project-ref "$REF" 2>/dev/null || true)"
MISSING=()
for n in SHOPIFY_API_SECRET SHOPIFY_API_KEY TOKEN_ENC_KEY JOBS_SECRET IP_HASH_SALT UNSUB_SECRET SHOPERKS_ENV PORTAL_BASE PUBLIC_API_BASE EMAIL_PROVIDER EMAIL_FROM; do
  has_secret "$n" || MISSING+=("$n")
done
VAULT_NAMES="$(cd "$ROOT" && sb db query --remote --read-only "select string_agg(name, ',' order by name) as names from vault.secrets where name in ('functions_base','jobs_secret')" 2>/dev/null || true)"
echo
info "generated: ${GENERATED[*]:-nothing}"
info "kept:      ${KEPT[*]:-nothing}"
info "settings:  $SETTINGS"
info "Vault:     $(echo "$VAULT_NAMES" | grep -oE 'functions_base(,jobs_secret)?|jobs_secret' | head -1 || echo unknown)"
[ ${#MISSING[@]} -eq 0 ] || die "these secret names are still missing on $REF: ${MISSING[*]}"
info "done. No secret value was printed or saved in the repo."
