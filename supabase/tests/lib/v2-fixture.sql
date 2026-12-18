-- The people, departments and helpers the Leave Selection v2 suites share (03 awards and
-- changes, 04 half shifts). Synthetic people only. Included with \ir from a suite, which
-- runs it as the database owner on a fresh database (scripts/db-test.sh).
-- ---------------------------------------------------------------- fixtures (as the database owner)
create schema lst;   -- test helpers only
\set bay '''11111111-1111-1111-1111-111111111111'''
\set other '''22222222-2222-2222-2222-222222222222'''

insert into public.departments (id, name, slug, sign_in_code, subscription_status)
values (:other, 'Elsewhere Fire Department', 'elsewhere', 'elsewherefd', 'active');
insert into public.stations (id, department_id, name) values ('52000000-0000-0000-0000-000000000009', :other, 'Station 9');
-- a second department Leave Selection serves, to prove one never reaches the other
insert into leave_selection.allowed_departments (department_id, note) values (:other, 'test: a second department');
insert into public.department_modules (department_id, module) values (:bay, 'leave_selection'), (:other, 'leave_selection');

-- Baytown: u1 Battalion Chief (A, South Command: administers); u2..u11 Firefighters on A,
-- badges 2001..2010 (hired 2000-01-01..10: three SV choices); u12..u15 Firefighters on B,
-- badges 3001..3004 (3004 has no email); u16 Firefighter C 4001; u17 Engineer C 4002, a
-- Station Insight module manager WITH Leave Selection; u18 Engineer C 4003, a manager
-- without it; u19 Firefighter C 4004, a member whose module_access lists Leave Selection.
-- Elsewhere: u20 department administrator (A, 9001), u21 Firefighter (A, 9002).
insert into auth.users (id, email)
select ('a0000000-0000-0000-0000-0000000000' || lpad(i::text, 2, '0'))::uuid, 'u' || i || '@example.test' from generate_series(1, 21) i;
insert into public.department_members (department_id, user_id, role, module_access)
select :bay, ('a0000000-0000-0000-0000-0000000000' || lpad(i::text, 2, '0'))::uuid,
       case when i in (17, 18) then 'manager' else 'member' end::public.department_role,
       case when i in (17, 19) then '{leave_selection}' when i = 18 then '{bunker_gear}' else '{}' end::public.department_module[]
  from generate_series(1, 19) i;
insert into public.department_members (department_id, user_id, role) values
  (:other, 'a0000000-0000-0000-0000-000000000020', 'department_admin'),
  (:other, 'a0000000-0000-0000-0000-000000000021', 'member');

insert into public.firefighters (id, department_id, identifier, first_name, last_name, badge_number, rank, shift, station_id, profile_id, hire_date, email)
select ('f0000000-0000-0000-0000-0000000000' || lpad(i::text, 2, '0'))::uuid,
       case when i >= 20 then :other else :bay end::uuid,
       'm' || i, 'First' || i, 'Last' || lpad(i::text, 2, '0'),
       case when i = 1 then '101' when i <= 11 then (1999 + i)::text when i <= 15 then (2989 + i)::text
            when i <= 19 then (3985 + i)::text else (8981 + i)::text end,
       case when i = 1 then 'Battalion Chief' when i in (17, 18) then 'Engineer' when i = 20 then 'Captain' else 'Firefighter' end,
       case when i <= 11 or i >= 20 then 'A' when i <= 15 then 'B' else 'C' end,
       case when i = 1 then '51000000-0000-0000-0000-000000000001' when i >= 20 then '52000000-0000-0000-0000-000000000009'
            else '51000000-0000-0000-0000-000000000002' end::uuid,
       ('a0000000-0000-0000-0000-0000000000' || lpad(i::text, 2, '0'))::uuid,
       case when i = 1 then date '1995-01-01' when i <= 11 then make_date(2000, 1, i - 1) else make_date(2001, 1, (i % 28) + 1) end,
       case when i = 15 then null else 'u' || i || '@example.test' end
  from generate_series(1, 21) i;

create function lst.as_user(p_user int, p_aal text default 'aal1') returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', 'a0000000-0000-0000-0000-0000000000' || lpad(p_user::text, 2, '0'),
    'role', 'authenticated', 'aal', p_aal)::text, false);
  perform set_config('role', 'authenticated', false);
end $$;
create function lst.as_owner() returns void language plpgsql as $$
begin
  perform set_config('role', 'postgres', false);
  perform set_config('request.jwt.claims', '', false);
end $$;
-- Runs a statement; returns the error message, or null if it worked.
create function lst.err(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return null;
exception when others then
  return sqlerrm;
end $$;
create function lst.ok(p boolean, p_what text) returns void language plpgsql as $$
begin
  if p is not true then raise exception 'FAILED: %', p_what; end if;
end $$;
create function lst.bay() returns uuid language sql immutable as $$ select '11111111-1111-1111-1111-111111111111'::uuid $$;
create function lst.other() returns uuid language sql immutable as $$ select '22222222-2222-2222-2222-222222222222'::uuid $$;
create function lst.ff(n int) returns uuid language sql immutable as $$ select ('f0000000-0000-0000-0000-0000000000' || lpad(n::text, 2, '0'))::uuid $$;
create function lst.y() returns int language sql stable as $$ select extract(year from now())::int + 2 $$;
-- Day 1 of battalion b's k-th tour in the test year; its text; day 2's text; an SV block; a PTO day.
create function lst.tour(b text, k int) returns date language sql stable security definer set search_path = '' as $$
  select g::date from generate_series(make_date(lst.y(), 1, 1), make_date(lst.y(), 12, 31), interval '1 day') g
   where leave_selection_private.batt_on(g::date) = b and leave_selection_private.is_day1(g::date)
   order by g offset k - 1 limit 1 $$;
create function lst.t(b text, k int) returns text language sql stable as $$ select to_char(lst.tour(b, k), 'YYYY-MM-DD') $$;
create function lst.t2(b text, k int) returns text language sql stable as $$ select to_char(lst.tour(b, k) + 1, 'YYYY-MM-DD') $$;
create function lst.sv(b text, k int) returns jsonb language sql stable as $$ select jsonb_build_array(lst.t(b, k), lst.t2(b, k)) $$;
create function lst.pto(b text, k int, c text default 'V') returns jsonb language sql stable as $$ select jsonb_build_object('date', lst.t(b, k), 'code', c) $$;
-- an award as rules.js assign() writes it
create function lst.a(p_badge text, p_date text, p_code text default 'V', p_choice int default null) returns jsonb language sql stable as $$
  select jsonb_build_object('badge', p_badge, 'date', p_date, 'code', p_code, 'source', case when p_code = 'SV' then 'SV' else 'PTO' end, 'choice', p_choice) $$;
create function lst.today() returns date language sql stable security definer set search_path = '' as $$
  select leave_selection_private.today_in(lst.bay()) $$;
create function lst.used(p_dept uuid, p_day text) returns int language sql stable security definer set search_path = '' as $$
  select leave_selection_private.used_on(p_dept, p_day::date) $$;
create function lst.fmt(p_day text) returns text language sql stable security definer set search_path = '' as $$
  select leave_selection_private.fmt(p_day::date) $$;
grant usage on schema lst to authenticated, anon;
grant execute on all functions in schema lst to authenticated, anon;

select lst.ok(leave_selection_private.batt_on(lst.tour('A', 1)) = 'A' and leave_selection_private.batt_on(lst.tour('B', 1)) = 'B'
              and leave_selection_private.batt_on(lst.tour('C', 1)) = 'C' and lst.tour('A', 30) is not null, 'test calendar: tours of each battalion');
