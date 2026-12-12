-- Rolls back 20270119150000_kaistream_push_notifications.sql. Run manually. Removes push subscriptions and preferences; messages are untouched.
drop function if exists kaistream.record_push_result(uuid, text);
drop function if exists kaistream.finish_push_event(bigint, text);
drop function if exists kaistream.claim_push_events(integer);
drop function if exists kaistream.save_notify_prefs(jsonb);
drop function if exists kaistream.creator_push_status(text);
drop function if exists kaistream.delete_push_subscription(text);
drop function if exists kaistream.save_push_subscription(jsonb);
drop table if exists kaistream.push_subscriptions;
alter table kaistream.creators drop constraint if exists creators_notify_prefs_chk;
alter table kaistream.creators drop column if exists notify_prefs;
drop index if exists kaistream.notification_events_push_idx;
alter table kaistream.notification_events drop column if exists push_claimed_at;
alter table kaistream.notification_events drop column if exists push_attempts;
alter table kaistream.notification_events drop column if exists push_state;
