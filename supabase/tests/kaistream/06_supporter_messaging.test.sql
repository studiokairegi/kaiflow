-- Supporter messaging: eligibility, one-time claims, device cap, isolation, idempotency, creator inbox, blocking.
-- Run with: supabase test db   (needs the local stack: supabase start). NOT YET EXECUTED: see docs/PHASE_F.md.
begin;
select plan(95);
insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', 'a0000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'owner@test.local'),
  ('00000000-0000-0000-0000-000000000000', 'a0000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'other@test.local');
update kaistream.creators set owner_user_id = 'a0000000-0000-4000-8000-000000000001' where slug = 'studiokairegi';
insert into kaistream.donations (creator_id, reference, amount_minor, currency, donor_name, donor_email, is_anonymous, status, paid_at)
select c.id, v.ref, v.amt, 'KES', v.nm, v.em, v.anon, v.st, case when v.st in ('succeeded','refunded') then now() end
from kaistream.creators c, (values
  ('kd_m_a1', 10000, 'Amina', 'amina@example.com', false, 'succeeded'),
  ('kd_m_a2', 20000, 'Amina', 'amina@example.com', false, 'succeeded'),
  ('kd_m_a3', 30000, 'Amina', 'amina@example.com', false, 'succeeded'),
  ('kd_m_a4', 40000, 'Amina', 'amina@example.com', false, 'succeeded'),
  ('kd_m_a5', 5000,  'Amina', 'amina@example.com', false, 'pending'),
  ('kd_m_anon', 10000, 'Secret Name', 'anon@example.com', true, 'succeeded'),
  ('kd_m_norm', 10000, 'Norma', ' NORM@Example.com ', false, 'succeeded'),
  ('kd_m_ref', 10000, 'Rita', 'rita@example.com', false, 'refunded'),
  ('kd_m_bob', 10000, 'Bob', 'bob@example.com', false, 'succeeded'),
  ('kd_m_blk', 10000, 'Blocky', 'blocked@example.com', false, 'succeeded'),
  ('kd_m_pend', 10000, 'Pam', 'pam@example.com', false, 'pending'),
  ('kd_m_fail', 10000, 'Fred', 'fred@example.com', false, 'failed'),
  ('kd_m_aband', 10000, 'Abe', 'abe@example.com', false, 'abandoned'),
  ('kd_m_rev', 10000, 'Rev', 'rev@example.com', false, 'needs_review')
) as v(ref, amt, nm, em, anon, st);
insert into kaistream.supporters (creator_id, email_normalized, display_name, blocked_at) select id, 'blocked@example.com', 'Blocky', now() from kaistream.creators;

set local role service_role;

-- ===== claiming a conversation: eligibility comes from the donation row itself =====
select is(kaistream.claim_conversation('kd_m_nope', '1111111111111111111111111111111111111111111111111111111111111111') ->> 'status', 'not_found', 'an unknown reference cannot start a conversation');
select is(kaistream.claim_conversation('kd_m_pend', '1111111111111111111111111111111111111111111111111111111111111111') ->> 'status', 'not_eligible', 'a pending donation is not eligible');
select is(kaistream.claim_conversation('kd_m_fail', '1111111111111111111111111111111111111111111111111111111111111111') ->> 'status', 'not_eligible', 'a failed donation is not eligible');
select is(kaistream.claim_conversation('kd_m_aband', '1111111111111111111111111111111111111111111111111111111111111111') ->> 'status', 'not_eligible', 'an abandoned donation is not eligible');
select is(kaistream.claim_conversation('kd_m_rev', '1111111111111111111111111111111111111111111111111111111111111111') ->> 'status', 'not_eligible', 'a donation under review is not eligible');
select is((select count(*) from kaistream.supporters where email_normalized in ('pam@example.com','fred@example.com','abe@example.com','rev@example.com'))::int, 0, 'refused claims leave no supporter behind');
select throws_ok($$select kaistream.claim_conversation('kd_m_a1', 'not-a-hash')$$, 'P0001', 'bad token hash', 'the session hash must be 64 hex characters');
select is(kaistream.claim_conversation('kd_m_blk', '1111111111111111111111111111111111111111111111111111111111111111') ->> 'status', 'blocked', 'a blocked supporter cannot claim again by donating again');
select is((select count(*) from kaistream.conversations c join kaistream.supporters s on s.id = c.supporter_id where s.email_normalized = 'blocked@example.com')::int, 0, 'and no conversation is created for them');
select is(kaistream.claim_conversation('kd_m_a1', '1111111111111111111111111111111111111111111111111111111111111111') ->> 'status', 'ok', 'a succeeded donation can claim a conversation');
select is((select display_name || '|' || email_normalized from kaistream.supporters where email_normalized = 'amina@example.com'), 'Amina|amina@example.com', 'the supporter is created from the donation');
select is(kaistream.claim_conversation('kd_m_a1', '2222222222222222222222222222222222222222222222222222222222222222') ->> 'status', 'already_claimed', 'one donation reference can be exchanged only once');
select is(kaistream.claim_conversation('kd_m_a1', '1111111111111111111111111111111111111111111111111111111111111111') ->> 'status', 'ok', 'a repeat of the SAME claim (same secret) is answered ok: a lost response, a browser retry or a double tap no longer locks the donor out');
select is((kaistream.claim_conversation('kd_m_a1', '1111111111111111111111111111111111111111111111111111111111111111') ->> 'conversation_id')::uuid, (select cv.id from kaistream.conversations cv join kaistream.supporters s on s.id = cv.supporter_id where s.email_normalized = 'amina@example.com'), 'and it answers with the same conversation');
select is((select count(*) from kaistream.supporter_sessions where token_hash = '1111111111111111111111111111111111111111111111111111111111111111')::int, 1, 'a repeated claim creates no second session');
select is((select count(*) from kaistream.conversation_claims where donation_id = (select id from kaistream.donations where reference = 'kd_m_a1'))::int, 1, 'and no second claim row');
select is(kaistream.claim_conversation('kd_m_ref', '3333333333333333333333333333333333333333333333333333333333333333') ->> 'status', 'ok', 'a refunded donor stays eligible (a refund can only follow a success)');
select is(kaistream.claim_conversation('kd_m_anon', '4444444444444444444444444444444444444444444444444444444444444444') ->> 'status', 'ok', 'an anonymous donor can message');
select is((select display_name from kaistream.supporters where email_normalized = 'anon@example.com'), 'Anonymous supporter', 'and their donation name is not revealed to the creator');
select is(kaistream.claim_conversation('kd_m_norm', '5555555555555555555555555555555555555555555555555555555555555555') ->> 'status', 'ok', 'claim with an untidy email');
select is((select count(*) from kaistream.supporters where email_normalized = 'norm@example.com')::int, 1, 'the email is trimmed and lower-cased');

-- ===== at most 3 active devices per supporter =====
update kaistream.supporter_sessions set created_at = now() - interval '4 minutes' where token_hash = '1111111111111111111111111111111111111111111111111111111111111111';
select is(kaistream.claim_conversation('kd_m_a2', '6666666666666666666666666666666666666666666666666666666666666666') ->> 'status', 'ok', 'second device (second donation, same supporter)');
select is((select count(*) from kaistream.conversations c join kaistream.supporters s on s.id = c.supporter_id where s.email_normalized = 'amina@example.com')::int, 1, 'a second donation rejoins the same conversation');
update kaistream.supporter_sessions set created_at = now() - interval '3 minutes' where token_hash = '6666666666666666666666666666666666666666666666666666666666666666';
select is(kaistream.claim_conversation('kd_m_a3', '7777777777777777777777777777777777777777777777777777777777777777') ->> 'status', 'ok', 'third device');
update kaistream.supporter_sessions set created_at = now() - interval '2 minutes' where token_hash = '7777777777777777777777777777777777777777777777777777777777777777';
select is(kaistream.claim_conversation('kd_m_a4', '8888888888888888888888888888888888888888888888888888888888888888') ->> 'status', 'ok', 'fourth device');
select is((select count(*) from kaistream.supporter_sessions ss join kaistream.supporters s on s.id = ss.supporter_id where s.email_normalized = 'amina@example.com' and ss.revoked_at is null)::int, 3, 'only 3 sessions stay active');
select is(kaistream.supporter_context('1111111111111111111111111111111111111111111111111111111111111111'), null, 'the oldest device was signed out');
select is(kaistream.claim_conversation('kd_m_a1', '1111111111111111111111111111111111111111111111111111111111111111') ->> 'status', 'already_claimed', 'a REVOKED session is not revived by repeating its claim');
select isnt(kaistream.supporter_context('8888888888888888888888888888888888888888888888888888888888888888'), null, 'the newest device works');

-- ===== session resolution =====
select is(kaistream.supporter_context('9999999999999999999999999999999999999999999999999999999999999999'), null, 'an unknown session resolves to nothing');
select is(kaistream.supporter_context('8888888888888888888888888888888888888888888888888888888888888888') ->> 'blocked', 'false', 'a valid session resolves to its own conversation');
update kaistream.supporter_sessions set expires_at = now() - interval '1 second' where token_hash = '7777777777777777777777777777777777777777777777777777777777777777';
select is(kaistream.supporter_context('7777777777777777777777777777777777777777777777777777777777777777'), null, 'an expired session resolves to nothing');
select is(kaistream.claim_conversation('kd_m_a3', '7777777777777777777777777777777777777777777777777777777777777777') ->> 'status', 'already_claimed', 'and an EXPIRED session is not revived by repeating its claim either');
update kaistream.supporter_sessions set last_used_at = now() - interval '10 minutes', expires_at = now() + interval '1 day' where token_hash = '8888888888888888888888888888888888888888888888888888888888888888';
select isnt(kaistream.supporter_context('8888888888888888888888888888888888888888888888888888888888888888'), null, 'a session close to its end still works');
select is((select expires_at > now() + interval '29 days' from kaistream.supporter_sessions where token_hash = '8888888888888888888888888888888888888888888888888888888888888888'), true, 'using it after 5 idle minutes slides the expiry out to 30 days from now (it used to stay fixed at the claim)');
update kaistream.supporter_sessions set last_used_at = now() - interval '1 minute', expires_at = now() + interval '1 day' where token_hash = '8888888888888888888888888888888888888888888888888888888888888888';
select isnt(kaistream.supporter_context('8888888888888888888888888888888888888888888888888888888888888888'), null, 'a use within the last 5 minutes');
select is((select expires_at < now() + interval '2 days' from kaistream.supporter_sessions where token_hash = '8888888888888888888888888888888888888888888888888888888888888888'), true, 'writes nothing (no update on every poll)');
update kaistream.supporter_sessions set last_used_at = now() - interval '10 minutes', expires_at = now() + interval '90 days' where token_hash = '8888888888888888888888888888888888888888888888888888888888888888';
select isnt(kaistream.supporter_context('8888888888888888888888888888888888888888888888888888888888888888'), null, 'a session with a longer life than 30 days');
select is((select expires_at > now() + interval '89 days' from kaistream.supporter_sessions where token_hash = '8888888888888888888888888888888888888888888888888888888888888888'), true, 'is never shortened');

-- ===== posting =====
select is(kaistream.supporter_post_message('9999999999999999999999999999999999999999999999999999999999999999', 'hi', 'k0') ->> 'status', 'unauthorized', 'an unknown session cannot post');
select is(kaistream.supporter_post_message('8888888888888888888888888888888888888888888888888888888888888888', 'Hello from Amina', 'k1') ->> 'status', 'ok', 'a supporter can post');
select is(kaistream.supporter_post_message('8888888888888888888888888888888888888888888888888888888888888888', 'Different text', 'k1') ->> 'duplicate', 'true', 'a retry with the same client key is recognised');
select is((select count(*) from kaistream.messages where body in ('Hello from Amina', 'Different text'))::int, 1, 'and stores nothing new');
select is((select count(*) from kaistream.notification_events where kind = 'supporter_message')::int, 1, 'exactly one notification for the message, even after the retry');
select is((select dedupe_key = 'msg:' || ref_id from kaistream.notification_events limit 1), true, 'the notification is keyed by message id');
select is((select creator_unread || '|' || last_preview from kaistream.conversations c join kaistream.supporters s on s.id = c.supporter_id where s.email_normalized = 'amina@example.com'), '1|Hello from Amina', 'the creator unread counter and preview update');
select is(kaistream.supporter_post_message('8888888888888888888888888888888888888888888888888888888888888888', '   ', 'k2') ->> 'status', 'invalid', 'a blank message is rejected');
select is(kaistream.supporter_post_message('8888888888888888888888888888888888888888888888888888888888888888', repeat('x', 2001), 'k3') ->> 'status', 'invalid', 'a message over 2000 characters is rejected');
select is(kaistream.supporter_post_message('8888888888888888888888888888888888888888888888888888888888888888', repeat('x', 2000), 'k4') ->> 'status', 'ok', 'exactly 2000 characters is accepted');
select is(kaistream.supporter_post_message('8888888888888888888888888888888888888888888888888888888888888888', 'no key one', null) ->> 'status', 'ok', 'a message without a client key is accepted');
select is(kaistream.supporter_post_message('8888888888888888888888888888888888888888888888888888888888888888', 'no key two', null) ->> 'duplicate', 'false', 'and a second keyless message is not treated as a duplicate');
select is((select count(*) from kaistream.donation_events)::int, 0, 'private messages never reach the overlay feed (donation_events)');

-- ===== isolation between supporters =====
select is(kaistream.claim_conversation('kd_m_bob', '0000000000000000000000000000000000000000000000000000000000000000') ->> 'status', 'ok', 'a different supporter');
select is(kaistream.supporter_post_message('0000000000000000000000000000000000000000000000000000000000000000', 'bob-secret-text', 'b1') ->> 'status', 'ok', 'posts in their own conversation');
select is(position('bob-secret-text' in (kaistream.supporter_messages('8888888888888888888888888888888888888888888888888888888888888888') -> 'messages')::text), 0, 'Amina cannot see Bob''s messages');
select is(position('Hello from Amina' in (kaistream.supporter_messages('0000000000000000000000000000000000000000000000000000000000000000') -> 'messages')::text), 0, 'Bob cannot see Amina''s messages');
select is(jsonb_array_length(kaistream.supporter_messages('0000000000000000000000000000000000000000000000000000000000000000') -> 'messages'), 1, 'Bob sees exactly his own message');

-- ===== reading =====
select is(kaistream.supporter_messages('9999999999999999999999999999999999999999999999999999999999999999') ->> 'status', 'unauthorized', 'an unknown session cannot read');
select is((kaistream.supporter_messages('8888888888888888888888888888888888888888888888888888888888888888') -> 'messages' -> 0 ->> 'body'), 'Hello from Amina', 'messages come oldest first');
select is(jsonb_array_length(kaistream.supporter_messages('8888888888888888888888888888888888888888888888888888888888888888', (select min(id) from kaistream.messages where body = 'Hello from Amina'), null, 50) -> 'messages'), 3, 'the after cursor returns only newer messages');
select is(jsonb_array_length(kaistream.supporter_messages('8888888888888888888888888888888888888888888888888888888888888888', null, null, 1) -> 'messages'), 1, 'the page size is respected');

-- ===== sign-out and the one-claim-per-donation table =====
select lives_ok($$select kaistream.supporter_logout('0000000000000000000000000000000000000000000000000000000000000000')$$, 'a supporter can sign a device out');
select is(kaistream.supporter_context('0000000000000000000000000000000000000000000000000000000000000000'), null, 'a signed-out device resolves to nothing');
select is(kaistream.supporter_messages('0000000000000000000000000000000000000000000000000000000000000000') ->> 'status', 'unauthorized', 'and can no longer read');
select is((select count(*) from kaistream.conversation_claims)::int, 8, 'one claim row exists per successfully exchanged donation (refused and repeated attempts left none)');

do $$ begin perform set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000001","role":"authenticated"}', true); perform set_config('request.jwt.claim.sub', 'a0000000-0000-4000-8000-000000000001', true); end $$; set local role authenticated;

-- ===== creator inbox =====
select is(jsonb_array_length(kaistream.creator_list_conversations()), 2, 'the inbox lists conversations that have messages (two supporters)');
select is(jsonb_array_length(kaistream.creator_list_conversations('amina')), 1, 'search by name');
select is(jsonb_array_length(kaistream.creator_list_conversations('bob-secret')), 1, 'search inside the last message preview');
select is(jsonb_array_length(kaistream.creator_list_conversations('%')), 0, 'a percent sign in a search is literal, not a wildcard');
select is(jsonb_array_length(kaistream.creator_list_conversations('_')), 0, 'an underscore in a search is literal, not a wildcard');
select is(kaistream.creator_unread_total(), 2, 'two conversations have unread supporter messages');
select is(kaistream.creator_get_conversation((kaistream.creator_list_conversations('amina') -> 0 ->> 'id')::uuid) -> 'donations' -> 'summary' ->> 'count', '4', 'the supporter''s history counts verified donations only (the pending one is excluded)');
select is(kaistream.creator_get_conversation((kaistream.creator_list_conversations('amina') -> 0 ->> 'id')::uuid) -> 'donations' -> 'summary' ->> 'gross_minor', '100000', 'and sums their amounts');
select is(kaistream.creator_get_conversation((kaistream.creator_list_conversations('amina') -> 0 ->> 'id')::uuid) -> 'supporter' ->> 'name', 'Amina', 'the creator sees the supporter display name');
select throws_ok($$select kaistream.creator_get_conversation('00000000-0000-4000-8000-0000000000ff')$$, 'P0001', 'conversation not found', 'an unknown conversation id is refused');
select lives_ok($$select kaistream.creator_mark_read((kaistream.creator_list_conversations('amina') -> 0 ->> 'id')::uuid, false)$$, 'mark read');
select is(kaistream.creator_unread_total(), 1, 'the unread count drops');
select lives_ok($$select kaistream.creator_mark_read((kaistream.creator_list_conversations('amina') -> 0 ->> 'id')::uuid, true)$$, 'mark unread');
select is(kaistream.creator_unread_total(), 2, 'and rises again');

-- ===== creator replies =====
select is(kaistream.creator_send_message((kaistream.creator_list_conversations('amina') -> 0 ->> 'id')::uuid, 'Thank you Amina!', 'c1') ->> 'status', 'ok', 'the creator can reply');
select is(kaistream.creator_send_message((kaistream.creator_list_conversations('amina') -> 0 ->> 'id')::uuid, 'Thank you Amina!', 'c1') ->> 'duplicate', 'true', 'a retried reply is not stored twice');
select is(kaistream.creator_send_message((kaistream.creator_list_conversations('amina') -> 0 ->> 'id')::uuid, '  ', 'c2') ->> 'status', 'invalid', 'a blank reply is rejected');
set local role service_role;
select is((select supporter_unread || '|' || creator_unread from kaistream.conversations c join kaistream.supporters s on s.id = c.supporter_id where s.email_normalized = 'amina@example.com'), '1|0', 'a reply marks the supporter unread and the thread read for the creator');
do $$ begin perform set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000001","role":"authenticated"}', true); perform set_config('request.jwt.claim.sub', 'a0000000-0000-4000-8000-000000000001', true); end $$; set local role authenticated; set local role authenticated;
select throws_ok($$select kaistream.creator_send_message('00000000-0000-4000-8000-0000000000ff', 'x', 'c9')$$, 'P0001', 'conversation not found', 'replying to an unknown conversation is refused');

-- ===== closing and reopening =====
select lives_ok($$select kaistream.creator_set_conversation_status((kaistream.creator_list_conversations('amina') -> 0 ->> 'id')::uuid, 'closed')$$, 'close the conversation');
select throws_ok($$select kaistream.creator_set_conversation_status((kaistream.creator_list_conversations('amina') -> 0 ->> 'id')::uuid, 'archived')$$, 'P0001', 'invalid status', 'only open or closed are valid');

set local role service_role;
select is(kaistream.supporter_post_message('8888888888888888888888888888888888888888888888888888888888888888', 'still there?', 'k9') ->> 'status', 'closed', 'a supporter cannot post into a closed conversation');
do $$ begin perform set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000001","role":"authenticated"}', true); perform set_config('request.jwt.claim.sub', 'a0000000-0000-4000-8000-000000000001', true); end $$; set local role authenticated;
select is(kaistream.creator_send_message((kaistream.creator_list_conversations('amina') -> 0 ->> 'id')::uuid, 'Reopening', 'c3') ->> 'status', 'ok', 'a creator reply reopens a closed conversation');
set local role service_role;
select is(kaistream.supporter_post_message('8888888888888888888888888888888888888888888888888888888888888888', 'thanks!', 'k10') ->> 'status', 'ok', 'and the supporter can write again');

-- ===== blocking ends sessions immediately =====
do $$ begin perform set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000001","role":"authenticated"}', true); perform set_config('request.jwt.claim.sub', 'a0000000-0000-4000-8000-000000000001', true); end $$; set local role authenticated;
select lives_ok($$select kaistream.creator_set_blocked((kaistream.creator_list_conversations('amina') -> 0 ->> 'supporter_id')::uuid, true)$$, 'block a supporter');
select is(jsonb_array_length(kaistream.creator_list_conversations()), 2, 'the owner still sees the thread (history is kept)');
set local role service_role;
select is(kaistream.supporter_context('8888888888888888888888888888888888888888888888888888888888888888'), null, 'blocking revokes every active session at once');
select is(kaistream.supporter_post_message('8888888888888888888888888888888888888888888888888888888888888888', 'let me in', 'k11') ->> 'status', 'unauthorized', 'a blocked supporter''s old device can no longer post');
select is(kaistream.claim_conversation('kd_m_a5', '1111111111111111111111111111111111111111111111111111111111111111') ->> 'status', 'not_eligible', 'and a pending donation still cannot be used to get back in');
select is((select count(*) from kaistream.supporter_sessions ss join kaistream.supporters s on s.id = ss.supporter_id where s.email_normalized = 'amina@example.com' and ss.revoked_at is null)::int, 0, 'no active session remains for a blocked supporter');

select * from finish();
rollback;
