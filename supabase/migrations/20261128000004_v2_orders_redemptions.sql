-- Shoperks v2 DRAFT migration 004: host orders (claim verification) and advertiser redemptions.
-- Ships in: Update 2. Fields limited to non-PII (Protected Customer Data Level 1 only).

begin;

create table if not exists public.t_host_order (
  shop_id           bigint not null references public.t_shop_install(id) on delete cascade,
  order_id          bigint not null,                  -- numeric Shopify order id
  order_public_id   text   not null,                  -- same pid formula as v1 api
  total_price       numeric(14,2) not null,
  currency          text   not null,
  financial_status  text,
  order_created_at  timestamptz not null,
  cancelled_at      timestamptz,
  refunded_amount   numeric(14,2) not null default 0,
  updated_at        timestamptz not null default now(),
  primary key (shop_id, order_id)
);
create unique index if not exists uq_host_order_pid on public.t_host_order (order_public_id);
alter table public.t_host_order enable row level security;

create table if not exists public.t_redemption (
  id                  bigint generated always as identity primary key,
  issued_code_id      bigint not null references public.t_issued_code(id),
  allocation_id       bigint references public.t_coupon_allocation(id),
  deal_id             bigint not null references public.t_partner_deal(id),
  advertiser_shop_id  bigint not null references public.t_shop_install(id),
  host_shop_id        bigint references public.t_shop_install(id),
  order_id            bigint not null,
  order_total         numeric(14,2) not null,
  discount_amount     numeric(14,2) not null default 0,
  currency            text not null,
  refunded_amount     numeric(14,2) not null default 0,
  status              text not null default 'pending' check (status in ('pending','confirmed','reversed')),
  reverse_reason      text check (reverse_reason in ('cancelled','refunded_full')),
  order_created_at    timestamptz not null,
  confirmed_at        timestamptz,
  reversed_at         timestamptz,
  created_at          timestamptz not null default now()
);
-- A single-use code redeems once; same order/code pair is idempotent across orders/create and orders/paid.
create unique index if not exists uq_redemption_code on public.t_redemption (issued_code_id);
create unique index if not exists uq_redemption_order_code on public.t_redemption (advertiser_shop_id, order_id, issued_code_id);
create index if not exists idx_redemption_adv_time on public.t_redemption (advertiser_shop_id, order_created_at);
create index if not exists idx_redemption_host_time on public.t_redemption (host_shop_id, order_created_at);
alter table public.t_redemption enable row level security;

commit;
