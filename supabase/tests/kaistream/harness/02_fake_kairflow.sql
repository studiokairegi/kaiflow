-- Stand-in for the live KairFlow database: tables/functions in public with Supabase's stock default ACLs, a second domain schema, and names
-- that COLLIDE with the standalone donations app (messages, push_subscriptions). Test-only.
create table public.invoices (id uuid primary key default gen_random_uuid(), user_id uuid, amount numeric);
alter table public.invoices enable row level security;
create policy inv_own on public.invoices for all to authenticated using (user_id = auth.uid());
create table public.push_subscriptions (id uuid primary key default gen_random_uuid(), endpoint text unique);
create table public.messages (id uuid primary key default gen_random_uuid(), body text);
create function public.fin3_list_accounts(p uuid) returns int language sql security definer as $$ select 1 $$;
create function public.payments_summary() returns int language sql as $$ select 2 $$;
revoke execute on function public.fin3_list_accounts(uuid) from public, anon;
create schema finance_v3; grant usage on schema finance_v3 to authenticated;
create table finance_v3.journal (id int primary key);
create function finance_v3.has_permission(p uuid) returns boolean language sql as $$ select true $$;
