-- Phase D audit fixes (D-7, D-8, D-9 and the default-privileges gap). Redefines four functions (same signatures) and changes default privileges.
-- DEPENDS ON 20270119170000_kaistream_kair_chat.sql. Rollback: supabase/rollback/20270119200000_kaistream_phase_d_fixes.rollback.sql (restores the previous definitions exactly).
--
-- D-7  Kair Chat used to list a refunded donation like any paid message and let it be replayed on stream. The feed now says whether the donation
--      was refunded (fully or in part); replaying a FULLY refunded donation is refused, and "Replay last" skips it.
-- D-9  save_alert_style accepted a "Big" threshold above the "Legendary" one (every alert above the lower number then counted as Legendary).
-- D-privileges  (STANDALONE ORIGINAL ONLY, intentionally NOT applied inside KairFlow.) The standalone app closed PostgreSQL's built-in
--      EXECUTE-for-PUBLIC gap with `alter default privileges for role postgres revoke execute on functions from public`. That statement is
--      database-wide: it would change the default privileges of every future function in every KairFlow schema. A module must not do that.
--      Instead: anon has no USAGE on schema kaistream, so it cannot reach any function here whatever its ACL says, and every Kaistream function is
--      explicitly classified and checked by supabase/tests/kaistream/01_privileges.test.sql. RULE: a new function in this schema must be followed
--      by `revoke execute on function ... from public, anon, authenticated` (then any narrow grant) in the same migration.

create or replace function kaistream.kair_chat_feed(p_limit integer default 50, p_before bigint default null, p_source text default null, p_only_messages boolean default true) returns jsonb
language plpgsql stable security definer set search_path = kaistream, pg_temp as $$
declare cid uuid := kaistream.my_creator_id(); lim integer := least(greatest(coalesce(p_limit, 50), 1), 100); result jsonb;
begin
  if cid is null then raise exception 'not a creator'; end if;
  if p_source is not null and p_source not in ('paystack', 'youtube') then raise exception 'invalid source'; end if;
  select coalesce(jsonb_agg(x.j order by x.id desc), '[]'::jsonb) into result from (
    select e.id, jsonb_build_object(
      'id', e.id, 'type', e.type, 'source', e.source, 'created_at', e.created_at,
      'name', e.payload ->> 'name', 'message', e.payload ->> 'message',
      'amount_minor', case when e.type = 'donation.succeeded' and (e.payload ->> 'amount_minor') ~ '^[0-9]{1,15}$' then (e.payload ->> 'amount_minor')::bigint end,
      'currency', e.payload ->> 'currency', 'display', e.payload ->> 'display', 'kind', e.payload ->> 'kind', 'effect', e.payload ->> 'effect',
      'hidden', e.hidden_at is not null,
      'refunded', coalesce(d.status = 'refunded', false), 'refunded_minor', case when d.id is not null then d.refunded_minor end) j
    from kaistream.donation_events e left join kaistream.donations d on d.id = e.donation_id
    where e.creator_id = cid and e.type in ('donation.succeeded', 'youtube.superchat', 'youtube.supersticker')
      and (p_before is null or e.id < p_before) and (p_source is null or e.source = p_source)
      and (not coalesce(p_only_messages, true) or coalesce(btrim(e.payload ->> 'message'), '') <> '')
    order by e.id desc limit lim) x;
  return result;
end $$;

create or replace function kaistream.replay_event(p_event_id bigint) returns boolean
language plpgsql security definer set search_path = kaistream, pg_temp as $$
declare cid uuid := kaistream.my_creator_id();
begin
  if cid is null then raise exception 'not a creator'; end if;
  if exists (select 1 from kaistream.donation_events e join kaistream.donations d on d.id = e.donation_id
             where e.id = p_event_id and e.creator_id = cid and d.status = 'refunded') then
    raise exception 'this donation was refunded, so it cannot be replayed';
  end if;
  insert into kaistream.donation_events (creator_id, type, source, payload)
  select creator_id, 'alert.test', 'system',
         (case when hidden_at is not null then payload || '{"message":null}'::jsonb else payload end) || '{"replay":true,"test":true}'::jsonb
  from kaistream.donation_events
  where id = p_event_id and creator_id = cid and type in ('donation.succeeded', 'youtube.superchat', 'youtube.supersticker');
  return found;
end $$;

create or replace function kaistream.replay_last_alert() returns boolean
language plpgsql security definer set search_path = kaistream, pg_temp as $$
declare cid uuid := kaistream.my_creator_id();
begin
  if cid is null then raise exception 'not a creator'; end if;
  insert into kaistream.donation_events (creator_id, type, source, payload)
  select e.creator_id, 'alert.test', 'system',
         (case when e.hidden_at is not null then e.payload || '{"message":null}'::jsonb else e.payload end) || '{"replay":true,"test":true}'::jsonb
  from kaistream.donation_events e
  where e.creator_id = cid and e.type in ('donation.succeeded', 'youtube.superchat', 'youtube.supersticker')
    and not exists (select 1 from kaistream.donations d where d.id = e.donation_id and d.status = 'refunded')
  order by e.id desc limit 1;
  return found;
end $$;

-- save_alert_style: identical to the Phase D version plus ONE new check (Big threshold <= Legendary threshold).
create or replace function kaistream.save_alert_style(p jsonb) returns void
language plpgsql security definer set search_path = kaistream, pg_temp as $$
declare
  cid uuid := kaistream.my_creator_id();
  old jsonb; pos text; acc text; words jsonb; cleaned jsonb;
begin
  if cid is null then raise exception 'not a creator'; end if;
  if p is null or jsonb_typeof(p) <> 'object' or length(p::text) > 8000 then raise exception 'invalid settings'; end if;
  select alert_settings into old from kaistream.creators where id = cid;
  pos := coalesce(p ->> 'position', old ->> 'position', 'top-center');
  if pos not in ('top-left', 'top-center', 'top-right', 'bottom-left', 'bottom-center', 'bottom-right') then raise exception 'invalid position'; end if;
  acc := coalesce(p ->> 'accent', old ->> 'accent', '#ff5a8a');
  if acc !~ '^#[0-9a-fA-F]{6}$' then raise exception 'invalid accent colour'; end if;
  if p ? 'blocked_words' then
    if jsonb_typeof(p -> 'blocked_words') <> 'array' then raise exception 'blocked_words must be a list'; end if;
    select coalesce(jsonb_agg(w), '[]'::jsonb) into words from (
      select distinct left(trim(x), 40) as w from jsonb_array_elements_text(p -> 'blocked_words') as x where length(trim(x)) >= 2 limit 100
    ) s;
  else
    words := coalesce(old -> 'blocked_words', '[]'::jsonb);
  end if;
  cleaned := jsonb_build_object(
    'duration_ms',         kaistream._clamp_num(p, 'duration_ms', 3000, 30000, coalesce((old ->> 'duration_ms')::numeric, 7000))::bigint,
    'accent',              acc,
    'show_message',        kaistream._bool_setting(p, 'show_message', coalesce((old ->> 'show_message')::boolean, true)),
    'message_min_minor',   kaistream._clamp_num(p, 'message_min_minor', 0, 1000000000, coalesce((old ->> 'message_min_minor')::numeric, 0))::bigint,
    'position',            pos,
    'show_youtube',        kaistream._bool_setting(p, 'show_youtube', coalesce((old ->> 'show_youtube')::boolean, true)),
    'min_amount_minor',    kaistream._clamp_num(p, 'min_amount_minor', 0, 1000000000, coalesce((old ->> 'min_amount_minor')::numeric, 0))::bigint,
    'sound',               kaistream._bool_setting(p, 'sound', coalesce((old ->> 'sound')::boolean, true)),
    'volume',              kaistream._clamp_num(p, 'volume', 0, 1, coalesce((old ->> 'volume')::numeric, 0.7)),
    'tts',                 kaistream._bool_setting(p, 'tts', coalesce((old ->> 'tts')::boolean, false)),
    'tts_min_minor',       kaistream._clamp_num(p, 'tts_min_minor', 0, 1000000000, coalesce((old ->> 'tts_min_minor')::numeric, 50000))::bigint,
    'blocked_words',       words,
    'tier2_min_minor',     kaistream._clamp_num(p, 'tier2_min_minor', 0, 1000000000, coalesce((old ->> 'tier2_min_minor')::numeric, 100000))::bigint,
    'tier3_min_minor',     kaistream._clamp_num(p, 'tier3_min_minor', 0, 1000000000, coalesce((old ->> 'tier3_min_minor')::numeric, 500000))::bigint,
    'fireworks_min_minor', kaistream._clamp_num(p, 'fireworks_min_minor', 0, 1000000000, coalesce((old ->> 'fireworks_min_minor')::numeric, 100000))::bigint
  );
  if (cleaned ->> 'tier2_min_minor')::bigint > (cleaned ->> 'tier3_min_minor')::bigint then raise exception 'the Big threshold must not be above the Legendary threshold'; end if;
  -- paused / skip_nonce are owned by set_overlay_control and are preserved here.
  update kaistream.creators set alert_settings = cleaned || jsonb_build_object(
    'paused', coalesce(alert_settings -> 'paused', 'false'::jsonb), 'skip_nonce', coalesce(alert_settings -> 'skip_nonce', '0'::jsonb))
  where id = cid;
end $$;
