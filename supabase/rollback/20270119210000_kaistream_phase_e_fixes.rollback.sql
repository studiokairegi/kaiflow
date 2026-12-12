-- Rollback for 20270119210000_kaistream_phase_e_fixes.sql: restores ext_poll EXACTLY as the Chrome extension migration defined it and removes the new function.
create or replace function kaistream.ext_poll(p_token_hash text, p_after bigint default null, p_since timestamptz default null) returns jsonb
language plpgsql security definer set search_path = kaistream, pg_temp as $$
declare ctx jsonb := kaistream.ext_context(p_token_hash); cid uuid; after_id bigint; evs jsonb; dons jsonb; latest timestamptz; cursor_id bigint;
begin
  if ctx is null then return jsonb_build_object('status', 'unauthorized'); end if;
  cid := (ctx ->> 'creator_id')::uuid;
  after_id := greatest(coalesce(p_after, 0), (ctx ->> 'last_ack')::bigint);
  select coalesce(jsonb_agg(jsonb_build_object('id', e.id, 'name', e.payload ->> 'name', 'preview', e.payload ->> 'preview',
                                               'conversation_id', e.payload ->> 'conversation_id', 'created_at', e.created_at) order by e.id), '[]'::jsonb), coalesce(max(e.id), after_id)
    into evs, cursor_id from (select * from kaistream.notification_events where creator_id = cid and kind = 'supporter_message' and id > after_id order by id asc limit 50) e;
  if p_since is null then dons := '[]'::jsonb;
  else
    select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'amount_minor', d.amount_minor, 'currency', d.currency, 'paid_at', d.paid_at,
                                                 'name', case when d.is_anonymous then 'Anonymous' else coalesce(nullif(left(btrim(d.donor_name), 60), ''), 'Someone') end) order by d.paid_at), '[]'::jsonb)
      into dons from (select * from kaistream.donations where creator_id = cid and status in ('succeeded', 'refunded') and paid_at > p_since order by paid_at asc limit 20) d;
  end if;
  select max(paid_at) into latest from kaistream.donations where creator_id = cid and status in ('succeeded', 'refunded');
  return jsonb_build_object('status', 'ok', 'events', evs, 'cursor', cursor_id, 'donations', dons, 'latest_paid_at', latest,
    'unread', kaistream._creator_unread_total(cid),
    'preview', coalesce(((select notify_prefs from kaistream.creators where id = cid) ->> 'preview')::boolean, true));
end $$;

drop function if exists kaistream._ext_list_conversations(uuid, text, integer);
