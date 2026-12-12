-- Kaistream lives in its OWN schema so it can share the KairFlow database without touching a single KairFlow object.
-- Every grant/revoke/default-privilege statement below is scoped to schema kaistream. (The standalone original ran them on `public`.)
create schema if not exists kaistream;
grant usage on schema kaistream to authenticated, service_role;   -- anon deliberately gets no access to this schema
-- Stock Supabase gives service_role its privileges through default ACLs defined ON public; a new schema does not inherit them.
alter default privileges in schema kaistream grant all on tables to service_role;
alter default privileges in schema kaistream grant all on sequences to service_role;
alter default privileges in schema kaistream grant execute on functions to service_role;

-- Studio Kairegi Donations: core schema.
-- Single creator today; every row carries creator_id so multi-creator is a later policy/UI change, not a rewrite.
create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

create table kaistream.creators (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  owner_user_id uuid unique references auth.users(id) on delete set null,
  display_name text not null,
  bio text not null default '',
  currency text not null default 'KES',
  suggested_amounts integer[] not null default '{200,500,1000,2000}', -- major units
  min_amount_minor bigint not null default 5000,
  max_amount_minor bigint not null default 50000000,
  overlay_token_hash text unique,
  alert_settings jsonb not null default '{"duration_ms":7000,"accent":"#ff5a8a","show_message":true}',
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create table kaistream.stream_sessions (
  id uuid primary key default gen_random_uuid(),
  creator_id uuid not null references kaistream.creators(id) on delete cascade,
  platform text not null default 'youtube',
  external_id text,
  title text,
  started_at timestamptz not null default now(),
  ended_at timestamptz
);

create table kaistream.donations (
  id uuid primary key default gen_random_uuid(),
  creator_id uuid not null references kaistream.creators(id) on delete cascade,
  reference text not null unique,
  amount_minor bigint not null check (amount_minor > 0),
  currency text not null,
  donor_name text,
  donor_email text not null,
  message text,
  is_anonymous boolean not null default false,
  status text not null default 'pending' check (status in ('pending','succeeded','failed','refunded')),
  paystack_tx_id text,
  fee_minor bigint,
  paid_at timestamptz,
  refunded_at timestamptz,
  session_id uuid references kaistream.stream_sessions(id) on delete set null,
  created_at timestamptz not null default now()
);
create index donations_creator_created_idx on kaistream.donations (creator_id, created_at desc);

-- Outbox: the Event and Notification Engine reads from here. Overlay polls it; integrations (YouTube etc.) can consume it later.
create table kaistream.donation_events (
  id bigint generated always as identity primary key,
  creator_id uuid not null references kaistream.creators(id) on delete cascade,
  donation_id uuid references kaistream.donations(id) on delete cascade,
  type text not null check (type in ('donation.succeeded','donation.refunded','alert.test')),
  payload jsonb not null,
  created_at timestamptz not null default now(),
  unique (donation_id, type)
);
create index donation_events_creator_id_idx on kaistream.donation_events (creator_id, id);

create table kaistream.webhook_events (
  event_key text primary key,
  provider text not null default 'paystack',
  received_at timestamptz not null default now()
);

-- Registry for external connections (YouTube OAuth etc.). Secrets belong in Vault/secrets, not here.
create table kaistream.integrations (
  id uuid primary key default gen_random_uuid(),
  creator_id uuid not null references kaistream.creators(id) on delete cascade,
  provider text not null,
  status text not null default 'disconnected',
  config jsonb not null default '{}',
  unique (creator_id, provider)
);

alter table kaistream.creators enable row level security;
alter table kaistream.stream_sessions enable row level security;
alter table kaistream.donations enable row level security;
alter table kaistream.donation_events enable row level security;
alter table kaistream.webhook_events enable row level security;
alter table kaistream.integrations enable row level security;

create or replace function kaistream.my_creator_id() returns uuid
language sql stable security definer set search_path = kaistream as
$$ select id from kaistream.creators where owner_user_id = auth.uid() limit 1 $$;

create policy creators_owner_select on kaistream.creators for select to authenticated using (owner_user_id = auth.uid());
create policy creators_owner_update on kaistream.creators for update to authenticated
  using (owner_user_id = auth.uid()) with check (owner_user_id = auth.uid());
create policy sessions_owner_all on kaistream.stream_sessions for all to authenticated
  using (creator_id = kaistream.my_creator_id()) with check (creator_id = kaistream.my_creator_id());
create policy donations_owner_select on kaistream.donations for select to authenticated using (creator_id = kaistream.my_creator_id());
create policy events_owner_select on kaistream.donation_events for select to authenticated using (creator_id = kaistream.my_creator_id());
create policy integrations_owner_select on kaistream.integrations for select to authenticated using (creator_id = kaistream.my_creator_id());
-- webhook_events: no policies = service role only. Anonymous users have no direct table access at all;
-- the public page and overlay go through Edge Functions.

-- Dashboard RPCs (owner only)
create or replace function kaistream.rotate_overlay_token() returns text
language plpgsql security definer set search_path = kaistream, extensions as $$
declare tok text := encode(gen_random_bytes(24), 'hex'); cid uuid := kaistream.my_creator_id();
begin
  if cid is null then raise exception 'not a creator'; end if;
  update kaistream.creators set overlay_token_hash = encode(digest(tok, 'sha256'), 'hex') where id = cid;
  return tok; -- shown once; only the hash is stored
end $$;

create or replace function kaistream.send_test_alert() returns void
language plpgsql security definer set search_path = kaistream as $$
declare cid uuid := kaistream.my_creator_id();
begin
  if cid is null then raise exception 'not a creator'; end if;
  insert into kaistream.donation_events (creator_id, type, payload)
  values (cid, 'alert.test', jsonb_build_object('name','Test Donor','amount_minor',150000,'currency','KES','message','This is a test alert!','test',true));
end $$;

-- Engine RPCs (service role only): idempotent state transitions.
create or replace function kaistream.apply_donation_success(p_reference text, p_tx_id text, p_fee_minor bigint, p_paid_at timestamptz)
returns boolean language plpgsql security definer set search_path = kaistream as $$
declare d kaistream.donations;
begin
  update kaistream.donations set status='succeeded', paystack_tx_id=p_tx_id, fee_minor=p_fee_minor, paid_at=coalesce(p_paid_at, now())
   where reference = p_reference and status in ('pending','failed') returning * into d;
  if not found then return false; end if;
  insert into kaistream.donation_events (creator_id, donation_id, type, payload)
  values (d.creator_id, d.id, 'donation.succeeded', jsonb_build_object(
    'name', case when d.is_anonymous or coalesce(d.donor_name,'')='' then 'Anonymous' else d.donor_name end,
    'amount_minor', d.amount_minor, 'currency', d.currency, 'message', d.message))
  on conflict (donation_id, type) do nothing;
  return true;
end $$;

create or replace function kaistream.apply_donation_refund(p_reference text) returns boolean
language plpgsql security definer set search_path = kaistream as $$
declare d kaistream.donations;
begin
  update kaistream.donations set status='refunded', refunded_at=now() where reference=p_reference and status='succeeded' returning * into d;
  if not found then return false; end if;
  insert into kaistream.donation_events (creator_id, donation_id, type, payload)
  values (d.creator_id, d.id, 'donation.refunded', jsonb_build_object('amount_minor', d.amount_minor, 'currency', d.currency))
  on conflict (donation_id, type) do nothing;
  return true;
end $$;

revoke execute on all functions in schema kaistream from public, anon;
grant execute on function kaistream.rotate_overlay_token(), kaistream.send_test_alert(), kaistream.my_creator_id() to authenticated;
grant execute on function kaistream.apply_donation_success(text,text,bigint,timestamptz), kaistream.apply_donation_refund(text) to service_role;

insert into kaistream.creators (slug, display_name, bio)
values ('studiokairegi', 'Studio Kairegi', 'Independent anime studio. Your support keeps the animation going.');
-- After your first sign-in:  update kaistream.creators set owner_user_id = '<your auth.users id>' where slug = 'studiokairegi';
