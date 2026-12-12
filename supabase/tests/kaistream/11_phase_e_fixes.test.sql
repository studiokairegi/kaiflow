-- Phase E audit fixes: delivery without skipped events (E-1), donation bursts (E-2), baseline precision (E-6), extension search without emails (E-5).
-- Run with: supabase test db
begin;
select plan(21);
insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', 'a0000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'owner@test.local');
update kaistream.creators set owner_user_id = 'a0000000-0000-4000-8000-000000000001' where slug = 'studiokairegi';
insert into kaistream.extension_pairings (code_hash, creator_id, expires_at) select repeat('a', 64), id, now() + interval '5 minutes' from kaistream.creators;
select kaistream.ext_pair(repeat('a', 64), repeat('b', 64), 'Test');

-- ===== E-1: an event is not delivered until it is more than 5 s old, so the cursor cannot pass an open transaction =====
insert into kaistream.notification_events (creator_id, kind, ref_id, dedupe_key, payload, created_at)
select id, 'supporter_message', 'new', 'msg:new', '{"name":"Fresh","preview":"just now","conversation_id":"c0c0c0c0-0000-4000-8000-0000000000aa"}', now() from kaistream.creators;
select is(jsonb_array_length(kaistream.ext_poll(repeat('b', 64)) -> 'events'), 0, 'an event younger than 5 s is held back');
select is((kaistream.ext_poll(repeat('b', 64)) ->> 'cursor')::bigint, 0::bigint, 'and the cursor does not move past it');
update kaistream.notification_events set created_at = now() - interval '6 seconds' where dedupe_key = 'msg:new';
select is(jsonb_array_length(kaistream.ext_poll(repeat('b', 64)) -> 'events'), 1, 'once it is older than 5 s it is delivered');
select is((kaistream.ext_poll(repeat('b', 64)) ->> 'cursor')::bigint, (select max(id) from kaistream.notification_events), 'the cursor moves to it');
-- the real race: a LOWER id that became visible late is still delivered, because a younger-than-5 s event is never delivered first
insert into kaistream.notification_events (creator_id, kind, ref_id, dedupe_key, payload, created_at)
select id, 'supporter_message', 'late', 'msg:late', '{"name":"LowerIdLate","preview":"x","conversation_id":"c0c0c0c0-0000-4000-8000-0000000000aa"}', now() from kaistream.creators;   -- gets the lower id, still "open" (young)
insert into kaistream.notification_events (creator_id, kind, ref_id, dedupe_key, payload, created_at)
select id, 'supporter_message', 'early', 'msg:early', '{"name":"HigherIdEarly","preview":"y","conversation_id":"c0c0c0c0-0000-4000-8000-0000000000aa"}', now() from kaistream.creators;
select is(jsonb_array_length(kaistream.ext_poll(repeat('b', 64), (select max(id) from kaistream.notification_events where dedupe_key = 'msg:new')) -> 'events'), 0, 'neither young event is delivered, so the higher id cannot overtake the lower one');
update kaistream.notification_events set created_at = now() - interval '7 seconds' where dedupe_key in ('msg:late', 'msg:early');
select is((select string_agg(x ->> 'name', ',' order by (x ->> 'id')::bigint) from jsonb_array_elements(kaistream.ext_poll(repeat('b', 64), (select max(id) from kaistream.notification_events where dedupe_key = 'msg:new')) -> 'events') x), 'LowerIdLate,HigherIdEarly', 'once both have aged, both arrive, in id order');
select lives_ok($$select kaistream.ext_ack(repeat('b', 64), (select max(id) from kaistream.notification_events))$$, 'acknowledge');
select is(jsonb_array_length(kaistream.ext_poll(repeat('b', 64)) -> 'events'), 0, 'acknowledged events do not come back');

-- ===== E-2 / E-6: donation bursts and baseline precision =====
insert into kaistream.donations (creator_id, reference, amount_minor, currency, donor_name, donor_email, status, paid_at)
select c.id, 'bulk' || g, 1000, 'KES', 'D' || lpad(g::text, 2, '0'), 'd' || g || '@x.com', 'succeeded', '2026-11-24 07:00:00+00'::timestamptz + (g || ' minutes')::interval from kaistream.creators c, generate_series(1, 25) g;
select is(jsonb_array_length(kaistream.ext_poll(repeat('b', 64), null, '2026-11-24 06:30:00+00') -> 'donations'), 20, 'a burst announces 20 at a time');
select is(kaistream.ext_poll(repeat('b', 64), null, '2026-11-24 06:30:00+00') -> 'donations' -> 19 ->> 'name', 'D20', 'the 20 are the oldest, in order');
select is((kaistream.ext_poll(repeat('b', 64), null, '2026-11-24 06:30:00+00') ->> 'latest_paid_at')::timestamptz, '2026-11-24 07:20:00+00'::timestamptz, 'the baseline moves only to the last donation announced, not to the newest');
select is((select string_agg(x ->> 'name', ',' order by x ->> 'paid_at') from jsonb_array_elements(kaistream.ext_poll(repeat('b', 64), null, '2026-11-24 07:20:00+00') -> 'donations') x), 'D21,D22,D23,D24,D25', 'the next poll delivers the remaining five');
select is((kaistream.ext_poll(repeat('b', 64), null, '2026-11-24 07:20:00+00') ->> 'latest_paid_at')::timestamptz, '2026-11-24 07:25:00+00'::timestamptz, 'and then the baseline reaches the newest donation');
insert into kaistream.donations (creator_id, reference, amount_minor, currency, donor_name, donor_email, status, paid_at)
select id, 'micro', 5000, 'KES', 'Micro', 'm@x.com', 'succeeded', '2026-11-25 06:00:00.123456+00' from kaistream.creators;
select is(jsonb_array_length(kaistream.ext_poll(repeat('b', 64), null, '2026-11-25T06:00:00.123Z') -> 'donations'), 0, 'a baseline truncated to milliseconds does not return the same donation again');
select is(jsonb_array_length(kaistream.ext_poll(repeat('b', 64), null, '2026-11-25T06:00:00.122Z') -> 'donations'), 1, 'a donation in a LATER millisecond is still returned');

-- ===== E-5: the extension's search cannot be used to find an email address =====
insert into kaistream.supporters (creator_id, email_normalized, display_name) select id, 'secret.person@example.com', 'Pat' from kaistream.creators;
insert into kaistream.conversations (creator_id, supporter_id, last_message_at, last_preview) select s.creator_id, s.id, now(), 'thanks for the stream' from kaistream.supporters s;
select is(kaistream._ext_list_conversations((select id from kaistream.creators), 'secret.per'), '[]'::jsonb, 'searching an email fragment finds nothing in the extension');
select is(kaistream._ext_list_conversations((select id from kaistream.creators), 'pat') -> 0 ->> 'name', 'Pat', 'name search still works');
select is(kaistream._ext_list_conversations((select id from kaistream.creators), 'thanks for') -> 0 ->> 'name', 'Pat', 'last-message search still works');
select is(position('email' in kaistream._ext_list_conversations((select id from kaistream.creators))::text) + position('supporter_id' in kaistream._ext_list_conversations((select id from kaistream.creators))::text), 0, 'the result carries no email and no supporter id');
select is(kaistream._creator_list_conversations((select id from kaistream.creators), 'secret.per') -> 0 ->> 'name', 'Pat', 'the OWNER dashboard search by email is unchanged');
select is(array[has_function_privilege('anon', 'kaistream._ext_list_conversations(uuid,text,integer)', 'execute'), has_function_privilege('authenticated', 'kaistream._ext_list_conversations(uuid,text,integer)', 'execute'), has_function_privilege('service_role', 'kaistream._ext_list_conversations(uuid,text,integer)', 'execute')], array[false, false, true], 'only the service role can run it');
select * from finish();
rollback;
