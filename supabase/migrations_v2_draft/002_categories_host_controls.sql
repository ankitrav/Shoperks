-- Shoperks v2 DRAFT migration 002: category taxonomy, brand categories, host controls.
-- Ships in: Update 1.

begin;

create table if not exists public.t_category (
  code   text primary key,
  label  text not null,
  sort   smallint not null default 100
);
alter table public.t_category enable row level security;

insert into public.t_category (code, label, sort) values
  ('fashion_apparel','Clothing',10), ('footwear','Shoes',11), ('jewelry_watches','Jewellery and watches',12),
  ('bags_luggage','Bags and luggage',13), ('eyewear','Eyewear',14),
  ('beauty_skincare','Skincare',20), ('beauty_makeup','Makeup',21), ('haircare','Haircare',22),
  ('fragrance','Fragrance',23), ('grooming_personal_care','Grooming and personal care',24),
  ('health_supplements','Health and supplements',30), ('wellness_ayurveda','Wellness and ayurveda',31),
  ('fitness_sports','Fitness and sports',32),
  ('food_snacks','Food and snacks',40), ('beverages','Coffee, tea and drinks',41),
  ('home_decor','Home decor',50), ('kitchen_dining','Kitchen and dining',51), ('furniture','Furniture',52),
  ('electronics','Electronics and gadgets',60), ('mobile_accessories','Phone and laptop accessories',61),
  ('baby_kids','Baby and kids',70), ('toys_games','Toys and games',71), ('pets','Pets',72),
  ('books_stationery','Books and stationery',80), ('art_crafts','Art and crafts',81), ('gifts','Gifts',82),
  ('other','Something else',99)
on conflict (code) do nothing;

-- Brand <-> shop link and brand categories (brand-level, not deal-level, so a deal cannot dodge the competitor rule).
alter table public.t_partner_brand
  add column if not exists shop_id        bigint references public.t_shop_install(id),
  add column if not exists categories     text[] not null default '{}',
  add column if not exists review_status  text not null default 'approved'
        check (review_status in ('pending','approved','rejected','suspended')),
  add column if not exists is_demo        boolean not null default false;
create unique index if not exists uq_brand_shop on public.t_partner_brand (shop_id) where shop_id is not null;
create index if not exists idx_brand_categories on public.t_partner_brand using gin (categories);
-- Backfill: legacy single category into the array.
update public.t_partner_brand set categories = array[category] where category is not null and categories = '{}';

-- Category code validation for arrays (FKs cannot cover array elements).
create or replace function public.fn_check_categories() returns trigger language plpgsql as $$
begin
  if exists (select 1 from unnest(new.categories) c where c not in (select code from public.t_category)) then
    raise exception 'unknown category in %', new.categories;
  end if;
  if cardinality(new.categories) > 3 then
    raise exception 'at most 3 categories';
  end if;
  return new;
end $$;
drop trigger if exists trg_brand_categories on public.t_partner_brand;
create trigger trg_brand_categories before insert or update of categories on public.t_partner_brand
  for each row execute function public.fn_check_categories();
drop trigger if exists trg_shop_categories on public.t_shop_install;
create trigger trg_shop_categories before insert or update of categories on public.t_shop_install
  for each row execute function public.fn_check_categories();

-- Host settings. Defaults implement the lead's competitor rule: same-category brands hidden.
create table if not exists public.t_host_settings (
  shop_id              bigint primary key references public.t_shop_install(id) on delete cascade,
  offers_enabled       boolean  not null default true,
  allow_same_category  boolean  not null default false,
  approval_mode        text     not null default 'auto' check (approval_mode in ('auto','manual')),
  max_offers           smallint not null default 6 check (max_offers between 1 and 12),
  updated_at           timestamptz not null default now()
);
alter table public.t_host_settings enable row level security;

create table if not exists public.t_host_brand_rule (
  shop_id     bigint not null references public.t_shop_install(id) on delete cascade,
  brand_id    bigint not null references public.t_partner_brand(id) on delete cascade,
  rule        text   not null check (rule in ('allow','block')),
  created_at  timestamptz not null default now(),
  primary key (shop_id, brand_id)
);
alter table public.t_host_brand_rule enable row level security;

create table if not exists public.t_host_category_block (
  shop_id   bigint not null references public.t_shop_install(id) on delete cascade,
  category  text   not null references public.t_category(code),
  primary key (shop_id, category)
);
alter table public.t_host_category_block enable row level security;

-- Event log: attribute every event to the host shop.
alter table public.t_event_log add column if not exists host_shop_id bigint references public.t_shop_install(id);
create index if not exists idx_event_host_time on public.t_event_log (host_shop_id, created_at);
create index if not exists idx_event_order on public.t_event_log (order_public_id, event_type);

-- Offer serves: which deals the portal showed for which order (advertiser-side "impressions").
create table if not exists public.t_offer_serve (
  order_public_id  text   not null,
  deal_id          bigint not null references public.t_partner_deal(id),
  host_shop_id     bigint not null references public.t_shop_install(id),
  position         smallint not null,
  served_at        timestamptz not null default now(),
  primary key (order_public_id, deal_id)
);
create index if not exists idx_serve_deal_time on public.t_offer_serve (deal_id, served_at);
create index if not exists idx_serve_host_time on public.t_offer_serve (host_shop_id, served_at);
alter table public.t_offer_serve enable row level security;

commit;
