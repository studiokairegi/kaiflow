-- Phase D audit fixes: refunded donations in Kair Chat (D-7), replay outcome (D-8), tier ordering (D-9).
-- Run with: supabase test db
begin;
select plan(16);
insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', 'a0000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'owner@test.local');
update kaistream.creators set owner_user_id = 'a0000000-0000-4000-8000-000000000001' where slug = 'studiokairegi';

insert into kaistream.donations (creator_id, reference, amount_minor, currency, donor_name, donor_email, message, status, refunded_minor)
select c.id, v.ref, v.amt, 'KES', v.nm, v.nm || '@test.local', 'msg ' || v.nm, v.st, v.rf
from kaistream.creators c, (values ('r-ok', 50000, 'Okay', 'succeeded', 0), ('r-part', 50000, 'Part', 'succeeded', 20000), ('r-full', 50000, 'Full', 'refunded', 50000)) v(ref, amt, nm, st, rf);
-- events in this order: Okay (oldest), Part, Full (newest)
insert into kaistream.donation_events (creator_id, donation_id, type, source, payload)
select d.creator_id, d.id, 'donation.succeeded', 'paystack',
       jsonb_build_object('name', d.donor_name, 'amount_minor', d.amount_minor, 'currency', 'KES', 'message', d.message, 'source', 'paystack')
from kaistream.donations d order by case d.reference when 'r-ok' then 1 when 'r-part' then 2 else 3 end;

do $$ begin perform set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000001","role":"authenticated"}', true); perform set_config('request.jwt.claim.sub', 'a0000000-0000-4000-8000-000000000001', true); end $$; set local role authenticated;

-- ===== D-7 feed =====
select is((select (x ->> 'refunded')::boolean from jsonb_array_elements(kaistream.kair_chat_feed()) x where x ->> 'name' = 'Full'), true, 'a fully refunded donation is flagged refunded in the feed');
select is((select (x ->> 'refunded')::boolean from jsonb_array_elements(kaistream.kair_chat_feed()) x where x ->> 'name' = 'Okay'), false, 'a normal donation is not flagged');
select is((select (x ->> 'refunded_minor')::bigint from jsonb_array_elements(kaistream.kair_chat_feed()) x where x ->> 'name' = 'Part'), 20000::bigint, 'a partial refund reports the refunded amount');
select is((select (x ->> 'refunded')::boolean from jsonb_array_elements(kaistream.kair_chat_feed()) x where x ->> 'name' = 'Part'), false, 'a partial refund is not "refunded" (the payment mostly stands)');
select is(jsonb_array_length(kaistream.kair_chat_feed()), 3, 'refunded donations stay listed (the creator can still see and moderate the text)');

-- ===== D-7 replay =====
select throws_ok($$select kaistream.replay_event((select id from kaistream.donation_events where payload ->> 'name' = 'Full'))$$, 'P0001', 'this donation was refunded, so it cannot be replayed', 'a fully refunded donation cannot be replayed');
select is(kaistream.replay_event((select id from kaistream.donation_events where payload ->> 'name' = 'Part')), true, 'a partly refunded donation can be replayed');
select is(kaistream.replay_last_alert(), true, 'replay last succeeds');
select is((select payload ->> 'name' from kaistream.donation_events where type = 'alert.test' order by id desc limit 1), 'Part', '"replay last" skips the newest donation because it was fully refunded');
-- D-8 the function says false when nothing was replayed
select is(kaistream.replay_event(987654321), false, 'replay_event answers false for an unknown id (the dashboard reports it instead of claiming success)');

-- ===== D-9 tiers =====
select throws_ok($$select kaistream.save_alert_style('{"tier2_min_minor": 900000, "tier3_min_minor": 10}')$$, 'P0001', 'the Big threshold must not be above the Legendary threshold', 'Big above Legendary is rejected');
select lives_ok($$select kaistream.save_alert_style('{"tier2_min_minor": 100000, "tier3_min_minor": 100000}')$$, 'equal thresholds are allowed');
select lives_ok($$select kaistream.save_alert_style('{"tier2_min_minor": 100000, "tier3_min_minor": 500000}')$$, 'ordered thresholds are saved');
select is((select alert_settings ->> 'tier3_min_minor' from kaistream.creators), '500000', 'and the saved value is the one sent');
-- the grants did not move
reset role;
select is(array[has_function_privilege('anon', 'kaistream.kair_chat_feed(integer,bigint,text,boolean)', 'execute'), has_function_privilege('anon', 'kaistream.replay_event(bigint)', 'execute'), has_function_privilege('anon', 'kaistream.replay_last_alert()', 'execute'), has_function_privilege('anon', 'kaistream.save_alert_style(jsonb)', 'execute')], array[false, false, false, false], 'anon still cannot execute any of the four redefined functions');
select is(array[has_function_privilege('authenticated', 'kaistream.kair_chat_feed(integer,bigint,text,boolean)', 'execute'), has_function_privilege('authenticated', 'kaistream.replay_event(bigint)', 'execute'), has_function_privilege('authenticated', 'kaistream.replay_last_alert()', 'execute'), has_function_privilege('authenticated', 'kaistream.save_alert_style(jsonb)', 'execute')], array[true, true, true, true], 'the owner-facing grants are unchanged');
select * from finish();
rollback;
