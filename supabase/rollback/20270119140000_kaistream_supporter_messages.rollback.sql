-- Rolls back 20270119140000_kaistream_supporter_messages.sql. Run manually. DESTRUCTIVE for messaging data only:
-- all conversations, messages, supporter sessions and notification events are deleted. Donations are not touched.
drop function if exists kaistream.creator_unread_total();
drop function if exists kaistream.creator_set_blocked(uuid, boolean);
drop function if exists kaistream.creator_set_conversation_status(uuid, text);
drop function if exists kaistream.creator_send_message(uuid, text, text);
drop function if exists kaistream.creator_mark_read(uuid, boolean);
drop function if exists kaistream.creator_get_conversation(uuid, bigint, integer);
drop function if exists kaistream.creator_list_conversations(text, integer);
drop function if exists kaistream.supporter_logout(text);
drop function if exists kaistream.supporter_messages(text, bigint, bigint, integer);
drop function if exists kaistream.supporter_post_message(text, text, text);
drop function if exists kaistream.supporter_context(text);
drop function if exists kaistream.claim_conversation(text, text, integer);
drop table if exists kaistream.notification_events;
drop table if exists kaistream.messages;
drop table if exists kaistream.conversation_claims;
drop table if exists kaistream.supporter_sessions;
drop table if exists kaistream.conversations;
drop table if exists kaistream.supporters;
