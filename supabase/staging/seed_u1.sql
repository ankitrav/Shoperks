-- Shoperks STAGING seed for the U1 checks (docs/v2/STAGING.md sections 3 and 6.2, SCOPE 7.1).
-- Target: staging project xkzvpkompvtdgudtxmls ONLY. Never run on production (uaokecumrzewyrtxzxov).
-- Re-runnable: brands upsert on (store_type, store_identifier), deals on (brand_id, code). A re-run refreshes
-- names, categories and dates but keeps allocated_count and every claim. No deletes, no schema changes.
--
-- Legacy shared-code brands (shop_id null, like the v1 brands), all fake, all named "(Staging)", for a host in
-- Clothing (fashion_apparel), e.g. shoperks-staging.myshopify.com:
--   Stride Shoes (Staging)  footwear         STGSHOES15   different category: SHOWN (tier 0)
--   Brew Lab (Staging)      beverages        STGBREW20    different category: SHOWN (tier 0, ranks with Stride)
--   Thread Co (Staging)     fashion_apparel  STGTHREAD10  same category: HIDDEN by default; with
--                                                         allow_same_category it is SHOWN LAST (tier 1)
--   Plain Goods (Staging)   no category      STGNOCAT10   uncategorised: ALWAYS HIDDEN
-- is_demo = false on purpose: staging stores are dev stores, where demo brands are shown anyway, so is_demo = true
-- would change nothing here; false keeps the rows like real brands and never masks the demo rule.
-- Dates: started yesterday, end in 60 days, codes valid 45 days (the selection needs 14+ days left).
--
-- Guard: refuses unless the Vault secret functions_base names the staging ref, the staging host store is
-- installed, and the production reviewer store is absent. Run in the SQL editor of the staging project or with
-- the Supabase MCP execute_sql on project xkzvpkompvtdgudtxmls.

do $seed$
declare
  v_ok_vault boolean;
  v_brand    bigint;
  r          record;
begin
  -- ------------------------------------------------------------------ guard
  begin
    select exists (select 1 from vault.decrypted_secrets
                    where name = 'functions_base' and decrypted_secret like '%xkzvpkompvtdgudtxmls%')
      into v_ok_vault;
  exception when others then
    v_ok_vault := false;
  end;
  if not coalesce(v_ok_vault, false) then
    raise exception 'seed_u1 refused: Vault functions_base does not name the staging ref xkzvpkompvtdgudtxmls';
  end if;
  if exists (select 1 from vault.decrypted_secrets where decrypted_secret like '%uaokecumrzewyrtxzxov%') then
    raise exception 'seed_u1 refused: a Vault secret names the production ref';
  end if;
  if exists (select 1 from t_shop_install where shop_domain = 'shoperks-dtpxf0et.myshopify.com') then
    raise exception 'seed_u1 refused: the production reviewer store is installed here';
  end if;
  if not exists (select 1 from t_shop_install where shop_domain = 'shoperks-staging.myshopify.com') then
    raise exception 'seed_u1 refused: staging host store shoperks-staging.myshopify.com is not installed';
  end if;

  -- ------------------------------------------------------------------ brands and deals
  for r in
    select * from (values
      ('stg-stride-shoes.example.com', 'Stride Shoes (Staging)', 'Everyday sneakers (staging test brand)',
       'https://stride-shoes.example.com', array['footwear']::text[],
       'STGSHOES15', '15% off sneakers (Staging)', 'Test offer for staging. Not a real store.', 15),
      ('stg-brew-lab.example.com', 'Brew Lab (Staging)', 'Small-batch coffee (staging test brand)',
       'https://brew-lab.example.com', array['beverages']::text[],
       'STGBREW20', '20% off coffee (Staging)', 'Test offer for staging. Not a real store.', 20),
      ('stg-thread-co.example.com', 'Thread Co (Staging)', 'Basics and tees (staging test brand, same category as the host)',
       'https://thread-co.example.com', array['fashion_apparel']::text[],
       'STGTHREAD10', '10% off tees (Staging)', 'Test offer for staging. Not a real store.', 10),
      ('stg-plain-goods.example.com', 'Plain Goods (Staging)', 'Uncategorised staging test brand (must never show)',
       'https://plain-goods.example.com', array[]::text[],
       'STGNOCAT10', '10% off everything (Staging)', 'Test offer for staging. Not a real store.', 10)
    ) as t(store, name, tagline, website, cats, code, title, descr, pct)
  loop
    insert into t_partner_brand (store_type, store_identifier, name, tagline, logo, website, categories,
                                 is_active, review_status, is_demo, shop_id)
    values ('shopify', r.store, r.name, r.tagline, 'https://shoperks-staging.vercel.app/gift-icon.png', r.website,
            r.cats, true, 'approved', false, null)
    on conflict (store_type, store_identifier) do update
       set name = excluded.name, tagline = excluded.tagline, logo = excluded.logo, website = excluded.website,
           categories = excluded.categories, is_active = true, review_status = 'approved', is_demo = false,
           shop_id = null, updated_at = now()
    returning id into v_brand;

    insert into t_partner_deal (brand_id, code, title, description, code_mode, status, is_active,
                                start_time, end_time, valid_till, min_order_amount, max_allocations,
                                discount_type, discount_value, currency, lift_test)
    values (v_brand, r.code, r.title, r.descr, 'shared', 'live', true,
            now() - interval '1 day', now() + interval '60 days', now() + interval '45 days', 0, 50,
            'percentage', r.pct, null, false)
    on conflict (brand_id, code) do update
       set title = excluded.title, description = excluded.description, code_mode = 'shared', status = 'live',
           is_active = true, start_time = excluded.start_time, end_time = excluded.end_time,
           valid_till = excluded.valid_till, min_order_amount = 0,
           max_allocations = greatest(t_partner_deal.max_allocations, 50),
           discount_type = excluded.discount_type, discount_value = excluded.discount_value,
           currency = null, lift_test = false, updated_at = now();
  end loop;

  raise notice 'seed_u1: 4 staging brands and 4 shared-code deals upserted';
end
$seed$;

-- ------------------------------------------------------------------ buyer consent texts (claim needs them)
-- The api (U2 code on staging) claims through fn_claim_offer_v2, which answers consent_version_unknown unless
-- t_legal_doc holds the portal's consent version. Copied verbatim from docs/v2/compliance/t_legal_doc.sql (draft
-- texts are fine on staging, ROLLOUT_U2 section 1); the U2 rehearsal runs that whole file later (no-op for these).
-- Inside a guarded block so this part also refuses outside staging.
do $legal$
begin
  if not exists (select 1 from vault.decrypted_secrets
                  where name = 'functions_base' and decrypted_secret like '%xkzvpkompvtdgudtxmls%') then
    raise exception 'seed_u1 refused: not the staging project';
  end if;
  insert into public.t_legal_doc (doc, version, text_sha256, url, grants) values ('buyer_claim_consent', '2026-12-01', '16054c946dd0730db200304b07a5e054efa2ea7f36a1cb285cd97333cd42da8f', 'https://www.shoperks.in/rewards-privacy.html#claim-consent', '{}'::jsonb) on conflict (doc, version) do nothing;
  insert into public.t_legal_doc (doc, version, text_sha256, url, grants) values ('buyer_reminder_consent', '2026-12-01', '6366cf1c2634087807a46136cfb958d408b50a51b491a19d2990aefc26e85d9c', 'https://www.shoperks.in/rewards-privacy.html#reminder-consent', '{"reminder_email":true}'::jsonb) on conflict (doc, version) do nothing;
end
$legal$;

-- Check (read only):
-- select b.id, b.name, b.categories, d.id deal_id, d.code, d.valid_till::date, d.allocated_count, d.max_allocations
--   from t_partner_brand b join t_partner_deal d on d.brand_id = b.id where b.name like '%(Staging)' order by b.id;
