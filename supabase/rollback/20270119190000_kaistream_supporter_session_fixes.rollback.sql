-- Rollback of 20270119190000_kaistream_supporter_session_fixes.sql: restores both functions exactly as defined in 20270119140000_kaistream_supporter_messages.sql.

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
