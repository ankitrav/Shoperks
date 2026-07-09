# Shoperks — Consolidated Information Layer
*Compiled 2026-07-09 from Google Drive (16+ docs), local repo `~/shoperks`, and project metadata.*

## 1. Company

- **Entity:** SHOPERKS PRIVATE LIMITED, incorporated 18 July 2025. CIN U62011DL2025PTC451768, PAN ABQCS7606A. Registered office: L-2/179-A, LIG Flats, Kalkaji, New Delhi 110019.
- **Founders:** Ankit Rav (Founder & CEO — NSIT, ex-Zomato/EXL analytics), Ankit Salvi (Co-founder & CTO — IIT Kanpur CS, senior SWE).
- **Tagline:** "Smarter offers. Zero ad spend." / "Turn post purchase into a discovery moment."

## 2. Product

Shoperks is a **cross-store post-purchase offer network** for D2C Shopify brands:

1. A **banner on the Thank You / Order Status page** after checkout.
2. Click → customer lands on the **Shoperks portal** showing personalized offers (based on purchase context) from partner brands.
3. Customer picks a deal → a **unique coupon code** is allocated (round-robin from the deal's coupon pool).
4. Redemption on the partner store is tracked back as a **conversion**; merchants pay only on redemption (zero-CAC acquisition).

**Actors:** Brand Manager (manages deals/banners, sees impressions→taps→checkouts→conversions) and End User (sees unique deals per visit, coupon reminders, share via WhatsApp/SMS/email).

## 3. Business plan

- **Market:** ~102k live Shopify stores in India (Jun 2025); TAM $1.47B, SAM $71.34M, SOM $3.57M.
- **Revenue:** 10% commission on orders where Shoperks coupons are applied; tiered subscriptions; sponsored placement.
- **Pricing (INR, 7-day trial on all):**
  | Plan | Monthly | Free redemptions | Platform fee |
  |---|---|---|---|
  | Starter | ₹499 | 10 | 5% |
  | Growth | ₹1,499 | 30 | 5% |
  | Scale | ₹4,999 | 100 | 3% |
  Launch promo: first 50 brands — 3 months free + 20% lifetime discount. Renewal requires clearing previous month's commission.
- **Session decision (2026-07-09):** launch **free** first; add Shopify Billing after installs/reviews.
- **Traction:** soft approvals from ~10 D2C brands (Palmonas, Boat contacts in wishlist). Funding ask: $300k.
- **Moat narrative:** first-party purchase data + network effects; AI personalization (tiered store classification, coupon recommendation engine — heuristics first, ML later).

## 4. Existing engineering (local repo `~/shoperks`, remote `github.com/shoperks/shoperks`)

Built on the FastAPI full-stack template (FastAPI + SQLAlchemy + Alembic + Postgres + React/Chakra frontend + Docker Compose/Traefik). Custom work (latest commit "Add more code for Brand API's"):

- **Models:** `PartnerBrand` (store_type+store_identifier unique, secret_key_hash, logo/website/support_email, is_active), `PartnerDeal` (code+brand unique, allocated_count/max_allocations, active window), `PartnerOrder` (public_id, amount/currency/coupon_code, is_clicked/is_redeemed, redeemed_deal_id), `OrderIngestLog` (raw JSONB payload, PENDING/PROCESSED/FAILED).
- **APIs:** `POST /checkout/ingest` (raw order capture → log), `GET/POST /brand`. Deals/order repos exist without routes. Ingestion task stub in `tasks/ingest_checkout.py`.
- **Design pattern:** UoW + repo/service/schema layering, loguru, Sentry hook, camelCase DTO aliases.

### Diagnosed defects & gaps

1. **Bug:** `checkout/service.py` calls `order_repo.create_one(...)` with kwargs; repo signature expects a single `order_request` DTO → runtime TypeError on ingestion processing.
2. **Bug:** `order/repo.py` inserts column `redemption_coupon_id`; model defines `redeemed_deal_id` → SQL error.
3. **Security:** `/checkout/ingest` has **no authentication** (TODO in code); brand `secret_key_hash` exists but is never used. CORS is `allow_origins=["*"]` with credentials.
4. **Missing product surface:** no deals CRUD routes, no offers/portal API, no coupon allocation logic, no click/redemption tracking endpoints, no analytics endpoints.
5. **No Shopify app layer at all:** no OAuth, no Thank You page extension, no GDPR webhooks (`customers/data_request`, `customers/redact`, `shop/redact`), no uninstall cleanup, no App Bridge/Polaris admin. The frontend is still template boilerplate (Items/Users CRUD).
6. **Docs vs code drift:** docs assume ScriptTag/scraping — deprecated; must use **Checkout UI Extensions on Order Status/Thank You page** (checkout.liquid is dead). Newer docs (Checklist 1) already reflect this correctly.

## 5. Compliance & submission requirements (from Checklists 1 & 2 + Submission Plan)

Public app; OAuth 2.0; minimal scopes; GDPR webhooks mandatory; HTTPS everywhere; uninstall cleanup; banner must fail silently (never break checkout); listing needs icon 1200×1200, 3–5 screenshots, demo video, privacy policy + terms URLs, support email, demo store credentials for reviewers; free plan required at launch; extension must use Checkout Extensibility (no theme edits); p50 <300ms; WCAG AA.

## 6. Constraint honesty (what cannot be hallucinated away)

- Shopify app creation/deploy/submission requires the **Partner account** (login, `shopify app deploy`, dashboard submission) — user action.
- App review takes days–weeks; "submit today" = submission, not approval.
- Cross-store offers day one = seed set of partner brands (the ~10 soft-approved brands), not an organic network.
