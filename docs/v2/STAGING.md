# Shoperks staging: a second app, two dev stores, a staging backend

Status: written 2026-11-28 with `docs/v2/SCOPE_U2.md`. WP15 (section 4, the code side) is implemented on `v2/integration`. Created so far (2026-12-03): the "Shoperks Dev" app (client id `638b85987e4955599379b57b398ed873`, Dev Dashboard app id 453141069825), store A `shoperks-staging.myshopify.com`, store B `shoperks-staging-brand.myshopify.com`, and the staging Supabase project `xkzvpkompvtdgudtxmls` (section 2.1 has what is loaded on it). The staging Vercel project is created by the founder with the Vercel CLI on the first deploy (`docs/v2/STAGING_RUNBOOK.md`). Founder steps from a Mac: `docs/v2/STAGING_RUNBOOK.md`.
Goal: test Update 1 (the H2 checks) and Update 2 on real Shopify stores without touching anything that is live or in review.

## 1. What must never be touched by testing

| Live thing | Identifier | Why |
|---|---|---|
| Shoperks app (in App Store review) | client id `f8fafa2631a520fdb037fa9649af2d95`, config `shopify-app/shopify.app.shoperks.toml` | Any deploy or config change can affect the review. |
| Production Supabase | project ref `uaokecumrzewyrtxzxov` | Live api v5 and the v1 data. |
| Reviewer's dev store | `shoperks-dtpxf0et.myshopify.com` (visitor code `utwewm`) | App Review uses it; keep it exactly as submitted. |
| Production Vercel project | shoperks-website on `www.shoperks.in` | Serves the live portal. |

Hazard (fixed in WP15): the production toml had `automatically_update_urls_on_dev = true` and `npm run dev` ran `shopify app dev` on the default config, the app under review. Now both tomls say `false`, `npm run dev` targets `--config shoperks-dev` through the guard, and plain `npm run deploy` refuses (section 4.7). Run the Shopify scripts only from a checkout that has these changes.

## 2. What to create (one time, by the founder)

| # | Create | Name / value | Notes |
|---|---|---|---|
| 1 | Dev store A (host) | `shoperks-staging` (created) (Partner Dashboard, Stores, Add store, development store) | Bogus Gateway (card `1` approves, CLAUDE.md lesson 7). Theme with the Online Store. Note its visitor password. |
| 2 | Dev store B (advertiser) | `shoperks-staging-brand` (created) | Same. Add a custom domain only if one is spare (to test auto-apply on a custom domain); otherwise the myshopify domain is fine. |
| 3 | Test app | "Shoperks Dev" (created: client id `638b85987e4955599379b57b398ed873`). Copy its client secret into the staging Supabase secrets only. | Separate app, separate secret. Request protected customer data Level 1 on this app too (dev stores can be used for testing; WP16 item U2-2 confirms delivery). |
| 4 | App config file | `shopify-app/shopify.app.shoperks-dev.toml` (committed in WP15, client id filled, profile U1 active) | The staging ref is filled by `scripts/staging-fill.sh` (below). Profile U2: see the comments in the file. |
| 5 | Staging Supabase project | `shoperks-staging` (created: ref `xkzvpkompvtdgudtxmls`), region ap-south-1 (Mumbai), free tier is fine | Free tier pauses after about a week idle (CLAUDE.md lesson 5): restore before a test session and wait 2 minutes. Note its ref (call it `STG`). |
| 6 | Staging Vercel project | `shoperks-staging` (default domain `shoperks-staging.vercel.app`), created and linked with `vercel link` inside `dist-staging/` on the first deploy, under the founder's personal Vercel account (STAGING_RUNBOOK step 9) | Deploys only the output of `scripts/build-staging.sh` (section 4.4). Not connected to the shoperks-website repo, so pushes never deploy it. Note its project id. |
| 7 | Email (U2) | Resend account; API key restricted to "sending access"; domain `mail.shoperks.in` verified (SPF, DKIM) when ready | Until the domain is verified, staging uses `EMAIL_PROVIDER=mock`. |

### 2.1 Staging resources (as created, 2026-12-03)

| Thing | Value |
|---|---|
| Supabase project | `shoperks-staging`, ref `xkzvpkompvtdgudtxmls`, ap-south-1, URL `https://xkzvpkompvtdgudtxmls.supabase.co` |
| App | Shoperks Dev, client id `638b85987e4955599379b57b398ed873` |
| Store A (host) | `shoperks-staging.myshopify.com` |
| Store B (advertiser) | `shoperks-staging-brand.myshopify.com` (`STAGING_ADV_STORE`) |
| Vercel | `shoperks-staging`, ids in `.env.staging` after `vercel link` |
| `.env.staging` | `cp .env.staging.example .env.staging`: the example now carries the staging ref and both stores; only the two Vercel ids are added later |
| Tracked files | `scripts/staging-fill.sh` has been run and committed: the dev toml webhooks and `ENDPOINTS.staging` use `xkzvpkompvtdgudtxmls` |

Database on `xkzvpkompvtdgudtxmls` (state at hand-back of the staging setup agent, 2026-12-03): the v1 schema
(`supabase/tests/sql/01_v1_schema.sql`, recorded as migration `v1_schema`) and migration 001 (`v2_shop_auth`) are applied
with the Supabase MCP `apply_migration`. 002 to 022 are NOT applied yet: the MCP asks a person to confirm any statement
with `drop`, and that confirmation cannot be given from an unattended agent. The lead finishes 002 to 022 (MCP, with the
founder confirming) or the founder does it with the CLI (STAGING_RUNBOOK appendix A). The local harness applied v1 schema
plus 001 to 022 without the v1 seed cleanly, ending with only `ranking_performance_terms` on. No seed is loaded (section 3:
two test brands on store B plus one legacy brand, never the production demo rows).
Edge functions: `gdpr` deployed (MCP, verify_jwt off). `api`, `admin`, `webhooks`, `jobs` (and `gdpr` again) are deployed
from the branch with the CLI (STAGING_RUNBOOK step 8), which bundles the repo code byte for byte.

### Staging Supabase secrets
```
supabase secrets set --project-ref STG \
  SHOPIFY_API_SECRET=<Shoperks Dev client secret> \
  SHOPIFY_API_KEY=<Shoperks Dev client id> \
  TOKEN_ENC_KEY=<new base64 32 bytes, never the prod key> \
  JOBS_SECRET=<new random> \
  IP_HASH_SALT=<new random> \
  SHOPERKS_ENV=staging \
  PORTAL_BASE=https://shoperks-staging.vercel.app \
  UNSUB_SECRET=<new random> \
  EMAIL_PROVIDER=mock \
  EMAIL_FROM="Shoperks Rewards (staging) <rewards@mail.shoperks.in>" \
  EMAIL_ALLOWLIST=<your own test addresses, comma separated> \
  RESEND_API_KEY=<optional, staging key>
```
### Local settings file `.env.staging` (git-ignored)
Copy `.env.staging.example` to `.env.staging` at the repo root and fill it in. No secrets: refs and ids only.
Read by `scripts/guard-prod.sh`, `scripts/build-staging.sh` and `scripts/staging-fill.sh` (`SHOPERKS_STAGING_ENV` overrides the path).

| Key | Value |
|---|---|
| `STAGING_SUPABASE_REF` | ref of item 5 (20 lowercase letters). Placeholder until the project exists: every staging script refuses while it is empty. |
| `STAGING_SHOPIFY_API_KEY` | `638b85987e4955599379b57b398ed873` (prefilled) |
| `STAGING_PORTAL_ORIGIN` | `https://shoperks-staging.vercel.app` unless Vercel assigns another domain |
| `STAGING_VERCEL_PROJECT_ID`, `STAGING_VERCEL_ORG_ID` | item 6 (Vercel project settings) |
| `STAGING_HOST_STORE` | `shoperks-staging.myshopify.com` (prefilled) |
| `STAGING_ADV_STORE` | item 2, when created |
| `PROD_VERCEL_PROJECT_ID` | optional: the shoperks-website project id, so the guard also refuses it by id |

Then run `scripts/staging-fill.sh`: it writes the staging ref (and the portal origin if different) into the two tracked files that cannot read env vars, `shopify-app/shopify.app.shoperks-dev.toml` and `ENDPOINTS.staging` in `ThankYou.jsx`. Review and commit that diff (it contains no secret). Until then `npm run dev` / `deploy:staging` refuse and a staging metafield renders no banner.

**`scripts/staging-set-secrets.sh` does all of this block and the Vault step below** (founder, on his Mac):
`scripts/staging-set-secrets.sh --dry-run`, then `scripts/staging-set-secrets.sh`. It refuses unless `.env.staging` names
`xkzvpkompvtdgudtxmls`, runs every Supabase command through `guard-prod.sh`, links the CLI to staging, generates
`TOKEN_ENC_KEY` (base64 of 32 random bytes), `JOBS_SECRET`, `IP_HASH_SALT`, `UNSUB_SECRET` (64 hex) locally with openssl
(only the missing ones; `--rotate` renews all four), asks for the Shoperks Dev client secret with hidden input, sets
`SHOPIFY_API_KEY`, `SHOPERKS_ENV=staging`, `PORTAL_BASE` (from `STAGING_PORTAL_ORIGIN`), `PUBLIC_API_BASE`,
`EMAIL_PROVIDER=mock`, `EMAIL_FROM` and (asked) `EMAIL_ALLOWLIST`, then upserts the Vault secrets `functions_base` and
`jobs_secret` (same value as `JOBS_SECRET`, written whenever `JOBS_SECRET` is new) with `supabase db query --remote`.
Values travel only through mode-600 temp files that are deleted on exit (never on a command line, so the guard's log line
shows no value) and the script prints secret names only. Not set by it: `RESEND_API_KEY` (only when the mail domain is
verified) and `SHOPIFY_REQUIRED_SCOPES` (U2 profile, ROLLOUT_U2 step 9). Prerequisites: Supabase CLI with `db query`
(recent; `brew upgrade supabase`) and `supabase login`; openssl; Node 22.8+ only for the Shopify CLI afterwards.

Vault (SQL editor on the staging project, before migration 007 and 013; done by `staging-set-secrets.sh`):
```
select vault.create_secret('<same value as JOBS_SECRET>', 'jobs_secret');
select vault.create_secret('https://STG.supabase.co/functions/v1/', 'functions_base');
```

## 3. Database on staging
Apply, in order, on the **staging** project only: the v1 schema (from a schema-only dump of production, or `supabase/tests/sql/01_v1_schema.sql` if a dump is not wanted), then `supabase/migrations/` 001 to 013 (013 is final since WP15), then (for U2) `supabase/migrations/` 014 to 022 (021 final since the wave 3 integration, 022 holds the review fixes).

**U2 feature flags off on staging (re-review R3).** A staging project that applied 013 before its seed was changed
still has some U2 flags on (013 inserts with `on conflict do nothing`, so re-applying it does not reset them). Right
after the U2 migrations, set every U2 flag off explicitly and check it; `ROLLOUT_U2.md` section 11 turns them on one by
one:
```sql
update t_feature_flag set enabled = (key = 'ranking_performance_terms'), updated_at = now();
select key, enabled from t_feature_flag order by key;   -- only ranking_performance_terms is true
```
 No migration contains a project ref any more: the job URLs come from the Vault secret `functions_base` at run time (007 and 013), and a job sends nothing while that secret is missing.
Seed: two test brands linked to store B with categories that do not clash with store A, plus one legacy shared-code brand (to test U1 behaviour). Never copy production rows (they contain a buyer email).
Command form, always through the guard (4.8). `supabase db push` has no `--project-ref`; it uses the linked project or `--db-url`, and the guard checks either:
```
scripts/guard-prod.sh supabase link --project-ref STG
scripts/guard-prod.sh supabase db push            # guard reads supabase/.temp/project-ref and refuses anything but STG
```

## 4. Pointing builds at staging without changing production config (WP15)

| Piece | Today (hard-coded) | Change |
|---|---|---|
| Thank You extension | `API_BASE`, `PORTAL_BASE` constants in `ThankYou.jsx` | 4.1: endpoints chosen by an `env` key in its own metafield |
| Admin SPA | `API_KEY` constant in `admin-app/build.mjs` | `SHOPIFY_API_KEY` and `OUT_DIR` env vars; defaults stay production |
| Portal | `const API = "https://uaokecumrzewyrtxzxov..."` in `rewards.html` | rewritten by `build-staging.sh` in the staging output only |
| Vercel rewrites | `portal-site/vercel.json` points `/api/admin` at the prod function | `build-staging.sh` writes a staging `vercel.json` into the staging output |
| Edge functions | env from Supabase secrets (`SUPABASE_URL` is set per project) | no code change; admin refuses metafield writes when misconfigured (4.5) |
| pg_cron job URLs | prod ref in migration 007 | migration 013 reads `functions_base` from Vault at run time |
| Shopify app config | one toml | second toml + scripts that always name the config (4.7) |

Implemented in WP15 (files: `ThankYou.jsx`, `admin-app/build.mjs`, `supabase/functions/_shared/env.ts`, `_shared/metafield.ts`, `admin/*`, `scripts/build-staging.sh`, `scripts/staging-fill.sh`, `scripts/guard-prod.sh`, `scripts/confirm-prod.mjs`, `shopify-app/package.json`, both tomls, migrations 007 and 013). Tests: `docs/v2/TESTING.md`.

### 4.1 Extension: one bundle, endpoints from the metafield
The extension cannot read environment variables, and a build-time switch risks shipping a staging build to production. Instead the bundle carries a fixed table and picks an entry from its own app-owned metafield (which only our app can write):
```js
export const ENDPOINTS = {
  prod:    { api: "https://uaokecumrzewyrtxzxov.supabase.co/functions/v1", portal: "https://www.shoperks.in/rewards.html" },
  staging: { api: "https://STG.supabase.co/functions/v1",                  portal: "https://shoperks-staging.vercel.app/rewards.html" },
};
// $app:shoperks/config value          -> endpoints
// {"enabled":true}                     -> prod     (what the production admin writes today; no change)
// {"enabled":true,"env":"staging"}     -> staging  (what the staging admin writes)
// {"enabled":true,"env":<anything else>} -> buyers: nothing rendered (fail closed)
// no metafield / unreadable            -> buyers: nothing (U1 rule); editor: preview banner with the plain icon,
//                                         NO px ping (so a fresh staging store never calls production)
```
As built: the table also carries the plain `icon` per environment; an entry is used only when all its URLs are complete (`endpointsValid`: a 20-letter Supabase ref, https portal and icon), so the unfilled `STAGING_SUPABASE_REF` placeholder means "unknown env": nothing renders, also in the editor. Only a missing `env` key means prod (`"env":"prod"` is unknown). An unreadable metafield (not a JSON object) is treated like no metafield. In the no-metafield editor preview the portal link carries no shop or order.
The same bundle is tested on staging and released to production. The only behaviour change for production: before the first admin open (no metafield yet) the editor preview shows the plain icon instead of pinging `/px?preview=1`. Production is unaffected in practice because managed install opens the admin first, which writes the metafield (ROLLOUT_U1 step 6).

### 4.2 Admin SPA
`SHOPIFY_API_KEY=<dev client id> OUT_DIR=<dir> node admin-app/build.mjs` (`OUT_DIR` absolute or relative to `admin-app/`; the key must be 32 hex characters). Defaults (no env) produce exactly today's production build (checked: `portal-site/app` byte-identical).

### 4.3 Admin function writes the env key
`admin` adds `env: "staging"` to the metafield JSON when `SHOPERKS_ENV=staging`. As built (`_shared/env.ts`): prod = `SUPABASE_URL` host is `uaokecumrzewyrtxzxov.supabase.co` and `SHOPERKS_ENV` unset or `prod`; staging = `SHOPERKS_ENV=staging` on any other project with a `SHOPIFY_API_KEY` that is set and not the production client id; anything else (including `SHOPERKS_ENV=staging` on production) is misconfigured: every metafield write answers 500 `misconfigured_env` before any Shopify call (also on `/bootstrap` when a sync is due; on/off changes are reverted). Production values stay exactly `{"enabled":true|false}`. WP16 confirms the staging `SUPABASE_URL` is the plain project URL (the first `/bootstrap` on store A writes `{"enabled":false,"env":"staging"}`).

### 4.4 `scripts/build-staging.sh`
Builds into `dist-staging/` (git-ignored): the SPA with the dev client id; `rewards.html`, `rewards-privacy.html`, `unsubscribe.html`, `gift-icon.png` copied from `portal-site/` with the API URL replaced by `https://STG.supabase.co/functions/v1/api`; a `vercel.json` whose `/api/admin/:path*` rewrite targets `https://STG.supabase.co/functions/v1/admin/:path*`. It ends by grepping the output: any occurrence of `uaokecumrzewyrtxzxov` or `f8fafa2631a520fdb037fa9649af2d95` fails the build and deletes the output. As built: reads `.env.staging` (refuses an empty or production ref or client id), refuses to write into `portal-site/` or `admin-app/`, adds `X-Robots-Tag: noindex`, and copies `unsubscribe.html`, `gift-icon.png`, `logo-final.png` only if present (today `gift-icon.png` is not in this repo: add it to `portal-site/` or the staging plain icon 404s; the px redirect still uses the production icon, a static file).
Deploy (founder): `VERCEL_ORG_ID=<org> VERCEL_PROJECT_ID=<staging project id> scripts/guard-prod.sh vercel deploy dist-staging --prod`. The guard refuses the production project id.

### 4.5 Edge functions
Deploy with `scripts/guard-prod.sh supabase functions deploy api gdpr webhooks jobs admin --project-ref STG`. `supabase/config.toml` keeps `verify_jwt = false` for all five.

### 4.6 Webhooks
Only the dev toml points at `STG`. Shopify sends dev app webhooks signed with the dev app's secret, which only the staging project has.

### 4.7 Shopify CLI scripts (`shopify-app/package.json`)
As built:
```
"dev":            "../scripts/guard-prod.sh shopify app dev --config shoperks-dev",
"deploy":         "echo 'Refusing: use npm run deploy:staging ... or npm run deploy:prod ...' >&2 && exit 1",
"deploy:staging": "../scripts/guard-prod.sh shopify app deploy --config shoperks-dev",
"deploy:prod":    "node ../scripts/confirm-prod.mjs && shopify app deploy --config shoperks",
"info":           "../scripts/guard-prod.sh shopify app info --config shoperks-dev",
"info:prod":      "shopify app info --config shoperks"
```
`confirm-prod.mjs` passes only with `SHOPERKS_CONFIRM_PROD=shoperks-rewards` (the production handle, read from the production toml, whose client id it also checks): `SHOPERKS_CONFIRM_PROD=shoperks-rewards npm run deploy:prod`. The dev toml sets `automatically_update_urls_on_dev = false` and `dev_store_url = "shoperks-staging.myshopify.com"`; the production toml now also has `automatically_update_urls_on_dev = false`. CLAUDE.md "Commands" is updated in WP15. After every staging deploy, re-add the block on the staging store's Thank You page (CLAUDE.md lesson 2). WP16 confirms first that deploying the shared extension folder with `--config shoperks-dev` registers it on the dev app only.

### 4.8 `scripts/guard-prod.sh`
Wraps any command. Exits 1 if the command line or `VERCEL_PROJECT_ID` contains the production ref, the production client id, the production Vercel project id, or the reviewer store domain, unless `SHOPERKS_I_MEAN_PROD=1` is set by a person. Used by every staging instruction in this file.
As built, it also allow-lists per CLI from `.env.staging` (and refuses all three CLIs without that file):
- `shopify`: `--config` is required; the config's `client_id` must be `STAGING_SHOPIFY_API_KEY`, it must contain no production identifier and no placeholder; `--store` must be a staging store; for `dev`/`deploy` the toml's webhooks and `ENDPOINTS.staging` must use `STAGING_SUPABASE_REF` and URL auto-update must be off.
- `supabase`: anything not purely local (`start`, `status`, `functions serve`, `migration new`, `db reset` without `--linked`, `--local`) must target `STAGING_SUPABASE_REF` via `--project-ref`, `--db-url`, or the linked `supabase/.temp/project-ref`.
- `vercel`: `VERCEL_PROJECT_ID` must equal `STAGING_VERCEL_PROJECT_ID`, `VERCEL_ORG_ID` must be set, and a folder argument must contain no production identifier.
`GUARD_DRY_RUN=1` checks and prints instead of running (used by the tests).

## 5. Order of setup
1. WP15 merged (env plumbing, scripts, guard, migration 013).
2. Create items 2, 5, 6 of section 2 (1 and 3 exist); fill `.env.staging`; run `scripts/staging-fill.sh` and commit the diff; `scripts/build-staging.sh`.
3. Staging DB (section 3) with 001 to 012 and 013; secrets and Vault.
4. `scripts/guard-prod.sh supabase functions deploy api gdpr webhooks jobs admin --project-ref STG`; `VERCEL_ORG_ID=... VERCEL_PROJECT_ID=... scripts/guard-prod.sh vercel deploy dist-staging --prod`.
5. `cd shopify-app && npm run deploy:staging` (Node 22.8+); install "Shoperks Dev" on store A; add the block on the Thank You page.
6. Run 6.1 and 6.2 (U1). Record in `docs/v2/SPIKES.md`.
7. Switch the dev toml to profile U2, apply 014 to 022 on `STG`, set the U2 flags off (section 3), deploy U2 functions and build, install on store B too, run 6.3 and 6.4. Follow the order of `ROLLOUT_U2.md` (its section 1 is this rehearsal).

## 6. Checklists (record yes/no and evidence in `docs/v2/SPIKES.md`)

### 6.1 WP0 real-store checks from REVIEW_U1 H2 (U1 blocker; dev app on store A, scopes `""`)
1. `metafieldsSet` on `$app:shoperks` / `config` works with scopes `""`, and `shopify.appMetafields` in the Thank You extension returns it in the shape `ThankYou.jsx` reads (`target.type = shop`, `metafield.namespace/key/value`).
2. `orderConfirmation.order.id` equals the order id in the webhook payload (needed for U2 attribution and for the `orders_to_redact` match). (Needs the U2 profile with `read_orders` for the webhook side: run it in 6.3 as U2-1 and copy the result here.)
3. The checkout editor preview really loads the icon as `/api/px?shop=...&preview=1` (`extension.editor` set, or order id `0`), so the banner renders there marked "Preview only" even when the shop is not live. (With 4.1: true once the metafield exists; with no metafield the preview shows the plain icon and sends no ping. Check both.)
4. The editor deep link opens the Thank You page with the block.
5. Manual test: offers **off**, place a Bogus Gateway order (card `1`), the banner is gone; offers **on**, new order, the banner is back.
6. A store that has never opened the new admin (no metafield) shows **no** banner.
Plus (from SCOPE WP0 and TESTING "Pending"): `shopify.scopes.request` for an optional scope in the embedded app (U2-5); App Bridge ID token, toasts, 401 re-auth in the admin iframe; Chrome incognito; Lighthouse inside the admin (LCP, CLS); `frame-ancestors` accepted; uninstall then reinstall: metafield kept or rewritten on first admin open; `app/uninstalled` and `app/scopes_update` arrive signed and are processed; pg_net jobs succeed (`cron.job_run_details`); `CF-Connecting-IP` limiter check from ROLLOUT_U1 step 7 against `STG`.

### 6.2 U1 regression on staging (ROLLOUT_U1 steps 6 to 8 adapted)
- Order before setup: no banner. Pick a category: banner shows, portal lists the seeded offers, claim works, reload shows "already claimed", the claim email reveals the code, another email does not.
- `/offers?pid=` for a claimed order has `claimed` without `code`.
- Block a brand, block a category, allow same category: `/offers` and the admin list agree.
- Rollup after 10 minutes: Home numbers match the orders placed.
- The env key: the staging metafield value is `{"enabled":true,"env":"staging"}`; every network request from the banner goes to `STG` or `shoperks-staging.vercel.app` (browser devtools, Network tab). Zero requests to `uaokecumrzewyrtxzxov`.

### 6.3 Update 2 platform spikes (SCOPE_U2 section 14)
**Hard gate (review U2 H2, ROLLOUT_U2 R2):** U2-1 to U2-8 must all pass here, with the evidence in `docs/v2/SPIKES.md`,
before any advertiser goes live in production (ROLLOUT_U2 11.1). They are facts about real stores that no local test can
prove. During the spikes the api logs must show no `host_order_mismatch` line (the code's fail-safe when the ids differ).
- U2-1: Thank You order id (from the banner's portal link `order=`) equals `orders/create` `id` for the same order on store A. Record both raw values side by side; then claim a unique-code offer on that order and confirm it is verified by the webhook (no JIT lookup) and gets a code.
- U2-2: orders webhooks with `include_fields` arrive on the dev stores (before any PCD review); `landing_site` present; after visiting `/discount/CODE?redirect=%2F%3Fsp%3D<token>` and ordering in the same session, `landing_site` contains the token (directly or inside `redirect`). If not, check GraphQL `customerJourneySummary.firstVisit.landingPage`.
- U2-3: on store B, the auto-apply link applies a single-use code created by the app, lands on `/?sp=<token>`, and checkout shows the discount; also on a custom domain if available.
- U2-4: the discount link probe returns `auto` for store B and `copy` for a URL that answers 404 (any non-Shopify https host).
- U2-5: optional `write_discounts` request flow in the embedded admin; on an existing install, the admin asks for the new required `read_orders` and `app/scopes_update` arrives.
- U2-6: a cohort discount's `endsAt` applies to every code added by `discountRedeemCodeBulkAdd`; a code works once (second order refused); `discountCodeRedeemCodeBulkDelete` removes unassigned codes.
- U2-7: JIT `order(id:)` on store A answers within 2 s with an expiring offline token.
- U2-8: the extension reads `{"enabled":true,"env":"staging"}` correctly (value is the full JSON).

### 6.4 Update 2 feature checks (store A host, store B advertiser)
Advertiser and offers
- Enable "Publish offers" on store B: terms checkbox required; learning consent checkbox unticked by default; rows in `t_legal_acceptance` with version, user id, time.
- First offer is `pending_review` and not served; approve in SQL; cohort 1 created on store B with codes; Settings shows link mode `auto` (or `copy`).
- Edit value: version 2 with its own cohort; codes from version 1 still work until their expiry.
Verified claims and redemptions
- Order on store A, open the portal immediately: claim either succeeds or shows "Confirming your order" and then succeeds (webhook or JIT).
- Fabricated pid (base64 of `shopify:999999:sp-stg-host.myshopify.com`): `/claim` on a unique-code offer answers `order_unverified` every time.
- Use the code on store B with Bogus Gateway: one `t_redemption` confirmed, tied to the claim and host; event `redemption` logged.
- Cancel the store B order: redemption reversed. Full refund: reversed. Partial refund: not reversed.
- Cancel a store A order before claiming: the claim answers `not_available` (no code). Cancel one after claiming: the code
  still works and the claim has `host_order_cancelled_at` set (review U2 M3).
Review fixes (migration 022)
- Approved brand on store B changes its categories: the live categories stay, `fn_review_queue()` lists the change, and on
  a store A in either category the brand is hidden until `fn_review_revision` applies it (review U2 H1).
- Brand website set to a site that is not store B's own domain: refused with "Use your own store address" (H1).
- Lift test on with only one offer for an order: the buyer always gets a claimable coupon; `t_offer_serve.lift_excluded`
  is true for that serve (M2).
- Portal: devtools shows `Referrer-Policy: no-referrer` on `/rewards.html`; following "Shop now" to store B sends no
  Referer (M5).
- Disable the webhook temporarily (or delete the receipt): `reconcile_orders` picks the order up within the hour.
Targeting
- Store A category Clothing; brands on store B in Shoes and Kitchen: Shoes ranks first on every order.
- Offer with minimum spend 6x the store A order total: not shown; 2x: shown, below an equal offer with no minimum.
- An offer with less than 14 days left in its cohort is not shown.
- Discount guidance on the offer form: label and source links shown; with no rows, the generic text.
Friction
- Claim shows "Use by {date} ({n} days left)"; Copy button copies the code; "Shop now" applies the code (auto) or goes to the site (copy).
- Reminder box unticked by default; claim with it ticked: one outbox row, due 3 days before expiry. Set `due_at` to now in SQL, run `email_reminders`: one email to an allowlisted address (or one mock row); run again: no second email. Click unsubscribe: suppression row; one-click POST works.
- Host store A has not accepted the new host terms: the reminder is skipped with `host_terms`. Accept on Home: the next one sends.
Learning consent
- Turn learning consent on and off on store B: `/offers` ranking for that brand changes only when on (compare scores in the debug log on staging).
Lift test
- Offer with lift test on and `lift_control_bp` raised to 5000 on staging (50%, to see both arms quickly): some orders show "Visit {brand}" with no claim form; claiming that offer on those orders is refused; an order on store B through a link-arm token creates a `t_attributed_order` with `arm = link`, `matched_by = token`. Lift report shows "Not enough data yet". Reset to 500.
Analytics
- Advertiser Home on store B shows serves, claims, redemptions, GMV, attributed orders; no store A name or domain anywhere in the advertiser responses (check JSON).
Compliance
- `customers/redact` and `shop/redact` from store A (Partner Dashboard test webhooks or a signed request to `STG`) remove contact data and add a suppression; a redacted contact gets no reminder.
- Webhook receipts contain no `landing_site` URL (only `{"sp": ...}`).

### 6.5 Hygiene
- Use only allowlisted, own email addresses on staging. Never real buyer data.
- After testing: offers off on store A, staging flags back to defaults, `lift_control_bp` reset, test codes ended (deleted on store B).
