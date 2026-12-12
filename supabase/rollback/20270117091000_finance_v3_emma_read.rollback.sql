-- Rollback of 20270117091000_finance_v3_emma_read.sql. Removes Emma's finance read function only; no data is touched.
-- Apply rollbacks newest first (this one before 20270117090000).
begin;
drop function if exists public.intel_agent_finance_read(uuid, bigint, text, jsonb);
delete from finance_v3.schema_version where version = '20270117091000';
commit;
