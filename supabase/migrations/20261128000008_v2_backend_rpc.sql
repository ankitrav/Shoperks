-- Shoperks v2 migration 008: RPC layer for the admin, webhooks, jobs and gdpr edge functions.
-- Ships in: Update 1. Added by builder A (not in the SCOPE drafts); see docs/v2/CHANGES_backend-core.md.
--
-- Why RPCs: app_private is not exposed through PostgREST, and several steps must be atomic
-- (webhook dedupe, token lease, uninstall, shop redact). Every function here is executable only by
-- service_role (edge functions); anon/authenticated get nothing.
-- Ciphertext crosses the API as base64 text (no newlines) and is stored as bytea.
-- Review fixes applied in place before any deploy (signature changes, so 012 could not redefine them
-- without breaking re-apply): fn_customer_redact (L1: shop scoped, orders_to_redact pids),
-- fn_shop_uninstalled + fn_webhook_receive + fn_webhook_retry_claim (L5: triggered_at).

begin;

-- ---------------------------------------------------------------- helpers
create or replace function app_private.b64(p bytea) returns text
language sql immutable set search_path = pg_catalog as $$ select translate(encode(p, 'base64'), E'\n', '') $$;
revoke all on function app_private.b64(bytea) from public, anon, authenticated;

-- ---------------------------------------------------------------- tokens
create or replace function public.fn_shop_token_get(p_shop_id bigint, p_touch boolean default true)
returns table(shop_id bigint, access_token_enc text, access_expires_at timestamptz,
              refresh_token_enc text, refresh_expires_at timestamptz, scopes text)
language plpgsql security definer set search_path = app_private, public as $$
begin
  if p_touch then
    update app_private.shop_token t set last_used_at = now() where t.shop_id = p_shop_id;
  end if;
  return query
    select t.shop_id, app_private.b64(t.access_token_enc), t.access_expires_at,
           app_private.b64(t.refresh_token_enc), t.refresh_expires_at, t.scopes
      from app_private.shop_token t where t.shop_id = p_shop_id;
end $$;

create or replace function public.fn_shop_token_put(
  p_shop_id bigint, p_access_enc text, p_access_expires_at timestamptz,
  p_refresh_enc text, p_refresh_expires_at timestamptz, p_scopes text)
returns void language plpgsql security definer set search_path = app_private, public as $$
begin
  insert into app_private.shop_token as t (shop_id, access_token_enc, access_expires_at, refresh_token_enc,
                                           refresh_expires_at, scopes, last_refreshed_at, last_used_at, updated_at)
  values (p_shop_id, decode(p_access_enc, 'base64'), p_access_expires_at, decode(p_refresh_enc, 'base64'),
          p_refresh_expires_at, coalesce(p_scopes, ''), now(), now(), now())
  on conflict (shop_id) do update
     set access_token_enc = excluded.access_token_enc, access_expires_at = excluded.access_expires_at,
         refresh_token_enc = excluded.refresh_token_enc, refresh_expires_at = excluded.refresh_expires_at,
         scopes = excluded.scopes, last_refreshed_at = now(), last_used_at = now(), updated_at = now();
  update public.t_shop_install set granted_scopes = coalesce(p_scopes, ''), updated_at = now() where id = p_shop_id;
  delete from app_private.token_lease where shop_id = p_shop_id;
end $$;

create or replace function public.fn_shop_token_lease(p_shop_id bigint, p_seconds int default 20, p_holder text default '')
returns boolean language sql security definer set search_path = app_private, public as $$
  select coalesce(app_private.fn_try_token_lease(p_shop_id, p_seconds, p_holder), false);
$$;

create or replace function public.fn_shop_token_release(p_shop_id bigint)
returns void language sql security definer set search_path = app_private, public as $$
  delete from app_private.token_lease where shop_id = p_shop_id;
$$;

create or replace function public.fn_shop_token_delete(p_shop_id bigint)
returns void language sql security definer set search_path = app_private, public as $$
  delete from app_private.shop_token where shop_id = p_shop_id;
  delete from app_private.token_lease where shop_id = p_shop_id;
$$;

-- Tokens to refresh in the keepalive job: unused for p_unused_days, or refresh token expiring in 30 days.
create or replace function public.fn_tokens_for_keepalive(p_unused_days int default 60, p_limit int default 100)
returns table(shop_id bigint, shop_domain text)
language sql security definer set search_path = app_private, public as $$
  select t.shop_id, s.shop_domain
    from app_private.shop_token t join public.t_shop_install s on s.id = t.shop_id
   where s.uninstalled_at is null
     and (coalesce(t.last_used_at, t.last_refreshed_at, t.updated_at) < now() - make_interval(days => p_unused_days)
          or t.refresh_expires_at < now() + interval '30 days')
   order by coalesce(t.last_used_at, t.updated_at)
   limit p_limit;
$$;

-- ---------------------------------------------------------------- shop lifecycle
-- Called on every authenticated admin request: creates the shop row on first open and clears
-- uninstalled_at / redacted_at on reinstall (managed install has no install callback).
create or replace function public.fn_shop_session_upsert(p_shop_domain text)
returns table(shop_id bigint, reinstalled boolean, has_profile boolean)
language plpgsql security definer set search_path = public as $$
declare v_id bigint; v_was_uninstalled boolean; v_profile boolean;
begin
  select s.id, s.uninstalled_at is not null,
         s.shop_name is not null and s.profile_refreshed_at > now() - interval '1 day'
    into v_id, v_was_uninstalled, v_profile
    from t_shop_install s where s.shop_domain = lower(p_shop_domain) for update;
  if v_id is null then
    insert into t_shop_install (shop_domain, last_opened_at)
    values (lower(p_shop_domain), now())
    on conflict (shop_domain) do update set last_opened_at = now()
    returning id into v_id;
    v_was_uninstalled := false; v_profile := false;
  else
    update t_shop_install
       set last_opened_at = now(), updated_at = now(),
           uninstalled_at = null, redacted_at = null,
           installed_at = case when uninstalled_at is not null then now() else installed_at end
     where id = v_id;
  end if;
  insert into t_host_settings (shop_id) values (v_id) on conflict do nothing;
  return query select v_id, v_was_uninstalled, coalesce(v_profile, false);
end $$;

create or replace function public.fn_shop_profile_set(p_shop_id bigint, p_gid text, p_name text, p_currency text,
                                                      p_timezone text, p_is_dev_store boolean)
returns void language sql security definer set search_path = public as $$
  update t_shop_install
     set shop_gid = p_gid, shop_name = p_name, currency = p_currency, iana_timezone = p_timezone,
         is_dev_store = coalesce(p_is_dev_store, false), profile_refreshed_at = now(), updated_at = now()
   where id = p_shop_id;
$$;

-- app/uninstalled: delete the token, mark uninstalled (offers stop: fn_host_status = host_unknown),
-- deactivate the shop's advertiser brand (its offers stop being served; assigned codes stay valid).
drop function if exists public.fn_shop_uninstalled(text);
create or replace function public.fn_shop_uninstalled(p_shop_domain text, p_triggered_at timestamptz default null)
returns bigint language plpgsql security definer set search_path = app_private, public as $$
declare v_id bigint; v_since timestamptz;
begin
  -- Stale receipt (review L5, re-review R2): the app was reinstalled after the uninstall moment
  -- (installed_at is reset on reinstall), or an admin session ran well after it. The 10 minute margin on
  -- last_opened_at covers admin requests already in flight when the merchant uninstalled (the 5 s
  -- onboarding poll) and clock skew between Shopify and the DB, so a real uninstall is never ignored
  -- because of them. Worst case for a very quick reinstall: the shop is marked uninstalled once more and
  -- the next admin open clears it again (fn_shop_session_upsert).
  select id, greatest(installed_at, last_opened_at - interval '10 minutes') into v_id, v_since
    from public.t_shop_install where shop_domain = lower(p_shop_domain) for update;
  if v_id is null then return null; end if;
  if p_triggered_at is not null and v_since is not null and p_triggered_at < v_since then
    return null;
  end if;
  update public.t_shop_install
     set uninstalled_at = coalesce(uninstalled_at, now()), updated_at = now()
   where id = v_id;
  delete from app_private.shop_token where shop_id = v_id;
  delete from app_private.token_lease where shop_id = v_id;
  update public.t_partner_brand set is_active = false, updated_at = now() where shop_id = v_id and is_active;
  return v_id;
end $$;

-- app/scopes_update: record the scopes the merchant granted now.
create or replace function public.fn_shop_scopes_update(p_shop_domain text, p_scopes text)
returns bigint language plpgsql security definer set search_path = app_private, public as $$
declare v_id bigint;
begin
  update public.t_shop_install set granted_scopes = coalesce(p_scopes, ''), updated_at = now()
   where shop_domain = lower(p_shop_domain) returning id into v_id;
  if v_id is not null then
    update app_private.shop_token set scopes = coalesce(p_scopes, ''), updated_at = now() where shop_id = v_id;
  end if;
  return v_id;
end $$;

-- Gate for serving offers on a host (SCOPE 7.1 first lines). For builder B's /offers and /claim.
-- 'ok' | 'host_unknown' (never installed, uninstalled or redacted) | 'host_disabled' (merchant turned off)
create or replace function public.fn_host_status(p_shop_domain text)
returns table(status text, shop_id bigint)
language sql stable security definer set search_path = public as $$
  select case
           when s.id is null or s.uninstalled_at is not null or s.redacted_at is not null then 'host_unknown'
           when coalesce(h.offers_enabled, true) = false then 'host_disabled'
           else 'ok'
         end,
         s.id
    from (select 1) one
    left join t_shop_install s on s.shop_domain = lower(p_shop_domain)
    left join t_host_settings h on h.shop_id = s.id;
$$;

-- ---------------------------------------------------------------- admin bootstrap (one round trip)
create or replace function public.fn_admin_bootstrap(p_shop_id bigint)
returns jsonb language sql stable security definer set search_path = app_private, public as $$
  with s as (select * from t_shop_install where id = p_shop_id),
  m as (
    select coalesce(sum(impressions), 0)::int impressions, coalesce(sum(clicks), 0)::int clicks,
           coalesce(sum(serves), 0)::int serves, coalesce(sum(claims), 0)::int claims,
           coalesce(sum(verified_claims), 0)::int verified_claims, coalesce(sum(redemptions), 0)::int redemptions
      from t_daily_metrics
     where host_shop_id = p_shop_id and day >= (now() at time zone 'utc')::date - 29)
  select jsonb_build_object(
    'shop', jsonb_build_object('domain', s.shop_domain, 'name', s.shop_name, 'currency', s.currency,
                               'timezone', s.iana_timezone, 'categories', to_jsonb(s.categories)),
    'isDevStore', s.is_dev_store,
    'roles', jsonb_build_object('host', true, 'advertiser', s.is_advertiser),
    -- step (admin UI contract): 1 = no category yet, 2 = category saved, 3 = finished.
    -- Lead decision: a host with no categories sees no offers, so a category is required to go live.
    'onboarding', jsonb_build_object(
        'step', case when cardinality(s.categories) = 0 then 1 when s.onboarding_step >= 3 then 3 else 2 end,
        'blockSeen', s.block_seen_at is not null,
        'hasCategories', cardinality(s.categories) > 0,
        'live', cardinality(s.categories) > 0 and s.uninstalled_at is null),
    -- live: banner seen by buyers in the last 30 days; waiting: block placed (editor ping) but no
    -- impression yet; not_added: neither. ('missing' is left to a later health check.)
    'health', case when m.impressions > 0 then 'live' when s.block_seen_at is not null then 'waiting' else 'not_added' end,
    'settings', jsonb_build_object(
        'offersEnabled', coalesce(h.offers_enabled, true),
        'allowSameCategory', coalesce(h.allow_same_category, false),
        'approvalMode', coalesce(h.approval_mode, 'auto'),
        'maxOffers', coalesce(h.max_offers, 5),
        'blockedCategories', coalesce((select jsonb_agg(b.category order by b.category)
                                         from t_host_category_block b where b.shop_id = s.id), '[]'::jsonb)),
    'summary30d', jsonb_build_object(
        'from', to_char((now() at time zone 'utc')::date - 29, 'YYYY-MM-DD'),
        'to', to_char((now() at time zone 'utc')::date, 'YYYY-MM-DD'),
        'impressions', m.impressions, 'clicks', m.clicks, 'serves', m.serves, 'claims', m.claims,
        'verifiedClaims', m.verified_claims, 'redemptions', m.redemptions),
    'grantedScopes', coalesce(t.scopes, s.granted_scopes),
    'token', jsonb_build_object('present', t.shop_id is not null, 'accessExpiresAt', t.access_expires_at,
                                'refreshExpiresAt', t.refresh_expires_at)
  )
  from s cross join m
  left join t_host_settings h on h.shop_id = s.id
  left join app_private.shop_token t on t.shop_id = s.id;
$$;

-- ---------------------------------------------------------------- webhooks
-- triggered_at: X-Shopify-Triggered-At (review L5: stale app/uninstalled receipts are ignored).
alter table public.t_webhook_receipt add column if not exists triggered_at timestamptz;

-- Returns 'process' (caller holds a lease and must call fn_webhook_finish), 'duplicate'
-- (already processed or ignored) or 'in_progress' (another worker holds the lease).
drop function if exists public.fn_webhook_receive(text, text, text, jsonb, int);
create or replace function public.fn_webhook_receive(p_webhook_id text, p_shop_domain text, p_topic text,
                                                    p_body jsonb, p_lease_seconds int default 30,
                                                    p_triggered_at timestamptz default null)
returns text language plpgsql security definer set search_path = public as $$
declare v_status text; v_lock timestamptz;
begin
  insert into t_webhook_receipt (webhook_id, shop_domain, topic, body, locked_until, triggered_at)
  values (p_webhook_id, lower(p_shop_domain), p_topic, coalesce(p_body, '{}'::jsonb),
          now() + make_interval(secs => p_lease_seconds), p_triggered_at)
  on conflict (webhook_id) do nothing;
  if found then return 'process'; end if;

  select status, locked_until into v_status, v_lock from t_webhook_receipt where webhook_id = p_webhook_id for update;
  if v_status in ('processed', 'ignored') then return 'duplicate'; end if;
  if v_lock is not null and v_lock > now() then return 'in_progress'; end if;
  update t_webhook_receipt set locked_until = now() + make_interval(secs => p_lease_seconds) where webhook_id = p_webhook_id;
  return 'process';
end $$;

create or replace function public.fn_webhook_finish(p_webhook_id text, p_status text, p_error text default null)
returns void language sql security definer set search_path = public as $$
  update t_webhook_receipt
     set status = p_status, attempts = attempts + 1, error = left(p_error, 500), locked_until = null,
         processed_at = case when p_status in ('processed', 'ignored') then now() else processed_at end
   where webhook_id = p_webhook_id;
$$;

-- Claims a batch of receipts that were never finished (crash) or failed, for jobs/webhook_retry.
drop function if exists public.fn_webhook_retry_claim(int, int, int, int);
create or replace function public.fn_webhook_retry_claim(p_limit int default 20, p_min_age_seconds int default 120,
                                                        p_max_attempts int default 10, p_lease_seconds int default 60)
returns table(webhook_id text, shop_domain text, topic text, body jsonb, attempts smallint, triggered_at timestamptz)
language sql security definer set search_path = public as $$
  update t_webhook_receipt r
     set locked_until = now() + make_interval(secs => p_lease_seconds)
   where r.webhook_id in (
           select x.webhook_id from t_webhook_receipt x
            where x.status in ('received', 'failed')
              and x.received_at < now() - make_interval(secs => p_min_age_seconds)
              and x.attempts < p_max_attempts
              and (x.locked_until is null or x.locked_until < now())
            order by x.received_at
            limit p_limit
            for update skip locked)
  returning r.webhook_id, r.shop_domain, r.topic, r.body, r.attempts, coalesce(r.triggered_at, r.received_at);
$$;

-- ---------------------------------------------------------------- compliance (gdpr fn)
-- customers/redact: remove the buyer's contact from every claim (email, name and the dedupe hash)
-- and from legacy v1 order rows of the requesting shop's brand.
drop function if exists public.fn_customer_redact(text, text, text);
create or replace function public.fn_customer_redact(p_shop_domain text, p_email text, p_contact_hash text,
                                                     p_pids text[] default '{}')
returns int language plpgsql security definer set search_path = public as $$
declare
  v_domain text := lower(coalesce(p_shop_domain, ''));
  v_id bigint;
  n int := 0;
begin
  if v_domain = '' then return 0; end if;
  if coalesce(p_email, '') = '' and coalesce(p_contact_hash, '') = '' and coalesce(cardinality(p_pids), 0) = 0 then
    return 0;
  end if;
  select id into v_id from t_shop_install where shop_domain = v_domain;

  update t_coupon_allocation a
     set contact_email = null, contact_name = null, contact_hash = null
   where (a.contact_email is not null or a.contact_name is not null or a.contact_hash is not null)
     -- this shop's claims only
     and ((v_id is not null and a.host_shop_id = v_id)
          or a.order_public_id in (select l.public_id from t_order_ingest_log l where l.store_identifier = v_domain))
     -- this buyer: by email, by hash, or by one of the orders in orders_to_redact
     and ((coalesce(p_email, '') <> '' and lower(a.contact_email) = lower(p_email))
          or (coalesce(p_contact_hash, '') <> '' and a.contact_hash = p_contact_hash)
          or a.order_public_id = any (coalesce(p_pids, '{}')));
  get diagnostics n = row_count;

  if coalesce(p_email, '') <> '' then
    update t_partner_order o
       set email = null, phone = null, first_name = '', last_name = '', updated_at = now()
      from t_partner_brand b
     where b.id = o.brand_id and b.store_type = 'shopify' and b.store_identifier = v_domain
       and lower(o.email) = lower(p_email);
  end if;
  return n;
end $$;

-- Audit trail for every compliance webhook (same table and columns the v1 gdpr function writes).
create or replace function public.fn_gdpr_log(p_topic text, p_shop_domain text, p_payload jsonb)
returns bigint language sql security definer set search_path = public as $$
  insert into t_gdpr_request (topic, shop_domain, payload)
  values (p_topic, lower(coalesce(p_shop_domain, '')), coalesce(p_payload, '{}'::jsonb))
  returning id;
$$;

create or replace function public.fn_gdpr_processed(p_id bigint)
returns void language sql security definer set search_path = public as $$
  update t_gdpr_request set processed_at = now() where id = p_id and processed_at is null;
$$;

-- shop/redact (48 h after uninstall): delete everything that belongs to the shop except
-- aggregate metrics and financial records (ledger, payouts, billing events are kept for accounting).
create or replace function public.fn_shop_redact(p_shop_domain text)
returns jsonb language plpgsql security definer set search_path = app_private, public as $$
declare
  v_domain text := lower(p_shop_domain);
  v_id bigint;
  v_contacts int := 0;
begin
  select id into v_id from public.t_shop_install where shop_domain = v_domain;

  delete from public.t_webhook_receipt where shop_domain = v_domain;
  update public.t_order_ingest_log set payload = '{}'::jsonb where store_identifier = v_domain and payload <> '{}'::jsonb;

  -- Legacy v1 brand keyed by domain, and v2 brand linked by shop_id.
  update public.t_partner_order o
     set email = null, phone = null, first_name = '', last_name = '', updated_at = now()
    from public.t_partner_brand b
   where b.id = o.brand_id
     and ((b.store_type = 'shopify' and b.store_identifier = v_domain) or (v_id is not null and b.shop_id = v_id));
  update public.t_partner_brand set is_active = false, updated_at = now()
   where (store_type = 'shopify' and store_identifier = v_domain) or (v_id is not null and shop_id = v_id);

  if v_id is not null then
    delete from app_private.shop_token where shop_id = v_id;
    delete from app_private.token_lease where shop_id = v_id;
    delete from app_private.payout_account where shop_id = v_id;
    delete from public.t_host_settings where shop_id = v_id;
    delete from public.t_host_brand_rule where shop_id = v_id;
    delete from public.t_host_category_block where shop_id = v_id;
    delete from public.t_host_order where shop_id = v_id;
    delete from public.t_advertiser_budget where shop_id = v_id;

    -- Buyer contacts captured on our portal for this store's orders.
    update public.t_coupon_allocation set contact_email = null, contact_name = null, contact_hash = null
     where host_shop_id = v_id and (contact_email is not null or contact_name is not null or contact_hash is not null);
    get diagnostics v_contacts = row_count;

    update public.t_shop_install
       set shop_gid = null, shop_name = null, currency = null, iana_timezone = null,
           granted_scopes = '', categories = '{}', onboarding_step = 0, block_seen_at = null,
           is_advertiser = false, is_dev_store = false, profile_refreshed_at = null, uninstalled_at = coalesce(uninstalled_at, now()),
           redacted_at = now(), updated_at = now()
     where id = v_id;
  end if;

  return jsonb_build_object('shopId', v_id, 'contactsRedacted', v_contacts);
end $$;

-- ---------------------------------------------------------------- grants
do $$
declare f text;
begin
  foreach f in array array[
    'public.fn_shop_token_get(bigint, boolean)',
    'public.fn_shop_token_put(bigint, text, timestamptz, text, timestamptz, text)',
    'public.fn_shop_token_lease(bigint, int, text)',
    'public.fn_shop_token_release(bigint)',
    'public.fn_shop_token_delete(bigint)',
    'public.fn_tokens_for_keepalive(int, int)',
    'public.fn_shop_session_upsert(text)',
    'public.fn_shop_profile_set(bigint, text, text, text, text, boolean)',
    'public.fn_shop_uninstalled(text, timestamptz)',
    'public.fn_shop_scopes_update(text, text)',
    'public.fn_host_status(text)',
    'public.fn_admin_bootstrap(bigint)',
    'public.fn_webhook_receive(text, text, text, jsonb, int, timestamptz)',
    'public.fn_webhook_finish(text, text, text)',
    'public.fn_webhook_retry_claim(int, int, int, int)',
    'public.fn_gdpr_log(text, text, jsonb)',
    'public.fn_gdpr_processed(bigint)',
    'public.fn_customer_redact(text, text, text, text[])',
    'public.fn_shop_redact(text)']
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

commit;
