-- 024 (staging 2026-12-20, edge case E4): after uninstall and reinstall, Home said "Banner is live" although Shopify
-- had removed the app block from the Thank You page. fn_shop_uninstalled now clears block_seen_at, and banner health
-- needs block_seen_at (set again by the checkout editor ping or the first real impression) before it says live.
-- Both functions are copied from 008 with only these lines changed; grants are unchanged (create or replace keeps them).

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
     set uninstalled_at = coalesce(uninstalled_at, now()), updated_at = now(),
         block_seen_at = null  -- 024: Shopify removes the app block on uninstall; a reinstall must show "not added"
   where id = v_id;
  delete from app_private.shop_token where shop_id = v_id;
  delete from app_private.token_lease where shop_id = v_id;
  update public.t_partner_brand set is_active = false, updated_at = now() where shop_id = v_id and is_active;
  return v_id;
end $$;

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
    -- 024: block_seen_at is cleared on uninstall and set again by the editor ping or the first impression, so
    -- impressions from before an uninstall never make a reinstalled shop look live.
    'health', case when s.block_seen_at is null then 'not_added' when m.impressions > 0 then 'live' else 'waiting' end,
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
