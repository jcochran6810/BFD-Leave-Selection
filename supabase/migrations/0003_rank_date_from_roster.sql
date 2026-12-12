-- 0003 — Hire date and rank date come from the Station Insight roster row
-- (owner's instruction, 2026-12-12: "the Station Insight roster should be the
-- source of truth that the map testing, leave selection and other modules pull from").
--
-- Station Insight migration 0404_roster_owns_hire_and_rank_dates adds
-- public.firefighters.rank_date: ONE date per member, the date they took their
-- current rank (the original site's "Rank Date", staffing's "In rank since").
-- From 0404 on, public.firefighters holds BOTH dates and
-- public.member_staffing_profiles.hire_date / .rank_effective_date are mirrors
-- that Station Insight keeps equal to the roster. Managers set the rank date on
-- the member's roster page (/gear-officer/firefighters/<id>/edit).
--
-- What changes: leave_selection_private.roster() reads
--   hire date  = public.firefighters.hire_date   (was: roster, else staffing profile)
--   rank date  = public.firefighters.rank_date   (was: staffing profile rank_effective_date)
-- and no longer reads public.member_staffing_profiles at all. Everything else is as
-- 0001 wrote it: a blank rank date still counts from the hire date (the original
-- site's rule) and is flagged rank_date_from_hire; same problems, same columns.
-- After 0404 the old and new readings give the same dates (the mirrors are equal),
-- so no member's leave order moves because of this file.
--
-- ADDITIVE ONLY. One function body is replaced (create or replace): same name,
-- argument, result columns, owner, grants, security definer and empty
-- search_path, all checked below. No table, row or grant of Station Insight's is
-- touched; nothing in public is written.
--
-- ORDER: apply Station Insight's 0404 first. Without public.firefighters.rank_date
-- this file stops at its first statement and changes nothing.

-- ---------------------------------------------------------------------- pre-condition
do $pre$
begin
  if not exists (select 1 from pg_attribute a
                  where a.attrelid = 'public.firefighters'::regclass and a.attname = 'rank_date'
                    and a.atttypid = 'date'::regtype and a.attnum > 0 and not a.attisdropped) then
    raise exception '0003: public.firefighters has no rank_date date column yet. Apply Station Insight migration 0404_roster_owns_hire_and_rank_dates first; nothing was changed.';
  end if;
end $pre$;

-- ---------------------------------------------------------------------- the roster (live)

-- Every active member of the department's Station Insight roster, as the leave
-- rules need them, with what (if anything) keeps them off the leave roster.
-- Hire date and rank date: the roster row's own (Station Insight 0404). A blank
-- rank date counts from the hire date (the original site's rule for a blank Rank Date).
create or replace function leave_selection_private.roster(p_department uuid)
returns table (firefighter_id uuid, user_id uuid, badge text, first_name text, last_name text, battalion text,
               rank text, hire_date date, rank_date date, rank_date_from_hire boolean, station_id uuid,
               station_name text, problems text[])
language sql stable security definer set search_path = '' as $$
  with r as (
    select f.id, f.profile_id, leave_selection_private.badge4(f.badge_number) as b4, nullif(btrim(f.badge_number), '') as raw_badge,
           btrim(coalesce(f.first_name, '')) as first_name, btrim(coalesce(f.last_name, '')) as last_name,
           leave_selection_private.battalion_of(f.shift) as batt, btrim(coalesce(f.rank, '')) as rank,
           f.hire_date as hire, f.rank_date as rdate,
           f.station_id, s.name as station_name
      from public.firefighters f
      left join public.stations s on s.id = f.station_id
     where f.department_id = p_department and f.active and f.deleted_at is null
  ), dup as (
    select b4 from r where b4 is not null group by b4 having count(*) > 1
  )
  select r.id, r.profile_id, r.b4, r.first_name, r.last_name, r.batt, r.rank, r.hire,
         coalesce(r.rdate, r.hire), r.rdate is null, r.station_id, r.station_name,
         array_remove(array[
           case when r.raw_badge is null then 'no badge number'
                when r.b4 is null then 'badge number "' || left(r.raw_badge, 20) || '" is not a number of up to 4 digits' end,
           case when r.b4 in (select b4 from dup) then 'badge number ' || r.b4 || ' is used by more than one member' end,
           case when r.batt is null then 'no shift (A, B or C)' end,
           case when r.hire is null then 'no hire date' end,
           case when r.last_name = '' then 'no last name' end
         ], null)
    from r
$$;

-- create or replace keeps the owner and the grants 0001 gave it; say it again anyway:
-- a private helper, never callable through the Data API.
revoke execute on function leave_selection_private.roster(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------- post-conditions
do $post$
declare
  v_roster oid := 'leave_selection_private.roster(uuid)'::regprocedure;
  v_sibling oid := 'leave_selection_private.admin_basis(uuid)'::regprocedure;   -- from 0001, untouched
begin
  -- the same function as 0001's, apart from where the two dates come from
  if pg_get_function_identity_arguments(v_roster) <> 'p_department uuid'
     or pg_get_function_result(v_roster) <> 'TABLE(firefighter_id uuid, user_id uuid, badge text, first_name text, last_name text, '
        'battalion text, rank text, hire_date date, rank_date date, rank_date_from_hire boolean, station_id uuid, '
        'station_name text, problems text[])' then
    raise exception '0003: roster() no longer has 0001''s argument and result columns';
  end if;
  if not exists (select 1 from pg_proc p join pg_language l on l.oid = p.prolang
                  where p.oid = v_roster and p.prosecdef and p.provolatile = 's' and l.lanname = 'sql'
                    and p.proconfig = array['search_path=""']) then
    raise exception '0003: roster() must stay a stable SQL security definer function with an empty search_path';
  end if;
  if (select p.proowner from pg_proc p where p.oid = v_roster) <> (select p.proowner from pg_proc p where p.oid = v_sibling)
     or (select p.proacl from pg_proc p where p.oid = v_roster) is distinct from (select p.proacl from pg_proc p where p.oid = v_sibling) then
    raise exception '0003: roster() must keep the owner and grants of the other 0001 private functions';
  end if;
  if not has_column_privilege((select p.proowner from pg_proc p where p.oid = v_roster), 'public.firefighters', 'rank_date', 'select') then
    raise exception '0003: the owner of roster() cannot read public.firefighters.rank_date';
  end if;
  if (select p.prosrc from pg_proc p where p.oid = v_roster) like '%member_staffing_profiles%'
     or (select p.prosrc from pg_proc p where p.oid = v_roster) not like '%f.rank_date as rdate%' then
    raise exception '0003: roster() must read the rank date from the roster row only';
  end if;

  -- 0001's rules still hold for every Leave Selection function
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname in ('leave_selection', 'leave_selection_private') and p.prosecdef
                and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')) then
    raise exception '0003: a definer function has no pinned search_path';
  end if;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname in ('leave_selection', 'leave_selection_private') and has_function_privilege('anon', p.oid, 'execute')) then
    raise exception '0003: anon can call a Leave Selection function';
  end if;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'leave_selection_private' and has_function_privilege('authenticated', p.oid, 'execute')) then
    raise exception '0003: a private function is callable by signed-in users';
  end if;
  if (select array_agg(p.proname::text order by p.proname) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'leave_selection' and has_function_privilege('authenticated', p.oid, 'execute'))
     is distinct from array['admin_state', 'block_days', 'clear_selections', 'info', 'load_member', 'lookup', 'me', 'my_departments',
                            'results', 'save_results', 'second_factor_needed', 'set_period', 'set_setting', 'submit', 'unblock_day'] then
    raise exception '0003: the functions signed-in users may call are not the reviewed list';
  end if;

  -- read-only check against the live roster: for every department Leave Selection
  -- serves, each active member's dates are exactly the roster row's
  if exists (select 1
               from leave_selection.allowed_departments a
               cross join lateral leave_selection_private.roster(a.department_id) r
               join public.firefighters f on f.id = r.firefighter_id
              where r.hire_date is distinct from f.hire_date
                 or r.rank_date is distinct from coalesce(f.rank_date, f.hire_date)
                 or r.rank_date_from_hire is distinct from (f.rank_date is null)) then
    raise exception '0003: roster() dates differ from the Station Insight roster rows';
  end if;
  if (select count(*) from leave_selection.allowed_departments a cross join lateral leave_selection_private.roster(a.department_id) r)
     <> (select count(*) from leave_selection.allowed_departments a join public.firefighters f on f.department_id = a.department_id
          where f.active and f.deleted_at is null) then
    raise exception '0003: roster() does not list every active roster member exactly once';
  end if;
end $post$;

insert into leave_selection.schema_migrations (version) values ('0003_rank_date_from_roster');
