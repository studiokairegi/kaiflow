-- Rollback of 20270114093000_finance_v3_messages.sql. Refuses to run when it would destroy data (checked table by table); otherwise drops this migration's objects.
-- Apply rollbacks in reverse order (newest first). NOT EXECUTED in the authoring sandbox (no PostgreSQL available).
begin;

do $$
begin
  if to_regclass('finance_v3.email_messages') is not null and exists (select 1 from finance_v3.email_messages) then
    raise exception 'Rollback refused: finance_v3.email_messages contains rows. Export and clear it deliberately first.' using errcode = 'V3002';
  end if;
  if to_regclass('finance_v3.email_attempts') is not null and exists (select 1 from finance_v3.email_attempts) then
    raise exception 'Rollback refused: finance_v3.email_attempts contains rows. Export and clear it deliberately first.' using errcode = 'V3002';
  end if;
  if to_regclass('finance_v3.email_events') is not null and exists (select 1 from finance_v3.email_events) then
    raise exception 'Rollback refused: finance_v3.email_events contains rows. Export and clear it deliberately first.' using errcode = 'V3002';
  end if;
end $$;

do $$
declare r record;
begin
  for r in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where (n.nspname || '.' || p.proname) = any (array['finance_v3.email_json', 'finance_v3.invoice_email_payload', 'finance_v3.mint_link', 'finance_v3.queue_email', 'finance_v3.queue_receipt_email', 'finance_v3.queue_refund_email', 'finance_v3.tg_guard_email_attempts', 'finance_v3.tg_guard_email_events', 'finance_v3.tg_guard_email_messages', 'finance_v3.valid_email', 'public.fin3_issue_and_send_invoice', 'public.fin3_list_emails', 'public.fin3_list_invoice_communications', 'public.fin3_queue_invoice_email', 'public.fin3_queue_invoice_reminder', 'public.fin3_queue_invoice_update', 'public.fin3_queue_overdue_notice', 'public.fin3_queue_receipt_email', 'public.fin3_resend_email', 'public.fin3_retry_email', 'public.fin3svc_apply_email_event', 'public.fin3svc_claim_emails', 'public.fin3svc_expire_unknown_emails', 'public.fin3svc_finish_attempt', 'public.fin3svc_get_email', 'public.fin3svc_list_unapplied_email_events', 'public.fin3svc_mark_email_event_error', 'public.fin3svc_record_email_event', 'public.fin3svc_save_rendered']) loop
    execute format('drop function if exists %s cascade', r.sig);
  end loop;
end $$;

drop table if exists finance_v3.email_events cascade;
drop table if exists finance_v3.email_attempts cascade;
drop table if exists finance_v3.email_messages cascade;
delete from finance_v3.schema_version where version = '20270114093000';

commit;
