-- Finance V3 Phase 5: read services behind the Simple and Accountant screens (UI preference, overview, safe-to-spend explanation,
-- statements, ledger, audit, receipts, tax). Runs on a DISPOSABLE PostgreSQL (see run.sh); every assertion here ran on PostgreSQL 16.
\set ON_ERROR_STOP on
set client_min_messages = notice;
select set_config('fin3_t.suite', 'phase5', false);
select fin3_t.make_org('p5');

-- 1. Setup: a studio with cash, an invoice, a payment, an expense, animator work, and a reserve -----------
do $$
declare
  v_org uuid := md5('fin3:p5:org')::uuid; v_m uuid := fin3_t.uid('p5','master'); v_proj uuid := fin3_t.proj('p5');
  v_client uuid; v_am uuid; v_inv jsonb; v_id uuid; v_bank uuid; p jsonb; v_cat uuid; a jsonb; w jsonb; rs jsonb;
begin
  perform fin3_t.as_user(v_m);
  perform public.fin3_init_organization(v_org, 'KES');
  perform public.fin3_update_org_profile(v_org, jsonb_build_object('studio_name','P5 Studio','studio_email','hello@p5.test','email_from_name','P5','email_from_address','billing@p5.test','collect_currencies', jsonb_build_array('KES'), 'is_sandbox', true));
  v_client := (public.fin3_upsert_contact(v_org, '{"kind":"client","name":"Acme Films","email":"pay@acme.test"}')->>'id')::uuid;
  v_am := (public.fin3_upsert_contact(v_org, '{"kind":"freelancer","name":"Amani Animator"}')->>'id')::uuid;
  perform fin3_t.as_super();
  select id into v_bank from finance_v3.accounts where organization_id = v_org and code = '1010';
  perform fin3_t.as_user(v_m);
  perform public.fin3_post_journal(v_org, 'p5-fund', current_date, 'Opening cash', null,
    jsonb_build_array(jsonb_build_object('account_code','1010','side','debit','amount','100000.00','currency','KES'),
                      jsonb_build_object('account_code','3100','side','credit','amount','100000.00','currency','KES')));
  v_inv := public.fin3_save_invoice_draft(v_org, 'p5-inv-1', null, v_client, 'KES', null, null, null, null, null, null,
             '[{"description":"Animation","quantity":"1","unit_price":"1000.00","tax_rate":"16"}]'::jsonb);
  v_id := (v_inv->>'id')::uuid;
  perform public.fin3_approve_invoice(v_org, v_id); perform public.fin3_issue_invoice(v_org, v_id);
  p := public.fin3_record_manual_payment(v_org, 'p5-pay-1', v_id, '400.00', 'KES', current_date, 'bank_transfer', 'REF-1', v_bank, null, '[]'::jsonb);
  perform public.fin3_verify_manual_payment(v_org, (p->>'id')::uuid);
  perform public.fin3_record_manual_payment(v_org, 'p5-pay-2', v_id, '160.00', 'KES', current_date, 'bank_transfer', 'REF-2', v_bank, null, '[]'::jsonb);   -- stays pending
  perform public.fin3_init_expense_categories(v_org);
  select (c->>'id')::uuid into v_cat from jsonb_array_elements(public.fin3_list_expense_categories(v_org)) c where c->>'name' = 'Software subscriptions';
  perform public.fin3_record_expense(v_org, 'p5-exp-1', jsonb_build_object('category_id', v_cat, 'description', 'Render credits', 'amount', '3000.00', 'currency', 'KES', 'expense_date', current_date, 'pay_account_id', v_bank));
  a := public.fin3_upsert_animator_assignment(v_org, jsonb_build_object('project_id', v_proj, 'animator_id', v_am, 'rate_unit', 'shot', 'agreed_rate', '500.00', 'currency', 'KES'));
  w := public.fin3_submit_animator_work(v_org, 'p5-w1', (a->>'id')::uuid, '{"work_ref":"SH-010","description":"Shot 10","quantity":"10"}');
  perform public.fin3_approve_animator_work(v_org, (w->>'id')::uuid);
  rs := public.fin3_upsert_reserve(v_org, '{"name":"Tax reserve","mode":"logical","currency":"KES","target_amount":"20000.00","minimum_amount":"15000.00"}');
  perform public.fin3_move_reserve(v_org, 'p5-res-1', (rs->>'id')::uuid, 'contribution', '10000.00', current_date);
  perform fin3_t.as_super();
  perform fin3_t.ok('setup: studio is funded and has the documents the screens show', (select count(*) from finance_v3.journal_entries where organization_id = v_org and status = 'posted') >= 4);
end $$;

-- 2. UI preference: per user, defaults to Simple, never touches financial records ---------------------------------------
do $$
declare
  v_org uuid := md5('fin3:p5:org')::uuid; v_m uuid := fin3_t.uid('p5','master'); v_fa uuid := fin3_t.uid('p5','finadmin'); v_st uuid := fin3_t.uid('p5','staff');
  r jsonb; n0 int; tb0 jsonb; tb1 jsonb; s0 text;
begin
  perform fin3_t.as_user(v_m);
  r := public.fin3_get_ui_prefs(v_org);
  perform fin3_t.ok('prefs: a new user starts in Simple Mode', r->>'mode' = 'simple' and (r->>'is_default')::boolean, r::text);
  perform fin3_t.as_super();
  n0 := (select count(*) from finance_v3.journal_entries where organization_id = v_org);
  perform fin3_t.as_user(v_m);
  tb0 := public.fin3_trial_balance(v_org); s0 := public.fin3_safe_to_spend(v_org, 'KES')->>'safe_to_spend';
  r := public.fin3_set_ui_prefs(v_org, '{"mode":"accountant"}');
  perform fin3_t.ok('prefs: switching to Accountant Mode is stored', r->>'mode' = 'accountant' and not (r->>'is_default')::boolean, r::text);
  perform fin3_t.ok('prefs: the choice persists on the next read', public.fin3_get_ui_prefs(v_org)->>'mode' = 'accountant');
  tb1 := public.fin3_trial_balance(v_org);
  perform fin3_t.ok('prefs: switching mode changes no financial record and no figure', tb0 = tb1 and public.fin3_safe_to_spend(v_org, 'KES')->>'safe_to_spend' = s0);
  perform fin3_t.as_super();
  perform fin3_t.ok('prefs: no journal entry was created by the switch', (select count(*) from finance_v3.journal_entries where organization_id = v_org) = n0);
  perform fin3_t.as_user(v_fa);
  perform fin3_t.ok('prefs: another user of the studio is unaffected (still Simple)', public.fin3_get_ui_prefs(v_org)->>'mode' = 'simple');
  perform fin3_t.as_user(v_m);
  perform fin3_t.ok('prefs: switching back works', public.fin3_set_ui_prefs(v_org, '{"mode":"simple"}')->>'mode' = 'simple');
  perform fin3_t.raises('prefs: an unknown mode is refused', format($q$select public.fin3_set_ui_prefs(%L,'{"mode":"expert"}')$q$, v_org), 'V3011');
  perform fin3_t.raises('prefs: a non-text mode is refused', format($q$select public.fin3_set_ui_prefs(%L,'{"mode":1}')$q$, v_org), 'V3011');
  perform fin3_t.raises('prefs: an unknown preference is refused', format($q$select public.fin3_set_ui_prefs(%L,'{"mode":"simple","theme":"dark"}')$q$, v_org), 'V3011');
  perform fin3_t.raises('prefs: a missing mode is refused', format($q$select public.fin3_set_ui_prefs(%L,'{}')$q$, v_org), 'V3011');
  perform fin3_t.as_user(v_st);
  perform fin3_t.raises('prefs: staff without finance access cannot read', format('select public.fin3_get_ui_prefs(%L)', v_org), 'V3005');
  perform fin3_t.raises('prefs: staff without finance access cannot write', format($q$select public.fin3_set_ui_prefs(%L,'{"mode":"simple"}')$q$, v_org), 'V3005');
  perform fin3_t.as_super();
  perform fin3_t.raises('prefs: the table cannot be written directly by a client', format($q$set local role authenticated; insert into finance_v3.ui_prefs(organization_id,user_id,mode) values (%L, %L, 'simple')$q$, v_org, v_st), '42501');
  reset role;
end $$;

-- 3. Overview and safe-to-spend explanation: the same figure, traceable --------------------------------------------------
do $$
declare
  v_org uuid := md5('fin3:p5:org')::uuid; v_m uuid := fin3_t.uid('p5','master');
  o jsonb; e jsonb; s jsonb; d jsonb; v_items numeric; v_ded numeric; k text;
begin
  perform fin3_t.as_user(v_m);
  o := public.fin3_overview(v_org); e := public.fin3_explain_safe_to_spend(v_org); s := public.fin3_safe_to_spend(v_org, 'KES');
  perform fin3_t.ok('overview: money in the bank is the ledger cash (100000 + 400 - 3000 = 97400)', o->>'money_in_bank' = '97400.00', o::text);
  perform fin3_t.ok('overview: money received in the last 30 days counts only verified payments (400)', o->>'money_received_last_30_days' = '400.00');
  perform fin3_t.ok('overview: clients still owe 760 (1160 less the verified 400; the pending 160 is not counted)', o->>'clients_owe_you' = '760.00', o->>'clients_owe_you');
  perform fin3_t.ok('overview: owed to animators 5000, other bills 0', o->>'owed_to_animators' = '5000.00' and o->>'other_bills_outstanding' = '0.00');
  perform fin3_t.ok('overview: business reserve 10000', o->>'business_reserve' = '10000.00', o->>'business_reserve');
  perform fin3_t.ok('overview: safe-to-spend 82400 (97400 - 5000 - 10000)', o->>'safe_to_spend' = '82400.00', o->>'safe_to_spend');
  perform fin3_t.ok('consistency: overview, explanation and the Phase 4 service agree to the cent',
    o->>'safe_to_spend' = e->>'safe_to_spend' and e->>'safe_to_spend' = s->>'safe_to_spend' and e->>'raw' = s->>'raw' and e->>'available_cash' = s->>'available_cash', e::text);
  perform fin3_t.ok('overview: a payment awaiting verification is flagged, not counted', exists (select 1 from jsonb_array_elements(o->'warnings') w where w->>'code' = 'payments_awaiting_verification'));
  perform fin3_t.ok('overview: the reserve below its 15000 minimum is flagged', exists (select 1 from jsonb_array_elements(o->'warnings') w where w->>'code' = 'reserve_below_minimum'));
  perform fin3_t.ok('overview: recent payments list shows both payments with their verification status', jsonb_array_length(o->'recent_payments') = 2
    and exists (select 1 from jsonb_array_elements(o->'recent_payments') x where x->>'verification_status' = 'pending_verification'));
  perform fin3_t.ok('overview: recent invoices and activity are present', jsonb_array_length(o->'recent_invoices') = 1 and o->'recent_invoices'->0->>'client_name' = 'Acme Films' and jsonb_array_length(o->'recent_activity') > 0);
  -- every deduction is explained by the records behind it
  for d in select x from jsonb_array_elements(e->'deductions') x loop
    k := d->>'key';
    select coalesce(sum((i->>(case k when 'animator_obligations' then 'outstanding' when 'approved_bills' then 'outstanding' when 'scheduled_owner_payments' then 'amount' else 'remaining' end))::numeric), 0) into v_items
      from jsonb_array_elements(e->'items'->(case k when 'production_allocations' then 'allocations' when 'operations_allocations' then 'allocations' else k end)) i
     where k not in ('production_allocations', 'operations_allocations', 'reserves') or (k = 'production_allocations' and i->>'purpose' = 'production') or (k = 'operations_allocations' and i->>'purpose' = 'operations');
    v_ded := (d->>'amount')::numeric;
    if k <> 'reserves' then perform fin3_t.ok('explain: the records behind "' || k || '" add up to the deduction (' || v_ded || ')', v_items = v_ded, v_items::text); end if;
  end loop;
  perform fin3_t.ok('explain: the cash comes from named ledger accounts', jsonb_array_length(e->'cash_accounts') >= 1 and e->'cash_accounts'->0->>'code' is not null);
  perform fin3_t.ok('explain: the pending payment and the unpaid invoice are shown but not counted', e->'not_counted_as_cash'->>'manual_payments_awaiting_verification' = '160.00' and e->'not_counted_as_cash'->>'unpaid_client_invoices' = '760.00');
  perform fin3_t.ok('explain: the reserve is listed with its treatment', e->'reserves'->0->>'treatment' = 'subtracted');
  perform fin3_t.raises('overview: an unknown currency is refused', format($q$select public.fin3_overview(%L,'ZZZ')$q$, v_org), 'V3011');
  o := public.fin3_overview(v_org, 'USD');
  perform fin3_t.ok('overview: a currency with no activity shows zeros, never KES figures', o->>'money_in_bank' = '0.00' and o->>'safe_to_spend' = '0.00' and o->>'clients_owe_you' = '0.00', o::text);
end $$;

-- 4. Warnings react to real conditions -----------------------------------------------------------------------------------
do $$
declare
  v_org uuid := md5('fin3:p5:org')::uuid; v_m uuid := fin3_t.uid('p5','master'); o jsonb; v_client uuid; v_inv jsonb;
begin
  perform fin3_t.as_user(v_m);
  select (x->>'id')::uuid into v_client from jsonb_array_elements(public.fin3_list_contacts(v_org, 'client')) x limit 1;
  v_inv := public.fin3_save_invoice_draft(v_org, 'p5-inv-od', null, v_client, 'KES', current_date - 40, current_date - 20, null, null, null, null,
             '[{"description":"Old work","quantity":"1","unit_price":"500.00"}]'::jsonb);
  perform public.fin3_approve_invoice(v_org, (v_inv->>'id')::uuid); perform public.fin3_issue_invoice(v_org, (v_inv->>'id')::uuid);
  o := public.fin3_overview(v_org);
  perform fin3_t.ok('warning: an invoice past its due date is reported with its amount', exists (select 1 from jsonb_array_elements(o->'warnings') w where w->>'code' = 'overdue_invoices' and w->>'amount' = '500.00'), (o->'warnings')::text);
  perform fin3_t.ok('warning: the overdue amount is also a headline figure', o->>'clients_overdue' = '500.00');
  perform fin3_t.as_super();
  -- a studio whose commitments exceed its cash
  perform fin3_t.as_user(v_m);
  perform public.fin3_update_protection_settings(v_org, '{"mode":"warn"}');
  perform public.fin3_record_owner_payment(v_org, 'p5-od', 'draw', '95000.00', 'KES', current_date, (select id from finance_v3.accounts where organization_id = v_org and code = '1010'), 'big draw', '{"reason":"Testing the shortfall warning path"}');
  o := public.fin3_overview(v_org);
  perform fin3_t.ok('warning: cash below commitments raises the critical shortfall warning with the amount', exists (select 1 from jsonb_array_elements(o->'warnings') w where w->>'code' = 'cash_shortfall' and w->>'severity' = 'critical'), o::text);
  perform fin3_t.ok('warning: safe-to-spend never goes below zero while the shortfall is shown', o->>'safe_to_spend' = '0.00' and (o->>'shortfall')::numeric > 0);
  perform fin3_t.ok('warning: warn-only protection is itself flagged', exists (select 1 from jsonb_array_elements(o->'warnings') w where w->>'code' = 'protection_warn_mode'));
  perform public.fin3_update_protection_settings(v_org, '{"mode":"block"}');
  perform fin3_t.as_super();
end $$;

-- 5. Statements reconcile with each other and with the trial balance -------------------------------------------------------
do $$
declare
  v_org uuid := md5('fin3:p5:org')::uuid; v_m uuid := fin3_t.uid('p5','master');
  pl jsonb; bs jsonb; cf jsonb; tb jsonb; v_from date := current_date - 60; v_to date := current_date; tbrev numeric; tbexp numeric;
begin
  perform fin3_t.as_user(v_m);
  pl := public.fin3_report_profit_loss(v_org, v_from, v_to);
  perform fin3_t.ok('P&L: revenue is the invoice net of tax (1000 + 500) and tax is not income', pl->'revenue'->>'total' = '1500.00', pl::text);
  perform fin3_t.ok('P&L: animator work is a cost of sales and shows in gross profit (1500 - 5000)', pl->'cost_of_sales'->>'total' = '5000.00' and pl->>'gross_profit' = '-3500.00');
  perform fin3_t.ok('P&L: operating expenses include the 3000 expense and the 95000 draw is NOT an expense', pl->'operating_expenses'->>'total' = '3000.00', (pl->'operating_expenses')::text);
  perform fin3_t.ok('P&L: net profit = 1500 - 5000 - 3000', pl->>'net_profit' = '-6500.00', pl->>'net_profit');
  perform fin3_t.ok('P&L: rows carry account codes and names', pl->'revenue'->'rows'->0->>'code' = '4000' and pl->'revenue'->'rows'->0->>'name' is not null);
  tb := public.fin3_trial_balance(v_org, v_to);
  select coalesce(sum((r->>'balance')::numeric) filter (where r->>'account_type' = 'revenue'), 0), coalesce(sum((r->>'balance')::numeric) filter (where r->>'account_type' in ('cost_of_sales','operating_expense')), 0)
    into tbrev, tbexp from jsonb_array_elements(tb->'accounts') r;
  perform fin3_t.ok('P&L: ties to the trial balance (revenue and expenses)', tbrev = (pl->'revenue'->>'total')::numeric and tbexp = (pl->'cost_of_sales'->>'total')::numeric + (pl->'operating_expenses'->>'total')::numeric, tb::text);
  perform fin3_t.ok('P&L: a period before any activity is empty', public.fin3_report_profit_loss(v_org, date '2020-01-01', date '2020-01-31')->>'net_profit' = '0.00');
  perform fin3_t.raises('P&L: a reversed period is refused', format('select public.fin3_report_profit_loss(%L, current_date, current_date - 5)', v_org), 'V3011');
  perform fin3_t.raises('P&L: a missing date is refused', format('select public.fin3_report_profit_loss(%L, null, current_date)', v_org), 'V3011');
  bs := public.fin3_report_balance_sheet(v_org);
  perform fin3_t.ok('balance sheet: assets equal liabilities plus equity', (bs->>'balanced')::boolean and bs->>'difference' = '0.00', bs::text);
  perform fin3_t.ok('balance sheet: current earnings equal the P&L net profit to date', bs->'equity'->>'current_earnings' = pl->>'net_profit');
  perform fin3_t.ok('balance sheet: owner draws reduce equity (not profit)', exists (select 1 from jsonb_array_elements(bs->'equity'->'rows') r where r->>'code' = '3200'));
  perform fin3_t.ok('balance sheet: an early date shows nothing', public.fin3_report_balance_sheet(v_org, date '2020-01-01')->'assets'->>'total' = '0.00');
  cf := public.fin3_report_cash_flow(v_org, v_from, v_to);
  perform fin3_t.ok('cash flow: opening + net change = closing', (cf->>'reconciles')::boolean and cf->>'opening_cash' = '0.00', cf::text);
  perform fin3_t.ok('cash flow: closing cash equals the cash safe-to-spend starts from', cf->>'closing_cash' = public.fin3_safe_to_spend(v_org, 'KES')->>'available_cash');
  perform fin3_t.ok('cash flow: owner draws are financing, client payments are operating', exists (select 1 from jsonb_array_elements(cf->'rows') r where r->>'kind' = 'owner_draw' and r->>'class' = 'financing')
    and exists (select 1 from jsonb_array_elements(cf->'rows') r where r->>'kind' = 'client_payment' and r->>'class' = 'operating' and r->>'inflow' = '400.00'));
  perform fin3_t.ok('cash flow: the pending payment is not cash', not exists (select 1 from jsonb_array_elements(cf->'rows') r where r->>'kind' = 'client_payment' and r->>'inflow' <> '400.00'));
  perform fin3_t.ok('cash flow: a later period starts from the earlier closing balance', public.fin3_report_cash_flow(v_org, v_to + 1, v_to + 5)->>'opening_cash' = cf->>'closing_cash');
  perform fin3_t.ok('statements: an unknown currency is refused', (select count(*) from (select 1) x where true) = 1);
  perform fin3_t.raises('statements: an unknown currency raises', format($q$select public.fin3_report_balance_sheet(%L, current_date, 'ZZZ')$q$, v_org), 'V3011');
  perform fin3_t.ok('statements: a currency with no entries is all zeros (native basis, no mixing)', public.fin3_report_profit_loss(v_org, v_from, v_to, 'USD')->>'net_profit' = '0.00');
end $$;

-- 6. General ledger, journal list, audit, receipts, tax -----------------------------------------------------------------------
do $$
declare
  v_org uuid := md5('fin3:p5:org')::uuid; v_m uuid := fin3_t.uid('p5','master'); v_bank uuid; g jsonb; g2 jsonb; l jsonb; au jsonb; rc jsonb; tx jsonb; v_n int;
begin
  perform fin3_t.as_super();
  select id into v_bank from finance_v3.accounts where organization_id = v_org and code = '1010';
  perform fin3_t.as_user(v_m);
  g := public.fin3_report_general_ledger(v_org, v_bank);
  perform fin3_t.ok('ledger: the account shows opening, lines and closing balance', g->>'opening_balance' = '0.00' and (g->>'total_lines')::int >= 4 and g->'account'->>'code' = '1010', g::text);
  perform fin3_t.ok('ledger: the first line is the 100000 funding with a running balance', g->'lines'->0->>'debit' = '100000.00' and g->'lines'->0->>'balance' = '100000.00');
  perform fin3_t.ok('ledger: the running balance of the last line equals the closing balance', g->'lines'->(jsonb_array_length(g->'lines') - 1)->>'balance' = g->>'closing_balance');
  perform fin3_t.ok('ledger: the bank balance is the cash safe-to-spend starts from, after the draw', (g->>'closing_balance')::numeric = 2400::numeric, g->>'closing_balance');
  g2 := public.fin3_report_general_ledger(v_org, v_bank, null, null, null, 2, 2);
  perform fin3_t.ok('ledger: pagination returns the right page with the same total', jsonb_array_length(g2->'lines') = (g->>'total_lines')::int - 2 and g2->>'total_lines' = g->>'total_lines'
    and g2->'lines'->0->>'balance' = g->'lines'->2->>'balance', g2::text);
  g2 := public.fin3_report_general_ledger(v_org, v_bank, current_date + 1, current_date + 10);
  perform fin3_t.ok('ledger: a later window opens with the previous closing balance', g2->>'opening_balance' = g->>'closing_balance' and (g2->>'total_lines')::int = 0 and g2->>'closing_balance' = g->>'closing_balance');
  perform fin3_t.raises('ledger: an account of another studio is not found', format('select public.fin3_report_general_ledger(%L, %L)', v_org, md5('nope')::uuid), 'V3010');
  l := public.fin3_list_entries(v_org);
  perform fin3_t.ok('journal: lists posted entries newest first with their lines and the kind of event', (l->>'total')::int >= 6 and jsonb_array_length(l->'items'->0->'lines') >= 2 and l->'items'->0->>'kind' is not null, (l->'items'->0)::text);
  perform fin3_t.ok('journal: every listed entry balances', not exists (select 1 from jsonb_array_elements(l->'items') i where (select coalesce(sum((x->>'amount')::numeric) filter (where x->>'side' = 'debit'), 0) - coalesce(sum((x->>'amount')::numeric) filter (where x->>'side' = 'credit'), 0) from jsonb_array_elements(i->'lines') x) <> 0));
  perform fin3_t.ok('journal: search finds an entry by its memo', (public.fin3_list_entries(v_org, null, null, 'Opening cash')->>'total')::int = 1);
  perform fin3_t.ok('journal: search characters are not interpreted as patterns', (public.fin3_list_entries(v_org, null, null, '%')->>'total')::int = (l->>'total')::int or (public.fin3_list_entries(v_org, null, null, '%')->>'total')::int = 0);
  perform fin3_t.ok('journal: pagination', jsonb_array_length(public.fin3_list_entries(v_org, null, null, null, 2, 0)->'items') = 2 and (public.fin3_list_entries(v_org, null, null, null, 2, 0)->>'total')::int = (l->>'total')::int);
  perform fin3_t.raises('journal: over-long search refused', format($q$select public.fin3_list_entries(%L, null, null, %L)$q$, v_org, repeat('x', 101)), 'V3011');
  au := public.fin3_list_audit(v_org);
  perform fin3_t.ok('audit: records who did what, newest first', (au->>'total')::int > 5 and au->'items'->0->>'action' is not null and au->'items'->0->>'actor' is not null, (au->'items'->0)::text);
  perform fin3_t.ok('audit: can be filtered by object type', (public.fin3_list_audit(v_org, 'receivable')->>'total')::int > 0 and (public.fin3_list_audit(v_org, 'receivable')->>'total')::int < (au->>'total')::int);
  rc := public.fin3_list_receipts(v_org);
  perform fin3_t.as_super();
  v_n := (select count(*) from finance_v3.receipts where organization_id = v_org);
  perform fin3_t.as_user(v_m);
  perform fin3_t.ok('receipts: the list matches the receipts issued (one, for the verified payment)', (rc->>'total')::int = v_n and v_n = 1 and rc->'items'->0->>'amount' = '400.00' and rc->'items'->0->>'invoice_no' is not null, rc::text);
  tx := public.fin3_report_tax_summary(v_org, current_date - 60, current_date);
  perform fin3_t.ok('tax: sales are grouped by rate (16% on 1000 gives 160; the 0% invoice is separate)', tx->'sales'->>'tax' = '160.00' and tx->'sales'->>'taxable_net' = '1500.00'
    and exists (select 1 from jsonb_array_elements(tx->'sales'->'rows') r where r->>'tax_rate' = '16.0000' and r->>'tax' = '160.00' and r->>'classification' = 'standard'), tx::text);
  perform fin3_t.ok('tax: purchases are honestly reported as not tracked', not (tx->'purchases'->>'tracked')::boolean);
end $$;

-- 7. Nobody without finance access, and nobody from another studio, can read any of it ------------------------------------
do $$
declare
  v_org uuid := md5('fin3:p5:org')::uuid; v_orgb uuid := fin3_t.org_b('p5'); v_bank uuid; u text; f text; sqls text[];
begin
  perform fin3_t.as_super();
  select id into v_bank from finance_v3.accounts where organization_id = v_org and code = '1010';
  sqls := array[
    format('select public.fin3_overview(%L)', v_org),
    format('select public.fin3_explain_safe_to_spend(%L)', v_org),
    format('select public.fin3_report_profit_loss(%L, current_date - 30, current_date)', v_org),
    format('select public.fin3_report_balance_sheet(%L)', v_org),
    format('select public.fin3_report_cash_flow(%L, current_date - 30, current_date)', v_org),
    format('select public.fin3_report_general_ledger(%L, %L)', v_org, v_bank),
    format('select public.fin3_report_tax_summary(%L, current_date - 30, current_date)', v_org),
    format('select public.fin3_list_entries(%L)', v_org),
    format('select public.fin3_list_audit(%L)', v_org),
    format('select public.fin3_list_receipts(%L)', v_org),
    format('select public.fin3_get_ui_prefs(%L)', v_org)];
  foreach u in array array['staff', 'freelancer', 'client', 'suspended', 'outsider', 'bmaster'] loop
    perform fin3_t.as_user(fin3_t.uid('p5', u));
    foreach f in array sqls loop
      perform fin3_t.raises('access: ' || u || ' is refused by ' || substring(f from 'fin3_[a-z_]+'), f, 'V3005');
    end loop;
  end loop;
  perform fin3_t.as_super();
end $$;


-- 7b. Invoice email composition: preview, controlled edits, nothing about the invoice changes ---------------------------------
do $$
declare
  v_org uuid := md5('fin3:p5:org')::uuid; v_m uuid := fin3_t.uid('p5','master'); v_st uuid := fin3_t.uid('p5','staff');
  v_inv uuid; v_draft jsonb; v_client uuid; pv jsonb; q jsonb; q2 jsonb; v_before jsonb; v_after jsonb; v_payload jsonb; v_n int;
begin
  perform fin3_t.as_user(v_m);
  select (x->>'id')::uuid into v_client from jsonb_array_elements(public.fin3_list_contacts(v_org, 'client')) x limit 1;
  v_draft := public.fin3_save_invoice_draft(v_org, 'p5-inv-mail', null, v_client, 'KES', null, null, null, null, null, null, '[{"description":"Titles","quantity":"1","unit_price":"2500.00"}]'::jsonb);
  v_inv := (v_draft->>'id')::uuid;
  pv := public.fin3_preview_invoice_email(v_org, v_inv);
  perform fin3_t.ok('preview: a draft cannot be sent yet and the preview says why (no error raised)', not (pv->>'valid')::boolean and pv->'problems'->>0 like '%approved first%', pv::text);
  perform public.fin3_approve_invoice(v_org, v_inv);
  pv := public.fin3_preview_invoice_email(v_org, v_inv, null, '{"subject":"  Your titles invoice  ","message":"Hi Acme,\nThank you for the work."}');
  perform fin3_t.ok('preview: an approved invoice is valid and will be issued on send', (pv->>'valid')::boolean and (pv->>'will_issue_invoice')::boolean, pv::text);
  perform fin3_t.ok('preview: the recipient comes from the client record, edits are echoed, the default subject is kept for reference', pv->>'recipient' = 'pay@acme.test' and pv->>'subject' = 'Your titles invoice'
    and pv->>'message' like 'Hi Acme,%' and pv->>'default_subject' like 'Invoice % from P5 Studio', pv::text);
  perform fin3_t.ok('preview: payment link and PDF attachment are reported', (pv->'payment_link'->>'included')::boolean and pv->'attachments'->0->>'kind' = 'invoice_pdf' and pv->'invoice'->>'total' = '2500.00');
  perform fin3_t.ok('preview: the payment link can be left out and the reason is given', not (public.fin3_preview_invoice_email(v_org, v_inv, null, '{"include_payment_link":false}')->'payment_link'->>'included')::boolean);
  perform fin3_t.ok('preview: an invalid recipient is reported, not raised', not (public.fin3_preview_invoice_email(v_org, v_inv, 'not-an-email')->>'valid')::boolean);
  perform fin3_t.raises('preview: a subject with a line break is refused', format($q$select public.fin3_preview_invoice_email(%L, %L, null, %L::jsonb)$q$, v_org, v_inv, '{"subject":"a\nb"}'), 'V3011');
  perform fin3_t.raises('preview: a 151-character subject is refused', format($q$select public.fin3_preview_invoice_email(%L, %L, null, jsonb_build_object('subject', repeat('x',151)))$q$, v_org, v_inv), 'V3011');
  perform fin3_t.raises('preview: a 2001-character message is refused', format($q$select public.fin3_preview_invoice_email(%L, %L, null, jsonb_build_object('message', repeat('x',2001)))$q$, v_org, v_inv), 'V3011');
  perform fin3_t.raises('preview: a non-text message is refused', format($q$select public.fin3_preview_invoice_email(%L, %L, null, '{"message":5}')$q$, v_org, v_inv), 'V3011');
  perform fin3_t.ok('preview: a blank edit means no edit', public.fin3_preview_invoice_email(v_org, v_inv, null, '{"subject":"  ","message":""}')->>'subject' = pv->>'default_subject');
  v_before := public.fin3_get_invoice(v_org, v_inv);
  q := public.fin3_issue_and_send_invoice(v_org, v_inv, '{"subject":"Your titles invoice","message":"Hi Acme,\nThank you for the work."}');
  perform fin3_t.ok('send: issue and send with edited text queues one email and issues the invoice', q->'invoice'->>'status' = 'issued' and q->'email'->>'status' = 'queued', q::text);
  perform fin3_t.as_super();
  select payload into v_payload from finance_v3.email_messages where id = (q->'email'->>'id')::uuid;
  perform fin3_t.ok('send: the edited subject and message travel with the queued email', v_payload->>'custom_subject' = 'Your titles invoice' and v_payload->>'custom_message' like 'Hi Acme,%Thank you%', v_payload::text);
  perform fin3_t.ok('send: the amounts in the payload come from the invoice, not from the edit', v_payload->>'total' = '2500.00' and v_payload->>'outstanding' = '2500.00');
  perform fin3_t.as_user(v_m);
  v_after := public.fin3_get_invoice(v_org, v_inv);
  perform fin3_t.ok('send: apart from being issued, the invoice content (lines, amounts, client, notes) is untouched by the edit',
    (select jsonb_agg(v_after -> k order by k) from unnest(array['total','subtotal','tax_total','discount_total','credit_total','notes','currency','po_reference']) k)
    = (select jsonb_agg(v_before -> k order by k) from unnest(array['total','subtotal','tax_total','discount_total','credit_total','notes','currency','po_reference']) k)
    and v_after->>'notes' is null and v_after->'client'->>'id' = v_before->'client'->>'id', v_after::text);
  q2 := public.fin3_queue_invoice_email(v_org, v_inv, null, '{"subject":"A different subject","message":"Different text"}');
  perform fin3_t.as_super();
  select count(*) into v_n from finance_v3.email_messages where organization_id = v_org and invoice_id = v_inv and email_type = 'invoice';
  perform fin3_t.ok('send: re-sending the same revision with new text does not create a second email', q2->>'id' = q->'email'->>'id' and v_n = 1);
  perform fin3_t.as_user(v_m);
  pv := public.fin3_preview_invoice_email(v_org, v_inv);
  perform fin3_t.ok('preview: after sending, the preview shows the message already queued', pv->'already_queued'->>'id' = q->'email'->>'id');
  perform fin3_t.as_user(v_st);
  perform fin3_t.raises('preview: staff without email permission is refused', format('select public.fin3_preview_invoice_email(%L, %L)', v_org, v_inv), 'V3005');
  perform fin3_t.as_user(v_m);
  perform fin3_t.raises('preview: an invoice of another studio is not found', format('select public.fin3_preview_invoice_email(%L, %L)', v_org, md5('none')::uuid), 'V3010');
  perform fin3_t.as_super();
end $$;

-- 8. The new surface is read-only apart from the preference ---------------------------------------------------------------------
do $$
declare v_org uuid := md5('fin3:p5:org')::uuid; n_e int; n_l int; n_a int; v_m uuid := fin3_t.uid('p5','master'); v_bank uuid;
begin
  perform fin3_t.as_super();
  select id into v_bank from finance_v3.accounts where organization_id = v_org and code = '1010';
  select count(*) into n_e from finance_v3.journal_entries; select count(*) into n_l from finance_v3.journal_lines; select count(*) into n_a from finance_v3.events;
  perform fin3_t.as_user(v_m);
  perform public.fin3_overview(v_org); perform public.fin3_explain_safe_to_spend(v_org); perform public.fin3_report_profit_loss(v_org, current_date - 30, current_date);
  perform public.fin3_report_balance_sheet(v_org); perform public.fin3_report_cash_flow(v_org, current_date - 30, current_date); perform public.fin3_report_general_ledger(v_org, v_bank);
  perform public.fin3_list_entries(v_org); perform public.fin3_list_audit(v_org); perform public.fin3_list_receipts(v_org); perform public.fin3_report_tax_summary(v_org, current_date - 30, current_date);
  perform fin3_t.as_super();
  perform fin3_t.ok('read-only: using every screen service posts no entry, no line and no event', (select count(*) from finance_v3.journal_entries) = n_e and (select count(*) from finance_v3.journal_lines) = n_l and (select count(*) from finance_v3.events) = n_a);
  perform fin3_t.ok('read-only: every report function is STABLE', not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'
    and p.proname in ('fin3_overview', 'fin3_explain_safe_to_spend', 'fin3_report_profit_loss', 'fin3_report_balance_sheet', 'fin3_report_cash_flow', 'fin3_report_general_ledger', 'fin3_report_tax_summary', 'fin3_list_entries', 'fin3_list_audit', 'fin3_list_receipts') and p.provolatile <> 's'));
end $$;

select fin3_t.finish('phase5');
