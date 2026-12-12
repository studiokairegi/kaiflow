-- Owner RPC validation (alert style, goal, profile, links, token) and the dashboard numbers.
-- Run with: supabase test db   (needs the local stack: supabase start). NOT YET EXECUTED: see docs/PHASE_F.md.
begin;
select plan(80);
insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', 'a0000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'owner@test.local'),
  ('00000000-0000-0000-0000-000000000000', 'a0000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'other@test.local');
update kaistream.creators set owner_user_id = 'a0000000-0000-4000-8000-000000000001' where slug = 'studiokairegi';
-- Dashboard-number fixtures. paid_at 2026-11-10 21:30 UTC = 2026-11-11 00:30 in Nairobi (tests the day bucketing).
insert into kaistream.donations (creator_id, reference, amount_minor, currency, donor_name, donor_email, status, paid_at, fee_minor, refunded_minor, channel)
select c.id, v.ref, v.amt, 'KES', v.nm, v.em, v.st, case when v.st in ('succeeded','refunded') then '2026-11-10 21:30:00+00'::timestamptz end, v.fee, v.rf, v.ch
from kaistream.creators c, (values
  ('kd_ov_1', 50000, 'Amina', 'amina@example.com', 'succeeded', 1500, 0,     'card'),
  ('kd_ov_2', 20000, 'Amina', 'Amina@Example.com', 'succeeded', 600,  0,     null),
  ('kd_ov_3', 10000, 'Bob',   'bob@example.com',   'refunded',  300,  10000, null),
  ('kd_ov_4', 99999, 'Pend',  'pend@example.com',  'pending',   null, 0,     null),
  ('kd_ov_5', 5000,  'Fail',  'fail@example.com',  'failed',    null, 0,     null)
) as v(ref, amt, nm, em, st, fee, rf, ch);

do $$ begin perform set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000001","role":"authenticated"}', true); perform set_config('request.jwt.claim.sub', 'a0000000-0000-4000-8000-000000000001', true); end $$; set local role authenticated;

-- ===== save_alert_style =====
select throws_ok($$select kaistream.save_alert_style('{"position":"middle"}')$$, 'P0001', 'invalid position', 'unknown overlay position rejected');
select throws_ok($$select kaistream.save_alert_style('{"accent":"red"}')$$, 'P0001', 'invalid accent colour', 'accent must be a #rrggbb colour');
select throws_ok($$select kaistream.save_alert_style('[]')$$, 'P0001', 'invalid settings', 'settings must be an object');
select throws_ok($$select kaistream.save_alert_style(('{"x":"' || repeat('a', 9000) || '"}')::jsonb)$$, 'P0001', 'invalid settings', 'oversized settings rejected');
select throws_ok($$select kaistream.save_alert_style('{"volume":"loud"}')$$, 'P0001', 'setting volume must be a number', 'a numeric setting must be a number');
select throws_ok($$select kaistream.save_alert_style('{"tts":"yes"}')$$, 'P0001', 'setting tts must be true or false', 'a boolean setting must be a boolean');
select throws_ok($$select kaistream.save_alert_style('{"blocked_words":"bad"}')$$, 'P0001', 'blocked_words must be a list', 'blocked words must be a list');
select lives_ok($$select kaistream.save_alert_style('{"duration_ms":999999,"volume":5,"min_amount_minor":-5,"accent":"#00FF00","unknown_key":"dropped"}')$$, 'out-of-range values are clamped, not rejected');
select is((select alert_settings ->> 'duration_ms' from kaistream.creators), '30000', 'duration clamped to 30 s');
select is((select alert_settings ->> 'volume' from kaistream.creators), '1', 'volume clamped to 1');
select is((select alert_settings ->> 'min_amount_minor' from kaistream.creators), '0', 'minimum clamped to 0');
select is((select alert_settings ? 'unknown_key' from kaistream.creators), false, 'unknown keys are dropped (the owner cannot store arbitrary JSON)');
select lives_ok($$select kaistream.save_alert_style('{"blocked_words":["  ok ","ok","x","bad word"]}')$$, 'blocked words');
select is((select jsonb_array_length(alert_settings -> 'blocked_words') from kaistream.creators), 2, 'blocked words are trimmed, de-duplicated and short ones dropped');
select is((select alert_settings -> 'blocked_words' @> '["ok","bad word"]'::jsonb from kaistream.creators), true, 'with the right entries');
select lives_ok($$select kaistream.save_alert_style('{}')$$, 'saving an empty object');
select is((select alert_settings ->> 'accent' from kaistream.creators), '#00FF00', 'omitted settings keep their previous value');

-- ===== set_overlay_control + preservation of pause/skip across a style save =====
select lives_ok($$select kaistream.set_overlay_control(true, true)$$, 'pause and skip');
select is((select (alert_settings ->> 'paused') || '|' || (alert_settings ->> 'skip_nonce') from kaistream.creators), 'true|1', 'paused, skip nonce 1');
select lives_ok($$select kaistream.set_overlay_control(null, true)$$, 'skip again, leave pause alone');
select is((select (alert_settings ->> 'paused') || '|' || (alert_settings ->> 'skip_nonce') from kaistream.creators), 'true|2', 'pause unchanged, nonce 2');
select lives_ok($$select kaistream.save_alert_style('{"accent":"#112233"}')$$, 'saving the style while paused');
select is((select (alert_settings ->> 'paused') || '|' || (alert_settings ->> 'skip_nonce') || '|' || (alert_settings ->> 'accent') from kaistream.creators), 'true|2|#112233', 'a style save never clobbers pause or skip state');
select lives_ok($$select kaistream.set_overlay_control(false, false)$$, 'resume');
select is((select alert_settings ->> 'paused' from kaistream.creators), 'false', 'resumed');

-- ===== save_goal =====
select throws_ok($$select kaistream.save_goal('{"title":""}')$$, 'P0001', 'goal title must be 1 to 60 characters', 'empty goal title rejected');
select throws_ok($$select kaistream.save_goal(jsonb_build_object('title', repeat('t', 61)))$$, 'P0001', 'goal title must be 1 to 60 characters', 'over-long goal title rejected');
select throws_ok($$select kaistream.save_goal('[]')$$, 'P0001', 'invalid goal', 'goal must be an object');
select throws_ok($$select kaistream.save_goal('{"enabled":"yes"}')$$, 'P0001', 'setting enabled must be true or false', 'goal flag must be boolean');
select throws_ok($$select kaistream.save_goal('{"since":"garbage"}')$$, '22007', null, 'an unparseable start date is rejected');
select lives_ok($$select kaistream.save_goal('{"enabled":true,"title":"New camera","target_minor":5}')$$, 'a valid goal');
select is((select (goal ->> 'enabled') || '|' || (goal ->> 'title') || '|' || (goal ->> 'target_minor') from kaistream.creators), 'true|New camera|100', 'saved; a tiny target is raised to the minimum of 100');
select lives_ok($$select kaistream.save_goal('{"title":"A\u0001B"}')$$, 'control characters in a title');
select is((select goal ->> 'title' from kaistream.creators), 'AB', 'are stripped');

-- ===== save_profile =====
select throws_ok($$select kaistream.save_profile('{"display_name":"  "}')$$, 'P0001', 'display name must be 1 to 60 characters', 'blank display name rejected');
select throws_ok($$select kaistream.save_profile(jsonb_build_object('display_name', 'ok', 'bio', repeat('b', 281)))$$, 'P0001', 'bio must be at most 280 characters', 'over-long bio rejected');
select throws_ok($$select kaistream.save_profile('"text"')$$, 'P0001', 'invalid profile', 'profile must be an object');
select lives_ok($$select kaistream.save_profile('{"display_name":" Kairegi\u0007 ","bio":"line one\nline two"}')$$, 'a valid profile');
select is((select display_name || '|' || bio from kaistream.creators), 'Kairegi|line one line two', 'trimmed, control characters removed, newlines flattened');

-- ===== save_donation_link =====
select throws_ok($$select kaistream.save_donation_link('{"slug":"launch-week","name":""}')$$, 'P0001', 'name must be 1 to 60 characters', 'link name required');
select throws_ok($$select kaistream.save_donation_link('{"slug":"dashboard","name":"x"}')$$, 'P0001', 'link address must be 3 to 40 letters, numbers or hyphens', 'reserved slug rejected');
select throws_ok($$select kaistream.save_donation_link('{"slug":"A!","name":"x"}')$$, 'P0001', 'link address must be 3 to 40 letters, numbers or hyphens', 'malformed slug rejected');
select throws_ok($$select kaistream.save_donation_link('{"slug":"too-low","name":"x","suggested_amounts":[10]}')$$, 'P0001', 'suggested amount 10 is outside the allowed range 50-500000', 'a suggested amount below the creator minimum is rejected');
select throws_ok($$select kaistream.save_donation_link('{"slug":"too-many","name":"x","suggested_amounts":[100,200,300,400,500,600,700,800,900]}')$$, 'P0001', 'at most 8 suggested amounts', 'more than 8 suggested amounts rejected');
select throws_ok($$select kaistream.save_donation_link('{"slug":"low-min","name":"x","min_amount_minor":100}')$$, 'P0001', 'minimum is outside the creator limits', 'a link cannot go below the creator minimum');
select throws_ok($$select kaistream.save_donation_link('{"slug":"high-max","name":"x","max_amount_minor":999999999999}')$$, 'P0001', 'maximum is outside the creator limits', 'a link cannot go above the creator maximum');
select throws_ok($$select kaistream.save_donation_link('{"slug":"inverted","name":"x","min_amount_minor":10000,"max_amount_minor":8000}')$$, 'P0001', 'maximum must be at least the minimum', 'max below min rejected');
select lives_ok($$select kaistream.save_donation_link('{"slug":"launch-week","name":"Launch week","suggested_amounts":[200,500],"allow_message":false}')$$, 'create a link');
select is((select suggested_amounts from kaistream.donation_links where slug = 'launch-week'), array[200, 500], 'amounts stored');
select is((select allow_message from kaistream.donation_links where slug = 'launch-week'), false, 'message box setting stored');
select throws_ok($$select kaistream.save_donation_link('{"slug":"launch-week","name":"again"}')$$, 'P0001', 'that link address is already used', 'duplicate slug rejected with a friendly message');
select is(kaistream.save_donation_link(jsonb_build_object('id', (select id from kaistream.donation_links where slug = 'launch-week'), 'name', 'Renamed', 'is_active', false, 'slug', 'ignored-slug')), (select id from kaistream.donation_links where slug = 'launch-week'), 'updating returns the same id');
select is((select name || '|' || is_active || '|' || slug from kaistream.donation_links where name = 'Renamed'), 'Renamed|false|launch-week', 'renamed and disabled; the slug can never change');
select throws_ok($$select kaistream.save_donation_link('{"id":"00000000-0000-4000-8000-0000000000ff","name":"x"}')$$, 'P0001', 'link not found', 'updating an unknown link fails');
select throws_ok($$select kaistream.save_donation_link('{"slug":"null-amount","name":"x","suggested_amounts":[200,null]}')$$, '23514', null, 'the RPC cannot store a NULL suggested amount (the range check alone would let it through; the table constraint stops it)');
select is((select count(*) from kaistream.donation_links where slug = 'null-amount')::int, 0, 'and nothing was stored');

-- ===== dashboard numbers =====
reset role;
update kaistream.donations set link_id = (select id from kaistream.donation_links where slug = 'launch-week') where reference = 'kd_ov_1';
do $$ begin perform set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000001","role":"authenticated"}', true); perform set_config('request.jwt.claim.sub', 'a0000000-0000-4000-8000-000000000001', true); end $$; set local role authenticated;
select is((kaistream.dashboard_overview(null, null, 'UTC') ->> 'gross_minor')::bigint, 80000::bigint, 'gross = succeeded + refunded donations only (pending and failed never count as money)');
select is((kaistream.dashboard_overview(null, null, 'UTC') ->> 'fees_minor')::bigint, 2400::bigint, 'fees summed over verified donations');
select is((kaistream.dashboard_overview(null, null, 'UTC') ->> 'refunded_minor')::bigint, 10000::bigint, 'refunded amount');
select is((kaistream.dashboard_overview(null, null, 'UTC') ->> 'count')::int, 3, 'three verified donations');
select is((kaistream.dashboard_overview(null, null, 'UTC') -> 'statuses') ->> 'pending', '1', 'status counts include pending');
select is((kaistream.dashboard_overview(null, null, 'UTC') -> 'statuses') ->> 'failed', '1', 'and failed');
select is((kaistream.dashboard_overview(null, null, 'UTC') -> 'supporters') ->> 'unique', '2', 'unique supporters are counted case-insensitively by email');
select is((kaistream.dashboard_overview(null, null, 'UTC') -> 'supporters') ->> 'returning', '1', 'one returning supporter');
select is(kaistream.dashboard_overview(null, null, 'UTC') -> 'channels' -> 0 ->> 'channel', 'card', 'channels ordered by gross, largest first');
select is((kaistream.dashboard_overview(null, null, 'UTC') -> 'channels' -> 1 ->> 'channel') || '|' || (kaistream.dashboard_overview(null, null, 'UTC') -> 'channels' -> 1 ->> 'gross_minor'), 'unknown|30000', 'donations without a recorded channel are grouped as unknown');
select is(kaistream.dashboard_overview(null, null, 'UTC') -> 'daily' -> 0 ->> 'day', '2026-11-10', 'the day bucket follows the requested time zone (UTC)');
select is(kaistream.dashboard_overview(null, null, 'Africa/Nairobi') -> 'daily' -> 0 ->> 'day', '2026-11-11', 'Nairobi is 3 hours ahead: the same payment falls on the next day');
select is(kaistream.dashboard_overview(null, null, 'Mars/Phobos') -> 'daily' -> 0 ->> 'day', '2026-11-11', 'an unknown time zone falls back to Africa/Nairobi');
select is((kaistream.dashboard_overview('2026-11-10 21:00:00+00', '2026-11-10 22:00:00+00', 'UTC') ->> 'count')::int, 3, 'a date range containing the payments includes them');
select is((kaistream.dashboard_overview('2100-01-01', '2100-02-01', 'UTC') ->> 'gross_minor')::bigint, 0::bigint, 'a range with no payments is zero');
select is(kaistream.dashboard_overview(null, null, 'UTC') ->> 'currency', 'KES', 'currency reported');
select is((kaistream.dashboard_links() -> 'default' ->> 'count')::int, 2, 'the default page counts donations without a link');
select is((kaistream.dashboard_links() -> 'links' -> 0 ->> 'count') || '|' || (kaistream.dashboard_links() -> 'links' -> 0 ->> 'gross_minor'), '1|50000', 'a link counts the donations made through it');

-- ===== overlay token and test alert =====
select matches(kaistream.rotate_overlay_token(), '^[0-9a-f]{48}$', 'the overlay token is 192 random bits, shown once');
select lives_ok($$select kaistream.send_test_alert()$$, 'send a test alert');
select is((select count(*) from kaistream.donation_events where type = 'alert.test' and source = 'system' and payload ->> 'test' = 'true')::int, 1, 'a system test event exists');
reset role;
create temp table _hash_before as select overlay_token_hash as h from kaistream.creators;
select lives_ok($$do $x$ declare t text; begin
  perform set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
  perform set_config('request.jwt.claim.sub', 'a0000000-0000-4000-8000-000000000001', true);
  t := kaistream.rotate_overlay_token();
  if (select overlay_token_hash from kaistream.creators) <> encode(extensions.digest(t, 'sha256'), 'hex') then raise exception 'stored hash is not sha256(token)'; end if;
end $x$;$$, 'only the SHA-256 of the token is stored');
select isnt((select overlay_token_hash from kaistream.creators), (select h from _hash_before), 'rotating replaces the previous token (the old OBS link stops working)');

-- ===== link cap (50) =====
insert into kaistream.donation_links (creator_id, slug, name) select c.id, 'bulk-link-' || lpad(n::text, 2, '0'), 'bulk ' || n from kaistream.creators c, generate_series(10, 58) n;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000001","role":"authenticated"}', true); perform set_config('request.jwt.claim.sub', 'a0000000-0000-4000-8000-000000000001', true); end $$; set local role authenticated;
select throws_ok($$select kaistream.save_donation_link('{"slug":"one-too-many","name":"x"}')$$, 'P0001', 'link limit reached', 'at most 50 links');

select * from finish();
rollback;
