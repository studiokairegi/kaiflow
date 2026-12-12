-- Finance V3 Phase 2: authorization, tenant isolation, RLS, privileges, and the external-event (provider) contract.
\set ON_ERROR_STOP on
set client_min_messages = notice;
select set_config('fin3_t.suite', 'security', false);
select fin3_t.make_org('sec');

-- Fixtures: initialise Finance for studio A (KES) and studio B (USD) and post one entry in each.
do $$
declare a uuid := md5('fin3:sec:org')::uuid; b uuid := fin3_t.org_b('sec');
begin
  perform fin3_t.as_user(fin3_t.uid('sec','master'));
  perform public.fin3_init_organization(a, 'KES');
  perform public.fin3_post_journal(a, 'sec-a1', date '2026-11-15', 'A entry', null, fin3_t.simple_lines('100.00', 'KES'));
  perform fin3_t.as_user(fin3_t.uid('sec','bmaster'));
  perform public.fin3_init_organization(b, 'USD');
  perform public.fin3_post_journal(b, 'sec-b1', date '2026-11-15', 'B entry', null, fin3_t.simple_lines('50.00', 'USD'));
  perform fin3_t.as_super();
end $$;

-- ===================================================================================================================
-- 1. Unauthenticated and non-user roles
-- ===================================================================================================================
do $$
declare a uuid := md5('fin3:sec:org')::uuid;
begin
  perform fin3_t.as_role('anon');
  perform fin3_t.raises('anon: cannot execute fin3_list_accounts (42501)', format('select public.fin3_list_accounts(%L)', a), '42501');
  perform fin3_t.raises('anon: cannot execute fin3_post_journal (42501)', format($q$select public.fin3_post_journal(%L,'x',current_date,'x',null,%L)$q$, a, fin3_t.simple_lines('1', 'KES')::text), '42501');
  perform fin3_t.raises('anon: cannot read finance tables (42501)', 'select * from finance_v3.accounts', '42501');
  perform fin3_t.raises('anon: cannot read the currency list (42501)', 'select * from finance_v3.currencies', '42501');
  perform fin3_t.as_role('service_role');
  perform fin3_t.raises('service_role: cannot execute fin3_post_journal (42501)', format($q$select public.fin3_post_journal(%L,'x',current_date,'x',null,%L)$q$, a, fin3_t.simple_lines('1', 'KES')::text), '42501');
  perform fin3_t.raises('service_role: cannot call the posting engine (42501)', format($q$select finance_v3.post_event(%L,'client_payment','x',current_date,'[]','{"provider":"paystack","provider_ref":"r"}')$q$, a), '42501');
  perform fin3_t.raises('service_role: cannot write finance tables (42501)', 'delete from finance_v3.journal_lines', '42501');
  perform fin3_t.as_role('authenticated', null);
  perform fin3_t.raises('authenticated without a user id is refused (V3005)', format('select public.fin3_list_accounts(%L)', a), 'V3005');
  perform fin3_t.as_super();
end $$;

-- ===================================================================================================================
-- 2. Tenant isolation
-- ===================================================================================================================
do $$
declare
  a uuid := md5('fin3:sec:org')::uuid; b uuid := fin3_t.org_b('sec');
  ea uuid; v_acct_a uuid; t text; n_own int; n_other int;
begin
  perform fin3_t.as_super();
  select id into ea from finance_v3.journal_entries where organization_id = a and entry_no = 1;
  select id into v_acct_a from finance_v3.accounts where organization_id = a and code = '1010';
  perform fin3_t.as_user(fin3_t.uid('sec','bmaster'));
  perform fin3_t.raises('tenant: B master cannot read A''s chart', format('select public.fin3_list_accounts(%L)', a), 'V3005');
  perform fin3_t.raises('tenant: B master cannot read A''s entry through A', format('select public.fin3_get_entry(%L,%L)', a, ea), 'V3005');
  perform fin3_t.raises('tenant: A''s entry id is not found when asked through B (V3010)', format('select public.fin3_get_entry(%L,%L)', b, ea), 'V3010');
  perform fin3_t.raises('tenant: B master cannot reverse A''s entry through B (V3010)', format($q$select public.fin3_reverse_entry(%L,%L,'x-1','steal')$q$, b, ea), 'V3010');
  perform fin3_t.raises('tenant: B master cannot reverse A''s entry through A (V3005)', format($q$select public.fin3_reverse_entry(%L,%L,'x-2','steal')$q$, a, ea), 'V3005');
  perform fin3_t.raises('tenant: B master cannot post into A (V3005)', format($q$select public.fin3_post_journal(%L,'x-3',date '2026-11-15','x',null,%L)$q$, a, fin3_t.simple_lines('1', 'KES')::text), 'V3005');
  perform fin3_t.raises('tenant: B master cannot read A''s trial balance (V3005)', format('select public.fin3_trial_balance(%L)', a), 'V3005');
  perform fin3_t.raises('tenant: B master cannot set rates in A (V3005)', format($q$select public.fin3_set_fx_rate(%L,'USD','KES',date '2026-11-15','129','manual')$q$, a), 'V3005');
  perform fin3_t.raises('tenant: B master cannot change A''s period lock (V3005)', format($q$select public.fin3_set_period_lock(%L,date '2026-11-30','x')$q$, a), 'V3005');
  perform fin3_t.raises('tenant: B master cannot grant permissions in A (V3005)', format($q$select public.fin3_grant_permission(%L,%L,'finance.read')$q$, a, fin3_t.uid('sec','staff')), 'V3005');
  perform fin3_t.raises('tenant: an account id from studio A is unusable in studio B (V3009)',
    format($q$select public.fin3_post_journal(%L,'x-4',date '2026-11-15','x',null,%L)$q$, b,
      jsonb_build_array(jsonb_build_object('account_id', v_acct_a, 'side','debit','amount','1.00','currency','USD'),
                        jsonb_build_object('account_code','4000','side','credit','amount','1.00','currency','USD'))::text), 'V3009');
  perform fin3_t.raises('tenant: A''s project is unusable in studio B (V3011)',
    format($q$select public.fin3_post_journal(%L,'x-5',date '2026-11-15','x',null,%L,%L)$q$, b, fin3_t.simple_lines('1', 'USD')::text, fin3_t.proj('sec')), 'V3011');

  -- Row level security on direct SELECT
  foreach t in array array['org_settings','accounts','events','journal_entries','journal_lines','audit_log'] loop
    perform fin3_t.as_user(fin3_t.uid('sec','bmaster'));
    execute format('select count(*) filter (where organization_id = %L), count(*) filter (where organization_id = %L) from finance_v3.%I', a, b, t) into n_other, n_own;
    perform fin3_t.ok('rls: B master sees B rows and no A rows in ' || t, n_other = 0 and n_own > 0, format('A rows=%s B rows=%s', n_other, n_own));
    perform fin3_t.as_user(fin3_t.uid('sec','master'));
    execute format('select count(*) filter (where organization_id = %L), count(*) filter (where organization_id = %L) from finance_v3.%I', b, a, t) into n_other, n_own;
    perform fin3_t.ok('rls: A master sees A rows and no B rows in ' || t, n_other = 0 and n_own > 0, format('B rows=%s A rows=%s', n_other, n_own));
    perform fin3_t.as_user(fin3_t.uid('sec','outsider'));
    execute format('select count(*) from finance_v3.%I', t) into n_own;
    perform fin3_t.ok('rls: a user with no membership sees nothing in ' || t, n_own = 0);
    perform fin3_t.as_user(fin3_t.uid('sec','staff'));
    execute format('select count(*) from finance_v3.%I', t) into n_own;
    perform fin3_t.ok('rls: staff without finance.read sees nothing in ' || t, n_own = 0);
  end loop;
  perform fin3_t.as_user(fin3_t.uid('sec','freelancer'));
  perform fin3_t.ok('rls: freelancer sees nothing', (select count(*) from finance_v3.journal_entries) = 0 and (select count(*) from finance_v3.accounts) = 0);
  perform fin3_t.as_user(fin3_t.uid('sec','client'));
  perform fin3_t.ok('rls: client sees nothing', (select count(*) from finance_v3.journal_entries) = 0 and (select count(*) from finance_v3.audit_log) = 0);
  perform fin3_t.as_user(fin3_t.uid('sec','master'));
  perform fin3_t.ok('rls: the grants table is hidden from users without finance.admin... master sees it (empty so far)', (select count(*) from finance_v3.user_permission_grants) = 0);
  perform fin3_t.as_super();
end $$;

-- ===================================================================================================================
-- 3. Role / permission matrix
-- ===================================================================================================================
do $$
declare
  a uuid := md5('fin3:sec:org')::uuid; m uuid := fin3_t.uid('sec','master'); fa uuid := fin3_t.uid('sec','finadmin');
  st uuid := fin3_t.uid('sec','staff'); fr uuid := fin3_t.uid('sec','freelancer'); cl uuid := fin3_t.uid('sec','client');
  su uuid := fin3_t.uid('sec','suspended'); ou uuid := fin3_t.uid('sec','outsider');
  da uuid := fin3_t.uid('sec','designadmin'); fm uuid := fin3_t.uid('sec','finmember');
  v_dept uuid; v_design uuid; p jsonb;
begin
  perform fin3_t.as_user(m);
  perform fin3_t.ok('matrix: master holds all 12 permissions', jsonb_array_length(public.fin3_my_permissions(a)) = 12);
  perform fin3_t.as_user(fa);
  p := public.fin3_my_permissions(a);
  perform fin3_t.ok('matrix: finance-department admin holds exactly the 8 default permissions',
    p = '["finance.collect","finance.approve","finance.pay","finance.post","finance.read","finance.send_email","finance.verify_payment","finance.view_integrations"]'::jsonb
    or (select array_agg(x order by x) from jsonb_array_elements_text(p) x) = array['finance.approve','finance.collect','finance.pay','finance.post','finance.read','finance.send_email','finance.verify_payment','finance.view_integrations'], p::text);
  perform fin3_t.ok('matrix: finance-department admin lacks admin, override, owner_pay, refund',
    not p ? 'finance.admin' and not p ? 'finance.override' and not p ? 'finance.owner_pay' and not p ? 'finance.refund');
  perform fin3_t.as_user(st);   perform fin3_t.ok('matrix: staff holds nothing by default', public.fin3_my_permissions(a) = '[]'::jsonb);
  perform fin3_t.as_user(fr);   perform fin3_t.ok('matrix: freelancer holds nothing', public.fin3_my_permissions(a) = '[]'::jsonb);
  perform fin3_t.as_user(cl);   perform fin3_t.ok('matrix: client holds nothing', public.fin3_my_permissions(a) = '[]'::jsonb);
  perform fin3_t.as_user(su);   perform fin3_t.ok('matrix: suspended member holds nothing', public.fin3_my_permissions(a) = '[]'::jsonb);
  perform fin3_t.as_user(ou);   perform fin3_t.ok('matrix: non-member holds nothing', public.fin3_my_permissions(a) = '[]'::jsonb);

  -- department rules: only an ADMIN of a department named Finance/Accounting qualifies
  perform fin3_t.as_super();
  insert into auth.users(id, email) values (da, 'designadmin@example.test'), (fm, 'finmember@example.test') on conflict do nothing;
  insert into public.studio_memberships(organization_id, user_id, role, status, display_name) values
    (a, da, 'department_admin', 'active', 'Design Admin'), (a, fm, 'department_admin', 'active', 'Finance Member') on conflict do nothing;
  v_dept := md5('fin3:sec:dept')::uuid; v_design := md5('fin3:sec:design')::uuid;
  insert into public.studio_departments(id, organization_id, name, created_by) values (v_design, a, 'Design', m) on conflict do nothing;
  insert into public.studio_department_memberships(organization_id, department_id, user_id, department_role) values
    (a, v_design, da, 'admin'), (a, v_dept, fm, 'member') on conflict do nothing;
  perform fin3_t.as_user(da); perform fin3_t.ok('matrix: admin of a non-finance department holds nothing', public.fin3_my_permissions(a) = '[]'::jsonb);
  perform fin3_t.as_user(fm); perform fin3_t.ok('matrix: plain MEMBER of the Finance department holds nothing', public.fin3_my_permissions(a) = '[]'::jsonb);
  perform fin3_t.as_super();
  update public.studio_departments set name = ' Accounting ' where id = v_design;
  perform fin3_t.as_user(da); perform fin3_t.ok('matrix: admin of a department named Accounting qualifies (name normalised)', jsonb_array_length(public.fin3_my_permissions(a)) = 8);
  perform fin3_t.as_super();
  update public.studio_departments set name = 'Design' where id = v_design;

  -- explicit grants
  perform fin3_t.as_user(m);
  perform public.fin3_grant_permission(a, st, 'finance.read');
  perform fin3_t.ok('grants: master grants finance.read to staff', public.fin3_my_permissions(a) is not null);
  perform fin3_t.as_user(st);
  perform fin3_t.ok('grants: staff now holds exactly finance.read', public.fin3_my_permissions(a) = '["finance.read"]'::jsonb);
  perform fin3_t.ok('grants: staff can now read the chart', jsonb_array_length(public.fin3_list_accounts(a)) = 45);
  perform fin3_t.raises('grants: ...but still cannot post (V3005)', format($q$select public.fin3_post_journal(%L,'g-1',date '2026-11-15','x',null,%L)$q$, a, fin3_t.simple_lines('1', 'KES')::text), 'V3005');
  perform fin3_t.ok('grants: staff sees ledger rows by RLS once granted finance.read', (select count(*) from finance_v3.journal_entries) >= 1);
  perform fin3_t.ok('grants: staff still cannot see the grants table (needs finance.admin)', (select count(*) from finance_v3.user_permission_grants) = 0);
  perform fin3_t.as_user(m);
  perform fin3_t.raises('grants: cannot grant to a freelancer (V3011)', format($q$select public.fin3_grant_permission(%L,%L,'finance.read')$q$, a, fr), 'V3011');
  perform fin3_t.raises('grants: cannot grant to a client (V3011)', format($q$select public.fin3_grant_permission(%L,%L,'finance.read')$q$, a, cl), 'V3011');
  perform fin3_t.raises('grants: cannot grant to a suspended member (V3011)', format($q$select public.fin3_grant_permission(%L,%L,'finance.read')$q$, a, su), 'V3011');
  perform fin3_t.raises('grants: cannot grant to a non-member (V3011)', format($q$select public.fin3_grant_permission(%L,%L,'finance.read')$q$, a, ou), 'V3011');
  perform fin3_t.raises('grants: unknown permission rejected (V3011)', format($q$select public.fin3_grant_permission(%L,%L,'finance.everything')$q$, a, st), 'V3011');
  perform fin3_t.as_super();
  insert into finance_v3.user_permission_grants(organization_id, user_id, permission_key) values (a, fr, 'finance.read'), (a, cl, 'finance.post') on conflict do nothing;
  perform fin3_t.as_user(fr); perform fin3_t.ok('grants: a raw grant row still gives a freelancer nothing', public.fin3_my_permissions(a) = '[]'::jsonb);
  perform fin3_t.raises('grants: ...and the freelancer cannot call RPCs (V3005)', format('select public.fin3_list_accounts(%L)', a), 'V3005');
  perform fin3_t.as_user(cl); perform fin3_t.ok('grants: a raw grant row still gives a client nothing', public.fin3_my_permissions(a) = '[]'::jsonb);
  perform fin3_t.as_super();
  delete from finance_v3.user_permission_grants where user_id in (fr, cl);
  perform fin3_t.as_user(st);
  perform fin3_t.raises('grants: staff cannot grant (V3005)', format($q$select public.fin3_grant_permission(%L,%L,'finance.read')$q$, a, st), 'V3005');
  perform fin3_t.as_user(fa);
  perform fin3_t.raises('grants: finance-dept admin without finance.admin cannot grant (V3005)', format($q$select public.fin3_grant_permission(%L,%L,'finance.read')$q$, a, st), 'V3005');
  perform fin3_t.as_user(m);
  perform public.fin3_grant_permission(a, fa, 'finance.admin');
  perform fin3_t.as_user(fa);
  perform public.fin3_grant_permission(a, st, 'finance.post');
  perform fin3_t.ok('grants: a delegated finance admin can grant ordinary permissions', public.fin3_my_permissions(a) ? 'finance.admin');
  perform fin3_t.raises('grants: ...but not finance.override (master only, V3005)', format($q$select public.fin3_grant_permission(%L,%L,'finance.override')$q$, a, st), 'V3005');
  perform fin3_t.raises('grants: ...nor finance.admin (V3005)', format($q$select public.fin3_grant_permission(%L,%L,'finance.admin')$q$, a, st), 'V3005');
  perform fin3_t.raises('grants: ...nor revoke finance.admin (V3005)', format($q$select public.fin3_revoke_permission(%L,%L,'finance.admin')$q$, a, fa), 'V3005');
  perform fin3_t.ok('grants: grants are listed for admins', jsonb_array_length(public.fin3_list_permissions(a)) >= 3);
  perform public.fin3_revoke_permission(a, st, 'finance.post');
  perform fin3_t.as_user(st);
  perform fin3_t.raises('grants: after revoke the user can no longer post (V3005)', format($q$select public.fin3_post_journal(%L,'g-2',date '2026-11-15','x',null,%L)$q$, a, fin3_t.simple_lines('1', 'KES')::text), 'V3005');
  perform fin3_t.as_user(m);
  perform public.fin3_revoke_permission(a, fa, 'finance.admin');
  perform public.fin3_revoke_permission(a, st, 'finance.read');
  perform fin3_t.as_super();
  perform fin3_t.ok('grants: every grant change is audited', (select count(*) from finance_v3.audit_log where organization_id = a and action in ('grant_permission','revoke_permission')) >= 6);
end $$;

-- ===================================================================================================================
-- 4. Catalogue checks: privileges, RLS, policies, function hardening, no provider surface
-- ===================================================================================================================
do $$
declare r record; v_bad int;
begin
  perform fin3_t.as_super();
  select count(*) into v_bad from information_schema.role_table_grants
   where table_schema = 'finance_v3' and grantee in ('PUBLIC', 'anon', 'authenticated', 'service_role')
     and privilege_type in ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER');
  perform fin3_t.ok('catalogue: no client role holds INSERT/UPDATE/DELETE/TRUNCATE on any finance_v3 table', v_bad = 0, v_bad::text);
  select count(*) into v_bad from information_schema.role_table_grants where table_schema = 'finance_v3' and grantee in ('PUBLIC', 'anon', 'service_role');
  perform fin3_t.ok('catalogue: anon, PUBLIC and service_role hold no privilege at all on finance_v3 tables', v_bad = 0, v_bad::text);
  select count(*) into v_bad from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'finance_v3' and c.relkind = 'r'
     and c.relname in ('org_settings','user_permission_grants','accounts','fx_rates','events','journal_entries','journal_lines','audit_log')
     and not c.relrowsecurity;
  perform fin3_t.ok('catalogue: RLS is enabled on every tenant table', v_bad = 0, v_bad::text);
  select count(*) into v_bad from pg_policies where schemaname = 'finance_v3' and (cmd <> 'SELECT' or roles <> '{authenticated}');
  perform fin3_t.ok('catalogue: every policy is SELECT-only for authenticated (no FOR ALL, no write policies)', v_bad = 0, v_bad::text);
  select count(*) into v_bad from pg_policies where schemaname = 'finance_v3' and (qual is null or qual not like '%has_permission%');
  perform fin3_t.ok('catalogue: every policy filters through has_permission (organization + permission)', v_bad = 0, v_bad::text);

  for r in select p.oid, p.proname, pg_get_function_identity_arguments(p.oid) as args, p.prosecdef, p.proconfig from pg_proc p
            join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'fin3\_%' loop
    perform fin3_t.ok('function public.' || r.proname || ': SECURITY DEFINER with pinned search_path',
      r.prosecdef and exists (select 1 from unnest(r.proconfig) c where c like 'search_path=pg_catalog, finance_v3%'));
    perform fin3_t.ok('function public.' || r.proname || ': executable by authenticated only',
      has_function_privilege('authenticated', r.oid, 'execute') and not has_function_privilege('anon', r.oid, 'execute')
      and not has_function_privilege('service_role', r.oid, 'execute') and not has_function_privilege('public', r.oid, 'execute'));
  end loop;
  perform fin3_t.ok('catalogue: at least the 19 Phase 2 public.fin3_* RPCs exist (Phase 3 adds more; see phase3.test.sql)', (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'fin3\_%') >= 19);

  for r in select p.oid, p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'finance_v3' loop
    perform fin3_t.ok('internal finance_v3.' || r.proname || ': pinned search_path',
      exists (select 1 from pg_proc p2, unnest(p2.proconfig) c where p2.oid = r.oid and c like 'search_path=%'));
    perform fin3_t.ok('internal finance_v3.' || r.proname || ': not executable by anon, service_role or PUBLIC',
      not has_function_privilege('anon', r.oid, 'execute') and not has_function_privilege('service_role', r.oid, 'execute') and not has_function_privilege('public', r.oid, 'execute'));
  end loop;
  perform fin3_t.ok('internal: authenticated may execute only has_permission (needed by RLS policies)',
    (select array_agg(p.proname::text order by p.proname) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'finance_v3' and has_function_privilege('authenticated', p.oid, 'execute')) = array['has_permission']);

  perform fin3_t.ok('provider surface: no public RPC argument mentions a provider, webhook or event kind',
    not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                 where n.nspname = 'public' and p.proname like 'fin3\_%'
                   and pg_get_function_arguments(p.oid) ~* '(paystack|resend|webhook|provider|p_kind)'));
end $$;

-- ===================================================================================================================
-- 5. External financial events (provider-neutral contract for Paystack/Resend phases)
-- ===================================================================================================================
do $$
declare
  a uuid := md5('fin3:sec:org')::uuid; b uuid := fin3_t.org_b('sec');
  e1 uuid; e2 uuid; e3 uuid; e4 uuid; eb uuid; n int; g jsonb;
  lines_a jsonb := fin3_t.simple_lines('75.00', 'KES', '1050', '1100');
  v_meta jsonb := '{"provider":"paystack","provider_ref":"ref_123"}';
begin
  perform fin3_t.as_super();
  perform fin3_t.raises('events: no signed-in user and no provider -> refused (V3005)', format($q$select finance_v3.post_event(%L,'manual_journal','sys-1',date '2026-11-16',%L,'{}')$q$, a, lines_a::text), 'V3005');
  perform fin3_t.raises('events: a system context cannot post a manual journal even with a provider ref (V3005)', format($q$select finance_v3.post_event(%L,'manual_journal','sys-2',date '2026-11-16',%L,%L)$q$, a, lines_a::text, v_meta::text), 'V3005');
  perform fin3_t.raises('events: provider-capable kind without a provider reference is refused (V3005)', format($q$select finance_v3.post_event(%L,'client_payment','sys-3',date '2026-11-16',%L,'{}')$q$, a, lines_a::text), 'V3005');
  perform fin3_t.raises('events: a disabled (future) kind is refused (V3011)', format($q$select finance_v3.post_event(%L,'adjustment','sys-4',date '2026-11-16',%L,%L)$q$, a, lines_a::text, v_meta::text), 'V3011');
  perform fin3_t.raises('events: an unknown kind is refused (V3011)', format($q$select finance_v3.post_event(%L,'free_money','sys-5',date '2026-11-16',%L,%L)$q$, a, lines_a::text, v_meta::text), 'V3011');
  perform fin3_t.raises('events: provider without provider_ref is refused (V3011)', format($q$select finance_v3.post_event(%L,'client_payment','sys-6',date '2026-11-16',%L,'{"provider":"paystack"}')$q$, a, lines_a::text), 'V3011');
  perform fin3_t.raises('events: unknown meta key refused (V3011)', format($q$select finance_v3.post_event(%L,'client_payment','sys-7',date '2026-11-16',%L,'{"provider":"paystack","provider_ref":"r9","amount":"1"}')$q$, a, lines_a::text), 'V3011');
  perform fin3_t.raises('events: an unbalanced provider event cannot post (V3001)', format($q$select finance_v3.post_event(%L,'client_payment','sys-8',date '2026-11-16',%L,%L)$q$, a,
      '[{"account_code":"1050","side":"debit","amount":"75.00","currency":"KES"},{"account_code":"1100","side":"credit","amount":"70.00","currency":"KES"}]', '{"provider":"paystack","provider_ref":"r_unbal"}'), 'V3001');

  e1 := finance_v3.post_event(a, 'client_payment', 'evt:paystack:ref_123', date '2026-11-16', lines_a, v_meta);
  perform fin3_t.ok('events: a verified provider event posts through the engine as a normal balanced entry',
    (select status = 'posted' and fx_status = 'native' and entry_no is not null from finance_v3.journal_entries where id = e1));
  select count(*) into n from finance_v3.events where organization_id = a and provider = 'paystack' and provider_ref = 'ref_123';
  perform fin3_t.ok('events: the provider reference is stored on the event', n = 1);
  perform fin3_t.ok('events: system-context postings record no user actor', (select actor from finance_v3.events where organization_id = a and idempotency_key = 'evt:paystack:ref_123') is null);

  e2 := finance_v3.post_event(a, 'client_payment', 'evt:paystack:ref_123', date '2026-11-16', lines_a, v_meta);
  perform fin3_t.ok('events: replay with the same key returns the same entry', e2 = e1);
  e3 := finance_v3.post_event(a, 'client_payment', 'evt:other-delivery-key', date '2026-11-16', lines_a, v_meta);
  perform fin3_t.ok('events: the same provider reference under a DIFFERENT key cannot create a second entry', e3 = e1);
  perform fin3_t.raises('events: the same provider reference with different content is a conflict (V3021)',
    format($q$select finance_v3.post_event(%L,'client_payment','evt:third-key',date '2026-11-16',%L,%L)$q$, a, fin3_t.simple_lines('76.00', 'KES', '1050', '1100')::text, v_meta::text), 'V3021');
  perform fin3_t.raises('events: the same key with different content is a conflict (V3021)',
    format($q$select finance_v3.post_event(%L,'client_payment','evt:paystack:ref_123',date '2026-11-16',%L,%L)$q$, a, fin3_t.simple_lines('76.00', 'KES', '1050', '1100')::text, v_meta::text), 'V3021');
  select count(*) into n from finance_v3.journal_entries where organization_id = a and status = 'posted';
  perform fin3_t.ok('events: after all the replays exactly 2 entries exist in studio A (1 manual + 1 provider)', n = 2, n::text);

  e4 := finance_v3.post_event(a, 'refund_issued', 'evt:paystack:ref_123:refund', date '2026-11-17', fin3_t.simple_lines('75.00', 'KES', '1100', '1050'), v_meta);
  perform fin3_t.ok('events: a different kind may reuse the provider reference (refund of the same payment)', e4 <> e1);
  eb := finance_v3.post_event(b, 'client_payment', 'evt:paystack:ref_123', date '2026-11-16', fin3_t.simple_lines('75.00', 'USD', '1050', '1100'), v_meta);
  perform fin3_t.ok('events: the same key and provider reference in another studio is independent', eb <> e1 and (select organization_id from finance_v3.journal_entries where id = eb) = b);
  perform fin3_t.raises('events: raw duplicate (organization, provider, reference, kind) blocked by the unique index (23505)',
    format($q$insert into finance_v3.events(organization_id, kind, idempotency_key, request_hash, accounting_date, provider, provider_ref)
       values (%L,'client_payment','dup-raw',repeat('e',64),date '2026-11-16','paystack','ref_123')$q$, a), '23505');
  perform fin3_t.raises('events: provider names are restricted to lowercase identifiers (23514)',
    format($q$select finance_v3.post_event(%L,'client_payment','evt:x',date '2026-11-16',%L,'{"provider":"Pay Stack","provider_ref":"q"}')$q$, a, lines_a::text), '23514');

  -- a signed-in user (not the system) needs the kind's permission, checked inside the engine itself
  perform set_config('request.jwt.claim.sub', fin3_t.uid('sec','staff')::text, false);
  perform fin3_t.raises('events: a signed-in user without finance.verify_payment is refused by the engine (V3005)',
    format($q$select finance_v3.post_event(%L,'client_payment','evt:staff',date '2026-11-16',%L,'{}')$q$, a, fin3_t.simple_lines('5.00', 'KES', '1050', '1100')::text), 'V3005');
  perform set_config('request.jwt.claim.sub', fin3_t.uid('sec','master')::text, false);
  perform fin3_t.ok('events: a signed-in user WITH the permission can record a manual client payment (no provider)',
    finance_v3.post_event(a, 'client_payment', 'evt:manual-1', date '2026-11-16', fin3_t.simple_lines('5.00', 'KES', '1050', '1100'), '{}') is not null);
  perform fin3_t.as_super();
end $$;

-- ===================================================================================================================
-- Regression tests for the Phase 2 review fixes
-- ===================================================================================================================
do $$
declare a uuid := md5('fin3:sec:org')::uuid; b uuid := fin3_t.org_b('sec');
        e1 uuid; e2 uuid; v_lines jsonb := fin3_t.simple_lines('100.00', 'KES', '1050', '1100');
begin
  perform fin3_t.as_super();
  -- R1: provider_ref is part of the request hash
  e1 := finance_v3.post_event(a, 'client_payment', 'rv:k1', date '2026-11-18', v_lines, '{"provider":"paystack","provider_ref":"rv_A"}');
  perform fin3_t.ok('review R1: identical replay (same key, same provider reference) returns the original',
    finance_v3.post_event(a, 'client_payment', 'rv:k1', date '2026-11-18', v_lines, '{"provider":"paystack","provider_ref":"rv_A"}') = e1);
  perform fin3_t.raises('review R1: same key with a DIFFERENT provider reference is a conflict (V3021)',
    format($q$select finance_v3.post_event(%L,'client_payment','rv:k1',date '2026-11-18',%L,'{"provider":"paystack","provider_ref":"rv_B"}')$q$, a, v_lines::text), 'V3021');
  perform fin3_t.raises('review R1: same key with a DIFFERENT provider is a conflict (V3021)',
    format($q$select finance_v3.post_event(%L,'client_payment','rv:k1',date '2026-11-18',%L,'{"provider":"other","provider_ref":"rv_A"}')$q$, a, v_lines::text), 'V3021');

  -- R2: replay survives a later chart change
  perform fin3_t.as_user(fin3_t.uid('sec','master'));
  perform public.fin3_upsert_account(a, '{"code":"6998","name":"Review temp","account_type":"operating_expense"}');
  e2 := public.fin3_post_journal(a, 'rv:k2', date '2026-11-18', 'r', null, fin3_t.simple_lines('5.00', 'KES', '6998', '1010'));
  perform public.fin3_upsert_account(a, '{"code":"6998","is_active":false}');
  perform fin3_t.ok('review R2: replay of a successful post still returns the original after an account was deactivated',
    public.fin3_post_journal(a, 'rv:k2', date '2026-11-18', 'r', null, fin3_t.simple_lines('5.00', 'KES', '6998', '1010')) = e2);
  perform fin3_t.raises('review R2: a NEW post to the inactive account is still refused (V3009)',
    format($q$select public.fin3_post_journal(%L,'rv:k2b',date '2026-11-18','r',null,%L)$q$, a, fin3_t.simple_lines('5.00', 'KES', '6998', '1010')::text), 'V3009');
  perform fin3_t.as_super();

  -- R3: foreign-currency payment into the provider-neutral clearing account
  perform fin3_t.ok('review R3: payment_clearing accepts a non-base currency (USD payment in a KES studio)',
    finance_v3.post_event(a, 'client_payment', 'rv:usd', date '2026-11-18', fin3_t.simple_lines('100.00', 'USD', '1050', '1100'),
      '{"provider":"paystack","provider_ref":"rv_usd"}') is not null);
  perform fin3_t.ok('review R3: the clearing account is not restricted to a currency',
    (select currency from finance_v3.accounts where organization_id = a and code = '1050') is null);
  perform fin3_t.as_user(fin3_t.uid('sec','master'));
  perform fin3_t.raises('review R3: a mixed-currency entry still has to balance per currency (V3001)',
    format($q$select public.fin3_post_journal(%L,'rv:mixed',date '2026-11-18','m',null,%L)$q$, a,
      '[{"account_code":"1050","side":"debit","amount":"13000.00","currency":"KES"},{"account_code":"1100","side":"credit","amount":"100.00","currency":"USD"}]'), 'V3001');
  perform fin3_t.as_super();

  -- R4: overflow after conversion is a clean V3011
  perform fin3_t.as_user(fin3_t.uid('sec','master'));
  perform public.fin3_set_fx_rate(a, 'USD', 'KES', date '2026-11-19', '9999999999.0', 'manual');
  perform fin3_t.raises('review R4: an amount too large to convert raises V3011, not a raw numeric overflow',
    format($q$select public.fin3_post_journal(%L,'rv:big',date '2026-11-19','big',null,%L)$q$, a,
      fin3_t.simple_lines('999999999999999.00', 'USD', '1100', '4000')::text), 'V3011');

  -- R5: a draft blocks a base currency change with a clear message
  perform fin3_t.as_user(fin3_t.uid('sec','bmaster'));
  e1 := public.fin3_save_draft_entry(b, null, date '2026-11-19', 'd', null, fin3_t.simple_lines('1.00', 'USD'));
  perform fin3_t.raises('review R5: base currency cannot change while a draft exists (V3024, explicit message)',
    format($q$select public.fin3_set_base_currency(%L,'EUR')$q$, b), 'V3024');
  perform public.fin3_discard_draft_entry(b, e1, 'review cleanup');
  perform fin3_t.as_super();

  -- R7: currencies
  perform fin3_t.ok('review R7: ZWG, SVC and XCG are available',
    (select count(*) from finance_v3.currencies where code in ('ZWG','SVC','XCG')) = 3);

  -- R8: only the Master User may extend their own access
  perform fin3_t.as_user(fin3_t.uid('sec','master'));
  perform public.fin3_grant_permission(a, fin3_t.uid('sec','staff'), 'finance.admin');
  perform fin3_t.as_user(fin3_t.uid('sec','staff'));
  perform fin3_t.raises('review R8: a delegated finance admin cannot grant themselves finance.pay (V3005)',
    format($q$select public.fin3_grant_permission(%L,%L,'finance.pay')$q$, a, fin3_t.uid('sec','staff')), 'V3005');
  perform public.fin3_grant_permission(a, fin3_t.uid('sec','finadmin'), 'finance.collect');
  perform fin3_t.as_super();
  perform fin3_t.ok('review R8: ...but can still grant it to another staff member',
    exists (select 1 from finance_v3.user_permission_grants where organization_id = a
             and user_id = fin3_t.uid('sec','finadmin') and permission_key = 'finance.collect'));
end $$;

select fin3_t.finish('security');
