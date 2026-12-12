-- TEST-ONLY. Never run against a real project.
-- Minimal copies of the legacy tenant tables Finance V3 reads. Column names, types and constraints are copied from:
--   supabase/migrations/20261029090000_chat_collaboration.sql  (studio_organizations, studio_memberships,
--                                                                studio_departments, studio_department_memberships)
--   supabase/migrations/20261030090000_studio_multiuser_core.sql (studio_data_owners)
-- plus a two-column public.projects (the real table has many more columns; V3 only reads id and user_id).
-- src/finance-v3/contracts/phase2-parity.test.mjs checks that every column named here still exists in the real migrations.
create table if not exists public.projects (id uuid primary key default gen_random_uuid(), user_id uuid not null);

create table if not exists public.studio_organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 120),
  slug text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,78}[a-z0-9]$'),
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.studio_memberships (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.studio_organizations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete restrict,
  role text not null check (role in ('master_user','department_admin','staff','freelancer','client')),
  status text not null default 'active' check (status in ('active','suspended')),
  display_name text not null check (char_length(btrim(display_name)) between 1 and 80),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, user_id),
  unique (organization_id, id)
);
create table if not exists public.studio_departments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.studio_organizations(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  unique (organization_id, id)
);
create table if not exists public.studio_department_memberships (
  organization_id uuid not null,
  department_id uuid not null,
  user_id uuid not null,
  department_role text not null default 'member' check (department_role in ('admin','member')),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (department_id, user_id),
  foreign key (organization_id, department_id) references public.studio_departments(organization_id, id) on delete cascade,
  foreign key (organization_id, user_id) references public.studio_memberships(organization_id, user_id) on delete cascade
);
create table if not exists public.studio_data_owners (
  user_id uuid primary key references auth.users(id) on delete restrict,
  organization_id uuid not null references public.studio_organizations(id) on delete cascade,
  mapped_by uuid references auth.users(id) on delete set null,
  mapped_at timestamptz not null default now(),
  unique (organization_id, user_id)
);
-- Mirror the real migrations' lock-down so the tests cannot rely on direct access to these tables.
alter table public.studio_organizations enable row level security;
alter table public.studio_memberships enable row level security;
alter table public.studio_departments enable row level security;
alter table public.studio_department_memberships enable row level security;
alter table public.studio_data_owners enable row level security;
revoke all on public.studio_organizations, public.studio_memberships, public.studio_departments,
  public.studio_department_memberships, public.studio_data_owners, public.projects from public, anon, authenticated;
