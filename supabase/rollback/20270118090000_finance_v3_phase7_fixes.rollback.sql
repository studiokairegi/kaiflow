-- Rollback of 20270118090000_finance_v3_phase7_fixes.sql. Restores the PREVIOUS (defective) legacy_validate body so the database matches
-- the Phase 6 state. Only do this if you must return to the exact Phase 6 schema; the previous body aborts validation on ordinary bad data.
-- Apply rollbacks newest first (this one before 20270117091000).
begin;

create or replace function finance_v3.legacy_validate(p_org uuid, p jsonb)
returns jsonb
language plpgsql stable security definer
set search_path = pg_catalog, finance_v3
as $$
declare
  v_err    text[] := '{}';
  v_ccy    text := upper(btrim(coalesce(p ->> 'currency', '')));
  v_minor  smallint;
  v_amt    numeric;
  v_paid   numeric := 0;
  v_issue  date;
  v_due    date;
  v_status text := lower(btrim(coalesce(p ->> 'status', '')));
  v_mode   text;
  v_sid    text := btrim(coalesce(p ->> 'source_id', ''));
  v_no     text := btrim(coalesce(p ->> 'invoice_number', ''));
begin
  if v_sid = '' or char_length(v_sid) > 100 then v_err := v_err || 'source_id is missing or too long'; end if;
  if v_no = '' or char_length(v_no) > 50 then v_err := v_err || 'invoice_number is missing or longer than 50 characters'; end if;
  if char_length(btrim(coalesce(p ->> 'client_name', ''))) not between 1 and 160 then v_err := v_err || 'client_name is missing'; end if;
  if nullif(btrim(coalesce(p ->> 'client_email', '')), '') is not null and not finance_v3.valid_email(lower(btrim(p ->> 'client_email'))) then
    v_err := v_err || 'client_email is not a valid address';
  end if;
  v_minor := finance_v3.minor_unit(v_ccy);
  if v_minor is null then v_err := v_err || ('currency "' || v_ccy || '" is not an ISO code supported by Finance V3 (legacy symbols must be mapped first)'); end if;
  if coalesce(p ->> 'amount', '') !~ '^(0|[1-9][0-9]{0,14})(\.[0-9]{1,4})?$' then
    v_err := v_err || 'amount is not a valid decimal';
  elsif v_minor is not null and length(split_part(p ->> 'amount', '.', 2)) > v_minor then
    v_err := v_err || 'amount has more decimals than the currency allows';
  else
    v_amt := (p ->> 'amount')::numeric;
    if v_amt <= 0 then v_err := v_err || 'amount must be above zero'; end if;
  end if;
  if nullif(btrim(coalesce(p ->> 'amount_paid', '')), '') is not null then
    if (p ->> 'amount_paid') !~ '^(0|[1-9][0-9]{0,14})(\.[0-9]{1,4})?$' then v_err := v_err || 'amount_paid is not a valid decimal';
    else v_paid := (p ->> 'amount_paid')::numeric; end if;
  end if;
  if v_amt is not null and v_paid > v_amt then v_err := v_err || 'amount_paid is larger than amount'; end if;
  begin
    if coalesce(p ->> 'issue_date', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' then raise exception 'x'; end if;
    v_issue := left(p ->> 'issue_date', 10)::date;
  exception when others then v_err := v_err || 'issue_date is not a valid date (YYYY-MM-DD)'; v_issue := null; end;
  begin
    if coalesce(p ->> 'due_date', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' then raise exception 'x'; end if;
    v_due := left(p ->> 'due_date', 10)::date;
  exception when others then v_err := v_err || 'due_date is not a valid date (YYYY-MM-DD)'; v_due := null; end;
  if v_issue is not null and v_due is not null and v_due < v_issue then v_err := v_err || 'due_date is before issue_date'; end if;

  if v_status in ('draft', 'cancelled', 'canceled', 'void', 'voided') then
    return jsonb_build_object('status', 'skipped', 'mode', null, 'errors', jsonb_build_array('not eligible: legacy status is ' || v_status));
  elsif v_status = 'paid' then
    v_mode := 'document_only';
    if v_amt is not null and v_paid < v_amt then v_err := v_err || 'marked paid but amount_paid is lower than amount (needs manual review)'; end if;
  elsif v_status in ('sent', 'unpaid', 'overdue', 'partial', 'partially_paid', 'issued', 'pending', 'open') then
    v_mode := 'opening_balance';
    if v_amt is not null and v_paid >= v_amt then v_err := v_err || 'open invoice is already fully paid (needs manual review)'; end if;
  else
    v_err := v_err || ('unknown legacy status "' || v_status || '"');
  end if;

  if coalesce(array_length(v_err, 1), 0) > 0 then
    return jsonb_build_object('status', 'invalid', 'mode', null, 'errors', to_jsonb(v_err));
  end if;
  if exists (select 1 from finance_v3.receivables r where r.organization_id = p_org and (r.source_legacy_id = v_sid or r.invoice_no = v_no)) then
    return jsonb_build_object('status', 'duplicate', 'mode', v_mode, 'errors', jsonb_build_array('already present in Finance V3 (same source id or invoice number)'));
  end if;
  return jsonb_build_object('status', 'valid', 'mode', v_mode, 'errors', '[]'::jsonb);
end;
$$;

delete from finance_v3.schema_version where version = '20270118090000';
commit;
