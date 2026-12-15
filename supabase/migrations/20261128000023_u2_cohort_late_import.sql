-- Shoperks v2 Update 2 migration 023: void codes that finish importing after their cohort closed.
-- Applies after 001..022. Not applied anywhere yet. Additive (replaces one function body); re-applying is a no-op.
--
-- Found on staging 2026-12-15 (docs/v2/STAGING_CHECKS_U2_FINAL.md part 2): a refill batch was still importing when its
-- cohort's window ended. fn_void_stale_codes rightly skips codes of a running import, but fn_cohort_tick only visited
-- cohorts still 'creating' or 'live', so once the import finished the code stayed 'available' in a 'closed' cohort:
-- never issued (claims take only current-cohort codes) but never voided, so never deleted on Shopify either, leaving a
-- valid unused code on the brand's discount until it expired. The tick now also sweeps closed and void cohorts that
-- still hold available or pending codes; fn_void_stale_codes already voids those (status in closed, void), and the
-- code_pool job's delete step then removes them on Shopify by id.

begin;

create or replace function public.fn_cohort_tick()
returns table(closed int, voided int) language plpgsql set search_path = public as $$
declare v_closed int := 0; v_void int := 0; v_d bigint; v_n int;
begin
  for v_d in select distinct c.deal_id from t_discount_cohort c join t_partner_deal d on d.id = c.deal_id
              where c.status in ('creating', 'live') and (c.serve_until <= now() or d.status = 'ended') loop
    update t_discount_cohort c set status = case when c.shopify_discount_gid is null then 'void' else 'closed' end,
                                   closed_at = now()
      from t_partner_deal d
     where d.id = c.deal_id and c.deal_id = v_d and c.status in ('creating', 'live')
       and (c.serve_until <= now() or d.status = 'ended');
    get diagnostics v_n = row_count;
    v_closed := v_closed + v_n;
    v_void := v_void + fn_void_stale_codes(v_d);
  end loop;
  -- 023: codes that became available (import finished) after their cohort closed.
  for v_d in select distinct c.deal_id from t_discount_cohort c join t_issued_code ic on ic.cohort_id = c.id
              where c.status in ('closed', 'void') and ic.status in ('available', 'pending_import') loop
    v_void := v_void + fn_void_stale_codes(v_d);
  end loop;
  return query select v_closed, v_void;
end $$;

revoke all on function public.fn_cohort_tick() from public, anon, authenticated;
grant execute on function public.fn_cohort_tick() to service_role;

commit;
