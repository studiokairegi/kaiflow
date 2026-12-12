-- Rollback of 20270114094000_finance_v3_purchases_banking.sql. Refuses to run when it would destroy data (checked table by table); otherwise drops this migration's objects.
-- Apply rollbacks in reverse order (newest first). NOT EXECUTED in the authoring sandbox (no PostgreSQL available).
begin;

do $$
begin
  if to_regclass('finance_v3.bank_accounts') is not null and exists (select 1 from finance_v3.bank_accounts) then
    raise exception 'Rollback refused: finance_v3.bank_accounts contains rows. Export and clear it deliberately first.' using errcode = 'V3002';
  end if;
  if to_regclass('finance_v3.reconciliations') is not null and exists (select 1 from finance_v3.reconciliations) then
    raise exception 'Rollback refused: finance_v3.reconciliations contains rows. Export and clear it deliberately first.' using errcode = 'V3002';
  end if;
  if to_regclass('finance_v3.reconciliation_lines') is not null and exists (select 1 from finance_v3.reconciliation_lines) then
    raise exception 'Rollback refused: finance_v3.reconciliation_lines contains rows. Export and clear it deliberately first.' using errcode = 'V3002';
  end if;
  if to_regclass('finance_v3.payables') is not null and exists (select 1 from finance_v3.payables) then
    raise exception 'Rollback refused: finance_v3.payables contains rows. Export and clear it deliberately first.' using errcode = 'V3002';
  end if;
  if to_regclass('finance_v3.payable_lines') is not null and exists (select 1 from finance_v3.payable_lines) then
    raise exception 'Rollback refused: finance_v3.payable_lines contains rows. Export and clear it deliberately first.' using errcode = 'V3002';
  end if;
  if to_regclass('finance_v3.payable_payments') is not null and exists (select 1 from finance_v3.payable_payments) then
    raise exception 'Rollback refused: finance_v3.payable_payments contains rows. Export and clear it deliberately first.' using errcode = 'V3002';
  end if;
  if to_regclass('finance_v3.expense_categories') is not null and exists (select 1 from finance_v3.expense_categories) then
    raise exception 'Rollback refused: finance_v3.expense_categories contains rows. Export and clear it deliberately first.' using errcode = 'V3002';
  end if;
  if to_regclass('finance_v3.expense_records') is not null and exists (select 1 from finance_v3.expense_records) then
    raise exception 'Rollback refused: finance_v3.expense_records contains rows. Export and clear it deliberately first.' using errcode = 'V3002';
  end if;
  if to_regclass('finance_v3.expense_attachments') is not null and exists (select 1 from finance_v3.expense_attachments) then
    raise exception 'Rollback refused: finance_v3.expense_attachments contains rows. Export and clear it deliberately first.' using errcode = 'V3002';
  end if;
end $$;

do $$
declare r record;
begin
  for r in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where (n.nspname || '.' || p.proname) = any (array['finance_v3.account_native_balance', 'finance_v3.assert_cash_account', 'finance_v3.bank_json', 'finance_v3.bill_json', 'finance_v3.ensure_fx_clearing', 'finance_v3.expense_json', 'finance_v3.tg_guard_payable_lines', 'finance_v3.tg_guard_payables', 'finance_v3.tg_guard_reconciliation_lines', 'finance_v3.tg_guard_reconciliations', 'finance_v3.tg_no_delete_money', 'public.fin3_add_expense_attachment', 'public.fin3_approve_bill', 'public.fin3_bank_balances', 'public.fin3_complete_reconciliation', 'public.fin3_get_bill', 'public.fin3_init_expense_categories', 'public.fin3_list_bank_accounts', 'public.fin3_list_bills', 'public.fin3_list_expense_categories', 'public.fin3_list_expenses', 'public.fin3_pay_bill', 'public.fin3_payables_aging', 'public.fin3_post_transfer', 'public.fin3_reconciliation_candidates', 'public.fin3_reconciliation_summary', 'public.fin3_record_expense', 'public.fin3_reverse_bill_payment', 'public.fin3_save_bill_draft', 'public.fin3_set_reconciliation_matches', 'public.fin3_start_reconciliation', 'public.fin3_upsert_bank_account', 'public.fin3_upsert_expense_category', 'public.fin3_void_bill', 'public.fin3_void_expense']) loop
    execute format('drop function if exists %s cascade', r.sig);
  end loop;
end $$;

drop table if exists finance_v3.expense_attachments cascade;
drop table if exists finance_v3.expense_records cascade;
drop table if exists finance_v3.expense_categories cascade;
drop table if exists finance_v3.payable_payments cascade;
drop table if exists finance_v3.payable_lines cascade;
drop table if exists finance_v3.payables cascade;
drop table if exists finance_v3.reconciliation_lines cascade;
drop table if exists finance_v3.reconciliations cascade;
drop table if exists finance_v3.bank_accounts cascade;
delete from finance_v3.schema_version where version = '20270114094000';

commit;
