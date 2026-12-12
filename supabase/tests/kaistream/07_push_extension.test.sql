-- Push dispatch queue and Chrome-extension pairing, polling, acknowledgement and revocation.
-- Run with: supabase test db   (needs the local stack: supabase start). NOT YET EXECUTED: see docs/PHASE_F.md.
begin;
select plan(75);
insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', 'a0000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'owner@test.local'),
  ('00000000-0000-0000-0000-000000000000', 'a0000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'other@test.local');
update kaistream.creators set owner_user_id = 'a0000000-0000-4000-8000-000000000001' where slug = 'studiokairegi';
create temp table _x (k text, v text);
create temp table _sub (id uuid);
-- owner identity for the rest of this file: the owner functions are SECURITY DEFINER and read auth.uid() from these settings
do $$ begin perform set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000001","role":"authenticated"}', true); perform set_config('request.jwt.claim.sub', 'a0000000-0000-4000-8000-000000000001', true); end $$;

-- ===== push subscriptions =====
select throws_ok($$select kaistream.save_push_subscription('{"endpoint":"http://push.example.com/endpoint-0001","keys":{"p256dh":"BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM","auth":"tBHItJI5svbpez7KI4CCXg"}}')$$, 'P0001', 'invalid subscription', 'a non-https endpoint is rejected');
select throws_ok($$select kaistream.save_push_subscription('{"endpoint":"https://push.example.com/endpoint-0002","keys":"nope"}')$$, 'P0001', 'invalid subscription', 'keys must be an object');
select throws_ok($$select kaistream.save_push_subscription('{"endpoint":"https://push.example.com/endpoint-0003","keys":{"p256dh":"short","auth":"tBHItJI5svbpez7KI4CCXg"}}')$$, '23514', null, 'a malformed p256dh key is rejected by the table constraint');
select lives_ok($$select kaistream.save_push_subscription('{"endpoint":"https://push.example.com/endpoint-0001","keys":{"p256dh":"BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM","auth":"tBHItJI5svbpez7KI4CCXg"},"user_agent":"test"}')$$, 'a valid subscription');
select is(kaistream.creator_push_status('https://push.example.com/endpoint-0001') ->> 'this_device', 'true', 'this device is subscribed');
select is(kaistream.creator_push_status('https://push.example.com/other') ->> 'this_device', 'false', 'another endpoint is not');
select lives_ok($$select kaistream.save_push_subscription('{"endpoint":"https://push.example.com/endpoint-0001","keys":{"p256dh":"BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM","auth":"tBHItJI5svbpez7KI4CCXg"}}')$$, 'subscribing the same browser twice');
select is(kaistream.creator_push_status() ->> 'devices', '1', 'is an upsert, not a second device');
select lives_ok($$select kaistream.delete_push_subscription('https://push.example.com/endpoint-0001')$$, 'unsubscribe');
select is(kaistream.creator_push_status() ->> 'devices', '0', 'the device is gone');
select lives_ok($$select kaistream.save_push_subscription(jsonb_build_object('endpoint', 'https://push.example.com/cap-' || lpad(n::text, 4, '0'), 'keys', jsonb_build_object('p256dh', 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM', 'auth', 'tBHItJI5svbpez7KI4CCXg'))) from generate_series(1, 22) n$$, 'subscribe 22 browsers');
select is(kaistream.creator_push_status() ->> 'devices', '20', 'at most 20 browsers are kept');
select lives_ok($$select kaistream.save_notify_prefs('{"preview":false}')$$, 'switch previews off');
select is((select notify_prefs ->> 'preview' || '|' || (notify_prefs ->> 'push') from kaistream.creators), 'false|true', 'preview off, push unchanged');
select throws_ok($$select kaistream.save_notify_prefs('{"push":"yes"}')$$, 'P0001', 'setting push must be true or false', 'preferences must be booleans');

-- ===== push claiming: each event is handed out once =====
insert into kaistream.notification_events (creator_id, kind, ref_id, dedupe_key, payload, created_at)
select c.id, 'supporter_message', v.r, 'msg:' || v.r, '{"name":"Amina","preview":"hi"}'::jsonb, v.at from kaistream.creators c,
  (values ('101', now()), ('102', now()), ('103', now() - interval '11 minutes')) as v(r, at);
select is(jsonb_array_length(kaistream.claim_push_events(20)), 2, 'two fresh events are claimed');
select is((select push_state from kaistream.notification_events where ref_id = '103'), 'skipped', 'an event older than 10 minutes is skipped, not sent late');
select is((select push_attempts from kaistream.notification_events where ref_id = '101'), 1, 'the claim counts as an attempt');
select is(jsonb_array_length(kaistream.claim_push_events(20)), 0, 'a second dispatcher run gets nothing (no double sends)');
update kaistream.notification_events set push_claimed_at = now() - interval '3 minutes' where push_state = 'pending';
select is(jsonb_array_length(kaistream.claim_push_events(20)), 2, 'a crashed run''s claim goes stale after 2 minutes and is retried');
update kaistream.notification_events set push_claimed_at = now() - interval '3 minutes' where push_state = 'pending';
select is(jsonb_array_length(kaistream.claim_push_events(20)), 2, 'third attempt');
update kaistream.notification_events set push_claimed_at = now() - interval '3 minutes' where push_state = 'pending';
select is(jsonb_array_length(kaistream.claim_push_events(20)), 0, 'no fourth attempt (max 3)');
select is((select push_attempts from kaistream.notification_events where ref_id = '101'), 3, 'attempts stop at 3');

-- ===== finishing events =====
select lives_ok($$select kaistream.finish_push_event((select id from kaistream.notification_events where ref_id = '101'), 'sent')$$, 'mark sent');
select is((select push_state || '|' || (push_claimed_at is null) from kaistream.notification_events where ref_id = '101'), 'sent|true', 'sent, claim released');
select lives_ok($$select kaistream.finish_push_event((select id from kaistream.notification_events where ref_id = '102'), 'failed')$$, 'fail an event that used all 3 attempts');
select is((select push_state from kaistream.notification_events where ref_id = '102'), 'failed', 'it ends as failed');
insert into kaistream.notification_events (creator_id, kind, ref_id, dedupe_key, push_attempts) select id, 'supporter_message', '104', 'msg:104', 1 from kaistream.creators;
select lives_ok($$select kaistream.finish_push_event((select id from kaistream.notification_events where ref_id = '104'), 'failed')$$, 'fail an event with attempts left');
select is((select push_state from kaistream.notification_events where ref_id = '104'), 'pending', 'it goes back to pending for a retry');
select throws_ok($$select kaistream.finish_push_event(1, 'weird')$$, 'P0001', 'bad state', 'unknown states rejected');

-- ===== per-subscription results =====
insert into _sub select id from kaistream.push_subscriptions order by endpoint limit 1;
select lives_ok($$select kaistream.record_push_result((select id from _sub), 'ok')$$, 'record a delivery');
select is((select last_success_at is not null from kaistream.push_subscriptions where id = (select id from _sub)), true, 'last success recorded');
select lives_ok($$select kaistream.record_push_result((select id from _sub), 'error') from generate_series(1, 10)$$, 'ten consecutive errors');
select is((select count(*) from kaistream.push_subscriptions where id = (select id from _sub))::int, 0, 'a subscription that keeps failing is dropped');
select lives_ok($$select kaistream.record_push_result((select id from kaistream.push_subscriptions limit 1), 'gone')$$, 'a 404/410 from the push service');
select is((select count(*) from kaistream.push_subscriptions)::int, 18, 'removes that subscription immediately');
select throws_ok($$select kaistream.record_push_result(gen_random_uuid(), 'weird')$$, 'P0001', 'bad outcome', 'unknown outcomes rejected');

-- ===== extension pairing =====
do $x$
declare r jsonb; code text; ch text; i int;
begin
  r := kaistream.create_extension_pairing();
  insert into _x values ('code', r ->> 'code'), ('ttl', r ->> 'expires_in_seconds');
  code := replace(r ->> 'code', '-', ''); ch := encode(extensions.digest(code, 'sha256'), 'hex');
  insert into _x values ('pair_ok', kaistream.ext_pair(ch, repeat('a', 64), 'My Chrome') ->> 'status');
  insert into _x values ('pair_reuse', kaistream.ext_pair(ch, repeat('b', 64), 'Again') ->> 'status');
  insert into _x values ('pair_wrong', kaistream.ext_pair(encode(extensions.digest('WRONGWRONG', 'sha256'), 'hex'), repeat('b', 64), 'X') ->> 'status');
  r := kaistream.create_extension_pairing(); code := replace(r ->> 'code', '-', ''); ch := encode(extensions.digest(code, 'sha256'), 'hex');
  update kaistream.extension_pairings set expires_at = now() - interval '1 second' where code_hash = ch;
  insert into _x values ('pair_expired', kaistream.ext_pair(ch, repeat('c', 64), 'X') ->> 'status');
  for i in 1..6 loop
    r := kaistream.create_extension_pairing(); code := replace(r ->> 'code', '-', ''); ch := encode(extensions.digest(code, 'sha256'), 'hex');
    perform kaistream.ext_pair(ch, repeat(i::text, 64), 'Device ' || i);
  end loop;
  insert into _x values ('active_devices', (select count(*) from kaistream.extension_devices where revoked_at is null)::text);
  for i in 1..5 loop perform kaistream.create_extension_pairing(); end loop;
  begin perform kaistream.create_extension_pairing(); insert into _x values ('code_cap', 'allowed');
  exception when others then insert into _x values ('code_cap', sqlerrm); end;
end $x$;
select matches((select v from _x where k = 'code'), '^[A-HJ-NP-Z2-9]{5}-[A-HJ-NP-Z2-9]{5}$', 'pairing codes are 10 characters from an alphabet without look-alikes');
select is((select v from _x where k = 'ttl'), '600', 'a code is valid for 10 minutes');
select is((select v from _x where k = 'pair_ok'), 'ok', 'a valid code pairs a device');
select is((select v from _x where k = 'pair_reuse'), 'invalid', 'a pairing code works only once');
select is((select v from _x where k = 'pair_wrong'), 'invalid', 'a wrong code is rejected');
select is((select v from _x where k = 'pair_expired'), 'invalid', 'an expired code is rejected');
select is((select v from _x where k = 'active_devices'), '5', 'at most 5 devices stay active');
select is((select v from _x where k = 'code_cap'), 'too many open pairing codes; wait for them to expire', 'at most 5 unused codes at a time');

-- ===== extension polling (token 6666666666666666666666666666666666666666666666666666666666666666 is the newest device) =====
insert into kaistream.notification_events (creator_id, kind, ref_id, dedupe_key, payload)
select c.id, 'supporter_message', v.r, 'msg:' || v.r, '{"conversation_id":"c0c0c0c0-0000-4000-8000-000000000009","name":"Amina","preview":"hello there"}'::jsonb from kaistream.creators c, (values ('201'), ('202')) as v(r);
-- events are delivered once they are more than 5 s old (Phase E audit E-1): age these ones so the polling checks below can see them
update kaistream.notification_events set created_at = now() - interval '1 minute' where kind = 'supporter_message';
select is(kaistream.ext_poll('6666666666666666666666666666666666666666666666666666666666666666') ->> 'status', 'ok', 'a paired device can poll');
select is(jsonb_array_length(kaistream.ext_poll('6666666666666666666666666666666666666666666666666666666666666666') -> 'events'), 2, 'it sees only events created after it paired (no replay of old notifications)');
select is((kaistream.ext_poll('6666666666666666666666666666666666666666666666666666666666666666') ->> 'cursor')::bigint = (select max(id) from kaistream.notification_events), true, 'the cursor is the newest event id');
select is(jsonb_array_length(kaistream.ext_poll('6666666666666666666666666666666666666666666666666666666666666666', (select max(id) from kaistream.notification_events)) -> 'events'), 0, 'polling past the cursor returns nothing');
select is(jsonb_array_length(kaistream.ext_poll('6666666666666666666666666666666666666666666666666666666666666666') -> 'events'), 2, 'without an acknowledgement the same events are offered again (at-least-once)');
select lives_ok($$select kaistream.ext_ack('6666666666666666666666666666666666666666666666666666666666666666', (select max(id) from kaistream.notification_events))$$, 'acknowledge after showing');
select is(jsonb_array_length(kaistream.ext_poll('6666666666666666666666666666666666666666666666666666666666666666') -> 'events'), 0, 'acknowledged events are not offered again');
select lives_ok($$select kaistream.ext_ack('6666666666666666666666666666666666666666666666666666666666666666', 9999999999)$$, 'a client cannot acknowledge events that do not exist yet');
select is((select last_ack_event_id = (select max(id) from kaistream.notification_events) from kaistream.extension_devices where token_hash = '6666666666666666666666666666666666666666666666666666666666666666'), true, 'the cursor is capped at the newest real event');
select is(kaistream.ext_poll('ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff') ->> 'status', 'unauthorized', 'an unknown device token is refused');
select lives_ok($$select kaistream.ext_ack('ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff', 1)$$, 'acknowledging with an unknown token is a harmless no-op');
select is(kaistream.ext_context('ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff'), null, 'an unknown token has no context');

insert into kaistream.donations (creator_id, reference, amount_minor, currency, donor_name, donor_email, is_anonymous, status, paid_at, fee_minor, refunded_minor)
select c.id, v.ref, v.amt, 'KES', v.nm, v.nm || '@example.com', v.anon, v.st, case when v.st <> 'pending' then now() end, 100, case when v.st = 'refunded' then v.amt else 0 end
from kaistream.creators c, (values ('kd_e_1', 50000, 'Amina', false, 'succeeded'), ('kd_e_2', 10000, 'Secret', true, 'succeeded'), ('kd_e_3', 20000, 'Rita', false, 'refunded'), ('kd_e_4', 99999, 'Pending', false, 'pending')) as v(ref, amt, nm, anon, st);
select is(jsonb_array_length(kaistream.ext_poll('6666666666666666666666666666666666666666666666666666666666666666', null, now() - interval '1 hour') -> 'donations'), 3, 'verified donations (succeeded or refunded) are announced; pending is not');
select is(jsonb_array_length(kaistream.ext_poll('6666666666666666666666666666666666666666666666666666666666666666', null, now() + interval '1 day') -> 'donations'), 0, 'only donations newer than the client''s timestamp');
select ok(position('Anonymous' in (kaistream.ext_poll('6666666666666666666666666666666666666666666666666666666666666666', null, now() - interval '1 hour') -> 'donations')::text) > 0 and position('Secret' in (kaistream.ext_poll('6666666666666666666666666666666666666666666666666666666666666666', null, now() - interval '1 hour') -> 'donations')::text) = 0, 'an anonymous donor is announced as Anonymous');
select is(position('email' in kaistream.ext_poll('6666666666666666666666666666666666666666666666666666666666666666', null, now() - interval '1 hour')::text) + position('@' in kaistream.ext_poll('6666666666666666666666666666666666666666666666666666666666666666', null, now() - interval '1 hour')::text), 0, 'poll responses never contain email addresses');
select is(kaistream.ext_poll('6666666666666666666666666666666666666666666666666666666666666666') ->> 'preview', 'false', 'the preview preference follows the creator''s setting');

-- ===== extension overview =====
select is(kaistream.ext_status('6666666666666666666666666666666666666666666666666666666666666666') ->> 'status', 'ok', 'status works for a paired device');
select is(kaistream.ext_status('6666666666666666666666666666666666666666666666666666666666666666') -> 'today' ->> 'gross_minor', '80000', 'today''s gross uses the dashboard definition (verified donations only)');
select is(kaistream.ext_status('6666666666666666666666666666666666666666666666666666666666666666') -> 'week' ->> 'count', '3', 'the 7-day window counts the same donations');
select is(jsonb_array_length(kaistream.ext_status('6666666666666666666666666666666666666666666666666666666666666666') -> 'recent'), 3, 'recent donations exclude pending');
select is(position('email' in kaistream.ext_status('6666666666666666666666666666666666666666666666666666666666666666')::text) + position('@' in kaistream.ext_status('6666666666666666666666666666666666666666666666666666666666666666')::text), 0, 'the overview never contains email addresses');
select is(kaistream.ext_status('ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff') ->> 'status', 'unauthorized', 'an unknown device token is refused');

-- ===== revocation =====
select lives_ok($$select kaistream.ext_logout('6666666666666666666666666666666666666666666666666666666666666666')$$, 'sign the extension out');
select is(kaistream.ext_poll('6666666666666666666666666666666666666666666666666666666666666666') ->> 'status', 'unauthorized', 'a signed-out device is refused immediately');
select is(jsonb_array_length(kaistream.list_extension_devices()), 4, 'four devices remain active');
select is(position('token' in kaistream.list_extension_devices()::text), 0, 'the device list never exposes token material');
select lives_ok($$select kaistream.revoke_extension_device((kaistream.list_extension_devices() -> 0 ->> 'id')::uuid)$$, 'the owner revokes a device');
select is(jsonb_array_length(kaistream.list_extension_devices()), 3, 'three remain');
select throws_ok($$select kaistream.revoke_extension_device('00000000-0000-4000-8000-0000000000ff')$$, 'P0001', 'device not found', 'revoking an unknown device is refused');

select * from finish();
rollback;
