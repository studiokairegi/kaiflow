-- Rollback of 20270114095000_finance_v3_migration_tools.sql. Refuses to run when it would destroy data (checked table by table); otherwise drops this migration's objects.
-- Apply rollbacks in reverse order (newest first). NOT EXECUTED in the authoring sandbox (no PostgreSQL available).
begin;

do $$
begin
  if to_regclass('finance_v3.migration_runs') is not null and exists (select 1 from finance_v3.migration_runs) then
    raise exception 'Rollback refused: finance_v3.migration_runs contains rows. Export and clear it deliberately first.' using errcode = 'V3002';
  end if;
  if to_regclass('finance_v3.migration_records') is not null and exists (select 1 from finance_v3.migration_records) then
    raise exception 'Rollback refused: finance_v3.migration_records contains rows. Export and clear it deliberately first.' using errcode = 'V3002';
  end if;
end $$;

do $$
declare r record;
begin
  for r in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where (n.nspname || '.' || p.proname) = any (array['finance_v3.legacy_import_one', 'finance_v3.legacy_validate', 'public.fin3_migration_extract_legacy_invoices', 'public.fin3_migration_import', 'public.fin3_migration_report', 'public.fin3_migration_stage', 'public.fin3_migration_start_run', 'public.fin3_migration_validate']) loop
    execute format('drop function if exists %s cascade', r.sig);
  end loop;
end $$;

drop table if exists finance_v3.migration_records cascade;
drop table if exists finance_v3.migration_runs cascade;
alter table finance_v3.receivables drop column if exists opening_paid;
update finance_v3.event_kinds set is_enabled = false where kind in ('legacy_import') and not exists (select 1 from finance_v3.events e where e.kind = event_kinds.kind);
delete from finance_v3.schema_version where version = '20270114095000';

commit;
