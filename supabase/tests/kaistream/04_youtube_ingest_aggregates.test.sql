-- OAuth state, YouTube ingest idempotency, stream sessions, poller lease, goal and top-donor aggregates (service role).
-- Run with: supabase test db   (needs the local stack: supabase start). NOT YET EXECUTED: see docs/PHASE_F.md.
begin;
select plan(45);
insert into kaistream.youtube_state (creator_id, refresh_token, monitoring) select id, 'refresh-token-not-real', true from kaistream.creators;
insert into kaistream.donations (creator_id, reference, amount_minor, currency, donor_name, donor_email, is_anonymous, status, paid_at)
select c.id, v.ref, v.amt, 'KES', v.nm, v.em, v.anon, v.st, now() from kaistream.creators c, (values
  ('kd_agg_1', 50000, 'Amina Old', 'amina@example.com', false, 'succeeded'),
  ('kd_agg_2', 30000, 'Amina New', 'AMINA@example.com', false, 'succeeded'),
  ('kd_agg_3', 5000,  'Bob',       'bob@example.com',   false, 'succeeded'),
  ('kd_agg_4', 10000, 'Secret',    'secret@example.com', true, 'succeeded'),
  ('kd_agg_5', 99999, 'Pending',   'pending@example.com', false, 'pending'),
  ('kd_agg_6', 77777, 'Refunded',  'refunded@example.com', false, 'refunded')
) as v(ref, amt, nm, em, anon, st);
update kaistream.donations set paid_at = now() - interval '1 hour' where reference = 'kd_agg_1';

set local role service_role;

-- ===== one-time OAuth state =====
select lives_ok($$select kaistream.issue_oauth_state((select id from kaistream.creators), gen_random_uuid(), 'nonce-1', 600)$$, 'issue a state');
select is((select count(*) from kaistream.consume_oauth_state('nonce-1'))::int, 1, 'the first consume succeeds');
select is((select count(*) from kaistream.consume_oauth_state('nonce-1'))::int, 0, 'a state can be consumed only once (replay protection)');
select is((select count(*) from kaistream.consume_oauth_state('never-issued'))::int, 0, 'an unknown state is rejected');
select lives_ok($$select kaistream.issue_oauth_state((select id from kaistream.creators), gen_random_uuid(), 'nonce-2', 600)$$, 'issue another');
update kaistream.oauth_states set expires_at = now() - interval '1 second' where nonce = 'nonce-2';
select is((select count(*) from kaistream.consume_oauth_state('nonce-2'))::int, 0, 'an expired state is rejected');
select lives_ok($$select kaistream.issue_oauth_state((select id from kaistream.creators), gen_random_uuid(), 'nonce-3', 1)$$, 'a tiny ttl is raised to the minimum');
select is((select expires_at = now() + interval '60 seconds' from kaistream.oauth_states where nonce = 'nonce-3'), true, 'minimum ttl is 60 seconds');
select lives_ok($$select kaistream.issue_oauth_state((select id from kaistream.creators), gen_random_uuid(), 'nonce-4', 999999)$$, 'a huge ttl is capped');
select is((select expires_at = now() + interval '1800 seconds' from kaistream.oauth_states where nonce = 'nonce-4'), true, 'maximum ttl is 30 minutes');
select throws_ok($$select kaistream.issue_oauth_state((select id from kaistream.creators), gen_random_uuid(), 'nonce-4', 600)$$, '23505', null, 'a nonce cannot be issued twice');

-- ===== idempotent ingest of YouTube events =====
select is(kaistream.ingest_external_event((select id from kaistream.creators), 'youtube.superchat', 'yt-msg-1', null, '{"name":"Viewer","message":"hi"}'), true, 'a new Super Chat is stored');
select is(kaistream.ingest_external_event((select id from kaistream.creators), 'youtube.superchat', 'yt-msg-1', null, '{"name":"Viewer","message":"hi"}'), false, 'the same message id is ignored (no duplicate alert)');
select is((select count(*) from kaistream.donation_events where external_id = 'yt-msg-1')::int, 1, 'exactly one row');
select is((select source from kaistream.donation_events where external_id = 'yt-msg-1'), 'youtube', 'tagged as a YouTube event');
select is(kaistream.ingest_external_event((select id from kaistream.creators), 'youtube.supersticker', 'yt-msg-2', null, '{"name":"Viewer"}'), true, 'a Super Sticker is accepted');
select throws_ok($$select kaistream.ingest_external_event((select id from kaistream.creators), 'alert.test', 'yt-x', null, '{}')$$, 'P0001', 'unsupported event type', 'other event types cannot be injected through this door');
select throws_ok($$select kaistream.ingest_external_event((select id from kaistream.creators), 'donation.succeeded', 'yt-y', null, '{}')$$, 'P0001', 'unsupported event type', 'a fake donation cannot be injected through this door');
select throws_ok($$select kaistream.ingest_external_event((select id from kaistream.creators), 'youtube.superchat', '', null, '{}')$$, 'P0001', 'bad external id', 'an empty external id is rejected');
select throws_ok($$select kaistream.ingest_external_event((select id from kaistream.creators), 'youtube.superchat', null, null, '{}')$$, 'P0001', 'bad external id', 'a null external id is rejected');
select throws_ok($$select kaistream.ingest_external_event((select id from kaistream.creators), 'youtube.superchat', repeat('x', 201), null, '{}')$$, 'P0001', 'bad external id', 'an over-long external id is rejected');

-- ===== parked failures are retried, not dropped =====
select lives_ok($$select kaistream.record_ingest_failure((select id from kaistream.creators), 'youtube.superchat', 'yt-fail-1', null, '{"name":"V"}', 'db down')$$, 'park a failure');
select lives_ok($$select kaistream.record_ingest_failure((select id from kaistream.creators), 'youtube.superchat', 'yt-fail-1', null, '{"name":"V"}', repeat('e', 600))$$, 'park it again');
select is((select attempts from kaistream.youtube_ingest_failures where external_id = 'yt-fail-1'), 2, 'the attempt counter increases');
select is((select length(error) from kaistream.youtube_ingest_failures where external_id = 'yt-fail-1'), 500, 'the stored error is truncated to 500 characters');
update kaistream.youtube_ingest_failures set resolved_at = now() where external_id = 'yt-fail-1';
select lives_ok($$select kaistream.record_ingest_failure((select id from kaistream.creators), 'youtube.superchat', 'yt-fail-1', null, '{"name":"V"}', 'again')$$, 'a failure after resolution');
select is((select resolved_at is null and attempts = 3 from kaistream.youtube_ingest_failures where external_id = 'yt-fail-1'), true, 'reopens the entry and keeps counting');

-- ===== stream sessions =====
select lives_ok($$select kaistream.open_stream_session((select id from kaistream.creators), 'broadcast01', 'Title')$$, 'open a session');
select lives_ok($$select kaistream.open_stream_session((select id from kaistream.creators), 'broadcast01', 'Title again')$$, 'opening the same broadcast again');
select is((select count(*) from kaistream.stream_sessions where external_id = 'broadcast01' and ended_at is null)::int, 1, 'there is still exactly one open session for the broadcast');
update kaistream.stream_sessions set ended_at = now() where external_id = 'broadcast01';
select lives_ok($$select kaistream.open_stream_session((select id from kaistream.creators), 'broadcast01', repeat('t', 300))$$, 'after the stream ended, a new session may open for the same broadcast id');
select is((select count(*) from kaistream.stream_sessions where external_id = 'broadcast01')::int, 2, 'two sessions in history');
select is((select max(length(title)) from kaistream.stream_sessions where external_id = 'broadcast01'), 200, 'long titles are truncated to 200');
select throws_ok($$insert into kaistream.stream_sessions (creator_id, external_id) select id, 'broadcast01' from kaistream.creators$$, '23505', null, 'the database itself refuses a second open session for one broadcast');

-- ===== poller lease =====
select is((select count(*) from kaistream.claim_youtube_lease((select id from kaistream.creators), 'worker-A', 60))::int, 1, 'worker A gets the lease');
select is((select count(*) from kaistream.claim_youtube_lease((select id from kaistream.creators), 'worker-B', 60))::int, 0, 'worker B cannot take a live lease (no double polling)');
update kaistream.youtube_state set lease_until = now() - interval '1 second';
select is((select count(*) from kaistream.claim_youtube_lease((select id from kaistream.creators), 'worker-B', 60))::int, 1, 'after the lease lapses worker B can take it');
select is((select lease_owner from kaistream.youtube_state), 'worker-B', 'and is recorded as the owner');
update kaistream.youtube_state set lease_until = null, monitoring = false;
select is((select count(*) from kaistream.claim_youtube_lease((select id from kaistream.creators), 'worker-C', 60))::int, 0, 'no lease is granted while monitoring is off');

-- ===== public aggregates (goal and top donors) =====
select is(kaistream.goal_raised((select id from kaistream.creators), null), 95000::bigint, 'the goal counts succeeded donations only (not pending, not refunded)');
select is(kaistream.goal_raised((select id from kaistream.creators), now() - interval '30 minutes'), 45000::bigint, 'and only those paid since the goal start');
select is(kaistream.goal_raised((select id from kaistream.creators), now() + interval '1 day'), 0::bigint, 'nothing counts before the start date');
select is((select count(*) from kaistream.top_donors((select id from kaistream.creators), null, 5))::int, 2, 'top donors: anonymous, pending and refunded donors are excluded');
select is((select name || '|' || total_minor from kaistream.top_donors((select id from kaistream.creators), null, 5) limit 1), 'Amina New|80000', 'donors are grouped by email, case-insensitively, shown under their latest name');
select is((select count(*) from kaistream.top_donors((select id from kaistream.creators), null, 1))::int, 1, 'the limit is respected');

select * from finish();
rollback;
