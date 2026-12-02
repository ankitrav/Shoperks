-- Shoperks v2 Update 2 migration 013: environment safety and feature flags. Owner: WP15.
-- Applies after 001..012 (not applied anywhere yet). See docs/v2/SCOPE_U2.md section 9 and docs/v2/STAGING.md.
--
-- 1. t_feature_flag + fn_flag(): runtime switches read by the api/admin/jobs functions.
-- 2. Jobs are called through a URL read from Vault at RUN time (secret `functions_base`), not a project ref
--    written into SQL (migration 007 hard-codes the production ref). The same migrations are then safe on
--    the staging project. Set the Vault secret BEFORE applying this file:
--      select vault.create_secret('https://<ref>.supabase.co/functions/v1/', 'functions_base');
--    Without it the jobs run and do nothing (no request is sent to a null or hard-coded URL).
-- 3. No project ref, client id or domain is written in this file (tests grep every migration).

begin;

create table if not exists public.t_feature_flag (
  key         text primary key check (key ~ '^[a-z][a-z0-9_]{2,40}$'),
  enabled     boolean not null default false,
  note        text not null default '',
  updated_at  timestamptz not null default now()
);
alter table public.t_feature_flag enable row level security;

insert into public.t_feature_flag (key, enabled, note) values
  -- Review U2 L9: every U2 behaviour starts OFF and is turned on one by one in ROLLOUT_U2 step 11 (only the U1
  -- ranking term, which v6 already uses, starts on).
  ('targeting_affinity',        false, 'B1: category complementarity boost (hand-written table t_category_affinity)'),
  ('targeting_price_band',      false, 'B2: price-band fit (down-rank or hide unrealistic minimum spend)'),
  ('ranking_performance_terms', true,  'Claim-rate term in the score: fixed formula, no learned parameters. Off = static ranking'),
  ('auto_apply_links',          false, 'C1: /discount/CODE links for advertisers whose link probe passed'),
  ('expiry_reminders',          false, 'C2: one reminder email per consenting claim; on after provider + host terms are live'),
  ('advertiser_learning',       false, 'D1: redemption term only for advertisers with active learning consent'),
  ('lift_test',                 false, 'E: coupon vs link lift test; on after WP16 confirms the landing-page token is captured'),
  ('buyer_personalisation',     false, 'D2: LEGAL REVIEW REQUIRED before turning on (Update 3)')
on conflict (key) do nothing;

-- Tunable numbers the founder edits in the Supabase dashboard (SCOPE_U2 4, 5, 7). One JSON object per area.
create table if not exists public.t_targeting_config (
  key         text primary key check (key in ('ranking','price_band','validity','email','lift')),
  value       jsonb not null,
  note        text not null default '',
  updated_at  timestamptz not null default now()
);
alter table public.t_targeting_config enable row level security;
insert into public.t_targeting_config (key, value, note) values
  ('ranking',    '{"affinity_step":0.15,"affinity_max_weight":3,"redeem_neutral":0.25,"interest_boost":1.25}',
                 'score multipliers; see SCOPE_U2 4.4'),
  ('price_band', '{"full_upto":1.5,"mid_upto":3,"mid_factor":0.75,"low_upto":6,"low_factor":0.5}',
                 'r = advertiser minimum spend / host order amount; r > low_upto hides the offer'),
  ('validity',   '{"min_days_left_to_serve":14,"cohort_days":7,"default_validity_days":14}',
                 'buyer always gets >= min_days_left_to_serve'),
  ('email',      '{"reminder_days_before":3,"daily_cap":90}', 'Resend free tier is 100 per day'),
  ('lift',       '{"window_days":30,"min_serves_per_arm":1000,"min_orders_total":30,"min_orders_control":5}',
                 'minimum-sample warnings in the lift report')
on conflict (key) do nothing;

create or replace function public.fn_flag(p_key text) returns boolean
language sql stable set search_path = public as $$
  select coalesce((select enabled from t_feature_flag where key = p_key), false);
$$;
revoke all on function public.fn_flag(text) from public, anon, authenticated;
grant execute on function public.fn_flag(text) to service_role;

-- The cron command for an edge-function job. The URL and the secret are both read from Vault when the job
-- runs; with no `functions_base` secret the statement selects no row and sends nothing.
create or replace function app_private.fn_job_command(p_job text) returns text
language plpgsql immutable set search_path = public as $$
begin
  if p_job is null or p_job !~ '^[a-z_]{3,40}$' then raise exception 'bad job name %', p_job; end if;
  return format($c$select net.http_post(
      url := rtrim((select decrypted_secret from vault.decrypted_secrets where name = 'functions_base'), '/') || '/jobs/%s',
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-jobs-secret',
        (select decrypted_secret from vault.decrypted_secrets where name = 'jobs_secret')),
      body := '{}'::jsonb,
      timeout_milliseconds := 30000)
    where exists (select 1 from vault.decrypted_secrets where name = 'functions_base')$c$, p_job);
end $$;
revoke all on function app_private.fn_job_command(text) from public;

-- Schedules (or re-points: cron.schedule upserts by name) an edge-function job. No-op without pg_cron and
-- pg_net (net.http_post), e.g. in the local tests.
create or replace function app_private.fn_schedule_job(p_name text, p_cron text, p_job text) returns void
language plpgsql set search_path = public as $$
declare v_cmd text := app_private.fn_job_command(p_job);
begin
  if p_name is null or p_name !~ '^shoperks_[a-z_]{3,40}$' then raise exception 'bad cron job name %', p_name; end if;
  if not exists (select 1 from pg_extension where extname = 'pg_cron')
     or not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                     where n.nspname = 'net' and p.proname = 'http_post') then
    return;
  end if;
  perform cron.schedule(p_name, p_cron, v_cmd);
end $$;
revoke all on function app_private.fn_schedule_job(text, text, text) from public;

-- Re-point the U1 jobs (same names). Migration 007 already reads `functions_base` at run time; this keeps
-- one definition (fn_job_command) for every job, including the U2 ones (015, 018).
select app_private.fn_schedule_job('shoperks_token_keepalive', '17 21 * * *', 'token_keepalive');
select app_private.fn_schedule_job('shoperks_webhook_retry',   '*/5 * * * *', 'webhook_retry');

commit;
