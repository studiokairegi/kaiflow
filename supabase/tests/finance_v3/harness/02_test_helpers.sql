-- TEST-ONLY helpers (never part of a migration). Minimal assertion framework + fixtures for Finance V3 SQL tests.
create schema if not exists fin3_t;
grant usage on schema fin3_t to public;
create table if not exists fin3_t.results (id bigserial primary key, suite text, name text, passed boolean, detail text);
grant all on fin3_t.results to public;
grant usage on all sequences in schema fin3_t to public;

create or replace function fin3_t.record(p_suite text, p_name text, p_ok boolean, p_detail text default null) returns void
language plpgsql security definer as $$
begin
  insert into fin3_t.results(suite, name, passed, detail) values (p_suite, p_name, coalesce(p_ok, false), p_detail);
  raise notice '%: % %', case when coalesce(p_ok,false) then 'PASS' else 'FAIL' end, p_name,
    case when coalesce(p_ok,false) then '' else coalesce('-- ' || p_detail, '') end;
end $$;

-- ok(name, condition)
create or replace function fin3_t.ok(p_name text, p_cond boolean, p_detail text default null) returns void
language plpgsql as $$ begin perform fin3_t.record(current_setting('fin3_t.suite', true), p_name, p_cond, p_detail); end $$;

-- raises(name, sql, expected_sqlstate): the statement must fail with exactly this SQLSTATE
create or replace function fin3_t.raises(p_name text, p_sql text, p_state text) returns void
language plpgsql as $$
declare v_state text; v_msg text;
begin
  begin
    execute p_sql;
    perform fin3_t.record(current_setting('fin3_t.suite', true), p_name, false, 'no error raised; expected ' || p_state);
    return;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  perform fin3_t.record(current_setting('fin3_t.suite', true), p_name, v_state = p_state,
    'expected ' || p_state || ' got ' || v_state || ': ' || v_msg);
end $$;

-- Deterministic ids so fixtures are repeatable
create or replace function fin3_t.uid(p_tag text, p_role text) returns uuid language sql immutable as
$$ select md5('fin3:' || p_tag || ':' || p_role)::uuid $$;

-- Acting as a signed-in user (RLS applies) / as the superuser owner
create or replace function fin3_t.as_user(p_uid uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), false);
  execute 'set role authenticated';
end $$;
create or replace function fin3_t.as_role(p_role text, p_uid uuid default null) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), false);
  execute format('set role %I', p_role);
end $$;
create or replace function fin3_t.as_super() returns void language plpgsql as $$
begin
  execute 'reset role';
  perform set_config('request.jwt.claim.sub', '', false);
end $$;

-- make_org(tag): one studio with a master, a Finance-department admin, staff, freelancer, client and a suspended master.
-- Also a second studio "<tag>_b" with its own master, used for cross-organization tests. Not initialised for Finance.
create or replace function fin3_t.make_org(p_tag text) returns uuid language plpgsql security definer as $$
declare v_org uuid := md5('fin3:' || p_tag || ':org')::uuid; v_orgb uuid := md5('fin3:' || p_tag || ':orgb')::uuid;
        v_dept uuid := md5('fin3:' || p_tag || ':dept')::uuid; r text;
begin
  foreach r in array array['master','finadmin','staff','freelancer','client','suspended','bmaster','outsider'] loop
    insert into auth.users(id, email) values (fin3_t.uid(p_tag, r), r || '.' || p_tag || '@example.test') on conflict do nothing;
  end loop;
  insert into public.studio_organizations(id, name, slug, created_by) values
    (v_org, 'Studio ' || p_tag, 'studio-' || replace(p_tag,'_','-'), fin3_t.uid(p_tag, 'master')),
    (v_orgb, 'Other ' || p_tag, 'other-' || replace(p_tag,'_','-'), fin3_t.uid(p_tag, 'bmaster')) on conflict do nothing;
  insert into public.studio_memberships(organization_id, user_id, role, status, display_name) values
    (v_org, fin3_t.uid(p_tag, 'master'), 'master_user', 'active', 'Master'),
    (v_org, fin3_t.uid(p_tag, 'finadmin'), 'department_admin', 'active', 'Finance Admin'),
    (v_org, fin3_t.uid(p_tag, 'staff'), 'staff', 'active', 'Staff'),
    (v_org, fin3_t.uid(p_tag, 'freelancer'), 'freelancer', 'active', 'Freelancer'),
    (v_org, fin3_t.uid(p_tag, 'client'), 'client', 'active', 'Client'),
    (v_org, fin3_t.uid(p_tag, 'suspended'), 'staff', 'suspended', 'Suspended'),
    (v_orgb, fin3_t.uid(p_tag, 'bmaster'), 'master_user', 'active', 'B Master') on conflict do nothing;
  insert into public.studio_departments(id, organization_id, name, created_by) values (v_dept, v_org, 'Finance', fin3_t.uid(p_tag, 'master')) on conflict do nothing;
  insert into public.studio_department_memberships(organization_id, department_id, user_id, department_role)
    values (v_org, v_dept, fin3_t.uid(p_tag, 'finadmin'), 'admin') on conflict do nothing;
  insert into public.studio_data_owners(user_id, organization_id) values
    (fin3_t.uid(p_tag, 'master'), v_org), (fin3_t.uid(p_tag, 'bmaster'), v_orgb) on conflict do nothing;
  insert into public.projects(id, user_id) values
    (md5('fin3:' || p_tag || ':proj')::uuid, fin3_t.uid(p_tag, 'master')),
    (md5('fin3:' || p_tag || ':projb')::uuid, fin3_t.uid(p_tag, 'bmaster')) on conflict do nothing;
  return v_org;
end $$;
create or replace function fin3_t.org_b(p_tag text) returns uuid language sql immutable as $$ select md5('fin3:' || p_tag || ':orgb')::uuid $$;
create or replace function fin3_t.proj(p_tag text) returns uuid language sql immutable as $$ select md5('fin3:' || p_tag || ':proj')::uuid $$;
create or replace function fin3_t.projb(p_tag text) returns uuid language sql immutable as $$ select md5('fin3:' || p_tag || ':projb')::uuid $$;

-- Convenience: a two-line journal as jsonb ("Dr 1010 / Cr 4000")
create or replace function fin3_t.simple_lines(p_amount text, p_ccy text, p_dr text default '1010', p_cr text default '4000') returns jsonb
language sql immutable as $$
  select jsonb_build_array(
    jsonb_build_object('account_code', p_dr, 'side', 'debit',  'amount', p_amount, 'currency', p_ccy),
    jsonb_build_object('account_code', p_cr, 'side', 'credit', 'amount', p_amount, 'currency', p_ccy)) $$;

create or replace function fin3_t.finish(p_suite text) returns void language plpgsql as $$
declare v_fail int; v_pass int;
begin
  select count(*) filter (where not passed), count(*) filter (where passed) into v_fail, v_pass from fin3_t.results where suite = p_suite;
  raise notice 'SUMMARY %: % passed, % failed', p_suite, v_pass, v_fail;
  if v_fail > 0 then raise exception 'SUITE % FAILED (% failures)', p_suite, v_fail; end if;
end $$;

-- Volatile wrapper so a test can read an entry created earlier in the same statement (fin3_get_entry is STABLE).
create or replace function fin3_t.g(p_org uuid, p_entry uuid) returns jsonb language plpgsql volatile as $$
begin return public.fin3_get_entry(p_org, p_entry); end $$;
