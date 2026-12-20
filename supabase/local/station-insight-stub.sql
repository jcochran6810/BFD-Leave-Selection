-- LOCAL DEVELOPMENT ONLY — a stand-in for the parts of Station Insight that Leave
-- Selection reads. It is the integration CONTRACT: the tables below, read by id.
-- Never applied to a real project. Synthetic data only. (Same shape as Map
-- Testing's stub, plus stations and staffing profiles for the roster.)
-- The roster row holds both of a member's dates: hire_date, and rank_date (the date
-- they took their current rank; Station Insight 0404). Station Insight keeps the
-- staffing profile's hire_date and rank_effective_date as mirrors of them; this stub
-- has no such trigger, so tests can make the two differ and prove which one is read.
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
end $$;

create schema if not exists extensions;
create extension if not exists pgcrypto schema extensions;
create schema auth;
create table auth.users (id uuid primary key, email varchar(255), encrypted_password text, raw_app_meta_data jsonb not null default '{}',
  raw_user_meta_data jsonb not null default '{}', updated_at timestamptz);
-- types as in Supabase Auth (checked against the live project)
create type auth.factor_type as enum ('totp', 'webauthn', 'phone');
create type auth.factor_status as enum ('unverified', 'verified');
create table auth.mfa_factors (id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users, factor_type auth.factor_type not null default 'totp', status auth.factor_status not null default 'verified');
create function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb) $$;
create function auth.uid() returns uuid language sql stable as $$ select nullif(auth.jwt() ->> 'sub', '')::uuid $$;
create function auth.role() returns text language sql stable as $$ select coalesce(auth.jwt() ->> 'role', 'anon') $$;
grant usage on schema auth to anon, authenticated, service_role;
grant execute on all functions in schema auth to anon, authenticated, service_role;

create type public.department_role as enum ('department_admin', 'manager', 'member');
create type public.department_module as enum ('bunker_gear', 'air_packs', 'map_testing', 'leave_selection');
create type public.subscription_status as enum ('trialing', 'active', 'past_due', 'canceled', 'dormant');

create table public.profiles (id uuid primary key references auth.users, email text, full_name text);
create table public.departments (
  id uuid primary key default gen_random_uuid(), name text not null, slug text not null unique,
  subscription_status public.subscription_status not null default 'trialing', active boolean not null default true,
  sign_in_code text unique,
  timezone text not null default 'America/Chicago');   -- as in Station Insight; Leave Selection reads it since 0004
create table public.department_members (
  id uuid primary key default gen_random_uuid(), department_id uuid not null references public.departments on delete cascade,
  user_id uuid not null references auth.users, role public.department_role not null default 'member',
  module_access public.department_module[] not null default '{}', active boolean not null default true,
  unique (department_id, user_id));
create table public.department_modules (
  id uuid primary key default gen_random_uuid(), department_id uuid not null references public.departments on delete cascade,
  module public.department_module not null, enabled boolean not null default true, unique (department_id, module));
create table public.stations (
  id uuid primary key default gen_random_uuid(), department_id uuid not null references public.departments on delete cascade, name text not null);
create table public.firefighters (
  id uuid primary key default gen_random_uuid(), department_id uuid not null references public.departments on delete cascade,
  identifier text not null, first_name text, last_name text, badge_number text, rank text, shift text, platoon text,
  station_id uuid references public.stations, initials text, email text,
  profile_id uuid references auth.users, active boolean not null default true, deleted_at timestamptz, hire_date date,
  rank_date date,
  created_at timestamptz not null default now(),
  unique (department_id, identifier));
create table public.member_staffing_profiles (
  id uuid primary key default gen_random_uuid(), department_id uuid not null references public.departments on delete cascade,
  firefighter_id uuid not null references public.firefighters on delete cascade unique,
  rank_effective_date date, hire_date date, seniority_date date);

-- Station Insight's rule for an address a mail server can take (its 0302, verbatim).
-- Leave Selection counts "no email" with it since 0004, as Station Insight does when it sends.
create or replace function public.is_deliverable_email(p_address text)
returns boolean
language sql
immutable
set search_path = ''
as $fn$
  select coalesce(
    p_address = lower(p_address)
    and char_length(p_address) between 6 and 254
    and char_length(split_part(p_address, '@', 1)) between 1 and 64
    and p_address ~ '^[a-z0-9_%+''-]+(\.[a-z0-9_%+''-]+)*@[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*\.[a-z]{2,}$',
    false)
$fn$;
revoke all on function public.is_deliverable_email(text) from public, anon, authenticated;
grant execute on function public.is_deliverable_email(text) to service_role;

-- Station Insight's "has this session done its authenticator step" (its stay-signed-in
-- migration; docs/suite/STAY_SIGNED_IN.md R2b), the same behaviour: true when the token is
-- aal2, or when Station Insight vouched for this session (a one-click arrival from a Station
-- Insight session that had entered the code), by the token's session_id and the person, until
-- the voucher runs out. Leave Selection reads it since 0008. Server-only table, as there.
create table public.second_step_vouchers (
  session_id uuid primary key, user_id uuid not null, product text not null,
  vouched_at timestamptz not null default now(), expires_at timestamptz not null);
alter table public.second_step_vouchers enable row level security;
revoke all on table public.second_step_vouchers from public, anon, authenticated;
create function public.session_second_step_done() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(auth.jwt() ->> 'aal', '') = 'aal2'
      or exists (select 1 from public.second_step_vouchers v
                  where v.session_id::text = auth.jwt() ->> 'session_id'
                    and v.user_id = auth.uid()
                    and v.expires_at > now())
$$;
revoke all on function public.session_second_step_done() from public, anon;
grant execute on function public.session_second_step_done() to authenticated;
