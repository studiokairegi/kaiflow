-- Rolls back 20270119170000_kaistream_kair_chat.sql. Run manually. Hidden-message flags are discarded (all messages become visible again).
-- Restores the original replay_last_alert (Phase 3) and save_alert_style (hardening) exactly, then removes what this migration added.

create or replace function kaistream.replay_last_alert() returns boolean
language plpgsql security definer set search_path = kaistream as $$
declare cid uuid := kaistream.my_creator_id();
begin
  if cid is null then raise exception 'not a creator'; end if;
  insert into kaistream.donation_events (creator_id, type, source, payload)
  select creator_id, 'alert.test', 'system', payload || '{"replay":true,"test":true}'::jsonb
  from kaistream.donation_events
  where creator_id = cid and type in ('donation.succeeded','youtube.superchat','youtube.supersticker')
  order by id desc limit 1;
  return found;
end $$;
alter function kaistream.replay_last_alert() set search_path = kaistream, pg_temp;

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

drop function if exists kaistream.touch_overlay_event(uuid);
drop function if exists kaistream.overlay_status();
drop function if exists kaistream.replay_event(bigint);
drop function if exists kaistream.kair_chat_set_hidden(bigint, boolean);
drop function if exists kaistream.kair_chat_feed(integer, bigint, text, boolean);
alter table kaistream.creators drop column if exists overlay_last_event_at;
alter table kaistream.donation_events drop column if exists hidden_at;
