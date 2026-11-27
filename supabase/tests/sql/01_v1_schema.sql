-- v1 production schema (project uaokecumrzewyrtxzxov) as read on 2026-11-28 via read-only
-- information_schema / pg_get_constraintdef / pg_get_functiondef queries. Test-only copy.
-- Prod has: RLS enabled on all 8 tables, zero policies, no triggers, fn_allocate_coupon
-- executable by anon/authenticated (hardened by migration 006).

create type public.event_type as enum ('impression','click','portal_view','deal_selected','coupon_allocated','redemption');
create type public.ingest_status as enum ('pending','processed','failed');
create type public.store_type as enum ('shopify','woo_commerce','wordpress');

create table public.t_partner_brand (
  id bigint generated always as identity primary key,
  store_type public.store_type not null,
  store_identifier text not null,
  name text not null unique,
  tagline text,
  logo text not null default '',
  website text not null default '',
  support_email text not null default '',
  category text,
  secret_key_hash text not null default '',
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (store_type, store_identifier)
);

create table public.t_shop_install (
  id bigint generated always as identity primary key,
  shop_domain text not null unique,
  brand_id bigint references public.t_partner_brand(id),
  installed_at timestamptz not null default now(),
  uninstalled_at timestamptz,
  redacted_at timestamptz
);

create table public.t_partner_deal (
  id bigint generated always as identity primary key,
  brand_id bigint not null references public.t_partner_brand(id),
  is_active boolean not null default true,
  start_time timestamptz not null default now(),
  end_time timestamptz not null default (now() + '90 days'::interval),
  code text not null,
  title text not null,
  description text not null default '',
  image text not null default '',
  category text,
  min_order_amount bigint not null default 0,
  valid_till timestamptz not null default (now() + '90 days'::interval),
  allocated_count bigint not null default 0,
  max_allocations bigint not null default 1000,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (brand_id, code)
);
create index idx_deal_active on public.t_partner_deal (is_active, end_time);

create table public.t_order_ingest_log (
  id bigint generated always as identity primary key,
  public_id text not null unique,
  store_type public.store_type not null,
  order_identifier text not null,
  store_identifier text not null,
  payload jsonb not null,
  received_at timestamptz not null default now(),
  status public.ingest_status not null default 'pending',
  error text
);
create index idx_ingest_status on public.t_order_ingest_log (status);

create table public.t_partner_order (
  id bigint generated always as identity primary key,
  public_id text not null unique,
  order_identifier text not null,
  brand_id bigint not null references public.t_partner_brand(id),
  first_name text not null default '',
  last_name text not null default '',
  email text,
  phone text,
  order_time timestamptz not null default now(),
  amount bigint not null,
  currency text not null,
  coupon_code text,
  is_clicked boolean not null default false,
  is_redeemed boolean not null default false,
  redeemed_deal_id bigint references public.t_partner_deal(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index idx_order_brand on public.t_partner_order (brand_id);

create table public.t_coupon_allocation (
  id bigint generated always as identity primary key,
  deal_id bigint not null references public.t_partner_deal(id),
  order_public_id text not null,
  contact_hash text not null,
  contact_email text,
  contact_name text,
  consent_given boolean not null default false,
  allocated_at timestamptz not null default now(),
  redeemed_at timestamptz,
  unique (deal_id, contact_hash)
);

create table public.t_event_log (
  id bigint generated always as identity primary key,
  event_type public.event_type not null,
  brand_id bigint,
  deal_id bigint,
  order_public_id text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index idx_event_brand_time on public.t_event_log (brand_id, created_at);

create table public.t_gdpr_request (
  id bigint generated always as identity primary key,
  topic text not null,
  shop_domain text not null,
  payload jsonb not null,
  received_at timestamptz not null default now(),
  processed_at timestamptz
);

alter table public.t_partner_brand enable row level security;
alter table public.t_shop_install enable row level security;
alter table public.t_partner_deal enable row level security;
alter table public.t_order_ingest_log enable row level security;
alter table public.t_partner_order enable row level security;
alter table public.t_coupon_allocation enable row level security;
alter table public.t_event_log enable row level security;
alter table public.t_gdpr_request enable row level security;

CREATE OR REPLACE FUNCTION public.fn_allocate_coupon(p_deal_id bigint, p_pid text, p_contact_hash text, p_email text, p_name text)
 RETURNS TABLE(status text, code text, deal_title text, brand_name text, brand_website text, valid_till timestamp with time zone)
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  v_deal record;
  v_brand record;
  v_existing record;
begin
  select * into v_deal from t_partner_deal where id = p_deal_id for update;
  if not found then
    return query select 'not_found'::text, null::text, null::text, null::text, null::text, null::timestamptz; return;
  end if;

  select * into v_brand from t_partner_brand where id = v_deal.brand_id;

  -- Idempotent: same contact + deal returns the existing allocation
  select * into v_existing from t_coupon_allocation
    where deal_id = p_deal_id and contact_hash = p_contact_hash;
  if found then
    return query select 'ok'::text, v_deal.code, v_deal.title, v_brand.name, v_brand.website, v_deal.valid_till; return;
  end if;

  if not v_deal.is_active or now() > v_deal.end_time or now() > v_deal.valid_till then
    return query select 'expired'::text, null::text, v_deal.title, v_brand.name, v_brand.website, v_deal.valid_till; return;
  end if;

  if v_deal.allocated_count >= v_deal.max_allocations then
    return query select 'sold_out'::text, null::text, v_deal.title, v_brand.name, v_brand.website, v_deal.valid_till; return;
  end if;

  insert into t_coupon_allocation (deal_id, order_public_id, contact_hash, contact_email, contact_name, consent_given)
    values (p_deal_id, p_pid, p_contact_hash, p_email, p_name, true);
  update t_partner_deal set allocated_count = allocated_count + 1, updated_at = now() where id = p_deal_id;
  insert into t_event_log (event_type, brand_id, deal_id, order_public_id)
    values ('coupon_allocated', v_deal.brand_id, p_deal_id, p_pid);

  return query select 'ok'::text, v_deal.code, v_deal.title, v_brand.name, v_brand.website, v_deal.valid_till;
end $function$;
