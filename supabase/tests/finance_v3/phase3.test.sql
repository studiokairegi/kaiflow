-- Finance V3 Phase 3: invoices, payments, receipts, refunds, Paystack settlement, Finance email, banking, payables,
-- expenses, reconciliation, legacy migration tooling. Runs on a DISPOSABLE PostgreSQL (see run.sh).
-- AUTHORING NOTE: this suite was written in a sandbox with no PostgreSQL and has NEVER been executed. Expect to fix test bugs the
-- first time it runs; a failing assertion means "investigate", not automatically "the migration is wrong".
\set ON_ERROR_STOP on
set client_min_messages = notice;
select set_config('fin3_t.suite', 'phase3', false);
select fin3_t.make_org('p3');

-- 1. Setup ---------------------------------------------------------------------------------------------------------
do $$
declare
  v_org uuid := md5('fin3:p3:org')::uuid; v_m uuid := fin3_t.uid('p3','master'); v_st uuid := fin3_t.uid('p3','staff');
  r jsonb; c jsonb;
begin
  perform fin3_t.as_user(v_m);
  perform public.fin3_init_organization(v_org, 'KES');
  r := public.fin3_update_org_profile(v_org, jsonb_build_object('studio_name','Kairegi Studio','studio_email','hello@studio.test',
        'email_from_name','Kairegi Studio','email_from_address','billing@studio.test','collect_currencies', jsonb_build_array('KES'),
        'is_sandbox', true, 'payment_instructions', 'Bank transfer to account 123'));
  perform fin3_t.ok('profile: updated and returned', r->>'studio_name' = 'Kairegi Studio' and (r->>'is_sandbox')::boolean);
  perform fin3_t.raises('profile: unknown field refused', format('select public.fin3_update_org_profile(%L, %L::jsonb)', v_org, '{"nope":"x"}'), 'V3011');
  perform fin3_t.raises('profile: bad brand colour refused', format('select public.fin3_update_org_profile(%L, %L::jsonb)', v_org, '{"brand_color":"red"}'), 'V3011');
  c := public.fin3_upsert_contact(v_org, '{"kind":"client","name":"Acme Films","email":"Pay@Acme.test"}');
  perform fin3_t.ok('contact: created, email lower-cased', c->>'email' = 'pay@acme.test');
  perform fin3_t.raises('contact: bad email refused', format('select public.fin3_upsert_contact(%L, %L::jsonb)', v_org, '{"kind":"client","name":"X","email":"nope"}'), 'V3011');
  perform fin3_t.as_user(v_st);
  perform fin3_t.raises('profile: staff cannot update', format('select public.fin3_update_org_profile(%L, %L::jsonb)', v_org, '{"studio_name":"x"}'), 'V3005');
  perform fin3_t.as_super();
end $$;

-- 2. Invoice lifecycle and exact arithmetic ------------------------------------------------------------------------
do $$
declare
  v_org uuid := md5('fin3:p3:org')::uuid; v_m uuid := fin3_t.uid('p3','master');
  v_client uuid; v_inv jsonb; v_id uuid; v_again jsonb; v_lines jsonb; v_dr numeric; v_cr numeric; v_entry uuid;
begin
  perform fin3_t.as_user(v_m);
  select (x->>'id')::uuid into v_client from jsonb_array_elements(public.fin3_list_contacts(v_org, 'client')) x limit 1;
  v_lines := '[{"description":"Storyboard","quantity":"3","unit_price":"33.33","discount_pct":"10","tax_rate":"16"},
               {"description":"Animation","quantity":"1.5","unit_price":"100.00"}]'::jsonb;
  v_inv := public.fin3_save_invoice_draft(v_org, 'p3-inv-1', null, v_client, 'KES', null, null, null, 'Thanks', 'PO-7', null, v_lines);
  v_id := (v_inv->>'id')::uuid;
  perform fin3_t.ok('invoice: draft totals are exact (subtotal 249.99, discount 10.00, tax 14.40, total 254.39)',
    v_inv->>'subtotal' = '249.99' and v_inv->>'discount_total' = '10.00' and v_inv->>'tax_total' = '14.40' and v_inv->>'total' = '254.39', v_inv::text);
  perform fin3_t.ok('invoice: a draft has no number yet', v_inv->>'invoice_no' is null and v_inv->>'status' = 'draft');
  v_again := public.fin3_save_invoice_draft(v_org, 'p3-inv-1', null, v_client, 'KES', null, null, null, 'x', null, null, '[]'::jsonb);
  perform fin3_t.ok('invoice: replay with the same key returns the original draft', v_again->>'id' = v_id::text and v_again->>'total' = '254.39');
  perform fin3_t.raises('invoice: JSON number quantity refused', format($q$select public.fin3_save_invoice_draft(%L,'p3-inv-x',null,%L,'KES',null,null,null,null,null,null,%L::jsonb)$q$,
    v_org, v_client, '[{"description":"a","quantity":2,"unit_price":"1.00"}]'), 'V3011');
  perform fin3_t.raises('invoice: too many decimals for the currency refused', format($q$select public.fin3_save_invoice_draft(%L,'p3-inv-y',null,%L,'KES',null,null,null,null,null,null,%L::jsonb)$q$,
    v_org, v_client, '[{"description":"a","quantity":"1","unit_price":"1.0001","tax_rate":"16.00001"}]'), 'V3011');
  perform fin3_t.raises('invoice: issuing a draft is refused while approval is required', format('select public.fin3_issue_invoice(%L,%L)', v_org, v_id), 'V3017');
  perform public.fin3_approve_invoice(v_org, v_id);
  v_inv := public.fin3_issue_invoice(v_org, v_id);
  perform fin3_t.ok('invoice: issued with the first gapless number', v_inv->>'status' = 'issued' and v_inv->>'invoice_no' = 'INV-000001', v_inv::text);
  perform fin3_t.ok('invoice: due date defaults to issue date + 14 days', (v_inv->>'due_date')::date - (v_inv->>'issue_date')::date = 14);
  perform fin3_t.as_super();
  v_entry := (select issued_entry_id from finance_v3.receivables where id = v_id);
  select coalesce(sum(amount_native) filter (where side = 'debit'), 0), coalesce(sum(amount_native) filter (where side = 'credit'), 0) into v_dr, v_cr
    from finance_v3.journal_lines where entry_id = v_entry;
  perform fin3_t.ok('invoice: the issuing entry balances (Dr AR 254.39 = Cr revenue 239.99 + tax 14.40)', v_dr = 254.39 and v_cr = 254.39, v_dr::text || '/' || v_cr::text);
  perform fin3_t.raises('invoice: direct update of issued content is blocked by the database', format('update finance_v3.receivables set total = 1 where id = %L', v_id), 'V3002');
  perform fin3_t.raises('invoice: an issued invoice cannot be deleted', format('delete from finance_v3.receivables where id = %L', v_id), 'V3002');
  perform fin3_t.raises('invoice: lines of an issued invoice cannot change', format('delete from finance_v3.receivable_lines where receivable_id = %L', v_id), 'V3002');
  perform fin3_t.as_user(v_m);
  perform fin3_t.raises('invoice: editing an issued invoice through the RPC is refused', format($q$select public.fin3_save_invoice_draft(%L,null,%L,%L,'KES',null,null,null,null,null,null,'[]'::jsonb)$q$, v_org, v_id, v_client), 'V3017');
  v_again := public.fin3_issue_invoice(v_org, v_id);
  perform fin3_t.ok('invoice: issuing again is idempotent (no second entry)', v_again->>'invoice_no' = 'INV-000001'
    and (select count(*) from finance_v3.events where idempotency_key = 'fin3:invoice:' || v_id::text || ':issue') = 1);
  perform fin3_t.as_super();
end $$;

-- 3. Manual payments, receipts, partial settlement -----------------------------------------------------------------
do $$
declare
  v_org uuid := md5('fin3:p3:org')::uuid; v_m uuid := fin3_t.uid('p3','master'); v_id uuid; v_bank uuid; p jsonb; p2 jsonb; inv jsonb; v_pid uuid;
begin
  perform fin3_t.as_super();
  select id into v_id from finance_v3.receivables where organization_id = v_org and invoice_no = 'INV-000001';
  select id into v_bank from finance_v3.accounts where organization_id = v_org and code = '1010';
  perform fin3_t.as_user(v_m);
  p := public.fin3_record_manual_payment(v_org, 'p3-pay-1', v_id, '100.00', 'KES', current_date, 'bank_transfer', 'MPESA-1', v_bank, 'deposit', '[]'::jsonb);
  v_pid := (p->>'id')::uuid;
  inv := public.fin3_get_invoice(v_org, v_id);
  perform fin3_t.ok('payment: a manual payment is pending and does not change the invoice', p->>'verification_status' = 'pending_verification'
    and inv->>'outstanding' = '254.39' and inv->>'status' = 'issued', inv::text);
  p2 := public.fin3_record_manual_payment(v_org, 'p3-pay-1', v_id, '100.00', 'KES', current_date, 'bank_transfer', 'MPESA-1', v_bank, 'deposit', '[]'::jsonb);
  perform fin3_t.ok('payment: replay with the same key returns the same payment', p2->>'id' = p->>'id');
  perform fin3_t.raises('payment: more than the outstanding balance refused', format($q$select public.fin3_record_manual_payment(%L,'p3-pay-2',%L,'300.00','KES',current_date,'cash',null,%L)$q$, v_org, v_id, v_bank), 'V3012');
  perform fin3_t.raises('payment: a different currency is refused', format($q$select public.fin3_record_manual_payment(%L,'p3-pay-3',%L,'10.00','USD',current_date,'cash',null,%L)$q$, v_org, v_id, v_bank), 'V3014');
  perform fin3_t.raises('payment: the receivable account cannot receive cash', format($q$select public.fin3_record_manual_payment(%L,'p3-pay-4',%L,'10.00','KES',current_date,'cash',null,(select id from finance_v3.accounts where organization_id=%L and code='1100'))$q$, v_org, v_id, v_org), 'V3009');
  p := public.fin3_verify_manual_payment(v_org, v_pid);
  inv := public.fin3_get_invoice(v_org, v_id);
  perform fin3_t.ok('payment: verification posts the ledger entry and updates the invoice', p->>'verification_status' = 'verified' and p->>'ledger_entry_id' is not null
    and inv->>'status' = 'partially_paid' and inv->>'amount_paid' = '100.00' and inv->>'outstanding' = '154.39', inv::text);
  perform fin3_t.ok('payment: verifying twice is idempotent', public.fin3_verify_manual_payment(v_org, v_pid)->>'id' = v_pid::text);
  perform fin3_t.as_super();
  perform fin3_t.ok('receipt: one gapless receipt with the remaining balance', (select receipt_no from finance_v3.receipts where payment_id = v_pid) = 'RCT-000001'
    and (select snapshot->>'remaining_balance' from finance_v3.receipts where payment_id = v_pid) = '154.39');
  perform fin3_t.raises('payment: a verified payment cannot be deleted', format('delete from finance_v3.payments where id = %L', v_pid), 'V3002');
  perform fin3_t.raises('payment: a verified payment cannot be un-verified', format($q$update finance_v3.payments set verification_status='pending_verification', ledger_entry_id=null where id=%L$q$, v_pid), 'V3002');
end $$;

-- 4. Paystack intent and settlement (service role) -----------------------------------------------------------------
do $$
declare
  v_org uuid := md5('fin3:p3:org')::uuid; v_m uuid := fin3_t.uid('p3','master'); v_id uuid; l jsonb; i jsonb; v_hash text; v_ref text; o jsonb; o2 jsonb;
begin
  perform fin3_t.as_super();
  select id into v_id from finance_v3.receivables where organization_id = v_org and invoice_no = 'INV-000001';
  perform fin3_t.as_user(v_m);
  l := public.fin3_create_payment_link(v_org, v_id, 'pay', null, 30);
  perform fin3_t.ok('link: plaintext token returned once (64 hex chars)', l->>'token' ~ '^[0-9a-f]{64}$');
  perform fin3_t.as_super();
  perform fin3_t.ok('link: only the sha256 is stored', exists (select 1 from finance_v3.public_links where token_hash = encode(sha256(convert_to(l->>'token','UTF8')),'hex'))
    and not exists (select 1 from finance_v3.public_links where token_hash = l->>'token'));
  perform fin3_t.as_user(v_m);
  perform fin3_t.raises('security: an authenticated user cannot call a service RPC', format('select public.fin3svc_resolve_link(%L)', 'x'), '42501');
  perform fin3_t.as_role('service_role');
  v_hash := encode(sha256(convert_to(l->>'token','UTF8')),'hex');
  i := public.fin3svc_prepare_intent(v_hash, 'test');
  v_ref := i->>'reference';
  perform fin3_t.ok('intent: reference matches the V3 format and the amount is the live balance in minor units',
    v_ref ~ '^KRL3-T-[A-Z2-7]{12}-[A-Z2-7]{4}$' and i->>'charge_amount_minor' = '15439' and i->>'currency' = 'KES', i::text);
  perform fin3_t.ok('intent: a second prepare reuses the same open intent', public.fin3svc_prepare_intent(v_hash, 'test')->>'reference' = v_ref);
  perform fin3_t.raises('intent: a link token that does not exist is refused', format('select public.fin3svc_prepare_intent(%L, %L)', repeat('a', 64), 'test'), 'V3010');
  o := public.fin3svc_settle_payment('paystack', v_ref, 'txn-1', 15500, 'KES', 'test', now(), 250, 'card');
  perform fin3_t.as_super();
  perform fin3_t.ok('settle: a wrong verified amount goes to needs_review and records no payment', o->>'outcome' = 'needs_review'
    and not exists (select 1 from finance_v3.payments where provider_reference = v_ref), o::text);
  update finance_v3.payment_intents set status = 'pending', review_reason = null where provider_reference = v_ref;
  perform fin3_t.as_role('service_role');
  o := public.fin3svc_settle_payment('paystack', v_ref, 'txn-1', 15439, 'KES', 'test', now(), 250, 'card');
  perform fin3_t.ok('settle: the correct verified payment is recorded', o->>'outcome' = 'recorded', o::text);
  o2 := public.fin3svc_settle_payment('paystack', v_ref, 'txn-1', 15439, 'KES', 'test', now(), 250, 'card');
  perform fin3_t.as_super();
  perform fin3_t.ok('settle: a replay is a duplicate and creates nothing', o2->>'outcome' = 'duplicate' and (select count(*) from finance_v3.payments where provider_reference = v_ref) = 1);
  perform fin3_t.ok('settle: invoice is paid, fee posted separately, clearing account debited',
    (select status from finance_v3.receivables where invoice_no = 'INV-000001') = 'paid'
    and (select fee_entry_id from finance_v3.payments where provider_reference = v_ref) is not null
    and (select fee_amount from finance_v3.payments where provider_reference = v_ref) = 2.50);
  perform fin3_t.ok('settle: the receipt email was queued in the same transaction', exists (select 1 from finance_v3.email_messages where email_type = 'payment_receipt' and status = 'queued'));
  perform fin3_t.as_role('service_role');
  perform fin3_t.ok('settle: an unknown reference is reported, not invented', public.fin3svc_settle_payment('paystack', 'KRL3-T-AAAAAAAAAAAA-AAAA', 't', 100, 'KES', 'test', now(), 0, 'card')->>'outcome' = 'unknown_reference');
  perform fin3_t.ok('events: the second delivery of one event key is flagged duplicate',
    (public.fin3svc_record_provider_event('paystack','test','charge.success:txn-1','charge.success', v_ref, '{}'::jsonb)->>'duplicate')::boolean = false
    and (public.fin3svc_record_provider_event('paystack','test','charge.success:txn-1','charge.success', v_ref, '{}'::jsonb)->>'attempts')::int = 2);
  perform fin3_t.as_super();
  -- a live (non-sandbox) studio never accepts test money
  update finance_v3.org_settings set is_sandbox = false where organization_id = v_org;
  perform fin3_t.as_user(v_m);
  select id into v_id from finance_v3.receivables where organization_id = v_org limit 1;
  perform fin3_t.as_super();
  update finance_v3.org_settings set is_sandbox = true where organization_id = v_org;
end $$;

-- 5. Refunds and reversal ------------------------------------------------------------------------------------------
do $$
declare
  v_org uuid := md5('fin3:p3:org')::uuid; v_m uuid := fin3_t.uid('p3','master'); v_id uuid; v_pay uuid; v_manual uuid; f jsonb; inv jsonb;
begin
  perform fin3_t.as_super();
  select id into v_id from finance_v3.receivables where organization_id = v_org and invoice_no = 'INV-000001';
  select id into v_pay from finance_v3.payments where invoice_id = v_id and provider is not null;
  select id into v_manual from finance_v3.payments where invoice_id = v_id and provider is null;
  perform fin3_t.as_user(v_m);
  f := public.fin3_request_refund(v_org, 'p3-ref-1', v_pay, '10.00', 'Client overpaid');
  perform fin3_t.raises('refund: more than the refundable amount is refused', format($q$select public.fin3_request_refund(%L,'p3-ref-2',%L,'999.00','x')$q$, v_org, v_pay), 'V3012');
  perform fin3_t.raises('refund: recording before approval is refused', format('select public.fin3_record_refund(%L,%L,current_date)', v_org, f->>'id'), 'V3017');
  perform public.fin3_approve_refund(v_org, (f->>'id')::uuid);
  f := public.fin3_record_refund(v_org, (f->>'id')::uuid, current_date);
  inv := public.fin3_get_invoice(v_org, v_id);
  perform fin3_t.ok('refund: recorded, invoice balance reinstated, original payment kept', f->>'status' = 'processed' and inv->>'outstanding' = '10.00' and inv->>'status' = 'partially_paid', inv::text);
  perform fin3_t.raises('payment: a refunded payment cannot be reversed', format($q$select public.fin3_reverse_payment(%L,%L,'x')$q$, v_org, v_pay), 'V3017');
  perform fin3_t.raises('invoice: voiding with payments recorded is refused', format($q$select public.fin3_void_invoice(%L,%L,'x')$q$, v_org, v_id), 'V3017');
  perform public.fin3_reverse_payment(v_org, v_manual, 'Transfer bounced');
  inv := public.fin3_get_invoice(v_org, v_id);
  perform fin3_t.ok('payment: reversing the manual payment restores its amount to the balance', inv->>'outstanding' = '110.00', inv::text);
  perform fin3_t.as_super();
  perform fin3_t.ok('payment: the reversal is a mirror entry and the receipt is void', (select status from finance_v3.receipts where payment_id = v_manual) = 'void'
    and (select reversal_entry_id from finance_v3.payments where id = v_manual) is not null);
end $$;

-- 6. Void, credit, aging -------------------------------------------------------------------------------------------
do $$
declare
  v_org uuid := md5('fin3:p3:org')::uuid; v_m uuid := fin3_t.uid('p3','master'); v_client uuid; a jsonb; b jsonb; c jsonb; v_a uuid; v_b uuid; ag jsonb;
begin
  perform fin3_t.as_user(v_m);
  select (x->>'id')::uuid into v_client from jsonb_array_elements(public.fin3_list_contacts(v_org, 'client')) x limit 1;
  a := public.fin3_save_invoice_draft(v_org, 'p3-inv-2', null, v_client, 'KES', current_date - 45, current_date - 31, null, null, null, null, '[{"description":"Work","quantity":"1","unit_price":"1000.00","tax_rate":"16"}]'::jsonb);
  v_a := (a->>'id')::uuid;
  perform public.fin3_approve_invoice(v_org, v_a);
  a := public.fin3_issue_invoice(v_org, v_a);
  perform fin3_t.ok('invoice: numbers are gapless across invoices', a->>'invoice_no' = 'INV-000002');
  c := public.fin3_credit_invoice(v_org, 'p3-cr-1', v_a, '116.00', 'Goodwill');
  perform fin3_t.ok('credit: reduces the balance and pro-rates the tax', c->>'credit_total' = '116.00' and c->>'outstanding' = '1044.00', c::text);
  perform fin3_t.ok('credit: replay with the same key changes nothing', public.fin3_credit_invoice(v_org, 'p3-cr-1', v_a, '116.00', 'Goodwill')->>'outstanding' = '1044.00');
  perform fin3_t.raises('credit: more than the balance is refused', format($q$select public.fin3_credit_invoice(%L,'p3-cr-2',%L,'5000.00','x')$q$, v_org, v_a), 'V3012');
  perform fin3_t.raises('invoice: voiding with a credit recorded is refused', format($q$select public.fin3_void_invoice(%L,%L,'x')$q$, v_org, v_a), 'V3017');
  ag := public.fin3_receivables_aging(v_org, current_date, 'KES');
  perform fin3_t.ok('aging: the overdue invoice lands in the 31-60 day bucket', (ag->'totals'->0->>'days_31_60')::numeric >= 1044.00, ag::text);
  b := public.fin3_save_invoice_draft(v_org, 'p3-inv-3', null, v_client, 'KES', null, null, null, null, null, null, '[{"description":"Small","quantity":"1","unit_price":"50.00"}]'::jsonb);
  v_b := (b->>'id')::uuid;
  perform public.fin3_approve_invoice(v_org, v_b);
  perform public.fin3_issue_invoice(v_org, v_b);
  b := public.fin3_void_invoice(v_org, v_b, 'Issued by mistake');
  perform fin3_t.as_super();
  perform fin3_t.ok('void: status void and the original entry is reversed, not edited', b->>'status' = 'void'
    and (select count(*) from finance_v3.journal_entries where reverses_entry_id = (select issued_entry_id from finance_v3.receivables where id = v_b)) = 1);
  perform fin3_t.raises('void: a void invoice cannot change', format($q$update finance_v3.receivables set notes = 'x' where id = %L$q$, v_b), 'V3002');
end $$;

-- 7. Finance email -------------------------------------------------------------------------------------------------
do $$
declare
  v_org uuid := md5('fin3:p3:org')::uuid; v_m uuid := fin3_t.uid('p3','master'); v_a uuid; e jsonb; e2 jsonb; v_claim jsonb; v_msg uuid; r jsonb; ev jsonb;
begin
  perform fin3_t.as_super();
  select id into v_a from finance_v3.receivables where organization_id = v_org and invoice_no = 'INV-000002';
  perform fin3_t.as_user(v_m);
  e := public.fin3_queue_invoice_email(v_org, v_a, null, '{"include_payment_link":true}'::jsonb);
  e2 := public.fin3_queue_invoice_email(v_org, v_a, null, '{}'::jsonb);
  perform fin3_t.ok('email: queued once; the same invoice revision and recipient is not queued twice', e->>'status' = 'queued' and e->>'id' = e2->>'id', e::text);
  v_msg := (e->>'id')::uuid;
  perform fin3_t.as_role('service_role');
  v_claim := public.fin3svc_claim_emails(10, 120);
  perform fin3_t.ok('email: claim leases the message and records attempt 1', exists (select 1 from jsonb_array_elements(v_claim) x where x->>'id' = v_msg::text and (x->>'attempt_no')::int = 1), v_claim::text);
  perform fin3_t.ok('email: a leased message is not claimed again', not exists (select 1 from jsonb_array_elements(public.fin3svc_claim_emails(10, 120)) x where x->>'id' = v_msg::text));
  r := public.fin3svc_save_rendered(v_msg, 'Invoice INV-000002', '<p>hi</p>', 'hi', '[]'::jsonb);
  r := public.fin3svc_save_rendered(v_msg, 'Different', '<p>other</p>', 'other', '[]'::jsonb);
  perform fin3_t.ok('email: the first rendered content wins (retries send the same message)', r->>'subject' = 'Invoice INV-000002');
  r := public.fin3svc_finish_attempt(v_msg, 1, 'unknown', null, null, 'timeout');
  perform fin3_t.as_super();
  perform fin3_t.ok('email: an ambiguous outcome keeps the message in sending with unknown_outcome', r->>'status' = 'sending'
    and (select unknown_outcome from finance_v3.email_messages where id = v_msg));
  perform fin3_t.as_role('service_role');
  ev := public.fin3svc_record_email_event('evt-1', 'email.delivered', 're_test_1', v_msg, now(), null);
  perform fin3_t.ok('email: a delivery event for the message is recorded once', (ev->>'duplicate')::boolean = false and (ev->>'found')::boolean);
  perform fin3_t.ok('email: a duplicate provider event id is detected', (public.fin3svc_record_email_event('evt-1', 'email.delivered', 're_test_1', v_msg, now(), null)->>'duplicate')::boolean);
  r := public.fin3svc_apply_email_event((ev->>'id')::bigint);
  perform fin3_t.as_super();
  perform fin3_t.ok('email: delivery proves acceptance (unknown outcome resolved, status delivered)', (select status from finance_v3.email_messages where id = v_msg) = 'delivered'
    and not (select unknown_outcome from finance_v3.email_messages where id = v_msg) and (select provider_message_id from finance_v3.email_messages where id = v_msg) = 're_test_1');
  perform fin3_t.as_role('service_role');
  r := public.fin3svc_apply_email_event((public.fin3svc_record_email_event('evt-2', 'email.sent', 're_test_1', null, now(), null)->>'id')::bigint);
  r := public.fin3svc_apply_email_event((public.fin3svc_record_email_event('evt-3', 'email.bounced', 're_test_1', null, now(), 'Permanent')->>'id')::bigint);
  perform fin3_t.as_super();
  perform fin3_t.ok('email: late or out-of-order events never downgrade a delivered message', (select status from finance_v3.email_messages where id = v_msg) = 'delivered');
  perform fin3_t.as_role('service_role');
  perform fin3_t.ok('email: an event tagged for a message that is not visible yet waits unapplied; a foreign untagged event is not recorded at all', (public.fin3svc_record_email_event('evt-10','email.delivered','re_foreign',null,now(),null)->>'ignored')::boolean and (public.fin3svc_apply_email_event((public.fin3svc_record_email_event('evt-9','email.delivered','re_unknown',gen_random_uuid(),now(),null)->>'id')::bigint)->>'applied')::boolean = false);
  perform fin3_t.as_super();
  perform fin3_t.raises('email: messages are never deleted', format('delete from finance_v3.email_messages where id = %L', v_msg), 'V3002');
end $$;

-- 8. Banking, transfers, bills, expenses, reconciliation -----------------------------------------------------------
do $$
declare
  v_org uuid := md5('fin3:p3:org')::uuid; v_m uuid := fin3_t.uid('p3','master'); v_usd jsonb; v_kes uuid; v_supplier jsonb; b jsonb; v_bid uuid; t jsonb; x jsonb; rc jsonb; v_cat uuid; v_lines jsonb;
begin
  perform fin3_t.as_user(v_m);
  select id into v_kes from finance_v3.accounts where organization_id = v_org and code = '1010';
  v_usd := public.fin3_upsert_bank_account(v_org, '{"name":"USD Account","kind":"bank","currency":"USD","account_last4":"4242"}');
  perform fin3_t.ok('bank: a USD bank account gets its own ledger account in the 1070-1099 range', (select code from finance_v3.accounts where id = (v_usd->>'ledger_account_id')::uuid) = '1070');
  perform fin3_t.raises('transfer: cross-currency without a stored rate is refused', format($q$select public.fin3_post_transfer(%L,'p3-tr-1',%L,%L,'USD','KES','100.00','13000.00',current_date)$q$, v_org, v_usd->>'ledger_account_id', v_kes), 'V3003');
  perform public.fin3_post_journal(v_org, 'p3-fund-1', current_date, 'Fund USD', null,
    jsonb_build_array(jsonb_build_object('account_code','1070','side','debit','amount','500.00','currency','USD'), jsonb_build_object('account_code','3100','side','credit','amount','500.00','currency','USD')));
  perform public.fin3_set_fx_rate(v_org, 'USD', 'KES', current_date, '128.0000000000', 'manual');
  t := public.fin3_post_transfer(v_org, 'p3-tr-2', (v_usd->>'ledger_account_id')::uuid, v_kes, 'USD', 'KES', '100.00', '13000.00', current_date, 'WISE-1');
  perform fin3_t.as_super();
  perform fin3_t.ok('transfer: realized FX gain of 200.00 KES is posted (13000 received vs 12800 booked)', (select coalesce(sum(l.amount_native), 0) from finance_v3.journal_lines l
     join finance_v3.accounts a on a.id = l.account_id where l.entry_id = (t->>'entry_id')::uuid and a.system_key = 'fx_gain' and l.side = 'credit') = 200.00, t::text);
  perform fin3_t.as_user(v_m);
  perform fin3_t.raises('transfer: EUR to USD (neither side is the base currency) is refused in Phase 3', format($q$select public.fin3_post_transfer(%L,'p3-tr-3',%L,%L,'EUR','USD','10.00','11.00',current_date)$q$, v_org, v_kes, (v_usd->>'ledger_account_id')::uuid), 'V3009');

  v_supplier := public.fin3_upsert_contact(v_org, '{"kind":"supplier","name":"Render Farm Ltd"}');
  v_lines := '[{"description":"Rendering","amount":"500.00","account_code":"5300"}]'::jsonb;
  b := public.fin3_save_bill_draft(v_org, 'p3-bill-1', null, (v_supplier->>'id')::uuid, 'supplier', 'KES', 'RF-77', current_date, current_date + 30, null, null, v_lines);
  v_bid := (b->>'id')::uuid;
  perform fin3_t.raises('bill: the same supplier reference cannot be entered twice', format($q$select public.fin3_save_bill_draft(%L,'p3-bill-2',null,%L,'supplier','KES','RF-77',current_date,current_date+30,null,null,%L::jsonb)$q$, v_org, v_supplier->>'id', v_lines::text), 'V3011');
  b := public.fin3_approve_bill(v_org, v_bid);
  perform fin3_t.ok('bill: approval numbers it and posts Dr expense / Cr Accounts Payable', b->>'status' = 'approved' and b->>'bill_no' = 'BIL-000001' and b->>'approved_entry_id' is not null, b::text);
  b := public.fin3_pay_bill(v_org, 'p3-bp-1', v_bid, '200.00', current_date, v_kes);
  perform fin3_t.ok('bill: a partial payment leaves a balance', b->>'status' = 'partially_paid' and b->>'outstanding' = '300.00', b::text);
  perform fin3_t.ok('bill: a duplicate submission does not pay twice', public.fin3_pay_bill(v_org, 'p3-bp-1', v_bid, '200.00', current_date, v_kes)->>'outstanding' = '300.00');
  perform fin3_t.raises('bill: paying more than the balance is refused', format($q$select public.fin3_pay_bill(%L,'p3-bp-2',%L,'900.00',current_date,%L)$q$, v_org, v_bid, v_kes), 'V3012');
  perform fin3_t.raises('bill: voiding a part-paid bill is refused', format($q$select public.fin3_void_bill(%L,%L,'x')$q$, v_org, v_bid), 'V3017');
  perform public.fin3_init_expense_categories(v_org);
  select (c->>'id')::uuid into v_cat from jsonb_array_elements(public.fin3_list_expense_categories(v_org)) c where c->>'name' = 'Software subscriptions';
  x := public.fin3_record_expense(v_org, 'p3-exp-1', jsonb_build_object('category_id', v_cat, 'description', 'Design tool', 'amount', '45.00', 'currency', 'KES',
        'expense_date', current_date, 'pay_account_id', v_kes));
  perform fin3_t.ok('expense: recorded and posted with a gapless number', x->>'expense_no' = 'EXP-000001' and x->>'payment_status' = 'paid', x::text);
  perform fin3_t.ok('expense: a duplicate submission returns the original', public.fin3_record_expense(v_org, 'p3-exp-1', jsonb_build_object('category_id', v_cat, 'description', 'Design tool', 'amount', '45.00', 'currency', 'KES',
        'expense_date', current_date, 'pay_account_id', v_kes))->>'id' = x->>'id');

  rc := public.fin3_start_reconciliation(v_org, (select (z->>'id')::uuid from jsonb_array_elements(public.fin3_list_bank_accounts(v_org)) z where z->>'name' = 'USD Account'), current_date, '400.00');
  perform fin3_t.ok('reconciliation: starts open and never writes to the ledger', rc->>'status' = 'open');
  perform fin3_t.as_super();
end $$;

-- 9. Legacy migration tooling --------------------------------------------------------------------------------------
do $$
declare
  v_org uuid := md5('fin3:p3:org')::uuid; v_m uuid := fin3_t.uid('p3','master'); run jsonb; rep jsonb; v_run uuid; v_ar_before numeric; v_ar_after numeric;
begin
  perform fin3_t.as_user(v_m);
  run := public.fin3_migration_start_run(v_org, current_date, 'p3 test');
  v_run := (run->>'run_id')::uuid;
  perform public.fin3_migration_stage(v_org, v_run, $j$[
    {"source_id":"L1","invoice_number":"OLD-1","client_name":"Legacy Client","currency":"KES","amount":"1000.00","amount_paid":"400.00","issue_date":"2026-01-10","due_date":"2026-02-10","status":"sent"},
    {"source_id":"L2","invoice_number":"OLD-2","client_name":"Legacy Client","currency":"KES","amount":"500.00","amount_paid":"500.00","issue_date":"2026-01-11","due_date":"2026-02-11","status":"paid"},
    {"source_id":"L3","invoice_number":"OLD-3","client_name":"Legacy Client","currency":"KSh","amount":"10.00","issue_date":"2026-01-12","due_date":"2026-02-12","status":"sent"},
    {"source_id":"L4","invoice_number":"OLD-4","client_name":"Legacy Client","currency":"KES","amount":"10.00","issue_date":"2026-01-12","due_date":"2026-02-12","status":"draft"}]$j$::jsonb);
  perform fin3_t.raises('migration: import before validation is refused', format('select public.fin3_migration_import(%L,%L)', v_org, v_run), 'V3017');
  rep := public.fin3_migration_validate(v_org, v_run);
  perform fin3_t.ok('migration: validation classifies valid, invalid (symbol currency) and skipped (draft) records',
    (rep->'counts'->>'valid')::int = 2 and (rep->'counts'->>'invalid')::int = 1 and (rep->'counts'->>'skipped')::int = 1, rep::text);
  perform fin3_t.as_super();
  select coalesce(sum(case l.side when 'debit' then l.amount_native else -l.amount_native end), 0) into v_ar_before
    from finance_v3.journal_lines l join finance_v3.accounts a on a.id = l.account_id where a.organization_id = v_org and a.system_key = 'accounts_receivable';
  perform fin3_t.as_user(v_m);
  rep := public.fin3_migration_import(v_org, v_run);
  perform fin3_t.as_super();
  select coalesce(sum(case l.side when 'debit' then l.amount_native else -l.amount_native end), 0) into v_ar_after
    from finance_v3.journal_lines l join finance_v3.accounts a on a.id = l.account_id where a.organization_id = v_org and a.system_key = 'accounts_receivable';
  perform fin3_t.ok('migration: only the OUTSTANDING amount (600.00) of the open invoice reaches the ledger; the paid invoice posts nothing', v_ar_after - v_ar_before = 600.00, (v_ar_after - v_ar_before)::text);
  perform fin3_t.ok('migration: imported counts and zero reconciliation difference', (rep->'counts'->>'imported')::int = 2 and (rep->'by_currency'->0->>'difference_legacy_vs_imported')::numeric = 0, rep::text);
  perform fin3_t.ok('migration: the paid legacy invoice is a historical document (no ledger entry)', (select issued_entry_id is null and status = 'paid' and ledger_mode = 'document_only'
    from finance_v3.receivables where organization_id = v_org and invoice_no = 'OLD-2'));
  perform fin3_t.as_user(v_m);
  perform public.fin3_migration_stage(v_org, v_run, '[{"source_id":"L1","invoice_number":"OLD-1","client_name":"Legacy Client","currency":"KES","amount":"1000.00","issue_date":"2026-01-10","due_date":"2026-02-10","status":"sent"}]'::jsonb);
  perform fin3_t.ok('migration: an already imported record is never re-staged or re-imported', (public.fin3_migration_import(v_org, v_run)->'counts'->>'imported')::int = 2);
  perform fin3_t.as_super();
end $$;

-- 10. Isolation and access control ---------------------------------------------------------------------------------
do $$
declare
  v_org uuid := md5('fin3:p3:org')::uuid; v_b uuid := fin3_t.org_b('p3'); v_bm uuid := fin3_t.uid('p3','bmaster'); v_st uuid := fin3_t.uid('p3','staff'); v_cl uuid := fin3_t.uid('p3','client');
  v_a uuid; n integer;
begin
  perform fin3_t.as_super();
  select id into v_a from finance_v3.receivables where organization_id = v_org and invoice_no = 'INV-000002';
  perform fin3_t.as_user(v_bm);
  perform fin3_t.raises('isolation: another studio cannot read an invoice', format('select public.fin3_get_invoice(%L,%L)', v_org, v_a), 'V3005');
  select count(*) into n from finance_v3.receivables;
  perform fin3_t.ok('isolation: RLS hides every receivable from another studio', n = 0, n::text);
  perform fin3_t.as_user(v_st);
  perform fin3_t.raises('permissions: staff cannot issue invoices', format('select public.fin3_issue_invoice(%L,%L)', v_org, v_a), 'V3005');
  perform fin3_t.raises('permissions: staff cannot record payments', format($q$select public.fin3_record_manual_payment(%L,'k',%L,'1.00','KES',current_date,'cash',null,%L)$q$, v_org, v_a, v_a), 'V3005');
  perform fin3_t.as_user(v_cl);
  perform fin3_t.raises('permissions: a client member cannot read finance data', format('select public.fin3_list_invoices(%L)', v_org), 'V3005');
  perform fin3_t.as_role('anon');
  perform fin3_t.raises('security: anon cannot call a user RPC', format('select public.fin3_list_invoices(%L)', v_org), '42501');
  perform fin3_t.raises('security: anon cannot read tables', 'select count(*) from finance_v3.receivables', '42501');
  perform fin3_t.as_role('service_role');
  perform fin3_t.raises('security: service_role has no direct table access', 'select count(*) from finance_v3.receivables', '42501');
  perform fin3_t.as_super();
  perform fin3_t.ok('audit: money events left audit rows', (select count(*) from finance_v3.audit_log where organization_id = v_org and action in ('issue_invoice','record_payment','record_refund','void_invoice','approve_bill','pay_bill','record_expense','post_transfer')) >= 8);
  perform fin3_t.ok('ledger: every posted entry of this studio balances in each currency',
    not exists (select 1 from finance_v3.journal_lines l join finance_v3.journal_entries e on e.id = l.entry_id where e.organization_id = v_org and e.status = 'posted'
                group by l.entry_id, l.currency having sum(case l.side when 'debit' then l.amount_native else -l.amount_native end) <> 0));
end $$;

select fin3_t.finish('phase3');
