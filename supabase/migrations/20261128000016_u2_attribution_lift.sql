-- Shoperks v2 Update 2 migration 016: serve tokens, order webhooks (host verification, redemption matching,
-- refunds, cancellations), token attribution of advertiser orders, lift-test arms, reconcile state.
-- Owner: WP10 (schema, order processing, attribution rows). WP21 builds the lift logic on top (fn_lift_counts).
-- Applies after 015. Not applied anywhere yet. See docs/v2/SCOPE_U2.md 3.5 and 7, SCOPE.md 7.4.
--
-- Every served offer gets an opaque random ref token (no PII, not derived from the order). The portal's
-- shop links carry it as `sp=<token>`. The advertiser's orders webhooks carry landing_site; the webhooks
-- function keeps ONLY the sp token (the receipt stores {"landing_site": {"sp": ...}}) and drops the rest of
-- the URL before anything is stored. Lift arms: 'coupon' (normal) or 'link' (brand shown, no coupon).
--
-- Order processing is one SQL call per order event (fn_order_apply, fn_refund_apply) so every write for an
-- order (host order, verified claims, redemptions, attribution) commits together and replays are no-ops:
--   status of a redemption / attributed order only moves forward: pending -> confirmed -> reversed.
--   refunds are kept per refund id (t_order_refund), so a refund seen by the webhook and again by the
--   reconcile job counts once; a full refund (refunded >= total - 0.01) reverses, a partial one does not.

begin;

-- ---------------------------------------------------------------------------------------------
-- 1. Serve tokens and lift arms (draft 016, unchanged)
-- ---------------------------------------------------------------------------------------------
alter table public.t_offer_serve
  add column if not exists ref_token text,
  add column if not exists arm       text not null default 'coupon' check (arm in ('coupon','link'));
create unique index if not exists uq_serve_ref_token on public.t_offer_serve (ref_token) where ref_token is not null;

-- U2 integration: 014 (WP8) already adds both columns with this exact definition, so these two lines are no-ops
-- in the ordered set; they stay so this file documents what the lift test (WP21) reads. The DB default of
-- lift_test is false; the advertiser API sends true when the form omits it (lead decision: on by default).
alter table public.t_partner_deal
  add column if not exists lift_test       boolean not null default false,       -- advertiser opted this offer in
  add column if not exists lift_control_bp int not null default 500 check (lift_control_bp between 0 and 2000);  -- 500 = 5%

-- Records serves with an arm and returns each deal's ref token (existing token on a repeat call).
create or replace function public.fn_record_serves_v2(p_pid text, p_host_shop_id bigint, p_deal_ids bigint[], p_arms text[])
returns table(deal_id bigint, ref_token text, arm text) language plpgsql set search_path = public as $$
#variable_conflict use_column
begin
  if p_arms is not null and cardinality(p_arms) <> cardinality(p_deal_ids) then
    raise exception 'p_arms length must match p_deal_ids';
  end if;
  insert into t_offer_serve (order_public_id, deal_id, host_shop_id, position, ref_token, arm)
  select p_pid, x.deal_id, p_host_shop_id, x.pos::smallint,
         substr(replace(gen_random_uuid()::text, '-', ''), 1, 16),
         coalesce(p_arms[x.pos], 'coupon')
    from unnest(p_deal_ids) with ordinality as x(deal_id, pos)
  on conflict (order_public_id, deal_id) do update
     set ref_token = coalesce(t_offer_serve.ref_token, excluded.ref_token);  -- U1 rows get a token; arm never changes
  return query
    select s.deal_id, s.ref_token, s.arm from t_offer_serve s
     where s.order_public_id = p_pid and s.deal_id = any (p_deal_ids);
end $$;

-- ---------------------------------------------------------------------------------------------
-- 2. Attributed advertiser orders, refunds, reconcile state
-- ---------------------------------------------------------------------------------------------
create table if not exists public.t_attributed_order (
  id                  bigint generated always as identity primary key,
  advertiser_shop_id  bigint not null references public.t_shop_install(id),
  order_id            bigint not null,
  serve_pid           text   not null,
  deal_id             bigint not null references public.t_partner_deal(id),
  arm                 text   not null check (arm in ('coupon','link')),
  matched_by          text   not null check (matched_by in ('token','code','token_and_code')),
  order_total         numeric(14,2) not null,
  currency            text   not null,
  status              text   not null default 'pending' check (status in ('pending','confirmed','reversed')),
  order_created_at    timestamptz not null,
  served_at           timestamptz not null,
  created_at          timestamptz not null default now(),
  unique (advertiser_shop_id, order_id),
  check (order_created_at >= served_at - interval '1 hour')
);
alter table public.t_attributed_order
  add column if not exists refunded_amount numeric(14,2) not null default 0,
  add column if not exists reverse_reason  text check (reverse_reason in ('cancelled','refunded_full')),
  add column if not exists confirmed_at    timestamptz,
  add column if not exists reversed_at     timestamptz,
  add column if not exists updated_at      timestamptz not null default now();
create index if not exists idx_attr_deal_time on public.t_attributed_order (deal_id, served_at);
alter table public.t_attributed_order enable row level security;

-- One row per Shopify refund (refunds/create webhook or the reconcile job): refund totals count each refund once.
create table if not exists public.t_order_refund (
  shop_id     bigint not null references public.t_shop_install(id) on delete cascade,
  refund_id   bigint not null,
  order_id    bigint not null,
  amount      numeric(14,2) not null default 0 check (amount >= 0),
  created_at  timestamptz not null default now(),
  primary key (shop_id, refund_id)
);
create index if not exists idx_order_refund_order on public.t_order_refund (shop_id, order_id);
alter table public.t_order_refund enable row level security;

create table if not exists public.t_reconcile_state (
  shop_id      bigint primary key references public.t_shop_install(id) on delete cascade,
  cursor_at    timestamptz not null,       -- orders updated at or after (cursor - 10 min) are read next run
  last_run_at  timestamptz not null default now(),
  last_error   text
);
alter table public.t_reconcile_state enable row level security;

-- ---------------------------------------------------------------------------------------------
-- 3. Order processing
-- ---------------------------------------------------------------------------------------------
-- Status an order event implies (before combining with the stored status).
create or replace function public.fn_order_status(p_financial text, p_cancelled_at timestamptz, p_total numeric, p_refunded numeric)
returns table(status text, reason text) language sql immutable as $$
  select case
           when p_cancelled_at is not null or lower(coalesce(p_financial, '')) = 'voided' then 'reversed'
           when (coalesce(p_total, 0) > 0 and coalesce(p_refunded, 0) >= p_total - 0.01)
                or lower(coalesce(p_financial, '')) = 'refunded' then 'reversed'
           when lower(coalesce(p_financial, '')) in ('paid', 'partially_paid', 'partially_refunded') then 'confirmed'
           else 'pending' end,
         case
           when p_cancelled_at is not null or lower(coalesce(p_financial, '')) = 'voided' then 'cancelled'
           when (coalesce(p_total, 0) > 0 and coalesce(p_refunded, 0) >= p_total - 0.01)
                or lower(coalesce(p_financial, '')) = 'refunded' then 'refunded_full'
         end;
$$;

-- Forward-only combination: pending < confirmed < reversed.
create or replace function public.fn_status_forward(p_old text, p_new text)
returns text language sql immutable as $$
  select case when p_old is null then p_new
              when array_position(array['pending','confirmed','reversed'], p_new)
                   > array_position(array['pending','confirmed','reversed'], p_old) then p_new
              else p_old end;
$$;

create or replace function public.fn_shop_has_scope(p_shop_id bigint, p_scope text)
returns boolean language sql stable set search_path = public as $$
  select coalesce((select p_scope = any (string_to_array(replace(s.granted_scopes, ' ', ''), ','))
                       or (p_scope like 'read\_%' and replace(p_scope, 'read_', 'write_') = any (string_to_array(replace(s.granted_scopes, ' ', ''), ',')))
                     from t_shop_install s where s.id = p_shop_id and s.uninstalled_at is null), false);
$$;

-- True when the host's own order for this pid is known (signed webhook or the just-in-time Admin API lookup).
create or replace function public.fn_host_order_verified(p_pid text, p_host_shop_id bigint)
returns boolean language sql stable set search_path = public as $$
  select exists (select 1 from t_host_order h where h.order_public_id = p_pid and h.shop_id = p_host_shop_id);
$$;

-- Applies one order event (orders/create, orders/paid, orders/cancelled, the reconcile job, or the claim's
-- just-in-time lookup) for the shop that sent it. p_order (normalised by _shared/orders.ts):
--   {id, pid, createdAt, currency, totalPrice, currentTotalPrice, financialStatus, cancelledAt,
--    discountCodes: [{code, amount}], sp: "<16 hex>"|null, refunds: [{id, amount, createdAt}] (reconcile only)}
-- (a) host side: t_host_order upsert and claims of this order marked verified;
-- (b) advertiser side: discount codes matched against codes this shop issued through Shoperks (t_redemption);
-- (c) advertiser side: the sp token of a serve whose brand is this shop (t_attributed_order).
create or replace function public.fn_order_apply(p_shop_domain text, p_order jsonb)
returns jsonb language plpgsql set search_path = public as $$
declare
  v_shop     record;
  v_oid      bigint;
  v_pid      text;
  v_created  timestamptz;
  v_cancel   timestamptz;
  v_fin      text;
  v_cur      text;
  v_total    numeric;
  v_refunded numeric;
  v_sp       text;
  v_dc       jsonb;
  v_code     record;
  v_red      record;
  v_st       record;
  v_new      boolean;
  v_verified int := 0;
  v_reds     int := 0;
  v_serve    record;
  v_window   int;
  v_match    text;
  v_attr     text;
begin
  select * into v_shop from t_shop_install where shop_domain = lower(p_shop_domain) and uninstalled_at is null;
  if not found then return jsonb_build_object('ignored', 'unknown_shop'); end if;

  v_oid := (p_order ->> 'id')::bigint;
  v_pid := nullif(p_order ->> 'pid', '');
  v_created := coalesce((p_order ->> 'createdAt')::timestamptz, now());
  v_cancel := nullif(p_order ->> 'cancelledAt', '')::timestamptz;
  v_fin := lower(nullif(p_order ->> 'financialStatus', ''));
  v_cur := upper(coalesce(nullif(p_order ->> 'currency', ''), v_shop.currency, 'XXX'));
  v_total := coalesce(nullif(p_order ->> 'totalPrice', '')::numeric, nullif(p_order ->> 'currentTotalPrice', '')::numeric, 0);
  v_sp := case when coalesce(p_order ->> 'sp', '') ~ '^[0-9a-f]{16}$' then p_order ->> 'sp' end;
  if v_oid is null or v_oid <= 0 then return jsonb_build_object('ignored', 'no_order_id'); end if;

  insert into t_order_refund (shop_id, refund_id, order_id, amount, created_at)
  select v_shop.id, (r ->> 'id')::bigint, v_oid, greatest(coalesce((r ->> 'amount')::numeric, 0), 0),
         coalesce((r ->> 'createdAt')::timestamptz, now())
    from jsonb_array_elements(case when jsonb_typeof(p_order -> 'refunds') = 'array' then p_order -> 'refunds' else '[]'::jsonb end) r
   where coalesce(r ->> 'id', '') ~ '^[0-9]+$'
  on conflict (shop_id, refund_id) do nothing;
  select coalesce(sum(amount), 0) into v_refunded from t_order_refund where shop_id = v_shop.id and order_id = v_oid;

  -- (a) host side
  if v_pid is not null then
    insert into t_host_order as h (shop_id, order_id, order_public_id, total_price, currency, financial_status,
                                   order_created_at, cancelled_at, refunded_amount)
    values (v_shop.id, v_oid, v_pid, v_total, v_cur, v_fin, v_created, v_cancel, v_refunded)
    on conflict (shop_id, order_id) do update
       set financial_status = case when excluded.financial_status in ('pending', 'authorized') and h.financial_status is not null
                                   then h.financial_status else coalesce(excluded.financial_status, h.financial_status) end,
           cancelled_at = coalesce(h.cancelled_at, excluded.cancelled_at),
           refunded_amount = excluded.refunded_amount,
           updated_at = now();
    update t_coupon_allocation set verified_at = now()
     where order_public_id = v_pid and host_shop_id = v_shop.id and verified_at is null;
    get diagnostics v_verified = row_count;
  end if;

  -- (b) advertiser side: Shoperks codes issued by this shop
  for v_dc in select x from jsonb_array_elements(case when jsonb_typeof(p_order -> 'discountCodes') = 'array'
                                                     then p_order -> 'discountCodes' else '[]'::jsonb end) x loop
    select ic.*, a.host_shop_id a_host into v_code
      from t_issued_code ic left join t_coupon_allocation a on a.id = ic.allocation_id
     where ic.code_norm = upper(btrim(coalesce(v_dc ->> 'code', ''))) and ic.advertiser_shop_id = v_shop.id;
    continue when not found;

    select * into v_red from t_redemption where issued_code_id = v_code.id;
    if found and v_red.order_id <> v_oid then continue; end if;   -- single-use code already redeemed on another order
    select * into v_st from fn_order_status(v_fin, v_cancel, coalesce(v_red.order_total, v_total), v_refunded);

    insert into t_redemption as r (issued_code_id, allocation_id, deal_id, advertiser_shop_id, host_shop_id, order_id,
                                   order_total, discount_amount, currency, refunded_amount, status, reverse_reason,
                                   order_created_at, confirmed_at, reversed_at)
    values (v_code.id, v_code.allocation_id, v_code.deal_id, v_shop.id, v_code.a_host, v_oid, v_total,
            greatest(coalesce(nullif(v_dc ->> 'amount', '')::numeric, 0), 0), v_cur, v_refunded, v_st.status, v_st.reason,
            v_created, case when v_st.status = 'confirmed' then now() end, case when v_st.status = 'reversed' then now() end)
    on conflict (issued_code_id) do update
       set status = fn_status_forward(r.status, excluded.status),
           reverse_reason = case when r.status = 'reversed' then r.reverse_reason
                                 when excluded.status = 'reversed' then excluded.reverse_reason else r.reverse_reason end,
           refunded_amount = excluded.refunded_amount,
           discount_amount = greatest(r.discount_amount, excluded.discount_amount),
           confirmed_at = coalesce(r.confirmed_at, case when excluded.status = 'confirmed' then now() end),
           reversed_at = coalesce(r.reversed_at, case when excluded.status = 'reversed' then now() end)
     where r.order_id = excluded.order_id
    returning (xmax = 0) into v_new;
    v_reds := v_reds + 1;

    if v_new then
      update t_issued_code set status = 'redeemed', redeemed_at = now() where id = v_code.id and status <> 'redeemed';
      insert into t_event_log (event_type, brand_id, deal_id, order_public_id, host_shop_id, metadata)
      select 'redemption', d.brand_id, d.id, a.order_public_id, v_code.a_host, jsonb_build_object('source', 'order_webhook')
        from t_partner_deal d left join t_coupon_allocation a on a.id = v_code.allocation_id where d.id = v_code.deal_id;
    end if;
    update t_coupon_allocation a
       set status = case when r.status = 'reversed' then 'reversed' else 'redeemed' end,
           redeemed_at = coalesce(a.redeemed_at, now())
      from t_redemption r
     where r.issued_code_id = v_code.id and a.id = r.allocation_id and a.status is distinct from
           (case when r.status = 'reversed' then 'reversed' else 'redeemed' end);
  end loop;

  -- (c) token attribution: a serve of this shop's brand, order within the lift window after the serve.
  v_window := coalesce((select (value ->> 'window_days')::int from t_targeting_config where key = 'lift'), 30);
  if v_sp is not null then
    select s.order_public_id pid, s.deal_id, s.arm, s.served_at into v_serve
      from t_offer_serve s join t_partner_deal d on d.id = s.deal_id join t_partner_brand b on b.id = d.brand_id
     where s.ref_token = v_sp and b.shop_id = v_shop.id
       and v_created >= s.served_at - interval '1 hour' and v_created <= s.served_at + make_interval(days => v_window);
    if found then
      v_match := case when exists (select 1 from t_redemption r where r.advertiser_shop_id = v_shop.id and r.order_id = v_oid
                                     and r.deal_id = v_serve.deal_id) then 'token_and_code' else 'token' end;
    end if;
  end if;
  if v_match is null then
    -- Code without token (the buyer typed the code later, or the landing URL lost the token).
    select a.order_public_id pid, r.deal_id, coalesce(s.arm, 'coupon') arm, coalesce(s.served_at, a.allocated_at) served_at
      into v_serve
      from t_redemption r join t_coupon_allocation a on a.id = r.allocation_id
      left join t_offer_serve s on s.order_public_id = a.order_public_id and s.deal_id = r.deal_id
     where r.advertiser_shop_id = v_shop.id and r.order_id = v_oid
       and v_created >= coalesce(s.served_at, a.allocated_at) - interval '1 hour'
     order by r.id limit 1;
    if found then v_match := 'code'; end if;
  end if;
  if v_match is not null then
    select * into v_red from t_attributed_order where advertiser_shop_id = v_shop.id and order_id = v_oid;
    if found and array_position(array['code','token','token_and_code'], v_match)
                 <= array_position(array['code','token','token_and_code'], v_red.matched_by) then
      -- keep the stronger (or equal) match already stored
      v_match := v_red.matched_by;
      select v_red.serve_pid pid, v_red.deal_id, v_red.arm, v_red.served_at into v_serve;
    end if;
    select * into v_st from fn_order_status(v_fin, v_cancel, coalesce(v_red.order_total, v_total), v_refunded);
    insert into t_attributed_order as t (advertiser_shop_id, order_id, serve_pid, deal_id, arm, matched_by, order_total,
                                         currency, status, reverse_reason, refunded_amount, order_created_at, served_at,
                                         confirmed_at, reversed_at)
    values (v_shop.id, v_oid, v_serve.pid, v_serve.deal_id, v_serve.arm, v_match, v_total, v_cur, v_st.status, v_st.reason,
            v_refunded, v_created, v_serve.served_at,
            case when v_st.status = 'confirmed' then now() end, case when v_st.status = 'reversed' then now() end)
    on conflict (advertiser_shop_id, order_id) do update
       set serve_pid = excluded.serve_pid, deal_id = excluded.deal_id, arm = excluded.arm,
           served_at = excluded.served_at, matched_by = excluded.matched_by,
           status = fn_status_forward(t.status, excluded.status),
           reverse_reason = case when t.status = 'reversed' then t.reverse_reason
                                 when excluded.status = 'reversed' then excluded.reverse_reason else t.reverse_reason end,
           refunded_amount = excluded.refunded_amount,
           confirmed_at = coalesce(t.confirmed_at, case when excluded.status = 'confirmed' then now() end),
           reversed_at = coalesce(t.reversed_at, case when excluded.status = 'reversed' then now() end),
           updated_at = now()
    returning t.matched_by into v_attr;
  end if;

  return jsonb_build_object('shopId', v_shop.id, 'hostOrder', v_pid is not null, 'verifiedClaims', v_verified,
                            'redemptions', v_reds, 'attributed', v_attr);
end $$;

-- refunds/create: records the refund once, then updates refund totals; a full refund reverses the
-- redemption and the attributed order (partial refunds only record the amount).
create or replace function public.fn_refund_apply(p_shop_domain text, p_order_id bigint, p_refund_id bigint,
                                                  p_amount numeric, p_created_at timestamptz default null)
returns jsonb language plpgsql set search_path = public as $$
declare v_shop record; v_refunded numeric; v_new boolean := false; v_rev int := 0; v_n int;
begin
  select * into v_shop from t_shop_install where shop_domain = lower(p_shop_domain) and uninstalled_at is null;
  if not found then return jsonb_build_object('ignored', 'unknown_shop'); end if;
  if p_order_id is null or p_refund_id is null then return jsonb_build_object('ignored', 'bad_refund'); end if;

  insert into t_order_refund (shop_id, refund_id, order_id, amount, created_at)
  values (v_shop.id, p_refund_id, p_order_id, greatest(coalesce(p_amount, 0), 0), coalesce(p_created_at, now()))
  on conflict (shop_id, refund_id) do nothing
  returning true into v_new;
  select coalesce(sum(amount), 0) into v_refunded from t_order_refund where shop_id = v_shop.id and order_id = p_order_id;

  update t_host_order set refunded_amount = v_refunded, updated_at = now() where shop_id = v_shop.id and order_id = p_order_id;

  update t_redemption r
     set refunded_amount = v_refunded,
         status = case when r.status <> 'reversed' and v_refunded >= r.order_total - 0.01 then 'reversed' else r.status end,
         reverse_reason = case when r.status <> 'reversed' and v_refunded >= r.order_total - 0.01 then 'refunded_full' else r.reverse_reason end,
         reversed_at = case when r.status <> 'reversed' and v_refunded >= r.order_total - 0.01 then now() else r.reversed_at end
   where r.advertiser_shop_id = v_shop.id and r.order_id = p_order_id;
  select count(*) into v_rev from t_redemption where advertiser_shop_id = v_shop.id and order_id = p_order_id and status = 'reversed';
  update t_coupon_allocation a set status = 'reversed'
    from t_redemption r
   where r.advertiser_shop_id = v_shop.id and r.order_id = p_order_id and r.status = 'reversed'
     and a.id = r.allocation_id and a.status <> 'reversed';

  update t_attributed_order t
     set refunded_amount = v_refunded,
         status = case when t.status <> 'reversed' and v_refunded >= t.order_total - 0.01 then 'reversed' else t.status end,
         reverse_reason = case when t.status <> 'reversed' and v_refunded >= t.order_total - 0.01 then 'refunded_full' else t.reverse_reason end,
         reversed_at = case when t.status <> 'reversed' and v_refunded >= t.order_total - 0.01 then now() else t.reversed_at end,
         updated_at = now()
   where t.advertiser_shop_id = v_shop.id and t.order_id = p_order_id;
  get diagnostics v_n = row_count;

  return jsonb_build_object('shopId', v_shop.id, 'newRefund', coalesce(v_new, false), 'refunded', v_refunded,
                            'reversedRedemptions', v_rev, 'attributed', v_n);
end $$;

-- Shops the hourly reconcile job reads (SCOPE.md 7.4): installed, can read orders, and either a host with
-- unverified claims in the last 48 h or an advertiser with Shoperks codes assigned in the last 31 days and
-- not yet redeemed. since = last cursor minus 10 minutes, never more than 48 h back (no read_all_orders).
create or replace function public.fn_reconcile_shops(p_limit int default 50)
returns table(shop_id bigint, shop_domain text, since timestamptz)
language sql stable set search_path = public as $$
  select s.id, s.shop_domain,
         greatest(coalesce(r.cursor_at - interval '10 minutes', now() - interval '48 hours'), now() - interval '48 hours')
    from t_shop_install s
    left join t_reconcile_state r on r.shop_id = s.id
   where s.uninstalled_at is null and fn_shop_has_scope(s.id, 'read_orders')
     and (exists (select 1 from t_coupon_allocation a
                   where a.host_shop_id = s.id and a.verified_at is null and a.allocated_at > now() - interval '48 hours')
          or exists (select 1 from t_issued_code ic
                      where ic.advertiser_shop_id = s.id and ic.status = 'assigned' and ic.assigned_at > now() - interval '31 days'))
   order by r.last_run_at nulls first, s.id
   limit p_limit;
$$;

create or replace function public.fn_reconcile_done(p_shop_id bigint, p_cursor timestamptz, p_error text default null)
returns void language sql set search_path = public as $$
  insert into t_reconcile_state as r (shop_id, cursor_at, last_run_at, last_error)
  values (p_shop_id, coalesce(p_cursor, now()), now(), left(p_error, 500))
  on conflict (shop_id) do update
     set cursor_at = case when p_error is null then coalesce(p_cursor, r.cursor_at) else r.cursor_at end,
         last_run_at = now(), last_error = left(p_error, 500);
$$;

-- ---------------------------------------------------------------------------------------------
-- 4. Lift counts (WP21 uses them; draft 016 unchanged)
-- ---------------------------------------------------------------------------------------------
-- Per-arm counts for one deal over serves in [p_from, p_to] (UTC days). Outcome window: 30 days after the
-- serve. Primary outcome uses token matches only, so both arms are measured the same way.
create or replace function public.fn_lift_counts(p_deal_id bigint, p_from date, p_to date)
returns table(arm text, serves bigint, orders_token bigint, orders_any bigint,
              gmv_token numeric, gmv_token_sq numeric, claims bigint)
language sql stable set search_path = public as $$
  with s as (
    select s.order_public_id, s.arm, s.served_at from t_offer_serve s
     where s.deal_id = p_deal_id
       and s.served_at >= (p_from::timestamp at time zone 'utc') and s.served_at < ((p_to + 1)::timestamp at time zone 'utc')
  ), o as (
    select a.serve_pid, a.matched_by, a.order_total from t_attributed_order a
     where a.deal_id = p_deal_id and a.status = 'confirmed'
  )
  select s.arm,
         count(distinct s.order_public_id),
         count(distinct o.serve_pid) filter (where o.matched_by in ('token','token_and_code')),
         count(distinct o.serve_pid),
         coalesce(sum(o.order_total) filter (where o.matched_by in ('token','token_and_code')), 0),
         coalesce(sum(o.order_total * o.order_total) filter (where o.matched_by in ('token','token_and_code')), 0),
         (select count(*) from t_coupon_allocation c where c.deal_id = p_deal_id
             and c.order_public_id in (select order_public_id from s s2 where s2.arm = s.arm))
    from s left join o on o.serve_pid = s.order_public_id
   group by s.arm;
$$;

-- Grants: service_role only.
do $$
declare f text;
begin
  foreach f in array array[
    'fn_record_serves_v2(text,bigint,bigint[],text[])', 'fn_lift_counts(bigint,date,date)',
    'fn_order_status(text,timestamptz,numeric,numeric)', 'fn_status_forward(text,text)',
    'fn_shop_has_scope(bigint,text)', 'fn_host_order_verified(text,bigint)', 'fn_order_apply(text,jsonb)',
    'fn_refund_apply(text,bigint,bigint,numeric,timestamptz)', 'fn_reconcile_shops(int)',
    'fn_reconcile_done(bigint,timestamptz,text)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

-- New dashboard numbers (filled by the WP11 rollup).
alter table public.t_daily_metrics
  add column if not exists shop_clicks        int not null default 0,
  add column if not exists attributed_orders  int not null default 0,
  add column if not exists reminders_sent     int not null default 0;

commit;

-- Outside the transaction: a new enum value cannot be used in the transaction that adds it.
alter type public.event_type add value if not exists 'shop_click';
