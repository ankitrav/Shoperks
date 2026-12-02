-- Shoperks v2 Update 2 migration 020: advertiser analytics (WP11). Applies after 019. Not applied anywhere yet.
-- See docs/v2/SCOPE_U2.md 3.6 and 11, SCOPE.md 8, docs/v2/CHANGES_wp11.md.
--
--   1. t_daily_metrics: four more counters (auto-apply shop clicks, claims that expired, of which unused,
--      redemptions after a reminder). 016 added shop_clicks, attributed_orders, reminders_sent.
--   2. fn_refresh_daily_metrics (replaces 010): also fills every U2 column from t_offer_serve, t_event_log
--      shop_click, t_attributed_order, t_email_outbox, claims and redemptions. Still delete + insert per day,
--      so running it twice gives the same rows (exactly once).
--   3. fn_metrics_rollup_tick (replaces 010): also re-rolls the days touched by late facts of the new sources
--      (attributed orders confirmed or reversed later, reminders, codes that expired since the last tick,
--      redemptions that change "expired unused" or "used after a reminder" on an older day).
--   4. fn_metrics_rows_v2: rows for /metrics with the new columns, an optional offer filter and, for
--      advertisers only, a breakdown by host category (never a host id, name or domain; small groups merged).
--      fn_metrics_rows (010) stays as it is (its return type cannot change in place).
--   5. fn_redeem_days: median days from claim to use, by claim date cohort (advertiser view).
--   6. fn_metrics_advertiser_on: the /metrics?role=advertiser gate.
--   7. fn_internal_metrics: founder-only numbers (reminder skips, unsubscribe rate, learning consent rate).
-- All functions are service-role only; RLS stays deny-all. Re-applying the whole ordered set is a no-op.

begin;

-- ---------------------------------------------------------------------------------------------
-- 1. Columns
-- ---------------------------------------------------------------------------------------------
alter table public.t_daily_metrics
  add column if not exists shop_clicks_auto         int not null default 0,   -- shop clicks with mode = auto
  add column if not exists expired_claims           int not null default 0,   -- claims whose code expired that day
  add column if not exists expired_unused           int not null default 0,   -- ... without a confirmed redemption
  add column if not exists redeemed_after_reminder  int not null default 0;   -- by reminder send day

create index if not exists idx_attr_updated on public.t_attributed_order (updated_at);
create index if not exists idx_outbox_sent on public.t_email_outbox (sent_at) where status = 'sent';
create index if not exists idx_alloc_expires on public.t_coupon_allocation (expires_at) where expires_at is not null;
create index if not exists idx_event_shop_click on public.t_event_log (order_public_id, deal_id, created_at)
  where event_type = 'shop_click';

-- ---------------------------------------------------------------------------------------------
-- 2. Rollup. One row per (UTC day, host, brand, deal). Definitions (SCOPE 8, SCOPE_U2 11):
--    shop_clicks             distinct (order, offer) pairs with a shop_click, on the day of the FIRST click, and
--                            only for pairs that were really served (t_offer_serve), so /track noise never counts
--    shop_clicks_auto        the same pairs whose first click had metadata.mode = 'auto'
--    attributed_orders       t_attributed_order rows with status confirmed, by order day; host = the serve's host
--    reminders_sent          t_email_outbox rows sent, by send day
--    redeemed_after_reminder confirmed redemptions of a reminded claim, order after the send and before expiry,
--                            counted on the reminder's send day (same rows as reminders_sent, so the ratio is fair)
--    expired_claims          claims whose expiry (claim expires_at, else the deal valid_till) passed, by expiry day
--    expired_unused          of those, claims without a confirmed redemption
-- ---------------------------------------------------------------------------------------------
create or replace function public.fn_refresh_daily_metrics(p_from date, p_to date)
returns void language sql set search_path = public as $$
  delete from t_daily_metrics where day between p_from and p_to;
  insert into t_daily_metrics (day, host_shop_id, brand_id, deal_id, impressions, clicks, serves, claims,
                               verified_claims, redemptions, reversals, redeemed_gmv, host_earnings, advertiser_spend,
                               shop_clicks, shop_clicks_auto, attributed_orders, reminders_sent, redeemed_after_reminder,
                               expired_claims, expired_unused)
  select day, host_shop_id, brand_id, deal_id,
         sum(impressions), sum(clicks), sum(serves), sum(claims), sum(verified_claims),
         sum(redemptions), sum(reversals), sum(gmv), 0, 0,
         sum(shop_clicks), sum(shop_auto), sum(attributed), sum(reminders), sum(after_reminder),
         sum(expired), sum(expired_unused)
  from (
    -- impressions and clicks (host level, brand 0 / deal 0): unchanged from 010
    select (e.created_at at time zone 'utc')::date as day, e.host_shop_id, 0::bigint as brand_id, 0::bigint as deal_id,
           count(distinct e.order_public_id) filter (where e.event_type = 'impression') as impressions,
           count(distinct e.order_public_id) filter (where e.event_type = 'portal_view') as clicks,
           0 as serves, 0 as claims, 0 as verified_claims, 0 as redemptions, 0 as reversals, 0::numeric as gmv,
           0 as shop_clicks, 0 as shop_auto, 0 as attributed, 0 as reminders, 0 as after_reminder,
           0 as expired, 0 as expired_unused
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
    -- serves
    select (s.served_at at time zone 'utc')::date, s.host_shop_id, d.brand_id, s.deal_id,
           0, 0, count(*), 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
      from t_offer_serve s join t_partner_deal d on d.id = s.deal_id
     where s.served_at >= (p_from::timestamp at time zone 'utc') and s.served_at < ((p_to + 1)::timestamp at time zone 'utc')
     group by 1, 2, 3, 4
    union all
    -- claims, verified claims (by claim day)
    select (a.allocated_at at time zone 'utc')::date, a.host_shop_id, d.brand_id, a.deal_id,
           0, 0, 0, count(*), count(*) filter (where a.verified_at is not null), 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
      from t_coupon_allocation a join t_partner_deal d on d.id = a.deal_id
     where a.host_shop_id is not null
       and a.allocated_at >= (p_from::timestamp at time zone 'utc') and a.allocated_at < ((p_to + 1)::timestamp at time zone 'utc')
     group by 1, 2, 3, 4
    union all
    -- redemptions, reversals, redeemed GMV (by advertiser order day)
    select (r.order_created_at at time zone 'utc')::date, coalesce(r.host_shop_id, 0), d.brand_id, r.deal_id,
           0, 0, 0, 0, 0,
           count(*) filter (where r.status = 'confirmed'),
           count(*) filter (where r.status = 'reversed'),
           coalesce(sum(r.order_total) filter (where r.status = 'confirmed'), 0), 0, 0, 0, 0, 0, 0, 0
      from t_redemption r join t_partner_deal d on d.id = r.deal_id
     where r.order_created_at >= (p_from::timestamp at time zone 'utc') and r.order_created_at < ((p_to + 1)::timestamp at time zone 'utc')
     group by 1, 2, 3, 4
    union all
    -- shop clicks: first click per served (order, offer) pair
    select (c.created_at at time zone 'utc')::date, s.host_shop_id, d.brand_id, c.deal_id,
           0, 0, 0, 0, 0, 0, 0, 0, count(*), count(*) filter (where c.mode = 'auto'), 0, 0, 0, 0, 0
      from (select distinct on (e.order_public_id, e.deal_id) e.order_public_id, e.deal_id, e.created_at,
                   e.metadata ->> 'mode' as mode
              from t_event_log e
             where e.event_type = 'shop_click' and e.order_public_id is not null and e.deal_id is not null
             order by e.order_public_id, e.deal_id, e.created_at, e.id) c
      join t_offer_serve s on s.order_public_id = c.order_public_id and s.deal_id = c.deal_id
      join t_partner_deal d on d.id = c.deal_id
     where c.created_at >= (p_from::timestamp at time zone 'utc') and c.created_at < ((p_to + 1)::timestamp at time zone 'utc')
     group by 1, 2, 3, 4
    union all
    -- attributed advertiser orders (token and/or code), confirmed, by order day
    select (t.order_created_at at time zone 'utc')::date, coalesce(s.host_shop_id, 0), d.brand_id, t.deal_id,
           0, 0, 0, 0, 0, 0, 0, 0, 0, 0, count(*), 0, 0, 0, 0
      from t_attributed_order t
      join t_partner_deal d on d.id = t.deal_id
      left join t_offer_serve s on s.order_public_id = t.serve_pid and s.deal_id = t.deal_id
     where t.status = 'confirmed'
       and t.order_created_at >= (p_from::timestamp at time zone 'utc') and t.order_created_at < ((p_to + 1)::timestamp at time zone 'utc')
     group by 1, 2, 3, 4
    union all
    -- reminders sent and redemptions after a reminder, by send day
    select (o.sent_at at time zone 'utc')::date, a.host_shop_id, d.brand_id, a.deal_id,
           0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
           count(*),
           count(*) filter (where exists (
             select 1 from t_redemption r
              where r.allocation_id = a.id and r.status = 'confirmed' and r.order_created_at > o.sent_at
                and r.order_created_at <= coalesce(a.expires_at, d.valid_till, 'infinity'::timestamptz))),
           0, 0
      from t_email_outbox o
      join t_coupon_allocation a on a.id = o.allocation_id
      join t_partner_deal d on d.id = a.deal_id
     where o.status = 'sent' and o.kind = 'expiry_reminder' and o.sent_at is not null and a.host_shop_id is not null
       and o.sent_at >= (p_from::timestamp at time zone 'utc') and o.sent_at < ((p_to + 1)::timestamp at time zone 'utc')
     group by 1, 2, 3, 4
    union all
    -- claims whose code expired (only once the expiry has passed), by expiry day
    select (x.exp at time zone 'utc')::date, x.host_shop_id, x.brand_id, x.deal_id,
           0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
           count(*),
           count(*) filter (where not exists (select 1 from t_redemption r where r.allocation_id = x.id and r.status = 'confirmed'))
      from (select a.id, a.host_shop_id, d.brand_id, a.deal_id, coalesce(a.expires_at, d.valid_till) as exp
              from t_coupon_allocation a join t_partner_deal d on d.id = a.deal_id
             where a.host_shop_id is not null) x
     where x.exp <= now()
       and x.exp >= (p_from::timestamp at time zone 'utc') and x.exp < ((p_to + 1)::timestamp at time zone 'utc')
     group by 1, 2, 3, 4
  ) u
  group by 1, 2, 3, 4;
  -- host_earnings / advertiser_spend are filled from t_ledger_entry in Update 3 (WP12/WP13).
$$;

-- ---------------------------------------------------------------------------------------------
-- 3. Rollup tick (cron every 10 min): today, yesterday, and every older day a late fact touched since the
--    last tick (30 min overlap). The refresh is idempotent, so re-rolling a day twice changes nothing.
-- ---------------------------------------------------------------------------------------------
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
      -- claim verified late (010)
      union select (a.allocated_at at time zone 'utc')::date from t_coupon_allocation a where a.verified_at >= v_since
      -- redemption created, confirmed or reversed late (010)
      union select (r.order_created_at at time zone 'utc')::date from t_redemption r
             where r.created_at >= v_since or r.confirmed_at >= v_since or r.reversed_at >= v_since
      -- attributed order created, confirmed, re-matched or reversed late
      union select (t.order_created_at at time zone 'utc')::date from t_attributed_order t where t.updated_at >= v_since
      -- reminders sent since the last tick
      union select (o.sent_at at time zone 'utc')::date from t_email_outbox o where o.status = 'sent' and o.sent_at >= v_since
      -- a redemption change moves "used after a reminder" (send day) and "expired unused" (expiry day)
      union select (o.sent_at at time zone 'utc')::date
              from t_redemption r join t_email_outbox o on o.allocation_id = r.allocation_id and o.status = 'sent'
             where r.created_at >= v_since or r.confirmed_at >= v_since or r.reversed_at >= v_since
      union select (coalesce(a.expires_at, d.valid_till) at time zone 'utc')::date
              from t_redemption r join t_coupon_allocation a on a.id = r.allocation_id join t_partner_deal d on d.id = a.deal_id
             where (r.created_at >= v_since or r.confirmed_at >= v_since or r.reversed_at >= v_since)
               and coalesce(a.expires_at, d.valid_till) <= now()
      -- codes that expired since the last tick (their day may be older than yesterday after a cron gap)
      union select (a.expires_at at time zone 'utc')::date from t_coupon_allocation a
             where a.expires_at >= v_since and a.expires_at <= now()
      -- shop clicks recorded since the last tick
      union select (e.created_at at time zone 'utc')::date from t_event_log e
             where e.event_type = 'shop_click' and e.created_at >= v_since
    ) x where d is not null and d <= v_today order by d
  loop
    perform fn_refresh_daily_metrics(v_day, v_day);
    n := n + 1;
  end loop;
  update t_metrics_rollup_state set last_run_at = v_start where id = 1;
  return n;
end $$;

-- ---------------------------------------------------------------------------------------------
-- 4. /metrics rows (v2). Host view: rows of its own store. Advertiser view: rows of its brand across all hosts,
--    only when Publish offers is on. groupBy host_category is advertiser only: each host counts under its first
--    category; a category with fewer than 3 stores in the range goes to '_other' ("Other stores", always last; the
--    taxonomy's own 'other' code is a real category), and if '_other' then holds 1 or 2 stores everything is merged
--    into one '_other' row (no single store can be singled out).
--    p_deal_id (optional) narrows to one offer of the caller's rows.
-- ---------------------------------------------------------------------------------------------
create or replace function public.fn_metrics_advertiser_on(p_shop_id bigint)
returns boolean language sql stable set search_path = public as $$
  select coalesce((select s.is_advertiser and s.advertiser_enabled_at is not null and s.uninstalled_at is null
                     from t_shop_install s where s.id = p_shop_id), false);
$$;

create or replace function public.fn_metrics_rows_v2(p_role text, p_shop_id bigint, p_from date, p_to date,
                                                     p_group_by text, p_deal_id bigint default null)
returns table(key text, label text, impressions bigint, clicks bigint, serves bigint, claims bigint,
              verified_claims bigint, redemptions bigint, reversals bigint, redeemed_gmv numeric,
              host_earnings numeric, advertiser_spend numeric, shop_clicks bigint, shop_clicks_auto bigint,
              attributed_orders bigint, reminders_sent bigint, redeemed_after_reminder bigint,
              expired_claims bigint, expired_unused bigint)
language plpgsql stable set search_path = public as $$
declare v_brand bigint;
begin
  if p_role not in ('host', 'advertiser') or p_group_by not in ('day', 'brand', 'deal', 'host_category')
     or (p_group_by = 'host_category' and p_role <> 'advertiser') then
    raise exception 'invalid role or groupBy';
  end if;
  if p_role = 'advertiser' then
    if not fn_metrics_advertiser_on(p_shop_id) then return; end if;
    select id into v_brand from t_partner_brand where shop_id = p_shop_id order by id limit 1;
    if v_brand is null then return; end if;
  end if;
  return query
  with f as (
    select m.* from t_daily_metrics m
     where m.day between p_from and p_to
       and ((p_role = 'host' and m.host_shop_id = p_shop_id) or (p_role = 'advertiser' and m.brand_id = v_brand))
       and (p_deal_id is null or m.deal_id = p_deal_id)
  ), hc as (
    select f.*, case when f.host_shop_id = 0 then null else s.categories[1] end as cat
      from f left join t_shop_install s on s.id = f.host_shop_id
  ), cat_hosts as (
    select hc.cat, count(distinct hc.host_shop_id) as n from hc where hc.cat is not null group by hc.cat
  ), other_hosts as (
    select count(distinct hc.host_shop_id) as n from hc left join cat_hosts c on c.cat = hc.cat
     where hc.host_shop_id <> 0 and (hc.cat is null or c.n < 3)
  ), keyed as (
    select hc.*,
           case p_group_by
             when 'day' then hc.day::text
             when 'brand' then hc.brand_id::text
             when 'deal' then hc.deal_id::text
             else case when (select n from other_hosts) between 1 and 2 then '_other'
                       when hc.cat is null or c.n < 3 then '_other' else hc.cat end
           end as k
      from hc left join cat_hosts c on c.cat = hc.cat
  )
  select k.k,
         case p_group_by when 'brand' then max(b.name) when 'deal' then max(d.title)
                         when 'host_category' then coalesce(max(tc.label), 'Other stores') else null end,
         sum(k.impressions)::bigint, sum(k.clicks)::bigint, sum(k.serves)::bigint, sum(k.claims)::bigint,
         sum(k.verified_claims)::bigint, sum(k.redemptions)::bigint, sum(k.reversals)::bigint,
         sum(k.redeemed_gmv), sum(k.host_earnings), sum(k.advertiser_spend),
         sum(k.shop_clicks)::bigint, sum(k.shop_clicks_auto)::bigint, sum(k.attributed_orders)::bigint,
         sum(k.reminders_sent)::bigint, sum(k.redeemed_after_reminder)::bigint,
         sum(k.expired_claims)::bigint, sum(k.expired_unused)::bigint
    from keyed k
    left join t_partner_brand b on p_group_by = 'brand' and b.id = k.brand_id
    left join t_partner_deal d on p_group_by = 'deal' and d.id = k.deal_id
    left join t_category tc on p_group_by = 'host_category' and tc.code = k.k
   group by k.k
   order by (k.k = '_other'), k.k;
end $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Days to redeem (SCOPE_U2 11): median of (advertiser order time - claim time) in days, for confirmed
--    redemptions of claims made in [p_from, p_to] (claim date cohort). Advertiser view only (its own brand).
--    One row per offer plus a total row with key ''.
-- ---------------------------------------------------------------------------------------------
create or replace function public.fn_redeem_days(p_shop_id bigint, p_from date, p_to date, p_deal_id bigint default null)
returns table(key text, median_days numeric, n bigint)
language plpgsql stable set search_path = public as $$
declare v_brand bigint;
begin
  if not fn_metrics_advertiser_on(p_shop_id) then return; end if;
  select id into v_brand from t_partner_brand where shop_id = p_shop_id order by id limit 1;
  if v_brand is null then return; end if;
  return query
  select coalesce(x.deal_id::text, ''),
         round((percentile_cont(0.5) within group (order by x.days))::numeric, 1),
         count(*)::bigint
    from (select a.deal_id, extract(epoch from (r.order_created_at - a.allocated_at)) / 86400.0 as days
            from t_coupon_allocation a
            join t_partner_deal d on d.id = a.deal_id
            join t_redemption r on r.allocation_id = a.id and r.status = 'confirmed'
           where d.brand_id = v_brand and (p_deal_id is null or a.deal_id = p_deal_id)
             and a.allocated_at >= (p_from::timestamp at time zone 'utc')
             and a.allocated_at < ((p_to + 1)::timestamp at time zone 'utc')) x
   group by grouping sets ((x.deal_id), ())
   order by 1;
end $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Founder-only diagnostics (no endpoint; run in the SQL editor). Network-wide numbers that no merchant sees.
--    Price-band hides are an api log line (1 in 10 sampled), not a table, so they are not here.
-- ---------------------------------------------------------------------------------------------
create or replace function public.fn_internal_metrics(p_from date, p_to date)
returns jsonb language sql stable set search_path = public as $$
  with b as (select (p_from::timestamp at time zone 'utc') as lo, ((p_to + 1)::timestamp at time zone 'utc') as hi),
  sent as (select count(*) n from t_email_outbox o, b where o.status = 'sent' and o.sent_at >= b.lo and o.sent_at < b.hi),
  unsub as (select count(*) n from t_email_suppression s, b where s.reason = 'unsubscribe' and s.created_at >= b.lo and s.created_at < b.hi),
  adv as (select count(*) n, count(*) filter (where fn_legal_active(s.id, 'advertiser_learning_consent')) c
            from t_shop_install s where fn_metrics_advertiser_on(s.id)),
  m as (select coalesce(sum(shop_clicks), 0) clicks, coalesce(sum(shop_clicks_auto), 0) auto,
               coalesce(sum(reminders_sent), 0) rem, coalesce(sum(redeemed_after_reminder), 0) after_rem
          from t_daily_metrics where day between p_from and p_to)
  select jsonb_build_object(
    'from', p_from, 'to', p_to, 'tz', 'UTC',
    'remindersSent', (select n from sent),
    'remindersSkipped', coalesce((select jsonb_object_agg(r, n) from (
        select coalesce(o.skip_reason, 'unknown') r, count(*) n from t_email_outbox o, b
         where o.status = 'skipped' and o.due_at >= b.lo and o.due_at < b.hi group by 1) x), '{}'::jsonb),
    'unsubscribes', (select n from unsub),
    'unsubscribeRate', case when (select n from sent) > 0
                            then round((select n from unsub)::numeric / (select n from sent), 4) end,
    'shopClicks', (select clicks from m),
    'autoApplyShare', case when (select clicks from m) > 0 then round((select auto from m)::numeric / (select clicks from m), 4) end,
    'redeemedAfterReminderRate', case when (select rem from m) > 0 then round((select after_rem from m)::numeric / (select rem from m), 4) end,
    'enabledAdvertisers', (select n from adv),
    'learningConsentRate', case when (select n from adv) > 0 then round((select c from adv)::numeric / (select n from adv), 4) end);
$$;

do $$ declare f text; begin
  foreach f in array array[
    'fn_refresh_daily_metrics(date, date)', 'fn_metrics_rollup_tick()', 'fn_metrics_advertiser_on(bigint)',
    'fn_metrics_rows_v2(text, bigint, date, date, text, bigint)', 'fn_redeem_days(bigint, date, date, bigint)',
    'fn_internal_metrics(date, date)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

commit;
