-- Rollback of 20270119180000_kaistream_link_amounts_no_null.sql: removes the constraint.
-- (The NULL elements the migration cleaned out were invalid data and are not restored.)
alter table kaistream.donation_links drop constraint if exists donation_links_suggested_no_null_chk;
