-- 0001 — Leave Selection foundation: schemas, who may do what, the roster
-- (read live from Station Insight), selections, results, audit.
--
-- ADDITIVE ONLY. Creates two new schemas in the Station Insight project and
-- touches nothing that exists.
--   leave_selection          the only schema a browser's token may reach (functions only).
--   leave_selection_private  helpers and the rules check; never exposed to the Data API.
--
-- THE ROSTER IS STATION INSIGHT'S. Nothing here copies it. Every read goes to
-- public.firefighters (badge, name, rank, shift, station, hire date) and
-- public.member_staffing_profiles (rank effective date) at the moment of the
-- request, so an edit made in Station Insight — or by any other Station
-- Insight module — is what Leave Selection sees on the next page load.
-- Selections are keyed by the roster row's id (firefighters.id), not by badge,
-- so a corrected badge number keeps its member's selections.
--
-- Authorization is decided HERE, not in application code (the same boundary as
-- Map Testing): the application holds no service-role key; every request runs
-- as the signed-in person and these functions decide.
--
-- Reads of Station Insight, by id only: public.departments, department_members,
-- department_modules, firefighters, stations, member_staffing_profiles,
-- auth.mfa_factors. Nothing in public is written. No foreign keys into public.

create schema if not exists leave_selection;
create schema if not exists leave_selection_private;

revoke all on schema leave_selection, leave_selection_private from public, anon, authenticated;
grant usage on schema leave_selection to authenticated;   -- never anon; never the private schema

create table leave_selection.schema_migrations (
  version text primary key,
  applied_at timestamptz not null default now()
);
alter table leave_selection.schema_migrations enable row level security;

-- ====================================================================== identity

-- Has the signed-in person a verified authenticator? (Station Insight's rule:
-- someone who set one up must enter its code.)
create function leave_selection_private.has_second_factor() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from auth.mfa_factors f where f.user_id = auth.uid() and f.status::text = 'verified')
$$;

-- The signed-in person, or NULL. Anonymous sign-ins are never a person here, and
-- neither is a password-only session of someone who set up an authenticator.
create function leave_selection_private.actor_id() returns uuid
language sql stable security definer set search_path = '' as $$
  select case
    when coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then null
    when coalesce(auth.jwt() ->> 'aal', '') = 'aal2' then auth.uid()
    when leave_selection_private.has_second_factor() then null
    else auth.uid()
  end
$$;

-- For the screens: must this session still enter an authenticator code?
create function leave_selection.second_factor_needed() returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null
     and coalesce(auth.jwt() ->> 'aal', '') <> 'aal2'
     and leave_selection_private.has_second_factor()
$$;

-- ====================================================================== departments

-- Leave Selection is offered to these departments only (Baytown). Data, not code:
-- the owner adds a row; a department that is not here gets nothing, even if the
-- module were switched on for it in Station Insight.
create table leave_selection.allowed_departments (
  department_id uuid primary key,
  note text not null default '',
  added_at timestamptz not null default now()
);

-- 'full' | 'read_only' | 'none'. Mirrors Station Insight: the department must be
-- allowed here, active, subscribed, and have the Leave Selection module switched
-- on. Compared as text so this file does not depend on the enum value existing.
create function leave_selection_private.department_tier(p_department uuid) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select case when d.subscription_status::text in ('trialing', 'active') then 'full'
                when d.subscription_status::text = 'past_due' then 'read_only'
                else 'none' end
      from public.departments d
     where d.id = p_department and d.active
       and exists (select 1 from leave_selection.allowed_departments a where a.department_id = d.id)
       and exists (select 1 from public.department_modules m
                    where m.department_id = d.id and m.enabled and m.module::text = 'leave_selection')
  ), 'none')
$$;

-- Station Insight's answer to "is this person an active member, and at what level".
-- No platform-administrator shortcut.
create function leave_selection_private.membership_role(p_department uuid) returns text
language sql stable security definer set search_path = '' as $$
  select m.role::text
    from public.department_members m
   where m.department_id = p_department
     and m.user_id = leave_selection_private.actor_id()
     and m.active
   limit 1
$$;

-- The caller's own roster row in a department.
create function leave_selection_private.my_firefighter_id(p_department uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select f.id
    from public.firefighters f
   where f.department_id = p_department
     and f.profile_id = leave_selection_private.actor_id()
     and f.active and f.deleted_at is null
   order by f.created_at
   limit 1
$$;

-- ====================================================================== the roster (live)

-- Letters only, lower case: "Battalion Chief" -> "battalionchief". Same idea as rules.js norm().
create function leave_selection_private.norm(p text) returns text
language sql immutable set search_path = '' as $$
  select regexp_replace(lower(coalesce(p, '')), '[^a-z]', '', 'g')
$$;

-- A roster badge as the leave rules use it: 1-4 digits, zero padded to 4; else NULL.
create function leave_selection_private.badge4(p text) returns text
language sql immutable set search_path = '' as $$
  select case when btrim(coalesce(p, '')) ~ '^[0-9]{1,4}$' then lpad(btrim(p), 4, '0') end
$$;

-- A roster shift as a battalion letter: "A", "a", "A Shift", "B-Battalion" -> A/B/C; else NULL.
create function leave_selection_private.battalion_of(p text) returns text
language sql immutable set search_path = '' as $$
  select case when x in ('A', 'B', 'C') then x end
    from (select upper(regexp_replace(regexp_replace(coalesce(p, ''), '(?i)battalion|batt|shift|platoon', '', 'g'), '[^A-Za-z]', '', 'g')) as x) s
$$;

-- Every active member of the department's Station Insight roster, as the leave
-- rules need them, with what (if anything) keeps them off the leave roster.
-- Rank date: the staffing profile's rank effective date; blank counts from the
-- hire date (the original site's rule for a blank Rank Date).
create function leave_selection_private.roster(p_department uuid)
returns table (firefighter_id uuid, user_id uuid, badge text, first_name text, last_name text, battalion text,
               rank text, hire_date date, rank_date date, rank_date_from_hire boolean, station_id uuid,
               station_name text, problems text[])
language sql stable security definer set search_path = '' as $$
  with r as (
    select f.id, f.profile_id, leave_selection_private.badge4(f.badge_number) as b4, nullif(btrim(f.badge_number), '') as raw_badge,
           btrim(coalesce(f.first_name, '')) as first_name, btrim(coalesce(f.last_name, '')) as last_name,
           leave_selection_private.battalion_of(f.shift) as batt, btrim(coalesce(f.rank, '')) as rank,
           coalesce(f.hire_date, sp.hire_date) as hire, sp.rank_effective_date as rdate,
           f.station_id, s.name as station_name
      from public.firefighters f
      left join lateral (select p.hire_date, p.rank_effective_date from public.member_staffing_profiles p
                          where p.firefighter_id = f.id order by p.id limit 1) sp on true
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

-- ====================================================================== roles

-- Who administers Leave Selection, decided from the same Station Insight roster:
-- a member whose roster rank matches a rule (optionally only at one station).
-- Baytown: Battalion, Division and Assistant Chiefs and the Fire Chief at any
-- station; Captains assigned to the South Command station (one per shift).
create table leave_selection.admin_rules (
  id uuid primary key default gen_random_uuid(),
  department_id uuid not null,
  rank_key text not null check (rank_key ~ '^[a-z]+$'),   -- leave_selection_private.norm(rank)
  station_id uuid,                                         -- null = any station
  note text not null default '',
  created_at timestamptz not null default now()
);
create unique index admin_rules_one on leave_selection.admin_rules (department_id, rank_key, coalesce(station_id, '00000000-0000-0000-0000-000000000000'::uuid));

-- Individual grants, for someone no rule covers. Revoked, never deleted.
create table leave_selection.role_assignments (
  id uuid primary key default gen_random_uuid(),
  department_id uuid not null,
  user_id uuid not null,
  role text not null default 'admin' check (role in ('admin')),
  reason text not null default '',
  granted_by uuid not null,
  granted_at timestamptz not null default now(),
  revoked_by uuid,
  revoked_at timestamptz,
  check ((revoked_at is null) = (revoked_by is null))
);
create unique index role_assignments_one_live on leave_selection.role_assignments (department_id, user_id, role) where revoked_at is null;

-- Why the caller administers Leave Selection in this department, or NULL if they do not.
-- Checked on every request; never cached in a token.
create function leave_selection_private.admin_basis(p_department uuid) returns text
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
  if exists (select 1 from leave_selection.role_assignments a
              where a.department_id = p_department and a.user_id = leave_selection_private.actor_id()
                and a.revoked_at is null and a.role = 'admin') then
    return 'granted by name';
  end if;
  return null;
end;
$$;

create function leave_selection_private.is_admin(p_department uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select leave_selection_private.admin_basis(p_department) is not null
$$;

-- ====================================================================== the selection

create table leave_selection.settings (
  department_id uuid primary key,
  period_start date not null,
  period_end date not null,
  locked boolean not null default false,
  published boolean not null default false,
  last_run timestamptz,
  updated_at timestamptz not null default now(),
  check (period_end >= period_start)
);

create table leave_selection.blocked_days (
  department_id uuid not null,
  day date not null,
  slots int not null check (slots between 1 and 5),
  note text not null default '' check (length(note) <= 80),
  primary key (department_id, day)
);

-- One current selection per member (the roster row), and every version kept.
create table leave_selection.submissions (
  department_id uuid not null,
  firefighter_id uuid not null,
  sv jsonb not null default '[]',          -- [["2027-01-04","2027-01-05"], ...] ranked
  pto jsonb not null default '[]',         -- [{"date":"2027-02-01","code":"V"}, ...]
  sv_declined boolean not null default false,
  sv_fewer boolean not null default false,
  submitted_at timestamptz not null default now(),
  submitted_by uuid not null,
  primary key (department_id, firefighter_id)
);

create table leave_selection.submission_history (
  id bigint generated always as identity primary key,
  department_id uuid not null,
  firefighter_id uuid not null,
  sv jsonb not null,
  pto jsonb not null,
  sv_declined boolean not null,
  sv_fewer boolean not null,
  submitted_at timestamptz not null,
  submitted_by uuid not null,
  event text not null default 'submitted' check (event in ('submitted', 'cleared'))
);
create index submission_history_member on leave_selection.submission_history (department_id, firefighter_id, id);

-- The last sort-and-assign. Entries name members by roster id ("ff"), shown by
-- their current badge when read.
create table leave_selection.results (
  department_id uuid primary key,
  awards jsonb not null default '[]',
  sv_review jsonb not null default '[]',
  pto_denied jsonb not null default '[]',
  saved_at timestamptz not null default now(),
  saved_by uuid not null
);

-- ====================================================================== audit

create table leave_selection.audit_logs (
  id bigint generated always as identity primary key,
  department_id uuid not null,
  actor_user_id uuid,
  action text not null,
  target_type text not null,
  target_id text,
  detail jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index audit_logs_department on leave_selection.audit_logs (department_id, created_at desc);

create function leave_selection_private.refuse_change() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'The Leave Selection history cannot be changed or removed.' using errcode = '42501';
end;
$$;
create trigger audit_logs_append_only before update or delete on leave_selection.audit_logs
  for each row execute function leave_selection_private.refuse_change();
create trigger audit_logs_no_truncate before truncate on leave_selection.audit_logs
  for each statement execute function leave_selection_private.refuse_change();
create trigger submission_history_append_only before update or delete on leave_selection.submission_history
  for each row execute function leave_selection_private.refuse_change();
create trigger submission_history_no_truncate before truncate on leave_selection.submission_history
  for each statement execute function leave_selection_private.refuse_change();

create function leave_selection_private.write_audit(p_department uuid, p_action text, p_target_type text, p_target_id text, p_detail jsonb default '{}')
returns void language sql security definer set search_path = '' as $$
  insert into leave_selection.audit_logs (department_id, actor_user_id, action, target_type, target_id, detail)
  values (p_department, leave_selection_private.actor_id(), p_action, p_target_type, p_target_id, coalesce(p_detail, '{}'))
$$;

-- ====================================================================== the rules (port of rules.js)
--
-- A faithful port of BFDRules.checkSubmission and the helpers it uses
-- (public/js/rules.js, unchanged from the original site), with the same
-- messages, so a member's browser and this check always agree. The original
-- Google Sheet backend re-ran rules.js for the same reason: a tampered browser
-- cannot save an invalid selection. tests/parity compares the two on thousands
-- of generated submissions.

-- Rotation: B on 12/9/2026 + 12/10/2026, then C, C, A, A, repeating forever.
create function leave_selection_private.anchor() returns date language sql immutable set search_path = '' as $$ select date '2026-12-09' $$;

create function leave_selection_private.batt_on(d date) returns text
language sql immutable set search_path = '' as $$
  select (array['B', 'B', 'C', 'C', 'A', 'A'])[1 + (((d - leave_selection_private.anchor()) % 6) + 6) % 6]
$$;

create function leave_selection_private.is_day1(d date) returns boolean
language sql immutable set search_path = '' as $$
  select ((((d - leave_selection_private.anchor()) % 6) + 6) % 6) % 2 = 0
$$;

create function leave_selection_private.shift_idx(d date) returns int
language sql immutable set search_path = '' as $$
  select floor((d - leave_selection_private.anchor()) / 6.0)::int * 2 + ((((d - leave_selection_private.anchor()) % 6) + 6) % 6) % 2
$$;

create function leave_selection_private.next_shift(d date) returns date
language sql immutable set search_path = '' as $$
  select d + case when leave_selection_private.is_day1(d) then 1 else 5 end
$$;

-- "Wed 12/09/2026" (rules.js fmt) and "12/09/2026" (fmtShort).
create function leave_selection_private.fmt(d date) returns text
language sql immutable set search_path = '' as $$ select to_char(d, 'Dy MM/DD/YYYY') $$;
create function leave_selection_private.fmt_short(d date) returns text
language sql immutable set search_path = '' as $$ select to_char(d, 'MM/DD/YYYY') $$;

-- A real calendar date written YYYY-MM-DD, or NULL.
create function leave_selection_private.iso_date(p text) returns date
language plpgsql immutable set search_path = '' as $$
declare v date;
begin
  if p is null or p !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then return null; end if;
  begin
    v := to_date(p, 'YYYY-MM-DD');
  exception when others then return null;
  end;
  return case when to_char(v, 'YYYY-MM-DD') = p then v end;
end;
$$;

create function leave_selection_private.check_day(p text, b text, p_start date, p_end date) returns text
language plpgsql immutable set search_path = '' as $$
declare
  d date := leave_selection_private.iso_date(p);
  v_on text;
  v_prev date;
  v_next date;
begin
  if d is null then return 'Enter a valid date.'; end if;
  if p < to_char(p_start, 'YYYY-MM-DD') or p > to_char(p_end, 'YYYY-MM-DD') then
    return format('%s is outside the selection period (%s – %s).', leave_selection_private.fmt(d),
                  leave_selection_private.fmt_short(p_start), leave_selection_private.fmt_short(p_end));
  end if;
  v_on := leave_selection_private.batt_on(d);
  if v_on is distinct from b then
    v_prev := d; v_next := d;
    if b in ('A', 'B', 'C') then
      while leave_selection_private.batt_on(v_prev) <> b loop v_prev := v_prev - 1; end loop;
      while leave_selection_private.batt_on(v_next) <> b loop v_next := v_next + 1; end loop;
    end if;
    return format('%s is %s %s-Battalion day, not %s-Battalion. Your nearest shifts are %s and %s.',
                  leave_selection_private.fmt(d), case when v_on = 'A' then 'an' else 'a' end, v_on, b,
                  leave_selection_private.fmt(v_prev), leave_selection_private.fmt(v_next));
  end if;
  return null;
end;
$$;

-- blocked: {"2027-01-04": {"slots": 5, "note": "Training"}, ...}
create function leave_selection_private.open_slots(p text, p_blocked jsonb) returns int
language sql immutable set search_path = '' as $$
  select greatest(0, 5 - coalesce((p_blocked -> p ->> 'slots')::int, 0))
$$;

create function leave_selection_private.blocked_msg(p text, p_blocked jsonb) returns text
language sql immutable set search_path = '' as $$
  select case when leave_selection_private.open_slots(p, p_blocked) > 0 then null
    else format('%s is blocked: no leave is available that day%s.', leave_selection_private.fmt(leave_selection_private.iso_date(p)),
                case when coalesce(p_blocked -> p ->> 'note', '') <> '' then ' (' || (p_blocked -> p ->> 'note') || ')' else '' end)
  end
$$;

-- days: a JSON array of ISO date strings
create function leave_selection_private.check_sv_block(p_days jsonb, b text, p_start date, p_end date) returns text
language plpgsql immutable set search_path = '' as $$
declare
  v_n int := jsonb_array_length(p_days);
  v_e text;
  v_s text[];
  i int;
begin
  if v_n <> 2 and v_n <> 4 then return 'Seniority vacation must be exactly 2 or 4 shifts.'; end if;
  if (select count(distinct x) from jsonb_array_elements_text(p_days) x) <> v_n then return 'The same date was entered twice.'; end if;
  for i in 0 .. v_n - 1 loop
    v_e := leave_selection_private.check_day(p_days ->> i, b, p_start, p_end);
    if v_e is not null then return v_e; end if;
  end loop;
  select array_agg(x order by x collate "C") into v_s from jsonb_array_elements_text(p_days) x;
  for i in 2 .. v_n loop
    if leave_selection_private.shift_idx(v_s[i]::date) - leave_selection_private.shift_idx(v_s[i - 1]::date) <> 1 then
      return format('%s and %s are not consecutive shifts. The shift after %s is %s.',
                    leave_selection_private.fmt(v_s[i - 1]::date), leave_selection_private.fmt(v_s[i]::date),
                    leave_selection_private.fmt(v_s[i - 1]::date), leave_selection_private.fmt(leave_selection_private.next_shift(v_s[i - 1]::date)));
    end if;
  end loop;
  if not leave_selection_private.is_day1(v_s[1]::date) then
    return format('Seniority vacation must start on day 1 of a tour. %s is day 2; that tour starts %s.',
                  leave_selection_private.fmt(v_s[1]::date), leave_selection_private.fmt(v_s[1]::date - 1));
  end if;
  return null;
end;
$$;

-- Whole years from hire to on (a Feb 29 hire's anniversary is Mar 1).
create function leave_selection_private.years_of_service(p_hire date, p_on date) returns int
language sql immutable set search_path = '' as $$
  select extract(year from p_on)::int - extract(year from p_hire)::int
         - case when to_char(p_on, 'MM-DD') < to_char(p_hire, 'MM-DD') then 1 else 0 end
$$;

-- 5 SV choices under ten years of service on the first day of the period, else 3.
create function leave_selection_private.sv_choices_required(p_hire date, p_start date) returns int
language sql immutable set search_path = '' as $$
  select case when leave_selection_private.years_of_service(p_hire, p_start) < 10 then 5 else 3 end
$$;

-- BFDRules.checkSubmission. Returns the list of problems (empty = valid).
create function leave_selection_private.check_submission(
  p_battalion text, p_hire date, p_sv jsonb, p_pto jsonb, p_start date, p_end date,
  p_declined boolean, p_blocked jsonb, p_fewer boolean)
returns text[] language plpgsql immutable set search_path = '' as $$
declare
  v_errors text[] := '{}';
  v_need int := leave_selection_private.sv_choices_required(p_hire, p_start);
  v_n int := case when jsonb_typeof(p_sv) = 'array' then jsonb_array_length(p_sv) else -1 end;
  v_words text[] := array['Zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six'];
  v_keys text[] := '{}';
  v_seen text[] := '{}';
  v_block jsonb;
  v_sorted text[];
  v_e text;
  v_p jsonb;
  v_date text;
  i int;
  d text;
begin
  if p_declined then
    if v_n > 0 then v_errors := v_errors || 'Seniority vacation was declined, so no SV choices can be entered.'::text; end if;
  elsif p_fewer then
    if not (v_n >= 1 and v_n < v_need) then
      v_errors := v_errors || format('Choose between 1 and %s SV options when declining the rest, or make all %s.', v_need - 1, v_need);
    end if;
  elsif v_n <> v_need then
    v_errors := v_errors || format('%s seniority vacation choices are required.', v_words[v_need + 1]);
  end if;

  for i in 0 .. greatest(v_n, 0) - 1 loop
    v_block := p_sv -> i;
    v_e := leave_selection_private.check_sv_block(v_block, p_battalion, p_start, p_end);
    select array_agg(x order by x collate "C") into v_sorted from jsonb_array_elements_text(v_block) x;
    if v_e is null then
      foreach d in array coalesce(v_sorted, '{}') loop
        v_e := leave_selection_private.blocked_msg(d, p_blocked);
        exit when v_e is not null;
      end loop;
    end if;
    if v_e is not null then v_errors := v_errors || format('SV choice %s: %s', i + 1, v_e); end if;
    v_keys := v_keys || array_to_string(coalesce(v_sorted, '{}'), ',');
  end loop;
  if (select count(distinct k) from unnest(v_keys) k) <> cardinality(v_keys) then
    v_errors := v_errors || 'Each SV choice must be different.'::text;
  end if;

  for v_p in select x from jsonb_array_elements(coalesce(p_pto, '[]')) x loop
    v_date := v_p ->> 'date';
    if (v_p ->> 'code') is distinct from 'V' and (v_p ->> 'code') is distinct from 'H' then
      v_errors := v_errors || format('PTO on %s must be coded V or H.', coalesce(v_date, 'undefined'));
    end if;
    if v_date = any (v_seen) then
      v_errors := v_errors || format('PTO on %s was entered twice.', leave_selection_private.fmt(leave_selection_private.iso_date(v_date)));
    end if;
    v_seen := v_seen || v_date;
    v_e := coalesce(leave_selection_private.check_day(v_date, p_battalion, p_start, p_end), leave_selection_private.blocked_msg(v_date, p_blocked));
    if v_e is not null then v_errors := v_errors || ('PTO: ' || v_e); end if;
  end loop;
  return v_errors;
end;
$$;

-- ====================================================================== internal readers

create function leave_selection_private.settings_of(p_department uuid) returns leave_selection.settings
language plpgsql stable security definer set search_path = '' as $$
declare v leave_selection.settings;
begin
  select * into v from leave_selection.settings where department_id = p_department;
  if not found then
    -- The original sheet's default: the calendar year after the rotation anchor.
    v.department_id := p_department;
    v.period_start := make_date(extract(year from leave_selection_private.anchor())::int + 1, 1, 1);
    v.period_end := make_date(extract(year from leave_selection_private.anchor())::int + 1, 12, 31);
    v.locked := false; v.published := false; v.last_run := null;
  end if;
  return v;
end;
$$;

create function leave_selection_private.blocked_of(p_department uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_object_agg(to_char(b.day, 'YYYY-MM-DD'), jsonb_build_object('slots', b.slots, 'note', b.note)), '{}')
    from leave_selection.blocked_days b where b.department_id = p_department
$$;

-- The leave roster: eligible members as rules.js expects them, keyed by badge.
create function leave_selection_private.members_of(p_department uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_object_agg(r.badge, jsonb_build_object(
           'badge', r.badge, 'first', r.first_name, 'last', r.last_name, 'battalion', r.battalion, 'rank', r.rank,
           'hire_date', to_char(r.hire_date, 'YYYY-MM-DD'), 'rank_date', to_char(r.rank_date, 'YYYY-MM-DD'))), '{}')
    from leave_selection_private.roster(p_department) r
   where cardinality(r.problems) = 0
$$;

create function leave_selection_private.submission_json(s leave_selection.submissions) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('sv', s.sv, 'pto', s.pto, 'svDeclined', s.sv_declined, 'svFewer', s.sv_fewer,
                            'submittedAt', to_char(s.submitted_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
$$;

-- The roster row a badge names, among eligible members; and whether the caller may act for it.
create function leave_selection_private.member_by_badge(p_department uuid, p_badge text)
returns table (firefighter_id uuid, member jsonb, hire_date date, battalion text)
language sql stable security definer set search_path = '' as $$
  select r.firefighter_id,
         jsonb_build_object('badge', r.badge, 'first', r.first_name, 'last', r.last_name, 'battalion', r.battalion, 'rank', r.rank,
           'hire_date', to_char(r.hire_date, 'YYYY-MM-DD'), 'rank_date', to_char(r.rank_date, 'YYYY-MM-DD')),
         r.hire_date, r.battalion
    from leave_selection_private.roster(p_department) r
   where cardinality(r.problems) = 0 and r.badge = btrim(coalesce(p_badge, ''))
$$;

-- Every member-facing request: an active member of an open department. Members act
-- for their own roster row; administrators for anyone. Raises with a readable reason.
create function leave_selection_private.require_member(p_department uuid) returns text
language plpgsql stable security definer set search_path = '' as $$
declare v_tier text;
begin
  if leave_selection_private.actor_id() is null then
    raise exception 'Sign in again.' using errcode = '28000';
  end if;
  v_tier := leave_selection_private.department_tier(p_department);
  if v_tier = 'none' or leave_selection_private.membership_role(p_department) is null then
    raise exception 'Leave Selection is not open to you in this department.' using errcode = '42501';
  end if;
  return v_tier;
end;
$$;

create function leave_selection_private.require_admin(p_department uuid, p_write boolean) returns void
language plpgsql stable security definer set search_path = '' as $$
declare v_tier text := leave_selection_private.require_member(p_department);
begin
  if not leave_selection_private.is_admin(p_department) then
    raise exception 'Leave Selection administration is for the chiefs, the South Command captains and department administrators.' using errcode = '42501';
  end if;
  if p_write and v_tier <> 'full' then
    raise exception 'This department''s subscription does not allow changes right now.' using errcode = '42501';
  end if;
end;
$$;

-- May the caller act for this badge? Their own roster row, or anyone if they administer.
-- Never NULL: someone with no active roster row of their own may act for nobody
-- (independent review B1: NULL here once let such a person act for anyone).
create function leave_selection_private.may_act_for(p_department uuid, p_firefighter uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(p_firefighter is not null and p_firefighter = leave_selection_private.my_firefighter_id(p_department), false)
      or coalesce(leave_selection_private.is_admin(p_department), false)
$$;

create function leave_selection_private.not_yours() returns text
language sql immutable set search_path = '' as $$
  select 'You can only select leave for yourself. That badge number is not the one on your Station Insight roster record.'
$$;

-- ====================================================================== the doors (one per request)

-- Departments the caller may open in Leave Selection.
create function leave_selection.my_departments()
returns table (department_id uuid, department_name text, tier text, is_admin boolean)
language sql stable security definer set search_path = '' as $$
  select d.id, d.name, leave_selection_private.department_tier(d.id), leave_selection_private.is_admin(d.id)
    from public.department_members m
    join public.departments d on d.id = m.department_id
   where m.user_id = leave_selection_private.actor_id() and m.active
     and leave_selection_private.department_tier(d.id) <> 'none'
   order by d.name
$$;

-- Who the caller is here: their own roster record and whether they administer.
create function leave_selection.me(p_department uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_tier text := leave_selection_private.require_member(p_department);
  v_me record;
begin
  select r.* into v_me from leave_selection_private.roster(p_department) r
   where r.firefighter_id = leave_selection_private.my_firefighter_id(p_department);
  return jsonb_build_object(
    'department_id', p_department,
    'department_name', (select d.name from public.departments d where d.id = p_department),
    'tier', v_tier,
    'is_admin', leave_selection_private.is_admin(p_department),
    'admin_basis', leave_selection_private.admin_basis(p_department),
    'name', case when v_me.firefighter_id is null then null else trim(v_me.first_name || ' ' || v_me.last_name) end,
    'badge', case when v_me.firefighter_id is not null and cardinality(v_me.problems) = 0 then v_me.badge end,
    'roster_problems', case when v_me.firefighter_id is null then jsonb_build_array('no Station Insight roster record is linked to your account')
                            else to_jsonb(v_me.problems) end);
end;
$$;

create function leave_selection.info(p_department uuid) returns jsonb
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
    'rosterCount', (select count(*) from leave_selection_private.roster(p_department) r where cardinality(r.problems) = 0));
end;
$$;

-- "Is this you?" — the name for a badge. Members may look up only their own.
create function leave_selection.lookup(p_department uuid, p_badge text) returns text
language plpgsql stable security definer set search_path = '' as $$
declare v record;
begin
  perform leave_selection_private.require_member(p_department);
  select * into v from leave_selection_private.member_by_badge(p_department, p_badge);
  if v.firefighter_id is null then
    if leave_selection_private.is_admin(p_department) then return null; end if;
    raise exception '%', leave_selection_private.not_yours() using errcode = '42501';
  end if;
  if not coalesce(leave_selection_private.may_act_for(p_department, v.firefighter_id), false) then
    raise exception '%', leave_selection_private.not_yours() using errcode = '42501';
  end if;
  return trim((v.member ->> 'first') || ' ' || (v.member ->> 'last'));
end;
$$;

create function leave_selection.load_member(p_department uuid, p_badge text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v record;
  st leave_selection.settings;
  s leave_selection.submissions;
begin
  perform leave_selection_private.require_member(p_department);
  select * into v from leave_selection_private.member_by_badge(p_department, p_badge);
  if v.firefighter_id is null and coalesce(leave_selection_private.is_admin(p_department), false) then return null; end if;
  if not coalesce(leave_selection_private.may_act_for(p_department, v.firefighter_id), false) then
    raise exception '%', leave_selection_private.not_yours() using errcode = '42501';
  end if;
  st := leave_selection_private.settings_of(p_department);
  select * into s from leave_selection.submissions where department_id = p_department and firefighter_id = v.firefighter_id;
  return jsonb_build_object(
    'member', v.member,
    'period', jsonb_build_object('start', to_char(st.period_start, 'YYYY-MM-DD'), 'end', to_char(st.period_end, 'YYYY-MM-DD')),
    'nChoices', leave_selection_private.sv_choices_required(v.hire_date, st.period_start),
    'blocked', leave_selection_private.blocked_of(p_department),
    'locked', st.locked,
    'submission', case when s.firefighter_id is null then null else leave_selection_private.submission_json(s) end);
end;
$$;

-- A member's selections. Checked here with the port of the site's rules.
create function leave_selection.submit(p_department uuid, p_badge text, p_sv jsonb, p_pto jsonb, p_sv_declined boolean, p_sv_fewer boolean)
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
                       'for_someone_else', v.firefighter_id is distinct from leave_selection_private.my_firefighter_id(p_department)));
  return jsonb_build_object('ok', true, 'submittedAt', to_char(v_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
end;
$$;

-- Saved results, with members named by their current badge.
create function leave_selection_private.results_json(p_department uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  with b as (select r.firefighter_id, r.badge from leave_selection_private.roster(p_department) r where r.badge is not null),
  res as (select * from leave_selection.results where department_id = p_department)
  select case when not exists (select 1 from res) then null else jsonb_build_object(
    'awards', coalesce((select jsonb_agg((x - 'ff') || jsonb_build_object('badge', coalesce(b.badge, '')) order by o)
                          from res, jsonb_array_elements(res.awards) with ordinality x(x, o) left join b on b.firefighter_id::text = x ->> 'ff'), '[]'),
    'svReview', coalesce((select jsonb_agg((x - 'ff') || jsonb_build_object('badge', coalesce(b.badge, '')) order by o)
                          from res, jsonb_array_elements(res.sv_review) with ordinality x(x, o) left join b on b.firefighter_id::text = x ->> 'ff'), '[]'),
    'ptoDenied', coalesce((select jsonb_agg((x - 'ff') || jsonb_build_object('badge', coalesce(b.badge, '')) order by o)
                          from res, jsonb_array_elements(res.pto_denied) with ordinality x(x, o) left join b on b.firefighter_id::text = x ->> 'ff'), '[]'))
  end
$$;

create function leave_selection.results(p_department uuid, p_badge text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v record;
  st leave_selection.settings;
  s leave_selection.submissions;
  res jsonb;
  v_review jsonb;
begin
  perform leave_selection_private.require_member(p_department);
  st := leave_selection_private.settings_of(p_department);
  res := leave_selection_private.results_json(p_department);
  if not st.published or res is null then return jsonb_build_object('published', false); end if;
  select * into v from leave_selection_private.member_by_badge(p_department, p_badge);
  if v.firefighter_id is null and coalesce(leave_selection_private.is_admin(p_department), false) then return null; end if;
  if not coalesce(leave_selection_private.may_act_for(p_department, v.firefighter_id), false) then
    raise exception '%', leave_selection_private.not_yours() using errcode = '42501';
  end if;
  select * into s from leave_selection.submissions where department_id = p_department and firefighter_id = v.firefighter_id;
  select x into v_review from jsonb_array_elements(res -> 'svReview') x where x ->> 'badge' = v.member ->> 'badge' limit 1;
  return jsonb_build_object(
    'published', true, 'member', v.member, 'submitted', s.firefighter_id is not null,
    'svDeclined', coalesce(s.sv_declined, false),
    'awards', coalesce((select jsonb_agg(x order by x ->> 'date' collate "C") from jsonb_array_elements(res -> 'awards') x
                         where x ->> 'badge' = v.member ->> 'badge'), '[]'),
    'denied', coalesce((select jsonb_agg(x order by o) from jsonb_array_elements(res -> 'ptoDenied') with ordinality x(x, o)
                         where x ->> 'badge' = v.member ->> 'badge'), '[]'),
    'svReview', v_review ->> 'reason');
end;
$$;

-- ---------------------------------------------------------------------- administration

-- Everything the administration page shows, the roster read live from Station Insight.
create function leave_selection.admin_state(p_department uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  st leave_selection.settings;
begin
  perform leave_selection_private.require_admin(p_department, false);
  st := leave_selection_private.settings_of(p_department);
  return jsonb_build_object(
    'settings', jsonb_build_object('periodStart', to_char(st.period_start, 'YYYY-MM-DD'), 'periodEnd', to_char(st.period_end, 'YYYY-MM-DD'),
       'locked', st.locked, 'published', st.published,
       'lastRun', coalesce(to_char(st.last_run at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), '')),
    'members', leave_selection_private.members_of(p_department),
    'submissions', coalesce((select jsonb_object_agg(r.badge, leave_selection_private.submission_json(s))
                               from leave_selection.submissions s
                               join leave_selection_private.roster(p_department) r on r.firefighter_id = s.firefighter_id and cardinality(r.problems) = 0
                              where s.department_id = p_department), '{}'),
    'blocked', leave_selection_private.blocked_of(p_department),
    'results', case when st.last_run is null then null else leave_selection_private.results_json(p_department) end,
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
                     else 'granted by name' end as basis
           from public.department_members m
           left join public.firefighters f on f.department_id = m.department_id and f.profile_id = m.user_id and f.active and f.deleted_at is null
           left join leave_selection.admin_rules ar on ar.department_id = m.department_id and f.id is not null
                 and ar.rank_key = leave_selection_private.norm(f.rank) and (ar.station_id is null or ar.station_id = f.station_id)
           left join public.stations s on s.id = ar.station_id
          where m.department_id = p_department and m.active
            and (m.role::text = 'department_admin' or ar.id is not null
                 or exists (select 1 from leave_selection.role_assignments a where a.department_id = m.department_id
                             and a.user_id = m.user_id and a.revoked_at is null))
          order by m.user_id, (m.role::text = 'department_admin') desc, (ar.id is not null) desc
       ) x), '[]'));
end;
$$;

create function leave_selection.set_setting(p_department uuid, p_key text, p_value boolean) returns boolean
language plpgsql security definer set search_path = '' as $$
declare st leave_selection.settings;
begin
  perform leave_selection_private.require_admin(p_department, true);
  if p_key not in ('locked', 'published') then raise exception 'Unknown setting.' using errcode = '22023'; end if;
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

create function leave_selection.set_period(p_department uuid, p_start text, p_end text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  st leave_selection.settings;
  v_start date := leave_selection_private.iso_date(p_start);
  v_end date := leave_selection_private.iso_date(p_end);
begin
  perform leave_selection_private.require_admin(p_department, true);
  if v_start is null or v_end is null or v_end < v_start then raise exception 'Enter a valid start and end date.' using errcode = '22023'; end if;
  if v_end - v_start > 730 then raise exception 'The selection period can be at most two years long.' using errcode = '22023'; end if;
  st := leave_selection_private.settings_of(p_department);
  insert into leave_selection.settings (department_id, period_start, period_end, locked, published, last_run)
  values (p_department, v_start, v_end, st.locked, st.published, st.last_run)
  on conflict (department_id) do update set period_start = excluded.period_start, period_end = excluded.period_end, updated_at = now();
  perform leave_selection_private.write_audit(p_department, 'period_set', 'settings', null,
    jsonb_build_object('start', p_start, 'end', p_end, 'was_start', st.period_start, 'was_end', st.period_end));
  return true;
end;
$$;

create function leave_selection.block_days(p_department uuid, p_dates text[], p_slots int, p_note text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v_note text := left(btrim(coalesce(p_note, '')), 80);
begin
  perform leave_selection_private.require_admin(p_department, true);
  if p_slots is null or p_slots < 1 or p_slots > 5 or p_dates is null or cardinality(p_dates) = 0 or cardinality(p_dates) > 800
     or exists (select 1 from unnest(p_dates) d where leave_selection_private.iso_date(d) is null) then
    raise exception 'Enter a valid date and number of slots.' using errcode = '22023';
  end if;
  insert into leave_selection.blocked_days (department_id, day, slots, note)
  select p_department, leave_selection_private.iso_date(d), p_slots, v_note from (select distinct d from unnest(p_dates) d) x
  on conflict (department_id, day) do update set slots = excluded.slots, note = excluded.note;
  perform leave_selection_private.write_audit(p_department, 'days_blocked', 'blocked_days', null,
    jsonb_build_object('first', (select min(d) from unnest(p_dates) d), 'last', (select max(d) from unnest(p_dates) d),
                       'days', cardinality(p_dates), 'slots', p_slots, 'note', v_note));
  return true;
end;
$$;

create function leave_selection.unblock_day(p_department uuid, p_date text) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  perform leave_selection_private.require_admin(p_department, true);
  delete from leave_selection.blocked_days where department_id = p_department and day = leave_selection_private.iso_date(p_date);
  perform leave_selection_private.write_audit(p_department, 'day_unblocked', 'blocked_days', p_date, '{}');
  return true;
end;
$$;

-- Sort and assign runs in the administrator's browser (rules.js assign, as in the
-- original); this keeps its outcome, names each member by roster id, and closes selections.
create function leave_selection.save_results(p_department uuid, p_results jsonb) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_awards jsonb := coalesce(p_results -> 'awards', '[]');
  v_review jsonb := coalesce(p_results -> 'svReview', '[]');
  v_denied jsonb := coalesce(p_results -> 'ptoDenied', '[]');
  v_map jsonb;
  v_unknown text;
begin
  perform leave_selection_private.require_admin(p_department, true);
  if jsonb_typeof(v_awards) <> 'array' or jsonb_typeof(v_review) <> 'array' or jsonb_typeof(v_denied) <> 'array'
     or jsonb_array_length(v_awards) > 50000 or jsonb_array_length(v_review) > 5000 or jsonb_array_length(v_denied) > 50000 then
    raise exception 'The results could not be read.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('leave_selection:' || p_department::text, 0));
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
  insert into leave_selection.results as r (department_id, awards, sv_review, pto_denied, saved_at, saved_by)
  values (p_department,
    coalesce((select jsonb_agg(jsonb_build_object('ff', v_map ->> (x ->> 'badge'), 'date', x ->> 'date', 'code', x ->> 'code', 'source', x ->> 'source', 'choice', x -> 'choice') order by o)
                from jsonb_array_elements(v_awards) with ordinality x(x, o)), '[]'),
    coalesce((select jsonb_agg(jsonb_build_object('ff', v_map ->> (x ->> 'badge'), 'reason', x ->> 'reason', 'choices', coalesce(x -> 'choices', '[]')) order by o)
                from jsonb_array_elements(v_review) with ordinality x(x, o)), '[]'),
    coalesce((select jsonb_agg(jsonb_build_object('ff', v_map ->> (x ->> 'badge'), 'date', x ->> 'date', 'code', x ->> 'code', 'reason', x ->> 'reason') order by o)
                from jsonb_array_elements(v_denied) with ordinality x(x, o)), '[]'),
    now(), leave_selection_private.actor_id())
  on conflict (department_id) do update set awards = excluded.awards, sv_review = excluded.sv_review,
    pto_denied = excluded.pto_denied, saved_at = excluded.saved_at, saved_by = excluded.saved_by;
  insert into leave_selection.settings as s (department_id, period_start, period_end, locked, published, last_run)
  select p_department, st.period_start, st.period_end, true, st.published, now() from leave_selection_private.settings_of(p_department) st
  on conflict (department_id) do update set locked = true, last_run = now(), updated_at = now();
  perform leave_selection_private.write_audit(p_department, 'sort_and_assign_saved', 'results', null,
    jsonb_build_object('awards', jsonb_array_length(v_awards), 'sv_review', jsonb_array_length(v_review), 'pto_denied', jsonb_array_length(v_denied)));
  return true;
end;
$$;

create function leave_selection.clear_selections(p_department uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v_n int;
begin
  perform leave_selection_private.require_admin(p_department, true);
  perform pg_advisory_xact_lock(hashtextextended('leave_selection:' || p_department::text, 0));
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

-- ---------------------------------------------------------------------- administrators by name
-- There is no API door for naming an administrator (review S4). Station Insight staff
-- add one, when ever needed, as the database owner:
--   insert into leave_selection.role_assignments (department_id, user_id, role, reason)
--   values ('<department id>', '<auth user id>', 'admin', '<why>');
-- and end it by setting revoked_at. Rank and South Command rules (0002) cover the owner's list.

-- ====================================================================== row security and grants

alter table leave_selection.allowed_departments enable row level security;
alter table leave_selection.admin_rules enable row level security;
alter table leave_selection.role_assignments enable row level security;
alter table leave_selection.settings enable row level security;
alter table leave_selection.blocked_days enable row level security;
alter table leave_selection.submissions enable row level security;
alter table leave_selection.submission_history enable row level security;
alter table leave_selection.results enable row level security;
alter table leave_selection.audit_logs enable row level security;
-- No policies and no table grants: signed-in people reach the data only through
-- the functions above, which decide what each may see and do.
revoke all on all tables in schema leave_selection, leave_selection_private from public, anon, authenticated;
revoke all on all sequences in schema leave_selection, leave_selection_private from public, anon, authenticated;

-- Functions are executable by PUBLIC by default. Close that, then open exactly
-- the doors a signed-in person calls. Nothing in the private schema is granted.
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
  leave_selection.clear_selections(uuid)
to authenticated;

-- ---------------------------------------------------------------------- post-conditions
do $post$
begin
  if exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
              where n.nspname in ('leave_selection', 'leave_selection_private') and c.relkind = 'r' and not c.relrowsecurity) then
    raise exception '0001: a Leave Selection table has no row security';
  end if;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname in ('leave_selection', 'leave_selection_private') and p.prosecdef
                and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')) then
    raise exception '0001: a definer function has no pinned search_path';
  end if;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname in ('leave_selection', 'leave_selection_private') and has_function_privilege('anon', p.oid, 'execute')) then
    raise exception '0001: anon can call a Leave Selection function';
  end if;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'leave_selection_private' and has_function_privilege('authenticated', p.oid, 'execute')) then
    raise exception '0001: a private function is callable by signed-in users';
  end if;
  -- exactly the reviewed doors, nothing more
  if (select array_agg(p.proname::text order by p.proname) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'leave_selection' and has_function_privilege('authenticated', p.oid, 'execute'))
     is distinct from array['admin_state', 'block_days', 'clear_selections', 'info', 'load_member', 'lookup', 'me', 'my_departments',
                            'results', 'save_results', 'second_factor_needed', 'set_period', 'set_setting', 'submit', 'unblock_day'] then
    raise exception '0001: the functions signed-in users may call are not the reviewed list';
  end if;
  -- The authenticator rule must see every authenticator (review S3): the owner of these
  -- functions reads auth.mfa_factors past its row security.
  if not has_table_privilege(current_user, 'auth.mfa_factors', 'select')
     or not ((select r.rolbypassrls or r.rolsuper from pg_roles r where r.rolname = current_user)
             or not (select c.relrowsecurity from pg_class c where c.oid = 'auth.mfa_factors'::regclass)) then
    raise exception '0001: the function owner cannot see every row of auth.mfa_factors; the authenticator check would let people through';
  end if;
end $post$;

insert into leave_selection.schema_migrations (version) values ('0001_foundation');
