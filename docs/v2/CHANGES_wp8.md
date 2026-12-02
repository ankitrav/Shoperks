# WP8 changes: advertiser brand, offers, terms and learning consent (Update 2)

Branch `v2/wp8` (from `v2/integration`). Nothing deployed or applied. Spec: SCOPE_U2 3.3, 6.1, 10.2; SCOPE 6.1, 7.3; UX 4.3, 4.4.

## New files
| File | What |
|---|---|
| `supabase/migrations/20261128000014_u2_advertiser_terms.sql` | Final 014 (draft removed from `migrations_v2_draft_u2/`). Draft content plus: `validity_days` default 21 (lead), `lift_test` (default false in the DB, the API sends true when omitted) and `lift_control_bp` with the SAME definition as draft 016, `t_targeting_config.validity.default_validity_days` 14 -> 21 (only if untouched), `fn_legal_state`, `fn_legal_current`, `fn_advertiser_*` RPCs (state, enable, consent_set, brand_put, offers, offer_create, offer_update with SCOPE 7.3 versioning, offer_action, guard, review for staff), `fn_discount_guidance` (reads draft 019's `t_discount_guidance` dynamically, empty until 019 exists). No `t_legal_doc` rows: they come from `docs/v2/compliance/t_legal_doc.sql` after publication (WP24). |
| `supabase/functions/admin/advertiser.ts` | Routes `/legal/current`, `/host/terms`, `/advertiser/state`, `/advertiser/enable`, `/advertiser/scopes/refresh`, `/advertiser/consent` (GET/PUT), `/advertiser/brand` (GET/PUT), `/advertiser/guidance`, `/advertiser/offers` (GET/POST), `PATCH /advertiser/offers/:id`, `POST /advertiser/offers/:id/pause|resume|end`; pure validators. |
| `supabase/tests/db/admin_advertiser.test.ts`, `supabase/tests/unit/advertiser.test.ts` | 25 DB + 8 unit tests. |
| `admin-app/src/api/advertiser/{types,http,mock,index}.ts` | Client, types and mock (scenarios `adv`, `adv-new`, `adv-scope`, `adv-pending`, `terms`, `nolegal`). |
| `admin-app/src/screens/{MyOffers,OfferForm,BrandForm}.tsx`, `admin-app/src/ui/{TurnOnPublish,TermsCard,LearningCard}.tsx`, `admin-app/src/lib/{legal,scopes}.ts` | Screens and parts. `lib/legal.ts` holds the learning consent text word for word (hash checked against the lock file). |
| `docs/v2/ui/screenshots/u2/` | 38 screenshots (19 screens x desktop/mobile). |

## Shared-file changes (all additive, small)
| File | Change |
|---|---|
| `supabase/functions/admin/handler.ts` | `import { advertiserRoutes }`; `...advertiserRoutes` in `routes`; new `AdminContext.userId` (ID token `sub`, digits only, else null). |
| `supabase/tests/db/migrations.test.ts` | file count 12 -> 13 (each later migration bumps it again). |
| `supabase/tests/db/env_migration.test.ts` | "013 is last" became "013 is in the set" (later U2 migrations follow it). |
| `admin-app/src/api/http.ts` | `req` exported. |
| `admin-app/src/api/mock.stub.ts` | `mockAdvertiserApi` stub export. |
| `admin-app/src/api/mock.ts` | bootstrap `roles.advertiser` and `scopes.granted` come from the advertiser mock. |
| `admin-app/src/lib/router.ts` | routes `/my-offers`, `/my-offers/offer`, `/my-offers/brand`. |
| `admin-app/src/app.tsx` | nav item "My offers" (local nav and `s-app-nav`), 3 screens, page titles. |
| `admin-app/src/screens/Home.tsx` | `<TermsCard />` at the end of the page (no layout shift). |
| `admin-app/src/screens/Settings.tsx` | "Publish my offers" row: On/Off + link instead of "Coming soon"; `<LearningCard />` when the role is on. |
| `admin-app/src/styles.css` | WP8 block appended at the end. |
| `admin-app/check.mjs` | `CHECK_PORT` env, `u2/` shot folder, 19 screens, `30-settings` ready text. |
| `portal-site/app/` | rebuilt production SPA (28.0 KB gzip; rebuild again after merging). |

## Behaviour notes for other WPs
- Offer status: first offer of an unapproved brand is `pending_review`; `select fn_advertiser_review(<brand_id>, true)` approves the brand and moves waiting offers to live (false rejects and pauses them).
- Versioning (SCOPE 7.3): type, value, minimum spend or combinesWith change -> new deal row (version + 1, same status, fresh `allocated_count`, `max_allocations` = requested total), old row `ended` + `replaced_by_deal_id`. Everything else in place. Old id answers 409 `offer_replaced` with `replacedById`.
- `end` only sets `status = ended`. WP9: void and delete unassigned codes of ended deals (and of replaced versions) in the refill job.
- Offer JSON `cohort` is null and `pool` counts come from `t_issued_code`; WP9 fills `cohort` in `fn_advertiser_offer_json`.
- WP18: brand `discount_link_host` is set from the primary domain; `discount_link_checked_at = null` means "probe me". `/advertiser/brand/link-check` is not built (needs the WP18 probe).
- WP20: learning consent is `fn_legal_active(shop, 'advertiser_learning_consent')`; revoke sets `revoked_at`/`revoked_by` at once.
- WP11: `/metrics?role=advertiser` untouched.
- Not done: onboarding Welcome-step host terms checkbox (Home card covers new and existing installs); `fn_shop_redact` does not delete `t_legal_acceptance` rows (WP24 to decide; rows hold only staff user ids); "Free shipping" type and "Save as draft" (not in the 003 schema / API).
