-- Phase F audit fix F-3. Replaces ONE function (settle_donation_success, same signature).
-- DEPENDS ON 20270119120000_kaistream_hardening.sql. Rollback: supabase/rollback/20270119220000_kaistream_phase_f_fixes.rollback.sql (restores the previous body exactly).
--
-- F-3  A donation that was parked as needs_review (the amount or currency Paystack reported did not match) could still be promoted to succeeded by
--      a later settle call whose figures happened to match; only the TypeScript layer refused to make that call. A manual-review decision should not be
--      undone by automation, so the database now refuses too: a needs_review donation answers 'mismatch' (the value the TypeScript layer already
--      maps to needs_review) and is left untouched. Grants are unchanged (replacing keeps the ACL).

create or replace function kaistream.settle_donation_success(
  p_reference text, p_tx_id text, p_fee_minor bigint, p_paid_at timestamptz, p_amount_minor bigint, p_currency text
) returns text language plpgsql security definer set search_path = kaistream, pg_temp as $$
declare d kaistream.donations;
begin
  select * into d from kaistream.donations where reference = p_reference for update;
  if not found then return 'not_found'; end if;
  if d.status = 'succeeded' then return 'already_succeeded'; end if;
  if d.status = 'refunded' then return 'refunded'; end if;
  if d.status = 'needs_review' then return 'mismatch'; end if;   -- a donation parked for review is never promoted automatically (Phase F audit F-3)
  if p_amount_minor is null or d.amount_minor <> p_amount_minor or upper(d.currency) <> upper(coalesce(p_currency, '')) then
    update kaistream.donations set status = 'needs_review',
      review_note = left(format('Paystack reported %s %s but %s %s was expected', p_amount_minor, p_currency, d.amount_minor, d.currency), 300)
    where id = d.id;
    return 'mismatch';
  end if;
  update kaistream.donations x set status = 'succeeded', paystack_tx_id = p_tx_id, fee_minor = p_fee_minor,
    paid_at = coalesce(p_paid_at, now()), review_note = null,
    session_id = (select s.id from kaistream.stream_sessions s where s.creator_id = d.creator_id and s.ended_at is null order by s.started_at desc limit 1)
  where x.id = d.id returning * into d;
  insert into kaistream.donation_events (creator_id, donation_id, type, session_id, payload)
  values (d.creator_id, d.id, 'donation.succeeded', d.session_id, jsonb_build_object(
    'name', case when d.is_anonymous or coalesce(d.donor_name, '') = '' then 'Anonymous' else d.donor_name end,
    'amount_minor', d.amount_minor, 'currency', d.currency, 'message', d.message, 'source', 'paystack', 'effect', d.effect))
  on conflict (donation_id, type) do nothing;
  return 'succeeded';
end $$;
