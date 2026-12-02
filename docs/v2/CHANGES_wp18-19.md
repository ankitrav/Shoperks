# WP18 + WP19 changes (branch v2/wp18-19)

Portal v2 (auto-apply links, expiry display, consent v2, /claim v2) and expiry reminder emails. Local only: nothing
deployed, no real email sent, no Shopify, Supabase or Vercel action.

## Migrations (numeric order kept)
| File | Owner | Notes |
|---|---|---|
| `supabase/migrations/20261128000017_u2_claim_consent.sql` | WP18 | Draft 017 plus: consent SHA-256 columns (copied from `t_legal_doc` at claim time), link-arm refusal in SQL, `fn_brand_link` (one link rule), `fn_claim_reveal_v2`, `fn_link_probe_targets` / `fn_link_probe_set`. |
| `supabase/migrations/20261128000018_u2_email_reminders.sql` | WP19 | Draft 018 plus: daily cap in SQL, stale `sending` recovery (2 h, idempotency key), `locked_at`, redact trigger (skip + `redact` suppression), `fn_email_purge_outbox` (13 months, called by the hourly job, no new cron). |

Depends on 013 (final) and on 014, 015, 016 (WP8, WP9, WP10). 019 (WP17) is not needed. Until 014 to 016 are
final, the test DB applies their drafts in their place (see `supabase/tests/lib/pg.ts`). Deploy order: 013, 014, 015,
016, 017, 018, 019.

## Shared files changed (please merge with care)
- `supabase/functions/api/lib/handlers.ts`: `handleClaim` is now v2 (body adds `consentVersion` required,
  `reminder`, `reminderVersion`; calls `fn_claim_offer_v2` / `fn_claim_reveal_v2`; new errors 400
  `consent_version_unknown`, 409 `order_unverified` with `retryAfter: 4`, 409 `not_available` for link-arm serves;
  answer adds `expiresAt`, `linkMode`, `shopUrl`). Optional 4th arg `ClaimDeps.jitVerify` is the **WP10 hook** for the
  just-in-time Admin API order lookup (rate key `jit:<pid>`, 1 per 60 s). Exported `claimView`. `handleTrack` accepts
  `shop_click` (metadata reduced to `{mode: auto|copy|link}`, needs pid and dealId). New `handleUnsubscribe`,
  `UNSUB_TEXT`, `RATE_LIMITS.jitPerPid`, `RATE_LIMITS.unsubPerIp`, `Result.text`. `handleOffers` untouched (WP17/WP21).
- `supabase/functions/api/index.ts`: v7; `POST /unsubscribe?t=` (text/plain 200 always); env `UNSUB_SECRET`.
- `supabase/functions/jobs/handler.ts` + `index.ts`: jobs `discount_link_probe` and `email_reminders`; `JobsDeps`
  gains optional `env`, `email`, `fetch` (index passes `Deno.env.toObject()`).
- `supabase/tests/lib/pg.ts`: `migrationFiles()` also returns unfinished U2 drafts (relative paths), new
  `migrationSeq`, `finalMigrationFiles`. `migrations.test.ts` checks order by sequence number (no fixed count);
  `env_migration.test.ts` greps final files only and no longer requires 013 to be last.
- Existing api tests send `consentVersion` (offers, review_u1, review_fixes); review_fixes' unique-code case now
  confirms the host order first (expected: M5 closure). `helpers.mjs` seeds `docs/v2/compliance/t_legal_doc.sql`.
  `portal.test.mjs` ticks the consent box with a click. Assertions of the review rules are unchanged.
- `e2e/server.ts` seeds the legal docs; `e2e/flows.mjs` claim sends `consentVersion`.
- `scripts/test-all.sh`: ui suite also runs `e2e/portal-check.mjs`.
- Not touched: `api/lib/selection.ts`.

## New files
`_shared/links.ts` (shopLink, discountLink, withSp, extractSp; WP10 may reuse `extractSp`), `_shared/link_probe.ts`,
`_shared/unsub.ts`, `_shared/email.ts` (Mock, Resend, SES SigV4, allowlist, `senderFromEnv`),
`_shared/reminder_email.ts`, `jobs/discount_link_probe.ts`, `jobs/email_reminders.ts`, `portal-site/unsubscribe.html`,
`e2e/portal-check.mjs`, tests `claim_v2.db`, `email_reminders.db`, `portal_v2`, `unit/u2_portal_email`.

## Discount link behaviour (checked 2026-11-28)
- Shopify Help Center, Managing discount codes (https://help.shopify.com/manual/discounts/managing-discount-codes):
  link `/discount/code`, redirect with `/discount/code?redirect=/new-path`; "can have only a single discount";
  "work only for active discounts"; the discount "stays applied until it's removed". Nothing on headless stores.
- shopify.dev Hydrogen `handleShopifyRoutes` (https://shopify.dev/docs/api/hydrogen/latest/request-handling/handle-shopify-routes)
  does not list `/discount/{code}`, so headless stores must build it themselves: hence the probe, and copy mode as the
  safe default (`discount_link_mode` defaults to `copy`). Real behaviour on a store is WP16 items U2-3, U2-4.

## Needed by others
- **WP17**: `/offers` should return `mode`, `discount {type,value,minSubtotal,currency}`, `expiresAt`, `validityDays`,
  `shopUrl` (link arm) and call `fn_record_serves_v2` so claims get a `ref_token`. The portal handles both U1 and v2 shapes.
- **WP21**: link-arm card is built (`mode:"link"`, `shopUrl`, `brand.tagline`); claims refused in handler (`ctx.serveArms`)
  and in SQL (`t_offer_serve.arm`). `shop_click` events carry `mode` for both arms.
- **WP11**: `shop_click` (`metadata.mode`), `t_email_outbox` (`status='sent'`, `sent_at`, `skip_reason`),
  `t_email_suppression` for the Section 11 metrics.
- **WP10**: wire `ClaimDeps.jitVerify` in `api/index.ts`.
- **WP8**: call `runDiscountLinkProbe({rpc, fetch}, {brandId})` after advertiser enable and for `/advertiser/brand/link-check`.
  Draft 014 still defaults `validity_days` to 14; lead decision is 21.

## Rollout notes (for WP24)
- Run `docs/v2/compliance/t_legal_doc.sql` before the api v2 deploy, or every claim answers `consent_version_unknown`.
  Deploy the portal first (it works against the U1 api), then the api.
- Secrets: `UNSUB_SECRET` (api and jobs), `EMAIL_PROVIDER`, `RESEND_API_KEY` or AWS keys, `EMAIL_FROM`,
  `EMAIL_POSTAL_ADDRESS` (a real provider refuses to send without it, LEGAL_REVIEW D6), `PUBLIC_API_BASE`, `PORTAL_BASE`,
  `EMAIL_ALLOWLIST` on staging. Flag `expiry_reminders` stays off until the provider, host terms and L2 are done.
