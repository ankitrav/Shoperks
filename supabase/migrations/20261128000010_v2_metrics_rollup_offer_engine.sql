-- Shoperks v2 migration 010 (offer engine, WP5 + WP6 backend). Owner: builder B.
-- Copied unchanged (apart from this header) from v2/wp-offer-engine
-- supabase/migrations_v2_draft/010_metrics_rollup_offer_engine.sql into the final order by builder A.
-- Applies after 001..008. Ships in: Update 1. Do not apply to prod while v1 is in review.
-- Contents:
--   1. fn_offer_context(pid)      one-round-trip input for the pure selector (api/lib/selection.ts)
--   2. fn_record_serves            idempotent t_offer_serve insert
--   3. fn_api_ingest / fn_api_px / fn_api_track   public api writes with host attribution
--   4. fn_refresh_daily_metrics    replaces the 006 version (fixes listed below)
--   5. fn_metrics_rollup_tick      refreshes today, yesterday and any day whose late facts changed
--   6. fn_metrics_rows             rows for /metrics (host or advertiser view; shaped by api/lib/metrics.ts)
-- All functions are service-role only (revoked from anon/authenticated); RLS stays deny-all.

begin;

-- ---------------------------------------------------------------------------------------------
-- 1. Offer context
-- ---------------------------------------------------------------------------------------------
create or replace function public.fn_offer_context(p_pid text)
returns jsonb language plpgsql stable set search_path = public as $$
declare
  v_now    timestamptz := now();
  v_today  date := (now() at time zone 'utc')::date;
  v_order  record;
  v_host   record;
  v_dev    boolean := false;
  v_res    jsonb;
begin
  select public_id, store_identifier, order_identifier, payload
    into v_order from t_order_ingest_log where public_id = p_pid;
  if not found then
    return jsonb_build_object('now', v_now, 'order', null, 'host', null, 'candidates', '[]'::jsonb,
                              'rules', '{}'::jsonb, 'blockedCategories', '[]'::jsonb);
  end if;

  select * into v_host from t_shop_install where shop_domain = v_order.store_identifier;
  if found then
    -- is_dev_store is requested from builder A (CHANGES_offer-engine.md); tolerate its absence.
    v_dev := coalesce((to_jsonb(v_host) ->> 'is_dev_store')::boolean, false);
  end if;

  v_res := jsonb_build_object(
    'now', v_now,
    'order', jsonb_build_object(
       'pid', v_order.public_id, 'shop', v_order.store_identifier, 'orderId', v_order.order_identifier,
       'amount', case when coalesce(v_order.payload ->> 'amount', '') ~ '^[0-9]+(\.[0-9]+)?$'
                      and (v_order.payload ->> 'amount')::numeric > 0
                      then (v_order.payload ->> 'amount')::numeric end,
       'currency', nullif(v_order.payload ->> 'currency', '')),
    'host', case when v_host.id is null then null else jsonb_build_object(
       'id', v_host.id, 'domain', v_host.shop_domain, 'uninstalledAt', v_host.uninstalled_at,
       'categories', to_jsonb(coalesce(v_host.categories, '{}')), 'isDevStore', v_dev) end,
    'settings', (select jsonb_build_object('offersEnabled', s.offers_enabled, 'allowSameCategory', s.allow_same_category,
                         'approvalMode', s.approval_mode, 'maxOffers', s.max_offers)
                   from t_host_settings s where s.shop_id = v_host.id),
    'blockedCategories', coalesce((select jsonb_agg(category order by category) from t_host_category_block
                                    where shop_id = v_host.id), '[]'::jsonb),
    'rules', coalesce((select jsonb_object_agg(brand_id::text, rule) from t_host_brand_rule
                        where shop_id = v_host.id), '{}'::jsonb),
    'hostOrder', (select jsonb_build_object('totalPrice', h.total_price, 'currency', h.currency)
                    from t_host_order h where h.order_public_id = p_pid and h.shop_id = v_host.id),
    'claimed', (select jsonb_build_object('dealId', a.deal_id, 'code', a.code, 'title', d.title,
                         'brand', jsonb_build_object('name', b.name, 'website', b.website), 'validTill', d.valid_till)
                  from t_coupon_allocation a join t_partner_deal d on d.id = a.deal_id
                  join t_partner_brand b on b.id = d.brand_id
                 where a.order_public_id = p_pid limit 1),
    'candidates', '[]'::jsonb);

  if v_host.id is null or v_host.uninstalled_at is not null then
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

-- ---------------------------------------------------------------------------------------------
-- 2. Serve log (idempotent: same pid + deal keeps its first row and position)
-- ---------------------------------------------------------------------------------------------
create or replace function public.fn_record_serves(p_pid text, p_host_shop_id bigint, p_deal_ids bigint[])
returns int language sql set search_path = public as $$
  with ins as (
    insert into t_offer_serve (order_public_id, deal_id, host_shop_id, position)
    select p_pid, x.deal_id, p_host_shop_id, x.pos::smallint
      from unnest(p_deal_ids) with ordinality as x(deal_id, pos)
    on conflict (order_public_id, deal_id) do nothing
    returning 1)
  select count(*)::int from ins;
$$;

-- ---------------------------------------------------------------------------------------------
-- 3. Public api writes
-- ---------------------------------------------------------------------------------------------
-- Ingest: idempotent per pid. A later call that knows the amount fills it in (px ingests first without it).
-- Keeps the v1 t_partner_order row for brand stores (only when the amount is known).
create or replace function public.fn_api_ingest(p_pid text, p_store_type text, p_shop text, p_order text,
                                                p_amount numeric, p_currency text, p_coupon text)
returns jsonb language plpgsql set search_path = public as $$
declare v_host bigint; v_brand bigint;
begin
  insert into t_order_ingest_log (public_id, store_type, order_identifier, store_identifier, payload)
  values (p_pid, p_store_type::store_type, p_order, p_shop,
          jsonb_build_object('storeType', p_store_type, 'shopDomain', p_shop, 'orderIdentifier', p_order,
                             'amount', p_amount, 'currency', p_currency, 'couponCode', p_coupon))
  on conflict (public_id) do nothing;
  if p_amount is not null then
    update t_order_ingest_log
       set payload = payload || jsonb_build_object('amount', p_amount, 'currency', p_currency)
     where public_id = p_pid and coalesce(payload ->> 'amount', '') = '';
  end if;

  -- v2: unlike v1, a public ingest no longer creates t_shop_install rows (anyone could invent hosts).
  -- Rows come from install/bootstrap (admin fn); existing v1 rows are kept.
  select id into v_host from t_shop_install where shop_domain = p_shop;

  select id into v_brand from t_partner_brand where store_type = p_store_type::store_type and store_identifier = p_shop;
  if v_brand is not null and p_amount is not null then
    insert into t_partner_order (public_id, order_identifier, brand_id, amount, currency, coupon_code)
    values (p_pid, p_order, v_brand, round(p_amount)::bigint, coalesce(p_currency, 'INR'), p_coupon)
    on conflict (public_id) do nothing;
    update t_order_ingest_log set status = 'processed' where public_id = p_pid;
  end if;
  return jsonb_build_object('pid', p_pid, 'hostShopId', v_host);
end $$;

-- px: p_order null = checkout editor preview ping (sets block_seen_at only).
-- Real order: ingest without amount, one impression per order (advisory lock makes it race-safe).
create or replace function public.fn_api_px(p_shop text, p_order text, p_pid text)
returns jsonb language plpgsql set search_path = public as $$
declare v_host bigint; v_new boolean := false;
begin
  if p_order is null or p_order = '' or p_order = '0' or p_pid is null then
    update t_shop_install set block_seen_at = coalesce(block_seen_at, now()), updated_at = now()
     where shop_domain = p_shop and uninstalled_at is null and block_seen_at is null;
    return jsonb_build_object('preview', true);
  end if;
  perform fn_api_ingest(p_pid, 'shopify', p_shop, p_order, null, null, null);
  select id into v_host from t_shop_install where shop_domain = p_shop;
  perform pg_advisory_xact_lock(hashtext('px:' || p_pid));
  if not exists (select 1 from t_event_log where event_type = 'impression' and order_public_id = p_pid) then
    insert into t_event_log (event_type, order_public_id, host_shop_id) values ('impression', p_pid, v_host);
    v_new := true;
  end if;
  update t_shop_install set block_seen_at = now(), updated_at = now()
   where id = v_host and block_seen_at is null and uninstalled_at is null;
  return jsonb_build_object('preview', false, 'impression', v_new, 'hostShopId', v_host);
end $$;

create or replace function public.fn_api_track(p_event text, p_pid text, p_brand_id bigint, p_deal_id bigint, p_metadata jsonb)
returns void language plpgsql set search_path = public as $$
declare v_host bigint;
begin
  if p_pid is not null then
    select s.id into v_host from t_order_ingest_log l join t_shop_install s on s.shop_domain = l.store_identifier
     where l.public_id = p_pid;
  end if;
  insert into t_event_log (event_type, brand_id, deal_id, order_public_id, metadata, host_shop_id)
  values (p_event::event_type, p_brand_id, p_deal_id, p_pid, coalesce(p_metadata, '{}'::jsonb), v_host);
  if p_event = 'click' and p_pid is not null then
    update t_partner_order set is_clicked = true, updated_at = now() where public_id = p_pid;
  end if;
end $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Daily metrics rollup (replaces 006). Changes vs 006:
--    a. 006 does not compile ("::date day" needs "as day").
--    b. Impressions and clicks count an order once ever (its FIRST event), not once per day, so a
--       portal reload on a later day does not inflate clicks (SCOPE 8: "distinct orders").
--    c. Date bounds are explicit UTC instants (006 compared timestamptz with date, which uses the
--       session time zone).
-- ---------------------------------------------------------------------------------------------
create or replace function public.fn_refresh_daily_metrics(p_from date, p_to date)
returns void language sql set search_path = public as $$
  delete from t_daily_metrics where day between p_from and p_to;
  insert into t_daily_metrics (day, host_shop_id, brand_id, deal_id, impressions, clicks, serves, claims,
                               verified_claims, redemptions, reversals, redeemed_gmv, host_earnings, advertiser_spend)
  select day, host_shop_id, brand_id, deal_id,
         sum(impressions), sum(clicks), sum(serves), sum(claims), sum(verified_claims),
         sum(redemptions), sum(reversals), sum(gmv), sum(earn), sum(spend)
  from (
    select (e.created_at at time zone 'utc')::date as day, e.host_shop_id, 0::bigint as brand_id, 0::bigint as deal_id,
           count(distinct e.order_public_id) filter (where e.event_type = 'impression') as impressions,
           count(distinct e.order_public_id) filter (where e.event_type = 'portal_view') as clicks,
           0 as serves, 0 as claims, 0 as verified_claims, 0 as redemptions, 0 as reversals,
           0::numeric as gmv, 0::numeric as earn, 0::numeric as spend
      from t_event_log e
     where e.host_shop_id is not null and e.order_public_id is not null
       and e.event_type in ('impression', 'portal_view')
       and e.created_at >= (p_from::timestamp at time zone 'utc')
       and e.created_at <  ((p_to + 1)::timestamp at time zone 'utc')
       and not exists (select 1 from t_event_log p
                        where p.order_public_id = e.order_public_id and p.event_type = e.event_type
                          and (p.created_at < e.created_at or (p.created_at = e.created_at and p.id < e.id)))
     group by 1, 2
    union all
    select (s.served_at at time zone 'utc')::date, s.host_shop_id, d.brand_id, s.deal_id,
           0, 0, count(*), 0, 0, 0, 0, 0, 0, 0
      from t_offer_serve s join t_partner_deal d on d.id = s.deal_id
     where s.served_at >= (p_from::timestamp at time zone 'utc') and s.served_at < ((p_to + 1)::timestamp at time zone 'utc')
     group by 1, 2, 3, 4
    union all
    select (a.allocated_at at time zone 'utc')::date, a.host_shop_id, d.brand_id, a.deal_id,
           0, 0, 0, count(*), count(*) filter (where a.verified_at is not null), 0, 0, 0, 0, 0
      from t_coupon_allocation a join t_partner_deal d on d.id = a.deal_id
     where a.host_shop_id is not null
       and a.allocated_at >= (p_from::timestamp at time zone 'utc') and a.allocated_at < ((p_to + 1)::timestamp at time zone 'utc')
     group by 1, 2, 3, 4
    union all
    select (r.order_created_at at time zone 'utc')::date, coalesce(r.host_shop_id, 0), d.brand_id, r.deal_id,
           0, 0, 0, 0, 0,
           count(*) filter (where r.status = 'confirmed'),
           count(*) filter (where r.status = 'reversed'),
           coalesce(sum(r.order_total) filter (where r.status = 'confirmed'), 0), 0, 0
      from t_redemption r join t_partner_deal d on d.id = r.deal_id
     where r.order_created_at >= (p_from::timestamp at time zone 'utc') and r.order_created_at < ((p_to + 1)::timestamp at time zone 'utc')
     group by 1, 2, 3, 4
  ) u
  group by 1, 2, 3, 4;
  -- host_earnings / advertiser_spend are filled from t_ledger_entry in Update 3 (WP12/WP13).
$$;

-- ---------------------------------------------------------------------------------------------
-- 5. Rollup tick (cron every 10 min). Late facts land on old days: a claim verified hours later,
--    a redemption confirmed or reversed weeks after its order date. 006's "today and yesterday"
--    schedule never revisits those days; this tick also refreshes every day touched since the
--    last tick (with a 30 min overlap).
-- ---------------------------------------------------------------------------------------------
create table if not exists public.t_metrics_rollup_state (
  id          smallint primary key default 1 check (id = 1),
  last_run_at timestamptz not null default '-infinity'
);
alter table public.t_metrics_rollup_state enable row level security;

create or replace function public.fn_metrics_rollup_tick()
returns int language plpgsql set search_path = public as $$
declare
  v_since timestamptz;
  v_start timestamptz := now();
  v_today date := (now() at time zone 'utc')::date;
  v_day   date;
  n       int := 0;
begin
  insert into t_metrics_rollup_state (id) values (1) on conflict (id) do nothing;
  select last_run_at into v_since from t_metrics_rollup_state where id = 1 for update;
  v_since := greatest(v_since, now() - interval '35 days') - interval '30 minutes';
  for v_day in
    select d from (
      select v_today as d union select v_today - 1
      union select (a.allocated_at at time zone 'utc')::date from t_coupon_allocation a where a.verified_at >= v_since
      union select (r.order_created_at at time zone 'utc')::date from t_redemption r
             where r.created_at >= v_since or r.confirmed_at >= v_since or r.reversed_at >= v_since
    ) x where d is not null order by d
  loop
    perform fn_refresh_daily_metrics(v_day, v_day);
    n := n + 1;
  end loop;
  update t_metrics_rollup_state set last_run_at = v_start where id = 1;
  return n;
end $$;

-- ---------------------------------------------------------------------------------------------
-- 6. /metrics rows. Host view: host_shop_id = p_shop_id (per brand / deal of brands shown on its store).
--    Advertiser view: brand_id = brand of p_shop_id, aggregated across hosts (no host ids returned).
-- ---------------------------------------------------------------------------------------------
create or replace function public.fn_metrics_rows(p_role text, p_shop_id bigint, p_from date, p_to date, p_group_by text)
returns table(key text, label text, impressions bigint, clicks bigint, serves bigint, claims bigint,
              verified_claims bigint, redemptions bigint, reversals bigint, redeemed_gmv numeric,
              host_earnings numeric, advertiser_spend numeric)
language plpgsql stable set search_path = public as $$
declare v_brand bigint;
begin
  if p_role not in ('host', 'advertiser') or p_group_by not in ('day', 'brand', 'deal') then
    raise exception 'invalid role or groupBy';
  end if;
  if p_role = 'advertiser' then
    select id into v_brand from t_partner_brand where shop_id = p_shop_id;
    if v_brand is null then return; end if;
  end if;
  return query
  with f as (
    select m.* from t_daily_metrics m
     where m.day between p_from and p_to
       and ((p_role = 'host' and m.host_shop_id = p_shop_id) or (p_role = 'advertiser' and m.brand_id = v_brand))
  )
  select case p_group_by when 'day' then f.day::text when 'brand' then f.brand_id::text else f.deal_id::text end,
         case p_group_by when 'brand' then max(b.name) when 'deal' then max(d.title) else null end,
         sum(f.impressions)::bigint, sum(f.clicks)::bigint, sum(f.serves)::bigint, sum(f.claims)::bigint,
         sum(f.verified_claims)::bigint, sum(f.redemptions)::bigint, sum(f.reversals)::bigint,
         sum(f.redeemed_gmv), sum(f.host_earnings), sum(f.advertiser_spend)
    from f
    left join t_partner_brand b on b.id = f.brand_id
    left join t_partner_deal d on d.id = f.deal_id
   group by 1
   order by 1;
end $$;

do $$ declare f text; begin
  foreach f in array array[
    'fn_offer_context(text)', 'fn_record_serves(text, bigint, bigint[])',
    'fn_api_ingest(text, text, text, text, numeric, text, text)', 'fn_api_px(text, text, text)',
    'fn_api_track(text, text, bigint, bigint, jsonb)', 'fn_refresh_daily_metrics(date, date)',
    'fn_metrics_rollup_tick()', 'fn_metrics_rows(text, bigint, date, date, text)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
  end loop;
end $$;

-- Cron: replace the 007 schedule (same job name, cron.schedule upserts) when pg_cron is installed.
do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('shoperks_metrics_rollup', '*/10 * * * *', 'select public.fn_metrics_rollup_tick()');
  end if;
end $$;

commit;
