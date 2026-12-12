-- Dumps the REAL outputs of every function the Finance V3 screens call, from the data the Phase 5 suite builds (org 'p5').
-- Used to generate src/finance-v3/ui/__tests__/fixtures.json so the UI tests run against true response shapes.
-- Usage (database kept by FIN3_KEEP_DB=1 run.sh):  psql -At -d <db> -f dump_ui_fixtures.sql > fixtures.json
\set QUIET on
select fin3_t.as_user(fin3_t.uid('p5','master'))\gset
select jsonb_pretty(jsonb_build_object(
  'fin3_get_ui_prefs', public.fin3_get_ui_prefs(o.id), 'fin3_set_ui_prefs', jsonb_build_object('mode','accountant','is_default',false),
  'fin3_my_permissions', public.fin3_my_permissions(o.id),
  'fin3_overview', public.fin3_overview(o.id), 'fin3_explain_safe_to_spend', public.fin3_explain_safe_to_spend(o.id),
  'fin3_list_invoices', public.fin3_list_invoices(o.id), 'fin3_get_invoice', public.fin3_get_invoice(o.id, i.id),
  'fin3_list_invoice_communications', public.fin3_list_invoice_communications(o.id, i.id),
  'fin3_preview_invoice_email', public.fin3_preview_invoice_email(o.id, i.id),
  'fin3_list_receipts', public.fin3_list_receipts(o.id), 'fin3_list_payments', public.fin3_list_payments(o.id), 'fin3_list_refunds', public.fin3_list_refunds(o.id),
  'fin3_get_intent_for_invoice', coalesce(public.fin3_get_intent_for_invoice(o.id, i.id), '[]'::jsonb),
  'fin3_list_bills', public.fin3_list_bills(o.id), 'fin3_list_expenses', public.fin3_list_expenses(o.id), 'fin3_list_expense_categories', public.fin3_list_expense_categories(o.id),
  'fin3_list_emails', public.fin3_list_emails(o.id), 'fin3_get_org_settings', public.fin3_get_org_settings(o.id),
  'fin3_list_accounts', public.fin3_list_accounts(o.id), 'fin3_trial_balance', public.fin3_trial_balance(o.id),
  'fin3_report_profit_loss', public.fin3_report_profit_loss(o.id, current_date - 60, current_date), 'fin3_report_balance_sheet', public.fin3_report_balance_sheet(o.id),
  'fin3_report_cash_flow', public.fin3_report_cash_flow(o.id, current_date - 60, current_date), 'fin3_report_general_ledger', public.fin3_report_general_ledger(o.id, b.id),
  'fin3_report_tax_summary', public.fin3_report_tax_summary(o.id, current_date - 60, current_date),
  'fin3_list_entries', public.fin3_list_entries(o.id), 'fin3_list_audit', public.fin3_list_audit(o.id),
  'fin3_receivables_aging', public.fin3_receivables_aging(o.id), 'fin3_payables_aging', public.fin3_payables_aging(o.id),
  'fin3_list_reserves', public.fin3_list_reserves(o.id), 'fin3_list_bank_accounts', public.fin3_list_bank_accounts(o.id),
  'fin3_list_contacts', public.fin3_list_contacts(o.id), 'fin3_list_animator_assignments', public.fin3_list_animator_assignments(o.id),
  'fin3_list_animator_obligations', public.fin3_list_animator_obligations(o.id), 'fin3_list_project_financials', public.fin3_list_project_financials(o.id),
  -- Phase 6
  'fin3_dashboard', public.fin3_dashboard(o.id), 'fin3_list_notifications', public.fin3_list_notifications(o.id), 'fin3_notification_counts', public.fin3_notification_counts(o.id),
  'fin3_get_alert_settings', public.fin3_get_alert_settings(o.id), 'fin3_scheduler_status', public.fin3_scheduler_status(o.id), 'fin3_report_integrity', public.fin3_report_integrity(o.id),
  'fin3_mark_notifications_read', public.fin3_notification_counts(o.id), 'fin3_set_alert_settings', public.fin3_get_alert_settings(o.id),
  'fin3_report_invoice_status', public.fin3_report_invoice_status(o.id, current_date - 60, current_date), 'fin3_report_payment_history', public.fin3_report_payment_history(o.id, current_date - 60, current_date),
  'fin3_report_animator_obligations', public.fin3_report_animator_obligations(o.id), 'fin3_report_reserves', public.fin3_report_reserves(o.id),
  'fin3_export_rows', public.fin3_export_rows(o.id, 'invoices', null, null, null)
)) from (select md5('fin3:p5:org')::uuid as id) o,
     lateral (select id from finance_v3.receivables where organization_id = o.id and status in ('issued','partially_paid') order by created_at limit 1) i,
     lateral (select id from finance_v3.accounts where organization_id = o.id and code = '1010') b;
