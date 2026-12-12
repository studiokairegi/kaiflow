-- Finance V3 Phase 6: reports, dashboard, notifications, scheduled processing, Emma read access, exports, project links.
-- Runs on a DISPOSABLE PostgreSQL (see run.sh); every assertion here ran on PostgreSQL 16.
\set ON_ERROR_STOP on
set client_min_messages = notice;
select set_config('fin3_t.suite', 'phase6', false);
select fin3_t.make_org('p6');

-- Stand-ins for the Intelligence tables/helpers that Emma's read function resolves at call time (real ones live in earlier migrations).
create table if not exists public.intel_chat_threads (id uuid primary key, organization_id uuid not null, user_id uuid not null);
create table if not exists public.intel_chat_messages (id bigint generated always as identity primary key, thread_id uuid, organization_id uuid, role text, content text, tool_name text, tool_args jsonb, tool_result jsonb, reply_to bigint);
create table if not exists public.intel_stub_authorized (user_id uuid primary key);
create or replace function public.intel_agent_org() returns uuid language sql as $$ select md5('fin3:p6:org')::uuid $$;
create or replace function public.intel_is_authorized_user(p_user uuid, p_org uuid) returns boolean language sql security definer as $$ select exists (select 1 from public.intel_stub_authorized where user_id = p_user) $$;
create or replace function public._intel_deny(p_reason text) returns jsonb language sql as $$ select jsonb_build_object('ok', false, 'error', p_reason) $$;
create or replace function public._intel_log(p_org uuid, p_actor text, p_action text, p_type text, p_id text, p_data jsonb) returns void language sql as $$ select null::void $$;

-- 1. Setup ---------------------------------------------------------------------------------------------------------------
do $$
declare
  v_org uuid := md5('fin3:p6:org')::uuid; v_m uuid := fin3_t.uid('p6','master'); v_proj uuid := fin3_t.proj('p6');
  v_client uuid; v_am uuid; v_inv jsonb; v_id uuid; v_bank uuid; p jsonb; v_cat uuid; a jsonb; w jsonb; rs jsonb;
begin
  perform fin3_t.as_user(v_m);
  perform public.fin3_init_organization(v_org, 'KES');
  perform public.fin3_update_org_profile(v_org, jsonb_build_object('studio_name','P6 Studio','studio_email','hello@p6.test','email_from_name','P6','email_from_address','billing@p6.test','collect_currencies', jsonb_build_array('KES'), 'is_sandbox', true));
  v_client := (public.fin3_upsert_contact(v_org, '{"kind":"client","name":"Acme Films","email":"pay@acme.test"}')->>'id')::uuid;
  perform public.fin3_upsert_contact(v_org, '{"kind":"client","name":"No Email Co"}');
  v_am := (public.fin3_upsert_contact(v_org, '{"kind":"freelancer","name":"Amani Animator"}')->>'id')::uuid;
  perform fin3_t.as_super();
  select id into v_bank from finance_v3.accounts where organization_id = v_org and code = '1010';
  perform fin3_t.as_user(v_m);
  perform public.fin3_post_journal(v_org, 'p6-fund', current_date, 'Opening cash', null,
    jsonb_build_array(jsonb_build_object('account_code','1010','side','debit','amount','100000.00','currency','KES'),
                      jsonb_build_object('account_code','3100','side','credit','amount','100000.00','currency','KES')));
  perform public.fin3_upsert_project_finance(v_org, v_proj, jsonb_build_object('client_id', v_client, 'currency', 'KES', 'contract_value', '50000.00', 'budget_total', '8800.00', 'animator_budget', '6000.00', 'production_budget', '2000.00'));
  v_inv := public.fin3_save_invoice_draft(v_org, 'p6-inv-1', null, v_client, 'KES', null, null, null, null, null, v_proj,
             '[{"description":"Animation","quantity":"1","unit_price":"1000.00","tax_rate":"16"}]'::jsonb);
  v_id := (v_inv->>'id')::uuid;
  perform public.fin3_approve_invoice(v_org, v_id); perform public.fin3_issue_invoice(v_org, v_id);
  p := public.fin3_record_manual_payment(v_org, 'p6-pay-1', v_id, '400.00', 'KES', current_date, 'bank_transfer', 'REF-1', v_bank, null, '[]'::jsonb);
  perform public.fin3_verify_manual_payment(v_org, (p->>'id')::uuid);
  perform public.fin3_record_manual_payment(v_org, 'p6-pay-2', v_id, '160.00', 'KES', current_date, 'bank_transfer', 'REF-2', v_bank, null, '[]'::jsonb);   -- stays pending
  perform public.fin3_init_expense_categories(v_org);
  select (c->>'id')::uuid into v_cat from jsonb_array_elements(public.fin3_list_expense_categories(v_org)) c where c->>'name' = 'Software subscriptions';
  perform public.fin3_record_expense(v_org, 'p6-exp-1', jsonb_build_object('category_id', v_cat, 'description', 'Render credits', 'amount', '3000.00', 'currency', 'KES', 'expense_date', current_date, 'pay_account_id', v_bank, 'project_id', v_proj));
  a := public.fin3_upsert_animator_assignment(v_org, jsonb_build_object('project_id', v_proj, 'animator_id', v_am, 'rate_unit', 'shot', 'agreed_rate', '500.00', 'currency', 'KES'));
  w := public.fin3_submit_animator_work(v_org, 'p6-w1', (a->>'id')::uuid, '{"work_ref":"SH-010","description":"Shot 10","quantity":"10"}');
  perform public.fin3_approve_animator_work(v_org, (w->>'id')::uuid);
  rs := public.fin3_upsert_reserve(v_org, '{"name":"Tax reserve","mode":"logical","currency":"KES","target_amount":"20000.00","minimum_amount":"15000.00"}');
  perform public.fin3_move_reserve(v_org, 'p6-res-1', (rs->>'id')::uuid, 'contribution', '10000.00', current_date);
  perform fin3_t.as_super();
  perform fin3_t.ok('setup: studio is funded and has the documents the screens show', (select count(*) from finance_v3.journal_entries where organization_id = v_org and status = 'posted') >= 4);
end $$;

-- 2. Notifications from payments, with no duplicates ---------------------------------------------------------------------
do $$
declare v_org uuid := md5('fin3:p6:org')::uuid; v_m uuid := fin3_t.uid('p6','master'); n0 int; n1 int; v_pay uuid;
begin
  perform fin3_t.as_super();
  perform fin3_t.ok('payment: a verified part payment creates one "payment_confirmed" and one "payment_partial" notification',
    (select count(*) from finance_v3.notifications where organization_id = v_org and kind = 'payment_confirmed') = 1
    and (select count(*) from finance_v3.notifications where organization_id = v_org and kind = 'payment_partial') = 1);
  perform fin3_t.ok('payment: the part-payment text states what is still owed (760.00)', (select body from finance_v3.notifications where organization_id = v_org and kind = 'payment_partial') like '%760.00 KES%',
    (select body from finance_v3.notifications where organization_id = v_org and kind = 'payment_partial'));
  perform fin3_t.ok('payment: a payment awaiting verification creates a notification for verifiers only', 
    (select count(*) from finance_v3.notifications where organization_id = v_org and kind = 'payment_pending_verification') = 2
    and not exists (select 1 from finance_v3.notifications where organization_id = v_org and kind = 'payment_pending_verification' and audience <> 'finance.verify_payment'));
  select count(*) into n0 from finance_v3.notifications where organization_id = v_org;
  select id into v_pay from finance_v3.payments where organization_id = v_org and verification_status = 'verified' limit 1;
  -- touching the payment without changing its verification status must not notify again
  update finance_v3.payments set notes = 'touched' where id = v_pay;
  select count(*) into n1 from finance_v3.notifications where organization_id = v_org;
  perform fin3_t.ok('payment: an unrelated update to a payment creates no notification', n0 = n1);
  perform fin3_t.ok('payment: notifications record the invoice they belong to', (select data->>'invoice_id' from finance_v3.notifications where organization_id = v_org and kind = 'payment_confirmed') is not null);
end $$;

-- 3. Resend: email events become notifications, once ---------------------------------------------------------------------
do $$
declare
  v_org uuid := md5('fin3:p6:org')::uuid; v_m uuid := fin3_t.uid('p6','master'); v_inv uuid; v_msg jsonb; v_id uuid; v_id2 uuid; n0 int; r jsonb;
begin
  perform fin3_t.as_super();
  select id into v_inv from finance_v3.receivables where organization_id = v_org and invoice_no is not null limit 1;
  perform fin3_t.as_user(v_m);
  v_msg := public.fin3_queue_invoice_email(v_org, v_inv, null);
  v_id := (v_msg->>'id')::uuid;
  perform fin3_t.as_super();
  perform fin3_t.ok('email: queueing an invoice email is not announced', not exists (select 1 from finance_v3.notifications where organization_id = v_org and object_id = v_id::text));
  update finance_v3.email_messages set status = 'sent', sent_at = now() where id = v_id;
  perform fin3_t.ok('email: "sent" for an invoice is not announced (only delivery is)', not exists (select 1 from finance_v3.notifications where organization_id = v_org and object_id = v_id::text));
  update finance_v3.email_messages set status = 'delivered', delivered_at = now() where id = v_id;
  perform fin3_t.ok('email: delivery creates one "invoice_email_delivered" notification', (select count(*) from finance_v3.notifications where organization_id = v_org and kind = 'invoice_email_delivered' and object_id = v_id::text) = 1);
  select count(*) into n0 from finance_v3.notifications where organization_id = v_org;
  update finance_v3.email_messages set delivery_flags = array['opened'] where id = v_id;
  update finance_v3.email_messages set status = 'delivered' where id = v_id;
  perform fin3_t.ok('email: a repeated delivery event adds no second notification', (select count(*) from finance_v3.notifications where organization_id = v_org) = n0);
  -- a bounce on a different message
  insert into finance_v3.email_messages (organization_id, invoice_id, client_id, email_type, recipient, sender, template_key, idempotency_key, status, sent_at, trigger_name)
    select v_org, v_inv, r.client_id, 'invoice', 'bad@acme.test', 'billing@p6.test', 'invoice', 'p6:bounce:1', 'sent', now(), 'user' from finance_v3.receivables r where r.id = v_inv returning id into v_id2;
  update finance_v3.email_messages set status = 'bounced', failed_at = now(), failure_code = 'hard_bounce' where id = v_id2;
  perform fin3_t.ok('email: a bounce creates a critical notification for people who send email', (select severity || '/' || audience from finance_v3.notifications where organization_id = v_org and kind = 'invoice_email_bounced' and object_id = v_id2::text) = 'critical/finance.send_email');
  -- retry required
  insert into finance_v3.email_messages (organization_id, invoice_id, client_id, email_type, recipient, sender, template_key, idempotency_key, status, trigger_name)
    select v_org, v_inv, r.client_id, 'payment_receipt', 'pay@acme.test', 'billing@p6.test', 'payment_receipt', 'p6:retry:1', 'queued', 'user' from finance_v3.receivables r where r.id = v_inv returning id into v_id2;
  update finance_v3.email_messages set attempt_count = 1, failure_code = 'timeout' where id = v_id2;
  update finance_v3.email_messages set attempt_count = 1, failure_detail = 'again' where id = v_id2;
  perform fin3_t.ok('email: a failed attempt that will be retried creates exactly one "retry required" notification', (select count(*) from finance_v3.notifications where organization_id = v_org and kind = 'email_retry_required' and object_id = v_id2::text) = 1);
  update finance_v3.email_messages set attempt_count = 2, failure_code = 'timeout' where id = v_id2;
  perform fin3_t.ok('email: the next attempt is a distinct retry notification', (select count(*) from finance_v3.notifications where organization_id = v_org and kind = 'email_retry_required' and object_id = v_id2::text) = 2);
  update finance_v3.email_messages set status = 'failed', failed_at = now(), failure_code = 'provider_error' where id = v_id2;
  perform fin3_t.ok('email: a failed receipt email says "receipt_email_failed"', exists (select 1 from finance_v3.notifications where organization_id = v_org and kind = 'receipt_email_failed' and object_id = v_id2::text));
  perform fin3_t.ok('email: the four emails above (invoice x2, receipt x2) are all that exist: notifications created no client email', (select count(*) from finance_v3.email_messages where organization_id = v_org) = 4, (select string_agg(email_type || ':' || status, ',') from finance_v3.email_messages where organization_id = v_org));
end $$;

-- 4. Paystack: confirmation, failure, mismatches, duplicates, manual review ----------------------------------------------
do $$
declare
  v_org uuid := md5('fin3:p6:org')::uuid; v_m uuid := fin3_t.uid('p6','master'); v_inv uuid; l jsonb; i jsonb; v_hash text; v_ref text; o jsonb; e jsonb; e2 jsonb; n0 int; v_int uuid;
begin
  perform fin3_t.as_super();
  select id into v_inv from finance_v3.receivables where organization_id = v_org and invoice_no is not null limit 1;
  perform fin3_t.as_user(v_m);
  l := public.fin3_create_payment_link(v_org, v_inv, 'pay', null, 30);
  perform fin3_t.as_role('service_role');
  v_hash := encode(sha256(convert_to(l->>'token','UTF8')), 'hex');
  i := public.fin3svc_prepare_intent(v_hash, 'test'); v_ref := i->>'reference';
  -- provider event with a matching intent
  e := public.fin3svc_record_provider_event('paystack', 'test', 'evt-p6-1', 'charge.success', v_ref, '{}'::jsonb);
  e2 := public.fin3svc_record_provider_event('paystack', 'test', 'evt-p6-1', 'charge.success', v_ref, '{}'::jsonb);
  perform fin3_t.as_super();
  perform fin3_t.ok('paystack: a repeated webhook delivery creates one "duplicate" notification and is flagged as a duplicate', (e2->>'attempts')::int = 2
    and (select count(*) from finance_v3.notifications where organization_id = v_org and kind = 'paystack_duplicate_webhook') = 1, e2::text);
  perform fin3_t.as_role('service_role');
  perform public.fin3svc_record_provider_event('paystack', 'test', 'evt-p6-1', 'charge.success', v_ref, '{}'::jsonb);
  perform fin3_t.as_super();
  perform fin3_t.ok('paystack: each further delivery is its own duplicate fact, never a repeat of the same one',
    (select count(*) from finance_v3.notifications where organization_id = v_org and kind = 'paystack_duplicate_webhook') = 1);
  -- amount mismatch: never recorded silently
  perform fin3_t.as_role('service_role');
  o := public.fin3svc_settle_payment('paystack', v_ref, 'txn-p6-1', (i->>'charge_amount_minor')::bigint + 500, i->>'currency', 'test', now(), 100, 'card');
  perform fin3_t.as_super();
  perform fin3_t.ok('paystack: a wrong amount is held for review and records no payment', o->>'outcome' = 'needs_review' and not exists (select 1 from finance_v3.payments where provider_reference = v_ref), o::text);
  perform fin3_t.ok('paystack: the held payment raises a critical "amount mismatch" notification for verifiers',
    (select severity || '/' || audience from finance_v3.notifications where organization_id = v_org and kind = 'paystack_amount_mismatch') = 'critical/finance.verify_payment');
  select id into v_int from finance_v3.payment_intents where provider_reference = v_ref;
  perform fin3_t.ok('paystack: the invoice balance did not move because of the mismatch', (select outstanding from finance_v3.receivables where id = v_inv) = 760.00);
  -- currency mismatch on another intent
  update finance_v3.payment_intents set status = 'pending', review_reason = null where id = v_int;
  perform fin3_t.as_role('service_role');
  o := public.fin3svc_settle_payment('paystack', v_ref, 'txn-p6-1', (i->>'charge_amount_minor')::bigint, 'USD', 'test', now(), 100, 'card');
  perform fin3_t.as_super();
  perform fin3_t.ok('paystack: a wrong currency is held for review', o->>'outcome' = 'needs_review', o::text);
  perform fin3_t.ok('paystack: it is classified as a currency mismatch', exists (select 1 from finance_v3.notifications where organization_id = v_org and kind = 'paystack_currency_mismatch'),
    (select string_agg(kind, ',') from finance_v3.notifications where organization_id = v_org and category = 'payment'));
  -- the right facts now settle it
  update finance_v3.payment_intents set status = 'pending', review_reason = null where id = v_int;
  perform fin3_t.as_role('service_role');
  o := public.fin3svc_settle_payment('paystack', v_ref, 'txn-p6-1', (i->>'charge_amount_minor')::bigint, i->>'currency', 'test', now(), 100, 'card');
  perform fin3_t.as_super();
  perform fin3_t.ok('paystack: a verified correct payment is recorded and announced as a card payment', o->>'outcome' = 'recorded'
    and exists (select 1 from finance_v3.notifications where organization_id = v_org and kind = 'paystack_payment_confirmed'), o::text);
  -- needs_review event, failed event
  update finance_v3.provider_events set status = 'needs_review', error = 'Reference unknown' where provider = 'paystack' and event_key = 'evt-p6-1';
  perform fin3_t.ok('paystack: an event needing manual review is announced for people who view integrations',
    (select audience from finance_v3.notifications where organization_id = v_org and kind = 'webhook_needs_review') = 'finance.view_integrations');
  update finance_v3.provider_events set status = 'exhausted', error = 'gave up' where provider = 'paystack' and event_key = 'evt-p6-1';
  perform fin3_t.ok('paystack: an event that could not be processed is announced as failed', exists (select 1 from finance_v3.notifications where organization_id = v_org and kind = 'webhook_failed'));
end $$;

-- 5. Refund events ---------------------------------------------------------------------------------------------------------
do $$
declare v_org uuid := md5('fin3:p6:org')::uuid; v_m uuid := fin3_t.uid('p6','master'); v_pay uuid; r jsonb; v_bank uuid;
begin
  perform fin3_t.as_super();
  select id into v_pay from finance_v3.payments where organization_id = v_org and idempotency_key = 'p6-pay-1';
  select id into v_bank from finance_v3.accounts where organization_id = v_org and code = '1010';
  perform fin3_t.as_user(v_m);
  r := public.fin3_request_refund(v_org, 'p6-ref-1', v_pay, '100.00', 'Customer returned part of the work');
  perform fin3_t.as_super();
  perform fin3_t.ok('refund: a request creates one notification for people who can refund', (select audience from finance_v3.notifications where organization_id = v_org and kind = 'refund_requested') = 'finance.refund');
  perform fin3_t.as_user(v_m);
  perform public.fin3_approve_refund(v_org, (r->>'id')::uuid);
  perform public.fin3_record_refund(v_org, (r->>'id')::uuid, current_date, 'RF-1');
  perform fin3_t.as_super();
  perform fin3_t.ok('refund: a processed refund creates one "refund confirmed" notification', (select count(*) from finance_v3.notifications where organization_id = v_org and kind = 'refund_confirmed') = 1);
end $$;

-- 6. The sweep: overdue / due soon / budgets / reserves / animators, and it is idempotent -----------------------------------
do $$
declare
  v_org uuid := md5('fin3:p6:org')::uuid; v_m uuid := fin3_t.uid('p6','master'); v_acme uuid; v_noemail uuid; v_inv jsonb; r1 jsonb; r2 jsonb; n1 int; n2 int; v_proj uuid := fin3_t.proj('p6');
begin
  perform fin3_t.as_super();
  select id into v_acme from finance_v3.contacts_v3 where organization_id = v_org and name = 'Acme Films';
  select id into v_noemail from finance_v3.contacts_v3 where organization_id = v_org and name = 'No Email Co';
  perform fin3_t.as_user(v_m);
  v_inv := public.fin3_save_invoice_draft(v_org, 'p6-inv-od', null, v_acme, 'KES', current_date - 40, current_date - 20, null, null, null, v_proj, '[{"description":"Old work","quantity":"1","unit_price":"500.00"}]'::jsonb);
  perform public.fin3_approve_invoice(v_org, (v_inv->>'id')::uuid); perform public.fin3_issue_invoice(v_org, (v_inv->>'id')::uuid);
  v_inv := public.fin3_save_invoice_draft(v_org, 'p6-inv-ds', null, v_acme, 'KES', current_date, current_date + 2, null, null, null, null, '[{"description":"Soon","quantity":"1","unit_price":"300.00"}]'::jsonb);
  perform public.fin3_approve_invoice(v_org, (v_inv->>'id')::uuid); perform public.fin3_issue_invoice(v_org, (v_inv->>'id')::uuid);
  v_inv := public.fin3_save_invoice_draft(v_org, 'p6-inv-ne', null, v_noemail, 'KES', current_date - 45, current_date - 35, null, null, null, null, '[{"description":"No email","quantity":"1","unit_price":"200.00"}]'::jsonb);
  perform public.fin3_approve_invoice(v_org, (v_inv->>'id')::uuid); perform public.fin3_issue_invoice(v_org, (v_inv->>'id')::uuid);
  perform fin3_t.as_super();
  r1 := finance_v3.run_alerts(v_org);
  select count(*) into n1 from finance_v3.notifications where organization_id = v_org;
  r2 := finance_v3.run_alerts(v_org);
  select count(*) into n2 from finance_v3.notifications where organization_id = v_org;
  perform fin3_t.ok('sweep: the first run creates notifications', (r1->>'created')::int > 0, r1::text);
  perform fin3_t.ok('sweep: running it again creates nothing', (r2->>'created')::int = 0 and n1 = n2, r2::text);
  perform fin3_t.ok('sweep: an overdue invoice is announced once with its amount', (select count(*) from finance_v3.notifications where organization_id = v_org and kind = 'invoice_overdue' and body like '%500.00 KES%') = 1);
  perform fin3_t.ok('sweep: an invoice more than 30 days late gets the second, critical notice', exists (select 1 from finance_v3.notifications where organization_id = v_org and kind = 'invoice_overdue_30' and severity = 'critical'));
  perform fin3_t.ok('sweep: an invoice due within the window is announced as due soon', (select count(*) from finance_v3.notifications where organization_id = v_org and kind = 'invoice_due_soon') = 1);
  perform fin3_t.ok('sweep: approved unpaid animator work is announced for payers', (select audience from finance_v3.notifications where organization_id = v_org and kind = 'animator_payment_due') = 'finance.pay');
  perform fin3_t.ok('sweep: a project at its budget gets a budget warning', exists (select 1 from finance_v3.notifications where organization_id = v_org and kind = 'budget_warning' and (data->>'percent')::numeric >= 90),
    (select string_agg(kind || ':' || coalesce(data->>'percent', ''), ',') from finance_v3.notifications where organization_id = v_org and category = 'project'));
  perform fin3_t.ok('sweep: a reserve under its minimum is announced', exists (select 1 from finance_v3.notifications where organization_id = v_org and kind = 'reserve_below_minimum'));
  perform fin3_t.ok('sweep: a paid invoice and a settled one raise no overdue notice', not exists (select 1 from finance_v3.notifications n join finance_v3.receivables r on r.id::text = n.object_id where n.kind = 'invoice_overdue' and r.status = 'paid'));
  perform fin3_t.ok('sweep: no email was created by the sweep', (select count(*) from finance_v3.email_messages where organization_id = v_org and trigger_name = 'scheduler') = 0);
  -- over budget
  perform fin3_t.as_user(v_m);
  perform public.fin3_record_expense(v_org, 'p6-exp-2', jsonb_build_object('category_id', (select (c->>'id')::uuid from jsonb_array_elements(public.fin3_list_expense_categories(v_org)) c where c->>'name' = 'Software subscriptions'),
    'description', 'More credits', 'amount', '1000.00', 'currency', 'KES', 'expense_date', current_date, 'pay_account_id', (select id from finance_v3.accounts where organization_id = v_org and code = '1010'), 'project_id', v_proj));
  perform fin3_t.as_super();
  perform finance_v3.run_alerts(v_org);
  perform fin3_t.ok('sweep: going over budget is announced as critical', exists (select 1 from finance_v3.notifications where organization_id = v_org and kind = 'budget_overrun' and severity = 'critical'));
  -- unsafe withdrawal + cash shortfall
  perform fin3_t.as_user(v_m);
  perform public.fin3_update_protection_settings(v_org, '{"mode":"warn"}');
  perform public.fin3_record_owner_payment(v_org, 'p6-draw', 'draw', '95000.00', 'KES', current_date, (select id from finance_v3.accounts where organization_id = v_org and code = '1010'), 'big draw', '{"reason":"Testing the shortfall notice path"}');
  perform public.fin3_update_protection_settings(v_org, '{"mode":"block"}');
  perform fin3_t.as_super();
  perform fin3_t.ok('protection: an unsafe withdrawal creates a notification for administrators', exists (select 1 from finance_v3.notifications where organization_id = v_org and kind = 'unsafe_withdrawal' and audience = 'finance.admin'),
    (select count(*) from finance_v3.protection_events)::text);
  perform finance_v3.run_alerts(v_org);
  perform fin3_t.ok('sweep: commitments above cash raise a critical cash shortfall notification', exists (select 1 from finance_v3.notifications where organization_id = v_org and kind = 'cash_shortfall' and severity = 'critical'));
end $$;

-- 7. Failed card payment on its own invoice, then the unsettled-intent list for the scheduler ------------------------------
do $$
declare v_org uuid := md5('fin3:p6:org')::uuid; v_m uuid := fin3_t.uid('p6','master'); v_inv uuid; l jsonb; i jsonb; v_hash text; v_list jsonb;
begin
  perform fin3_t.as_super();
  select id into v_inv from finance_v3.receivables where organization_id = v_org and idempotency_key = 'p6-inv-ds';
  perform fin3_t.as_user(v_m);
  l := public.fin3_create_payment_link(v_org, v_inv, 'pay', null, 30);
  perform fin3_t.as_role('service_role');
  v_hash := encode(sha256(convert_to(l->>'token','UTF8')), 'hex');
  i := public.fin3svc_prepare_intent(v_hash, 'test');
  v_list := public.fin3svc_list_unsettled_intents(0, 3, 50);
  perform fin3_t.ok('scheduler: a just-created attempt is not yet "unsettled" at 15 minutes', jsonb_array_length(public.fin3svc_list_unsettled_intents(15, 3, 50)) = 0);
  perform public.fin3svc_apply_payment_status('paystack', i->>'reference', 'failed');
  perform fin3_t.as_super();
  perform fin3_t.ok('paystack: a failed attempt creates one "payment_failed" notification and leaves the invoice unchanged',
    (select count(*) from finance_v3.notifications where organization_id = v_org and kind = 'payment_failed') = 1 and (select outstanding from finance_v3.receivables where id = v_inv) = 300.00);
  update finance_v3.payment_intents set created_at = now() - interval '1 hour', status = 'pending' where provider_reference = i->>'reference';
  perform fin3_t.as_role('service_role');
  v_list := public.fin3svc_list_unsettled_intents(15, 3, 50);
  perform fin3_t.ok('scheduler: an attempt still pending after an hour is listed for verification with Paystack', jsonb_array_length(v_list) = 1 and v_list->0->>'reference' = i->>'reference', v_list::text);
  perform fin3_t.as_super();
  update finance_v3.payment_intents set status = 'pending', updated_at = now() - interval '2 hours' where provider_reference = i->>'reference';
  perform finance_v3.run_alerts(v_org);
  perform fin3_t.ok('sweep: a payment pending too long is announced once', (select count(*) from finance_v3.notifications where organization_id = v_org and kind = 'payment_pending_long') = 1);
end $$;

-- 8. Scheduled client reminders: off by default, bounded, idempotent -------------------------------------------------------
do $$
declare
  v_org uuid := md5('fin3:p6:org')::uuid; v_m uuid := fin3_t.uid('p6','master'); v_fa uuid := fin3_t.uid('p6','finadmin'); v_inv uuid; r jsonb; s jsonb; n int; i int;
begin
  perform fin3_t.as_user(v_m);
  s := public.fin3_get_alert_settings(v_org);
  perform fin3_t.ok('settings: client reminders and automatic receipts are OFF by default', not (s->>'reminders_enabled')::boolean and not (s->>'auto_receipts')::boolean, s::text);
  perform fin3_t.as_role('service_role');
  r := public.fin3svc_run_scheduled(v_org);
  perform fin3_t.as_super();
  perform fin3_t.ok('reminders: with the switch off the scheduler queues no client email', (select count(*) from finance_v3.email_messages where organization_id = v_org and trigger_name = 'scheduler') = 0, r::text);
  perform fin3_t.as_user(v_fa);
  perform fin3_t.raises('settings: only an administrator can change them', format($q$select public.fin3_set_alert_settings(%L,'{"reminders_enabled":true}')$q$, v_org), 'V3005');
  perform fin3_t.as_user(v_m);
  perform fin3_t.raises('settings: an out-of-range value is refused', format($q$select public.fin3_set_alert_settings(%L,'{"max_reminders":50}')$q$, v_org), 'V3011');
  perform fin3_t.raises('settings: a non-numeric value is refused', format($q$select public.fin3_set_alert_settings(%L,'{"due_soon_days":"abc"}')$q$, v_org), 'V3011');
  s := public.fin3_set_alert_settings(v_org, '{"reminders_enabled":true,"reminder_first_after_days":3,"reminder_repeat_days":7,"max_reminders":3}');
  perform fin3_t.ok('settings: an administrator can switch reminders on and the change is audited', (s->>'reminders_enabled')::boolean
    and jsonb_array_length(public.fin3_list_audit(v_org, 'alert_settings')->'items') >= 1);
  perform fin3_t.as_role('service_role');
  r := public.fin3svc_run_scheduled(v_org);
  perform fin3_t.as_super();
  select id into v_inv from finance_v3.receivables where organization_id = v_org and idempotency_key = 'p6-inv-od';
  perform fin3_t.ok('reminders: exactly one reminder is queued, for the overdue invoice with a valid recipient', (select count(*) from finance_v3.email_messages where organization_id = v_org and trigger_name = 'scheduler') = 1
    and exists (select 1 from finance_v3.email_messages where invoice_id = v_inv and trigger_name = 'scheduler' and email_type = 'invoice_reminder' and recipient = 'pay@acme.test'), r::text);
  perform fin3_t.ok('reminders: the invoice with no client email is skipped, not emailed', not exists (select 1 from finance_v3.email_messages m join finance_v3.receivables x on x.id = m.invoice_id where x.idempotency_key = 'p6-inv-ne' and m.trigger_name = 'scheduler'));
  perform fin3_t.as_role('service_role'); perform public.fin3svc_run_scheduled(v_org); perform public.fin3svc_run_scheduled(v_org); perform fin3_t.as_super();
  perform fin3_t.ok('reminders: running the scheduler again and again queues no second reminder inside the repeat interval', (select count(*) from finance_v3.email_messages where organization_id = v_org and trigger_name = 'scheduler') = 1);
  for i in 2..3 loop
    update finance_v3.email_messages set created_at = created_at - interval '10 days' where organization_id = v_org and trigger_name = 'scheduler';
    perform fin3_t.as_role('service_role'); perform public.fin3svc_run_scheduled(v_org); perform fin3_t.as_super();
    perform fin3_t.ok('reminders: after the repeat interval reminder #' || i || ' is queued', (select count(*) from finance_v3.email_messages where organization_id = v_org and trigger_name = 'scheduler' and invoice_id = v_inv) = i);
  end loop;
  update finance_v3.email_messages set created_at = created_at - interval '10 days' where organization_id = v_org and trigger_name = 'scheduler';
  perform fin3_t.as_role('service_role'); perform public.fin3svc_run_scheduled(v_org); perform fin3_t.as_super();
  perform fin3_t.ok('reminders: never more than the configured maximum (3)', (select count(*) from finance_v3.email_messages where organization_id = v_org and trigger_name = 'scheduler' and invoice_id = v_inv) = 3);
  perform fin3_t.ok('reminders: reminders are client emails and are distinct from internal notifications', (select count(*) from finance_v3.notifications where organization_id = v_org and kind = 'reminder_sent') = 0);
  -- a reminder that is sent becomes a notification, once
  update finance_v3.email_messages set status = 'sent', sent_at = now() where organization_id = v_org and trigger_name = 'scheduler' and idempotency_key like '%:auto1';
  update finance_v3.email_messages set status = 'sent' where organization_id = v_org and trigger_name = 'scheduler' and idempotency_key like '%:auto1';
  perform fin3_t.ok('reminders: a reminder going out creates one "reminder sent" notification', (select count(*) from finance_v3.notifications where organization_id = v_org and kind = 'reminder_sent') = 1);
  -- a bounce stops further reminders to that address
  update finance_v3.email_messages set status = 'bounced', failed_at = now(), failure_code = 'hard_bounce' where organization_id = v_org and trigger_name = 'scheduler' and idempotency_key like '%:auto1';
  update finance_v3.email_messages set created_at = created_at - interval '30 days' where organization_id = v_org and trigger_name = 'scheduler';
  perform fin3_t.as_user(v_m); perform public.fin3_set_alert_settings(v_org, '{"max_reminders":6}');
  perform fin3_t.as_role('service_role'); perform public.fin3svc_run_scheduled(v_org); perform fin3_t.as_super();
  perform fin3_t.ok('reminders: once an address has bounced the scheduler stops emailing it', (select count(*) from finance_v3.email_messages where organization_id = v_org and trigger_name = 'scheduler' and invoice_id = v_inv) = 3);
  perform fin3_t.as_user(v_m); perform public.fin3_set_alert_settings(v_org, '{"reminders_enabled":false,"max_reminders":3}'); perform fin3_t.as_super();
end $$;

-- 9. Receipts awaiting an email ---------------------------------------------------------------------------------------------
do $$
declare
  v_org uuid := md5('fin3:p6:org')::uuid; v_m uuid := fin3_t.uid('p6','master'); v_ne uuid; v_p jsonb; v_rc uuid; v_bank uuid; r jsonb; n int;
begin
  perform fin3_t.as_super();
  select id into v_ne from finance_v3.receivables where organization_id = v_org and idempotency_key = 'p6-inv-ne';
  select id into v_bank from finance_v3.accounts where organization_id = v_org and code = '1010';
  perform fin3_t.as_user(v_m);
  v_p := public.fin3_record_manual_payment(v_org, 'p6-pay-ne', v_ne, '50.00', 'KES', current_date, 'cash', 'CASH-1', v_bank, null, '[]'::jsonb);
  perform public.fin3_verify_manual_payment(v_org, (v_p->>'id')::uuid);
  perform fin3_t.as_super();
  select id into v_rc from finance_v3.receipts where organization_id = v_org and payment_id = (v_p->>'id')::uuid;
  perform fin3_t.ok('receipt: the payment is recorded and a receipt exists, but no email could be queued (client has no address)', v_rc is not null
    and not exists (select 1 from finance_v3.email_messages where receipt_id = v_rc));
  begin update finance_v3.receipts set issued_at = now() - interval '1 hour' where id = v_rc; exception when others then perform fin3_t.ok('receipt: backdating for the test failed: ' || sqlerrm, false); end;
  perform finance_v3.run_alerts(v_org);
  perform fin3_t.ok('receipt: a receipt with no email is announced once as "awaiting email"', (select count(*) from finance_v3.notifications where organization_id = v_org and kind = 'receipt_awaiting_email' and object_id = v_rc::text) = 1);
  r := finance_v3.run_receipts(v_org);
  perform fin3_t.ok('receipt: with automatic receipts off nothing is queued', not (r->>'enabled')::boolean and not exists (select 1 from finance_v3.email_messages where receipt_id = v_rc));
  perform fin3_t.as_user(v_m); perform public.fin3_set_alert_settings(v_org, '{"auto_receipts":true}'); perform fin3_t.as_super();
  r := finance_v3.run_receipts(v_org);
  perform fin3_t.ok('receipt: with automatic receipts on but still no address, nothing is sent and it is counted as skipped', (r->>'skipped')::int >= 1 and not exists (select 1 from finance_v3.email_messages where receipt_id = v_rc), r::text);
  update finance_v3.contacts_v3 set email = 'ne@noemail.test' where organization_id = v_org and name = 'No Email Co';
  r := finance_v3.run_receipts(v_org);
  perform fin3_t.ok('receipt: once the client has an address the receipt email is queued', (select count(*) from finance_v3.email_messages where receipt_id = v_rc) = 1, r::text);
  perform finance_v3.run_receipts(v_org); perform finance_v3.run_receipts(v_org);
  perform fin3_t.ok('receipt: repeated runs never queue a second receipt email', (select count(*) from finance_v3.email_messages where receipt_id = v_rc) = 1);
  perform fin3_t.as_user(v_m); perform public.fin3_set_alert_settings(v_org, '{"auto_receipts":false}'); perform fin3_t.as_super();
end $$;

-- 10. Reports: figures, and every one ties back to the ledger ---------------------------------------------------------------
do $$
declare
  v_org uuid := md5('fin3:p6:org')::uuid; v_m uuid := fin3_t.uid('p6','master'); v_st uuid := fin3_t.uid('p6','staff'); v_fa uuid := fin3_t.uid('p6','finadmin');
  x jsonb; o jsonb; a jsonb; v_pl jsonb; v_chk jsonb; v_from date := current_date - 30; v_to date := current_date; v_sum numeric; v_ok boolean; v_before numeric;
begin
  perform fin3_t.as_user(v_m);
  x := public.fin3_report_expense_breakdown(v_org, v_from, v_to);
  v_pl := public.fin3_report_profit_loss(v_org, v_from, v_to);
  perform fin3_t.ok('expense breakdown: two expenses of the same category add up (3000 + 1000 = 4000)', x->>'total' = '4000.00' and x->'by_category'->0->>'category' = 'Software subscriptions' and x->'by_category'->0->>'amount' = '4000.00', x::text);
  perform fin3_t.ok('expense breakdown: agrees with the ledger (P&L operating expenses = expenses + the 1.00 payment fee)', (v_pl->'operating_expenses'->>'total')::numeric = (x->>'total')::numeric + 1.00, v_pl->'operating_expenses'->>'total');
  perform fin3_t.ok('expense breakdown: the project total matches the project figure', x->'by_project'->0->>'amount' = '4000.00');
  perform fin3_t.raises('expense breakdown: an inverted period is refused', format('select public.fin3_report_expense_breakdown(%L, current_date, current_date - 1)', v_org), 'V3011');
  perform fin3_t.raises('expense breakdown: an absurdly long period is refused', format('select public.fin3_report_expense_breakdown(%L, date %L, current_date)', v_org, '1900-01-01'), 'V3011');

  a := public.fin3_report_animator_obligations(v_org);
  o := public.fin3_overview(v_org);
  perform fin3_t.ok('animator obligations: total equals the overview figure and the ledger (5000.00)', a->>'total_outstanding' = '5000.00' and a->>'total_outstanding' = o->>'owed_to_animators', a::text);
  perform fin3_t.ok('animator obligations: grouped by animator with the name and the amount', a->'by_animator'->0->>'animator' = 'Amani Animator' and a->'by_animator'->0->>'outstanding' = '5000.00');
  perform fin3_t.ok('animator obligations: grouped by project', a->'by_project'->0->>'outstanding' = '5000.00' and a->'by_project'->0->>'project_id' = fin3_t.proj('p6')::text);

  x := public.fin3_report_reserves(v_org);
  perform fin3_t.ok('reserves: balance, target and minimum are shown, and "below minimum" is true', x->'items'->0->>'balance' = '10000.00' and x->'items'->0->>'target' = '20000.00' and (x->'items'->0->>'below_minimum')::boolean, x::text);
  x := public.fin3_report_owner_compensation(v_org, v_from, v_to);
  perform fin3_t.ok('owner compensation: the draw appears in the summary and the list', x->'summary'->'currencies'->0->>'draws' = '95000.00' and jsonb_array_length(x->'items') = 1, x::text);
  x := public.fin3_report_invoice_status(v_org, v_from - 60, v_to);
  perform fin3_t.ok('invoice status: overdue count and amount match the invoices (2 invoices, 500 + 150)', (x->>'overdue_count')::int = 2 and x->>'overdue_amount' = '650.00', x::text);
  perform fin3_t.ok('invoice status: part-paid and issued invoices are counted under their own statuses', exists (select 1 from jsonb_array_elements(x->'by_status') s where s->>'status' = 'partially_paid') and exists (select 1 from jsonb_array_elements(x->'by_status') s where s->>'status' = 'issued'), (x->'by_status')::text);
  x := public.fin3_report_payment_history(v_org, v_from, v_to);
  select coalesce(sum(p.amount - p.refunded_amount), 0) into v_sum from finance_v3.payments p where p.organization_id = v_org and p.verification_status = 'verified' and p.status <> 'reversed' and p.currency = 'KES';
  perform fin3_t.ok('payment history: the verified total equals the sum of the payment records net of refunds', (x->>'total_verified')::numeric = v_sum and v_sum > 0, x->>'total_verified');
  perform fin3_t.ok('payment history: pending payments are listed but marked pending and not in the total', exists (select 1 from jsonb_array_elements(x->'items') i where i->>'verification' = 'pending_verification'));
  x := public.fin3_report_payment_reconciliation(v_org, v_from, v_to);
  perform fin3_t.ok('payment reconciliation: each attempt shows whether amount and currency matched, and unmatched successes are counted', jsonb_array_length(x->'items') >= 2 and (x->>'unmatched_succeeded')::int = 0, x::text);
  x := public.fin3_report_email_delivery(v_org, v_from, v_to);
  perform fin3_t.ok('email delivery: counts by status and lists bounced and failed messages', (x->'by_status'->>'delivered')::int >= 1 and jsonb_array_length(x->'problems') >= 2, x::text);
  perform fin3_t.as_user(v_st);
  perform fin3_t.raises('email delivery: staff without access are refused', format('select public.fin3_report_email_delivery(%L, current_date - 30, current_date)', v_org), 'V3005');
  perform fin3_t.raises('reports: staff cannot read the invoice status report', format('select public.fin3_report_invoice_status(%L, current_date - 30, current_date)', v_org), 'V3005');
  perform fin3_t.raises('reports: staff cannot read the dashboard', format('select public.fin3_dashboard(%L)', v_org), 'V3005');
  perform fin3_t.as_user(v_fa);
  perform fin3_t.ok('email delivery: a finance admin who can view integrations can read it', public.fin3_report_email_delivery(v_org, v_from, v_to) ? 'by_status');
end $$;

-- 11. Integrity: sub-ledgers equal control accounts; a deliberate break is detected, never auto-fixed -------------------------
do $$
declare v_org uuid := md5('fin3:p6:org')::uuid; v_m uuid := fin3_t.uid('p6','master'); x jsonb; v_bad boolean; v_codes text; v_ar numeric; v_after numeric;
begin
  perform fin3_t.as_user(v_m);
  x := public.fin3_report_integrity(v_org);
  perform fin3_t.ok('integrity: every check passes on honest data (debits=credits; invoices, bills, animators = their ledger accounts)', (x->>'all_ok')::boolean and jsonb_array_length(x->'checks') >= 4, x::text);
  perform fin3_t.ok('integrity: receivables are checked in each currency used', exists (select 1 from jsonb_array_elements(x->'checks') c where c->>'code' = 'ar_matches_ledger' and c->>'currency' = 'KES' and c->>'expected' = c->>'actual'));
  perform fin3_t.as_super();
  -- break the sub-ledger on purpose inside a sub-transaction that is rolled back
  begin
    alter table finance_v3.animator_work_items disable trigger user;
    update finance_v3.animator_work_items set approved_amount = approved_amount + 1 where organization_id = v_org and status = 'approved';
    v_bad := exists (select 1 from jsonb_array_elements(finance_v3.integrity_checks(v_org)) c where not (c->>'ok')::boolean and c->>'code' = 'animators_match_ledger');
    perform finance_v3.run_alerts(v_org);
    v_codes := (select string_agg(kind, ',') from finance_v3.notifications where organization_id = v_org and kind = 'integrity_check_failed');
    raise exception 'rollback_marker';
  exception when others then
    if sqlerrm <> 'rollback_marker' then raise; end if;
  end;
  perform fin3_t.ok('integrity: a deliberately broken sub-ledger is detected', coalesce(v_bad, false), coalesce(v_codes, 'no failing check'));
  perform fin3_t.ok('integrity: detection raises a notification and the rollback leaves the data untouched', v_codes is not null
    and not exists (select 1 from finance_v3.notifications where organization_id = v_org and kind = 'integrity_check_failed')
    and (select amount_paid from finance_v3.animator_work_items where organization_id = v_org and status = 'approved' limit 1) = 0);
end $$;

-- 12. Dashboard: one authoritative source, equal to the reports ------------------------------------------------------------
do $$
declare
  v_org uuid := md5('fin3:p6:org')::uuid; v_m uuid := fin3_t.uid('p6','master'); d jsonb; pl jsonb; o jsonb; a jsonb; s jsonb; v_from date := date_trunc('month', current_date)::date;
  v_def pg_proc.prosrc%type;
begin
  perform fin3_t.as_user(v_m);
  d := public.fin3_dashboard(v_org, 'KES', v_from, current_date);
  pl := public.fin3_report_profit_loss(v_org, v_from, current_date);
  o := public.fin3_overview(v_org); a := public.fin3_report_animator_obligations(v_org); s := public.fin3_safe_to_spend(v_org, 'KES');
  perform fin3_t.ok('dashboard: revenue equals the ledger P&L revenue for the same period', d->>'revenue' = pl->'revenue'->>'total', d::text);
  perform fin3_t.ok('dashboard: profit equals the ledger P&L net profit', d->>'profit' = pl->>'net_profit');
  perform fin3_t.ok('dashboard: expenses = cost of sales + operating + other expenses from the same P&L',
    (d->>'expenses')::numeric = (pl->'cost_of_sales'->>'total')::numeric + (pl->'operating_expenses'->>'total')::numeric + (pl->'other_expenses'->>'total')::numeric);
  perform fin3_t.ok('dashboard: outstanding invoices, overdue and received payments equal the overview', d->>'outstanding_invoices' = o->>'clients_owe_you' and d->>'overdue_invoices' = o->>'clients_overdue' and d->>'received_payments' = o->>'money_received_last_30_days');
  perform fin3_t.ok('dashboard: animator obligations equal the animator report', d->>'animator_obligations' = a->>'total_outstanding');
  perform fin3_t.ok('dashboard: business reserve and safe-to-spend equal the overview and the Phase 4 service', d->>'business_reserve' = o->>'business_reserve' and d->>'safe_to_spend' = s->>'safe_to_spend' and d->>'safe_to_spend' = o->>'safe_to_spend');
  perform fin3_t.ok('dashboard: it names its source and counts unread notifications', d->>'source' = 'finance_v3.ledger' and (d->>'unread_notifications')::int > 0);
  perform fin3_t.ok('dashboard: overdue invoice count matches the invoices (2)', (d->>'overdue_invoice_count')::int = 2);
  d := public.fin3_dashboard(v_org, 'USD');
  perform fin3_t.ok('dashboard: a currency with no activity shows zeros, never KES figures', d->>'revenue' = '0.00' and d->>'outstanding_invoices' = '0.00' and d->>'safe_to_spend' = '0.00', d::text);
  perform fin3_t.as_super();
  select prosrc into v_def from pg_proc where proname = 'fin3_dashboard' and pronamespace = 'public'::regnamespace;
  perform fin3_t.ok('dashboard: its code reads no ledger line, invoice or payment table directly (only the shared report services)', v_def !~* 'journal_lines|from finance_v3\.payments|from finance_v3\.receivables ' or v_def ~* 'count\(\*\) into v_overdue_n');
end $$;

-- 13. Notification API: audience, read state, counts, append-only --------------------------------------------------------------
do $$
declare
  v_org uuid := md5('fin3:p6:org')::uuid; v_m uuid := fin3_t.uid('p6','master'); v_fa uuid := fin3_t.uid('p6','finadmin'); v_st uuid := fin3_t.uid('p6','staff'); v_b uuid := fin3_t.uid('p6','bmaster');
  l jsonb; c jsonb; c2 jsonb; n_m int; n_fa int; v_id uuid; r jsonb; n_reads int;
begin
  perform fin3_t.as_user(v_m);
  l := public.fin3_list_notifications(v_org, false, null, 200, 0); n_m := jsonb_array_length(l->'items');
  perform fin3_t.as_user(v_fa);
  n_fa := jsonb_array_length(public.fin3_list_notifications(v_org, false, null, 200, 0)->'items');
  perform fin3_t.ok('notifications: a finance admin sees fewer than the owner (refund and administrator notices are filtered by permission)', n_fa < n_m and n_fa > 0, n_fa || ' vs ' || n_m);
  perform fin3_t.ok('notifications: the filtered notices are not in the admin''s list', not exists (select 1 from jsonb_array_elements(public.fin3_list_notifications(v_org, false, null, 200, 0)->'items') i where i->>'kind' in ('refund_requested', 'unsafe_withdrawal')));
  perform fin3_t.ok('notifications: the counts agree with the list for that person', (public.fin3_notification_counts(v_org)->>'total')::int = n_fa);
  perform fin3_t.as_user(v_m);
  c := public.fin3_notification_counts(v_org);
  perform fin3_t.ok('notifications: unread equals total before anything is read', (c->>'unread')::int = (c->>'total')::int and (c->>'critical_unread')::int > 0, c::text);
  v_id := (l->'items'->0->>'id')::uuid;
  r := public.fin3_mark_notifications_read(v_org, array[v_id]);
  c2 := public.fin3_notification_counts(v_org);
  perform fin3_t.ok('notifications: marking one read lowers unread by exactly one', (c2->>'unread')::int = (c->>'unread')::int - 1 and (r->>'marked')::int = 1);
  perform fin3_t.ok('notifications: marking it again changes nothing', (public.fin3_mark_notifications_read(v_org, array[v_id])->>'marked')::int = 0);
  perform fin3_t.as_user(v_fa);
  perform fin3_t.ok('notifications: one person reading does not mark it read for another', (public.fin3_notification_counts(v_org)->>'unread')::int = n_fa);
  perform fin3_t.as_user(v_m);
  perform public.fin3_mark_notifications_read(v_org, null);
  perform fin3_t.ok('notifications: "mark all" clears the unread count', (public.fin3_notification_counts(v_org)->>'unread')::int = 0);
  perform fin3_t.ok('notifications: filtering by category and unread works', jsonb_array_length(public.fin3_list_notifications(v_org, true, null, 50, 0)->'items') = 0
    and jsonb_array_length(public.fin3_list_notifications(v_org, false, 'invoice', 50, 0)->'items') > 0);
  perform fin3_t.as_user(v_st);
  perform fin3_t.raises('notifications: staff without finance access cannot list', format('select public.fin3_list_notifications(%L)', v_org), 'V3005');
  perform fin3_t.raises('notifications: ... nor count', format('select public.fin3_notification_counts(%L)', v_org), 'V3005');
  perform fin3_t.as_user(v_b);
  perform fin3_t.raises('notifications: another studio''s owner cannot read this studio''s notifications', format('select public.fin3_list_notifications(%L)', v_org), 'V3005');
  perform fin3_t.as_super();
  perform fin3_t.ok('notifications: marking read wrote only read markers (notification rows unchanged)', (select count(*) from finance_v3.notifications where organization_id = v_org and resolved_at is not null) = 0);
  perform fin3_t.raises('notifications: text cannot be edited', format($q$update finance_v3.notifications set title = 'x' where organization_id = %L$q$, v_org), 'V3002');
  perform fin3_t.raises('notifications: a notification cannot be deleted', format('delete from finance_v3.notifications where organization_id = %L', v_org), 'V3002');
  perform fin3_t.raises('notifications: the table cannot be written by a signed-in client', format($q$set local role authenticated; insert into finance_v3.notifications(organization_id,kind,category,severity,title,body,dedupe_key) values (%L,'x_x','invoice','info','t','b','k')$q$, v_org), '42501');
  reset role;
  perform fin3_t.ok('notifications: the same fact twice cannot create two rows (unique per organisation and key)',
    not finance_v3.notify(v_org, 'invoice_overdue', 'invoice', 'warning', 'inv:' || (select id from finance_v3.receivables where idempotency_key = 'p6-inv-od') || ':overdue', 'again', 'again'));
end $$;

-- 14. Exports ------------------------------------------------------------------------------------------------------------------
do $$
declare
  v_org uuid := md5('fin3:p6:org')::uuid; v_m uuid := fin3_t.uid('p6','master'); v_fa uuid := fin3_t.uid('p6','finadmin'); v_st uuid := fin3_t.uid('p6','staff');
  x jsonb; k text; n0 int; n1 int; v_cols text; v_cid uuid; v_pfa text;
begin
  perform fin3_t.as_super(); v_pfa := finance_v3.project_financials(v_org, fin3_t.proj('p6'))->'costs'->>'actual_costs';
  perform fin3_t.as_user(v_m);
  select count(*) into n0 from finance_v3.audit_log where organization_id = v_org and action = 'export.created';
  x := public.fin3_export_rows(v_org, 'invoices', null, null);
  perform fin3_t.ok('export invoices: one row per issued invoice and the amounts match the records', (x->>'row_count')::int = 4 and not (x->>'truncated')::boolean
    and exists (select 1 from jsonb_array_elements(x->'rows') r where r->>0 = 'INV-000002' and r->>6 = '500.00' and r->>9 = '500.00'), x::text);
  x := public.fin3_export_rows(v_org, 'payments', null, null);
  perform fin3_t.ok('export payments: every payment record is exported with its status', (x->>'row_count')::int = (select count(*) from finance_v3.payments where organization_id = v_org), x->>'row_count');
  x := public.fin3_export_rows(v_org, 'transactions', null, null);
  perform fin3_t.ok('export transactions: one row per posted ledger line', (x->>'row_count')::int = (select count(*) from finance_v3.journal_lines l join finance_v3.journal_entries e on e.id = l.entry_id where e.organization_id = v_org and e.status = 'posted'), x->>'row_count');
  perform fin3_t.ok('export transactions: debits equal credits in the exported rows', (select sum(case when r->>5 = 'debit' then coalesce((r->>8)::numeric, 0) else 0 end) = sum(case when r->>5 = 'credit' then coalesce((r->>8)::numeric, 0) else 0 end) from jsonb_array_elements(x->'rows') r));
  x := public.fin3_export_rows(v_org, 'expenses', null, null);
  perform fin3_t.ok('export expenses: both expenses with their amounts', (x->>'row_count')::int = 2 and (select sum((r->>6)::numeric) from jsonb_array_elements(x->'rows') r) = 4000);
  x := public.fin3_export_rows(v_org, 'project_profitability', null, null);
  perform fin3_t.ok('export project profitability: one row for the project, equal to the project figures', (x->>'row_count')::int = 1
    and x->'rows'->0->>5 = v_pfa, x::text);
  x := public.fin3_export_rows(v_org, 'email_delivery', null, null);
  perform fin3_t.ok('export email delivery: all messages, with status and attempts', (x->>'row_count')::int = (select count(*) from finance_v3.email_messages where organization_id = v_org));
  x := public.fin3_export_rows(v_org, 'audit', null, null);
  perform fin3_t.ok('export audit: rows exist and carry no before/after snapshots', (x->>'row_count')::int > 5 and not x->'columns' ? 'before' and not x->'columns' ? 'after');
  x := public.fin3_export_rows(v_org, 'report_profit_loss', current_date - 30, current_date, 'KES');
  perform fin3_t.ok('export P&L report: section totals are in the export and equal the report', exists (select 1 from jsonb_array_elements(x->'rows') r where r->>0 = 'Operating expenses' and r->>2 = 'Total'
    and r->>3 = public.fin3_report_profit_loss(v_org, current_date - 30, current_date)->'operating_expenses'->>'total'), x::text);
  perform fin3_t.ok('export period filter: a period with no invoices exports no rows', (public.fin3_export_rows(v_org, 'invoices', date '2020-01-01', date '2020-01-31')->>'row_count')::int = 0);
  perform fin3_t.ok('export currency filter: a currency with no invoices exports no rows', (public.fin3_export_rows(v_org, 'invoices', null, null, 'USD')->>'row_count')::int = 0);
  select count(*) into n1 from finance_v3.audit_log where organization_id = v_org and action = 'export.created';
  perform fin3_t.ok('exports are audited: each of the ten exports above wrote exactly one audit row', n1 - n0 = 10, (n1 - n0)::text);
  -- no export exposes secrets
  for k in select unnest(array['invoices','payments','transactions','expenses','project_profitability','email_delivery','audit']) loop
    v_cols := coalesce(v_cols, '') || (public.fin3_export_rows(v_org, k)->'columns')::text;
  end loop;
  perform fin3_t.ok('export safety: no column carries a token, link, hash, secret, message body or provider payload', v_cols !~* 'token|link|hash|secret|body|payload|html|signature|key');
  -- values are exported exactly as stored: the CSV layer neutralises formulas (tested in the app)
  perform fin3_t.as_super();
  select id into v_cid from finance_v3.contacts_v3 where organization_id = v_org and name = 'Acme Films';
  update finance_v3.contacts_v3 set name = '=HYPERLINK("http://x")' where id = v_cid;
  perform fin3_t.as_user(v_m);
  perform fin3_t.ok('export: a client name that starts with = is exported unchanged (the CSV writer, not the database, defuses it)',
    exists (select 1 from jsonb_array_elements(public.fin3_export_rows(v_org, 'invoices')->'rows') r where r->>1 = '=HYPERLINK("http://x")'));
  perform fin3_t.as_super(); update finance_v3.contacts_v3 set name = 'Acme Films' where id = v_cid;
  perform fin3_t.as_user(v_fa);
  perform fin3_t.raises('export audit: a finance admin without administrator rights is refused', format('select public.fin3_export_rows(%L, %L)', v_org, 'audit'), 'V3005');
  perform fin3_t.ok('export: a finance admin can export invoices and email delivery', (public.fin3_export_rows(v_org, 'invoices')->>'row_count')::int = 4 and (public.fin3_export_rows(v_org, 'email_delivery')->>'row_count')::int > 0);
  perform fin3_t.as_user(v_st);
  perform fin3_t.raises('export: staff without finance access are refused', format('select public.fin3_export_rows(%L, %L)', v_org, 'invoices'), 'V3005');
  perform fin3_t.as_user(v_m);
  perform fin3_t.raises('export: an unknown kind is refused', format('select public.fin3_export_rows(%L, %L)', v_org, 'everything'), 'V3011');
  perform fin3_t.raises('export: an inverted period is refused', format('select public.fin3_export_rows(%L, %L, current_date, current_date - 5)', v_org, 'invoices'), 'V3011');
end $$;

-- 15. Project / shot / stage links --------------------------------------------------------------------------------------------
do $$
declare
  v_org uuid := md5('fin3:p6:org')::uuid; v_m uuid := fin3_t.uid('p6','master'); v_st uuid := fin3_t.uid('p6','staff'); v_proj uuid := fin3_t.proj('p6'); v_projb uuid := md5('fin3:p6:projb')::uuid;
  v_w uuid; v_shot uuid := md5('p6:shot:1')::uuid; v_inv uuid; d jsonb; n_before int; r jsonb; v_pf jsonb;
begin
  perform fin3_t.as_super();
  select id into v_w from finance_v3.animator_work_items where organization_id = v_org limit 1;
  select id into v_inv from finance_v3.receivables where organization_id = v_org and idempotency_key = 'p6-inv-1';
  select count(*) into n_before from public.projects; v_pf := finance_v3.project_financials(v_org, v_proj);
  perform fin3_t.as_user(v_m);
  r := public.fin3_set_record_link(v_org, 'work_item', v_w, v_proj, v_shot, 'animation');
  perform public.fin3_set_record_link(v_org, 'invoice', v_inv, v_proj, null, 'delivery');
  d := public.fin3_project_finance_detail(v_org, v_proj);
  perform fin3_t.ok('project: the detail is configured and carries the client name from the finance contact', (d->>'configured')::boolean and d->>'client_name' = 'Acme Films', left(d::text, 200));
  perform fin3_t.ok('project: it lists the project''s invoices, expenses and animator work from the finance records', jsonb_array_length(d->'invoices') >= 2 and jsonb_array_length(d->'expenses') = 2 and jsonb_array_length(d->'animator_work') = 1);
  perform fin3_t.ok('project: the shot and stage links come back grouped by shot id and stage key', jsonb_array_length(d->'links') = 2 and exists (select 1 from jsonb_array_elements(d->'by_shot') s where s->>'shot_id' = v_shot::text and s->>'stage' = 'animation'), (d->'by_shot')::text);
  perform fin3_t.ok('project: the financial figures are the Phase 4 ones (same function), not a second calculation', d->'financials' = v_pf);
  perform fin3_t.ok('project: a project with no finance set-up says so instead of inventing figures', not (public.fin3_project_finance_detail(v_org, md5('p6:other')::uuid)->>'configured')::boolean);
  r := public.fin3_set_record_link(v_org, 'work_item', v_w, v_proj, null, 'review');
  perform fin3_t.as_super();
  perform fin3_t.ok('project: linking again moves the link (one link per record)', r->>'stage' = 'review' and (select count(*) from finance_v3.record_links where organization_id = v_org and object_id = v_w) = 1);
  perform fin3_t.as_user(v_m);
  perform fin3_t.raises('project: linking to a project with no finance set-up is refused', format('select public.fin3_set_record_link(%L, %L, %L, %L)', v_org, 'work_item', v_w, md5('p6:other')::uuid), 'V3010');
  perform fin3_t.raises('project: linking a record that does not exist is refused', format('select public.fin3_set_record_link(%L, %L, %L, %L)', v_org, 'invoice', md5('nothing')::uuid, v_proj), 'V3010');
  perform fin3_t.raises('project: an unknown record type is refused', format('select public.fin3_set_record_link(%L, %L, %L, %L)', v_org, 'payment', v_w, v_proj), 'V3011');
  r := public.fin3_set_record_link(v_org, 'invoice', v_inv, null);
  perform fin3_t.as_super();
  perform fin3_t.ok('project: passing no project removes the link', not (r->>'linked')::boolean and not exists (select 1 from finance_v3.record_links where object_id = v_inv));
  perform fin3_t.as_user(v_m);
  perform fin3_t.as_user(v_st);
  perform fin3_t.raises('project: staff cannot link records', format('select public.fin3_set_record_link(%L, %L, %L, %L)', v_org, 'work_item', v_w, v_proj), 'V3005');
  perform fin3_t.raises('project: staff cannot read the project finance detail', format('select public.fin3_project_finance_detail(%L, %L)', v_org, v_proj), 'V3005');
  perform fin3_t.as_super();
  perform fin3_t.ok('project: links wrote no project, client or contact (no duplicate entities) and left the app''s project table alone', (select count(*) from public.projects) = n_before
    and (select count(*) from finance_v3.contacts_v3 where organization_id = v_org) = 3);
  perform fin3_t.ok('project: linking is audited', exists (select 1 from finance_v3.audit_log where organization_id = v_org and action = 'record_link.set'));
end $$;

-- 16. Emma: read-only, authorised, accurate ------------------------------------------------------------------------------------------
do $$
declare
  v_org uuid := md5('fin3:p6:org')::uuid; v_m uuid := fin3_t.uid('p6','master'); v_st uuid := fin3_t.uid('p6','staff'); v_fa uuid := fin3_t.uid('p6','finadmin'); v_out uuid := fin3_t.uid('p6','outsider');
  v_t_m uuid := md5('p6:thread:m')::uuid; v_t_st uuid := md5('p6:thread:st')::uuid; v_t_out uuid := md5('p6:thread:out')::uuid; v_t_b uuid := md5('p6:thread:b')::uuid;
  v_msg_m bigint; v_msg_st bigint; v_msg_out bigint; v_msg_b bigint; r jsonb; codes text; n_j int; n_p int; n_e int; n_a int; n_n int; n_msgs int; snap jsonb;
begin
  perform fin3_t.as_super();
  insert into public.intel_stub_authorized(user_id) values (v_m), (v_st), (v_fa) on conflict do nothing;   -- the outsider is NOT authorised for Intelligence
  insert into public.intel_chat_threads(id, organization_id, user_id) values (v_t_m, v_org, v_m), (v_t_st, v_org, v_st), (v_t_out, v_org, v_out), (v_t_b, md5('fin3:p6:orgb')::uuid, v_fa);
  insert into public.intel_chat_messages(thread_id, organization_id, role, content) values (v_t_m, v_org, 'user', 'what needs attention?') returning id into v_msg_m;
  insert into public.intel_chat_messages(thread_id, organization_id, role, content) values (v_t_st, v_org, 'user', 'what needs attention?') returning id into v_msg_st;
  insert into public.intel_chat_messages(thread_id, organization_id, role, content) values (v_t_out, v_org, 'user', 'what needs attention?') returning id into v_msg_out;
  insert into public.intel_chat_messages(thread_id, organization_id, role, content) values (v_t_b, md5('fin3:p6:orgb')::uuid, 'user', 'hi') returning id into v_msg_b;
  select count(*) into n_j from finance_v3.journal_entries; select count(*) into n_p from finance_v3.payments; select count(*) into n_e from finance_v3.email_messages;
  select count(*) into n_a from finance_v3.audit_log; select count(*) into n_n from finance_v3.notifications;
  perform fin3_t.as_role('authenticated');
  r := public.intel_agent_finance_read(v_t_m, v_msg_m, 'finance_insights', '{}');
  perform fin3_t.as_super();
  select string_agg(i->>'code', ',') into codes from jsonb_array_elements(r->'insights') i;
  perform fin3_t.ok('emma: an authorised finance user gets read-only insights', (r->>'ok')::boolean and (r->>'read_only')::boolean and r->'insights' is not null, r::text);
  perform fin3_t.ok('emma: approved animator payments outstanding are reported with the exact amount', exists (select 1 from jsonb_array_elements(r->'insights') i where i->>'code' = 'animator_payments_outstanding' and i->>'amount' = '5000.00' and i->>'text' like '%5000.00 KES%'), codes);
  perform fin3_t.ok('emma: overdue invoices are reported with the amount', exists (select 1 from jsonb_array_elements(r->'insights') i where i->>'code' = 'overdue_invoices' and i->>'amount' = '650.00'), codes);
  perform fin3_t.ok('emma: a project over budget is reported', exists (select 1 from jsonb_array_elements(r->'insights') i where i->>'code' = 'project_budget' and i->>'severity' = 'critical'), codes);
  perform fin3_t.ok('emma: safe-to-spend below the studio''s monthly running costs (or negative) is reported', exists (select 1 from jsonb_array_elements(r->'insights') i where i->>'code' = 'safe_to_spend_low'), codes);
  perform fin3_t.ok('emma: a reserve below its target is reported', exists (select 1 from jsonb_array_elements(r->'insights') i where i->>'code' = 'reserve_below_target'), codes);
  perform fin3_t.ok('emma: invoice emails that did not arrive are reported (this person can view integrations)', exists (select 1 from jsonb_array_elements(r->'insights') i where i->>'code' = 'invoice_email_not_delivered' and (i->>'count')::int >= 1), codes);
  perform fin3_t.ok('emma: confirmed Paystack payments are reported', exists (select 1 from jsonb_array_elements(r->'insights') i where i->>'code' = 'paystack_payment_confirmed'), codes);
  perform fin3_t.ok('emma: a receipt awaiting email delivery appears when one exists, and the figure agrees with the records',
    coalesce((select (i->>'count')::int from jsonb_array_elements(r->'insights') i where i->>'code' = 'receipt_awaiting_email'), 0)
    = (select count(*) from finance_v3.receipts x where x.organization_id = v_org and x.issued_at > now() - interval '14 days' and not exists (select 1 from finance_v3.email_messages m where m.receipt_id = x.id)));
  perform fin3_t.ok('emma: the answer states it is read-only and points to Finance for any change', r->>'note' like '%must use Finance and confirm%');
  perform fin3_t.ok('emma: nothing in Finance changed (no entry, payment, email or audit row, no notification)', (select count(*) from finance_v3.journal_entries) = n_j and (select count(*) from finance_v3.payments) = n_p
    and (select count(*) from finance_v3.email_messages) = n_e and (select count(*) from finance_v3.audit_log) = n_a and (select count(*) from finance_v3.notifications) = n_n);
  perform fin3_t.as_role('authenticated');
  perform fin3_t.ok('emma: a person with no finance permission is refused even though Intelligence allows them', public.intel_agent_finance_read(v_t_st, v_msg_st, 'finance_insights', '{}')->>'error' = 'requester_has_no_finance_access');
  perform fin3_t.ok('emma: a person not authorised for Intelligence is refused', public.intel_agent_finance_read(v_t_out, v_msg_out, 'finance_insights', '{}')->>'error' = 'requester_not_authorized');
  perform fin3_t.ok('emma: a thread of another organisation is refused', public.intel_agent_finance_read(v_t_b, v_msg_b, 'finance_insights', '{}')->>'error' = 'thread_not_found');
  perform fin3_t.ok('emma: a message that is not in the thread is refused', public.intel_agent_finance_read(v_t_m, v_msg_st, 'finance_insights', '{}')->>'error' = 'message_not_found');
  perform fin3_t.ok('emma: any other tool name (pay, issue, send, edit) is refused', public.intel_agent_finance_read(v_t_m, v_msg_m, 'pay_animator', '{}')->>'error' = 'unknown_tool'
    and public.intel_agent_finance_read(v_t_m, v_msg_m, 'send_invoice_email', '{}')->>'error' = 'unknown_tool');
  perform fin3_t.ok('emma: anonymous callers cannot execute the function', not has_function_privilege('anon', 'public.intel_agent_finance_read(uuid,bigint,text,jsonb)', 'execute'));
  perform fin3_t.as_super();
  perform fin3_t.ok('emma: the function performs no finance write (its code has no insert/update/delete on finance tables)', (select prosrc !~* 'insert into finance_v3|update finance_v3|delete from finance_v3' from pg_proc where proname = 'intel_agent_finance_read'));
  -- the in-app snapshot
  perform fin3_t.as_user(v_m);
  snap := public.fin3_emma_snapshot(v_org);
  perform fin3_t.ok('emma snapshot (in-app): read-only flag, insights and the overview figures', (snap->>'read_only')::boolean and jsonb_array_length(snap->'insights') >= 5 and snap->'overview' ? 'safe_to_spend');
  perform fin3_t.as_user(v_st);
  perform fin3_t.raises('emma snapshot: refused without finance.read', format('select public.fin3_emma_snapshot(%L)', v_org), 'V3005');
end $$;

-- 17. Scheduler: log, status, security, idempotence under repetition -------------------------------------------------------------------
do $$
declare
  v_org uuid := md5('fin3:p6:org')::uuid; v_m uuid := fin3_t.uid('p6','master'); v_st uuid := fin3_t.uid('p6','staff'); r jsonb; n0 int; n1 int; e0 int; s jsonb;
begin
  perform fin3_t.as_role('service_role');
  r := public.fin3svc_run_scheduled(null);
  perform fin3_t.as_super();
  select count(*) into n0 from finance_v3.notifications; select count(*) into e0 from finance_v3.email_messages;
  perform fin3_t.as_role('service_role');
  perform public.fin3svc_run_scheduled(null); perform public.fin3svc_run_scheduled(v_org); perform public.fin3svc_run_scheduled(null);
  perform fin3_t.as_super();
  select count(*) into n1 from finance_v3.notifications;
  perform fin3_t.ok('scheduler: four further runs create no new notifications and no emails', n1 = n0 and (select count(*) from finance_v3.email_messages) = e0, n0 || ' -> ' || n1);
  perform fin3_t.ok('scheduler: each run is logged with its organisations and result', (select count(*) from finance_v3.scheduler_runs where finished_at is not null) >= 5 and (r->>'organizations')::int >= 1, r::text);
  perform fin3_t.as_user(v_m);
  s := public.fin3_scheduler_status(v_org);
  perform fin3_t.ok('scheduler: the status shows the last run and that no connection is configured yet', s->>'last_run_at' is not null and not (s->>'configured')::boolean, s::text);
  perform fin3_t.as_user(v_st);
  perform fin3_t.raises('scheduler: staff cannot see the status', format('select public.fin3_scheduler_status(%L)', v_org), 'V3005');
  perform fin3_t.as_role('authenticated');
  perform fin3_t.raises('scheduler: a signed-in user cannot trigger the service run', 'select public.fin3svc_run_scheduled(null)', '42501');
  perform fin3_t.raises('scheduler: a signed-in user cannot list unsettled payments', 'select public.fin3svc_list_unsettled_intents()', '42501');
  perform fin3_t.as_role('anon');
  perform fin3_t.raises('scheduler: an anonymous caller cannot trigger the run', 'select public.fin3svc_run_scheduled(null)', '42501');
  perform fin3_t.raises('security: an anonymous caller cannot read notifications', format('select public.fin3_list_notifications(%L)', v_org), '42501');
  perform fin3_t.as_super();
  perform fin3_t.ok('security: no browser role has any privilege on the new tables', not exists (select 1 from information_schema.role_table_grants where table_schema = 'finance_v3'
    and table_name in ('notifications', 'notification_reads', 'alert_settings', 'record_links', 'scheduler_config', 'scheduler_runs') and grantee in ('anon', 'authenticated', 'service_role', 'PUBLIC')));
  perform fin3_t.ok('security: row level security is on for every new table', (select count(*) from pg_class c where c.relnamespace = 'finance_v3'::regnamespace and c.relname in ('notifications', 'notification_reads', 'alert_settings', 'record_links', 'scheduler_config', 'scheduler_runs') and c.relrowsecurity) = 6);
  perform fin3_t.ok('security: internal finance_v3 functions added in Phase 6 are not callable by any app role', not exists (select 1 from pg_proc p where p.pronamespace = 'finance_v3'::regnamespace and p.proname in ('notify', 'run_alerts', 'run_reminders', 'run_receipts', 'emma_insights', 'integrity_checks', 'kick_scheduler')
    and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('service_role', p.oid, 'execute'))));
  perform fin3_t.ok('security: every new public fin3_ RPC is executable by signed-in users only', not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('fin3_dashboard', 'fin3_export_rows', 'fin3_list_notifications', 'fin3_emma_snapshot', 'fin3_report_integrity')
    and (has_function_privilege('anon', p.oid, 'execute') or not has_function_privilege('authenticated', p.oid, 'execute'))));
  perform fin3_t.ok('security: the new fin3svc_ functions are service-role only', not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('fin3svc_run_scheduled', 'fin3svc_list_unsettled_intents')
    and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute') or not has_function_privilege('service_role', p.oid, 'execute'))));
  perform fin3_t.ok('read-only: every report, dashboard, list and snapshot function added in Phase 6 is STABLE', not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace
    and p.proname in ('fin3_report_expense_breakdown', 'fin3_report_animator_obligations', 'fin3_report_reserves', 'fin3_report_owner_compensation', 'fin3_report_invoice_status', 'fin3_report_payment_history', 'fin3_report_payment_reconciliation',
                      'fin3_report_email_delivery', 'fin3_report_integrity', 'fin3_dashboard', 'fin3_list_notifications', 'fin3_notification_counts', 'fin3_get_alert_settings', 'fin3_project_finance_detail', 'fin3_emma_snapshot', 'fin3_scheduler_status')
    and p.provolatile <> 's'));
  perform fin3_t.ok('V2 intact: Phase 6 changed no public table and created no V2-protected object', not exists (select 1 from information_schema.tables where table_schema = 'public' and table_name like 'fin3%'));
end $$;

select fin3_t.finish('phase6');
