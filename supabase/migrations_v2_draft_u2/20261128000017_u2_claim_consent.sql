-- Shoperks v2 Update 2 DRAFT 017: claim v2 (verified host order for unique codes, versioned consent,
-- optional reminder consent, buyer expiry, shop link data). Owner: WP18 (WP10 provides t_host_order rows).
-- DRAFT: not applied anywhere. Wraps fn_claim_offer (012) instead of rewriting it.

begin;

alter table public.t_coupon_allocation
  add column if not exists consent_version           text,
  add column if not exists reminder_consent          boolean not null default false,
  add column if not exists reminder_consent_version  text,
  add column if not exists ref_token                 text;    -- serve token of this (order, deal); goes into shop links

create or replace function public.fn_claim_offer_v2(
  p_deal_id bigint, p_pid text, p_host_shop_id bigint, p_contact_hash text, p_email text, p_name text,
  p_consent_version text, p_reminder boolean, p_reminder_version text, p_require_verified boolean default true)
returns table(status text, code text, deal_title text, brand_name text, brand_website text, valid_till timestamptz,
              expires_at timestamptz, link_mode text, link_host text, ref_token text)
language plpgsql set search_path = public as $$
#variable_conflict use_column
declare
  v_deal   record;
  v_res    record;
  v_alloc  record;
  v_cohort t_discount_cohort;
  v_mode   text;
  v_host   text;
begin
  if not exists (select 1 from t_legal_doc where doc = 'buyer_claim_consent' and version = p_consent_version) then
    return query select 'consent_version_unknown'::text, null::text, null::text, null::text, null::text,
                        null::timestamptz, null::timestamptz, null::text, null::text, null::text;
    return;
  end if;
  if coalesce(p_reminder, false) and not exists (
       select 1 from t_legal_doc where doc = 'buyer_reminder_consent' and version = p_reminder_version) then
    return query select 'consent_version_unknown'::text, null::text, null::text, null::text, null::text,
                        null::timestamptz, null::timestamptz, null::text, null::text, null::text;
    return;
  end if;

  select d.*, b.shop_id as b_shop_id, b.website as b_website, b.discount_link_mode, b.discount_link_force_copy,
         b.discount_link_host
    into v_deal
    from t_partner_deal d join t_partner_brand b on b.id = d.brand_id where d.id = p_deal_id;

  -- Unique codes only for orders confirmed by the host's signed orders/create webhook (closes review M5:
  -- a made-up pid has no t_host_order row). The api retries via a just-in-time Admin API lookup first.
  if v_deal.id is not null and v_deal.code_mode = 'unique' and p_require_verified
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

  -- The allocation this answer is about (this order's claim, or this contact's earlier claim for already_have).
  select a.* into v_alloc from t_coupon_allocation a
   where (a.order_public_id = p_pid and v_res.status in ('ok','already_claimed'))
      or (a.deal_id = p_deal_id and a.contact_hash = p_contact_hash and v_res.status = 'already_have')
   order by (a.order_public_id = p_pid) desc limit 1;

  if v_res.status = 'ok' and v_alloc.id is not null and v_alloc.consent_version is null
     and v_alloc.contact_hash = p_contact_hash then
    select c.* into v_cohort from t_issued_code ic join t_discount_cohort c on c.id = ic.cohort_id
     where ic.id = v_alloc.issued_code_id;
    update t_coupon_allocation a
       set consent_version = p_consent_version,
           reminder_consent = coalesce(p_reminder, false),
           reminder_consent_version = case when coalesce(p_reminder, false) then p_reminder_version end,
           expires_at = coalesce(v_cohort.code_expires_at, v_deal.valid_till),
           ref_token = (select s.ref_token from t_offer_serve s where s.order_public_id = p_pid and s.deal_id = p_deal_id)
     where a.id = v_alloc.id
    returning * into v_alloc;
  end if;

  v_mode := case when v_deal.b_shop_id is not null and v_deal.discount_link_mode = 'auto'
                      and not v_deal.discount_link_force_copy and fn_flag('auto_apply_links') then 'auto' else 'copy' end;
  v_host := coalesce(v_deal.discount_link_host, nullif(substring(v_deal.b_website from '^https://([^/]+)'), ''));

  return query select v_res.status, v_res.code, v_res.deal_title, v_res.brand_name, v_res.brand_website, v_res.valid_till,
                      case when v_res.code is not null then coalesce(v_alloc.expires_at, v_res.valid_till) end,
                      v_mode, v_host,
                      case when v_alloc.contact_hash = p_contact_hash then v_alloc.ref_token end;
end $$;

revoke all on function public.fn_claim_offer_v2(bigint, text, bigint, text, text, text, text, boolean, text, boolean)
  from public, anon, authenticated;
grant execute on function public.fn_claim_offer_v2(bigint, text, bigint, text, text, text, text, boolean, text, boolean)
  to service_role;

commit;
