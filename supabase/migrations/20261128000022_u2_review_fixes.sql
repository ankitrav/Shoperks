-- Shoperks v2 Update 2 migration 022: fixes for the independent review of Update 2 (docs/v2/review/REVIEW_U2.md).
-- Applies after 001..021. Not applied anywhere yet. Additive; re-applying is a no-op. Service role only; every new
-- table has RLS on and no policies.
--
--  H1  Brand and offer changes after approval go through review. Changes to a brand's name, tagline, logo, website or
--      categories, and to an offer's title, description or image, are held in t_brand_revision; the live row keeps
--      its approved values until Shoperks approves the revision (fn_review_revision). While a category change is
--      pending, competitor rules use the UNION of the live and the pending categories (competitorCategories), so a
--      brand can only be hidden more, never less. The brand website must be on the advertiser's own shop domain
--      (myshopify) or its verified primary domain (fn_brand_website_ok). Founder queue: fn_review_queue.
--  M1  fn_claim_offer (the function api v6 calls) now refuses unique codes for unverified, cancelled or stale host
--      orders and refuses lift-test link serves, so an api rollback can never issue a code for a made-up order.
--      fn_claim_offer_core is the old body (allocation mechanics only); only fn_claim_offer and tests call it.
--  M2  t_offer_serve.lift_excluded: serves kept out of the lift test because the order had no other claimable
--      offer; fn_record_serves_v2 takes p_excluded; fn_lift_counts skips excluded serves in both arms.
--  M3  A host order that is cancelled, voided, fully refunded or older than 30 days does not unlock a unique code
--      (fn_host_order_state, fn_host_order_verified). A claim whose host order is cancelled later keeps its code
--      (the buyer may still use it; the advertiser pays only for a redemption) and is marked
--      t_coupon_allocation.host_order_cancelled_at, so Update 3 host earnings never count it (SCOPE.md 7.5).
--  M4  shop/redact and customers/redact cover the Update 2 tables.
--  L2  A retried code import never marks a "taken" code available without an owner check (fn_code_owner_*).
--  L3  fn_lift_counts sums revenue per serve before squaring (Q = sum of per-serve revenue squared).
--  L4  fn_order_apply derives the pid from (sending shop, order id) in SQL; a caller-supplied pid is ignored.
--  L6  Advertiser metrics by host category: a bucket needs 3 stores over a fixed trailing 90-day window of all the
--      brand's offers AND 3 stores in the requested rows (differencing ranges is still possible in principle; no
--      bucket ever names a store).
--  L7  fn_advertiser_state: search_path ends with pg_temp.
-- (L9, all U2 behaviour flags seeded off, is fixed in 013's seed itself: 013 was never applied anywhere.)

begin;

-- ------------------------------------------------------------------------------------------- L4. pid in SQL
-- Same formula as publicId() in api/lib/handlers.ts and _shared/orders.ts: base64url, no padding, of
-- "<store_type>:<order id>:<store>".
create or replace function public.fn_public_id(p_store_type text, p_order_id text, p_store text)
returns text language sql immutable set search_path = public as $$
  select translate(rtrim(replace(encode(convert_to(p_store_type || ':' || p_order_id || ':' || p_store, 'UTF8'), 'base64'),
                                 E'\n', ''), '='), '+/', '-_');
$$;

-- The numeric Shopify order id inside a portal pid of this shop, or null (other shop, other format, garbage).
create or replace function public.fn_pid_order_id(p_pid text, p_shop_domain text)
returns bigint language plpgsql immutable set search_path = public as $$
declare v text; m text[];
begin
  if coalesce(p_pid, '') !~ '^[A-Za-z0-9_-]{8,}$' or length(p_pid) > 400 then return null; end if;
  v := convert_from(decode(translate(p_pid, '-_', '+/') || repeat('=', (4 - length(p_pid) % 4) % 4), 'base64'), 'UTF8');
  m := regexp_match(v, '^shopify:([1-9][0-9]{0,18}):(.+)$');
  if m is null or m[2] <> lower(coalesce(p_shop_domain, '')) then return null; end if;
  return m[1]::bigint;
exception when others then
  return null;
end $$;

-- ------------------------------------------------------------------------------------------- M3. host order state
alter table public.t_coupon_allocation
  add column if not exists host_order_cancelled_at timestamptz;   -- host order cancelled/voided/refunded after the claim

-- 'verified' only for a live host order of this shop: not cancelled, not voided, not fully refunded, created in the
-- last 30 days. 'cancelled' and 'stale' are final answers (no retry); 'none' means wait for the webhook or JIT.
create or replace function public.fn_host_order_state(p_pid text, p_host_shop_id bigint)
returns text language sql stable set search_path = public as $$
  select coalesce((
    select case
             when h.cancelled_at is not null or lower(coalesce(h.financial_status, '')) in ('voided', 'refunded')
                  or (h.total_price > 0 and h.refunded_amount >= h.total_price - 0.01) then 'cancelled'
             when h.order_created_at < now() - interval '30 days' then 'stale'
             else 'verified' end
      from t_host_order h where h.order_public_id = p_pid and h.shop_id = p_host_shop_id), 'none');
$$;

create or replace function public.fn_host_order_verified(p_pid text, p_host_shop_id bigint)
returns boolean language sql stable set search_path = public as $$
  select fn_host_order_state(p_pid, p_host_shop_id) = 'verified';
$$;

-- Claims made before the host order was cancelled keep their code but are marked (any writer of t_host_order:
-- orders webhooks, refunds, reconcile, JIT lookup).
create or replace function public.fn_host_order_mark_cancelled() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.cancelled_at is not null or lower(coalesce(new.financial_status, '')) in ('voided', 'refunded')
     or (new.total_price > 0 and new.refunded_amount >= new.total_price - 0.01) then
    update t_coupon_allocation set host_order_cancelled_at = now()
     where order_public_id = new.order_public_id and host_shop_id = new.shop_id and host_order_cancelled_at is null;
  end if;
  return new;
end $$;
revoke all on function public.fn_host_order_mark_cancelled() from public, anon, authenticated;
drop trigger if exists trg_host_order_cancelled on public.t_host_order;
create trigger trg_host_order_cancelled
  after insert or update of cancelled_at, financial_status, refunded_amount on public.t_host_order
  for each row execute function public.fn_host_order_mark_cancelled();

-- ------------------------------------------------------------------------------------------- M1. safe claim for every api version
-- The 015 body, unchanged, under a new name: allocation mechanics only (one claim per order, race-safe code pop).
-- Callers: fn_claim_offer below, and DB tests of the allocation mechanics. Never called by an edge function directly.
create or replace function public.fn_claim_offer_core(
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
  v_cohort    t_discount_cohort;
  v_code_cohort bigint;
  v_expires   timestamptz;
begin
  if p_pid is null or p_pid = '' then
    return query select 'pid_required'::text, null::text, null::text, null::text, null::text, null::timestamptz; return;
  end if;

  select a.*, d.title, coalesce(a.expires_at, d.valid_till) as vt, b.name as bname, b.website as bweb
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

  select * into v_prev from t_coupon_allocation where deal_id = p_deal_id and contact_hash = p_contact_hash;
  if found then
    return query select 'already_have'::text, v_prev.code, v_deal.title, v_brand.name, v_brand.website,
                        coalesce(v_prev.expires_at, v_deal.valid_till); return;
  end if;

  if v_deal.status <> 'live' or not v_deal.is_active or now() > v_deal.end_time or now() > v_deal.valid_till
     or v_brand.review_status <> 'approved' or not v_brand.is_active then
    return query select 'expired'::text, null::text, v_deal.title, v_brand.name, v_brand.website, v_deal.valid_till; return;
  end if;
  if v_deal.allocated_count >= v_deal.max_allocations then
    return query select 'sold_out'::text, null::text, v_deal.title, v_brand.name, v_brand.website, v_deal.valid_till; return;
  end if;

  v_expires := v_deal.valid_till;
  if v_deal.code_mode = 'unique' then
    v_cohort := fn_current_cohort(p_deal_id);
    select ic.id, ic.code, ic.cohort_id into v_code_id, v_code_text, v_code_cohort from t_issued_code ic
     where ic.deal_id = p_deal_id and ic.status = 'available'
       and (ic.cohort_id is null or ic.cohort_id = v_cohort.id)
     order by ic.id limit 1 for update skip locked;
    if v_code_id is null then
      return query select 'sold_out'::text, null::text, v_deal.title, v_brand.name, v_brand.website, v_deal.valid_till; return;
    end if;
    if v_code_cohort is not null then v_expires := v_cohort.code_expires_at; end if;
  end if;

  insert into t_coupon_allocation (deal_id, order_public_id, host_shop_id, contact_hash, contact_email, contact_name,
                                   consent_given, issued_code_id, code, expires_at)
  values (p_deal_id, p_pid, p_host_shop_id, p_contact_hash, p_email, nullif(p_name,''), true,
          v_code_id, coalesce(v_code_text, v_deal.code), v_expires)
  returning id into v_alloc_id;

  if v_code_id is not null then
    update t_issued_code set status = 'assigned', allocation_id = v_alloc_id, assigned_at = now() where id = v_code_id;
  end if;
  update t_partner_deal set allocated_count = allocated_count + 1, updated_at = now() where id = p_deal_id;
  insert into t_event_log (event_type, brand_id, deal_id, order_public_id, host_shop_id)
    values ('coupon_allocated', v_deal.brand_id, p_deal_id, p_pid, p_host_shop_id);

  update t_coupon_allocation a set verified_at = now()
    from t_host_order h where a.id = v_alloc_id and h.order_public_id = p_pid and h.shop_id = p_host_shop_id;

  return query select 'ok'::text, coalesce(v_code_text, v_deal.code), v_deal.title, v_brand.name, v_brand.website, v_expires;
exception when unique_violation then
  return query
    select case when a.order_public_id = p_pid and a.deal_id = p_deal_id and a.contact_hash = p_contact_hash then 'ok'
                when a.order_public_id = p_pid then 'already_claimed'
                else 'already_have' end::text,
           case when a.contact_hash = p_contact_hash then a.code end,
           d.title, b.name, b.website, coalesce(a.expires_at, d.valid_till)
      from t_coupon_allocation a join t_partner_deal d on d.id = a.deal_id join t_partner_brand b on b.id = d.brand_id
     where a.order_public_id = p_pid
        or (a.deal_id = p_deal_id and a.contact_hash = p_contact_hash)
     order by (a.order_public_id = p_pid) desc
     limit 1;
end $$;

-- What api v6 (and v7 through fn_claim_offer_v2) calls. Unique codes only for a verified host order of this shop
-- (review U2 M1, U1 M5) and never for a lift-test link serve; an order that already holds a claim goes straight to
-- the core so retries get the same answer. Shared-code (legacy) deals are unchanged.
create or replace function public.fn_claim_offer(
  p_deal_id bigint, p_pid text, p_host_shop_id bigint,
  p_contact_hash text, p_email text, p_name text)
returns table(status text, code text, deal_title text, brand_name text, brand_website text, valid_till timestamptz)
language plpgsql set search_path = public as $$
#variable_conflict use_column
declare v_mode text; v_state text;
begin
  -- review U2 M1 wrapper
  select d.code_mode into v_mode from t_partner_deal d where d.id = p_deal_id;
  if v_mode = 'unique' and coalesce(p_pid, '') <> ''
     and not exists (select 1 from t_coupon_allocation a where a.order_public_id = p_pid) then
    if exists (select 1 from t_offer_serve s where s.order_public_id = p_pid and s.deal_id = p_deal_id and s.arm = 'link') then
      return query select 'not_available'::text, null::text, null::text, null::text, null::text, null::timestamptz;
      return;
    end if;
    v_state := case when p_host_shop_id is null then 'none' else fn_host_order_state(p_pid, p_host_shop_id) end;
    if v_state <> 'verified' then
      return query select case when v_state in ('cancelled', 'stale') then 'order_cancelled' else 'order_unverified' end::text,
                          null::text, null::text, null::text, null::text, null::timestamptz;
      return;
    end if;
  end if;
  return query select * from fn_claim_offer_core(p_deal_id, p_pid, p_host_shop_id, p_contact_hash, p_email, p_name);
end $$;

-- ------------------------------------------------------------------------------------------- M2. lift exclusions
alter table public.t_offer_serve
  add column if not exists lift_excluded boolean not null default false;

-- Re-review R4: the 016 signature is kept (a wrapper, below) and the new one has no default, so neither call shape is
-- ambiguous and no function a running api calls is dropped (no PostgREST schema-cache gap whenever 022 is applied).
drop function if exists public.fn_record_serves_v2(text, bigint, bigint[], text[], boolean[]);
create or replace function public.fn_record_serves_v2(p_pid text, p_host_shop_id bigint, p_deal_ids bigint[], p_arms text[],
                                                      p_excluded boolean[])
returns table(deal_id bigint, ref_token text, arm text) language plpgsql set search_path = public as $$
#variable_conflict use_column
begin
  if p_arms is not null and cardinality(p_arms) <> cardinality(p_deal_ids) then
    raise exception 'p_arms length must match p_deal_ids';
  end if;
  if p_excluded is not null and cardinality(p_excluded) <> cardinality(p_deal_ids) then
    raise exception 'p_excluded length must match p_deal_ids';
  end if;
  insert into t_offer_serve (order_public_id, deal_id, host_shop_id, position, ref_token, arm, lift_excluded)
  select p_pid, x.deal_id, p_host_shop_id, x.pos::smallint,
         substr(replace(gen_random_uuid()::text, '-', ''), 1, 16),
         coalesce(p_arms[x.pos], 'coupon'),
         -- an excluded serve is never a link serve
         coalesce(p_excluded[x.pos], false) and coalesce(p_arms[x.pos], 'coupon') = 'coupon'
    from unnest(p_deal_ids) with ordinality as x(deal_id, pos)
  on conflict (order_public_id, deal_id) do update
     set ref_token = coalesce(t_offer_serve.ref_token, excluded.ref_token);  -- arm and exclusion never change
  return query
    select s.deal_id, s.ref_token, s.arm from t_offer_serve s
     where s.order_public_id = p_pid and s.deal_id = any (p_deal_ids);
end $$;

create or replace function public.fn_record_serves_v2(p_pid text, p_host_shop_id bigint, p_deal_ids bigint[], p_arms text[])
returns table(deal_id bigint, ref_token text, arm text) language sql set search_path = public as $$
  select * from public.fn_record_serves_v2(p_pid, p_host_shop_id, p_deal_ids, p_arms, null::boolean[]);
$$;

-- Re-review R2: a stored link serve whose order has nothing else left to claim (the other offer sold out or ended) is
-- turned into an excluded coupon serve: the buyer can claim it, and it counts in neither lift arm.
create or replace function public.fn_serve_release_link(p_pid text, p_deal_ids bigint[])
returns int language sql set search_path = public as $$
  with u as (update t_offer_serve set arm = 'coupon', lift_excluded = true
              where order_public_id = p_pid and deal_id = any (p_deal_ids) and arm = 'link' returning 1)
  select count(*)::int from u;
$$;

-- ------------------------------------------------------------------------------------------- L3 + M2. lift counts
-- Per-arm counts for one deal over serves in [p_from, p_to] (UTC days). Serves excluded from the test (M2) are
-- left out of BOTH arms. Revenue is summed per serve first (one serve token can bring several orders), so
-- S = sum of per-serve revenue and Q = sum of its squares (review L3).
create or replace function public.fn_lift_counts(p_deal_id bigint, p_from date, p_to date)
returns table(arm text, serves bigint, orders_token bigint, orders_any bigint,
              gmv_token numeric, gmv_token_sq numeric, claims bigint)
language sql stable set search_path = public as $$
  with s as (
    select s.order_public_id, s.arm from t_offer_serve s
     where s.deal_id = p_deal_id and not s.lift_excluded
       and s.served_at >= (p_from::timestamp at time zone 'utc') and s.served_at < ((p_to + 1)::timestamp at time zone 'utc')
  ), o as (
    select a.serve_pid,
           bool_or(a.matched_by in ('token','token_and_code')) as tok,
           coalesce(sum(a.order_total) filter (where a.matched_by in ('token','token_and_code')), 0) as gmv_tok
      from t_attributed_order a
     where a.deal_id = p_deal_id and a.status = 'confirmed'
     group by a.serve_pid
  )
  select s.arm,
         count(*),
         count(*) filter (where o.tok),
         count(o.serve_pid),
         coalesce(sum(o.gmv_tok) filter (where o.tok), 0),
         coalesce(sum(o.gmv_tok * o.gmv_tok) filter (where o.tok), 0),
         (select count(*) from t_coupon_allocation c where c.deal_id = p_deal_id
             and c.order_public_id in (select order_public_id from s s2 where s2.arm = s.arm))
    from s left join o on o.serve_pid = s.order_public_id
   group by s.arm;
$$;


-- ------------------------------------------------------------------------------------------- H1. review after approval
-- One pending revision per brand (deal_id null: brand fields) and per offer (deal_id set: offer copy).
-- fields: brand {name, tagline, logo, website, categories} | offer {title, description, image}.
create table if not exists public.t_brand_revision (
  id            bigint generated always as identity primary key,
  brand_id      bigint not null references public.t_partner_brand(id) on delete cascade,
  deal_id       bigint references public.t_partner_deal(id) on delete cascade,
  fields        jsonb  not null check (jsonb_typeof(fields) = 'object'),
  status        text   not null default 'pending' check (status in ('pending','approved','rejected','withdrawn')),
  submitted_at  timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  decided_at    timestamptz,
  note          text
);
create unique index if not exists uq_brand_revision_pending
  on public.t_brand_revision (brand_id, coalesce(deal_id, 0)) where status = 'pending';
alter table public.t_brand_revision enable row level security;

-- Offer copy of approved brands is post-moderated when new (SCOPE_U2: only a brand's first offer waits for
-- review) and pre-moderated when edited. copy_reviewed_at: Shoperks looked at this offer's current copy.
alter table public.t_partner_deal add column if not exists copy_reviewed_at timestamptz;

-- The brand website must be on the advertiser's own store: its myshopify domain or its verified primary domain
-- (Shopify shop.primaryDomain, stored by fn_advertiser_enable), with or without "www.". https only, no port, no
-- credentials.
create or replace function public.fn_brand_website_ok(p_shop_id bigint, p_url text)
returns boolean language sql stable set search_path = public as $$
  select coalesce((
    select h is not null and (h = s.shop_domain or h = s.primary_domain
           or (s.primary_domain is not null and (h = 'www.' || s.primary_domain or 'www.' || h = s.primary_domain)))
      from t_shop_install s,
           lateral (select lower((regexp_match(coalesce(p_url, ''), '^https://([a-zA-Z0-9.-]+)(?:[/?#].*)?$'))[1]) h) x
     where s.id = p_shop_id), false);
$$;

-- Live categories plus the categories of a pending brand revision: what competitor rules must use.
create or replace function public.fn_brand_competitor_categories(p_brand_id bigint)
returns text[] language sql stable set search_path = public as $$
  select array(select distinct c from (
           select unnest(b.categories) c from t_partner_brand b where b.id = p_brand_id
           union all
           select jsonb_array_elements_text(r.fields -> 'categories') from t_brand_revision r
            where r.brand_id = p_brand_id and r.deal_id is null and r.status = 'pending'
              and jsonb_typeof(r.fields -> 'categories') = 'array') x
         where c is not null order by c);
$$;

create or replace function public.fn_revision_json(p_brand_id bigint, p_deal_id bigint)
returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object('fields', r.fields, 'submittedAt', r.submitted_at)
    from t_brand_revision r
   where r.brand_id = p_brand_id and r.deal_id is not distinct from p_deal_id and r.status = 'pending';
$$;

-- Merges changed review fields into the pending revision of (brand, deal). p_live: the live values of the same keys.
-- Keys whose new value equals the live value are dropped (an advertiser who undoes a change withdraws it).
-- Returns the pending revision fields after the merge ('{}' when nothing waits).
create or replace function public.fn_revision_merge(p_brand_id bigint, p_deal_id bigint, p_changes jsonb, p_live jsonb)
returns jsonb language plpgsql set search_path = public as $$
declare v_rev t_brand_revision; v_fields jsonb; k text;
begin
  select * into v_rev from t_brand_revision
   where brand_id = p_brand_id and deal_id is not distinct from p_deal_id and status = 'pending' for update;
  v_fields := coalesce(v_rev.fields, '{}'::jsonb) || coalesce(p_changes, '{}'::jsonb);
  for k in select jsonb_object_keys(v_fields) loop
    if (v_fields -> k) = (p_live -> k) then v_fields := v_fields - k; end if;
  end loop;
  if v_rev.id is null then
    if v_fields <> '{}'::jsonb then
      insert into t_brand_revision (brand_id, deal_id, fields) values (p_brand_id, p_deal_id, v_fields);
    end if;
  elsif v_fields = '{}'::jsonb then
    update t_brand_revision set status = 'withdrawn', decided_at = now(), updated_at = now() where id = v_rev.id;
  else
    update t_brand_revision set fields = v_fields, updated_at = now() where id = v_rev.id;
  end if;
  return v_fields;
end $$;

create or replace function public.fn_sorted_cats(p jsonb)
returns jsonb language sql immutable set search_path = public as $$
  select coalesce(jsonb_agg(c order by c), '[]'::jsonb) from (select distinct jsonb_array_elements_text(p) c) x;
$$;

-- Brand shape for the admin API: 014 fields plus pendingReview ({fields, submittedAt} or null).
create or replace function public.fn_advertiser_brand_json(p_brand_id bigint)
returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object(
    'brandId', b.id::text, 'name', b.name, 'tagline', coalesce(b.tagline, ''), 'logo', b.logo, 'website', b.website,
    'supportEmail', b.support_email, 'categories', to_jsonb(b.categories), 'reviewStatus', b.review_status,
    'isActive', b.is_active, 'discountLinkForceCopy', b.discount_link_force_copy,
    'discountLink', jsonb_build_object(
       'mode', case when b.discount_link_force_copy then 'copy' else b.discount_link_mode end,
       'host', b.discount_link_host, 'checkedAt', b.discount_link_checked_at),
    'pendingReview', fn_revision_json(b.id, null))
  from t_partner_brand b where b.id = p_brand_id;
$$;

-- Offer shape: 015 fields plus pendingReview (pending copy change or null).
create or replace function public.fn_advertiser_offer_json(p_deal_id bigint)
returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object(
    'id', d.id::text, 'version', d.version, 'status', d.status, 'title', d.title, 'description', d.description,
    'image', d.image, 'discountType', d.discount_type, 'discountValue', d.discount_value, 'currency', d.currency,
    'redeemMinSubtotal', d.redeem_min_subtotal, 'showMinHostOrder', d.min_order_amount,
    'startsAt', d.start_time, 'endsAt', d.end_time, 'validityDays', d.validity_days,
    'maxClaims', d.max_allocations, 'claimed', d.allocated_count, 'codePrefix', d.code_prefix,
    'combinesWith', d.combines_with, 'liftTest', d.lift_test, 'createdAt', d.created_at,
    'replacesId', (select p.id::text from t_partner_deal p where p.replaced_by_deal_id = d.id limit 1),
    'replacedById', d.replaced_by_deal_id::text, 'pendingReview', fn_revision_json(d.brand_id, d.id),
    'pool', jsonb_build_object(
       'available', (select count(*) from t_issued_code c where c.deal_id = d.id and c.status = 'available'),
       'assigned',  (select count(*) from t_issued_code c where c.deal_id = d.id and c.status = 'assigned'),
       'redeemed',  (select count(*) from t_issued_code c where c.deal_id = d.id and c.status = 'redeemed')),
    'cohort', (select jsonb_build_object('no', c.cohort_no, 'expiresAt', c.code_expires_at,
                                         'available', (select count(*) from t_issued_code ic
                                                        where ic.cohort_id = c.id and ic.status = 'available'))
                 from fn_current_cohort(d.id) c where c.id is not null))
  from t_partner_deal d where d.id = p_deal_id;
$$;

-- Create or update the shop's brand (014 contract). New: once the brand is approved, name, tagline, logo, website
-- and categories changes wait in a revision (live values stay); the website must be on the shop's own domain.
create or replace function public.fn_advertiser_brand_put(p_shop_id bigint, p_patch jsonb)
returns jsonb language plpgsql set search_path = public as $$
declare v_shop record; v_id bigint; v_cats text[]; v_b t_partner_brand; v_changes jsonb := '{}'::jsonb; v_live jsonb;
        k text;
begin
  select * into v_shop from t_shop_install where id = p_shop_id;
  if not found or v_shop.uninstalled_at is not null then return jsonb_build_object('error', 'shop_unknown'); end if;
  if not (v_shop.is_advertiser and v_shop.advertiser_enabled_at is not null) then
    return jsonb_build_object('error', 'advertiser_not_enabled');
  end if;
  if p_patch ? 'categories' then
    select coalesce(array_agg(distinct x order by x), '{}') into v_cats from jsonb_array_elements_text(p_patch -> 'categories') x;
    if cardinality(v_cats) < 1 or cardinality(v_cats) > 3
       or exists (select 1 from unnest(v_cats) c where c not in (select code from t_category)) then
      return jsonb_build_object('error', 'invalid_categories');
    end if;
  end if;
  -- Re-review R5: an unchanged website (live or already pending) is not re-checked, so a legacy brand whose stored
  -- address is on another domain can still save other fields; a CHANGED website must be on the shop's own store.
  if p_patch ? 'website'
     and not exists (select 1 from t_partner_brand b where b.shop_id = p_shop_id and b.website = p_patch ->> 'website')
     and not exists (select 1 from t_brand_revision r join t_partner_brand b on b.id = r.brand_id
                      where b.shop_id = p_shop_id and r.deal_id is null and r.status = 'pending'
                        and r.fields ->> 'website' = p_patch ->> 'website')
     and not fn_brand_website_ok(p_shop_id, p_patch ->> 'website') then
    return jsonb_build_object('error', 'website_not_own_domain');
  end if;

  select id into v_id from t_partner_brand where shop_id = p_shop_id;
  if v_id is null then
    select id into v_id from t_partner_brand
     where store_type = 'shopify' and store_identifier = v_shop.shop_domain and shop_id is null;
    if v_id is not null then
      update t_partner_brand set shop_id = p_shop_id, updated_at = now() where id = v_id;
    end if;
  end if;

  begin
    if v_id is null then
      if not (p_patch ? 'name' and p_patch ? 'website' and v_cats is not null) then
        return jsonb_build_object('error', 'brand_incomplete');
      end if;
      insert into t_partner_brand (store_type, store_identifier, name, tagline, logo, website, support_email, categories,
                                   shop_id, review_status, is_active, discount_link_force_copy, discount_link_host)
      values ('shopify', v_shop.shop_domain, p_patch ->> 'name', coalesce(p_patch ->> 'tagline', ''),
              coalesce(p_patch ->> 'logo', ''), p_patch ->> 'website', coalesce(p_patch ->> 'supportEmail', ''), v_cats,
              p_shop_id, 'pending', true, coalesce((p_patch ->> 'discountLinkForceCopy')::boolean, false), v_shop.primary_domain)
      returning id into v_id;
      return fn_advertiser_brand_json(v_id);
    end if;

    select * into v_b from t_partner_brand where id = v_id for update;
    if v_b.review_status = 'approved' then
      -- Review fields: held until Shoperks approves (fn_review_revision). Everything else applies now.
      v_live := jsonb_build_object('name', v_b.name, 'tagline', coalesce(v_b.tagline, ''), 'logo', coalesce(v_b.logo, ''),
                                   'website', v_b.website, 'categories', fn_sorted_cats(to_jsonb(v_b.categories)));
      foreach k in array array['name', 'tagline', 'logo', 'website'] loop
        if p_patch ? k then v_changes := v_changes || jsonb_build_object(k, coalesce(p_patch ->> k, '')); end if;
      end loop;
      if v_cats is not null then v_changes := v_changes || jsonb_build_object('categories', to_jsonb(v_cats)); end if;
      if v_changes ? 'name' and v_changes ->> 'name' <> v_b.name
         and exists (select 1 from t_partner_brand where name = v_changes ->> 'name' and id <> v_id) then
        return jsonb_build_object('error', 'name_taken');
      end if;
      perform fn_revision_merge(v_id, null, v_changes, v_live);
      update t_partner_brand set
        support_email = coalesce(p_patch ->> 'supportEmail', support_email),
        discount_link_force_copy = coalesce((p_patch ->> 'discountLinkForceCopy')::boolean, discount_link_force_copy),
        discount_link_host = coalesce(discount_link_host, v_shop.primary_domain),
        is_active = true,
        updated_at = now()
      where id = v_id;
    else
      -- Not approved yet (or rejected/suspended): nothing is served, Shoperks reviews the values as they are.
      update t_partner_brand set
        name = coalesce(p_patch ->> 'name', name),
        tagline = coalesce(p_patch ->> 'tagline', tagline),
        logo = coalesce(p_patch ->> 'logo', logo),
        website = coalesce(p_patch ->> 'website', website),
        support_email = coalesce(p_patch ->> 'supportEmail', support_email),
        categories = coalesce(v_cats, categories),
        discount_link_force_copy = coalesce((p_patch ->> 'discountLinkForceCopy')::boolean, discount_link_force_copy),
        discount_link_host = coalesce(discount_link_host, v_shop.primary_domain),
        is_active = true,
        updated_at = now()
      where id = v_id;
    end if;
  exception when unique_violation then
    return jsonb_build_object('error', 'name_taken');
  end;
  return fn_advertiser_brand_json(v_id);
end $$;

-- Change an offer (014 contract and versioning). New: for an approved brand, title, description and image changes of
-- an offer that is live or paused wait in a revision; the live copy stays until Shoperks approves it. A versioned
-- change (new deal row) keeps the approved copy and carries the pending copy change over to the new row.
create or replace function public.fn_advertiser_offer_update(p_shop_id bigint, p_deal_id bigint, p_patch jsonb)
returns jsonb language plpgsql set search_path = public as $$
declare g jsonb; d t_partner_deal; v_new bigint; v_versioned boolean; v_end timestamptz; v_days int;
        v_hold boolean; v_copy jsonb := '{}'::jsonb; v_patch jsonb := p_patch; v_old_rev jsonb; k text;
begin
  g := fn_advertiser_guard(p_shop_id);
  if g ? 'error' then return g; end if;
  select * into d from t_partner_deal where id = p_deal_id and brand_id = (g ->> 'brandId')::bigint for update;
  if not found then return jsonb_build_object('error', 'offer_not_found'); end if;
  if d.replaced_by_deal_id is not null then return jsonb_build_object('error', 'offer_replaced', 'replacedById', d.replaced_by_deal_id::text); end if;
  if d.status = 'ended' then return jsonb_build_object('error', 'offer_ended'); end if;

  v_end := coalesce((p_patch ->> 'endsAt')::timestamptz, d.end_time);
  if p_patch ? 'endsAt' and v_end <= now() + interval '1 day' then return jsonb_build_object('error', 'invalid_ends_at'); end if;
  v_days := coalesce((p_patch ->> 'validityDays')::int, d.validity_days);

  v_versioned := (p_patch ? 'discountType' and p_patch ->> 'discountType' is distinct from d.discount_type)
              or (p_patch ? 'discountValue' and (p_patch ->> 'discountValue')::numeric is distinct from d.discount_value)
              or (p_patch ? 'redeemMinSubtotal' and (p_patch ->> 'redeemMinSubtotal')::numeric is distinct from d.redeem_min_subtotal)
              or (p_patch ? 'combinesWith' and (p_patch -> 'combinesWith') is distinct from d.combines_with);

  if coalesce(p_patch ->> 'discountType', d.discount_type) = 'percentage'
     and coalesce((p_patch ->> 'discountValue')::numeric, d.discount_value) not between 1 and 90 then
    return jsonb_build_object('error', 'invalid_discount_value');
  end if;
  if not v_versioned and p_patch ? 'maxClaims' and (p_patch ->> 'maxClaims')::bigint < d.allocated_count then
    return jsonb_build_object('error', 'max_claims_below_claimed');
  end if;

  -- Review U2 H1: copy changes of an approved brand's offer that buyers can see wait for review.
  v_hold := g ->> 'reviewStatus' = 'approved' and d.status in ('live', 'paused');
  if v_hold then
    foreach k in array array['title', 'description', 'image'] loop
      if p_patch ? k then v_copy := v_copy || jsonb_build_object(k, coalesce(p_patch ->> k, '')); end if;
    end loop;
    v_patch := p_patch - 'title' - 'description' - 'image';
  end if;

  if not v_versioned then
    update t_partner_deal set
      title = coalesce(v_patch ->> 'title', title),
      description = coalesce(v_patch ->> 'description', description),
      image = coalesce(v_patch ->> 'image', image),
      end_time = v_end,
      valid_till = greatest(valid_till, v_end + make_interval(days => v_days + 7)),
      max_allocations = coalesce((v_patch ->> 'maxClaims')::bigint, max_allocations),
      min_order_amount = coalesce((v_patch ->> 'showMinHostOrder')::bigint, min_order_amount),
      validity_days = v_days,
      lift_test = coalesce((v_patch ->> 'liftTest')::boolean, lift_test),
      code_prefix = case when v_patch ? 'codePrefix' then nullif(v_patch ->> 'codePrefix', '') else code_prefix end,
      updated_at = now()
    where id = d.id;
    if v_hold then
      perform fn_revision_merge(d.brand_id, d.id, v_copy,
        jsonb_build_object('title', d.title, 'description', coalesce(d.description, ''), 'image', coalesce(d.image, '')));
    end if;
    return fn_advertiser_offer_json(d.id);
  end if;

  insert into t_partner_deal (brand_id, code, title, description, image, code_mode, status, is_active,
                              discount_type, discount_value, currency, redeem_min_subtotal, min_order_amount,
                              combines_with, code_prefix, start_time, end_time, valid_till, max_allocations,
                              validity_days, lift_test, lift_control_bp, version, pool_target, pool_low_watermark,
                              copy_reviewed_at)
  values (d.brand_id, null, coalesce(v_patch ->> 'title', d.title), coalesce(v_patch ->> 'description', d.description),
          coalesce(v_patch ->> 'image', d.image), 'unique', d.status, true,
          coalesce(p_patch ->> 'discountType', d.discount_type),
          coalesce((p_patch ->> 'discountValue')::numeric, d.discount_value), d.currency,
          coalesce((p_patch ->> 'redeemMinSubtotal')::numeric, d.redeem_min_subtotal),
          coalesce((p_patch ->> 'showMinHostOrder')::bigint, d.min_order_amount),
          coalesce(p_patch -> 'combinesWith', d.combines_with),
          case when p_patch ? 'codePrefix' then nullif(p_patch ->> 'codePrefix', '') else d.code_prefix end,
          now(), v_end, v_end + make_interval(days => v_days + 7),
          coalesce((p_patch ->> 'maxClaims')::bigint, d.max_allocations), v_days,
          coalesce((p_patch ->> 'liftTest')::boolean, d.lift_test), d.lift_control_bp, d.version + 1,
          d.pool_target, d.pool_low_watermark, case when v_hold then d.copy_reviewed_at end)
  returning id into v_new;
  update t_partner_deal set status = 'ended', replaced_by_deal_id = v_new, updated_at = now() where id = d.id;
  -- The old row's pending copy change moves to the new row (merged with this change).
  update t_brand_revision set status = 'withdrawn', decided_at = now(), updated_at = now()
   where brand_id = d.brand_id and deal_id = d.id and status = 'pending'
  returning fields into v_old_rev;
  if v_hold or v_old_rev is not null then
    perform fn_revision_merge(d.brand_id, v_new, coalesce(v_old_rev, '{}'::jsonb) || v_copy,
      jsonb_build_object('title', d.title, 'description', coalesce(d.description, ''), 'image', coalesce(d.image, '')));
  end if;
  return fn_advertiser_offer_json(v_new);
end $$;

-- Shoperks staff (SQL editor, same model as fn_advertiser_review): approve or reject a brand. Approving also marks the
-- copy of the brand's current offers as reviewed. Unchanged otherwise.
create or replace function public.fn_advertiser_review(p_brand_id bigint, p_approve boolean)
returns jsonb language plpgsql set search_path = public as $$
declare n int;
begin
  update t_partner_brand set review_status = case when p_approve then 'approved' else 'rejected' end, updated_at = now()
   where id = p_brand_id;
  if not found then return jsonb_build_object('error', 'brand_not_found'); end if;
  update t_partner_deal set status = case when p_approve then 'live' else 'paused' end, updated_at = now()
   where brand_id = p_brand_id and status = 'pending_review' and replaced_by_deal_id is null;
  get diagnostics n = row_count;
  if p_approve then
    update t_partner_deal set copy_reviewed_at = now()
     where brand_id = p_brand_id and replaced_by_deal_id is null and status <> 'ended' and copy_reviewed_at is null;
  end if;
  return jsonb_build_object('brandId', p_brand_id::text, 'approved', p_approve, 'offers', n);
end $$;

-- Founder review queue (SQL editor): brands waiting for their first review, pending brand and offer revisions
-- (with the live values next to the proposed ones), and live offers of approved brands whose copy nobody looked at.
create or replace function public.fn_review_queue()
returns table(kind text, item_id bigint, brand_id bigint, brand_name text, deal_id bigint, live jsonb, proposed jsonb,
              submitted_at timestamptz)
language sql stable set search_path = public as $$
  select 'brand_first_review', b.id, b.id, b.name, null::bigint,
         jsonb_build_object('categories', to_jsonb(b.categories), 'website', b.website, 'name', b.name), null::jsonb,
         b.created_at
    from t_partner_brand b where b.review_status = 'pending' and b.shop_id is not null
  union all
  select case when r.deal_id is null then 'brand_revision' else 'offer_revision' end, r.id, r.brand_id, b.name, r.deal_id,
         case when r.deal_id is null
              then jsonb_build_object('name', b.name, 'tagline', b.tagline, 'logo', b.logo, 'website', b.website,
                                      'categories', to_jsonb(b.categories))
              else (select jsonb_build_object('title', d.title, 'description', d.description, 'image', d.image)
                      from t_partner_deal d where d.id = r.deal_id) end,
         r.fields, r.submitted_at
    from t_brand_revision r join t_partner_brand b on b.id = r.brand_id
   where r.status = 'pending'
  union all
  select 'new_offer_copy', d.id, b.id, b.name, d.id,
         jsonb_build_object('title', d.title, 'description', d.description, 'image', d.image), null::jsonb, d.created_at
    from t_partner_deal d join t_partner_brand b on b.id = d.brand_id
   where b.review_status = 'approved' and b.shop_id is not null and d.copy_reviewed_at is null
     and d.status in ('live', 'paused', 'pending_review') and d.replaced_by_deal_id is null
   order by 8, 2;
$$;

-- Approve (apply to the live row) or reject a pending revision. A name that is taken by now keeps the revision
-- pending and answers name_taken. Approving a revision also marks the offer copy reviewed.
create or replace function public.fn_review_revision(p_revision_id bigint, p_approve boolean, p_note text default null)
returns jsonb language plpgsql set search_path = public as $$
declare r t_brand_revision; f jsonb; v_cats text[];
begin
  select * into r from t_brand_revision where id = p_revision_id for update;
  if not found then return jsonb_build_object('error', 'revision_not_found'); end if;
  if r.status <> 'pending' then return jsonb_build_object('error', 'revision_not_pending', 'status', r.status); end if;
  if not p_approve then
    update t_brand_revision set status = 'rejected', decided_at = now(), updated_at = now(), note = left(p_note, 500)
     where id = r.id;
    return jsonb_build_object('revisionId', r.id::text, 'approved', false);
  end if;
  f := r.fields;
  begin
    if r.deal_id is null then
      if f ? 'categories' then
        select array_agg(x order by x) into v_cats from jsonb_array_elements_text(f -> 'categories') x;
      end if;
      update t_partner_brand set
        name = coalesce(f ->> 'name', name), tagline = coalesce(f ->> 'tagline', tagline), logo = coalesce(f ->> 'logo', logo),
        website = coalesce(f ->> 'website', website), categories = coalesce(v_cats, categories), updated_at = now()
       where id = r.brand_id;
    else
      update t_partner_deal set
        title = coalesce(f ->> 'title', title), description = coalesce(f ->> 'description', description),
        image = coalesce(f ->> 'image', image), copy_reviewed_at = now(), updated_at = now()
       where id = r.deal_id;
    end if;
  exception when unique_violation then
    return jsonb_build_object('error', 'name_taken');
  end;
  update t_brand_revision set status = 'approved', decided_at = now(), updated_at = now(), note = left(p_note, 500)
   where id = r.id;
  return jsonb_build_object('revisionId', r.id::text, 'approved', true);
end $$;

-- New offer copy of an approved brand: ok marks it reviewed and puts an offer that waits for it live; not ok pauses it.
create or replace function public.fn_review_offer(p_deal_id bigint, p_ok boolean)
returns jsonb language plpgsql set search_path = public as $$
begin
  if p_ok then
    update t_partner_deal d set copy_reviewed_at = now(), updated_at = now(),
           status = case when d.status = 'pending_review' and b.review_status = 'approved' then 'live' else d.status end
      from t_partner_brand b where b.id = d.brand_id and d.id = p_deal_id;
  else
    update t_partner_deal set status = 'paused', updated_at = now()
     where id = p_deal_id and status in ('live', 'pending_review');
  end if;
  if not found and not exists (select 1 from t_partner_deal where id = p_deal_id) then
    return jsonb_build_object('error', 'offer_not_found');
  end if;
  return jsonb_build_object('dealId', p_deal_id::text, 'ok', p_ok);
end $$;


-- ------------------------------------------------------------------------------------------- L4. fn_order_apply (016) with the pid derived in SQL
create or replace function public.fn_order_apply(p_shop_domain text, p_order jsonb)
returns jsonb language plpgsql set search_path = public as $$
declare
  v_shop     record;
  v_oid      bigint;
  v_pid      text;
  v_created  timestamptz;
  v_cancel   timestamptz;
  v_fin      text;
  v_cur      text;
  v_total    numeric;
  v_refunded numeric;
  v_sp       text;
  v_dc       jsonb;
  v_code     record;
  v_red      record;
  v_st       record;
  v_new      boolean;
  v_verified int := 0;
  v_reds     int := 0;
  v_serve    record;
  v_window   int;
  v_match    text;
  v_attr     text;
  v_pid_mismatch boolean := false;
begin
  select * into v_shop from t_shop_install where shop_domain = lower(p_shop_domain) and uninstalled_at is null;
  if not found then return jsonb_build_object('ignored', 'unknown_shop'); end if;

  v_oid := (p_order ->> 'id')::bigint;
  v_created := coalesce((p_order ->> 'createdAt')::timestamptz, now());
  v_cancel := nullif(p_order ->> 'cancelledAt', '')::timestamptz;
  v_fin := lower(nullif(p_order ->> 'financialStatus', ''));
  v_cur := upper(coalesce(nullif(p_order ->> 'currency', ''), v_shop.currency, 'XXX'));
  v_total := coalesce(nullif(p_order ->> 'totalPrice', '')::numeric, nullif(p_order ->> 'currentTotalPrice', '')::numeric, 0);
  v_sp := case when coalesce(p_order ->> 'sp', '') ~ '^[0-9a-f]{16}$' then p_order ->> 'sp' end;
  if v_oid is null or v_oid <= 0 then return jsonb_build_object('ignored', 'no_order_id'); end if;
  -- Review U2 L4: the host pid is derived from (sending shop, order id) here; a pid in the payload is only a request
  -- for the host side and is never trusted (another shop's caller cannot verify this host's order).
  if nullif(p_order ->> 'pid', '') is not null then
    v_pid := fn_public_id('shopify', v_oid::text, v_shop.shop_domain);
    v_pid_mismatch := (p_order ->> 'pid') <> v_pid;
  end if;

  insert into t_order_refund (shop_id, refund_id, order_id, amount, created_at)
  select v_shop.id, (r ->> 'id')::bigint, v_oid, greatest(coalesce((r ->> 'amount')::numeric, 0), 0),
         coalesce((r ->> 'createdAt')::timestamptz, now())
    from jsonb_array_elements(case when jsonb_typeof(p_order -> 'refunds') = 'array' then p_order -> 'refunds' else '[]'::jsonb end) r
   where coalesce(r ->> 'id', '') ~ '^[0-9]+$'
  on conflict (shop_id, refund_id) do nothing;
  select coalesce(sum(amount), 0) into v_refunded from t_order_refund where shop_id = v_shop.id and order_id = v_oid;

  -- (a) host side
  if v_pid is not null then
    insert into t_host_order as h (shop_id, order_id, order_public_id, total_price, currency, financial_status,
                                   order_created_at, cancelled_at, refunded_amount)
    values (v_shop.id, v_oid, v_pid, v_total, v_cur, v_fin, v_created, v_cancel, v_refunded)
    on conflict (shop_id, order_id) do update
       set financial_status = case when excluded.financial_status in ('pending', 'authorized') and h.financial_status is not null
                                   then h.financial_status else coalesce(excluded.financial_status, h.financial_status) end,
           cancelled_at = coalesce(h.cancelled_at, excluded.cancelled_at),
           refunded_amount = excluded.refunded_amount,
           updated_at = now();
    update t_coupon_allocation set verified_at = now()
     where order_public_id = v_pid and host_shop_id = v_shop.id and verified_at is null;
    get diagnostics v_verified = row_count;
  end if;

  -- (b) advertiser side: Shoperks codes issued by this shop
  for v_dc in select x from jsonb_array_elements(case when jsonb_typeof(p_order -> 'discountCodes') = 'array'
                                                     then p_order -> 'discountCodes' else '[]'::jsonb end) x loop
    select ic.*, a.host_shop_id a_host into v_code
      from t_issued_code ic left join t_coupon_allocation a on a.id = ic.allocation_id
     where ic.code_norm = upper(btrim(coalesce(v_dc ->> 'code', ''))) and ic.advertiser_shop_id = v_shop.id;
    continue when not found;

    select * into v_red from t_redemption where issued_code_id = v_code.id;
    if found and v_red.order_id <> v_oid then continue; end if;   -- single-use code already redeemed on another order
    select * into v_st from fn_order_status(v_fin, v_cancel, coalesce(v_red.order_total, v_total), v_refunded);

    insert into t_redemption as r (issued_code_id, allocation_id, deal_id, advertiser_shop_id, host_shop_id, order_id,
                                   order_total, discount_amount, currency, refunded_amount, status, reverse_reason,
                                   order_created_at, confirmed_at, reversed_at)
    values (v_code.id, v_code.allocation_id, v_code.deal_id, v_shop.id, v_code.a_host, v_oid, v_total,
            greatest(coalesce(nullif(v_dc ->> 'amount', '')::numeric, 0), 0), v_cur, v_refunded, v_st.status, v_st.reason,
            v_created, case when v_st.status = 'confirmed' then now() end, case when v_st.status = 'reversed' then now() end)
    on conflict (issued_code_id) do update
       set status = fn_status_forward(r.status, excluded.status),
           reverse_reason = case when r.status = 'reversed' then r.reverse_reason
                                 when excluded.status = 'reversed' then excluded.reverse_reason else r.reverse_reason end,
           refunded_amount = excluded.refunded_amount,
           discount_amount = greatest(r.discount_amount, excluded.discount_amount),
           confirmed_at = coalesce(r.confirmed_at, case when excluded.status = 'confirmed' then now() end),
           reversed_at = coalesce(r.reversed_at, case when excluded.status = 'reversed' then now() end)
     where r.order_id = excluded.order_id
    returning (xmax = 0) into v_new;
    v_reds := v_reds + 1;

    if v_new then
      update t_issued_code set status = 'redeemed', redeemed_at = now() where id = v_code.id and status <> 'redeemed';
      insert into t_event_log (event_type, brand_id, deal_id, order_public_id, host_shop_id, metadata)
      select 'redemption', d.brand_id, d.id, a.order_public_id, v_code.a_host, jsonb_build_object('source', 'order_webhook')
        from t_partner_deal d left join t_coupon_allocation a on a.id = v_code.allocation_id where d.id = v_code.deal_id;
    end if;
    update t_coupon_allocation a
       set status = case when r.status = 'reversed' then 'reversed' else 'redeemed' end,
           redeemed_at = coalesce(a.redeemed_at, now())
      from t_redemption r
     where r.issued_code_id = v_code.id and a.id = r.allocation_id and a.status is distinct from
           (case when r.status = 'reversed' then 'reversed' else 'redeemed' end);
  end loop;

  -- (c) token attribution: a serve of this shop's brand, order within the lift window after the serve.
  v_window := coalesce((select (value ->> 'window_days')::int from t_targeting_config where key = 'lift'), 30);
  if v_sp is not null then
    select s.order_public_id pid, s.deal_id, s.arm, s.served_at into v_serve
      from t_offer_serve s join t_partner_deal d on d.id = s.deal_id join t_partner_brand b on b.id = d.brand_id
     where s.ref_token = v_sp and b.shop_id = v_shop.id
       and v_created >= s.served_at - interval '1 hour' and v_created <= s.served_at + make_interval(days => v_window);
    if found then
      v_match := case when exists (select 1 from t_redemption r where r.advertiser_shop_id = v_shop.id and r.order_id = v_oid
                                     and r.deal_id = v_serve.deal_id) then 'token_and_code' else 'token' end;
    end if;
  end if;
  if v_match is null then
    -- Code without token (the buyer typed the code later, or the landing URL lost the token).
    select a.order_public_id pid, r.deal_id, coalesce(s.arm, 'coupon') arm, coalesce(s.served_at, a.allocated_at) served_at
      into v_serve
      from t_redemption r join t_coupon_allocation a on a.id = r.allocation_id
      left join t_offer_serve s on s.order_public_id = a.order_public_id and s.deal_id = r.deal_id
     where r.advertiser_shop_id = v_shop.id and r.order_id = v_oid
       and v_created >= coalesce(s.served_at, a.allocated_at) - interval '1 hour'
     order by r.id limit 1;
    if found then v_match := 'code'; end if;
  end if;
  if v_match is not null then
    select * into v_red from t_attributed_order where advertiser_shop_id = v_shop.id and order_id = v_oid;
    if found and array_position(array['code','token','token_and_code'], v_match)
                 <= array_position(array['code','token','token_and_code'], v_red.matched_by) then
      -- keep the stronger (or equal) match already stored
      v_match := v_red.matched_by;
      select v_red.serve_pid pid, v_red.deal_id, v_red.arm, v_red.served_at into v_serve;
    end if;
    select * into v_st from fn_order_status(v_fin, v_cancel, coalesce(v_red.order_total, v_total), v_refunded);
    insert into t_attributed_order as t (advertiser_shop_id, order_id, serve_pid, deal_id, arm, matched_by, order_total,
                                         currency, status, reverse_reason, refunded_amount, order_created_at, served_at,
                                         confirmed_at, reversed_at)
    values (v_shop.id, v_oid, v_serve.pid, v_serve.deal_id, v_serve.arm, v_match, v_total, v_cur, v_st.status, v_st.reason,
            v_refunded, v_created, v_serve.served_at,
            case when v_st.status = 'confirmed' then now() end, case when v_st.status = 'reversed' then now() end)
    on conflict (advertiser_shop_id, order_id) do update
       set serve_pid = excluded.serve_pid, deal_id = excluded.deal_id, arm = excluded.arm,
           served_at = excluded.served_at, matched_by = excluded.matched_by,
           status = fn_status_forward(t.status, excluded.status),
           reverse_reason = case when t.status = 'reversed' then t.reverse_reason
                                 when excluded.status = 'reversed' then excluded.reverse_reason else t.reverse_reason end,
           refunded_amount = excluded.refunded_amount,
           confirmed_at = coalesce(t.confirmed_at, case when excluded.status = 'confirmed' then now() end),
           reversed_at = coalesce(t.reversed_at, case when excluded.status = 'reversed' then now() end),
           updated_at = now()
    returning t.matched_by into v_attr;
  end if;

  return jsonb_build_object('shopId', v_shop.id, 'hostOrder', v_pid is not null, 'verifiedClaims', v_verified,
                            'redemptions', v_reds, 'attributed', v_attr,
                            'pidMismatch', v_pid_mismatch);
end $$;

-- ------------------------------------------------------------------------------------------- H1 + M3. selector input (019 versions plus competitorCategories and hostOrder.state)
create or replace function public.fn_host_context_u2(p_host_id bigint)
returns jsonb language plpgsql stable set search_path = public as $$
declare
  v         jsonb;
  v_cats    text[];
  v_scopes  text;
  v_ids     bigint[];
  v_extra   jsonb := '{}'::jsonb;   -- dealId -> U2 deal fields
  v_cohort  jsonb := '{}'::jsonb;   -- dealId -> {validTill, availableCodes} of the current cohort (015)
  v_consent jsonb := '{}'::jsonb;   -- brandId -> learning consent active (014)
  v_comp    jsonb := '{}'::jsonb;   -- brandId -> live + pending categories (022, review U2 H1)
begin
  v := fn_host_context(p_host_id);
  select categories, granted_scopes into v_cats, v_scopes from t_shop_install where id = p_host_id;
  v := v || jsonb_build_object(
    -- brand_category -> max weight over the host's categories; selection.ts takes the max over the brand's.
    'affinity', coalesce((select jsonb_object_agg(a.brand_category, a.w)
                            from (select brand_category, max(weight) w from t_category_affinity
                                   where host_category = any (coalesce(v_cats, '{}'::text[])) group by 1) a), '{}'::jsonb),
    'config',   coalesce((select jsonb_object_agg(key, value) from t_targeting_config), '{}'::jsonb),
    'flags',    coalesce((select jsonb_object_agg(key, enabled) from t_feature_flag), '{}'::jsonb));
  -- Unique codes need a webhook-verified host order, which needs read_orders (or write_orders) on the HOST.
  if jsonb_typeof(v -> 'host') = 'object' then
    v := jsonb_set(v, '{host,canVerifyOrders}', to_jsonb(
           (',' || replace(coalesce(v_scopes, ''), ' ', '') || ',') ~ ',(read|write)_orders,'));
  end if;
  select array_agg((c ->> 'dealId')::bigint) into v_ids from jsonb_array_elements(coalesce(v -> 'candidates', '[]'::jsonb)) c;
  if v_ids is null then
    return v;
  end if;

  select coalesce(jsonb_object_agg(d.id::text, jsonb_build_object(
           'redeemMinSubtotal', coalesce(d.redeem_min_subtotal, 0),
           'discountType', d.discount_type, 'discountValue', d.discount_value,
           'validityDays', (to_jsonb(d) ->> 'validity_days')::int,
           'liftTest', coalesce((to_jsonb(d) ->> 'lift_test')::boolean, false),
           'liftControlBp', coalesce((to_jsonb(d) ->> 'lift_control_bp')::int, 0))), '{}'::jsonb)
    into v_extra from t_partner_deal d where d.id = any (v_ids);

  -- Unique codes: expiry and stock come from the CURRENT cohort (validTill null = no live cohort -> no_codes).
  if to_regprocedure('public.fn_current_cohort(bigint)') is not null then
    execute $q$
      select coalesce(jsonb_object_agg(d.id::text, jsonb_build_object(
               'validTill', coh.code_expires_at,
               'availableCodes', coalesce((select count(*) from t_issued_code ic
                                            where ic.cohort_id = coh.id and ic.status = 'available'), 0))), '{}'::jsonb)
        from t_partner_deal d cross join lateral fn_current_cohort(d.id) coh
       where d.id = any ($1) and d.code_mode = 'unique'$q$
      into v_cohort using v_ids;
  end if;

  -- Advertiser learning consent (read only by the per-brand redemption term, WP20).
  if to_regprocedure('public.fn_legal_active(bigint,text,text)') is not null then
    execute $q$
      select coalesce(jsonb_object_agg(b.id::text, fn_legal_active(b.shop_id, 'advertiser_learning_consent', null)), '{}'::jsonb)
        from t_partner_brand b
       where b.shop_id is not null and b.id in (select brand_id from t_partner_deal where id = any ($1))$q$
      into v_consent using v_ids;
  end if;

  -- Review U2 H1: while a category change waits for review, competitor rules use old AND new categories.
  select coalesce(jsonb_object_agg(r.brand_id::text, to_jsonb(fn_brand_competitor_categories(r.brand_id))), '{}'::jsonb)
    into v_comp
    from t_brand_revision r
   where r.status = 'pending' and r.deal_id is null and r.fields ? 'categories'
     and r.brand_id in (select brand_id from t_partner_deal where id = any (v_ids));

  return jsonb_set(v, '{candidates}', (
    select coalesce(jsonb_agg(
             c || coalesce(v_extra -> (c ->> 'dealId'), '{}'::jsonb) || coalesce(v_cohort -> (c ->> 'dealId'), '{}'::jsonb)
               || jsonb_build_object('brand', (c -> 'brand') || jsonb_build_object(
                    'learningConsent', coalesce((v_consent ->> (c -> 'brand' ->> 'id'))::boolean, false),
                    'competitorCategories', coalesce(v_comp -> (c -> 'brand' ->> 'id'), c -> 'brand' -> 'categories')))
             order by x.ord), '[]'::jsonb)
      from jsonb_array_elements(v -> 'candidates') with ordinality x(c, ord)));
end $$;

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
  v_res := fn_host_context_u2(v_host);
  return v_res || jsonb_build_object(
    'order', jsonb_build_object(
       'pid', v_order.public_id, 'shop', v_order.store_identifier, 'orderId', v_order.order_identifier,
       'amount', case when coalesce(v_order.payload ->> 'amount', '') ~ '^[0-9]+(\.[0-9]+)?$'
                      and (v_order.payload ->> 'amount')::numeric > 0
                      then (v_order.payload ->> 'amount')::numeric end,
       -- An order is in the shop's currency unless it said otherwise (same assumption as /host/brands).
       'currency', coalesce(upper(nullif(v_order.payload ->> 'currency', '')), v_cur)),
    -- state (022, review U2 M3): verified | cancelled | stale; only 'verified' unlocks a unique code.
    'hostOrder', (select jsonb_build_object('totalPrice', h.total_price, 'currency', upper(h.currency),
                                            'state', fn_host_order_state(p_pid, v_host),
                                            'verified', fn_host_order_state(p_pid, v_host) = 'verified')
                    from t_host_order h where h.order_public_id = p_pid and h.shop_id = v_host),
    -- Arms already recorded for this order (lift test, 016): reused so an order never switches arm.
    'serveArms', coalesce((select jsonb_object_agg(s.deal_id::text, to_jsonb(s) ->> 'arm') from t_offer_serve s
                            where s.order_public_id = p_pid and to_jsonb(s) ? 'arm'), '{}'::jsonb),
    -- No code here: /offers is reachable by anyone who can guess a pid. The code is only returned
    -- through /claim to the same contact (fn_claim_offer, fn_claim_reveal).
    'claimed', (select jsonb_build_object('dealId', a.deal_id, 'title', d.title,
                         'brand', jsonb_build_object('name', b.name, 'website', b.website),
                         'validTill', coalesce((to_jsonb(a) ->> 'expires_at')::timestamptz, d.valid_till))
                  from t_coupon_allocation a join t_partner_deal d on d.id = a.deal_id
                  join t_partner_brand b on b.id = d.brand_id
                 where a.order_public_id = p_pid limit 1));
end $$;

create or replace function public.fn_host_brand_context(p_shop_id bigint)
returns jsonb language plpgsql stable set search_path = public as $$
declare v_res jsonb; v_shop record;
begin
  select shop_domain, currency into v_shop from t_shop_install where id = p_shop_id;
  v_res := fn_host_context_u2(p_shop_id);
  return v_res || jsonb_build_object(
    'order', case when v_shop.shop_domain is null then null else jsonb_build_object(
       'pid', '', 'shop', v_shop.shop_domain, 'orderId', '', 'amount', null,
       'currency', upper(nullif(v_shop.currency, ''))) end,
    'hostOrder', null, 'claimed', null,
    'ruleBrands', coalesce((
      select jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name, 'tagline', b.tagline, 'logo', b.logo,
               'website', b.website, 'isActive', b.is_active, 'reviewStatus', b.review_status,
               'categories', to_jsonb(b.categories), 'isDemo', b.is_demo, 'shopId', b.shop_id,
               'competitorCategories', to_jsonb(fn_brand_competitor_categories(b.id)),
               'storeIdentifier', b.store_identifier,
               'advertiserInstalled', (b.shop_id is null or (adv.id is not null and adv.uninstalled_at is null)),
               'budgetOk', true) order by b.id)
        from t_host_brand_rule r
        join t_partner_brand b on b.id = r.brand_id
        left join t_shop_install adv on adv.id = b.shop_id
       where r.shop_id = p_shop_id), '[]'::jsonb));
end $$;

-- ------------------------------------------------------------------------------------------- M3. claim v2 (017) with the host order state
create or replace function public.fn_claim_offer_v2(
  p_deal_id bigint, p_pid text, p_host_shop_id bigint, p_contact_hash text, p_email text, p_name text,
  p_consent_version text, p_reminder boolean, p_reminder_version text, p_require_verified boolean default true)
returns table(status text, code text, deal_title text, brand_name text, brand_website text, valid_till timestamptz,
              expires_at timestamptz, link_mode text, link_host text, ref_token text)
language plpgsql set search_path = public as $$
#variable_conflict use_column
declare
  v_consent_sha  text;
  v_reminder_sha text;
  v_deal   record;
  v_res    record;
  v_alloc  record;
  v_link   record;
  v_exp    timestamptz;
  v_state  text;
begin
  select d.text_sha256 into v_consent_sha from t_legal_doc d
   where d.doc = 'buyer_claim_consent' and d.version = p_consent_version
     and (d.accepted_until is null or d.accepted_until > now());
  if v_consent_sha is null then
    return query select 'consent_version_unknown'::text, null::text, null::text, null::text, null::text,
                        null::timestamptz, null::timestamptz, null::text, null::text, null::text;
    return;
  end if;
  if coalesce(p_reminder, false) then
    select d.text_sha256 into v_reminder_sha from t_legal_doc d
     where d.doc = 'buyer_reminder_consent' and d.version = p_reminder_version
       and (d.accepted_until is null or d.accepted_until > now());
    if v_reminder_sha is null then
      return query select 'consent_version_unknown'::text, null::text, null::text, null::text, null::text,
                          null::timestamptz, null::timestamptz, null::text, null::text, null::text;
      return;
    end if;
  end if;

  select d.id, d.code_mode, d.valid_till, d.brand_id into v_deal from t_partner_deal d where d.id = p_deal_id;

  -- Lift test (SCOPE_U2 7.3): a serve in the link arm shows the brand without a coupon; never claimable.
  if exists (select 1 from t_offer_serve s where s.order_public_id = p_pid and s.deal_id = p_deal_id and s.arm = 'link') then
    return query select 'not_available'::text, null::text, null::text, null::text, null::text,
                        null::timestamptz, null::timestamptz, null::text, null::text, null::text;
    return;
  end if;

  -- Unique codes only for orders confirmed by the host's signed orders/create webhook (a made-up pid has no
  -- t_host_order row). An order that already holds a claim is let through so retries return the same answer.
  -- Review U2 M3: a cancelled, voided, fully refunded or stale (over 30 days) host order never unlocks a code.
  if v_deal.id is not null and v_deal.code_mode = 'unique'
     and not exists (select 1 from t_coupon_allocation a where a.order_public_id = p_pid) then
    v_state := fn_host_order_state(p_pid, p_host_shop_id);
  end if;
  if v_state in ('cancelled', 'stale') then
    return query select 'order_cancelled'::text, null::text, null::text, null::text, null::text,
                        null::timestamptz, null::timestamptz, null::text, null::text, null::text;
    return;
  end if;
  -- p_require_verified is kept for the signature; fn_claim_offer enforces verification for every caller (M1).
  if v_state is not null and v_state <> 'verified' then
    return query select 'order_unverified'::text, null::text, null::text, null::text, null::text,
                        null::timestamptz, null::timestamptz, null::text, null::text, null::text;
    return;
  end if;

  if v_deal.id is not null and v_deal.code_mode = 'unique' then
    perform fn_void_stale_codes(p_deal_id);
  end if;

  select * into v_res from fn_claim_offer(p_deal_id, p_pid, p_host_shop_id, p_contact_hash, p_email, p_name);

  -- The allocation this answer is about: this order's claim (ok, already_claimed) or this contact's earlier
  -- claim of the same deal (already_have).
  select a.* into v_alloc from t_coupon_allocation a
   where (a.order_public_id = p_pid and v_res.status in ('ok', 'already_claimed'))
      or (a.deal_id = p_deal_id and a.contact_hash = p_contact_hash and v_res.status = 'already_have')
   order by (a.order_public_id = p_pid) desc limit 1;

  -- First answer for a new claim: record consent (version + hash), buyer expiry and the serve token.
  if v_res.status = 'ok' and v_alloc.id is not null and v_alloc.consent_version is null
     and v_alloc.contact_hash = p_contact_hash then
    select c.code_expires_at into v_exp from t_issued_code ic join t_discount_cohort c on c.id = ic.cohort_id
     where ic.id = v_alloc.issued_code_id;
    update t_coupon_allocation a
       set consent_version = p_consent_version,
           consent_sha256 = v_consent_sha,
           reminder_consent = coalesce(p_reminder, false),
           reminder_consent_version = case when coalesce(p_reminder, false) then p_reminder_version end,
           reminder_consent_sha256 = case when coalesce(p_reminder, false) then v_reminder_sha end,
           expires_at = coalesce(a.expires_at, v_exp, v_deal.valid_till),
           ref_token = coalesce(a.ref_token,
             (select s.ref_token from t_offer_serve s where s.order_public_id = p_pid and s.deal_id = p_deal_id))
     where a.id = v_alloc.id
    returning a.* into v_alloc;
  end if;

  -- already_claimed can be about another deal of this order: the link belongs to the claimed deal's brand.
  select * into v_link from fn_brand_link(
    coalesce((select d2.brand_id from t_partner_deal d2 where d2.id = v_alloc.deal_id), v_deal.brand_id));
  -- Codes, tokens and expiries go back only to the contact that owns the claim (as in U1).
  return query select v_res.status, v_res.code, v_res.deal_title, v_res.brand_name, v_res.brand_website, v_res.valid_till,
                      case when v_res.code is not null then coalesce(v_alloc.expires_at, v_res.valid_till) end,
                      coalesce(v_link.link_mode, 'copy'), v_link.link_host,
                      case when v_res.code is not null and v_alloc.contact_hash = p_contact_hash then v_alloc.ref_token end;
end $$;

-- ------------------------------------------------------------------------------------------- L2. code import owner check
create or replace function public.fn_code_import_finish(p_job_id bigint, p_results jsonb)
returns table(imported int, failed int) language plpgsql set search_path = public as $$
declare v_job record; v_ok int := 0; v_bad int := 0; v_missing int := 0;
begin
  select * into v_job from t_code_import_job where id = p_job_id for update;
  if not found or v_job.status not in ('queued', 'running') then
    return query select coalesce(v_job.imported, 0), coalesce(v_job.failed, 0); return;
  end if;
  with r as (
    select upper(btrim(x ->> 'code')) code, nullif(x ->> 'gid', '') gid, nullif(x ->> 'error', '') err
      from jsonb_array_elements(case when jsonb_typeof(p_results) = 'array' then p_results else '[]'::jsonb end) x
  ), upd as (
    update t_issued_code ic
       -- Review U2 L2: a "taken" error on a retried job may be our own earlier attempt OR another discount's code.
       -- Such a code stays pending_import with an owner_check mark until the job has looked it up
       -- (fn_code_owner_checks / fn_code_owner_set); it is never issued before that.
       set status = case when r.err is null then 'available'
                         when v_job.attempts > 1 and r.err ~* 'unique|taken|already' then 'pending_import'
                         else 'failed' end,
           shopify_code_gid = case when r.err is null then r.gid end,
           import_error = case when r.err is not null and v_job.attempts > 1 and r.err ~* 'unique|taken|already'
                               then left('owner_check: ' || r.err, 200) else left(r.err, 200) end
      from r
     where ic.import_job_id = p_job_id and ic.code_norm = r.code and ic.status = 'pending_import'
    returning ic.status)
  select count(*) filter (where status = 'available'), count(*) filter (where status = 'failed') into v_ok, v_bad from upd;
  update t_issued_code set status = 'failed', import_error = 'missing from bulk creation result'
   where import_job_id = p_job_id and status = 'pending_import' and coalesce(import_error, '') not like 'owner_check:%';
  get diagnostics v_missing = row_count;
  v_bad := v_bad + v_missing;
  update t_code_import_job set status = 'done', imported = v_ok, failed = v_bad, finished_at = now() where id = p_job_id;
  return query select v_ok, v_bad;
end $$;

-- Codes waiting for the owner check (job runs codeDiscountNodeByCode on the advertiser store for each).
create or replace function public.fn_code_owner_checks(p_limit int default 100)
returns table(code_id bigint, code text, cohort_id bigint, discount_gid text, shop_id bigint, shop_domain text)
language sql stable set search_path = public as $$
  select ic.id, ic.code, c.id, c.shopify_discount_gid, s.id, s.shop_domain
    from t_issued_code ic
    join t_code_import_job j on j.id = ic.import_job_id
    join t_discount_cohort c on c.id = ic.cohort_id
    join t_shop_install s on s.id = ic.advertiser_shop_id
   where ic.status = 'pending_import' and ic.import_error like 'owner_check:%' and j.status = 'done'
     and c.status = 'live' and c.shopify_discount_gid is not null and s.uninstalled_at is null
   order by ic.id
   limit greatest(1, least(coalesce(p_limit, 100), 500));
$$;

-- Result of the owner check: available only when the code belongs to this cohort's own Shopify discount.
create or replace function public.fn_code_owner_set(p_code_id bigint, p_owner_discount_gid text, p_code_gid text)
returns text language plpgsql set search_path = public as $$
declare v_status text;
begin
  update t_issued_code ic
     set status = case when p_owner_discount_gid is not null and p_owner_discount_gid = c.shopify_discount_gid
                       then 'available' else 'failed' end,
         shopify_code_gid = case when p_owner_discount_gid = c.shopify_discount_gid then p_code_gid end,
         import_error = case when p_owner_discount_gid = c.shopify_discount_gid then null
                             when p_owner_discount_gid is null then 'owner_check: code not found'
                             else 'owner_check: code belongs to another discount' end
    from t_discount_cohort c
   where ic.id = p_code_id and c.id = ic.cohort_id and ic.status = 'pending_import'
     and ic.import_error like 'owner_check:%'
  returning ic.status into v_status;
  return v_status;
end $$;

-- ------------------------------------------------------------------------------------------- L6. advertiser metrics buckets
create or replace function public.fn_metrics_rows_v2(p_role text, p_shop_id bigint, p_from date, p_to date,
                                                     p_group_by text, p_deal_id bigint default null)
returns table(key text, label text, impressions bigint, clicks bigint, serves bigint, claims bigint,
              verified_claims bigint, redemptions bigint, reversals bigint, redeemed_gmv numeric,
              host_earnings numeric, advertiser_spend numeric, shop_clicks bigint, shop_clicks_auto bigint,
              attributed_orders bigint, reminders_sent bigint, redeemed_after_reminder bigint,
              expired_claims bigint, expired_unused bigint)
language plpgsql stable set search_path = public as $$
declare v_brand bigint;
begin
  if p_role not in ('host', 'advertiser') or p_group_by not in ('day', 'brand', 'deal', 'host_category')
     or (p_group_by = 'host_category' and p_role <> 'advertiser') then
    raise exception 'invalid role or groupBy';
  end if;
  if p_role = 'advertiser' then
    if not fn_metrics_advertiser_on(p_shop_id) then return; end if;
    select id into v_brand from t_partner_brand where shop_id = p_shop_id order by id limit 1;
    if v_brand is null then return; end if;
  end if;
  return query
  with f as (
    select m.* from t_daily_metrics m
     where m.day between p_from and p_to
       and ((p_role = 'host' and m.host_shop_id = p_shop_id) or (p_role = 'advertiser' and m.brand_id = v_brand))
       and (p_deal_id is null or m.deal_id = p_deal_id)
  ), hc as (
    select f.*, case when f.host_shop_id = 0 then null else s.categories[1] end as cat
      from f left join t_shop_install s on s.id = f.host_shop_id
  ), win as (
    -- Review U2 L6: a category bucket exists only if it has at least 3 stores over a FIXED trailing 90-day window of
    -- ALL this brand's offers AND at least 3 stores in the rows asked for. The window part stops the bucket set from
    -- changing with the requested range or offer; the range part keeps the k = 3 rule for every answer.
    select distinct m.host_shop_id, case when m.host_shop_id = 0 then null else s.categories[1] end as cat
      from t_daily_metrics m left join t_shop_install s on s.id = m.host_shop_id
     where p_group_by = 'host_category' and m.brand_id = v_brand
       and m.day > (now() at time zone 'utc')::date - 90
  ), win_cats as (
    select w.cat from win w where w.cat is not null group by w.cat having count(distinct w.host_shop_id) >= 3
  ), cat_hosts as (
    select hc.cat, case when hc.cat in (select cat from win_cats) then count(distinct hc.host_shop_id) else 0 end as n
      from hc where hc.cat is not null group by hc.cat
  ), other_hosts as (
    select count(distinct hc.host_shop_id) as n from hc left join cat_hosts c on c.cat = hc.cat
     where hc.host_shop_id <> 0 and (hc.cat is null or c.n < 3)
  ), keyed as (
    select hc.*,
           case p_group_by
             when 'day' then hc.day::text
             when 'brand' then hc.brand_id::text
             when 'deal' then hc.deal_id::text
             else case when (select n from other_hosts) between 1 and 2 then '_other'
                       when hc.cat is null or c.n < 3 then '_other' else hc.cat end
           end as k
      from hc left join cat_hosts c on c.cat = hc.cat
  )
  select k.k,
         case p_group_by when 'brand' then max(b.name) when 'deal' then max(d.title)
                         when 'host_category' then coalesce(max(tc.label), 'Other stores') else null end,
         sum(k.impressions)::bigint, sum(k.clicks)::bigint, sum(k.serves)::bigint, sum(k.claims)::bigint,
         sum(k.verified_claims)::bigint, sum(k.redemptions)::bigint, sum(k.reversals)::bigint,
         sum(k.redeemed_gmv), sum(k.host_earnings), sum(k.advertiser_spend),
         sum(k.shop_clicks)::bigint, sum(k.shop_clicks_auto)::bigint, sum(k.attributed_orders)::bigint,
         sum(k.reminders_sent)::bigint, sum(k.redeemed_after_reminder)::bigint,
         sum(k.expired_claims)::bigint, sum(k.expired_unused)::bigint
    from keyed k
    left join t_partner_brand b on p_group_by = 'brand' and b.id = k.brand_id
    left join t_partner_deal d on p_group_by = 'deal' and d.id = k.deal_id
    left join t_category tc on p_group_by = 'host_category' and tc.code = k.k
   group by k.k
   order by (k.k = '_other'), k.k;
end $$;

-- ------------------------------------------------------------------------------------------- M4. compliance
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

  -- Update 2 data of the orders in orders_to_redact (review U2 M4). Order ids come from the portal pids of THIS shop.
  -- Host side: the stored host order and its refunds go. Advertiser side: redemption and attribution rows keep their
  -- amounts (billing and lift counts) but lose the Shopify order id. Claims on these orders lose their serve token,
  -- and their reminder's provider id.
  if v_id is not null then
    with ids as (select fn_pid_order_id(p, v_domain) oid from unnest(coalesce(p_pids, '{}')) p)
    delete from t_host_order h using ids where h.shop_id = v_id and h.order_id = ids.oid;
    with ids as (select fn_pid_order_id(p, v_domain) oid from unnest(coalesce(p_pids, '{}')) p)
    delete from t_order_refund r using ids where r.shop_id = v_id and r.order_id = ids.oid;
    with ids as (select fn_pid_order_id(p, v_domain) oid from unnest(coalesce(p_pids, '{}')) p)
    update t_redemption r set order_id = -r.id from ids where r.advertiser_shop_id = v_id and r.order_id = ids.oid;
    with ids as (select fn_pid_order_id(p, v_domain) oid from unnest(coalesce(p_pids, '{}')) p)
    update t_attributed_order t set order_id = -t.id, updated_at = now() from ids
     where t.advertiser_shop_id = v_id and t.order_id = ids.oid;
  end if;
  update t_coupon_allocation a set ref_token = null
   where a.ref_token is not null and a.order_public_id = any (coalesce(p_pids, '{}'))
     and ((v_id is not null and a.host_shop_id = v_id)
          or a.order_public_id in (select l.public_id from t_order_ingest_log l where l.store_identifier = v_domain));
  update t_email_outbox o set provider_message_id = null, last_error = null
    from t_coupon_allocation a
   where a.id = o.allocation_id and a.contact_hash is null and a.contact_email is null and o.provider_message_id is not null
     and ((v_id is not null and a.host_shop_id = v_id)
          or a.order_public_id in (select l.public_id from t_order_ingest_log l where l.store_identifier = v_domain));

  if coalesce(p_email, '') <> '' then
    update t_partner_order o
       set email = null, phone = null, first_name = '', last_name = '', updated_at = now()
      from t_partner_brand b
     where b.id = o.brand_id and b.store_type = 'shopify' and b.store_identifier = v_domain
       and lower(o.email) = lower(p_email);
  end if;
  return n;
end $$;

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
    -- Update 2 (review U2 M4). Advertiser side: offers end, unassigned codes are voided (nothing to delete on a store
    -- we can no longer reach) and Shopify ids dropped; cohorts close; attributed orders keep their counts but lose
    -- the order id; pending revisions go; the discount link host is cleared.
    update public.t_partner_deal d set status = 'ended', updated_at = now()
      from public.t_partner_brand b
     where b.id = d.brand_id and b.shop_id = v_id and d.status <> 'ended';
    update public.t_issued_code set status = 'void', shopify_deleted_at = coalesce(shopify_deleted_at, now())
     where advertiser_shop_id = v_id and status in ('available', 'pending_import');
    update public.t_issued_code set shopify_code_gid = null where advertiser_shop_id = v_id and shopify_code_gid is not null;
    update public.t_discount_cohort c
       set status = case when c.status in ('creating', 'live') then 'closed' else c.status end,
           closed_at = coalesce(c.closed_at, now()), shopify_discount_gid = null
      from public.t_partner_deal d join public.t_partner_brand b on b.id = d.brand_id
     where d.id = c.deal_id and b.shop_id = v_id;
    update public.t_code_import_job j set status = 'error', error = 'shop redacted', finished_at = now()
      from public.t_partner_deal d join public.t_partner_brand b on b.id = d.brand_id
     where d.id = j.deal_id and b.shop_id = v_id and j.status in ('queued', 'running');
    update public.t_attributed_order set order_id = -id, updated_at = now() where advertiser_shop_id = v_id and order_id > 0;
    update public.t_redemption set order_id = -id where advertiser_shop_id = v_id and order_id > 0;
    delete from public.t_brand_revision r using public.t_partner_brand b where b.id = r.brand_id and b.shop_id = v_id;
    update public.t_partner_brand set discount_link_host = null, discount_link_mode = 'copy', discount_link_checked_at = null
     where shop_id = v_id;
    delete from public.t_order_refund where shop_id = v_id;
    delete from public.t_reconcile_state where shop_id = v_id;
    -- Legal acceptances stay as evidence of which version was accepted when, without the staff user id.
    update public.t_legal_acceptance set accepted_by = '0', revoked_by = null, revoked_at = coalesce(revoked_at, now())
     where shop_id = v_id;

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
           primary_domain = null, advertiser_enabled_at = null,
           is_advertiser = false, is_dev_store = false, profile_refreshed_at = null, uninstalled_at = coalesce(uninstalled_at, now()),
           redacted_at = now(), updated_at = now()
     where id = v_id;
  end if;

  return jsonb_build_object('shopId', v_id, 'contactsRedacted', v_contacts);
end $$;

-- ------------------------------------------------------------------------------------------- re-review R1
-- New offer of an approved brand: live at once only when its copy (title, description, image) is copy Shoperks already
-- approved for this brand; any other copy waits as pending_review until fn_review_offer (or fn_advertiser_review), so
-- ending an offer and publishing a reworded one cannot skip the review of an edit. Otherwise as in 014.
create or replace function public.fn_advertiser_offer_create(p_shop_id bigint, p_offer jsonb)
returns jsonb language plpgsql set search_path = public as $$
declare g jsonb; v_id bigint; v_end timestamptz; v_days int; v_title text; v_desc text; v_image text; v_known boolean;
begin
  g := fn_advertiser_guard(p_shop_id);
  if g ? 'error' then return g; end if;
  if g ->> 'currency' is null then return jsonb_build_object('error', 'currency_unknown'); end if;
  v_end := (p_offer ->> 'endsAt')::timestamptz;
  v_days := coalesce((p_offer ->> 'validityDays')::int, 21);
  if v_end <= now() + interval '1 day' then return jsonb_build_object('error', 'invalid_ends_at'); end if;
  if p_offer ->> 'discountType' = 'percentage' and (p_offer ->> 'discountValue')::numeric not between 1 and 90 then
    return jsonb_build_object('error', 'invalid_discount_value');
  end if;
  v_title := p_offer ->> 'title';
  v_desc := coalesce(p_offer ->> 'description', '');
  v_image := coalesce(p_offer ->> 'image', '');
  v_known := g ->> 'reviewStatus' = 'approved' and exists (
    select 1 from t_partner_deal d where d.brand_id = (g ->> 'brandId')::bigint and d.copy_reviewed_at is not null
       and d.title = v_title and coalesce(d.description, '') = v_desc and coalesce(d.image, '') = v_image);
  insert into t_partner_deal (brand_id, code, title, description, image, code_mode, status, is_active,
                              discount_type, discount_value, currency, redeem_min_subtotal, min_order_amount,
                              combines_with, code_prefix, start_time, end_time, valid_till, max_allocations,
                              validity_days, lift_test, version, copy_reviewed_at)
  values ((g ->> 'brandId')::bigint, null, v_title, v_desc, v_image, 'unique',
          case when v_known then 'live' else 'pending_review' end, true,
          p_offer ->> 'discountType', (p_offer ->> 'discountValue')::numeric, g ->> 'currency',
          coalesce((p_offer ->> 'redeemMinSubtotal')::numeric, 0), coalesce((p_offer ->> 'showMinHostOrder')::bigint, 0),
          coalesce(p_offer -> 'combinesWith', '{"orderDiscounts":false,"productDiscounts":false,"shippingDiscounts":true}'::jsonb),
          nullif(p_offer ->> 'codePrefix', ''), now(), v_end, v_end + make_interval(days => v_days + 7),
          (p_offer ->> 'maxClaims')::bigint, v_days, coalesce((p_offer ->> 'liftTest')::boolean, true), 1,
          case when v_known then now() end)
  returning id into v_id;
  return fn_advertiser_offer_json(v_id);
end $$;

-- pause / resume / end (014). Resume goes live only for an approved brand AND reviewed copy; an offer whose copy waits
-- for review goes back to pending_review (so pause + resume cannot skip the review either).
create or replace function public.fn_advertiser_offer_action(p_shop_id bigint, p_deal_id bigint, p_action text)
returns jsonb language plpgsql set search_path = public as $$
declare g jsonb; d t_partner_deal; v_to text;
begin
  if p_action not in ('pause', 'resume', 'end') then return jsonb_build_object('error', 'invalid_action'); end if;
  g := fn_advertiser_guard(p_shop_id);
  if g ? 'error' and not (p_action in ('pause', 'end') and g ->> 'error' in ('terms_required', 'brand_not_allowed')) then
    return g;
  end if;
  select d0.* into d from t_partner_deal d0 join t_partner_brand b on b.id = d0.brand_id
   where d0.id = p_deal_id and b.shop_id = p_shop_id for update of d0;
  if not found then return jsonb_build_object('error', 'offer_not_found'); end if;
  if d.replaced_by_deal_id is not null then return jsonb_build_object('error', 'offer_replaced', 'replacedById', d.replaced_by_deal_id::text); end if;
  v_to := case
    when p_action = 'pause'  and d.status in ('live', 'pending_review') then 'paused'
    when p_action = 'resume' and d.status = 'paused' then
         case when g ->> 'reviewStatus' = 'approved' and d.copy_reviewed_at is not null then 'live' else 'pending_review' end
    when p_action = 'end'    and d.status <> 'ended' then 'ended'
  end;
  if v_to is null then
    if (p_action = 'pause' and d.status = 'paused') or (p_action = 'resume' and d.status in ('live', 'pending_review'))
       or (p_action = 'end' and d.status = 'ended') then
      return fn_advertiser_offer_json(d.id);
    end if;
    return jsonb_build_object('error', 'invalid_transition');
  end if;
  update t_partner_deal set status = v_to, updated_at = now() where id = d.id;
  return fn_advertiser_offer_json(d.id);
end $$;

-- ------------------------------------------------------------------------------------------- L7
alter function public.fn_advertiser_state(bigint) set search_path = app_private, public, pg_temp;

-- ------------------------------------------------------------------------------------------- grants: service_role only
do $$
declare f text;
begin
  foreach f in array array[
    'fn_public_id(text,text,text)', 'fn_pid_order_id(text,text)', 'fn_host_order_state(text,bigint)',
    'fn_host_order_verified(text,bigint)', 'fn_claim_offer_core(bigint,text,bigint,text,text,text)',
    'fn_claim_offer(bigint,text,bigint,text,text,text)',
    'fn_record_serves_v2(text,bigint,bigint[],text[],boolean[])', 'fn_record_serves_v2(text,bigint,bigint[],text[])',
    'fn_serve_release_link(text,bigint[])', 'fn_advertiser_offer_create(bigint,jsonb)', 'fn_advertiser_offer_action(bigint,bigint,text)', 'fn_lift_counts(bigint,date,date)',
    'fn_brand_website_ok(bigint,text)', 'fn_brand_competitor_categories(bigint)', 'fn_revision_json(bigint,bigint)',
    'fn_revision_merge(bigint,bigint,jsonb,jsonb)', 'fn_sorted_cats(jsonb)', 'fn_advertiser_brand_json(bigint)',
    'fn_advertiser_offer_json(bigint)', 'fn_advertiser_brand_put(bigint,jsonb)',
    'fn_advertiser_offer_update(bigint,bigint,jsonb)', 'fn_advertiser_review(bigint,boolean)', 'fn_review_queue()',
    'fn_review_revision(bigint,boolean,text)', 'fn_review_offer(bigint,boolean)', 'fn_order_apply(text,jsonb)',
    'fn_host_context_u2(bigint)', 'fn_offer_context(text)', 'fn_host_brand_context(bigint)',
    'fn_claim_offer_v2(bigint,text,bigint,text,text,text,text,boolean,text,boolean)',
    'fn_code_import_finish(bigint,jsonb)', 'fn_code_owner_checks(int)', 'fn_code_owner_set(bigint,text,text)',
    'fn_metrics_rows_v2(text,bigint,date,date,text,bigint)',
    'fn_customer_redact(text,text,text,text[])', 'fn_shop_redact(text)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

commit;
