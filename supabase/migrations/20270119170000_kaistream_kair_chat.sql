-- Phase D: Kair Chat (paid-message feed with moderation), overlay delivery status, message threshold.
-- ADDITIVE except two redefinitions in section 2 (replay_last_alert, save_alert_style: same signatures). DEPENDS ON the hardening migration.
-- Rollback: supabase/rollback/20270119170000_kaistream_kair_chat.rollback.sql (restores the original definitions exactly).
--
-- "Kair Chat" here is a READ-ONLY, chat-style view of paid messages that already exist (donation messages from verified Paystack payments and
-- YouTube Super Chats / Super Stickers). It adds NO new payment flow. Moderation = hiding a message's TEXT from the stream (the alert and the
-- amount still show, because the money is real). Hiding is enforced server-side in the overlay feed and in replays.

alter table kaistream.donation_events add column if not exists hidden_at timestamptz;
alter table kaistream.creators add column if not exists overlay_last_event_at timestamptz;

-- =====================================================================================================================
-- 1. Owner functions
-- =====================================================================================================================
-- Newest first, keyset-paged by id. Only the three paid-message event types; by default only events that actually carry a message.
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
      'hidden', e.hidden_at is not null) j
    from kaistream.donation_events e
    where e.creator_id = cid and e.type in ('donation.succeeded', 'youtube.superchat', 'youtube.supersticker')
      and (p_before is null or e.id < p_before) and (p_source is null or e.source = p_source)
      and (not coalesce(p_only_messages, true) or coalesce(btrim(e.payload ->> 'message'), '') <> '')
    order by e.id desc limit lim) x;
  return result;
end $$;

-- Hide (or unhide) a message's text on stream. Idempotent. Only the three paid-message types can be moderated.
create or replace function kaistream.kair_chat_set_hidden(p_event_id bigint, p_hidden boolean) returns void
language plpgsql security definer set search_path = kaistream, pg_temp as $$
declare cid uuid := kaistream.my_creator_id();
begin
  if cid is null then raise exception 'not a creator'; end if;
  update kaistream.donation_events set hidden_at = case when coalesce(p_hidden, false) then coalesce(hidden_at, now()) else null end
  where id = p_event_id and creator_id = cid and type in ('donation.succeeded', 'youtube.superchat', 'youtube.supersticker');
  if not found then raise exception 'message not found'; end if;
end $$;

-- Replay one specific paid message on stream (a hidden message is replayed WITHOUT its text).
create or replace function kaistream.replay_event(p_event_id bigint) returns boolean
language plpgsql security definer set search_path = kaistream, pg_temp as $$
declare cid uuid := kaistream.my_creator_id();
begin
  if cid is null then raise exception 'not a creator'; end if;
  insert into kaistream.donation_events (creator_id, type, source, payload)
  select creator_id, 'alert.test', 'system',
         (case when hidden_at is not null then payload || '{"message":null}'::jsonb else payload end) || '{"replay":true,"test":true}'::jsonb
  from kaistream.donation_events
  where id = p_event_id and creator_id = cid and type in ('donation.succeeded', 'youtube.superchat', 'youtube.supersticker');
  return found;
end $$;

-- The four overlay states, kept distinct: style saved is always true; the URL exists; the browser source has polled; events were delivered.
create or replace function kaistream.overlay_status() returns jsonb
language plpgsql stable security definer set search_path = kaistream, pg_temp as $$
declare cid uuid := kaistream.my_creator_id(); r record;
begin
  if cid is null then raise exception 'not a creator'; end if;
  select overlay_token_hash is not null as url_generated, overlay_last_seen, overlay_last_event_at into r from kaistream.creators where id = cid;
  return jsonb_build_object('url_generated', r.url_generated, 'last_seen', r.overlay_last_seen, 'last_event_at', r.overlay_last_event_at);
end $$;

-- Service role (overlay-feed): remember that events were actually delivered to a browser source.
create or replace function kaistream.touch_overlay_event(p_creator uuid) returns void
language sql security definer set search_path = kaistream, pg_temp as $$
  update kaistream.creators set overlay_last_event_at = now() where id = p_creator $$;

-- =====================================================================================================================
-- 2. Same signatures, extended behaviour
-- =====================================================================================================================
-- replay_last_alert now strips the text of a hidden message (previously it copied the payload verbatim).
create or replace function kaistream.replay_last_alert() returns boolean
language plpgsql security definer set search_path = kaistream, pg_temp as $$
declare cid uuid := kaistream.my_creator_id();
begin
  if cid is null then raise exception 'not a creator'; end if;
  insert into kaistream.donation_events (creator_id, type, source, payload)
  select creator_id, 'alert.test', 'system',
         (case when hidden_at is not null then payload || '{"message":null}'::jsonb else payload end) || '{"replay":true,"test":true}'::jsonb
  from kaistream.donation_events
  where creator_id = cid and type in ('donation.succeeded', 'youtube.superchat', 'youtube.supersticker')
  order by id desc limit 1;
  return found;
end $$;

-- save_alert_style: identical to the hardening version plus ONE new validated setting, message_min_minor (donor messages below this
-- amount are withheld from the stream; YouTube messages are not affected). 0 = show every message.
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
  -- paused / skip_nonce are owned by set_overlay_control and are preserved here.
  update kaistream.creators set alert_settings = cleaned || jsonb_build_object(
    'paused', coalesce(alert_settings -> 'paused', 'false'::jsonb), 'skip_nonce', coalesce(alert_settings -> 'skip_nonce', '0'::jsonb))
  where id = cid;
end $$;

-- =====================================================================================================================
-- 3. Privileges
-- =====================================================================================================================
revoke execute on function kaistream.kair_chat_feed(integer, bigint, text, boolean), kaistream.kair_chat_set_hidden(bigint, boolean), kaistream.replay_event(bigint),
  kaistream.overlay_status(), kaistream.touch_overlay_event(uuid) from public, anon, authenticated;
grant execute on function kaistream.kair_chat_feed(integer, bigint, text, boolean), kaistream.kair_chat_set_hidden(bigint, boolean), kaistream.replay_event(bigint), kaistream.overlay_status() to authenticated;
grant execute on function kaistream.touch_overlay_event(uuid) to service_role;
