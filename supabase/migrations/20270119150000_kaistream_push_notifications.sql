-- Phase C2: browser push notifications for new supporter messages. ADDITIVE ONLY.
-- DEPENDS ON 20270119140000_kaistream_supporter_messages.sql (notification_events) and the hardening migration.
-- Rollback: supabase/rollback/20270119150000_kaistream_push_notifications.rollback.sql (manual).
--
-- Flow: supporter-chat stores a message + one notification_events row -> pokes push-dispatch -> push-dispatch CLAIMS pending events
-- (each event is claimed once, so concurrent runs cannot double-send), sends a minimal Web Push to the creator's subscribed
-- browsers, drops dead subscriptions (404/410), and marks the event sent / skipped / retry.

alter table kaistream.notification_events add column if not exists push_state text not null default 'pending' check (push_state in ('pending', 'sent', 'skipped', 'failed'));
alter table kaistream.notification_events add column if not exists push_attempts integer not null default 0;
alter table kaistream.notification_events add column if not exists push_claimed_at timestamptz;
-- Events that exist before push was switched on must not suddenly alert about old messages.
update kaistream.notification_events set push_state = 'skipped' where push_state = 'pending' and created_at < now() - interval '10 minutes';
create index if not exists notification_events_push_idx on kaistream.notification_events (id) where push_state = 'pending';

-- Per-creator preferences (validated by save_notify_prefs). Previews can contain private message text, so they can be switched off.
alter table kaistream.creators add column if not exists notify_prefs jsonb not null default '{"push": true, "preview": true}'::jsonb;
alter table kaistream.creators drop constraint if exists creators_notify_prefs_chk;
alter table kaistream.creators add constraint creators_notify_prefs_chk check (jsonb_typeof(notify_prefs) = 'object') not valid;

create table if not exists kaistream.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  creator_id uuid not null references kaistream.creators(id) on delete cascade,
  endpoint text not null unique check (endpoint like 'https://%' and char_length(endpoint) between 20 and 1000),
  p256dh text not null check (char_length(p256dh) between 20 and 200 and p256dh ~ '^[A-Za-z0-9_=-]+$'),
  auth text not null check (char_length(auth) between 8 and 100 and auth ~ '^[A-Za-z0-9_=-]+$'),
  user_agent text check (char_length(user_agent) <= 300),
  created_at timestamptz not null default now(),
  last_success_at timestamptz,
  failure_count integer not null default 0
);
alter table kaistream.push_subscriptions enable row level security;   -- no policies, no grants: reachable only through the functions below

-- ---- owner RPCs (authenticated; each re-checks ownership) ----
create or replace function kaistream.save_push_subscription(p jsonb) returns void
language plpgsql security definer set search_path = kaistream, pg_temp as $$
declare cid uuid := kaistream.my_creator_id(); v_ep text; v_k jsonb;
begin
  if cid is null then raise exception 'not a creator'; end if;
  if p is null or jsonb_typeof(p) <> 'object' then raise exception 'invalid subscription'; end if;
  v_ep := p ->> 'endpoint'; v_k := p -> 'keys';
  if v_ep is null or v_ep not like 'https://%' or jsonb_typeof(v_k) <> 'object' then raise exception 'invalid subscription'; end if;
  insert into kaistream.push_subscriptions (creator_id, endpoint, p256dh, auth, user_agent)
  values (cid, v_ep, v_k ->> 'p256dh', v_k ->> 'auth', left(coalesce(p ->> 'user_agent', ''), 300))
  on conflict (endpoint) do update set p256dh = excluded.p256dh, auth = excluded.auth, user_agent = excluded.user_agent, failure_count = 0
    where kaistream.push_subscriptions.creator_id = excluded.creator_id;
  -- keep at most 20 browsers; the oldest fall away
  delete from kaistream.push_subscriptions where creator_id = cid and id in (select id from kaistream.push_subscriptions where creator_id = cid order by created_at desc offset 20);
end $$;

create or replace function kaistream.delete_push_subscription(p_endpoint text) returns void
language plpgsql security definer set search_path = kaistream, pg_temp as $$
declare cid uuid := kaistream.my_creator_id();
begin
  if cid is null then raise exception 'not a creator'; end if;
  delete from kaistream.push_subscriptions where endpoint = p_endpoint and creator_id = cid;
end $$;

create or replace function kaistream.creator_push_status(p_endpoint text default null) returns jsonb
language plpgsql stable security definer set search_path = kaistream, pg_temp as $$
declare cid uuid := kaistream.my_creator_id();
begin
  if cid is null then raise exception 'not a creator'; end if;
  return jsonb_build_object('devices', (select count(*) from kaistream.push_subscriptions where creator_id = cid),
    'this_device', p_endpoint is not null and exists (select 1 from kaistream.push_subscriptions where creator_id = cid and endpoint = p_endpoint));
end $$;

create or replace function kaistream.save_notify_prefs(p jsonb) returns void
language plpgsql security definer set search_path = kaistream, pg_temp as $$
declare cid uuid := kaistream.my_creator_id();
begin
  if cid is null then raise exception 'not a creator'; end if;
  if p is null or jsonb_typeof(p) <> 'object' then raise exception 'invalid preferences'; end if;
  update kaistream.creators set notify_prefs = jsonb_build_object(
    'push', kaistream._bool_setting(p, 'push', coalesce((notify_prefs ->> 'push')::boolean, true)),
    'preview', kaistream._bool_setting(p, 'preview', coalesce((notify_prefs ->> 'preview')::boolean, true))) where id = cid;
end $$;

-- ---- dispatcher functions (service role only) ----
-- Claim up to p_limit pending events (each is handed out once; a crashed run's claim goes stale after 2 minutes). Max 3 attempts, only for events < 10 minutes old.
create or replace function kaistream.claim_push_events(p_limit integer default 20) returns jsonb
language plpgsql security definer set search_path = kaistream, pg_temp as $$
declare result jsonb;
begin
  update kaistream.notification_events set push_state = 'skipped', push_claimed_at = null where push_state = 'pending' and created_at <= now() - interval '10 minutes';
  with picked as (
    select id from kaistream.notification_events
    where push_state = 'pending' and push_attempts < 3 and (push_claimed_at is null or push_claimed_at < now() - interval '2 minutes')
    order by id limit least(greatest(coalesce(p_limit, 20), 1), 50) for update skip locked
  ), upd as (
    update kaistream.notification_events e set push_claimed_at = now(), push_attempts = e.push_attempts + 1
    from picked where e.id = picked.id returning e.id, e.creator_id, e.kind, e.payload
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', upd.id, 'kind', upd.kind, 'payload', upd.payload,
    'prefs', (select c.notify_prefs from kaistream.creators c where c.id = upd.creator_id),
    'subscriptions', (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth)), '[]'::jsonb)
                      from kaistream.push_subscriptions s where s.creator_id = upd.creator_id))), '[]'::jsonb) into result from upd;
  return result;
end $$;

create or replace function kaistream.finish_push_event(p_id bigint, p_state text) returns void
language plpgsql security definer set search_path = kaistream, pg_temp as $$
begin
  if p_state not in ('sent', 'skipped', 'failed') then raise exception 'bad state'; end if;
  -- a failed event goes back to pending (retry) until it has used its 3 attempts
  update kaistream.notification_events set push_claimed_at = null,
    push_state = case when p_state = 'failed' and push_attempts < 3 then 'pending' else p_state end where id = p_id;
end $$;

create or replace function kaistream.record_push_result(p_sub_id uuid, p_outcome text) returns void
language plpgsql security definer set search_path = kaistream, pg_temp as $$
begin
  if p_outcome = 'ok' then update kaistream.push_subscriptions set last_success_at = now(), failure_count = 0 where id = p_sub_id;
  elsif p_outcome = 'gone' then delete from kaistream.push_subscriptions where id = p_sub_id;       -- 404/410: the browser unsubscribed
  elsif p_outcome = 'error' then
    update kaistream.push_subscriptions set failure_count = failure_count + 1 where id = p_sub_id;
    delete from kaistream.push_subscriptions where id = p_sub_id and failure_count >= 10;
  else raise exception 'bad outcome'; end if;
end $$;

-- ---- privileges ----
revoke all on kaistream.push_subscriptions from anon, authenticated;
grant select, insert, update, delete on kaistream.push_subscriptions to service_role;
grant select (notify_prefs) on kaistream.creators to authenticated;
revoke execute on function kaistream.save_push_subscription(jsonb), kaistream.delete_push_subscription(text), kaistream.creator_push_status(text), kaistream.save_notify_prefs(jsonb),
  kaistream.claim_push_events(integer), kaistream.finish_push_event(bigint, text), kaistream.record_push_result(uuid, text) from public, anon, authenticated;
grant execute on function kaistream.save_push_subscription(jsonb), kaistream.delete_push_subscription(text), kaistream.creator_push_status(text), kaistream.save_notify_prefs(jsonb) to authenticated;
grant execute on function kaistream.claim_push_events(integer), kaistream.finish_push_event(bigint, text), kaistream.record_push_result(uuid, text) to service_role;
