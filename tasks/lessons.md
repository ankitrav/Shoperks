# Shoperks lessons log

Patterns to avoid repeating. Technical facts live in CLAUDE.md "HARD-WON LESSONS"; this log records what went wrong, why, and the rule that prevents it. Newest first.

## 2026-12-03 (brand and website)

| # | What happened | Root cause | Rule |
| --- | --- | --- | --- |
| 11 | Live website claimed AI matching on buyer profiles, pay-on-redemption pricing, 3 months free and a 7% fee, while the v1 listing under review says Free, no billing, no customer data. | Website copy written before the product and listing settled; nobody compared surfaces. | One source of truth (`docs/marketing/MESSAGE_SOURCES.md`); weekly consistency check in the content desk task; Shopify-facing copy wins conflicts. |
| 12 | Founder himself misread "the brand giving the gift pays". | Role names that depend on who you think is giving. | Name roles by what the buyer sees: "the store you bought from" and "the brand on the coupon", or use named examples (Stride, Brew Lab). |
| 13 | Cold readers misread the first story ("free coffee coupon" vs 15% off; thought the host pays). | Copy tested only by its writer. | Test every new message on independent cold readers (teen and sceptical founder) before it goes anywhere public. |
| 14 | A full website rewrite was ready but the site was frozen for review. | Mixing a risky big change with an urgent small fix. | During review: ship only the smallest fix that removes untrue claims, verify portal and privacy pages unchanged, park the big change as a draft PR. |

## 2026-12-03 (v2 staging, Update 1 and Update 2 real-store checks)

| # | What happened | Root cause | Rule |
|---|---|---|---|
| 1 | Staging deploy refused: app not approved for protected customer data webhooks. | Order webhooks need a Level 1 declaration even for a dev-store test app. | Before switching a config to read_orders plus order webhooks, save the Level 1 declaration in Dev Dashboard first (CLAUDE.md lesson 9). |
| 2 | No unique codes appeared after the offer was published; 20 minutes spent waiting. | ROLLOUT_U2 said "wait for the cohort, then approve", but cohorts open only for approved brands. | Read the SQL that gates a job (`fn_cohorts_to_open`) before trusting a runbook's order. Fixed in ROLLOUT_U2 11.1. |
| 3 | Every claim on staging would have failed; "Publish offers" showed "not open yet". | `t_legal_doc` was empty on staging; the code refuses unknown consent versions. | Seed every legal doc version on staging with the migrations; production loads them before the api deploy (lesson 13). |
| 4 | The LIVE app was installed on a staging store and its block saved. | Two apps with similar names in the same Partner org; the wrong one was picked in the install flow. | Check the app name and client id on every install screen; staging is only "Shoperks Dev" (lesson 14). |
| 5 | Banner image broken on staging. | The px beacon redirected to a production icon file that did not exist. | Any URL a staging function returns must follow the env (`PORTAL_BASE`), never a hard-coded production host. |
| 6 | Offers looked "off" after the deploy and seemed like a regression. | The last manual test had switched them off. | Before calling something a bug, check the row's `updated_at` against the event you suspect. |
| 7 | The compliance audit said v1 used an expired API version. | The agent read branch `main`, which is stale; the submitted code is `v2/baseline`. | Verify agent findings against the branch that was actually shipped before reporting them. |
| 8 | A Shopify rule (IP allowlist) became mandatory with 15 days' notice and nobody saw it. | No routine to watch Shopify's changelog. | Weekly "Shoperks Shopify rules watch" task; read its latest note before any release (lesson 15). |
| 9 | Founder's Terminal showed no output; Supabase CLI commands silently did nothing. | A pasted line of three backticks opened a hidden subshell; CLI 3.5 also needs `--yes` and `--remote` when not interactive. | Give the founder plain commands without code-fence lines; include `--yes` and `--remote` (lesson 16). |
| 10 | Auto-apply discount links could not be proven. | Dev stores have a password page, so `/discount/` redirects there and the probe chooses `copy`. | Plan auto-apply and `landing_site` checks on a store without a password page (lesson 12). |

## Process rules that worked (keep doing)
- Independent reviewer agent before calling a phase done; it found real bugs each time.
- Real-store checks after unit tests: two blocking bugs (icon, empty legal docs) were invisible to 700+ automated tests.
- Ask the founder before any permission grant, terms acceptance or live change; production stays frozen during App Store review.
