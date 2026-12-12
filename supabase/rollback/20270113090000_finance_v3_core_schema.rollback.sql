-- Rollback for 20270113090000_finance_v3_core_schema.sql. Drops the whole finance_v3 schema.
-- Safety rules (this script never silently destroys financial data):
--   * refuses if ANY journal entry, journal line, event or FX rate exists;
--   * refuses if organizations have been initialised (org_settings / chart of accounts / audit rows exist) unless the
--     operator explicitly confirms that only SETUP data will be discarded:  SET finance_v3.rollback_discard_setup = 'yes';
--   * refuses while migrations 2 or 3 are still applied.
-- No Finance V2 / legacy table is touched.
begin;
do $$
begin
  if exists (select 1 from finance_v3.journal_entries) or exists (select 1 from finance_v3.journal_lines)
     or exists (select 1 from finance_v3.events) or exists (select 1 from finance_v3.fx_rates) then
    raise exception 'Refusing to drop finance_v3: ledger data exists. Export and restore from backup instead.';
  end if;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public' and p.proname like 'fin3\_%')
     or exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                 where n.nspname = 'finance_v3' and p.proname = 'post_event') then
    raise exception 'Roll back 20270113092000 and 20270113091000 first.';
  end if;
  if (exists (select 1 from finance_v3.org_settings) or exists (select 1 from finance_v3.accounts)
      or exists (select 1 from finance_v3.audit_log) or exists (select 1 from finance_v3.user_permission_grants))
     and coalesce(current_setting('finance_v3.rollback_discard_setup', true), '') <> 'yes' then
    raise exception 'finance_v3 holds setup data (settings, accounts, grants or audit rows). To discard it run: SET finance_v3.rollback_discard_setup = ''yes'';';
  end if;
end $$;
drop schema finance_v3 cascade;
commit;
