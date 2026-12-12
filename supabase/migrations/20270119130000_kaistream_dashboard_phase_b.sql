-- Phase B: donation links, payment channel, server-side dashboard aggregates.
-- ADDITIVE ONLY. Existing donations, events, policies and the settlement/webhook functions are not modified.
-- DEPENDS ON 20270119120000_kaistream_hardening.sql (my_creator_id, _bool_setting, privilege model). Apply that one first.
-- Rollback: supabase/rollback/20270119130000_kaistream_dashboard_phase_b.rollback.sql (not auto-applied).

-- ---------------------------------------------------------------------------------------------------------------
-- 1. Donations: payment channel (card, mobile_money, ...) and the link a donation came through.
--    Existing rows keep NULL for both; the dashboard treats NULL link as the default donation page.
-- ---------------------------------------------------------------------------------------------------------------
alter table kaistream.donations add column if not exists channel text;
alter table kaistream.donations add column if not exists link_id uuid;
alter table kaistream.donations drop constraint if exists donations_channel_chk;
alter table kaistream.donations add constraint donations_channel_chk check (channel is null or channel ~ '^[a-z_]{2,30}$') not valid;
create index if not exists donations_paid_idx on kaistream.donations (creator_id, paid_at) where status in ('succeeded', 'refunded');
create index if not exists donations_link_idx on kaistream.donations (link_id) where link_id is not null;

-- ---------------------------------------------------------------------------------------------------------------
-- 2. Donation links. A link only changes WHAT THE PAGE OFFERS (amounts, message box) inside the creator's own
--    min/max; the payment flow, creator and currency are still decided server-side. NULL = inherit from the creator.
-- ---------------------------------------------------------------------------------------------------------------
create table if not exists kaistream.donation_links (
  id uuid primary key default gen_random_uuid(),
  creator_id uuid not null references kaistream.creators(id) on delete cascade,
  slug text not null,
  name text not null,
  suggested_amounts integer[],
  min_amount_minor bigint,
  max_amount_minor bigint,
  allow_message boolean not null default true,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (creator_id, slug),
  constraint donation_links_slug_chk check (slug ~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$'),
  constraint donation_links_name_chk check (char_length(name) between 1 and 60),
  constraint donation_links_suggested_chk check (suggested_amounts is null or cardinality(suggested_amounts) between 1 and 8),
  constraint donation_links_bounds_chk check ((min_amount_minor is null or min_amount_minor > 0) and (max_amount_minor is null or max_amount_minor > 0)
                                              and (min_amount_minor is null or max_amount_minor is null or max_amount_minor >= min_amount_minor))
);
alter table kaistream.donation_links enable row level security;
drop policy if exists donation_links_owner_select on kaistream.donation_links;
create policy donation_links_owner_select on kaistream.donation_links for select to authenticated using (creator_id = kaistream.my_creator_id());

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'donations_link_fk') then
    alter table kaistream.donations add constraint donations_link_fk foreign key (link_id) references kaistream.donation_links(id) on delete set null;
  end if;
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- 3. Service-role helper: remember the Paystack channel after a verified payment (best effort; never affects settlement).
-- ---------------------------------------------------------------------------------------------------------------
create or replace function kaistream.record_donation_channel(p_reference text, p_channel text) returns void
language sql security definer set search_path = kaistream, pg_temp as $$
  update kaistream.donations set channel = p_channel
  where reference = p_reference and channel is null and status in ('succeeded', 'refunded') and p_channel ~ '^[a-z_]{2,30}$' $$;

-- ---------------------------------------------------------------------------------------------------------------
-- 4. Owner RPC: create or update a donation link, validated against the creator's own bounds.
--    Slug is fixed once created (shared URLs must keep working). Links are disabled, never deleted (history stays attached).
-- ---------------------------------------------------------------------------------------------------------------
create or replace function kaistream.save_donation_link(p jsonb) returns uuid
language plpgsql security definer set search_path = kaistream, pg_temp as $$
declare
  cid uuid := kaistream.my_creator_id();
  c record; lid uuid; v_name text; v_slug text; v_sug integer[]; v_min bigint; v_max bigint; lo integer; hi integer; x integer;
begin
  if cid is null then raise exception 'not a creator'; end if;
  if p is null or jsonb_typeof(p) <> 'object' then raise exception 'invalid link'; end if;
  select min_amount_minor, max_amount_minor into c from kaistream.creators where id = cid;

  v_name := trim(regexp_replace(coalesce(p ->> 'name', ''), '[[:cntrl:]]', '', 'g'));
  if char_length(v_name) < 1 or char_length(v_name) > 60 then raise exception 'name must be 1 to 60 characters'; end if;

  if p ? 'suggested_amounts' and jsonb_typeof(p -> 'suggested_amounts') = 'array' and jsonb_array_length(p -> 'suggested_amounts') > 0 then
    if jsonb_array_length(p -> 'suggested_amounts') > 8 then raise exception 'at most 8 suggested amounts'; end if;
    lo := ceil(coalesce((p ->> 'min_amount_minor')::numeric, c.min_amount_minor) / 100.0);
    hi := floor(coalesce((p ->> 'max_amount_minor')::numeric, c.max_amount_minor) / 100.0);
    select array_agg(a::integer) into v_sug from jsonb_array_elements_text(p -> 'suggested_amounts') a;
    foreach x in array v_sug loop
      if x < lo or x > hi then raise exception 'suggested amount % is outside the allowed range %-%', x, lo, hi; end if;
    end loop;
  end if;

  if p ? 'min_amount_minor' and jsonb_typeof(p -> 'min_amount_minor') = 'number' then v_min := (p ->> 'min_amount_minor')::bigint; end if;
  if p ? 'max_amount_minor' and jsonb_typeof(p -> 'max_amount_minor') = 'number' then v_max := (p ->> 'max_amount_minor')::bigint; end if;
  if v_min is not null and (v_min < c.min_amount_minor or v_min > c.max_amount_minor) then raise exception 'minimum is outside the creator limits'; end if;
  if v_max is not null and (v_max < c.min_amount_minor or v_max > c.max_amount_minor) then raise exception 'maximum is outside the creator limits'; end if;
  if v_min is not null and v_max is not null and v_max < v_min then raise exception 'maximum must be at least the minimum'; end if;

  if nullif(p ->> 'id', '') is not null then
    update kaistream.donation_links set name = v_name, suggested_amounts = v_sug, min_amount_minor = v_min, max_amount_minor = v_max,
      allow_message = kaistream._bool_setting(p, 'allow_message', true), is_active = kaistream._bool_setting(p, 'is_active', true), updated_at = now()
    where id = (p ->> 'id')::uuid and creator_id = cid returning id into lid;
    if lid is null then raise exception 'link not found'; end if;
    return lid;
  end if;

  v_slug := lower(coalesce(p ->> 'slug', ''));
  if v_slug !~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$' or v_slug in ('new', 'default', 'admin', 'dashboard', 'thanks') then raise exception 'link address must be 3 to 40 letters, numbers or hyphens'; end if;
  if (select count(*) from kaistream.donation_links where creator_id = cid) >= 50 then raise exception 'link limit reached'; end if;
  begin
    insert into kaistream.donation_links (creator_id, slug, name, suggested_amounts, min_amount_minor, max_amount_minor, allow_message, is_active)
    values (cid, v_slug, v_name, v_sug, v_min, v_max, kaistream._bool_setting(p, 'allow_message', true), kaistream._bool_setting(p, 'is_active', true)) returning id into lid;
  exception when unique_violation then raise exception 'that link address is already used';
  end;
  return lid;
end $$;

-- Owner RPC: profile (public name and bio). Validated server-side like every other owner write.
create or replace function kaistream.save_profile(p jsonb) returns void
language plpgsql security definer set search_path = kaistream, pg_temp as $$
declare cid uuid := kaistream.my_creator_id(); v_name text; v_bio text;
begin
  if cid is null then raise exception 'not a creator'; end if;
  if p is null or jsonb_typeof(p) <> 'object' then raise exception 'invalid profile'; end if;
  v_name := trim(regexp_replace(coalesce(p ->> 'display_name', ''), '[[:cntrl:]]', '', 'g'));
  v_bio := trim(regexp_replace(coalesce(p ->> 'bio', ''), '[[:cntrl:]]', ' ', 'g'));
  if char_length(v_name) < 1 or char_length(v_name) > 60 then raise exception 'display name must be 1 to 60 characters'; end if;
  if char_length(v_bio) > 280 then raise exception 'bio must be at most 280 characters'; end if;
  update kaistream.creators set display_name = v_name, bio = v_bio where id = cid;
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- 5. Owner RPCs: dashboard numbers computed from the real rows, server side (no 200-row browser sums).
--    Money = donations whose payment was VERIFIED (status succeeded, or refunded after having succeeded), by paid_at.
--    gross = sum(amount); refunded = sum(refunded_minor); fees = sum(fee_minor); net = gross - refunded - fees.
--    Failed / pending / abandoned / needs_review are NEVER counted as money; they appear only in the status counts (by created_at).
-- ---------------------------------------------------------------------------------------------------------------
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

-- ---------------------------------------------------------------------------------------------------------------
-- 6. Privileges (explicit; the hardening migration made "no grants" the default).
-- ---------------------------------------------------------------------------------------------------------------
revoke all on kaistream.donation_links from anon, authenticated;
grant select on kaistream.donation_links to authenticated;
grant select, insert, update on kaistream.donation_links to service_role;
revoke execute on function kaistream.record_donation_channel(text, text), kaistream.save_donation_link(jsonb),
  kaistream.dashboard_overview(timestamptz, timestamptz, text), kaistream.dashboard_links(), kaistream.save_profile(jsonb) from public, anon, authenticated;
grant execute on function kaistream.record_donation_channel(text, text) to service_role;
grant execute on function kaistream.save_donation_link(jsonb), kaistream.save_profile(jsonb), kaistream.dashboard_overview(timestamptz, timestamptz, text), kaistream.dashboard_links() to authenticated;
