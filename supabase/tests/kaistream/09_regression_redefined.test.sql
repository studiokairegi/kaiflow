-- Regression: the redefined owner functions behave exactly as before; hardening invariants of every function.
-- Run with: supabase test db   (needs the local stack: supabase start). NOT YET EXECUTED: see docs/PHASE_F.md.
begin;
select plan(20);
insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', 'a0000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'owner@test.local'),
  ('00000000-0000-0000-0000-000000000000', 'a0000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'other@test.local');
update kaistream.creators set owner_user_id = 'a0000000-0000-4000-8000-000000000001' where slug = 'studiokairegi';
-- owner identity for owner functions called as the migration role (they are SECURITY DEFINER and read auth.uid() from these settings)
do $$ begin perform set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000001","role":"authenticated"}', true); perform set_config('request.jwt.claim.sub', 'a0000000-0000-4000-8000-000000000001', true); end $$;
insert into kaistream.donations (creator_id, reference, amount_minor, currency, donor_name, donor_email, status, paid_at, fee_minor, channel)
select c.id, v.ref, v.amt, 'KES', v.nm, v.nm || '@example.com', 'succeeded', now(), 100, 'card' from kaistream.creators c, (values ('kd_r_1', 50000, 'Amina'), ('kd_r_2', 20000, 'Bob')) as v(ref, amt, nm);
insert into kaistream.supporters (creator_id, email_normalized, display_name) select id, 'amina@example.com', 'Amina' from kaistream.creators;
insert into kaistream.conversations (creator_id, supporter_id, last_message_at, last_preview, creator_unread) select s.creator_id, s.id, now(), 'hello', 1 from kaistream.supporters s;
insert into kaistream.messages (conversation_id, sender, body) select id, 'supporter', 'hello' from kaistream.conversations;

-- ===== the seven wrapped owner functions behave exactly like their creator-scoped internals =====
select is(kaistream.dashboard_overview(null, null, 'UTC'), kaistream._dashboard_overview(kaistream.my_creator_id(), null, null, 'UTC'), 'dashboard_overview == _dashboard_overview');
select is(kaistream.dashboard_links(), kaistream._dashboard_links(kaistream.my_creator_id()), 'dashboard_links == _dashboard_links');
select is(kaistream.creator_unread_total(), kaistream._creator_unread_total(kaistream.my_creator_id()), 'creator_unread_total == _creator_unread_total');
select is(kaistream.creator_list_conversations('amina', 10), kaistream._creator_list_conversations(kaistream.my_creator_id(), 'amina', 10), 'creator_list_conversations == _creator_list_conversations');
select is(kaistream.creator_get_conversation((select id from kaistream.conversations)), kaistream._creator_get_conversation(kaistream.my_creator_id(), (select id from kaistream.conversations)), 'creator_get_conversation == _creator_get_conversation');
select is(kaistream.creator_send_message((select id from kaistream.conversations), 'via wrapper', 'w1') ->> 'status', 'ok', 'the send wrapper works');
select is(kaistream._creator_send_message(kaistream.my_creator_id(), (select id from kaistream.conversations), 'via internal', 'w2') ->> 'status', 'ok', 'the internal send works');
select is((select count(*) from kaistream.messages where sender = 'creator')::int, 2, 'both stored a creator message');
select is((select supporter_unread from kaistream.conversations), 2, 'and both bumped the supporter unread counter');
select lives_ok($$select kaistream.creator_mark_read((select id from kaistream.conversations), true)$$, 'the mark-read wrapper works');
select is((select creator_unread from kaistream.conversations), 1, 'marked unread');
select lives_ok($$select kaistream._creator_mark_read(kaistream.my_creator_id(), (select id from kaistream.conversations), false)$$, 'the internal mark-read works');
select is((select creator_unread from kaistream.conversations), 0, 'marked read');

-- ===== signatures, volatility and hardening of the redefined functions =====
select is((select array_agg(proname || ':' || provolatile::text order by proname) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'kaistream' and proname in ('creator_get_conversation', 'creator_list_conversations', 'creator_mark_read', 'creator_send_message', 'creator_unread_total', 'dashboard_links', 'dashboard_overview')),
  array['creator_get_conversation:s', 'creator_list_conversations:s', 'creator_mark_read:v', 'creator_send_message:v', 'creator_unread_total:s', 'dashboard_links:s', 'dashboard_overview:s'], 'the wrappers keep their original volatility (reads are stable, writes are volatile)');
select is((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'kaistream' and p.prosecdef and not (coalesce(p.proconfig::text, '') like '%search_path=%pg_temp%'))::int, 0, 'every SECURITY DEFINER function pins its search_path and ends it with pg_temp');
select is((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'kaistream' and p.prosecdef and p.proowner <> (select oid from pg_roles where rolname = 'postgres'))::int, 0, 'every SECURITY DEFINER function is owned by postgres (the role the privilege model assumes)');

-- ===== redefined: save_alert_style on a fresh database keeps every default and adds nothing unexpected =====
select lives_ok($$select kaistream.save_alert_style('{}')$$, 'saving an empty style on a fresh database');
select is((select array_agg(k order by k collate "C") from kaistream.creators, jsonb_object_keys(alert_settings) k),
  array['accent', 'blocked_words', 'duration_ms', 'fireworks_min_minor', 'message_min_minor', 'min_amount_minor', 'paused', 'position', 'show_message', 'show_youtube', 'skip_nonce', 'sound', 'tier2_min_minor', 'tier3_min_minor', 'tts', 'tts_min_minor', 'volume'], 'exactly the 17 expected settings');
select is((select alert_settings ->> 'duration_ms' || '|' || (alert_settings ->> 'accent') || '|' || (alert_settings ->> 'show_message') || '|' || (alert_settings ->> 'position') || '|' || (alert_settings ->> 'volume') || '|' || (alert_settings ->> 'tts') || '|' || (alert_settings ->> 'tts_min_minor') || '|' || (alert_settings ->> 'tier2_min_minor') || '|' || (alert_settings ->> 'tier3_min_minor') || '|' || (alert_settings ->> 'fireworks_min_minor') || '|' || (alert_settings ->> 'message_min_minor') || '|' || (alert_settings ->> 'paused') || '|' || (alert_settings ->> 'skip_nonce') from kaistream.creators),
  '7000|#ff5a8a|true|top-center|0.7|false|50000|100000|500000|100000|0|false|0', 'the original defaults survive the redefinitions unchanged');
select is((select alert_settings -> 'blocked_words' from kaistream.creators), '[]'::jsonb, 'no blocked words by default');

select * from finish();
rollback;
