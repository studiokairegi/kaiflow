-- Finance V3 Phase 2: ledger, posting, immutability, reversal, FX, rounding, period lock, drafts, audit.
-- Runs on a DISPOSABLE PostgreSQL (see run.sh). Every assertion prints PASS/FAIL; the file exits non-zero on any FAIL.
\set ON_ERROR_STOP on
set client_min_messages = notice;
select set_config('fin3_t.suite', 'ledger', false);
select fin3_t.make_org('ledger'), fin3_t.make_org('ledger_jpy'), fin3_t.make_org('ledger_kwd'), fin3_t.make_org('ledger_bc');

-- ===================================================================================================================
-- 1. Organization setup
-- ===================================================================================================================
do $$
declare
  v_org uuid := md5('fin3:ledger:org')::uuid; v_m uuid := fin3_t.uid('ledger','master');
  v_fa uuid := fin3_t.uid('ledger','finadmin'); v_st uuid := fin3_t.uid('ledger','staff');
  r jsonb;
begin
  perform fin3_t.as_user(v_m);
  perform fin3_t.raises('init: missing base currency is rejected (no silent default)', format('select public.fin3_init_organization(%L, null)', v_org), 'V3011');
  perform fin3_t.raises('init: unknown currency rejected', format('select public.fin3_init_organization(%L, %L)', v_org, 'XXX'), 'V3011');
  perform fin3_t.as_user(v_st);
  perform fin3_t.raises('init: staff without finance.admin rejected', format('select public.fin3_init_organization(%L, %L)', v_org, 'KES'), 'V3005');
  perform fin3_t.as_user(v_fa);
  perform fin3_t.raises('init: finance-department admin without finance.admin rejected', format('select public.fin3_init_organization(%L, %L)', v_org, 'KES'), 'V3005');
  perform fin3_t.as_user(v_m);
  r := public.fin3_init_organization(v_org, 'kes');
  perform fin3_t.ok('init: creates settings with upper-cased base currency', r->>'base_currency' = 'KES' and (r->>'created')::boolean);
  perform fin3_t.ok('init: seeds the animation-studio chart (45 accounts)', (r->>'accounts_seeded')::int = 45, r->>'accounts_seeded');
  perform fin3_t.ok('init: engine defaults to v2 (D-09) and lock is empty', r->>'engine' = 'v2' and r->>'period_lock_date' is null);
  r := public.fin3_init_organization(v_org, 'KES');
  perform fin3_t.ok('init: second call is idempotent (nothing created)', not (r->>'created')::boolean and (r->>'accounts_seeded')::int = 0);
  perform fin3_t.raises('init: re-init with a different currency refused', format('select public.fin3_init_organization(%L, %L)', v_org, 'USD'), 'V3011');
  perform fin3_t.as_super();
  perform fin3_t.ok('init: audit row written exactly once', (select count(*) from finance_v3.audit_log where organization_id = v_org and action = 'init_organization') = 1);
end $$;

-- ===================================================================================================================
-- 2. Chart of accounts
-- ===================================================================================================================
do $$
declare
  v_org uuid := md5('fin3:ledger:org')::uuid; v_m uuid := fin3_t.uid('ledger','master');
  v_fa uuid := fin3_t.uid('ledger','finadmin'); v_st uuid := fin3_t.uid('ledger','staff');
  a jsonb; v_id uuid;
begin
  perform fin3_t.as_user(v_m);
  perform fin3_t.ok('chart: 45 active accounts listed', jsonb_array_length(public.fin3_list_accounts(v_org)) = 45);
  perform fin3_t.as_super();
  perform fin3_t.ok('chart: every account type is represented',
    (select count(distinct account_type) from finance_v3.accounts where organization_id = v_org) = 8);
  perform fin3_t.ok('chart: required system accounts exist and are flagged',
    (select count(*) from finance_v3.accounts where organization_id = v_org and is_system
        and system_key in ('accounts_receivable','accounts_payable','animator_payables','fx_gain','fx_loss','opening_balance',
                           'owner_draws','owner_contributions','retained_earnings','cash_and_bank','payment_clearing')) = 11);
  perform fin3_t.ok('chart: the three bank/cash accounts carry the base currency; the clearing account (1050) accepts any currency',
    (select count(*) from finance_v3.accounts c join finance_v3.accounts p on p.id = c.parent_id
       where c.organization_id = v_org and p.code = '1000' and c.currency = 'KES') = 3
    and (select count(*) from finance_v3.accounts c join finance_v3.accounts p on p.id = c.parent_id
       where c.organization_id = v_org and p.code = '1000' and c.currency is null and c.code = '1050') = 1);
  perform fin3_t.ok('chart: normal balance derived from type',
    (select normal_balance from finance_v3.accounts where organization_id = v_org and code = '1100') = 'debit'
    and (select normal_balance from finance_v3.accounts where organization_id = v_org and code = '4000') = 'credit');

  perform fin3_t.as_user(v_m);
  a := public.fin3_upsert_account(v_org, '{"code":"6150","name":"Studio Insurance","account_type":"operating_expense"}');
  perform fin3_t.ok('chart: master can add an account', a->>'code' = '6150' and not (a->>'is_system')::boolean);
  a := public.fin3_upsert_account(v_org, '{"code":"6150","description":"Premises and equipment cover"}');
  perform fin3_t.ok('chart: upsert by code updates', a->>'description' = 'Premises and equipment cover');
  perform fin3_t.raises('chart: code outside the type range is rejected by constraint',
    format('select public.fin3_upsert_account(%L, %L)', v_org, '{"code":"4150","name":"Bad","account_type":"asset"}'), '23514');
  perform fin3_t.raises('chart: new account needs code, name and type',
    format('select public.fin3_upsert_account(%L, %L)', v_org, '{"code":"6151"}'), 'V3011');
  perform fin3_t.raises('chart: unknown field rejected',
    format('select public.fin3_upsert_account(%L, %L)', v_org, '{"code":"6152","name":"x","account_type":"operating_expense","color":"red"}'), 'V3011');
  a := public.fin3_upsert_account(v_org, '{"code":"1100","name":"Trade Receivables"}');
  perform fin3_t.ok('chart: a system account can be renamed', a->>'name' = 'Trade Receivables' and (a->>'is_system')::boolean);
  perform fin3_t.raises('chart: a system account cannot be retyped',
    format('select public.fin3_upsert_account(%L, %L)', v_org, '{"code":"1100","account_type":"liability"}'), 'V3009');
  perform fin3_t.raises('chart: a system account cannot be deactivated',
    format('select public.fin3_upsert_account(%L, %L)', v_org, '{"code":"1100","is_active":false}'), 'V3009');
  perform fin3_t.raises('chart: a parent must have the same type',
    format('select public.fin3_upsert_account(%L, %L)', v_org, '{"code":"6150","parent_code":"1000"}'), 'V3009');
  perform fin3_t.as_user(v_fa);
  perform fin3_t.raises('chart: finance-department admin lacks finance.admin', format('select public.fin3_upsert_account(%L, %L)', v_org, '{"code":"6153","name":"x","account_type":"operating_expense"}'), 'V3005');
  perform fin3_t.as_user(v_st);
  perform fin3_t.raises('chart: staff cannot list accounts', format('select public.fin3_list_accounts(%L)', v_org), 'V3005');
  perform fin3_t.as_super();
  perform fin3_t.raises('chart: system account cannot be deleted (even by the owner role)',
    format('delete from finance_v3.accounts where organization_id = %L and code = %L', v_org, '1100'), 'V3009');
  a := null;
end $$;

-- ===================================================================================================================
-- 3. Posting: balanced, unbalanced, validation, idempotency, gapless numbers
-- ===================================================================================================================
do $$
declare
  v_org uuid := md5('fin3:ledger:org')::uuid; v_m uuid := fin3_t.uid('ledger','master');
  e1 uuid; e1b uuid; e2 uuid; g jsonb; tb jsonb; n_before int; n_after int; v_audit_before int; v_audit_after int;
  v_proj uuid := fin3_t.proj('ledger'); v_projb uuid := fin3_t.projb('ledger');
begin
  perform fin3_t.as_user(v_m);
  e1 := public.fin3_post_journal(v_org, 'k-1', date '2026-11-15', 'First sale', 'INV-1', fin3_t.simple_lines('100.00', 'KES'));
  g := public.fin3_get_entry(v_org, e1);
  perform fin3_t.ok('post: balanced entry is posted with entry_no 1', g->>'status' = 'posted' and (g->>'entry_no')::int = 1);
  perform fin3_t.ok('post: base-currency lines are native with base = native',
    g->>'fx_status' = 'native' and g#>>'{lines,0,amount_base}' = '100.0000' and g#>>'{lines,1,amount_base}' = '100.0000');
  perform fin3_t.ok('post: memo, reference and base currency recorded', g->>'memo' = 'First sale' and g->>'reference' = 'INV-1' and g->>'base_currency' = 'KES');
  tb := public.fin3_trial_balance(v_org, date '2026-12-31');
  perform fin3_t.ok('trial balance: balanced and totals equal',
    (tb->>'balanced')::boolean and tb->>'total_debits' = '100.0000' and tb->>'total_credits' = '100.0000' and tb->>'basis' = 'base');

  -- rejection of invalid entries
  v_audit_before := (select count(*) from finance_v3.audit_log where organization_id = v_org);
  perform fin3_t.raises('post: unbalanced entry rejected (V3001)',
    format($q$select public.fin3_post_journal(%L,'k-bad',date '2026-11-15','x','x',%L)$q$, v_org,
      '[{"account_code":"1010","side":"debit","amount":"100.00","currency":"KES"},{"account_code":"4000","side":"credit","amount":"90.00","currency":"KES"}]'), 'V3001');
  perform fin3_t.raises('post: entry with only debits rejected (V3001)',
    format($q$select public.fin3_post_journal(%L,'k-bad2',date '2026-11-15','x','x',%L)$q$, v_org,
      '[{"account_code":"1010","side":"debit","amount":"100.00","currency":"KES"},{"account_code":"1020","side":"debit","amount":"100.00","currency":"KES"}]'), 'V3001');
  perform fin3_t.raises('post: balanced in total but not per currency rejected (V3001)',
    format($q$select public.fin3_post_journal(%L,'k-bad3',date '2026-11-15','x','x',%L)$q$, v_org,
      '[{"account_code":"1100","side":"debit","amount":"100.00","currency":"USD"},{"account_code":"4000","side":"credit","amount":"100.00","currency":"EUR"}]'), 'V3001');
  perform fin3_t.raises('post: single line rejected', format($q$select public.fin3_post_journal(%L,'k-bad4',date '2026-11-15','x','x',%L)$q$, v_org,
      '[{"account_code":"1010","side":"debit","amount":"100.00","currency":"KES"}]'), 'V3011');
  perform fin3_t.raises('post: JSON number amount rejected (amounts are decimal strings)',
    format($q$select public.fin3_post_journal(%L,'k-n',date '2026-11-15','x','x',%L)$q$, v_org,
      '[{"account_code":"1010","side":"debit","amount":100.00,"currency":"KES"},{"account_code":"4000","side":"credit","amount":"100.00","currency":"KES"}]'), 'V3011');
  perform fin3_t.raises('post: 3 decimals rejected for KES (minor unit 2)', format($q$select public.fin3_post_journal(%L,'k-d',date '2026-11-15','x','x',%L)$q$, v_org, fin3_t.simple_lines('1.005', 'KES')::text), 'V3011');
  perform fin3_t.raises('post: zero amount rejected', format($q$select public.fin3_post_journal(%L,'k-z',date '2026-11-15','x','x',%L)$q$, v_org, fin3_t.simple_lines('0.00', 'KES')::text), 'V3011');
  perform fin3_t.raises('post: negative amount rejected', format($q$select public.fin3_post_journal(%L,'k-neg',date '2026-11-15','x','x',%L)$q$, v_org, fin3_t.simple_lines('-5.00', 'KES')::text), 'V3011');
  perform fin3_t.raises('post: exponent notation rejected', format($q$select public.fin3_post_journal(%L,'k-e',date '2026-11-15','x','x',%L)$q$, v_org, fin3_t.simple_lines('1e3', 'KES')::text), 'V3011');
  perform fin3_t.raises('post: unknown line field rejected', format($q$select public.fin3_post_journal(%L,'k-f',date '2026-11-15','x','x',%L)$q$, v_org,
      '[{"account_code":"1010","side":"debit","amount":"1.00","currency":"KES","note":"x"},{"account_code":"4000","side":"credit","amount":"1.00","currency":"KES"}]'), 'V3011');
  perform fin3_t.raises('post: unknown account rejected', format($q$select public.fin3_post_journal(%L,'k-a',date '2026-11-15','x','x',%L)$q$, v_org, fin3_t.simple_lines('1.00', 'KES', '1010', '4999')::text), 'V3009');
  perform fin3_t.raises('post: heading account (1000) cannot be posted to', format($q$select public.fin3_post_journal(%L,'k-h',date '2026-11-15','x','x',%L)$q$, v_org, fin3_t.simple_lines('1.00', 'KES', '1000', '4000')::text), 'V3009');
  perform fin3_t.raises('post: account restricted to KES refuses USD (V3008)', format($q$select public.fin3_post_journal(%L,'k-c',date '2026-11-15','x','x',%L)$q$, v_org, fin3_t.simple_lines('1.00', 'USD', '1010', '4000')::text), 'V3008');
  perform fin3_t.raises('post: unsupported currency rejected', format($q$select public.fin3_post_journal(%L,'k-u',date '2026-11-15','x','x',%L)$q$, v_org, fin3_t.simple_lines('1.00', 'ZZZ')::text), 'V3011');
  perform fin3_t.raises('post: invalid idempotency key rejected', format($q$select public.fin3_post_journal(%L,'bad key!',date '2026-11-15','x','x',%L)$q$, v_org, fin3_t.simple_lines('1.00', 'KES')::text), 'V3011');
  perform fin3_t.raises('post: accounting date out of range rejected', format($q$select public.fin3_post_journal(%L,'k-dt',date '1980-01-01','x','x',%L)$q$, v_org, fin3_t.simple_lines('1.00', 'KES')::text), 'V3011');
  perform fin3_t.raises('post: memo longer than 500 characters rejected', format($q$select public.fin3_post_journal(%L,'k-m',date '2026-11-15',%L,'x',%L)$q$, v_org, repeat('m', 501), fin3_t.simple_lines('1.00', 'KES')::text), 'V3011');
  perform fin3_t.raises('post: project of another studio rejected', format($q$select public.fin3_post_journal(%L,'k-p',date '2026-11-15','x','x',%L,%L)$q$, v_org, fin3_t.simple_lines('1.00', 'KES')::text, v_projb), 'V3011');
  perform fin3_t.as_super();
  v_audit_after := (select count(*) from finance_v3.audit_log where organization_id = v_org);
  perform fin3_t.ok('post: rejected attempts leave no entry, event or audit trace',
    v_audit_after = v_audit_before and (select count(*) from finance_v3.journal_entries where organization_id = v_org) = 1
    and (select count(*) from finance_v3.events where organization_id = v_org) = 1);
  perform fin3_t.as_user(v_m);
  e2 := public.fin3_post_journal(v_org, 'k-proj', date '2026-11-16', 'With project', null, fin3_t.simple_lines('5.00', 'KES'), v_proj);
  perform fin3_t.ok('post: project association stored', public.fin3_get_entry(v_org, e2)->>'project_id' = v_proj::text);

  -- idempotency
  e1b := public.fin3_post_journal(v_org, 'k-1', date '2026-11-15', 'First sale', 'INV-1', fin3_t.simple_lines('100.00', 'KES'));
  perform fin3_t.ok('idempotency: same key and content returns the original entry', e1b = e1);
  perform fin3_t.as_super();
  select count(*) into n_after from finance_v3.journal_entries where organization_id = v_org and status = 'posted';
  perform fin3_t.ok('idempotency: replay created no second entry', n_after = 2);
  perform fin3_t.as_user(v_m);
  perform fin3_t.raises('idempotency: same key with different content is a conflict (V3021)',
    format($q$select public.fin3_post_journal(%L,'k-1',date '2026-11-15','First sale','INV-1',%L)$q$, v_org, fin3_t.simple_lines('101.00', 'KES')::text), 'V3021');
  perform fin3_t.ok('numbering: second entry is 2 (gapless, no number consumed by failures)', (public.fin3_get_entry(v_org, e2)->>'entry_no')::int = 2);
end $$;

-- ===================================================================================================================
-- 4. Immutability and database-level enforcement (as the OWNER role, i.e. bypassing the RPCs)
-- ===================================================================================================================
do $$
declare
  v_org uuid := md5('fin3:ledger:org')::uuid; v_e uuid; v_l uuid; v_ev uuid; v_acc1 uuid; v_acc2 uuid;
begin
  perform fin3_t.as_super();
  select id into v_e from finance_v3.journal_entries where organization_id = v_org and entry_no = 1;
  select id into v_l from finance_v3.journal_lines where entry_id = v_e and line_no = 1;
  perform fin3_t.raises('immutable: UPDATE of a posted entry rejected (V3002)', format('update finance_v3.journal_entries set memo = %L where id = %L', 'tamper', v_e), 'V3002');
  perform fin3_t.raises('immutable: DELETE of a posted entry rejected (V3002)', format('delete from finance_v3.journal_entries where id = %L', v_e), 'V3002');
  perform fin3_t.raises('immutable: UPDATE of a posted line rejected (V3002)', format('update finance_v3.journal_lines set amount_native = 1 where id = %L', v_l), 'V3002');
  perform fin3_t.raises('immutable: DELETE of a posted line rejected (V3002)', format('delete from finance_v3.journal_lines where id = %L', v_l), 'V3002');
  perform fin3_t.raises('immutable: INSERT of a line into a posted entry rejected (V3002)',
    format($q$insert into finance_v3.journal_lines(organization_id, entry_id, line_no, account_id, side, amount_native, currency)
       select organization_id, entry_id, 9, account_id, 'debit', 1, 'KES' from finance_v3.journal_lines where id = %L$q$, v_l), 'V3002');
  perform fin3_t.raises('immutable: status cannot be flipped back to draft', format($q$update finance_v3.journal_entries set status = 'draft' where id = %L$q$, v_e), 'V3002');
  perform fin3_t.raises('immutable: TRUNCATE journal_lines rejected (PostgreSQL refuses first: table is FK-referenced; the V3002 trigger is the second guard)', 'truncate finance_v3.journal_lines', '0A000');
  perform fin3_t.raises('immutable: TRUNCATE journal_entries rejected', 'truncate finance_v3.journal_entries cascade', 'V3002');
  perform fin3_t.raises('append-only: events cannot be updated', format($q$update finance_v3.events set kind = 'reversal' where organization_id = %L$q$, v_org), 'V3002');
  perform fin3_t.raises('append-only: events cannot be deleted', format('delete from finance_v3.events where organization_id = %L', v_org), 'V3002');
  perform fin3_t.raises('append-only: audit_log cannot be updated', format($q$update finance_v3.audit_log set action = 'x' where organization_id = %L$q$, v_org), 'V3002');
  perform fin3_t.raises('append-only: audit_log cannot be deleted', format('delete from finance_v3.audit_log where organization_id = %L', v_org), 'V3002');
  perform fin3_t.raises('append-only: TRUNCATE audit_log rejected', 'truncate finance_v3.audit_log', 'V3002');
  perform fin3_t.raises('chart: an account with postings cannot be retyped', format($q$update finance_v3.accounts set account_type = 'liability', code = '2990' where organization_id = %L and code = '1010'$q$, v_org), 'V3009');
  perform fin3_t.raises('chart: an account with postings cannot be deleted', format($q$delete from finance_v3.accounts where organization_id = %L and code = '1010'$q$, v_org), 'V3009');
  perform fin3_t.raises('chart: an account with postings cannot become a heading', format($q$update finance_v3.accounts set is_postable = false where organization_id = %L and code = '1010'$q$, v_org), 'V3009');
  -- an UNUSED custom account may be deleted by the owner role (DBA path); RPCs never delete.
  delete from finance_v3.accounts where organization_id = v_org and code = '6150';
  perform fin3_t.ok('chart: an unused non-system account can be removed by the owner role', not exists (select 1 from finance_v3.accounts where organization_id = v_org and code = '6150'));

  -- Raw SQL cannot commit an unbalanced POSTED entry: the DEFERRED constraint trigger fires at commit (here forced early).
  perform fin3_t.raises('balance: raw unbalanced posted entry cannot commit (deferred trigger, V3001)', format($x$
    do $y$
    declare ev uuid; en uuid; a1 uuid; a2 uuid;
    begin
      select id into a1 from finance_v3.accounts where organization_id = %1$L and code = '1010';
      select id into a2 from finance_v3.accounts where organization_id = %1$L and code = '4000';
      insert into finance_v3.events(organization_id, kind, idempotency_key, request_hash, accounting_date)
        values (%1$L, 'manual_journal', 'raw-1', repeat('a', 64), date '2026-11-15') returning id into ev;
      insert into finance_v3.journal_entries(organization_id, accounting_date) values (%1$L, date '2026-11-15') returning id into en;
      insert into finance_v3.journal_lines(organization_id, entry_id, line_no, account_id, side, amount_native, currency, fx_status, fx_rate, amount_base)
        values (%1$L, en, 1, a1, 'debit', 100, 'KES', 'native', 1, 100), (%1$L, en, 2, a2, 'credit', 90, 'KES', 'native', 1, 90);
      update finance_v3.journal_entries set status = 'posted', entry_no = 9999, event_id = ev, base_currency = 'KES',
             fx_status = 'native', posted_at = now() where id = en;
      set constraints all immediate;
    end $y$ $x$, v_org), 'V3001');
  perform fin3_t.raises('balance: raw posted entry with no lines cannot commit (V3001)', format($x$
    do $y$
    declare ev uuid; en uuid;
    begin
      insert into finance_v3.events(organization_id, kind, idempotency_key, request_hash, accounting_date)
        values (%1$L, 'manual_journal', 'raw-2', repeat('b', 64), date '2026-11-15') returning id into ev;
      insert into finance_v3.journal_entries(organization_id, accounting_date) values (%1$L, date '2026-11-15') returning id into en;
      update finance_v3.journal_entries set status = 'posted', entry_no = 9998, event_id = ev, base_currency = 'KES',
             fx_status = 'native', posted_at = now() where id = en;
      set constraints all immediate;
    end $y$ $x$, v_org), 'V3001');
  perform fin3_t.raises('balance: raw entry balanced in native but not in base cannot commit (V3001)', format($x$
    do $y$
    declare ev uuid; en uuid; a1 uuid; a2 uuid;
    begin
      select id into a1 from finance_v3.accounts where organization_id = %1$L and code = '1010';
      select id into a2 from finance_v3.accounts where organization_id = %1$L and code = '4000';
      insert into finance_v3.events(organization_id, kind, idempotency_key, request_hash, accounting_date)
        values (%1$L, 'manual_journal', 'raw-3', repeat('c', 64), date '2026-11-15') returning id into ev;
      insert into finance_v3.journal_entries(organization_id, accounting_date) values (%1$L, date '2026-11-15') returning id into en;
      insert into finance_v3.journal_lines(organization_id, entry_id, line_no, account_id, side, amount_native, currency, fx_status, fx_rate, amount_base)
        values (%1$L, en, 1, a1, 'debit', 100, 'KES', 'native', 1, 100), (%1$L, en, 2, a2, 'credit', 100, 'KES', 'native', 1, 99);
      update finance_v3.journal_entries set status = 'posted', entry_no = 9997, event_id = ev, base_currency = 'KES',
             fx_status = 'native', posted_at = now() where id = en;
      set constraints all immediate;
    end $y$ $x$, v_org), 'V3001');
  perform fin3_t.raises('balance: a posted line left without FX resolution cannot commit (V3001)', format($x$
    do $y$
    declare ev uuid; en uuid; a1 uuid; a2 uuid;
    begin
      select id into a1 from finance_v3.accounts where organization_id = %1$L and code = '1010';
      select id into a2 from finance_v3.accounts where organization_id = %1$L and code = '4000';
      insert into finance_v3.events(organization_id, kind, idempotency_key, request_hash, accounting_date)
        values (%1$L, 'manual_journal', 'raw-4', repeat('d', 64), date '2026-11-15') returning id into ev;
      insert into finance_v3.journal_entries(organization_id, accounting_date) values (%1$L, date '2026-11-15') returning id into en;
      insert into finance_v3.journal_lines(organization_id, entry_id, line_no, account_id, side, amount_native, currency)
        values (%1$L, en, 1, a1, 'debit', 100, 'KES'), (%1$L, en, 2, a2, 'credit', 100, 'KES');
      update finance_v3.journal_entries set status = 'posted', entry_no = 9996, event_id = ev, base_currency = 'KES',
             fx_status = 'native', posted_at = now() where id = en;
      set constraints all immediate;
    end $y$ $x$, v_org), 'V3001');
  perform fin3_t.ok('balance: failed raw attempts left no trace', (select count(*) from finance_v3.journal_entries where organization_id = v_org) = 2
    and (select count(*) from finance_v3.events where organization_id = v_org) = 2);

  -- Authenticated users have no table DML at all.
  perform fin3_t.as_user(fin3_t.uid('ledger','master'));
  perform fin3_t.raises('rls: master cannot INSERT into journal_entries directly (42501)', format($q$insert into finance_v3.journal_entries(organization_id, accounting_date) values (%L, current_date)$q$, v_org), '42501');
  perform fin3_t.raises('rls: master cannot UPDATE journal_lines directly (42501)', 'update finance_v3.journal_lines set memo = null', '42501');
  perform fin3_t.raises('rls: master cannot DELETE accounts directly (42501)', 'delete from finance_v3.accounts', '42501');
  perform fin3_t.raises('rls: master cannot call the posting engine directly (42501)', format($q$select finance_v3.post_event(%L, 'manual_journal', 'x', current_date, '[]', '{}')$q$, v_org), '42501');
  perform fin3_t.as_super();
end $$;

-- ===================================================================================================================
-- 5. Reversal
-- ===================================================================================================================
do $$
declare
  v_org uuid := md5('fin3:ledger:org')::uuid; v_m uuid := fin3_t.uid('ledger','master'); v_st uuid := fin3_t.uid('ledger','staff');
  e1 uuid; rv uuid; rv2 uuid; g jsonb; o jsonb; tb jsonb; v_cnt int;
begin
  perform fin3_t.as_super();
  select id into e1 from finance_v3.journal_entries where organization_id = v_org and entry_no = 1;
  perform fin3_t.as_user(v_m);
  perform fin3_t.raises('reverse: a reason is required', format($q$select public.fin3_reverse_entry(%L,%L,'rev-0','  ')$q$, v_org, e1), 'V3011');
  perform fin3_t.raises('reverse: unknown entry rejected (V3010)', format($q$select public.fin3_reverse_entry(%L,%L,'rev-0','x')$q$, v_org, gen_random_uuid()), 'V3010');
  perform fin3_t.as_user(v_st);
  perform fin3_t.raises('reverse: staff without finance.approve rejected', format($q$select public.fin3_reverse_entry(%L,%L,'rev-0','x')$q$, v_org, e1), 'V3005');
  perform fin3_t.as_user(v_m);
  rv := public.fin3_reverse_entry(v_org, e1, 'rev-1', 'Entered in error');
  g := public.fin3_get_entry(v_org, rv);
  o := public.fin3_get_entry(v_org, e1);
  perform fin3_t.ok('reverse: creates a new posted entry with the next number', g->>'status' = 'posted' and (g->>'entry_no')::int = 3);
  perform fin3_t.ok('reverse: links to the original and stores the reason', g->>'reverses_entry_id' = e1::text and g->>'reversal_reason' = 'Entered in error');
  perform fin3_t.ok('reverse: sides are swapped, accounts and amounts mirrored',
    g#>>'{lines,0,side}' = 'credit' and g#>>'{lines,1,side}' = 'debit'
    and g#>>'{lines,0,account_code}' = '1010' and g#>>'{lines,0,amount}' = '100.0000');
  perform fin3_t.ok('reverse: original is untouched (still posted, same memo) and reported as reversed',
    o->>'status' = 'posted' and o->>'memo' = 'First sale' and (o->>'is_reversed')::boolean and o->>'reversed_by_entry_id' = rv::text);
  tb := public.fin3_trial_balance(v_org, date '2026-12-31');
  perform fin3_t.ok('reverse: trial balance still balances and the account nets out',
    (tb->>'balanced')::boolean
    and (select x->>'balance' from jsonb_array_elements(tb->'accounts') x where x->>'code' = '1010') = '5.0000');
  perform fin3_t.ok('reverse: replay with the same key returns the same reversal', public.fin3_reverse_entry(v_org, e1, 'rev-1', 'Entered in error') = rv);
  perform fin3_t.raises('reverse: same key with a different reason is a conflict (V3021)', format($q$select public.fin3_reverse_entry(%L,%L,'rev-1','Other reason')$q$, v_org, e1), 'V3021');
  perform fin3_t.raises('reverse: a second reversal of the same entry is rejected (V3020)', format($q$select public.fin3_reverse_entry(%L,%L,'rev-2','Again')$q$, v_org, e1), 'V3020');
  perform fin3_t.raises('reverse: a reversal cannot itself be reversed', format($q$select public.fin3_reverse_entry(%L,%L,'rev-3','Undo')$q$, v_org, rv), 'V3011');
  perform fin3_t.as_super();
  select count(*) into v_cnt from finance_v3.journal_entries where organization_id = v_org and reverses_entry_id is not null;
  perform fin3_t.ok('reverse: exactly one reversal exists for the entry', v_cnt = 1);
  perform fin3_t.raises('reverse: raw second reversal blocked by unique index', format($q$
    insert into finance_v3.journal_entries(organization_id, accounting_date, reverses_entry_id, reversal_reason) values (%L, current_date, %L, 'dup')$q$, v_org, e1), '23505');
end $$;

-- ===================================================================================================================
-- 6. Multi-currency: stored transaction-date rates, versions, missing rates, lookback, native trial balance
-- ===================================================================================================================
do $$
declare
  v_org uuid := md5('fin3:ledger:org')::uuid; v_m uuid := fin3_t.uid('ledger','master');
  v_fa uuid := fin3_t.uid('ledger','finadmin'); v_st uuid := fin3_t.uid('ledger','staff');
  r jsonb; ea uuid; eb uuid; em uuid; ee uuid; el uuid; g jsonb; tb jsonb; tbn jsonb; v_before int;
begin
  perform fin3_t.as_user(v_m);
  perform fin3_t.raises('fx: non-numeric rate rejected', format($q$select public.fin3_set_fx_rate(%L,'USD','KES',date '2026-11-10','abc','manual')$q$, v_org), 'V3011');
  perform fin3_t.raises('fx: zero rate rejected', format($q$select public.fin3_set_fx_rate(%L,'USD','KES',date '2026-11-10','0','manual')$q$, v_org), 'V3011');
  perform fin3_t.raises('fx: exponent rate rejected', format($q$select public.fin3_set_fx_rate(%L,'USD','KES',date '2026-11-10','1e2','manual')$q$, v_org), 'V3011');
  perform fin3_t.raises('fx: negative rate rejected', format($q$select public.fin3_set_fx_rate(%L,'USD','KES',date '2026-11-10','-1','manual')$q$, v_org), 'V3011');
  perform fin3_t.raises('fx: invalid source rejected', format($q$select public.fin3_set_fx_rate(%L,'USD','KES',date '2026-11-10','129.5','telepathy')$q$, v_org), 'V3011');
  perform fin3_t.raises('fx: target must be the base currency (V3008)', format($q$select public.fin3_set_fx_rate(%L,'USD','EUR',date '2026-11-10','0.9','manual')$q$, v_org), 'V3008');
  perform fin3_t.raises('fx: base currency cannot be the source', format($q$select public.fin3_set_fx_rate(%L,'KES','KES',date '2026-11-10','1','manual')$q$, v_org), 'V3011');
  perform fin3_t.as_user(v_st);
  perform fin3_t.raises('fx: staff without finance.post rejected', format($q$select public.fin3_set_fx_rate(%L,'USD','KES',date '2026-11-10','129.5','manual')$q$, v_org), 'V3005');
  perform fin3_t.as_user(v_fa);
  r := public.fin3_set_fx_rate(v_org, 'USD', 'KES', date '2026-11-10', '129.5', 'manual');
  perform fin3_t.ok('fx: finance-department admin can record a rate (version 1)', (r->>'version')::int = 1 and (r->>'created')::boolean);
  r := public.fin3_set_fx_rate(v_org, 'USD', 'KES', date '2026-11-10', '129.5', 'manual');
  perform fin3_t.ok('fx: identical rate is a no-op, no new version', not (r->>'created')::boolean and (r->>'version')::int = 1);

  perform fin3_t.as_user(v_m);
  ea := public.fin3_post_journal(v_org, 'fx-a', date '2026-11-10', 'USD sale', null, fin3_t.simple_lines('100.00', 'USD', '1100', '4000'));
  g := public.fin3_get_entry(v_org, ea);
  perform fin3_t.ok('fx: foreign lines converted at the stored transaction-date rate',
    g->>'fx_status' = 'converted' and g#>>'{lines,0,amount_base}' = '12950.0000' and g#>>'{lines,0,fx_rate}' = '129.5000000000'
    and g#>>'{lines,0,fx_rate_date}' = '2026-11-10' and g#>>'{lines,0,fx_source}' = 'manual' and g#>>'{lines,0,amount}' = '100.0000'
    and g#>>'{lines,0,fx_status}' = 'converted');
  r := public.fin3_set_fx_rate(v_org, 'USD', 'KES', date '2026-11-10', '130', 'manual');
  perform fin3_t.ok('fx: a changed rate is a NEW version, never an update', (r->>'version')::int = 2 and (r->>'created')::boolean);
  perform fin3_t.as_super();
  perform fin3_t.ok('fx: both versions are retained', (select count(*) from finance_v3.fx_rates where organization_id = v_org and from_currency = 'USD' and rate_date = date '2026-11-10') = 2);
  perform fin3_t.raises('fx: stored rates cannot be updated in place', format($q$update finance_v3.fx_rates set rate = 1 where organization_id = %L$q$, v_org), 'V3002');
  perform fin3_t.as_user(v_m);
  eb := public.fin3_post_journal(v_org, 'fx-b', date '2026-11-10', 'USD sale 2', null, fin3_t.simple_lines('100.00', 'USD', '1100', '4000'));
  perform fin3_t.ok('fx: a later posting on the same date uses the newest rate version', public.fin3_get_entry(v_org, eb)#>>'{lines,0,amount_base}' = '13000.0000');
  perform fin3_t.ok('fx: the earlier entry keeps the rate it was posted with (history is never re-rated)',
    public.fin3_get_entry(v_org, ea)#>>'{lines,0,amount_base}' = '12950.0000' and public.fin3_get_entry(v_org, ea)#>>'{lines,0,fx_rate}' = '129.5000000000');
  perform fin3_t.ok('fx: rate lookup returns the newest version', public.fin3_get_fx_rate(v_org, 'USD', date '2026-11-10')->>'rate' = '130.0000000000');
  perform fin3_t.ok('fx: rate lookup for a date without a rate says so', not (public.fin3_get_fx_rate(v_org, 'USD', date '2026-11-11')->>'found')::boolean);

  -- reversal keeps the ORIGINAL base amounts even though a newer rate exists
  g := fin3_t.g(v_org, public.fin3_reverse_entry(v_org, ea, 'fx-rev-a', 'Wrong client'));
  perform fin3_t.ok('fx: reversal uses the original rate and base amounts, not today''s rate',
    g#>>'{lines,0,amount_base}' = '12950.0000' and g#>>'{lines,0,fx_rate}' = '129.5000000000' and g->>'fx_status' = 'converted');

  -- missing rates: flagged, never guessed
  em := public.fin3_post_journal(v_org, 'fx-miss', date '2026-11-11', 'USD, no rate that day', null, fin3_t.simple_lines('40.00', 'USD', '1100', '4000'));
  g := public.fin3_get_entry(v_org, em);
  perform fin3_t.ok('fx: no rate for the date -> posted as missing with NULL base amounts (no 1:1 fallback)',
    g->>'fx_status' = 'missing' and g#>>'{lines,0,amount_base}' is null and g#>>'{lines,0,fx_rate}' is null and g#>>'{lines,0,fx_status}' = 'missing');
  ee := public.fin3_post_journal(v_org, 'fx-eur', date '2026-11-10', 'EUR, never had a rate', null, fin3_t.simple_lines('50.00', 'EUR', '1100', '4000'));
  perform fin3_t.ok('fx: a currency with no rates at all is also flagged missing', public.fin3_get_entry(v_org, ee)->>'fx_status' = 'missing');
  tb := public.fin3_trial_balance(v_org, date '2026-12-31');
  perform fin3_t.ok('fx: base trial balance excludes missing-rate entries and reports how many',
    (tb->>'excluded_entries')::int = 2 and (tb->>'balanced')::boolean);
  tbn := public.fin3_trial_balance(v_org, date '2026-12-31', 'EUR');
  perform fin3_t.ok('fx: native EUR trial balance is exact and includes the unconverted entry',
    tbn->>'basis' = 'native' and tbn->>'total_debits' = '50.0000' and tbn->>'total_credits' = '50.0000' and (tbn->>'balanced')::boolean);
  tbn := public.fin3_trial_balance(v_org, date '2026-12-31', 'USD');
  perform fin3_t.ok('fx: native USD trial balance balances per currency',
    (tbn->>'balanced')::boolean and tbn->>'total_debits' = '340.0000');
  perform fin3_t.ok('fx: as-of date is respected', (public.fin3_trial_balance(v_org, date '2026-11-09')->>'total_debits') = '0');
  perform fin3_t.raises('fx: unknown currency in trial balance rejected', format($q$select public.fin3_trial_balance(%L, current_date, 'ZZZ')$q$, v_org), 'V3011');

  -- optional lookback (DBA/maintenance setting; no RPC in phase 2)
  perform fin3_t.as_super();
  update finance_v3.org_settings set fx_lookback_days = 3 where organization_id = v_org;
  perform fin3_t.as_user(v_m);
  el := public.fin3_post_journal(v_org, 'fx-look', date '2026-11-12', 'within lookback', null, fin3_t.simple_lines('10.00', 'USD', '1100', '4000'));
  g := public.fin3_get_entry(v_org, el);
  perform fin3_t.ok('fx: with a lookback, the most recent earlier rate is used and its date is recorded',
    g#>>'{lines,0,fx_rate_date}' = '2026-11-10' and g#>>'{lines,0,amount_base}' = '1300.0000');
  perform fin3_t.ok('fx: outside the lookback window the rate is missing again',
    fin3_t.g(v_org, public.fin3_post_journal(v_org, 'fx-look2', date '2026-11-20', 'too old', null, fin3_t.simple_lines('10.00', 'USD', '1100', '4000')))->>'fx_status' = 'missing');
  perform fin3_t.as_super();
  update finance_v3.org_settings set fx_lookback_days = 0 where organization_id = v_org;
end $$;

-- ===================================================================================================================
-- 7. Rounding by currency minor unit (half away from zero) and base-balance residue
-- ===================================================================================================================
do $$
declare
  v_kes uuid := md5('fin3:ledger:org')::uuid; v_jpy uuid := md5('fin3:ledger_jpy:org')::uuid; v_kwd uuid := md5('fin3:ledger_kwd:org')::uuid;
  mk uuid := fin3_t.uid('ledger','master'); mj uuid := fin3_t.uid('ledger_jpy','master'); mw uuid := fin3_t.uid('ledger_kwd','master');
  g jsonb; e uuid; tb jsonb; adj numeric;
begin
  -- KES (2 decimals): 10.00 * 129.7345 = 1297.3450 -> 1297.35 (tie rounds away from zero)
  perform fin3_t.as_user(mk);
  perform public.fin3_set_fx_rate(v_kes, 'USD', 'KES', date '2026-11-13', '129.7345', 'manual');
  g := fin3_t.g(v_kes, public.fin3_post_journal(v_kes, 'rd-kes', date '2026-11-13', 'tie', null, fin3_t.simple_lines('10.00', 'USD', '1100', '4000')));
  perform fin3_t.ok('rounding KES: 1297.3450 -> 1297.3500 (half away from zero)', g#>>'{lines,0,amount_base}' = '1297.3500' and g#>>'{lines,1,amount_base}' = '1297.3500');

  -- JPY (0 decimals): 10.03 * 150 = 1504.5 -> 1505 (banker's rounding would give 1504)
  perform fin3_t.as_user(mj);
  perform fin3_t.ok('JPY org initialises with 0-decimal base', public.fin3_init_organization(v_jpy, 'JPY')->>'base_currency' = 'JPY');
  perform public.fin3_set_fx_rate(v_jpy, 'USD', 'JPY', date '2026-11-13', '150', 'manual');
  g := fin3_t.g(v_jpy, public.fin3_post_journal(v_jpy, 'rd-jpy', date '2026-11-13', 'tie', null, fin3_t.simple_lines('10.03', 'USD', '1100', '4000')));
  perform fin3_t.ok('rounding JPY: 1504.5 -> 1505 (half away from zero, not banker''s)', g#>>'{lines,0,amount_base}' = '1505.0000');
  perform fin3_t.raises('JPY native amounts cannot have decimals', format($q$select public.fin3_post_journal(%L,'jpy-dec',date '2026-11-13','x',null,%L)$q$, v_jpy, fin3_t.simple_lines('100.50', 'JPY', '1010', '4000')::text), 'V3011');
  g := fin3_t.g(v_jpy, public.fin3_post_journal(v_jpy, 'jpy-ok', date '2026-11-13', 'native', null, fin3_t.simple_lines('100', 'JPY', '1010', '4000')));
  perform fin3_t.ok('JPY native whole-number amount posts as native', g->>'fx_status' = 'native' and g#>>'{lines,0,amount_base}' = '100.0000');

  -- KWD (3 decimals): 1.00 * 0.3125 = 0.3125 -> 0.313 (banker's would give 0.312)
  perform fin3_t.as_user(mw);
  perform fin3_t.ok('KWD org initialises with 3-decimal base', public.fin3_init_organization(v_kwd, 'KWD')->>'base_currency' = 'KWD');
  perform public.fin3_set_fx_rate(v_kwd, 'USD', 'KWD', date '2026-11-13', '0.3125', 'manual');
  g := fin3_t.g(v_kwd, public.fin3_post_journal(v_kwd, 'rd-kwd', date '2026-11-13', 'tie', null, fin3_t.simple_lines('1.00', 'USD', '1100', '4000')));
  perform fin3_t.ok('rounding KWD: 0.3125 -> 0.3130', g#>>'{lines,0,amount_base}' = '0.3130');
  g := fin3_t.g(v_kwd, public.fin3_post_journal(v_kwd, 'kwd-3dp', date '2026-11-13', 'native 3dp', null, fin3_t.simple_lines('1.234', 'KWD', '1010', '4000')));
  perform fin3_t.ok('KWD native 3-decimal amount accepted', g#>>'{lines,0,amount_base}' = '1.2340');
  perform fin3_t.raises('USD native amounts cannot have 3 decimals', format($q$select public.fin3_post_journal(%L,'usd-3dp',date '2026-11-13','x',null,%L)$q$, v_kwd, fin3_t.simple_lines('1.234', 'USD', '1100', '4000')::text), 'V3011');

  -- Base-balance residue: three 0.01 debits and one 0.03 credit at 0.5 round to 0.03 vs 0.02
  perform fin3_t.as_user(mk);
  perform public.fin3_set_fx_rate(v_kes, 'USD', 'KES', date '2026-11-14', '0.5', 'manual');
  e := public.fin3_post_journal(v_kes, 'rd-resid', date '2026-11-14', 'residue', null, jsonb_build_array(
    jsonb_build_object('account_code','1100','side','debit','amount','0.01','currency','USD'),
    jsonb_build_object('account_code','1100','side','debit','amount','0.01','currency','USD'),
    jsonb_build_object('account_code','1100','side','debit','amount','0.01','currency','USD'),
    jsonb_build_object('account_code','4000','side','credit','amount','0.03','currency','USD')));
  g := public.fin3_get_entry(v_kes, e);
  perform fin3_t.ok('residue: entry posts and carries the rounding adjustment on the largest converted line of the lighter side',
    g#>>'{lines,3,amount_base}' = '0.0300' and g#>>'{lines,3,base_rounding_adjustment}' = '0.0100' and g#>>'{lines,0,base_rounding_adjustment}' = '0.0000');
  tb := public.fin3_trial_balance(v_kes, date '2026-12-31');
  perform fin3_t.ok('residue: base trial balance remains exactly balanced', (tb->>'balanced')::boolean);
  perform fin3_t.as_super();
  perform fin3_t.ok('residue: base debits equal base credits for every posted entry in all orgs', not exists (
    select 1 from finance_v3.journal_lines l group by l.entry_id
    having count(*) filter (where amount_base is null) = 0
       and sum(case when side = 'debit' then amount_base else -amount_base end) <> 0));
  perform fin3_t.ok('residue: native debits equal native credits per currency for every posted entry', not exists (
    select 1 from finance_v3.journal_lines l group by l.entry_id, l.currency
    having sum(case when side = 'debit' then amount_native else -amount_native end) <> 0));
end $$;

-- ===================================================================================================================
-- 8. Base currency lock
-- ===================================================================================================================
do $$
declare v_bc uuid := md5('fin3:ledger_bc:org')::uuid; mb uuid := fin3_t.uid('ledger_bc','master'); fa uuid := fin3_t.uid('ledger_bc','finadmin'); r jsonb;
begin
  perform fin3_t.as_user(mb);
  perform public.fin3_init_organization(v_bc, 'USD');
  r := public.fin3_set_base_currency(v_bc, 'EUR');
  perform fin3_t.ok('base currency: may change while the ledger is empty', r->>'base_currency' = 'EUR');
  perform fin3_t.as_super();
  perform fin3_t.ok('base currency: seeded bank accounts follow the change', (select count(*) from finance_v3.accounts where organization_id = v_bc and currency = 'EUR') = 3
    and not exists (select 1 from finance_v3.accounts where organization_id = v_bc and currency = 'USD'));
  perform fin3_t.as_user(fin3_t.uid('ledger_bc','finadmin'));
  perform fin3_t.raises('base currency: finance-department admin cannot change it', format($q$select public.fin3_set_base_currency(%L,'GBP')$q$, v_bc), 'V3005');
  perform fin3_t.as_user(mb);
  perform public.fin3_post_journal(v_bc, 'bc-1', date '2026-11-15', 'first', null, fin3_t.simple_lines('10.00', 'EUR'));
  perform fin3_t.raises('base currency: locked after the first posted entry (V3024)', format($q$select public.fin3_set_base_currency(%L,'GBP')$q$, v_bc), 'V3024');
  perform fin3_t.ok('base currency: setting the same currency is a harmless no-op', public.fin3_set_base_currency(v_bc, 'EUR')->>'base_currency' = 'EUR');
  perform fin3_t.as_super();
  perform fin3_t.raises('base currency: raw UPDATE is blocked by the guard trigger (V3024)', format($q$update finance_v3.org_settings set base_currency = 'GBP' where organization_id = %L$q$, v_bc), 'V3024');
  perform fin3_t.raises('base currency: entry counter cannot move backwards (V3002)', format($q$update finance_v3.org_settings set last_entry_no = 0 where organization_id = %L$q$, v_bc), 'V3002');
end $$;

-- ===================================================================================================================
-- 9. Drafts and period lock
-- ===================================================================================================================
do $$
declare
  v_org uuid := md5('fin3:ledger:org')::uuid; v_m uuid := fin3_t.uid('ledger','master'); v_fa uuid := fin3_t.uid('ledger','finadmin');
  v_st uuid := fin3_t.uid('ledger','staff');
  d uuid; d2 uuid; d3 uuid; dfx uuid; g jsonb; n0 bigint; n1 bigint; tb0 jsonb; tb1 jsonb; r jsonb;
begin
  perform fin3_t.as_super();
  select last_entry_no into n0 from finance_v3.org_settings where organization_id = v_org;
  perform fin3_t.as_user(v_fa);
  tb0 := public.fin3_trial_balance(v_org, date '2026-12-31');
  d := public.fin3_save_draft_entry(v_org, null, date '2026-12-02', 'Draft one', 'D-1', fin3_t.simple_lines('20.00', 'KES'));
  g := public.fin3_get_entry(v_org, d);
  perform fin3_t.ok('draft: saved with no entry number, no event, no base amounts', g->>'status' = 'draft' and g->>'entry_no' is null and g->>'event_id' is null and g#>>'{lines,0,amount_base}' is null);
  tb1 := public.fin3_trial_balance(v_org, date '2026-12-31');
  perform fin3_t.ok('draft: drafts never appear in the trial balance', tb0 = tb1);
  d2 := public.fin3_save_draft_entry(v_org, null, date '2026-12-02', 'Draft two (unbalanced, still allowed)', null,
        '[{"account_code":"1010","side":"debit","amount":"20.00","currency":"KES"},{"account_code":"4000","side":"credit","amount":"10.00","currency":"KES"}]');
  perform fin3_t.raises('draft: an unbalanced draft cannot be posted (V3001) and stays a draft', format($q$select public.fin3_post_draft_entry(%L,%L,'dp-bad')$q$, v_org, d2), 'V3001');
  perform fin3_t.ok('draft: failed posting left the draft intact', public.fin3_get_entry(v_org, d2)->>'status' = 'draft');
  perform fin3_t.as_super();
  select last_entry_no into n1 from finance_v3.org_settings where organization_id = v_org;
  perform fin3_t.ok('draft: creating and failing to post drafts consumed no entry numbers (gapless)', n1 = n0);

  perform fin3_t.as_user(v_m);
  perform public.fin3_save_draft_entry(v_org, d, date '2026-12-03', 'Draft one (edited by admin)', 'D-1', fin3_t.simple_lines('25.00', 'KES'));
  perform fin3_t.ok('draft: a finance admin may edit someone else''s draft', public.fin3_get_entry(v_org, d)->>'memo' = 'Draft one (edited by admin)' and public.fin3_get_entry(v_org, d)#>>'{lines,0,amount}' = '25.0000');
  perform public.fin3_grant_permission(v_org, v_st, 'finance.post');
  perform fin3_t.as_user(v_st);
  perform fin3_t.raises('draft: a finance.post user who is neither author nor admin cannot edit it (V3005)', format($q$select public.fin3_save_draft_entry(%L,%L,date '2026-12-03','x',null,%L)$q$, v_org, d, fin3_t.simple_lines('1.00', 'KES')::text), 'V3005');
  perform fin3_t.raises('draft: ...nor discard it (V3005)', format($q$select public.fin3_discard_draft_entry(%L,%L,'because')$q$, v_org, d), 'V3005');
  perform fin3_t.as_user(v_m);
  perform public.fin3_revoke_permission(v_org, v_st, 'finance.post');

  perform fin3_t.as_user(v_fa);
  d2 := public.fin3_post_draft_entry(v_org, d, 'dp-1');
  g := public.fin3_get_entry(v_org, d);
  perform fin3_t.ok('draft: posting assigns the next number and freezes the entry', d2 = d
    and (g->>'entry_no')::bigint = n0 + 1 and g->>'status' = 'posted');
  d2 := public.fin3_save_draft_entry(v_org, null, date '2026-12-02', 'Draft two (unbalanced, still allowed)', null,
        '[{"account_code":"1010","side":"debit","amount":"20.00","currency":"KES"},{"account_code":"4000","side":"credit","amount":"10.00","currency":"KES"}]');
  perform fin3_t.ok('draft: replay with the same key returns the same entry and consumes no number', public.fin3_post_draft_entry(v_org, d, 'dp-1') = d);
  perform fin3_t.as_super();
  select last_entry_no into n1 from finance_v3.org_settings where organization_id = v_org;
  perform fin3_t.ok('draft: counter advanced by exactly one', n1 = n0 + 1);
  perform fin3_t.as_user(v_fa);
  perform fin3_t.raises('draft: a different key on an already posted draft is refused (V3023)', format($q$select public.fin3_post_draft_entry(%L,%L,'dp-other')$q$, v_org, d), 'V3023');
  perform fin3_t.raises('draft: the same key for a different draft is a conflict (V3021)', format($q$select public.fin3_post_draft_entry(%L,%L,'dp-1')$q$, v_org, d2), 'V3021');
  perform fin3_t.raises('draft: a posted entry cannot be edited through the draft API (V3002)', format($q$select public.fin3_save_draft_entry(%L,%L,date '2026-12-03','x',null,%L)$q$, v_org, d, fin3_t.simple_lines('1.00', 'KES')::text), 'V3002');
  perform fin3_t.raises('draft: a posted entry cannot be discarded (V3002)', format($q$select public.fin3_discard_draft_entry(%L,%L,'because')$q$, v_org, d), 'V3002');
  perform fin3_t.raises('draft: discarding needs a reason', format($q$select public.fin3_discard_draft_entry(%L,%L,' ')$q$, v_org, d2), 'V3011');
  perform public.fin3_discard_draft_entry(v_org, d2, 'Test draft not needed');
  perform fin3_t.raises('draft: a discarded draft is gone (V3010)', format($q$select public.fin3_get_entry(%L,%L)$q$, v_org, d2), 'V3010');
  perform fin3_t.raises('draft: only a posted entry can be reversed (V3023)', format($q$select public.fin3_reverse_entry(%L,%L,'rv-d','x')$q$, v_org, public.fin3_save_draft_entry(v_org, null, date '2026-12-04', 'tmp', null, fin3_t.simple_lines('1.00', 'KES'))), 'V3023');

  -- a draft with foreign currency is converted at POSTING time using the rate for its accounting date
  dfx := public.fin3_save_draft_entry(v_org, null, date '2026-11-10', 'USD draft', null, fin3_t.simple_lines('10.00', 'USD', '1100', '4000'));
  perform public.fin3_post_draft_entry(v_org, dfx, 'dp-fx');
  g := public.fin3_get_entry(v_org, dfx);
  perform fin3_t.ok('draft: FX is resolved when the draft is posted', g->>'fx_status' = 'converted' and g#>>'{lines,0,amount_base}' = '1300.0000');

  -- an account deactivated after the draft was saved blocks posting until the draft is fixed or the account is reactivated
  perform fin3_t.as_user(v_m);
  perform public.fin3_upsert_account(v_org, '{"code":"6160","name":"Draft test expense","account_type":"operating_expense"}');
  perform fin3_t.as_user(v_fa);
  d2 := public.fin3_save_draft_entry(v_org, null, date '2026-12-06', 'uses 6160', null, fin3_t.simple_lines('4.00', 'KES', '6160', '1010'));
  perform fin3_t.as_user(v_m);
  perform public.fin3_upsert_account(v_org, '{"code":"6160","is_active":false}');
  perform fin3_t.as_user(v_fa);
  perform fin3_t.raises('draft: posting is refused if a line account was deactivated after saving (V3009)', format($q$select public.fin3_post_draft_entry(%L,%L,'dp-inactive')$q$, v_org, d2), 'V3009');
  perform fin3_t.as_user(v_m);
  perform public.fin3_upsert_account(v_org, '{"code":"6160","is_active":true}');
  perform fin3_t.as_user(v_fa);
  perform fin3_t.ok('draft: ...and posts once the account is active again', public.fin3_post_draft_entry(v_org, d2, 'dp-inactive2') = d2);

  -- period lock
  perform fin3_t.raises('lock: finance-department admin cannot set the period lock (V3005)', format($q$select public.fin3_set_period_lock(%L,date '2026-11-30','Month end')$q$, v_org), 'V3005');
  d3 := public.fin3_save_draft_entry(v_org, null, date '2026-11-29', 'Back-dated draft', null, fin3_t.simple_lines('3.00', 'KES'));
  perform fin3_t.as_user(v_m);
  perform fin3_t.raises('lock: a reason is required', format($q$select public.fin3_set_period_lock(%L,date '2026-11-30',null)$q$, v_org), 'V3011');
  r := public.fin3_set_period_lock(v_org, date '2026-11-30', 'November close');
  perform fin3_t.ok('lock: master sets the lock date', r->>'period_lock_date' = '2026-11-30');
  perform fin3_t.raises('lock: posting ON the lock date is refused (V3006)', format($q$select public.fin3_post_journal(%L,'lk-1',date '2026-11-30','x',null,%L)$q$, v_org, fin3_t.simple_lines('1.00', 'KES')::text), 'V3006');
  perform fin3_t.raises('lock: posting before the lock date is refused (V3006)', format($q$select public.fin3_post_journal(%L,'lk-2',date '2026-11-01','x',null,%L)$q$, v_org, fin3_t.simple_lines('1.00', 'KES')::text), 'V3006');
  perform fin3_t.ok('lock: posting after the lock date works', public.fin3_post_journal(v_org, 'lk-3', date '2026-12-01', 'after', null, fin3_t.simple_lines('1.00', 'KES')) is not null);
  perform fin3_t.raises('lock: posting a back-dated draft is refused (V3006) and it stays a draft', format($q$select public.fin3_post_draft_entry(%L,%L,'lk-d')$q$, v_org, d3), 'V3006');
  perform fin3_t.raises('lock: reversing into a locked date is refused (V3006)', format($q$select public.fin3_reverse_entry(%L,%L,'lk-r','late fix',date '2026-11-30')$q$,
      v_org, (select id from finance_v3.journal_entries where organization_id = v_org and entry_no = 2)), 'V3006');
  perform fin3_t.ok('lock: reversing with a date after the lock works', public.fin3_reverse_entry(v_org, (select id from finance_v3.journal_entries where organization_id = v_org and entry_no = 2), 'lk-r2', 'late fix', date '2026-12-05') is not null);
  r := public.fin3_set_period_lock(v_org, null, 'Reopen for correction');
  perform fin3_t.ok('lock: can be cleared with a reason', r->>'period_lock_date' is null);
  perform fin3_t.ok('lock: clearing it lets the back-dated draft post', public.fin3_post_draft_entry(v_org, d3, 'lk-d2') = d3);
  perform fin3_t.as_super();
end $$;

-- ===================================================================================================================
-- 10. Audit trail
-- ===================================================================================================================
do $$
declare v_org uuid := md5('fin3:ledger:org')::uuid; a text;
begin
  perform fin3_t.as_super();
  foreach a in array array['init_organization','create_account','update_account','post_entry','reverse_entry','set_fx_rate',
                           'create_draft','update_draft','discard_draft','set_period_lock','grant_permission','revoke_permission'] loop
    perform fin3_t.ok('audit: action recorded - ' || a, exists (select 1 from finance_v3.audit_log where organization_id = v_org and action = a));
  end loop;
  perform fin3_t.ok('audit: every row has an actor except none', not exists (select 1 from finance_v3.audit_log where organization_id = v_org and actor is null));
  perform fin3_t.ok('audit: every posted manual/reversal entry has exactly one post/reverse audit row',
    (select count(*) from finance_v3.journal_entries where organization_id = v_org and status = 'posted')
    = (select count(*) from finance_v3.audit_log where organization_id = v_org and action in ('post_entry', 'reverse_entry')));
  perform fin3_t.ok('audit: discarded draft keeps its before-image',
    (select before->'lines' from finance_v3.audit_log where organization_id = v_org and action = 'discard_draft' limit 1) is not null);
end $$;

select fin3_t.finish('ledger');
