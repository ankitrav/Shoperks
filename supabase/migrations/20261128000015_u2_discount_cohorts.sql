-- Shoperks v2 Update 2 migration 015: weekly discount cohorts and unique code pools. Owner: WP9.
-- Applies after 001..013 and 014 (WP8, built in parallel: 015 does not need 014 and repeats the one column it
-- uses, t_partner_deal.validity_days, with "if not exists"). Not applied anywhere yet.
-- See docs/v2/SCOPE_U2.md 3.4 and docs/v2/CHANGES_wp9-10.md.
--
-- Why cohorts: a Shopify code discount has ONE endsAt for all of its redeem codes, so one discount per deal
-- cannot give every buyer the same window. Each unique-code deal gets one Shopify discount per serve week
-- ("cohort"). A code claimed in cohort k expires at serve_until(k) + validity_days, so every buyer gets
-- between validity_days and validity_days + cohort_days days (default 21 to 28).
--
-- Contents:
--   1. t_discount_cohort; cohort_id and shopify_code_gid on codes; cohort_id on import jobs; expires_at on claims.
--   2. validity_days (default 21, lead decision 2026-11-28) and the validity config default.
--   3. fn_claim_offer: same rules as 012, but a unique code is taken only from the deal's CURRENT cohort
--      (serve window contains now), and the claim stores the buyer's own expiry. One statement, one snapshot:
--      a code of a cohort whose window has ended is never handed out, even before it is voided.
--   4. Pool RPCs for jobs/code_pool_refill (service_role only): cohort open/live/fail, import create/start/
--      finish/fail, refill plan, tick (close + void), void codes to delete on Shopify, job lease.
--   5. Cron: code_pool_refill (10 min), reconcile_orders (hourly), discount_link_probe (daily, WP18 job).

begin;

-- ---------------------------------------------------------------------------------------------
-- 1. Tables and columns
-- ---------------------------------------------------------------------------------------------
create table if not exists public.t_discount_cohort (
  id                    bigint generated always as identity primary key,
  deal_id               bigint not null references public.t_partner_deal(id),
  cohort_no             int    not null check (cohort_no >= 1),
  serve_from            timestamptz not null,
  serve_until           timestamptz not null,
  code_expires_at       timestamptz not null,       -- Shopify discount endsAt for every code in this cohort
  shopify_discount_gid  text,
  initial_code          text,                       -- the code passed to discountCodeBasicCreate (idempotent lookup)
  status                text not null default 'creating' check (status in ('creating','live','closed','void')),
  create_attempts       int  not null default 0,
  last_error            text,
  created_at            timestamptz not null default now(),
  closed_at             timestamptz,
  unique (deal_id, cohort_no),
  check (serve_until > serve_from),
  check (serve_until - serve_from <= interval '7 days 1 hour'),
  check (code_expires_at >= serve_until + interval '14 days')
);
create index if not exists idx_cohort_deal_live on public.t_discount_cohort (deal_id, serve_until) where status = 'live';
create index if not exists idx_cohort_open on public.t_discount_cohort (status) where status in ('creating','live');
alter table public.t_discount_cohort enable row level security;

alter table public.t_issued_code
  add column if not exists cohort_id          bigint references public.t_discount_cohort(id),
  add column if not exists shopify_code_gid   text,              -- DiscountRedeemCode id (needed to delete unused codes)
  add column if not exists shopify_deleted_at timestamptz,       -- void code removed on Shopify
  add column if not exists import_error       text;
alter table public.t_code_import_job
  add column if not exists cohort_id bigint references public.t_discount_cohort(id),
  add column if not exists attempts  int not null default 0;
create index if not exists idx_issued_available_cohort on public.t_issued_code (cohort_id, id) where status = 'available';
create index if not exists idx_issued_void_undeleted on public.t_issued_code (cohort_id) where status = 'void' and shopify_deleted_at is null;
create index if not exists idx_issued_import_job on public.t_issued_code (import_job_id) where import_job_id is not null;

-- The buyer's own expiry (cohort end for unique codes, deal valid_till for legacy shared codes).
alter table public.t_coupon_allocation add column if not exists expires_at timestamptz;

-- ---------------------------------------------------------------------------------------------
-- 2. Validity (SCOPE_U2 5.3). 014 (WP8) adds the same column; whichever runs first wins, and the
--    default is set to the lead decision (21) either way.
-- ---------------------------------------------------------------------------------------------
alter table public.t_partner_deal
  add column if not exists validity_days int not null default 21 check (validity_days between 14 and 30);
alter table public.t_partner_deal alter column validity_days set default 21;
update public.t_targeting_config
   set value = jsonb_set(value, '{default_validity_days}', '21'::jsonb), updated_at = now()
 where key = 'validity' and value ->> 'default_validity_days' = '14';

-- Job leases (one runner per job at a time; PostgREST calls are separate transactions, so no advisory locks).
create table if not exists public.t_job_lease (
  name         text primary key check (name ~ '^[a-z_]{3,40}$'),
  locked_until timestamptz not null,
  holder       text not null default ''
);
alter table public.t_job_lease enable row level security;

-- ---------------------------------------------------------------------------------------------
-- 3. Cohort lookups and the claim
-- ---------------------------------------------------------------------------------------------
-- The cohort a claim made now draws from: live, serve window contains now.
create or replace function public.fn_current_cohort(p_deal_id bigint)
returns public.t_discount_cohort language sql stable set search_path = public as $$
  select * from t_discount_cohort
   where deal_id = p_deal_id and status = 'live' and serve_from <= now() and serve_until > now()
   order by cohort_no desc limit 1;
$$;

-- Voids unassigned codes of cohorts whose serve window ended (and of every cohort of an ended deal).
-- The refill job then deletes them on Shopify (discountCodeRedeemCodeBulkDelete). Returns the number voided.
-- Safe next to concurrent claims: a code being assigned is row-locked by fn_claim_offer and is re-checked
-- (status = 'available') after the lock is released, so it is never both assigned and void.
create or replace function public.fn_void_stale_codes(p_deal_id bigint)
returns int language sql set search_path = public as $$
  with v as (
    update t_issued_code ic set status = 'void'
      from t_discount_cohort c join t_partner_deal d on d.id = c.deal_id
     where c.id = ic.cohort_id and c.deal_id = p_deal_id and ic.status in ('available', 'pending_import')
       and (c.serve_until <= now() or d.status = 'ended' or c.status in ('closed', 'void'))
       and (ic.status = 'available' or not exists (
             select 1 from t_code_import_job j where j.id = ic.import_job_id and j.status in ('queued', 'running')))
    returning 1)
  select count(*)::int from v;
$$;

-- Same rules as 012 (review M5, L4, idempotency), two changes for cohorts:
--   * a unique code comes only from the current cohort (or a legacy pool without cohort);
--   * the claim stores expires_at, and valid_till in the answer is the buyer's own expiry.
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

-- Show an existing claim again: the buyer's own expiry.
create or replace function public.fn_claim_reveal(p_pid text, p_contact_hash text)
returns table(status text, code text, deal_title text, brand_name text, brand_website text, valid_till timestamptz)
language sql stable set search_path = public as $$
  select 'ok'::text, a.code, d.title, b.name, b.website, coalesce(a.expires_at, d.valid_till)
    from t_coupon_allocation a join t_partner_deal d on d.id = a.deal_id join t_partner_brand b on b.id = d.brand_id
   where a.order_public_id = p_pid and coalesce(p_pid, '') <> ''
     and a.contact_hash is not null and a.contact_hash = p_contact_hash
   limit 1;
$$;

-- ---------------------------------------------------------------------------------------------
-- 4. Pool RPCs (jobs/code_pool_refill). Every Shopify call happens in the edge function between them.
-- ---------------------------------------------------------------------------------------------
create or replace function public.fn_job_lease(p_name text, p_seconds int, p_holder text default '')
returns boolean language sql set search_path = public as $$
  insert into t_job_lease as l (name, locked_until, holder)
  values (p_name, now() + make_interval(secs => p_seconds), coalesce(p_holder, ''))
  on conflict (name) do update set locked_until = excluded.locked_until, holder = excluded.holder
   where l.locked_until < now()
  returning true;
$$;

create or replace function public.fn_job_release(p_name text, p_holder text default '')
returns void language sql set search_path = public as $$
  update t_job_lease set locked_until = now() - interval '1 second' where name = p_name and holder = coalesce(p_holder, '');
$$;

-- Cohort length in days (config validity.cohort_days, clamped to 1..7).
create or replace function public.fn_cohort_days()
returns int language sql stable set search_path = public as $$
  select least(greatest(coalesce((select (value ->> 'cohort_days')::int from t_targeting_config where key = 'validity'), 7), 1), 7);
$$;

-- Unique-code deals that need their next cohort now: live, advertiser installed, and the last open cohort
-- ends within p_lead_hours (or there is none). Deals with less than an hour of serving left get none.
create or replace function public.fn_cohorts_to_open(p_lead_hours int default 24, p_limit int default 50)
returns table(deal_id bigint, shop_id bigint, shop_domain text)
language sql stable set search_path = public as $$
  select d.id, s.id, s.shop_domain
    from t_partner_deal d
    join t_partner_brand b on b.id = d.brand_id
    join t_shop_install s on s.id = b.shop_id
   where d.code_mode = 'unique' and d.status = 'live' and d.is_active and b.is_active
     and b.review_status = 'approved' and s.uninstalled_at is null
     and d.end_time > now() + interval '1 hour'
     and coalesce((select max(c.serve_until) from t_discount_cohort c
                    where c.deal_id = d.id and c.status in ('creating', 'live')), '-infinity'::timestamptz)
         <= now() + make_interval(hours => p_lead_hours)
     and coalesce((select max(c.serve_until) from t_discount_cohort c
                    where c.deal_id = d.id and c.status in ('creating', 'live')), '-infinity'::timestamptz)
         < d.end_time - interval '1 hour'
   order by d.id
   limit p_limit;
$$;

-- Creates the next cohort row of a deal (idempotent: an unfinished 'creating' cohort is returned instead).
-- serve_from = end of the last open cohort, or now if that is in the past (no gap, no overlap);
-- serve_until = serve_from + cohort_days, capped at the deal end; code_expires_at = serve_until + validity_days.
create or replace function public.fn_cohort_open(p_deal_id bigint)
returns setof public.t_discount_cohort language plpgsql set search_path = public as $$
declare
  v_deal  record;
  v_last  t_discount_cohort;
  v_from  timestamptz;
  v_until timestamptz;
  v_no    int;
begin
  select * into v_deal from t_partner_deal where id = p_deal_id for update;
  if not found or v_deal.code_mode <> 'unique' then return; end if;

  return query select * from t_discount_cohort where deal_id = p_deal_id and status = 'creating' order by cohort_no limit 1;
  if found then return; end if;

  select * into v_last from t_discount_cohort where deal_id = p_deal_id and status in ('creating', 'live')
   order by serve_until desc limit 1;
  v_from  := greatest(now(), coalesce(v_last.serve_until, now()));
  v_until := least(v_from + make_interval(days => fn_cohort_days()), v_deal.end_time);
  if v_until <= v_from + interval '1 hour' then return; end if;
  select coalesce(max(cohort_no), 0) + 1 into v_no from t_discount_cohort where deal_id = p_deal_id;

  return query
    insert into t_discount_cohort (deal_id, cohort_no, serve_from, serve_until, code_expires_at)
    values (p_deal_id, v_no, v_from, v_until, v_until + make_interval(days => v_deal.validity_days))
    returning *;
end $$;

-- Cohorts whose Shopify discount still has to be created (new, or a failed attempt to retry).
create or replace function public.fn_cohorts_creating(p_limit int default 50)
returns table(cohort_id bigint, deal_id bigint, cohort_no int, serve_until timestamptz, code_expires_at timestamptz,
              initial_code text, create_attempts int, shop_id bigint, shop_domain text, title text, version int,
              discount_type text, discount_value numeric, redeem_min_subtotal numeric, combines_with jsonb,
              code_prefix text, currency text)
language sql stable set search_path = public as $$
  select c.id, c.deal_id, c.cohort_no, c.serve_until, c.code_expires_at, c.initial_code, c.create_attempts,
         s.id, s.shop_domain, d.title, d.version, d.discount_type, d.discount_value, d.redeem_min_subtotal,
         d.combines_with, d.code_prefix, coalesce(d.currency, s.currency)
    from t_discount_cohort c
    join t_partner_deal d on d.id = c.deal_id
    join t_partner_brand b on b.id = d.brand_id
    join t_shop_install s on s.id = b.shop_id
   where c.status = 'creating' and c.serve_until > now() and s.uninstalled_at is null and c.create_attempts < 20
   order by c.id
   limit p_limit;
$$;

-- Registers the code that will be the discount's first code (before discountCodeBasicCreate), so a retry
-- after a lost answer can find the discount by that code. Returns false if the code is taken (regenerate).
create or replace function public.fn_cohort_initial_code(p_cohort_id bigint, p_code text)
returns boolean language plpgsql set search_path = public as $$
declare v_c record; v_adv bigint;
begin
  select c.*, b.shop_id adv into v_c from t_discount_cohort c join t_partner_deal d on d.id = c.deal_id
    join t_partner_brand b on b.id = d.brand_id where c.id = p_cohort_id for update of c;
  if not found or v_c.status <> 'creating' then return false; end if;
  if v_c.initial_code is not null then return v_c.initial_code = upper(btrim(p_code)); end if;
  insert into t_issued_code (deal_id, advertiser_shop_id, code, status, cohort_id)
  values (v_c.deal_id, v_c.adv, upper(btrim(p_code)), 'pending_import', p_cohort_id)
  on conflict (code_norm) do nothing;
  if not found then return false; end if;
  update t_discount_cohort set initial_code = upper(btrim(p_code)), create_attempts = create_attempts + 1 where id = p_cohort_id;
  return true;
end $$;

create or replace function public.fn_cohort_create_attempt(p_cohort_id bigint, p_error text)
returns void language sql set search_path = public as $$
  update t_discount_cohort set create_attempts = create_attempts + 1, last_error = left(p_error, 500)
   where id = p_cohort_id and status = 'creating';
$$;

-- The Shopify discount exists: cohort live, its first code available (with its DiscountRedeemCode id if known).
create or replace function public.fn_cohort_live(p_cohort_id bigint, p_discount_gid text, p_initial_code_gid text)
returns boolean language plpgsql set search_path = public as $$
declare v_c t_discount_cohort;
begin
  update t_discount_cohort set status = 'live', shopify_discount_gid = p_discount_gid, last_error = null
   where id = p_cohort_id and status = 'creating'
  returning * into v_c;
  if not found then return false; end if;
  update t_issued_code set status = 'available', shopify_code_gid = coalesce(p_initial_code_gid, shopify_code_gid)
   where cohort_id = p_cohort_id and code_norm = v_c.initial_code and status = 'pending_import';
  return true;
end $$;

-- How many codes each open cohort needs now (SCOPE_U2 3.4):
--   target = max(pool_low_watermark, ceil(3 x claims_last_24h x cohort_days / 7)); refill when stock < watermark,
--   up to target, capped by claims left on the deal (minus this cohort's stock; other cohorts' unused codes
--   are voided when their week ends) and p_max_per_cohort per run.
-- stock = available + pending_import codes of the cohort.
create or replace function public.fn_cohort_refill_plan(p_max_per_cohort int default 1000, p_limit int default 50)
returns table(cohort_id bigint, deal_id bigint, shop_id bigint, shop_domain text, discount_gid text, code_prefix text,
              stock int, need int)
language sql stable set search_path = public as $$
  with c as (
    select c.id, c.deal_id, s.id shop_id, s.shop_domain, c.shopify_discount_gid, d.code_prefix,
           d.pool_low_watermark, d.max_allocations, d.allocated_count,
           (select count(*) from t_issued_code ic where ic.cohort_id = c.id and ic.status in ('available', 'pending_import'))::int stock,
           (select count(*) from t_coupon_allocation a where a.deal_id = c.deal_id and a.allocated_at > now() - interval '24 hours')::int c24
      from t_discount_cohort c
      join t_partner_deal d on d.id = c.deal_id
      join t_partner_brand b on b.id = d.brand_id
      join t_shop_install s on s.id = b.shop_id
     where c.status = 'live' and c.shopify_discount_gid is not null and c.serve_until > now()
       and d.status = 'live' and d.is_active and s.uninstalled_at is null
  ), t as (
    select c.*, greatest(c.pool_low_watermark, ceil(3.0 * c.c24 * fn_cohort_days() / 7.0)::int) target from c
  )
  select t.id, t.deal_id, t.shop_id, t.shop_domain, t.shopify_discount_gid, t.code_prefix, t.stock,
         least(t.target - t.stock, p_max_per_cohort, greatest(t.max_allocations - t.allocated_count - t.stock, 0))::int
    from t
   where t.stock < t.pool_low_watermark
     and least(t.target - t.stock, p_max_per_cohort, greatest(t.max_allocations - t.allocated_count - t.stock, 0)) > 0
   order by t.id
   limit p_limit;
$$;

-- Creates an import job and its codes (status pending_import). Codes already in use anywhere are skipped
-- (global uniqueness on code_norm), and the codes actually inserted are returned, so the caller sends
-- exactly those to discountRedeemCodeBulkAdd.
create or replace function public.fn_code_import_create(p_cohort_id bigint, p_codes text[])
returns table(job_id bigint, codes text[]) language plpgsql set search_path = public as $$
declare v_c record; v_job bigint; v_codes text[];
begin
  select c.id, c.deal_id, c.status, b.shop_id adv into v_c from t_discount_cohort c
    join t_partner_deal d on d.id = c.deal_id join t_partner_brand b on b.id = d.brand_id where c.id = p_cohort_id;
  if not found or v_c.status <> 'live' or cardinality(p_codes) = 0 or cardinality(p_codes) > 250 then return; end if;
  insert into t_code_import_job (deal_id, cohort_id, requested, status) values (v_c.deal_id, p_cohort_id, 0, 'queued')
  returning id into v_job;
  with ins as (
    insert into t_issued_code (deal_id, advertiser_shop_id, code, status, cohort_id, import_job_id)
    select v_c.deal_id, v_c.adv, upper(btrim(x)), 'pending_import', p_cohort_id, v_job
      from unnest(p_codes) x
    on conflict (code_norm) do nothing
    returning code)
  select coalesce(array_agg(code order by code), '{}') into v_codes from ins;
  update t_code_import_job set requested = cardinality(v_codes) where id = v_job;
  return query select v_job, v_codes;
end $$;

create or replace function public.fn_code_import_started(p_job_id bigint, p_bulk_gid text)
returns void language sql set search_path = public as $$
  update t_code_import_job set status = 'running', bulk_creation_gid = p_bulk_gid, attempts = attempts + 1
   where id = p_job_id and status in ('queued', 'running');
$$;

-- The bulk add call failed before Shopify accepted it: the job's codes are marked failed (never shown).
create or replace function public.fn_code_import_failed(p_job_id bigint, p_error text)
returns void language plpgsql set search_path = public as $$
begin
  update t_issued_code set status = 'failed', import_error = left(p_error, 200)
   where import_job_id = p_job_id and status = 'pending_import';
  update t_code_import_job set status = 'error', error = left(p_error, 500), finished_at = now()
   where id = p_job_id and status in ('queued', 'running');
end $$;

-- Running bulk creations to poll.
create or replace function public.fn_code_imports_running(p_limit int default 50)
returns table(job_id bigint, cohort_id bigint, bulk_gid text, shop_id bigint, shop_domain text, discount_gid text)
language sql stable set search_path = public as $$
  select j.id, j.cohort_id, j.bulk_creation_gid, s.id, s.shop_domain, c.shopify_discount_gid
    from t_code_import_job j
    join t_discount_cohort c on c.id = j.cohort_id
    join t_partner_deal d on d.id = j.deal_id
    join t_partner_brand b on b.id = d.brand_id
    join t_shop_install s on s.id = b.shop_id
   where j.status = 'running' and j.bulk_creation_gid is not null and s.uninstalled_at is null
   order by j.id
   limit p_limit;
$$;

-- Finishes a bulk creation. p_results: [{code, gid|null, error|null}] from discountRedeemCodeBulkCreation.codes.
-- Created codes become available (with their DiscountRedeemCode id); failed ones become failed. A code
-- that "must be unique" on a job that was sent more than once was created by the earlier attempt: it is
-- available with an unknown id (looked up before deletion). Codes of the job missing from the results stay
-- pending and are failed. Idempotent: only pending_import codes change.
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
       set status = case when r.err is null or (v_job.attempts > 1 and r.err ~* 'unique|taken|already') then 'available' else 'failed' end,
           shopify_code_gid = case when r.err is null then r.gid end,
           import_error = left(r.err, 200)
      from r
     where ic.import_job_id = p_job_id and ic.code_norm = r.code and ic.status = 'pending_import'
    returning ic.status)
  select count(*) filter (where status = 'available'), count(*) filter (where status = 'failed') into v_ok, v_bad from upd;
  update t_issued_code set status = 'failed', import_error = 'missing from bulk creation result'
   where import_job_id = p_job_id and status = 'pending_import';
  get diagnostics v_missing = row_count;
  v_bad := v_bad + v_missing;
  update t_code_import_job set status = 'done', imported = v_ok, failed = v_bad, finished_at = now() where id = p_job_id;
  return query select v_ok, v_bad;
end $$;

-- Periodic DB-only step: closes cohorts whose window ended (and every cohort of an ended deal) and voids
-- their unassigned codes. Returns the counts.
create or replace function public.fn_cohort_tick()
returns table(closed int, voided int) language plpgsql set search_path = public as $$
declare v_closed int := 0; v_void int := 0; v_d bigint; v_n int;
begin
  for v_d in select distinct c.deal_id from t_discount_cohort c join t_partner_deal d on d.id = c.deal_id
              where c.status in ('creating', 'live') and (c.serve_until <= now() or d.status = 'ended') loop
    update t_discount_cohort c set status = case when c.shopify_discount_gid is null then 'void' else 'closed' end,
                                   closed_at = now()
      from t_partner_deal d
     where d.id = c.deal_id and c.deal_id = v_d and c.status in ('creating', 'live')
       and (c.serve_until <= now() or d.status = 'ended');
    get diagnostics v_n = row_count;
    v_closed := v_closed + v_n;
    v_void := v_void + fn_void_stale_codes(v_d);
  end loop;
  return query select v_closed, v_void;
end $$;

-- The cohort's Shopify discount is gone (deleted by the merchant): retire the cohort so a new one opens on the
-- next run; its unassigned codes are void (nothing to delete on Shopify).
create or replace function public.fn_cohort_void(p_cohort_id bigint, p_reason text)
returns void language plpgsql set search_path = public as $$
begin
  update t_discount_cohort set status = 'void', closed_at = now(), last_error = left(p_reason, 500)
   where id = p_cohort_id and status in ('creating', 'live');
  update t_issued_code set status = 'void', shopify_deleted_at = now()
   where cohort_id = p_cohort_id and status in ('available', 'pending_import');
end $$;

-- Void codes still present on Shopify, grouped by cohort discount (max p_per_cohort ids each).
-- Codes without a DiscountRedeemCode id are returned with gid null; the job looks them up first.
create or replace function public.fn_void_codes_to_delete(p_per_cohort int default 250, p_limit int default 20)
returns table(cohort_id bigint, discount_gid text, shop_id bigint, shop_domain text, code_ids bigint[], codes text[], gids text[])
language sql stable set search_path = public as $$
  select c.id, c.shopify_discount_gid, s.id, s.shop_domain,
         (array_agg(ic.id order by ic.id))[1:p_per_cohort],
         (array_agg(ic.code order by ic.id))[1:p_per_cohort],
         (array_agg(ic.shopify_code_gid order by ic.id))[1:p_per_cohort]
    from t_issued_code ic
    join t_discount_cohort c on c.id = ic.cohort_id
    join t_partner_deal d on d.id = c.deal_id
    join t_partner_brand b on b.id = d.brand_id
    join t_shop_install s on s.id = b.shop_id
   where ic.status = 'void' and ic.shopify_deleted_at is null and c.shopify_discount_gid is not null
     and s.uninstalled_at is null
   group by c.id, c.shopify_discount_gid, s.id, s.shop_domain
   order by c.id
   limit p_limit;
$$;

-- Fills in DiscountRedeemCode ids found by listing a discount's codes (recovery for codes with unknown id).
create or replace function public.fn_code_gids_set(p_cohort_id bigint, p_pairs jsonb)
returns int language sql set search_path = public as $$
  with r as (select upper(btrim(x ->> 'code')) code, x ->> 'gid' gid
               from jsonb_array_elements(case when jsonb_typeof(p_pairs) = 'array' then p_pairs else '[]'::jsonb end) x),
  u as (update t_issued_code ic set shopify_code_gid = r.gid from r
         where ic.cohort_id = p_cohort_id and ic.code_norm = r.code and ic.shopify_code_gid is null and r.gid is not null
        returning 1)
  select count(*)::int from u;
$$;

-- Marks void codes deleted on Shopify (bulk delete job accepted). p_ids: t_issued_code ids.
create or replace function public.fn_void_codes_deleted(p_ids bigint[])
returns int language sql set search_path = public as $$
  with u as (update t_issued_code set shopify_deleted_at = now()
              where id = any (p_ids) and status = 'void' and shopify_deleted_at is null returning 1)
  select count(*)::int from u;
$$;

-- Grants: service_role only.
do $$
declare f text;
begin
  foreach f in array array[
    'fn_current_cohort(bigint)', 'fn_void_stale_codes(bigint)',
    'fn_claim_offer(bigint,text,bigint,text,text,text)', 'fn_claim_reveal(text,text)',
    'fn_job_lease(text,int,text)', 'fn_job_release(text,text)', 'fn_cohort_days()',
    'fn_cohorts_to_open(int,int)', 'fn_cohort_open(bigint)', 'fn_cohorts_creating(int)',
    'fn_cohort_initial_code(bigint,text)', 'fn_cohort_create_attempt(bigint,text)', 'fn_cohort_live(bigint,text,text)',
    'fn_cohort_refill_plan(int,int)', 'fn_code_import_create(bigint,text[])', 'fn_code_import_started(bigint,text)',
    'fn_code_import_failed(bigint,text)', 'fn_code_imports_running(int)', 'fn_code_import_finish(bigint,jsonb)',
    'fn_cohort_tick()', 'fn_void_codes_to_delete(int,int)', 'fn_code_gids_set(bigint,jsonb)',
    'fn_void_codes_deleted(bigint[])', 'fn_cohort_void(bigint,text)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

-- ---------------------------------------------------------------------------------------------
-- 4b. U2 integration: the advertiser offer JSON (014, WP8) gains the current cohort (SCOPE_U2 10.2:
--     cohort:{no, expiresAt, available}); null while no cohort is live. Same body as 014 otherwise.
-- ---------------------------------------------------------------------------------------------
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
    'replacedById', d.replaced_by_deal_id::text,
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
revoke all on function public.fn_advertiser_offer_json(bigint) from public, anon, authenticated;
grant execute on function public.fn_advertiser_offer_json(bigint) to service_role;

-- ---------------------------------------------------------------------------------------------
-- 5. Jobs (U2). code_pool_refill every 10 min; reconcile_orders hourly (WP10); discount_link_probe daily (WP18).
--    No-op locally (no pg_net); URLs from Vault at run time (013).
-- ---------------------------------------------------------------------------------------------
select app_private.fn_schedule_job('shoperks_code_pool_refill',    '*/10 * * * *', 'code_pool_refill');
select app_private.fn_schedule_job('shoperks_reconcile_orders',    '7 * * * *',    'reconcile_orders');
select app_private.fn_schedule_job('shoperks_discount_link_probe', '41 22 * * *',  'discount_link_probe');

commit;
