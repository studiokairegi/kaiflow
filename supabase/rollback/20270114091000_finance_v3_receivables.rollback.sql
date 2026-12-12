-- Rollback of 20270114091000_finance_v3_receivables.sql. Refuses to run when it would destroy data (checked table by table); otherwise drops this migration's objects.
-- Apply rollbacks in reverse order (newest first). NOT EXECUTED in the authoring sandbox (no PostgreSQL available).
begin;

do $$
begin
  if to_regclass('finance_v3.receivables') is not null and exists (select 1 from finance_v3.receivables) then
    raise exception 'Rollback refused: finance_v3.receivables contains rows. Export and clear it deliberately first.' using errcode = 'V3002';
  end if;
  if to_regclass('finance_v3.receivable_lines') is not null and exists (select 1 from finance_v3.receivable_lines) then
    raise exception 'Rollback refused: finance_v3.receivable_lines contains rows. Export and clear it deliberately first.' using errcode = 'V3002';
  end if;
  if to_regclass('finance_v3.receivable_credits') is not null and exists (select 1 from finance_v3.receivable_credits) then
    raise exception 'Rollback refused: finance_v3.receivable_credits contains rows. Export and clear it deliberately first.' using errcode = 'V3002';
  end if;
end $$;

do $$
declare r record;
begin
  for r in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where (n.nspname || '.' || p.proname) = any (array['finance_v3.invoice_json', 'finance_v3.issue_invoice_internal', 'finance_v3.tg_guard_receivable_lines', 'finance_v3.tg_guard_receivables', 'public.fin3_approve_invoice', 'public.fin3_credit_invoice', 'public.fin3_discard_invoice_draft', 'public.fin3_get_invoice', 'public.fin3_issue_invoice', 'public.fin3_list_invoices', 'public.fin3_receivables_aging', 'public.fin3_return_invoice_to_draft', 'public.fin3_save_invoice_draft', 'public.fin3_void_invoice']) loop
    execute format('drop function if exists %s cascade', r.sig);
  end loop;
end $$;

drop table if exists finance_v3.receivable_credits cascade;
drop table if exists finance_v3.receivable_lines cascade;
drop table if exists finance_v3.receivables cascade;
update finance_v3.event_kinds set is_enabled = false where kind in ('invoice_issued', 'bill_approved', 'bill_payment', 'expense_paid', 'bank_transfer') and not exists (select 1 from finance_v3.events e where e.kind = event_kinds.kind);
delete from finance_v3.event_kinds where kind in ('credit_note', 'provider_fee') and not exists (select 1 from finance_v3.events e where e.kind = event_kinds.kind);
delete from finance_v3.schema_version where version = '20270114091000';

commit;
