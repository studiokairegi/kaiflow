-- Settlement, refunds, webhook claim state machine and rate limiter (service role, as the Edge Functions call them).
-- Run with: supabase test db   (needs the local stack: supabase start). NOT YET EXECUTED: see docs/PHASE_F.md.
begin;
select plan(81);
-- helper rows (as the migration role). References are free text in the database; the app's own format check is not under test here.
insert into kaistream.donations (creator_id, reference, amount_minor, currency, donor_name, donor_email, message, is_anonymous, effect, status, paid_at, created_at)
select c.id, v.ref, v.amt, 'KES', v.nm, v.ref || '@example.com', v.msg, v.anon, v.eff, v.st, case when v.st in ('succeeded','refunded') then now() end, coalesce(v.created, now())
from kaistream.creators c, (values
  ('kd_amount_mismatch', 50000, 'Ann',  null, false, 'none', 'pending',   null::timestamptz),
  ('kd_currency_mismatch', 50000, 'Ben', null, false, 'none', 'pending',  null),
  ('kd_success',          50000, 'Hidden Person', 'hi there', true, 'confetti', 'pending', null),
  ('kd_lowercase',        30000, 'Dee',  null, false, 'none', 'pending',   null),
  ('kd_session',          10000, 'Eve',  null, false, 'none', 'pending',   null),
  ('kd_late_failed',      10000, 'Fay',  null, false, 'none', 'failed',    null),
  ('kd_late_abandoned',   10000, 'Gus',  null, false, 'none', 'abandoned', null),
  ('kd_was_refunded',     10000, 'Hal',  null, false, 'none', 'refunded',  null),
  ('kd_partial',          50000, 'Ivy',  null, false, 'none', 'succeeded', null),
  ('kd_overrefund',       10000, 'Jon',  null, false, 'none', 'succeeded', null),
  ('kd_unpaid_refund',    10000, 'Kim',  null, false, 'none', 'pending',   null),
  ('kd_old_pending',      10000, 'Lou',  null, false, 'none', 'pending',   now() - interval '3 days'),
  ('kd_new_pending',      10000, 'Mia',  null, false, 'none', 'pending',   null),
  ('kd_channel',          10000, 'Ned',  null, false, 'none', 'succeeded', null),
  ('kd_channel_pending',  10000, 'Ola',  null, false, 'none', 'pending',   null),
  ('kd_outcome',          10000, 'Pat',  null, false, 'none', 'pending',   null),
  ('kd_review',           10000, 'Quin', null, false, 'none', 'pending',   null),
  ('kd_legacy',           10000, 'Rae',  null, false, 'none', 'pending',   null)
) as v(ref, amt, nm, msg, anon, eff, st, created);
insert into kaistream.stream_sessions (creator_id, external_id, title) select id, 'session00001', 'Live now' from kaistream.creators;

set local role service_role;

-- ===== settle_donation_success =====
select is(kaistream.settle_donation_success('kd_amount_mismatch', 'tx1', 100, now(), 40000, 'KES'), 'mismatch', 'a wrong amount is a mismatch, never a success');
select is((select status from kaistream.donations where reference = 'kd_amount_mismatch'), 'needs_review', 'a mismatch parks the donation for review');
select is((select review_note from kaistream.donations where reference = 'kd_amount_mismatch'), 'Paystack reported 40000 KES but 50000 KES was expected', 'the review note says what differed');
select is((select count(*) from kaistream.donation_events e join kaistream.donations d on d.id = e.donation_id where d.reference = 'kd_amount_mismatch')::int, 0, 'a mismatch produces no overlay event');
select is(kaistream.settle_donation_success('kd_currency_mismatch', 'tx2', 100, now(), 50000, 'USD'), 'mismatch', 'a wrong currency is a mismatch');
select is(kaistream.settle_donation_success('kd_success', 'tx3', 1500, '2026-11-01 10:00:00+00', 50000, 'KES'), 'succeeded', 'a matching payment succeeds');
select is((select status || '|' || paystack_tx_id || '|' || fee_minor || '|' || (paid_at = '2026-11-01 10:00:00+00'::timestamptz) from kaistream.donations where reference = 'kd_success'), 'succeeded|tx3|1500|true', 'status, transaction id, fee and paid_at recorded');
select is((select count(*) from kaistream.donation_events e join kaistream.donations d on d.id = e.donation_id where d.reference = 'kd_success' and e.type = 'donation.succeeded')::int, 1, 'exactly one success event');
select is((select e.payload ->> 'name' from kaistream.donation_events e join kaistream.donations d on d.id = e.donation_id where d.reference = 'kd_success'), 'Anonymous', 'an anonymous donor is shown as Anonymous in the event');
select is((select e.payload ->> 'effect' || '|' || (e.payload ->> 'source') || '|' || (e.payload ->> 'message') from kaistream.donation_events e join kaistream.donations d on d.id = e.donation_id where d.reference = 'kd_success'), 'confetti|paystack|hi there', 'the event carries effect, source and message');
select is(kaistream.settle_donation_success('kd_success', 'tx3', 1500, now(), 50000, 'KES'), 'already_succeeded', 'settling twice is idempotent');
select is((select count(*) from kaistream.donation_events e join kaistream.donations d on d.id = e.donation_id where d.reference = 'kd_success')::int, 1, 'and does not create a second event');
select is(kaistream.settle_donation_success('kd_missing', 'tx', 0, now(), 1, 'KES'), 'not_found', 'unknown reference');
select is(kaistream.settle_donation_success('kd_lowercase', 'tx4', 0, now(), 30000, 'kes'), 'succeeded', 'the currency comparison ignores case');
select is(kaistream.settle_donation_success('kd_session', 'tx5', 0, now(), 10000, 'KES'), 'succeeded', 'settle while a stream session is open');
select is((select d.session_id = s.id from kaistream.donations d, kaistream.stream_sessions s where d.reference = 'kd_session' and s.external_id = 'session00001'), true, 'the donation is tagged with the open stream session');
select is((select e.session_id = s.id from kaistream.donation_events e join kaistream.donations d on d.id = e.donation_id, kaistream.stream_sessions s where d.reference = 'kd_session' and s.external_id = 'session00001'), true, 'and so is its event');
select is(kaistream.settle_donation_success('kd_late_failed', 'tx6', 0, now(), 10000, 'KES'), 'succeeded', 'a failed donation can still settle (late webhook)');
select is(kaistream.settle_donation_success('kd_late_abandoned', 'tx7', 0, now(), 10000, 'KES'), 'succeeded', 'an abandoned donation can still settle (late webhook)');
select is(kaistream.settle_donation_success('kd_was_refunded', 'tx8', 0, now(), 10000, 'KES'), 'refunded', 'a refunded donation is never re-settled');
select is((select status from kaistream.donations where reference = 'kd_was_refunded'), 'refunded', 'and stays refunded');

-- ===== record_donation_outcome / flag_donation_review =====
select is(kaistream.record_donation_outcome('kd_outcome', 'failed'), 'updated', 'pending -> failed');
select is(kaistream.record_donation_outcome('kd_outcome', 'failed'), 'unchanged', 'repeating is a no-op');
select is(kaistream.record_donation_outcome('kd_outcome', 'abandoned'), 'unchanged', 'failed is not downgraded to abandoned');
select is(kaistream.record_donation_outcome('kd_success', 'failed'), 'unchanged', 'a succeeded donation is never marked failed');
select is((select status from kaistream.donations where reference = 'kd_success'), 'succeeded', 'and stays succeeded');
select is(kaistream.record_donation_outcome('kd_missing', 'failed'), 'not_found', 'unknown reference');
select throws_ok($$select kaistream.record_donation_outcome('kd_outcome', 'succeeded')$$, 'P0001', 'bad outcome', 'this function can never mark a donation succeeded');
select is(kaistream.flag_donation_review('kd_review', 'looks odd'), 'updated', 'a pending donation can be flagged');
select is((select status || '|' || review_note from kaistream.donations where reference = 'kd_review'), 'needs_review|looks odd', 'with the note');
select is(kaistream.flag_donation_review('kd_success', 'x'), 'unchanged', 'a succeeded donation cannot be flagged');

-- ===== settle_donation_refund =====
select is(kaistream.settle_donation_refund('kd_partial', 20000, 'KES'), 'partial', 'a partial refund');
select is((select status || '|' || refunded_minor from kaistream.donations where reference = 'kd_partial'), 'succeeded|20000', 'stays succeeded with the refunded amount recorded');
select is((select count(*) from kaistream.donation_events e join kaistream.donations d on d.id = e.donation_id where d.reference = 'kd_partial' and e.type = 'donation.refunded')::int, 0, 'no refund event until fully refunded');
select is(kaistream.settle_donation_refund('kd_partial', 30000, 'KES'), 'refunded', 'the remainder completes the refund');
select is((select status || '|' || refunded_minor || '|' || (refunded_at is not null) from kaistream.donations where reference = 'kd_partial'), 'refunded|50000|true', 'status refunded, amount accumulated, timestamp set');
select is((select count(*) from kaistream.donation_events e join kaistream.donations d on d.id = e.donation_id where d.reference = 'kd_partial' and e.type = 'donation.refunded')::int, 1, 'exactly one refund event');
select is(kaistream.settle_donation_refund('kd_partial', 100, 'KES'), 'already_refunded', 'refunding again is a no-op');
select is(kaistream.settle_donation_refund('kd_overrefund', 999999, 'KES'), 'refunded', 'an over-large refund is clamped');
select is((select refunded_minor from kaistream.donations where reference = 'kd_overrefund'), 10000::bigint, 'never beyond the donation amount');
select is(kaistream.settle_donation_refund('kd_unpaid_refund', 100, 'KES'), 'not_succeeded', 'only a succeeded donation can be refunded');
select is(kaistream.settle_donation_refund('kd_channel', 0, 'KES'), 'invalid_amount', 'zero refund rejected');
select is(kaistream.settle_donation_refund('kd_channel', null, 'KES'), 'invalid_amount', 'null refund rejected');
select is(kaistream.settle_donation_refund('kd_channel', 100, 'USD'), 'currency_mismatch', 'refund currency must match');
select is(kaistream.settle_donation_refund('kd_missing', 100, 'KES'), 'not_found', 'unknown reference');

-- ===== expire_pending_donations =====
select is(kaistream.expire_pending_donations(48) >= 1, true, 'old pending donations are expired');
select is((select status from kaistream.donations where reference = 'kd_old_pending'), 'abandoned', 'the 3-day-old pending donation became abandoned');
select is((select status from kaistream.donations where reference = 'kd_new_pending'), 'pending', 'a fresh pending donation is untouched');

-- ===== record_donation_channel =====
select lives_ok($$select kaistream.record_donation_channel('kd_channel', 'card')$$, 'record a channel');
select is((select channel from kaistream.donations where reference = 'kd_channel'), 'card', 'channel stored');
select lives_ok($$select kaistream.record_donation_channel('kd_channel', 'mobile_money')$$, 'a second call is harmless');
select is((select channel from kaistream.donations where reference = 'kd_channel'), 'card', 'the first recorded channel is kept');
select lives_ok($$select kaistream.record_donation_channel('kd_channel_pending', 'card')$$, 'recording on an unpaid donation is harmless');
select is((select channel from kaistream.donations where reference = 'kd_channel_pending'), null, 'but does nothing (verified payments only)');
select lives_ok($$select kaistream.record_donation_channel('kd_lowercase', 'Bad!')$$, 'an invalid channel is ignored');
select is((select channel from kaistream.donations where reference = 'kd_lowercase'), null, 'and not stored');

-- ===== legacy settlement functions (kept for old deployed code) =====
select is(kaistream.apply_donation_success('kd_legacy', 'txl', 10, now()), true, 'legacy success applies once');
select is(kaistream.apply_donation_success('kd_legacy', 'txl', 10, now()), false, 'and not twice');
select is(kaistream.apply_donation_refund('kd_legacy'), true, 'legacy refund applies once');
select is(kaistream.apply_donation_refund('kd_legacy'), false, 'and not twice');

-- ===== webhook claim state machine =====
select is(kaistream.claim_webhook_event('evt-1'), 'claimed', 'first delivery is claimed');
select is(kaistream.claim_webhook_event('evt-1'), 'in_progress', 'a concurrent delivery sees it in progress (Paystack retries later)');
select lives_ok($$select kaistream.complete_webhook_event('evt-1')$$, 'completing');
select is(kaistream.claim_webhook_event('evt-1'), 'duplicate', 'a completed event is a duplicate');
select lives_ok($$select kaistream.fail_webhook_event('evt-1', 'late failure')$$, 'failing an already-completed event');
select is(kaistream.claim_webhook_event('evt-1'), 'duplicate', 'does not reopen it');
select is(kaistream.claim_webhook_event('evt-2'), 'claimed', 'second event claimed');
select lives_ok($$select kaistream.fail_webhook_event('evt-2', 'database was down')$$, 'a failed attempt releases the claim');
select is((select claimed_at is null and last_error = 'database was down' and processed_at is null from kaistream.webhook_events where event_key = 'evt-2'), true, 'claim released, error recorded, not processed');
select is(kaistream.claim_webhook_event('evt-2'), 'claimed', 'the retry can claim it again');
select is((select attempts from kaistream.webhook_events where event_key = 'evt-2'), 2, 'attempts incremented');
update kaistream.webhook_events set claimed_at = now() - interval '10 minutes' where event_key = 'evt-2';
select is(kaistream.claim_webhook_event('evt-2'), 'claimed', 'a stale claim (crashed worker) can be taken over');
select is((select attempts from kaistream.webhook_events where event_key = 'evt-2'), 3, 'with attempts incremented again');
select throws_ok($$select kaistream.claim_webhook_event(repeat('x', 301))$$, 'P0001', 'bad event key', 'an over-long event key is rejected');

-- ===== rate limiter =====
select is(kaistream.rate_limit_hit('rl-a', 60, 2), true, 'hit 1 of 2 allowed');
select is(kaistream.rate_limit_hit('rl-a', 60, 2), true, 'hit 2 of 2 allowed');
select is(kaistream.rate_limit_hit('rl-a', 60, 2), false, 'hit 3 is over the limit');
select is(kaistream.rate_limit_hit('rl-b', 60, 2), true, 'another key has its own counter');
select throws_ok($$select kaistream.rate_limit_hit('rl-c', 0, 1)$$, 'P0001', 'bad rate limit arguments', 'window must be at least 1 second');
select throws_ok($$select kaistream.rate_limit_hit('rl-c', 7200, 1)$$, 'P0001', 'bad rate limit arguments', 'window must be at most 1 hour');
select throws_ok($$select kaistream.rate_limit_hit('rl-c', 60, 0)$$, 'P0001', 'bad rate limit arguments', 'max must be at least 1');

select * from finish();
rollback;
