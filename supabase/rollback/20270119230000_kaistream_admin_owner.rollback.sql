-- Rollback for 20270119230000_kaistream_admin_owner.sql. Does not unlink an owner that was already claimed.
drop function if exists kaistream.claim_owner();
