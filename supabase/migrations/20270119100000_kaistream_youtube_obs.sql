-- YouTube native-event ingestion + richer OBS overlay support.

-- 1) Outbox now carries events from several sources. Paystack donations and YouTube Super Chats stay distinguishable.
alter table kaistream.donation_events drop constraint donation_events_type_check;
alter table kaistream.donation_events add constraint donation_events_type_check
  check (type in ('donation.succeeded','donation.refunded','alert.test','youtube.superchat','youtube.supersticker'));
alter table kaistream.donation_events add column source text not null default 'paystack' check (source in ('paystack','youtube','system'));
alter table kaistream.donation_events add column external_id text;
alter table kaistream.donation_events add column session_id uuid references kaistream.stream_sessions(id) on delete set null;
create unique index donation_events_external_uidx on kaistream.donation_events (creator_id, source, external_id) where external_id is not null;
update kaistream.donation_events set source = 'system' where type = 'alert.test';

-- 2) Overlay: richer alert settings + "last seen" so the dashboard can show whether OBS is connected.
alter table kaistream.creators add column overlay_last_seen timestamptz;
alter table kaistream.creators alter column alert_settings set default
  '{"duration_ms":7000,"accent":"#ff5a8a","show_message":true,"position":"top-center","show_youtube":true,"min_amount_minor":0}';
update kaistream.creators set alert_settings =
  '{"position":"top-center","show_youtube":true,"min_amount_minor":0}'::jsonb || alert_settings;

-- 3) YouTube connection + monitoring state. RLS on, NO policies: only Edge Functions (service role) can read it,
--    so refresh tokens are never reachable from the browser.
create table kaistream.youtube_state (
  creator_id uuid primary key references kaistream.creators(id) on delete cascade,
  refresh_token text not null,
  channel_title text,
  monitoring boolean not null default false,
  live_chat_id text,
  broadcast_id text,
  broadcast_title text,
  next_page_token text,
  session_id uuid references kaistream.stream_sessions(id) on delete set null,
  lease_until timestamptz,
  last_polled_at timestamptz,
  last_error text,
  quota_day date,
  quota_used integer not null default 0,
  connected_at timestamptz not null default now()
);
alter table kaistream.youtube_state enable row level security;

-- 4) Idempotent ingest of external events (YouTube message ids are unique per chat message).
create or replace function kaistream.ingest_external_event(p_creator uuid, p_type text, p_external_id text, p_session uuid, p_payload jsonb)
returns boolean language plpgsql security definer set search_path = kaistream as $$
begin
  insert into kaistream.donation_events (creator_id, type, source, external_id, session_id, payload)
  values (p_creator, p_type, 'youtube', p_external_id, p_session, p_payload)
  on conflict (creator_id, source, external_id) where external_id is not null do nothing;
  return found;
end $$;

-- 5) Paystack donations made while a stream session is open are tagged with that session.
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
    'amount_minor', d.amount_minor, 'currency', d.currency, 'message', d.message, 'source', 'paystack'))
  on conflict (donation_id, type) do nothing;
  return true;
end $$;

-- test alert is a 'system' source
create or replace function kaistream.send_test_alert() returns void
language plpgsql security definer set search_path = kaistream as $$
declare cid uuid := kaistream.my_creator_id();
begin
  if cid is null then raise exception 'not a creator'; end if;
  insert into kaistream.donation_events (creator_id, type, source, payload)
  values (cid, 'alert.test', 'system', jsonb_build_object('name','Test Donor','amount_minor',150000,'currency','KES','message','This is a test alert!','source','paystack','test',true));
end $$;

revoke execute on function kaistream.ingest_external_event(uuid,text,text,uuid,jsonb) from public, anon, authenticated;
grant execute on function kaistream.ingest_external_event(uuid,text,text,uuid,jsonb) to service_role;
