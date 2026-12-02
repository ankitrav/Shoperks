-- Shoperks v2 Update 2 migration 018: expiry reminder emails (one per consenting claim) and the suppression list.
-- Owner: WP19. See docs/v2/SCOPE_U2.md 5.2. Depends on 013 (fn_flag, t_targeting_config 'email'), 014
-- (fn_legal_active), 015 (t_coupon_allocation.expires_at), 017 (reminder_consent, ref_token, fn_brand_link).
--
-- Rules enforced here (jobs/email_reminders only sends what fn_email_claim_batch hands out):
--   - queued only when the buyer ticked the separate reminder box (reminder_consent) and the code has an expiry;
--   - at most one reminder per claim, ever (unique allocation_id + kind);
--   - due at greatest(expires_at - reminder_days_before, allocated_at + 1 day); never queued if that leaves < 1 day;
--   - skipped at send time if: contact purged or redacted, unsubscribed, code already redeemed, < 12 h left,
--     or the host store has not accepted host terms that grant customer contact (Shopify API Terms 6.2.6);
--   - while the flag expiry_reminders is off nothing is handed out (rows wait, and lapse as too_late);
--   - daily cap (t_targeting_config email.daily_cap, UTC day) across all runs;
--   - a row left in 'sending' by a crashed run for 2 hours goes back to the queue (the provider idempotency
--     key "rem:<outbox id>" stops a double send), at most 3 attempts.
-- Retention: outbox rows deleted 13 months after creation (fn_email_purge_outbox, run by the hourly job). customers/redact: the claim's queued reminder is
-- skipped and the contact hash is suppressed.
-- Additive only; re-applying is a no-op. Service role only.

begin;

create table if not exists public.t_email_suppression (
  contact_hash  text primary key check (contact_hash ~ '^[0-9a-f]{64}$'),
  reason        text not null check (reason in ('unsubscribe','bounce','complaint','redact')),
  created_at    timestamptz not null default now()
);
alter table public.t_email_suppression enable row level security;

create table if not exists public.t_email_outbox (
  id                   bigint generated always as identity primary key,
  allocation_id        bigint not null references public.t_coupon_allocation(id) on delete cascade,
  kind                 text   not null check (kind in ('expiry_reminder')),
  due_at               timestamptz not null,
  status               text   not null default 'queued' check (status in ('queued','sending','sent','skipped','failed')),
  skip_reason          text,
  provider             text,
  provider_message_id  text,
  attempts             int    not null default 0,
  last_error           text,
  created_at           timestamptz not null default now(),
  locked_at            timestamptz,
  sent_at              timestamptz,
  unique (allocation_id, kind)
);
create index if not exists idx_outbox_due on public.t_email_outbox (due_at) where status = 'queued';
create index if not exists idx_outbox_sent_day on public.t_email_outbox (sent_at) where status = 'sent';
alter table public.t_email_outbox enable row level security;

create or replace function public.fn_queue_reminder() returns trigger
language plpgsql set search_path = public as $$
declare
  v_days int := coalesce((select (value ->> 'reminder_days_before')::int from t_targeting_config where key = 'email'), 3);
  v_due  timestamptz;
begin
  if new.reminder_consent and new.expires_at is not null and new.contact_email is not null then
    v_due := greatest(new.expires_at - make_interval(days => v_days), new.allocated_at + interval '1 day');
    if v_due <= new.expires_at - interval '1 day' then
      insert into t_email_outbox (allocation_id, kind, due_at) values (new.id, 'expiry_reminder', v_due)
      on conflict (allocation_id, kind) do nothing;
    end if;
  end if;
  return new;
end $$;
revoke all on function public.fn_queue_reminder() from public, anon, authenticated;

drop trigger if exists trg_alloc_queue_reminder on public.t_coupon_allocation;
create trigger trg_alloc_queue_reminder
  after insert or update of reminder_consent, expires_at on public.t_coupon_allocation
  for each row execute function public.fn_queue_reminder();

-- customers/redact (and the 12-month purge) null the contact: drop the queued reminder. A redact within the
-- retention period (not the age purge) also suppresses the hash, so later claims by the same buyer are not emailed.
create or replace function public.fn_contact_cleared() returns trigger
language plpgsql set search_path = public as $$
begin
  update t_email_outbox set status = 'skipped', skip_reason = 'purged'
   where allocation_id = new.id and status = 'queued';
  if old.contact_hash is not null and old.contact_hash ~ '^[0-9a-f]{64}$'
     and old.allocated_at > now() - interval '12 months' then
    insert into t_email_suppression (contact_hash, reason) values (old.contact_hash, 'redact')
    on conflict (contact_hash) do nothing;
  end if;
  return new;
end $$;
revoke all on function public.fn_contact_cleared() from public, anon, authenticated;

drop trigger if exists trg_alloc_contact_cleared on public.t_coupon_allocation;
create trigger trg_alloc_contact_cleared
  after update of contact_email, contact_hash on public.t_coupon_allocation
  for each row when (old.contact_email is not null and new.contact_email is null)
  execute function public.fn_contact_cleared();

-- Hands out due reminders (locks them as 'sending') and marks the ones that must not be sent as skipped.
create or replace function public.fn_email_claim_batch(p_limit int default 50)
returns table(outbox_id bigint, email text, contact_hash text, code text, expires_at timestamptz,
              deal_title text, brand_name text, link_mode text, link_host text, ref_token text, website text)
language plpgsql set search_path = public as $$
#variable_conflict use_column
declare
  v_cap  int := coalesce((select (value ->> 'daily_cap')::int from t_targeting_config where key = 'email'), 90);
  v_sent int;
  v_take int;
begin
  if not fn_flag('expiry_reminders') then return; end if;

  -- Crashed runs: give the row back (the idempotency key prevents a second email for the same row).
  update t_email_outbox set status = case when attempts >= 3 then 'failed' else 'queued' end,
                            last_error = coalesce(last_error, 'stale_sending'), locked_at = null
   where status = 'sending' and locked_at < now() - interval '2 hours';

  update t_email_outbox o set status = 'skipped', skip_reason = x.reason, locked_at = null
    from (
      select o2.id,
             case when a.contact_email is null or a.contact_hash is null then 'purged'
                  when exists (select 1 from t_email_suppression s where s.contact_hash = a.contact_hash) then 'unsubscribed'
                  when a.status = 'redeemed' or a.redeemed_at is not null
                    or exists (select 1 from t_issued_code ic where ic.id = a.issued_code_id and ic.status = 'redeemed') then 'redeemed'
                  when a.expires_at is null or a.expires_at < now() + interval '12 hours' then 'too_late'
                  when a.host_shop_id is null or not fn_legal_active(a.host_shop_id, 'host_terms', 'customer_contact') then 'host_terms'
             end as reason
        from t_email_outbox o2 join t_coupon_allocation a on a.id = o2.allocation_id
       where o2.status = 'queued' and o2.due_at <= now()
    ) x
   where o.id = x.id and x.reason is not null;

  select count(*) into v_sent from t_email_outbox
   where status in ('sent', 'sending') and coalesce(sent_at, locked_at) >= date_trunc('day', now() at time zone 'utc') at time zone 'utc';
  v_take := least(greatest(coalesce(p_limit, 50), 0), greatest(v_cap - v_sent, 0));
  if v_take = 0 then return; end if;

  return query
  with picked as (
    select o.id from t_email_outbox o
     where o.status = 'queued' and o.due_at <= now()
     order by o.due_at, o.id limit v_take
     for update skip locked
  ), upd as (
    update t_email_outbox o set status = 'sending', attempts = o.attempts + 1, locked_at = now()
      from picked where o.id = picked.id
    returning o.id, o.allocation_id
  )
  select upd.id, a.contact_email, a.contact_hash, a.code, a.expires_at, d.title, b.name,
         l.link_mode, l.link_host, a.ref_token, b.website
    from upd join t_coupon_allocation a on a.id = upd.allocation_id
    join t_partner_deal d on d.id = a.deal_id join t_partner_brand b on b.id = d.brand_id
    cross join lateral fn_brand_link(b.id) l;
end $$;

-- p_status: sent | failed (retryable: back to queued in 1 hour until 3 attempts) | skipped
create or replace function public.fn_email_finish(p_outbox_id bigint, p_status text, p_provider text,
                                                  p_message_id text, p_error text default null)
returns void language plpgsql set search_path = public as $$
begin
  if p_status not in ('sent', 'failed', 'skipped') then raise exception 'bad status %', p_status; end if;
  update t_email_outbox set
    status = case when p_status = 'failed' and attempts < 3 then 'queued' else p_status end,
    due_at = case when p_status = 'failed' and attempts < 3 then now() + interval '1 hour' else due_at end,
    skip_reason = case when p_status = 'skipped' then left(coalesce(p_error, 'skipped'), 40) else skip_reason end,
    provider = p_provider, provider_message_id = p_message_id, last_error = left(p_error, 300),
    locked_at = null,
    sent_at = case when p_status = 'sent' then now() end
  where id = p_outbox_id and status = 'sending';
end $$;

-- One-click unsubscribe (the api verifies the signed token and passes the contact hash).
create or replace function public.fn_email_unsubscribe(p_contact_hash text, p_reason text default 'unsubscribe')
returns void language plpgsql set search_path = public as $$
begin
  if p_contact_hash is null or p_contact_hash !~ '^[0-9a-f]{64}$' then return; end if;
  insert into t_email_suppression (contact_hash, reason) values (p_contact_hash, coalesce(p_reason, 'unsubscribe'))
  on conflict (contact_hash) do nothing;
  update t_email_outbox o set status = 'skipped', skip_reason = 'unsubscribed'
    from t_coupon_allocation a
   where a.id = o.allocation_id and a.contact_hash = p_contact_hash and o.status = 'queued';
end $$;

create or replace function public.fn_email_purge_outbox() returns int
language sql set search_path = public as $$
  with d as (delete from t_email_outbox where created_at < now() - interval '13 months' returning 1)
  select count(*)::int from d;
$$;

do $$
declare f text;
begin
  foreach f in array array[
    'fn_email_claim_batch(int)', 'fn_email_finish(bigint, text, text, text, text)',
    'fn_email_unsubscribe(text, text)', 'fn_email_purge_outbox()'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

-- Hourly send job (edge function jobs/email_reminders; each run also calls fn_email_purge_outbox).
select app_private.fn_schedule_job('shoperks_email_reminders', '23 * * * *', 'email_reminders');

commit;
