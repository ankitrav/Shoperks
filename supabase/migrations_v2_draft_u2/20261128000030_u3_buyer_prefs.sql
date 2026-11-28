-- Shoperks v2 UPDATE 3 DRAFT 030: buyer first-party "Personalise my rewards" preferences. Owner: WP22.
-- LEGAL REVIEW REQUIRED before this ships (DPDP Act 2023; Shopify API Terms 2.3.17 and 6.2.6 on data
-- captured from buyers of Shopify stores). Behind flag buyer_personalisation (default off, migration 013).
-- DRAFT: not applied anywhere. See docs/v2/SCOPE_U2.md section 6.2.
--
-- Design rules enforced by the schema:
--   - Shoperks first-party data, given by the buyer on shoperks.in. Never derived from Shopify data.
--   - No link to orders, pids, host shops, emails or claims: there is deliberately no such column.
--   - Identified only by a random token the buyer's browser holds (we store its SHA-256).
--   - Deletable by the buyer at any time (fn_buyer_pref_delete); purged after 12 months unused.

begin;

create table if not exists public.t_buyer_pref (
  id               bigint generated always as identity primary key,
  token_sha256     text not null unique check (token_sha256 ~ '^[0-9a-f]{64}$'),
  interests        text[] not null check (cardinality(interests) between 1 and 5 and array_position(interests, null) is null),
  consent_version  text not null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  last_used_at     timestamptz not null default now()
);
alter table public.t_buyer_pref enable row level security;

create or replace function public.fn_buyer_pref_put(p_token_sha256 text, p_interests text[], p_consent_version text)
returns jsonb language plpgsql set search_path = public as $$
begin
  if not exists (select 1 from t_legal_doc where doc = 'buyer_personalisation_consent' and version = p_consent_version) then
    return jsonb_build_object('error', 'consent_version_unknown');
  end if;
  if exists (select 1 from unnest(p_interests) i where i is null or i not in (select code from t_category)) then
    return jsonb_build_object('error', 'invalid_interests');
  end if;
  insert into t_buyer_pref (token_sha256, interests, consent_version)
  values (p_token_sha256, p_interests, p_consent_version)
  on conflict (token_sha256) do update set interests = excluded.interests, consent_version = excluded.consent_version,
        updated_at = now(), last_used_at = now();
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.fn_buyer_pref_get(p_token_sha256 text)
returns text[] language sql set search_path = public as $$
  update t_buyer_pref set last_used_at = now() where token_sha256 = p_token_sha256 returning interests;
$$;

create or replace function public.fn_buyer_pref_delete(p_token_sha256 text)
returns int language sql set search_path = public as $$
  with d as (delete from t_buyer_pref where token_sha256 = p_token_sha256 returning 1) select count(*)::int from d;
$$;

revoke all on function public.fn_buyer_pref_put(text, text[], text) from public, anon, authenticated;
revoke all on function public.fn_buyer_pref_get(text) from public, anon, authenticated;
revoke all on function public.fn_buyer_pref_delete(text) from public, anon, authenticated;
grant execute on function public.fn_buyer_pref_put(text, text[], text) to service_role;
grant execute on function public.fn_buyer_pref_get(text) to service_role;
grant execute on function public.fn_buyer_pref_delete(text) to service_role;

-- Retention: unused for 12 months -> deleted (add to fn_purge_expired_contacts in WP22).

commit;
