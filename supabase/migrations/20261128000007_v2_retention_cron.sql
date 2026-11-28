-- Shoperks v2 migration 007: retention purge and scheduled jobs.
-- Ships in: Update 1 (purge, rollup, token_keepalive, webhook_retry). Jobs marked [U2]/[U3] are
-- scheduled by the migrations of those updates.
-- Requires pg_cron and pg_net (available on the project, not yet installed on 2026-11-28).

begin;

create extension if not exists pg_cron;
-- pg_net is guarded so the migration can be tested on a plain Postgres without it. On Supabase it
-- is always available, so the extension and the HTTP job schedules below are created there.
do $$ begin
  if exists (select 1 from pg_available_extensions where name = 'pg_net') then
    create extension if not exists pg_net with schema extensions;
  else
    raise notice 'pg_net not available: HTTP job schedules skipped (expected only in local tests)';
  end if;
end $$;

-- 12-month purge of claim contacts (privacy policy promise). Keeps the claim row for metrics.
-- Idempotent: a second run in the same day changes nothing and returns 0.
create or replace function public.fn_purge_expired_contacts()
returns int language plpgsql set search_path = public as $$
declare n int;
begin
  update t_coupon_allocation
     set contact_email = null, contact_name = null, contact_hash = null
   where allocated_at < now() - interval '12 months'
     and (contact_email is not null or contact_name is not null or contact_hash is not null);
  get diagnostics n = row_count;

  -- Legacy v1 order rows: drop any personal fields (none are written today, defensive).
  update t_partner_order set email = null, phone = null, first_name = '', last_name = ''
   where created_at < now() - interval '12 months'
     and (email is not null or phone is not null or first_name <> '' or last_name <> '');

  -- Operational data with no long-term value.
  delete from t_webhook_receipt where received_at < now() - interval '30 days';
  update t_order_ingest_log set payload = '{}'::jsonb
   where received_at < now() - interval '90 days' and payload <> '{}'::jsonb;
  delete from t_event_log where created_at < now() - interval '25 months';  -- rollups keep the aggregates
  -- Compliance audit rows: keep the row, drop the customer payload after processing + 90 days.
  update t_gdpr_request set payload = jsonb_build_object('redacted', true)
   where processed_at is not null and processed_at < now() - interval '90 days' and not (payload ? 'redacted');
  return n;
end $$;
revoke all on function public.fn_purge_expired_contacts() from public, anon, authenticated;
grant execute on function public.fn_purge_expired_contacts() to service_role;

-- cron.schedule(name, ...) upserts by job name, so re-running this migration is safe.
-- Daily 02:15 IST (20:45 UTC).
select cron.schedule('shoperks_purge_contacts', '45 20 * * *', $$select public.fn_purge_expired_contacts()$$);

-- Metrics rollup every 10 minutes for today and yesterday (UTC).
select cron.schedule('shoperks_metrics_rollup', '*/10 * * * *',
  $$select public.fn_refresh_daily_metrics((now() at time zone 'utc')::date - 1, (now() at time zone 'utc')::date)$$);

-- Edge-function jobs are called through pg_net with a shared secret stored in Vault (name: jobs_secret).
-- The same value must be set as the edge secret JOBS_SECRET (the jobs function compares in constant time).
-- The functions URL is NOT written here: it is read from the Vault secret `functions_base`
-- (https://<project ref>.supabase.co/functions/v1/) when the job runs, so the same file is safe on the
-- staging project (docs/v2/STAGING.md). Without that secret the job does nothing. Migration 013
-- (app_private.fn_schedule_job) schedules the same command; both upsert by job name.
do $$
declare
  v_cmd text := $c$select net.http_post(
      url := rtrim((select decrypted_secret from vault.decrypted_secrets where name = 'functions_base'), '/') || '/jobs/%s',
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-jobs-secret',
        (select decrypted_secret from vault.decrypted_secrets where name = 'jobs_secret')),
      body := '{}'::jsonb,
      timeout_milliseconds := 30000)
    where exists (select 1 from vault.decrypted_secrets where name = 'functions_base')$c$;
begin
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'net' and p.proname = 'http_post') then
    perform cron.schedule('shoperks_token_keepalive', '17 21 * * *', format(v_cmd, 'token_keepalive'));
    perform cron.schedule('shoperks_webhook_retry',   '*/5 * * * *', format(v_cmd, 'webhook_retry'));
  end if;
end $$;
-- Later jobs (same template):
--   [U2] code_pool_refill  */10 min  top up pools under low watermark; poll running import jobs
--   [U2] reconcile_orders  hourly    for shops with claims in last 48h, query orders updated since last run
--   [U3] billing_send      hourly    send queued usage events, retry rejected with backoff
--   [U3] earnings_mature   daily     move host earnings pending -> available after hold window

commit;
