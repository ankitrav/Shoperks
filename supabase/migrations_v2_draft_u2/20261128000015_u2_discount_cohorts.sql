-- Shoperks v2 Update 2 DRAFT 015: weekly discount cohorts for unique-code deals. Owner: WP9.
-- DRAFT: not applied anywhere. Replaces SCOPE 7.3's single discount per deal version.
--
-- Why: a Shopify code discount has ONE endsAt for all of its redeem codes, so one discount per deal cannot
-- give every buyer the same 14 to 30 day window. Each deal gets one Shopify discount per serve week
-- ("cohort"). Codes claimed in cohort k expire at serve_until(k) + validity_days, so every buyer gets
-- between validity_days and validity_days + 7 days. Unassigned codes of a closed cohort are voided.

begin;

create table if not exists public.t_discount_cohort (
  id                    bigint generated always as identity primary key,
  deal_id               bigint not null references public.t_partner_deal(id),
  cohort_no             int    not null check (cohort_no >= 1),
  serve_from            timestamptz not null,
  serve_until           timestamptz not null,
  code_expires_at       timestamptz not null,       -- Shopify discount endsAt for every code in this cohort
  shopify_discount_gid  text,
  status                text not null default 'creating' check (status in ('creating','live','closed','void')),
  created_at            timestamptz not null default now(),
  closed_at             timestamptz,
  unique (deal_id, cohort_no),
  check (serve_until > serve_from),
  check (serve_until - serve_from <= interval '7 days 1 hour'),
  check (code_expires_at >= serve_until + interval '14 days')
);
create index if not exists idx_cohort_deal_live on public.t_discount_cohort (deal_id, serve_until) where status = 'live';
alter table public.t_discount_cohort enable row level security;

alter table public.t_issued_code     add column if not exists cohort_id bigint references public.t_discount_cohort(id);
alter table public.t_code_import_job add column if not exists cohort_id bigint references public.t_discount_cohort(id);
create index if not exists idx_issued_available_cohort on public.t_issued_code (cohort_id, id) where status = 'available';

-- The buyer's own expiry (cohort end for unique codes, deal valid_till for legacy shared codes).
alter table public.t_coupon_allocation add column if not exists expires_at timestamptz;

-- The cohort a claim made now draws from: live, serve window contains now.
create or replace function public.fn_current_cohort(p_deal_id bigint)
returns public.t_discount_cohort language sql stable set search_path = public as $$
  select * from t_discount_cohort
   where deal_id = p_deal_id and status = 'live' and serve_from <= now() and serve_until > now()
   order by cohort_no desc limit 1;
$$;

-- Lazily void unassigned codes of cohorts whose serve window ended (the refill job does the same and
-- deletes them on Shopify with discountCodeRedeemCodeBulkDelete). Returns the number voided.
create or replace function public.fn_void_stale_codes(p_deal_id bigint)
returns int language sql set search_path = public as $$
  with v as (
    update t_issued_code ic set status = 'void'
      from t_discount_cohort c
     where c.id = ic.cohort_id and c.deal_id = p_deal_id and ic.status = 'available' and c.serve_until <= now()
    returning 1)
  select count(*)::int from v;
$$;

revoke all on function public.fn_current_cohort(bigint) from public, anon, authenticated;
revoke all on function public.fn_void_stale_codes(bigint) from public, anon, authenticated;
grant execute on function public.fn_current_cohort(bigint) to service_role;
grant execute on function public.fn_void_stale_codes(bigint) to service_role;

-- Jobs (U2): code_pool_refill every 10 min (opens the next cohort 24 h before the current one closes,
-- imports codes, voids stale ones), reconcile_orders hourly, discount_link_probe daily.
select app_private.fn_schedule_job('shoperks_code_pool_refill',    '*/10 * * * *', 'code_pool_refill');
select app_private.fn_schedule_job('shoperks_reconcile_orders',    '7 * * * *',    'reconcile_orders');
select app_private.fn_schedule_job('shoperks_discount_link_probe', '41 22 * * *',  'discount_link_probe');

commit;
