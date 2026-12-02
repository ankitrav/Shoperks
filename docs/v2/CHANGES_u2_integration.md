# Update 2 integration, wave 2 (WP8, WP9/10, WP17, WP18/19)

Branch `v2/integration`. Merged in this order with `--no-ff`: `v2/wp8`, `v2/wp9-10`, `v2/wp17`, `v2/wp18-19`.
Nothing deployed, no Shopify, email, Supabase or Vercel call. Builder notes: `CHANGES_wp8.md`, `CHANGES_wp9-10.md`,
`CHANGES_wp17.md`, `CHANGES_wp18-19.md`. Where they disagreed, `SCOPE_U2.md` (with the lead decisions of 2026-11-28) wins.

## 1. Merge conflicts and how they were resolved

| File | Conflict | Resolution |
|---|---|---|
| `supabase/tests/db/migrations.test.ts` | each builder bumped or relaxed the file count | Checked by sequence number, not count: 001..008 and 010..012 fixed, then strictly +1 from 013 (no gap, no duplicate), 013 to 019 all present, and no file left in `migrations_v2_draft_u2/` that shares a number with a final migration. A later 020 does not break it. |
| `supabase/tests/db/env_migration.test.ts` | "013 is last" vs "013 is in the set" | 013 must be the first U2 file; the production-identifier grep runs on every final migration. |
| `supabase/functions/api/lib/handlers.ts` | three import lines (WP10 verify, WP17 selection, WP18 links/unsub) | union of the imports; behaviour changes in section 3. |
| `supabase/functions/jobs/handler.ts` | `JobsDeps` and `JOBS` (WP9/10 vs WP18/19) | all four U2 jobs kept; one `fetch?: FetchFn` (WP18's `FetchLike` has the same signature) serves the GraphQL client and the link probe. |
| `supabase/functions/api/test/review_fixes.db.test.mjs` | M5 unique-code test | WP18's version (asserts `order_unverified` before the host order exists, then the code). |
| `docs/v2/TESTING.md` | per-branch counts | replaced by the integrated run. |

## 2. Migrations 013 to 019 (final order, fresh DB, applied twice)

- The test harness (`supabase/tests/lib/pg.ts`) now applies only `supabase/migrations/` in name order. The draft
  fallback WP18 added (apply a U2 draft in place of an unfinished final file) is removed, as is the draft step in
  `affinity.db.test.mjs`. Stale drafts 015 to 018 are deleted from `supabase/migrations_v2_draft_u2/`; it holds only
  the Update 3 draft 030. (SCOPE_U2 section 9 still says "draft SQL"; the files named there are final now.)
- 014 already adds `lift_test` / `lift_control_bp` with the same definition as 016; 016's lines stay as documented
  no-ops (comment added). DB default of `lift_test` stays `false`; the advertiser API sends `true` when omitted
  (lead decision "lift test on by default"; SCOPE_U2 7.3 still says "default off": the lead decision wins).
- `validity_days` default 21 is set by 014 and again (no-op) by 015; `t_targeting_config.validity.default_validity_days`
  flips 14 to 21 only when untouched. 015 redefines `fn_claim_offer` for cohorts; 017's `fn_claim_offer_v2` wraps it.
- NEW in 015 (section 4b): `fn_advertiser_offer_json` (014) now fills `cohort: {no, expiresAt, available}` from
  `fn_current_cohort` (SCOPE_U2 10.2), null while no cohort is live. WP8 left it null for WP9.
- 019 keeps its run-time detection of 014 to 016 objects (harmless now that the order is fixed).
- Verified: `migrations.test.ts` applies 001..019 on the v1 schema and re-applies the whole set (cron jobs unchanged,
  RLS on everywhere, nothing granted to anon/authenticated); `u2_integration.test.ts` checks the defaults.

## 3. Cross-builder contracts wired

| Contract | Where |
|---|---|
| `/offers` returns WP17's v2 offer shape and records serves with `fn_record_serves_v2` (WP10 schema), so every serve has a `ref_token` and an arm. `p_arms` is null (all `coupon`) until WP21. | `api/lib/handlers.ts handleOffers` |
| `/claim` v2 (WP18) keeps WP10's `uniqueCodeGate` before `fn_claim_offer_v2`. ONE just-in-time path: the gate runs `ClaimDeps.jitVerify` (WP18's hook) and, if absent, `RequestMeta.orderLookup` adapted by `jitFromLookup` (store with `fn_order_apply`, trust only `fn_host_order_verified`). Rate key `jit:<pid>` 1 per 60 s, 2 s budget. WP18's second lookup after `order_unverified` from SQL was removed (it would double the Admin API calls). | `api/lib/verify.ts`, `handlers.ts` |
| `api/index.ts` wires `claimDeps.jitVerify = jitFromLookup(rpc, orderLookup)` when `TOKEN_ENC_KEY` is set. | `api/index.ts` |
| `t_attributed_order` is filled by `fn_order_apply` (token, code, token_and_code), reversed by refunds/cancellations. | 016 (WP10), covered by `order_webhooks.test.ts` and e2e |
| WP9's `code_pool_refill` voids and deletes on Shopify the unused codes of an offer WP8 ends or replaces with a new version (both set `status = 'ended'`). | covered by `u2_integration.test.ts` |
| Discount link probe right after the advertiser saves a brand with a known primary domain, and `POST /advertiser/brand/link-check` (SCOPE_U2 3.3, 10.2; both builders listed it as open). Best effort: a failure leaves `checked_at` null for the daily job. | `admin/advertiser.ts` |
| `portal-site/app` rebuilt from `admin-app` (byte-identical to WP8's build: WP8 was the only builder touching `admin-app`). | |

## 4. Tests added or changed

- `supabase/tests/db/u2_integration.test.ts` (5): WP8 offer defaults, WP9 cohort in the offer JSON, version replace and
  end -> codes void and deleted on the fake Shopify, migration defaults.
- `admin_advertiser.test.ts`: brand save probes at once; `link-check` turns a redirecting storefront into `auto`.
- WP10/WP17 api tests send `consentVersion` (claim v2); WP10's verified-claim fixture uses a live cohort;
  WP18's claim tests grant the host `read_orders` (WP17 `host_unverifiable`).
- e2e (`e2e/server.ts`, `e2e/flows.mjs`): 7 Update 2 flows, see TESTING.md. The server adds a second host store,
  `/api/webhooks` (real HMAC), `/api/unsubscribe`, jobs with the recorded-fixture fake Admin API and the mock email
  sender, and App Bridge `scopes.request` in the stub.

## 5. For wave 3 (WP11, WP20, WP21)

- WP21: pass the lift arms to `fn_record_serves_v2` in `handleOffers` (stored arms win; `ctx.serveArms`), turn `link`
  serves into `mode: "link"` + `shopUrl` (website + `sp`). Claims on link serves are already refused (handler and SQL).
  Flag `lift_test` is off; new offers have `lift_test = true` via the API.
- WP20: replace the body of `redeemTerm()` in `selection.ts` (contract in `CHANGES_wp17.md` section 3);
  `brand.learningConsent` already flows from `fn_legal_active` (e2e enables it for the e2e advertiser).
- WP11: `t_attributed_order.status = 'confirmed'`, `t_redemption`, `shop_click` events (`metadata.mode`),
  `t_email_outbox` (`sent`, `skip_reason`), `t_email_suppression` are populated; `t_daily_metrics` has the new
  columns (016) but the rollup does not fill them yet. `/metrics?role=advertiser` still answers 403.
- Open (not wave 2): `/host/brands` shows `host_unverifiable` as `no_live_offer` (a dedicated reason would change the
  admin contract); `fn_shop_redact` keeps `t_legal_acceptance` rows (WP24).

## 6. Wave 3 (WP11, WP20/21), merged 2026-12-02

Merged in this order with `--no-ff`: `v2/wp11`, then `v2/wp20-21`. Builder notes: `CHANGES_wp11.md`, `CHANGES_wp20-21.md`.

| Item | Resolution |
|---|---|
| Two migrations numbered 020 | WP11 keeps `20261128000020_u2_advertiser_analytics.sql`. WP21's file is now `20261128000021_u2_lift_report.sql` (header, `TARGETING.md` 8, `CHANGES_wp20-21.md`, the `admin_advertiser` function-count comment). They touch different functions (020: rollup, `fn_metrics_rows_v2`, `fn_redeem_days`, `fn_metrics_advertiser_on`, `fn_internal_metrics`; 021: `fn_advertiser_lift`), so the order between them does not matter. `migrations.test.ts` requires 013..021 and pins 020 and 021 by name; the whole set applies on the v1 schema and re-applies as a no-op. |
| Two lift reports | WP21's card (`ui/LiftReport.tsx`) renders only inside WP11's `LiftReportSlot` on the offer results page: the slot body was replaced, its props and `#lift-report[data-slot="lift-report"]` wrapper are unchanged, and nothing renders when `offer.liftTest` is false. The report now asks for the page's date range (`advApi.lift(id, {from, to})` -> `?from&to`). The duplicate card on `OfferForm.tsx` is gone. |
| `admin-app/check.mjs` conflict | WP11 screens kept (74 now expects "What your coupon adds"); WP21's screens moved to the results page as `u2/78`, `u2/79`; new `u2/80` asserts the edit form has no report. |
| `portal-site/app` | rebuilt from `admin-app`: 32.1 KB gzip (budget 60 KB). |
| e2e flow 18 | the results page shows the real lift report ("Not enough data yet", exactly one `#lift-report`). |

**Metrics vs lift report.** Same definitions: a serve is one `t_offer_serve` row (the lift splits it by arm), a claim is a
`t_coupon_allocation` on a served order (never on a link-arm serve), and only confirmed orders count (reversed and pending never).
New test `api/test/metrics_lift_consistency.db.test.mjs` (7) runs `/metrics?role=advertiser` and the real lift route on one
fixture: serves = coupon + link serves, claims equal, `attributedOrders` = lift `ordersAny`, code redemptions = confirmed
code-matched attributed orders, and a later refund moves both sides by one. Two differences are on purpose and pinned:
metrics put facts on their own UTC day while the lift is a serve cohort (they differ only at a range edge), and the lift counts
converting serves (0 or 1 per serve, for the proportion) while metrics count every attributed order. WP20's note holds: the
rollup still counts `redemptions` as confirmed `t_redemption` rows per deal, so `stats.redemptions90d` is unchanged.

Rollout: `ROLLOUT_U2.md` (staging rehearsal first; Vault, migrations 013 to 021 with flags reset, `t_legal_doc.sql`, functions,
Vercel, api v7, app deploy with the U2 scopes and webhooks, block re-added, then unique codes, targeting, lift test,
advertiser learning and expiry reminders one at a time).
