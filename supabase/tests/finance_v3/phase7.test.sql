-- Finance V3 Phase 7: regression tests for defects found during the final audit. Runs on a DISPOSABLE PostgreSQL (see run.sh).
\set ON_ERROR_STOP on
set client_min_messages = notice;
select set_config('fin3_t.suite', 'phase7', false);
select fin3_t.make_org('p7');

do $$
declare
  v_org uuid := md5('fin3:p7:org')::uuid; v_m uuid := fin3_t.uid('p7','master');
  v_run uuid; v jsonb; rep jsonb; p text; r jsonb; i int := 0;
  v_good constant jsonb := '{"source_id":"S1","invoice_number":"N1","client_name":"Acme","currency":"KES","amount":"100.00","issue_date":"2026-01-10","due_date":"2026-02-10","status":"sent"}';
  v_case text[]; v_cases text[][] := array[
    -- label | JSON patch applied over a good record | expected message fragment
    ['missing client name',     '{"client_name":""}',             'client_name is missing'],
    ['missing invoice number',  '{"invoice_number":""}',          'invoice_number is missing'],
    ['missing source id',       '{"source_id":""}',               'source_id is missing'],
    ['amount not a decimal',    '{"amount":"12abc"}',             'amount is not a valid decimal'],
    ['amount zero',             '{"amount":"0.00"}',              'amount must be above zero'],
    ['amount negative',         '{"amount":"-5.00"}',             'amount is not a valid decimal'],
    ['too many decimals',       '{"amount":"10.999"}',            'more decimals than the currency allows'],
    ['paid larger than amount', '{"amount_paid":"250.00"}',       'amount_paid is larger than amount'],
    ['amount_paid not decimal', '{"amount_paid":"x"}',            'amount_paid is not a valid decimal'],
    ['bad issue date',          '{"issue_date":"31/02/2026"}',    'issue_date is not a valid date'],
    ['bad due date',            '{"due_date":"soon"}',            'due_date is not a valid date'],
    ['due before issue',        '{"due_date":"2026-01-01"}',      'due_date is before issue_date'],
    ['unknown status',          '{"status":"weird"}',             'unknown legacy status'],
    ['bad client email',        '{"client_email":"not-an-email"}','client_email is not a valid address'],
    ['symbol currency',         '{"currency":"KSh"}',             'legacy symbols must be mapped first'],
    ['open but fully paid',     '{"amount_paid":"100.00"}',       'already fully paid'],
    ['paid but not fully paid', '{"status":"paid","amount_paid":"40.00"}', 'marked paid but amount_paid is lower']
  ];
begin
  perform fin3_t.as_user(v_m);
  perform public.fin3_init_organization(v_org, 'KES');
  perform fin3_t.as_super();
  -- 1. every kind of ordinary bad data yields an 'invalid' verdict with a specific message and never raises (the Phase 3 defect: plain literals crashed)
  for i in 1 .. array_length(v_cases, 1) loop
    begin
      r := finance_v3.legacy_validate(v_org, v_good || v_cases[i][2]::jsonb);
      perform fin3_t.ok('legacy_validate: ' || v_cases[i][1] || ' is reported invalid with a clear message, not a crash',
        r ->> 'status' = 'invalid' and r::text like '%' || v_cases[i][3] || '%', r::text);
    exception when others then
      perform fin3_t.ok('legacy_validate: ' || v_cases[i][1] || ' is reported invalid with a clear message, not a crash', false, 'raised: ' || sqlerrm);
    end;
  end loop;
  r := finance_v3.legacy_validate(v_org, v_good);
  perform fin3_t.ok('legacy_validate: a good record is still valid', r ->> 'status' = 'valid' and r ->> 'mode' = 'opening_balance', r::text);
  r := finance_v3.legacy_validate(v_org, v_good || '{"client_name":"","amount":"0","issue_date":"x","status":"weird"}');
  perform fin3_t.ok('legacy_validate: several problems in one record are all listed', jsonb_array_length(r -> 'errors') >= 4, r::text);

  -- 2. one bad record never aborts validation of the rest of the run
  perform fin3_t.as_user(v_m);
  v_run := ((public.fin3_migration_start_run(v_org, current_date, 'p7'))->>'run_id')::uuid;
  perform public.fin3_migration_stage(v_org, v_run, $j$[
    {"source_id":"A1","invoice_number":"A-1","client_name":"Acme","currency":"KES","amount":"100.00","issue_date":"2026-01-10","due_date":"2026-02-10","status":"sent"},
    {"source_id":"A2","invoice_number":"A-2","client_name":"","currency":"KES","amount":"100.00","issue_date":"2026-01-10","due_date":"2026-02-10","status":"sent"},
    {"source_id":"A3","invoice_number":"A-3","client_name":"Acme","currency":"KES","amount":"0","issue_date":"2026-01-10","due_date":"2026-02-10","status":"sent"},
    {"source_id":"A4","invoice_number":"A-4","client_name":"Acme","currency":"KES","amount":"50.00","issue_date":"nonsense","due_date":"2026-02-10","status":"sent"},
    {"source_id":"A5","invoice_number":"A-5","client_name":"Acme","currency":"KES","amount":"75.50","amount_paid":"25.50","issue_date":"2026-01-10","due_date":"2026-02-10","status":"partial"}]$j$::jsonb);
  rep := public.fin3_migration_validate(v_org, v_run);
  perform fin3_t.ok('migration: a batch with several bad records validates; good ones stay valid, bad ones are invalid',
    (rep->'counts'->>'valid')::int = 2 and (rep->'counts'->>'invalid')::int = 3, rep::text);
  rep := public.fin3_migration_import(v_org, v_run);
  perform fin3_t.ok('migration: only the valid records are imported (2 imported, 3 invalid stay out)',
    (rep->'counts'->>'imported')::int = 2 and (rep->'counts'->>'invalid')::int = 3, rep::text);
  perform fin3_t.ok('migration: the invalid records carry their reason for the report',
    (select count(*) from finance_v3.migration_records m where m.run_id = v_run and m.status = 'invalid' and jsonb_array_length(m.errors) >= 1) = 3);
end $$;

select fin3_t.finish('phase7');
