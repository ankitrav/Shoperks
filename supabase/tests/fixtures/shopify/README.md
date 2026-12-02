Recorded GraphQL Admin API 2026-10 response shapes used by `supabase/tests/lib/fake_admin.ts` (WP9, WP10).
Taken from the examples on shopify.dev (pages cited in `supabase/functions/_shared/discounts.ts` and
`_shared/orders.ts`, read 2026-11-28); ids, codes and amounts are replaced by the fake per request. No file here
came from a real store: the tests never call Shopify. WP16 replaces them with captures from the staging stores.
