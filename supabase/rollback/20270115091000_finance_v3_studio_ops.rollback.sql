-- Rollback of 20270115091000_finance_v3_studio_ops.sql. Functions only: this migration creates no tables, so no data can be lost.
-- Apply rollbacks newest first: this one, then 20270115090000_finance_v3_studio_core.rollback.sql.
-- Executed in the test sandbox against PostgreSQL 16 by supabase/tests/finance_v3/run.sh.
begin;

do $$
declare r record;
begin
  for r in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where (n.nspname || '.' || p.proname) = any (array['finance_v3.alloc_json', 'finance_v3.apay_json', 'finance_v3.assert_currency', 'finance_v3.assert_key', 'finance_v3.assert_keys_allowed', 'finance_v3.assert_project', 'finance_v3.assignment_json', 'finance_v3.clamp_limit', 'finance_v3.clamp_offset', 'finance_v3.money_field', 'finance_v3.owner_json', 'finance_v3.owner_payable_balance', 'finance_v3.owner_posting', 'finance_v3.pf_json', 'finance_v3.post_owner_cash', 'finance_v3.project_financials', 'finance_v3.prot_json', 'finance_v3.reserve_json', 'finance_v3.work_json', 'public.fin3_allocate_project_funds', 'public.fin3_animator_statement', 'public.fin3_approve_animator_work', 'public.fin3_cancel_owner_payment', 'public.fin3_check_spend', 'public.fin3_execute_owner_payment', 'public.fin3_get_project_financials', 'public.fin3_get_protection_settings', 'public.fin3_list_allocations', 'public.fin3_list_animator_assignments', 'public.fin3_list_animator_obligations', 'public.fin3_list_owner_payments', 'public.fin3_list_project_financials', 'public.fin3_list_protection_events', 'public.fin3_list_reserves', 'public.fin3_move_reserve', 'public.fin3_owner_summary', 'public.fin3_pay_animator', 'public.fin3_record_owner_paid_expense', 'public.fin3_record_owner_payment', 'public.fin3_reject_animator_work', 'public.fin3_release_allocation', 'public.fin3_reserve_history', 'public.fin3_reverse_animator_payment', 'public.fin3_reverse_owner_payment', 'public.fin3_safe_to_spend', 'public.fin3_schedule_owner_payment', 'public.fin3_submit_animator_work', 'public.fin3_update_protection_settings', 'public.fin3_upsert_animator_assignment', 'public.fin3_upsert_project_finance', 'public.fin3_upsert_reserve', 'public.fin3_void_animator_work']) loop
    execute format('drop function if exists %s cascade', r.sig);
  end loop;
end $$;

delete from finance_v3.schema_version where version = '20270115091000';

commit;
