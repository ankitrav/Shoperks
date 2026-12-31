-- 025: never hand back a coupon that is already used or past its use-by date.
-- Found by App Review on 2026-12-31: an email that had claimed AND used a coupon got the same dead code again
-- ("You already have this offer. Here is your coupon again."), which the brand's checkout then refuses.
-- Roll out: rewards page, then api, then this migration. Each step also works with the previous version of the rest.

-- 'already_used', 'already_expired' or null. Only unique codes are single use; a shared code can be used again.
create or replace function public.fn_coupon_spent(p_status text, p_issued_code_id bigint, p_expires_at timestamptz)
returns text language sql stable set search_path = public as $$
  select case when p_issued_code_id is not null and p_status in ('redeemed', 'reversed') then 'already_used'
              when p_status = 'expired' or p_expires_at <= now() then 'already_expired' end;
$$;
revoke all on function public.fn_coupon_spent(text, bigint, timestamptz) from public, anon, authenticated;
grant execute on function public.fn_coupon_spent(text, bigint, timestamptz) to service_role;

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
  v_spent  text;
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

  -- A coupon that was already used, or is past its use-by date, is never handed out again: the buyer gets a clear
  -- answer instead of a code the shop will refuse. The order itself stays as it was (still open after already_have).
  if v_res.code is not null and v_alloc.id is not null then
    v_spent := fn_coupon_spent(v_alloc.status, v_alloc.issued_code_id, coalesce(v_alloc.expires_at, v_res.valid_till));
  end if;
  if v_spent is not null then
    -- This order's own coupon: 'already_claimed' without a code (the order cannot pick another offer; "Show my
    -- coupon" then explains). An earlier order's coupon: the reason, and this order may still pick another offer.
    if v_alloc.order_public_id = p_pid then v_spent := 'already_claimed'; end if;
    return query select v_spent, null::text, v_res.deal_title, v_res.brand_name, v_res.brand_website, v_res.valid_till,
                        null::timestamptz, 'copy'::text, null::text, null::text;
    return;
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

-- "Show my coupon" (the order's own claim, matching email only): same rule.
create or replace function public.fn_claim_reveal_v2(p_pid text, p_contact_hash text)
returns table(status text, code text, deal_title text, brand_name text, brand_website text, valid_till timestamptz,
              expires_at timestamptz, link_mode text, link_host text, ref_token text)
language sql stable set search_path = public as $$
  select coalesce(x.spent, 'ok'), case when x.spent is null then a.code end, d.title, b.name, b.website, d.valid_till,
         coalesce(a.expires_at, d.valid_till), l.link_mode, l.link_host, case when x.spent is null then a.ref_token end
    from t_coupon_allocation a join t_partner_deal d on d.id = a.deal_id join t_partner_brand b on b.id = d.brand_id
    cross join lateral fn_brand_link(b.id) l
    cross join lateral (select fn_coupon_spent(a.status, a.issued_code_id, coalesce(a.expires_at, d.valid_till)) spent) x
   where a.order_public_id = p_pid and coalesce(p_pid, '') <> ''
     and a.contact_hash is not null and a.contact_hash = p_contact_hash
   limit 1;
$$;
