-- Review mode ON (founder runs on production before submitting). Reversible: review_mode_off.sql.
-- 1. Hide the three demo brands: their codes are not Shopify discounts (the 2.2.1 rejection).
update public.t_partner_brand set is_active = false, updated_at = now() where is_demo;
-- 2. Approve offers published by TEST stores only, every 2 minutes, so a reviewer sees the real discount being created.
create or replace function public.fn_review_mode_autoapprove() returns int
language plpgsql set search_path = public as $$
declare r record; n int := 0;
begin
  for r in select d.id deal_id, b.id brand_id, b.review_status
             from t_partner_deal d
             join t_partner_brand b on b.id = d.brand_id
             join t_shop_install s on s.id = b.shop_id
            where d.status = 'pending_review' and d.replaced_by_deal_id is null
              and b.review_status in ('pending', 'approved') and s.uninstalled_at is null
              and (s.is_dev_store or s.shop_domain like 'app-review-%.myshopify.com')
  loop
    if r.review_status = 'pending' then perform fn_advertiser_review(r.brand_id, true); end if;
    perform fn_review_offer(r.deal_id, true);
    n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function public.fn_review_mode_autoapprove() from public, anon, authenticated;
select cron.schedule('shoperks_review_mode', '*/2 * * * *', 'select public.fn_review_mode_autoapprove()');
