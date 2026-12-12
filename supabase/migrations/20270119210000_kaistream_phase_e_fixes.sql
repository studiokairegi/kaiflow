-- Phase E audit fixes (E-1, E-2, E-5, E-6). Replaces ONE function (ext_poll, same signature) and adds ONE (_ext_list_conversations).
-- DEPENDS ON 20270119160000_kaistream_chrome_extension.sql. Rollback: supabase/rollback/20270119210000_kaistream_phase_e_fixes.rollback.sql.
--
-- E-1  Event ids are handed out before commit, so a lower id can commit AFTER a higher one has been delivered and acknowledged; the cursor then
--      skips it for good (reproduced with two sessions). Events are now delivered only once they are more than 5 seconds old (created_at is the
--      transaction start), so a transaction that is still open cannot be left behind the cursor. Cost: an alert can be up to 5 s later than before,
--      on top of the 30 s polling.
-- E-2  With more than 20 new donations the oldest 20 were announced and the baseline jumped to the newest, losing the rest. A full batch now moves
--      the baseline only to the last donation announced, so the next poll delivers the remainder.
-- E-6  The client sends the baseline back with millisecond precision; paid_at has microseconds, so the newest donation looked "newer than the
--      baseline" and was returned again on every poll. The comparison is now made at millisecond precision.
-- E-5  The extension's conversation search matched supporters' EMAIL addresses, so a device key that never receives emails could still confirm one
--      by searching for fragments. The extension now uses its own function that searches name and last message only and returns no email or
--      supporter id. The dashboard's own search (which does match emails, for the owner) is unchanged.

create or replace function kaistream.ext_poll(p_token_hash text, p_after bigint default null, p_since timestamptz default null) returns jsonb
language plpgsql security definer set search_path = kaistream, pg_temp as $$
declare ctx jsonb := kaistream.ext_context(p_token_hash); cid uuid; after_id bigint; evs jsonb; dons jsonb; latest timestamptz; cursor_id bigint; dons_n integer := 0; dons_max timestamptz;
begin
  if ctx is null then return jsonb_build_object('status', 'unauthorized'); end if;
  cid := (ctx ->> 'creator_id')::uuid;
  after_id := greatest(coalesce(p_after, 0), (ctx ->> 'last_ack')::bigint);
  select coalesce(jsonb_agg(jsonb_build_object('id', e.id, 'name', e.payload ->> 'name', 'preview', e.payload ->> 'preview',
                                               'conversation_id', e.payload ->> 'conversation_id', 'created_at', e.created_at) order by e.id), '[]'::jsonb), coalesce(max(e.id), after_id)
    into evs, cursor_id from (select * from kaistream.notification_events where creator_id = cid and kind = 'supporter_message' and id > after_id and created_at < now() - interval '5 seconds' order by id asc limit 50) e;
  if p_since is null then dons := '[]'::jsonb;
  else
    select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'amount_minor', d.amount_minor, 'currency', d.currency, 'paid_at', d.paid_at,
                                                 'name', case when d.is_anonymous then 'Anonymous' else coalesce(nullif(left(btrim(d.donor_name), 60), ''), 'Someone') end) order by d.paid_at), '[]'::jsonb), count(*), max(d.paid_at)
      into dons, dons_n, dons_max from (select * from kaistream.donations where creator_id = cid and status in ('succeeded', 'refunded') and date_trunc('milliseconds', paid_at) > date_trunc('milliseconds', p_since) order by paid_at asc limit 20) d;
  end if;
  select max(paid_at) into latest from kaistream.donations where creator_id = cid and status in ('succeeded', 'refunded');
  if dons_n >= 20 then latest := dons_max; end if;   -- a full batch: more may be waiting, so the baseline only moves to the last donation announced
  return jsonb_build_object('status', 'ok', 'events', evs, 'cursor', cursor_id, 'donations', dons, 'latest_paid_at', latest,
    'unread', kaistream._creator_unread_total(cid),
    'preview', coalesce(((select notify_prefs from kaistream.creators where id = cid) ->> 'preview')::boolean, true));
end $$;

create or replace function kaistream._ext_list_conversations(p_cid uuid, p_search text default null, p_limit integer default 50) returns jsonb
language plpgsql stable security definer set search_path = kaistream, pg_temp as $$
declare cid uuid := p_cid; q text := nullif(btrim(coalesce(p_search, '')), ''); pat text; lim integer := least(greatest(coalesce(p_limit, 50), 1), 100); result jsonb;
begin
  if cid is null then raise exception 'not a creator'; end if;
  if q is not null then pat := '%' || replace(replace(replace(left(q, 60), '\', '\\'), '%', '\%'), '_', '\_') || '%'; end if;
  select coalesce(jsonb_agg(x.j order by x.lm desc, x.cat desc), '[]'::jsonb) into result from (
    select c.last_message_at lm, c.created_at cat, jsonb_build_object(
      'id', c.id, 'name', s.display_name, 'status', c.status, 'blocked', s.blocked_at is not null,
      'last_message_at', c.last_message_at, 'last_preview', c.last_preview, 'unread', c.creator_unread) j
    from kaistream.conversations c join kaistream.supporters s on s.id = c.supporter_id
    where c.creator_id = cid and c.last_message_at is not null
      and (pat is null or s.display_name ilike pat escape '\' or c.last_preview ilike pat escape '\')
    order by c.last_message_at desc limit lim) x;
  return result;
end $$;

revoke execute on function kaistream._ext_list_conversations(uuid, text, integer) from public, anon, authenticated;
grant execute on function kaistream._ext_list_conversations(uuid, text, integer) to service_role;
