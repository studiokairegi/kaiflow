-- Phase C: private supporter messaging ("Kair DM"). ADDITIVE ONLY.
-- DEPENDS ON 20270119120000_kaistream_hardening.sql (my_creator_id, rate_limit_hit, privilege model) and the Phase B migration for nothing else.
-- Rollback: supabase/rollback/20270119140000_kaistream_supporter_messages.rollback.sql (manual).
--
-- Access model:
--   * Supporters have NO database access at all. They reach their ONE conversation only through the `supporter-chat` Edge Function
--     (service role), with a random session secret of which only the SHA-256 is stored. The conversation is resolved from the session, never from a client-supplied id.
--   * The creator reaches data only through the creator_* functions below. Each re-checks my_creator_id() and that the row belongs to that creator.
--   * Every table has RLS enabled, NO policies and NO grants for anon/authenticated: deny by default. Nothing here is ever written to donation_events,
--     so messages cannot reach the overlay feed or any public feed.

create table if not exists kaistream.supporters (
  id uuid primary key default gen_random_uuid(),
  creator_id uuid not null references kaistream.creators(id) on delete cascade,
  email_normalized text not null,
  display_name text not null,
  blocked_at timestamptz,
  created_at timestamptz not null default now(),
  unique (creator_id, email_normalized),
  constraint supporters_name_chk check (char_length(display_name) between 1 and 60)
);

create table if not exists kaistream.conversations (
  id uuid primary key default gen_random_uuid(),
  creator_id uuid not null references kaistream.creators(id) on delete cascade,
  supporter_id uuid not null unique references kaistream.supporters(id) on delete cascade,
  status text not null default 'open' check (status in ('open', 'closed')),
  created_at timestamptz not null default now(),
  last_message_at timestamptz,
  last_preview text,
  creator_unread integer not null default 0 check (creator_unread >= 0),
  supporter_unread integer not null default 0 check (supporter_unread >= 0)
);
create index if not exists conversations_inbox_idx on kaistream.conversations (creator_id, last_message_at desc nulls last);

create table if not exists kaistream.messages (
  id bigint generated always as identity primary key,
  conversation_id uuid not null references kaistream.conversations(id) on delete cascade,
  sender text not null check (sender in ('creator', 'supporter')),
  body text not null check (char_length(body) between 1 and 2000),
  client_key text,
  created_at timestamptz not null default now(),
  unique (conversation_id, client_key)         -- makes a retried send idempotent (NULL keys never collide)
);
create index if not exists messages_thread_idx on kaistream.messages (conversation_id, id desc);

-- One conversation claim per verified donation: the reference cannot be exchanged for a session twice.
create table if not exists kaistream.conversation_claims (
  donation_id uuid primary key references kaistream.donations(id) on delete cascade,
  supporter_id uuid not null references kaistream.supporters(id) on delete cascade,
  claimed_at timestamptz not null default now()
);

create table if not exists kaistream.supporter_sessions (
  token_hash text primary key check (token_hash ~ '^[0-9a-f]{64}$'),
  supporter_id uuid not null references kaistream.supporters(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  last_used_at timestamptz
);
create index if not exists supporter_sessions_supporter_idx on kaistream.supporter_sessions (supporter_id) where revoked_at is null;

-- Durable notification outbox (dashboard badge now; web push and the Chrome extension later read the same rows).
-- dedupe_key makes "one notification per message" structural, not best effort.
create table if not exists kaistream.notification_events (
  id bigint generated always as identity primary key,
  creator_id uuid not null references kaistream.creators(id) on delete cascade,
  kind text not null check (kind in ('supporter_message')),
  ref_id text not null,
  dedupe_key text not null unique,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists notification_events_creator_idx on kaistream.notification_events (creator_id, id desc);

alter table kaistream.supporters enable row level security;
alter table kaistream.conversations enable row level security;
alter table kaistream.messages enable row level security;
alter table kaistream.conversation_claims enable row level security;
alter table kaistream.supporter_sessions enable row level security;
alter table kaistream.notification_events enable row level security;

-- =====================================================================================================================
-- Supporter-side functions (service role only; called by the supporter-chat Edge Function)
-- =====================================================================================================================

-- Exchange a VERIFIED donation reference for a conversation session. Eligibility is read from the donation row itself:
-- only status succeeded (or refunded, which can only follow a success) qualifies. Pending / failed / abandoned / needs_review do not.
create or replace function kaistream.claim_conversation(p_reference text, p_token_hash text, p_ttl_days integer default 30) returns jsonb
language plpgsql security definer set search_path = kaistream, pg_temp as $$
declare d kaistream.donations; s kaistream.supporters; cv kaistream.conversations; v_name text;
begin
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then raise exception 'bad token hash'; end if;
  select * into d from kaistream.donations where reference = p_reference for update;
  if not found then return jsonb_build_object('status', 'not_found'); end if;
  if d.status not in ('succeeded', 'refunded') then return jsonb_build_object('status', 'not_eligible'); end if;
  if exists (select 1 from kaistream.conversation_claims where donation_id = d.id) then return jsonb_build_object('status', 'already_claimed'); end if;

  v_name := case when d.is_anonymous then 'Anonymous supporter'
                 else left(coalesce(nullif(btrim(regexp_replace(coalesce(d.donor_name, ''), '[[:cntrl:]]', '', 'g')), ''), 'Supporter'), 60) end;
  insert into kaistream.supporters (creator_id, email_normalized, display_name)
  values (d.creator_id, lower(btrim(d.donor_email)), v_name)
  on conflict (creator_id, email_normalized) do update set display_name = kaistream.supporters.display_name
  returning * into s;
  if s.blocked_at is not null then return jsonb_build_object('status', 'blocked'); end if;

  insert into kaistream.conversations (creator_id, supporter_id) values (d.creator_id, s.id) on conflict (supporter_id) do nothing;
  select * into cv from kaistream.conversations where supporter_id = s.id;

  -- at most 3 active devices: keep the 2 newest existing sessions, the new one makes 3
  update kaistream.supporter_sessions set revoked_at = now() where token_hash in (
    select token_hash from kaistream.supporter_sessions where supporter_id = s.id and revoked_at is null and expires_at > now() order by created_at desc offset 2);
  insert into kaistream.conversation_claims (donation_id, supporter_id) values (d.id, s.id);
  insert into kaistream.supporter_sessions (token_hash, supporter_id, expires_at)
  values (p_token_hash, s.id, now() + make_interval(days => least(greatest(coalesce(p_ttl_days, 30), 1), 90)));
  return jsonb_build_object('status', 'ok', 'conversation_id', cv.id);
end $$;

-- Resolve a session secret hash to its supporter/conversation. NULL when unknown, revoked or expired.
create or replace function kaistream.supporter_context(p_token_hash text) returns jsonb
language plpgsql security definer set search_path = kaistream, pg_temp as $$
declare r record;
begin
  select ss.supporter_id, s.creator_id, s.blocked_at, c.id as conv_id, c.status into r
  from kaistream.supporter_sessions ss
  join kaistream.supporters s on s.id = ss.supporter_id
  join kaistream.conversations c on c.supporter_id = s.id
  where ss.token_hash = p_token_hash and ss.revoked_at is null and ss.expires_at > now();
  if not found then return null; end if;
  update kaistream.supporter_sessions set last_used_at = now() where token_hash = p_token_hash and (last_used_at is null or last_used_at < now() - interval '5 minutes');
  return jsonb_build_object('supporter_id', r.supporter_id, 'creator_id', r.creator_id, 'conversation_id', r.conv_id, 'status', r.status, 'blocked', r.blocked_at is not null);
end $$;

create or replace function kaistream.supporter_post_message(p_token_hash text, p_body text, p_client_key text) returns jsonb
language plpgsql security definer set search_path = kaistream, pg_temp as $$
declare ctx jsonb := kaistream.supporter_context(p_token_hash); conv uuid; v_body text := btrim(coalesce(p_body, '')); mid bigint; mat timestamptz; v_name text;
begin
  if ctx is null then return jsonb_build_object('status', 'unauthorized'); end if;
  if (ctx ->> 'blocked')::boolean then return jsonb_build_object('status', 'blocked'); end if;
  if ctx ->> 'status' <> 'open' then return jsonb_build_object('status', 'closed'); end if;
  if char_length(v_body) < 1 or char_length(v_body) > 2000 then return jsonb_build_object('status', 'invalid'); end if;
  conv := (ctx ->> 'conversation_id')::uuid;

  insert into kaistream.messages (conversation_id, sender, body, client_key) values (conv, 'supporter', v_body, p_client_key)
  on conflict (conversation_id, client_key) do nothing returning id, created_at into mid, mat;
  if mid is null then   -- a retry of a message that was already stored: report it, change nothing
    select id, created_at into mid, mat from kaistream.messages where conversation_id = conv and client_key = p_client_key;
    return jsonb_build_object('status', 'ok', 'id', mid, 'created_at', mat, 'duplicate', true);
  end if;

  update kaistream.conversations set last_message_at = mat, last_preview = left(v_body, 120), creator_unread = creator_unread + 1 where id = conv;
  select display_name into v_name from kaistream.supporters where id = (ctx ->> 'supporter_id')::uuid;
  insert into kaistream.notification_events (creator_id, kind, ref_id, dedupe_key, payload)
  values ((ctx ->> 'creator_id')::uuid, 'supporter_message', mid::text, 'msg:' || mid,
          jsonb_build_object('conversation_id', conv, 'name', v_name, 'preview', left(v_body, 120)))
  on conflict (dedupe_key) do nothing;
  return jsonb_build_object('status', 'ok', 'id', mid, 'created_at', mat, 'duplicate', false);
end $$;

-- Messages for the session's own conversation. after>0 -> newer than that id; otherwise the latest page (optionally before an id).
-- Always returned oldest-first. Reading marks the supporter's unread counter as read.
create or replace function kaistream.supporter_messages(p_token_hash text, p_after bigint default null, p_before bigint default null, p_limit integer default 50) returns jsonb
language plpgsql security definer set search_path = kaistream, pg_temp as $$
declare ctx jsonb := kaistream.supporter_context(p_token_hash); conv uuid; lim integer := least(greatest(coalesce(p_limit, 50), 1), 100); arr jsonb; cname text;
begin
  if ctx is null then return jsonb_build_object('status', 'unauthorized'); end if;
  conv := (ctx ->> 'conversation_id')::uuid;
  if coalesce(p_after, 0) > 0 then
    select coalesce(jsonb_agg(to_jsonb(m) order by m.id), '[]'::jsonb) into arr from (
      select id, sender, body, created_at from kaistream.messages where conversation_id = conv and id > p_after order by id asc limit lim) m;
  else
    select coalesce(jsonb_agg(to_jsonb(m) order by m.id), '[]'::jsonb) into arr from (
      select id, sender, body, created_at from kaistream.messages where conversation_id = conv and (p_before is null or id < p_before) order by id desc limit lim) m;
  end if;
  update kaistream.conversations set supporter_unread = 0 where id = conv and supporter_unread <> 0;
  select display_name into cname from kaistream.creators where id = (ctx ->> 'creator_id')::uuid;
  return jsonb_build_object('status', 'ok', 'conversation_status', ctx ->> 'status', 'blocked', (ctx ->> 'blocked')::boolean, 'creator_name', cname, 'messages', arr);
end $$;

create or replace function kaistream.supporter_logout(p_token_hash text) returns void
language sql security definer set search_path = kaistream, pg_temp as $$
  update kaistream.supporter_sessions set revoked_at = now() where token_hash = p_token_hash and revoked_at is null $$;

-- =====================================================================================================================
-- Creator-side functions (authenticated owner only; each re-checks ownership of every row it touches)
-- =====================================================================================================================

create or replace function kaistream.creator_list_conversations(p_search text default null, p_limit integer default 50) returns jsonb
language plpgsql stable security definer set search_path = kaistream, pg_temp as $$
declare cid uuid := kaistream.my_creator_id(); q text := nullif(btrim(coalesce(p_search, '')), ''); pat text; lim integer := least(greatest(coalesce(p_limit, 50), 1), 100); result jsonb;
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

create or replace function kaistream.creator_get_conversation(p_conversation_id uuid, p_before bigint default null, p_limit integer default 50) returns jsonb
language plpgsql stable security definer set search_path = kaistream, pg_temp as $$
declare cid uuid := kaistream.my_creator_id(); c kaistream.conversations; s kaistream.supporters; lim integer := least(greatest(coalesce(p_limit, 50), 1), 100); msgs jsonb; recent jsonb; summary jsonb;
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

create or replace function kaistream.creator_mark_read(p_conversation_id uuid, p_unread boolean default false) returns void
language plpgsql security definer set search_path = kaistream, pg_temp as $$
declare cid uuid := kaistream.my_creator_id();
begin
  if cid is null then raise exception 'not a creator'; end if;
  update kaistream.conversations set creator_unread = case when coalesce(p_unread, false) then greatest(creator_unread, 1) else 0 end
  where id = p_conversation_id and creator_id = cid;
  if not found then raise exception 'conversation not found'; end if;
end $$;

create or replace function kaistream.creator_send_message(p_conversation_id uuid, p_body text, p_client_key text) returns jsonb
language plpgsql security definer set search_path = kaistream, pg_temp as $$
declare cid uuid := kaistream.my_creator_id(); c kaistream.conversations; s kaistream.supporters; v_body text := btrim(coalesce(p_body, '')); mid bigint; mat timestamptz;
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

create or replace function kaistream.creator_set_conversation_status(p_conversation_id uuid, p_status text) returns void
language plpgsql security definer set search_path = kaistream, pg_temp as $$
declare cid uuid := kaistream.my_creator_id();
begin
  if cid is null then raise exception 'not a creator'; end if;
  if p_status not in ('open', 'closed') then raise exception 'invalid status'; end if;
  update kaistream.conversations set status = p_status where id = p_conversation_id and creator_id = cid;
  if not found then raise exception 'conversation not found'; end if;
end $$;

-- Blocking also ends every active session of that supporter immediately.
create or replace function kaistream.creator_set_blocked(p_supporter_id uuid, p_blocked boolean) returns void
language plpgsql security definer set search_path = kaistream, pg_temp as $$
declare cid uuid := kaistream.my_creator_id();
begin
  if cid is null then raise exception 'not a creator'; end if;
  update kaistream.supporters set blocked_at = case when coalesce(p_blocked, false) then now() else null end where id = p_supporter_id and creator_id = cid;
  if not found then raise exception 'supporter not found'; end if;
  if coalesce(p_blocked, false) then update kaistream.supporter_sessions set revoked_at = now() where supporter_id = p_supporter_id and revoked_at is null; end if;
end $$;

-- Number of conversations with unread supporter messages (drives the sidebar badge).
create or replace function kaistream.creator_unread_total() returns integer
language plpgsql stable security definer set search_path = kaistream, pg_temp as $$
declare cid uuid := kaistream.my_creator_id();
begin
  if cid is null then raise exception 'not a creator'; end if;
  return (select count(*)::integer from kaistream.conversations where creator_id = cid and creator_unread > 0);
end $$;

-- =====================================================================================================================
-- Privileges: deny by default; grant exactly what each caller needs.
-- =====================================================================================================================
revoke all on kaistream.supporters, kaistream.conversations, kaistream.messages, kaistream.conversation_claims, kaistream.supporter_sessions, kaistream.notification_events from anon, authenticated;
grant select, insert, update, delete on kaistream.supporters, kaistream.conversations, kaistream.messages, kaistream.conversation_claims, kaistream.supporter_sessions, kaistream.notification_events to service_role;

revoke execute on function
  kaistream.claim_conversation(text, text, integer), kaistream.supporter_context(text), kaistream.supporter_post_message(text, text, text),
  kaistream.supporter_messages(text, bigint, bigint, integer), kaistream.supporter_logout(text),
  kaistream.creator_list_conversations(text, integer), kaistream.creator_get_conversation(uuid, bigint, integer), kaistream.creator_mark_read(uuid, boolean),
  kaistream.creator_send_message(uuid, text, text), kaistream.creator_set_conversation_status(uuid, text), kaistream.creator_set_blocked(uuid, boolean), kaistream.creator_unread_total()
from public, anon, authenticated;
grant execute on function kaistream.claim_conversation(text, text, integer), kaistream.supporter_context(text), kaistream.supporter_post_message(text, text, text),
  kaistream.supporter_messages(text, bigint, bigint, integer), kaistream.supporter_logout(text) to service_role;
grant execute on function kaistream.creator_list_conversations(text, integer), kaistream.creator_get_conversation(uuid, bigint, integer), kaistream.creator_mark_read(uuid, boolean),
  kaistream.creator_send_message(uuid, text, text), kaistream.creator_set_conversation_status(uuid, text), kaistream.creator_set_blocked(uuid, boolean), kaistream.creator_unread_total() to authenticated;
