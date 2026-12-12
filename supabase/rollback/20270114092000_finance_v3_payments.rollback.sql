-- Rollback of 20270114092000_finance_v3_payments.sql. Refuses to run when it would destroy data (checked table by table); otherwise drops this migration's objects.
-- Apply rollbacks in reverse order (newest first). NOT EXECUTED in the authoring sandbox (no PostgreSQL available).
begin;

do $$
begin
  if to_regclass('finance_v3.payments') is not null and exists (select 1 from finance_v3.payments) then
    raise exception 'Rollback refused: finance_v3.payments contains rows. Export and clear it deliberately first.' using errcode = 'V3002';
  end if;
  if to_regclass('finance_v3.receipts') is not null and exists (select 1 from finance_v3.receipts) then
    raise exception 'Rollback refused: finance_v3.receipts contains rows. Export and clear it deliberately first.' using errcode = 'V3002';
  end if;
  if to_regclass('finance_v3.refunds') is not null and exists (select 1 from finance_v3.refunds) then
    raise exception 'Rollback refused: finance_v3.refunds contains rows. Export and clear it deliberately first.' using errcode = 'V3002';
  end if;
  if to_regclass('finance_v3.public_links') is not null and exists (select 1 from finance_v3.public_links) then
    raise exception 'Rollback refused: finance_v3.public_links contains rows. Export and clear it deliberately first.' using errcode = 'V3002';
  end if;
  if to_regclass('finance_v3.payment_intents') is not null and exists (select 1 from finance_v3.payment_intents) then
    raise exception 'Rollback refused: finance_v3.payment_intents contains rows. Export and clear it deliberately first.' using errcode = 'V3002';
  end if;
  if to_regclass('finance_v3.provider_events') is not null and exists (select 1 from finance_v3.provider_events) then
    raise exception 'Rollback refused: finance_v3.provider_events contains rows. Export and clear it deliberately first.' using errcode = 'V3002';
  end if;
end $$;

do $$
declare r record;
begin
  for r in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where (n.nspname || '.' || p.proname) = any (array['finance_v3.finalize_refund', 'finance_v3.new_payment_reference', 'finance_v3.payment_json', 'finance_v3.recompute_receivable', 'finance_v3.record_payment_core', 'finance_v3.refund_json', 'finance_v3.settle_intent', 'finance_v3.tg_guard_payments', 'finance_v3.tg_guard_provider_events', 'finance_v3.tg_guard_receipts', 'finance_v3.try_queue_receipt_email', 'public.fin3_approve_refund', 'public.fin3_create_payment_link', 'public.fin3_get_intent_for_invoice', 'public.fin3_get_receipt', 'public.fin3_list_payments', 'public.fin3_list_provider_events', 'public.fin3_list_refunds', 'public.fin3_record_manual_payment', 'public.fin3_record_refund', 'public.fin3_reject_manual_payment', 'public.fin3_reject_refund', 'public.fin3_request_refund', 'public.fin3_retry_intent_posting', 'public.fin3_reverse_payment', 'public.fin3_revoke_links', 'public.fin3_verify_manual_payment', 'public.fin3svc_apply_payment_status', 'public.fin3svc_apply_refund_event', 'public.fin3svc_finish_provider_event', 'public.fin3svc_get_intent', 'public.fin3svc_intent_initialized', 'public.fin3svc_prepare_intent', 'public.fin3svc_record_provider_event', 'public.fin3svc_resolve_link', 'public.fin3svc_settle_payment']) loop
    execute format('drop function if exists %s cascade', r.sig);
  end loop;
end $$;

drop table if exists finance_v3.provider_events cascade;
drop table if exists finance_v3.payment_intents cascade;
drop table if exists finance_v3.public_links cascade;
drop table if exists finance_v3.refunds cascade;
drop table if exists finance_v3.receipts cascade;
drop table if exists finance_v3.payments cascade;
delete from finance_v3.schema_version where version = '20270114092000';

commit;
