-- Shoperks v2 Update 2 migration 019: targeting layer 1 data (category complementarity, discount guidance) and
-- the U2 selector input (fn_host_context_u2), used by /offers, /claim and /host/brands. Owner: WP17.
-- Applies after 001..018. Not applied anywhere yet. See docs/v2/SCOPE_U2.md section 4 and docs/v2/TARGETING.md.
--
-- Nothing here is learned from data. The affinity table is hand-written by the founder and edited in the
-- Supabase dashboard; discount guidance holds static public benchmarks with a mandatory source.
--
-- Order independence: this file reads columns and functions that 014 (validity_days, fn_legal_active),
-- 015 (fn_current_cohort, t_issued_code.cohort_id, t_coupon_allocation.expires_at) and 016 (lift_test,
-- lift_control_bp, t_offer_serve.arm) add. It detects them at run time (to_jsonb(row) ->> col, to_regprocedure
-- + EXECUTE), so it applies and works with or without those files; once they are applied the U2 values flow
-- through with no change here. Re-applying is a no-op.

begin;

-- B1. Directional complementarity: a buyer who just bought from a `host_category` store is likely to want
-- `brand_category`. Weight 1..3 (0 = no boost; delete the row instead). Same category is never a boost
-- (same-category brands are a competitor case, SCOPE 7.1; the CHECK makes such a row impossible).
create table if not exists public.t_category_affinity (
  host_category   text not null references public.t_category(code),
  brand_category  text not null references public.t_category(code),
  weight          smallint not null check (weight between 1 and 3),
  note            text not null default '',
  updated_at      timestamptz not null default now(),
  primary key (host_category, brand_category),
  check (host_category <> brand_category)
);
alter table public.t_category_affinity enable row level security;

create or replace function public.fn_category_affinity_touch() returns trigger
language plpgsql set search_path = public as $$
begin new.updated_at := now(); return new; end $$;
drop trigger if exists trg_category_affinity_touch on public.t_category_affinity;
create trigger trg_category_affinity_touch before update on public.t_category_affinity
  for each row execute function public.fn_category_affinity_touch();
revoke all on function public.fn_category_affinity_touch() from public, anon, authenticated;

-- Seed (77 hand-written rows) only into an EMPTY table, so a founder's deletions and edits survive a
-- re-apply. Edit in the dashboard; see docs/v2/TARGETING.md.
insert into public.t_category_affinity (host_category, brand_category, weight)
select v.h, v.b, v.w from (values
  ('fashion_apparel','footwear',3), ('fashion_apparel','bags_luggage',3), ('fashion_apparel','jewelry_watches',2),
  ('fashion_apparel','eyewear',2), ('fashion_apparel','fragrance',2), ('fashion_apparel','grooming_personal_care',1),
  ('fashion_apparel','beauty_makeup',1),
  ('footwear','fashion_apparel',3), ('footwear','bags_luggage',2), ('footwear','fitness_sports',2),
  ('jewelry_watches','fashion_apparel',2), ('jewelry_watches','fragrance',2), ('jewelry_watches','bags_luggage',2),
  ('jewelry_watches','gifts',1),
  ('bags_luggage','fashion_apparel',2), ('bags_luggage','footwear',2), ('bags_luggage','eyewear',1),
  ('eyewear','fashion_apparel',2), ('eyewear','footwear',1),
  ('beauty_skincare','haircare',3), ('beauty_skincare','fragrance',2), ('beauty_skincare','grooming_personal_care',2),
  ('beauty_skincare','wellness_ayurveda',2), ('beauty_skincare','beauty_makeup',2),
  ('beauty_makeup','beauty_skincare',3), ('beauty_makeup','haircare',2), ('beauty_makeup','fragrance',2),
  ('beauty_makeup','jewelry_watches',1),
  ('haircare','beauty_skincare',3), ('haircare','grooming_personal_care',2),
  ('fragrance','beauty_skincare',2), ('fragrance','jewelry_watches',2), ('fragrance','fashion_apparel',1),
  ('grooming_personal_care','fragrance',2), ('grooming_personal_care','haircare',2),
  ('grooming_personal_care','fashion_apparel',1), ('grooming_personal_care','fitness_sports',1),
  ('health_supplements','fitness_sports',3), ('health_supplements','food_snacks',2),
  ('health_supplements','wellness_ayurveda',2), ('health_supplements','beverages',1),
  ('wellness_ayurveda','beauty_skincare',2), ('wellness_ayurveda','health_supplements',2), ('wellness_ayurveda','beverages',2),
  ('fitness_sports','health_supplements',3), ('fitness_sports','footwear',3), ('fitness_sports','beverages',1),
  ('food_snacks','beverages',3), ('food_snacks','kitchen_dining',2), ('food_snacks','health_supplements',1),
  ('beverages','food_snacks',3), ('beverages','kitchen_dining',2),
  ('home_decor','furniture',3), ('home_decor','kitchen_dining',2), ('home_decor','art_crafts',2),
  ('kitchen_dining','food_snacks',2), ('kitchen_dining','beverages',2), ('kitchen_dining','home_decor',2),
  ('furniture','home_decor',3), ('furniture','kitchen_dining',1),
  ('electronics','mobile_accessories',3), ('mobile_accessories','electronics',2),
  ('baby_kids','toys_games',3), ('baby_kids','books_stationery',2),
  ('toys_games','baby_kids',3), ('toys_games','books_stationery',2), ('toys_games','art_crafts',2),
  ('pets','home_decor',1),
  ('books_stationery','art_crafts',2), ('books_stationery','toys_games',1), ('books_stationery','beverages',1),
  ('art_crafts','books_stationery',2), ('art_crafts','home_decor',2),
  ('gifts','jewelry_watches',2), ('gifts','fragrance',2), ('gifts','home_decor',2), ('gifts','food_snacks',1)
) as v(h, b, w)
where not exists (select 1 from public.t_category_affinity);

-- B3. Discount-depth guidance shown on the offer form. Static PUBLIC benchmarks only, each with a source.
-- Never computed from Shoperks, Shopify or merchant data (API Terms 2.3.24 / 6.2.8). Ships empty: the
-- founder adds rows from cited sources; with no row the form shows the generic text in SCOPE_U2 4.3.
create table if not exists public.t_discount_guidance (
  id            bigint generated always as identity primary key,
  category      text references public.t_category(code),   -- null = all categories
  unit          text not null check (unit in ('percent','amount_inr')),
  typical_min   numeric(10,2) not null check (typical_min >= 0),
  typical_max   numeric(10,2) not null,
  source_name   text not null check (length(source_name) between 3 and 200),
  source_url    text not null check (source_url ~ '^https://'),
  as_of         date not null,
  note          text not null default '',
  check (typical_max >= typical_min)
);
alter table public.t_discount_guidance enable row level security;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 't_discount_guidance_percent_max') then
    alter table public.t_discount_guidance
      add constraint t_discount_guidance_percent_max check (unit <> 'percent' or typical_max <= 100);
  end if;
end $$;

-- Rows for the offer form (GET /api/admin/advertiser/guidance, WP8): the brand's categories plus the
-- all-category rows, most specific first. Only rows with a source exist (NOT NULL + https CHECK).
create or replace function public.fn_discount_guidance(p_categories text[])
returns jsonb language sql stable set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'category', g.category, 'unit', g.unit, 'typicalMin', g.typical_min, 'typicalMax', g.typical_max,
           'sourceName', g.source_name, 'sourceUrl', g.source_url, 'asOf', g.as_of, 'note', g.note)
         order by (g.category is null), g.category, g.unit, g.id), '[]'::jsonb)
    from t_discount_guidance g
   where g.category is null or g.category = any (coalesce(p_categories, '{}'::text[]));
$$;

-- U2 selector input: the U1 context (fn_host_context, 011) plus targeting data, flags and per-deal U2 fields.
-- Additive: U1 keys keep their meaning; selection.ts treats every new key as optional.
create or replace function public.fn_host_context_u2(p_host_id bigint)
returns jsonb language plpgsql stable set search_path = public as $$
declare
  v         jsonb;
  v_cats    text[];
  v_scopes  text;
  v_ids     bigint[];
  v_extra   jsonb := '{}'::jsonb;   -- dealId -> U2 deal fields
  v_cohort  jsonb := '{}'::jsonb;   -- dealId -> {validTill, availableCodes} of the current cohort (015)
  v_consent jsonb := '{}'::jsonb;   -- brandId -> learning consent active (014)
begin
  v := fn_host_context(p_host_id);
  select categories, granted_scopes into v_cats, v_scopes from t_shop_install where id = p_host_id;
  v := v || jsonb_build_object(
    -- brand_category -> max weight over the host's categories; selection.ts takes the max over the brand's.
    'affinity', coalesce((select jsonb_object_agg(a.brand_category, a.w)
                            from (select brand_category, max(weight) w from t_category_affinity
                                   where host_category = any (coalesce(v_cats, '{}'::text[])) group by 1) a), '{}'::jsonb),
    'config',   coalesce((select jsonb_object_agg(key, value) from t_targeting_config), '{}'::jsonb),
    'flags',    coalesce((select jsonb_object_agg(key, enabled) from t_feature_flag), '{}'::jsonb));
  -- Unique codes need a webhook-verified host order, which needs read_orders (or write_orders) on the HOST.
  if jsonb_typeof(v -> 'host') = 'object' then
    v := jsonb_set(v, '{host,canVerifyOrders}', to_jsonb(
           (',' || replace(coalesce(v_scopes, ''), ' ', '') || ',') ~ ',(read|write)_orders,'));
  end if;
  select array_agg((c ->> 'dealId')::bigint) into v_ids from jsonb_array_elements(coalesce(v -> 'candidates', '[]'::jsonb)) c;
  if v_ids is null then
    return v;
  end if;

  select coalesce(jsonb_object_agg(d.id::text, jsonb_build_object(
           'redeemMinSubtotal', coalesce(d.redeem_min_subtotal, 0),
           'discountType', d.discount_type, 'discountValue', d.discount_value,
           'validityDays', (to_jsonb(d) ->> 'validity_days')::int,
           'liftTest', coalesce((to_jsonb(d) ->> 'lift_test')::boolean, false),
           'liftControlBp', coalesce((to_jsonb(d) ->> 'lift_control_bp')::int, 0))), '{}'::jsonb)
    into v_extra from t_partner_deal d where d.id = any (v_ids);

  -- Unique codes: expiry and stock come from the CURRENT cohort (validTill null = no live cohort -> no_codes).
  if to_regprocedure('public.fn_current_cohort(bigint)') is not null then
    execute $q$
      select coalesce(jsonb_object_agg(d.id::text, jsonb_build_object(
               'validTill', coh.code_expires_at,
               'availableCodes', coalesce((select count(*) from t_issued_code ic
                                            where ic.cohort_id = coh.id and ic.status = 'available'), 0))), '{}'::jsonb)
        from t_partner_deal d cross join lateral fn_current_cohort(d.id) coh
       where d.id = any ($1) and d.code_mode = 'unique'$q$
      into v_cohort using v_ids;
  end if;

  -- Advertiser learning consent (read only by the per-brand redemption term, WP20).
  if to_regprocedure('public.fn_legal_active(bigint,text,text)') is not null then
    execute $q$
      select coalesce(jsonb_object_agg(b.id::text, fn_legal_active(b.shop_id, 'advertiser_learning_consent', null)), '{}'::jsonb)
        from t_partner_brand b
       where b.shop_id is not null and b.id in (select brand_id from t_partner_deal where id = any ($1))$q$
      into v_consent using v_ids;
  end if;

  return jsonb_set(v, '{candidates}', (
    select coalesce(jsonb_agg(
             c || coalesce(v_extra -> (c ->> 'dealId'), '{}'::jsonb) || coalesce(v_cohort -> (c ->> 'dealId'), '{}'::jsonb)
               || jsonb_build_object('brand', (c -> 'brand') || jsonb_build_object(
                    'learningConsent', coalesce((v_consent ->> (c -> 'brand' ->> 'id'))::boolean, false)))
             order by x.ord), '[]'::jsonb)
      from jsonb_array_elements(v -> 'candidates') with ordinality x(c, ord)));
end $$;

-- /offers and /claim input (012 version, now on fn_host_context_u2). hostOrder is webhook-verified (004).
create or replace function public.fn_offer_context(p_pid text)
returns jsonb language plpgsql stable set search_path = public as $$
declare
  v_order  record;
  v_host   bigint;
  v_cur    text;
  v_res    jsonb;
begin
  select public_id, store_identifier, order_identifier, payload
    into v_order from t_order_ingest_log where public_id = p_pid;
  if not found then
    return jsonb_build_object('now', now(), 'order', null, 'host', null, 'candidates', '[]'::jsonb,
                              'rules', '{}'::jsonb, 'blockedCategories', '[]'::jsonb);
  end if;
  select id, upper(nullif(currency, '')) into v_host, v_cur from t_shop_install where shop_domain = v_order.store_identifier;
  v_res := fn_host_context_u2(v_host);
  return v_res || jsonb_build_object(
    'order', jsonb_build_object(
       'pid', v_order.public_id, 'shop', v_order.store_identifier, 'orderId', v_order.order_identifier,
       'amount', case when coalesce(v_order.payload ->> 'amount', '') ~ '^[0-9]+(\.[0-9]+)?$'
                      and (v_order.payload ->> 'amount')::numeric > 0
                      then (v_order.payload ->> 'amount')::numeric end,
       -- An order is in the shop's currency unless it said otherwise (same assumption as /host/brands).
       'currency', coalesce(upper(nullif(v_order.payload ->> 'currency', '')), v_cur)),
    'hostOrder', (select jsonb_build_object('totalPrice', h.total_price, 'currency', upper(h.currency), 'verified', true)
                    from t_host_order h where h.order_public_id = p_pid and h.shop_id = v_host),
    -- Arms already recorded for this order (lift test, 016): reused so an order never switches arm.
    'serveArms', coalesce((select jsonb_object_agg(s.deal_id::text, to_jsonb(s) ->> 'arm') from t_offer_serve s
                            where s.order_public_id = p_pid and to_jsonb(s) ? 'arm'), '{}'::jsonb),
    -- No code here: /offers is reachable by anyone who can guess a pid. The code is only returned
    -- through /claim to the same contact (fn_claim_offer, fn_claim_reveal).
    'claimed', (select jsonb_build_object('dealId', a.deal_id, 'title', d.title,
                         'brand', jsonb_build_object('name', b.name, 'website', b.website),
                         'validTill', coalesce((to_jsonb(a) ->> 'expires_at')::timestamptz, d.valid_till))
                  from t_coupon_allocation a join t_partner_deal d on d.id = a.deal_id
                  join t_partner_brand b on b.id = d.brand_id
                 where a.order_public_id = p_pid limit 1));
end $$;

-- /host/brands input (011 version on fn_host_context_u2): shop currency, amount unknown.
create or replace function public.fn_host_brand_context(p_shop_id bigint)
returns jsonb language plpgsql stable set search_path = public as $$
declare v_res jsonb; v_shop record;
begin
  select shop_domain, currency into v_shop from t_shop_install where id = p_shop_id;
  v_res := fn_host_context_u2(p_shop_id);
  return v_res || jsonb_build_object(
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

revoke all on function public.fn_host_context_u2(bigint) from public, anon, authenticated;
revoke all on function public.fn_offer_context(text) from public, anon, authenticated;
revoke all on function public.fn_host_brand_context(bigint) from public, anon, authenticated;
revoke all on function public.fn_discount_guidance(text[]) from public, anon, authenticated;
grant execute on function public.fn_host_context_u2(bigint) to service_role;
grant execute on function public.fn_offer_context(text) to service_role;
grant execute on function public.fn_host_brand_context(bigint) to service_role;
grant execute on function public.fn_discount_guidance(text[]) to service_role;

commit;
