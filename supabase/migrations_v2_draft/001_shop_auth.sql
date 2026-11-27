-- Shoperks v2 DRAFT migration 001: shop identity, embedded-app auth, token storage.
-- DRAFT ONLY. Do not apply to prod while v1 is in review. Lead applies after approval.
-- Ships in: Update 1.

begin;

-- 1. Extend the existing install table into the canonical "shop" record.
--    (Keeps the v1 name so the live api function's upsert on shop_domain keeps working.)
alter table public.t_shop_install
  add column if not exists shop_gid          text,
  add column if not exists shop_name         text,
  add column if not exists currency          text,             -- shop.currencyCode
  add column if not exists iana_timezone     text,             -- shop.ianaTimezone
  add column if not exists granted_scopes    text not null default '',
  add column if not exists categories        text[] not null default '{}',  -- what the merchant sells (1..3), FK-checked by trigger in 002
  add column if not exists onboarding_step   smallint not null default 0,   -- 0=new,1=category,2=block,3=done
  add column if not exists block_seen_at     timestamptz,      -- set by /px?preview=1 or first real impression
  add column if not exists is_advertiser     boolean not null default false,
  add column if not exists last_opened_at    timestamptz,
  add column if not exists updated_at        timestamptz not null default now();

create index if not exists idx_shop_install_active
  on public.t_shop_install (shop_domain) where uninstalled_at is null;

-- 2. Private schema for secrets. Not exposed through PostgREST (do not add to exposed schemas).
create schema if not exists app_private;
revoke all on schema app_private from public, anon, authenticated;

-- Expiring offline tokens (App Store req 3.1.2). Values are AES-256-GCM ciphertext produced
-- in the edge function with key TOKEN_ENC_KEY (edge secret). The DB never sees plaintext or the key.
create table if not exists app_private.shop_token (
  shop_id               bigint primary key references public.t_shop_install(id) on delete cascade,
  access_token_enc      bytea not null,
  access_expires_at     timestamptz not null,
  refresh_token_enc     bytea not null,
  refresh_expires_at    timestamptz not null,
  scopes                text not null default '',
  refresh_lock_until    timestamptz,          -- single-flight refresh lease (CAS update)
  last_refreshed_at     timestamptz,
  updated_at            timestamptz not null default now()
);
revoke all on app_private.shop_token from public, anon, authenticated;

-- Lease helper: returns true if this caller won the right to refresh the token for p_shop_id.
create or replace function app_private.fn_try_token_lease(p_shop_id bigint, p_seconds int default 20)
returns boolean language sql security definer set search_path = app_private, public as $$
  update app_private.shop_token
     set refresh_lock_until = now() + make_interval(secs => p_seconds)
   where shop_id = p_shop_id
     and (refresh_lock_until is null or refresh_lock_until < now())
  returning true;
$$;
revoke all on function app_private.fn_try_token_lease(bigint, int) from public, anon, authenticated;

-- 3. Webhook receipts: dedupe by X-Shopify-Webhook-Id, retry failed processing.
--    body holds only include_fields-filtered payloads (no names, emails, phones, addresses). Purged after 30 days (008).
create table if not exists public.t_webhook_receipt (
  webhook_id    text primary key,
  shop_domain   text not null,
  topic         text not null,
  body          jsonb not null default '{}'::jsonb,
  status        text not null default 'received' check (status in ('received','processed','failed','ignored')),
  attempts      smallint not null default 0,
  error         text,
  received_at   timestamptz not null default now(),
  processed_at  timestamptz
);
create index if not exists idx_webhook_retry on public.t_webhook_receipt (status, received_at) where status in ('received','failed');
alter table public.t_webhook_receipt enable row level security;

commit;
