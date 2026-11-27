-- Shoperks v2 migration 005: append-only money ledger, billing events, payouts.
-- Ships in: Update 3.

begin;

-- Signed, append-only. Reversals are new rows, never updates of amount.
create table if not exists public.t_ledger_entry (
  id              bigint generated always as identity primary key,
  shop_id         bigint not null references public.t_shop_install(id),
  entry_type      text   not null check (entry_type in (
                    'host_earning','host_earning_reversal',
                    'advertiser_charge','advertiser_charge_reversal',
                    'payout','adjustment')),
  amount          numeric(12,2) not null,           -- +credit to merchant (earnings), -debit (payout), charges stored positive
  currency        text   not null,                  -- host earnings in INR or USD per open question; charges in USD (Shopify billing)
  allocation_id   bigint references public.t_coupon_allocation(id),
  redemption_id   bigint references public.t_redemption(id),
  payout_id       bigint,
  status          text   not null default 'pending' check (status in ('pending','available','billed','paid','void')),
  available_at    timestamptz,                      -- end of hold window
  note            text,
  created_at      timestamptz not null default now()
);
-- Idempotency: one row per (type, source).
create unique index if not exists uq_ledger_alloc on public.t_ledger_entry (entry_type, allocation_id) where allocation_id is not null;
create unique index if not exists uq_ledger_redemption on public.t_ledger_entry (entry_type, redemption_id) where redemption_id is not null;
create index if not exists idx_ledger_shop_time on public.t_ledger_entry (shop_id, created_at);
alter table public.t_ledger_entry enable row level security;

-- Usage events sent to Shopify App Pricing (App Events API) or legacy appUsageRecordCreate.
create table if not exists public.t_billing_event (
  id               bigint generated always as identity primary key,
  shop_id          bigint not null references public.t_shop_install(id),
  ledger_entry_id  bigint not null references public.t_ledger_entry(id),
  idempotency_key  text   not null unique,          -- 'red:<redemption_id>' or 'rev:<redemption_id>'
  value            numeric(12,2) not null,          -- negative for reversal
  status           text   not null default 'queued' check (status in ('queued','sent','accepted','rejected')),
  http_status      int,
  error            text,
  created_at       timestamptz not null default now(),
  sent_at          timestamptz
);
create index if not exists idx_billing_queue on public.t_billing_event (status, created_at) where status in ('queued','rejected');
alter table public.t_billing_event enable row level security;

-- Payout destination (sensitive). Ciphertext from edge function, key PAYOUT_ENC_KEY.
create table if not exists app_private.payout_account (
  shop_id        bigint primary key references public.t_shop_install(id) on delete cascade,
  method         text not null check (method in ('bank_in','upi','paypal','wise')),
  details_enc    bytea not null,
  display_hint   text not null,                     -- e.g. 'HDFC ****1234'
  legal_name     text not null,
  pan_last4      text,
  gstin          text,
  verified_at    timestamptz,
  updated_at     timestamptz not null default now()
);
alter table app_private.payout_account enable row level security;
revoke all on app_private.payout_account from public, anon, authenticated;

create table if not exists public.t_payout (
  id           bigint generated always as identity primary key,
  shop_id      bigint not null references public.t_shop_install(id),
  amount       numeric(12,2) not null check (amount > 0),
  currency     text not null,
  period_start date not null,
  period_end   date not null,
  status       text not null default 'scheduled' check (status in ('scheduled','processing','paid','failed','cancelled')),
  reference    text,                                 -- bank / RazorpayX payout id
  created_at   timestamptz not null default now(),
  paid_at      timestamptz,
  unique (shop_id, period_start, period_end)
);
alter table public.t_payout enable row level security;

-- Advertiser spend guard (App Pricing usage has no Shopify-side cap).
create table if not exists public.t_advertiser_budget (
  shop_id            bigint primary key references public.t_shop_install(id) on delete cascade,
  monthly_cap_usd    numeric(12,2) not null default 50,
  updated_at         timestamptz not null default now()
);
alter table public.t_advertiser_budget enable row level security;

commit;
