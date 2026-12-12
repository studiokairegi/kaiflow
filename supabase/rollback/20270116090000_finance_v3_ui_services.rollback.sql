-- Rollback of 20270116090000_finance_v3_ui_services.sql. Read services only; the one table holds UI mode preferences, not financial data.
-- Restores fin3_queue_invoice_email to its Phase 3 definition (no subject/message options) and removes the new functions.
-- Refuses when preferences exist unless: set finance_v3.rollback_discard_settings = 'yes'.
-- Apply rollbacks newest first (this one before 20270115091000).
-- Executed in the test sandbox against PostgreSQL 16 by supabase/tests/finance_v3/run.sh.
begin;

do $$
begin
  if to_regclass('finance_v3.ui_prefs') is not null and exists (select 1 from finance_v3.ui_prefs)
     and coalesce(current_setting('finance_v3.rollback_discard_settings', true), '') <> 'yes' then
    raise exception 'Rollback refused: finance_v3.ui_prefs holds users'' Simple/Accountant choices. Re-run with: set finance_v3.rollback_discard_settings = ''yes''.' using errcode = 'V3002';
  end if;
end $$;

create or replace function public.fin3_queue_invoice_email(p_org uuid, p_invoice uuid, p_recipient text default null, p_options jsonb default '{}'::jsonb)
returns jsonb
language plpgsql security definer
set search_path = pg_catalog, finance_v3
as $$
declare
  v_uid  uuid := finance_v3.assert_permission(p_org, 'finance.send_email');
  s      finance_v3.org_settings;
  r      finance_v3.receivables;
  c      finance_v3.contacts_v3;
  m      finance_v3.email_messages;
  v_to   text;
  v_view text;
  v_pay  text;
  v_days integer := coalesce((p_options ->> 'link_expires_days')::integer, 30);
begin
  s := finance_v3.assert_org_ready(p_org);
  perform finance_v3.lock_org(p_org);
  select * into r from finance_v3.receivables x where x.organization_id = p_org and x.id = p_invoice for update;
  if not found then raise exception 'Invoice not found.' using errcode = 'V3010'; end if;
  if r.status not in ('issued', 'partially_paid') then raise exception 'Only an issued invoice with a balance can be emailed.' using errcode = 'V3017'; end if;
  select * into c from finance_v3.contacts_v3 x where x.organization_id = p_org and x.id = r.client_id;
  v_to := lower(btrim(coalesce(p_recipient, c.email, '')));
  if not finance_v3.valid_email(v_to) then raise exception 'There is no valid recipient email address.' using errcode = 'V3018'; end if;
  select * into m from finance_v3.email_messages x where x.organization_id = p_org and x.idempotency_key =
    'fin3:email:invoice:' || r.id::text || ':' || r.revision::text || ':' || substr(encode(sha256(convert_to(v_to, 'UTF8')), 'hex'), 1, 8);
  if found then return finance_v3.email_json(m); end if;
  v_view := finance_v3.mint_link(p_org, r.id, 'view', v_days, v_uid);
  if coalesce((p_options ->> 'include_payment_link')::boolean, true) and r.currency = any (s.collect_currencies) then
    v_pay := finance_v3.mint_link(p_org, r.id, 'pay', v_days, v_uid);
  end if;
  m := finance_v3.queue_email(p_org, 'invoice', 'invoice', r.id, null, null, null, r.client_id, v_to,
    'fin3:email:invoice:' || r.id::text || ':' || r.revision::text || ':' || substr(encode(sha256(convert_to(v_to, 'UTF8')), 'hex'), 1, 8),
    finance_v3.invoice_email_payload(r, v_view, v_pay), v_uid, null, 'user');
  return finance_v3.email_json(m);
end;
$$;

do $$
declare r record;
begin
  for r in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where p.proname = 'fin3_queue_invoice_email' and n.nspname = 'public' loop
    execute format('revoke all on function %s from public, anon, service_role', r.sig);
    execute format('grant execute on function %s to authenticated', r.sig);
  end loop;
  for r in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where (n.nspname || '.' || p.proname) = any (array['finance_v3.email_edit_options', 'finance_v3.rpt_ccy', 'finance_v3.rpt_missing_fx', 'finance_v3.rpt_section', 'finance_v3.rpt_totals', 'public.fin3_explain_safe_to_spend', 'public.fin3_get_ui_prefs', 'public.fin3_list_audit', 'public.fin3_list_entries', 'public.fin3_list_receipts', 'public.fin3_overview', 'public.fin3_preview_invoice_email', 'public.fin3_report_balance_sheet', 'public.fin3_report_cash_flow', 'public.fin3_report_general_ledger', 'public.fin3_report_profit_loss', 'public.fin3_report_tax_summary', 'public.fin3_set_ui_prefs']) loop
    execute format('drop function if exists %s cascade', r.sig);
  end loop;
end $$;

drop table if exists finance_v3.ui_prefs cascade;
delete from finance_v3.schema_version where version = '20270116090000';

commit;
