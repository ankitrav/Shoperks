-- Shoperks v2 Update 2 migration 017: claim v2. Owner: WP18. See docs/v2/SCOPE_U2.md 3.5, 5.1, 5.2, 5.3.
--
--   - versioned buyer consent: every claim stores the consent version AND the SHA-256 of the exact words shown
--     (copied from t_legal_doc at claim time); unknown versions are refused (consent_version_unknown);
--   - separate, optional reminder consent (own version and hash);
--   - unique codes only for host orders confirmed by the host's signed orders/create webhook (t_host_order,
--     written by WP10's webhook or its just-in-time lookup): otherwise order_unverified (closes review M5);
--   - lift-test link arm (t_offer_serve.arm = 'link') can never be claimed (not_available);
--   - stale codes of closed cohorts voided before a code is popped (fn_void_stale_codes, 015);
--   - buyer expiry (cohort code_expires_at, or the legacy deal valid_till) stored on the claim;
--   - shop link facts: link mode (auto | copy), discount link host and the serve token (sp) of this claim;
--   - fn_claim_reveal_v2: the reveal path with the same extra fields;
--   - discount link probe RPCs for jobs/discount_link_probe.
--
-- Depends on 013 (fn_flag), 014 (t_legal_doc, brand discount_link_* columns, t_shop_install.primary_domain),
-- 015 (t_discount_cohort, fn_void_stale_codes, t_coupon_allocation.expires_at) and 016 (t_offer_serve.ref_token,
-- arm). Wraps fn_claim_offer (012) instead of rewriting it, so every U1 claim rule (one claim per order,
-- already_claimed, already_have, race-safe allocation) is unchanged.
-- Additive only; re-applying is a no-op. Service role only.

begin;

alter table public.t_coupon_allocation
  add column if not exists consent_version          text,
  add column if not exists consent_sha256           text check (consent_sha256 is null or consent_sha256 ~ '^[0-9a-f]{64}$'),
  add column if not exists reminder_consent         boolean not null default false,
  add column if not exists reminder_consent_version text,
  add column if not exists reminder_consent_sha256  text check (reminder_consent_sha256 is null or reminder_consent_sha256 ~ '^[0-9a-f]{64}$'),
  add column if not exists ref_token                text;     -- serve token of this (order, deal); goes into shop links as sp

-- One rule for the shop link of a brand, used by claims (here) and reminder emails (018).
-- 'auto' only for an advertiser brand whose daily probe passed, not forced to copy, flag on.
create or replace function public.fn_brand_link(p_brand_id bigint)
returns table(link_mode text, link_host text)
language sql stable set search_path = public as $$
  select case when b.shop_id is not null and b.discount_link_mode = 'auto' and not b.discount_link_force_copy
                   and b.discount_link_host is not null and fn_flag('auto_apply_links') then 'auto' else 'copy' end,
         coalesce(b.discount_link_host, nullif(substring(b.website from '^https://([^/:?#]+)'), ''))
    from t_partner_brand b where b.id = p_brand_id;
$$;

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
  if v_deal.id is not null and v_deal.code_mode = 'unique' and coalesce(p_require_verified, true)
     and not exists (select 1 from t_host_order h where h.order_public_id = p_pid and h.shop_id = p_host_shop_id)
     and not exists (select 1 from t_coupon_allocation a where a.order_public_id = p_pid) then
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

-- Reveal (POST /claim {reveal:true}) with the v2 fields. Same match rule as fn_claim_reveal (012): this order,
-- this contact hash, nothing for anyone else.
create or replace function public.fn_claim_reveal_v2(p_pid text, p_contact_hash text)
returns table(status text, code text, deal_title text, brand_name text, brand_website text, valid_till timestamptz,
              expires_at timestamptz, link_mode text, link_host text, ref_token text)
language sql stable set search_path = public as $$
  select 'ok'::text, a.code, d.title, b.name, b.website, d.valid_till,
         coalesce(a.expires_at, d.valid_till), l.link_mode, l.link_host, a.ref_token
    from t_coupon_allocation a join t_partner_deal d on d.id = a.deal_id join t_partner_brand b on b.id = d.brand_id
    cross join lateral fn_brand_link(b.id) l
   where a.order_public_id = p_pid and coalesce(p_pid, '') <> ''
     and a.contact_hash is not null and a.contact_hash = p_contact_hash
   limit 1;
$$;

-- Discount link probe (jobs/discount_link_probe). Targets: advertiser brands (shop_id set, shop installed, primary
-- domain known) not checked in the last 20 hours, or one brand on demand (advertiser enable, link-check button).
create or replace function public.fn_link_probe_targets(p_limit int default 50, p_brand_id bigint default null)
returns table(brand_id bigint, host text)
language sql stable set search_path = public as $$
  select b.id, s.primary_domain
    from t_partner_brand b join t_shop_install s on s.id = b.shop_id
   where s.primary_domain is not null and s.uninstalled_at is null
     and (case when p_brand_id is not null then b.id = p_brand_id
               else b.discount_link_checked_at is null or b.discount_link_checked_at < now() - interval '20 hours' end)
   order by b.discount_link_checked_at nulls first, b.id
   limit greatest(1, least(coalesce(p_limit, 50), 500));
$$;

create or replace function public.fn_link_probe_set(p_brand_id bigint, p_mode text, p_host text)
returns void language plpgsql set search_path = public as $$
begin
  if p_mode not in ('auto', 'copy') then raise exception 'bad link mode %', p_mode; end if;
  update t_partner_brand set discount_link_mode = p_mode, discount_link_host = p_host, discount_link_checked_at = now()
   where id = p_brand_id;
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'fn_brand_link(bigint)',
    'fn_claim_offer_v2(bigint, text, bigint, text, text, text, text, boolean, text, boolean)',
    'fn_claim_reveal_v2(text, text)',
    'fn_link_probe_targets(int, bigint)',
    'fn_link_probe_set(bigint, text, text)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

commit;
