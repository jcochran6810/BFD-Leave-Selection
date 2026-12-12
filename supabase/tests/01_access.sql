-- Who may see and do what. Synthetic people only. Each check acts as a signed-in
-- person exactly as the Data API would (role authenticated + their token's claims).
\set ON_ERROR_STOP 1
set client_min_messages = notice;

-- ---------------------------------------------------------------- fixtures (as the database owner)
create schema lst;   -- test helpers only
\set bay '''11111111-1111-1111-1111-111111111111'''
\set other '''22222222-2222-2222-2222-222222222222'''

insert into public.departments (id, name, slug, sign_in_code, subscription_status)
values (:other, 'Elsewhere Fire Department', 'elsewhere', 'elsewherefd', 'active');
insert into public.stations (id, department_id, name) values ('52000000-0000-0000-0000-000000000001', :other, 'South Command');

-- people: u1 BC (South Command, A), u2 Captain (South Command, B), u3 Captain (Station 1, C),
-- u4 Firefighter (Station 1, A), u5 Assistant Chief (Administration, no shift), u6 dept admin (Engineer, Station 1, B),
-- u7 Firefighter with an authenticator (Station 1, C), u8 Firefighter not linked to an account record,
-- u9 member of the OTHER department (Captain at its South Command), u10 Fire Chief (no shift), u11 deactivated member.
insert into auth.users (id, email)
select ('a0000000-0000-0000-0000-0000000000' || lpad(i::text, 2, '0'))::uuid, 'u' || i || '@example.test' from generate_series(1, 11) i;
insert into auth.mfa_factors (user_id, status) values ('a0000000-0000-0000-0000-000000000007', 'verified');

insert into public.department_members (department_id, user_id, role, active)
select :bay, ('a0000000-0000-0000-0000-0000000000' || lpad(i::text, 2, '0'))::uuid,
       case when i = 6 then 'department_admin' else 'member' end::public.department_role, i <> 11
  from generate_series(1, 11) i where i <> 9;
insert into public.department_members (department_id, user_id, role) values (:other, 'a0000000-0000-0000-0000-000000000009', 'member');

insert into public.firefighters (id, department_id, identifier, first_name, last_name, badge_number, rank, shift, station_id, profile_id, hire_date) values
  ('f0000000-0000-0000-0000-000000000001', :bay, 'bc1', 'Avery', 'Stone', '101', 'Battalion Chief', 'A', '51000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001', '2001-03-01'),
  ('f0000000-0000-0000-0000-000000000002', :bay, 'cap2', 'Blake', 'Reyes', '0202', 'Captain', 'B', '51000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000002', '2008-05-10'),
  ('f0000000-0000-0000-0000-000000000003', :bay, 'cap3', 'Casey', 'Nolan', '303', 'Captain', 'C Shift', '51000000-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-000000000003', '2010-07-01'),
  ('f0000000-0000-0000-0000-000000000004', :bay, 'ff4', 'Devon', 'Pike', '4004', 'Firefighter', 'a', '51000000-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-000000000004', '2020-02-29'),
  ('f0000000-0000-0000-0000-000000000005', :bay, 'ac5', 'Emery', 'Hale', '5005', 'Assistant Chief', null, '51000000-0000-0000-0000-000000000003', 'a0000000-0000-0000-0000-000000000005', '1999-01-04'),
  ('f0000000-0000-0000-0000-000000000006', :bay, 'eng6', 'Finley', 'Cruz', '6006', 'Engineer', 'B', '51000000-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-000000000006', '2012-09-09'),
  ('f0000000-0000-0000-0000-000000000007', :bay, 'ff7', 'Gray', 'Moss', '7007', 'Firefighter', 'C', '51000000-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-000000000007', '2019-11-11'),
  ('f0000000-0000-0000-0000-000000000008', :bay, 'ff8', 'Harper', 'Lane', '8008', 'Firefighter', 'A', '51000000-0000-0000-0000-000000000002', null, null),
  ('f0000000-0000-0000-0000-000000000009', :other, 'cap9', 'Indy', 'Vale', '9009', 'Captain', 'A', '52000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000009', '2005-05-05'),
  ('f0000000-0000-0000-0000-000000000010', :bay, 'fc10', 'Jordan', 'Quill', '1010', 'Fire Chief', null, '51000000-0000-0000-0000-000000000003', 'a0000000-0000-0000-0000-000000000010', '1995-06-06'),
  ('f0000000-0000-0000-0000-000000000011', :bay, 'ff11', 'Kai', 'West', '1111', 'Firefighter', 'B', '51000000-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-000000000011', '2015-01-01');
-- Both dates live on the roster row (Station Insight 0404; read here since 0003). Station
-- Insight keeps the staffing profile's copies equal to the roster; the stub has no such
-- trigger, so three profiles are made to DIFFER from the roster to prove which one is read:
--   captain 0303: roster rank date 2018-04-01, profile 2011-11-11;
--   captain 0202: no roster rank date, profile 2015-02-02;
--   ff8:          no roster hire date, profile 2017-01-01.
update public.firefighters set rank_date = '2018-04-01' where id = 'f0000000-0000-0000-0000-000000000003';
insert into public.member_staffing_profiles (department_id, firefighter_id, rank_effective_date, hire_date) values
  (:bay, 'f0000000-0000-0000-0000-000000000003', '2011-11-11', '2010-07-01'),
  (:bay, 'f0000000-0000-0000-0000-000000000002', '2015-02-02', '2008-05-10'),
  (:bay, 'f0000000-0000-0000-0000-000000000008', null, '2017-01-01');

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
grant execute on all functions in schema lst to authenticated;
grant usage on schema lst to authenticated;

-- ---------------------------------------------------------------- 1. module off: nothing
select lst.as_user(1);
select lst.ok((select count(*) from leave_selection.my_departments()) = 0, 'module off: no departments');
select lst.ok(lst.err($q$select leave_selection.info('11111111-1111-1111-1111-111111111111')$q$) like 'Leave Selection is not open to you%', 'module off: info refused');

-- switch it on for Baytown AND for the other department (which is not allowed here)
select lst.as_owner();
insert into public.department_modules (department_id, module) values (:bay, 'leave_selection'), (:other, 'leave_selection');

-- ---------------------------------------------------------------- 2. Baytown only
select lst.as_user(9);
select lst.ok((select count(*) from leave_selection.my_departments()) = 0, 'other department: nothing, even with the module on');
select lst.ok(lst.err($q$select leave_selection.info('22222222-2222-2222-2222-222222222222')$q$) is not null, 'other department: info refused');
select lst.ok(lst.err($q$select leave_selection.admin_state('22222222-2222-2222-2222-222222222222')$q$) is not null, 'other department: its South Command captain is no admin');
select lst.ok(lst.err($q$select leave_selection.info('11111111-1111-1111-1111-111111111111')$q$) is not null, 'other department member cannot open Baytown');

-- ---------------------------------------------------------------- 3. who administers (from the roster)
select lst.as_user(1);
select lst.ok((select is_admin from leave_selection.my_departments()) is true, 'Battalion Chief administers');
select lst.ok(leave_selection.me(:bay) ->> 'admin_basis' = 'Battalion Chief', 'basis: Battalion Chief');
select lst.as_user(2);
select lst.ok((leave_selection.me(:bay) ->> 'is_admin')::boolean, 'South Command captain administers');
select lst.ok(leave_selection.me(:bay) ->> 'admin_basis' = 'Captain at South Command', 'basis: Captain at South Command');
select lst.as_user(3);
select lst.ok(not (leave_selection.me(:bay) ->> 'is_admin')::boolean, 'Station 1 captain does not administer');
select lst.ok(lst.err($q$select leave_selection.admin_state('11111111-1111-1111-1111-111111111111')$q$) like 'Leave Selection administration is for%', 'Station 1 captain: admin page refused');
select lst.as_user(4);
select lst.ok(not (leave_selection.me(:bay) ->> 'is_admin')::boolean, 'firefighter does not administer');
select lst.ok(lst.err($q$select leave_selection.set_setting('11111111-1111-1111-1111-111111111111', 'locked', true)$q$) is not null, 'firefighter cannot close selections');
select lst.ok(lst.err($q$select leave_selection.save_results('11111111-1111-1111-1111-111111111111', '{}')$q$) is not null, 'firefighter cannot save results');
select lst.as_user(5);
select lst.ok((leave_selection.me(:bay) ->> 'is_admin')::boolean, 'Assistant Chief administers');
select lst.as_user(10);
select lst.ok((leave_selection.me(:bay) ->> 'is_admin')::boolean, 'Fire Chief administers');
select lst.as_user(6);
select lst.ok(leave_selection.me(:bay) ->> 'admin_basis' = 'Station Insight department administrator', 'department admin administers');
select lst.as_user(11);
select lst.ok(lst.err($q$select leave_selection.info('11111111-1111-1111-1111-111111111111')$q$) is not null, 'deactivated member refused');

-- ---------------------------------------------------------------- 4. the roster is Station Insight's, live
select lst.as_user(1);
select lst.ok((leave_selection.info(:bay) ->> 'rosterCount')::int = 7, 'leave roster = active roster records with badge, shift and hire date (got ' || (leave_selection.info(:bay) ->> 'rosterCount') || ')');
select lst.ok((select count(*) from jsonb_array_elements(leave_selection.admin_state(:bay) -> 'rosterIssues')) = 3, 'three roster records need fixing in Station Insight');
select lst.ok(leave_selection.admin_state(:bay) #>> '{members,0202,battalion}' = 'B', 'badge 202 shown as 0202');
select lst.ok(leave_selection.admin_state(:bay) #>> '{members,0303,battalion}' = 'C', '"C Shift" is C-Battalion');
-- Dates: the roster row's, never the staffing profile's (0003). Under 0001 the first two
-- read 2011-11-11 and 2015-02-02 from the profiles, and ff8 counted with the profile's hire date.
select lst.ok(leave_selection.admin_state(:bay) #>> '{members,0303,rank_date}' = '2018-04-01', 'rank date from the roster row (the profile''s different 2011-11-11 is not used)');
select lst.ok(leave_selection.admin_state(:bay) #>> '{members,0303,hire_date}' = '2010-07-01', 'hire date from the roster row');
select lst.ok(leave_selection.admin_state(:bay) #>> '{members,0202,rank_date}' = '2008-05-10', 'no rank date on the roster: counts from the hire date (the profile''s 2015-02-02 is not used)');
select lst.ok((select array_agg(x ->> 'badge' order by x ->> 'badge') from jsonb_array_elements(leave_selection.admin_state(:bay) -> 'rankDateFromHire') x)
              = array['0202', '6006'], 'captain 0202 and engineer 6006 have no rank date on the roster; captain 0303 has one');
select lst.ok((select x -> 'problems' from jsonb_array_elements(leave_selection.admin_state(:bay) -> 'rosterIssues') x where x ->> 'badge' = '8008')
              = '["no hire date"]', 'a hire date only on the staffing profile does not count: the roster has none');
select lst.as_owner();
select lst.ok((select r.rank_date_from_hire from leave_selection_private.roster(:bay) r where r.badge = '0303') is false
              and (select r.rank_date_from_hire from leave_selection_private.roster(:bay) r where r.badge = '0202'), 'rank_date_from_hire: false with a roster rank date, true without');
select lst.as_user(1);
select lst.ok((select count(*) from jsonb_array_elements(leave_selection.admin_state(:bay) -> 'admins')) = 5, 'admins: BC, SC captain, AC, Fire Chief, department admin');

-- ---------------------------------------------------------------- 5. members act for themselves only
select lst.as_user(4);
select lst.ok(leave_selection.me(:bay) ->> 'badge' = '4004', 'my badge');
select lst.ok(leave_selection.lookup(:bay, '4004') = 'Devon Pike', 'own badge looks up');
select lst.ok(lst.err($q$select leave_selection.lookup('11111111-1111-1111-1111-111111111111', '0202')$q$) like 'You can only select leave for yourself%', 'someone else''s badge refused');
select lst.ok(lst.err($q$select leave_selection.load_member('11111111-1111-1111-1111-111111111111', '0202')$q$) like 'You can only%', 'cannot load another member');
select lst.ok(lst.err($q$select leave_selection.submit('11111111-1111-1111-1111-111111111111', '0202', '[]', '[]', true, false)$q$) like 'You can only%', 'cannot submit for another member');
select lst.ok((leave_selection.load_member(:bay, '4004') ->> 'nChoices')::int = 5, 'under ten years: five choices');
-- A-Battalion tours in 2027 start 01/06, 01/12, 01/18, 01/24, 01/30, 02/05 (B on 12/9-10/2026, then C, C, A, A ...)
select lst.ok((leave_selection.submit(:bay, '4004', '[["2027-01-06","2027-01-07"],["2027-01-12","2027-01-13","2027-01-18","2027-01-19"],["2027-01-18","2027-01-19"],["2027-01-24","2027-01-25"],["2027-01-30","2027-01-31"]]',
  '[{"date":"2027-02-05","code":"V"}]', false, false) ->> 'ok')::boolean, 'valid submission saved');
select lst.ok(leave_selection.submit(:bay, '4004', '[["2027-01-06","2027-01-07"]]', '[]', false, false) -> 'errors' ->> 0 = 'Five seniority vacation choices are required.', 'wrong number of choices refused with the site''s message');
select lst.ok(leave_selection.submit(:bay, '4004', '[["2027-01-06"]]', '[]', false, true) -> 'errors' ->> 0 = 'SV choice 1: Seniority vacation must be exactly 2 or 4 shifts.', 'bad block refused');
select lst.ok(leave_selection.submit(:bay, '4004', '[["2027-13-02","2027-01-07"]]', '[]', false, true) -> 'errors' ->> 0 = 'Malformed submission.', 'malformed refused');
select lst.ok(leave_selection.load_member(:bay, '4004') #>> '{submission,pto,0,date}' = '2027-02-05', 'the first submission stands');
-- an unknown badge reads the same as someone else's (no badge oracle; review N1)
select lst.ok(lst.err($q$select leave_selection.load_member('11111111-1111-1111-1111-111111111111', '9999')$q$) like 'You can only%', 'member: unknown badge refused like another''s');
select lst.ok(lst.err($q$select leave_selection.submit('11111111-1111-1111-1111-111111111111', '9999', '[]', '[]', true, false)$q$) like 'You can only%', 'member: cannot probe badges by submitting');

-- ---------------------------------------------------------------- 5b. no roster row of your own: you act for nobody (review B1)
-- u8: an active Baytown member whose account is not linked to any roster row.
-- u12: an active Baytown member whose own roster row is inactive.
select lst.as_owner();
insert into auth.users (id, email) values ('a0000000-0000-0000-0000-000000000012', 'u12@example.test');
insert into public.department_members (department_id, user_id, role) values (:bay, 'a0000000-0000-0000-0000-000000000012', 'member');
insert into public.firefighters (id, department_id, identifier, first_name, last_name, badge_number, rank, shift, station_id, profile_id, hire_date, active)
values ('f0000000-0000-0000-0000-000000000012', :bay, 'ff12', 'Lee', 'Park', '1212', 'Firefighter', 'A', '51000000-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-000000000012', '2016-01-01', false);
select lst.as_user(8);
select lst.ok(leave_selection.info(:bay) is not null, 'unlinked member can open the site');
select lst.ok(lst.err($q$select leave_selection.lookup('11111111-1111-1111-1111-111111111111', '4004')$q$) like 'You can only%', 'unlinked: cannot look up another member');
select lst.ok(lst.err($q$select leave_selection.load_member('11111111-1111-1111-1111-111111111111', '4004')$q$) like 'You can only%', 'unlinked: cannot load another member');
select lst.ok(lst.err($q$select leave_selection.submit('11111111-1111-1111-1111-111111111111', '4004', '[]', '[]', true, false)$q$) like 'You can only%', 'unlinked: cannot submit for another member');
select lst.ok(lst.err($q$select leave_selection.load_member('11111111-1111-1111-1111-111111111111', '9999')$q$) like 'You can only%', 'unlinked: unknown badge refused');
select lst.as_user(12);
select lst.ok(lst.err($q$select leave_selection.load_member('11111111-1111-1111-1111-111111111111', '0202')$q$) like 'You can only%', 'inactive roster row: cannot load another member');
select lst.ok(lst.err($q$select leave_selection.submit('11111111-1111-1111-1111-111111111111', '0202', '[]', '[]', true, false)$q$) like 'You can only%', 'inactive roster row: cannot submit for another member');
select lst.ok(lst.err($q$select leave_selection.load_member('11111111-1111-1111-1111-111111111111', '1212')$q$) like 'You can only%', 'inactive roster row: not even their own');
select lst.as_owner();
select lst.ok(not exists (select 1 from leave_selection.submissions where submitted_by in ('a0000000-0000-0000-0000-000000000008', 'a0000000-0000-0000-0000-000000000012')), 'nothing was written by them');

-- ---------------------------------------------------------------- 6. authenticator: password alone opens nothing for someone who set one up
select lst.as_user(7, 'aal1');
select lst.ok(leave_selection.second_factor_needed(), 'code needed');
select lst.ok(lst.err($q$select leave_selection.info('11111111-1111-1111-1111-111111111111')$q$) = 'Sign in again.', 'password-only session is nobody');
select lst.as_user(7, 'aal2');
select lst.ok(not leave_selection.second_factor_needed(), 'code entered');
select lst.ok(leave_selection.info(:bay) is not null, 'with the code: in');

-- ---------------------------------------------------------------- 7. administrators: for anyone; settings; results
select lst.as_user(2);
select lst.ok(leave_selection.lookup(:bay, '4004') = 'Devon Pike', 'admin looks up anyone');
select lst.ok(leave_selection.lookup(:bay, '9999') is null, 'admin: unknown badge is null');
select lst.ok((leave_selection.submit(:bay, '0303', '[]', '[{"date":"2027-01-05","code":"H"}]', true, false) ->> 'ok')::boolean, 'admin submits for a member (C-Battalion PTO on a C day)');
select lst.ok(leave_selection.set_period(:bay, '2027-01-01', '2027-12-31'), 'period set');
select lst.ok(leave_selection.block_days(:bay, array['2027-03-05', '2027-03-06'], 5, 'Training'), 'days blocked');
select lst.ok(leave_selection.admin_state(:bay) #>> '{blocked,2027-03-05,note}' = 'Training', 'block shown');
select lst.ok(lst.err($q$select leave_selection.save_results('11111111-1111-1111-1111-111111111111', '{"awards":[{"badge":"9999","date":"2027-01-02","code":"SV","source":"SV","choice":1}]}')$q$) like 'The results name badge 9999%', 'results for an unknown badge refused');
-- results hold only what sort and assign produces: they are drawn on members' pages (review S5)
select lst.ok(lst.err($q$select leave_selection.save_results('11111111-1111-1111-1111-111111111111', '{"awards":[{"badge":"4004","date":"2027-01-06","code":"<img src=x onerror=alert(1)>","source":"SV","choice":1}]}')$q$) like 'The results could not be read%', 'results: a made-up code refused');
select lst.ok(lst.err($q$select leave_selection.save_results('11111111-1111-1111-1111-111111111111', '{"ptoDenied":[{"badge":"4004","date":"not a date","code":"V","reason":"x"}]}')$q$) like 'The results could not be read%', 'results: a bad date refused');
select lst.ok(lst.err($q$select leave_selection.save_results('11111111-1111-1111-1111-111111111111', '{"svReview":[{"badge":"4004","reason":"x","choices":[["<b>"]]}]}')$q$) like 'The results could not be read%', 'results: bad review choices refused');
-- named administrators are added by Station Insight staff only (review S4)
select lst.ok(not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                          where n.nspname like 'leave_selection%' and p.proname in ('grant_admin', 'revoke_admin')), 'no door for naming administrators');
select lst.ok(leave_selection.save_results(:bay, '{"awards":[{"badge":"4004","date":"2027-01-06","code":"SV","source":"SV","choice":1},{"badge":"4004","date":"2027-01-07","code":"SV","source":"SV","choice":1}],"svReview":[],"ptoDenied":[{"badge":"4004","date":"2027-02-05","code":"V","reason":"Day full (5 on leave)"}]}'), 'results saved');
select lst.ok((leave_selection.info(:bay) ->> 'locked')::boolean, 'saving results closes selections');
select lst.as_user(4);
select lst.ok(leave_selection.submit(:bay, '4004', '[]', '[]', true, false) -> 'errors' ->> 0 = 'Selections are closed.', 'closed: member cannot change');
select lst.ok((leave_selection.results(:bay, '4004') ->> 'published')::boolean is false, 'results hidden until posted');
select lst.as_user(1);
select lst.ok(leave_selection.set_setting(:bay, 'published', true), 'results posted');
select lst.as_user(4);
select lst.ok(jsonb_array_length(leave_selection.results(:bay, '4004') -> 'awards') = 2, 'member sees own awards');
select lst.ok(leave_selection.results(:bay, '4004') #>> '{denied,0,reason}' = 'Day full (5 on leave)', 'member sees denied PTO');
select lst.ok(lst.err($q$select leave_selection.results('11111111-1111-1111-1111-111111111111', '0303')$q$) like 'You can only%', 'member cannot read another''s results');
select lst.as_user(8);
select lst.ok(lst.err($q$select leave_selection.results('11111111-1111-1111-1111-111111111111', '4004')$q$) like 'You can only%', 'unlinked member cannot read another''s results (review B1)');

-- ---------------------------------------------------------------- 8. one roster: changes in Station Insight apply on the next request
select lst.as_owner();
update public.firefighters set badge_number = '4044' where id = 'f0000000-0000-0000-0000-000000000004';   -- badge corrected
update public.firefighters set station_id = '51000000-0000-0000-0000-000000000002' where id = 'f0000000-0000-0000-0000-000000000002';  -- captain leaves South Command
update public.firefighters set station_id = '51000000-0000-0000-0000-000000000001' where id = 'f0000000-0000-0000-0000-000000000003';  -- another captain arrives
select lst.as_user(4);
select lst.ok(leave_selection.me(:bay) ->> 'badge' = '4044', 'new badge seen at once');
select lst.ok(leave_selection.load_member(:bay, '4044') #>> '{submission,pto,0,date}' = '2027-02-05', 'selections follow the member, not the old badge');
select lst.ok(jsonb_array_length(leave_selection.results(:bay, '4044') -> 'awards') = 2, 'results follow the member too');
select lst.as_user(2);
select lst.ok(not (leave_selection.me(:bay) ->> 'is_admin')::boolean, 'captain moved off South Command: no longer administers');
select lst.as_user(3);
select lst.ok((leave_selection.me(:bay) ->> 'is_admin')::boolean, 'captain moved to South Command: administers');
-- a rank date or hire date typed on the roster counts at once; the staffing profile's copy does not
select lst.as_owner();
update public.firefighters set rank_date = '2021-03-03' where id = 'f0000000-0000-0000-0000-000000000002';
update public.member_staffing_profiles set rank_effective_date = '1990-01-01' where firefighter_id = 'f0000000-0000-0000-0000-000000000003';
update public.firefighters set hire_date = '2017-01-01' where id = 'f0000000-0000-0000-0000-000000000008';
select lst.as_user(3);
select lst.ok(leave_selection.admin_state(:bay) #>> '{members,0202,rank_date}' = '2021-03-03', 'rank date set on the roster seen at once');
select lst.ok(leave_selection.admin_state(:bay) #>> '{members,0303,rank_date}' = '2018-04-01', 'a changed staffing-profile rank date changes nothing');
select lst.ok((select array_agg(x ->> 'badge') from jsonb_array_elements(leave_selection.admin_state(:bay) -> 'rankDateFromHire') x) = array['6006'], 'captain 0202 no longer listed without a rank date');
select lst.ok(leave_selection.admin_state(:bay) #>> '{members,8008,hire_date}' = '2017-01-01', 'hire date set on the roster: the member joins the leave roster');

-- ---------------------------------------------------------------- 9. read-only when past due; nothing reachable directly
select lst.as_owner();
update public.departments set subscription_status = 'past_due' where id = :bay;
select lst.as_user(1);
select lst.ok(leave_selection.info(:bay) is not null, 'past due: still readable');
select lst.ok(lst.err($q$select leave_selection.set_setting('11111111-1111-1111-1111-111111111111', 'locked', false)$q$) like 'This department''s subscription%', 'past due: no changes');
select lst.as_owner();
update public.departments set subscription_status = 'active' where id = :bay;
select lst.as_user(1);
select lst.ok(lst.err('select * from leave_selection.submissions') like 'permission denied%', 'tables are not reachable directly');
select lst.ok(lst.err('select leave_selection_private.is_admin(''11111111-1111-1111-1111-111111111111'')') like 'permission denied%', 'private schema not reachable');
select lst.ok(lst.err('select leave_selection_private.check_submission(''A'', ''2020-01-01'', ''[]'', ''[]'', ''2027-01-01'', ''2027-12-31'', true, ''{}'', false)') like 'permission denied%', 'private rules not callable');
-- Posting made the 2027 results final (0004), so clearing waits for a new selection year.
select lst.ok(lst.err($q$select leave_selection.clear_selections('11111111-1111-1111-1111-111111111111')$q$) like 'Results are posted and final.%', 'posted results are final: clearing refused');
select lst.ok(leave_selection.set_period(:bay, '2028-01-01', '2028-12-31'), 'a new selection year');
select lst.ok(leave_selection.clear_selections(:bay), 'admin clears selections');
select lst.as_owner();
select lst.ok((select count(*) from leave_selection.submissions) = 0 and (select count(*) from leave_selection.submission_history where event = 'cleared') = 2, 'cleared selections kept in history');
select lst.ok(lst.err('update leave_selection.audit_logs set action = ''x''') like 'The Leave Selection history cannot be changed%', 'audit is append-only, even for the owner');
select lst.ok(lst.err('delete from leave_selection.submission_history') like 'The Leave Selection history cannot be changed%', 'selection history is append-only');
select lst.ok((select array_agg(a order by a collate "C") from (select distinct action as a from leave_selection.audit_logs) x) = array['days_blocked','period_set','results_finalized','selection_submitted','selections_cleared','setting_changed','sort_and_assign_saved'], 'every change was audited');
select lst.as_owner();
select lst.ok(leave_selection_private.batt_on('2027-01-06') = 'A' and leave_selection_private.is_day1('2027-01-06'), 'rotation: A tour starts 2027-01-06');
reset role;
drop schema lst cascade;
do $$ begin raise notice 'Σ access: module switch, Baytown-only, admins from the roster (rank, South Command), hire and rank dates from the roster row, own-badge only, authenticator, live roster changes, read-only, append-only history — all pass'; end $$;
