-- Shoperks v2 migration 012: fixes from the independent Update 1 review (docs/v2/review/REVIEW_U1.md).
-- Applies after 001..008, 010, 011. Ships in: Update 1 (same window as the other U1 migrations).
-- Contents (finding ids from the review):
--   H1  fn_banner_state(shop_id): is the shop live (category saved and offers on)? Drives the
--       $app:shoperks/config metafield, which the banner now needs to say {"enabled":true} explicitly.
--   M1  NULL category elements rejected (trigger + check constraints on brands and hosts).
--   M2  fn_offer_context falls back to the shop currency; fn_api_ingest fills a currency sent without an amount.
--   M3  host_shop_id filled on every claim (trigger + backfill); shop/redact also matches claims by order.
--   M5  /offers never carries a claim's code; a code is only returned to the same contact (fn_claim_offer,
--       fn_claim_reveal); fn_rate_check for per-pid and per-IP-hash volume limits on /claim and /ingest.
--   L1, L5 changed function signatures, so they were applied in place in 008 (not deployed yet), which
--       keeps re-applying every migration a no-op: customers/redact scoped to the shop + orders_to_redact,
--       late app/uninstalled ignored (fn_webhook_receive / fn_webhook_retry_claim carry triggered_at).
--   L3  /ingest and /px only store orders for installed hosts (or known v1 brand stores).
--   L4  same contact already holding a deal from another order: 'already_have' (this order stays unclaimed).
-- All functions are service-role only; RLS stays deny-all.

begin;

-- ---------------------------------------------------------------------------------------------
-- M1. Category arrays: no NULL elements, every element a known code
-- ---------------------------------------------------------------------------------------------
create or replace function public.fn_check_categories() returns trigger language plpgsql set search_path = public as $$
begin
  if new.categories is null then
    raise exception 'categories must not be null';
  end if;
  -- "c not in (...)" is NULL (not true) for a NULL element, so check NULLs explicitly.
  if array_position(new.categories, null) is not null then
    raise exception 'null category in %', new.categories;
  end if;
  if exists (select 1 from unnest(new.categories) c where not (c = any (select code from public.t_category))) then
    raise exception 'unknown category in %', new.categories;
  end if;
  if cardinality(new.categories) > 3 then
    raise exception 'at most 3 categories';
  end if;
  return new;
end $$;
revoke all on function public.fn_check_categories() from public, anon, authenticated;

-- Fix any existing NULL elements before adding the constraints (none expected).
update public.t_partner_brand set categories = array_remove(categories, null) where array_position(categories, null) is not null;
update public.t_shop_install  set categories = array_remove(categories, null) where array_position(categories, null) is not null;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'ck_brand_categories_no_null') then
    alter table public.t_partner_brand add constraint ck_brand_categories_no_null check (array_position(categories, null) is null);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'ck_shop_categories_no_null') then
    alter table public.t_shop_install add constraint ck_shop_categories_no_null check (array_position(categories, null) is null);
  end if;
end $$;

-- ---------------------------------------------------------------------------------------------
-- H1. Banner state: live = installed, category saved, offers on
-- ---------------------------------------------------------------------------------------------
-- banner_synced: the value last written to the metafield (null = never, or unknown). The admin rewrites
-- it when it differs from live, after a reinstall, or once a day (heals drift, review L7).
alter table public.t_shop_install
  add column if not exists banner_synced    boolean,
  add column if not exists banner_synced_at timestamptz;

create or replace function public.fn_banner_state(p_shop_id bigint)
returns jsonb language sql stable set search_path = public as $$
  with x as (
    select s.*, (s.uninstalled_at is null and s.redacted_at is null
                 and cardinality(s.categories) > 0 and coalesce(h.offers_enabled, true)) as is_live,
           coalesce(h.offers_enabled, true) as offers_on
      from t_shop_install s left join t_host_settings h on h.shop_id = s.id
     where s.id = p_shop_id)
  select jsonb_build_object(
    'live', x.is_live,
    'hasCategories', cardinality(x.categories) > 0,
    'offersEnabled', x.offers_on,
    'shopGid', x.shop_gid,
    'needsSync', x.banner_synced is distinct from x.is_live or x.banner_synced_at is null
                 or x.banner_synced_at < x.installed_at or x.banner_synced_at < now() - interval '1 day')
  from x;
$$;

create or replace function public.fn_banner_synced(p_shop_id bigint, p_enabled boolean)
returns void language sql set search_path = public as $$
  update t_shop_install set banner_synced = p_enabled, banner_synced_at = now() where id = p_shop_id;
$$;

-- ---------------------------------------------------------------------------------------------
-- M2 + M5. Offer context: shop currency fallback; the claim carries no code
-- ---------------------------------------------------------------------------------------------
create or replace function public.fn_offer_context(p_pid text)
returns jsonb language plpgsql stable set search_path = public as $$
declare
  v_order  record;
  v_host   bigint;
  v_cur    text;
  v_res    jsonb;
begin
  select public_id, store_identifier, order_identifier, payload
    into v_order from t_order_ingest_log where public_id = p_pid;
  if not found then
    return jsonb_build_object('now', now(), 'order', null, 'host', null, 'candidates', '[]'::jsonb,
                              'rules', '{}'::jsonb, 'blockedCategories', '[]'::jsonb);
  end if;
  select id, upper(nullif(currency, '')) into v_host, v_cur from t_shop_install where shop_domain = v_order.store_identifier;
  v_res := fn_host_context(v_host);
  return v_res || jsonb_build_object(
    'order', jsonb_build_object(
       'pid', v_order.public_id, 'shop', v_order.store_identifier, 'orderId', v_order.order_identifier,
       'amount', case when coalesce(v_order.payload ->> 'amount', '') ~ '^[0-9]+(\.[0-9]+)?$'
                      and (v_order.payload ->> 'amount')::numeric > 0
                      then (v_order.payload ->> 'amount')::numeric end,
       -- An order is in the shop's currency unless it said otherwise (same assumption as /host/brands).
       'currency', coalesce(upper(nullif(v_order.payload ->> 'currency', '')), v_cur)),
    'hostOrder', (select jsonb_build_object('totalPrice', h.total_price, 'currency', h.currency)
                    from t_host_order h where h.order_public_id = p_pid and h.shop_id = v_host),
    -- No code here: /offers is reachable by anyone who can guess a pid. The code is only returned
    -- through /claim to the same contact (fn_claim_offer, fn_claim_reveal).
    'claimed', (select jsonb_build_object('dealId', a.deal_id, 'title', d.title,
                         'brand', jsonb_build_object('name', b.name, 'website', b.website), 'validTill', d.valid_till)
                  from t_coupon_allocation a join t_partner_deal d on d.id = a.deal_id
                  join t_partner_brand b on b.id = d.brand_id
                 where a.order_public_id = p_pid limit 1));
end $$;

-- ---------------------------------------------------------------------------------------------
-- M2 + L3. Ingest: only for installed hosts or known v1 brand stores; currency without amount
-- ---------------------------------------------------------------------------------------------
create or replace function public.fn_api_ingest(p_pid text, p_store_type text, p_shop text, p_order text,
                                                p_amount numeric, p_currency text, p_coupon text)
returns jsonb language plpgsql set search_path = public as $$
declare v_host bigint; v_brand bigint;
begin
  -- v2: a public ingest no longer creates t_shop_install rows (anyone could invent hosts), and orders
  -- of domains that never installed Shoperks (and are not a v1 brand store) are not stored at all.
  select id into v_host from t_shop_install where shop_domain = p_shop;
  select id into v_brand from t_partner_brand where store_type = p_store_type::store_type and store_identifier = p_shop;
  if v_host is null and v_brand is null then
    return jsonb_build_object('pid', p_pid, 'hostShopId', null, 'stored', false);
  end if;

  insert into t_order_ingest_log (public_id, store_type, order_identifier, store_identifier, payload)
  values (p_pid, p_store_type::store_type, p_order, p_shop,
          jsonb_build_object('storeType', p_store_type, 'shopDomain', p_shop, 'orderIdentifier', p_order,
                             'amount', p_amount, 'currency', p_currency, 'couponCode', p_coupon))
  on conflict (public_id) do nothing;
  -- A later call that knows the amount or currency fills it in (px ingests first without either).
  if p_amount is not null then
    update t_order_ingest_log
       set payload = payload || jsonb_strip_nulls(jsonb_build_object('amount', p_amount, 'currency', p_currency))
     where public_id = p_pid and coalesce(payload ->> 'amount', '') = '';
  end if;
  if p_currency is not null then
    update t_order_ingest_log
       set payload = payload || jsonb_build_object('currency', p_currency)
     where public_id = p_pid and coalesce(payload ->> 'currency', '') = '';
  end if;

  if v_brand is not null and p_amount is not null then
    insert into t_partner_order (public_id, order_identifier, brand_id, amount, currency, coupon_code)
    values (p_pid, p_order, v_brand, round(p_amount)::bigint, coalesce(p_currency, 'INR'), p_coupon)
    on conflict (public_id) do nothing;
    update t_order_ingest_log set status = 'processed' where public_id = p_pid;
  end if;
  return jsonb_build_object('pid', p_pid, 'hostShopId', v_host, 'stored', true);
end $$;

-- px: unknown shops get the icon and nothing is stored (L3).
create or replace function public.fn_api_px(p_shop text, p_order text, p_pid text)
returns jsonb language plpgsql set search_path = public as $$
declare v_host bigint; v_new boolean := false;
begin
  if p_order is null or p_order = '' or p_order = '0' or p_pid is null then
    update t_shop_install set block_seen_at = coalesce(block_seen_at, now()), updated_at = now()
     where shop_domain = p_shop and uninstalled_at is null and block_seen_at is null;
    return jsonb_build_object('preview', true);
  end if;
  select id into v_host from t_shop_install where shop_domain = p_shop;
  if v_host is null then
    return jsonb_build_object('preview', false, 'impression', false, 'hostShopId', null);
  end if;
  perform fn_api_ingest(p_pid, 'shopify', p_shop, p_order, null, null, null);
  perform pg_advisory_xact_lock(hashtext('px:' || p_pid));
  if not exists (select 1 from t_event_log where event_type = 'impression' and order_public_id = p_pid) then
    insert into t_event_log (event_type, order_public_id, host_shop_id) values ('impression', p_pid, v_host);
    v_new := true;
  end if;
  update t_shop_install set block_seen_at = now(), updated_at = now()
   where id = v_host and block_seen_at is null and uninstalled_at is null;
  return jsonb_build_object('preview', false, 'impression', v_new, 'hostShopId', v_host);
end $$;

-- ---------------------------------------------------------------------------------------------
-- M3. host_shop_id on every claim (also claims made through the live v1 fn_allocate_coupon)
-- ---------------------------------------------------------------------------------------------
create or replace function public.fn_alloc_fill_host() returns trigger language plpgsql set search_path = public as $$
begin
  if new.host_shop_id is null and coalesce(new.order_public_id, '') <> '' then
    select s.id into new.host_shop_id
      from t_order_ingest_log l join t_shop_install s on s.shop_domain = l.store_identifier
     where l.public_id = new.order_public_id;
  end if;
  return new;
end $$;
revoke all on function public.fn_alloc_fill_host() from public, anon, authenticated;
drop trigger if exists trg_alloc_fill_host on public.t_coupon_allocation;
create trigger trg_alloc_fill_host before insert on public.t_coupon_allocation
  for each row execute function public.fn_alloc_fill_host();

-- Backfill claims and events made before Update 1 (or during the rollout window).
update public.t_coupon_allocation a set host_shop_id = s.id
  from public.t_order_ingest_log l join public.t_shop_install s on s.shop_domain = l.store_identifier
 where a.host_shop_id is null and l.public_id = a.order_public_id and a.order_public_id <> '';
update public.t_event_log e set host_shop_id = s.id
  from public.t_order_ingest_log l join public.t_shop_install s on s.shop_domain = l.store_identifier
 where e.host_shop_id is null and e.order_public_id is not null and l.public_id = e.order_public_id;

-- ---------------------------------------------------------------------------------------------
-- M5 + L4. Claim: codes only to the same contact; same contact + same deal from another order
-- ---------------------------------------------------------------------------------------------
create or replace function public.fn_claim_offer(
  p_deal_id bigint, p_pid text, p_host_shop_id bigint,
  p_contact_hash text, p_email text, p_name text)
returns table(status text, code text, deal_title text, brand_name text, brand_website text, valid_till timestamptz)
language plpgsql set search_path = public as $$
declare
  v_deal  record;
  v_brand record;
  v_prev  record;
  v_code_id   bigint;
  v_code_text text;
  v_alloc_id  bigint;
begin
  if p_pid is null or p_pid = '' then
    return query select 'pid_required'::text, null::text, null::text, null::text, null::text, null::timestamptz; return;
  end if;

  -- Idempotency 1: this order already claimed (any deal). The code goes back only to the contact that
  -- made the claim (the pid is guessable: shop domain plus order number). Others learn only that the
  -- order already claimed, and which offer.
  select a.*, d.title, d.valid_till as vt, b.name as bname, b.website as bweb
    into v_prev
    from t_coupon_allocation a join t_partner_deal d on d.id = a.deal_id join t_partner_brand b on b.id = d.brand_id
   where a.order_public_id = p_pid;
  if found then
    if v_prev.contact_hash is distinct from p_contact_hash or v_prev.contact_hash is null then
      return query select 'already_claimed'::text, null::text, v_prev.title, v_prev.bname, v_prev.bweb, v_prev.vt; return;
    end if;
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

  -- Idempotency 2: same contact already holds this deal from another order. They get their code back
  -- (same contact), but this order is NOT recorded as claimed: 'already_have' (L4).
  select * into v_prev from t_coupon_allocation where deal_id = p_deal_id and contact_hash = p_contact_hash;
  if found then
    return query select 'already_have'::text, v_prev.code, v_deal.title, v_brand.name, v_brand.website, v_deal.valid_till; return;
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

  update t_coupon_allocation a set verified_at = now()
    from t_host_order h where a.id = v_alloc_id and h.order_public_id = p_pid and h.shop_id = p_host_shop_id;

  return query select 'ok'::text, coalesce(v_code_text, v_deal.code), v_deal.title, v_brand.name, v_brand.website, v_deal.valid_till;
exception when unique_violation then
  -- A concurrent claim won the race (same order, or same contact + deal). Re-read the winner with the
  -- same rules as above: the code only goes to the same contact.
  return query
    select case when a.order_public_id = p_pid and a.deal_id = p_deal_id and a.contact_hash = p_contact_hash then 'ok'
                when a.order_public_id = p_pid then 'already_claimed'
                else 'already_have' end::text,
           case when a.contact_hash = p_contact_hash then a.code end,
           d.title, b.name, b.website, d.valid_till
      from t_coupon_allocation a join t_partner_deal d on d.id = a.deal_id join t_partner_brand b on b.id = d.brand_id
     where a.order_public_id = p_pid
        or (a.deal_id = p_deal_id and a.contact_hash = p_contact_hash)
     order by (a.order_public_id = p_pid) desc
     limit 1;
end $$;

-- Show an existing claim again (portal "already claimed" state). Never creates a claim.
create or replace function public.fn_claim_reveal(p_pid text, p_contact_hash text)
returns table(status text, code text, deal_title text, brand_name text, brand_website text, valid_till timestamptz)
language sql stable set search_path = public as $$
  select 'ok'::text, a.code, d.title, b.name, b.website, d.valid_till
    from t_coupon_allocation a join t_partner_deal d on d.id = a.deal_id join t_partner_brand b on b.id = d.brand_id
   where a.order_public_id = p_pid and coalesce(p_pid, '') <> ''
     and a.contact_hash is not null and a.contact_hash = p_contact_hash
   limit 1;
$$;

-- ---------------------------------------------------------------------------------------------
-- M5. Volume limits for the public api (fixed windows, cheap upsert). Keys are hashed by the api
-- (no raw IPs stored). Rows older than a day are dropped opportunistically.
-- ---------------------------------------------------------------------------------------------
create unlogged table if not exists public.t_api_rate (
  bucket        text        not null,
  window_start  timestamptz not null,
  hits          int         not null default 0,
  primary key (bucket, window_start)
);
alter table public.t_api_rate enable row level security;

-- Counts one hit on every key and answers true when all of them are still within their limit.
create or replace function public.fn_rate_check(p_keys text[], p_limits int[], p_windows int[])
returns boolean language plpgsql set search_path = public as $$
declare
  i int;
  v_start timestamptz;
  v_hits int;
  v_ok boolean := true;
begin
  if p_keys is null or cardinality(p_keys) = 0 then return true; end if;
  if cardinality(p_limits) <> cardinality(p_keys) or cardinality(p_windows) <> cardinality(p_keys) then
    raise exception 'fn_rate_check: arrays must have the same length';
  end if;
  for i in 1 .. cardinality(p_keys) loop
    continue when p_keys[i] is null or p_keys[i] = '';
    v_start := to_timestamp(floor(extract(epoch from now()) / greatest(p_windows[i], 1)) * greatest(p_windows[i], 1));
    insert into t_api_rate as r (bucket, window_start, hits) values (p_keys[i], v_start, 1)
    on conflict (bucket, window_start) do update set hits = r.hits + 1
    returning r.hits into v_hits;
    if v_hits > p_limits[i] then v_ok := false; end if;
  end loop;
  if random() < 0.01 then
    delete from t_api_rate where window_start < now() - interval '1 day';
  end if;
  return v_ok;
end $$;

-- Re-review R1: per-host daily claim cap tied to impressions. Every real claim follows a banner view
-- (one /px impression per order), so claims today may exceed impressions today only by p_slack. Uses
-- idx_alloc_host_time and idx_event_host_time.
create or replace function public.fn_host_claim_cap_ok(p_host_shop_id bigint, p_slack int default 25)
returns boolean language sql stable set search_path = public as $$
  with d as (select ((now() at time zone 'utc')::date)::timestamp at time zone 'utc' as since)
  select (select count(*) from t_coupon_allocation a, d
           where a.host_shop_id = p_host_shop_id and a.allocated_at >= d.since)
       < (select count(*) from t_event_log e, d
           where e.host_shop_id = p_host_shop_id and e.event_type = 'impression' and e.created_at >= d.since)
         + greatest(p_slack, 0);
$$;

-- ---------------------------------------------------------------------------------------------
-- M3. shop/redact also matches claims by the store's orders (v1-path claims had no host_shop_id)
-- ---------------------------------------------------------------------------------------------
create or replace function public.fn_shop_redact(p_shop_domain text)
returns jsonb language plpgsql security definer set search_path = app_private, public as $$
declare
  v_domain text := lower(p_shop_domain);
  v_id bigint;
  v_contacts int := 0;
begin
  select id into v_id from public.t_shop_install where shop_domain = v_domain;

  -- Buyer contacts captured on our portal for this store's orders: by host id and by order (before
  -- the ingest payload is cleared below; store_identifier stays, so the order match works either way).
  update public.t_coupon_allocation a set contact_email = null, contact_name = null, contact_hash = null
   where (a.contact_email is not null or a.contact_name is not null or a.contact_hash is not null)
     and ((v_id is not null and a.host_shop_id = v_id)
          or a.order_public_id in (select l.public_id from public.t_order_ingest_log l where l.store_identifier = v_domain));
  get diagnostics v_contacts = row_count;

  delete from public.t_webhook_receipt where shop_domain = v_domain;
  update public.t_order_ingest_log set payload = '{}'::jsonb where store_identifier = v_domain and payload <> '{}'::jsonb;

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

    update public.t_shop_install
       set shop_gid = null, shop_name = null, currency = null, iana_timezone = null,
           granted_scopes = '', categories = '{}', onboarding_step = 0, block_seen_at = null,
           is_advertiser = false, is_dev_store = false, profile_refreshed_at = null, uninstalled_at = coalesce(uninstalled_at, now()),
           redacted_at = now(), updated_at = now()
     where id = v_id;
  end if;

  return jsonb_build_object('shopId', v_id, 'contactsRedacted', v_contacts);
end $$;

-- ---------------------------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------------------------
do $$ declare f text; begin
  foreach f in array array[
    'fn_banner_state(bigint)', 'fn_banner_synced(bigint, boolean)', 'fn_offer_context(text)',
    'fn_api_ingest(text, text, text, text, numeric, text, text)', 'fn_api_px(text, text, text)',
    'fn_claim_offer(bigint, text, bigint, text, text, text)', 'fn_claim_reveal(text, text)',
    'fn_rate_check(text[], int[], int[])', 'fn_host_claim_cap_ok(bigint, int)', 'fn_shop_redact(text)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

commit;
