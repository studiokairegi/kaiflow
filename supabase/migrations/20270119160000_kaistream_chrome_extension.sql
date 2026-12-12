-- Phase E: Chrome extension backend. ADDITIVE except the 7 thin-wrapper redefinitions in section 2 (same signatures, same behaviour).
-- DEPENDS ON: hardening, Phase B, Phase C (supporter messages) and C2 (push; notify_prefs) migrations.
-- Rollback: supabase/rollback/20270119160000_kaistream_chrome_extension.rollback.sql (restores the original function bodies exactly).
--
-- Security model: the extension never holds the creator's Supabase session. The creator generates a one-time PAIRING CODE in the dashboard;
-- the extension swaps it for a random 256-bit DEVICE TOKEN (only its SHA-256 is stored). The token is revocable at any time and can only
-- do what the extension-api Edge Function exposes: read the inbox, reply, mark read, read donation status and links. It cannot change
-- settings, payments, credentials or tokens. Tables below have RLS on, no policies and no grants (deny by default).

-- =====================================================================================================================
-- 1. Internal creator-scoped functions. Bodies are IDENTICAL to the existing owner functions; the only change is that the
--    creator id is passed in (p_cid) instead of read from auth.uid(). This keeps ONE copy of the business logic that both the
--    dashboard (via the wrappers below) and the extension (via service role) use. Not callable by anon/authenticated.
-- =====================================================================================================================
create or replace function kaistream._creator_list_conversations(p_cid uuid, p_search text default null, p_limit integer default 50) returns jsonb
language plpgsql stable security definer set search_path = kaistream, pg_temp as $$
declare cid uuid := p_cid; q text := nullif(btrim(coalesce(p_search, '')), ''); pat text; lim integer := least(greatest(coalesce(p_limit, 50), 1), 100); result jsonb;
begin
  if cid is null then raise exception 'not a creator'; end if;
  if q is not null then pat := '%' || replace(replace(replace(left(q, 60), '\', '\\'), '%', '\%'), '_', '\_') || '%'; end if;
  select coalesce(jsonb_agg(x.j order by x.lm desc, x.cat desc), '[]'::jsonb) into result from (
    select c.last_message_at lm, c.created_at cat, jsonb_build_object(
      'id', c.id, 'supporter_id', s.id, 'name', s.display_name, 'email', s.email_normalized, 'status', c.status, 'blocked', s.blocked_at is not null,
      'last_message_at', c.last_message_at, 'last_preview', c.last_preview, 'unread', c.creator_unread) j
    from kaistream.conversations c join kaistream.supporters s on s.id = c.supporter_id
    where c.creator_id = cid and c.last_message_at is not null
      and (pat is null or s.display_name ilike pat escape '\' or s.email_normalized ilike pat escape '\' or c.last_preview ilike pat escape '\')
    order by c.last_message_at desc limit lim) x;
  return result;
end $$;

create or replace function kaistream._creator_get_conversation(p_cid uuid, p_conversation_id uuid, p_before bigint default null, p_limit integer default 50) returns jsonb
language plpgsql stable security definer set search_path = kaistream, pg_temp as $$
declare cid uuid := p_cid; c kaistream.conversations; s kaistream.supporters; lim integer := least(greatest(coalesce(p_limit, 50), 1), 100); msgs jsonb; recent jsonb; summary jsonb;
begin
  if cid is null then raise exception 'not a creator'; end if;
  select * into c from kaistream.conversations where id = p_conversation_id and creator_id = cid;
  if not found then raise exception 'conversation not found'; end if;
  select * into s from kaistream.supporters where id = c.supporter_id;
  select coalesce(jsonb_agg(to_jsonb(m) order by m.id), '[]'::jsonb) into msgs from (
    select id, sender, body, created_at from kaistream.messages where conversation_id = c.id and (p_before is null or id < p_before) order by id desc limit lim) m;
  -- the supporter's VERIFIED donation history (same definition of "verified" as the dashboard totals)
  select jsonb_build_object('count', count(*), 'gross_minor', coalesce(sum(amount_minor), 0), 'currency', max(currency)) into summary
  from kaistream.donations where creator_id = cid and lower(donor_email) = s.email_normalized and status in ('succeeded', 'refunded');
  select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'amount_minor', d.amount_minor, 'currency', d.currency, 'status', d.status, 'paid_at', d.paid_at,
                                               'message', d.message, 'channel', d.channel) order by d.paid_at desc), '[]'::jsonb) into recent from (
    select * from kaistream.donations where creator_id = cid and lower(donor_email) = s.email_normalized and status in ('succeeded', 'refunded') order by paid_at desc limit 10) d;
  return jsonb_build_object(
    'conversation', jsonb_build_object('id', c.id, 'status', c.status, 'created_at', c.created_at, 'unread', c.creator_unread),
    'supporter', jsonb_build_object('id', s.id, 'name', s.display_name, 'email', s.email_normalized, 'blocked', s.blocked_at is not null),
    'donations', jsonb_build_object('summary', summary, 'recent', recent), 'messages', msgs);
end $$;

create or replace function kaistream._creator_mark_read(p_cid uuid, p_conversation_id uuid, p_unread boolean default false) returns void
language plpgsql security definer set search_path = kaistream, pg_temp as $$
declare cid uuid := p_cid;
begin
  if cid is null then raise exception 'not a creator'; end if;
  update kaistream.conversations set creator_unread = case when coalesce(p_unread, false) then greatest(creator_unread, 1) else 0 end
  where id = p_conversation_id and creator_id = cid;
  if not found then raise exception 'conversation not found'; end if;
end $$;

create or replace function kaistream._creator_send_message(p_cid uuid, p_conversation_id uuid, p_body text, p_client_key text) returns jsonb
language plpgsql security definer set search_path = kaistream, pg_temp as $$
declare cid uuid := p_cid; c kaistream.conversations; s kaistream.supporters; v_body text := btrim(coalesce(p_body, '')); mid bigint; mat timestamptz;
begin
  if cid is null then raise exception 'not a creator'; end if;
  select * into c from kaistream.conversations where id = p_conversation_id and creator_id = cid for update;
  if not found then raise exception 'conversation not found'; end if;
  select * into s from kaistream.supporters where id = c.supporter_id;
  if s.blocked_at is not null then return jsonb_build_object('status', 'blocked'); end if;
  if char_length(v_body) < 1 or char_length(v_body) > 2000 then return jsonb_build_object('status', 'invalid'); end if;
  insert into kaistream.messages (conversation_id, sender, body, client_key) values (c.id, 'creator', v_body, p_client_key)
  on conflict (conversation_id, client_key) do nothing returning id, created_at into mid, mat;
  if mid is null then
    select id, created_at into mid, mat from kaistream.messages where conversation_id = c.id and client_key = p_client_key;
    return jsonb_build_object('status', 'ok', 'id', mid, 'created_at', mat, 'duplicate', true);
  end if;
  -- replying implies the thread was read, and reopens a closed one
  update kaistream.conversations set last_message_at = mat, last_preview = left(v_body, 120), supporter_unread = supporter_unread + 1, creator_unread = 0, status = 'open' where id = c.id;
  return jsonb_build_object('status', 'ok', 'id', mid, 'created_at', mat, 'duplicate', false);
end $$;

create or replace function kaistream._creator_unread_total(p_cid uuid) returns integer
language plpgsql stable security definer set search_path = kaistream, pg_temp as $$
declare cid uuid := p_cid;
begin
  if cid is null then raise exception 'not a creator'; end if;
  return (select count(*)::integer from kaistream.conversations where creator_id = cid and creator_unread > 0);
end $$;

create or replace function kaistream._dashboard_overview(p_cid uuid, p_from timestamptz default null, p_to timestamptz default null, p_tz text default 'Africa/Nairobi') returns jsonb
language plpgsql stable security definer set search_path = kaistream, pg_temp as $$
declare cid uuid := p_cid; tz text := p_tz; result jsonb;
begin
  if cid is null then raise exception 'not a creator'; end if;
  if not exists (select 1 from pg_timezone_names where name = tz) then tz := 'Africa/Nairobi'; end if;
  with paid as (
    select * from kaistream.donations
    where creator_id = cid and status in ('succeeded', 'refunded') and (p_from is null or paid_at >= p_from) and (p_to is null or paid_at < p_to)
  ), repeat_emails as (
    select lower(donor_email) e from kaistream.donations where creator_id = cid and status in ('succeeded', 'refunded') group by 1 having count(*) > 1
  )
  select jsonb_build_object(
    'currency', (select currency from kaistream.creators where id = cid),
    'gross_minor', coalesce((select sum(amount_minor) from paid), 0),
    'fees_minor', coalesce((select sum(coalesce(fee_minor, 0)) from paid), 0),
    'refunded_minor', coalesce((select sum(refunded_minor) from paid), 0),
    'count', (select count(*) from paid),
    'statuses', (select coalesce(jsonb_object_agg(status, n), '{}'::jsonb) from (
        select status, count(*) n from kaistream.donations where creator_id = cid and (p_from is null or created_at >= p_from) and (p_to is null or created_at < p_to) group by status) s),
    'daily', (select coalesce(jsonb_agg(jsonb_build_object('day', d, 'gross_minor', g, 'count', n) order by d), '[]'::jsonb) from (
        select (paid_at at time zone tz)::date d, sum(amount_minor) g, count(*) n from paid group by 1) x),
    'channels', (select coalesce(jsonb_agg(jsonb_build_object('channel', ch, 'count', n, 'gross_minor', g) order by g desc), '[]'::jsonb) from (
        select coalesce(channel, 'unknown') ch, count(*) n, sum(amount_minor) g from paid group by 1) y),
    'supporters', jsonb_build_object(
        'unique', (select count(distinct lower(donor_email)) from paid),
        'returning', (select count(distinct lower(donor_email)) from paid where lower(donor_email) in (select e from repeat_emails)))
  ) into result;
  return result;
end $$;

create or replace function kaistream._dashboard_links(p_cid uuid) returns jsonb
language plpgsql stable security definer set search_path = kaistream, pg_temp as $$
declare cid uuid := p_cid;
begin
  if cid is null then raise exception 'not a creator'; end if;
  return jsonb_build_object(
    'default', (select jsonb_build_object('count', count(*), 'gross_minor', coalesce(sum(amount_minor), 0)) from kaistream.donations
                where creator_id = cid and link_id is null and status in ('succeeded', 'refunded')),
    'links', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', l.id, 'slug', l.slug, 'name', l.name, 'suggested_amounts', l.suggested_amounts, 'min_amount_minor', l.min_amount_minor,
        'max_amount_minor', l.max_amount_minor, 'allow_message', l.allow_message, 'is_active', l.is_active, 'created_at', l.created_at,
        'count', coalesce(s.n, 0), 'gross_minor', coalesce(s.g, 0)) order by l.created_at), '[]'::jsonb)
      from kaistream.donation_links l
      left join (select link_id, count(*) n, sum(amount_minor) g from kaistream.donations where creator_id = cid and status in ('succeeded', 'refunded') group by link_id) s on s.link_id = l.id
      where l.creator_id = cid));
end $$;


-- =====================================================================================================================
-- 2. The existing owner functions become thin wrappers (same name, parameters, return type, volatility and grants as before).
-- =====================================================================================================================
create or replace function kaistream.creator_list_conversations(p_search text default null, p_limit integer default 50) returns jsonb
language plpgsql stable security definer set search_path = kaistream, pg_temp as $$
begin
  return kaistream._creator_list_conversations(kaistream.my_creator_id(), p_search, p_limit);
end $$;

create or replace function kaistream.creator_get_conversation(p_conversation_id uuid, p_before bigint default null, p_limit integer default 50) returns jsonb
language plpgsql stable security definer set search_path = kaistream, pg_temp as $$
begin
  return kaistream._creator_get_conversation(kaistream.my_creator_id(), p_conversation_id, p_before, p_limit);
end $$;

create or replace function kaistream.creator_mark_read(p_conversation_id uuid, p_unread boolean default false) returns void
language plpgsql security definer set search_path = kaistream, pg_temp as $$
begin
  perform kaistream._creator_mark_read(kaistream.my_creator_id(), p_conversation_id, p_unread);
end $$;

create or replace function kaistream.creator_send_message(p_conversation_id uuid, p_body text, p_client_key text) returns jsonb
language plpgsql security definer set search_path = kaistream, pg_temp as $$
begin
  return kaistream._creator_send_message(kaistream.my_creator_id(), p_conversation_id, p_body, p_client_key);
end $$;

create or replace function kaistream.creator_unread_total() returns integer
language plpgsql stable security definer set search_path = kaistream, pg_temp as $$
begin
  return kaistream._creator_unread_total(kaistream.my_creator_id());
end $$;

create or replace function kaistream.dashboard_overview(p_from timestamptz default null, p_to timestamptz default null, p_tz text default 'Africa/Nairobi') returns jsonb
language plpgsql stable security definer set search_path = kaistream, pg_temp as $$
begin
  return kaistream._dashboard_overview(kaistream.my_creator_id(), p_from, p_to, p_tz);
end $$;

create or replace function kaistream.dashboard_links() returns jsonb
language plpgsql stable security definer set search_path = kaistream, pg_temp as $$
begin
  return kaistream._dashboard_links(kaistream.my_creator_id());
end $$;


-- =====================================================================================================================
-- 3. Pairing and devices
-- =====================================================================================================================
create table if not exists kaistream.extension_pairings (
  code_hash text primary key check (code_hash ~ '^[0-9a-f]{64}$'),
  creator_id uuid not null references kaistream.creators(id) on delete cascade,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create table if not exists kaistream.extension_devices (
  id uuid primary key default gen_random_uuid(),
  creator_id uuid not null references kaistream.creators(id) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  name text not null check (char_length(name) between 1 and 60),
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz,
  last_ack_event_id bigint not null default 0 check (last_ack_event_id >= 0)
);
create index if not exists extension_devices_active_idx on kaistream.extension_devices (creator_id) where revoked_at is null;
alter table kaistream.extension_pairings enable row level security;
alter table kaistream.extension_devices enable row level security;

-- Owner: create a one-time pairing code (10 characters from a 32-letter alphabet without look-alikes; 50 bits; valid 10 minutes; shown once).
create or replace function kaistream.create_extension_pairing() returns jsonb
language plpgsql security definer set search_path = kaistream, extensions, pg_temp as $$
declare cid uuid := kaistream.my_creator_id(); alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; bytes bytea; code text := ''; i integer;
begin
  if cid is null then raise exception 'not a creator'; end if;
  delete from kaistream.extension_pairings where expires_at < now() - interval '1 day';
  if (select count(*) from kaistream.extension_pairings where creator_id = cid and used_at is null and expires_at > now()) >= 5 then
    raise exception 'too many open pairing codes; wait for them to expire';
  end if;
  bytes := gen_random_bytes(10);
  for i in 0..9 loop code := code || substr(alphabet, (get_byte(bytes, i) % 32) + 1, 1); end loop;   -- 256 mod 32 = 0: no modulo bias
  insert into kaistream.extension_pairings (code_hash, creator_id, expires_at) values (encode(digest(code, 'sha256'), 'hex'), cid, now() + interval '10 minutes');
  return jsonb_build_object('code', substr(code, 1, 5) || '-' || substr(code, 6, 5), 'expires_in_seconds', 600);
end $$;

create or replace function kaistream.list_extension_devices() returns jsonb
language plpgsql stable security definer set search_path = kaistream, pg_temp as $$
declare cid uuid := kaistream.my_creator_id();
begin
  if cid is null then raise exception 'not a creator'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'created_at', created_at, 'last_used_at', last_used_at) order by created_at desc), '[]'::jsonb)
          from kaistream.extension_devices where creator_id = cid and revoked_at is null);
end $$;

create or replace function kaistream.revoke_extension_device(p_id uuid) returns void
language plpgsql security definer set search_path = kaistream, pg_temp as $$
declare cid uuid := kaistream.my_creator_id();
begin
  if cid is null then raise exception 'not a creator'; end if;
  update kaistream.extension_devices set revoked_at = now() where id = p_id and creator_id = cid and revoked_at is null;
  if not found then raise exception 'device not found'; end if;
end $$;

-- =====================================================================================================================
-- 4. Extension-side functions (service role only; called by the extension-api Edge Function)
-- =====================================================================================================================
-- Exchange a pairing code for a device (one time). New devices start at "now": they never replay old notifications.
create or replace function kaistream.ext_pair(p_code_hash text, p_token_hash text, p_name text) returns jsonb
language plpgsql security definer set search_path = kaistream, pg_temp as $$
declare pr kaistream.extension_pairings; last_ev bigint; v_name text;
begin
  select * into pr from kaistream.extension_pairings where code_hash = p_code_hash and used_at is null and expires_at > now() for update;
  if not found then return jsonb_build_object('status', 'invalid'); end if;
  update kaistream.extension_pairings set used_at = now() where code_hash = pr.code_hash;
  -- at most 5 active devices: keep the 4 newest, the new one makes 5
  update kaistream.extension_devices set revoked_at = now() where id in (
    select id from kaistream.extension_devices where creator_id = pr.creator_id and revoked_at is null order by created_at desc offset 4);
  select coalesce(max(id), 0) into last_ev from kaistream.notification_events where creator_id = pr.creator_id;
  v_name := left(coalesce(nullif(btrim(regexp_replace(coalesce(p_name, ''), '[[:cntrl:]]', '', 'g')), ''), 'Chrome'), 60);
  insert into kaistream.extension_devices (creator_id, token_hash, name, last_ack_event_id) values (pr.creator_id, p_token_hash, v_name, last_ev);
  return jsonb_build_object('status', 'ok', 'creator_name', (select display_name from kaistream.creators where id = pr.creator_id));
end $$;

-- Resolve a device token. NULL when unknown or revoked.
create or replace function kaistream.ext_context(p_token_hash text) returns jsonb
language plpgsql security definer set search_path = kaistream, pg_temp as $$
declare d kaistream.extension_devices;
begin
  select * into d from kaistream.extension_devices where token_hash = p_token_hash and revoked_at is null;
  if not found then return null; end if;
  if d.last_used_at is null or d.last_used_at < now() - interval '5 minutes' then update kaistream.extension_devices set last_used_at = now() where id = d.id; end if;
  return jsonb_build_object('device_id', d.id, 'creator_id', d.creator_id, 'last_ack', d.last_ack_event_id);
end $$;

-- One cheap call every ~30 s. Events after the cursor (at-least-once: the client acknowledges AFTER showing them), verified donations
-- newer than p_since, unread count and the preview preference. Returns display names only: never email addresses.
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

create or replace function kaistream.ext_ack(p_token_hash text, p_event_id bigint) returns void
language plpgsql security definer set search_path = kaistream, pg_temp as $$
declare ctx jsonb := kaistream.ext_context(p_token_hash); cid uuid;
begin
  if ctx is null then return; end if;
  cid := (ctx ->> 'creator_id')::uuid;
  -- bounded by the newest real event, so a bad client cannot push the cursor past events that do not exist yet
  update kaistream.extension_devices set last_ack_event_id = greatest(last_ack_event_id, least(coalesce(p_event_id, 0), (select coalesce(max(id), 0) from kaistream.notification_events where creator_id = cid)))
  where id = (ctx ->> 'device_id')::uuid;
end $$;

-- Popup overview: today / last 7 days (verified donations only: same definition as the dashboard), recent donations, integrations. No secrets.
create or replace function kaistream.ext_status(p_token_hash text) returns jsonb
language plpgsql security definer set search_path = kaistream, pg_temp as $$
declare ctx jsonb := kaistream.ext_context(p_token_hash); cid uuid; tz constant text := 'Africa/Nairobi'; t0 timestamptz; today jsonb; week jsonb; yt jsonb; seen timestamptz;
begin
  if ctx is null then return jsonb_build_object('status', 'unauthorized'); end if;
  cid := (ctx ->> 'creator_id')::uuid;
  t0 := (date_trunc('day', now() at time zone tz)) at time zone tz;
  today := kaistream._dashboard_overview(cid, t0, null, tz);
  week := kaistream._dashboard_overview(cid, t0 - interval '6 days', null, tz);
  select jsonb_build_object('connected', true, 'monitoring', monitoring, 'live', live_chat_id is not null, 'channel', channel_title, 'error', last_error) into yt
    from kaistream.youtube_state where creator_id = cid;
  select overlay_last_seen into seen from kaistream.creators where id = cid;
  return jsonb_build_object('status', 'ok',
    'creator_name', (select display_name from kaistream.creators where id = cid), 'currency', today ->> 'currency',
    'today', jsonb_build_object('gross_minor', today -> 'gross_minor', 'refunded_minor', today -> 'refunded_minor', 'fees_minor', today -> 'fees_minor', 'count', today -> 'count'),
    'week', jsonb_build_object('gross_minor', week -> 'gross_minor', 'refunded_minor', week -> 'refunded_minor', 'fees_minor', week -> 'fees_minor', 'count', week -> 'count'),
    'recent', (select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'amount_minor', d.amount_minor, 'currency', d.currency, 'paid_at', d.paid_at,
                 'name', case when d.is_anonymous then 'Anonymous' else coalesce(nullif(left(btrim(d.donor_name), 60), ''), 'Someone') end) order by d.paid_at desc), '[]'::jsonb)
               from (select * from kaistream.donations where creator_id = cid and status in ('succeeded', 'refunded') order by paid_at desc limit 5) d),
    'overlay_last_seen', seen, 'youtube', coalesce(yt, jsonb_build_object('connected', false)), 'unread', kaistream._creator_unread_total(cid));
end $$;

create or replace function kaistream.ext_logout(p_token_hash text) returns void
language sql security definer set search_path = kaistream, pg_temp as $$
  update kaistream.extension_devices set revoked_at = now() where token_hash = p_token_hash and revoked_at is null $$;

-- =====================================================================================================================
-- 5. Privileges
-- =====================================================================================================================
revoke all on kaistream.extension_pairings, kaistream.extension_devices from anon, authenticated;
grant select, insert, update, delete on kaistream.extension_pairings, kaistream.extension_devices to service_role;
revoke execute on function
  kaistream._creator_list_conversations(uuid, text, integer),
  kaistream._creator_get_conversation(uuid, uuid, bigint, integer),
  kaistream._creator_mark_read(uuid, uuid, boolean),
  kaistream._creator_send_message(uuid, uuid, text, text),
  kaistream._creator_unread_total(uuid),
  kaistream._dashboard_overview(uuid, timestamptz, timestamptz, text),
  kaistream._dashboard_links(uuid),
  kaistream.create_extension_pairing(), kaistream.list_extension_devices(), kaistream.revoke_extension_device(uuid),
  kaistream.ext_pair(text, text, text), kaistream.ext_context(text), kaistream.ext_poll(text, bigint, timestamptz), kaistream.ext_ack(text, bigint), kaistream.ext_status(text), kaistream.ext_logout(text)
from public, anon, authenticated;
grant execute on function
  kaistream._creator_list_conversations(uuid, text, integer),
  kaistream._creator_get_conversation(uuid, uuid, bigint, integer),
  kaistream._creator_mark_read(uuid, uuid, boolean),
  kaistream._creator_send_message(uuid, uuid, text, text),
  kaistream._creator_unread_total(uuid),
  kaistream._dashboard_overview(uuid, timestamptz, timestamptz, text),
  kaistream._dashboard_links(uuid),
  kaistream.ext_pair(text, text, text), kaistream.ext_context(text), kaistream.ext_poll(text, bigint, timestamptz), kaistream.ext_ack(text, bigint), kaistream.ext_status(text), kaistream.ext_logout(text)
to service_role;
grant execute on function kaistream.create_extension_pairing(), kaistream.list_extension_devices(), kaistream.revoke_extension_device(uuid) to authenticated;
