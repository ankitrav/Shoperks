-- Shoperks v2 Update 2 migration 021: coupon lift test report input (SCOPE_U2 7.3, 7.4, 10.2; WP21).
-- Owner: WP21. Applies after 019. Additive only; nothing here changes how offers are served or claimed.
--
-- fn_advertiser_lift(shop, deal, from, to) is the only read behind GET /api/admin/advertiser/offers/:id/lift.
-- It answers for ONE advertiser and ONE of its own offers (brand.shop_id = p_shop_id), so no merchant can read
-- another merchant's test. It returns raw per-arm counts from fn_lift_counts (016) and the founder-editable
-- minimum-sample numbers (t_targeting_config.lift, 013); the statistics are computed in api/lib/lift.ts.
-- Randomised measurement reported back to the advertiser it belongs to: no model, nothing fitted, no pooling
-- across merchants (docs/v2/TARGETING.md section 8).

begin;

create or replace function public.fn_advertiser_lift(p_shop_id bigint, p_deal_id bigint, p_from date default null,
                                                     p_to date default null)
returns jsonb language plpgsql stable set search_path = public as $$
declare
  v_deal  record;
  v_from  date;
  v_to    date;
  v_today date := (now() at time zone 'utc')::date;
  v_arms  jsonb;
begin
  select d.id, d.lift_test, d.lift_control_bp, d.created_at, d.start_time,
         upper(coalesce(d.currency, s.currency)) currency
    into v_deal
    from t_partner_deal d join t_partner_brand b on b.id = d.brand_id
    left join t_shop_install s on s.id = b.shop_id
   where d.id = p_deal_id and b.shop_id = p_shop_id;
  if not found then
    return jsonb_build_object('error', 'offer_not_found');
  end if;
  -- An offer that never had a link-arm serve and is not in the test now has nothing to report.
  if not v_deal.lift_test and not exists (select 1 from t_offer_serve where deal_id = p_deal_id and arm = 'link') then
    return jsonb_build_object('error', 'not_in_test');
  end if;

  v_to := least(coalesce(p_to, v_today), v_today);
  v_from := coalesce(p_from, least(v_deal.created_at, v_deal.start_time)::date);
  if v_from > v_to then v_from := v_to; end if;
  if v_to - v_from > 400 then v_from := v_to - 400; end if;   -- bounded scan

  select coalesce(jsonb_object_agg(c.arm, jsonb_build_object(
           'serves', c.serves, 'orders_token', c.orders_token, 'orders_any', c.orders_any,
           'gmv_token', c.gmv_token, 'gmv_token_sq', c.gmv_token_sq, 'claims', c.claims)), '{}'::jsonb)
    into v_arms from fn_lift_counts(p_deal_id, v_from, v_to) c;

  return jsonb_build_object(
    'dealId', v_deal.id, 'liftTest', v_deal.lift_test, 'controlBp', v_deal.lift_control_bp,
    'currency', v_deal.currency, 'from', v_from, 'to', v_to,
    'flagOn', fn_flag('lift_test'),
    'config', coalesce((select value from t_targeting_config where key = 'lift'), '{}'::jsonb),
    'arms', v_arms);
end $$;

revoke all on function public.fn_advertiser_lift(bigint, bigint, date, date) from public, anon, authenticated;
grant execute on function public.fn_advertiser_lift(bigint, bigint, date, date) to service_role;

commit;
