-- Shoperks v2 Update 2 DRAFT 018: expiry reminder emails (one per consenting claim), suppression list.
-- Owner: WP19. DRAFT: not applied anywhere. See docs/v2/SCOPE_U2.md section 5.2.
--
-- Rules enforced here (the jobs/email_reminders function only sends what fn_email_claim_batch hands out):
--   - queued only when the buyer ticked the separate reminder box (reminder_consent) and the code has an expiry;
--   - at most one reminder per claim (unique allocation_id + kind);
--   - due at greatest(expires_at - reminder_days, allocated_at + 1 day); never queued if that leaves < 1 day;
--   - skipped at send time if: flag off, contact purged/redacted, unsubscribed, code already redeemed,
--     < 12 h left, or the host store has not accepted host terms that grant customer contact (API Terms 6.2.6).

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
  sent_at              timestamptz,
  unique (allocation_id, kind)
);
create index if not exists idx_outbox_due on public.t_email_outbox (due_at) where status = 'queued';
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

-- Hands out due reminders (locks them as 'sending') and marks the ones that must not be sent as skipped.
create or replace function public.fn_email_claim_batch(p_limit int default 50)
returns table(outbox_id bigint, email text, contact_hash text, code text, expires_at timestamptz,
              deal_title text, brand_name text, link_mode text, link_host text, ref_token text, website text)
language plpgsql set search_path = public as $$
#variable_conflict use_column
begin
  if not fn_flag('expiry_reminders') then return; end if;

  update t_email_outbox o set status = 'skipped', skip_reason = x.reason
    from (
      select o2.id,
             case when a.contact_email is null or a.contact_hash is null then 'purged'
                  when exists (select 1 from t_email_suppression s where s.contact_hash = a.contact_hash) then 'unsubscribed'
                  when a.status = 'redeemed'
                    or exists (select 1 from t_issued_code ic where ic.id = a.issued_code_id and ic.status = 'redeemed') then 'redeemed'
                  when a.expires_at < now() + interval '12 hours' then 'too_late'
                  when not fn_legal_active(a.host_shop_id, 'host_terms', 'customer_contact') then 'host_terms'
             end as reason
        from t_email_outbox o2 join t_coupon_allocation a on a.id = o2.allocation_id
       where o2.status = 'queued' and o2.due_at <= now()
    ) x
   where o.id = x.id and x.reason is not null;

  return query
  with picked as (
    select o.id from t_email_outbox o
     where o.status = 'queued' and o.due_at <= now()
     order by o.due_at limit p_limit
     for update skip locked
  ), upd as (
    update t_email_outbox o set status = 'sending', attempts = o.attempts + 1
      from picked where o.id = picked.id
    returning o.id, o.allocation_id
  )
  select upd.id, a.contact_email, a.contact_hash, a.code, a.expires_at, d.title, b.name,
         case when b.shop_id is not null and b.discount_link_mode = 'auto' and not b.discount_link_force_copy
                   and fn_flag('auto_apply_links') then 'auto' else 'copy' end,
         coalesce(b.discount_link_host, substring(b.website from '^https://([^/]+)')),
         a.ref_token, b.website
    from upd join t_coupon_allocation a on a.id = upd.allocation_id
    join t_partner_deal d on d.id = a.deal_id join t_partner_brand b on b.id = d.brand_id;
end $$;

-- p_status: sent | failed (retryable, back to queued until 3 attempts) | skipped
create or replace function public.fn_email_finish(p_outbox_id bigint, p_status text, p_provider text,
                                                  p_message_id text, p_error text default null)
returns void language sql set search_path = public as $$
  update t_email_outbox set
    status = case when p_status = 'failed' and attempts < 3 then 'queued' else p_status end,
    due_at = case when p_status = 'failed' and attempts < 3 then now() + interval '1 hour' else due_at end,
    provider = p_provider, provider_message_id = p_message_id, last_error = p_error,
    sent_at = case when p_status = 'sent' then now() end
  where id = p_outbox_id and status = 'sending';
$$;

-- One-click unsubscribe (token verified in the api function, which passes the contact hash).
create or replace function public.fn_email_unsubscribe(p_contact_hash text, p_reason text default 'unsubscribe')
returns void language sql set search_path = public as $$
  insert into t_email_suppression (contact_hash, reason) values (p_contact_hash, p_reason)
  on conflict (contact_hash) do nothing;
  update t_email_outbox o set status = 'skipped', skip_reason = 'unsubscribed'
    from t_coupon_allocation a
   where a.id = o.allocation_id and a.contact_hash = p_contact_hash and o.status = 'queued';
$$;

revoke all on function public.fn_email_claim_batch(int) from public, anon, authenticated;
revoke all on function public.fn_email_finish(bigint, text, text, text, text) from public, anon, authenticated;
revoke all on function public.fn_email_unsubscribe(text, text) from public, anon, authenticated;
grant execute on function public.fn_email_claim_batch(int) to service_role;
grant execute on function public.fn_email_finish(bigint, text, text, text, text) to service_role;
grant execute on function public.fn_email_unsubscribe(text, text) to service_role;

select app_private.fn_schedule_job('shoperks_email_reminders', '23 * * * *', 'email_reminders');

commit;
