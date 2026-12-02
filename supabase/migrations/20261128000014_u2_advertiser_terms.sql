-- Shoperks v2 Update 2 migration 014: advertiser role, brand and offers, versioned legal texts and acceptances
-- (advertiser terms, host terms with the customer-contact clause, advertiser learning consent). Owner: WP8.
-- Applies after 001..013. Not applied anywhere yet. See docs/v2/SCOPE_U2.md 3.3, 6.1, 9, 10.2 and SCOPE 6.1, 7.3.
--
--  1. Columns: t_shop_install.advertiser_enabled_at, primary_domain; brand discount link fields;
--     t_partner_deal.validity_days (14..30, default 21, lead decision), lift_test, lift_control_bp
--     (lift columns are also in draft 016 with the same definition, so 016 is a no-op for them).
--  2. t_legal_doc (versioned texts: hash, url, grants) and t_legal_acceptance (who, when, which version).
--     No t_legal_doc rows are inserted here: docs/v2/compliance/t_legal_doc.sql inserts them only after each
--     text is published (WP24). Until then /legal/current is empty and "Publish offers" cannot be turned on.
--  3. fn_legal_active / fn_legal_accept / fn_legal_revoke / fn_legal_current.
--  4. Advertiser RPCs for the admin function: state, enable, consent, brand, offers (create, versioned update,
--     pause/resume/end), discount guidance; fn_advertiser_review for Shoperks staff (first offer approval in SQL).
-- Rules: additive only, RLS on with no policies, service_role only, re-applying is a no-op.

begin;

-- ------------------------------------------------------------------------------------------- 1. columns
alter table public.t_shop_install
  add column if not exists advertiser_enabled_at timestamptz,
  -- Online Store primary domain (GraphQL shop { primaryDomain { host } }, no scope needed). Used for auto-apply links.
  add column if not exists primary_domain text
        check (primary_domain is null or primary_domain ~ '^[a-z0-9][a-z0-9.-]{1,252}\.[a-z]{2,}$');

alter table public.t_partner_brand
  -- 'auto': portal opens https://{host}/discount/{CODE}?redirect=...; 'copy': plain link + copy code.
  -- Set by jobs/discount_link_probe (WP18). The advertiser can force 'copy' (discount_link_force_copy).
  add column if not exists discount_link_mode       text not null default 'copy' check (discount_link_mode in ('auto','copy')),
  add column if not exists discount_link_force_copy boolean not null default false,
  add column if not exists discount_link_checked_at timestamptz,
  add column if not exists discount_link_host       text;

-- Offer validity per claim (SCOPE_U2 5.3): each buyer gets validity_days..validity_days+7 days. Default 21 (lead).
alter table public.t_partner_deal
  add column if not exists validity_days int not null default 21 check (validity_days between 14 and 30);
alter table public.t_partner_deal alter column validity_days set default 21;
-- Coupon lift test (SCOPE_U2 7.3). Same definition as draft 016. The DB default stays false so legacy deals are
-- never in the test without an opt-in; the offer form ticks the box by default (lead decision) and the admin API
-- sends liftTest = true when the field is omitted.
alter table public.t_partner_deal
  add column if not exists lift_test       boolean not null default false,
  add column if not exists lift_control_bp int not null default 500 check (lift_control_bp between 0 and 2000);

-- Migration 013 seeded default_validity_days 14; the lead decided 21. Only the untouched seed value changes,
-- so a founder edit survives a re-apply.
update public.t_targeting_config
   set value = jsonb_set(value, '{default_validity_days}', '21'::jsonb), updated_at = now()
 where key = 'validity' and value ->> 'default_validity_days' = '14';

-- ------------------------------------------------------------------------------------------- 2. legal texts
-- The text itself lives at `url` (our public site); we store its hash so an acceptance proves which exact words were
-- shown. `grants` lists what a document allows, e.g. {"customer_contact": true} for host terms that let Shoperks
-- email buyers who opted in on the portal (Shopify API Terms 6.2.6).
create table if not exists public.t_legal_doc (
  doc            text not null check (doc in ('host_terms','advertiser_terms','advertiser_learning_consent',
                                              'buyer_claim_consent','buyer_reminder_consent','buyer_personalisation_consent')),
  version        text not null check (version ~ '^\d{4}-\d{2}-\d{2}(\.\d+)?$'),
  text_sha256    text not null check (text_sha256 ~ '^[0-9a-f]{64}$'),
  url            text not null check (url ~ '^https://'),
  grants         jsonb not null default '{}'::jsonb,
  published_at   timestamptz not null default now(),
  accepted_until timestamptz,          -- set when a later version must be accepted again; older acceptances lapse then
  primary key (doc, version)
);
alter table public.t_legal_doc enable row level security;

create table if not exists public.t_legal_acceptance (
  id           bigint generated always as identity primary key,
  shop_id      bigint not null references public.t_shop_install(id) on delete cascade,
  doc          text   not null,
  version      text   not null,
  accepted_by  text   not null check (accepted_by ~ '^[0-9]{1,20}$'),  -- Shopify staff user id (ID token sub); no name/email
  accepted_at  timestamptz not null default now(),
  revoked_at   timestamptz,
  revoked_by   text check (revoked_by is null or revoked_by ~ '^[0-9]{1,20}$'),
  foreign key (doc, version) references public.t_legal_doc (doc, version),
  unique (shop_id, doc, version)
);
create index if not exists idx_legal_active on public.t_legal_acceptance (shop_id, doc) where revoked_at is null;
alter table public.t_legal_acceptance enable row level security;

-- ------------------------------------------------------------------------------------------- 3. legal RPCs
-- Active = accepted, not revoked, and that version has not lapsed. Optional grant filter.
create or replace function public.fn_legal_active(p_shop_id bigint, p_doc text, p_grant text default null)
returns boolean language sql stable set search_path = public as $$
  select exists (
    select 1 from t_legal_acceptance a join t_legal_doc d on d.doc = a.doc and d.version = a.version
     where a.shop_id = p_shop_id and a.doc = p_doc and a.revoked_at is null
       and (d.accepted_until is null or d.accepted_until > now())
       and (p_grant is null or coalesce((d.grants ->> p_grant)::boolean, false)));
$$;

-- Accepting the same version again keeps the first acceptance (who and when); accepting after a revoke starts
-- a new acceptance with the new user and time.
create or replace function public.fn_legal_accept(p_shop_id bigint, p_doc text, p_version text, p_user text)
returns jsonb language plpgsql set search_path = public as $$
declare v_row t_legal_acceptance;
begin
  if p_user is null or p_user !~ '^[0-9]{1,20}$' then
    return jsonb_build_object('error', 'user_required');
  end if;
  if not exists (select 1 from t_legal_doc where doc = p_doc and version = p_version
                  and (accepted_until is null or accepted_until > now())) then
    return jsonb_build_object('error', 'unknown_version');
  end if;
  insert into t_legal_acceptance (shop_id, doc, version, accepted_by)
  values (p_shop_id, p_doc, p_version, p_user)
  on conflict (shop_id, doc, version) do update set revoked_at = null, revoked_by = null,
        accepted_at = case when t_legal_acceptance.revoked_at is null then t_legal_acceptance.accepted_at else now() end,
        accepted_by = case when t_legal_acceptance.revoked_at is null then t_legal_acceptance.accepted_by else excluded.accepted_by end
  returning * into v_row;
  return jsonb_build_object('doc', v_row.doc, 'version', v_row.version, 'acceptedAt', v_row.accepted_at);
end $$;

create or replace function public.fn_legal_revoke(p_shop_id bigint, p_doc text, p_user text)
returns int language sql set search_path = public as $$
  with u as (update t_legal_acceptance set revoked_at = now(), revoked_by = p_user
              where shop_id = p_shop_id and doc = p_doc and revoked_at is null returning 1)
  select count(*)::int from u;
$$;

-- State of one document for one shop: the active acceptance, if any.
create or replace function public.fn_legal_state(p_shop_id bigint, p_doc text)
returns jsonb language sql stable set search_path = public as $$
  select coalesce((
    select jsonb_build_object('active', true, 'version', a.version, 'acceptedAt', a.accepted_at)
      from t_legal_acceptance a join t_legal_doc d on d.doc = a.doc and d.version = a.version
     where a.shop_id = p_shop_id and a.doc = p_doc and a.revoked_at is null
       and (d.accepted_until is null or d.accepted_until > now())
     order by a.accepted_at desc limit 1),
    jsonb_build_object('active', false, 'version', null, 'acceptedAt', null));
$$;

-- Current version of each merchant-facing document (newest published, not lapsed), and whether this shop has
-- accepted exactly that version. Buyer texts are served to the portal elsewhere (WP18).
create or replace function public.fn_legal_current(p_shop_id bigint)
returns jsonb language sql stable set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('doc', c.doc, 'version', c.version, 'url', c.url, 'sha256', c.text_sha256,
           'accepted', exists (select 1 from t_legal_acceptance a where a.shop_id = p_shop_id and a.doc = c.doc
                                and a.version = c.version and a.revoked_at is null))
         order by c.doc), '[]'::jsonb)
    from (select distinct on (doc) doc, version, url, text_sha256
            from t_legal_doc
           where doc in ('host_terms', 'advertiser_terms', 'advertiser_learning_consent')
             and published_at <= now() and (accepted_until is null or accepted_until > now())
           order by doc, published_at desc, version desc) c;
$$;

-- ------------------------------------------------------------------------------------------- 4. advertiser
-- Brand shape for the admin API (UI contract in admin-app/src/api/advertiser/types.ts).
create or replace function public.fn_advertiser_brand_json(p_brand_id bigint)
returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object(
    'brandId', b.id::text, 'name', b.name, 'tagline', coalesce(b.tagline, ''), 'logo', b.logo, 'website', b.website,
    'supportEmail', b.support_email, 'categories', to_jsonb(b.categories), 'reviewStatus', b.review_status,
    'isActive', b.is_active, 'discountLinkForceCopy', b.discount_link_force_copy,
    'discountLink', jsonb_build_object(
       'mode', case when b.discount_link_force_copy then 'copy' else b.discount_link_mode end,
       'host', b.discount_link_host, 'checkedAt', b.discount_link_checked_at))
  from t_partner_brand b where b.id = p_brand_id;
$$;

-- Offer shape. pool counts come from t_issued_code (003); cohort is filled by WP9 (draft 015), null until then.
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
    'cohort', null)
  from t_partner_deal d where d.id = p_deal_id;
$$;

-- Everything the advertiser screens need in one read. security definer: reads the granted scopes stored with the
-- offline token in app_private (same rule as fn_admin_bootstrap).
create or replace function public.fn_advertiser_state(p_shop_id bigint)
returns jsonb language sql stable security definer set search_path = app_private, public as $$
  select jsonb_build_object(
    'enabled', s.is_advertiser and s.advertiser_enabled_at is not null,
    'enabledAt', s.advertiser_enabled_at,
    'primaryDomain', s.primary_domain,
    'currency', s.currency,
    'shopCategories', to_jsonb(s.categories),
    'grantedScopes', coalesce(t.scopes, s.granted_scopes, ''),
    'terms', public.fn_legal_state(s.id, 'advertiser_terms'),
    'learning', public.fn_legal_state(s.id, 'advertiser_learning_consent'),
    'brand', (select public.fn_advertiser_brand_json(b.id) from public.t_partner_brand b where b.shop_id = s.id))
  from public.t_shop_install s
  left join app_private.shop_token t on t.shop_id = s.id
  where s.id = p_shop_id;
$$;

-- Turn on "Publish offers". Terms are mandatory; learning consent is separate and optional. Both versions are
-- checked before anything is written, so a bad learning version leaves no partial acceptance behind.
create or replace function public.fn_advertiser_enable(p_shop_id bigint, p_user text, p_terms_version text,
                                                       p_learning_version text default null, p_primary_domain text default null)
returns jsonb language plpgsql set search_path = public as $$
declare v_terms jsonb; v_learning jsonb := null;
begin
  if p_terms_version is null then return jsonb_build_object('error', 'terms_required'); end if;
  if p_user is null or p_user !~ '^[0-9]{1,20}$' then return jsonb_build_object('error', 'user_required'); end if;
  if not exists (select 1 from t_shop_install where id = p_shop_id and uninstalled_at is null) then
    return jsonb_build_object('error', 'shop_unknown');
  end if;
  if not exists (select 1 from t_legal_doc where doc = 'advertiser_terms' and version = p_terms_version
                  and (accepted_until is null or accepted_until > now()))
     or (p_learning_version is not null and not exists (
           select 1 from t_legal_doc where doc = 'advertiser_learning_consent' and version = p_learning_version
              and (accepted_until is null or accepted_until > now()))) then
    return jsonb_build_object('error', 'unknown_version');
  end if;
  v_terms := fn_legal_accept(p_shop_id, 'advertiser_terms', p_terms_version, p_user);
  if p_learning_version is not null then
    v_learning := fn_legal_accept(p_shop_id, 'advertiser_learning_consent', p_learning_version, p_user);
  end if;
  update t_shop_install
     set is_advertiser = true,
         advertiser_enabled_at = coalesce(advertiser_enabled_at, now()),
         primary_domain = coalesce(case when p_primary_domain ~ '^[a-z0-9][a-z0-9.-]{1,252}\.[a-z]{2,}$'
                                        then p_primary_domain end, primary_domain),
         updated_at = now()
   where id = p_shop_id;
  -- A new primary domain means the discount link must be probed again (jobs/discount_link_probe picks
  -- brands whose discount_link_checked_at is null).
  update t_partner_brand b
     set discount_link_host = s.primary_domain, discount_link_checked_at = null, discount_link_mode = 'copy', updated_at = now()
    from t_shop_install s
   where s.id = p_shop_id and b.shop_id = s.id and s.primary_domain is not null
     and b.discount_link_host is distinct from s.primary_domain;
  return jsonb_build_object('ok', true, 'terms', v_terms, 'learning', v_learning);
end $$;

-- Learning consent on (needs the advertiser terms) or off (revoke: the very next /offers uses the neutral
-- redemption term, because fn_host_context_u2 reads fn_legal_active at request time).
create or replace function public.fn_advertiser_consent_set(p_shop_id bigint, p_user text, p_learning boolean,
                                                            p_version text default null)
returns jsonb language plpgsql set search_path = public as $$
declare v jsonb;
begin
  if p_user is null or p_user !~ '^[0-9]{1,20}$' then return jsonb_build_object('error', 'user_required'); end if;
  if not fn_legal_active(p_shop_id, 'advertiser_terms') then
    return jsonb_build_object('error', 'advertiser_not_enabled');
  end if;
  if p_learning then
    if p_version is null then return jsonb_build_object('error', 'unknown_version'); end if;
    v := fn_legal_accept(p_shop_id, 'advertiser_learning_consent', p_version, p_user);
    if v ? 'error' then return v; end if;
    -- One active learning acceptance at a time: an older version is revoked when a newer one is accepted.
    update t_legal_acceptance set revoked_at = now(), revoked_by = p_user
     where shop_id = p_shop_id and doc = 'advertiser_learning_consent' and version <> p_version and revoked_at is null;
  else
    perform fn_legal_revoke(p_shop_id, 'advertiser_learning_consent', p_user);
  end if;
  return jsonb_build_object('terms', fn_legal_state(p_shop_id, 'advertiser_terms'),
                            'learning', fn_legal_state(p_shop_id, 'advertiser_learning_consent'));
end $$;

-- Create or update the shop's brand. Input is validated by the admin handler (advertiser.ts); this re-checks what
-- the DB knows (categories via the 002 trigger, unique name). A new brand starts 'pending' (Shoperks reviews the
-- first offer); a v1 brand row for the same store (no shop link yet) is taken over instead of duplicated.
create or replace function public.fn_advertiser_brand_put(p_shop_id bigint, p_patch jsonb)
returns jsonb language plpgsql set search_path = public as $$
declare v_shop record; v_id bigint; v_cats text[];
begin
  select * into v_shop from t_shop_install where id = p_shop_id;
  if not found or v_shop.uninstalled_at is not null then return jsonb_build_object('error', 'shop_unknown'); end if;
  if not (v_shop.is_advertiser and v_shop.advertiser_enabled_at is not null) then
    return jsonb_build_object('error', 'advertiser_not_enabled');
  end if;
  if p_patch ? 'categories' then
    select coalesce(array_agg(x), '{}') into v_cats from jsonb_array_elements_text(p_patch -> 'categories') x;
    if cardinality(v_cats) < 1 or cardinality(v_cats) > 3
       or exists (select 1 from unnest(v_cats) c where c not in (select code from t_category)) then
      return jsonb_build_object('error', 'invalid_categories');
    end if;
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
    else
      update t_partner_brand set
        name = coalesce(p_patch ->> 'name', name),
        tagline = coalesce(p_patch ->> 'tagline', tagline),
        logo = coalesce(p_patch ->> 'logo', logo),
        website = coalesce(p_patch ->> 'website', website),
        support_email = coalesce(p_patch ->> 'supportEmail', support_email),
        categories = coalesce(v_cats, categories),
        discount_link_force_copy = coalesce((p_patch ->> 'discountLinkForceCopy')::boolean, discount_link_force_copy),
        discount_link_host = coalesce(discount_link_host, v_shop.primary_domain),
        -- A reinstall reactivates the brand of an enabled advertiser (uninstall set is_active = false).
        is_active = true,
        updated_at = now()
      where id = v_id;
    end if;
  exception when unique_violation then
    return jsonb_build_object('error', 'name_taken');
  end;
  return fn_advertiser_brand_json(v_id);
end $$;

-- Offers of this shop's brand: current versions only (a replaced version is reachable through replacesId).
create or replace function public.fn_advertiser_offers(p_shop_id bigint)
returns jsonb language sql stable set search_path = public as $$
  select coalesce(jsonb_agg(fn_advertiser_offer_json(d.id) order by d.created_at desc, d.id desc), '[]'::jsonb)
    from t_partner_deal d join t_partner_brand b on b.id = d.brand_id
   where b.shop_id = p_shop_id and d.replaced_by_deal_id is null;
$$;

-- Common checks before an offer is created or changed. Returns the brand row id or an error object.
create or replace function public.fn_advertiser_guard(p_shop_id bigint)
returns jsonb language plpgsql stable set search_path = public as $$
declare v_shop record; v_brand record;
begin
  select * into v_shop from t_shop_install where id = p_shop_id;
  if not found or v_shop.uninstalled_at is not null then return jsonb_build_object('error', 'shop_unknown'); end if;
  if not (v_shop.is_advertiser and v_shop.advertiser_enabled_at is not null) then
    return jsonb_build_object('error', 'advertiser_not_enabled');
  end if;
  if not fn_legal_active(p_shop_id, 'advertiser_terms') then return jsonb_build_object('error', 'terms_required'); end if;
  select * into v_brand from t_partner_brand where shop_id = p_shop_id;
  if not found then return jsonb_build_object('error', 'brand_required'); end if;
  if v_brand.review_status in ('rejected', 'suspended') then return jsonb_build_object('error', 'brand_not_allowed'); end if;
  return jsonb_build_object('brandId', v_brand.id, 'reviewStatus', v_brand.review_status,
                            'currency', upper(nullif(v_shop.currency, '')));
end $$;

-- Create an offer (unique codes, SCOPE 7.3 + SCOPE_U2 3.3). Fields are validated by the admin handler.
-- First offer of a brand (brand not yet approved) is 'pending_review'; Shoperks approves with fn_advertiser_review.
-- valid_till is the latest moment any code of this offer can expire (end date + validity + one cohort week);
-- each buyer's own expiry comes from its cohort (WP9).
create or replace function public.fn_advertiser_offer_create(p_shop_id bigint, p_offer jsonb)
returns jsonb language plpgsql set search_path = public as $$
declare g jsonb; v_id bigint; v_end timestamptz; v_days int;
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
  insert into t_partner_deal (brand_id, code, title, description, image, code_mode, status, is_active,
                              discount_type, discount_value, currency, redeem_min_subtotal, min_order_amount,
                              combines_with, code_prefix, start_time, end_time, valid_till, max_allocations,
                              validity_days, lift_test, version)
  values ((g ->> 'brandId')::bigint, null, p_offer ->> 'title', coalesce(p_offer ->> 'description', ''),
          coalesce(p_offer ->> 'image', ''), 'unique',
          case when g ->> 'reviewStatus' = 'approved' then 'live' else 'pending_review' end, true,
          p_offer ->> 'discountType', (p_offer ->> 'discountValue')::numeric, g ->> 'currency',
          coalesce((p_offer ->> 'redeemMinSubtotal')::numeric, 0), coalesce((p_offer ->> 'showMinHostOrder')::bigint, 0),
          coalesce(p_offer -> 'combinesWith', '{"orderDiscounts":false,"productDiscounts":false,"shippingDiscounts":true}'::jsonb),
          nullif(p_offer ->> 'codePrefix', ''), now(), v_end, v_end + make_interval(days => v_days + 7),
          (p_offer ->> 'maxClaims')::bigint, v_days, coalesce((p_offer ->> 'liftTest')::boolean, true), 1)
  returning id into v_id;
  return fn_advertiser_offer_json(v_id);
end $$;

-- Change an offer (SCOPE 7.3 versioning). Discount type, value, minimum spend or combinesWith change the Shopify
-- discount itself: a new deal row (version + 1, same status, fresh coupon count) replaces the old one, which
-- becomes 'ended' with replaced_by_deal_id set; codes already given out keep their old terms until they expire.
-- Everything else changes in place (validityDays and codePrefix apply to codes made from now on).
create or replace function public.fn_advertiser_offer_update(p_shop_id bigint, p_deal_id bigint, p_patch jsonb)
returns jsonb language plpgsql set search_path = public as $$
declare g jsonb; d t_partner_deal; v_new bigint; v_versioned boolean; v_end timestamptz; v_days int;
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

  if not v_versioned then
    if p_patch ? 'maxClaims' and (p_patch ->> 'maxClaims')::bigint < d.allocated_count then
      return jsonb_build_object('error', 'max_claims_below_claimed');
    end if;
    update t_partner_deal set
      title = coalesce(p_patch ->> 'title', title),
      description = coalesce(p_patch ->> 'description', description),
      image = coalesce(p_patch ->> 'image', image),
      end_time = v_end,
      valid_till = greatest(valid_till, v_end + make_interval(days => v_days + 7)),
      max_allocations = coalesce((p_patch ->> 'maxClaims')::bigint, max_allocations),
      min_order_amount = coalesce((p_patch ->> 'showMinHostOrder')::bigint, min_order_amount),
      validity_days = v_days,
      lift_test = coalesce((p_patch ->> 'liftTest')::boolean, lift_test),
      code_prefix = case when p_patch ? 'codePrefix' then nullif(p_patch ->> 'codePrefix', '') else code_prefix end,
      updated_at = now()
    where id = d.id;
    return fn_advertiser_offer_json(d.id);
  end if;

  insert into t_partner_deal (brand_id, code, title, description, image, code_mode, status, is_active,
                              discount_type, discount_value, currency, redeem_min_subtotal, min_order_amount,
                              combines_with, code_prefix, start_time, end_time, valid_till, max_allocations,
                              validity_days, lift_test, lift_control_bp, version, pool_target, pool_low_watermark)
  values (d.brand_id, null, coalesce(p_patch ->> 'title', d.title), coalesce(p_patch ->> 'description', d.description),
          coalesce(p_patch ->> 'image', d.image), 'unique', d.status, true,
          coalesce(p_patch ->> 'discountType', d.discount_type),
          coalesce((p_patch ->> 'discountValue')::numeric, d.discount_value), d.currency,
          coalesce((p_patch ->> 'redeemMinSubtotal')::numeric, d.redeem_min_subtotal),
          coalesce((p_patch ->> 'showMinHostOrder')::bigint, d.min_order_amount),
          coalesce(p_patch -> 'combinesWith', d.combines_with),
          case when p_patch ? 'codePrefix' then nullif(p_patch ->> 'codePrefix', '') else d.code_prefix end,
          now(), v_end, v_end + make_interval(days => v_days + 7),
          coalesce((p_patch ->> 'maxClaims')::bigint, d.max_allocations), v_days,
          coalesce((p_patch ->> 'liftTest')::boolean, d.lift_test), d.lift_control_bp, d.version + 1,
          d.pool_target, d.pool_low_watermark)
  returning id into v_new;
  update t_partner_deal set status = 'ended', replaced_by_deal_id = v_new, updated_at = now() where id = d.id;
  return fn_advertiser_offer_json(v_new);
end $$;

-- pause: stop serving (live or waiting for review). resume: back to live, or to pending_review while the brand is
-- not approved. end: stop serving for good; unassigned codes are voided and deleted on Shopify by WP9's job.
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
         case when g ->> 'reviewStatus' = 'approved' then 'live' else 'pending_review' end
    when p_action = 'end'    and d.status <> 'ended' then 'ended'
  end;
  if v_to is null then
    -- Repeating the same action is fine (idempotent for retries); anything else is a bad transition.
    if (p_action = 'pause' and d.status = 'paused') or (p_action = 'resume' and d.status in ('live', 'pending_review'))
       or (p_action = 'end' and d.status = 'ended') then
      return fn_advertiser_offer_json(d.id);
    end if;
    return jsonb_build_object('error', 'invalid_transition');
  end if;
  update t_partner_deal set status = v_to, updated_at = now() where id = d.id;
  return fn_advertiser_offer_json(d.id);
end $$;

-- Shoperks staff only (run in the SQL editor): approve or reject a brand. Approving moves its offers that wait for
-- review to live; rejecting pauses them. Not called by any edge function.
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
  return jsonb_build_object('brandId', p_brand_id::text, 'approved', p_approve, 'offers', n);
end $$;

-- Discount guidance (SCOPE_U2 4.3): only founder-entered rows from public sources (table from draft 019, owned by
-- WP17). Rows without an https source or a date are never returned. Before 019 exists the list is empty.
create or replace function public.fn_discount_guidance(p_categories text[])
returns jsonb language plpgsql stable set search_path = public as $$
declare v jsonb;
begin
  if to_regclass('public.t_discount_guidance') is null then return '[]'::jsonb; end if;
  execute $q$
    select coalesce(jsonb_agg(jsonb_build_object('category', g.category, 'unit', g.unit, 'typicalMin', g.typical_min,
             'typicalMax', g.typical_max, 'sourceName', g.source_name, 'sourceUrl', g.source_url,
             'asOf', to_char(g.as_of, 'YYYY-MM-DD'), 'note', g.note)
           order by g.category nulls last, g.unit, g.id), '[]'::jsonb)
      from public.t_discount_guidance g
     where (g.category is null or g.category = any ($1))
       and g.source_url ~ '^https://' and g.as_of is not null and length(coalesce(g.source_name, '')) >= 3
  $q$ into v using coalesce(p_categories, '{}'::text[]);
  return v;
end $$;

do $$ declare f text; begin
  foreach f in array array[
    'fn_legal_active(bigint, text, text)', 'fn_legal_accept(bigint, text, text, text)', 'fn_legal_revoke(bigint, text, text)',
    'fn_legal_state(bigint, text)', 'fn_legal_current(bigint)',
    'fn_advertiser_brand_json(bigint)', 'fn_advertiser_offer_json(bigint)', 'fn_advertiser_state(bigint)',
    'fn_advertiser_enable(bigint, text, text, text, text)', 'fn_advertiser_consent_set(bigint, text, boolean, text)',
    'fn_advertiser_brand_put(bigint, jsonb)', 'fn_advertiser_offers(bigint)', 'fn_advertiser_guard(bigint)',
    'fn_advertiser_offer_create(bigint, jsonb)', 'fn_advertiser_offer_update(bigint, bigint, jsonb)',
    'fn_advertiser_offer_action(bigint, bigint, text)', 'fn_advertiser_review(bigint, boolean)',
    'fn_discount_guidance(text[])'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

commit;
