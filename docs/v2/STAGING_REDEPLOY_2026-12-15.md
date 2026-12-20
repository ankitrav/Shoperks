# Bring staging up to the submission build (founder, about 15 minutes)

Written 2026-12-15. Staging still runs the build from 2026-12-03/09: the rewards page shows a reminder box and a Name
field, and migration 023 is not applied. These steps put staging on exactly what will go to production, so the last
edge-case tests check the real thing. Staging only: every command goes through `scripts/guard-prod.sh`, which refuses
production.

Run on the Mac, in a new Terminal window (CLAUDE.md lesson 16: never paste a line of three backticks).

## 1. Get the latest code

```
cd ~/shoperks && git fetch ankitrav && git checkout v2/integration && git pull --ff-only ankitrav v2/integration && git log --oneline -1
```
The last line must show the commit Claude names in chat.

## 2. Migration 023 on staging

```
scripts/guard-prod.sh supabase db push --remote
```
It must list only `20261128000023_u2_cohort_late_import.sql`. Answer **Y**. If it lists anything else, stop and send
the output to Claude.

## 3. Edge functions

```
scripts/guard-prod.sh supabase functions deploy api gdpr webhooks jobs admin --project-ref xkzvpkompvtdgudtxmls --use-api
```
Expected: five functions deployed.

## 4. Rewards page, terms pages and admin

```
ls portal-site/gift-icon.png 2>/dev/null || cp ~/shoperks-website/public/shoperks-badge.png portal-site/gift-icon.png
scripts/build-staging.sh
VERCEL_ORG_ID=$(grep '^STAGING_VERCEL_ORG_ID=' .env.staging | cut -d= -f2) \
VERCEL_PROJECT_ID=$(grep '^STAGING_VERCEL_PROJECT_ID=' .env.staging | cut -d= -f2) \
scripts/guard-prod.sh vercel deploy /tmp/shoperks-staging-deploy --prod
```
Copy `dist-staging` to `/tmp/shoperks-staging-deploy` first (`rm -rf /tmp/shoperks-staging-deploy && cp -R dist-staging
/tmp/shoperks-staging-deploy`). Deployed from inside the repo, the Vercel CLI attaches the last commit's author, and a Pro
team blocks authors who are not members (`TEAM_ACCESS_REQUIRED`; Claude's commits are authored by noreply@anthropic.com).
`build-staging.sh` must end with `build-staging: ok`. The deploy prints a URL; staging stays at
https://shoperks-staging.vercel.app.

## 5. Tell Claude "staging redeployed"

Claude then checks it in your Chrome: no reminder box and no Name field on the rewards page, the new admin screens,
and the terms pages.
