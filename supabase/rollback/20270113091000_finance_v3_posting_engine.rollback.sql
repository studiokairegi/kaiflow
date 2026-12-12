-- Rollback for 20270113091000_finance_v3_posting_engine.sql. Removes the posting engine AND the database-enforced
-- ledger invariants (immutability, balancing, append-only). Therefore it REFUSES to run once any entry has been posted:
-- a live ledger must never be left without its protections. Roll back migration 3 first.
begin;
do $$
begin
  if exists (select 1 from finance_v3.journal_entries where status = 'posted')
     or exists (select 1 from finance_v3.events) then
    raise exception 'Refusing to remove ledger protections: posted entries or events exist. Restore from backup instead.';
  end if;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'fin3\_%') then
    raise exception 'Roll back 20270113092000 (public.fin3_* RPCs) first.';
  end if;
end $$;

drop trigger if exists tg_guard_accounts on finance_v3.accounts;
drop trigger if exists tg_guard_org_settings on finance_v3.org_settings;
drop trigger if exists tg_guard_entries on finance_v3.journal_entries;
drop trigger if exists tg_guard_lines on finance_v3.journal_lines;
drop trigger if exists tg_append_only on finance_v3.events;
drop trigger if exists tg_append_only on finance_v3.fx_rates;
drop trigger if exists tg_append_only on finance_v3.audit_log;
drop trigger if exists tg_no_truncate on finance_v3.journal_entries;
drop trigger if exists tg_no_truncate on finance_v3.journal_lines;
drop trigger if exists tg_no_truncate on finance_v3.events;
drop trigger if exists tg_no_truncate on finance_v3.fx_rates;
drop trigger if exists tg_no_truncate on finance_v3.audit_log;
drop trigger if exists tg_check_integrity_entries on finance_v3.journal_entries;
drop trigger if exists tg_check_integrity_lines on finance_v3.journal_lines;

drop function if exists finance_v3.reverse_entry(uuid, uuid, text, text, date);
drop function if exists finance_v3.post_event(uuid, text, text, date, jsonb, jsonb);
drop function if exists finance_v3.finalize_entry(uuid, uuid, uuid);
drop function if exists finance_v3.authorize_event_kind(uuid, text, boolean);
drop function if exists finance_v3.tg_check_entry_integrity();
drop function if exists finance_v3.assert_entry_integrity(uuid);
drop function if exists finance_v3.tg_no_truncate();
drop function if exists finance_v3.tg_append_only();
drop function if exists finance_v3.tg_guard_lines();
drop function if exists finance_v3.tg_guard_entries();
drop function if exists finance_v3.tg_guard_org_settings();
drop function if exists finance_v3.tg_guard_accounts();
drop function if exists finance_v3.normalize_lines(uuid, jsonb, integer);
drop function if exists finance_v3.resolve_fx(uuid, text, text, date, integer);
drop function if exists finance_v3.lock_org(uuid);
drop function if exists finance_v3.assert_org_ready(uuid);
drop function if exists finance_v3.project_in_org(uuid, uuid);
drop function if exists finance_v3.write_audit(uuid, uuid, text, text, text, jsonb, jsonb, text);
delete from finance_v3.schema_version where version = '20270113091000';
commit;
