-- Kair Chat feed, hide/replay (hidden text never returns), overlay status and the message threshold.
-- Run with: supabase test db   (needs the local stack: supabase start). NOT YET EXECUTED: see docs/PHASE_F.md.
begin;
select plan(52);
insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', 'a0000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'owner@test.local'),
  ('00000000-0000-0000-0000-000000000000', 'a0000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'other@test.local');
update kaistream.creators set owner_user_id = 'a0000000-0000-4000-8000-000000000001' where slug = 'studiokairegi';
insert into kaistream.donation_events (creator_id, type, source, external_id, payload)
select c.id, v.t, v.src, v.ext, v.p::jsonb from kaistream.creators c, (values
  ('donation.succeeded', 'paystack', null,  '{"name":"Amina","amount_minor":50000,"currency":"KES","message":"Great stream","source":"paystack","effect":"confetti"}'),
  ('donation.succeeded', 'paystack', null,  '{"name":"Quiet","amount_minor":10000,"currency":"KES","message":"","source":"paystack"}'),
  ('youtube.superchat',  'youtube',  'yt1', '{"name":"Viewer","message":"Hello chat","display":"$5.00","kind":"superchat","source":"youtube"}'),
  ('alert.test',         'system',   null,  '{"name":"Test Donor","amount_minor":150000,"currency":"KES","message":"This is a test alert!","test":true}'),
  ('donation.refunded',  'paystack', null,  '{"amount_minor":50000,"currency":"KES"}'),
  ('donation.succeeded', 'paystack', null,  '{"name":"Odd","amount_minor":"abc","currency":"KES","message":"weird amount","source":"paystack"}')
) as v(t, src, ext, p);

do $$ begin perform set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000001","role":"authenticated"}', true); perform set_config('request.jwt.claim.sub', 'a0000000-0000-4000-8000-000000000001', true); end $$; set local role authenticated;

-- ===== the feed =====
select is(jsonb_array_length(kaistream.kair_chat_feed()), 3, 'by default only paid events that carry a message appear (test alerts, refunds and empty messages are excluded)');
select is(kaistream.kair_chat_feed() -> 0 ->> 'message', 'weird amount', 'newest first');
select is(jsonb_array_length(kaistream.kair_chat_feed(50, null, null, false)), 4, 'including events without a message when asked');
select is(jsonb_array_length(kaistream.kair_chat_feed(50, null, 'youtube')), 1, 'filter by source: YouTube');
select is(jsonb_array_length(kaistream.kair_chat_feed(50, null, 'paystack')), 2, 'filter by source: donations');
select throws_ok($$select kaistream.kair_chat_feed(50, null, 'bogus')$$, 'P0001', 'invalid source', 'an unknown source is rejected');
select is(jsonb_array_length(kaistream.kair_chat_feed(1)), 1, 'the page size is respected');
select is(jsonb_array_length(kaistream.kair_chat_feed(50, (kaistream.kair_chat_feed() -> 0 ->> 'id')::bigint)), 2, 'keyset paging: before the newest id leaves the other two');
select is(kaistream.kair_chat_feed() -> 2 ->> 'amount_minor', '50000', 'a donation shows its amount');
select is(jsonb_typeof(kaistream.kair_chat_feed() -> 0 -> 'amount_minor'), 'null', 'a non-numeric amount in a payload becomes null instead of breaking the feed');
select is(jsonb_typeof(kaistream.kair_chat_feed() -> 1 -> 'amount_minor'), 'null', 'a YouTube message has no amount (it has a display string)');
select is(kaistream.kair_chat_feed() -> 1 ->> 'display', '$5.00', 'the YouTube display amount is passed through');
select is(kaistream.kair_chat_feed() -> 2 ->> 'hidden', 'false', 'messages start visible');

-- ===== hiding =====
select lives_ok($$select kaistream.kair_chat_set_hidden((select id from kaistream.donation_events where payload ->> 'message' = 'Great stream'), true)$$, 'hide a message');
select is(kaistream.kair_chat_feed() -> 2 ->> 'hidden', 'true', 'the feed reports it hidden');
select lives_ok($$select kaistream.kair_chat_set_hidden((select id from kaistream.donation_events where payload ->> 'message' = 'Great stream'), true)$$, 'hiding twice is harmless (idempotent)');
select throws_ok($$select kaistream.kair_chat_set_hidden((select id from kaistream.donation_events where type = 'alert.test' limit 1), true)$$, 'P0001', 'message not found', 'a test alert cannot be moderated');
select throws_ok($$select kaistream.kair_chat_set_hidden((select id from kaistream.donation_events where type = 'donation.refunded'), true)$$, 'P0001', 'message not found', 'a refund event cannot be moderated');
select throws_ok($$select kaistream.kair_chat_set_hidden(999999999, true)$$, 'P0001', 'message not found', 'an unknown id is refused');

-- ===== replay: a hidden message never regains its text =====
select is(kaistream.replay_event((select id from kaistream.donation_events where payload ->> 'message' = 'Hello chat')), true, 'replay a visible message');
select is((select payload ->> 'message' || '|' || (payload ->> 'replay') || '|' || (payload ->> 'test') from kaistream.donation_events order by id desc limit 1), 'Hello chat|true|true', 'the replay carries the text and is flagged as a replay/test so it is not counted as money');
select is((select type || '|' || source from kaistream.donation_events order by id desc limit 1), 'alert.test|system', 'a replay is an alert.test system event (never a second donation.succeeded)');
select is(kaistream.replay_event((select id from kaistream.donation_events where payload ->> 'message' = 'Great stream')), true, 'replay a HIDDEN message');
select is((select payload -> 'message' from kaistream.donation_events order by id desc limit 1), 'null'::jsonb, 'its text is removed from the replay');
select is((select payload ->> 'name' || '|' || (payload ->> 'amount_minor') from kaistream.donation_events order by id desc limit 1), 'Amina|50000', 'but the alert and the amount still show (the money is real)');
select is(kaistream.replay_event(999999999), false, 'replaying an unknown id does nothing');
select is(kaistream.replay_event((select id from kaistream.donation_events where type = 'alert.test' and payload ->> 'name' = 'Test Donor')), false, 'only paid messages can be replayed');
select lives_ok($$select kaistream.kair_chat_set_hidden((select id from kaistream.donation_events where payload ->> 'message' = 'Great stream'), false)$$, 'show the text again');
select is(kaistream.kair_chat_feed() -> 2 ->> 'hidden', 'false', 'visible again');

-- ===== replay_last_alert (the redefined function): no leak of hidden text =====
select is(kaistream.replay_last_alert(), true, 'replay the last alert');
select is((select payload ->> 'message' from kaistream.donation_events order by id desc limit 1), 'weird amount', 'a visible last alert replays with its text');
select lives_ok($$select kaistream.kair_chat_set_hidden((select id from kaistream.donation_events where payload ->> 'message' = 'weird amount' and type = 'donation.succeeded'), true)$$, 'hide the most recent paid message');
select is(kaistream.replay_last_alert(), true, 'replay the last alert again');
select is((select payload -> 'message' from kaistream.donation_events order by id desc limit 1), 'null'::jsonb, 'Replay last can no longer leak a hidden message');

-- ===== overlay status: four distinct states =====
select is(kaistream.overlay_status() ->> 'url_generated', 'false', 'before a link is generated');
select matches(kaistream.rotate_overlay_token(), '^[0-9a-f]{48}$', 'generate the link');
select is(kaistream.overlay_status() ->> 'url_generated', 'true', 'link generated');
select is(jsonb_typeof(kaistream.overlay_status() -> 'last_seen'), 'null', 'the browser source has not connected yet');
select is(jsonb_typeof(kaistream.overlay_status() -> 'last_event_at'), 'null', 'and no events were delivered');
reset role;
update kaistream.creators set overlay_last_seen = now();
set local role service_role;
select lives_ok($$select kaistream.touch_overlay_event((select id from kaistream.creators))$$, 'the overlay feed reports a delivery');
do $$ begin perform set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000001","role":"authenticated"}', true); perform set_config('request.jwt.claim.sub', 'a0000000-0000-4000-8000-000000000001', true); end $$; set local role authenticated;
select is(jsonb_typeof(kaistream.overlay_status() -> 'last_seen'), 'string', 'connected');
select is(jsonb_typeof(kaistream.overlay_status() -> 'last_event_at'), 'string', 'receiving events');

-- ===== message threshold setting =====
select lives_ok($$select kaistream.save_alert_style('{"message_min_minor":50000,"accent":"#abcdef"}')$$, 'set a message threshold');
select is((select alert_settings ->> 'message_min_minor' from kaistream.creators), '50000', 'stored');
select lives_ok($$select kaistream.save_alert_style('{"duration_ms":8000}')$$, 'a later save that omits it');
select is((select alert_settings ->> 'message_min_minor' || '|' || (alert_settings ->> 'accent') from kaistream.creators), '50000|#abcdef', 'keeps the threshold and the other settings');
select lives_ok($$select kaistream.save_alert_style('{"message_min_minor":-1}')$$, 'a negative threshold');
select is((select alert_settings ->> 'message_min_minor' from kaistream.creators), '0', 'is clamped to 0');
select throws_ok($$select kaistream.save_alert_style('{"message_min_minor":"lots"}')$$, 'P0001', 'setting message_min_minor must be a number', 'a non-numeric threshold is rejected');

-- ===== not the owner =====
do $$ begin perform set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000002","role":"authenticated"}', true); perform set_config('request.jwt.claim.sub', 'a0000000-0000-4000-8000-000000000002', true); end $$; set local role authenticated;
select throws_ok($$select kaistream.kair_chat_set_hidden(1, true)$$, 'P0001', 'not a creator', 'a non-owner cannot hide messages');
select throws_ok($$select kaistream.replay_event(1)$$, 'P0001', 'not a creator', 'a non-owner cannot replay messages');
select throws_ok($$select kaistream.replay_last_alert()$$, 'P0001', 'not a creator', 'a non-owner cannot replay the last alert');

select * from finish();
rollback;
