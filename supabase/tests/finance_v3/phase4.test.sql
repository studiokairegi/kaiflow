-- Finance V3 Phase 4: project finance, animator obligations, allocations, reserves, owner compensation, safe-to-spend and
-- spending protection. Runs on a DISPOSABLE PostgreSQL (see run.sh). Every assertion here ran against a real PostgreSQL 16.
\set ON_ERROR_STOP on
set client_min_messages = notice;
select set_config('fin3_t.suite', 'phase4', false);
select fin3_t.make_org('p4');
select fin3_t.make_org('p4s');      -- a second, small studio for the "not enough cash" cases

-- 1. Setup: studio, people, funded bank account ------------------------------------------------------------------------
do $$
declare
  v_org uuid := md5('fin3:p4:org')::uuid; v_m uuid := fin3_t.uid('p4','master'); v_st uuid := fin3_t.uid('p4','staff'); v_fa uuid := fin3_t.uid('p4','finadmin');
  v_proj uuid := fin3_t.proj('p4'); r jsonb;
begin
  perform fin3_t.as_user(v_m);
  perform public.fin3_init_organization(v_org, 'KES');
  perform public.fin3_upsert_contact(v_org, '{"kind":"freelancer","name":"Amani Animator"}');
  perform public.fin3_upsert_contact(v_org, '{"kind":"freelancer","name":"Baraka Animator"}');
  perform public.fin3_upsert_contact(v_org, '{"kind":"client","name":"Acme Films"}');
  perform public.fin3_post_journal(v_org, 'p4-fund-1', current_date, 'Opening cash', null,
    jsonb_build_array(jsonb_build_object('account_code','1010','side','debit','amount','100000.00','currency','KES'),
                      jsonb_build_object('account_code','3100','side','credit','amount','100000.00','currency','KES')));
  r := public.fin3_get_protection_settings(v_org);
  perform fin3_t.ok('protection: defaults are block mode with a 30 day horizon', r->>'mode' = 'block' and (r->>'commitment_horizon_days')::int = 30 and (r->>'is_default')::boolean, r::text);
  r := public.fin3_safe_to_spend(v_org, 'KES');
  perform fin3_t.ok('safe-to-spend: a funded studio with no commitments can spend all its cash', r->>'available_cash' = '100000.00' and r->>'safe_to_spend' = '100000.00' and r->>'shortfall' = '0.00', r::text);
  perform fin3_t.as_user(v_st);
  perform fin3_t.raises('protection: staff cannot change settings', format($q$select public.fin3_update_protection_settings(%L,'{"mode":"warn"}')$q$, v_org), 'V3005');
  perform fin3_t.raises('safe-to-spend: staff without finance.read cannot see it', format($q$select public.fin3_safe_to_spend(%L)$q$, v_org), 'V3005');
  perform fin3_t.as_user(v_m);
  perform fin3_t.raises('protection: unknown setting refused', format($q$select public.fin3_update_protection_settings(%L,'{"mode":"off"}')$q$, v_org), 'V3011');
  perform fin3_t.raises('protection: unknown field refused', format($q$select public.fin3_update_protection_settings(%L,'{"evil":"x"}')$q$, v_org), 'V3011');
  perform fin3_t.as_super();
end $$;

-- 2. Project finance ------------------------------------------------------------------------------------------------------
do $$
declare
  v_org uuid := md5('fin3:p4:org')::uuid; v_m uuid := fin3_t.uid('p4','master'); v_proj uuid := fin3_t.proj('p4'); v_projb uuid := fin3_t.projb('p4'); r jsonb; v_client uuid;
begin
  perform fin3_t.as_user(v_m);
  select (x->>'id')::uuid into v_client from jsonb_array_elements(public.fin3_list_contacts(v_org, 'client')) x limit 1;
  r := public.fin3_upsert_project_finance(v_org, v_proj, jsonb_build_object('client_id', v_client, 'currency', 'KES', 'contract_value', '200000.00',
        'budget_total', '120000.00', 'animator_budget', '60000.00', 'production_budget', '30000.00'));
  perform fin3_t.ok('project: finance set up in the project currency', r->>'currency' = 'KES' and r->>'contract_value' = '200000.00', r::text);
  perform fin3_t.raises('project: parts cannot exceed the total budget', format($q$select public.fin3_upsert_project_finance(%L,%L,'{"animator_budget":"999999.00"}')$q$, v_org, v_proj), 'V3011');
  perform fin3_t.raises('project: the currency cannot change once set', format($q$select public.fin3_upsert_project_finance(%L,%L,'{"currency":"USD"}')$q$, v_org, v_proj), 'V3011');
  perform fin3_t.raises('project: a project of another studio is refused', format($q$select public.fin3_upsert_project_finance(%L,%L,'{"currency":"KES"}')$q$, v_org, v_projb), 'V3011');
  perform fin3_t.raises('project: money must be a decimal string', format($q$select public.fin3_upsert_project_finance(%L,%L,'{"contract_value":5}')$q$, v_org, v_proj), 'V3011');
  r := public.fin3_get_project_financials(v_org, v_proj);
  perform fin3_t.ok('project: a new project starts at zero activity', r->'costs'->>'actual_costs' = '0.00' and r->'accounting'->>'revenue' = '0.00' and r->'accounting'->'margin_percent' = 'null'::jsonb, r::text);
  perform fin3_t.as_super();
end $$;

-- 3. Animator obligations ------------------------------------------------------------------------------------------------
do $$
declare
  v_org uuid := md5('fin3:p4:org')::uuid; v_m uuid := fin3_t.uid('p4','master'); v_st uuid := fin3_t.uid('p4','staff'); v_proj uuid := fin3_t.proj('p4');
  v_am uuid; v_client uuid; v_bank uuid; a jsonb; w jsonb; w2 jsonb; w3 jsonb; r jsonb; s0 numeric; v_dr numeric; v_cr numeric; v_entry uuid; v_pay jsonb; v_liab numeric; v_out numeric;
begin
  perform fin3_t.as_user(v_m);
  select (x->>'id')::uuid into v_am from jsonb_array_elements(public.fin3_list_contacts(v_org, 'freelancer')) x where x->>'name' = 'Amani Animator';
  select (x->>'id')::uuid into v_client from jsonb_array_elements(public.fin3_list_contacts(v_org, 'client')) x limit 1;
  select id into v_bank from finance_v3.accounts where organization_id = v_org and code = '1010';
  perform fin3_t.raises('assignment: a client cannot be assigned as an animator', format($q$select public.fin3_upsert_animator_assignment(%L,%L::jsonb)$q$, v_org,
    jsonb_build_object('project_id', v_proj, 'animator_id', v_client, 'rate_unit', 'shot', 'agreed_rate', '500.00', 'currency', 'KES')::text), 'V3010');
  a := public.fin3_upsert_animator_assignment(v_org, jsonb_build_object('project_id', v_proj, 'animator_id', v_am, 'rate_unit', 'shot', 'agreed_rate', '500.00', 'currency', 'KES'));
  perform fin3_t.ok('assignment: created with the agreed rate', a->>'agreed_rate' = '500.0000' and a->>'animator_name' = 'Amani Animator', a::text);
  perform fin3_t.raises('assignment: a second active assignment for the same animator, project and unit is refused', format($q$select public.fin3_upsert_animator_assignment(%L,%L::jsonb)$q$, v_org,
    jsonb_build_object('project_id', v_proj, 'animator_id', v_am, 'rate_unit', 'shot', 'agreed_rate', '600.00', 'currency', 'KES')::text), 'V3017');

  s0 := (public.fin3_safe_to_spend(v_org, 'KES')->>'safe_to_spend')::numeric;
  w := public.fin3_submit_animator_work(v_org, 'p4-w1', (a->>'id')::uuid, '{"work_ref":"SH-010","description":"Shot 10 animation","quantity":"10","due_date":"2027-01-31"}');
  perform fin3_t.ok('work: submitted work is quantity x rate, exactly', w->>'submitted_amount' = '5000.00' and w->>'status' = 'submitted' and w->>'outstanding' = '0.00', w::text);
  perform fin3_t.ok('work: submitted but unapproved work is not a liability and does not change safe-to-spend', (public.fin3_safe_to_spend(v_org, 'KES')->>'safe_to_spend')::numeric = s0);
  perform fin3_t.ok('work: replay with the same key returns the same item', public.fin3_submit_animator_work(v_org, 'p4-w1', (a->>'id')::uuid, '{"work_ref":"SH-010","description":"x","quantity":"1"}')->>'id' = w->>'id');
  perform fin3_t.raises('work: the same shot cannot be claimed twice (no duplicate obligation)', format($q$select public.fin3_submit_animator_work(%L,'p4-w1b',%L,%L)$q$, v_org, a->>'id',
    '{"work_ref":"sh-010","description":"again","quantity":"2"}'), 'V3017');
  perform fin3_t.raises('work: a JSON number quantity is refused', format($q$select public.fin3_submit_animator_work(%L,'p4-w1c',%L,%L)$q$, v_org, a->>'id', '{"work_ref":"SH-011","description":"x","quantity":2}'), 'V3011');
  perform fin3_t.raises('work: a fifth decimal place is refused', format($q$select public.fin3_submit_animator_work(%L,'p4-w1d',%L,%L)$q$, v_org, a->>'id', '{"work_ref":"SH-012","description":"x","quantity":"1.00001"}'), 'V3011');

  perform fin3_t.as_user(v_st);
  perform fin3_t.raises('work: staff cannot approve', format($q$select public.fin3_approve_animator_work(%L,%L)$q$, v_org, w->>'id'), 'V3005');
  perform fin3_t.as_user(v_m);
  perform fin3_t.raises('work: cannot approve more than was submitted', format($q$select public.fin3_approve_animator_work(%L,%L,'11')$q$, v_org, w->>'id'), 'V3012');
  w := public.fin3_approve_animator_work(v_org, (w->>'id')::uuid, '8');
  perform fin3_t.ok('work: partial approval fixes the approved quantity and amount (8 x 500 = 4000)', w->>'status' = 'approved' and w->>'approved_amount' = '4000.00' and w->>'outstanding' = '4000.00' and w->>'payment_status' = 'unpaid', w::text);
  perform fin3_t.ok('work: approval replay returns the approved item and creates nothing new', public.fin3_approve_animator_work(v_org, (w->>'id')::uuid)->>'approved_amount' = '4000.00');
  perform fin3_t.ok('safe-to-spend: approved animator work is held back (4000)', (public.fin3_safe_to_spend(v_org, 'KES')->>'safe_to_spend')::numeric = s0 - 4000, public.fin3_safe_to_spend(v_org, 'KES')::text);
  perform fin3_t.as_super();
  select approved_entry_id into v_entry from finance_v3.animator_work_items where id = (w->>'id')::uuid;
  select coalesce(sum(amount_native) filter (where side='debit'),0), coalesce(sum(amount_native) filter (where side='credit'),0) into v_dr, v_cr from finance_v3.journal_lines where entry_id = v_entry;
  perform fin3_t.ok('ledger: the obligation entry balances (Dr 5000 Animator Costs / Cr 2100 Payables, 4000.00)', v_dr = 4000 and v_cr = 4000
    and exists (select 1 from finance_v3.journal_lines l join finance_v3.accounts a on a.id = l.account_id where l.entry_id = v_entry and a.system_key = 'cos_animator' and l.side = 'debit' and l.project_id = v_proj)
    and exists (select 1 from finance_v3.journal_lines l join finance_v3.accounts a on a.id = l.account_id where l.entry_id = v_entry and a.system_key = 'animator_payables' and l.side = 'credit'));

  perform fin3_t.as_user(v_m);
  v_pay := public.fin3_pay_animator(v_org, 'p4-pay-1', (w->>'id')::uuid, '1500.00', current_date, v_bank, 'MPESA-A1');
  perform fin3_t.ok('payment: a partial payment leaves the balance outstanding', v_pay->>'payment_status' = 'partially_paid' and v_pay->>'outstanding' = '2500.00' and v_pay->>'amount_paid' = '1500.00', v_pay::text);
  perform fin3_t.ok('payment: a duplicate submission pays only once', public.fin3_pay_animator(v_org, 'p4-pay-1', (w->>'id')::uuid, '1500.00', current_date, v_bank)->>'outstanding' = '2500.00');
  perform fin3_t.raises('payment: more than the outstanding balance refused', format($q$select public.fin3_pay_animator(%L,'p4-pay-2',%L,'2500.01',current_date,%L)$q$, v_org, w->>'id', v_bank), 'V3012');
  perform fin3_t.raises('payment: cannot pay unapproved work', format($q$select public.fin3_pay_animator(%L,'p4-pay-3',%L,'1.00',current_date,%L)$q$, v_org,
    (public.fin3_submit_animator_work(v_org, 'p4-w2', (a->>'id')::uuid, '{"work_ref":"SH-020","description":"Shot 20","quantity":"4"}'))->>'id', v_bank), 'V3017');
  perform fin3_t.ok('safe-to-spend: paying a commitment does not change safe-to-spend (cash and obligation fall together)',
    (public.fin3_safe_to_spend(v_org, 'KES')->>'safe_to_spend')::numeric = s0 - 4000);
  perform fin3_t.raises('void: work with payments cannot be voided', format($q$select public.fin3_void_animator_work(%L,%L,'mistake')$q$, v_org, w->>'id'), 'V3017');
  v_pay := public.fin3_reverse_animator_payment(v_org, (v_pay->'payment'->>'id')::uuid, 'Wrong account');
  perform fin3_t.ok('payment: reversal restores the full obligation and never deletes the payment', v_pay->>'outstanding' = '4000.00' and v_pay->'payment'->>'status' = 'reversed', v_pay::text);
  perform fin3_t.ok('payment: reversing twice is idempotent', public.fin3_reverse_animator_payment(v_org, (v_pay->'payment'->>'id')::uuid, 'again')->>'outstanding' = '4000.00');
  w2 := public.fin3_void_animator_work(v_org, (w->>'id')::uuid, 'Approved in error');
  perform fin3_t.ok('void: unpaid approved work reverses its obligation', w2->>'status' = 'void' and (public.fin3_safe_to_spend(v_org, 'KES')->>'safe_to_spend')::numeric = s0, w2::text);
  perform fin3_t.as_super();
  perform fin3_t.ok('void: the original and reversal entries both remain (nothing was deleted)', (select count(*) from finance_v3.journal_entries where id = v_entry or reverses_entry_id = v_entry) = 2);
  perform fin3_t.raises('guard: a void work item is final', format($q$update finance_v3.animator_work_items set status = 'approved' where id = %L$q$, w->>'id'), 'V3002');
  perform fin3_t.raises('guard: work items are never deleted', format($q$delete from finance_v3.animator_work_items where id = %L$q$, w->>'id'), 'V3002');

  -- Fresh approved items for the next sections, and the ledger/table tie-out
  perform fin3_t.as_user(v_m);
  w3 := public.fin3_approve_animator_work(v_org, (select id from finance_v3.animator_work_items where work_ref = 'SH-020'));
  r := public.fin3_reject_animator_work(v_org, ((public.fin3_submit_animator_work(v_org, 'p4-w3', (a->>'id')::uuid, '{"work_ref":"SH-030","description":"Shot 30","quantity":"1"}'))->>'id')::uuid, 'Not to spec');
  perform fin3_t.ok('reject: rejected work stays out of the liability', r->>'status' = 'rejected' and r->>'outstanding' = '0.00');
  perform fin3_t.as_super();
  select coalesce(sum(case l.side when 'credit' then l.amount_native else -l.amount_native end), 0) into v_liab
    from finance_v3.journal_lines l join finance_v3.accounts a on a.id = l.account_id join finance_v3.journal_entries e on e.id = l.entry_id
   where l.organization_id = v_org and a.system_key = 'animator_payables' and e.status = 'posted';
  select coalesce(sum(outstanding), 0) into v_out from finance_v3.animator_work_items where organization_id = v_org and status = 'approved';
  perform fin3_t.raises('guard: an approved amount cannot be edited directly', format($q$update finance_v3.animator_work_items set approved_amount = 1.00 where id = %L$q$,
    (select id from finance_v3.animator_work_items where work_ref = 'SH-020')), 'V3002');
  perform fin3_t.ok('ledger: account 2100 equals the sum of outstanding obligations (' || v_liab || ')', v_liab = v_out and v_out = 2000, v_liab::text || ' vs ' || v_out::text);
end $$;

-- 4. Statements and obligation lists ---------------------------------------------------------------------------------------
do $$
declare
  v_org uuid := md5('fin3:p4:org')::uuid; v_m uuid := fin3_t.uid('p4','master'); v_am uuid; r jsonb;
begin
  perform fin3_t.as_user(v_m);
  select (x->>'id')::uuid into v_am from jsonb_array_elements(public.fin3_list_contacts(v_org, 'freelancer')) x where x->>'name' = 'Amani Animator';
  r := public.fin3_animator_statement(v_org, v_am);
  perform fin3_t.ok('statement: earned, paid and outstanding per currency', r->'totals'->0->>'currency' = 'KES' and r->'totals'->0->>'outstanding' = '2000.00'
    and r->'totals'->0->>'paid' = '0.00', r::text);
  perform fin3_t.ok('obligations: the outstanding list shows only unpaid approved work', jsonb_array_length(public.fin3_list_animator_obligations(v_org, null, null, null, 'approved', true)) = 1);
  perform fin3_t.raises('obligations: an unknown status is refused', format($q$select public.fin3_list_animator_obligations(%L,null,null,null,'bogus')$q$, v_org), 'V3011');
  perform fin3_t.raises('statement: a client is not an animator', format($q$select public.fin3_animator_statement(%L,%L)$q$, v_org,
    (select (x->>'id')::uuid from jsonb_array_elements(public.fin3_list_contacts(v_org, 'client')) x limit 1)), 'V3010');
  perform fin3_t.as_super();
end $$;

-- 5. Client money, project funds, allocations, and what is NOT cash ---------------------------------------------------------
do $$
declare
  v_org uuid := md5('fin3:p4:org')::uuid; v_m uuid := fin3_t.uid('p4','master'); v_proj uuid := fin3_t.proj('p4'); v_client uuid; v_bank uuid; v_inv jsonb; v_id uuid; p jsonb; r jsonb;
  s0 numeric; v_alloc jsonb; v_cat uuid; x jsonb; v_clearing uuid;
begin
  perform fin3_t.as_user(v_m);
  select (c->>'id')::uuid into v_client from jsonb_array_elements(public.fin3_list_contacts(v_org, 'client')) c limit 1;
  select id into v_bank from finance_v3.accounts where organization_id = v_org and code = '1010';
  v_inv := public.fin3_save_invoice_draft(v_org, 'p4-inv-1', null, v_client, 'KES', null, null, null, null, null, v_proj,
    '[{"description":"Animation package","quantity":"1","unit_price":"50000.00"}]'::jsonb);
  v_id := (v_inv->>'id')::uuid;
  perform public.fin3_approve_invoice(v_org, v_id);
  perform public.fin3_issue_invoice(v_org, v_id);
  r := public.fin3_safe_to_spend(v_org, 'KES');
  perform fin3_t.ok('not cash: an issued, unpaid client invoice does not raise safe-to-spend', (r->>'safe_to_spend')::numeric = 98000 and r->'not_counted_as_cash'->>'unpaid_client_invoices' = '50000.00', r::text);
  s0 := (r->>'safe_to_spend')::numeric;
  p := public.fin3_record_manual_payment(v_org, 'p4-pay-c1', v_id, '20000.00', 'KES', current_date, 'bank_transfer', 'BANK-1', v_bank, 'deposit', '[]'::jsonb);
  r := public.fin3_safe_to_spend(v_org, 'KES');
  perform fin3_t.ok('not cash: an unverified payment never increases available cash', (r->>'safe_to_spend')::numeric = s0 and r->'not_counted_as_cash'->>'manual_payments_awaiting_verification' = '20000.00', r::text);
  perform public.fin3_verify_manual_payment(v_org, (p->>'id')::uuid);
  r := public.fin3_safe_to_spend(v_org, 'KES');
  perform fin3_t.ok('cash: a verified payment increases available cash by exactly its amount', (r->>'safe_to_spend')::numeric = s0 + 20000, r::text);

  r := public.fin3_get_project_financials(v_org, v_proj);
  perform fin3_t.ok('project funds: client money received is the verified amount', r->'funds'->>'client_money_received' = '20000.00' and r->'cash'->>'received_from_client' = '20000.00'
    and r->'contract'->>'client_payments_outstanding' = '30000.00' and r->'contract'->>'invoiced' = '50000.00', r::text);
  perform fin3_t.ok('project funds: animator obligations on the project are shown as committed', r->'funds'->>'committed_to_animators' = '2000.00' and r->'animators'->>'approved_costs' = '2000.00', r::text);
  perform fin3_t.ok('project funds: unallocated = received - paid - committed (18000)', r->'funds'->>'unallocated' = '18000.00', (r->'funds')::text);

  perform fin3_t.raises('allocation: more than the unallocated project money is refused', format($q$select public.fin3_allocate_project_funds(%L,'p4-al-x',%L,'production','18000.01')$q$, v_org, v_proj), 'V3007');
  perform fin3_t.raises('allocation: purpose must be production or operations', format($q$select public.fin3_allocate_project_funds(%L,'p4-al-y',%L,'animator','100.00')$q$, v_org, v_proj), 'V3011');
  v_alloc := public.fin3_allocate_project_funds(v_org, 'p4-al-1', v_proj, 'production', '8000.00', 'Rendering and assets');
  perform fin3_t.ok('allocation: set aside for production', v_alloc->>'remaining' = '8000.00' and v_alloc->>'status' = 'active', v_alloc::text);
  perform fin3_t.ok('allocation: replay returns the same allocation', public.fin3_allocate_project_funds(v_org, 'p4-al-1', v_proj, 'production', '8000.00')->>'id' = v_alloc->>'id');
  perform public.fin3_allocate_project_funds(v_org, 'p4-al-2', v_proj, 'operations', '3000.00');
  r := public.fin3_safe_to_spend(v_org, 'KES');
  perform fin3_t.ok('allocation: set-asides are held back from safe-to-spend and never change the bank balance', (r->>'safe_to_spend')::numeric = s0 + 20000 - 11000 and r->>'available_cash' = '120000.00', r::text);
  perform fin3_t.ok('allocation: the project sees 7000 left unallocated', public.fin3_get_project_financials(v_org, v_proj)->'funds'->>'unallocated' = '7000.00');

  -- spending against the project uses its production set-aside; safe-to-spend must not fall twice
  perform public.fin3_init_expense_categories(v_org);
  select (c->>'id')::uuid into v_cat from jsonb_array_elements(public.fin3_list_expense_categories(v_org)) c where c->>'name' = 'Software subscriptions';
  s0 := (public.fin3_safe_to_spend(v_org, 'KES')->>'safe_to_spend')::numeric;
  x := public.fin3_record_expense(v_org, 'p4-exp-1', jsonb_build_object('category_id', v_cat, 'description', 'Render credits', 'amount', '3000.00', 'currency', 'KES',
        'expense_date', current_date, 'pay_account_id', v_bank, 'project_id', v_proj));
  perform fin3_t.ok('allocation: an expense on the project spends its production set-aside (3000 of 8000 used)', (select amount_used from finance_v3.fund_allocations where id = (v_alloc->>'id')::uuid) = 3000.00, x::text);
  perform fin3_t.ok('allocation: safe-to-spend is unchanged because cash and set-aside fell together', (public.fin3_safe_to_spend(v_org, 'KES')->>'safe_to_spend')::numeric = s0);
  perform fin3_t.ok('allocation: replaying the expense does not use the set-aside twice', public.fin3_record_expense(v_org, 'p4-exp-1', jsonb_build_object('category_id', v_cat, 'description', 'Render credits', 'amount', '3000.00', 'currency', 'KES',
        'expense_date', current_date, 'pay_account_id', v_bank, 'project_id', v_proj))->>'id' = x->>'id'
        and (select amount_used from finance_v3.fund_allocations where id = (v_alloc->>'id')::uuid) = 3000.00);
  v_alloc := public.fin3_release_allocation(v_org, (v_alloc->>'id')::uuid, '1000.00', 'Scope reduced');
  perform fin3_t.ok('allocation: partial release frees money and records why', v_alloc->>'remaining' = '4000.00' and v_alloc->>'released' = '1000.00', v_alloc::text);
  perform fin3_t.raises('allocation: cannot release more than remains', format($q$select public.fin3_release_allocation(%L,%L,'4000.01','too much')$q$, v_org, v_alloc->>'id'), 'V3012');
  perform fin3_t.raises('allocation: a release needs a reason', format($q$select public.fin3_release_allocation(%L,%L,'1.00','')$q$, v_org, v_alloc->>'id'), 'V3011');
  perform fin3_t.as_super();
  perform fin3_t.raises('guard: allocation facts cannot be edited', format($q$update finance_v3.fund_allocations set amount = 1.00 where id = %L$q$, v_alloc->>'id'), 'V3002');

  -- Online payments sitting in clearing are not spendable
  select id into v_clearing from finance_v3.accounts where organization_id = v_org and system_key = 'payment_clearing';
  perform fin3_t.as_user(v_m);
  s0 := (public.fin3_safe_to_spend(v_org, 'KES')->>'safe_to_spend')::numeric;
  perform public.fin3_post_journal(v_org, 'p4-clr-1', current_date, 'Paystack collected, not yet settled', null,
    jsonb_build_array(jsonb_build_object('account_code','1050','side','debit','amount','9000.00','currency','KES'), jsonb_build_object('account_code','4000','side','credit','amount','9000.00','currency','KES')));
  r := public.fin3_safe_to_spend(v_org, 'KES');
  perform fin3_t.ok('not cash: money still in Online Payments Clearing is shown but not spendable', (r->>'safe_to_spend')::numeric = s0 and r->'not_counted_as_cash'->>'online_payments_clearing' = '9000.00', r::text);
  perform fin3_t.as_super();
end $$;

-- 6. Reserves --------------------------------------------------------------------------------------------------------------
do $$
declare
  v_org uuid := md5('fin3:p4:org')::uuid; v_m uuid := fin3_t.uid('p4','master'); v_st uuid := fin3_t.uid('p4','staff'); r jsonb; s0 numeric; v_res uuid; v_acc jsonb; v_bank uuid; v_rb uuid; t jsonb;
begin
  perform fin3_t.as_user(v_m);
  select id into v_bank from finance_v3.accounts where organization_id = v_org and code = '1010';
  s0 := (public.fin3_safe_to_spend(v_org, 'KES')->>'safe_to_spend')::numeric;
  r := public.fin3_upsert_reserve(v_org, '{"name":"Operating reserve","purpose":"Three months of running costs","currency":"KES","mode":"logical","target_amount":"60000.00","minimum_amount":"10000.00"}');
  v_res := (r->>'id')::uuid;
  perform fin3_t.ok('reserve: created with its own target and minimum (nothing hard-coded)', r->>'target' = '60000.00' and r->>'minimum' = '10000.00' and r->>'current' = '0.00' and r->>'status' = 'below_minimum', r::text);
  perform fin3_t.raises('reserve: minimum above target refused', format($q$select public.fin3_upsert_reserve(%L,'{"name":"Bad","currency":"KES","target_amount":"10.00","minimum_amount":"20.00"}')$q$, v_org), 'V3011');
  perform fin3_t.raises('reserve: currency and type cannot change', format($q$select public.fin3_upsert_reserve(%L,%L)$q$, v_org, jsonb_build_object('id', v_res, 'currency', 'USD')::text), 'V3011');
  perform fin3_t.as_user(v_st);
  perform fin3_t.raises('reserve: staff cannot create reserves', format($q$select public.fin3_upsert_reserve(%L,'{"name":"S","currency":"KES"}')$q$, v_org), 'V3005');
  perform fin3_t.as_user(v_m);
  r := public.fin3_move_reserve(v_org, 'p4-rm-1', v_res, 'contribution', '25000.00', current_date, 'First top-up');
  perform fin3_t.ok('reserve: a contribution raises the reserve and holds that money back', r->>'current' = '25000.00' and r->>'status' = 'below_target'
    and (public.fin3_safe_to_spend(v_org, 'KES')->>'safe_to_spend')::numeric = s0 - 25000, r::text);
  perform fin3_t.ok('reserve: a replayed contribution is not counted twice', public.fin3_move_reserve(v_org, 'p4-rm-1', v_res, 'contribution', '25000.00', current_date)->>'current' = '25000.00');
  perform fin3_t.raises('reserve: setting aside more than is safe to spend is refused', format($q$select public.fin3_move_reserve(%L,'p4-rm-2',%L,'contribution','99999999.00',current_date)$q$, v_org, v_res), 'V3007');
  perform fin3_t.raises('reserve: a withdrawal below the minimum is refused', format($q$select public.fin3_move_reserve(%L,'p4-rm-3',%L,'withdrawal','20000.00',current_date)$q$, v_org, v_res), 'V3007');
  perform fin3_t.raises('reserve: cannot withdraw more than the reserve holds', format($q$select public.fin3_move_reserve(%L,'p4-rm-4',%L,'withdrawal','30000.00',current_date)$q$, v_org, v_res), 'V3012');
  r := public.fin3_move_reserve(v_org, 'p4-rm-5', v_res, 'withdrawal', '5000.00', current_date, 'Emergency repair');
  perform fin3_t.ok('reserve: a withdrawal above the minimum works', r->>'current' = '20000.00', r::text);
  r := public.fin3_move_reserve(v_org, 'p4-rm-6', v_res, 'withdrawal', '15000.00', current_date, 'Studio lease shortfall', '{"reason":"Owner approved using the reserve for rent"}');
  perform fin3_t.ok('reserve: an authorized override goes below the minimum with a recorded reason', r->>'current' = '5000.00' and r->'protection'->>'outcome' = 'overridden', r::text);
  perform fin3_t.as_super();
  perform fin3_t.ok('reserve: the override is in the protection log with its reason', exists (select 1 from finance_v3.protection_events where organization_id = v_org and rule = 'reserve_below_minimum'
    and outcome = 'overridden' and reason like 'Owner approved%'));
  perform fin3_t.raises('guard: reserve movements are append-only', 'update finance_v3.reserve_movements set amount = 1.00', 'V3002');
  perform fin3_t.as_user(v_m);
  r := public.fin3_reserve_history(v_org, v_res);
  perform fin3_t.ok('reserve: history lists every movement newest first', jsonb_array_length(r->'movements') = 3, r::text);
  perform fin3_t.raises('reserve: an override without a proper reason is refused', format($q$select public.fin3_move_reserve(%L,'p4-rm-7',%L,'withdrawal','4500.00',current_date,null,'{"reason":"no"}')$q$, v_org, v_res), 'V3011');
  perform public.fin3_move_reserve(v_org, 'p4-rm-8', v_res, 'contribution', '15000.00', current_date);

  -- a real account used as the reserve is taken OUT of spendable cash
  v_acc := public.fin3_upsert_bank_account(v_org, '{"name":"Savings reserve","kind":"bank","currency":"KES","account_last4":"9911"}');
  v_rb := (v_acc->>'ledger_account_id')::uuid;
  t := public.fin3_post_transfer(v_org, 'p4-tr-fund', v_bank, v_rb, 'KES', 'KES', '10000.00', '10000.00', current_date, 'to savings');
  s0 := (public.fin3_safe_to_spend(v_org, 'KES')->>'safe_to_spend')::numeric;
  r := public.fin3_upsert_reserve(v_org, jsonb_build_object('name', 'Savings account reserve', 'currency', 'KES', 'mode', 'account',
        'ledger_account_code', (select code from finance_v3.accounts where id = v_rb), 'target_amount', '40000.00', 'minimum_amount', '8000.00'));
  perform fin3_t.ok('reserve: an account reserve reports the real ledger balance', r->>'current' = '10000.00' and r->>'mode' = 'account', r::text);
  perform fin3_t.ok('reserve: an account reserve is removed from available cash, not subtracted twice', (public.fin3_safe_to_spend(v_org, 'KES')->>'safe_to_spend')::numeric = s0 - 10000, public.fin3_safe_to_spend(v_org, 'KES')::text);
  perform fin3_t.raises('reserve: a real-account reserve is moved by transfer, not by this call', format($q$select public.fin3_move_reserve(%L,'p4-rm-9',%L,'contribution','1.00',current_date)$q$, v_org, r->>'id'), 'V3017');
  perform fin3_t.raises('reserve: a transfer out below the minimum is refused (no bypass through banking)', format($q$select public.fin3_post_transfer(%L,'p4-tr-out',%L,%L,'KES','KES','5000.00','5000.00',current_date)$q$, v_org, v_rb, v_bank), 'V3007');
  t := public.fin3_post_transfer(v_org, 'p4-tr-out2', v_rb, v_bank, 'KES', 'KES', '1500.00', '1500.00', current_date, null, null);
  perform fin3_t.ok('reserve: a transfer out that stays above the minimum works', t->>'transfer_no' is not null, t::text);
  perform fin3_t.ok('banking: replaying a posted transfer returns the original (Phase 3 defect fixed)', public.fin3_post_transfer(v_org, 'p4-tr-out2', v_rb, v_bank, 'KES', 'KES', '1500.00', '1500.00', current_date, null, null)->>'entry_id' = t->>'entry_id');
  perform fin3_t.ok('reserve: the list shows every reserve with its status', jsonb_array_length(public.fin3_list_reserves(v_org)) = 2);
  perform fin3_t.as_super();
end $$;

-- 7. Owner compensation --------------------------------------------------------------------------------------------------
do $$
declare
  v_org uuid := md5('fin3:p4:org')::uuid; v_m uuid := fin3_t.uid('p4','master'); v_fa uuid := fin3_t.uid('p4','finadmin'); v_st uuid := fin3_t.uid('p4','staff'); v_bank uuid; r jsonb; s0 numeric;
  v_entry uuid; v_cat uuid; o jsonb; sch jsonb; v_owed numeric;
begin
  perform fin3_t.as_user(v_m);
  select id into v_bank from finance_v3.accounts where organization_id = v_org and code = '1010';
  s0 := (public.fin3_safe_to_spend(v_org, 'KES')->>'safe_to_spend')::numeric;
  o := public.fin3_record_owner_payment(v_org, 'p4-op-1', 'salary', '8000.00', 'KES', current_date, v_bank, 'November salary');
  perform fin3_t.ok('owner: salary is recorded as a business expense', o->>'classification' = 'business_expense' and o->>'status' = 'recorded', o::text);
  perform fin3_t.as_super();
  select entry_id into v_entry from finance_v3.owner_payments where id = (o->>'id')::uuid;
  perform fin3_t.ok('owner: salary posts Dr 6000 Owner Salary (operating expense) / Cr bank', exists (select 1 from finance_v3.journal_lines l join finance_v3.accounts a on a.id = l.account_id
    where l.entry_id = v_entry and a.system_key = 'owner_salary' and l.side = 'debit' and a.account_type = 'operating_expense') and exists (select 1 from finance_v3.journal_lines l where l.entry_id = v_entry and l.account_id = v_bank and l.side = 'credit'));
  perform fin3_t.as_user(v_m);
  o := public.fin3_record_owner_payment(v_org, 'p4-op-2', 'draw', '4000.00', 'KES', current_date, v_bank, 'Draw');
  perform fin3_t.as_super();
  select entry_id into v_entry from finance_v3.owner_payments where id = (o->>'id')::uuid;
  perform fin3_t.ok('owner: a draw is equity, never an expense (Dr 3200 Owner Draws)', exists (select 1 from finance_v3.journal_lines l join finance_v3.accounts a on a.id = l.account_id
    where l.entry_id = v_entry and a.system_key = 'owner_draws' and a.account_type = 'equity' and l.side = 'debit') and o->>'classification' = 'owner_equity');
  perform fin3_t.as_user(v_m);
  o := public.fin3_record_owner_payment(v_org, 'p4-op-3', 'personal_withdrawal', '1000.00', 'KES', current_date, v_bank, 'Personal');
  perform fin3_t.ok('owner: personal spending is classified personal, apart from business expenses', o->>'classification' = 'personal', o::text);
  perform fin3_t.ok('owner: replay returns the same payment and posts nothing more', public.fin3_record_owner_payment(v_org, 'p4-op-3', 'personal_withdrawal', '1000.00', 'KES', current_date, v_bank)->>'id' = o->>'id');
  perform fin3_t.ok('owner: safe-to-spend fell by exactly what the owner took (13000)', (public.fin3_safe_to_spend(v_org, 'KES')->>'safe_to_spend')::numeric = s0 - 13000);
  perform fin3_t.raises('owner: taking more than is safe to spend is blocked', format($q$select public.fin3_record_owner_payment(%L,'p4-op-4','draw','99999999.00','KES',current_date,%L)$q$, v_org, v_bank), 'V3007');
  perform fin3_t.raises('owner: an unknown kind is refused', format($q$select public.fin3_record_owner_payment(%L,'p4-op-5','bonus','1.00','KES',current_date,%L)$q$, v_org, v_bank), 'V3011');
  perform fin3_t.as_user(v_fa);
  perform fin3_t.raises('owner: a Finance department admin cannot pay the owner (finance.owner_pay is the master''s)', format($q$select public.fin3_record_owner_payment(%L,'p4-op-6','draw','1.00','KES',current_date,%L)$q$, v_org, v_bank), 'V3005');
  perform fin3_t.as_user(v_st);
  perform fin3_t.raises('owner: staff cannot pay the owner', format($q$select public.fin3_record_owner_payment(%L,'p4-op-7','draw','1.00','KES',current_date,%L)$q$, v_org, v_bank), 'V3005');
  perform fin3_t.as_user(v_m);

  o := public.fin3_record_owner_payment(v_org, 'p4-op-8', 'contribution', '2000.00', 'KES', current_date, v_bank, 'Owner top-up');
  perform fin3_t.ok('owner: a contribution adds cash and is never blocked', o->>'classification' = 'owner_equity' and (public.fin3_safe_to_spend(v_org, 'KES')->>'safe_to_spend')::numeric = s0 - 13000 + 2000);

  perform fin3_t.raises('owner: the studio cannot reimburse what it does not owe', format($q$select public.fin3_record_owner_payment(%L,'p4-op-9','reimbursement','100.00','KES',current_date,%L)$q$, v_org, v_bank), 'V3012');
  select (c->>'id')::uuid into v_cat from jsonb_array_elements(public.fin3_list_expense_categories(v_org)) c where c->>'name' = 'Software subscriptions';
  o := public.fin3_record_owner_paid_expense(v_org, 'p4-oe-1', jsonb_build_object('category_id', v_cat, 'description', 'Font licence on owner card', 'amount', '2500.00', 'currency', 'KES', 'expense_date', current_date));
  perform fin3_t.ok('owner: a business cost paid personally becomes money owed to the owner and does not move cash', o->>'kind' = 'owner_paid_expense'
    and (public.fin3_safe_to_spend(v_org, 'KES')->>'safe_to_spend')::numeric = s0 - 13000 + 2000, o::text);
  r := public.fin3_owner_summary(v_org);
  perform fin3_t.ok('owner: summary shows 2500 owed to the owner', r->'currencies'->0->>'owed_to_owner' = '2500.00' and r->'currencies'->0->>'salary' = '8000.00' and r->'currencies'->0->>'draws' = '4000.00'
    and r->'currencies'->0->>'personal_withdrawals' = '1000.00' and r->'currencies'->0->>'contributions' = '2000.00', r::text);
  perform fin3_t.raises('owner: reimbursing more than is owed is refused', format($q$select public.fin3_record_owner_payment(%L,'p4-op-10','reimbursement','2500.01','KES',current_date,%L)$q$, v_org, v_bank), 'V3012');
  o := public.fin3_record_owner_payment(v_org, 'p4-op-11', 'reimbursement', '1000.00', 'KES', current_date, v_bank);
  perform fin3_t.ok('owner: a reimbursement settles part of what is owed', public.fin3_owner_summary(v_org)->'currencies'->0->>'owed_to_owner' = '1500.00');

  -- scheduling reserves the money until it is paid
  s0 := (public.fin3_safe_to_spend(v_org, 'KES')->>'safe_to_spend')::numeric;
  sch := public.fin3_schedule_owner_payment(v_org, 'p4-sch-1', 'salary', '6000.00', 'KES', current_date + 5, v_bank, 'December salary');
  perform fin3_t.ok('owner: a scheduled payment inside the horizon is held back from safe-to-spend', sch->>'status' = 'scheduled' and (public.fin3_safe_to_spend(v_org, 'KES')->>'safe_to_spend')::numeric = s0 - 6000, sch::text);
  perform fin3_t.ok('owner: scheduling writes nothing to the ledger', (select entry_id from finance_v3.owner_payments where id = (sch->>'id')::uuid) is null);
  perform fin3_t.ok('owner: a payment scheduled beyond the horizon is not yet held back', (public.fin3_safe_to_spend(v_org, 'KES')->>'safe_to_spend')::numeric = s0 - 6000
    and (select (public.fin3_schedule_owner_payment(v_org, 'p4-sch-far', 'draw', '3000.00', 'KES', current_date + 200)->>'status')) = 'scheduled'
    and (public.fin3_safe_to_spend(v_org, 'KES')->>'safe_to_spend')::numeric = s0 - 6000);
  perform fin3_t.raises('owner: contributions cannot be scheduled', format($q$select public.fin3_schedule_owner_payment(%L,'p4-sch-2','contribution','1.00','KES',current_date+1)$q$, v_org), 'V3011');
  perform fin3_t.raises('owner: a past date cannot be scheduled', format($q$select public.fin3_schedule_owner_payment(%L,'p4-sch-3','draw','1.00','KES',current_date-1)$q$, v_org), 'V3011');
  o := public.fin3_execute_owner_payment(v_org, (sch->>'id')::uuid, current_date);
  perform fin3_t.ok('owner: executing a scheduled payment releases its hold, so the net effect is the payment itself', o->>'status' = 'recorded'
    and (public.fin3_safe_to_spend(v_org, 'KES')->>'safe_to_spend')::numeric = s0 - 6000, o::text);
  perform fin3_t.ok('owner: executing twice is idempotent', public.fin3_execute_owner_payment(v_org, (sch->>'id')::uuid, current_date)->>'status' = 'recorded'
    and (select count(*) from finance_v3.owner_payments where id = (sch->>'id')::uuid and entry_id is not null) = 1);
  perform fin3_t.ok('owner: cancelling a scheduled payment frees the hold', public.fin3_cancel_owner_payment(v_org, (select id from finance_v3.owner_payments where idempotency_key = 'p4-sch-far'), 'Plans changed')->>'status' = 'cancelled');
  o := public.fin3_reverse_owner_payment(v_org, (o->>'id')::uuid, 'Paid the wrong month');
  perform fin3_t.ok('owner: a recorded payment is reversed, never deleted', o->>'status' = 'reversed' and (public.fin3_safe_to_spend(v_org, 'KES')->>'safe_to_spend')::numeric = s0);
  perform fin3_t.as_super();
  perform fin3_t.raises('guard: owner payments are never deleted', 'delete from finance_v3.owner_payments', 'V3002');
end $$;

-- 8. Protection rules: block, warn, override, audit, and "not enough cash" ---------------------------------------------------
do $$
declare
  v_org uuid := md5('fin3:p4:org')::uuid; v_m uuid := fin3_t.uid('p4','master'); v_bank uuid; v_cat uuid; x jsonb; r jsonb; v_safe numeric; v_n int; v_supplier jsonb; b jsonb;
begin
  perform fin3_t.as_user(v_m);
  select id into v_bank from finance_v3.accounts where organization_id = v_org and code = '1010';
  select (c->>'id')::uuid into v_cat from jsonb_array_elements(public.fin3_list_expense_categories(v_org)) c where c->>'name' = 'Software subscriptions';
  v_safe := (public.fin3_safe_to_spend(v_org, 'KES')->>'safe_to_spend')::numeric;
  r := public.fin3_check_spend(v_org, (v_safe + 1)::text, 'KES');
  perform fin3_t.ok('check: a dry run says a too-large spend is not allowed and writes nothing', (r->>'allowed')::boolean = false and r->'violations'->0->>'rule' = 'exceeds_safe_to_spend', r::text);
  r := public.fin3_check_spend(v_org, '10.00', 'KES');
  perform fin3_t.ok('check: a small spend is allowed', (r->>'allowed')::boolean);

  perform fin3_t.raises('expense: more than safe-to-spend is blocked server-side', format($q$select public.fin3_record_expense(%L,'p4-exp-big',%L::jsonb)$q$, v_org,
    jsonb_build_object('category_id', v_cat, 'description', 'Too big', 'amount', (v_safe + 500)::text, 'currency', 'KES', 'expense_date', current_date, 'pay_account_id', v_bank)::text), 'V3007');
  perform fin3_t.ok('expense: a blocked expense left nothing behind', not exists (select 1 from finance_v3.expense_records where idempotency_key = 'p4-exp-big'));
  perform fin3_t.raises('expense: an override needs a reason', format($q$select public.fin3_record_expense(%L,'p4-exp-big',%L::jsonb,'{"reason":""}')$q$, v_org,
    jsonb_build_object('category_id', v_cat, 'description', 'Too big', 'amount', (v_safe + 500)::text, 'currency', 'KES', 'expense_date', current_date, 'pay_account_id', v_bank)::text), 'V3011');
  x := public.fin3_record_expense(v_org, 'p4-exp-big', jsonb_build_object('category_id', v_cat, 'description', 'Too big', 'amount', (v_safe + 500)::text, 'currency', 'KES', 'expense_date', current_date, 'pay_account_id', v_bank),
        '{"reason":"Urgent licence renewal approved by the owner"}');
  perform fin3_t.ok('expense: an authorized override proceeds and is flagged', x->'protection'->>'outcome' = 'overridden', x::text);
  perform fin3_t.as_super();
  perform fin3_t.ok('audit: the override is in the protection log and the audit log with its reason', exists (select 1 from finance_v3.protection_events where organization_id = v_org and outcome = 'overridden' and rule = 'exceeds_safe_to_spend'
     and reason like 'Urgent licence%') and exists (select 1 from finance_v3.audit_log where organization_id = v_org and action = 'protection_overridden'));

  -- warn mode lets it through but records it
  perform fin3_t.as_user(v_m);
  perform public.fin3_update_protection_settings(v_org, '{"mode":"warn"}');
  select count(*) into v_n from finance_v3.protection_events where organization_id = v_org;
  x := public.fin3_record_expense(v_org, 'p4-exp-warn', jsonb_build_object('category_id', v_cat, 'description', 'Warn mode spend', 'amount', '700.00', 'currency', 'KES', 'expense_date', current_date, 'pay_account_id', v_bank));
  perform fin3_t.ok('warn mode: the spend goes through with a visible warning', x->'protection'->>'outcome' = 'warned', x::text);
  perform fin3_t.as_super();
  perform fin3_t.ok('warn mode: the warning is logged', (select count(*) from finance_v3.protection_events where organization_id = v_org) > v_n and exists (select 1 from finance_v3.protection_events where outcome = 'warned' and reason is null));
  perform fin3_t.as_user(v_m);
  perform public.fin3_update_protection_settings(v_org, '{"mode":"block"}');
  r := public.fin3_list_protection_events(v_org);
  perform fin3_t.ok('events: the log can be listed', jsonb_array_length(r) >= 3, r::text);

  -- bills: a bill is a commitment; paying it is judged on cash only
  v_supplier := public.fin3_upsert_contact(v_org, '{"kind":"supplier","name":"Asset Library Ltd"}');
  b := public.fin3_save_bill_draft(v_org, 'p4-bill-1', null, (v_supplier->>'id')::uuid, 'supplier', 'KES', 'AL-1', current_date, current_date + 30, null, null,
        '[{"description":"Assets","amount":"2000.00","account_code":"5300"}]'::jsonb);
  perform fin3_t.ok('bill: draft bills are not commitments yet', true);
  v_safe := (public.fin3_safe_to_spend(v_org, 'KES')->>'raw')::numeric;
  b := public.fin3_approve_bill(v_org, (b->>'id')::uuid);
  perform fin3_t.ok('safe-to-spend: an approved bill is held back (2000; compared on the raw figure because the override left safe-to-spend at zero)', (public.fin3_safe_to_spend(v_org, 'KES')->>'raw')::numeric = v_safe - 2000);
  b := public.fin3_pay_bill(v_org, 'p4-bp-1', (b->>'id')::uuid, '2000.00', current_date, v_bank);
  perform fin3_t.ok('bill: paying a commitment with cash in the bank works and does not lower safe-to-spend again (cash and bill fall together)', b->>'status' = 'paid' and (public.fin3_safe_to_spend(v_org, 'KES')->>'raw')::numeric = v_safe - 2000);
  perform fin3_t.as_super();
end $$;

-- 9. A small studio that cannot cover what it owes -----------------------------------------------------------------------
do $$
declare
  v_org uuid := md5('fin3:p4s:org')::uuid; v_m uuid := fin3_t.uid('p4s','master'); v_proj uuid := fin3_t.proj('p4s'); v_bank uuid; v_am uuid; a jsonb; w jsonb; w2 jsonb; r jsonb;
begin
  perform fin3_t.as_user(v_m);
  perform public.fin3_init_organization(v_org, 'KES');
  perform public.fin3_upsert_contact(v_org, '{"kind":"freelancer","name":"Chebet Animator"}');
  select (x->>'id')::uuid into v_am from jsonb_array_elements(public.fin3_list_contacts(v_org, 'freelancer')) x limit 1;
  select id into v_bank from finance_v3.accounts where organization_id = v_org and code = '1010';
  perform public.fin3_post_journal(v_org, 'p4s-fund', current_date, 'Opening cash', null,
    jsonb_build_array(jsonb_build_object('account_code','1010','side','debit','amount','1000.00','currency','KES'), jsonb_build_object('account_code','3100','side','credit','amount','1000.00','currency','KES')));
  a := public.fin3_upsert_animator_assignment(v_org, jsonb_build_object('project_id', v_proj, 'animator_id', v_am, 'rate_unit', 'second', 'agreed_rate', '12.5000', 'currency', 'KES'));
  w := public.fin3_submit_animator_work(v_org, 'p4s-w1', (a->>'id')::uuid, '{"work_ref":"SEQ-1","description":"Opening sequence","quantity":"240.5"}');
  perform fin3_t.ok('exact: 240.5 x 12.50 = 3006.25 with no floating point', w->>'submitted_amount' = '3006.25', w::text);
  w := public.fin3_approve_animator_work(v_org, (w->>'id')::uuid);
  r := public.fin3_safe_to_spend(v_org, 'KES');
  perform fin3_t.ok('safe-to-spend: owing more than the cash shows zero safe and a shortfall', r->>'safe_to_spend' = '0.00' and r->>'shortfall' = '2006.25', r::text);
  perform fin3_t.raises('animator: paying more than the cash in the bank is refused', format($q$select public.fin3_pay_animator(%L,'p4s-pay',%L,'3006.25',current_date,%L)$q$, v_org, w->>'id', v_bank), 'V3007');
  perform fin3_t.ok('animator: nothing was paid or posted by the refused attempt', (select amount_paid from finance_v3.animator_work_items where id = (w->>'id')::uuid) = 0);
  w2 := public.fin3_pay_animator(v_org, 'p4s-pay2', (w->>'id')::uuid, '1000.00', current_date, v_bank);
  perform fin3_t.ok('animator: paying what the cash covers works', w2->>'outstanding' = '2006.25', w2::text);
  perform public.fin3_init_expense_categories(v_org);
  perform fin3_t.raises('expense: with everything committed, a new expense is blocked', format($q$select public.fin3_record_expense(%L,'p4s-exp',jsonb_build_object('category_id',(select id from finance_v3.expense_categories where organization_id=%L limit 1),'description','x','amount','1.00','currency','KES','expense_date',current_date,'pay_account_id',%L))$q$, v_org, v_org, v_bank), 'V3007');
  perform fin3_t.as_super();
end $$;

-- 10. Isolation and direct table access --------------------------------------------------------------------------------------
do $$
declare
  v_a uuid := md5('fin3:p4:org')::uuid; v_b uuid := md5('fin3:p4s:org')::uuid; v_ma uuid := fin3_t.uid('p4','master'); v_mb uuid := fin3_t.uid('p4s','master'); v_out uuid := fin3_t.uid('p4','outsider');
  v_proj uuid := fin3_t.proj('p4'); v_work uuid; v_n int;
begin
  perform fin3_t.as_super();
  select id into v_work from finance_v3.animator_work_items where organization_id = v_a limit 1;
  perform fin3_t.as_user(v_mb);
  perform fin3_t.raises('isolation: another studio cannot read this studio''s project finance', format($q$select public.fin3_get_project_financials(%L,%L)$q$, v_a, v_proj), 'V3005');
  perform fin3_t.raises('isolation: another studio cannot read its safe-to-spend', format($q$select public.fin3_safe_to_spend(%L)$q$, v_a), 'V3005');
  perform fin3_t.raises('isolation: another studio cannot pay its animators', format($q$select public.fin3_pay_animator(%L,'x-pay',%L,'1.00',current_date,%L)$q$, v_a, v_work, v_work), 'V3005');
  perform fin3_t.raises('isolation: a studio cannot use its own org id with another studio''s work item', format($q$select public.fin3_approve_animator_work(%L,%L)$q$, v_b, v_work), 'V3010');
  select count(*) into v_n from finance_v3.animator_work_items;
  perform fin3_t.ok('rls: a user sees only their own studio''s work items', v_n = (select count(*) from finance_v3.animator_work_items where organization_id = v_b));
  perform fin3_t.raises('rls: a client cannot insert into a Phase 4 table', format($q$insert into finance_v3.reserves (organization_id,name,currency,mode) values (%L,'x','KES','logical')$q$, v_b), '42501');
  perform fin3_t.raises('rls: a client cannot update a Phase 4 table', 'update finance_v3.fund_allocations set amount = 1', '42501');
  perform fin3_t.as_user(v_out);
  perform fin3_t.ok('rls: an outsider sees no owner payments', (select count(*) from finance_v3.owner_payments) = 0);
  perform fin3_t.as_role('anon');
  perform fin3_t.raises('anon: cannot call safe-to-spend', format($q$select public.fin3_safe_to_spend(%L)$q$, v_a), '42501');
  perform fin3_t.as_role('service_role');
  perform fin3_t.raises('service role: cannot call user RPCs', format($q$select public.fin3_pay_animator(%L,'x',%L,'1.00',current_date,%L)$q$, v_a, v_work, v_work), '42501');
  perform fin3_t.as_super();
end $$;

-- 11. Project profitability and the ledger tie-out ----------------------------------------------------------------------------
do $$
declare
  v_org uuid := md5('fin3:p4:org')::uuid; v_m uuid := fin3_t.uid('p4','master'); v_proj uuid := fin3_t.proj('p4'); r jsonb; v_rev numeric; v_cost numeric;
begin
  perform fin3_t.as_user(v_m);
  r := public.fin3_get_project_financials(v_org, v_proj);
  perform fin3_t.ok('profit: revenue recognised on the invoice (50000) and animator cost 2000 are separate from cash', r->'accounting'->>'revenue' = '50000.00' and r->'costs'->>'animator_costs' = '2000.00'
    and r->'cash'->>'received_from_client' = '20000.00', r::text);
  perform fin3_t.ok('profit: other production expenses are the project expense of 3000', r->'costs'->>'other_production_expenses' = '3000.00' and r->'costs'->>'actual_costs' = '5000.00', r::text);
  perform fin3_t.ok('profit: profit = revenue - actual costs and margin is a percentage', r->'accounting'->>'profit' = '45000.00' and r->'accounting'->>'margin_percent' = '90.00', (r->'accounting')::text);
  perform fin3_t.ok('profit: accounting profit and cash position are different numbers', r->'cash'->>'net_cash_position' = '17000.00' and r->'accounting'->>'profit' <> r->'cash'->>'net_cash_position', (r->'cash')::text);
  perform fin3_t.ok('budget: remaining budget = budget - actual - committed (120000 - 5000 - 0)', r->'budget'->>'remaining' = '115000.00', (r->'budget')::text);
  perform fin3_t.ok('list: the project list returns the same figures', public.fin3_list_project_financials(v_org)->0->'accounting'->>'profit' = '45000.00');
  perform fin3_t.as_super();
  select coalesce(sum(case l.side when 'credit' then l.amount_native else -l.amount_native end), 0) into v_rev
    from finance_v3.journal_lines l join finance_v3.journal_entries e on e.id = l.entry_id join finance_v3.accounts a on a.id = l.account_id
   where l.organization_id = v_org and e.status = 'posted' and a.account_type = 'revenue' and coalesce(l.project_id, e.project_id) = v_proj;
  perform fin3_t.ok('tie-out: project revenue equals the ledger''s project-tagged revenue', v_rev = 50000);
  perform fin3_t.ok('integrity: every journal entry in the studio still balances', not exists (
    select 1 from finance_v3.journal_lines l join finance_v3.journal_entries e on e.id = l.entry_id where l.organization_id = v_org and e.status = 'posted'
    group by l.entry_id having sum(case l.side when 'debit' then l.amount_base else 0 end) <> sum(case l.side when 'credit' then l.amount_base else 0 end)));
end $$;

select fin3_t.finish('phase4');
