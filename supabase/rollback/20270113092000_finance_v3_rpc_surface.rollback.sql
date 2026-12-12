-- Rollback for 20270113092000_finance_v3_rpc_surface.sql. Removes the public.fin3_* RPCs and their JSON helpers.
-- Data-safe: drops functions only; no table or row is touched. Run rollbacks in reverse order (this one first).
begin;
do $$
declare r record;
begin
  for r in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname like 'fin3\_%' loop
    execute format('drop function %s', r.sig);
  end loop;
end $$;
drop function if exists finance_v3.seed_chart(uuid, text, uuid);
drop function if exists finance_v3.settings_json(finance_v3.org_settings);
drop function if exists finance_v3.account_json(finance_v3.accounts);
delete from finance_v3.schema_version where version = '20270113092000';
commit;
