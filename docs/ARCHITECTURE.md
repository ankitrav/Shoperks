# Shoperks — Architecture (v1 launch)

## Decision summary (ADR)

**Context.** Ship a submittable Shopify app today. Existing FastAPI backend is solid but undeployable from this environment; old docs assumed ScriptTag/scraping, which Shopify deprecated with Checkout Extensibility.

**Decision.**
1. **Extension-only Shopify app** with **zero admin API scopes**. The Thank You page Checkout UI extension reads order context client-side (shop domain, order id, total, discount codes) and POSTs it to our API. No `read_orders`, no protected customer data request → dramatically simpler review.
2. **Supabase is the runtime** (project `uaokecumrzewyrtxzxov`, Mumbai): Postgres (RLS deny-by-default) + 3 edge functions (`api`, `gdpr`, `portal`).
3. **FastAPI stays in-repo** as the future merchant dashboard/analytics service; its schema mirrors the Supabase schema (same `t_*` tables), so it can point at the same Postgres later. Bugs fixed: order repo call signature, `redemption_coupon_id`→`redeemed_deal_id`, unauthenticated ingest, wildcard CORS.

**Consequences.** Fastest path to review; merchant configuration happens in the checkout editor (extension settings) instead of an embedded admin for v1. Billing (Shopify Billing API) deferred — launching free per business decision. When the dashboard ships, add an embedded app + OAuth and lift the extension settings into it.

## Runtime flow

```
Buyer completes checkout
   └─ Thank You page → Shoperks extension (purchase.thank-you.block.render)
        ├─ POST /api/ingest {shopDomain, orderId, amount, currency, couponCode}
        │     └─ t_order_ingest_log (audit) → t_partner_order (if brand onboarded) → impression event
        └─ Banner (merchant-customizable copy) → click → POST /api/track {click}
              └─ opens /portal?pid=…  (new tab)
                    ├─ GET /api/offers?pid=…   ← cross-store deals, excludes purchasing brand,
                    │                             category-match + popularity scoring, capacity/window filters
                    ├─ consent form (name optional, email required, checkbox mandatory)
                    └─ POST /api/claim → fn_allocate_coupon() [row-locked, idempotent]
                          └─ coupon revealed → copy code → CTA to partner store
Redemption: partner order arrives with coupon_code → attribution (redemption event)  [v1.1: automated matching job]
```

## Data model (Postgres, all RLS-locked)

`t_partner_brand` (network members; unique store_type+store_identifier) → `t_partner_deal` (coupon campaigns; allocated_count/max_allocations) → `t_coupon_allocation` (unique deal+contact_hash). Orders: `t_order_ingest_log` (raw JSONB audit) → `t_partner_order` (processed, funnel flags). Analytics: `t_event_log` (impression → click → portal_view → deal_selected → coupon_allocated → redemption). Compliance: `t_gdpr_request`, `t_shop_install`.

## Security layer

| Surface | Control |
|---|---|
| Database | RLS enabled, zero policies → service-role only; publishable/anon keys can read nothing |
| GDPR webhooks | HMAC-SHA256, timing-safe compare, fail-closed without secret, full audit log, 401 on invalid |
| Ingest | Validates shop/order shape; unknown shops logged but produce no orders; idempotent by public_id (base64 of store:order:shop) |
| Claim | Explicit consent required (400 without), email validation, SHA-256 contact hash dedupe, race-safe capacity via `FOR UPDATE` |
| Portal | All user content HTML-escaped (XSS), no cookies, no trackers, privacy policy at `/portal/privacy` |
| Extension | Fails silently (review requirement: never break the Thank You page); no PII collected or sent |
| Logs | No PII; errors log message + path only |
| FastAPI (future) | Per-brand `X-Shoperks-Secret` (SHA-256 vs stored hash) on ingest; CORS restricted to configured origins |

## Known v1 limitations (deliberate)

- `/api/ingest` and `/api/track` are public endpoints (the extension has no shared secret that wouldn't itself be public). Mitigations: idempotency, shape validation, no PII in payloads, RLS. v1.1: Shopify session-token verification (extension can fetch a session token; verify JWT signature server-side with the app secret) + per-IP rate limits.
- Redemption attribution is recorded when partner stores ingest orders carrying a Shoperks coupon code; automated cross-store matching job is v1.1.
- Recommendation engine is heuristic (category match + popularity), per the Tiered Store doc's MVP guidance; ML ranking comes with data volume.
