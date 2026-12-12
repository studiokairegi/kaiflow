-- Rolls back 20270119130000_kaistream_dashboard_phase_b.sql. Run manually (never auto-applied).
-- Removes only objects that migration created. Existing donations are kept; their link_id/channel values are discarded.
drop function if exists kaistream.dashboard_links();
drop function if exists kaistream.save_profile(jsonb);
drop function if exists kaistream.dashboard_overview(timestamptz, timestamptz, text);
drop function if exists kaistream.save_donation_link(jsonb);
drop function if exists kaistream.record_donation_channel(text, text);
alter table kaistream.donations drop constraint if exists donations_link_fk;
drop index if exists kaistream.donations_link_idx;
drop index if exists kaistream.donations_paid_idx;
drop table if exists kaistream.donation_links;
alter table kaistream.donations drop constraint if exists donations_channel_chk;
alter table kaistream.donations drop column if exists link_id;
alter table kaistream.donations drop column if exists channel;
