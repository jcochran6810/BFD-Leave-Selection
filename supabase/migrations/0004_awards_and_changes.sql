-- 0004 — Leave Selection v2: final awards, a selection deadline and its notice,
-- the open-slot round (late requests and reselections after a shift change),
-- shift-change release, open days, awards added or removed by hand, and special
-- instances over the 5 allowed slots (owner, 2026-12-12; design DESIGN-leave-v2 V1–V8).
--
-- In plain words:
--   * Posting results the FIRST time for a period makes them final: the awards are
--     copied into a ledger (leave_selection.awards) and Sort and assign / Clear
--     selections refuse from then on. Hiding and showing results stays a toggle.
--   * Each award in the ledger is kept forever; it is only ever marked released
--     (after an approved shift change) or removed (by an administrator, with a reason).
--   * At most 5 members are on leave on a day, counting the slots an administrator
--     blocked. Every insert checks it under the department's lock (the same lock as
--     submit and save_results), in the functions and again in a trigger.
--   * A deadline (department time zone) freezes saved selections once it has passed;
--     a member who has none can still submit, and that request is LATE: it goes to the
--     open-slot round after the on-time draw, never bumping anyone.
--   * A member moved to another shift keeps their awards until an administrator approves
--     the release with an effective date; the days on the old shift from that date on
--     become open. The member then selects again (same form rules) for the open-slot round.
--   * Open days: first come, first served, inside the 5-per-day limit and blocked days.
--   * Over the 5 allowed slots: only for a member with an approved shift change this
--     period, only by an administrator, labelled for administrators and never shown as
--     such to members.
--   * Station Insight module managers for Leave Selection (department_members role
--     'manager' with 'leave_selection' in module_access, as Station Insight's own
--     can_write_module reads it) also administer.
--   * No email is ever sent from here. deadline_notice_recipients / record_deadline_notice
--     are called by Station Insight when an administrator clicks "Send deadline notification".
--
-- ADDITIVE. New tables and functions; three columns added to leave_selection.settings and
-- one to leave_selection.results. Existing doors are replaced with create or replace:
-- same names, arguments, results, owner, grants, security definer and empty search_path
-- (checked below). Nothing in public is written. Reads of Station Insight: public.departments
-- (timezone), public.department_members (role, module_access), public.firefighters (email,
-- shift), as before by id; and Station Insight's own rule for an address a mail server can
-- take, public.is_deliverable_email (Station Insight 0302), to count "no email" as it does.

-- ---------------------------------------------------------------------- pre-conditions
do $pre$
begin
  if not exists (select 1 from leave_selection.schema_migrations where version = '0003_rank_date_from_roster') then
    raise exception '0004: apply 0003_rank_date_from_roster first; nothing was changed.';
  end if;
  if not exists (select 1 from pg_attribute a
                  where a.attrelid = 'public.departments'::regclass and a.attname = 'timezone'
                    and a.atttypid = 'text'::regtype and a.attnum > 0 and not a.attisdropped) then
    raise exception '0004: public.departments has no timezone text column (Station Insight keeps each department''s time zone there); nothing was changed.';
  end if;
  if not exists (select 1 from pg_attribute a
                  where a.attrelid = 'public.department_members'::regclass and a.attname = 'module_access'
                    and a.attnum > 0 and not a.attisdropped) then
    raise exception '0004: public.department_members has no module_access column; nothing was changed.';
  end if;
  if to_regprocedure('public.is_deliverable_email(text)') is null then
    raise exception '0004: public.is_deliverable_email(text) is missing (Station Insight 0302 keeps the email address rule there); nothing was changed.';
  end if;
end $pre$;

-- ====================================================================== tables

-- V2: the selection deadline (a date in the department's time zone) and how many days
-- before it the reminder is suggested. V1: when the current period's results became final
-- (a copy of leave_selection.finalisations for the current period, kept for reading).
alter table leave_selection.settings
  add column deadline date,
  add column reminder_days int not null default 7 check (reminder_days between 1 and 60),
  add column finalized_at timestamptz;

-- Who was in the draw: the members whose selections were on time when Sort and assign was saved.
alter table leave_selection.results add column draw_members uuid[];

-- One row per department and period, written once, when results are first posted.
create table leave_selection.finalisations (
  department_id uuid not null,
  period_start date not null,
  period_end date not null,
  finalized_at timestamptz not null default now(),
  finalized_by uuid,
  awards int not null,
  draw_members uuid[] not null default '{}',
  primary key (department_id, period_start, period_end)
);

-- V1: the awards ledger. History is never deleted: an award is awarded, then possibly
-- released (shift change) or removed (by an administrator); nothing else ever changes.
create table leave_selection.awards (
  id bigint generated always as identity primary key,
  department_id uuid not null,
  period_start date not null,
  period_end date not null,
  firefighter_id uuid not null,
  day date not null,
  code text not null check (code in ('SV', 'V', 'H')),
  source text not null check (source in ('draw', 'late', 'reassign', 'open_day', 'manual')),
  sv_choice int check (sv_choice between 1 and 9),
  battalion text not null check (battalion in ('A', 'B', 'C')),    -- the battalion whose duty day it is
  over_cap boolean not null default false,
  status text not null default 'awarded' check (status in ('awarded', 'released', 'removed')),
  note text not null default '' check (length(note) <= 300),
  round_id bigint,
  shift_change_id bigint,
  created_at timestamptz not null default now(),
  created_by uuid,
  status_at timestamptz,
  status_by uuid,
  status_reason text check (length(status_reason) <= 300),
  check (day between period_start and period_end),
  check ((status = 'awarded') = (status_at is null)),
  check (not over_cap or source = 'manual')
);
-- One live award per member and calendar day, whatever the period (set_period refuses dates that
-- overlap a posted period; this holds even if that were ever bypassed).
create unique index awards_one_live on leave_selection.awards (department_id, firefighter_id, day) where status = 'awarded';
create index awards_by_day on leave_selection.awards (department_id, day) where status = 'awarded';
create index awards_by_member on leave_selection.awards (department_id, firefighter_id);

-- V5: an administrator's decision on a member whose awards sit on a battalion they no
-- longer work: approved (with an effective date; award_ids = the awards released) or
-- dismissed (award_ids = the awards reviewed and kept).
create table leave_selection.shift_changes (
  id bigint generated always as identity primary key,
  department_id uuid not null,
  period_start date not null,
  period_end date not null,
  firefighter_id uuid not null,
  from_battalion text not null check (from_battalion in ('A', 'B', 'C')),
  to_battalion text check (to_battalion in ('A', 'B', 'C')),      -- null: the new shift is not A, B or C
  to_shift text not null default '' check (length(to_shift) <= 80),
  decision text not null check (decision in ('approved', 'dismissed')),
  effective_date date,
  award_ids bigint[] not null default '{}',
  note text not null default '' check (length(note) <= 300),
  decided_at timestamptz not null default now(),
  decided_by uuid,
  check ((decision = 'approved') = (effective_date is not null))
);
create index shift_changes_member on leave_selection.shift_changes (department_id, firefighter_id, id);

-- V5 (owner C): a member's new selection after an approved release. Every version is
-- kept; the latest one for a shift change is the one the open-slot round uses.
create table leave_selection.reselections (
  id bigint generated always as identity primary key,
  department_id uuid not null,
  shift_change_id bigint not null references leave_selection.shift_changes (id),
  firefighter_id uuid not null,
  sv jsonb not null default '[]',
  pto jsonb not null default '[]',
  sv_declined boolean not null default false,
  sv_fewer boolean not null default false,
  submitted_at timestamptz not null default now(),
  submitted_by uuid not null
);
create index reselections_change on leave_selection.reselections (shift_change_id, id);

-- V4: one open-slot round (reassign = reselections, late = late requests), its
-- processed requests and what could not be awarded.
create table leave_selection.rounds (
  id bigint generated always as identity primary key,
  department_id uuid not null,
  period_start date not null,
  period_end date not null,
  kind text not null check (kind in ('reassign', 'late')),
  members uuid[] not null default '{}',
  shift_change_ids bigint[] not null default '{}',
  reselection_ids bigint[] not null default '{}',
  awards int not null default 0,
  review jsonb not null default '[]',      -- [{ff, reason, choices}]
  denied jsonb not null default '[]',      -- [{ff, date, code, reason}]
  saved_at timestamptz not null default now(),
  saved_by uuid
);
create index rounds_department on leave_selection.rounds (department_id, period_start, period_end, kind);

-- V3: each "Send deadline notification": who it was prepared for (no addresses kept),
-- then what Station Insight reports per member.
create table leave_selection.deadline_notices (
  id bigint generated always as identity primary key,
  department_id uuid not null,
  period_start date not null,
  period_end date not null,
  deadline date not null,
  recipients uuid[] not null,
  no_email int not null default 0,
  started_at timestamptz not null default now(),
  started_by uuid
);
create index deadline_notices_department on leave_selection.deadline_notices (department_id, started_at desc);
create table leave_selection.deadline_notice_results (
  notice_id bigint not null references leave_selection.deadline_notices (id),
  firefighter_id uuid not null,
  status text not null check (status in ('sent', 'failed', 'no_email')),
  recorded_at timestamptz not null default now(),
  recorded_by uuid,
  primary key (notice_id, firefighter_id)
);

-- ====================================================================== helpers (private)

-- One writer at a time per department: the same lock submit and save_results take.
create function leave_selection_private.lock_department(p_department uuid) returns void
language sql volatile set search_path = '' as $$
  select pg_advisory_xact_lock(hashtextextended('leave_selection:' || p_department::text, 0))
$$;

create function leave_selection_private.iso_ts(p timestamptz) returns text
language sql stable set search_path = '' as $$
  select to_char(p at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
$$;

-- A note or reason as typed: without the blank space around it (spaces, tabs, line breaks),
-- at most 300 characters. Blank space alone is no note, so a required reason refuses it.
create function leave_selection_private.note_text(p text) returns text
language sql immutable set search_path = '' as $$
  select left(regexp_replace(coalesce(p, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g'), 300)
$$;

-- The department's time zone (Station Insight's departments.timezone); Central if unreadable.
create function leave_selection_private.dept_tz(p_department uuid) returns text
language plpgsql stable security definer set search_path = '' as $$
declare v text;
begin
  select d.timezone into v from public.departments d where d.id = p_department;
  begin
    perform now() at time zone coalesce(v, 'America/Chicago');
  exception when others then
    v := null;
  end;
  return coalesce(v, 'America/Chicago');
end;
$$;

create function leave_selection_private.today_in(p_department uuid) returns date
language sql stable security definer set search_path = '' as $$
  select (now() at time zone leave_selection_private.dept_tz(p_department))::date
$$;

-- The end of the deadline day (midnight after it, department time zone), or NULL when no
-- deadline is set. A selection saved at or after this moment is late; read each time, so
-- moving the deadline relabels.
create function leave_selection_private.late_after(p_department uuid) returns timestamptz
language sql stable security definer set search_path = '' as $$
  select ((st.deadline + 1)::timestamp at time zone leave_selection_private.dept_tz(p_department))
    from leave_selection_private.settings_of(p_department) st
$$;

-- The current period's finalisation, if results were posted for it.
create function leave_selection_private.final_of(p_department uuid) returns leave_selection.finalisations
language sql stable security definer set search_path = '' as $$
  select f.* from leave_selection.finalisations f, leave_selection_private.settings_of(p_department) st
   where f.department_id = p_department and f.period_start = st.period_start and f.period_end = st.period_end
$$;

-- The battalion a member works on a day (V5): before an approved shift change takes
-- effect, the battalion they changed from; otherwise their current roster battalion.
create function leave_selection_private.battalion_on(p_department uuid, p_firefighter uuid, p_day date) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select sc.from_battalion from leave_selection.shift_changes sc
      where sc.department_id = p_department and sc.firefighter_id = p_firefighter
        and sc.decision = 'approved' and sc.effective_date > p_day
      order by sc.effective_date, sc.id limit 1),
    (select leave_selection_private.battalion_of(f.shift) from public.firefighters f
      where f.id = p_firefighter and f.department_id = p_department and f.active and f.deleted_at is null))
$$;

-- Slots used on a day in the current period: live awards that are not over the cap.
create function leave_selection_private.used_on(p_department uuid, p_day date) returns int
language sql stable security definer set search_path = '' as $$
  select count(*)::int from leave_selection.awards a, leave_selection_private.settings_of(p_department) st
   where a.department_id = p_department and a.period_start = st.period_start and a.period_end = st.period_end
     and a.day = p_day and a.status = 'awarded' and not a.over_cap
$$;

create function leave_selection_private.blocked_on(p_department uuid, p_day date) returns int
language sql stable security definer set search_path = '' as $$
  select coalesce((select b.slots from leave_selection.blocked_days b where b.department_id = p_department and b.day = p_day), 0)
$$;

-- Why a member cannot be given leave on a day, or NULL: in the period, their duty day
-- (battalion_on), not blocked, no leave of theirs already that day, and a slot open
-- (unless p_over_cap). p_self words it for the member.
create function leave_selection_private.award_problem(p_department uuid, p_firefighter uuid, p_day date, p_over_cap boolean, p_self boolean)
returns text language plpgsql stable security definer set search_path = '' as $$
declare
  st leave_selection.settings := leave_selection_private.settings_of(p_department);
  v_batt text;
  v_on text;
  v_used int;
  v_blocked int;
  v_note text;
begin
  if p_day is null then return 'Enter a valid date.'; end if;
  if p_day < st.period_start or p_day > st.period_end then
    return format('%s is outside the selection period (%s – %s).', leave_selection_private.fmt(p_day),
                  leave_selection_private.fmt_short(st.period_start), leave_selection_private.fmt_short(st.period_end));
  end if;
  v_batt := leave_selection_private.battalion_on(p_department, p_firefighter, p_day);
  v_on := leave_selection_private.batt_on(p_day);
  if v_batt is null then
    return format('%s: %s not on an A, B or C shift that day.', leave_selection_private.fmt(p_day),
                  case when p_self then 'you are' else 'this member is' end);
  end if;
  if v_batt <> v_on then
    return format('%s is %s %s-Battalion day, not %s-Battalion.', leave_selection_private.fmt(p_day),
                  case when v_on = 'A' then 'an' else 'a' end, v_on, v_batt);
  end if;
  v_blocked := leave_selection_private.blocked_on(p_department, p_day);
  if v_blocked >= 5 then
    select b.note into v_note from leave_selection.blocked_days b where b.department_id = p_department and b.day = p_day;
    return format('%s is blocked: no leave is available that day%s.', leave_selection_private.fmt(p_day),
                  case when coalesce(v_note, '') <> '' then ' (' || v_note || ')' else '' end);
  end if;
  if exists (select 1 from leave_selection.awards a
              where a.department_id = p_department and a.period_start = st.period_start and a.period_end = st.period_end
                and a.firefighter_id = p_firefighter and a.day = p_day and a.status = 'awarded') then
    return case when p_self then format('You already have leave on %s.', leave_selection_private.fmt(p_day))
                else format('This member already has leave on %s.', leave_selection_private.fmt(p_day)) end;
  end if;
  v_used := leave_selection_private.used_on(p_department, p_day);
  if not coalesce(p_over_cap, false) and v_used + v_blocked >= 5 then
    return format('%s is full (%s on leave%s).', leave_selection_private.fmt(p_day), v_used,
                  case when v_blocked > 0 then format('; %s slot(s) blocked', v_blocked) else '' end);
  end if;
  return null;
end;
$$;

-- Live awards on a battalion the member does not work that day (V5) and not kept by a
-- dismissal for the shift they are on now: the "Shift changes" list.
create function leave_selection_private.flagged(p_department uuid)
returns table (award_id bigint, firefighter_id uuid, day date, battalion text)
language sql stable security definer set search_path = '' as $$
  select a.id, a.firefighter_id, a.day, a.battalion
    from leave_selection.awards a, leave_selection_private.settings_of(p_department) st
   where a.department_id = p_department and a.period_start = st.period_start and a.period_end = st.period_end
     and a.status = 'awarded'
     and a.battalion is distinct from leave_selection_private.battalion_on(p_department, a.firefighter_id, a.day)
     and not exists (select 1 from leave_selection.shift_changes sc
                      where sc.department_id = p_department and sc.firefighter_id = a.firefighter_id
                        and sc.decision = 'dismissed' and a.id = any (sc.award_ids)
                        and sc.to_battalion is not distinct from (
                          select leave_selection_private.battalion_of(f.shift) from public.firefighters f
                           where f.id = a.firefighter_id and f.department_id = p_department and f.active and f.deleted_at is null))
$$;

-- The member's latest approved shift change this period, when it opens a new selection:
-- the new shift is A, B or C and is still the member's roster shift, and no open-slot
-- round has processed a reselection for it yet.
create function leave_selection_private.open_change(p_department uuid, p_firefighter uuid)
returns setof leave_selection.shift_changes
language sql stable security definer set search_path = '' as $$
  select sc.* from leave_selection.shift_changes sc, leave_selection_private.settings_of(p_department) st
   where sc.department_id = p_department and sc.firefighter_id = p_firefighter and sc.decision = 'approved'
     and sc.period_start = st.period_start and sc.period_end = st.period_end
     and sc.id = (select max(x.id) from leave_selection.shift_changes x
                   where x.department_id = p_department and x.firefighter_id = p_firefighter and x.decision = 'approved'
                     and x.period_start = st.period_start and x.period_end = st.period_end)
     and sc.to_battalion is not null
     and sc.to_battalion = (select leave_selection_private.battalion_of(f.shift) from public.firefighters f
                             where f.id = p_firefighter and f.department_id = p_department and f.active and f.deleted_at is null)
     and not exists (select 1 from leave_selection.rounds r where r.department_id = p_department and sc.id = any (r.shift_change_ids))
$$;

-- Owner C: SV counts as taken when the member holds a live SV award before the effective date.
create function leave_selection_private.sv_taken(p_department uuid, p_firefighter uuid, p_effective date) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from leave_selection.awards a, leave_selection_private.settings_of(p_department) st
                  where a.department_id = p_department and a.period_start = st.period_start and a.period_end = st.period_end
                    and a.firefighter_id = p_firefighter and a.status = 'awarded' and a.code = 'SV' and a.day < p_effective)
$$;

create function leave_selection_private.has_approved_change(p_department uuid, p_firefighter uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from leave_selection.shift_changes sc, leave_selection_private.settings_of(p_department) st
                  where sc.department_id = p_department and sc.firefighter_id = p_firefighter and sc.decision = 'approved'
                    and sc.period_start = st.period_start and sc.period_end = st.period_end)
$$;

-- The requests waiting for an open-slot round (V4), as the administration page lists them
-- and save_round checks them. 'late': after results are posted, selections that were not in
-- the draw and no 'late' round has processed. 'reassign': the latest reselection of each
-- member whose shift change opens one. Members with roster problems wait until fixed.
create function leave_selection_private.pending_requests(p_department uuid, p_kind text)
returns table (request_key text, firefighter_id uuid, badge text, battalion text, hire_date date,
               effective_date date, shift_change_id bigint, reselection_id bigint,
               sv jsonb, pto jsonb, sv_declined boolean, sv_fewer boolean, submitted_at timestamptz,
               sv_taken boolean, late boolean)
language sql stable security definer set search_path = '' as $$
  with st as (select * from leave_selection_private.settings_of(p_department)),
  fin as (select * from leave_selection_private.final_of(p_department) f where f.finalized_at is not null),
  ro as (select * from leave_selection_private.roster(p_department) r where cardinality(r.problems) = 0)
  select ro.badge, s.firefighter_id, ro.badge, ro.battalion, ro.hire_date, null::date, null::bigint, null::bigint,
         s.sv, s.pto, s.sv_declined, s.sv_fewer, s.submitted_at, false,
         coalesce(s.submitted_at >= leave_selection_private.late_after(p_department), false)
    from leave_selection.submissions s
    join ro on ro.firefighter_id = s.firefighter_id
    cross join fin cross join st
   where p_kind = 'late' and s.department_id = p_department
     and not (s.firefighter_id = any (fin.draw_members))
     and not exists (select 1 from leave_selection.rounds rd
                      where rd.department_id = p_department and rd.period_start = st.period_start and rd.period_end = st.period_end
                        and rd.kind = 'late' and s.firefighter_id = any (rd.members))
  union all
  select ro.badge || '#' || rs.id, ro.firefighter_id, ro.badge, ro.battalion, ro.hire_date, sc.effective_date, sc.id, rs.id,
         rs.sv, rs.pto, rs.sv_declined, rs.sv_fewer, rs.submitted_at,
         leave_selection_private.sv_taken(p_department, ro.firefighter_id, sc.effective_date), false
    from ro cross join fin
    cross join lateral leave_selection_private.open_change(p_department, ro.firefighter_id) sc
    cross join lateral (select x.* from leave_selection.reselections x where x.shift_change_id = sc.id order by x.id desc limit 1) rs
   where p_kind = 'reassign'
$$;

-- The ledger in the shape of saved results (rules.js buildCalendar and the original pages):
-- live awards that use a slot, named by current badge; the draw's chief-review and denied
-- lists followed by every open-slot round's. Over-the-cap awards are NOT in it.
create function leave_selection_private.ledger_results_json(p_department uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  with st as (select * from leave_selection_private.settings_of(p_department)),
  b as (select r.firefighter_id, r.badge from leave_selection_private.roster(p_department) r where r.badge is not null),
  draw as (select leave_selection_private.results_json(p_department) as j),
  rd as (select r.* from leave_selection.rounds r, st
          where r.department_id = p_department and r.period_start = st.period_start and r.period_end = st.period_end)
  select jsonb_build_object(
    'awards', coalesce((select jsonb_agg(jsonb_build_object('badge', coalesce(b.badge, ''), 'date', to_char(a.day, 'YYYY-MM-DD'), 'code', a.code,
                                 'source', case when a.code = 'SV' and a.sv_choice is not null then 'SV' else 'PTO' end,
                                 'choice', a.sv_choice, 'origin', a.source) order by a.day, b.badge collate "C")
                          from leave_selection.awards a cross join st left join b on b.firefighter_id = a.firefighter_id
                         where a.department_id = p_department and a.period_start = st.period_start and a.period_end = st.period_end
                           and a.status = 'awarded' and not a.over_cap), '[]'),
    'svReview', coalesce((select draw.j -> 'svReview' from draw), '[]')
                || coalesce((select jsonb_agg((x - 'ff') || jsonb_build_object('badge', coalesce(b.badge, '')) order by rd.id, o)
                               from rd cross join jsonb_array_elements(rd.review) with ordinality x(x, o) left join b on b.firefighter_id::text = x ->> 'ff'), '[]'),
    'ptoDenied', coalesce((select draw.j -> 'ptoDenied' from draw), '[]')
                || coalesce((select jsonb_agg((x - 'ff') || jsonb_build_object('badge', coalesce(b.badge, '')) order by rd.id, o)
                               from rd cross join jsonb_array_elements(rd.denied) with ordinality x(x, o) left join b on b.firefighter_id::text = x ->> 'ff'), '[]'))
$$;

-- What a MEMBER is shown of their own outcomes in ledger results (p_res, the shape above):
-- their chief-review and denied entries, less what has since been put right. A PTO day
-- denied earlier is left out once the member holds a live award that day (an award added
-- by hand, an open day, a later round; over the cap or not, which is never said); a
-- seniority vacation referred to the chief is left out once the member holds live SV.
-- Administrators still see every outcome as it was decided (admin_state, the calendar).
create function leave_selection_private.member_outcomes(p_department uuid, p_firefighter uuid, p_badge text, p_res jsonb) returns jsonb
language sql stable security definer set search_path = '' as $$
  with st as (select * from leave_selection_private.settings_of(p_department)),
  live as (select a.day, a.code from leave_selection.awards a cross join st
            where a.department_id = p_department and a.period_start = st.period_start and a.period_end = st.period_end
              and a.firefighter_id = p_firefighter and a.status = 'awarded')
  select jsonb_build_object(
    'svReview', case when exists (select 1 from live where live.code = 'SV') then '[]'::jsonb
                     else coalesce((select jsonb_agg(x order by o) from jsonb_array_elements(coalesce(p_res -> 'svReview', '[]')) with ordinality x(x, o)
                                     where x ->> 'badge' = p_badge), '[]') end,
    'ptoDenied', coalesce((select jsonb_agg(x order by o) from jsonb_array_elements(coalesce(p_res -> 'ptoDenied', '[]')) with ordinality x(x, o)
                            where x ->> 'badge' = p_badge
                              and not exists (select 1 from live where live.day = leave_selection_private.iso_date(x ->> 'date'))), '[]'))
$$;

-- V1: the first "Post results to members" for the current period. Copies the saved draw
-- into the ledger once, after checking it against the period, one award per member and
-- day, and the 5 slots (blocked slots counted). Called with the department lock held.
create function leave_selection_private.finalize(p_department uuid) returns int
language plpgsql security definer set search_path = '' as $$
declare
  st leave_selection.settings := leave_selection_private.settings_of(p_department);
  res leave_selection.results;
  v_bad record;
  v_n int;
  v_members uuid[];
begin
  select * into res from leave_selection.results where department_id = p_department;
  if not found or st.last_run is null then
    raise exception 'Run Sort and assign before posting results.' using errcode = '22023';
  end if;
  -- The saved draw must be the one for the selections as they stand: a draw saved before
  -- 0004 does not say who was in it, and an on-time selection saved (or changed) after the
  -- draw would otherwise be frozen with nothing awarded and never reach a round. A member
  -- whose roster record has problems was not drawn; once fixed, their selection waits for
  -- the open-slot round like a late one.
  if res.draw_members is null then
    raise exception 'These results were saved before this update. Run Sort and assign again before posting results.' using errcode = '22023';
  end if;
  if exists (select 1 from leave_selection.submissions s
              where s.department_id = p_department
                and (leave_selection_private.late_after(p_department) is null or s.submitted_at < leave_selection_private.late_after(p_department))
                and case when s.firefighter_id = any (res.draw_members) then s.submitted_at > res.saved_at
                         else exists (select 1 from leave_selection_private.roster(p_department) r
                                       where r.firefighter_id = s.firefighter_id and cardinality(r.problems) = 0) end) then
    raise exception 'Selections changed after Sort and assign was last run. Run Sort and assign again before posting results.' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_array_elements(res.awards) x
              where (x ->> 'date')::date < st.period_start or (x ->> 'date')::date > st.period_end) then
    raise exception 'The results are for a different selection period. Run Sort and assign again before posting.' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_array_elements(res.awards) x group by x ->> 'ff', x ->> 'date' having count(*) > 1) then
    raise exception 'The results give a member two awards on the same day. Run Sort and assign again before posting.' using errcode = '22023';
  end if;
  select d, n, leave_selection_private.blocked_on(p_department, d) as blk into v_bad
    from (select (x ->> 'date')::date d, count(*)::int n from jsonb_array_elements(res.awards) x group by 1) c
   where n + leave_selection_private.blocked_on(p_department, d) > 5
   order by d limit 1;
  if found then
    raise exception '%', format('The results put %s members on leave on %s, where %s slot(s) are blocked: more than the 5 allowed. Run Sort and assign again before posting.',
                                v_bad.n, leave_selection_private.fmt(v_bad.d), v_bad.blk) using errcode = '22023';
  end if;
  insert into leave_selection.awards (department_id, period_start, period_end, firefighter_id, day, code, source, sv_choice, battalion, created_by)
  select p_department, st.period_start, st.period_end, (x ->> 'ff')::uuid, (x ->> 'date')::date, x ->> 'code', 'draw',
         case when x ->> 'source' = 'SV' then (x ->> 'choice')::int end,
         leave_selection_private.batt_on((x ->> 'date')::date), leave_selection_private.actor_id()
    from jsonb_array_elements(res.awards) with ordinality x(x, o)
   order by o;
  get diagnostics v_n = row_count;
  v_members := res.draw_members;
  insert into leave_selection.finalisations (department_id, period_start, period_end, finalized_at, finalized_by, awards, draw_members)
  values (p_department, st.period_start, st.period_end, now(), leave_selection_private.actor_id(), v_n, coalesce(v_members, '{}'));
  update leave_selection.settings set finalized_at = now(), updated_at = now() where department_id = p_department;
  perform leave_selection_private.write_audit(p_department, 'results_finalized', 'results', null,
    jsonb_build_object('awards', v_n, 'period_start', st.period_start, 'period_end', st.period_end));
  return v_n;
end;
$$;

-- ====================================================================== the ledger's own guards

-- Only one change is ever made to an award: from awarded to released or removed.
create function leave_selection_private.awards_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.status <> 'awarded' or new.status not in ('released', 'removed') or new.status_at is null
     or (new.id, new.department_id, new.period_start, new.period_end, new.firefighter_id, new.day, new.code, new.source,
         new.sv_choice, new.battalion, new.over_cap, new.note, new.round_id, new.created_at, new.created_by)
        is distinct from
        (old.id, old.department_id, old.period_start, old.period_end, old.firefighter_id, old.day, old.code, old.source,
         old.sv_choice, old.battalion, old.over_cap, old.note, old.round_id, old.created_at, old.created_by) then
    raise exception 'The Leave Selection history cannot be changed or removed.' using errcode = '42501';
  end if;
  return new;
end;
$$;

-- At most 5 on leave a day, blocked slots counted, over-the-cap awards not. Takes the
-- department lock itself, so even a writer that forgot it waits its turn and then counts
-- what the other committed. Counted by calendar day across periods (a backstop: posted
-- periods never overlap, see set_period).
create function leave_selection_private.awards_capacity() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_used int;
  v_blocked int;
begin
  if new.status <> 'awarded' or new.over_cap then return null; end if;
  perform leave_selection_private.lock_department(new.department_id);
  select count(*) into v_used from leave_selection.awards a
   where a.department_id = new.department_id and a.day = new.day and a.status = 'awarded' and not a.over_cap;
  select coalesce(max(b.slots), 0) into v_blocked from leave_selection.blocked_days b
   where b.department_id = new.department_id and b.day = new.day;
  if v_used + v_blocked > 5 then
    raise exception '%', format('%s would have %s members on leave with %s slot(s) blocked: more than the 5 allowed.',
                                leave_selection_private.fmt(new.day), v_used, v_blocked) using errcode = '22023';
  end if;
  return null;
end;
$$;

-- Blocking slots cannot take a day below the leave already awarded on it (any period: blocked
-- days have no period).
create function leave_selection_private.blocked_capacity() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_used int;
begin
  perform leave_selection_private.lock_department(new.department_id);
  select count(*) into v_used from leave_selection.awards a
   where a.department_id = new.department_id and a.day = new.day and a.status = 'awarded' and not a.over_cap;
  if v_used + new.slots > 5 then
    raise exception '%', format('%s already has %s members on leave, so at most %s slot(s) can be blocked that day. Remove an award first.',
                                leave_selection_private.fmt(new.day), v_used, 5 - v_used) using errcode = '22023';
  end if;
  return null;
end;
$$;

create trigger awards_one_change before update on leave_selection.awards
  for each row execute function leave_selection_private.awards_guard();
create trigger awards_never_deleted before delete on leave_selection.awards
  for each row execute function leave_selection_private.refuse_change();
create trigger awards_no_truncate before truncate on leave_selection.awards
  for each statement execute function leave_selection_private.refuse_change();
create trigger awards_five_a_day after insert or update on leave_selection.awards
  for each row execute function leave_selection_private.awards_capacity();
create trigger blocked_days_leave_awarded after insert or update on leave_selection.blocked_days
  for each row execute function leave_selection_private.blocked_capacity();

-- The other new history tables are append-only, even for the owner.
create trigger finalisations_append_only before update or delete on leave_selection.finalisations
  for each row execute function leave_selection_private.refuse_change();
create trigger finalisations_no_truncate before truncate on leave_selection.finalisations
  for each statement execute function leave_selection_private.refuse_change();
create trigger shift_changes_append_only before update or delete on leave_selection.shift_changes
  for each row execute function leave_selection_private.refuse_change();
create trigger shift_changes_no_truncate before truncate on leave_selection.shift_changes
  for each statement execute function leave_selection_private.refuse_change();
create trigger reselections_append_only before update or delete on leave_selection.reselections
  for each row execute function leave_selection_private.refuse_change();
create trigger reselections_no_truncate before truncate on leave_selection.reselections
  for each statement execute function leave_selection_private.refuse_change();
create trigger rounds_append_only before update or delete on leave_selection.rounds
  for each row execute function leave_selection_private.refuse_change();
create trigger rounds_no_truncate before truncate on leave_selection.rounds
  for each statement execute function leave_selection_private.refuse_change();
create trigger deadline_notices_append_only before update or delete on leave_selection.deadline_notices
  for each row execute function leave_selection_private.refuse_change();
create trigger deadline_notices_no_truncate before truncate on leave_selection.deadline_notices
  for each statement execute function leave_selection_private.refuse_change();
create trigger deadline_notice_results_append_only before update or delete on leave_selection.deadline_notice_results
  for each row execute function leave_selection_private.refuse_change();
create trigger deadline_notice_results_no_truncate before truncate on leave_selection.deadline_notice_results
  for each statement execute function leave_selection_private.refuse_change();

-- ====================================================================== who administers (V8)

-- 0001's rules, plus a Station Insight module manager whose modules include Leave
-- Selection (Station Insight's own test: role 'manager' and the module in module_access).
create or replace function leave_selection_private.admin_basis(p_department uuid) returns text
language plpgsql stable security definer set search_path = '' as $$
declare
  v_role text;
  v_basis text;
begin
  if leave_selection_private.actor_id() is null then return null; end if;
  if leave_selection_private.department_tier(p_department) = 'none' then return null; end if;
  v_role := leave_selection_private.membership_role(p_department);
  if v_role is null then return null; end if;            -- not an active member: nothing can help
  if v_role = 'department_admin' then return 'Station Insight department administrator'; end if;
  select coalesce(nullif(f.rank, ''), 'rank') || coalesce(' at ' || s.name, '') into v_basis
    from public.firefighters f
    join leave_selection.admin_rules ar on ar.department_id = f.department_id
     and ar.rank_key = leave_selection_private.norm(f.rank)
     and (ar.station_id is null or ar.station_id = f.station_id)
    left join public.stations s on s.id = ar.station_id
   where f.department_id = p_department and f.profile_id = leave_selection_private.actor_id()
     and f.active and f.deleted_at is null
   limit 1;
  if v_basis is not null then return v_basis; end if;
  if v_role = 'manager' and exists (select 1 from public.department_members m
                                     where m.department_id = p_department and m.user_id = leave_selection_private.actor_id()
                                       and m.active and m.role::text = 'manager'
                                       and 'leave_selection' = any (m.module_access::text[])) then
    return 'Station Insight module manager for Leave Selection';
  end if;
  if exists (select 1 from leave_selection.role_assignments a
              where a.department_id = p_department and a.user_id = leave_selection_private.actor_id()
                and a.revoked_at is null and a.role = 'admin') then
    return 'granted by name';
  end if;
  return null;
end;
$$;

-- ====================================================================== the original doors, now with the ledger

create or replace function leave_selection.info(p_department uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  st leave_selection.settings;
begin
  perform leave_selection_private.require_member(p_department);
  st := leave_selection_private.settings_of(p_department);
  return jsonb_build_object(
    'periodStart', to_char(st.period_start, 'YYYY-MM-DD'), 'periodEnd', to_char(st.period_end, 'YYYY-MM-DD'),
    'locked', st.locked, 'published', st.published,
    'lastRun', coalesce(to_char(st.last_run at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), ''),
    'period', jsonb_build_object('start', to_char(st.period_start, 'YYYY-MM-DD'), 'end', to_char(st.period_end, 'YYYY-MM-DD')),
    'rosterCount', (select count(*) from leave_selection_private.roster(p_department) r where cardinality(r.problems) = 0),
    -- 0004
    'finalized', (leave_selection_private.final_of(p_department)).finalized_at is not null,
    'deadline', coalesce(to_char(st.deadline, 'YYYY-MM-DD'), ''),
    'deadlinePassed', coalesce(now() >= leave_selection_private.late_after(p_department), false));
end;
$$;

-- A member's selections. 0004: once results are posted, or once the deadline has passed,
-- a saved selection can no longer be changed; someone with none can still submit (late).
create or replace function leave_selection.submit(p_department uuid, p_badge text, p_sv jsonb, p_pto jsonb, p_sv_declined boolean, p_sv_fewer boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_tier text := leave_selection_private.require_member(p_department);
  v record;
  st leave_selection.settings;
  v_sv jsonb := coalesce(p_sv, '[]');
  v_pto jsonb := coalesce(p_pto, '[]');
  v_declined boolean := coalesce(p_sv_declined, false);
  v_fewer boolean := coalesce(p_sv_fewer, false) and not coalesce(p_sv_declined, false);
  v_errors text[];
  v_at timestamptz := now();
  v_new_sv jsonb;
  v_new_pto jsonb;
  v_final boolean;
  v_late_after timestamptz;
begin
  if v_tier <> 'full' then
    raise exception 'This department''s subscription does not allow changes right now.' using errcode = '42501';
  end if;
  select * into v from leave_selection_private.member_by_badge(p_department, p_badge);
  if v.firefighter_id is null and coalesce(leave_selection_private.is_admin(p_department), false) then
    return jsonb_build_object('ok', false, 'errors', jsonb_build_array('Unknown badge number.'));
  end if;
  if not coalesce(leave_selection_private.may_act_for(p_department, v.firefighter_id), false) then
    raise exception '%', leave_selection_private.not_yours() using errcode = '42501';
  end if;
  -- one writer at a time per department (the sheet's script lock)
  perform pg_advisory_xact_lock(hashtextextended('leave_selection:' || p_department::text, 0));
  st := leave_selection_private.settings_of(p_department);
  if st.locked then return jsonb_build_object('ok', false, 'errors', jsonb_build_array('Selections are closed.')); end if;
  -- 0004: final results and the deadline freeze a saved selection
  v_final := (leave_selection_private.final_of(p_department)).finalized_at is not null;
  v_late_after := leave_selection_private.late_after(p_department);
  if exists (select 1 from leave_selection.submissions s where s.department_id = p_department and s.firefighter_id = v.firefighter_id) then
    if v_final then
      return jsonb_build_object('ok', false, 'errors', jsonb_build_array('Results are posted and final, so this selection can no longer be changed. Use My leave to request an open day.'));
    end if;
    if v_at >= v_late_after then
      return jsonb_build_object('ok', false, 'errors', jsonb_build_array(
        format('The selection deadline (%s) has passed, so this selection can no longer be changed. Ask a chief.', leave_selection_private.fmt(st.deadline))));
    end if;
  end if;
  -- the sheet backend's shape check
  if jsonb_typeof(v_sv) <> 'array' or jsonb_typeof(v_pto) <> 'array' or jsonb_array_length(v_sv) > 10 or jsonb_array_length(v_pto) > 200
     or exists (select 1 from jsonb_array_elements(v_sv) c
                 where jsonb_typeof(c) <> 'array' or jsonb_array_length(c) > 4
                    or exists (select 1 from jsonb_array_elements(c) x where jsonb_typeof(x) <> 'string' or leave_selection_private.iso_date(x #>> '{}') is null))
     or exists (select 1 from jsonb_array_elements(v_pto) p
                 where jsonb_typeof(p) <> 'object' or jsonb_typeof(p -> 'date') is distinct from 'string'
                    or leave_selection_private.iso_date(p ->> 'date') is null
                    or (p ? 'code' and jsonb_typeof(p -> 'code') <> 'string')) then
    return jsonb_build_object('ok', false, 'errors', jsonb_build_array('Malformed submission.'));
  end if;
  v_errors := leave_selection_private.check_submission(v.battalion, v.hire_date, v_sv, v_pto, st.period_start, st.period_end,
                                                       v_declined, leave_selection_private.blocked_of(p_department), v_fewer);
  if cardinality(v_errors) > 0 then return jsonb_build_object('ok', false, 'errors', to_jsonb(v_errors)); end if;

  v_new_sv := case when v_declined then '[]'::jsonb else
    coalesce((select jsonb_agg((select jsonb_agg(x order by x collate "C") from jsonb_array_elements_text(c) x) order by o)
                from jsonb_array_elements(v_sv) with ordinality c(c, o)), '[]') end;
  v_new_pto := coalesce((select jsonb_agg(jsonb_build_object('date', p ->> 'date', 'code', p ->> 'code') order by p ->> 'date' collate "C")
                           from jsonb_array_elements(v_pto) p), '[]');
  insert into leave_selection.submissions as s (department_id, firefighter_id, sv, pto, sv_declined, sv_fewer, submitted_at, submitted_by)
  values (p_department, v.firefighter_id, v_new_sv, v_new_pto, v_declined, v_fewer, v_at, leave_selection_private.actor_id())
  on conflict (department_id, firefighter_id) do update
    set sv = excluded.sv, pto = excluded.pto, sv_declined = excluded.sv_declined, sv_fewer = excluded.sv_fewer,
        submitted_at = excluded.submitted_at, submitted_by = excluded.submitted_by;
  insert into leave_selection.submission_history (department_id, firefighter_id, sv, pto, sv_declined, sv_fewer, submitted_at, submitted_by)
  values (p_department, v.firefighter_id, v_new_sv, v_new_pto, v_declined, v_fewer, v_at, leave_selection_private.actor_id());
  perform leave_selection_private.write_audit(p_department, 'selection_submitted', 'firefighter', v.firefighter_id::text,
    jsonb_build_object('sv_choices', jsonb_array_length(v_new_sv), 'pto_days', jsonb_array_length(v_new_pto),
                       'sv_declined', v_declined, 'sv_fewer', v_fewer,
                       'for_someone_else', v.firefighter_id is distinct from leave_selection_private.my_firefighter_id(p_department),
                       'late', coalesce(v_at >= v_late_after, false) or v_final));
  return jsonb_build_object('ok', true, 'submittedAt', to_char(v_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
end;
$$;

-- A member's results. 0004: once final, read from the ledger (over-the-cap awards appear
-- as ordinary awards, never labelled), with the draw's and every round's outcomes, less
-- those put right since (a denied day now awarded, SV referred to the chief now given:
-- member_outcomes), so a day is never both "awarded" and "not awarded".
create or replace function leave_selection.results(p_department uuid, p_badge text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v record;
  st leave_selection.settings;
  s leave_selection.submissions;
  res jsonb;
  v_review jsonb;
  v_final boolean;
  v_mine jsonb;
begin
  perform leave_selection_private.require_member(p_department);
  st := leave_selection_private.settings_of(p_department);
  v_final := (leave_selection_private.final_of(p_department)).finalized_at is not null;
  res := case when v_final then leave_selection_private.ledger_results_json(p_department) else leave_selection_private.results_json(p_department) end;
  if not st.published or res is null then return jsonb_build_object('published', false); end if;
  select * into v from leave_selection_private.member_by_badge(p_department, p_badge);
  if v.firefighter_id is null and coalesce(leave_selection_private.is_admin(p_department), false) then return null; end if;
  if not coalesce(leave_selection_private.may_act_for(p_department, v.firefighter_id), false) then
    raise exception '%', leave_selection_private.not_yours() using errcode = '42501';
  end if;
  select * into s from leave_selection.submissions where department_id = p_department and firefighter_id = v.firefighter_id;
  -- once final, the member's own outcomes less what has since been put right (member_outcomes)
  v_mine := case when v_final then leave_selection_private.member_outcomes(p_department, v.firefighter_id, v.member ->> 'badge', res)
                 else jsonb_build_object('svReview', coalesce((select jsonb_agg(x order by o) from jsonb_array_elements(res -> 'svReview') with ordinality x(x, o)
                                                                where x ->> 'badge' = v.member ->> 'badge'), '[]'),
                                         'ptoDenied', coalesce((select jsonb_agg(x order by o) from jsonb_array_elements(res -> 'ptoDenied') with ordinality x(x, o)
                                                                where x ->> 'badge' = v.member ->> 'badge'), '[]')) end;
  v_review := v_mine -> 'svReview' -> -1;
  return jsonb_build_object(
    'published', true, 'member', v.member, 'submitted', s.firefighter_id is not null,
    'svDeclined', coalesce(s.sv_declined, false),
    'awards', case when v_final then
                coalesce((select jsonb_agg(jsonb_build_object('badge', v.member ->> 'badge', 'date', to_char(a.day, 'YYYY-MM-DD'), 'code', a.code,
                                   'source', case when a.code = 'SV' and a.sv_choice is not null then 'SV' else 'PTO' end,
                                   'choice', a.sv_choice, 'origin', a.source) order by a.day)
                            from leave_selection.awards a
                           where a.department_id = p_department and a.period_start = st.period_start and a.period_end = st.period_end
                             and a.firefighter_id = v.firefighter_id and a.status = 'awarded'), '[]')
              else coalesce((select jsonb_agg(x order by x ->> 'date' collate "C") from jsonb_array_elements(res -> 'awards') x
                              where x ->> 'badge' = v.member ->> 'badge'), '[]') end,
    'denied', v_mine -> 'ptoDenied',
    'svReview', v_review ->> 'reason');
end;
$$;

-- Everything the administration page shows. 0004 keeps every key the original page reads
-- ('submissions' now holds the on-time selections only: the draw's) and adds the ledger,
-- the deadline, late requests, shift changes, released slots, rounds and notices.
create or replace function leave_selection.admin_state(p_department uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  st leave_selection.settings;
  v_fin leave_selection.finalisations;
  v_late_after timestamptz;
  v_tz text;
begin
  perform leave_selection_private.require_admin(p_department, false);
  st := leave_selection_private.settings_of(p_department);
  v_fin := leave_selection_private.final_of(p_department);
  v_late_after := leave_selection_private.late_after(p_department);
  v_tz := leave_selection_private.dept_tz(p_department);
  return jsonb_build_object(
    'settings', jsonb_build_object('periodStart', to_char(st.period_start, 'YYYY-MM-DD'), 'periodEnd', to_char(st.period_end, 'YYYY-MM-DD'),
       'locked', st.locked, 'published', st.published,
       'lastRun', coalesce(to_char(st.last_run at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), ''),
       -- 0004
       'finalized', v_fin.finalized_at is not null,
       'finalizedAt', coalesce(leave_selection_private.iso_ts(v_fin.finalized_at), ''),
       'deadline', coalesce(to_char(st.deadline, 'YYYY-MM-DD'), ''),
       'reminderDays', coalesce(st.reminder_days, 7),
       'reminderDate', coalesce(to_char(st.deadline - coalesce(st.reminder_days, 7), 'YYYY-MM-DD'), ''),
       'deadlineEnd', coalesce(leave_selection_private.iso_ts(v_late_after), ''),
       'deadlinePassed', coalesce(now() >= v_late_after, false),
       'timezone', v_tz,
       'today', to_char((now() at time zone v_tz)::date, 'YYYY-MM-DD')),
    'members', leave_selection_private.members_of(p_department),
    'submissions', coalesce((select jsonb_object_agg(r.badge, leave_selection_private.submission_json(s))
                               from leave_selection.submissions s
                               join leave_selection_private.roster(p_department) r on r.firefighter_id = s.firefighter_id and cardinality(r.problems) = 0
                              where s.department_id = p_department and (v_late_after is null or s.submitted_at < v_late_after)), '{}'),
    -- 0004: saved after the end of the deadline day (department time zone); not in the draw
    'lateSubmissions', coalesce((select jsonb_object_agg(r.badge, leave_selection_private.submission_json(s))
                               from leave_selection.submissions s
                               join leave_selection_private.roster(p_department) r on r.firefighter_id = s.firefighter_id and cardinality(r.problems) = 0
                              where s.department_id = p_department and s.submitted_at >= v_late_after), '{}'),
    'blocked', leave_selection_private.blocked_of(p_department),
    'results', case when v_fin.finalized_at is not null then leave_selection_private.ledger_results_json(p_department)
                    when st.last_run is null then null else leave_selection_private.results_json(p_department) end,
    -- Station Insight roster records that cannot take part until fixed there.
    'rosterIssues', coalesce((select jsonb_agg(jsonb_build_object('id', r.firefighter_id, 'name', trim(r.first_name || ' ' || r.last_name),
                                 'badge', r.badge, 'rank', r.rank, 'station', r.station_name, 'problems', to_jsonb(r.problems))
                                 order by r.last_name, r.first_name)
                               from leave_selection_private.roster(p_department) r where cardinality(r.problems) > 0), '[]'),
    -- Captains and engineers whose PTO order uses the hire date because no rank date is on file.
    'rankDateFromHire', coalesce((select jsonb_agg(jsonb_build_object('id', r.firefighter_id, 'name', r.last_name || ', ' || r.first_name, 'rank', r.rank, 'badge', r.badge)
                                 order by r.last_name, r.first_name)
                               from leave_selection_private.roster(p_department) r
                              where cardinality(r.problems) = 0 and r.rank_date_from_hire
                                and (leave_selection_private.norm(r.rank) like '%capt%' or leave_selection_private.norm(r.rank) = 'cpt'
                                     or leave_selection_private.norm(r.rank) like '%eng%' or leave_selection_private.norm(r.rank) like '%driver%'
                                     or leave_selection_private.norm(r.rank) in ('do', 'dvr'))), '[]'),
    -- Who administers, and why (from the same roster).
    'admins', coalesce((select jsonb_agg(jsonb_build_object('name', x.name, 'basis', x.basis) order by x.name)
       from (
         select distinct on (m.user_id) coalesce(nullif(trim(coalesce(f.first_name, '') || ' ' || coalesce(f.last_name, '')), ''), 'Station Insight user') as name,
                case when m.role::text = 'department_admin' then 'Station Insight department administrator'
                     when ar.id is not null then coalesce(nullif(f.rank, ''), 'rank') || coalesce(' at ' || s.name, '')
                     when m.role::text = 'manager' and 'leave_selection' = any (m.module_access::text[]) then 'Station Insight module manager for Leave Selection'
                     else 'granted by name' end as basis
           from public.department_members m
           left join public.firefighters f on f.department_id = m.department_id and f.profile_id = m.user_id and f.active and f.deleted_at is null
           left join leave_selection.admin_rules ar on ar.department_id = m.department_id and f.id is not null
                 and ar.rank_key = leave_selection_private.norm(f.rank) and (ar.station_id is null or ar.station_id = f.station_id)
           left join public.stations s on s.id = ar.station_id
          where m.department_id = p_department and m.active
            and (m.role::text = 'department_admin' or ar.id is not null
                 or (m.role::text = 'manager' and 'leave_selection' = any (m.module_access::text[]))
                 or exists (select 1 from leave_selection.role_assignments a where a.department_id = m.department_id
                             and a.user_id = m.user_id and a.revoked_at is null))
          order by m.user_id, (m.role::text = 'department_admin') desc, (ar.id is not null) desc
       ) x), '[]'),

    -- ------------------------------------------------------------ 0004: the ledger
    -- Slots used per day (live awards not over the cap): add to "blocked" before running
    -- the original rules so they see only what is left.
    'usedSlots', coalesce((select jsonb_object_agg(to_char(a.day, 'YYYY-MM-DD'), a.n)
                             from (select a.day, count(*) as n from leave_selection.awards a
                                    where a.department_id = p_department and a.period_start = st.period_start and a.period_end = st.period_end
                                      and a.status = 'awarded' and not a.over_cap group by a.day) a), '{}'),
    'awards', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'firefighterId', a.firefighter_id, 'badge', coalesce(r.badge, ''),
                                 'name', coalesce(nullif(trim(coalesce(f.first_name, '') || ' ' || coalesce(f.last_name, '')), ''), 'Not on the roster'),
                                 'date', to_char(a.day, 'YYYY-MM-DD'), 'code', a.code, 'origin', a.source, 'choice', a.sv_choice,
                                 'battalion', a.battalion, 'overCap', a.over_cap, 'status', a.status, 'note', a.note,
                                 'createdAt', leave_selection_private.iso_ts(a.created_at), 'statusAt', leave_selection_private.iso_ts(a.status_at),
                                 'statusReason', a.status_reason, 'roundId', a.round_id, 'shiftChangeId', a.shift_change_id)
                                 order by a.day, f.last_name, f.first_name, a.id)
                          from leave_selection.awards a
                          left join public.firefighters f on f.id = a.firefighter_id and f.department_id = a.department_id
                          left join leave_selection_private.roster(p_department) r on r.firefighter_id = a.firefighter_id
                         where a.department_id = p_department and a.period_start = st.period_start and a.period_end = st.period_end), '[]'),
    -- Special instances (owner D), for the calendar's "Over the 5 allowed slots" column.
    'overCap', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'badge', coalesce(r.badge, ''),
                                 'name', coalesce(nullif(trim(coalesce(f.first_name, '') || ' ' || coalesce(f.last_name, '')), ''), 'Not on the roster'),
                                 'date', to_char(a.day, 'YYYY-MM-DD'), 'code', a.code, 'note', a.note) order by a.day, a.id)
                          from leave_selection.awards a
                          left join public.firefighters f on f.id = a.firefighter_id and f.department_id = a.department_id
                          left join leave_selection_private.roster(p_department) r on r.firefighter_id = a.firefighter_id
                         where a.department_id = p_department and a.period_start = st.period_start and a.period_end = st.period_end
                           and a.status = 'awarded' and a.over_cap), '[]'),
    -- Members whose awards sit on a battalion they no longer work (waiting for approve or dismiss).
    'shiftChanges', coalesce((select jsonb_agg(jsonb_build_object('firefighterId', g.firefighter_id, 'badge', coalesce(r.badge, ''),
                                 'name', coalesce(nullif(trim(coalesce(f.first_name, '') || ' ' || coalesce(f.last_name, '')), ''), 'Not on the roster'),
                                 'fromBattalion', g.from_battalion,
                                 'toBattalion', leave_selection_private.battalion_of(f.shift),
                                 'toShift', case when f.id is null then 'Not on the roster' else coalesce(nullif(btrim(f.shift), ''), 'No shift') end,
                                 'awards', g.awards) order by f.last_name, f.first_name)
                          from (select fl.firefighter_id,
                                       (array_agg(fl.battalion order by fl.day desc))[1] as from_battalion,
                                       jsonb_agg(jsonb_build_object('id', fl.award_id, 'date', to_char(fl.day, 'YYYY-MM-DD'), 'battalion', fl.battalion,
                                                                    'code', (select a.code from leave_selection.awards a where a.id = fl.award_id))
                                                 order by fl.day) as awards
                                  from leave_selection_private.flagged(p_department) fl group by fl.firefighter_id) g
                          left join public.firefighters f on f.id = g.firefighter_id and f.department_id = p_department and f.active and f.deleted_at is null
                          left join leave_selection_private.roster(p_department) r on r.firefighter_id = g.firefighter_id), '[]'),
    'shiftChangeHistory', coalesce((select jsonb_agg(jsonb_build_object('id', sc.id, 'firefighterId', sc.firefighter_id, 'badge', coalesce(r.badge, ''),
                                 'name', coalesce(nullif(trim(coalesce(f.first_name, '') || ' ' || coalesce(f.last_name, '')), ''), 'Not on the roster'),
                                 'decision', sc.decision, 'fromBattalion', sc.from_battalion, 'toBattalion', sc.to_battalion, 'toShift', sc.to_shift,
                                 'effectiveDate', to_char(sc.effective_date, 'YYYY-MM-DD'), 'awards', cardinality(sc.award_ids), 'note', sc.note,
                                 'decidedAt', leave_selection_private.iso_ts(sc.decided_at),
                                 'reselection', case when sc.decision <> 'approved' then 'none'
                                                     when exists (select 1 from leave_selection.rounds rd where rd.department_id = p_department and sc.id = any (rd.shift_change_ids)) then 'processed'
                                                     when exists (select 1 from leave_selection.reselections x where x.shift_change_id = sc.id) then 'submitted'
                                                     else 'waiting' end) order by sc.id)
                          from leave_selection.shift_changes sc
                          left join public.firefighters f on f.id = sc.firefighter_id and f.department_id = sc.department_id
                          left join leave_selection_private.roster(p_department) r on r.firefighter_id = sc.firefighter_id
                         where sc.department_id = p_department and sc.period_start = st.period_start and sc.period_end = st.period_end), '[]'),
    -- Released (orphaned) slots: awards released by a shift change, with what is open that day now.
    'released', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'badge', coalesce(r.badge, ''),
                                 'name', coalesce(nullif(trim(coalesce(f.first_name, '') || ' ' || coalesce(f.last_name, '')), ''), 'Not on the roster'),
                                 'date', to_char(a.day, 'YYYY-MM-DD'), 'code', a.code, 'battalion', a.battalion,
                                 'releasedAt', leave_selection_private.iso_ts(a.status_at), 'reason', a.status_reason, 'shiftChangeId', a.shift_change_id,
                                 'openSlots', greatest(0, 5 - leave_selection_private.used_on(p_department, a.day) - leave_selection_private.blocked_on(p_department, a.day)))
                                 order by a.day, a.id)
                          from leave_selection.awards a
                          left join public.firefighters f on f.id = a.firefighter_id and f.department_id = a.department_id
                          left join leave_selection_private.roster(p_department) r on r.firefighter_id = a.firefighter_id
                         where a.department_id = p_department and a.period_start = st.period_start and a.period_end = st.period_end
                           and a.status = 'released'), '[]'),
    -- The open-slot round's two groups. "key" goes back to save_round in p_requests.
    'pendingReselections', coalesce((select jsonb_agg(jsonb_build_object('key', q.request_key, 'firefighterId', q.firefighter_id, 'badge', q.badge,
                                 'name', (select trim(r.first_name || ' ' || r.last_name) from leave_selection_private.roster(p_department) r where r.firefighter_id = q.firefighter_id),
                                 'battalion', q.battalion, 'effectiveDate', to_char(q.effective_date, 'YYYY-MM-DD'),
                                 'shiftChangeId', q.shift_change_id, 'reselectionId', q.reselection_id, 'svTaken', q.sv_taken,
                                 'nChoices', leave_selection_private.sv_choices_required(q.hire_date, st.period_start),
                                 'submission', jsonb_build_object('sv', q.sv, 'pto', q.pto, 'svDeclined', q.sv_declined or q.sv_taken, 'svFewer', q.sv_fewer,
                                                                  'submittedAt', leave_selection_private.iso_ts(q.submitted_at)))
                                 order by q.badge)
                          from leave_selection_private.pending_requests(p_department, 'reassign') q), '[]'),
    'pendingLate', coalesce((select jsonb_agg(jsonb_build_object('key', q.request_key, 'firefighterId', q.firefighter_id, 'badge', q.badge,
                                 'name', (select trim(r.first_name || ' ' || r.last_name) from leave_selection_private.roster(p_department) r where r.firefighter_id = q.firefighter_id),
                                 'battalion', q.battalion, 'late', q.late,
                                 'submission', jsonb_build_object('sv', q.sv, 'pto', q.pto, 'svDeclined', q.sv_declined, 'svFewer', q.sv_fewer,
                                                                  'submittedAt', leave_selection_private.iso_ts(q.submitted_at)))
                                 order by q.submitted_at, q.badge)
                          from leave_selection_private.pending_requests(p_department, 'late') q), '[]'),
    'rounds', coalesce((select jsonb_agg(jsonb_build_object('id', rd.id, 'kind', rd.kind, 'savedAt', leave_selection_private.iso_ts(rd.saved_at),
                                 'requests', cardinality(rd.members), 'awards', rd.awards,
                                 'svReview', coalesce((select jsonb_agg((x - 'ff') || jsonb_build_object('badge', coalesce(r.badge, ''),
                                                         'name', (select trim(f.first_name || ' ' || f.last_name) from public.firefighters f where f.id::text = x ->> 'ff' and f.department_id = p_department)) order by o)
                                                       from jsonb_array_elements(rd.review) with ordinality x(x, o)
                                                       left join leave_selection_private.roster(p_department) r on r.firefighter_id::text = x ->> 'ff'), '[]'),
                                 'ptoDenied', coalesce((select jsonb_agg((x - 'ff') || jsonb_build_object('badge', coalesce(r.badge, ''),
                                                         'name', (select trim(f.first_name || ' ' || f.last_name) from public.firefighters f where f.id::text = x ->> 'ff' and f.department_id = p_department)) order by o)
                                                       from jsonb_array_elements(rd.denied) with ordinality x(x, o)
                                                       left join leave_selection_private.roster(p_department) r on r.firefighter_id::text = x ->> 'ff'), '[]'))
                                 order by rd.id)
                          from leave_selection.rounds rd
                         where rd.department_id = p_department and rd.period_start = st.period_start and rd.period_end = st.period_end), '[]'),
    -- Deadline notices sent for this period (counts only; addresses are never kept here).
    'notices', coalesce((select jsonb_agg(jsonb_build_object('id', n.id, 'startedAt', leave_selection_private.iso_ts(n.started_at),
                                 'deadline', to_char(n.deadline, 'YYYY-MM-DD'), 'recipients', cardinality(n.recipients),
                                 -- as Station Insight recorded it once recorded; before that, the count when it started
                                 'noEmail', case when exists (select 1 from leave_selection.deadline_notice_results x where x.notice_id = n.id)
                                                 then (select count(*) from leave_selection.deadline_notice_results x where x.notice_id = n.id and x.status = 'no_email')
                                                 else n.no_email end,
                                 'sent', (select count(*) from leave_selection.deadline_notice_results x where x.notice_id = n.id and x.status = 'sent'),
                                 'failed', (select count(*) from leave_selection.deadline_notice_results x where x.notice_id = n.id and x.status = 'failed'),
                                 'recorded', exists (select 1 from leave_selection.deadline_notice_results x where x.notice_id = n.id))
                                 order by n.id desc)
                          from leave_selection.deadline_notices n
                         where n.department_id = p_department and n.period_start = st.period_start and n.period_end = st.period_end), '[]'),
    -- Eligible members (active, A/B/C shift, no roster problems) with no selection saved.
    'notSubmitted', coalesce((select jsonb_agg(jsonb_build_object('firefighterId', r.firefighter_id, 'badge', r.badge,
                                 'name', trim(r.first_name || ' ' || r.last_name), 'battalion', r.battalion,
                                 'hasEmail', exists (select 1 from public.firefighters f where f.id = r.firefighter_id
                                                                                       and public.is_deliverable_email(lower(btrim(coalesce(f.email, ''))))))
                                 order by r.last_name, r.first_name)
                          from leave_selection_private.roster(p_department) r
                         where cardinality(r.problems) = 0
                           and not exists (select 1 from leave_selection.submissions s where s.department_id = p_department and s.firefighter_id = r.firefighter_id)), '[]'),
    -- Each leave-roster badge's Station Insight roster id ("members" is keyed by badge, as the
    -- original page reads it); the Awards & changes page names the member to add_award with it.
    'memberIds', coalesce((select jsonb_object_agg(r.badge, r.firefighter_id)
                             from leave_selection_private.roster(p_department) r where cardinality(r.problems) = 0), '{}'));
end;
$$;

-- Close / reopen selections, and post / hide results. 0004: the FIRST posting for the
-- current period makes the results final (copied into the ledger once).
create or replace function leave_selection.set_setting(p_department uuid, p_key text, p_value boolean) returns boolean
language plpgsql security definer set search_path = '' as $$
declare st leave_selection.settings;
begin
  perform leave_selection_private.require_admin(p_department, true);
  if p_key not in ('locked', 'published') then raise exception 'Unknown setting.' using errcode = '22023'; end if;
  if p_key = 'published' and coalesce(p_value, false) then
    perform leave_selection_private.lock_department(p_department);
    if (leave_selection_private.final_of(p_department)).finalized_at is null then
      perform leave_selection_private.finalize(p_department);
    end if;
  end if;
  st := leave_selection_private.settings_of(p_department);
  insert into leave_selection.settings (department_id, period_start, period_end, locked, published, last_run)
  values (p_department, st.period_start, st.period_end,
          case when p_key = 'locked' then coalesce(p_value, false) else st.locked end,
          case when p_key = 'published' then coalesce(p_value, false) else st.published end, st.last_run)
  on conflict (department_id) do update set locked = excluded.locked, published = excluded.published, updated_at = now();
  perform leave_selection_private.write_audit(p_department, 'setting_changed', 'settings', p_key, jsonb_build_object('value', coalesce(p_value, false)));
  return true;
end;
$$;

-- 0004: other dates are another period: its own ledger (final only if it was posted
-- before), no deadline until one is set for it, and results hidden until posted for it.
-- Dates that overlap a period whose results are posted are refused unless they are that
-- period exactly: posted awards are final, so their days cannot start a second ledger.
create or replace function leave_selection.set_period(p_department uuid, p_start text, p_end text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  st leave_selection.settings;
  v_start date := leave_selection_private.iso_date(p_start);
  v_end date := leave_selection_private.iso_date(p_end);
  v_posted leave_selection.finalisations;
begin
  perform leave_selection_private.require_admin(p_department, true);
  if v_start is null or v_end is null or v_end < v_start then raise exception 'Enter a valid start and end date.' using errcode = '22023'; end if;
  if v_end - v_start > 730 then raise exception 'The selection period can be at most two years long.' using errcode = '22023'; end if;
  perform leave_selection_private.lock_department(p_department);
  select f.* into v_posted from leave_selection.finalisations f
   where f.department_id = p_department and (f.period_start, f.period_end) <> (v_start, v_end)
     and daterange(f.period_start, f.period_end, '[]') && daterange(v_start, v_end, '[]')
   order by f.period_start limit 1;
  if v_posted.department_id is not null then
    raise exception '%', format('Results for %s – %s are posted and final, so a new selection period cannot overlap it. To work on that period again, set exactly those dates.',
                                leave_selection_private.fmt_short(v_posted.period_start), leave_selection_private.fmt_short(v_posted.period_end))
      using errcode = '22023';
  end if;
  st := leave_selection_private.settings_of(p_department);
  insert into leave_selection.settings as s (department_id, period_start, period_end, locked, published, last_run, finalized_at)
  values (p_department, v_start, v_end, st.locked, st.published, st.last_run,
          (select f.finalized_at from leave_selection.finalisations f
            where f.department_id = p_department and f.period_start = v_start and f.period_end = v_end))
  on conflict (department_id) do update set period_start = excluded.period_start, period_end = excluded.period_end,
    finalized_at = excluded.finalized_at,
    deadline = case when (s.period_start, s.period_end) = (excluded.period_start, excluded.period_end) then s.deadline end,
    -- another period's results are not this one's: hidden until posted (and so made final) for it
    published = case when (s.period_start, s.period_end) = (excluded.period_start, excluded.period_end) then s.published else false end,
    updated_at = now();
  perform leave_selection_private.write_audit(p_department, 'period_set', 'settings', null,
    jsonb_build_object('start', p_start, 'end', p_end, 'was_start', st.period_start, 'was_end', st.period_end));
  return true;
end;
$$;

-- Sort and assign's outcome. 0004: refused once results are final; names only members whose
-- selection was on time; remembers who was in the draw.
create or replace function leave_selection.save_results(p_department uuid, p_results jsonb) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_awards jsonb := coalesce(p_results -> 'awards', '[]');
  v_review jsonb := coalesce(p_results -> 'svReview', '[]');
  v_denied jsonb := coalesce(p_results -> 'ptoDenied', '[]');
  v_map jsonb;
  v_unknown text;
  v_late_after timestamptz;
  v_draw uuid[];
begin
  perform leave_selection_private.require_admin(p_department, true);
  if jsonb_typeof(v_awards) <> 'array' or jsonb_typeof(v_review) <> 'array' or jsonb_typeof(v_denied) <> 'array'
     or jsonb_array_length(v_awards) > 50000 or jsonb_array_length(v_review) > 5000 or jsonb_array_length(v_denied) > 50000 then
    raise exception 'The results could not be read.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('leave_selection:' || p_department::text, 0));
  if (leave_selection_private.final_of(p_department)).finalized_at is not null then
    raise exception 'Results are posted and final. Use Awards & changes to fill open slots.' using errcode = '22023';
  end if;
  select coalesce(jsonb_object_agg(r.badge, r.firefighter_id), '{}') into v_map
    from leave_selection_private.roster(p_department) r where cardinality(r.problems) = 0;
  select x ->> 'badge' into v_unknown
    from (select x from jsonb_array_elements(v_awards) x union all select x from jsonb_array_elements(v_review) x
          union all select x from jsonb_array_elements(v_denied) x) y
   where jsonb_typeof(x) <> 'object' or not (v_map ? coalesce(x ->> 'badge', '')) limit 1;
  if found then
    raise exception 'The results name badge % which is not on the roster. Reload the page and run sort and assign again.', coalesce(v_unknown, '?') using errcode = '22023';
  end if;
  -- Only what rules.js assign() produces (review S5: these are drawn on members' pages).
  if exists (select 1 from jsonb_array_elements(v_awards) x
              where leave_selection_private.iso_date(x ->> 'date') is null
                 or coalesce(x ->> 'code', '') not in ('SV', 'V', 'H')
                 or coalesce(x ->> 'source', '') not in ('SV', 'PTO')
                 or jsonb_typeof(coalesce(x -> 'choice', 'null')) not in ('null', 'number')
                 or (jsonb_typeof(x -> 'choice') = 'number' and (x ->> 'choice') !~ '^[1-9]$'))
     or exists (select 1 from jsonb_array_elements(v_denied) x
              where leave_selection_private.iso_date(x ->> 'date') is null
                 or coalesce(x ->> 'code', '') not in ('V', 'H')
                 or jsonb_typeof(x -> 'reason') is distinct from 'string' or length(x ->> 'reason') > 300)
     or exists (select 1 from jsonb_array_elements(v_review) x
              where jsonb_typeof(x -> 'reason') is distinct from 'string' or length(x ->> 'reason') > 2000
                 or jsonb_typeof(coalesce(x -> 'choices', '[]')) <> 'array' or jsonb_array_length(coalesce(x -> 'choices', '[]')) > 10
                 or exists (select 1 from jsonb_array_elements(coalesce(x -> 'choices', '[]')) c
                             where jsonb_typeof(c) <> 'array' or jsonb_array_length(c) > 4
                                or exists (select 1 from jsonb_array_elements(c) d
                                            where jsonb_typeof(d) <> 'string' or leave_selection_private.iso_date(d #>> '{}') is null))) then
    raise exception 'The results could not be read. Reload the page and run sort and assign again.' using errcode = '22023';
  end if;
  -- 0004: the draw takes on-time selections only; late ones wait for the open-slot round.
  -- "In the draw" = exactly what the page gave the rules (admin_state.submissions): on time,
  -- and a roster record with no problems. Anyone else's selection, once their record is
  -- fixed, waits for the open-slot round.
  v_late_after := leave_selection_private.late_after(p_department);
  select coalesce(array_agg(s.firefighter_id), '{}') into v_draw from leave_selection.submissions s
    join leave_selection_private.roster(p_department) r on r.firefighter_id = s.firefighter_id and cardinality(r.problems) = 0
   where s.department_id = p_department and (v_late_after is null or s.submitted_at < v_late_after);
  select x ->> 'badge' into v_unknown
    from (select x from jsonb_array_elements(v_awards) x union all select x from jsonb_array_elements(v_review) x
          union all select x from jsonb_array_elements(v_denied) x) y
   where not ((v_map ->> (x ->> 'badge'))::uuid = any (v_draw)) limit 1;
  if found then
    raise exception 'The results name badge %, whose selection came in after the deadline or was never saved. Late requests go to the open-slot round after results are posted. Reload the page and run sort and assign again.', v_unknown using errcode = '22023';
  end if;
  insert into leave_selection.results as r (department_id, awards, sv_review, pto_denied, saved_at, saved_by, draw_members)
  values (p_department,
    coalesce((select jsonb_agg(jsonb_build_object('ff', v_map ->> (x ->> 'badge'), 'date', x ->> 'date', 'code', x ->> 'code', 'source', x ->> 'source', 'choice', x -> 'choice') order by o)
                from jsonb_array_elements(v_awards) with ordinality x(x, o)), '[]'),
    coalesce((select jsonb_agg(jsonb_build_object('ff', v_map ->> (x ->> 'badge'), 'reason', x ->> 'reason', 'choices', coalesce(x -> 'choices', '[]')) order by o)
                from jsonb_array_elements(v_review) with ordinality x(x, o)), '[]'),
    coalesce((select jsonb_agg(jsonb_build_object('ff', v_map ->> (x ->> 'badge'), 'date', x ->> 'date', 'code', x ->> 'code', 'reason', x ->> 'reason') order by o)
                from jsonb_array_elements(v_denied) with ordinality x(x, o)), '[]'),
    now(), leave_selection_private.actor_id(), v_draw)
  on conflict (department_id) do update set awards = excluded.awards, sv_review = excluded.sv_review,
    pto_denied = excluded.pto_denied, saved_at = excluded.saved_at, saved_by = excluded.saved_by, draw_members = excluded.draw_members;
  insert into leave_selection.settings as s (department_id, period_start, period_end, locked, published, last_run)
  select p_department, st.period_start, st.period_end, true, st.published, now() from leave_selection_private.settings_of(p_department) st
  on conflict (department_id) do update set locked = true, last_run = now(), updated_at = now();
  perform leave_selection_private.write_audit(p_department, 'sort_and_assign_saved', 'results', null,
    jsonb_build_object('awards', jsonb_array_length(v_awards), 'sv_review', jsonb_array_length(v_review), 'pto_denied', jsonb_array_length(v_denied)));
  return true;
end;
$$;

-- 0004: refused once results are final (a new period starts a new year).
create or replace function leave_selection.clear_selections(p_department uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v_n int;
begin
  perform leave_selection_private.require_admin(p_department, true);
  perform pg_advisory_xact_lock(hashtextextended('leave_selection:' || p_department::text, 0));
  if (leave_selection_private.final_of(p_department)).finalized_at is not null then
    raise exception 'Results are posted and final. Use Awards & changes to fill open slots. To start a new selection year, set the new period first.' using errcode = '22023';
  end if;
  insert into leave_selection.submission_history (department_id, firefighter_id, sv, pto, sv_declined, sv_fewer, submitted_at, submitted_by, event)
  select s.department_id, s.firefighter_id, s.sv, s.pto, s.sv_declined, s.sv_fewer, now(), leave_selection_private.actor_id(), 'cleared'
    from leave_selection.submissions s where s.department_id = p_department;
  get diagnostics v_n = row_count;
  delete from leave_selection.submissions where department_id = p_department;
  delete from leave_selection.results where department_id = p_department;
  update leave_selection.settings set published = false, last_run = null, updated_at = now() where department_id = p_department;
  perform leave_selection_private.write_audit(p_department, 'selections_cleared', 'submissions', null, jsonb_build_object('cleared', v_n));
  return true;
end;
$$;

-- ====================================================================== new doors: administrators

-- V2: the selection deadline (department time zone; '' or NULL clears it) and the reminder lead time.
create function leave_selection.set_deadline(p_department uuid, p_deadline text, p_reminder_days int) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  st leave_selection.settings;
  v_deadline date := leave_selection_private.iso_date(btrim(coalesce(p_deadline, '')));
  v_days int := coalesce(p_reminder_days, 7);
begin
  perform leave_selection_private.require_admin(p_department, true);
  if btrim(coalesce(p_deadline, '')) <> '' and v_deadline is null then
    raise exception 'Enter a valid deadline date.' using errcode = '22023';
  end if;
  if v_days < 1 or v_days > 60 then
    raise exception 'The reminder lead time must be between 1 and 60 days.' using errcode = '22023';
  end if;
  perform leave_selection_private.lock_department(p_department);
  st := leave_selection_private.settings_of(p_department);
  insert into leave_selection.settings (department_id, period_start, period_end, locked, published, last_run, deadline, reminder_days)
  values (p_department, st.period_start, st.period_end, st.locked, st.published, st.last_run, v_deadline, v_days)
  on conflict (department_id) do update set deadline = excluded.deadline, reminder_days = excluded.reminder_days, updated_at = now();
  perform leave_selection_private.write_audit(p_department, 'deadline_set', 'settings', 'deadline',
    jsonb_build_object('deadline', v_deadline, 'reminder_days', v_days, 'was', st.deadline));
  return jsonb_build_object('deadline', coalesce(to_char(v_deadline, 'YYYY-MM-DD'), ''), 'reminderDays', v_days,
                            'reminderDate', coalesce(to_char(v_deadline - v_days, 'YYYY-MM-DD'), ''));
end;
$$;

-- V4: one group of the open-slot round, as the original rules assigned it in the
-- administrator's browser. p_requests: the "key" of every waiting request the page ran
-- (admin_state.pendingReselections / pendingLate); refused if the waiting list changed.
-- Every award must come from its member's own request, after today, on their duty day,
-- inside the period (from the effective date for a reselection), not blocked, within the
-- 5 slots and not on a day they already have; then it is final (source 'reassign' or 'late').
create function leave_selection.save_round(p_department uuid, p_kind text, p_requests text[], p_awards jsonb, p_review jsonb, p_denied jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  st leave_selection.settings;
  v_awards jsonb := coalesce(p_awards, '[]');
  v_review jsonb := coalesce(p_review, '[]');
  v_denied jsonb := coalesce(p_denied, '[]');
  v_req jsonb;
  v_keys text[];
  v_bad text;
  v_round bigint;
  v_ff uuid;
  v_day date;
  v_e text;
  r record;
begin
  perform leave_selection_private.require_admin(p_department, true);
  if p_kind is null or p_kind not in ('reassign', 'late') then raise exception 'Unknown round.' using errcode = '22023'; end if;
  if jsonb_typeof(v_awards) <> 'array' or jsonb_typeof(v_review) <> 'array' or jsonb_typeof(v_denied) <> 'array'
     or jsonb_array_length(v_awards) > 20000 or jsonb_array_length(v_review) > 2000 or jsonb_array_length(v_denied) > 20000
     or p_requests is null or cardinality(p_requests) > 2000
     or exists (select 1 from jsonb_array_elements(v_awards) x
                 where jsonb_typeof(x) <> 'object' or jsonb_typeof(x -> 'badge') is distinct from 'string'
                    or leave_selection_private.iso_date(x ->> 'date') is null
                    or not ((x ->> 'source' = 'SV' and x ->> 'code' = 'SV' and jsonb_typeof(x -> 'choice') = 'number' and (x ->> 'choice') ~ '^[1-9]$')
                         or (x ->> 'source' = 'PTO' and coalesce(x ->> 'code', '') in ('V', 'H') and jsonb_typeof(coalesce(x -> 'choice', 'null')) = 'null')))
     or exists (select 1 from jsonb_array_elements(v_denied) x
                 where jsonb_typeof(x) <> 'object' or jsonb_typeof(x -> 'badge') is distinct from 'string'
                    or leave_selection_private.iso_date(x ->> 'date') is null or coalesce(x ->> 'code', '') not in ('V', 'H')
                    or jsonb_typeof(x -> 'reason') is distinct from 'string' or length(x ->> 'reason') > 300)
     or exists (select 1 from jsonb_array_elements(v_review) x
                 where jsonb_typeof(x) <> 'object' or jsonb_typeof(x -> 'badge') is distinct from 'string'
                    or jsonb_typeof(x -> 'reason') is distinct from 'string' or length(x ->> 'reason') > 2000
                    or jsonb_typeof(coalesce(x -> 'choices', '[]')) <> 'array' or jsonb_array_length(coalesce(x -> 'choices', '[]')) > 10
                    or exists (select 1 from jsonb_array_elements(coalesce(x -> 'choices', '[]')) c
                                where jsonb_typeof(c) <> 'array' or jsonb_array_length(c) > 4
                                   or exists (select 1 from jsonb_array_elements(c) d
                                               where jsonb_typeof(d) <> 'string' or leave_selection_private.iso_date(d #>> '{}') is null))) then
    raise exception 'The round could not be read. Reload the page and run the round again.' using errcode = '22023';
  end if;
  perform leave_selection_private.lock_department(p_department);
  st := leave_selection_private.settings_of(p_department);
  if (leave_selection_private.final_of(p_department)).finalized_at is null then
    raise exception 'The open-slot round runs after results are posted.' using errcode = '22023';
  end if;

  -- the waiting requests, exactly as the page ran them
  select coalesce(jsonb_object_agg(q.badge, jsonb_build_object('ff', q.firefighter_id, 'effective', q.effective_date, 'sv', q.sv, 'pto', q.pto,
                                                                'svTaken', q.sv_taken, 'sc', q.shift_change_id, 'rs', q.reselection_id)), '{}'),
         coalesce(array_agg(q.request_key order by q.request_key collate "C"), '{}')
    into v_req, v_keys
    from leave_selection_private.pending_requests(p_department, p_kind) q;
  if cardinality(v_keys) = 0 then
    raise exception 'There are no waiting requests for this round.' using errcode = '22023';
  end if;
  if v_keys is distinct from (select coalesce(array_agg(k order by k collate "C"), '{}') from (select distinct k from unnest(p_requests) k) x) then
    raise exception 'The waiting requests changed since the page loaded. Reload the page and run the round again.' using errcode = '22023';
  end if;
  select x ->> 'badge' into v_bad
    from (select x from jsonb_array_elements(v_awards) x union all select x from jsonb_array_elements(v_review) x
          union all select x from jsonb_array_elements(v_denied) x) y
   where not (v_req ? (x ->> 'badge')) limit 1;
  if found then
    raise exception 'The round names badge %, which has no waiting request in this group. Reload the page and run the round again.', v_bad using errcode = '22023';
  end if;
  -- awards and denials come from the member's own request
  for r in select x ->> 'badge' as b, (x ->> 'choice')::int as c, array_agg(x ->> 'date' order by x ->> 'date' collate "C") as days
             from jsonb_array_elements(v_awards) x where x ->> 'source' = 'SV' group by 1, 2 loop
    if (v_req -> r.b ->> 'svTaken')::boolean then
      raise exception 'Badge % already has seniority vacation this period, so the round cannot award SV. Reload the page and run the round again.', r.b using errcode = '22023';
    end if;
    if r.days is distinct from (select array_agg(d order by d collate "C") from jsonb_array_elements_text(v_req -> r.b -> 'sv' -> (r.c - 1)) d) then
      raise exception 'The round''s SV for badge % is not that member''s SV choice %. Reload the page and run the round again.', r.b, r.c using errcode = '22023';
    end if;
  end loop;
  select b into v_bad from (select x ->> 'badge' as b from jsonb_array_elements(v_awards) x where x ->> 'source' = 'SV'
                             group by 1 having count(distinct x ->> 'choice') > 1) y limit 1;
  if found then
    raise exception 'The round gives badge % more than one SV choice. Reload the page and run the round again.', v_bad using errcode = '22023';
  end if;
  select x ->> 'badge' into v_bad
    from (select x from jsonb_array_elements(v_awards) x where x ->> 'source' = 'PTO' union all select x from jsonb_array_elements(v_denied) x) y
   where not ((v_req -> (x ->> 'badge') -> 'pto') @> jsonb_build_array(jsonb_build_object('date', x ->> 'date', 'code', x ->> 'code'))) limit 1;
  if found then
    raise exception 'The round has a PTO day for badge % that is not in that member''s request. Reload the page and run the round again.', v_bad using errcode = '22023';
  end if;

  insert into leave_selection.rounds (department_id, period_start, period_end, kind, members, shift_change_ids, reselection_ids, awards, review, denied, saved_by)
  values (p_department, st.period_start, st.period_end, p_kind,
    (select coalesce(array_agg((e.value ->> 'ff')::uuid), '{}') from jsonb_each(v_req) e),
    (select coalesce(array_agg((e.value ->> 'sc')::bigint), '{}') from jsonb_each(v_req) e where e.value ->> 'sc' is not null),
    (select coalesce(array_agg((e.value ->> 'rs')::bigint), '{}') from jsonb_each(v_req) e where e.value ->> 'rs' is not null),
    jsonb_array_length(v_awards),
    coalesce((select jsonb_agg(jsonb_build_object('ff', v_req -> (x ->> 'badge') ->> 'ff', 'reason', x ->> 'reason', 'choices', coalesce(x -> 'choices', '[]')) order by o)
                from jsonb_array_elements(v_review) with ordinality x(x, o)), '[]'),
    coalesce((select jsonb_agg(jsonb_build_object('ff', v_req -> (x ->> 'badge') ->> 'ff', 'date', x ->> 'date', 'code', x ->> 'code', 'reason', x ->> 'reason') order by o)
                from jsonb_array_elements(v_denied) with ordinality x(x, o)), '[]'),
    leave_selection_private.actor_id())
  returning id into v_round;

  -- each award in order: the same checks as any award, seeing the ones placed before it
  for r in select x, o from jsonb_array_elements(v_awards) with ordinality x(x, o) order by o loop
    v_ff := (v_req -> (r.x ->> 'badge') ->> 'ff')::uuid;
    v_day := leave_selection_private.iso_date(r.x ->> 'date');
    if p_kind = 'reassign' and v_day < (v_req -> (r.x ->> 'badge') ->> 'effective')::date then
      raise exception '%', format('The round cannot be saved (badge %s): %s is before the shift change takes effect. Reload the page and run the round again.',
                                  r.x ->> 'badge', leave_selection_private.fmt(v_day)) using errcode = '22023';
    end if;
    -- leave is only ever given from tomorrow on, as for open days
    if v_day <= leave_selection_private.today_in(p_department) then
      raise exception '%', format('The round cannot be saved (badge %s): %s is not after today. Reload the page and run the round again.',
                                  r.x ->> 'badge', leave_selection_private.fmt(v_day)) using errcode = '22023';
    end if;
    v_e := leave_selection_private.award_problem(p_department, v_ff, v_day, false, false);
    if v_e is not null then
      raise exception '%', format('The round cannot be saved (badge %s): %s Reload the page and run the round again.', r.x ->> 'badge', v_e) using errcode = '22023';
    end if;
    insert into leave_selection.awards (department_id, period_start, period_end, firefighter_id, day, code, source, sv_choice, battalion, round_id, created_by)
    values (p_department, st.period_start, st.period_end, v_ff, v_day, r.x ->> 'code', p_kind,
            case when r.x ->> 'source' = 'SV' then (r.x ->> 'choice')::int end,
            leave_selection_private.batt_on(v_day), v_round, leave_selection_private.actor_id());
  end loop;

  perform leave_selection_private.write_audit(p_department, 'open_slot_round_saved', 'round', v_round::text,
    jsonb_build_object('kind', p_kind, 'requests', cardinality(v_keys), 'awards', jsonb_array_length(v_awards),
                       'sv_review', jsonb_array_length(v_review), 'pto_denied', jsonb_array_length(v_denied)));
  return jsonb_build_object('roundId', v_round, 'kind', p_kind, 'requests', cardinality(v_keys), 'awards', jsonb_array_length(v_awards));
end;
$$;

-- V5: approve the release. Every live award of the member on or after the effective date
-- (default: today, department time zone) on a battalion other than their current one is
-- released; earlier days stay theirs (they count on the old battalion from now on).
create function leave_selection.approve_release(p_department uuid, p_firefighter uuid, p_effective text, p_note text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  st leave_selection.settings;
  v_eff date;
  v_last date;
  v_from text;
  v_to text;
  v_shift text;
  v_ids bigint[];
  v_id bigint;
  v_note text := leave_selection_private.note_text(p_note);
begin
  perform leave_selection_private.require_admin(p_department, true);
  perform leave_selection_private.lock_department(p_department);
  st := leave_selection_private.settings_of(p_department);
  v_eff := case when btrim(coalesce(p_effective, '')) = '' then leave_selection_private.today_in(p_department)
                else leave_selection_private.iso_date(btrim(p_effective)) end;
  if v_eff is null then raise exception 'Enter a valid effective date.' using errcode = '22023'; end if;
  select fl.battalion into v_from from leave_selection_private.flagged(p_department) fl
   where fl.firefighter_id = p_firefighter order by fl.day desc limit 1;
  if v_from is null then
    raise exception 'There is no shift change waiting for this member.' using errcode = '22023';
  end if;
  -- battalion_on reads the approved changes in order of their effective dates: a new one
  -- must take effect after the member's last approved change, or the days between would
  -- be read on the wrong battalion.
  select max(sc.effective_date) into v_last from leave_selection.shift_changes sc
   where sc.department_id = p_department and sc.firefighter_id = p_firefighter and sc.decision = 'approved';
  if v_last is not null and v_eff <= v_last then
    raise exception '%', format('The effective date must be after this member''s last approved shift change (%s).', leave_selection_private.fmt(v_last))
      using errcode = '22023';
  end if;
  select leave_selection_private.battalion_of(f.shift), left(coalesce(nullif(btrim(f.shift), ''), 'No shift'), 80) into v_to, v_shift
    from public.firefighters f where f.id = p_firefighter and f.department_id = p_department and f.active and f.deleted_at is null;
  if not found then v_to := null; v_shift := 'Not on the roster'; end if;
  select coalesce(array_agg(a.id order by a.day, a.id), '{}') into v_ids from leave_selection.awards a
   where a.department_id = p_department and a.period_start = st.period_start and a.period_end = st.period_end
     and a.firefighter_id = p_firefighter and a.status = 'awarded' and a.day >= v_eff and a.battalion is distinct from v_to;
  insert into leave_selection.shift_changes (department_id, period_start, period_end, firefighter_id, from_battalion, to_battalion, to_shift,
                                             decision, effective_date, award_ids, note, decided_by)
  values (p_department, st.period_start, st.period_end, p_firefighter, v_from, v_to, v_shift, 'approved', v_eff, v_ids, v_note,
          leave_selection_private.actor_id())
  returning id into v_id;
  update leave_selection.awards set status = 'released', status_at = now(), status_by = leave_selection_private.actor_id(),
         status_reason = format('Released: shift change from %s-Battalion effective %s', v_from, leave_selection_private.fmt_short(v_eff)),
         shift_change_id = v_id
   where id = any (v_ids);
  perform leave_selection_private.write_audit(p_department, 'shift_change_release_approved', 'firefighter', p_firefighter::text,
    jsonb_build_object('shift_change_id', v_id, 'from', v_from, 'to', v_to, 'to_shift', v_shift, 'effective_date', v_eff,
                       'released', cardinality(v_ids), 'award_ids', to_jsonb(v_ids)));
  return jsonb_build_object('shiftChangeId', v_id, 'effectiveDate', to_char(v_eff, 'YYYY-MM-DD'), 'released', cardinality(v_ids),
                            'fromBattalion', v_from, 'toBattalion', v_to);
end;
$$;

-- V5: keep the member's awards as they are (no release); recorded so they are not listed again
-- while the member stays on this shift.
create function leave_selection.dismiss_shift_change(p_department uuid, p_firefighter uuid, p_note text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  st leave_selection.settings;
  v_from text;
  v_to text;
  v_shift text;
  v_ids bigint[];
  v_id bigint;
begin
  perform leave_selection_private.require_admin(p_department, true);
  perform leave_selection_private.lock_department(p_department);
  st := leave_selection_private.settings_of(p_department);
  select (array_agg(fl.battalion order by fl.day desc))[1], coalesce(array_agg(fl.award_id order by fl.day, fl.award_id), '{}')
    into v_from, v_ids
    from leave_selection_private.flagged(p_department) fl where fl.firefighter_id = p_firefighter;
  if v_from is null then
    raise exception 'There is no shift change waiting for this member.' using errcode = '22023';
  end if;
  select leave_selection_private.battalion_of(f.shift), left(coalesce(nullif(btrim(f.shift), ''), 'No shift'), 80) into v_to, v_shift
    from public.firefighters f where f.id = p_firefighter and f.department_id = p_department and f.active and f.deleted_at is null;
  if not found then v_to := null; v_shift := 'Not on the roster'; end if;
  insert into leave_selection.shift_changes (department_id, period_start, period_end, firefighter_id, from_battalion, to_battalion, to_shift,
                                             decision, award_ids, note, decided_by)
  values (p_department, st.period_start, st.period_end, p_firefighter, v_from, v_to, v_shift, 'dismissed', v_ids,
          leave_selection_private.note_text(p_note), leave_selection_private.actor_id())
  returning id into v_id;
  perform leave_selection_private.write_audit(p_department, 'shift_change_dismissed', 'firefighter', p_firefighter::text,
    jsonb_build_object('shift_change_id', v_id, 'from', v_from, 'to', v_to, 'to_shift', v_shift, 'kept', cardinality(v_ids)));
  return jsonb_build_object('shiftChangeId', v_id, 'kept', cardinality(v_ids));
end;
$$;

-- V7: add one award by hand. Same checks as an open day (after today, duty day included,
-- never overridden). A full day only with p_over_cap, and only for a member with an approved
-- shift change this period (owner D); that award does not use one of the 5 slots.
create function leave_selection.add_award(p_department uuid, p_firefighter uuid, p_day text, p_code text, p_note text, p_over_cap boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  st leave_selection.settings;
  v_day date := leave_selection_private.iso_date(btrim(coalesce(p_day, '')));
  v_note text := leave_selection_private.note_text(p_note);
  v_over boolean := coalesce(p_over_cap, false);
  v_e text;
  v_id bigint;
begin
  perform leave_selection_private.require_admin(p_department, true);
  perform leave_selection_private.lock_department(p_department);
  st := leave_selection_private.settings_of(p_department);
  if (leave_selection_private.final_of(p_department)).finalized_at is null then
    raise exception 'Awards are added here after results are posted.' using errcode = '22023';
  end if;
  if p_firefighter is null or not exists (select 1 from public.firefighters f where f.id = p_firefighter and f.department_id = p_department
                                                                          and f.active and f.deleted_at is null) then
    raise exception 'That member is not on this department''s roster.' using errcode = '22023';
  end if;
  if coalesce(p_code, '') not in ('SV', 'V', 'H') then raise exception 'An award must be coded SV, V or H.' using errcode = '22023'; end if;
  if v_day is null then raise exception 'Enter a valid date.' using errcode = '22023'; end if;
  if v_day <= leave_selection_private.today_in(p_department) then
    raise exception '%', format('%s is not after today. Awards can be added from tomorrow on.', leave_selection_private.fmt(v_day)) using errcode = '22023';
  end if;
  if v_over then
    if not leave_selection_private.has_approved_change(p_department, p_firefighter) then
      raise exception 'Over the 5 allowed slots is only for a member whose shift change was approved this period.' using errcode = '22023';
    end if;
    if v_note = '' then raise exception 'Say why this special instance over the 5 allowed slots is approved.' using errcode = '22023'; end if;
  end if;
  v_e := leave_selection_private.award_problem(p_department, p_firefighter, v_day, v_over, false);
  if v_e is not null then raise exception '%', v_e using errcode = '22023'; end if;
  if v_over and leave_selection_private.used_on(p_department, v_day) + leave_selection_private.blocked_on(p_department, v_day) < 5 then
    raise exception '%', format('%s still has an open slot. Add the award without "Over the 5 allowed slots".', leave_selection_private.fmt(v_day)) using errcode = '22023';
  end if;
  insert into leave_selection.awards (department_id, period_start, period_end, firefighter_id, day, code, source, battalion, over_cap, note, created_by)
  values (p_department, st.period_start, st.period_end, p_firefighter, v_day, p_code, 'manual', leave_selection_private.batt_on(v_day), v_over, v_note,
          leave_selection_private.actor_id())
  returning id into v_id;
  perform leave_selection_private.write_audit(p_department, 'award_added', 'award', v_id::text,
    jsonb_build_object('firefighter', p_firefighter, 'day', v_day, 'code', p_code, 'over_cap', v_over, 'note', v_note));
  return jsonb_build_object('id', v_id, 'date', to_char(v_day, 'YYYY-MM-DD'), 'code', p_code, 'overCap', v_over);
end;
$$;

-- V7: remove one live award, with a reason. The slot is free again; the award stays in history.
create function leave_selection.remove_award(p_department uuid, p_award bigint, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_reason text := leave_selection_private.note_text(p_reason);
  a leave_selection.awards;
begin
  perform leave_selection_private.require_admin(p_department, true);
  if v_reason = '' then raise exception 'Give a reason for removing this award.' using errcode = '22023'; end if;
  perform leave_selection_private.lock_department(p_department);
  update leave_selection.awards x set status = 'removed', status_at = now(), status_by = leave_selection_private.actor_id(), status_reason = v_reason
   where x.id = p_award and x.department_id = p_department and x.status = 'awarded'
  returning x.* into a;
  if a.id is null then
    raise exception 'That award was not found, or it was already released or removed.' using errcode = '22023';
  end if;
  perform leave_selection_private.write_audit(p_department, 'award_removed', 'award', a.id::text,
    jsonb_build_object('firefighter', a.firefighter_id, 'day', a.day, 'code', a.code, 'over_cap', a.over_cap, 'reason', v_reason));
  return jsonb_build_object('id', a.id, 'status', 'removed');
end;
$$;

-- V3: called by Station Insight as the administrator who clicked "Send deadline notification".
-- Returns the eligible members (active, on an A/B/C shift, no roster problems) with no
-- selection saved, and records that a notice is being sent (a second one within 5 minutes
-- is refused). Sends nothing itself. deadline_passed says whether the deadline day has
-- ended in the department's time zone (the same moment that makes a selection late), so
-- Station Insight words the email truthfully without working out a time zone itself: a
-- notice may still be sent after the deadline, because a late request is still accepted.
create function leave_selection.deadline_notice_recipients(p_department uuid)
returns table (firefighter_id uuid, first_name text, last_name text, email text, deadline date, period_label text, link text,
               deadline_passed boolean)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  st leave_selection.settings;
  v_ids uuid[];
  v_no_email int;
  v_label text;
  v_passed boolean;
begin
  perform leave_selection_private.require_admin(p_department, true);
  perform leave_selection_private.lock_department(p_department);
  st := leave_selection_private.settings_of(p_department);
  if st.deadline is null then raise exception 'Set a deadline first.' using errcode = '22023'; end if;
  if (leave_selection_private.final_of(p_department)).finalized_at is not null then
    raise exception 'Results are posted, so the deadline notice is no longer needed.' using errcode = '22023';
  end if;
  -- the email asks members to select their leave: not while selections are closed
  if st.locked then
    raise exception 'Selections are closed, so members cannot select leave now. Reopen selections on the Administration page before sending the deadline notification.' using errcode = '22023';
  end if;
  -- One send at a time: a notice of the last 5 minutes blocks another while it is being sent
  -- (nothing recorded yet) or once it emailed someone. A notice recorded with nothing sent
  -- (Station Insight refused or failed before any email went out) does not.
  if exists (select 1 from leave_selection.deadline_notices n
              where n.department_id = p_department and n.started_at > now() - interval '5 minutes'
                and (not exists (select 1 from leave_selection.deadline_notice_results x where x.notice_id = n.id)
                     or exists (select 1 from leave_selection.deadline_notice_results x where x.notice_id = n.id and x.status = 'sent'))) then
    raise exception 'A deadline notice was sent less than 5 minutes ago. Wait a few minutes before sending it again.' using errcode = '22023';
  end if;
  -- "No email": no address a mail server can take, by Station Insight's own rule (0302), as
  -- Station Insight decides when it sends.
  select coalesce(array_agg(r.firefighter_id order by r.last_name, r.first_name), '{}'),
         count(*) filter (where not public.is_deliverable_email(lower(btrim(coalesce(f.email, '')))))
    into v_ids, v_no_email
    from leave_selection_private.roster(p_department) r
    join public.firefighters f on f.id = r.firefighter_id
   where cardinality(r.problems) = 0
     and not exists (select 1 from leave_selection.submissions s where s.department_id = p_department and s.firefighter_id = r.firefighter_id);
  if cardinality(v_ids) = 0 then
    raise exception 'Everyone on the leave roster has saved a selection. There is no one to notify.' using errcode = '22023';
  end if;
  v_passed := coalesce(now() >= leave_selection_private.late_after(p_department), false);
  insert into leave_selection.deadline_notices (department_id, period_start, period_end, deadline, recipients, no_email, started_by)
  values (p_department, st.period_start, st.period_end, st.deadline, v_ids, v_no_email, leave_selection_private.actor_id());
  perform leave_selection_private.write_audit(p_department, 'deadline_notice_started', 'settings', 'deadline',
    jsonb_build_object('recipients', cardinality(v_ids), 'no_email', v_no_email, 'deadline', st.deadline, 'deadline_passed', v_passed));
  v_label := case when st.period_start = make_date(extract(year from st.period_start)::int, 1, 1)
                       and st.period_end = make_date(extract(year from st.period_start)::int, 12, 31)
                  then extract(year from st.period_start)::int::text
                  else leave_selection_private.fmt_short(st.period_start) || ' – ' || leave_selection_private.fmt_short(st.period_end) end;
  return query
    select f.id, btrim(coalesce(f.first_name, '')), btrim(coalesce(f.last_name, '')), nullif(btrim(f.email), ''),
           st.deadline, v_label, 'https://bfdleave.stationinsight.com/'::text, v_passed
      from unnest(v_ids) with ordinality u(id, o)
      join public.firefighters f on f.id = u.id
     order by u.o;
end;
$$;

-- V3: what Station Insight reports per member for the notice it just sent (status sent,
-- failed or no_email). Only for the caller's own notice of the last 30 minutes, once.
create function leave_selection.record_deadline_notice(p_department uuid, p_results jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  n leave_selection.deadline_notices;
  v_sent int;
  v_failed int;
  v_none int;
begin
  perform leave_selection_private.require_admin(p_department, true);
  perform leave_selection_private.lock_department(p_department);
  select * into n from leave_selection.deadline_notices x
   where x.department_id = p_department and x.started_by = leave_selection_private.actor_id()
     and x.started_at > now() - interval '30 minutes'
     and not exists (select 1 from leave_selection.deadline_notice_results y where y.notice_id = x.id)
   order by x.id desc limit 1;
  if n.id is null then
    raise exception 'There is no deadline notice of yours waiting to be recorded.' using errcode = '22023';
  end if;
  if jsonb_typeof(p_results) is distinct from 'array' or jsonb_array_length(p_results) > cardinality(n.recipients)
     or exists (select 1 from jsonb_array_elements(p_results) x
                 where jsonb_typeof(x) <> 'object' or coalesce(x ->> 'status', '') not in ('sent', 'failed', 'no_email')
                    or coalesce(x ->> 'firefighter_id', '') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$')
     or exists (select 1 from jsonb_array_elements(p_results) x where not ((x ->> 'firefighter_id')::uuid = any (n.recipients)))
     or (select count(distinct x ->> 'firefighter_id') from jsonb_array_elements(p_results) x) <> jsonb_array_length(p_results) then
    raise exception 'The notice results could not be read.' using errcode = '22023';
  end if;
  insert into leave_selection.deadline_notice_results (notice_id, firefighter_id, status, recorded_by)
  select n.id, (x ->> 'firefighter_id')::uuid, x ->> 'status', leave_selection_private.actor_id() from jsonb_array_elements(p_results) x;
  select count(*) filter (where x ->> 'status' = 'sent'), count(*) filter (where x ->> 'status' = 'failed'), count(*) filter (where x ->> 'status' = 'no_email')
    into v_sent, v_failed, v_none from jsonb_array_elements(p_results) x;
  perform leave_selection_private.write_audit(p_department, 'deadline_notice_sent', 'deadline_notice', n.id::text,
    jsonb_build_object('recipients', cardinality(n.recipients), 'sent', v_sent, 'failed', v_failed, 'no_email', v_none, 'deadline', n.deadline));
  return jsonb_build_object('noticeId', n.id, 'sent', v_sent, 'failed', v_failed, 'noEmail', v_none);
end;
$$;

-- ====================================================================== new doors: members

-- V5/V6: the member's own leave once results are posted — live awards (never labelled over
-- the cap), released or removed ones, open days they may request, the outcomes of rounds,
-- and the reselection form when a shift change opened one.
create function leave_selection.my_leave(p_department uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_tier text := leave_selection_private.require_member(p_department);
  v_ff uuid := leave_selection_private.my_firefighter_id(p_department);
  r record;
  st leave_selection.settings := leave_selection_private.settings_of(p_department);
  v_final boolean := (leave_selection_private.final_of(p_department)).finalized_at is not null;
  v_show boolean;
  v_today date := leave_selection_private.today_in(p_department);
  v_late_after timestamptz := leave_selection_private.late_after(p_department);
  sc leave_selection.shift_changes;
  rs leave_selection.reselections;
  s leave_selection.submissions;
  v_draw jsonb;
  v_mine jsonb;
begin
  v_show := v_final and st.published;
  select x.* into r from leave_selection_private.roster(p_department) x where x.firefighter_id = v_ff;
  if r.firefighter_id is null or cardinality(r.problems) > 0 then
    return jsonb_build_object('member', null, 'tier', v_tier, 'finalized', v_final, 'published', st.published,
      'period', jsonb_build_object('start', to_char(st.period_start, 'YYYY-MM-DD'), 'end', to_char(st.period_end, 'YYYY-MM-DD')),
      'rosterProblems', case when r.firefighter_id is null then jsonb_build_array('no Station Insight roster record is linked to your account')
                             else to_jsonb(r.problems) end);
  end if;
  select * into sc from leave_selection_private.open_change(p_department, v_ff);
  if sc.id is not null then
    select * into rs from leave_selection.reselections x where x.shift_change_id = sc.id order by x.id desc limit 1;
  end if;
  select * into s from leave_selection.submissions x where x.department_id = p_department and x.firefighter_id = v_ff;
  v_draw := case when v_show then leave_selection_private.ledger_results_json(p_department) end;
  v_mine := case when v_show then leave_selection_private.member_outcomes(p_department, v_ff, r.badge, v_draw) end;
  return jsonb_build_object(
    'member', jsonb_build_object('badge', r.badge, 'name', trim(r.first_name || ' ' || r.last_name), 'battalion', r.battalion, 'rank', r.rank),
    'tier', v_tier,
    'period', jsonb_build_object('start', to_char(st.period_start, 'YYYY-MM-DD'), 'end', to_char(st.period_end, 'YYYY-MM-DD')),
    'today', to_char(v_today, 'YYYY-MM-DD'),
    'finalized', v_final,
    'published', st.published,
    'deadline', jsonb_build_object('date', coalesce(to_char(st.deadline, 'YYYY-MM-DD'), ''), 'passed', coalesce(now() >= v_late_after, false)),
    'submitted', s.firefighter_id is not null,
    'submittedLate', coalesce(s.submitted_at >= v_late_after, false),
    'awards', case when v_show then coalesce((select jsonb_agg(jsonb_build_object('date', to_char(a.day, 'YYYY-MM-DD'), 'code', a.code,
                                                'origin', a.source, 'choice', a.sv_choice) order by a.day)
                                              from leave_selection.awards a
                                             where a.department_id = p_department and a.period_start = st.period_start and a.period_end = st.period_end
                                               and a.firefighter_id = v_ff and a.status = 'awarded'), '[]') else '[]'::jsonb end,
    -- released or removed awards ("No longer yours"), less any day the member holds again (an
    -- award added back by hand, an open day, a later round): that day is only awarded leave
    'history', case when v_show then coalesce((select jsonb_agg(jsonb_build_object('date', to_char(a.day, 'YYYY-MM-DD'), 'code', a.code,
                                                'status', a.status, 'at', leave_selection_private.iso_ts(a.status_at)) order by a.day)
                                              from leave_selection.awards a
                                             where a.department_id = p_department and a.period_start = st.period_start and a.period_end = st.period_end
                                               and a.firefighter_id = v_ff and a.status <> 'awarded'
                                               and not exists (select 1 from leave_selection.awards b
                                                                where b.department_id = a.department_id and b.period_start = a.period_start
                                                                  and b.period_end = a.period_end and b.firefighter_id = a.firefighter_id
                                                                  and b.day = a.day and b.status = 'awarded')), '[]') else '[]'::jsonb end,
    -- duty days after today with an open slot (released slots included), where the member has no leave
    'openDays', case when v_show then coalesce((select jsonb_agg(jsonb_build_object('date', to_char(d.d, 'YYYY-MM-DD'), 'open', d.open) order by d.d)
                     from (select g::date as d,
                                  5 - leave_selection_private.used_on(p_department, g::date) - leave_selection_private.blocked_on(p_department, g::date) as open
                             from generate_series(greatest(v_today + 1, st.period_start), st.period_end, interval '1 day') g
                            where leave_selection_private.battalion_on(p_department, v_ff, g::date) = leave_selection_private.batt_on(g::date)) d
                    where d.open > 0
                      and not exists (select 1 from leave_selection.awards a
                                       where a.department_id = p_department and a.period_start = st.period_start and a.period_end = st.period_end
                                         and a.firefighter_id = v_ff and a.day = d.d and a.status = 'awarded')), '[]') else '[]'::jsonb end,
    -- what could not be awarded, less what has since been put right (member_outcomes): a
    -- day the member now holds is only ever shown as awarded leave
    'outcomes', case when v_show then jsonb_build_object(
                  'svReview', coalesce((select jsonb_agg(x ->> 'reason' order by o) from jsonb_array_elements(v_mine -> 'svReview') with ordinality x(x, o)), '[]'),
                  'denied', coalesce((select jsonb_agg(jsonb_build_object('date', x ->> 'date', 'code', x ->> 'code', 'reason', x ->> 'reason') order by o)
                                        from jsonb_array_elements(v_mine -> 'ptoDenied') with ordinality x(x, o)), '[]'))
                else jsonb_build_object('svReview', '[]'::jsonb, 'denied', '[]'::jsonb) end,
    'reselection', case when sc.id is null then jsonb_build_object('open', false)
      else jsonb_build_object('open', true, 'battalion', r.battalion, 'effectiveDate', to_char(sc.effective_date, 'YYYY-MM-DD'),
             'svTaken', leave_selection_private.sv_taken(p_department, v_ff, sc.effective_date),
             'nChoices', leave_selection_private.sv_choices_required(r.hire_date, st.period_start),
             'blocked', leave_selection_private.blocked_of(p_department),
             'submission', case when rs.id is null then null
                                else jsonb_build_object('sv', rs.sv, 'pto', rs.pto, 'svDeclined', rs.sv_declined, 'svFewer', rs.sv_fewer,
                                                        'submittedAt', leave_selection_private.iso_ts(rs.submitted_at)) end) end);
end;
$$;

-- V5 (owner C): a new selection after an approved release, with the draw's form rules
-- (check_submission) on the new battalion, only on or after the effective date, and SV
-- only if none was taken before it. The open-slot round processes it.
create function leave_selection.submit_reselection(p_department uuid, p_badge text, p_sv jsonb, p_pto jsonb, p_sv_declined boolean, p_sv_fewer boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_tier text := leave_selection_private.require_member(p_department);
  v record;
  st leave_selection.settings;
  sc leave_selection.shift_changes;
  v_sv jsonb := coalesce(p_sv, '[]');
  v_pto jsonb := coalesce(p_pto, '[]');
  v_declined boolean := coalesce(p_sv_declined, false);
  v_fewer boolean := coalesce(p_sv_fewer, false) and not coalesce(p_sv_declined, false);
  v_taken boolean;
  v_errors text[];
  v_at timestamptz := now();
  v_new_sv jsonb;
  v_new_pto jsonb;
begin
  if v_tier <> 'full' then
    raise exception 'This department''s subscription does not allow changes right now.' using errcode = '42501';
  end if;
  select * into v from leave_selection_private.member_by_badge(p_department, p_badge);
  if v.firefighter_id is null and coalesce(leave_selection_private.is_admin(p_department), false) then
    return jsonb_build_object('ok', false, 'errors', jsonb_build_array('Unknown badge number.'));
  end if;
  if not coalesce(leave_selection_private.may_act_for(p_department, v.firefighter_id), false) then
    raise exception '%', leave_selection_private.not_yours() using errcode = '42501';
  end if;
  perform leave_selection_private.lock_department(p_department);
  st := leave_selection_private.settings_of(p_department);
  select * into sc from leave_selection_private.open_change(p_department, v.firefighter_id);
  if sc.id is null then
    return jsonb_build_object('ok', false, 'errors', jsonb_build_array('A new selection is open only after a chief approves the release of your awards for a shift change.'));
  end if;
  if jsonb_typeof(v_sv) <> 'array' or jsonb_typeof(v_pto) <> 'array' or jsonb_array_length(v_sv) > 10 or jsonb_array_length(v_pto) > 200
     or exists (select 1 from jsonb_array_elements(v_sv) c
                 where jsonb_typeof(c) <> 'array' or jsonb_array_length(c) > 4
                    or exists (select 1 from jsonb_array_elements(c) x where jsonb_typeof(x) <> 'string' or leave_selection_private.iso_date(x #>> '{}') is null))
     or exists (select 1 from jsonb_array_elements(v_pto) p
                 where jsonb_typeof(p) <> 'object' or jsonb_typeof(p -> 'date') is distinct from 'string'
                    or leave_selection_private.iso_date(p ->> 'date') is null
                    or (p ? 'code' and jsonb_typeof(p -> 'code') <> 'string')) then
    return jsonb_build_object('ok', false, 'errors', jsonb_build_array('Malformed submission.'));
  end if;
  v_taken := leave_selection_private.sv_taken(p_department, v.firefighter_id, sc.effective_date);
  if v_taken and jsonb_array_length(v_sv) > 0 then
    return jsonb_build_object('ok', false, 'errors', jsonb_build_array(
      'Your seniority vacation for this period was already taken before your shift change, so no SV choices can be entered.'));
  end if;
  if v_taken then v_declined := true; v_fewer := false; end if;
  v_errors := leave_selection_private.check_submission(v.battalion, v.hire_date, v_sv, v_pto, st.period_start, st.period_end,
                                                       v_declined, leave_selection_private.blocked_of(p_department), v_fewer);
  v_errors := v_errors || coalesce((
    select array_agg(format('%s is before your shift change takes effect (%s).', leave_selection_private.fmt(d), leave_selection_private.fmt(sc.effective_date)) order by d)
      from (select distinct leave_selection_private.iso_date(x) as d
              from (select jsonb_array_elements_text(c) x from jsonb_array_elements(v_sv) c
                    union all select p ->> 'date' from jsonb_array_elements(v_pto) p) y) z
     where z.d < sc.effective_date), '{}');
  if cardinality(v_errors) > 0 then return jsonb_build_object('ok', false, 'errors', to_jsonb(v_errors)); end if;

  v_new_sv := case when v_declined then '[]'::jsonb else
    coalesce((select jsonb_agg((select jsonb_agg(x order by x collate "C") from jsonb_array_elements_text(c) x) order by o)
                from jsonb_array_elements(v_sv) with ordinality c(c, o)), '[]') end;
  v_new_pto := coalesce((select jsonb_agg(jsonb_build_object('date', p ->> 'date', 'code', p ->> 'code') order by p ->> 'date' collate "C")
                           from jsonb_array_elements(v_pto) p), '[]');
  insert into leave_selection.reselections (department_id, shift_change_id, firefighter_id, sv, pto, sv_declined, sv_fewer, submitted_at, submitted_by)
  values (p_department, sc.id, v.firefighter_id, v_new_sv, v_new_pto, v_declined, v_fewer, v_at, leave_selection_private.actor_id());
  perform leave_selection_private.write_audit(p_department, 'reselection_submitted', 'firefighter', v.firefighter_id::text,
    jsonb_build_object('shift_change_id', sc.id, 'sv_choices', jsonb_array_length(v_new_sv), 'pto_days', jsonb_array_length(v_new_pto),
                       'sv_declined', v_declined, 'sv_taken', v_taken,
                       'for_someone_else', v.firefighter_id is distinct from leave_selection_private.my_firefighter_id(p_department)));
  return jsonb_build_object('ok', true, 'submittedAt', leave_selection_private.iso_ts(v_at));
end;
$$;

-- V6: an open day, first come, first served: after today, the member's own duty day,
-- not blocked, a slot open, no leave of theirs that day. Awarded at once (source 'open_day').
create function leave_selection.request_open_day(p_department uuid, p_day text, p_code text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_tier text := leave_selection_private.require_member(p_department);
  v_ff uuid := leave_selection_private.my_firefighter_id(p_department);
  st leave_selection.settings;
  v_day date := leave_selection_private.iso_date(btrim(coalesce(p_day, '')));
  v_e text;
  v_id bigint;
begin
  if v_tier <> 'full' then
    raise exception 'This department''s subscription does not allow changes right now.' using errcode = '42501';
  end if;
  if v_ff is null or exists (select 1 from leave_selection_private.roster(p_department) r where r.firefighter_id = v_ff and cardinality(r.problems) > 0) then
    raise exception 'Open days are for members on the leave roster. Your Station Insight roster record needs to be fixed first.' using errcode = '42501';
  end if;
  perform leave_selection_private.lock_department(p_department);
  st := leave_selection_private.settings_of(p_department);
  if (leave_selection_private.final_of(p_department)).finalized_at is null or not st.published then
    raise exception 'Open days can be requested after results are posted.' using errcode = '22023';
  end if;
  if coalesce(p_code, '') not in ('V', 'H') then raise exception 'An open day must be coded V or H.' using errcode = '22023'; end if;
  if v_day is null then raise exception 'Enter a valid date.' using errcode = '22023'; end if;
  if v_day <= leave_selection_private.today_in(p_department) then
    raise exception '%', format('%s is not after today. Open days can be requested from tomorrow on.', leave_selection_private.fmt(v_day)) using errcode = '22023';
  end if;
  v_e := leave_selection_private.award_problem(p_department, v_ff, v_day, false, true);
  if v_e is not null then raise exception '%', v_e using errcode = '22023'; end if;
  insert into leave_selection.awards (department_id, period_start, period_end, firefighter_id, day, code, source, battalion, created_by)
  values (p_department, st.period_start, st.period_end, v_ff, v_day, p_code, 'open_day', leave_selection_private.batt_on(v_day),
          leave_selection_private.actor_id())
  returning id into v_id;
  perform leave_selection_private.write_audit(p_department, 'open_day_awarded', 'firefighter', v_ff::text,
    jsonb_build_object('award', v_id, 'day', v_day, 'code', p_code));
  return jsonb_build_object('ok', true, 'date', to_char(v_day, 'YYYY-MM-DD'), 'code', p_code);
end;
$$;

-- ====================================================================== row security and grants

alter table leave_selection.finalisations enable row level security;
alter table leave_selection.awards enable row level security;
alter table leave_selection.shift_changes enable row level security;
alter table leave_selection.reselections enable row level security;
alter table leave_selection.rounds enable row level security;
alter table leave_selection.deadline_notices enable row level security;
alter table leave_selection.deadline_notice_results enable row level security;
-- No policies and no table grants (0001): only the functions reach the data.
revoke all on all tables in schema leave_selection, leave_selection_private from public, anon, authenticated;
revoke all on all sequences in schema leave_selection, leave_selection_private from public, anon, authenticated;

-- Close every function, then open exactly the doors a signed-in person calls (0001's
-- fifteen and this file's eleven). Nothing in the private schema is granted.
revoke execute on all functions in schema leave_selection, leave_selection_private from public, anon, authenticated;
grant execute on function
  leave_selection.second_factor_needed(),
  leave_selection.my_departments(),
  leave_selection.me(uuid),
  leave_selection.info(uuid),
  leave_selection.lookup(uuid, text),
  leave_selection.load_member(uuid, text),
  leave_selection.submit(uuid, text, jsonb, jsonb, boolean, boolean),
  leave_selection.results(uuid, text),
  leave_selection.admin_state(uuid),
  leave_selection.set_setting(uuid, text, boolean),
  leave_selection.set_period(uuid, text, text),
  leave_selection.block_days(uuid, text[], int, text),
  leave_selection.unblock_day(uuid, text),
  leave_selection.save_results(uuid, jsonb),
  leave_selection.clear_selections(uuid),
  -- 0004
  leave_selection.set_deadline(uuid, text, int),
  leave_selection.save_round(uuid, text, text[], jsonb, jsonb, jsonb),
  leave_selection.approve_release(uuid, uuid, text, text),
  leave_selection.dismiss_shift_change(uuid, uuid, text),
  leave_selection.add_award(uuid, uuid, text, text, text, boolean),
  leave_selection.remove_award(uuid, bigint, text),
  leave_selection.deadline_notice_recipients(uuid),
  leave_selection.record_deadline_notice(uuid, jsonb),
  leave_selection.my_leave(uuid),
  leave_selection.submit_reselection(uuid, text, jsonb, jsonb, boolean, boolean),
  leave_selection.request_open_day(uuid, text, text)
to authenticated;

-- ---------------------------------------------------------------------- post-conditions
do $post$
declare
  v_sibling oid := 'leave_selection_private.norm(text)'::regprocedure;   -- from 0001, untouched
  v_name text;
begin
  if exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
              where n.nspname in ('leave_selection', 'leave_selection_private') and c.relkind = 'r' and not c.relrowsecurity) then
    raise exception '0004: a Leave Selection table has no row security';
  end if;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname in ('leave_selection', 'leave_selection_private') and p.prosecdef
                and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')) then
    raise exception '0004: a definer function has no pinned search_path';
  end if;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname in ('leave_selection', 'leave_selection_private')
                and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c = 'search_path=""')) then
    raise exception '0004: a Leave Selection function has a search_path other than empty';
  end if;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname in ('leave_selection', 'leave_selection_private') and has_function_privilege('anon', p.oid, 'execute')) then
    raise exception '0004: anon can call a Leave Selection function';
  end if;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'leave_selection_private' and has_function_privilege('authenticated', p.oid, 'execute')) then
    raise exception '0004: a private function is callable by signed-in users';
  end if;
  -- exactly the reviewed doors, nothing more
  if (select array_agg(p.proname::text order by p.proname) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'leave_selection' and has_function_privilege('authenticated', p.oid, 'execute'))
     is distinct from array['add_award', 'admin_state', 'approve_release', 'block_days', 'clear_selections', 'deadline_notice_recipients',
                            'dismiss_shift_change', 'info', 'load_member', 'lookup', 'me', 'my_departments', 'my_leave',
                            'record_deadline_notice', 'remove_award', 'request_open_day', 'results', 'save_results', 'save_round',
                            'second_factor_needed', 'set_deadline', 'set_period', 'set_setting', 'submit', 'submit_reselection', 'unblock_day'] then
    raise exception '0004: the functions signed-in users may call are not the reviewed list';
  end if;
  -- the doors replaced here are the same functions (no new overloads), definer, same owner
  foreach v_name in array array['leave_selection.info(uuid)', 'leave_selection.submit(uuid,text,jsonb,jsonb,boolean,boolean)',
                                'leave_selection.results(uuid,text)', 'leave_selection.admin_state(uuid)',
                                'leave_selection.set_setting(uuid,text,boolean)', 'leave_selection.set_period(uuid,text,text)',
                                'leave_selection.save_results(uuid,jsonb)', 'leave_selection.clear_selections(uuid)',
                                'leave_selection_private.admin_basis(uuid)'] loop
    if not exists (select 1 from pg_proc p where p.oid = v_name::regprocedure and p.prosecdef
                     and p.proowner = (select x.proowner from pg_proc x where x.oid = v_sibling)) then
      raise exception '0004: % must stay a security definer function with 0001''s owner', v_name;
    end if;
  end loop;
  if (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname in ('leave_selection', 'leave_selection_private')
         and p.proname in ('info', 'submit', 'results', 'admin_state', 'set_setting', 'set_period', 'save_results', 'clear_selections', 'admin_basis')) <> 9 then
    raise exception '0004: a replaced function gained an overload';
  end if;
  -- the ledger keeps its history and its 5 a day
  if (select count(*) from pg_trigger t where t.tgrelid = 'leave_selection.awards'::regclass and not t.tgisinternal
        and t.tgname in ('awards_one_change', 'awards_never_deleted', 'awards_no_truncate', 'awards_five_a_day')) <> 4
     or not exists (select 1 from pg_trigger t where t.tgrelid = 'leave_selection.blocked_days'::regclass and t.tgname = 'blocked_days_leave_awarded') then
    raise exception '0004: the awards ledger is missing a guard';
  end if;
  -- the owner reads what this file reads in Station Insight
  if not has_column_privilege((select x.proowner from pg_proc x where x.oid = v_sibling), 'public.departments', 'timezone', 'select')
     or not has_column_privilege((select x.proowner from pg_proc x where x.oid = v_sibling), 'public.department_members', 'module_access', 'select')
     or not has_column_privilege((select x.proowner from pg_proc x where x.oid = v_sibling), 'public.firefighters', 'email', 'select')
     or not has_function_privilege((select x.proowner from pg_proc x where x.oid = v_sibling), 'public.is_deliverable_email(text)', 'execute') then
    raise exception '0004: the function owner cannot read departments.timezone, department_members.module_access or firefighters.email, or call public.is_deliverable_email';
  end if;
end $post$;

insert into leave_selection.schema_migrations (version) values ('0004_awards_and_changes');
