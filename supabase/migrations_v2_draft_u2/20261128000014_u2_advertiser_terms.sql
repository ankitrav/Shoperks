-- Shoperks v2 Update 2 DRAFT 014: advertiser profile fields, versioned legal texts and acceptances
-- (advertiser terms, host terms with the customer-contact clause, advertiser learning consent). Owner: WP8.
-- DRAFT: not applied anywhere. See docs/v2/SCOPE_U2.md sections 3 (A), 6 (D1), 8 (compliance), 9 (data model).

begin;

alter table public.t_shop_install
  add column if not exists advertiser_enabled_at timestamptz,
  -- Online Store primary domain (GraphQL shop { primaryDomain { host } }, no scope needed). Used for auto-apply links.
  add column if not exists primary_domain text
        check (primary_domain is null or primary_domain ~ '^[a-z0-9][a-z0-9.-]{1,252}\.[a-z]{2,}$');

alter table public.t_partner_brand
  -- (support_email already exists in v1: text not null default '')
  -- 'auto': portal opens https://{host}/discount/{CODE}?redirect=...; 'copy': plain link + copy code.
  -- Set by jobs/discount_link_probe. The advertiser can force 'copy' (discount_link_force_copy).
  add column if not exists discount_link_mode       text not null default 'copy' check (discount_link_mode in ('auto','copy')),
  add column if not exists discount_link_force_copy boolean not null default false,
  add column if not exists discount_link_checked_at timestamptz,
  add column if not exists discount_link_host       text;

-- Versioned legal texts. The text itself lives at `url` (shoperks.in); we store its hash so an acceptance
-- proves which exact words were shown. `grants` lists what a document allows, e.g. {"customer_contact": true}
-- for host terms that let Shoperks email buyers who opted in on the portal (Shopify API Terms 6.2.6).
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
  revoked_by   text,
  foreign key (doc, version) references public.t_legal_doc (doc, version),
  unique (shop_id, doc, version)
);
create index if not exists idx_legal_active on public.t_legal_acceptance (shop_id, doc) where revoked_at is null;
alter table public.t_legal_acceptance enable row level security;

-- Active = accepted, not revoked, and that version has not lapsed. Optional grant filter.
create or replace function public.fn_legal_active(p_shop_id bigint, p_doc text, p_grant text default null)
returns boolean language sql stable set search_path = public as $$
  select exists (
    select 1 from t_legal_acceptance a join t_legal_doc d on d.doc = a.doc and d.version = a.version
     where a.shop_id = p_shop_id and a.doc = p_doc and a.revoked_at is null
       and (d.accepted_until is null or d.accepted_until > now())
       and (p_grant is null or coalesce((d.grants ->> p_grant)::boolean, false)));
$$;

create or replace function public.fn_legal_accept(p_shop_id bigint, p_doc text, p_version text, p_user text)
returns jsonb language plpgsql set search_path = public as $$
declare v_row t_legal_acceptance;
begin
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

revoke all on function public.fn_legal_active(bigint, text, text) from public, anon, authenticated;
revoke all on function public.fn_legal_accept(bigint, text, text, text) from public, anon, authenticated;
revoke all on function public.fn_legal_revoke(bigint, text, text) from public, anon, authenticated;
grant execute on function public.fn_legal_active(bigint, text, text) to service_role;
grant execute on function public.fn_legal_accept(bigint, text, text, text) to service_role;
grant execute on function public.fn_legal_revoke(bigint, text, text) to service_role;

-- Offer validity per claim (SCOPE_U2 5.3): each buyer gets validity_days..validity_days+7 days.
alter table public.t_partner_deal
  add column if not exists validity_days int not null default 14 check (validity_days between 14 and 30);

commit;
