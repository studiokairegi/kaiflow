-- Interactive stream features: donor-chosen effects, stream goal, live panel data, streamer controls.

alter table kaistream.donations add column effect text not null default 'none' check (effect in ('none','confetti','hearts','fireworks'));
alter table kaistream.creators add column goal jsonb not null default
  '{"enabled":false,"title":"Stream goal","target_minor":1000000,"since":null}';

alter table kaistream.creators alter column alert_settings set default
  '{"duration_ms":7000,"accent":"#ff5a8a","show_message":true,"position":"top-center","show_youtube":true,"min_amount_minor":0,
    "sound":true,"volume":0.7,"tts":false,"tts_min_minor":50000,"blocked_words":[],
    "tier2_min_minor":100000,"tier3_min_minor":500000,"fireworks_min_minor":100000,"paused":false,"skip_nonce":0}';
update kaistream.creators set alert_settings =
  '{"sound":true,"volume":0.7,"tts":false,"tts_min_minor":50000,"blocked_words":[],"tier2_min_minor":100000,"tier3_min_minor":500000,"fireworks_min_minor":100000,"paused":false,"skip_nonce":0}'::jsonb
  || alert_settings;

-- Payload now carries the donor's chosen effect.
create or replace function kaistream.apply_donation_success(p_reference text, p_tx_id text, p_fee_minor bigint, p_paid_at timestamptz)
returns boolean language plpgsql security definer set search_path = kaistream as $$
declare d kaistream.donations;
begin
  update kaistream.donations x set status='succeeded', paystack_tx_id=p_tx_id, fee_minor=p_fee_minor, paid_at=coalesce(p_paid_at, now()),
    session_id = (select s.id from kaistream.stream_sessions s where s.creator_id = x.creator_id and s.ended_at is null order by s.started_at desc limit 1)
   where x.reference = p_reference and x.status in ('pending','failed') returning * into d;
  if not found then return false; end if;
  insert into kaistream.donation_events (creator_id, donation_id, type, session_id, payload)
  values (d.creator_id, d.id, 'donation.succeeded', d.session_id, jsonb_build_object(
    'name', case when d.is_anonymous or coalesce(d.donor_name,'')='' then 'Anonymous' else d.donor_name end,
    'amount_minor', d.amount_minor, 'currency', d.currency, 'message', d.message, 'source', 'paystack', 'effect', d.effect))
  on conflict (donation_id, type) do nothing;
  return true;
end $$;

-- Public-safe aggregates (service role only; called by Edge Functions).
create or replace function kaistream.goal_raised(p_creator uuid, p_since timestamptz) returns bigint
language sql stable security definer set search_path = kaistream as $$
  select coalesce(sum(amount_minor), 0)::bigint from kaistream.donations
  where creator_id = p_creator and status = 'succeeded' and (p_since is null or paid_at >= p_since) $$;

create or replace function kaistream.top_donors(p_creator uuid, p_since timestamptz, p_limit int default 5)
returns table (name text, total_minor bigint) language sql stable security definer set search_path = kaistream as $$
  select coalesce((array_agg(donor_name order by paid_at desc) filter (where coalesce(donor_name,'') <> ''))[1], 'Supporter') as name,
         sum(amount_minor)::bigint as total_minor
  from kaistream.donations
  where creator_id = p_creator and status = 'succeeded' and not is_anonymous and (p_since is null or paid_at >= p_since)
  group by lower(donor_email) order by total_minor desc limit p_limit $$;

-- Streamer controls (owner only). They change settings the overlay already polls, so no new channel is needed.
create or replace function kaistream.set_overlay_control(p_paused boolean default null, p_skip boolean default false) returns void
language plpgsql security definer set search_path = kaistream as $$
declare cid uuid := kaistream.my_creator_id();
begin
  if cid is null then raise exception 'not a creator'; end if;
  update kaistream.creators set alert_settings = alert_settings
    || case when p_paused is null then '{}'::jsonb else jsonb_build_object('paused', p_paused) end
    || case when p_skip then jsonb_build_object('skip_nonce', coalesce((alert_settings->>'skip_nonce')::int, 0) + 1) else '{}'::jsonb end
  where id = cid;
end $$;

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

-- Save style without clobbering pause/skip state that may have changed since the dashboard loaded.
create or replace function kaistream.save_alert_style(p jsonb) returns void
language plpgsql security definer set search_path = kaistream as $$
declare cid uuid := kaistream.my_creator_id();
begin
  if cid is null then raise exception 'not a creator'; end if;
  if jsonb_typeof(p) <> 'object' or length(p::text) > 8000 then raise exception 'invalid settings'; end if;
  update kaistream.creators set alert_settings = (p - 'paused' - 'skip_nonce')
    || jsonb_build_object('paused', coalesce(alert_settings->'paused', 'false'::jsonb), 'skip_nonce', coalesce(alert_settings->'skip_nonce', '0'::jsonb))
  where id = cid;
end $$;

revoke execute on function kaistream.goal_raised(uuid,timestamptz), kaistream.top_donors(uuid,timestamptz,int),
  kaistream.set_overlay_control(boolean,boolean), kaistream.replay_last_alert(), kaistream.save_alert_style(jsonb) from public, anon, authenticated;
grant execute on function kaistream.goal_raised(uuid,timestamptz), kaistream.top_donors(uuid,timestamptz,int) to service_role;
grant execute on function kaistream.set_overlay_control(boolean,boolean), kaistream.replay_last_alert(), kaistream.save_alert_style(jsonb) to authenticated;
