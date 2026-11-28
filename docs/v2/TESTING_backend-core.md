# Testing backend core (WP1, WP2, WP7)

One command (local only, never Supabase):

```bash
supabase/tests/run.sh
```

It starts a local Postgres 16 with `pg_cron` on `127.0.0.1:5437` (data in `/tmp/pg-core`) if none is running,
creates database `shoperks_test`, installs `pg` into `supabase/tests/node_modules` (gitignored) and runs
`node --test` (Node 22.18+, TypeScript via type stripping) serially.
Override with `PGHOST`, `PGPORT`, `PGDATABASE`, `PGBIN`, `PGDIR`. The script refuses hosts containing `supabase`.
Needs `postgresql-16` and `postgresql-16-cron` (`apt-get install postgresql-16-cron`).

Each DB test file rebuilds the database: `sql/reset.sql`, `sql/00_supabase_env.sql` (roles `anon`,
`authenticated`, `service_role`, Supabase default grants, Vault stand-in), `sql/01_v1_schema.sql` (v1 prod schema
read on 2026-11-28 with read-only introspection), `sql/02_v1_seed.sql` (prod-shaped synthetic data), then every
file in `supabase/migrations/` in order. Edge-function logic runs in Node against that DB through an Rpc that
behaves like supabase-js `rpc()` as `service_role`.

Last run: **93 tests, 93 pass** (adds `db/admin_host.test.ts`, 12). All suites: `scripts/test-all.sh`, see `TESTING.md`.

| File | Covers |
|---|---|
| `unit/idtoken.test.ts` (13) | ID token: valid, bad signature, tampered, expired, nbf, wrong aud, iss/dest mismatch, non-myshopify dest, alg none/RS256, malformed, missing secret, leeway |
| `unit/shared.test.ts` (11) | HMAC vs Node reference, constant-time compare, AES-GCM (random IV, AAD binding, tamper), key checks, scopes, paths, shop domains, GraphQL throttle/backoff, metafield contract |
| `db/migrations.test.ts` (10) | apply in order on v1 schema, re-apply no-op, RLS on every table with zero policies, anon reads nothing and executes no function, backfills, category trigger, duplicate-claim guard, cron jobs (010 rollup) |
| `db/v1_smoke.test.ts` (6) | v1 api statements (ingest, px, offers, claim via `fn_allocate_coupon`, track, gdpr) on the migrated schema |
| `db/claim_concurrency.test.ts` (6) | 50 parallel claims on a pool of 10: exactly 10 ok, 40 sold_out, no duplicate codes; same-order race; idempotency; shared-code claims |
| `db/tokens.test.ts` (9) | tokens encrypted at rest (no plaintext in DB), expiring=1, 20 concurrent refreshes = 1 Shopify call under one lease, concurrent first exchange = 1, scope change, failures release the lease, keepalive, row-swap protection |
| `db/webhooks_jobs.test.ts` (10) | bad HMAC 401, duplicate webhook id processed once (5 concurrent + 1 late), uninstall deletes the token and stops offers (`host_unknown`), reinstall, failure then retry job, 500 when receipt cannot be stored, jobs secret and keepalive |
| `db/admin.test.ts` (10) | 401 invalid_session for every bad token, bootstrap contract, token exchange + profile on first call only, daily profile refresh (dev store flag), summary from `t_daily_metrics`, categories required to go live, missing scopes, degrade on Shopify outage, CORS |
| `db/retention_gdpr.test.ts` (6) | purge: >12 months nulled, newer kept, rows kept, idempotent; gdpr HMAC; customers/redact (email and hash); shop/redact leaves no tokens, settings, rules, payout account or host orders, other shops untouched |

Type check of the Deno code (optional): `deno check --no-remote --import-map <map stubbing npm:@supabase/supabase-js@2> supabase/functions/*/index.ts`.

## Not testable here (needs dev store, pending)
- Real token exchange and refresh against Shopify (`expiring=1` response shape), real ID tokens from App Bridge.
- `app/uninstalled` and `app/scopes_update` deliveries from Shopify (HMAC with the real secret).
- `shop { plan { partnerDevelopment } }` on a real dev store.
- pg_net HTTP job calls and Vault secret on Supabase (pg_net is not available locally).
- Supabase `get_advisors` (local check is the RLS/grants test above).
