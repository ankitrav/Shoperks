-- Review mode OFF (founder runs right after approval, before real stores install).
select cron.unschedule('shoperks_review_mode');
drop function if exists public.fn_review_mode_autoapprove();
-- Take every test store's brand offline, so real shops never show test offers.
select b.id, b.name, public.fn_advertiser_review(b.id, false)
  from public.t_partner_brand b join public.t_shop_install s on s.id = b.shop_id
 where s.is_dev_store or s.shop_domain like 'app-review-%.myshopify.com';
update public.t_partner_deal d set status = 'paused', updated_at = now()
  from public.t_partner_brand b join public.t_shop_install s on s.id = b.shop_id
 where d.brand_id = b.id and d.status = 'live' and (s.is_dev_store or s.shop_domain like 'app-review-%.myshopify.com');
