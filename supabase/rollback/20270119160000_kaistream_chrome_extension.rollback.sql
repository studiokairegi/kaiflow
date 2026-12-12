-- Rolls back 20270119160000_kaistream_chrome_extension.sql. Run manually. Revokes every paired extension device (they stop working immediately).
-- First restore the original owner functions exactly as defined by the Phase B / Phase C migrations, then drop what this migration added.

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

create or replace function kaistream.creator_unread_total() returns integer
language plpgsql stable security definer set search_path = kaistream, pg_temp as $$
declare cid uuid := kaistream.my_creator_id();
begin
  if cid is null then raise exception 'not a creator'; end if;
  return (select count(*)::integer from kaistream.conversations where creator_id = cid and creator_unread > 0);
end $$;

create or replace function kaistream.dashboard_overview(p_from timestamptz default null, p_to timestamptz default null, p_tz text default 'Africa/Nairobi') returns jsonb
language plpgsql stable security definer set search_path = kaistream, pg_temp as $$
declare cid uuid := kaistream.my_creator_id(); tz text := p_tz; result jsonb;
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

create or replace function kaistream.dashboard_links() returns jsonb
language plpgsql stable security definer set search_path = kaistream, pg_temp as $$
declare cid uuid := kaistream.my_creator_id();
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

drop function if exists kaistream.ext_logout(text);
drop function if exists kaistream.ext_status(text);
drop function if exists kaistream.ext_ack(text, bigint);
drop function if exists kaistream.ext_poll(text, bigint, timestamptz);
drop function if exists kaistream.ext_context(text);
drop function if exists kaistream.ext_pair(text, text, text);
drop function if exists kaistream.revoke_extension_device(uuid);
drop function if exists kaistream.list_extension_devices();
drop function if exists kaistream.create_extension_pairing();
drop function if exists kaistream._creator_list_conversations(uuid, text, integer);
drop function if exists kaistream._creator_get_conversation(uuid, uuid, bigint, integer);
drop function if exists kaistream._creator_mark_read(uuid, uuid, boolean);
drop function if exists kaistream._creator_send_message(uuid, uuid, text, text);
drop function if exists kaistream._creator_unread_total(uuid);
drop function if exists kaistream._dashboard_overview(uuid, timestamptz, timestamptz, text);
drop function if exists kaistream._dashboard_links(uuid);
drop table if exists kaistream.extension_devices;
drop table if exists kaistream.extension_pairings;
