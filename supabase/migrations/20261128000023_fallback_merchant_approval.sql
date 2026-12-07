-- Shoperks migration 023: App Store 5.6.3 fallback, merchant approval of every brand.
-- Applies after 001..022. Not applied anywhere yet. Additive; re-applying is a no-op.
-- Plan: docs/v2/compliance/SHOPIFY_SUPPORT_2026-12-07.md section 5 (fallback option 2).
--
-- 1. Flag `merchant_approval_default` (seeded OFF). While it is on, every NEW host starts with
--    approval_mode = 'manual': no partner brand shows to its buyers until the merchant taps Allow.
--    Existing hosts keep their setting (ROLLOUT note: run the one-off update below only if founder decides).
--    Turn it on only if App Review asks for stronger merchant control:
--      update t_feature_flag set enabled = true, updated_at = now() where key = 'merchant_approval_default';
-- 2. fn_banner_state: a host in manual mode with no allowed brand is NOT live, so the Thank You banner stays
--    hidden instead of linking buyers to an empty rewards page. Applies with the flag on or off (it was a gap:
--    before this, manual mode with nothing allowed still showed the banner). New key `needsApproval` tells the
--    admin to ask the merchant to allow at least one brand.
--
-- One-off, founder decision only (not run by this file): move existing hosts to manual approval.
--   update t_host_settings set approval_mode = 'manual', updated_at = now() where approval_mode = 'auto';

begin;

insert into public.t_feature_flag (key, enabled, note) values
  ('merchant_approval_default', false,
   '5.6.3 fallback: new hosts start in manual brand approval (SHOPIFY_SUPPORT_2026-12-07.md section 5)')
on conflict (key) do nothing;

-- New host settings rows are only ever inserted with defaults (fn_shop_upsert, fn_host_settings_put), so the
-- trigger only has to turn the default 'auto' into 'manual' while the flag is on.
create or replace function public.fn_host_settings_default_approval() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.approval_mode = 'auto' and public.fn_flag('merchant_approval_default') then
    new.approval_mode := 'manual';
  end if;
  return new;
end $$;
revoke all on function public.fn_host_settings_default_approval() from public, anon, authenticated;

drop trigger if exists trg_host_settings_default_approval on public.t_host_settings;
create trigger trg_host_settings_default_approval before insert on public.t_host_settings
  for each row execute function public.fn_host_settings_default_approval();

create or replace function public.fn_banner_state(p_shop_id bigint)
returns jsonb language sql stable set search_path = public as $$
  with x as (
    select s.*,
           coalesce(h.offers_enabled, true) as offers_on,
           (coalesce(h.approval_mode, 'auto') = 'manual'
              and not exists (select 1 from t_host_brand_rule r where r.shop_id = s.id and r.rule = 'allow'))
             as needs_approval
      from t_shop_install s left join t_host_settings h on h.shop_id = s.id
     where s.id = p_shop_id),
  y as (
    select x.*, (x.uninstalled_at is null and x.redacted_at is null and cardinality(x.categories) > 0
                 and x.offers_on and not x.needs_approval) as is_live
      from x)
  select jsonb_build_object(
    'live', y.is_live,
    'hasCategories', cardinality(y.categories) > 0,
    'offersEnabled', y.offers_on,
    'needsApproval', y.needs_approval,
    'shopGid', y.shop_gid,
    'needsSync', y.banner_synced is distinct from y.is_live or y.banner_synced_at is null
                 or y.banner_synced_at < y.installed_at or y.banner_synced_at < now() - interval '1 day')
  from y;
$$;
revoke all on function public.fn_banner_state(bigint) from public, anon, authenticated;
grant execute on function public.fn_banner_state(bigint) to service_role;

commit;
