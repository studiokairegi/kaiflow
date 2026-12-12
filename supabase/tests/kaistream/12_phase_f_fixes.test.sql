-- Phase F audit F-3: a donation parked for review is never promoted by settle_donation_success.
-- Run with: supabase test db
begin;
select plan(12);
insert into kaistream.donations (creator_id, reference, amount_minor, currency, donor_name, donor_email, status)
select c.id, v.ref, 50000, 'KES', 'T', 't@test.local', v.st
from kaistream.creators c, (values ('f_review', 'pending'), ('f_failed', 'failed'), ('f_ok', 'pending'), ('f_done', 'succeeded'), ('f_ref', 'refunded')) v(ref, st);
set local role service_role;

select is(kaistream.settle_donation_success('f_review', 'tx1', 100, now(), 40000, 'KES'), 'mismatch', 'a wrong amount parks the donation');
select is((select status from kaistream.donations where reference = 'f_review'), 'needs_review', 'it is now awaiting review');
select is(kaistream.settle_donation_success('f_review', 'tx2', 100, now(), 50000, 'KES'), 'mismatch', 'a later call with MATCHING figures is refused');
select is((select status from kaistream.donations where reference = 'f_review'), 'needs_review', 'the donation stays in review');
select is((select paystack_tx_id from kaistream.donations where reference = 'f_review'), null, 'and nothing from the refused call was recorded');
select is((select count(*)::int from kaistream.donation_events e join kaistream.donations d on d.id = e.donation_id where d.reference = 'f_review' and e.type = 'donation.succeeded'), 0, 'no alert event was created for it');
select is(kaistream.settle_donation_success('f_review', 'tx3', 100, now(), 40000, 'KES'), 'mismatch', 'repeating the wrong figures is still just a mismatch');

-- unchanged behaviour around it
select is(kaistream.settle_donation_success('f_failed', 'tx4', 100, now(), 50000, 'KES'), 'succeeded', 'a donation that FAILED can still be settled by a late success (unchanged)');
select is(kaistream.settle_donation_success('f_ok', 'tx5', 100, now(), 50000, 'KES'), 'succeeded', 'a normal pending donation succeeds (unchanged)');
select is(kaistream.settle_donation_success('f_done', 'tx6', 100, now(), 50000, 'KES'), 'already_succeeded', 'a second success is idempotent (unchanged)');
select is(kaistream.settle_donation_success('f_ref', 'tx7', 100, now(), 50000, 'KES'), 'refunded', 'a refunded donation is untouched (unchanged)');
reset role;
select is(has_function_privilege('anon', 'kaistream.settle_donation_success(text,text,bigint,timestamptz,bigint,text)', 'execute') or has_function_privilege('authenticated', 'kaistream.settle_donation_success(text,text,bigint,timestamptz,bigint,text)', 'execute'), false, 'still not callable by clients');
select * from finish();
rollback;
