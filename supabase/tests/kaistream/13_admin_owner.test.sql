-- Kaistream is admin only: only a KairFlow admin can link an owner, and an existing owner is never displaced.
begin;
select plan(9);
-- stand-in for KairFlow's admin gate (public.payments_is_admin reads user_settings); rolled back with the transaction
create or replace function public.payments_is_admin() returns boolean language sql stable as $$ select coalesce(current_setting('test.is_admin', true), 'off') = 'on' $$;
insert into auth.users (instance_id, id, aud, role, email) values
  ('00000000-0000-0000-0000-000000000000', 'c0000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'admin1@test.local'),
  ('00000000-0000-0000-0000-000000000000', 'c0000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'admin2@test.local');
update kaistream.creators set owner_user_id = null;
set local role authenticated;

select throws_ok($$select kaistream.claim_owner()$$, '28000', 'Not authenticated', 'no session: refused');
do $$ begin perform set_config('request.jwt.claim.sub', 'c0000000-0000-4000-8000-000000000001', true); perform set_config('test.is_admin', 'off', true); end $$;
select throws_ok($$select kaistream.claim_owner()$$, '42501', 'Kaistream is available to administrators only.', 'a signed-in non-admin is refused');
reset role;
select is((select count(*)::int from kaistream.creators where owner_user_id is not null), 0, 'and nothing was linked');
set local role authenticated;
do $$ begin perform set_config('test.is_admin', 'on', true); end $$;
select is(kaistream.claim_owner(), 'claimed', 'an admin claims the unowned creator');
select is(kaistream.claim_owner(), 'already_owner', 'asking again is idempotent');
do $$ begin perform set_config('request.jwt.claim.sub', 'c0000000-0000-4000-8000-000000000002', true); end $$;
select is(kaistream.claim_owner(), 'owned_by_someone_else', 'a second admin cannot take it over');
reset role;
select is((select owner_user_id::text from kaistream.creators), 'c0000000-0000-4000-8000-000000000001', 'the first owner is unchanged');
select is(has_function_privilege('anon', 'kaistream.claim_owner()', 'execute'), false, 'anon cannot execute it');
select is(has_function_privilege('authenticated', 'kaistream.claim_owner()', 'execute'), true, 'authenticated can (the admin check is inside)');
select * from finish();
rollback;
