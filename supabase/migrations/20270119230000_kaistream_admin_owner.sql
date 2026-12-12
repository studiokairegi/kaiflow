-- Kaistream is ADMIN ONLY, like Payments. The dashboard is authorised by kaistream.creators.owner_user_id = auth.uid() (every owner RPC and RLS
-- policy already keys on it), so the one thing that needs the admin gate is LINKING an owner. The standalone app did that by hand in the SQL editor.
-- DEPENDS ON public.payments_is_admin() (20261021090000_payments_provider_neutral_admin_only.sql).
-- Rollback: supabase/rollback/20270119230000_kaistream_admin_owner.rollback.sql
create or replace function kaistream.claim_owner() returns text
language plpgsql security definer set search_path = kaistream, pg_temp as $$
declare uid uuid := auth.uid();
begin
  if uid is null then raise exception 'Not authenticated' using errcode = '28000'; end if;
  if not public.payments_is_admin() then raise exception 'Kaistream is available to administrators only.' using errcode = '42501'; end if;
  if exists (select 1 from kaistream.creators where owner_user_id = uid) then return 'already_owner'; end if;
  -- One creator row exists (unique index). It is claimed only while it has no owner; an existing owner is never displaced.
  update kaistream.creators set owner_user_id = uid where owner_user_id is null;
  if found then return 'claimed'; end if;
  return 'owned_by_someone_else';
end $$;
revoke execute on function kaistream.claim_owner() from public, anon, authenticated;
grant execute on function kaistream.claim_owner() to authenticated;
