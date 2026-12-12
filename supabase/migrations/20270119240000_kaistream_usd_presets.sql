-- Kaistream donation presets are priced in USD ($2 / $5 / $10 / $25 / custom); the CHARGE stays in KES (Paystack settles KES, and goals, overlays,
-- fees and the dashboard all stay in KES). The conversion follows the Payments invoice flow (supabase/functions/paystack-checkout):
--   * the rate comes from a provider snapshot that the Edge Function stores here (same provider, USD base, same validation);
--   * a snapshot older than 36 hours is "no reliable rate": the quote FAILS CLOSED (fx_unavailable), it never guesses;
--   * the DATABASE does the arithmetic: round(USD cents x KES-per-USD), half away from zero, exactly like Postgres numeric;
--   * the donor is shown a quote, held for 15 minutes, usable ONCE, and the donation is created from the quote's KES figure.
--     The browser never supplies a rate, a converted amount or a currency.
-- The donation row records what the donor was shown (usd_minor, fx_rate, fx_quote_id) next to the KES that was charged.
-- Rollback: supabase/rollback/20270119240000_kaistream_usd_presets.rollback.sql   (drops the USD columns of existing rows)

create table kaistream.fx_snapshots (
  id bigint generated always as identity primary key,
  base_currency text not null default 'USD' check (base_currency = 'USD'),
  quote_currency text not null default 'KES' check (quote_currency = 'KES'),
  rate numeric(18,8) not null check (rate > 0),                 -- KES per 1 USD
  rate_date date not null,
  fetched_at timestamptz not null,                              -- when the PROVIDER last updated it, not when we stored it
  created_at timestamptz not null default now()
);
create index fx_snapshots_fetched_idx on kaistream.fx_snapshots (fetched_at desc);
alter table kaistream.fx_snapshots enable row level security;

create table kaistream.donation_quotes (
  id uuid primary key default gen_random_uuid(),
  usd_minor bigint not null check (usd_minor > 0),
  kes_minor bigint not null check (kes_minor > 0),
  rate numeric(18,8) not null check (rate > 0),
  rate_date date not null,
  rate_fetched_at timestamptz not null,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index donation_quotes_expires_idx on kaistream.donation_quotes (expires_at);
alter table kaistream.donation_quotes enable row level security;

alter table kaistream.donations add column if not exists usd_minor bigint check (usd_minor is null or usd_minor > 0);
alter table kaistream.donations add column if not exists fx_rate numeric(18,8) check (fx_rate is null or fx_rate > 0);
alter table kaistream.donations add column if not exists fx_quote_id uuid references kaistream.donation_quotes(id);
alter table kaistream.donations add constraint donations_usd_all_or_none
  check ((usd_minor is null) = (fx_rate is null) and (usd_minor is null) = (fx_quote_id is null));

-- Stores a provider snapshot. Returns 'saved' | 'not_newer' | 'rejected'; never raises, so a provider hiccup cannot break a donation page.
create or replace function kaistream.fx_snapshot_save(p_rate numeric, p_rate_date date, p_fetched_at timestamptz) returns text
language plpgsql security definer set search_path = kaistream, pg_temp as $$
begin
  if p_rate is null or p_rate < 1 or p_rate > 100000 or p_rate_date is null or p_fetched_at is null then return 'rejected'; end if;
  if p_fetched_at > now() + interval '5 minutes' or p_fetched_at < now() - interval '36 hours' then return 'rejected'; end if;
  if exists (select 1 from kaistream.fx_snapshots where fetched_at >= p_fetched_at) then return 'not_newer'; end if;
  insert into kaistream.fx_snapshots (rate, rate_date, fetched_at) values (round(p_rate, 8), p_rate_date, p_fetched_at);
  delete from kaistream.fx_snapshots where id not in (select id from kaistream.fx_snapshots order by fetched_at desc limit 30);
  return 'saved';
end $$;

-- Makes the 15-minute quote for a USD amount (in cents). $1.00 minimum, $1,000,000 maximum; the creator's KES min/max are applied by the caller.
create or replace function kaistream.donation_quote_create(p_usd_minor bigint) returns jsonb
language plpgsql security definer set search_path = kaistream, pg_temp as $$
declare s record; kes bigint; q record;
begin
  if p_usd_minor is null or p_usd_minor < 100 or p_usd_minor > 100000000 then
    raise exception 'Enter an amount of at least $1.' using errcode = '22023', detail = 'quote_invalid_amount';
  end if;
  select * into s from kaistream.fx_snapshots order by fetched_at desc limit 1;
  if not found or s.fetched_at < now() - interval '36 hours' then
    raise exception 'No reliable exchange rate right now. Please try again in a few minutes.' using errcode = '55000', detail = 'fx_unavailable';
  end if;
  kes := round(p_usd_minor::numeric * s.rate);       -- USD cents x (KES per USD) = KES cents; numeric rounds half away from zero
  if kes < 1 then raise exception 'Enter a valid amount.' using errcode = '22023', detail = 'quote_invalid_amount'; end if;
  insert into kaistream.donation_quotes (usd_minor, kes_minor, rate, rate_date, rate_fetched_at, expires_at)
    values (p_usd_minor, kes, s.rate, s.rate_date, s.fetched_at, now() + interval '15 minutes') returning * into q;
  delete from kaistream.donation_quotes where expires_at < now() - interval '1 day' and not exists (select 1 from kaistream.donations d where d.fx_quote_id = kaistream.donation_quotes.id);
  return jsonb_build_object('quote_id', q.id, 'usd_minor', q.usd_minor, 'kes_minor', q.kes_minor, 'rate', trim_scale(q.rate)::text, 'rate_date', q.rate_date, 'expires_at', q.expires_at);
end $$;

-- Spends a quote exactly once. Raises with detail quote_invalid | quote_used | quote_expired so the page can ask the donor to confirm again.
create or replace function kaistream.donation_quote_claim(p_quote uuid) returns jsonb
language plpgsql security definer set search_path = kaistream, pg_temp as $$
declare q record;
begin
  update kaistream.donation_quotes set used_at = now() where id = p_quote and used_at is null and expires_at > now() returning * into q;
  if found then
    return jsonb_build_object('quote_id', q.id, 'usd_minor', q.usd_minor, 'kes_minor', q.kes_minor, 'rate', trim_scale(q.rate)::text, 'rate_date', q.rate_date);
  end if;
  select * into q from kaistream.donation_quotes where id = p_quote;
  if not found then raise exception 'Please review the amount and confirm again.' using errcode = '22023', detail = 'quote_invalid'; end if;
  if q.used_at is not null then raise exception 'Please review the amount and confirm again.' using errcode = '22023', detail = 'quote_used'; end if;
  raise exception 'That price has expired. Please review the new amount and confirm again.' using errcode = '22023', detail = 'quote_expired';
end $$;

revoke execute on function kaistream.fx_snapshot_save(numeric, date, timestamptz), kaistream.donation_quote_create(bigint), kaistream.donation_quote_claim(uuid)
  from public, anon, authenticated;
grant execute on function kaistream.fx_snapshot_save(numeric, date, timestamptz), kaistream.donation_quote_create(bigint), kaistream.donation_quote_claim(uuid) to service_role;
