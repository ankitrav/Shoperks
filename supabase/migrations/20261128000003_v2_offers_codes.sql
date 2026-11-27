-- Shoperks v2 migration 003: advertiser offers, unique code pools, claims.
-- Ships in: Update 2.

begin;

-- Offers (extend t_partner_deal). Legacy demo deals keep code_mode='shared'.
alter table public.t_partner_deal
  alter column code drop not null,
  add column if not exists code_mode            text not null default 'shared' check (code_mode in ('shared','unique')),
  add column if not exists status               text not null default 'live'
        check (status in ('draft','pending_review','live','paused','ended')),
  add column if not exists discount_type        text check (discount_type in ('percentage','fixed_amount')),
  add column if not exists discount_value       numeric(12,2),          -- 10 = 10% or 10.00 in currency
  add column if not exists currency             text,                   -- advertiser shop currency
  add column if not exists redeem_min_subtotal  numeric(12,2) not null default 0,  -- Shopify discount minimum
  add column if not exists combines_with        jsonb not null default '{"orderDiscounts":false,"productDiscounts":false,"shippingDiscounts":true}',
  add column if not exists code_prefix          text check (code_prefix ~ '^[A-Z0-9]{2,6}$'),
  add column if not exists shopify_discount_gid text,
  add column if not exists version              int not null default 1,
  add column if not exists replaced_by_deal_id  bigint references public.t_partner_deal(id),
  add column if not exists pool_target          int not null default 500,
  add column if not exists pool_low_watermark   int not null default 100;
-- min_order_amount keeps its v1 meaning: minimum HOST order amount for the offer to be shown (targeting).
comment on column public.t_partner_deal.min_order_amount is 'Targeting: show only when host order amount >= this (same currency only).';
create index if not exists idx_deal_live on public.t_partner_deal (status, end_time) where status = 'live';

-- Unique per-claim codes. Global uniqueness on code_norm so a webhook code maps to exactly one row.
create table if not exists public.t_issued_code (
  id               bigint generated always as identity primary key,
  deal_id          bigint not null references public.t_partner_deal(id),
  advertiser_shop_id bigint not null references public.t_shop_install(id),
  code             text   not null,
  code_norm        text   generated always as (upper(btrim(code))) stored,
  status           text   not null default 'pending_import'
        check (status in ('pending_import','available','assigned','redeemed','void','failed')),
  import_job_id    bigint,
  allocation_id    bigint,
  created_at       timestamptz not null default now(),
  assigned_at      timestamptz,
  redeemed_at      timestamptz
);
create unique index if not exists uq_issued_code_norm on public.t_issued_code (code_norm);
create index if not exists idx_issued_available on public.t_issued_code (deal_id, id) where status = 'available';
create unique index if not exists uq_issued_alloc on public.t_issued_code (allocation_id) where allocation_id is not null;
alter table public.t_issued_code enable row level security;

create table if not exists public.t_code_import_job (
  id                 bigint generated always as identity primary key,
  deal_id            bigint not null references public.t_partner_deal(id),
  bulk_creation_gid  text,
  requested          int not null,
  imported           int not null default 0,
  failed             int not null default 0,
  status             text not null default 'queued' check (status in ('queued','running','done','error')),
  error              text,
  created_at         timestamptz not null default now(),
  finished_at        timestamptz
);
create index if not exists idx_import_open on public.t_code_import_job (status) where status in ('queued','running');
alter table public.t_code_import_job enable row level security;

-- Claims (extend t_coupon_allocation).
alter table public.t_coupon_allocation
  add column if not exists host_shop_id    bigint references public.t_shop_install(id),
  add column if not exists issued_code_id  bigint references public.t_issued_code(id),
  add column if not exists code            text,              -- code shown to buyer (unique or legacy shared)
  add column if not exists verified_at     timestamptz,       -- host order confirmed by host orders/create webhook
  add column if not exists status          text not null default 'claimed'
        check (status in ('claimed','redeemed','reversed','expired'));
alter table public.t_coupon_allocation alter column contact_hash drop not null;  -- nulled by 12-month purge
-- Legacy v1 claims: copy the shared deal code so "already claimed" can show it.
update public.t_coupon_allocation a set code = d.code
  from public.t_partner_deal d where d.id = a.deal_id and a.code is null;

-- One claim per host order ("Claim one exclusive offer"). Fail with a clear message if v1 data
-- already holds two claims for the same order (prod had 1 claim in total on 2026-11-28).
do $$
declare n int;
begin
  select count(*) into n from (
    select order_public_id from public.t_coupon_allocation
     where order_public_id <> '' group by 1 having count(*) > 1) d;
  if n > 0 then
    raise exception 'uq_alloc_one_per_order: % orders have more than one claim; resolve before migrating', n;
  end if;
end $$;
create unique index if not exists uq_alloc_one_per_order on public.t_coupon_allocation (order_public_id) where order_public_id <> '';
create index if not exists idx_alloc_host_time on public.t_coupon_allocation (host_shop_id, allocated_at);
create index if not exists idx_alloc_purge on public.t_coupon_allocation (allocated_at) where contact_email is not null or contact_hash is not null;

commit;
