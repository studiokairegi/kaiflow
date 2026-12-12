-- Row level security, column grants and constraints: anonymous, non-owner and owner.
-- Run with: supabase test db   (needs the local stack: supabase start). NOT YET EXECUTED: see docs/PHASE_F.md.
begin;
select plan(79);
insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', 'a0000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'owner@test.local'),
  ('00000000-0000-0000-0000-000000000000', 'a0000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'other@test.local');
update kaistream.creators set owner_user_id = 'a0000000-0000-4000-8000-000000000001' where slug = 'studiokairegi';
insert into kaistream.donations (creator_id, reference, amount_minor, currency, donor_name, donor_email, message, status, paid_at, fee_minor)
select id, 'kd_' || repeat('1', 32), 50000, 'KES', 'Amina', 'amina@example.com', 'hello', 'succeeded', now(), 1500 from kaistream.creators;
insert into kaistream.donations (creator_id, reference, amount_minor, currency, donor_email, status)
select id, 'kd_' || repeat('2', 32), 20000, 'KES', 'pending@example.com', 'pending' from kaistream.creators;
insert into kaistream.donation_events (creator_id, donation_id, type, payload)
select creator_id, id, 'donation.succeeded', '{"name":"Amina","amount_minor":50000,"currency":"KES","message":"hello"}'::jsonb from kaistream.donations where status = 'succeeded';
insert into kaistream.donation_links (creator_id, slug, name) select id, 'summer-drive', 'Summer drive' from kaistream.creators;
insert into kaistream.stream_sessions (creator_id, external_id, title) select id, 'abcdefghijk', 'Live' from kaistream.creators;
insert into kaistream.integrations (creator_id, provider) select id, 'youtube' from kaistream.creators;

-- ===== anonymous visitor: nothing at all =====
set local role anon;
select throws_ok($$select count(*) from kaistream.donations$$, '42501', null, 'anon cannot read donations');
select throws_ok($$select count(*) from kaistream.creators$$, '42501', null, 'anon cannot read creators');
select throws_ok($$select count(*) from kaistream.donation_events$$, '42501', null, 'anon cannot read the event outbox');
select throws_ok($$select count(*) from kaistream.webhook_events$$, '42501', null, 'anon cannot read webhook events');
select throws_ok($$select count(*) from kaistream.messages$$, '42501', null, 'anon cannot read supporter messages');
select throws_ok($$select kaistream.my_creator_id()$$, '42501', null, 'anon cannot call my_creator_id');
select throws_ok($$select kaistream.dashboard_overview()$$, '42501', null, 'anon cannot call owner functions');
select throws_ok($$select kaistream.settle_donation_success('kd_x', 't', 0, now(), 1, 'KES')$$, '42501', null, 'anon cannot settle a donation');
select throws_ok($$insert into kaistream.donations (creator_id, reference, amount_minor, currency, donor_email) values (gen_random_uuid(), 'kd_z', 1, 'KES', 'a@b.c')$$, '42501', null, 'anon cannot insert donations');

-- ===== signed-in but NOT the owner =====
do $$ begin perform set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000002","role":"authenticated"}', true); perform set_config('request.jwt.claim.sub', 'a0000000-0000-4000-8000-000000000002', true); end $$; set local role authenticated;
select is((select count(*) from kaistream.donations)::int, 0, 'a non-owner sees no donations (RLS)');
select is((select count(*) from kaistream.donation_events)::int, 0, 'a non-owner sees no events (RLS)');
select is((select count(*) from kaistream.donation_links)::int, 0, 'a non-owner sees no donation links (RLS)');
select is((select count(*) from kaistream.stream_sessions)::int, 0, 'a non-owner sees no stream sessions (RLS)');
select is((select count(*) from kaistream.integrations)::int, 0, 'a non-owner sees no integrations (RLS)');
select is((select count(*) from kaistream.creators)::int, 0, 'a non-owner sees no creator row (RLS)');
select is(kaistream.my_creator_id(), null, 'my_creator_id() is null for a non-owner');
update kaistream.creators set display_name = 'Hacked' where slug = 'studiokairegi';
reset role;
select isnt((select display_name from kaistream.creators where slug = 'studiokairegi'), 'Hacked', 'a non-owner cannot rename the creator (RLS hides the row)');
set local role authenticated;
select throws_ok($$select kaistream.dashboard_overview()$$, 'P0001', 'not a creator', 'dashboard_overview refuses a non-owner');
select throws_ok($$select kaistream.send_test_alert()$$, 'P0001', 'not a creator', 'send_test_alert refuses a non-owner');
select throws_ok($$select kaistream.rotate_overlay_token()$$, 'P0001', 'not a creator', 'rotate_overlay_token refuses a non-owner');
select throws_ok($$select kaistream.save_profile('{"display_name":"x"}')$$, 'P0001', 'not a creator', 'save_profile refuses a non-owner');
select throws_ok($$select kaistream.save_alert_style('{}')$$, 'P0001', 'not a creator', 'save_alert_style refuses a non-owner');
select throws_ok($$select kaistream.save_goal('{}')$$, 'P0001', 'not a creator', 'save_goal refuses a non-owner');
select throws_ok($$select kaistream.creator_unread_total()$$, 'P0001', 'not a creator', 'the inbox counter refuses a non-owner');
select throws_ok($$select kaistream.creator_list_conversations()$$, 'P0001', 'not a creator', 'the inbox refuses a non-owner');
select throws_ok($$select kaistream.kair_chat_feed()$$, 'P0001', 'not a creator', 'Kair Chat refuses a non-owner');
select throws_ok($$select kaistream.create_extension_pairing()$$, 'P0001', 'not a creator', 'extension pairing refuses a non-owner');
select throws_ok($$select kaistream.overlay_status()$$, 'P0001', 'not a creator', 'overlay_status refuses a non-owner');
select throws_ok($$select kaistream.save_push_subscription('{}')$$, 'P0001', 'not a creator', 'push subscription refuses a non-owner');
select throws_ok($$select count(*) from kaistream.supporters$$, '42501', null, 'a non-owner cannot read supporters directly');
select throws_ok($$select kaistream.rate_limit_hit('k', 60, 1)$$, '42501', null, 'a signed-in user cannot call service-only functions');

-- ===== the owner =====
do $$ begin perform set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000001","role":"authenticated"}', true); perform set_config('request.jwt.claim.sub', 'a0000000-0000-4000-8000-000000000001', true); end $$; set local role authenticated;
select is((select count(*) from kaistream.donations)::int, 2, 'the owner sees both donations');
select is((select count(*) from kaistream.donation_events)::int, 1, 'the owner sees the event');
select is((select count(*) from kaistream.donation_links)::int, 1, 'the owner sees the link');
select is((select count(*) from kaistream.stream_sessions)::int, 1, 'the owner sees the stream session');
select is((select count(*) from kaistream.integrations)::int, 1, 'the owner sees the integration row (config only)');
select is(kaistream.my_creator_id(), (select id from kaistream.creators where slug = 'studiokairegi'), 'my_creator_id() resolves the owner');
select throws_ok($$select overlay_token_hash from kaistream.creators$$, '42501', null, 'the owner cannot read the overlay token hash');
select throws_ok($$select owner_user_id from kaistream.creators$$, '42501', null, 'the owner cannot read owner_user_id');
select throws_ok($$select * from kaistream.creators$$, '42501', null, 'select * on creators fails (column grants only): the app must name its columns');
select lives_ok($$update kaistream.creators set display_name = 'Kairegi', bio = 'bio' where slug = 'studiokairegi'$$, 'the owner may edit display_name and bio directly');
select is((select display_name from kaistream.creators), 'Kairegi', 'the edit took effect');
select throws_ok($$update kaistream.creators set alert_settings = '{}' where slug = 'studiokairegi'$$, '42501', null, 'the owner cannot write alert_settings directly (validated RPC only)');
select throws_ok($$update kaistream.creators set slug = 'other' where slug = 'studiokairegi'$$, '42501', null, 'the owner cannot change the slug');
select throws_ok($$update kaistream.creators set min_amount_minor = 1 where slug = 'studiokairegi'$$, '42501', null, 'the owner cannot change payment limits directly');
select throws_ok($$update kaistream.creators set owner_user_id = null where slug = 'studiokairegi'$$, '42501', null, 'the owner cannot change ownership');
select throws_ok($$update kaistream.donations set status = 'succeeded' where reference = 'kd_22222222222222222222222222222222'$$, '42501', null, 'the owner CANNOT mark a payment successful by hand');
select throws_ok($$insert into kaistream.donations (creator_id, reference, amount_minor, currency, donor_email) values (kaistream.my_creator_id(), 'kd_fake', 1, 'KES', 'a@b.c')$$, '42501', null, 'the owner cannot insert donations');
select throws_ok($$delete from kaistream.donations$$, '42501', null, 'the owner cannot delete donations');
select throws_ok($$insert into kaistream.donation_events (creator_id, type, payload) values (kaistream.my_creator_id(), 'alert.test', '{}')$$, '42501', null, 'the owner cannot insert events directly');
select throws_ok($$select count(*) from kaistream.webhook_events$$, '42501', null, 'the owner cannot read webhook events');
select throws_ok($$select count(*) from kaistream.youtube_state$$, '42501', null, 'the owner cannot read YouTube refresh tokens');
select throws_ok($$select count(*) from kaistream.oauth_states$$, '42501', null, 'the owner cannot read OAuth states');
select throws_ok($$select count(*) from kaistream.rate_limits$$, '42501', null, 'the owner cannot read rate limits');
select throws_ok($$select count(*) from kaistream.messages$$, '42501', null, 'the owner cannot read messages except through creator_* functions');
select throws_ok($$select count(*) from kaistream.supporter_sessions$$, '42501', null, 'the owner cannot read supporter session hashes');
select throws_ok($$select count(*) from kaistream.push_subscriptions$$, '42501', null, 'the owner cannot read push subscriptions directly');
select throws_ok($$select count(*) from kaistream.extension_devices$$, '42501', null, 'the owner cannot read extension device hashes');
select throws_ok($$select kaistream.apply_donation_success('kd_x', 't', 0, now())$$, '42501', null, 'the owner cannot call the legacy settlement function');
select throws_ok($$select kaistream.ext_context('x')$$, '42501', null, 'the owner cannot call extension internals');

-- ===== table constraints (as the migration role) =====
reset role;
select throws_ok($$insert into kaistream.creators (slug, display_name) values ('second', 'Second')$$, '23505', null, 'a second creator row is impossible (single-creator index)');
select throws_ok($$update kaistream.creators set min_amount_minor = 0$$, '23514', null, 'creator minimum must be positive');
select throws_ok($$update kaistream.creators set max_amount_minor = 100$$, '23514', null, 'creator maximum must not be below the minimum');
select throws_ok($$update kaistream.creators set currency = 'kes'$$, '23514', null, 'currency must be three upper-case letters');
select throws_ok($$update kaistream.creators set suggested_amounts = '{}'$$, '23514', null, 'at least one suggested amount');
select throws_ok($$insert into kaistream.donations (creator_id, reference, amount_minor, currency, donor_email) select id, 'kd_zero', 0, 'KES', 'a@b.c' from kaistream.creators$$, '23514', null, 'donation amount must be positive');
select throws_ok($$insert into kaistream.donations (creator_id, reference, amount_minor, currency, donor_email, status) select id, 'kd_bad', 5, 'KES', 'a@b.c', 'paid' from kaistream.creators$$, '23514', null, 'unknown donation status rejected');
select throws_ok($$insert into kaistream.donations (creator_id, reference, amount_minor, currency, donor_email) select id, 'kd_' || repeat('1', 32), 5, 'KES', 'a@b.c' from kaistream.creators$$, '23505', null, 'duplicate payment reference rejected');
select throws_ok($$update kaistream.donations set refunded_minor = amount_minor + 1 where status = 'succeeded'$$, '23514', null, 'refunded amount can never exceed the donation');
select throws_ok($$update kaistream.donations set channel = 'Bad Channel' where status = 'succeeded'$$, '23514', null, 'channel format enforced');
select throws_ok($$insert into kaistream.donation_events (creator_id, donation_id, type, payload) select creator_id, id, 'donation.succeeded', '{}'::jsonb from kaistream.donations where status = 'succeeded'$$, '23505', null, 'one success event per donation (outbox is idempotent)');
select throws_ok($$insert into kaistream.donation_events (creator_id, type, payload) select id, 'made.up', '{}'::jsonb from kaistream.creators$$, '23514', null, 'unknown event type rejected');
select throws_ok($$insert into kaistream.donation_links (creator_id, slug, name) select id, 'A', 'x' from kaistream.creators$$, '23514', null, 'link slug format enforced');
select throws_ok($$insert into kaistream.donation_links (creator_id, slug, name) select id, 'summer-drive', 'dup' from kaistream.creators$$, '23505', null, 'link slugs are unique');
select throws_ok($$insert into kaistream.donation_links (creator_id, slug, name, min_amount_minor, max_amount_minor) select id, 'bad-bounds', 'x', 500, 100 from kaistream.creators$$, '23514', null, 'link max below min rejected');
select throws_ok($$update kaistream.donation_links set suggested_amounts = array[200, null]::integer[] where slug = 'summer-drive'$$, '23514', null, 'a NULL suggested amount is rejected by the table itself');
select throws_ok($$update kaistream.donation_links set suggested_amounts = array[null]::integer[] where slug = 'summer-drive'$$, '23514', null, 'and so is a list that is only NULL');
select lives_ok($$update kaistream.donation_links set suggested_amounts = array[200, 500]::integer[] where slug = 'summer-drive'$$, 'a normal list is still accepted');
select lives_ok($$update kaistream.donation_links set suggested_amounts = null where slug = 'summer-drive'$$, 'and so is no list at all (use the creator defaults)');

select * from finish();
rollback;
