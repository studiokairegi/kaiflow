-- Hardening migration (forward-only; migrations 20261105090000/100000/110000 are untouched).
--
-- What this does, in order:
--   1. Enforce a single creator row (the app is Studio Kairegi only).
--   2. Widen donation statuses (abandoned, needs_review), add partial-refund tracking, add sanity constraints.
--   3. Rate-limit counters (service role only).
--   4. Webhook events become a claim/complete/fail state machine so a failed attempt stays retryable.
--   5. Atomic, locked settlement RPCs that compare amount + currency INSIDE the transaction.
--   6. YouTube support: OAuth one-time state, ingest-failure recovery, atomic stream-session open, lease owner.
--   7. Validated owner RPCs (save_alert_style, save_goal) instead of free-form writes.
--   8. Privileges: revoke the implicit Supabase grants from anon/authenticated and grant back only what the dashboard needs.
--
-- Safe to re-run partly: statements use IF [NOT] EXISTS / CREATE OR REPLACE where Postgres allows it.

-- ---------------------------------------------------------------------------------------------------------------
-- 1. Single creator. This unique index on a constant allows at most ONE row in kaistream.creators.
--    If you already have more than one row this statement fails loudly; resolve that manually first.
-- ---------------------------------------------------------------------------------------------------------------
create unique index if not exists creators_single_row_uidx on kaistream.creators ((true));

-- Money/config sanity. NOT VALID = enforced for new/updated rows without rescanning existing data.
alter table kaistream.creators drop constraint if exists creators_amount_bounds_chk;
alter table kaistream.creators add constraint creators_amount_bounds_chk
  check (min_amount_minor > 0 and max_amount_minor >= min_amount_minor and max_amount_minor <= 100000000000) not valid;
alter table kaistream.creators drop constraint if exists creators_currency_chk;
alter table kaistream.creators add constraint creators_currency_chk check (currency ~ '^[A-Z]{3}$') not valid;
alter table kaistream.creators drop constraint if exists creators_suggested_chk;
alter table kaistream.creators add constraint creators_suggested_chk check (cardinality(suggested_amounts) between 1 and 8) not valid;

-- ---------------------------------------------------------------------------------------------------------------
-- 2. Donation statuses
-- ---------------------------------------------------------------------------------------------------------------
alter table kaistream.donations drop constraint if exists donations_status_check;
alter table kaistream.donations add constraint donations_status_check
  check (status in ('pending','succeeded','failed','abandoned','needs_review','refunded'));
alter table kaistream.donations add column if not exists refunded_minor bigint not null default 0;
alter table kaistream.donations add column if not exists review_note text;
alter table kaistream.donations drop constraint if exists donations_refunded_chk;
alter table kaistream.donations add constraint donations_refunded_chk check (refunded_minor >= 0 and refunded_minor <= amount_minor) not valid;
create index if not exists donations_status_created_idx on kaistream.donations (status, created_at);

-- ---------------------------------------------------------------------------------------------------------------
-- 3. Rate limits (fixed windows). Keys are hashed by the caller; no raw IPs or emails are stored.
-- ---------------------------------------------------------------------------------------------------------------
create table if not exists kaistream.rate_limits (
  key text not null,
  window_start timestamptz not null,
  hits integer not null default 0,
  primary key (key, window_start)
);
alter table kaistream.rate_limits enable row level security;

-- Returns true while the caller is within the limit. Windows must be <= 1 hour (old rows are purged after 2 hours).
create or replace function kaistream.rate_limit_hit(p_key text, p_window_seconds integer, p_max integer) returns boolean
language plpgsql security definer set search_path = kaistream, pg_temp as $$
declare w timestamptz; n integer;
begin
  if p_window_seconds < 1 or p_window_seconds > 3600 or p_max < 1 or p_key is null or length(p_key) > 200 then
    raise exception 'bad rate limit arguments';
  end if;
  w := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);
  insert into kaistream.rate_limits as r (key, window_start, hits) values (p_key, w, 1)
    on conflict (key, window_start) do update set hits = r.hits + 1
    returning r.hits into n;
  if random() < 0.02 then
    delete from kaistream.rate_limits where window_start < now() - interval '2 hours';
  end if;
  return n <= p_max;
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- 4. Webhook events: claim -> complete | fail. A failed attempt keeps the row but releases the claim, so Paystack's
--    retry (or a crashed worker's stale claim) can process it again. A completed event is never processed twice.
-- ---------------------------------------------------------------------------------------------------------------
alter table kaistream.webhook_events add column if not exists claimed_at timestamptz;
alter table kaistream.webhook_events add column if not exists processed_at timestamptz;
alter table kaistream.webhook_events add column if not exists attempts integer not null default 1;
alter table kaistream.webhook_events add column if not exists last_error text;
-- Rows written by the old code existed only after (or during) processing; treat them as processed.
update kaistream.webhook_events set processed_at = coalesce(processed_at, received_at) where processed_at is null;

create or replace function kaistream.claim_webhook_event(p_key text, p_stale_seconds integer default 300) returns text
language plpgsql security definer set search_path = kaistream, pg_temp as $$
declare r kaistream.webhook_events;
begin
  if p_key is null or length(p_key) > 300 then raise exception 'bad event key'; end if;
  insert into kaistream.webhook_events (event_key, claimed_at) values (p_key, now()) on conflict (event_key) do nothing;
  if found then return 'claimed'; end if;
  select * into r from kaistream.webhook_events where event_key = p_key for update;
  if r.processed_at is not null then return 'duplicate'; end if;
  if r.claimed_at is null or r.claimed_at < now() - make_interval(secs => p_stale_seconds) then
    update kaistream.webhook_events set claimed_at = now(), attempts = attempts + 1 where event_key = p_key;
    return 'claimed';
  end if;
  return 'in_progress';
end $$;

create or replace function kaistream.complete_webhook_event(p_key text) returns void
language sql security definer set search_path = kaistream, pg_temp as $$
  update kaistream.webhook_events set processed_at = now(), last_error = null where event_key = p_key $$;

create or replace function kaistream.fail_webhook_event(p_key text, p_error text) returns void
language sql security definer set search_path = kaistream, pg_temp as $$
  update kaistream.webhook_events set claimed_at = null, last_error = left(coalesce(p_error, ''), 500) where event_key = p_key and processed_at is null $$;

-- ---------------------------------------------------------------------------------------------------------------
-- 5. Settlement RPCs (service role only). They lock the donation row and compare amount + currency in-transaction.
-- ---------------------------------------------------------------------------------------------------------------
create or replace function kaistream.settle_donation_success(
  p_reference text, p_tx_id text, p_fee_minor bigint, p_paid_at timestamptz, p_amount_minor bigint, p_currency text
) returns text language plpgsql security definer set search_path = kaistream, pg_temp as $$
declare d kaistream.donations;
begin
  select * into d from kaistream.donations where reference = p_reference for update;
  if not found then return 'not_found'; end if;
  if d.status = 'succeeded' then return 'already_succeeded'; end if;
  if d.status = 'refunded' then return 'refunded'; end if;
  if p_amount_minor is null or d.amount_minor <> p_amount_minor or upper(d.currency) <> upper(coalesce(p_currency, '')) then
    update kaistream.donations set status = 'needs_review',
      review_note = left(format('Paystack reported %s %s but %s %s was expected', p_amount_minor, p_currency, d.amount_minor, d.currency), 300)
    where id = d.id;
    return 'mismatch';
  end if;
  update kaistream.donations x set status = 'succeeded', paystack_tx_id = p_tx_id, fee_minor = p_fee_minor,
    paid_at = coalesce(p_paid_at, now()), review_note = null,
    session_id = (select s.id from kaistream.stream_sessions s where s.creator_id = d.creator_id and s.ended_at is null order by s.started_at desc limit 1)
  where x.id = d.id returning * into d;
  insert into kaistream.donation_events (creator_id, donation_id, type, session_id, payload)
  values (d.creator_id, d.id, 'donation.succeeded', d.session_id, jsonb_build_object(
    'name', case when d.is_anonymous or coalesce(d.donor_name, '') = '' then 'Anonymous' else d.donor_name end,
    'amount_minor', d.amount_minor, 'currency', d.currency, 'message', d.message, 'source', 'paystack', 'effect', d.effect))
  on conflict (donation_id, type) do nothing;
  return 'succeeded';
end $$;

-- Record a terminal-looking outcome reported by Paystack. Never touches succeeded / refunded / needs_review rows.
create or replace function kaistream.record_donation_outcome(p_reference text, p_status text) returns text
language plpgsql security definer set search_path = kaistream, pg_temp as $$
declare d kaistream.donations;
begin
  if p_status not in ('failed', 'abandoned') then raise exception 'bad outcome'; end if;
  select * into d from kaistream.donations where reference = p_reference for update;
  if not found then return 'not_found'; end if;
  if d.status not in ('pending', 'failed', 'abandoned') then return 'unchanged'; end if;
  if d.status = p_status or (d.status = 'failed' and p_status = 'abandoned') then return 'unchanged'; end if;
  update kaistream.donations set status = p_status where id = d.id;
  return 'updated';
end $$;

create or replace function kaistream.flag_donation_review(p_reference text, p_note text) returns text
language plpgsql security definer set search_path = kaistream, pg_temp as $$
declare d kaistream.donations;
begin
  select * into d from kaistream.donations where reference = p_reference for update;
  if not found then return 'not_found'; end if;
  if d.status not in ('pending', 'failed', 'abandoned') then return 'unchanged'; end if;
  update kaistream.donations set status = 'needs_review', review_note = left(coalesce(p_note, ''), 300) where id = d.id;
  return 'updated';
end $$;

-- Refunds only ever apply to a donation that actually succeeded, in the same currency, never beyond its amount.
-- Partial refunds accumulate in refunded_minor; status becomes 'refunded' only when fully refunded.
create or replace function kaistream.settle_donation_refund(p_reference text, p_refund_minor bigint, p_currency text) returns text
language plpgsql security definer set search_path = kaistream, pg_temp as $$
declare d kaistream.donations; total bigint;
begin
  select * into d from kaistream.donations where reference = p_reference for update;
  if not found then return 'not_found'; end if;
  if d.status = 'refunded' then return 'already_refunded'; end if;
  if d.status <> 'succeeded' then return 'not_succeeded'; end if;
  if p_refund_minor is null or p_refund_minor <= 0 then return 'invalid_amount'; end if;
  if p_currency is not null and upper(p_currency) <> upper(d.currency) then return 'currency_mismatch'; end if;
  total := least(d.refunded_minor + p_refund_minor, d.amount_minor);
  if total >= d.amount_minor then
    update kaistream.donations set status = 'refunded', refunded_minor = total, refunded_at = now() where id = d.id;
    insert into kaistream.donation_events (creator_id, donation_id, type, payload)
    values (d.creator_id, d.id, 'donation.refunded', jsonb_build_object('amount_minor', d.amount_minor, 'currency', d.currency))
    on conflict (donation_id, type) do nothing;
    return 'refunded';
  end if;
  update kaistream.donations set refunded_minor = total where id = d.id;
  return 'partial';
end $$;

-- Optional housekeeping (schedule it if you like; see README): pending rows nobody ever paid become 'abandoned'.
-- A late webhook can still move abandoned -> succeeded because settle_donation_success accepts it.
create or replace function kaistream.expire_pending_donations(p_hours integer default 48) returns integer
language plpgsql security definer set search_path = kaistream, pg_temp as $$
declare n integer;
begin
  update kaistream.donations set status = 'abandoned' where status = 'pending' and created_at < now() - make_interval(hours => greatest(p_hours, 1));
  get diagnostics n = row_count;
  return n;
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- 6. YouTube support
-- ---------------------------------------------------------------------------------------------------------------
alter table kaistream.youtube_state add column if not exists lease_owner text;
alter table kaistream.youtube_state add column if not exists failure_count integer not null default 0;

-- One-time OAuth state. The signed state token carries the nonce; the callback must consume it exactly once.
create table if not exists kaistream.oauth_states (
  nonce text primary key,
  creator_id uuid not null references kaistream.creators(id) on delete cascade,
  user_id uuid not null,
  provider text not null default 'youtube',
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
alter table kaistream.oauth_states enable row level security;

create or replace function kaistream.issue_oauth_state(p_creator uuid, p_user uuid, p_nonce text, p_ttl_seconds integer) returns void
language plpgsql security definer set search_path = kaistream, pg_temp as $$
begin
  delete from kaistream.oauth_states where expires_at < now() - interval '1 day';
  insert into kaistream.oauth_states (nonce, creator_id, user_id, expires_at)
  values (p_nonce, p_creator, p_user, now() + make_interval(secs => least(greatest(p_ttl_seconds, 60), 1800)));
end $$;

create or replace function kaistream.consume_oauth_state(p_nonce text) returns table (creator_id uuid, user_id uuid)
language sql security definer set search_path = kaistream, pg_temp as $$
  update kaistream.oauth_states s set used_at = now()
  where s.nonce = p_nonce and s.used_at is null and s.expires_at > now()
  returning s.creator_id, s.user_id $$;

-- Events the poller could not insert are parked here and retried; nothing is silently dropped.
create table if not exists kaistream.youtube_ingest_failures (
  id bigint generated always as identity primary key,
  creator_id uuid not null references kaistream.creators(id) on delete cascade,
  external_id text not null,
  event_type text not null,
  session_id uuid,
  payload jsonb not null,
  error text,
  attempts integer not null default 1,
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  last_attempt_at timestamptz not null default now(),
  unique (creator_id, external_id)
);
alter table kaistream.youtube_ingest_failures enable row level security;

create or replace function kaistream.record_ingest_failure(p_creator uuid, p_type text, p_external_id text, p_session uuid, p_payload jsonb, p_error text) returns void
language sql security definer set search_path = kaistream, pg_temp as $$
  insert into kaistream.youtube_ingest_failures (creator_id, external_id, event_type, session_id, payload, error)
  values (p_creator, p_external_id, p_type, p_session, p_payload, left(coalesce(p_error, ''), 500))
  on conflict (creator_id, external_id) do update
    set attempts = kaistream.youtube_ingest_failures.attempts + 1, last_attempt_at = now(), error = excluded.error, resolved_at = null $$;

-- Stricter ingest (adds type validation + pg_temp in search_path). Same signature as the original.
create or replace function kaistream.ingest_external_event(p_creator uuid, p_type text, p_external_id text, p_session uuid, p_payload jsonb)
returns boolean language plpgsql security definer set search_path = kaistream, pg_temp as $$
begin
  if p_type not in ('youtube.superchat', 'youtube.supersticker') then raise exception 'unsupported event type'; end if;
  if p_external_id is null or length(p_external_id) = 0 or length(p_external_id) > 200 then raise exception 'bad external id'; end if;
  insert into kaistream.donation_events (creator_id, type, source, external_id, session_id, payload)
  values (p_creator, p_type, 'youtube', p_external_id, p_session, p_payload)
  on conflict (creator_id, source, external_id) where external_id is not null do nothing;
  return found;
end $$;

-- Close any pre-existing duplicate open sessions (keep the newest), then make duplicates impossible.
update kaistream.stream_sessions set ended_at = now()
where id in (
  select id from (
    select id, row_number() over (partition by creator_id, platform, external_id order by started_at desc) as rn
    from kaistream.stream_sessions where ended_at is null and external_id is not null
  ) t where t.rn > 1
);
create unique index if not exists stream_sessions_open_uidx
  on kaistream.stream_sessions (creator_id, platform, external_id) where ended_at is null and external_id is not null;

create or replace function kaistream.open_stream_session(p_creator uuid, p_external_id text, p_title text) returns uuid
language plpgsql security definer set search_path = kaistream, pg_temp as $$
declare sid uuid;
begin
  insert into kaistream.stream_sessions (creator_id, platform, external_id, title)
  values (p_creator, 'youtube', p_external_id, left(coalesce(p_title, ''), 200))
  on conflict (creator_id, platform, external_id) where ended_at is null and external_id is not null do nothing
  returning id into sid;
  if sid is null then
    select id into sid from kaistream.stream_sessions
    where creator_id = p_creator and platform = 'youtube' and external_id = p_external_id and ended_at is null limit 1;
  end if;
  return sid;
end $$;

-- Atomic lease claim: returns the youtube_state row only if this caller now holds the lease.
create or replace function kaistream.claim_youtube_lease(p_creator uuid, p_owner text, p_seconds integer) returns setof kaistream.youtube_state
language sql security definer set search_path = kaistream, pg_temp as $$
  update kaistream.youtube_state set lease_until = now() + make_interval(secs => p_seconds), lease_owner = p_owner
  where creator_id = p_creator and monitoring = true and (lease_until is null or lease_until < now())
  returning * $$;

-- ---------------------------------------------------------------------------------------------------------------
-- 7. Validated owner RPCs. The owner can no longer write arbitrary JSON into alert_settings / goal.
-- ---------------------------------------------------------------------------------------------------------------
create or replace function kaistream._clamp_num(p jsonb, k text, lo numeric, hi numeric, dflt numeric) returns numeric
language plpgsql immutable set search_path = kaistream, pg_temp as $$
begin
  if p is null or not (p ? k) or jsonb_typeof(p -> k) = 'null' then return dflt; end if;
  if jsonb_typeof(p -> k) <> 'number' then raise exception 'setting % must be a number', k; end if;
  return least(greatest((p ->> k)::numeric, lo), hi);
end $$;

create or replace function kaistream._bool_setting(p jsonb, k text, dflt boolean) returns boolean
language plpgsql immutable set search_path = kaistream, pg_temp as $$
begin
  if p is null or not (p ? k) or jsonb_typeof(p -> k) = 'null' then return dflt; end if;
  if jsonb_typeof(p -> k) <> 'boolean' then raise exception 'setting % must be true or false', k; end if;
  return (p ->> k)::boolean;
end $$;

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

create or replace function kaistream.save_goal(p jsonb) returns void
language plpgsql security definer set search_path = kaistream, pg_temp as $$
declare cid uuid := kaistream.my_creator_id(); ttl text; since_ts timestamptz;
begin
  if cid is null then raise exception 'not a creator'; end if;
  if p is null or jsonb_typeof(p) <> 'object' then raise exception 'invalid goal'; end if;
  ttl := trim(regexp_replace(coalesce(p ->> 'title', 'Stream goal'), '[[:cntrl:]]', '', 'g'));
  if length(ttl) < 1 or length(ttl) > 60 then raise exception 'goal title must be 1 to 60 characters'; end if;
  since_ts := nullif(p ->> 'since', '')::timestamptz;
  update kaistream.creators set goal = jsonb_build_object(
    'enabled', kaistream._bool_setting(p, 'enabled', false),
    'title', ttl,
    'target_minor', kaistream._clamp_num(p, 'target_minor', 100, 100000000000, 1000000)::bigint,
    'since', since_ts)
  where id = cid;
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- 8. Function search paths (add pg_temp last) for functions defined by earlier migrations, without rewriting them.
-- ---------------------------------------------------------------------------------------------------------------
alter function kaistream.my_creator_id() set search_path = kaistream, pg_temp;
alter function kaistream.rotate_overlay_token() set search_path = kaistream, extensions, pg_temp;
alter function kaistream.send_test_alert() set search_path = kaistream, pg_temp;
alter function kaistream.apply_donation_success(text, text, bigint, timestamptz) set search_path = kaistream, pg_temp;
alter function kaistream.apply_donation_refund(text) set search_path = kaistream, pg_temp;
alter function kaistream.goal_raised(uuid, timestamptz) set search_path = kaistream, pg_temp;
alter function kaistream.top_donors(uuid, timestamptz, int) set search_path = kaistream, pg_temp;
alter function kaistream.set_overlay_control(boolean, boolean) set search_path = kaistream, pg_temp;
alter function kaistream.replay_last_alert() set search_path = kaistream, pg_temp;

-- ---------------------------------------------------------------------------------------------------------------
-- 9. Row Level Security: tighten what the owner's browser session can do.
-- ---------------------------------------------------------------------------------------------------------------
-- Owner can read the profile row but only edit display_name/bio directly (column grants below).
-- Goal and alert settings go through the validated RPCs above.
drop policy if exists creators_owner_update on kaistream.creators;
create policy creators_owner_update on kaistream.creators for update to authenticated
  using (owner_user_id = auth.uid()) with check (owner_user_id = auth.uid());

-- The owner only ever needs to READ sessions; the poller (service role) writes them.
drop policy if exists sessions_owner_all on kaistream.stream_sessions;
drop policy if exists sessions_owner_select on kaistream.stream_sessions;
create policy sessions_owner_select on kaistream.stream_sessions for select to authenticated using (creator_id = kaistream.my_creator_id());

-- ---------------------------------------------------------------------------------------------------------------
-- 10. Privileges. Supabase grants broad default privileges to anon/authenticated; RLS was the only barrier.
--     Revoke them, then grant back the minimum. service_role is unaffected (it bypasses RLS and keeps its grants).
-- ---------------------------------------------------------------------------------------------------------------
alter default privileges in schema kaistream revoke all on tables from anon, authenticated;
alter default privileges in schema kaistream revoke all on sequences from anon, authenticated;
alter default privileges in schema kaistream revoke execute on functions from public, anon, authenticated;

revoke all on all tables in schema kaistream from anon, authenticated;
revoke all on all sequences in schema kaistream from anon, authenticated;
revoke execute on all functions in schema kaistream from public, anon, authenticated;
grant execute on all functions in schema kaistream to service_role;

-- Dashboard reads (owner rows only, enforced by RLS). overlay_token_hash and owner_user_id are deliberately NOT readable.
grant select (id, slug, display_name, bio, currency, suggested_amounts, min_amount_minor, max_amount_minor,
              alert_settings, goal, is_active, overlay_last_seen, created_at) on kaistream.creators to authenticated;
grant update (display_name, bio) on kaistream.creators to authenticated;
grant select on kaistream.donations, kaistream.donation_events, kaistream.stream_sessions, kaistream.integrations to authenticated;

-- Owner RPCs. Each one re-checks my_creator_id() itself.
grant execute on function
  kaistream.my_creator_id(),
  kaistream.rotate_overlay_token(),
  kaistream.send_test_alert(),
  kaistream.set_overlay_control(boolean, boolean),
  kaistream.replay_last_alert(),
  kaistream.save_alert_style(jsonb),
  kaistream.save_goal(jsonb)
to authenticated;

-- Tables with NO client access at all (service role only): webhook_events, youtube_state, oauth_states,
-- youtube_ingest_failures, rate_limits. They have RLS enabled and no policies, and no grants.
