-- Rollback of 20270115090000_finance_v3_studio_core.sql. Refuses to run when it would destroy data (checked table by table).
-- protection_settings holds configuration only; discarding it needs: set finance_v3.rollback_discard_settings = 'yes'.
-- Restores the three Phase 3 functions (fin3_pay_bill, fin3_record_expense, fin3_post_transfer) to their Phase 3 definitions,
-- switches the Phase 4 event kinds back off and removes owner_paid_expense.
-- Apply rollbacks newest first: 20270115091000 (studio_ops) must already be rolled back.
-- Executed in the test sandbox against PostgreSQL 16 by supabase/tests/finance_v3/run.sh.
begin;

do $$
begin
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'fin3_safe_to_spend') then
    raise exception 'Roll back 20270115091000 first (the Phase 4 RPCs are still installed).' using errcode = 'V3002';
  end if;
  if to_regclass('finance_v3.protection_events') is not null and exists (select 1 from finance_v3.protection_events) then
    raise exception 'Rollback refused: finance_v3.protection_events contains rows. Export and clear it deliberately first.' using errcode = 'V3002';
  end if;
  if to_regclass('finance_v3.project_finance') is not null and exists (select 1 from finance_v3.project_finance) then
    raise exception 'Rollback refused: finance_v3.project_finance contains rows. Export and clear it deliberately first.' using errcode = 'V3002';
  end if;
  if to_regclass('finance_v3.animator_assignments') is not null and exists (select 1 from finance_v3.animator_assignments) then
    raise exception 'Rollback refused: finance_v3.animator_assignments contains rows. Export and clear it deliberately first.' using errcode = 'V3002';
  end if;
  if to_regclass('finance_v3.animator_work_items') is not null and exists (select 1 from finance_v3.animator_work_items) then
    raise exception 'Rollback refused: finance_v3.animator_work_items contains rows. Export and clear it deliberately first.' using errcode = 'V3002';
  end if;
  if to_regclass('finance_v3.animator_payments') is not null and exists (select 1 from finance_v3.animator_payments) then
    raise exception 'Rollback refused: finance_v3.animator_payments contains rows. Export and clear it deliberately first.' using errcode = 'V3002';
  end if;
  if to_regclass('finance_v3.fund_allocations') is not null and exists (select 1 from finance_v3.fund_allocations) then
    raise exception 'Rollback refused: finance_v3.fund_allocations contains rows. Export and clear it deliberately first.' using errcode = 'V3002';
  end if;
  if to_regclass('finance_v3.reserves') is not null and exists (select 1 from finance_v3.reserves) then
    raise exception 'Rollback refused: finance_v3.reserves contains rows. Export and clear it deliberately first.' using errcode = 'V3002';
  end if;
  if to_regclass('finance_v3.reserve_movements') is not null and exists (select 1 from finance_v3.reserve_movements) then
    raise exception 'Rollback refused: finance_v3.reserve_movements contains rows. Export and clear it deliberately first.' using errcode = 'V3002';
  end if;
  if to_regclass('finance_v3.owner_payments') is not null and exists (select 1 from finance_v3.owner_payments) then
    raise exception 'Rollback refused: finance_v3.owner_payments contains rows. Export and clear it deliberately first.' using errcode = 'V3002';
  end if;
  if to_regclass('finance_v3.protection_settings') is not null and exists (select 1 from finance_v3.protection_settings)
     and coalesce(current_setting('finance_v3.rollback_discard_settings', true), '') <> 'yes' then
    raise exception 'Rollback refused: finance_v3.protection_settings holds studio protection settings. Re-run with: set finance_v3.rollback_discard_settings = ''yes''.' using errcode = 'V3002';
  end if;
  if exists (select 1 from finance_v3.events where kind in ('owner_contribution', 'owner_draw', 'owner_salary', 'owner_reimbursement', 'animator_obligation', 'animator_payment', 'owner_paid_expense')) then
    raise exception 'Rollback refused: ledger events of Phase 4 kinds exist. The ledger is append-only; they cannot be removed.' using errcode = 'V3002';
  end if;
end $$;

-- new overloads out, Phase 3 definitions back
drop function if exists public.fin3_pay_bill(uuid, text, uuid, text, date, uuid, text, jsonb);
drop function if exists public.fin3_record_expense(uuid, text, jsonb, jsonb);
drop function if exists public.fin3_post_transfer(uuid, text, uuid, uuid, text, text, date, text, text, jsonb);

create or replace function public.fin3_pay_bill(p_org uuid, p_key text, p_bill uuid, p_amount text, p_paid_on date, p_pay_account uuid, p_reference text default null)
returns jsonb
language plpgsql security definer
set search_path = pg_catalog, finance_v3
as $$
declare
  v_uid uuid := finance_v3.assert_permission(p_org, 'finance.pay');
  b finance_v3.payables;
  pp finance_v3.payable_payments;
  v_amt numeric;
  v_entry uuid;
begin
  perform finance_v3.assert_org_ready(p_org);
  perform finance_v3.lock_org(p_org);
  if p_key is null or char_length(p_key) not between 1 and 200 or p_key !~ '^[A-Za-z0-9_.:-]+$' then raise exception 'A valid idempotency key is required.' using errcode = 'V3011'; end if;
  select * into pp from finance_v3.payable_payments x where x.organization_id = p_org and x.idempotency_key = p_key;
  if found then
    select * into b from finance_v3.payables x where x.organization_id = p_org and x.id = pp.payable_id;
    return finance_v3.bill_json(b, false);                                                          -- duplicate submission: original result
  end if;
  select * into b from finance_v3.payables x where x.organization_id = p_org and x.id = p_bill for update;
  if not found then raise exception 'Bill not found.' using errcode = 'V3010'; end if;
  if b.status not in ('approved', 'partially_paid') then raise exception 'Only an approved bill with a balance can be paid.' using errcode = 'V3017'; end if;
  if p_paid_on is null or p_paid_on > current_date + 1 then raise exception 'The payment date is not valid.' using errcode = 'V3011'; end if;
  v_amt := finance_v3.parse_money(p_amount, 'Payment amount', b.currency, false);
  if v_amt > b.outstanding then raise exception 'The payment (%) is more than the outstanding balance (%).', finance_v3.money_text(v_amt, b.currency),
    finance_v3.money_text(b.outstanding, b.currency) using errcode = 'V3012'; end if;
  perform finance_v3.assert_cash_account(p_org, p_pay_account, b.currency);
  v_entry := finance_v3.post_event(p_org, 'bill_payment', 'fin3:bill:' || b.id::text || ':pay:' || finance_v3.key_hash(p_key), p_paid_on,
    jsonb_build_array(
      jsonb_build_object('account_id', finance_v3.system_account(p_org, 'accounts_payable'), 'side', 'debit', 'amount', finance_v3.money_text(v_amt, b.currency), 'currency', b.currency),
      jsonb_build_object('account_id', p_pay_account, 'side', 'credit', 'amount', finance_v3.money_text(v_amt, b.currency), 'currency', b.currency)),
    jsonb_strip_nulls(jsonb_build_object('memo', left('Payment of bill ' || b.bill_no, 500), 'reference', coalesce(nullif(btrim(p_reference), ''), b.bill_no), 'project_id', b.project_id)));
  insert into finance_v3.payable_payments (organization_id, payable_id, amount, currency, paid_on, pay_account_id, reference, entry_id, idempotency_key, created_by)
  values (p_org, b.id, v_amt, b.currency, p_paid_on, p_pay_account, nullif(btrim(p_reference), ''), v_entry, p_key, v_uid);
  update finance_v3.payables x set amount_paid = x.amount_paid + v_amt, status = case when x.amount_paid + v_amt >= x.total then 'paid' else 'partially_paid' end,
         updated_at = now() where x.organization_id = p_org and x.id = b.id returning * into b;
  perform finance_v3.write_audit(p_org, v_uid, 'pay_bill', 'payable', b.id::text, null, jsonb_build_object('amount', finance_v3.money_text(v_amt, b.currency), 'entry_id', v_entry), null);
  return finance_v3.bill_json(b, false);
end;
$$;

create or replace function public.fin3_record_expense(p_org uuid, p_key text, p_expense jsonb)
returns jsonb
language plpgsql security definer
set search_path = pg_catalog, finance_v3
as $$
declare
  v_uid uuid := finance_v3.assert_permission(p_org, 'finance.pay');
  v_k text; x finance_v3.expense_records; cat finance_v3.expense_categories; v_ccy text; v_amt numeric; v_acc uuid;
  v_date date; v_proj uuid; v_vendor uuid; v_entry uuid; v_no text;
begin
  perform finance_v3.assert_org_ready(p_org);
  perform finance_v3.lock_org(p_org);
  if p_key is null or char_length(p_key) not between 1 and 200 or p_key !~ '^[A-Za-z0-9_.:-]+$' then raise exception 'A valid idempotency key is required.' using errcode = 'V3011'; end if;
  select * into x from finance_v3.expense_records e where e.organization_id = p_org and e.idempotency_key = p_key;
  if found then return finance_v3.expense_json(x); end if;
  if p_expense is null or jsonb_typeof(p_expense) <> 'object' then raise exception 'The expense must be an object.' using errcode = 'V3011'; end if;
  select k into v_k from jsonb_object_keys(p_expense) k where k not in ('category_id', 'description', 'amount', 'currency', 'expense_date', 'pay_account_id',
    'vendor_id', 'vendor_name', 'project_id', 'tax_class', 'reference') limit 1;
  if v_k is not null then raise exception 'Unknown expense field "%".', v_k using errcode = 'V3011'; end if;
  if not finance_v3.valid_uuid(p_expense ->> 'category_id') or not finance_v3.valid_uuid(p_expense ->> 'pay_account_id') then
    raise exception 'Choose a category and a payment account.' using errcode = 'V3011';
  end if;
  select * into cat from finance_v3.expense_categories c where c.organization_id = p_org and c.id = (p_expense ->> 'category_id')::uuid and c.is_active;
  if not found then raise exception 'Choose an active expense category.' using errcode = 'V3010'; end if;
  v_ccy := upper(coalesce(p_expense ->> 'currency', ''));
  v_amt := finance_v3.parse_money(p_expense ->> 'amount', 'Expense amount', v_ccy, false);
  begin v_date := (p_expense ->> 'expense_date')::date; exception when others then raise exception 'The expense date is not valid.' using errcode = 'V3011'; end;
  if v_date is null or v_date > current_date + 1 then raise exception 'The expense date is not valid.' using errcode = 'V3011'; end if;
  v_acc := (p_expense ->> 'pay_account_id')::uuid;
  perform finance_v3.assert_cash_account(p_org, v_acc, v_ccy);
  if nullif(p_expense ->> 'project_id', '') is not null then
    if not finance_v3.valid_uuid(p_expense ->> 'project_id') or not finance_v3.project_in_org(p_org, (p_expense ->> 'project_id')::uuid) then
      raise exception 'The project is not part of this studio.' using errcode = 'V3011';
    end if;
    v_proj := (p_expense ->> 'project_id')::uuid;
  end if;
  if nullif(p_expense ->> 'vendor_id', '') is not null then
    if not finance_v3.valid_uuid(p_expense ->> 'vendor_id') then raise exception 'Invalid vendor.' using errcode = 'V3011'; end if;
    v_vendor := (p_expense ->> 'vendor_id')::uuid;
    if not exists (select 1 from finance_v3.contacts_v3 c where c.organization_id = p_org and c.id = v_vendor and c.kind in ('supplier', 'freelancer')) then
      raise exception 'Choose a supplier of this studio.' using errcode = 'V3010';
    end if;
  end if;
  v_no := finance_v3.next_doc_number(p_org, 'expense');
  v_entry := finance_v3.post_event(p_org, 'expense_paid', 'fin3:expense:' || finance_v3.key_hash(p_key), v_date,
    jsonb_build_array(
      jsonb_strip_nulls(jsonb_build_object('account_id', cat.account_id, 'side', 'debit', 'amount', finance_v3.money_text(v_amt, v_ccy), 'currency', v_ccy, 'project_id', v_proj)),
      jsonb_build_object('account_id', v_acc, 'side', 'credit', 'amount', finance_v3.money_text(v_amt, v_ccy), 'currency', v_ccy)),
    jsonb_strip_nulls(jsonb_build_object('memo', left(btrim(coalesce(p_expense ->> 'description', 'Expense')), 500), 'reference', v_no, 'project_id', v_proj)));
  begin
    insert into finance_v3.expense_records (organization_id, expense_no, vendor_id, vendor_name, category_id, project_id, description, amount, currency,
      expense_date, pay_account_id, tax_class, reference, entry_id, idempotency_key, created_by)
    values (p_org, v_no, v_vendor, nullif(btrim(p_expense ->> 'vendor_name'), ''), cat.id, v_proj, btrim(coalesce(p_expense ->> 'description', '')), v_amt, v_ccy,
      v_date, v_acc, coalesce(nullif(p_expense ->> 'tax_class', ''), 'none'), nullif(btrim(p_expense ->> 'reference'), ''), v_entry, p_key, v_uid)
    returning * into x;
  exception when check_violation then raise exception 'One of the expense values is not valid.' using errcode = 'V3011'; end;
  perform finance_v3.write_audit(p_org, v_uid, 'record_expense', 'expense', x.id::text, null, finance_v3.expense_json(x), null);
  return finance_v3.expense_json(x);
end;
$$;

create or replace function public.fin3_post_transfer(
  p_org uuid, p_key text, p_from_account uuid, p_to_account uuid, p_from_ccy text, p_to_ccy text,
  p_amount_from text, p_amount_to text, p_date date, p_reference text default null, p_memo text default null)
returns jsonb
language plpgsql security definer
set search_path = pg_catalog, finance_v3
as $$
declare
  v_uid   uuid := finance_v3.assert_permission(p_org, 'finance.pay');
  s       finance_v3.org_settings;
  v_from  finance_v3.accounts;
  v_to    finance_v3.accounts;
  v_fc    text := upper(coalesce(p_from_ccy, ''));
  v_tc    text := upper(coalesce(p_to_ccy, ''));
  v_af    numeric;
  v_at    numeric;
  v_for_amt numeric;
  v_base_amt numeric;
  v_foreign text;
  v_rate  numeric;
  v_book  numeric;
  v_diff  numeric;
  v_clear uuid;
  v_lines jsonb;
  v_entry uuid;
  v_no    text;
  v_base_from boolean;
begin
  s := finance_v3.assert_org_ready(p_org);
  perform finance_v3.lock_org(p_org);
  if p_key is null or char_length(p_key) not between 1 and 200 or p_key !~ '^[A-Za-z0-9_.:-]+$' then
    raise exception 'A valid idempotency key is required.' using errcode = 'V3011';
  end if;
  if p_from_account = p_to_account then raise exception 'Choose two different accounts.' using errcode = 'V3011'; end if;
  v_from := finance_v3.assert_cash_account(p_org, p_from_account, v_fc);
  v_to := finance_v3.assert_cash_account(p_org, p_to_account, v_tc);
  v_af := finance_v3.parse_money(p_amount_from, 'Amount sent', v_fc, false);
  if v_fc = v_tc then
    v_at := coalesce(finance_v3.parse_money(p_amount_to, 'Amount received', v_tc, false), v_af);
    if v_at <> v_af then raise exception 'Within one currency the amount sent and received must match.' using errcode = 'V3011'; end if;
    v_lines := jsonb_build_array(
      jsonb_build_object('account_id', v_to.id, 'side', 'debit', 'amount', finance_v3.money_text(v_af, v_fc), 'currency', v_fc),
      jsonb_build_object('account_id', v_from.id, 'side', 'credit', 'amount', finance_v3.money_text(v_af, v_fc), 'currency', v_fc));
  else
    if v_fc <> s.base_currency and v_tc <> s.base_currency then
      raise exception 'Phase 3 supports cross-currency transfers only when one side is the base currency (%).', s.base_currency using errcode = 'V3011';
    end if;
    v_at := finance_v3.parse_money(p_amount_to, 'Amount received', v_tc, false);
    v_base_from := (v_fc = s.base_currency);
    v_foreign := case when v_base_from then v_tc else v_fc end;
    v_for_amt := case when v_base_from then v_at else v_af end;
    v_base_amt := case when v_base_from then v_af else v_at end;
    select r.rate into v_rate from finance_v3.resolve_fx(p_org, v_foreign, s.base_currency, p_date, s.fx_lookback_days) r;
    if v_rate is null then
      raise exception 'No % to % rate is stored for %. Enter the rate before transferring.', v_foreign, s.base_currency, p_date using errcode = 'V3003';
    end if;
    v_book := round(v_for_amt * v_rate, finance_v3.minor_unit(s.base_currency)::integer);
    v_diff := case when v_base_from then v_book - v_base_amt else v_base_amt - v_book end;        -- gain when positive
    v_clear := finance_v3.ensure_fx_clearing(p_org, v_uid);
    if v_base_from then
      v_lines := jsonb_build_array(
        jsonb_build_object('account_id', v_to.id, 'side', 'debit', 'amount', finance_v3.money_text(v_for_amt, v_foreign), 'currency', v_foreign),
        jsonb_build_object('account_id', v_clear, 'side', 'credit', 'amount', finance_v3.money_text(v_for_amt, v_foreign), 'currency', v_foreign),
        jsonb_build_object('account_id', v_clear, 'side', 'debit', 'amount', finance_v3.money_text(v_book, s.base_currency), 'currency', s.base_currency),
        jsonb_build_object('account_id', v_from.id, 'side', 'credit', 'amount', finance_v3.money_text(v_base_amt, s.base_currency), 'currency', s.base_currency));
    else
      v_lines := jsonb_build_array(
        jsonb_build_object('account_id', v_clear, 'side', 'debit', 'amount', finance_v3.money_text(v_for_amt, v_foreign), 'currency', v_foreign),
        jsonb_build_object('account_id', v_from.id, 'side', 'credit', 'amount', finance_v3.money_text(v_for_amt, v_foreign), 'currency', v_foreign),
        jsonb_build_object('account_id', v_to.id, 'side', 'debit', 'amount', finance_v3.money_text(v_base_amt, s.base_currency), 'currency', s.base_currency),
        jsonb_build_object('account_id', v_clear, 'side', 'credit', 'amount', finance_v3.money_text(v_book, s.base_currency), 'currency', s.base_currency));
    end if;
    if v_diff > 0 then
      v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', finance_v3.system_account(p_org, 'fx_gain'), 'side', 'credit',
                   'amount', finance_v3.money_text(v_diff, s.base_currency), 'currency', s.base_currency));
    elsif v_diff < 0 then
      v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', finance_v3.system_account(p_org, 'fx_loss'), 'side', 'debit',
                   'amount', finance_v3.money_text(-v_diff, s.base_currency), 'currency', s.base_currency));
    end if;
  end if;
  v_no := finance_v3.next_doc_number(p_org, 'transfer');
  v_entry := finance_v3.post_event(p_org, 'bank_transfer', 'fin3:transfer:' || finance_v3.key_hash(p_key), p_date, v_lines,
    jsonb_strip_nulls(jsonb_build_object('memo', left(coalesce(nullif(btrim(p_memo), ''), 'Transfer ' || v_no), 500),
                                         'reference', coalesce(nullif(btrim(p_reference), ''), v_no))));
  perform finance_v3.write_audit(p_org, v_uid, 'post_transfer', 'journal_entry', v_entry::text, null,
    jsonb_build_object('transfer_no', v_no, 'from', v_from.code, 'to', v_to.code, 'amount_from', finance_v3.money_text(v_af, v_fc), 'currency_from', v_fc), null);
  return jsonb_build_object('entry_id', v_entry, 'transfer_no', v_no);
end;
$$;


do $$
declare r record;
begin
  for r in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname in ('fin3_pay_bill', 'fin3_record_expense', 'fin3_post_transfer') loop
    execute format('revoke all on function %s from public, anon, service_role', r.sig);
    execute format('grant execute on function %s to authenticated', r.sig);
  end loop;
end $$;

do $$
declare r record;
begin
  for r in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where (n.nspname || '.' || p.proname) = any (array['finance_v3.cash_account_ids', 'finance_v3.consume_allocations', 'finance_v3.enforce_protection', 'finance_v3.project_funds', 'finance_v3.protection_violations', 'finance_v3.releasable_allocation', 'finance_v3.reserve_balance', 'finance_v3.safe_to_spend_json', 'finance_v3.safe_to_spend_parts', 'finance_v3.tg_guard_allocations', 'finance_v3.tg_guard_animator_payments', 'finance_v3.tg_guard_owner_payments', 'finance_v3.tg_guard_reserves', 'finance_v3.tg_guard_work_items']) loop
    execute format('drop function if exists %s cascade', r.sig);
  end loop;
end $$;

drop table if exists finance_v3.owner_payments cascade;
drop table if exists finance_v3.reserve_movements cascade;
drop table if exists finance_v3.reserves cascade;
drop table if exists finance_v3.fund_allocations cascade;
drop table if exists finance_v3.animator_payments cascade;
drop table if exists finance_v3.animator_work_items cascade;
drop table if exists finance_v3.animator_assignments cascade;
drop table if exists finance_v3.project_finance cascade;
drop table if exists finance_v3.protection_events cascade;
drop table if exists finance_v3.protection_settings cascade;

update finance_v3.event_kinds set is_enabled = false
 where kind in ('owner_contribution', 'owner_draw', 'owner_salary', 'owner_reimbursement', 'animator_obligation', 'animator_payment');
delete from finance_v3.event_kinds where kind = 'owner_paid_expense';
delete from finance_v3.schema_version where version = '20270115090000';

commit;
