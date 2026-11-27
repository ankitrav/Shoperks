-- Shoperks v2 migration 001: shop identity, embedded-app auth, token storage, webhook receipts.
-- Ships in: Update 1. Do not apply to prod while v1 is in review (lead applies after approval).

begin;

-- 1. Extend the existing install table into the canonical "shop" record.
--    (Keeps the v1 name so the live api function's upsert on shop_domain keeps working.)
alter table public.t_shop_install
  add column if not exists shop_gid          text,
  add column if not exists shop_name         text,
  add column if not exists currency          text,             -- shop.currencyCode
  add column if not exists iana_timezone     text,             -- shop.ianaTimezone
  add column if not exists granted_scopes    text not null default '',
  add column if not exists categories        text[] not null default '{}',  -- what the merchant sells (1..3), checked by trigger in 002
  add column if not exists onboarding_step   smallint not null default 0,   -- 0=new,1=category,2=block,3=done
  add column if not exists block_seen_at     timestamptz,      -- set by /px?preview=1 or first real impression
  add column if not exists is_advertiser     boolean not null default false,
  add column if not exists is_dev_store      boolean not null default false,   -- shop.plan.partnerDevelopment; demo deals only show here
  add column if not exists profile_refreshed_at timestamptz,  -- name/currency/tz/dev flag re-read from Shopify daily by /bootstrap
  add column if not exists last_opened_at    timestamptz,
  add column if not exists updated_at        timestamptz not null default now();

create index if not exists idx_shop_install_active
  on public.t_shop_install (shop_domain) where uninstalled_at is null;

-- 2. Private schema for secrets. Not exposed through PostgREST (do not add to exposed schemas).
--    Edge functions reach it only through the service_role-only RPCs defined in migration 008.
create schema if not exists app_private;
revoke all on schema app_private from public, anon, authenticated;

-- Expiring offline tokens (App Store req 3.1.2). Values are AES-256-GCM ciphertext produced
-- in the edge function with key TOKEN_ENC_KEY (edge secret): 12-byte IV || ciphertext+tag.
-- The DB never sees plaintext or the key.
create table if not exists app_private.shop_token (
  shop_id               bigint primary key references public.t_shop_install(id) on delete cascade,
  access_token_enc      bytea not null,
  access_expires_at     timestamptz not null,
  refresh_token_enc     bytea not null,
  refresh_expires_at    timestamptz not null,
  scopes                text not null default '',
  last_refreshed_at     timestamptz,
  last_used_at          timestamptz,           -- keepalive job refreshes tokens unused for 60 days
  updated_at            timestamptz not null default now()
);
alter table app_private.shop_token enable row level security;
revoke all on app_private.shop_token from public, anon, authenticated;

-- Single-flight lease for token exchange / refresh (Shopify: a concurrent exchange and refresh
-- invalidate each other). Separate table so the very first exchange (no token row yet) is also leased.
create table if not exists app_private.token_lease (
  shop_id      bigint primary key references public.t_shop_install(id) on delete cascade,
  lock_until   timestamptz not null,
  holder       text not null default ''
);
alter table app_private.token_lease enable row level security;
revoke all on app_private.token_lease from public, anon, authenticated;

-- Returns true if this caller won the right to exchange/refresh the token for p_shop_id.
create or replace function app_private.fn_try_token_lease(p_shop_id bigint, p_seconds int default 20, p_holder text default '')
returns boolean language sql security definer set search_path = app_private, public as $$
  insert into app_private.token_lease as l (shop_id, lock_until, holder)
  values (p_shop_id, now() + make_interval(secs => p_seconds), p_holder)
  on conflict (shop_id) do update
     set lock_until = excluded.lock_until, holder = excluded.holder
   where l.lock_until < now()
  returning true;
$$;
revoke all on function app_private.fn_try_token_lease(bigint, int, text) from public, anon, authenticated;

-- 3. Webhook receipts: dedupe by X-Shopify-Webhook-Id, retry failed processing.
--    body holds only include_fields-filtered payloads (no names, emails, phones, addresses).
--    Purged after 30 days by fn_purge_expired_contacts (007).
create table if not exists public.t_webhook_receipt (
  webhook_id    text primary key,
  shop_domain   text not null,
  topic         text not null,
  body          jsonb not null default '{}'::jsonb,
  status        text not null default 'received' check (status in ('received','processed','failed','ignored')),
  attempts      smallint not null default 0,
  locked_until  timestamptz,                  -- processing lease: one worker per receipt at a time
  error         text,
  received_at   timestamptz not null default now(),
  processed_at  timestamptz
);
create index if not exists idx_webhook_retry on public.t_webhook_receipt (status, received_at) where status in ('received','failed');
create index if not exists idx_webhook_shop on public.t_webhook_receipt (shop_domain);
alter table public.t_webhook_receipt enable row level security;

commit;
