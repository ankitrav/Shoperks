-- Shoperks v2 migration 006: claim RPC (unique codes) and daily metrics rollup.
-- fn_claim_offer ships in Update 2 (replaces fn_allocate_coupon for code_mode='unique').
-- t_daily_metrics + fn_refresh_daily_metrics ship in Update 1 (columns for later updates stay 0).

begin;

create or replace function public.fn_claim_offer(
  p_deal_id bigint, p_pid text, p_host_shop_id bigint,
  p_contact_hash text, p_email text, p_name text)
returns table(status text, code text, deal_title text, brand_name text, brand_website text, valid_till timestamptz)
language plpgsql set search_path = public as $$
declare
  v_deal  record;
  v_brand record;
  v_prev  record;
  v_code_id   bigint;          -- scalars, not a record: a record left unassigned in shared mode
  v_code_text text;            -- raises 'record is not assigned yet' when its fields are read
  v_alloc_id  bigint;
begin
  if p_pid is null or p_pid = '' then
    return query select 'pid_required'::text, null::text, null::text, null::text, null::text, null::timestamptz; return;
  end if;

  -- Idempotency 1: this order already claimed (any deal). Return that claim, same code.
  select a.*, d.title, d.valid_till as vt, b.name as bname, b.website as bweb
    into v_prev
    from t_coupon_allocation a join t_partner_deal d on d.id = a.deal_id join t_partner_brand b on b.id = d.brand_id
   where a.order_public_id = p_pid;
  if found then
    if v_prev.deal_id <> p_deal_id then
      return query select 'already_claimed'::text, v_prev.code, v_prev.title, v_prev.bname, v_prev.bweb, v_prev.vt; return;
    end if;
    return query select 'ok'::text, v_prev.code, v_prev.title, v_prev.bname, v_prev.bweb, v_prev.vt; return;
  end if;

  select * into v_deal from t_partner_deal where id = p_deal_id for update;
  if not found then
    return query select 'not_found'::text, null::text, null::text, null::text, null::text, null::timestamptz; return;
  end if;
  select * into v_brand from t_partner_brand where id = v_deal.brand_id;

  -- Idempotency 2: same contact already holds this deal (from another order). Return existing code.
  select * into v_prev from t_coupon_allocation where deal_id = p_deal_id and contact_hash = p_contact_hash;
  if found then
    return query select 'ok'::text, v_prev.code, v_deal.title, v_brand.name, v_brand.website, v_deal.valid_till; return;
  end if;

  if v_deal.status <> 'live' or not v_deal.is_active or now() > v_deal.end_time or now() > v_deal.valid_till
     or v_brand.review_status <> 'approved' or not v_brand.is_active then
    return query select 'expired'::text, null::text, v_deal.title, v_brand.name, v_brand.website, v_deal.valid_till; return;
  end if;
  if v_deal.allocated_count >= v_deal.max_allocations then
    return query select 'sold_out'::text, null::text, v_deal.title, v_brand.name, v_brand.website, v_deal.valid_till; return;
  end if;

  if v_deal.code_mode = 'unique' then
    select ic.id, ic.code into v_code_id, v_code_text from t_issued_code ic
     where ic.deal_id = p_deal_id and ic.status = 'available'
     order by ic.id limit 1 for update skip locked;
    if v_code_id is null then
      return query select 'sold_out'::text, null::text, v_deal.title, v_brand.name, v_brand.website, v_deal.valid_till; return;
    end if;
  end if;

  insert into t_coupon_allocation (deal_id, order_public_id, host_shop_id, contact_hash, contact_email, contact_name,
                                   consent_given, issued_code_id, code)
  values (p_deal_id, p_pid, p_host_shop_id, p_contact_hash, p_email, nullif(p_name,''), true,
          v_code_id, coalesce(v_code_text, v_deal.code))
  returning id into v_alloc_id;

  if v_code_id is not null then
    update t_issued_code set status = 'assigned', allocation_id = v_alloc_id, assigned_at = now() where id = v_code_id;
  end if;
  update t_partner_deal set allocated_count = allocated_count + 1, updated_at = now() where id = p_deal_id;
  insert into t_event_log (event_type, brand_id, deal_id, order_public_id, host_shop_id)
    values ('coupon_allocated', v_deal.brand_id, p_deal_id, p_pid, p_host_shop_id);

  -- Claim verification is immediate if the host order webhook already arrived.
  update t_coupon_allocation a set verified_at = now()
    from t_host_order h where a.id = v_alloc_id and h.order_public_id = p_pid and h.shop_id = p_host_shop_id;

  return query select 'ok'::text, coalesce(v_code_text, v_deal.code), v_deal.title, v_brand.name, v_brand.website, v_deal.valid_till;
exception when unique_violation then
  -- Concurrent claim for the same order (or same contact+deal) won the race. The block's writes
  -- were rolled back, so re-read the winner and return it.
  return query
    select case when a.deal_id = p_deal_id then 'ok' else 'already_claimed' end::text,
           a.code, d.title, b.name, b.website, d.valid_till
      from t_coupon_allocation a join t_partner_deal d on d.id = a.deal_id join t_partner_brand b on b.id = d.brand_id
     where a.order_public_id = p_pid
        or (a.deal_id = p_deal_id and a.contact_hash = p_contact_hash)
     order by (a.order_public_id = p_pid) desc
     limit 1;
end $$;
revoke all on function public.fn_claim_offer(bigint, text, bigint, text, text, text) from public, anon, authenticated;
grant execute on function public.fn_claim_offer(bigint, text, bigint, text, text, text) to service_role;

-- v1 hardening: on prod fn_allocate_coupon is executable by anon/authenticated (Supabase default
-- grants), so anyone holding the anon key could call it through PostgREST and skip the api's
-- consent and email checks. The api function uses the service role, so this changes nothing for it.
revoke all on function public.fn_allocate_coupon(bigint, text, text, text, text) from public, anon, authenticated;
grant execute on function public.fn_allocate_coupon(bigint, text, text, text, text) to service_role;

-- One row per (UTC day, host, brand, deal). Host and advertiser dashboards read the SAME rows.
-- deal_id = 0 / brand_id = 0 for host-level events (impressions, clicks) not tied to a deal.
create table if not exists public.t_daily_metrics (
  day                date   not null,
  host_shop_id       bigint not null,
  brand_id           bigint not null default 0,
  deal_id            bigint not null default 0,
  impressions        int not null default 0,
  clicks             int not null default 0,
  serves             int not null default 0,
  claims             int not null default 0,
  verified_claims    int not null default 0,
  redemptions        int not null default 0,
  reversals          int not null default 0,
  redeemed_gmv       numeric(14,2) not null default 0,
  host_earnings      numeric(12,2) not null default 0,
  advertiser_spend   numeric(12,2) not null default 0,
  refreshed_at       timestamptz not null default now(),
  primary key (day, host_shop_id, brand_id, deal_id)
);
create index if not exists idx_metrics_brand_day on public.t_daily_metrics (brand_id, day);
alter table public.t_daily_metrics enable row level security;

create or replace function public.fn_refresh_daily_metrics(p_from date, p_to date)
returns void language sql set search_path = public as $$
  -- Day bounds are UTC midnights regardless of the session time zone.
  delete from t_daily_metrics where day between p_from and p_to;
  insert into t_daily_metrics (day, host_shop_id, brand_id, deal_id, impressions, clicks, serves, claims,
                               verified_claims, redemptions, reversals, redeemed_gmv, host_earnings, advertiser_spend)
  select day, host_shop_id, brand_id, deal_id,
         sum(impressions), sum(clicks), sum(serves), sum(claims), sum(verified_claims),
         sum(redemptions), sum(reversals), sum(gmv), sum(earn), sum(spend)
  from (
    -- impressions / clicks: one per order (dedup), host level
    select (created_at at time zone 'utc')::date as day, host_shop_id, 0::bigint as brand_id, 0::bigint as deal_id,
           count(distinct order_public_id) filter (where event_type = 'impression') impressions,
           count(distinct order_public_id) filter (where event_type = 'portal_view') clicks,
           0 serves, 0 claims, 0 verified_claims, 0 redemptions, 0 reversals, 0::numeric gmv, 0::numeric earn, 0::numeric spend
      from t_event_log
     where host_shop_id is not null and created_at   >= (p_from::timestamp at time zone 'utc') and created_at < ((p_to + 1)::timestamp at time zone 'utc')
     group by 1, 2
    union all
    select (s.served_at at time zone 'utc')::date, s.host_shop_id, d.brand_id, s.deal_id,
           0, 0, count(*), 0, 0, 0, 0, 0, 0, 0
      from t_offer_serve s join t_partner_deal d on d.id = s.deal_id
     where s.served_at   >= (p_from::timestamp at time zone 'utc') and s.served_at < ((p_to + 1)::timestamp at time zone 'utc')
     group by 1, 2, 3, 4
    union all
    select (a.allocated_at at time zone 'utc')::date, a.host_shop_id, d.brand_id, a.deal_id,
           0, 0, 0, count(*), count(*) filter (where a.verified_at is not null), 0, 0, 0, 0, 0
      from t_coupon_allocation a join t_partner_deal d on d.id = a.deal_id
     where a.host_shop_id is not null and a.allocated_at   >= (p_from::timestamp at time zone 'utc') and a.allocated_at < ((p_to + 1)::timestamp at time zone 'utc')
     group by 1, 2, 3, 4
    union all
    -- redemptions bucketed by the advertiser order date
    select (r.order_created_at at time zone 'utc')::date, coalesce(r.host_shop_id, 0), d.brand_id, r.deal_id,
           0, 0, 0, 0, 0,
           count(*) filter (where r.status = 'confirmed'),
           count(*) filter (where r.status = 'reversed'),
           coalesce(sum(r.order_total) filter (where r.status = 'confirmed'), 0), 0, 0
      from t_redemption r join t_partner_deal d on d.id = r.deal_id
     where r.order_created_at   >= (p_from::timestamp at time zone 'utc') and r.order_created_at < ((p_to + 1)::timestamp at time zone 'utc')
     group by 1, 2, 3, 4
  ) u
  group by 1, 2, 3, 4;
  -- host_earnings / advertiser_spend columns are filled from t_ledger_entry in Update 3 (WP13/WP12).
$$;
revoke all on function public.fn_refresh_daily_metrics(date, date) from public, anon, authenticated;
grant execute on function public.fn_refresh_daily_metrics(date, date) to service_role;

commit;
