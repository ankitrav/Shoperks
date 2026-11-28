-- Shoperks v2 Update 2 DRAFT 016: serve tokens, token attribution of advertiser orders, lift-test arms.
-- Owner: WP10 (schema, token extraction, attribution rows). WP21 implements the lift logic on top.
-- DRAFT: not applied anywhere. See docs/v2/SCOPE_U2.md section 7 (E) and 10 (metrics).
--
-- Every served offer gets an opaque random ref token (no PII, not derived from the order). The portal's
-- shop links carry it as `sp=<token>` in the landing URL. The advertiser's orders/create webhook gives us
-- landing_site; the webhook handler extracts ONLY the sp token and drops the rest of the URL before the
-- receipt is stored. Lift arms: 'coupon' (normal) or 'link' (brand shown with a tracked link, no coupon).

begin;

alter table public.t_offer_serve
  add column if not exists ref_token text,
  add column if not exists arm       text not null default 'coupon' check (arm in ('coupon','link'));
create unique index if not exists uq_serve_ref_token on public.t_offer_serve (ref_token) where ref_token is not null;

alter table public.t_partner_deal
  add column if not exists lift_test       boolean not null default false,       -- advertiser opted this offer in
  add column if not exists lift_control_bp int not null default 500 check (lift_control_bp between 0 and 2000);  -- 500 = 5%

-- Records serves with an arm and returns each deal's ref token (existing token on a repeat call).
create or replace function public.fn_record_serves_v2(p_pid text, p_host_shop_id bigint, p_deal_ids bigint[], p_arms text[])
returns table(deal_id bigint, ref_token text, arm text) language plpgsql set search_path = public as $$
#variable_conflict use_column
begin
  if p_arms is not null and cardinality(p_arms) <> cardinality(p_deal_ids) then
    raise exception 'p_arms length must match p_deal_ids';
  end if;
  insert into t_offer_serve (order_public_id, deal_id, host_shop_id, position, ref_token, arm)
  select p_pid, x.deal_id, p_host_shop_id, x.pos::smallint,
         substr(replace(gen_random_uuid()::text, '-', ''), 1, 16),
         coalesce(p_arms[x.pos], 'coupon')
    from unnest(p_deal_ids) with ordinality as x(deal_id, pos)
  on conflict (order_public_id, deal_id) do update
     set ref_token = coalesce(t_offer_serve.ref_token, excluded.ref_token);  -- U1 rows get a token; arm never changes
  return query
    select s.deal_id, s.ref_token, s.arm from t_offer_serve s
     where s.order_public_id = p_pid and s.deal_id = any (p_deal_ids);
end $$;

-- Advertiser orders attributed to a serve by token (any arm) and/or by a Shoperks code (coupon arm).
create table if not exists public.t_attributed_order (
  id                  bigint generated always as identity primary key,
  advertiser_shop_id  bigint not null references public.t_shop_install(id),
  order_id            bigint not null,
  serve_pid           text   not null,
  deal_id             bigint not null references public.t_partner_deal(id),
  arm                 text   not null check (arm in ('coupon','link')),
  matched_by          text   not null check (matched_by in ('token','code','token_and_code')),
  order_total         numeric(14,2) not null,
  currency            text   not null,
  status              text   not null default 'pending' check (status in ('pending','confirmed','reversed')),
  order_created_at    timestamptz not null,
  served_at           timestamptz not null,
  created_at          timestamptz not null default now(),
  unique (advertiser_shop_id, order_id),
  check (order_created_at >= served_at - interval '1 hour')
);
create index if not exists idx_attr_deal_time on public.t_attributed_order (deal_id, served_at);
alter table public.t_attributed_order enable row level security;

-- Per-arm counts for one deal over serves in [p_from, p_to] (UTC days). Outcome window: 30 days after the
-- serve. Primary outcome uses token matches only, so both arms are measured the same way.
create or replace function public.fn_lift_counts(p_deal_id bigint, p_from date, p_to date)
returns table(arm text, serves bigint, orders_token bigint, orders_any bigint,
              gmv_token numeric, gmv_token_sq numeric, claims bigint)
language sql stable set search_path = public as $$
  with s as (
    select s.order_public_id, s.arm, s.served_at from t_offer_serve s
     where s.deal_id = p_deal_id
       and s.served_at >= (p_from::timestamp at time zone 'utc') and s.served_at < ((p_to + 1)::timestamp at time zone 'utc')
  ), o as (
    select a.serve_pid, a.matched_by, a.order_total from t_attributed_order a
     where a.deal_id = p_deal_id and a.status = 'confirmed'
  )
  select s.arm,
         count(distinct s.order_public_id),
         count(distinct o.serve_pid) filter (where o.matched_by in ('token','token_and_code')),
         count(distinct o.serve_pid),
         coalesce(sum(o.order_total) filter (where o.matched_by in ('token','token_and_code')), 0),
         coalesce(sum(o.order_total * o.order_total) filter (where o.matched_by in ('token','token_and_code')), 0),
         (select count(*) from t_coupon_allocation c where c.deal_id = p_deal_id
             and c.order_public_id in (select order_public_id from s s2 where s2.arm = s.arm))
    from s left join o on o.serve_pid = s.order_public_id
   group by s.arm;
$$;

revoke all on function public.fn_record_serves_v2(text, bigint, bigint[], text[]) from public, anon, authenticated;
revoke all on function public.fn_lift_counts(bigint, date, date) from public, anon, authenticated;
grant execute on function public.fn_record_serves_v2(text, bigint, bigint[], text[]) to service_role;
grant execute on function public.fn_lift_counts(bigint, date, date) to service_role;

-- New dashboard numbers (filled by the WP11 rollup).
alter table public.t_daily_metrics
  add column if not exists shop_clicks        int not null default 0,
  add column if not exists attributed_orders  int not null default 0,
  add column if not exists reminders_sent     int not null default 0;

commit;

-- Outside the transaction: a new enum value cannot be used in the transaction that adds it.
alter type public.event_type add value if not exists 'shop_click';
