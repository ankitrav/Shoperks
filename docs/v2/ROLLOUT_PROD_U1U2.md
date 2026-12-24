# Production release, Update 1 + 2 together

Written 2026-12-23. **Use this instead of ROLLOUT_U1 and ROLLOUT_U2**: those assume two separate releases, but this branch
holds one (api v7 and the U2 app config only). They stay as reference for details and rollbacks.
The founder runs every step on his Mac from `~/shoperks`, one line at a time. Claude checks between steps (read only).

Rehearsed 2026-12-23: all 23 migrations applied by Supabase CLI 3.5 on a local copy of the July schema with production's
migration history; script tested in `shopify-app/test/prod-release.test.mjs`; website branch built and every route
opened locally. Production checked read only: 2 claims, no order with two claims (001 to 024 cannot fail on them),
4 installs (Store A, two App Review stores, one unknown), only demo brands.

| # | Step | Must end with | Visible to anyone? |
| --- | --- | --- | --- |
| 1 | `git checkout v2/integration && git pull --ff-only ankitrav v2/integration` | the commit Claude names | no |
| 2 | `scripts/prod-release.sh check` | `check: ok` | no |
| 3 | `scripts/prod-release.sh backup` | `backup: ok` | no |
| 4 | `scripts/prod-release.sh secrets` (client secret of the LIVE app "Shoperks"; Enter keeps the current one) | `secrets: ok` | no |
| 5 | `scripts/prod-release.sh db` (must list 001 to 024 without 009, 23 files) | `db: ok` | no |
| 6 | Website: merge `release/u1u2-website` into `main` with "Create a merge commit"; wait for Vercel "Ready" | https://www.shoperks.in/app opens | yes |
| 7 | `scripts/prod-release.sh legal` | `legal: ok` | no |
| 8 | `scripts/prod-release.sh functions` | `functions: ok` | yes |
| 9 | Dev Dashboard, note the live version of Shoperks (rollback), then `cd shopify-app && SHOPERKS_CONFIRM_PROD=shoperks-rewards npm run deploy:prod` | a new released version | yes |
| 10 | `cd .. && scripts/prod-release.sh scopes` | `scopes: ok` | no |

Do steps 6 to 10 in one sitting: between 6 and 8 the new rewards page talks to the old api. Steps 1 to 5 can be done earlier.
If a step prints `STOP` or an error: do not go on, send the output to Claude.

## After step 10 (Claude in Chrome, founder does checkouts)

1. Store A `shoperks-dtpxf0et`: open the app, approve the order permission, category Clothing, add the Thank You block
   again (lesson 2), test order, banner, rewards page.
2. IP allowlist: "Test against recent traffic" on the production app shows 0 blocked.
3. Store B: development store with the live app, Publish offers, accept terms, allow discount codes, brand, first offer.
4. Founder approves the brand (ROLLOUT_U2 11.1), wait up to 10 minutes for codes.
5. Walk `compliance/REVIEW_NOTES_U2.md`; the code shows in Store B > Discounts and is refused the second time.
6. Set `"published": true` in `compliance/legal-docs.lock.json` (Claude).

## Rollback

- Website: Vercel > Deployments > previous production deployment > Promote.
- Shopify: Dev Dashboard > Shoperks > Versions > release the version noted in step 9.
- api and gdpr: `supabase --workdir ~/shoperks-rollback/<date> functions deploy api gdpr --project-ref uaokecumrzewyrtxzxov --use-api --no-verify-jwt`.
- Database: additive, the old api keeps working on it (it answers 500 only to a second claim on the same order).

## Result: released 2026-12-23, verified 2026-12-24

- Steps 1 to 10 done. Live app version `shoperks-rewards-7` (rollback target: `shoperks-rewards-6`). Website merge db2a7ff (PR #7). api v7.
- Store A: banner survived the deploy, order webhook processed about 5 s after the order, IP allowlist test 0 blocked.
- Store B `shoperks-partner-demo` (shop id 32, brand 4, offer 5, 15% until 2027-06-30): Shopify discount created with 100 codes.
- Claim, checkout and redemption: code took 15% off ($112.49), redemption `confirmed` about 4 s after the order, second use refused by Shopify ("usage limit").
- Found on the way: a brand's offer shows only on orders in the brand's currency. Store B was created in INR and had to become USD (new offer needed, currency is fixed per offer).
