# Staging runbook: from "open Terminal" to "banner visible on shoperks-staging"

For: the founder, on his Mac. Written 2026-12-03. Background: `docs/v2/STAGING.md`.
Do the steps in order. Copy each grey block into Terminal as it is. If a command prints `STOP` or `REFUSED`, stop
there and send the output to the lead.

What this touches: only the staging things below. It never touches the live app, the live Supabase project, the
reviewer's store or www.shoperks.in.

| Staging thing | Value |
|---|---|
| Supabase project | `xkzvpkompvtdgudtxmls` (shoperks-staging, Mumbai) |
| Shopify app | Shoperks Dev, client id `638b85987e4955599379b57b398ed873` |
| Host store (A) | `shoperks-staging.myshopify.com` |
| Advertiser store (B) | `shoperks-staging-brand.myshopify.com` |
| Vercel project | `shoperks-staging` (you create it in step 9) |

Never, in this runbook: `npm run deploy` without `:staging`, `deploy:prod`, `SHOPERKS_I_MEAN_PROD=1`, or any command
that names `uaokecumrzewyrtxzxov`, `f8fafa26...`, `shoperks-dtpxf0et` or the shoperks-website Vercel project.

---

## Step 0. Open Terminal

Press Cmd + Space, type `Terminal`, press Enter.

## Step 1. One-time tools (skip any you already have)

Check what you have:
```bash
node -v
supabase --version
vercel --version
git --version
```

- Node must be 22.8 or newer (CLAUDE.md lesson 4). If it is older or missing:
  ```bash
  brew install node@22 && brew link --overwrite --force node@22
  node -v
  ```
- Supabase CLI must be recent enough to have `supabase db query`. Install or update:
  ```bash
  brew install supabase/tap/supabase || brew upgrade supabase
  supabase db query --help | head -3
  ```
  The last line must print a description, not "unknown command".
- Vercel CLI:
  ```bash
  npm install -g vercel
  ```
- The Shopify CLI comes with the project (step 3), nothing to install.

## Step 2. Get the branch

Wait until the lead says `v2/integration` is pushed. Then:
```bash
cd ~/shoperks
git status
```
If `git status` shows changes you care about, commit or stash them first. Then:
```bash
git fetch ankitrav
git checkout v2/integration
git pull ankitrav v2/integration
git log --oneline -3
```
(If your remote is called `origin`, use `origin` instead of `ankitrav`.)

Create your local staging settings file (git-ignored; it holds ids only, no secrets):
```bash
cp .env.staging.example .env.staging
grep -E '^STAGING_(SUPABASE_REF|SHOPIFY_API_KEY|HOST_STORE|ADV_STORE)=' .env.staging
```
You should see `xkzvpkompvtdgudtxmls`, `638b85987e4955599379b57b398ed873`, `shoperks-staging.myshopify.com` and
`shoperks-staging-brand.myshopify.com`.

## Step 3. Install the project's packages

```bash
cd ~/shoperks/shopify-app && npm ci
cd ~/shoperks/admin-app && npm ci
cd ~/shoperks
```

## Step 4. Log in to the CLIs

Supabase (opens the browser, log in with the account that owns the shoperks-staging project):
```bash
supabase login
```

Shopify (opens the browser on first use; log in with the Partner account that owns Shoperks Dev). This command is
read-only and goes through the guard:
```bash
cd ~/shoperks/shopify-app && npm run info
cd ~/shoperks
```
It must show the app "Shoperks Dev" with client id `638b85987e4955599379b57b398ed873`. If it shows anything else, stop.

Vercel (opens the browser; use your personal account ankitrav1605-gmailcom):
```bash
vercel login
```

## Step 5. Check the staging project is awake

Free tier projects pause after about a week idle (CLAUDE.md lesson 5). Open
https://supabase.com/dashboard/project/xkzvpkompvtdgudtxmls . If it says "Paused", click Restore and wait 2 minutes.

## Step 6. Set the staging secrets

First a dry run (asks nothing, changes nothing, checks every guard):
```bash
cd ~/shoperks
scripts/staging-set-secrets.sh --dry-run
```
It must end with `DRY RUN, nothing changed. Target: xkzvpkompvtdgudtxmls. All guard checks passed.`

Now get the Shoperks Dev client secret: https://dev.shopify.com > Apps > **Shoperks Dev** (not Shoperks) > Settings >
Client secret > copy. Then:
```bash
scripts/staging-set-secrets.sh
```
- If the Supabase CLI asks for a database password while linking, press Enter.
- When it asks for the client secret, paste it and press Enter. Nothing appears while you paste; that is expected.
- When it asks for test email addresses, type your own address(es), comma separated, or press Enter to skip.

It must end with `done. No secret value was printed or saved in the repo.` and list `Vault: functions_base,jobs_secret`.
Running it again later is safe: it keeps the secrets already set (press Enter at the secret prompt) and generates only
missing ones.

Clear the clipboard afterwards (copy any other text).

## Step 7. Load and check the database

The database is only partly loaded (v1 schema and migration 001). Do appendix A now, then come back here. It is one
command with a Y to confirm, instead of 15 separate confirmations in chat. Then check:
```bash
scripts/guard-prod.sh supabase db query --remote --read-only "select key, enabled from t_feature_flag order by key"
```
Expected: 8 rows, only `ranking_performance_terms` is `t` (true). If you get an error such as
`relation "t_feature_flag" does not exist`, the database is not loaded: tell the lead, or, if the lead asks you to,
follow appendix A, then come back here.

## Step 8. Deploy the edge functions to staging

```bash
scripts/guard-prod.sh supabase functions deploy api gdpr webhooks jobs admin --project-ref xkzvpkompvtdgudtxmls --use-api
```
`--use-api` bundles on Supabase's side, so Docker is not needed. `verify_jwt` stays off for all five from
`supabase/config.toml`. Check:
```bash
scripts/guard-prod.sh supabase functions list --project-ref xkzvpkompvtdgudtxmls
curl -s -o /dev/null -w "%{http_code}\n" -X POST https://xkzvpkompvtdgudtxmls.supabase.co/functions/v1/gdpr -d '{}'
curl -s https://xkzvpkompvtdgudtxmls.supabase.co/functions/v1/admin/bootstrap
```
Expected: five functions ACTIVE; `401` for the unsigned gdpr POST; `{"error":"invalid_session"}` for bootstrap.

## Step 9. Create the staging Vercel project and deploy the portal

9a. The Thank You banner icon. `portal-site/gift-icon.png` is not in the repo yet. Until a real gift icon exists, use
the Shoperks badge as a stand-in (do not commit the stand-in):
```bash
cd ~/shoperks
ls portal-site/gift-icon.png 2>/dev/null || cp ~/shoperks-website/public/shoperks-badge.png portal-site/gift-icon.png
ls -l portal-site/gift-icon.png
```
If `~/shoperks-website` is somewhere else on your Mac, change that path. If you have no copy of the badge at all, any
small square PNG works for staging.

9b. First build:
```bash
scripts/build-staging.sh
```
It must not print `build-staging:` errors and must end without mentioning `uaokecumrzewyrtxzxov`.

9c. Create and link the project from inside the build folder:
```bash
cd ~/shoperks/dist-staging
vercel link
```
Answer the questions like this:
- Set up "~/shoperks/dist-staging"? **Y**
- Which scope? **ankitrav1605-gmailcom's projects** (your personal account)
- Link to an existing project? **N** (No)
- Project name? **shoperks-staging**
- In which directory is your code located? **./** (press Enter)
- If it asks to change settings, answer **N**.

Check it linked to the new project, not the live website:
```bash
cat .vercel/project.json
```
It must show `"projectName":"shoperks-staging"`. If it shows `shoperks-website`, stop and tell the lead.

9d. Copy the two ids into `.env.staging` now (the rebuild in 9e wipes `dist-staging`, including `.vercel`; the deploy
then finds the project through these two ids):
```bash
cd ~/shoperks
PID=$(node -p "require('./dist-staging/.vercel/project.json').projectId")
OID=$(node -p "require('./dist-staging/.vercel/project.json').orgId")
sed -i '' -e "s/^STAGING_VERCEL_PROJECT_ID=.*/STAGING_VERCEL_PROJECT_ID=$PID/" -e "s/^STAGING_VERCEL_ORG_ID=.*/STAGING_VERCEL_ORG_ID=$OID/" .env.staging
grep -E '^STAGING_VERCEL_(PROJECT|ORG)_ID=' .env.staging
```
Both lines must now have a value (`prj_...` and `team_...`).

9e. Re-run the fill script, rebuild, deploy through the guard:
```bash
scripts/staging-fill.sh
git status --short
scripts/build-staging.sh
VERCEL_ORG_ID=$(grep '^STAGING_VERCEL_ORG_ID=' .env.staging | cut -d= -f2) \
VERCEL_PROJECT_ID=$(grep '^STAGING_VERCEL_PROJECT_ID=' .env.staging | cut -d= -f2) \
scripts/guard-prod.sh vercel deploy dist-staging --prod
```
`git status --short` should show no change to `shopify-app/` (only the untracked `portal-site/gift-icon.png`).

9f. Check the address Vercel gave the project. Open https://vercel.com > shoperks-staging > Settings > Domains.
- If it is `shoperks-staging.vercel.app`: good, check it:
  ```bash
  curl -s -o /dev/null -w "%{http_code}\n" https://shoperks-staging.vercel.app/rewards.html
  curl -s -o /dev/null -w "%{http_code}\n" https://shoperks-staging.vercel.app/gift-icon.png
  curl -s https://shoperks-staging.vercel.app/api/admin/bootstrap
  ```
  Expected `200`, `200`, `{"error":"invalid_session"}`.
- If Vercel gave another address: put it in `.env.staging` as `STAGING_PORTAL_ORIGIN=https://<that address>`, then run
  `scripts/staging-fill.sh`, `scripts/build-staging.sh`, the deploy command of 9e again, and
  `scripts/staging-set-secrets.sh` again (press Enter at the secret prompt to keep it; this updates `PORTAL_BASE`).
  Tell the lead: the changed `shopify-app/` files need a commit.

## Step 10. Release Shoperks Dev (the staging app)

```bash
cd ~/shoperks/shopify-app
npm run deploy:staging
```
- It runs through the guard, which checks the config is Shoperks Dev and points at `xkzvpkompvtdgudtxmls`.
- If it asks which organization or app: pick the Partner org and **Shoperks Dev**. Never the live Shoperks app.
- If it asks to release the new version: **Yes**.

It must end with a new Shoperks Dev version released. Then:
```bash
cd ~/shoperks
```

## Step 11. Install Shoperks Dev on both staging stores

For each store, `shoperks-staging` first, then `shoperks-staging-brand`:
1. https://dev.shopify.com > Apps > **Shoperks Dev** > Install app (or "Select store") > choose the store > Install.
2. In that store's admin, open Apps > **Shoperks Dev**. The app must load inside the admin (this first open writes the
   banner setting for staging).
3. On `shoperks-staging` only: follow the onboarding, pick one category (for example Clothing), Continue. Leave offers
   on.

If the app page stays blank or shows an error, note the exact message and the store, and send it to the lead.

## Step 12. Add the block on the staging Thank You page (CLAUDE.md lesson 2)

On `shoperks-staging` only:
1. Admin > Settings > Checkout > Customize.
2. Top page selector > **Thank you**.
3. Add block (or Apps in the left panel) > **Shoperks** block from Shoperks Dev > drag it where you want it > **Save**.

You should see the banner in the editor preview, marked "Preview only" until setup is finished.
Every time `npm run deploy:staging` runs again, check this block is still there and re-add it if not.

## Step 13. See the banner on a real Thank You page

1. Find the store password: shoperks-staging admin > Online Store > Preferences > Password protection (CLAUDE.md lesson 8).
2. Open https://shoperks-staging.myshopify.com in a private window, enter the password, add any product to the cart,
   check out with test details and the Bogus Gateway card number `1`, any future expiry, any 3-digit CVV
   (CLAUDE.md lesson 7).
3. The Thank You page must show the Shoperks banner. In the browser's developer tools (Network tab) the banner's
   requests must go only to `xkzvpkompvtdgudtxmls.supabase.co` or `shoperks-staging.vercel.app`, never to
   `uaokecumrzewyrtxzxov` or `shoperks.in`.

The portal may list no offers yet (no test brands are seeded on staging until the lead does it). That is fine for now.

## Step 14. Hand back to the lead

Send the lead:
- the last lines of step 6 (names only, there are no secret values in them),
- the output of step 7 and step 8 checks,
- the Vercel address from 9f,
- the Shoperks Dev version from step 10,
- a screenshot of the Thank You page with the banner (step 13) and of the Network tab.

The lead then runs the WP16 checks (`STAGING.md` sections 6.1 and 6.2, then 6.3 and 6.4).

---

## Appendix A. Load the database yourself (only if the lead asks)

State on 2026-12-03: the staging project has the v1 schema (history entry `20261203094845 v1_schema`) and migration 001
(history entry `20261203094912 v2_shop_auth`), applied by the setup agent. 002 to 022 still need applying. Run this
after step 6 (which links the CLI to staging):
```bash
cd ~/shoperks
scripts/guard-prod.sh supabase migration list
scripts/guard-prod.sh supabase migration repair --status reverted 20261203094845 20261203094912
scripts/guard-prod.sh supabase migration repair --status applied 20261128000001
scripts/guard-prod.sh supabase db push
```
The two repair lines only change the migration history list (the tables stay); they let `db push` match the repo's file
names. `db push` lists 002 to 022 and asks to confirm: answer **Y**. Then switch every U2 flag off and check:
```bash
scripts/guard-prod.sh supabase db query --remote --yes "update t_feature_flag set enabled = (key = 'ranking_performance_terms'), updated_at = now();"
scripts/guard-prod.sh supabase db query --remote --read-only "select key, enabled from t_feature_flag order by key"
```
Only `ranking_performance_terms` may be true. Then run `scripts/staging-set-secrets.sh` once more (Enter at the secret
prompt) so the Vault secrets are written, and continue at step 8.
