-- Shoperks v2 DRAFT migration 007: retention purge and scheduled jobs.
-- Ships in: Update 1 (purge + rollup). Jobs marked [U2]/[U3] are scheduled when those updates ship.
-- Requires extensions pg_cron and pg_net (available on the project, not yet installed).

begin;

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- 12-month purge of claim contacts (privacy policy promise). Keeps the claim row for metrics.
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
   where created_at < now() - interval '12 months' and (email is not null or phone is not null);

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

-- Daily 02:15 IST (20:45 UTC).
select cron.schedule('shoperks_purge_contacts', '45 20 * * *', $$select public.fn_purge_expired_contacts()$$);

-- Metrics rollup every 10 minutes for today and yesterday (UTC).
select cron.schedule('shoperks_metrics_rollup', '*/10 * * * *',
  $$select public.fn_refresh_daily_metrics((now() at time zone 'utc')::date - 1, (now() at time zone 'utc')::date)$$);

-- Edge-function jobs are called through pg_net with a shared secret stored in Vault (name: jobs_secret).
-- Template (builder wires the real URL and schedules per update):
--   select cron.schedule('shoperks_<job>', '<cron>', $$
--     select net.http_post(
--       url := 'https://uaokecumrzewyrtxzxov.supabase.co/functions/v1/jobs/<job>',
--       headers := jsonb_build_object('x-jobs-secret',
--         (select decrypted_secret from vault.decrypted_secrets where name = 'jobs_secret')),
--       body := '{}'::jsonb)$$);
-- Jobs:
--   [U1] token_keepalive   daily     refresh tokens for shops with no API use in 60 days (refresh token lives 90 days)
--   [U1] webhook_retry     */5 min   reprocess t_webhook_receipt status in (received, failed) older than 2 min, attempts < 10
--   [U2] code_pool_refill  */10 min  top up pools under low watermark; poll running import jobs
--   [U2] reconcile_orders  hourly    for shops with claims in last 48h, query orders updated since last run (read_orders, < 60 days) to catch missed webhooks
--   [U3] billing_send      hourly    send queued usage events, retry rejected with backoff
--   [U3] earnings_mature   daily     move host earnings pending -> available after hold window

commit;
