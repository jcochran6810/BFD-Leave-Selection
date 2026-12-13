-- LOCAL ONLY. A made-up Baytown roster for trying the site on a laptop with
-- scripts/local-standin.mjs. Never applied to a real project; every name is invented.
-- Sign in with department code baytownfd, the identifier below, password "demo".
--   bc-a      Battalion Chief, South Command, A   (administrator)
--   cap-sc-b  Captain, South Command, B           (administrator)
--   eng-1c    Engineer, C, Station Insight manager given Leave Selection (administrator; v2 "module manager")
--   ff-1 …    Firefighters, Engineers, Captains   (members; ff-6 has no email on the roster)
insert into public.department_modules (department_id, module) values ('11111111-1111-1111-1111-111111111111', 'leave_selection');

with people(n, ident, first, last, badge, rank, shift, station, hired) as (values
  (1,  'bc-a',     'Avery',   'Stone',    '1101', 'Battalion Chief', 'A', 1, date '2001-03-01'),
  (2,  'bc-b',     'Blair',   'Hollis',   '1102', 'Battalion Chief', 'B', 1, date '2002-04-15'),
  (3,  'bc-c',     'Cam',     'Ortega',   '1103', 'Battalion Chief', 'C', 1, date '2003-06-20'),
  (4,  'cap-sc-a', 'Dana',    'Whitfield','1201', 'Captain',         'A', 1, date '2006-02-01'),
  (5,  'cap-sc-b', 'Ellis',   'Navarro',  '1202', 'Captain',         'B', 1, date '2007-08-12'),
  (6,  'cap-sc-c', 'Frankie', 'Lowe',     '1203', 'Captain',         'C', 1, date '2008-01-07'),
  (7,  'ac',       'Gale',    'Mercer',   '1001', 'Assistant Chief', null, 3, date '1998-09-09'),
  (8,  'cap-1a',   'Harley',  'Quinn',    '2201', 'Captain',         'A', 2, date '2009-03-03'),
  (9,  'cap-1b',   'Indigo',  'Park',     '2202', 'Captain',         'B', 2, date '2010-05-05'),
  (10, 'eng-1a',   'Jules',   'Ramsey',   '3301', 'Engineer',        'A', 2, date '2012-10-10'),
  (11, 'eng-1b',   'Kendall', 'Sato',     '3302', 'Engineer',        'B', 2, date '2013-11-11'),
  (12, 'eng-1c',   'Logan',   'Tate',     '3303', 'Engineer',        'C', 2, date '2014-12-12'),
  (13, 'ff-1',     'Morgan',  'Underwood','4401', 'Firefighter',     'A', 2, date '2016-01-15'),
  (14, 'ff-2',     'Noel',    'Vance',    '4402', 'Firefighter',     'A', 2, date '2018-02-20'),
  (15, 'ff-3',     'Oakley',  'Wynn',     '4403', 'Firefighter',     'B', 2, date '2019-03-25'),
  (16, 'ff-4',     'Parker',  'Young',    '4404', 'Firefighter',     'B', 2, date '2020-04-30'),
  (17, 'ff-5',     'Quinn',   'Zeller',   '4405', 'Firefighter',     'C', 2, date '2021-05-05'),
  (18, 'ff-6',     'Riley',   'Abbott',   '4406', 'Firefighter',     'C', 2, date '2022-06-10'),
  (19, 'ff-7',     'Sage',    'Bishop',   '4407', 'Firefighter',     'A', 2, date '2023-07-15'),
  (20, 'ff-8',     'Taylor',  'Corbin',   null,   'Firefighter',     'B', 2, date '2024-08-20')   -- no badge: shown to admins as a roster issue
), users as (
  insert into auth.users (id, email)
  select ('d0000000-0000-0000-0000-0000000000' || lpad(n::text, 2, '0'))::uuid, ident || '@baytown.example.test' from people
  returning id
), members as (
  insert into public.department_members (department_id, user_id, role)
  select '11111111-1111-1111-1111-111111111111', ('d0000000-0000-0000-0000-0000000000' || lpad(n::text, 2, '0'))::uuid, 'member' from people
  returning id
)
insert into public.firefighters (id, department_id, identifier, first_name, last_name, badge_number, rank, shift, station_id, profile_id, hire_date, email)
select ('e0000000-0000-0000-0000-0000000000' || lpad(n::text, 2, '0'))::uuid, '11111111-1111-1111-1111-111111111111', ident, first, last, badge, rank, shift,
       ('51000000-0000-0000-0000-00000000000' || station)::uuid, ('d0000000-0000-0000-0000-0000000000' || lpad(n::text, 2, '0'))::uuid, hired,
       ident || '@baytown.example.test'
  from people;

-- Rank dates live on the roster row (Station Insight 0404); the staffing profile holds
-- Station Insight's mirror of both dates.
update public.firefighters f set rank_date = v.rank_date
  from (values ('e0000000-0000-0000-0000-000000000008'::uuid, date '2015-06-01'),
               ('e0000000-0000-0000-0000-000000000010'::uuid, date '2017-03-01')) v(id, rank_date)
 where f.id = v.id;
insert into public.member_staffing_profiles (department_id, firefighter_id, rank_effective_date, hire_date)
select f.department_id, f.id, f.rank_date, f.hire_date from public.firefighters f
 where f.id in ('e0000000-0000-0000-0000-000000000008', 'e0000000-0000-0000-0000-000000000010');

-- Leave Selection v2 (0004). A Station Insight manager whose module access includes Leave
-- Selection administers it (V8); and one member with no email on the roster, so "Send deadline
-- notification" has someone it cannot email (the local stand-in never sends email).
update public.department_members set role = 'manager', module_access = '{leave_selection}'
 where user_id = 'd0000000-0000-0000-0000-000000000012';
update public.firefighters set email = null where id = 'e0000000-0000-0000-0000-000000000018';
