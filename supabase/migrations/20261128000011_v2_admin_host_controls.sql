-- Shoperks v2 migration 011 (WP4 admin endpoints, integration). Owner: builder D.
-- Applies after 001..008 and 010. Ships in: Update 1. Do not apply to prod while v1 is in review.
-- Contents:
--   1. fn_host_context(host_id)       host part of the selector input (settings, rules, blocks, candidates).
--      fn_offer_context(pid) is redefined on top of it, so /offers (buyers) and /host/brands (merchant)
--      read the SAME candidate query. Output of fn_offer_context is unchanged.
--   2. fn_host_brand_context(shop_id) selector input for the merchant's brand list (order currency =
--      shop currency, amount unknown) plus brands that have a host rule but no live deal.
--   3. RPCs for /categories, /onboarding/*, /host/settings, /host/brands/:id.
-- All functions are service-role only; RLS stays deny-all.

begin;

-- ---------------------------------------------------------------------------------------------
-- 1. Shared host context (candidate query moved here unchanged from 010 fn_offer_context)
-- ---------------------------------------------------------------------------------------------
create or replace function public.fn_host_context(p_host_id bigint)
returns jsonb language plpgsql stable set search_path = public as $$
declare
  v_now    timestamptz := now();
  v_today  date := (now() at time zone 'utc')::date;
  v_host   record;
  v_dev    boolean := false;
  v_res    jsonb;
begin
  select * into v_host from t_shop_install where id = p_host_id;
  if not found then
    return jsonb_build_object('now', v_now, 'host', null, 'settings', null, 'candidates', '[]'::jsonb,
                              'rules', '{}'::jsonb, 'blockedCategories', '[]'::jsonb);
  end if;
  v_dev := coalesce((to_jsonb(v_host) ->> 'is_dev_store')::boolean, false);

  v_res := jsonb_build_object(
    'now', v_now,
    'host', jsonb_build_object(
       'id', v_host.id, 'domain', v_host.shop_domain, 'uninstalledAt', v_host.uninstalled_at,
       'categories', to_jsonb(coalesce(v_host.categories, '{}')), 'isDevStore', v_dev),
    'settings', (select jsonb_build_object('offersEnabled', s.offers_enabled, 'allowSameCategory', s.allow_same_category,
                         'approvalMode', s.approval_mode, 'maxOffers', s.max_offers)
                   from t_host_settings s where s.shop_id = v_host.id),
    'blockedCategories', coalesce((select jsonb_agg(category order by category) from t_host_category_block
                                    where shop_id = v_host.id), '[]'::jsonb),
    'rules', coalesce((select jsonb_object_agg(brand_id::text, rule) from t_host_brand_rule
                        where shop_id = v_host.id), '{}'::jsonb),
    'candidates', '[]'::jsonb);

  if v_host.uninstalled_at is not null then
    return v_res;
  end if;

  -- Coarse prefilter only; every rule is (re)checked in selection.ts so it is unit-testable.
  with c as (
    select d.*, b.name b_name, b.tagline b_tagline, b.logo b_logo, b.website b_website, b.is_active b_active,
           b.review_status b_review, b.categories b_categories, b.is_demo b_demo, b.shop_id b_shop_id,
           b.store_identifier b_store, adv.currency adv_currency,
           (b.shop_id is null or (adv.id is not null and adv.uninstalled_at is null)) adv_installed
      from t_partner_deal d
      join t_partner_brand b on b.id = d.brand_id
      left join t_shop_install adv on adv.id = b.shop_id
     where d.is_active and d.status = 'live' and b.is_active
       and d.end_time > v_now and d.start_time <= v_now
     order by d.id
     limit 300
  ), m as (
    select deal_id,
           sum(serves) filter (where day >= v_today - 29) serves30,
           sum(claims) filter (where day >= v_today - 29) claims30,
           sum(claims) claims90,
           sum(redemptions) redemptions90
      from t_daily_metrics
     where deal_id in (select id from c) and day >= v_today - 89
     group by deal_id
  ), s24 as (
    select deal_id, count(*) n from t_offer_serve
     where deal_id in (select id from c) and served_at > v_now - interval '24 hours'
     group by deal_id
  ), codes as (
    select deal_id, count(*) n from t_issued_code
     where status = 'available' and deal_id in (select id from c where code_mode = 'unique')
     group by deal_id
  )
  select v_res || jsonb_build_object('candidates', coalesce(jsonb_agg(jsonb_build_object(
           'dealId', c.id, 'brandId', c.brand_id, 'title', c.title, 'description', c.description, 'image', c.image,
           'category', c.category, 'isActive', c.is_active, 'status', c.status,
           'startTime', c.start_time, 'endTime', c.end_time, 'validTill', c.valid_till,
           'allocatedCount', c.allocated_count, 'maxAllocations', c.max_allocations,
           'minOrderAmount', c.min_order_amount, 'codeMode', c.code_mode, 'availableCodes', coalesce(codes.n, 0),
           'currency', coalesce(c.currency, c.adv_currency),
           'brand', jsonb_build_object('id', c.brand_id, 'name', c.b_name, 'tagline', c.b_tagline, 'logo', c.b_logo,
                    'website', c.b_website, 'isActive', c.b_active, 'reviewStatus', c.b_review,
                    'categories', to_jsonb(c.b_categories), 'isDemo', c.b_demo, 'shopId', c.b_shop_id,
                    'storeIdentifier', c.b_store, 'advertiserInstalled', c.adv_installed,
                    'budgetOk', true),   -- U3: month-to-date spend + pending < t_advertiser_budget.monthly_cap_usd
           'stats', jsonb_build_object('serves30d', coalesce(m.serves30, 0), 'claims30d', coalesce(m.claims30, 0),
                    'claims90d', coalesce(m.claims90, 0), 'redemptions90d', coalesce(m.redemptions90, 0),
                    'serves24h', coalesce(s24.n, 0))
         ) order by c.id), '[]'::jsonb))
    into v_res
    from c left join m on m.deal_id = c.id left join s24 on s24.deal_id = c.id left join codes on codes.deal_id = c.id;
  return v_res;
end $$;

-- Same output as the 010 version; the host part now comes from fn_host_context.
create or replace function public.fn_offer_context(p_pid text)
returns jsonb language plpgsql stable set search_path = public as $$
declare
  v_order  record;
  v_host   bigint;
  v_res    jsonb;
begin
  select public_id, store_identifier, order_identifier, payload
    into v_order from t_order_ingest_log where public_id = p_pid;
  if not found then
    return jsonb_build_object('now', now(), 'order', null, 'host', null, 'candidates', '[]'::jsonb,
                              'rules', '{}'::jsonb, 'blockedCategories', '[]'::jsonb);
  end if;
  select id into v_host from t_shop_install where shop_domain = v_order.store_identifier;
  v_res := fn_host_context(v_host);
  return v_res || jsonb_build_object(
    'order', jsonb_build_object(
       'pid', v_order.public_id, 'shop', v_order.store_identifier, 'orderId', v_order.order_identifier,
       'amount', case when coalesce(v_order.payload ->> 'amount', '') ~ '^[0-9]+(\.[0-9]+)?$'
                      and (v_order.payload ->> 'amount')::numeric > 0
                      then (v_order.payload ->> 'amount')::numeric end,
       'currency', nullif(v_order.payload ->> 'currency', '')),
    'hostOrder', (select jsonb_build_object('totalPrice', h.total_price, 'currency', h.currency)
                    from t_host_order h where h.order_public_id = p_pid and h.shop_id = v_host),
    'claimed', (select jsonb_build_object('dealId', a.deal_id, 'code', a.code, 'title', d.title,
                         'brand', jsonb_build_object('name', b.name, 'website', b.website), 'validTill', d.valid_till)
                  from t_coupon_allocation a join t_partner_deal d on d.id = a.deal_id
                  join t_partner_brand b on b.id = d.brand_id
                 where a.order_public_id = p_pid limit 1));
end $$;

-- ---------------------------------------------------------------------------------------------
-- 2. Merchant brand list input
-- ---------------------------------------------------------------------------------------------
create or replace function public.fn_host_brand_context(p_shop_id bigint)
returns jsonb language plpgsql stable set search_path = public as $$
declare v_res jsonb; v_shop record;
begin
  select shop_domain, currency into v_shop from t_shop_install where id = p_shop_id;
  v_res := fn_host_context(p_shop_id);
  return v_res || jsonb_build_object(
    -- A typical order on this store: shop currency, amount unknown (min order thresholds not applied).
    'order', case when v_shop.shop_domain is null then null else jsonb_build_object(
       'pid', '', 'shop', v_shop.shop_domain, 'orderId', '', 'amount', null,
       'currency', upper(nullif(v_shop.currency, ''))) end,
    'hostOrder', null, 'claimed', null,
    'ruleBrands', coalesce((
      select jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name, 'tagline', b.tagline, 'logo', b.logo,
               'website', b.website, 'isActive', b.is_active, 'reviewStatus', b.review_status,
               'categories', to_jsonb(b.categories), 'isDemo', b.is_demo, 'shopId', b.shop_id,
               'storeIdentifier', b.store_identifier,
               'advertiserInstalled', (b.shop_id is null or (adv.id is not null and adv.uninstalled_at is null)),
               'budgetOk', true) order by b.id)
        from t_host_brand_rule r
        join t_partner_brand b on b.id = r.brand_id
        left join t_shop_install adv on adv.id = b.shop_id
       where r.shop_id = p_shop_id), '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Admin RPCs
-- ---------------------------------------------------------------------------------------------
create or replace function public.fn_categories()
returns jsonb language sql stable set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('code', code, 'label', label) order by sort, code), '[]'::jsonb)
    from t_category;
$$;

-- Derived step, same rule as fn_admin_bootstrap: 1 = no category, 2 = category saved, 3 = finished.
create or replace function public.fn_onboarding_step(p_shop_id bigint)
returns int language sql stable set search_path = public as $$
  select case when cardinality(categories) = 0 then 1 when onboarding_step >= 3 then 3 else 2 end
    from t_shop_install where id = p_shop_id;
$$;

-- Saves 1..3 category codes. Also used by Settings later; the stored step only ever moves forward.
create or replace function public.fn_onboarding_set_categories(p_shop_id bigint, p_categories text[])
returns jsonb language plpgsql set search_path = public as $$
declare v_cats text[];
begin
  select array_agg(distinct c order by c) into v_cats from unnest(p_categories) c;
  if v_cats is null or cardinality(v_cats) < 1 or cardinality(v_cats) > 3 then
    return jsonb_build_object('error', 'invalid_categories');
  end if;
  if exists (select 1 from unnest(v_cats) c where c not in (select code from t_category)) then
    return jsonb_build_object('error', 'invalid_categories');
  end if;
  update t_shop_install
     set categories = v_cats, onboarding_step = greatest(onboarding_step, 1), updated_at = now()
   where id = p_shop_id;
  return jsonb_build_object('ok', true, 'step', fn_onboarding_step(p_shop_id));
end $$;

create or replace function public.fn_onboarding_complete(p_shop_id bigint)
returns jsonb language plpgsql set search_path = public as $$
begin
  update t_shop_install set onboarding_step = 3, updated_at = now() where id = p_shop_id;
  return jsonb_build_object('ok', true, 'step', fn_onboarding_step(p_shop_id));
end $$;

create or replace function public.fn_host_settings_get(p_shop_id bigint)
returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object(
    'offersEnabled', coalesce(h.offers_enabled, true),
    'allowSameCategory', coalesce(h.allow_same_category, false),
    'approvalMode', coalesce(h.approval_mode, 'auto'),
    'maxOffers', coalesce(h.max_offers, 5),
    'blockedCategories', coalesce((select jsonb_agg(b.category order by b.category)
                                     from t_host_category_block b where b.shop_id = s.id), '[]'::jsonb),
    'shopGid', s.shop_gid)
  from t_shop_install s left join t_host_settings h on h.shop_id = s.id
  where s.id = p_shop_id;
$$;

-- Partial update. Keys absent from p_patch keep their value. Input is validated by the admin
-- handler; this function re-checks what only the DB knows (category codes) and the ranges.
create or replace function public.fn_host_settings_put(p_shop_id bigint, p_patch jsonb)
returns jsonb language plpgsql set search_path = public as $$
declare v_cats text[];
begin
  if p_patch ? 'blockedCategories' then
    select coalesce(array_agg(distinct c), '{}') into v_cats from jsonb_array_elements_text(p_patch -> 'blockedCategories') c;
    if exists (select 1 from unnest(v_cats) c where c not in (select code from t_category)) then
      return jsonb_build_object('error', 'invalid_categories');
    end if;
  end if;
  if p_patch ? 'maxOffers' and not ((p_patch ->> 'maxOffers')::int between 1 and 5) then
    return jsonb_build_object('error', 'invalid_max_offers');
  end if;
  insert into t_host_settings (shop_id) values (p_shop_id) on conflict do nothing;
  update t_host_settings set
    offers_enabled      = case when p_patch ? 'offersEnabled' then (p_patch ->> 'offersEnabled')::boolean else offers_enabled end,
    allow_same_category = case when p_patch ? 'allowSameCategory' then (p_patch ->> 'allowSameCategory')::boolean else allow_same_category end,
    approval_mode       = case when p_patch ? 'approvalMode' then p_patch ->> 'approvalMode' else approval_mode end,
    max_offers          = case when p_patch ? 'maxOffers' then (p_patch ->> 'maxOffers')::smallint else max_offers end,
    updated_at = now()
   where shop_id = p_shop_id;
  if v_cats is not null then
    delete from t_host_category_block where shop_id = p_shop_id and category <> all (v_cats);
    insert into t_host_category_block (shop_id, category) select p_shop_id, unnest(v_cats) on conflict do nothing;
  end if;
  return fn_host_settings_get(p_shop_id);
end $$;

-- rule null removes the row (unblock / back to default).
create or replace function public.fn_host_brand_rule_set(p_shop_id bigint, p_brand_id bigint, p_rule text)
returns boolean language plpgsql set search_path = public as $$
begin
  if not exists (select 1 from t_partner_brand where id = p_brand_id) then return false; end if;
  if p_rule is null then
    delete from t_host_brand_rule where shop_id = p_shop_id and brand_id = p_brand_id;
  else
    insert into t_host_brand_rule (shop_id, brand_id, rule) values (p_shop_id, p_brand_id, p_rule)
    on conflict (shop_id, brand_id) do update set rule = excluded.rule, created_at = now();
  end if;
  return true;
end $$;

do $$ declare f text; begin
  foreach f in array array[
    'fn_host_context(bigint)', 'fn_offer_context(text)', 'fn_host_brand_context(bigint)', 'fn_categories()',
    'fn_onboarding_step(bigint)', 'fn_onboarding_set_categories(bigint, text[])', 'fn_onboarding_complete(bigint)',
    'fn_host_settings_get(bigint)', 'fn_host_settings_put(bigint, jsonb)',
    'fn_host_brand_rule_set(bigint, bigint, text)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

commit;
