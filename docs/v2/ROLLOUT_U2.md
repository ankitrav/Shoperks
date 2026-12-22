# Shoperks v2 Update 2: rollout runbook

> **Superseded 2026-12-23 for the real release: use `docs/v2/ROLLOUT_PROD_U1U2.md`.** Kept for details and rollbacks.

Status: written 2026-12-02 (WP24, after the wave 3 merge of WP11 and WP20/21 on `v2/integration`). **Nothing in this
file has been run.** Every step from section 3 on changes something live, so a person runs it, in this order, and checks
each step before the next one. Update 1 must already be live and stable (`docs/v2/ROLLOUT_U1.md` done, api `v6`).
Project ref `uaokecumrzewyrtxzxov`. Production app `shoperks-rewards` (client id `f8fafa2631a520fdb037fa9649af2d95`).
Dev store `shoperks-dtpxf0et.myshopify.com` (visitor code `utwewm`).

What ships: migrations 013 to 024 (022 = fixes of the independent review, `docs/v2/review/REVIEW_U2.md`; 023 = late-import codes voided, staging 2026-12-15; 024 = banner health after a reinstall, staging 2026-12-20), the versioned legal texts (`t_legal_doc`), new versions of the `gdpr`, `webhooks`,
`jobs`, `admin` and `api` functions (api `v7`), the portal v2 and the rebuilt admin SPA on Vercel, and an app version
with `read_orders` (required), `write_discounts` (optional) and the order and refund webhooks. Features are then turned
on one at a time: unique codes, targeting, lift test, advertiser learning, and expiry reminders last.

## 0. Blockers (all must be done before section 3)

**U1 + U2 submitted together (2026-12):** `SUBMISSION_PLAN_U1U2.md` section 3 (G1 to G6) replaces R4, R6 and R7 below; R5 is done as saved. Section 9 step 1 is already done on `release/u1u2-submission` (the toml is profile U2).

| # | Blocker | What "done" means |
|---|---|---|
| R1 | **Staging rehearsal** (section 1) | Every step of this file has been run on staging, in this order, and every U2 line of `STAGING.md` section 6 (6.3, 6.4) is recorded as passed in `docs/v2/SPIKES.md`. |
| R2 | **WP16 platform spikes** U2-1 to U2-8 (`SCOPE_U2.md` 14). **HARD GATE (review U2 H2): no advertiser goes live (11.1) until U2-1 to U2-8 have passed on real staging stores.** | Recorded yes/no with evidence in `SPIKES.md`. U2-1 (Thank You order id = webhook order id) must be a yes with the two raw ids side by side; if it is a no, unique codes stay off (every claim would wait forever). U2-2 and U2-3 decide whether the lift test may be turned on (section 11.3). |
| R3 | **Independent review** of Update 2 (WP24) | Verdict recorded under `docs/v2/review/`; every "must fix" closed on `v2/integration` and `scripts/test-all.sh` green. |
| R4 | **Legal review items marked B** (`docs/v2/compliance/LEGAL_REVIEW.md`: L5, D1, D2, D6, D8, and the parts of L2 that change wording) | Lawyer's answers filed; texts final; "DRAFT" lines removed; `node scripts/consent-hash.mjs --check` passes; every text published at its `url`; `"published": true` in `legal-docs.lock.json`. L2 as a whole gates only section 11.5. |
| R5 | **Protected customer data, Level 1** for the production app | Level 1 request (answers in `compliance/PCD_LEVEL1.md`) saved: done 2026-12-11. Shopify reviews it with the app submission; until approved, order data reaches development stores only (U1+U2 submission: SUBMISSION_PLAN_U1U2.md G1). |
| R6 | **Submission state** | Update 1 approved and live; no other app version in review. Do not change prod while a version is in review. |
| R7 | Supabase on **Pro** with point-in-time recovery (ROLLOUT_U1 P1) | Still true. |
| R8 | **App Store 5.6.3 positioning** (review U2 M6, section 0.1) | Listing, screencast and review notes checked against 0.1; the U1 5.6.3 outcome is known. |

### 0.1 App Store 5.6.3 (review U2 M6): positioning, merchant control, review notes

Update 2 makes the two-sided network visible (self-serve partner brands, terms, reach on other shops, a lift report). A
reviewer may then read the Thank You offers as advertising in a checkout extension. Product behaviour does not change
for this; the mitigation is how it is presented and what the merchant controls:
- **Do not submit U2 while the U1 5.6.3 outcome is unknown** (R6). If U1 was questioned on 5.6.3, answer that first.
- **Wording.** In merchant-facing copy and the listing say "partner offers", "partner brands" and "Partner Terms", not
  "advertiser", "ads" or "ad network". The Thank You block is the store's own thank-you reward: "Claim one exclusive
  offer from our partner brands". No Shoperks branding on the block.
- **Merchant control (say it in the listing and the screencast).** The block is off until the merchant turns it on and
  adds it in the checkout editor; the merchant picks its categories, competitors are hidden by default, any brand or
  category can be blocked, manual approval mode shows only brands the merchant allowed, offers can be switched off in
  one click. Publishing offers on other shops is a separate opt-in with its own terms.
- **Screencast.** Keep it on the host experience (onboarding, categories, block, brand list, a buyer claiming). Show the
  partner side only briefly, as a second, optional role.
- **Review notes (fallback answer, keep ready).** "The block shows a reward the merchant chose to give its buyers after
  purchase. It contains no third-party tracking, no Shoperks branding and no auction; merchants choose which partner
  brands may appear, can block any brand or category, and can turn it off at any time. It is off by default."
- If a reviewer still rejects on 5.6.3: keep the U2 back end (it does not change the block), remove the partner side from
  the listing and screencast, and resubmit; do not change the block's behaviour without a new review.

## 1. Staging rehearsal (first, per `docs/v2/STAGING.md`)

Run on the staging resources only, every command through `scripts/guard-prod.sh` (STAGING.md 4.8). `STG` is the staging
project ref from `.env.staging`.

1. Staging is at the Update 1 state (STAGING.md section 5 steps 1 to 6 done, 6.1 and 6.2 recorded).
2. Rehearse sections 2 to 11 of this file against staging, in the same order, writing down how long each step takes and
   anything that differs. The staging versions of each command:
   - Vault and secrets: STAGING.md section 2 (`SHOPERKS_ENV=staging`, `EMAIL_PROVIDER=mock`, `EMAIL_ALLOWLIST` set).
   - Migrations: `scripts/guard-prod.sh supabase db push` (linked to `STG`), 014 to 024 (013 is already there from the U1 setup,
     possibly with the old seed: then set the flags off explicitly as in STAGING.md section 3 and check that only
     `ranking_performance_terms` is on).
   - `t_legal_doc.sql`: SQL editor on `STG` (the draft texts are fine on staging).
   - Functions: `scripts/guard-prod.sh supabase functions deploy gdpr webhooks jobs admin --project-ref STG`, later `api`.
   - Vercel: `scripts/build-staging.sh`, copy `dist-staging` to `/tmp/shoperks-staging-deploy`, then `VERCEL_ORG_ID=... VERCEL_PROJECT_ID=<staging> scripts/guard-prod.sh vercel deploy /tmp/shoperks-staging-deploy --prod` (from inside the repo the Pro team blocks Claude's commit author, `TEAM_ACCESS_REQUIRED`; see STAGING_REDEPLOY_2026-12-15.md).
   - App: switch `shopify.app.shoperks-dev.toml` to profile U2 (scopes and webhooks, comments in the file), then
     `cd shopify-app && npm run deploy:staging`; install on store A (host) and store B (advertiser).
   - Re-add the block on store A's Thank You page (CLAUDE.md lesson 2).
3. Run STAGING.md 6.3 (U2-1 to U2-8) and 6.4 (every feature check), with the flags turned on in the order of section 11.
   U2-1 to U2-8 are the hard gate of R2 (review U2 H2): with any of U2-1 to U2-3 failing, no advertiser goes live.
   While doing so, watch the api logs for `host_order_mismatch` lines (H2 fail-safe, below): there must be none.
   For the lift test raise `lift_control_bp` to 5000 on staging only, then reset it to 500.
4. Rehearse two rollbacks: release the previous "Shoperks Dev" version (step 9 rollback) and turn one flag off and on.
5. Hygiene (STAGING.md 6.5): offers off on store A, flags back to defaults, test codes ended.

Done when: R1 and R2 are recorded. If any step needed a change in code or in this file, fix it on `v2/integration`,
re-run `scripts/test-all.sh`, and rehearse that step again.

## 2. Before you start

1. Pick a low-traffic window of about two hours for sections 3 to 10. Section 11 runs over the following days.
2. Back up what you may roll back to:
   - `supabase functions download api --project-ref uaokecumrzewyrtxzxov` and the same for `gdpr`, `webhooks`, `jobs`,
     `admin`, into a folder outside the repo (api `v6` and the U1 versions of the others).
   - Note the current Vercel production deployment of shoperks-website.
   - `shopify app versions list --config shoperks` and note the live version (the U1 release).
   - Note the time (point-in-time recovery target for section 4).
3. `git checkout v2/integration` at the reviewed commit and run `scripts/test-all.sh`. Everything must pass.
4. Check `shopify-app/shopify.app.shoperks.toml` still has `scopes = ""` and the U2 webhook block commented out.
   It changes only in step 9.

## 3. Vault and secrets (Supabase)

Do:
- Vault (SQL editor), only if not already done in ROLLOUT_U1 step 2:
  `select name from vault.decrypted_secrets where name in ('functions_base', 'jobs_secret');` must list both. If one is
  missing: `select vault.create_secret('https://uaokecumrzewyrtxzxov.supabase.co/functions/v1/', 'functions_base');`
  and `select vault.create_secret('<same value as JOBS_SECRET>', 'jobs_secret');`. `functions_base` must exist before
  migration 013 (SCOPE_U2 9), otherwise every job posts to a null URL.
- New secrets: `supabase secrets set --project-ref uaokecumrzewyrtxzxov UNSUB_SECRET=<new random> EMAIL_PROVIDER=mock
  PORTAL_BASE=https://www.shoperks.in PUBLIC_API_BASE=https://uaokecumrzewyrtxzxov.supabase.co/functions/v1/api`.
  `EMAIL_PROVIDER` stays `mock` until section 11.5. Do **not** set `SHOPIFY_REQUIRED_SCOPES` yet (step 9).
  Do not set `SHOPERKS_ENV` (prod is unset).

Verify: `supabase secrets list` shows the U1 names plus `UNSUB_SECRET`, `EMAIL_PROVIDER`, `PORTAL_BASE`,
`PUBLIC_API_BASE`. Nothing live reads them yet.

Roll back: `supabase secrets unset ...` for the new names. The Vault secrets are needed by U1 too: leave them.

## 4. Database migrations 013 to 024 (one session)

Do: apply, in file order, in one session (`supabase db push`, or `apply_migration` one by one):
`20261128000013_u2_env_flags.sql`, `..014_u2_advertiser_terms`, `..015_u2_discount_cohorts`, `..016_u2_attribution_lift`,
`..017_u2_claim_consent`, `..018_u2_email_reminders`, `..019_u2_targeting_context`, `..020_u2_advertiser_analytics`,
`..021_u2_lift_report`, `..022_u2_review_fixes`, `..023_u2_cohort_late_import`, `..024_u2_reinstall_banner_health`. (020 is WP11; 021 is WP21, renumbered from
020 at the wave 3 merge; 022 holds the fixes of the independent review; 023 voids codes whose import finished after their
cohort closed, found on staging 2026-12-15; 024 stops a reinstalled shop showing "Banner is live" after Shopify
removed the block, found on staging 2026-12-20.)

Flags: migration 013 seeds every U2 behaviour flag OFF (review U2 L9); only `ranking_performance_terms` (the U1
claim-rate term, unchanged behaviour; LEGAL_REVIEW L1 may turn it off) starts on. They are turned on one by one in
section 11. On a fresh production project no manual flag step is needed; the check below confirms it (if it shows any
other flag on, run `update t_feature_flag set enabled = (key = 'ranking_performance_terms'), updated_at = now();`).

**Order (re-review R4): 022 is applied here, in step 4, together with 013 to 021, before api v7 (step 8).** Never deploy
api v7 on a database without 022: v7 calls `fn_record_serves_v2` with `p_excluded`, `fn_host_order_state` and
`fn_serve_release_link`, which only 022 creates. The other direction is safe: api v6 (live until step 8) keeps working on
the schema after 022. 022 drops no function v6 or v7 calls (the old `fn_record_serves_v2` signature stays as a wrapper),
`fn_offer_context` only gains keys, and `fn_claim_offer` gains refusals that v6 shows as an error (pinned by
`review_u2_fixes.db.test.mjs` "R4", which runs a frozen copy of the v6 handlers on the final schema). If 022 is ever
applied on its own while an api is live, run `notify pgrst, 'reload schema';` afterwards (CLAUDE.md lesson 5).

Known effects while api `v6` is still live (until step 8): new jobs (`code_pool_refill`, `reconcile_orders`,
`discount_link_probe`, `email_reminders`) are scheduled and call the U1 `jobs` function, which does not know them:
they fail harmlessly until step 6 (no data changes). No unique-code offer exists yet, so nothing is served differently.

Verify:
- `list_migrations` shows 013 to 024 (020 `u2_advertiser_analytics`, 021 `u2_lift_report`, 022 `u2_review_fixes`, 023 `u2_cohort_late_import`, 024 `u2_reinstall_banner_health`); `get_advisors` (security and
  performance) shows nothing new above "info".
- `select key, enabled from t_feature_flag order by key;` = only `ranking_performance_terms` true.
- `select jobname from cron.job order by 1;` includes the four U1 jobs and `shoperks_code_pool_refill`,
  `shoperks_reconcile_orders`, `shoperks_discount_link_probe`, `shoperks_email_reminders`; `cron.job_run_details` shows
  the U1 jobs (`shoperks_metrics_rollup`, `shoperks_webhook_retry`) still succeeding through Vault `functions_base`.
- `select count(*) from t_category_affinity` = 77; every table in `public` and `app_private` has RLS on and no policies;
  no function is executable by `anon` or `authenticated`.
- U1 still works for buyers: on the dev store place a Bogus Gateway order (card `1`), the banner shows, the portal lists
  offers, one claim works.
- After the next rollup tick (10 minutes) the dev store Home numbers in the admin are unchanged (020 replaced the rollup).

Roll back: everything is additive (tables, columns, functions; 020 keeps 010's `fn_metrics_rows`). If U1 buyers break,
point-in-time recovery to the time noted in section 2. To stop the new jobs only: `select cron.unschedule(j)` for the
four new job names.

## 5. Legal texts: `t_legal_doc.sql` (before api v7)

Do (only after R4): run `docs/v2/compliance/t_legal_doc.sql` in the SQL editor. It inserts each published text with
its version, SHA-256 and grants. It must run before step 8: api `v7` refuses every claim with
`consent_version_unknown` while the buyer consent texts are missing.

Verify: `select doc, version, grants from t_legal_doc order by doc;` lists `advertiser_learning_consent`,
`advertiser_terms`, `buyer_claim_consent`, `buyer_reminder_consent`, `host_terms`, each with the version from
`legal-docs.lock.json` and hashes equal to the lock file. Each `url` answers 200.

Roll back: not needed (nothing reads it until steps 6 and 8). A wrong text is fixed by a new version, never by editing
a published row.

## 6. Edge functions `gdpr`, `webhooks`, `jobs`, `admin` (not `api` yet)

Do: `supabase functions deploy gdpr webhooks jobs admin --project-ref uaokecumrzewyrtxzxov` (`verify_jwt = false`
from `supabase/config.toml`).

Verify:
- `gdpr`, `webhooks`: unsigned POST answers 401; a POST signed with the client secret answers 200. A signed test
  `customers/redact` inserts a `redact` row in `t_email_suppression` for that contact hash.
- `jobs`: POST without `x-jobs-secret` answers 401. Within an hour `cron.job_run_details` shows the four new jobs
  succeeding (they find no work: no advertiser, no reminder, flag off).
- `admin`: `/bootstrap` without a token answers 401 `invalid_session`; on the dev store the current (U1) admin SPA still
  loads Home and Settings.

Roll back: redeploy the downloaded U1 `gdpr`, `webhooks`, `jobs`, `admin`. The new jobs then fail harmlessly again.

## 7. Vercel (shoperks-website repo): portal v2 and admin SPA

Do, in the shoperks-website repo, from this repo's `portal-site/`: replace `public/rewards.html` (portal v2), add
`public/unsubscribe.html`, replace `public/rewards-privacy.html` with `portal-site/rewards-privacy.html` (the Update 2 policy, final 2026-12-15),
add `public/legal/` from `portal-site/legal/` (the Merchant and Advertiser Terms pages, made by `node scripts/render-legal.mjs`), replace `public/app/` with `portal-site/app/` (the SPA rebuilt
at the reviewed commit; check `index.html` names the same `app-*.js` that is in `assets/`), and keep `vercel.json`
in step with `portal-site/vercel.json`. Deploy to production.

Commit these files in shoperks-website yourself (your own git name and email) and deploy by pushing, as before. Vercel Pro
refuses a deploy whose latest commit author is not a team member (`TEAM_ACCESS_REQUIRED`), and Claude's commits in this
repo are authored by noreply@anthropic.com, so never deploy production with the CLI from this repo. Check after the deploy
(founder or Claude in Chrome): https://www.shoperks.in/legal/host-terms-2026-12-01.html and
`/legal/advertiser-terms-2026-12-01.html` open (the admin links to them; 404 on staging is expected), the rewards page
claim form shows no spinner until "Reveal my coupon" is clicked, and `rewards-privacy.html` says "Effective: 23 December 2026".

The portal v2 works against api `v6` (it reads both offer shapes), so this order cannot break buyers. The admin SPA
shows "Publish offers", but enabling it needs the optional `write_discounts` scope, which exists only after step 9:
keep steps 7 to 9 inside one window.

Verify:
- `https://www.shoperks.in/rewards.html` loads; on the dev store a new order opens it from the banner and a claim works
  (still api `v6`).
- `https://www.shoperks.in/unsubscribe.html` loads; `https://www.shoperks.in/rewards-privacy.html` shows the U2 text
  ("Effective: 23 December 2026"; change that date in both copies if you publish on another day, before step 5).
- `https://www.shoperks.in/legal/host-terms-2026-12-01.html` and `.../legal/advertiser-terms-2026-12-01.html#learning` load.
- Then set `"published": true` for every entry in `docs/v2/compliance/legal-docs.lock.json` and commit (from then on a
  changed text needs a new version).
- `https://www.shoperks.in/app/` is 200 with the `frame-ancestors` CSP; the admin opens in the dev store.

Roll back: promote the previous production deployment in Vercel.

## 8. api v7

Do: `supabase functions deploy api --project-ref uaokecumrzewyrtxzxov`.

At this point no host has `read_orders`, so every unique-code offer is skipped with `host_unverifiable` and buyers see
the shared-code offers exactly as before (SCOPE_U2 3.2).

Verify:
- `GET /functions/v1/api/health` answers `{"v":7}`.
- Dev store order: impression logged; the portal shows offers with `mode: "coupon"` and `expiresAt`; a claim works and
  stores the consent version and hash; reload: "already claimed"; the claim email reveals the code.
- `t_offer_serve` rows for that order have a `ref_token` and `arm = 'coupon'`.
- `POST /api/unsubscribe?t=bad` answers 200 plain text and stores nothing.
- Logs: no 500s; no `consent_version_unknown` (if there are any, step 5 is missing).

Roll back: redeploy the downloaded api `v6`. The portal v2 keeps working with it. This is safe at any later point too
(review U2 M1): since migration 022, `fn_claim_offer`, the function v6 calls, itself refuses a unique code unless the
host order is verified, live (not cancelled, voided or fully refunded) and at most 30 days old, and refuses a lift-test
link serve. A fabricated or cancelled order therefore gets no code from any api version; v6 shows such a claim as an
error (`order_unverified` / `order_cancelled`), which is a worse buyer message but never a leaked code. Before rolling
back after 11.1, still do this, for the buyers' sake and for clean data:
1. `update t_feature_flag set enabled = false, updated_at = now() where key = 'lift_test';` (v6 records serves without
   an arm or token, so lift data from the v6 period would be wrong; the report ignores nothing by itself).
2. Pause every advertiser brand so v6 does not show unique-code offers it cannot explain:
   `select fn_advertiser_review(id, false) from t_partner_brand where shop_id is not null and review_status = 'approved';`
   (re-approve each with `fn_advertiser_review(id, true)` after v7 is back).

## 9. Shopify app deploy: new scopes and order webhooks

Do:
1. Edit `shopify-app/shopify.app.shoperks.toml` (on a short branch from the reviewed commit):
   - under `[access_scopes]`: `scopes = "read_orders"` and `optional_scopes = [ "write_discounts" ]`;
   - uncomment the "Profile U2" webhook block (orders/create, orders/paid, orders/cancelled with `include_fields`,
     and refunds/create), and update the comment above it to say it is active.
   Only this step makes the change (the guard is not used: this is production on purpose, behind confirm-prod).
2. `cd shopify-app && SHOPERKS_CONFIRM_PROD=shoperks-rewards npm run deploy:prod` (Node 22.8+, CLAUDE.md lesson 4).
   Release the new version.
3. Right after the release: `supabase secrets set --project-ref uaokecumrzewyrtxzxov SHOPIFY_REQUIRED_SCOPES=read_orders`
   (the admin then asks existing installs for the new scope on their next open; setting it before the release would
   send merchants into a re-auth loop for a scope the app does not ask for).
4. Commit the toml change on `v2/integration` after the verification below.

Expected effect: existing installs keep showing the banner and shared-code offers. Each merchant approves
`read_orders` on the next admin open (managed install); until then `canVerifyOrders` is false on that host.

Verify on the dev store:
- Open the app: Shopify asks for the order permission; after approval, `t_shop_install.granted_scopes` contains
  `read_orders` and a signed `app/scopes_update` receipt is in `t_webhook_receipt`.
- Place a Bogus Gateway order: an `orders/create` receipt arrives, signed; its stored body has `landing_site` reduced to
  `{"sp": ...}` (no URL); `t_host_order` has the order.
- `shopify app versions list --config shoperks` shows the new version live.

Roll back: `shopify app release --config shoperks --version <U1 version>` and
`supabase secrets unset SHOPIFY_REQUIRED_SCOPES --project-ref uaokecumrzewyrtxzxov`. Granted scopes stay granted (harmless);
the order webhook subscriptions go away with the old version; api v7 then treats hosts as verified only through the
JIT lookup, so turn unique codes off first (section 11.1 rollback) if they were already on.

## 10. Re-add the checkout block (CLAUDE.md lesson 2) and U1 regression

Do: on the dev store, Settings, Checkout, Customize, Thank you, add the Shoperks app block again and save.

Verify:
- Checkout editor: the banner preview shows; onboarding step 2 is green.
- Bogus Gateway order: banner shows, portal opens, claim works. Offers off: no banner on the next order; offers on: back.
- Admin Home on the dev store shows the "Updated terms" card; accepting it writes a `t_legal_acceptance` row
  (`host_terms`, version, staff user id).

Roll back: none needed (placing a block changes nothing for buyers on other stores).

## 11. Feature flags, one at a time

One feature per day at most. Before each: `scripts/test-all.sh` is still green on the deployed commit, logs since the
previous step show no new 500s, and the previous step's "watch" numbers look normal. Flags take effect on the next
request. Turning a flag off is always the first rollback.

### 11.1 Unique codes (first real advertiser)

**Gate: R2 (U2-1 to U2-8 passed on staging, review U2 H2) and migration 022 applied (review U2 H1).**

There is no flag for unique codes: they start when staff approves the first advertiser brand. Every first offer is
`pending_review` and is not served.

H2 fail-safe in code: a claim is verified only by a host order whose pid (built from the Thank You order id) equals the
pid of the webhook order. If the ids ever differ on a real store, no code is issued (the buyer sees "Confirming your
order"), and the just-in-time lookup refuses any found order that is older than 30 days or whose total does not match
the portal amount (same currency); each refusal logs one line `{"event":"host_order_mismatch","hostShopId":..,
"reason":"jit_not_found|jit_other_order|jit_stale|jit_amount|jit_no_created_at"}` with no buyer data. Watch for these
lines on the first real claims; many of them mean U2-1 does not hold: pause the brand (roll back below).
Do:
1. A real partner brand enables Publish offers on its own store (terms accepted, `write_discounts` granted), saves its
   brand (link probe runs) and publishes an offer.
2. Approve: `select fn_advertiser_review(<brand_id>, true);` (cohorts open only for approved brands with a live deal,
   `fn_cohorts_to_open`; found on staging 2026-12-03, the old order here waited forever).
3. Wait until `code_pool_refill` made the first cohort (at most 10 minutes): `select * from t_discount_cohort where
   deal_id = <id>;` is `live` with codes `available` in `t_issued_code`, and the discount exists in the brand's Shopify
   admin. Until then the offer is live but has no code to give, so claims answer `not_available`.
4. Later, after the first redemption has worked in copy mode: `update t_feature_flag set enabled = true, updated_at = now() where key = 'auto_apply_links';`

Verify: on a host with `read_orders`, a new order gets the offer; the claim returns a unique code with `expiresAt`
(or "Confirming your order" first, then the code); the code works once on the brand's store; the redemption is
`confirmed` and the attributed order is `token_and_code`; a full refund reverses both. A fabricated pid gets
`order_unverified`. With `auto_apply_links` on and the brand's link mode `auto`, "Shop now" applies the code.
Watch: `order_unverified` rate, JIT lookups (`jit:` rate keys), `code_pool_refill` failures, unused codes per cohort.
Roll back: `select fn_advertiser_review(<brand_id>, false);` (offers paused, not served; codes already claimed keep
working until they expire, Advertiser Terms 2.3). `auto_apply_links` off sends buyers to the plain site with the code
to copy.

#### Founder review of brand and offer changes (review U2 H1, migration 022)

After a brand is approved, changes to its name, line, logo, website or categories, and to an offer's title, description
or image, do not go live: they wait in `t_brand_revision` and the live row keeps its approved values. While a category
change waits, competitor rules use the old AND the new categories, so the brand can only be hidden more. The website must
be on the advertiser's own store (its myshopify domain or its verified primary domain, with or without `www.`); any other
address is refused (`website_not_own_domain`) when the website is changed (an unchanged legacy address can stay). A new
offer of an approved brand goes live at once only when its title, description and image are copy Shoperks already
approved for that brand; any other wording waits as `pending_review` (re-review R1: ending an offer and republishing it
reworded cannot skip the review, and pause plus resume cannot either). Daily, in the SQL editor:
```sql
select * from fn_review_queue();                       -- kind: brand_first_review | brand_revision | offer_revision | new_offer_copy
select fn_advertiser_review(<brand_id>, true|false);   -- first review of a brand (unchanged)
select fn_review_revision(<item_id>, true|false, 'note');  -- apply or reject a held change (item_id from the queue)
select fn_review_offer(<deal_id>, true|false);         -- new offer copy: ok (goes live), or pause the offer
```
Check before approving a category change: does the brand really sell that now (its own store)? A brand that tries to
leave its real category to reach competitors' stores: reject, and consider `fn_advertiser_review(<brand_id>, false)`.

### 11.2 Targeting

Do: `targeting_affinity` on; after a day, `targeting_price_band` on.
Verify: for a test order on a host in one category, `/offers` order and `/host/brands` reasons agree (affinity boost;
price-band hide only for minimum spend far above the order); the ranking debug log on staging matched the same inputs.
Watch: claims per serve per host stay at or above the week before; the price-band hide log line (1 in 10 sampled).
Roll back: the flag off (static rule set of U1 plus the hides of the other flag).

### 11.3 Lift test

Only if WP16 U2-2 and U2-3 passed (the `sp` token survives the `/discount/` redirect into `landing_site`, or the
`customerJourneySummary` fallback works). Otherwise leave it off: nothing else depends on it.
Do: check `select value from t_targeting_config where key = 'lift';` (`control_bp` default 500, minimum sample numbers),
then `update t_feature_flag set enabled = true, updated_at = now() where key = 'lift_test';`
An order is never left without an offer to claim (review U2 M2): when every offer of an order is in the test, the
best-ranked one is shown as a coupon and stored with `lift_excluded = true`, and an order with one offer is never in the
test. Excluded serves count in neither arm. The report uses a 99% range for the coupon-vs-link difference because it can
be read at any time (review U2 L3).
Verify: for an offer with `lift_test = true` shown next to another offer, about 5 in 100 new serves have `arm = 'link'`; those orders show "Visit
{brand}" with no claim form and `/claim` answers 409 `not_available`; an order on the brand's store through that link
creates `t_attributed_order` with `arm = 'link'`, `matched_by = 'token'`. The offer's Results page shows "What your coupon
adds" with "Not enough data yet". Advertiser numbers (`/metrics?role=advertiser`) and the lift report agree on serves
and claims (the shared definitions are pinned by `metrics_lift_consistency.db.test.mjs`).
Roll back: the flag off. Stored link arms stay link (claims on them stay refused); every new serve is a coupon.

### 11.4 Advertiser learning

Only after L5 (consent text published, step 5) and LEGAL_REVIEW L1 (b) (review U2 L5: whose data the denominator is).
Do: `update t_feature_flag set enabled = true, updated_at = now() where key = 'advertiser_learning';`
Verify: a brand with active learning consent: its own `(redemptions90d + 1) / (claims90d + 4)` enters its score; revoke
in Settings: neutral 0.25 on the very next `/offers`; a brand without consent never changes rank because of it.
Watch: `fn_internal_metrics` learning consent rate.
Roll back: the flag off (every brand gets the neutral term).

### 11.5 Expiry reminders (last)

Only when all of these are done:
- Legal review **L2** answered in full (API Terms 6.2.6 consent in the Merchant Terms, 2.3.17 does not apply, withdrawal
  mechanics). If the lawyer changed the host terms wording, the new `host_terms` version is published (step 5 again) and
  hosts have re-accepted it: reminders go only to buyers of hosts whose accepted version grants `customer_contact`.
- The email account: Resend (or SES) account with a sending-only API key, domain `mail.shoperks.in` verified (SPF, DKIM,
  DMARC), the provider's DPA accepted (LEGAL_REVIEW D8), the registered postal address known (D6, filled 2026-12-11; the code adds "New Delhi 110019, India").

Do:
1. `supabase secrets set --project-ref uaokecumrzewyrtxzxov EMAIL_PROVIDER=resend RESEND_API_KEY=<key>
   EMAIL_FROM="Shoperks Rewards <rewards@mail.shoperks.in>" EMAIL_POSTAL_ADDRESS="L-2, 179/A DDA Flats, LIG, Kalkaji"
   EMAIL_ALLOWLIST=<founder addresses>` (allowlist first: every other address goes to the mock sender).
2. `update t_feature_flag set enabled = true, updated_at = now() where key = 'expiry_reminders';`
3. Claim on the dev store with the reminder box ticked and an allowlisted address; set that outbox row's `due_at` to now;
   wait for `email_reminders` (hourly) or run it once with the jobs secret.
4. After one good day: `supabase secrets unset EMAIL_ALLOWLIST --project-ref uaokecumrzewyrtxzxov`.

Verify: exactly one email arrives with the sender, postal address, `List-Unsubscribe` and `List-Unsubscribe-Post`
headers; a second run sends nothing; one-click unsubscribe adds a suppression row and no later email goes to it; a host
that has not accepted the current host terms gets `skip_reason = 'host_terms'`.
Watch: `fn_internal_metrics` (sent, skipped by reason, unsubscribe rate), bounces and complaints in the provider.
Roll back: the flag off (queued rows wait; nothing is sent), or `EMAIL_PROVIDER=mock`.

## 12. Smoke test and the first week

- Full dev store flow once more: order, banner, portal, claim, rollup after 10 minutes, Home numbers.
- Daily for a week: `cron.job_run_details` has no failures; `t_webhook_receipt` has no rows stuck in `failed`;
  `reconcile_orders` finds few orders the webhooks missed; no stored receipt contains a `landing_site` URL;
  `t_api_rate` stays small; advertiser Home shows no host name or domain (check the JSON).

## Open items carried into Update 2 (not blockers unless the review says so)

- `fn_shop_redact` keeps `t_legal_acceptance` rows as evidence but, since 022, without the staff user id (set to '0')
  and revoked; confirm with the lawyer (CHANGES_wp8, review U2 M4).
- `/host/brands` shows `host_unverifiable` as `no_live_offer` (CHANGES_u2_integration 5).
- Consent check hardening: read learning consent with the grant check `fn_legal_active(shop, 'advertiser_learning_consent',
  'advertiser_learning')` (CHANGES_wp20-21 4).
- Metrics vs lift report: by design the lift is a serve cohort that counts converting serves, while metrics count facts
  by day and every order; equal over a range that holds all facts (`metrics_lift_consistency.db.test.mjs`).
