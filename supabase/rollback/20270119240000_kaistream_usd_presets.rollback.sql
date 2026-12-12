-- Rollback for 20270119240000_kaistream_usd_presets.sql. Donations stay (amount_minor/currency are untouched); only the USD presentation columns,
-- the quotes and the FX snapshots are removed.
drop function if exists kaistream.donation_quote_claim(uuid);
drop function if exists kaistream.donation_quote_create(bigint);
drop function if exists kaistream.fx_snapshot_save(numeric, date, timestamptz);
alter table kaistream.donations drop constraint if exists donations_usd_all_or_none;
alter table kaistream.donations drop column if exists fx_quote_id, drop column if exists fx_rate, drop column if exists usd_minor;
drop table if exists kaistream.donation_quotes;
drop table if exists kaistream.fx_snapshots;
