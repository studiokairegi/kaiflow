-- USD presets: the rate comes from a validated snapshot, a stale or missing rate FAILS CLOSED, the arithmetic is the database's (half away from zero),
-- a quote is single-use and expires, and nothing here is reachable by anon or authenticated.
begin;
select plan(29);

-- snapshot validation (the Edge Function stores what the provider returned; the database does not trust it blindly)
select is(kaistream.fx_snapshot_save(0.5, current_date, now()), 'rejected', 'a rate below 1 KES per USD is rejected');
select is(kaistream.fx_snapshot_save(129.5, current_date, now() + interval '10 minutes'), 'rejected', 'a snapshot dated in the future is rejected');
select is(kaistream.fx_snapshot_save(129.5, current_date, now() - interval '37 hours'), 'rejected', 'a snapshot older than 36 hours is rejected');
select is(kaistream.fx_snapshot_save(null, current_date, now()), 'rejected', 'a null rate is rejected');
select is((select count(*)::int from kaistream.fx_snapshots), 0, 'nothing was stored by the rejected calls');

-- no snapshot at all: fail closed
select throws_ok($$select kaistream.donation_quote_create(500)$$, '55000', 'No reliable exchange rate right now. Please try again in a few minutes.', 'no rate: the quote fails closed');

select is(kaistream.fx_snapshot_save(129.5, current_date, now() - interval '1 hour'), 'saved', 'a fresh snapshot is saved');
select is(kaistream.fx_snapshot_save(130, current_date, now() - interval '2 hours'), 'not_newer', 'an older snapshot never replaces a newer one');

-- the arithmetic: cents x KES-per-USD, half away from zero
select is((kaistream.donation_quote_create(500)->>'kes_minor')::bigint, 64750::bigint, '$5.00 at 129.5 = KES 647.50');
select is((kaistream.donation_quote_create(200)->>'kes_minor')::bigint, 25900::bigint, '$2.00 at 129.5 = KES 259.00');
select is(kaistream.donation_quote_create(500)->>'rate', '129.5', 'the quote shows the rate without trailing zeros');
select is(kaistream.fx_snapshot_save(100.01, current_date, now() - interval '30 minutes'), 'saved', 'a newer snapshot is saved');
select is((kaistream.donation_quote_create(150)->>'kes_minor')::bigint, 15002::bigint, '$1.50 x 100.01 = 15001.5 cents rounds UP to 15002 (half away from zero)');
select is((kaistream.donation_quote_create(250)->>'kes_minor')::bigint, 25003::bigint, '$2.50 x 100.01 = 25002.5 rounds up to 25003');
select is((select count(*)::int from kaistream.fx_snapshots), 2, 'two snapshots are kept');

-- amount bounds
select throws_ok($$select kaistream.donation_quote_create(99)$$, '22023', 'Enter an amount of at least $1.', 'below $1 is refused');
select throws_ok($$select kaistream.donation_quote_create(100000001)$$, '22023', 'Enter an amount of at least $1.', 'above $1,000,000 is refused');
select throws_ok($$select kaistream.donation_quote_create(null)$$, '22023', 'Enter an amount of at least $1.', 'null is refused');

-- a quote is held for 15 minutes and used once
create temp table q as select kaistream.donation_quote_create(1000) as j;
select ok((select (j->>'expires_at')::timestamptz between now() + interval '14 minutes' and now() + interval '15 minutes 5 seconds' from q), 'a quote is held for 15 minutes');
select is((kaistream.donation_quote_claim((select (j->>'quote_id')::uuid from q))->>'kes_minor')::bigint, 100010::bigint, 'claiming returns the stored KES amount, not a recomputed one');
select throws_ok(format($$select kaistream.donation_quote_claim(%L)$$, (select j->>'quote_id' from q)), '22023', 'Please review the amount and confirm again.', 'a quote cannot be spent twice');
select throws_ok($$select kaistream.donation_quote_claim('00000000-0000-4000-8000-000000000000')$$, '22023', 'Please review the amount and confirm again.', 'an unknown quote is refused');
create temp table q2 as select kaistream.donation_quote_create(500) as j;
update kaistream.donation_quotes set expires_at = now() - interval '1 second' where id = (select (j->>'quote_id')::uuid from q2);
select throws_ok(format($$select kaistream.donation_quote_claim(%L)$$, (select j->>'quote_id' from q2)), '22023', 'That price has expired. Please review the new amount and confirm again.', 'an expired quote is refused');

-- a stale snapshot (older than 36h, e.g. the provider has been down) fails closed even though rows exist
update kaistream.fx_snapshots set fetched_at = now() - interval '40 hours';
select throws_ok($$select kaistream.donation_quote_create(500)$$, '55000', 'No reliable exchange rate right now. Please try again in a few minutes.', 'a snapshot older than 36 hours is "no reliable rate": fail closed');

-- the donation row records what the donor was shown, all or nothing
insert into kaistream.donations (creator_id, reference, amount_minor, currency, donor_email) select id, 'kd_usdtest00000000000000000000001', 64750, 'KES', 'a@b.co' from kaistream.creators limit 1;
select throws_ok($$update kaistream.donations set usd_minor = 500 where reference = 'kd_usdtest00000000000000000000001'$$, '23514', null, 'usd_minor without fx_rate and quote is refused (all or nothing)');
select lives_ok(format($$update kaistream.donations set usd_minor = 1000, fx_rate = 100.01, fx_quote_id = %L where reference = 'kd_usdtest00000000000000000000001'$$, (select j->>'quote_id' from q)), 'usd_minor + fx_rate + fx_quote_id together are accepted');

-- privileges: server only
select is(array[has_function_privilege('anon', 'kaistream.donation_quote_create(bigint)', 'execute'), has_function_privilege('authenticated', 'kaistream.donation_quote_create(bigint)', 'execute'), has_function_privilege('service_role', 'kaistream.donation_quote_create(bigint)', 'execute')], array[false, false, true], 'donation_quote_create: service role only');
select is(array[has_function_privilege('anon', 'kaistream.donation_quote_claim(uuid)', 'execute'), has_function_privilege('authenticated', 'kaistream.donation_quote_claim(uuid)', 'execute'), has_function_privilege('service_role', 'kaistream.donation_quote_claim(uuid)', 'execute')], array[false, false, true], 'donation_quote_claim: service role only');
select is(array[has_table_privilege('anon', 'kaistream.donation_quotes', 'select'), has_table_privilege('authenticated', 'kaistream.donation_quotes', 'select'), has_table_privilege('authenticated', 'kaistream.fx_snapshots', 'select')], array[false, false, false], 'quotes and snapshots are not readable by browsers');
select * from finish();
rollback;
