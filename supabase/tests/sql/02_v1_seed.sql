-- Mirrors the shape of prod data on 2026-11-28 (3 demo brands with legacy single categories,
-- 3 deals, 2 shop installs, 1 claim). Values are synthetic test fixtures.
insert into public.t_partner_brand (store_type, store_identifier, name, category, website, logo) values
  ('shopify','shoperks-demo-jewels.myshopify.com','Aurea Jewels (Demo)','jewellery','https://example.com/a','https://example.com/a.png'),
  ('shopify','shoperks-demo-beauty.myshopify.com','GlowLab (Demo)','beauty','https://example.com/b','https://example.com/b.png'),
  ('shopify','shoperks-demo-active.myshopify.com','TrailKart (Demo)','fitness','https://example.com/c','https://example.com/c.png');

insert into public.t_partner_deal (brand_id, code, title, category) values
  (1,'AUREA15','15% off demi-fine jewellery','jewellery'),
  (2,'GLOW200','200 off skincare','beauty'),
  (3,'TRAIL10','10% off outdoor gear','fitness');

insert into public.t_shop_install (shop_domain) values ('host-one.myshopify.com'), ('host-two.myshopify.com');

insert into public.t_order_ingest_log (public_id, store_type, order_identifier, store_identifier, payload)
  values ('pid-legacy-1','shopify','1001','host-one.myshopify.com','{"amount":1500,"currency":"INR"}');
insert into public.t_coupon_allocation (deal_id, order_public_id, contact_hash, contact_email, contact_name, consent_given)
  values (2,'pid-legacy-1','hash-legacy-1','legacy@example.com','Legacy Buyer',true);
update public.t_partner_deal set allocated_count = 1 where id = 2;
