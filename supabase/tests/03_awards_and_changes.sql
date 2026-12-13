-- 0004: final awards, deadline and notice, late and reassignment rounds, shift-change
-- release, open days, awards by hand and over the cap, module managers. Synthetic people
-- only. Each check acts as a signed-in person exactly as the Data API would (role
-- authenticated + their token's claims). Dates: the selection year two years from now, so
-- "after today" holds whenever this runs; the rotation helpers pick each battalion's tours.
\set ON_ERROR_STOP 1
set client_min_messages = notice;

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

-- ---------------------------------------------------------------- 1. V8: who administers
select lst.as_user(17);
select lst.ok(leave_selection.me(:bay) ->> 'admin_basis' = 'Station Insight module manager for Leave Selection', 'a module manager with Leave Selection administers');
select lst.ok(leave_selection.admin_state(:bay) is not null, 'module manager: admin page opens');
select lst.as_user(18);
select lst.ok(not (leave_selection.me(:bay) ->> 'is_admin')::boolean, 'a manager without Leave Selection does not administer');
select lst.ok(lst.err($q$select leave_selection.admin_state(lst.bay())$q$) like 'Leave Selection administration is for%', 'manager without the module: admin page refused');
select lst.as_user(19);
select lst.ok(not (leave_selection.me(:bay) ->> 'is_admin')::boolean, 'a member (not manager) with the module listed does not administer');
select lst.as_user(1);
select lst.ok(leave_selection.me(:bay) ->> 'admin_basis' = 'Battalion Chief', 'the Battalion Chief still administers by rank');
select lst.ok(exists (select 1 from jsonb_array_elements(leave_selection.admin_state(:bay) -> 'admins') x
                       where x ->> 'basis' = 'Station Insight module manager for Leave Selection' and x ->> 'name' = 'First17 Last17')
              and jsonb_array_length(leave_selection.admin_state(:bay) -> 'admins') = 2, 'admins list: the Battalion Chief and the module manager');
select lst.ok((select count(*) from jsonb_object_keys(leave_selection.admin_state(:bay) -> 'memberIds'))
                = (select count(*) from jsonb_object_keys(leave_selection.admin_state(:bay) -> 'members'))
              and leave_selection.admin_state(:bay) #>> '{memberIds,2001}' = lst.ff(2)::text
              and not (leave_selection.admin_state(:bay) -> 'memberIds' ? '9001'), 'admin page: each leave-roster badge with its roster id, this department only');

-- ---------------------------------------------------------------- 2. V2: the deadline
select lst.as_user(1);
select lst.ok(leave_selection.set_period(:bay, make_date(lst.y(), 1, 1)::text, make_date(lst.y(), 12, 31)::text), 'period: the test year');
select lst.ok(lst.err($q$select leave_selection.set_deadline(lst.bay(), 'next friday', 7)$q$) = 'Enter a valid deadline date.', 'deadline: a bad date refused');
select lst.ok(lst.err($q$select leave_selection.set_deadline(lst.bay(), '2030-01-01', 0)$q$) = 'The reminder lead time must be between 1 and 60 days.', 'deadline: lead time 0 refused');
select lst.ok(lst.err($q$select leave_selection.set_deadline(lst.bay(), '2030-01-01', 61)$q$) like 'The reminder lead time%', 'deadline: lead time 61 refused');
select lst.ok(leave_selection.set_deadline(:bay, to_char(lst.today() + 30, 'YYYY-MM-DD'), 10) ->> 'reminderDate' = to_char(lst.today() + 20, 'YYYY-MM-DD'), 'deadline set; reminder suggested 10 days before (a hint only)');
select lst.ok(leave_selection.admin_state(:bay) #>> '{settings,deadline}' = to_char(lst.today() + 30, 'YYYY-MM-DD')
              and not (leave_selection.admin_state(:bay) #>> '{settings,deadlinePassed}')::boolean
              and (leave_selection.admin_state(:bay) #>> '{settings,reminderDays}')::int = 10
              and leave_selection.admin_state(:bay) #>> '{settings,timezone}' = 'America/Chicago', 'admin page shows deadline, lead time and the department time zone');
select lst.as_user(3);
select lst.ok(lst.err($q$select leave_selection.set_deadline(lst.bay(), '2030-01-01', 7)$q$) like 'Leave Selection administration is for%', 'a member cannot set the deadline');

-- on-time selections: 2001 and 2005 rank three SV choices; 2002..2004 decline SV
-- X1 = A tour 4, X2 = A tour 5 (2 slots blocked), X3 = A tour 6
select lst.as_user(1);
select lst.ok(leave_selection.block_days(:bay, array[lst.t('A', 5)], 2, 'Training'), 'X2: two slots blocked');
select lst.as_user(2);
select lst.ok((leave_selection.submit(:bay, '2001', jsonb_build_array(lst.sv('A', 20), lst.sv('A', 21), lst.sv('A', 22)),
                 jsonb_build_array(lst.pto('A', 4), lst.pto('A', 5)), false, false) ->> 'ok')::boolean, '2001 submits');
select lst.as_user(3);
select lst.ok((leave_selection.submit(:bay, '2002', '[]', jsonb_build_array(lst.pto('A', 4), lst.pto('A', 5), lst.pto('A', 6)), true, false) ->> 'ok')::boolean, '2002 submits');
select lst.as_user(4);
select lst.ok((leave_selection.submit(:bay, '2003', '[]', jsonb_build_array(lst.pto('A', 4), lst.pto('A', 5), lst.pto('A', 6)), true, false) ->> 'ok')::boolean, '2003 submits');
select lst.as_user(5);
select lst.ok((leave_selection.submit(:bay, '2004', '[]', jsonb_build_array(lst.pto('A', 4), lst.pto('A', 5), lst.pto('A', 6)), true, false) ->> 'ok')::boolean, '2004 submits');
select lst.as_user(6);
select lst.ok((leave_selection.submit(:bay, '2005', jsonb_build_array(lst.sv('A', 1), lst.sv('A', 2), lst.sv('A', 3)),
                 jsonb_build_array(lst.pto('A', 6)), false, false) ->> 'ok')::boolean, '2005 submits');
select lst.ok((leave_selection.submit(:bay, '2005', jsonb_build_array(lst.sv('A', 1), lst.sv('A', 2), lst.sv('A', 3)),
                 jsonb_build_array(lst.pto('A', 6)), false, false) ->> 'ok')::boolean, 'before the deadline a member can change a selection');
select lst.as_owner();
update leave_selection.submissions set submitted_at = submitted_at - interval '3 days' where department_id = :bay;

-- ---------------------------------------------------------------- 3. V3: deadline notice (sends nothing itself)
-- 3003 (u14) has an email on the roster that is not an address a mail server can take.
select lst.as_owner();
update public.firefighters set email = ' Not an address ' where id = lst.ff(14);
select lst.as_user(1);
select lst.ok(jsonb_array_length(leave_selection.admin_state(:bay) -> 'notSubmitted') = 14, 'not submitted: 14 eligible members (19 on the leave roster, 5 submitted)');
select lst.ok((select count(*) from jsonb_array_elements(leave_selection.admin_state(:bay) -> 'notSubmitted') x where not (x ->> 'hasEmail')::boolean) = 2
              and leave_selection.admin_state(:bay)::text not like '%@example.test%',
              'two have no email a mail server can take (blank, or not an address: Station Insight''s rule); addresses never reach the admin page');
select lst.as_user(3);
select lst.ok(lst.err($q$select * from leave_selection.deadline_notice_recipients(lst.bay())$q$) like 'Leave Selection administration is for%', 'a member cannot get the recipients');
select lst.as_user(1);
select lst.ok(leave_selection.set_setting(:bay, 'locked', true), 'selections closed');
select lst.ok(lst.err($q$select * from leave_selection.deadline_notice_recipients(lst.bay())$q$)
              = 'Selections are closed, so members cannot select leave now. Reopen selections on the Administration page before sending the deadline notification.',
              'no deadline notice while selections are closed: the email would ask for what members cannot do');
select lst.ok(leave_selection.set_setting(:bay, 'locked', false), 'selections reopened');
-- Station Insight prepared a send, then refused it before emailing anyone: it records every
-- recipient as failed, and that attempt does not block sending again.
create temp table notice as select * from leave_selection.deadline_notice_recipients(:bay);
select lst.ok((leave_selection.admin_state(:bay) #>> '{notices,0,noEmail}')::int = 2 and not (leave_selection.admin_state(:bay) #>> '{notices,0,recorded}')::boolean,
              'before it is recorded, a notice shows the no-email count from when it started');
select lst.ok(leave_selection.record_deadline_notice(:bay, (select jsonb_agg(jsonb_build_object('firefighter_id', firefighter_id, 'status', 'failed')) from notice)) ->> 'failed' = '14',
              'a send refused before any email went out is recorded as failed');
drop table notice;
create temp table notice as select * from leave_selection.deadline_notice_recipients(:bay);
select lst.ok((select count(*) from notice) = 14 and (select count(*) from notice where email is null) = 1
              and (select bool_and(deadline = lst.today() + 30 and period_label = lst.y()::text and link = 'https://bfdleave.stationinsight.com/'
                                   and deadline_passed is false) from notice)
              and not exists (select 1 from notice where firefighter_id in (lst.ff(2), lst.ff(6))), 'recipients: who has not submitted, with deadline (not passed yet), period and link');
select lst.ok(lst.err($q$select * from leave_selection.deadline_notice_recipients(lst.bay())$q$) like 'A deadline notice was sent less than 5 minutes ago%', 'a second send within 5 minutes is refused');
select lst.as_user(17);
select lst.ok(lst.err($q$select leave_selection.record_deadline_notice(lst.bay(), '[]')$q$) like 'There is no deadline notice of yours waiting%', 'another administrator cannot record someone else''s notice');
select lst.as_user(1);
select lst.ok(lst.err(format($q$select leave_selection.record_deadline_notice(lst.bay(), '[{"firefighter_id":"%s","status":"sent"}]')$q$, lst.ff(2))) = 'The notice results could not be read.', 'results for someone who was not a recipient refused');
select lst.ok(lst.err($q$select leave_selection.record_deadline_notice(lst.bay(), '[{"firefighter_id":"x","status":"sent"}]')$q$) = 'The notice results could not be read.', 'unreadable notice results refused');
-- as Station Insight records it: no address it can send to is no_email
select lst.ok(leave_selection.record_deadline_notice(:bay, (select jsonb_agg(jsonb_build_object('firefighter_id', firefighter_id,
                'status', case when email is null or email !~ '@' then 'no_email' else 'sent' end)) from notice))
              = jsonb_build_object('noticeId', (leave_selection.admin_state(:bay) #>> '{notices,0,id}')::bigint, 'sent', 12, 'failed', 0, 'noEmail', 2), 'notice results recorded');
select lst.ok(lst.err($q$select leave_selection.record_deadline_notice(lst.bay(), '[]')$q$) like 'There is no deadline notice of yours waiting%', 'recorded once only');
select lst.ok((leave_selection.admin_state(:bay) #>> '{notices,0,sent}')::int = 12 and (leave_selection.admin_state(:bay) #>> '{notices,0,noEmail}')::int = 2
              and (leave_selection.admin_state(:bay) #>> '{notices,0,recorded}')::boolean
              and (leave_selection.admin_state(:bay) #>> '{notices,1,failed}')::int = 14 and (leave_selection.admin_state(:bay) #>> '{notices,1,noEmail}')::int = 0
              and (leave_selection.admin_state(:bay) #>> '{notices,1,sent}')::int = 0,
              'admin page: each notice with its recorded counts (emailed + failed + no email = members)');
select lst.ok(lst.err($q$select * from leave_selection.deadline_notice_recipients(lst.bay())$q$) like 'A deadline notice was sent less than 5 minutes ago%', 'once emails went out, another send within 5 minutes is refused');
select lst.as_owner();
select lst.ok((select detail ->> 'sent' from leave_selection.audit_logs where action = 'deadline_notice_sent' order by id desc limit 1) = '12'
              and not exists (select 1 from leave_selection.audit_logs where detail::text like '%@%'), 'notice audited with counts, never addresses');
drop table notice;
update public.firefighters set email = 'u14@example.test' where id = lst.ff(14);

-- ---------------------------------------------------------------- 4. V2: late is decided in the department's time zone
-- 2007's selection is saved one minute before midnight Chicago time at the end of the deadline day.
select lst.as_user(1);
select leave_selection.set_deadline(:bay, to_char(lst.today() - 10, 'YYYY-MM-DD'), 7);
select lst.as_owner();
insert into leave_selection.submissions (department_id, firefighter_id, sv, pto, sv_declined, sv_fewer, submitted_at, submitted_by)
values (:bay, lst.ff(8), '[]', '[]', true, false, ((lst.today() - 9)::timestamp - interval '1 minute') at time zone 'America/Chicago', 'a0000000-0000-0000-0000-000000000008');
select lst.as_user(1);
select lst.ok(leave_selection.admin_state(:bay) -> 'submissions' ? '2007' and not (leave_selection.admin_state(:bay) -> 'lateSubmissions' ? '2007'), '23:59 Chicago on the deadline day: on time');
select lst.as_owner();
update public.departments set timezone = 'Pacific/Auckland' where id = :bay;
select lst.as_user(1);
select lst.ok(leave_selection.admin_state(:bay) -> 'lateSubmissions' ? '2007' and not (leave_selection.admin_state(:bay) -> 'submissions' ? '2007'), 'the same moment is past midnight in Auckland: late there');
select lst.as_owner();
update public.departments set timezone = 'Not/A_Zone' where id = :bay;
select lst.as_user(1);
select lst.ok(leave_selection.admin_state(:bay) #>> '{settings,timezone}' = 'America/Chicago', 'an unreadable time zone counts as Central');
select lst.as_owner();
update public.departments set timezone = 'America/Chicago' where id = :bay;
update leave_selection.submissions set submitted_at = ((lst.today() - 9)::timestamp + interval '30 seconds') at time zone 'America/Chicago' where firefighter_id = lst.ff(8);
select lst.as_user(1);
select lst.ok(leave_selection.admin_state(:bay) -> 'lateSubmissions' ? '2007', '00:00:30 Chicago the next day: late');
select lst.as_owner();
update leave_selection.submissions set submitted_at = ((lst.today() - 9)::timestamp - interval '1 minute') at time zone 'America/Chicago' where firefighter_id = lst.ff(8);

-- the deadline was yesterday: saved selections are frozen; someone without one can still submit (late)
select lst.as_user(1);
select leave_selection.set_deadline(:bay, to_char(lst.today() - 1, 'YYYY-MM-DD'), 7);
select lst.as_user(2);
select lst.ok(leave_selection.submit(:bay, '2001', '[]', '[]', true, false) -> 'errors' ->> 0
              = format('The selection deadline (%s) has passed, so this selection can no longer be changed. Ask a chief.', lst.fmt(to_char(lst.today() - 1, 'YYYY-MM-DD'))), 'after the deadline a saved selection cannot be changed');
select lst.as_user(1);
select lst.ok(leave_selection.submit(:bay, '2001', '[]', '[]', true, false) -> 'errors' ->> 0 like 'The selection deadline%', 'not even by a chief acting for the member');
select lst.as_user(7);
select lst.ok((leave_selection.submit(:bay, '2006', '[]', jsonb_build_array(lst.pto('A', 9)), true, false) ->> 'ok')::boolean, '2006 has none: submits after the deadline');
select lst.as_user(1);
select lst.ok(leave_selection.admin_state(:bay) -> 'lateSubmissions' ? '2006' and not (leave_selection.admin_state(:bay) -> 'submissions' ? '2006')
              and (select count(*) from jsonb_object_keys(leave_selection.admin_state(:bay) -> 'submissions')) = 6
              and (leave_selection.admin_state(:bay) #>> '{settings,deadlinePassed}')::boolean, 'the draw sees the six on-time selections; 2006 is listed late');
select lst.ok((leave_selection.me(:bay)) is not null and (leave_selection.info(:bay) ->> 'deadlinePassed')::boolean, 'members see that the deadline has passed');

-- The notice may still go out after the deadline (a late request is still accepted). Leave
-- Selection says whether the deadline day has ended in the department's time zone, so
-- Station Insight can word the email truthfully. (The earlier notices are aged past the
-- 5 minutes by the database owner, with the history guard lifted for that one update.)
select lst.as_owner();
alter table leave_selection.deadline_notices disable trigger deadline_notices_append_only;
update leave_selection.deadline_notices set started_at = started_at - interval '10 minutes' where department_id = :bay;
alter table leave_selection.deadline_notices enable trigger deadline_notices_append_only;
select lst.as_user(1);
create temp table notice as select * from leave_selection.deadline_notice_recipients(:bay);
select lst.ok((select count(*) from notice) = 12 and (select bool_and(deadline = lst.today() - 1 and deadline_passed) from notice)
              and not exists (select 1 from notice where firefighter_id = lst.ff(7)),
              'after the deadline the notice can still be sent, and says the deadline has passed');
select lst.ok(leave_selection.record_deadline_notice(:bay, (select jsonb_agg(jsonb_build_object('firefighter_id', firefighter_id, 'status', 'failed')) from notice)) ->> 'failed' = '12',
              'recorded (nothing is sent here)');
drop table notice;
select lst.as_owner();
select lst.ok((select (detail ->> 'deadline_passed')::boolean from leave_selection.audit_logs where action = 'deadline_notice_started' order by id desc limit 1),
              'the audit of a notice says the deadline had passed');
-- the deadline day itself has not passed until its midnight in the department's time zone
select lst.as_user(1);
select leave_selection.set_deadline(:bay, to_char(lst.today(), 'YYYY-MM-DD'), 7);
create temp table notice as select * from leave_selection.deadline_notice_recipients(:bay);
select lst.ok((select bool_and(deadline = lst.today() and deadline_passed is false) from notice), 'on the deadline day itself the deadline has not passed');
select lst.ok(leave_selection.record_deadline_notice(:bay, (select jsonb_agg(jsonb_build_object('firefighter_id', firefighter_id, 'status', 'failed')) from notice)) ->> 'failed' = '12',
              'recorded (nothing is sent here)');
drop table notice;
select leave_selection.set_deadline(:bay, to_char(lst.today() - 1, 'YYYY-MM-DD'), 7);

-- ---------------------------------------------------------------- 5. V1: the draw, and posting makes it final
select lst.ok(lst.err(format($q$select leave_selection.save_results(lst.bay(), '{"awards":[%s]}')$q$, lst.a('2006', lst.t('A', 9))))
              like 'The results name badge 2006, whose selection came in after the deadline%', 'the draw cannot name a late request');
select lst.ok(leave_selection.save_results(:bay, jsonb_build_object(
  'awards', jsonb_build_array(
     lst.a('2005', lst.t('A', 1), 'SV', 1), lst.a('2005', lst.t2('A', 1), 'SV', 1),
     lst.a('2001', lst.t('A', 20), 'SV', 1), lst.a('2001', lst.t2('A', 20), 'SV', 1),
     lst.a('2001', lst.t('A', 4)), lst.a('2002', lst.t('A', 4)), lst.a('2003', lst.t('A', 4)), lst.a('2004', lst.t('A', 4)),
     lst.a('2001', lst.t('A', 5)), lst.a('2002', lst.t('A', 5)), lst.a('2003', lst.t('A', 5)),
     lst.a('2002', lst.t('A', 6)), lst.a('2003', lst.t('A', 6)), lst.a('2004', lst.t('A', 6)), lst.a('2005', lst.t('A', 6))),
  'svReview', '[]'::jsonb,
  'ptoDenied', jsonb_build_array(jsonb_build_object('badge', '2004', 'date', lst.t('A', 5), 'code', 'V', 'reason', 'Day full (3 on leave; 2 slot(s) blocked)')))), 'the draw is saved');
-- blocking two slots on X1 (4 awarded in the draw) before posting: posting checks the 5 slots
select lst.ok(leave_selection.block_days(:bay, array[lst.t('A', 4)], 2, 'Inspection'), 'nothing is final yet: X1 can be blocked');
select lst.ok(lst.err($q$select leave_selection.set_setting(lst.bay(), 'published', true)$q$)
              = format('The results put 4 members on leave on %s, where 2 slot(s) are blocked: more than the 5 allowed. Run Sort and assign again before posting.', lst.fmt(lst.t('A', 4))),
              'posting refuses results that put more than 5 on leave with the blocked slots');
select lst.ok(leave_selection.unblock_day(:bay, lst.t('A', 4)), 'X1 unblocked');
select lst.as_owner();
select lst.ok(not exists (select 1 from leave_selection.awards) and not exists (select 1 from leave_selection.finalisations), 'a refused posting leaves nothing behind');
select lst.as_user(1);
select lst.ok(leave_selection.set_setting(:bay, 'published', true), 'results posted: final');
select lst.as_owner();
select lst.ok((select count(*) from leave_selection.awards where department_id = :bay and source = 'draw' and status = 'awarded') = 15
              and (select count(*) from leave_selection.awards where code = 'SV' and sv_choice = 1) = 4
              and not exists (select 1 from leave_selection.awards where battalion <> 'A'), 'the draw is copied into the ledger: 15 awards, battalion of the day');
select lst.ok((select awards from leave_selection.finalisations where department_id = :bay) = 15
              and (select cardinality(draw_members) from leave_selection.finalisations where department_id = :bay) = 6
              and (select finalized_at is not null from leave_selection.settings where department_id = :bay), 'finalisation recorded once, with who was in the draw');
select lst.as_user(1);
select lst.ok(leave_selection.set_setting(:bay, 'published', false) and leave_selection.set_setting(:bay, 'published', true), 'hide and post again');
select lst.as_owner();
select lst.ok((select count(*) from leave_selection.awards) = 15 and (select count(*) from leave_selection.finalisations) = 1
              and (select count(*) from leave_selection.audit_logs where action = 'results_finalized') = 1, 'posting again copies nothing: hide/show is a toggle only');
select lst.as_user(1);
select lst.ok(lst.err($q$select leave_selection.save_results(lst.bay(), '{"awards":[]}')$q$) = 'Results are posted and final. Use Awards & changes to fill open slots.', 'Sort and assign refused once final');
select lst.ok(lst.err($q$select leave_selection.clear_selections(lst.bay())$q$) like 'Results are posted and final. Use Awards & changes to fill open slots.%', 'Clear selections refused once final');
select lst.ok(lst.err($q$select * from leave_selection.deadline_notice_recipients(lst.bay())$q$) = 'Results are posted, so the deadline notice is no longer needed.', 'no deadline notice after posting');
select lst.ok((leave_selection.admin_state(:bay) #>> '{settings,finalized}')::boolean and (leave_selection.info(:bay) ->> 'finalized')::boolean
              and jsonb_array_length(leave_selection.admin_state(:bay) #> '{results,awards}') = 15
              and jsonb_array_length(leave_selection.admin_state(:bay) #> '{results,ptoDenied}') = 1, 'admin page: results read from the ledger');
select lst.as_user(6);
select lst.ok(jsonb_array_length(leave_selection.results(:bay, '2005') -> 'awards') = 3
              and leave_selection.results(:bay, '2005') #>> '{awards,0,source}' = 'SV' and leave_selection.results(:bay, '2005') #>> '{awards,0,choice}' = '1',
              'a member''s results come from the ledger in the original shape');

-- after posting: a saved selection stays as it is; someone without one may still ask (late)
select lst.as_user(9);
select lst.ok(leave_selection.submit(:bay, '2008', '[]', jsonb_build_array(lst.pto('A', 6), lst.pto('A', 11)), true, false) -> 'errors' ->> 0 = 'Selections are closed.', 'Close selections still closes everything as before');
select lst.as_user(1);
select lst.ok(leave_selection.set_setting(:bay, 'locked', false), 'selections reopened for late requests');
select lst.as_user(3);
select lst.ok(leave_selection.submit(:bay, '2002', '[]', '[]', true, false) -> 'errors' ->> 0 = 'Results are posted and final, so this selection can no longer be changed. Use My leave to request an open day.', 'final: a saved selection cannot change');
select lst.as_user(9);
select lst.ok((leave_selection.submit(:bay, '2008', '[]', jsonb_build_array(lst.pto('A', 6), lst.pto('A', 11)), true, false) ->> 'ok')::boolean, '2008 asks after posting');
select lst.as_user(1);
select lst.ok((select array_agg(x ->> 'key' order by x ->> 'key') from jsonb_array_elements(leave_selection.admin_state(:bay) -> 'pendingLate') x) = array['2006', '2008'],
              'open-slot round, late group: 2006 and 2008 waiting');

-- ---------------------------------------------------------------- 6. V1: at most 5 a day, blocked slots counted
select lst.ok(lst.err(format($q$select leave_selection.block_days(lst.bay(), array['%s'], 2, 'x')$q$, lst.t('A', 4)))
              = format('%s already has 4 members on leave, so at most 1 slot(s) can be blocked that day. Remove an award first.', lst.fmt(lst.t('A', 4))), 'blocking cannot squeeze out awarded leave');
select lst.ok(leave_selection.block_days(:bay, array[lst.t('A', 4)], 1, 'x'), 'one slot can be blocked on X1');
select lst.as_user(10);
select lst.ok(lst.err(format($q$select leave_selection.request_open_day(lst.bay(), '%s', 'V')$q$, lst.t('A', 4)))
              = format('%s is full (4 on leave; 1 slot(s) blocked).', lst.fmt(lst.t('A', 4))), 'X1 with one slot blocked is full');
select lst.as_user(1);
select lst.ok(leave_selection.unblock_day(:bay, lst.t('A', 4)), 'X1 unblocked again');
select lst.as_owner();
select lst.ok(lst.err(format($q$insert into leave_selection.awards (department_id, period_start, period_end, firefighter_id, day, code, source, battalion)
                                values (lst.bay(), make_date(lst.y(), 1, 1), make_date(lst.y(), 12, 31), lst.ff(10), '%s', 'V', 'manual', 'A')$q$, lst.t('A', 5)))
              = format('%s would have 4 members on leave with 2 slot(s) blocked: more than the 5 allowed.', lst.fmt(lst.t('A', 5))), 'the ledger itself refuses a sixth (even for the owner)');
select lst.ok(lst.err(format($q$insert into leave_selection.awards (department_id, period_start, period_end, firefighter_id, day, code, source, battalion)
                                values (lst.bay(), make_date(lst.y(), 1, 1), make_date(lst.y(), 12, 30), lst.ff(10), '%s', 'V', 'manual', 'A')$q$, lst.t('A', 5)))
              = format('%s would have 4 members on leave with 2 slot(s) blocked: more than the 5 allowed.', lst.fmt(lst.t('A', 5))), '... counted by calendar day, whatever period an insert names');
select lst.ok(lst.err(format($q$insert into leave_selection.awards (department_id, period_start, period_end, firefighter_id, day, code, source, battalion)
                                values (lst.bay(), make_date(lst.y(), 1, 1), make_date(lst.y(), 12, 30), lst.ff(2), '%s', 'V', 'manual', 'A')$q$, lst.t('A', 4)))
              like 'duplicate key value violates unique constraint "awards_one_live"%', 'one live award per member and calendar day, whatever period an insert names');
select lst.ok(lst.err('delete from leave_selection.awards') like 'The Leave Selection history cannot be changed%', 'awards are never deleted');
select lst.ok(lst.err('update leave_selection.awards set day = day + 1') like 'The Leave Selection history cannot be changed%', 'an award''s day never changes');
select lst.ok(lst.err('truncate leave_selection.awards') like 'The Leave Selection history cannot be changed%', 'the ledger cannot be truncated');

-- ---------------------------------------------------------------- 7. V6: open days, first come first served
select lst.as_user(10);
select lst.ok(exists (select 1 from jsonb_array_elements(leave_selection.my_leave(:bay) -> 'openDays') x where x ->> 'date' = lst.t('A', 4) and (x ->> 'open')::int = 1)
              and not exists (select 1 from jsonb_array_elements(leave_selection.my_leave(:bay) -> 'openDays') x where x ->> 'date' in (lst.t('A', 5), lst.t('B', 4))),
              'My leave lists open duty days only (X1 has one slot; X2 is full; B days are not 2009''s)');
select lst.ok(leave_selection.request_open_day(:bay, lst.t('A', 4), 'V') = jsonb_build_object('ok', true, 'date', lst.t('A', 4), 'code', 'V'), '2009 takes the last slot on X1');
select lst.ok(lst.err(format($q$select leave_selection.request_open_day(lst.bay(), '%s', 'H')$q$, lst.t('A', 4))) = format('You already have leave on %s.', lst.fmt(lst.t('A', 4))), 'not twice');
select lst.as_user(11);
select lst.ok(lst.err(format($q$select leave_selection.request_open_day(lst.bay(), '%s', 'V')$q$, lst.t('A', 4))) = format('%s is full (5 on leave).', lst.fmt(lst.t('A', 4))), '2010 comes second: full');
select lst.ok(lst.err(format($q$select leave_selection.request_open_day(lst.bay(), '%s', 'V')$q$, lst.t('A', 5))) = format('%s is full (3 on leave; 2 slot(s) blocked).', lst.fmt(lst.t('A', 5))), 'blocked slots count');
select lst.ok(lst.err(format($q$select leave_selection.request_open_day(lst.bay(), '%s', 'V')$q$, lst.t('B', 4))) = format('%s is a B-Battalion day, not A-Battalion.', lst.fmt(lst.t('B', 4))), 'only the member''s own duty days');
select lst.ok(lst.err(format($q$select leave_selection.request_open_day(lst.bay(), '%s', 'V')$q$, to_char(lst.today(), 'YYYY-MM-DD'))) like '%is not after today. Open days can be requested from tomorrow on.', 'not today or earlier');
select lst.ok(lst.err(format($q$select leave_selection.request_open_day(lst.bay(), '%s', 'V')$q$, make_date(lst.y() + 1, 1, 6))) like '%is outside the selection period%', 'inside the period');
select lst.ok(lst.err(format($q$select leave_selection.request_open_day(lst.bay(), '%s', 'SV')$q$, lst.t('A', 7))) = 'An open day must be coded V or H.', 'V or H only');
select lst.as_user(1);
select lst.ok(leave_selection.block_days(:bay, array[lst.t('A', 8)], 5, 'Minimum staffing'), 'A tour 8 fully blocked');
select lst.as_user(11);
select lst.ok(lst.err(format($q$select leave_selection.request_open_day(lst.bay(), '%s', 'V')$q$, lst.t('A', 8))) = format('%s is blocked: no leave is available that day (Minimum staffing).', lst.fmt(lst.t('A', 8))), 'blocked days stay blocked');
select lst.as_user(1);
select leave_selection.set_setting(:bay, 'published', false);
select lst.as_user(11);
select lst.ok(lst.err(format($q$select leave_selection.request_open_day(lst.bay(), '%s', 'V')$q$, lst.t('A', 7))) = 'Open days can be requested after results are posted.', 'results hidden: no open days');
select lst.ok(jsonb_array_length(leave_selection.my_leave(:bay) -> 'awards') = 0 and jsonb_array_length(leave_selection.my_leave(:bay) -> 'openDays') = 0, 'results hidden: My leave shows nothing yet');
select lst.as_user(1);
select leave_selection.set_setting(:bay, 'published', true);

-- ---------------------------------------------------------------- 8. concurrency: two members race for the last slot on X3 (4 awarded)
select lst.as_owner();
create extension dblink schema lst;
create function lst.conn() returns text language sql stable as $$
  select format('host=%s port=%s dbname=%s user=%s', btrim(split_part(current_setting('unix_socket_directories'), ',', 1)),
                current_setting('port'), current_database(), current_user) $$;
select lst.dblink_connect('a', lst.conn());
select lst.dblink_connect('b', lst.conn());
select r from lst.dblink('a', 'select lst.as_user(10)::text') as t(r text);
select r from lst.dblink('b', 'select lst.as_user(11)::text') as t(r text);
select lst.dblink_exec('a', 'begin');
select lst.ok((select r from lst.dblink('a', format('select leave_selection.request_open_day(lst.bay(), %L, ''V'')::text', lst.t('A', 6))) as t(r text)) like '{"ok": true%',
              'race: 2009 gets the last slot; its transaction is still open');
select lst.ok(lst.dblink_send_query('b', format('select lst.err(%L)', format('select leave_selection.request_open_day(lst.bay(), %L, ''V'')', lst.t('A', 6)))) = 1, 'race: 2010 asks at the same time');
do $$
declare i int := 0;
begin
  while not exists (select 1 from pg_locks l where l.locktype = 'advisory' and not l.granted) loop
    i := i + 1;
    if i > 200 then raise exception 'FAILED: race: the second request never waited for the department lock'; end if;
    perform pg_sleep(0.05);
  end loop;
end $$;
select lst.ok(lst.dblink_is_busy('b') = 1, 'race: 2010 waits for the department lock while 2009''s request is open');
select lst.dblink_exec('a', 'commit');
select lst.ok((select e from lst.dblink_get_result('b') as t(e text)) = format('%s is full (5 on leave).', lst.fmt(lst.t('A', 6))), 'race: 2010 then sees the day full');
select lst.dblink_disconnect('a');
select lst.dblink_disconnect('b');
select lst.ok(lst.used(:bay, lst.t('A', 6)) = 5, 'race: exactly 5 on leave on X3');

-- ---------------------------------------------------------------- 9. V5: shift change, release, battalion of each day
-- 2001 moves from A to B. Effective date E = A tour 10.
select lst.as_owner();
update public.firefighters set shift = 'B' where id = lst.ff(2);
select lst.as_user(1);
select lst.ok((select x ->> 'fromBattalion' || '>' || (x ->> 'toBattalion') || ':' || jsonb_array_length(x -> 'awards')
                 from jsonb_array_elements(leave_selection.admin_state(:bay) -> 'shiftChanges') x where x ->> 'badge' = '2001') = 'A>B:4',
              'Shift changes: 2001, A to B, four awards (X1, X2 and the SV days)');
select lst.as_user(3);
select lst.ok(lst.err(format($q$select leave_selection.approve_release(lst.bay(), '%s', '%s', '')$q$, lst.ff(2), lst.t('A', 10))) like 'Leave Selection administration is for%', 'a member cannot approve a release');
select lst.as_user(1);
select lst.ok(lst.err(format($q$select leave_selection.approve_release(lst.bay(), '%s', 'soon', '')$q$, lst.ff(2))) = 'Enter a valid effective date.', 'a bad effective date refused');
select lst.ok((leave_selection.approve_release(:bay, lst.ff(2), lst.t('A', 10), 'Moved to B shift') ->> 'released')::int = 2, 'approve release: the two SV days after the effective date are released');
select lst.ok(not exists (select 1 from jsonb_array_elements(leave_selection.admin_state(:bay) -> 'shiftChanges') x where x ->> 'badge' = '2001'),
              '2001 no longer listed: days before the effective date stay, on the old battalion');
select lst.ok((select count(*) from jsonb_array_elements(leave_selection.admin_state(:bay) -> 'released') x where x ->> 'badge' = '2001' and (x ->> 'openSlots')::int = 5) = 2,
              'Released (orphaned) slots: listed with the slots now open');
select lst.ok(lst.err(format($q$select leave_selection.approve_release(lst.bay(), '%s', '', '')$q$, lst.ff(2))) = 'There is no shift change waiting for this member.', 'nothing left to approve');
select lst.as_user(10);
select lst.ok((leave_selection.request_open_day(:bay, lst.t('A', 20), 'V') ->> 'ok')::boolean, 'a released slot is open to others');
select lst.as_user(1);
select lst.ok(lst.err(format($q$select leave_selection.add_award(lst.bay(), '%s', '%s', 'V', '', false)$q$, lst.ff(2), lst.t('A', 12)))
              = format('%s is an A-Battalion day, not B-Battalion.', lst.fmt(lst.t('A', 12))), 'after the effective date 2001 works B');
select lst.ok((leave_selection.add_award(:bay, lst.ff(2), lst.t('A', 7), 'V', 'Swap', false) ->> 'id') is not null, 'before the effective date 2001 still worked A');
select lst.ok(lst.err(format($q$select leave_selection.add_award(lst.bay(), '%s', '%s', 'V', '', false)$q$, lst.ff(2), lst.t('B', 3)))
              = format('%s is a B-Battalion day, not A-Battalion.', lst.fmt(lst.t('B', 3))), 'a B day before the effective date is not 2001''s');
select lst.ok((leave_selection.add_award(:bay, lst.ff(2), lst.t('B', 15), 'H', '', false) ->> 'code') = 'H', 'a B day after it is');
select lst.ok(lst.err(format($q$select leave_selection.add_award(lst.bay(), '%s', '%s', 'V', '', false)$q$, lst.ff(10), to_char(lst.today(), 'YYYY-MM-DD')))
              = format('%s is not after today. Awards can be added from tomorrow on.', lst.fmt(to_char(lst.today(), 'YYYY-MM-DD'))), 'awards by hand: not today or earlier, as for open days');

-- ---------------------------------------------------------------- 10. V7: over the 5 allowed slots (owner D)
-- Z = B tour 16: the four B members are given leave by hand and one slot is blocked.
select lst.ok((select count(*) from (select leave_selection.add_award(:bay, lst.ff(i), lst.t('B', 16), 'V', '', false) as r from generate_series(12, 15) i) x where x.r is not null) = 4, 'Z: four B members on leave');
select lst.ok(leave_selection.block_days(:bay, array[lst.t('B', 16)], 1, 'Station move'), 'Z: one slot blocked (full)');
select lst.ok(lst.err(format($q$select leave_selection.add_award(lst.bay(), '%s', '%s', 'V', '', false)$q$, lst.ff(2), lst.t('B', 16)))
              = format('%s is full (4 on leave; 1 slot(s) blocked).', lst.fmt(lst.t('B', 16))), 'a full day refuses an ordinary award');
select lst.ok(lst.err(format($q$select leave_selection.add_award(lst.bay(), '%s', '%s', 'V', '', true)$q$, lst.ff(2), lst.t('B', 16)))
              = 'Say why this special instance over the 5 allowed slots is approved.', 'over the cap needs a reason');
select lst.ok(lst.err(format($q$select leave_selection.add_award(lst.bay(), '%s', '%s', 'V', %L, true)$q$, lst.ff(2), lst.t('B', 16), E' \t\r\n '))
              = 'Say why this special instance over the 5 allowed slots is approved.', 'blank space (spaces, tabs, line breaks) is no reason');
select lst.ok(lst.err(format($q$select leave_selection.add_award(lst.bay(), '%s', '%s', 'V', 'Family wedding', true)$q$, lst.ff(5), lst.t('A', 5)))
              = 'Over the 5 allowed slots is only for a member whose shift change was approved this period.', 'over the cap only after an approved shift change');
select lst.ok(lst.err(format($q$select leave_selection.add_award(lst.bay(), '%s', '%s', 'V', 'Family wedding', true)$q$, lst.ff(2), lst.t('B', 17)))
              = format('%s still has an open slot. Add the award without "Over the 5 allowed slots".', lst.fmt(lst.t('B', 17))), 'over the cap only when the day is full');
select lst.ok((leave_selection.add_award(:bay, lst.ff(2), lst.t('B', 16), 'V', 'Family wedding', true) ->> 'overCap')::boolean, 'special instance over the cap approved for 2001');
select lst.ok(lst.used(:bay, lst.t('B', 16)) = 4
              and (leave_selection.admin_state(:bay) -> 'usedSlots' ->> lst.t('B', 16))::int = 4, 'it does not use one of the 5 slots');
select lst.ok((select count(*) from jsonb_array_elements(leave_selection.admin_state(:bay) -> 'awards') x where (x ->> 'overCap')::boolean and x ->> 'badge' = '2001') = 1
              and leave_selection.admin_state(:bay) #>> '{overCap,0,date}' = lst.t('B', 16)
              and not exists (select 1 from jsonb_array_elements(leave_selection.admin_state(:bay) #> '{results,awards}') x where x ->> 'badge' = '2001' and x ->> 'date' = lst.t('B', 16)),
              'admin side: labelled over the cap, listed for the calendar''s extra column, kept out of the 5 leave columns');
select lst.as_user(2);
select lst.ok(exists (select 1 from jsonb_array_elements(leave_selection.my_leave(:bay) -> 'awards') x where x ->> 'date' = lst.t('B', 16))
              and position('over' in lower(leave_selection.my_leave(:bay)::text)) = 0
              and position('over' in lower(leave_selection.results(:bay, '2001')::text)) = 0
              and position('wedding' in lower(leave_selection.my_leave(:bay)::text)) = 0, 'member side: an ordinary award, never labelled over the cap');
select lst.as_user(16);
select lst.ok(lst.err(format($q$select leave_selection.request_open_day(lst.bay(), '%s', 'V')$q$, lst.t('B', 16))) like '%is a B-Battalion day, not C-Battalion.', 'a C member cannot take a B day');

-- ---------------------------------------------------------------- 11. V5 (owner C): reselection after the release
-- 2005 (SV on A tour 1) moves to C, effective A tour 10: the SV before it counts as taken.
select lst.as_owner();
update public.firefighters set shift = 'C' where id = lst.ff(6);
select lst.as_user(1);
select lst.ok((leave_selection.approve_release(:bay, lst.ff(6), lst.t('A', 10), '') ->> 'released')::int = 0, '2005: nothing on or after the effective date to release');
select lst.as_user(2);
select lst.ok(leave_selection.my_leave(:bay) -> 'reselection' @> '{"open": true, "battalion": "B", "svTaken": false, "nChoices": 3}'
              and leave_selection.my_leave(:bay) #>> '{reselection,effectiveDate}' = lst.t('A', 10), '2001: a new selection is open on B; SV was released so it can be chosen again');
select lst.ok(leave_selection.submit_reselection(:bay, '2001', jsonb_build_array(lst.sv('B', 2), lst.sv('B', 19), lst.sv('B', 20)), '[]', false, false) -> 'errors'
              ? format('%s is before your shift change takes effect (%s).', lst.fmt(lst.t('B', 2)), lst.fmt(lst.t('A', 10))), 'reselection: not before the effective date');
select lst.ok(leave_selection.submit_reselection(:bay, '2001', jsonb_build_array(lst.sv('A', 18), lst.sv('B', 19), lst.sv('B', 20)), '[]', false, false) #>> '{errors,0}'
              like 'SV choice 1: % is an A-Battalion day, not B-Battalion.%', 'reselection: the draw''s form rules on the new battalion');
select lst.ok(leave_selection.submit_reselection(:bay, '2001', jsonb_build_array(lst.sv('B', 18)), '[]', false, false) #>> '{errors,0}'
              = 'Three seniority vacation choices are required.', 'reselection: the same number of SV choices');
select lst.ok((leave_selection.submit_reselection(:bay, '2001', jsonb_build_array(lst.sv('B', 18), lst.sv('B', 19), lst.sv('B', 20)),
                 jsonb_build_array(lst.pto('B', 21), lst.pto('B', 22)), false, false) ->> 'ok')::boolean, '2001 reselects');
select lst.as_user(6);
select lst.ok((leave_selection.my_leave(:bay) #>> '{reselection,svTaken}')::boolean, '2005: SV taken before the change');
select lst.ok(leave_selection.submit_reselection(:bay, '2005', jsonb_build_array(lst.sv('C', 15), lst.sv('C', 16), lst.sv('C', 17)), '[]', false, false) #>> '{errors,0}'
              = 'Your seniority vacation for this period was already taken before your shift change, so no SV choices can be entered.', 'SV taken: no SV choices');
select lst.ok((leave_selection.submit_reselection(:bay, '2005', '[]', jsonb_build_array(lst.pto('C', 15)), false, false) ->> 'ok')::boolean, '2005 reselects PTO only');
select lst.as_user(3);
select lst.ok(leave_selection.submit_reselection(:bay, '2002', '[]', '[]', true, false) #>> '{errors,0}'
              = 'A new selection is open only after a chief approves the release of your awards for a shift change.', 'no approved change: no reselection');
select lst.ok(lst.err($q$select leave_selection.submit_reselection(lst.bay(), '2001', '[]', '[]', true, false)$q$) like 'You can only select leave for yourself%', 'members reselect for themselves only');

-- ---------------------------------------------------------------- 12. V4: open-slot round, reselections first
-- W = B tour 22: full (four B members by hand + one blocked) so 2001's PTO there cannot be given.
select lst.as_user(1);
select lst.ok((select count(*) from (select leave_selection.add_award(:bay, lst.ff(i), lst.t('B', 22), 'V', '', false) as r from generate_series(12, 15) i) x where x.r is not null) = 4, 'W: four on leave');
select lst.ok(leave_selection.block_days(:bay, array[lst.t('B', 22)], 1, ''), 'W: full');
select string_agg(x ->> 'key', ',' order by x ->> 'key') as rkeys from jsonb_array_elements(leave_selection.admin_state(:bay) -> 'pendingReselections') x \gset
select lst.ok((select array_agg(x ->> 'badge' || ':' || (x ->> 'svTaken') order by x ->> 'badge') from jsonb_array_elements(leave_selection.admin_state(:bay) -> 'pendingReselections') x)
              = array['2001:false', '2005:true'], 'reselections waiting: 2001 and 2005 (SV taken)');
create temp table rr as select string_to_array(:'rkeys', ',') as keys,
  jsonb_build_array(lst.a('2001', lst.t('B', 18), 'SV', 1), lst.a('2001', lst.t2('B', 18), 'SV', 1), lst.a('2001', lst.t('B', 21)), lst.a('2005', lst.t('C', 15))) as awards,
  jsonb_build_array(jsonb_build_object('badge', '2001', 'date', lst.t('B', 22), 'code', 'V', 'reason', 'Day full (4 on leave; 1 slot(s) blocked)')) as denied;
grant select on rr to authenticated;
select lst.ok(lst.err($q$select leave_selection.save_round(lst.bay(), 'reassign', (select keys[1:1] from rr), (select awards from rr), '[]', (select denied from rr))$q$)
              = 'The waiting requests changed since the page loaded. Reload the page and run the round again.', 'round: refused unless it ran every waiting request');
select lst.ok(lst.err($q$select leave_selection.save_round(lst.bay(), 'everyone', (select keys from rr), '[]', '[]', '[]')$q$) = 'Unknown round.', 'round: two kinds only');
select lst.ok(lst.err(format($q$select leave_selection.save_round(lst.bay(), 'reassign', (select keys from rr), '[%s]', '[]', '[]')$q$, lst.a('2002', lst.t('A', 7))))
              like 'The round names badge 2002, which has no waiting request in this group.%', 'round: only members in the group');
select lst.ok(lst.err(format($q$select leave_selection.save_round(lst.bay(), 'reassign', (select keys from rr), '[%s]', '[]', '[]')$q$, lst.a('2001', lst.t('B', 18), 'SV', 1)))
              like 'The round''s SV for badge 2001 is not that member''s SV choice 1.%', 'round: SV is a whole choice from the member''s request');
select lst.ok(lst.err(format($q$select leave_selection.save_round(lst.bay(), 'reassign', (select keys from rr), '[%s,%s]', '[]', '[]')$q$, lst.a('2005', lst.t('C', 15), 'SV', 1), lst.a('2005', lst.t2('C', 15), 'SV', 1)))
              like 'Badge 2005 already has seniority vacation this period%', 'round: no SV when it was taken before the change');
select lst.ok(lst.err(format($q$select leave_selection.save_round(lst.bay(), 'reassign', (select keys from rr), '[%s]', '[]', '[]')$q$, lst.a('2001', lst.t('B', 23))))
              like 'The round has a PTO day for badge 2001 that is not in that member''s request.%', 'round: PTO only from the request');
select lst.ok(lst.err(format($q$select leave_selection.save_round(lst.bay(), 'reassign', (select keys from rr), '[%s]', '[]', '[]')$q$, lst.a('2001', lst.t('B', 22))))
              = format('The round cannot be saved (badge 2001): %s is full (4 on leave; 1 slot(s) blocked). Reload the page and run the round again.', lst.fmt(lst.t('B', 22))), 'round: never bumps anyone');
select lst.ok((leave_selection.save_round(:bay, 'reassign', (select keys from rr), (select awards from rr), '[]', (select denied from rr)) ->> 'awards')::int = 4, 'reassignment round saved');
select lst.as_owner();
select lst.ok((select count(*) from leave_selection.awards where source = 'reassign' and round_id is not null and status = 'awarded') = 4
              and (select count(*) from leave_selection.awards where source = 'reassign' and code = 'SV' and battalion = 'B' and sv_choice = 1) = 2, 'reassignment awards are final, on the new battalion');
select lst.as_user(1);
select lst.ok(jsonb_array_length(leave_selection.admin_state(:bay) -> 'pendingReselections') = 0
              and leave_selection.admin_state(:bay) #>> '{rounds,0,ptoDenied,0,badge}' = '2001'
              and (select count(*) from jsonb_array_elements(leave_selection.admin_state(:bay) -> 'shiftChangeHistory') x where x ->> 'reselection' = 'processed') = 2,
              'processed: nothing waiting; the round and its denials are kept');
select lst.ok(lst.err($q$select leave_selection.save_round(lst.bay(), 'reassign', '{}', '[]', '[]', '[]')$q$) = 'There are no waiting requests for this round.', 'nothing to run twice');
select lst.as_user(2);
select lst.ok(leave_selection.my_leave(:bay) #>> '{outcomes,denied,0,reason}' = 'Day full (4 on leave; 1 slot(s) blocked)'
              and not (leave_selection.my_leave(:bay) #>> '{reselection,open}')::boolean, 'the member sees what was denied; the reselection is closed');
select lst.ok(leave_selection.submit_reselection(:bay, '2001', '[]', '[]', true, false) #>> '{errors,0}' like 'A new selection is open only after%', 'a processed reselection cannot be resubmitted');

-- ---------------------------------------------------------------- 13. V4: open-slot round, late requests after
-- A request that names a day already past (here: today, put in by hand) is never awarded.
select lst.as_owner();
update leave_selection.submissions set pto = pto || jsonb_build_array(jsonb_build_object('date', to_char(lst.today(), 'YYYY-MM-DD'), 'code', 'V')) where firefighter_id = lst.ff(9);
select lst.as_user(1);
select lst.ok(lst.err(format($q$select leave_selection.save_round(lst.bay(), 'late', '{2006,2008}', '[%s]', '[]', '[]')$q$, lst.a('2008', to_char(lst.today(), 'YYYY-MM-DD'))))
              = format('The round cannot be saved (badge 2008): %s is not after today. Reload the page and run the round again.', lst.fmt(to_char(lst.today(), 'YYYY-MM-DD'))),
              'late round: never a day already past');
select lst.as_owner();
update leave_selection.submissions set pto = pto - (jsonb_array_length(pto) - 1) where firefighter_id = lst.ff(9);
select lst.as_user(1);
select lst.ok(lst.err(format($q$select leave_selection.save_round(lst.bay(), 'late', '{2006,2008}', '[%s]', '[]', '[]')$q$, lst.a('2001', lst.t('B', 23))))
              like 'The round names badge 2001, which has no waiting request in this group.%', 'late round: on-time members are not in it');
select lst.ok(lst.err(format($q$select leave_selection.save_round(lst.bay(), 'late', '{2006,2008}', '[%s]', '[]', '[]')$q$, lst.a('2008', lst.t('A', 6))))
              = format('The round cannot be saved (badge 2008): %s is full (5 on leave). Reload the page and run the round again.', lst.fmt(lst.t('A', 6))), 'late round: only into slots left');
select lst.ok((leave_selection.save_round(:bay, 'late', '{2008,2006}', jsonb_build_array(lst.a('2006', lst.t('A', 9)), lst.a('2008', lst.t('A', 11))), '[]',
                 jsonb_build_array(jsonb_build_object('badge', '2008', 'date', lst.t('A', 6), 'code', 'V', 'reason', 'Day full (5 on leave)'))) ->> 'awards')::int = 2, 'late round saved');
select lst.ok(jsonb_array_length(leave_selection.admin_state(:bay) -> 'pendingLate') = 0
              and (select count(*) from jsonb_array_elements(leave_selection.admin_state(:bay) -> 'awards') x where x ->> 'origin' = 'late') = 2, 'late requests processed once');
select lst.as_user(7);
select lst.ok(leave_selection.submit(:bay, '2006', '[]', '[]', true, false) #>> '{errors,0}' like 'Results are posted and final%', 'a processed late request cannot be resubmitted');

-- ---------------------------------------------------------------- 14. V5: dismiss; a shift that is not A, B or C
select lst.as_owner();
update public.firefighters set shift = 'C' where id = lst.ff(3);
select lst.as_user(1);
select lst.ok((leave_selection.dismiss_shift_change(:bay, lst.ff(3), 'Temporary move') ->> 'kept')::int = 3, 'dismiss: 2002 keeps the three A days');
select lst.ok(not exists (select 1 from jsonb_array_elements(leave_selection.admin_state(:bay) -> 'shiftChanges') x where x ->> 'badge' = '2002'), 'dismissed: not listed again on this shift');
select lst.as_owner();
update public.firefighters set shift = '40 Hour' where id = lst.ff(3);
select lst.as_user(1);
select lst.ok((select x ->> 'toShift' from jsonb_array_elements(leave_selection.admin_state(:bay) -> 'shiftChanges') x where x ->> 'firefighterId' = lst.ff(3)::text) = '40 Hour'
              and (select x -> 'toBattalion' from jsonb_array_elements(leave_selection.admin_state(:bay) -> 'shiftChanges') x where x ->> 'firefighterId' = lst.ff(3)::text) = 'null',
              'moved again, to a 40 hour week: listed again');
select lst.ok((leave_selection.approve_release(:bay, lst.ff(3), lst.t('A', 5), '') ->> 'released')::int = 2, 'release from X2 on: X2 and X3 open; X1 stays');
select lst.ok(lst.used(:bay, lst.t('A', 6)) = 4 and lst.used(:bay, lst.t('A', 5)) = 2, 'released slots are free again');
select lst.as_user(3);
select lst.ok(leave_selection.my_leave(:bay) -> 'member' = 'null' and leave_selection.my_leave(:bay) -> 'rosterProblems' ? 'no shift (A, B or C)', 'off the A/B/C roster: My leave says why');
select lst.ok(lst.err(format($q$select leave_selection.request_open_day(lst.bay(), '%s', 'V')$q$, lst.t('A', 6))) like 'Open days are for members on the leave roster.%', 'and no open days');

-- ---------------------------------------------------------------- 14a. a member never sees a day as both awarded and not awarded
-- 2008 (late round) was denied X3, "Day full (5 on leave)". X3 has a slot again since the
-- release above, and a chief gives it to 2008 by hand: from then on 2008 sees X3 only as
-- awarded leave (My leave and My results); administrators still see the round's denial.
select lst.as_user(9);
select lst.ok(exists (select 1 from jsonb_array_elements(leave_selection.my_leave(:bay) #> '{outcomes,denied}') x where x ->> 'date' = lst.t('A', 6))
              and exists (select 1 from jsonb_array_elements(leave_selection.results(:bay, '2008') -> 'denied') x where x ->> 'date' = lst.t('A', 6)),
              'before: 2008 sees X3 denied');
select lst.as_user(1);
select lst.ok(leave_selection.add_award(:bay, lst.ff(9), lst.t('A', 6), 'V', 'Slot opened after a release', false) ->> 'date' = lst.t('A', 6), 'a chief gives 2008 X3 by hand');
select lst.as_user(9);
select lst.ok(exists (select 1 from jsonb_array_elements(leave_selection.my_leave(:bay) -> 'awards') x where x ->> 'date' = lst.t('A', 6))
              and exists (select 1 from jsonb_array_elements(leave_selection.results(:bay, '2008') -> 'awards') x where x ->> 'date' = lst.t('A', 6))
              and not exists (select 1 from jsonb_array_elements(leave_selection.my_leave(:bay) #> '{outcomes,denied}') x where x ->> 'date' = lst.t('A', 6))
              and not exists (select 1 from jsonb_array_elements(leave_selection.results(:bay, '2008') -> 'denied') x where x ->> 'date' = lst.t('A', 6)),
              'after: X3 is only awarded leave for 2008, never also "not awarded"');
select lst.as_user(1);
select lst.ok(exists (select 1 from jsonb_array_elements(leave_selection.admin_state(:bay) -> 'rounds') r, jsonb_array_elements(r -> 'ptoDenied') x
                       where x ->> 'badge' = '2008' and x ->> 'date' = lst.t('A', 6))
              and exists (select 1 from jsonb_array_elements(leave_selection.admin_state(:bay) #> '{results,ptoDenied}') x where x ->> 'badge' = '2008' and x ->> 'date' = lst.t('A', 6)),
              'administrators still see the round''s denial as it was decided');
-- SV referred to the chief (a round's chief-review entry, as save_round stores one, put in by
-- the database owner) is left out once the member holds seniority vacation.
select lst.as_owner();
insert into leave_selection.rounds (department_id, period_start, period_end, kind, members, review)
values (:bay, make_date(lst.y(), 1, 1), make_date(lst.y(), 12, 31), 'late', array[lst.ff(9)],
        jsonb_build_array(jsonb_build_object('ff', lst.ff(9), 'reason', 'Choice 1 full', 'choices', jsonb_build_array(lst.sv('A', 13)))));
select lst.as_user(9);
select lst.ok(leave_selection.my_leave(:bay) #> '{outcomes,svReview}' = '["Choice 1 full"]' and leave_selection.results(:bay, '2008') ->> 'svReview' = 'Choice 1 full',
              'before: 2008 sees SV referred to the chief');
select lst.as_user(1);
select lst.ok(leave_selection.add_award(:bay, lst.ff(9), lst.t('A', 13), 'SV', 'Chief review: choice 1', false) ->> 'code' = 'SV', 'the chief gives 2008 SV by hand');
select lst.as_user(9);
select lst.ok(leave_selection.my_leave(:bay) #> '{outcomes,svReview}' = '[]' and leave_selection.results(:bay, '2008') -> 'svReview' = 'null',
              'after: the SV review is no longer shown to 2008');
-- The same with a special instance OVER the 5 allowed slots (owner D): 2001 was denied W
-- (B tour 22, full) in the reassignment round; a chief approves a special instance on W for
-- 2001 (approved shift change). W stays full; 2001 sees W only as awarded leave, never
-- labelled over the cap; administrators still see the round's denial and the label.
select lst.as_user(2);
select lst.ok(exists (select 1 from jsonb_array_elements(leave_selection.my_leave(:bay) #> '{outcomes,denied}') x where x ->> 'date' = lst.t('B', 22))
              and exists (select 1 from jsonb_array_elements(leave_selection.results(:bay, '2001') -> 'denied') x where x ->> 'date' = lst.t('B', 22)),
              'before: 2001 sees W denied (day full)');
select lst.as_user(1);
select lst.ok((leave_selection.add_award(:bay, lst.ff(2), lst.t('B', 22), 'V', 'Special instance', true) ->> 'overCap')::boolean
              and lst.used(:bay, lst.t('B', 22)) = 4, 'a chief gives 2001 W over the 5 allowed slots (it uses none of them)');
select lst.as_user(2);
select lst.ok(exists (select 1 from jsonb_array_elements(leave_selection.my_leave(:bay) -> 'awards') x where x ->> 'date' = lst.t('B', 22))
              and exists (select 1 from jsonb_array_elements(leave_selection.results(:bay, '2001') -> 'awards') x where x ->> 'date' = lst.t('B', 22))
              and not exists (select 1 from jsonb_array_elements(leave_selection.my_leave(:bay) #> '{outcomes,denied}') x where x ->> 'date' = lst.t('B', 22))
              and not exists (select 1 from jsonb_array_elements(leave_selection.results(:bay, '2001') -> 'denied') x where x ->> 'date' = lst.t('B', 22)),
              'after: W is only awarded leave for 2001, never also "not awarded"');
select lst.ok(not exists (select 1 from jsonb_array_elements(leave_selection.my_leave(:bay) -> 'awards') x where x ?| array['overCap', 'over_cap'])
              and not exists (select 1 from jsonb_array_elements(leave_selection.results(:bay, '2001') -> 'awards') x where x ?| array['overCap', 'over_cap'])
              and position('over' in lower(leave_selection.my_leave(:bay)::text)) = 0
              and position('over' in lower(leave_selection.results(:bay, '2001')::text)) = 0
              and position('special instance' in lower(leave_selection.my_leave(:bay)::text)) = 0,
              'and 2001 never sees it labelled over the cap');
select lst.as_user(1);
select lst.ok(exists (select 1 from jsonb_array_elements(leave_selection.admin_state(:bay) -> 'rounds') r, jsonb_array_elements(r -> 'ptoDenied') x
                       where x ->> 'badge' = '2001' and x ->> 'date' = lst.t('B', 22))
              and exists (select 1 from jsonb_array_elements(leave_selection.admin_state(:bay) -> 'awards') x
                           where x ->> 'badge' = '2001' and x ->> 'date' = lst.t('B', 22) and (x ->> 'overCap')::boolean and x ->> 'status' = 'awarded'),
              'administrators still see the round''s denial, and the special instance labelled over the cap');

-- ---------------------------------------------------------------- 14b. V5: a second shift change for the same member, in order
-- 2001 (A to B, effective A tour 10) moves again, B to C. The battalion of each day reads the
-- approved changes in order of their effective dates, so the second must come after the first.
select lst.as_owner();
update public.firefighters set shift = 'C' where id = lst.ff(2);
select lst.as_user(1);
select lst.ok((select x ->> 'fromBattalion' || '>' || (x ->> 'toBattalion') from jsonb_array_elements(leave_selection.admin_state(:bay) -> 'shiftChanges') x where x ->> 'badge' = '2001') = 'B>C',
              'Shift changes: 2001 again, B to C (the A days before the first change are not listed)');
select lst.ok(lst.err(format($q$select leave_selection.approve_release(lst.bay(), '%s', '%s', '')$q$, lst.ff(2), lst.t('A', 9)))
              = format('The effective date must be after this member''s last approved shift change (%s).', lst.fmt(lst.t('A', 10))), 'a second change cannot take effect before the first');
select lst.ok(lst.err(format($q$select leave_selection.approve_release(lst.bay(), '%s', '%s', '')$q$, lst.ff(2), lst.t('A', 10)))
              = format('The effective date must be after this member''s last approved shift change (%s).', lst.fmt(lst.t('A', 10))), 'nor on the same day');
select lst.ok((leave_selection.approve_release(:bay, lst.ff(2), lst.t('B', 20), 'Moved to C shift') ->> 'released')::int = 2,
              'B to C from B tour 20: the B days after it (B tour 21, and the special instance on W) are released');
select lst.ok(lst.used(:bay, lst.t('B', 22)) = 4
              and (select (x ->> 'openSlots')::int from jsonb_array_elements(leave_selection.admin_state(:bay) -> 'released') x
                    where x ->> 'badge' = '2001' and x ->> 'date' = lst.t('B', 22)) = 0,
              'the special instance used no slot, so its release opens none: W stays full');
select lst.as_owner();
select lst.ok(leave_selection_private.battalion_on(:bay, lst.ff(2), lst.tour('A', 4)) = 'A'
              and leave_selection_private.battalion_on(:bay, lst.ff(2), lst.tour('B', 18)) = 'B'
              and leave_selection_private.battalion_on(:bay, lst.ff(2), lst.tour('B', 21)) = 'C', 'battalion of each day: A before the first change, B between, C after the second');
select lst.as_user(1);
select lst.ok(not exists (select 1 from jsonb_array_elements(leave_selection.admin_state(:bay) -> 'shiftChanges') x where x ->> 'badge' = '2001'),
              'nothing of 2001 left to review: each kept day is on the battalion 2001 worked that day');

-- ---------------------------------------------------------------- 15. V7: remove an award, with a reason
select lst.as_user(1);
select x ->> 'id' as x1award from jsonb_array_elements(leave_selection.admin_state(:bay) -> 'awards') x
 where x ->> 'badge' = '2009' and x ->> 'date' = lst.t('A', 4) and x ->> 'origin' = 'open_day' \gset
select lst.as_user(10);
select lst.ok(lst.err(format('select leave_selection.remove_award(lst.bay(), %s, ''no'')', :x1award)) like 'Leave Selection administration is for%', 'members cannot remove awards');
select lst.as_user(1);
select lst.ok(lst.err(format('select leave_selection.remove_award(lst.bay(), %s, ''  '')', :x1award)) = 'Give a reason for removing this award.', 'a reason is required');
select lst.ok(lst.err(format('select leave_selection.remove_award(lst.bay(), %s, %L)', :x1award, E'\t\n  ')) = 'Give a reason for removing this award.', 'blank space alone is no reason');
select lst.ok(leave_selection.remove_award(:bay, :x1award, 'Entered in error') ->> 'status' = 'removed', 'award removed');
select lst.ok(lst.err(format('select leave_selection.remove_award(lst.bay(), %s, ''again'')', :x1award)) like 'That award was not found%', 'removed once');
select lst.ok((select x ->> 'statusReason' from jsonb_array_elements(leave_selection.admin_state(:bay) -> 'awards') x where (x ->> 'id')::bigint = :x1award) = 'Entered in error'
              and lst.used(:bay, lst.t('A', 4)) = 4, 'kept in history with its reason; the slot is free');
select lst.as_user(11);
select lst.ok((leave_selection.request_open_day(:bay, lst.t('A', 4), 'V') ->> 'ok')::boolean, 'the freed slot goes to the next who asks');
select lst.as_user(10);
select lst.ok(exists (select 1 from jsonb_array_elements(leave_selection.my_leave(:bay) -> 'history') x where x ->> 'date' = lst.t('A', 4) and x ->> 'status' = 'removed'),
              'the member sees the removed award in their history');
-- A day removed and then given back (entered in error as V, then added again as H) is the
-- member's again: My leave lists it as awarded leave only, never also under "No longer
-- yours"; administrators still see the removed award with its reason.
select lst.as_user(1);
select lst.ok(leave_selection.add_award(:bay, lst.ff(10), lst.t('A', 25), 'V', '', false) ->> 'date' = lst.t('A', 25), 'A tour 25 given to 2009 by hand');
select x ->> 'id' as a25award from jsonb_array_elements(leave_selection.admin_state(:bay) -> 'awards') x
 where x ->> 'badge' = '2009' and x ->> 'date' = lst.t('A', 25) and x ->> 'status' = 'awarded' \gset
select lst.ok(leave_selection.remove_award(:bay, :a25award, 'Wrong code: entered in error') ->> 'status' = 'removed', 'removed: the wrong code');
select lst.as_user(10);
select lst.ok(exists (select 1 from jsonb_array_elements(leave_selection.my_leave(:bay) -> 'history') x where x ->> 'date' = lst.t('A', 25) and x ->> 'status' = 'removed'),
              'until it is given back, 2009 sees it under "No longer yours"');
select lst.as_user(1);
select lst.ok(leave_selection.add_award(:bay, lst.ff(10), lst.t('A', 25), 'H', 'Holiday, not vacation', false) ->> 'code' = 'H', 'the same day given back as H');
select lst.as_user(10);
select lst.ok(exists (select 1 from jsonb_array_elements(leave_selection.my_leave(:bay) -> 'awards') x where x ->> 'date' = lst.t('A', 25) and x ->> 'code' = 'H')
              and not exists (select 1 from jsonb_array_elements(leave_selection.my_leave(:bay) -> 'history') x where x ->> 'date' = lst.t('A', 25))
              and exists (select 1 from jsonb_array_elements(leave_selection.my_leave(:bay) -> 'history') x where x ->> 'date' = lst.t('A', 4)),
              'given back: only awarded leave, not also "No longer yours" (a day not given back is still listed)');
select lst.as_user(1);
select lst.ok((select count(*) from jsonb_array_elements(leave_selection.admin_state(:bay) -> 'awards') x where x ->> 'badge' = '2009' and x ->> 'date' = lst.t('A', 25)) = 2
              and exists (select 1 from jsonb_array_elements(leave_selection.admin_state(:bay) -> 'awards') x
                           where x ->> 'badge' = '2009' and x ->> 'date' = lst.t('A', 25) and x ->> 'status' = 'removed'
                             and x ->> 'statusReason' = 'Wrong code: entered in error'),
              'administrators still see the removed award and its reason');

-- ---------------------------------------------------------------- 16. tenant isolation between departments
select lst.as_user(20);
select lst.ok(leave_selection.set_period(:other, make_date(lst.y(), 1, 1)::text, make_date(lst.y(), 12, 31)::text), 'Elsewhere: its own period');
select lst.ok((leave_selection.submit(:other, '9001', '[]', jsonb_build_array(lst.pto('A', 5)), true, false) ->> 'ok')::boolean, 'Elsewhere: 9001 submits');
select lst.as_user(21);
select lst.ok((leave_selection.submit(:other, '9002', '[]', jsonb_build_array(lst.pto('A', 4)), true, false) ->> 'ok')::boolean, 'Elsewhere: a member submits');
-- 9001's roster record has a problem when Sort and assign runs: the page does not give that
-- selection to the rules, so it is not "in the draw" either.
select lst.as_owner();
update public.firefighters set shift = 'Days' where id = lst.ff(20);
select lst.as_user(20);
select lst.ok(not (leave_selection.admin_state(:other) -> 'submissions' ? '9001'), 'Elsewhere: 9001 (roster problem) is not given to the draw');
select lst.ok(leave_selection.save_results(:other, jsonb_build_object('awards', jsonb_build_array(lst.a('9002', lst.t('A', 4))))), 'Elsewhere: draw saved');
-- results saved before 0004 do not say who was in the draw: posting them is refused
select lst.as_owner();
update leave_selection.results set draw_members = null where department_id = :other;
select lst.as_user(20);
select lst.ok(lst.err($q$select leave_selection.set_setting(lst.other(), 'published', true)$q$)
              = 'These results were saved before this update. Run Sort and assign again before posting results.', 'posting a draw saved before 0004 is refused');
select lst.ok(leave_selection.save_results(:other, jsonb_build_object('awards', jsonb_build_array(lst.a('9002', lst.t('A', 4))))), 'Elsewhere: Sort and assign run again');
-- a selection saved after Sort and assign: posting is refused until it runs again
select lst.ok(leave_selection.set_setting(:other, 'locked', false), 'Elsewhere: selections reopened');
select lst.as_user(21);
select lst.ok((leave_selection.submit(:other, '9002', '[]', jsonb_build_array(lst.pto('A', 4)), true, false) ->> 'ok')::boolean, 'Elsewhere: 9002 saves again after the draw');
select lst.as_user(20);
select lst.ok(lst.err($q$select leave_selection.set_setting(lst.other(), 'published', true)$q$)
              = 'Selections changed after Sort and assign was last run. Run Sort and assign again before posting results.', 'a selection saved after the draw: posting refused');
select lst.ok(leave_selection.save_results(:other, jsonb_build_object('awards', jsonb_build_array(lst.a('9002', lst.t('A', 4))))), 'Elsewhere: Sort and assign run again');
-- 9001's record fixed before posting: an on-time selection the draw never saw: refused
select lst.as_owner();
update public.firefighters set shift = 'A' where id = lst.ff(20);
select lst.as_user(20);
select lst.ok(lst.err($q$select leave_selection.set_setting(lst.other(), 'published', true)$q$)
              = 'Selections changed after Sort and assign was last run. Run Sort and assign again before posting results.', 'an on-time selection the draw did not see: posting refused');
select lst.as_owner();
update public.firefighters set shift = 'Days' where id = lst.ff(20);
select lst.as_user(20);
select lst.ok(leave_selection.set_setting(:other, 'published', true), 'Elsewhere: posted (final), 9001''s record still has a problem');
select lst.as_owner();
select lst.ok((select not (lst.ff(20) = any (draw_members)) and lst.ff(21) = any (draw_members) from leave_selection.finalisations where department_id = :other),
              'Elsewhere: in the draw, 9002 only');
update public.firefighters set shift = 'A' where id = lst.ff(20);
select lst.as_user(20);
select lst.ok((select array_agg(x ->> 'key') from jsonb_array_elements(leave_selection.admin_state(:other) -> 'pendingLate') x) = array['9001'],
              'once the record is fixed, 9001''s on-time selection waits for the open-slot round');
select lst.ok(jsonb_array_length(leave_selection.admin_state(:other) -> 'awards') = 1 and lst.used(:other, lst.t('A', 4)) = 1 and lst.used(:bay, lst.t('A', 4)) = 5,
              'each department counts its own slots');
select x ->> 'id' as elsewhere_award from jsonb_array_elements(leave_selection.admin_state(:other) -> 'awards') x \gset
select lst.ok(lst.err(format('select leave_selection.remove_award(lst.other(), %s, ''x'')', :x1award)) like 'That award was not found%', 'Elsewhere cannot remove a Baytown award');
select lst.ok(lst.err(format($q$select leave_selection.add_award(lst.other(), '%s', '%s', 'V', '', false)$q$, lst.ff(2), lst.t('A', 7))) = 'That member is not on this department''s roster.', 'Elsewhere cannot give a Baytown member leave');
select lst.ok(lst.err($q$select leave_selection.my_leave(lst.bay())$q$) like 'Leave Selection is not open to you%', 'Elsewhere''s administrator cannot open Baytown');
select lst.as_user(1);
select lst.ok(lst.err(format('select leave_selection.remove_award(lst.bay(), %s, ''x'')', :elsewhere_award)) like 'That award was not found%', 'Baytown cannot remove an Elsewhere award');
select lst.ok(lst.err(format($q$select leave_selection.add_award(lst.bay(), '%s', '%s', 'V', '', false)$q$, lst.ff(21), lst.t('A', 7))) = 'That member is not on this department''s roster.', 'Baytown cannot give an Elsewhere member leave');
select lst.ok(lst.err(format($q$select leave_selection.approve_release(lst.bay(), '%s', '', '')$q$, lst.ff(21))) = 'There is no shift change waiting for this member.', 'Baytown sees no Elsewhere shift change');
select lst.ok(lst.err($q$select leave_selection.admin_state(lst.other())$q$) like 'Leave Selection is not open to you%', 'Baytown''s chief cannot open Elsewhere''s administration');
select lst.ok(not exists (select 1 from jsonb_array_elements(leave_selection.admin_state(:bay) -> 'awards') x where (x ->> 'id')::bigint = :elsewhere_award), 'Baytown''s ledger shows Baytown only');

-- ---------------------------------------------------------------- 17. privileges
select lst.as_owner();
select lst.ok(not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                          where n.nspname in ('leave_selection', 'leave_selection_private') and has_function_privilege('anon', p.oid, 'execute')), 'anon can call nothing');
select lst.ok(not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                          where n.nspname = 'leave_selection_private' and has_function_privilege('authenticated', p.oid, 'execute')), 'signed-in people call no private function');
set role anon;
select lst.ok(lst.err($q$select leave_selection.my_leave(lst.bay())$q$) like 'permission denied%', 'anon: My leave refused');
select lst.ok(lst.err($q$select leave_selection.request_open_day(lst.bay(), '2030-01-01', 'V')$q$) like 'permission denied%', 'anon: open day refused');
reset role;
select lst.as_user(4);
select lst.ok(lst.err($q$select leave_selection_private.finalize(lst.bay())$q$) like 'permission denied%', 'private: finalize not callable');
select lst.ok(lst.err($q$select leave_selection_private.award_problem(lst.bay(), lst.ff(4), '2030-01-01', true, false)$q$) like 'permission denied%', 'private: award check not callable');
select lst.ok(lst.err('select * from leave_selection.awards') like 'permission denied%', 'the ledger is not reachable directly');
select lst.ok(lst.err($q$select leave_selection.set_deadline(lst.bay(), '', 7)$q$) like 'Leave Selection administration is for%'
              and lst.err($q$select leave_selection.save_round(lst.bay(), 'late', '{}', '[]', '[]', '[]')$q$) like 'Leave Selection administration is for%'
              and lst.err($q$select leave_selection.approve_release(lst.bay(), lst.ff(4), '', '')$q$) like 'Leave Selection administration is for%'
              and lst.err($q$select leave_selection.dismiss_shift_change(lst.bay(), lst.ff(4), '')$q$) like 'Leave Selection administration is for%'
              and lst.err($q$select leave_selection.add_award(lst.bay(), lst.ff(4), '2030-01-01', 'V', '', false)$q$) like 'Leave Selection administration is for%'
              and lst.err($q$select leave_selection.remove_award(lst.bay(), 1, 'x')$q$) like 'Leave Selection administration is for%'
              and lst.err($q$select * from leave_selection.deadline_notice_recipients(lst.bay())$q$) like 'Leave Selection administration is for%'
              and lst.err($q$select leave_selection.record_deadline_notice(lst.bay(), '[]')$q$) like 'Leave Selection administration is for%'
              and lst.err($q$select leave_selection.admin_state(lst.bay())$q$) like 'Leave Selection administration is for%', 'a member can call no administration door');
select lst.as_owner();
update public.departments set subscription_status = 'past_due' where id = :bay;
select lst.as_user(1);
select lst.ok(lst.err(format($q$select leave_selection.add_award(lst.bay(), '%s', '%s', 'V', '', false)$q$, lst.ff(10), lst.t('A', 13))) like 'This department''s subscription%', 'past due: no awards by hand');
select lst.as_user(10);
select lst.ok(leave_selection.my_leave(:bay) is not null, 'past due: My leave still readable');
select lst.ok(lst.err(format($q$select leave_selection.request_open_day(lst.bay(), '%s', 'V')$q$, lst.t('A', 13))) like 'This department''s subscription%', 'past due: no open days');
select lst.as_owner();
update public.departments set subscription_status = 'active' where id = :bay;

-- ---------------------------------------------------------------- 18. a new period is a new ledger; the old one stays final
select lst.as_user(1);
select lst.ok(lst.err(format($q$select leave_selection.set_period(lst.bay(), '%s', '%s')$q$, make_date(lst.y(), 1, 1), make_date(lst.y(), 12, 30)))
              = format('Results for %s – %s are posted and final, so a new selection period cannot overlap it. To work on that period again, set exactly those dates.',
                       to_char(make_date(lst.y(), 1, 1), 'MM/DD/YYYY'), to_char(make_date(lst.y(), 12, 31), 'MM/DD/YYYY')),
              'a posted period cannot be edited (end date one day earlier): its days would start a second, empty ledger');
select lst.ok(lst.err(format($q$select leave_selection.set_period(lst.bay(), '%s', '%s')$q$, make_date(lst.y(), 7, 1), make_date(lst.y() + 1, 6, 30)))
              like 'Results for % are posted and final, so a new selection period cannot overlap it.%', 'nor overlapped from one side');
select lst.as_owner();
select lst.ok((select period_start = make_date(lst.y(), 1, 1) and period_end = make_date(lst.y(), 12, 31) and published from leave_selection.settings where department_id = :bay),
              'a refused period change changes nothing');
select lst.as_user(1);
select lst.ok(leave_selection.set_period(:bay, make_date(lst.y() + 1, 1, 1)::text, make_date(lst.y() + 1, 12, 31)::text), 'next year''s period');
select lst.ok(not (leave_selection.admin_state(:bay) #>> '{settings,finalized}')::boolean and leave_selection.admin_state(:bay) #>> '{settings,deadline}' = ''
              and not (leave_selection.admin_state(:bay) #>> '{settings,published}')::boolean
              and jsonb_array_length(leave_selection.admin_state(:bay) -> 'awards') = 0, 'a new period: not final, no deadline, an empty ledger, results hidden');
select lst.ok(leave_selection.clear_selections(:bay), 'Start over is allowed in the new period');
select lst.ok(leave_selection.save_results(:bay, '{"awards":[]}'), 'Sort and assign for the new period');
select lst.ok(leave_selection.set_setting(:bay, 'published', true), 'the new period''s results posted');
select lst.ok((leave_selection.admin_state(:bay) #>> '{settings,finalized}')::boolean and (leave_selection.admin_state(:bay) #>> '{settings,published}')::boolean,
              'posting the new period''s results makes them final');
select lst.ok(lst.err($q$select leave_selection.save_results(lst.bay(), '{"awards":[]}')$q$) like 'Results are posted and final%', 'the new period is final');
select lst.ok(leave_selection.set_period(:bay, make_date(lst.y(), 1, 1)::text, make_date(lst.y(), 12, 31)::text), 'back to the test year (exactly its dates)');
select lst.ok((leave_selection.admin_state(:bay) #>> '{settings,finalized}')::boolean
              and lst.err($q$select leave_selection.save_results(lst.bay(), '{"awards":[]}')$q$) like 'Results are posted and final%', 'the test year is still final');

-- ---------------------------------------------------------------- 19. every change audited; history append-only; the 5-a-day invariant
select lst.as_owner();
select lst.ok((select array_agg(a order by a collate "C") from (select distinct action as a from leave_selection.audit_logs where department_id = :bay) x)
              @> array['award_added', 'award_removed', 'deadline_notice_sent', 'deadline_notice_started', 'deadline_set', 'open_day_awarded',
                       'open_slot_round_saved', 'reselection_submitted', 'results_finalized', 'shift_change_dismissed', 'shift_change_release_approved'],
              'every new action is audited');
select lst.ok((select count(*) from leave_selection.audit_logs where action = 'award_added')
              = (select count(*) from leave_selection.awards where source = 'manual')
              and (select count(*) from leave_selection.audit_logs where action = 'open_day_awarded')
              = (select count(*) from leave_selection.awards where source = 'open_day')
              and (select count(*) from leave_selection.audit_logs where action = 'award_removed') = 2
              and (select count(*) from leave_selection.audit_logs where action = 'open_slot_round_saved') = 2
              and (select count(*) from leave_selection.audit_logs where action = 'shift_change_release_approved') = 4, 'one audit row per award, removal, round and release');
select lst.ok(lst.err('update leave_selection.shift_changes set note = ''x''') like 'The Leave Selection history cannot be changed%'
              and lst.err('delete from leave_selection.rounds') like 'The Leave Selection history cannot be changed%'
              and lst.err('delete from leave_selection.finalisations') like 'The Leave Selection history cannot be changed%'
              and lst.err('update leave_selection.reselections set sv = ''[]''') like 'The Leave Selection history cannot be changed%'
              and lst.err('delete from leave_selection.deadline_notices') like 'The Leave Selection history cannot be changed%'
              and lst.err('delete from leave_selection.deadline_notice_results') like 'The Leave Selection history cannot be changed%'
              and lst.err('update leave_selection.awards set status = ''awarded'', status_at = null where status <> ''awarded''') like 'The Leave Selection history cannot be changed%',
              'decisions, rounds, finalisations, reselections and notices are append-only; a released award never comes back');
select lst.ok(not exists (select 1 from leave_selection.awards a
                           where a.status = 'awarded' and not a.over_cap
                           group by a.department_id, a.day
                          having count(*) + coalesce((select b.slots from leave_selection.blocked_days b where b.department_id = a.department_id and b.day = a.day), 0) > 5),
              'invariant: no calendar day has more than 5 on leave, blocked slots counted, whatever the period');
select lst.ok(not exists (select 1 from leave_selection.awards a where a.status = 'awarded'
                           group by a.department_id, a.firefighter_id, a.day having count(*) > 1), 'invariant: one live award per member and calendar day, whatever the period');
select lst.ok(not exists (select 1 from leave_selection.awards a where a.over_cap and not exists (
                            select 1 from leave_selection.shift_changes sc where sc.department_id = a.department_id and sc.firefighter_id = a.firefighter_id
                               and sc.decision = 'approved' and sc.period_start = a.period_start)), 'invariant: over the cap only with an approved shift change');
reset role;
drop schema lst cascade;
do $$ begin raise notice 'Σ awards and changes: module managers, deadline (time zone) and notice, final awards copied once, 5 a day with blocked slots (and a real race), open days first come first served, shift-change release and battalion by day, reselection (SV taken), open-slot rounds (reselections, then late), over-the-cap only after an approved change and never shown to members, removal with reason, tenant isolation, privileges, audit — all pass'; end $$;
