# Shoperks — Supabase Runtime (production)

- **Project:** `shoperks` — ref `uaokecumrzewyrtxzxov`, region `ap-south-1` (Mumbai), org `ankitrav's Org`
- **API base:** `https://uaokecumrzewyrtxzxov.supabase.co/functions/v1`

## Deployed edge functions

| Function | URL | Purpose |
|---|---|---|
| `api` | `/functions/v1/api/{health,ingest,offers,track,claim}` | Runtime API for the Thank You extension + portal |
| `gdpr` | `/functions/v1/gdpr` | Shopify mandatory compliance webhooks (HMAC-verified, fail-closed) |
| `portal` | `/functions/v1/portal` and `/portal/privacy` | Customer offers portal + privacy policy |

Pull deployed source into this folder:

```bash
supabase login
supabase functions download api    --project-ref uaokecumrzewyrtxzxov
supabase functions download gdpr   --project-ref uaokecumrzewyrtxzxov
supabase functions download portal --project-ref uaokecumrzewyrtxzxov
supabase db pull --project-ref uaokecumrzewyrtxzxov   # regenerates migrations from live schema
```

## Required secret (before Shopify review)

The GDPR webhook handler rejects everything (401) until the app's client secret is set:

```bash
supabase secrets set SHOPIFY_API_SECRET=<client secret from Partner dashboard> --project-ref uaokecumrzewyrtxzxov
```

## Migrations applied

1. `shoperks_core_schema` — enums + `t_partner_brand`, `t_shop_install`, `t_partner_deal`, `t_order_ingest_log`, `t_partner_order`, `t_coupon_allocation`, `t_event_log`, `t_gdpr_request`; indexes; **RLS enabled on all tables with zero policies** (deny-by-default — only the service role inside edge functions can touch data).
2. `fn_allocate_coupon` — transactional, race-safe (row lock), idempotent coupon allocation.

## Security model

- No anon/authenticated DB access at all (RLS, no policies; the anon key is useless against these tables).
- Edge functions use the service role key (injected by platform, never in client code).
- GDPR endpoint: HMAC-SHA256 timing-safe verification, fails closed if secret unset, audit-logs every request to `t_gdpr_request`.
- PII minimization: the Shopify extension sends **no customer PII** — only shop domain, order id, totals, coupon code. Customer email/name enter the system only via the portal's explicit consent form, stored with a SHA-256 contact hash for dedupe.
- No PII in function logs.
