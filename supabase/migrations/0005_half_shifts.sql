-- 0005 — Half-shift leave: the original site's update of 2026-12-17
-- (texasfirehat/bfd-leave-selection 358c3b2, "half shifts: AM/PM slots, half blocks").
--
-- In plain words:
--   * Single PTO can be the full shift or only its AM or PM half. Seniority vacation is always
--     full shifts.
--   * Each half of a shift has 5 leave slots. A full-shift leave uses one AM and one PM slot;
--     a half-shift leave one slot in its half.
--   * An administrator blocks slots for the full shift or only its AM or PM half.
--   * The database's copy of the submission check (check_submission, parity-tested against
--     public/js/rules.js) says exactly what the new rules say, with the same messages.
--   * The awards ledger keeps each award's part (full, AM or PM) and counts the 5 slots per
--     half: at posting, in every function that adds an award, and in the ledger's own trigger.
--   * Open days and awards added by hand can be a full shift or one half.
--   * Everything awarded or selected before this update is a full shift, as before.
--
-- ADDITIVE. Two columns on blocked_days (am, pm; slots stays and is the full shift's count),
-- one on awards (part). Functions are replaced with create or replace (same names, arguments,
-- results, owner, grants, security definer, empty search_path), except four whose arguments
-- grow by one optional argument: block_days, add_award and request_open_day (p_part, default
-- 'full', so every earlier call means what it meant), and the private award_problem. Those are
-- dropped and created again, and the grants are opened again exactly as before (checked below).

-- ---------------------------------------------------------------------- pre-conditions
do $pre$
begin
  if not exists (select 1 from leave_selection.schema_migrations where version = '0004_awards_and_changes') then
    raise exception '0005: apply 0004_awards_and_changes first; nothing was changed.';
  end if;
end $pre$;

-- ====================================================================== tables

-- Blocked slots per half. slots stays: the slots a full shift sees blocked (the larger half).
alter table leave_selection.blocked_days add column am int, add column pm int;
update leave_selection.blocked_days set am = slots, pm = slots;
alter table leave_selection.blocked_days
  alter column am set not null, alter column pm set not null,
  add constraint blocked_days_halves check (am between 0 and 5 and pm between 0 and 5 and greatest(am, pm) between 1 and 5),
  add constraint blocked_days_slots_is_larger_half check (slots = greatest(am, pm));

-- The part of the shift an award covers. Seniority vacation is always the full shift.
alter table leave_selection.awards
  add column part text not null default 'full',
  add constraint awards_part check (part in ('full', 'AM', 'PM')),
  add constraint awards_sv_full_shift check (code <> 'SV' or part = 'full');

-- ====================================================================== the rules (rules.js, 358c3b2)

-- partOf: "AM" or "PM" (any case, blank space around it); anything else is the full shift.
create function leave_selection_private.part_of(p jsonb) returns text
language sql immutable set search_path = '' as $$
  select case when jsonb_typeof(p) = 'string'
                   and upper(regexp_replace(p #>> '{}', '^[[:space:]]+|[[:space:]]+$', '', 'g')) in ('AM', 'PM')
              then upper(regexp_replace(p #>> '{}', '^[[:space:]]+|[[:space:]]+$', '', 'g')) else 'full' end
$$;

-- blockOf: slots blocked in one half of a day. blocked = {iso: {am, pm, note}}; an older {slots}
-- counts for both halves (rules.js: am/pm missing, null or "" falls back to slots).
create function leave_selection_private.block_half(p text, p_blocked jsonb, p_half text) returns int
language sql immutable set search_path = '' as $$
  select case when jsonb_typeof(p_blocked -> p) is distinct from 'object' then 0
              when jsonb_typeof(p_blocked -> p -> lower(p_half)) is null or jsonb_typeof(p_blocked -> p -> lower(p_half)) = 'null'
                   or (p_blocked -> p -> lower(p_half)) = '""'::jsonb
              then coalesce(nullif(p_blocked -> p ->> 'slots', '')::numeric, 0)::int
              else (p_blocked -> p ->> lower(p_half))::numeric::int end
$$;

-- openSlots: slots left after blocks; for a full shift, the tighter half.
drop function leave_selection_private.open_slots(text, jsonb);
create function leave_selection_private.open_slots(p text, p_blocked jsonb, p_part text) returns int
language sql immutable set search_path = '' as $$
  select greatest(0, 5 - case p_part when 'AM' then leave_selection_private.block_half(p, p_blocked, 'AM')
                                     when 'PM' then leave_selection_private.block_half(p, p_blocked, 'PM')
                                     else greatest(leave_selection_private.block_half(p, p_blocked, 'AM'),
                                                   leave_selection_private.block_half(p, p_blocked, 'PM')) end)
$$;

-- blockedMsg, word for word.
drop function leave_selection_private.blocked_msg(text, jsonb);
create function leave_selection_private.blocked_msg(p text, p_blocked jsonb, p_part text) returns text
language plpgsql immutable set search_path = '' as $$
declare
  v_am int := leave_selection_private.block_half(p, p_blocked, 'AM');
  v_pm int := leave_selection_private.block_half(p, p_blocked, 'PM');
  v_note text := coalesce(p_blocked -> p ->> 'note', '');
  v_h text;
  v_day text;
begin
  if leave_selection_private.open_slots(p, p_blocked, p_part) > 0 then return null; end if;
  v_note := case when v_note <> '' then ' (' || v_note || ')' else '' end;
  v_day := leave_selection_private.fmt(leave_selection_private.iso_date(p));
  if v_am >= 5 and v_pm >= 5 then
    return format('%s is blocked: no leave is available that day%s.', v_day, v_note);
  end if;
  v_h := case when v_am >= 5 then 'AM' else 'PM' end;
  if p_part not in ('AM', 'PM') then
    return format('The %s half of %s is blocked%s, so a full shift can''t be taken; only the %s half is open.',
                  v_h, v_day, v_note, case when v_h = 'AM' then 'PM' else 'AM' end);
  end if;
  return format('The %s half of %s is blocked: no leave is available then%s.', v_h, v_day, v_note);
end;
$$;

-- BFDRules.checkSubmission (358c3b2). Same as 0001's, plus the part of each PTO day.
create or replace function leave_selection_private.check_submission(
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
        v_e := leave_selection_private.blocked_msg(d, p_blocked, 'full');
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
    -- rules.js: part missing, null, "", "full", "AM" or "PM"
    if v_p ? 'part' and jsonb_typeof(v_p -> 'part') <> 'null'
       and not (jsonb_typeof(v_p -> 'part') = 'string' and (v_p ->> 'part') in ('', 'full', 'AM', 'PM')) then
      v_errors := v_errors || format('PTO on %s must be a full shift, AM half or PM half.', coalesce(v_date, 'undefined'));
    end if;
    if v_date = any (v_seen) then
      v_errors := v_errors || format('PTO on %s was entered twice.', leave_selection_private.fmt(leave_selection_private.iso_date(v_date)));
    end if;
    v_seen := v_seen || v_date;
    v_e := coalesce(leave_selection_private.check_day(v_date, p_battalion, p_start, p_end),
                    leave_selection_private.blocked_msg(v_date, p_blocked, leave_selection_private.part_of(v_p -> 'part')));
    if v_e is not null then v_errors := v_errors || ('PTO: ' || v_e); end if;
  end loop;
  return v_errors;
end;
$$;

-- A PTO list as it is kept: {date, code, part}, by date.
create function leave_selection_private.pto_kept(p_pto jsonb) returns jsonb
language sql immutable set search_path = '' as $$
  select coalesce((select jsonb_agg(jsonb_build_object('date', p ->> 'date', 'code', p ->> 'code', 'part', leave_selection_private.part_of(p -> 'part'))
                                    order by p ->> 'date' collate "C")
                     from jsonb_array_elements(p_pto) p), '[]')
$$;

-- The sheet backend's shape check, plus: a part, when given, is text (or null).
create function leave_selection_private.malformed(p_sv jsonb, p_pto jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select jsonb_typeof(p_sv) <> 'array' or jsonb_typeof(p_pto) <> 'array' or jsonb_array_length(p_sv) > 10 or jsonb_array_length(p_pto) > 200
      or exists (select 1 from jsonb_array_elements(p_sv) c
                  where jsonb_typeof(c) <> 'array' or jsonb_array_length(c) > 4
                     or exists (select 1 from jsonb_array_elements(c) x where jsonb_typeof(x) <> 'string' or leave_selection_private.iso_date(x #>> '{}') is null))
      or exists (select 1 from jsonb_array_elements(p_pto) p
                  where jsonb_typeof(p) <> 'object' or jsonb_typeof(p -> 'date') is distinct from 'string'
                     or leave_selection_private.iso_date(p ->> 'date') is null
                     or (p ? 'code' and jsonb_typeof(p -> 'code') <> 'string')
                     or (p ? 'part' and jsonb_typeof(p -> 'part') not in ('string', 'null')))
$$;

-- ====================================================================== readers and helpers

-- The halves a part covers.
create function leave_selection_private.halves(p_part text) returns text[]
language sql immutable set search_path = '' as $$
  select case p_part when 'AM' then array['AM'] when 'PM' then array['PM'] else array['AM', 'PM'] end
$$;

-- "V", or "V-AM" for a half (rules.js codeLabel).
create function leave_selection_private.code_label(p_code text, p_part text) returns text
language sql immutable set search_path = '' as $$
  select case when p_part in ('AM', 'PM') then p_code || '-' || p_part else p_code end
$$;

-- What the pages and rules.js read: {iso: {am, pm, note}}.
create or replace function leave_selection_private.blocked_of(p_department uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_object_agg(to_char(b.day, 'YYYY-MM-DD'), jsonb_build_object('am', b.am, 'pm', b.pm, 'note', b.note)), '{}')
    from leave_selection.blocked_days b where b.department_id = p_department
$$;

-- Slots used in one half of a day in the current period: live awards not over the cap that cover it.
create function leave_selection_private.used_half(p_department uuid, p_day date, p_half text) returns int
language sql stable security definer set search_path = '' as $$
  select count(*)::int from leave_selection.awards a, leave_selection_private.settings_of(p_department) st
   where a.department_id = p_department and a.period_start = st.period_start and a.period_end = st.period_end
     and a.day = p_day and a.status = 'awarded' and not a.over_cap and a.part in ('full', p_half)
$$;

create function leave_selection_private.blocked_half(p_department uuid, p_day date, p_half text) returns int
language sql stable security definer set search_path = '' as $$
  select coalesce((select case p_half when 'AM' then b.am else b.pm end from leave_selection.blocked_days b
                    where b.department_id = p_department and b.day = p_day), 0)
$$;

-- Slots a full shift sees used (the fuller half). Unchanged for full-shift leave.
create or replace function leave_selection_private.used_on(p_department uuid, p_day date) returns int
language sql stable security definer set search_path = '' as $$
  select greatest(leave_selection_private.used_half(p_department, p_day, 'AM'), leave_selection_private.used_half(p_department, p_day, 'PM'))
$$;

-- Open slots for a part of a day: for a full shift, the tighter half.
create function leave_selection_private.open_on(p_department uuid, p_day date, p_part text) returns int
language sql stable security definer set search_path = '' as $$
  select greatest(0, min(5 - leave_selection_private.used_half(p_department, p_day, h) - leave_selection_private.blocked_half(p_department, p_day, h)))::int
    from unnest(leave_selection_private.halves(p_part)) h
$$;

-- Why a member cannot be given leave (a part of) a day, or NULL. 0004's checks, with the 5
-- slots counted per half and blocks per half (rules.js blockedMsg wording).
drop function leave_selection_private.award_problem(uuid, uuid, date, boolean, boolean);
create function leave_selection_private.award_problem(p_department uuid, p_firefighter uuid, p_day date, p_part text, p_over_cap boolean, p_self boolean)
returns text language plpgsql stable security definer set search_path = '' as $$
declare
  st leave_selection.settings := leave_selection_private.settings_of(p_department);
  v_batt text;
  v_on text;
  v_bam int;
  v_bpm int;
  v_uam int;
  v_upm int;
  v_fam boolean;
  v_fpm boolean;
  v_note text;
  v_h text;
  v_part text := case when p_part in ('AM', 'PM') then p_part else 'full' end;
  v_blk text;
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
  v_bam := leave_selection_private.blocked_half(p_department, p_day, 'AM');
  v_bpm := leave_selection_private.blocked_half(p_department, p_day, 'PM');
  if (v_part = 'full' and (v_bam >= 5 or v_bpm >= 5)) or (v_part = 'AM' and v_bam >= 5) or (v_part = 'PM' and v_bpm >= 5) then
    select coalesce(b.note, '') into v_note from leave_selection.blocked_days b where b.department_id = p_department and b.day = p_day;
    v_note := case when coalesce(v_note, '') <> '' then ' (' || v_note || ')' else '' end;
    if v_bam >= 5 and v_bpm >= 5 then
      return format('%s is blocked: no leave is available that day%s.', leave_selection_private.fmt(p_day), v_note);
    end if;
    v_h := case when v_bam >= 5 then 'AM' else 'PM' end;
    if v_part = 'full' then
      return format('The %s half of %s is blocked%s, so a full shift can''t be taken; only the %s half is open.',
                    v_h, leave_selection_private.fmt(p_day), v_note, case when v_h = 'AM' then 'PM' else 'AM' end);
    end if;
    return format('The %s half of %s is blocked: no leave is available then%s.', v_h, leave_selection_private.fmt(p_day), v_note);
  end if;
  if exists (select 1 from leave_selection.awards a
              where a.department_id = p_department and a.period_start = st.period_start and a.period_end = st.period_end
                and a.firefighter_id = p_firefighter and a.day = p_day and a.status = 'awarded') then
    return case when p_self then format('You already have leave on %s.', leave_selection_private.fmt(p_day))
                else format('This member already has leave on %s.', leave_selection_private.fmt(p_day)) end;
  end if;
  if coalesce(p_over_cap, false) then return null; end if;
  v_uam := leave_selection_private.used_half(p_department, p_day, 'AM');
  v_upm := leave_selection_private.used_half(p_department, p_day, 'PM');
  v_fam := v_part in ('full', 'AM') and v_uam + v_bam >= 5;
  v_fpm := v_part in ('full', 'PM') and v_upm + v_bpm >= 5;
  if not (v_fam or v_fpm) then return null; end if;
  if v_fam and v_fpm and v_uam = v_upm and v_bam = v_bpm then
    return format('%s is full (%s on leave%s).', leave_selection_private.fmt(p_day), v_uam,
                  case when v_bam > 0 then format('; %s slot(s) blocked', v_bam) else '' end);
  end if;
  if v_fam and v_fpm then
    return format('%s is full (AM: %s on leave%s; PM: %s on leave%s).', leave_selection_private.fmt(p_day),
                  v_uam, case when v_bam > 0 then format(', %s slot(s) blocked', v_bam) else '' end,
                  v_upm, case when v_bpm > 0 then format(', %s slot(s) blocked', v_bpm) else '' end);
  end if;
  v_h := case when v_fam then 'AM' else 'PM' end;
  v_blk := case when (case when v_fam then v_bam else v_bpm end) > 0
                then format('; %s slot(s) blocked', case when v_fam then v_bam else v_bpm end) else '' end;
  return format('The %s half of %s is full (%s on leave%s)%s.', v_h, leave_selection_private.fmt(p_day),
                case when v_fam then v_uam else v_upm end, v_blk,
                case when v_part = 'full' then format(', so a full shift can''t be taken; only the %s half has a slot open', case when v_fam then 'PM' else 'AM' end) else '' end);
end;
$$;

-- The ledger in the shape of saved results (0004), with each award's part.
create or replace function leave_selection_private.ledger_results_json(p_department uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  with st as (select * from leave_selection_private.settings_of(p_department)),
  b as (select r.firefighter_id, r.badge from leave_selection_private.roster(p_department) r where r.badge is not null),
  draw as (select leave_selection_private.results_json(p_department) as j),
  rd as (select r.* from leave_selection.rounds r, st
          where r.department_id = p_department and r.period_start = st.period_start and r.period_end = st.period_end)
  select jsonb_build_object(
    'awards', coalesce((select jsonb_agg(jsonb_build_object('badge', coalesce(b.badge, ''), 'date', to_char(a.day, 'YYYY-MM-DD'), 'code', a.code,
                                 'source', case when a.code = 'SV' and a.sv_choice is not null then 'SV' else 'PTO' end,
                                 'choice', a.sv_choice, 'origin', a.source, 'part', a.part) order by a.day, b.badge collate "C")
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

-- V1: the first posting (0004), with the 5 slots checked per half and each award's part kept.
create or replace function leave_selection_private.finalize(p_department uuid) returns int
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
  -- the 5 slots of each half, blocked slots counted
  with c as (select (x ->> 'date')::date d, h, count(*)::int n
               from jsonb_array_elements(res.awards) x
               cross join unnest(leave_selection_private.halves(coalesce(x ->> 'part', 'full'))) h
              group by 1, 2),
  w as (select d, h, n, leave_selection_private.blocked_half(p_department, d, h) as blk from c)
  select w.d, w.h, w.n, w.blk,
         coalesce((select o.n = w.n and o.blk = w.blk from w o where o.d = w.d and o.h <> w.h), false) as same
    into v_bad from w where w.n + w.blk > 5 order by w.d, w.h limit 1;
  if found then
    if v_bad.same then
      raise exception '%', format('The results put %s members on leave on %s, where %s slot(s) are blocked: more than the 5 allowed. Run Sort and assign again before posting.',
                                  v_bad.n, leave_selection_private.fmt(v_bad.d), v_bad.blk) using errcode = '22023';
    end if;
    raise exception '%', format('The results put %s members on leave in the %s half of %s, where %s slot(s) are blocked: more than the 5 allowed. Run Sort and assign again before posting.',
                                v_bad.n, v_bad.h, leave_selection_private.fmt(v_bad.d), v_bad.blk) using errcode = '22023';
  end if;
  insert into leave_selection.awards (department_id, period_start, period_end, firefighter_id, day, code, source, sv_choice, battalion, part, created_by)
  select p_department, st.period_start, st.period_end, (x ->> 'ff')::uuid, (x ->> 'date')::date, x ->> 'code', 'draw',
         case when x ->> 'source' = 'SV' then (x ->> 'choice')::int end,
         leave_selection_private.batt_on((x ->> 'date')::date), coalesce(x ->> 'part', 'full'), leave_selection_private.actor_id()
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

-- Only one change is ever made to an award: from awarded to released or removed (the part included).
create or replace function leave_selection_private.awards_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.status <> 'awarded' or new.status not in ('released', 'removed') or new.status_at is null
     or (new.id, new.department_id, new.period_start, new.period_end, new.firefighter_id, new.day, new.code, new.source,
         new.sv_choice, new.battalion, new.over_cap, new.note, new.round_id, new.created_at, new.created_by, new.part)
        is distinct from
        (old.id, old.department_id, old.period_start, old.period_end, old.firefighter_id, old.day, old.code, old.source,
         old.sv_choice, old.battalion, old.over_cap, old.note, old.round_id, old.created_at, old.created_by, old.part) then
    raise exception 'The Leave Selection history cannot be changed or removed.' using errcode = '42501';
  end if;
  return new;
end;
$$;

-- At most 5 on leave in each half of a day, blocked slots counted, over-the-cap awards not.
create or replace function leave_selection_private.awards_capacity() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_used int;
  v_blocked int;
  v_other_used int;
  v_other_blocked int;
  h text;
begin
  if new.status <> 'awarded' or new.over_cap then return null; end if;
  perform leave_selection_private.lock_department(new.department_id);
  foreach h in array leave_selection_private.halves(new.part) loop
    select count(*) into v_used from leave_selection.awards a
     where a.department_id = new.department_id and a.day = new.day and a.status = 'awarded' and not a.over_cap and a.part in ('full', h);
    select coalesce(max(case h when 'AM' then b.am else b.pm end), 0) into v_blocked from leave_selection.blocked_days b
     where b.department_id = new.department_id and b.day = new.day;
    if v_used + v_blocked > 5 then
      select count(*) into v_other_used from leave_selection.awards a
       where a.department_id = new.department_id and a.day = new.day and a.status = 'awarded' and not a.over_cap
         and a.part in ('full', case h when 'AM' then 'PM' else 'AM' end);
      select coalesce(max(case h when 'AM' then b.pm else b.am end), 0) into v_other_blocked from leave_selection.blocked_days b
       where b.department_id = new.department_id and b.day = new.day;
      raise exception '%', format('%s would have %s members on leave with %s slot(s) blocked: more than the 5 allowed.',
                                  case when new.part = 'full' and v_used = v_other_used and v_blocked = v_other_blocked
                                       then leave_selection_private.fmt(new.day)
                                       else format('The %s half of %s', h, leave_selection_private.fmt(new.day)) end,
                                  v_used, v_blocked) using errcode = '22023';
    end if;
  end loop;
  return null;
end;
$$;

-- Blocking slots cannot take a half below the leave already awarded in it.
create or replace function leave_selection_private.blocked_capacity() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_am int;
  v_pm int;
  h text;
  v_used int;
begin
  perform leave_selection_private.lock_department(new.department_id);
  select count(*) filter (where a.part in ('full', 'AM')), count(*) filter (where a.part in ('full', 'PM')) into v_am, v_pm
    from leave_selection.awards a
   where a.department_id = new.department_id and a.day = new.day and a.status = 'awarded' and not a.over_cap;
  if v_am + new.am > 5 or v_pm + new.pm > 5 then
    if v_am = v_pm and new.am = new.pm then
      raise exception '%', format('%s already has %s members on leave, so at most %s slot(s) can be blocked that day. Remove an award first.',
                                  leave_selection_private.fmt(new.day), v_am, 5 - v_am) using errcode = '22023';
    end if;
    h := case when v_am + new.am > 5 then 'AM' else 'PM' end;
    v_used := case h when 'AM' then v_am else v_pm end;
    raise exception '%', format('The %s half of %s already has %s members on leave, so at most %s slot(s) can be blocked in it. Remove an award first.',
                                h, leave_selection_private.fmt(new.day), v_used, 5 - v_used) using errcode = '22023';
  end if;
  return null;
end;
$$;

-- ====================================================================== doors replaced (same arguments)

-- A member's selections (0004), each PTO day kept with its part.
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
  perform pg_advisory_xact_lock(hashtextextended('leave_selection:' || p_department::text, 0));
  st := leave_selection_private.settings_of(p_department);
  if st.locked then return jsonb_build_object('ok', false, 'errors', jsonb_build_array('Selections are closed.')); end if;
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
  if leave_selection_private.malformed(v_sv, v_pto) then
    return jsonb_build_object('ok', false, 'errors', jsonb_build_array('Malformed submission.'));
  end if;
  v_errors := leave_selection_private.check_submission(v.battalion, v.hire_date, v_sv, v_pto, st.period_start, st.period_end,
                                                       v_declined, leave_selection_private.blocked_of(p_department), v_fewer);
  if cardinality(v_errors) > 0 then return jsonb_build_object('ok', false, 'errors', to_jsonb(v_errors)); end if;

  v_new_sv := case when v_declined then '[]'::jsonb else
    coalesce((select jsonb_agg((select jsonb_agg(x order by x collate "C") from jsonb_array_elements_text(c) x) order by o)
                from jsonb_array_elements(v_sv) with ordinality c(c, o)), '[]') end;
  v_new_pto := leave_selection_private.pto_kept(v_pto);
  insert into leave_selection.submissions as s (department_id, firefighter_id, sv, pto, sv_declined, sv_fewer, submitted_at, submitted_by)
  values (p_department, v.firefighter_id, v_new_sv, v_new_pto, v_declined, v_fewer, v_at, leave_selection_private.actor_id())
  on conflict (department_id, firefighter_id) do update
    set sv = excluded.sv, pto = excluded.pto, sv_declined = excluded.sv_declined, sv_fewer = excluded.sv_fewer,
        submitted_at = excluded.submitted_at, submitted_by = excluded.submitted_by;
  insert into leave_selection.submission_history (department_id, firefighter_id, sv, pto, sv_declined, sv_fewer, submitted_at, submitted_by)
  values (p_department, v.firefighter_id, v_new_sv, v_new_pto, v_declined, v_fewer, v_at, leave_selection_private.actor_id());
  perform leave_selection_private.write_audit(p_department, 'selection_submitted', 'firefighter', v.firefighter_id::text,
    jsonb_build_object('sv_choices', jsonb_array_length(v_new_sv), 'pto_days', jsonb_array_length(v_new_pto),
                       'half_days', (select count(*) from jsonb_array_elements(v_new_pto) p where p ->> 'part' <> 'full'),
                       'sv_declined', v_declined, 'sv_fewer', v_fewer,
                       'for_someone_else', v.firefighter_id is distinct from leave_selection_private.my_firefighter_id(p_department),
                       'late', coalesce(v_at >= v_late_after, false) or v_final));
  return jsonb_build_object('ok', true, 'submittedAt', to_char(v_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
end;
$$;

-- A member's results (0004), each award with its part.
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
                                   'choice', a.sv_choice, 'origin', a.source, 'part', a.part) order by a.day)
                            from leave_selection.awards a
                           where a.department_id = p_department and a.period_start = st.period_start and a.period_end = st.period_end
                             and a.firefighter_id = v.firefighter_id and a.status = 'awarded'), '[]')
              else coalesce((select jsonb_agg(x order by x ->> 'date' collate "C") from jsonb_array_elements(res -> 'awards') x
                              where x ->> 'badge' = v.member ->> 'badge'), '[]') end,
    'denied', v_mine -> 'ptoDenied',
    'svReview', v_review ->> 'reason');
end;
$$;

-- Sort and assign's outcome (0004), each award and denied day with its part.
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
  -- Only what rules.js assign() produces: a part is full, AM or PM (missing means full); SV is full.
  if exists (select 1 from jsonb_array_elements(v_awards) x
              where leave_selection_private.iso_date(x ->> 'date') is null
                 or coalesce(x ->> 'code', '') not in ('SV', 'V', 'H')
                 or coalesce(x ->> 'source', '') not in ('SV', 'PTO')
                 or jsonb_typeof(coalesce(x -> 'choice', 'null')) not in ('null', 'number')
                 or (jsonb_typeof(x -> 'choice') = 'number' and (x ->> 'choice') !~ '^[1-9]$')
                 or coalesce(x ->> 'part', 'full') not in ('full', 'AM', 'PM')
                 or (x ->> 'code' = 'SV' and coalesce(x ->> 'part', 'full') <> 'full'))
     or exists (select 1 from jsonb_array_elements(v_denied) x
              where leave_selection_private.iso_date(x ->> 'date') is null
                 or coalesce(x ->> 'code', '') not in ('V', 'H')
                 or coalesce(x ->> 'part', 'full') not in ('full', 'AM', 'PM')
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
    coalesce((select jsonb_agg(jsonb_build_object('ff', v_map ->> (x ->> 'badge'), 'date', x ->> 'date', 'code', x ->> 'code', 'source', x ->> 'source',
                                                  'choice', x -> 'choice', 'part', coalesce(x ->> 'part', 'full')) order by o)
                from jsonb_array_elements(v_awards) with ordinality x(x, o)), '[]'),
    coalesce((select jsonb_agg(jsonb_build_object('ff', v_map ->> (x ->> 'badge'), 'reason', x ->> 'reason', 'choices', coalesce(x -> 'choices', '[]')) order by o)
                from jsonb_array_elements(v_review) with ordinality x(x, o)), '[]'),
    coalesce((select jsonb_agg(jsonb_build_object('ff', v_map ->> (x ->> 'badge'), 'date', x ->> 'date', 'code', x ->> 'code',
                                                  'part', coalesce(x ->> 'part', 'full'), 'reason', x ->> 'reason') order by o)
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

-- V4: one open-slot round (0004), each award and denied day with its part, matched to the
-- member's own request by date, code and part.
create or replace function leave_selection.save_round(p_department uuid, p_kind text, p_requests text[], p_awards jsonb, p_review jsonb, p_denied jsonb)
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
                    or coalesce(x ->> 'part', 'full') not in ('full', 'AM', 'PM')
                    or not ((x ->> 'source' = 'SV' and x ->> 'code' = 'SV' and jsonb_typeof(x -> 'choice') = 'number' and (x ->> 'choice') ~ '^[1-9]$'
                             and coalesce(x ->> 'part', 'full') = 'full')
                         or (x ->> 'source' = 'PTO' and coalesce(x ->> 'code', '') in ('V', 'H') and jsonb_typeof(coalesce(x -> 'choice', 'null')) = 'null')))
     or exists (select 1 from jsonb_array_elements(v_denied) x
                 where jsonb_typeof(x) <> 'object' or jsonb_typeof(x -> 'badge') is distinct from 'string'
                    or leave_selection_private.iso_date(x ->> 'date') is null or coalesce(x ->> 'code', '') not in ('V', 'H')
                    or coalesce(x ->> 'part', 'full') not in ('full', 'AM', 'PM')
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
  -- a PTO award or denial is a day of the member's own request: same date, code and part
  -- (a request kept before half shifts has no part: the full shift)
  select x ->> 'badge' into v_bad
    from (select x from jsonb_array_elements(v_awards) x where x ->> 'source' = 'PTO' union all select x from jsonb_array_elements(v_denied) x) y
   where not exists (select 1 from jsonb_array_elements(v_req -> (x ->> 'badge') -> 'pto') p
                      where p ->> 'date' = x ->> 'date' and p ->> 'code' = x ->> 'code'
                        and leave_selection_private.part_of(p -> 'part') = coalesce(x ->> 'part', 'full')) limit 1;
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
    coalesce((select jsonb_agg(jsonb_build_object('ff', v_req -> (x ->> 'badge') ->> 'ff', 'date', x ->> 'date', 'code', x ->> 'code',
                                                  'part', coalesce(x ->> 'part', 'full'), 'reason', x ->> 'reason') order by o)
                from jsonb_array_elements(v_denied) with ordinality x(x, o)), '[]'),
    leave_selection_private.actor_id())
  returning id into v_round;

  for r in select x, o from jsonb_array_elements(v_awards) with ordinality x(x, o) order by o loop
    v_ff := (v_req -> (r.x ->> 'badge') ->> 'ff')::uuid;
    v_day := leave_selection_private.iso_date(r.x ->> 'date');
    if p_kind = 'reassign' and v_day < (v_req -> (r.x ->> 'badge') ->> 'effective')::date then
      raise exception '%', format('The round cannot be saved (badge %s): %s is before the shift change takes effect. Reload the page and run the round again.',
                                  r.x ->> 'badge', leave_selection_private.fmt(v_day)) using errcode = '22023';
    end if;
    if v_day <= leave_selection_private.today_in(p_department) then
      raise exception '%', format('The round cannot be saved (badge %s): %s is not after today. Reload the page and run the round again.',
                                  r.x ->> 'badge', leave_selection_private.fmt(v_day)) using errcode = '22023';
    end if;
    v_e := leave_selection_private.award_problem(p_department, v_ff, v_day, coalesce(r.x ->> 'part', 'full'), false, false);
    if v_e is not null then
      raise exception '%', format('The round cannot be saved (badge %s): %s Reload the page and run the round again.', r.x ->> 'badge', v_e) using errcode = '22023';
    end if;
    insert into leave_selection.awards (department_id, period_start, period_end, firefighter_id, day, code, source, sv_choice, battalion, part, round_id, created_by)
    values (p_department, st.period_start, st.period_end, v_ff, v_day, r.x ->> 'code', p_kind,
            case when r.x ->> 'source' = 'SV' then (r.x ->> 'choice')::int end,
            leave_selection_private.batt_on(v_day), coalesce(r.x ->> 'part', 'full'), v_round, leave_selection_private.actor_id());
  end loop;

  perform leave_selection_private.write_audit(p_department, 'open_slot_round_saved', 'round', v_round::text,
    jsonb_build_object('kind', p_kind, 'requests', cardinality(v_keys), 'awards', jsonb_array_length(v_awards),
                       'sv_review', jsonb_array_length(v_review), 'pto_denied', jsonb_array_length(v_denied)));
  return jsonb_build_object('roundId', v_round, 'kind', p_kind, 'requests', cardinality(v_keys), 'awards', jsonb_array_length(v_awards));
end;
$$;

-- V5: a new selection after an approved release (0004), each PTO day kept with its part.
create or replace function leave_selection.submit_reselection(p_department uuid, p_badge text, p_sv jsonb, p_pto jsonb, p_sv_declined boolean, p_sv_fewer boolean)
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
  if leave_selection_private.malformed(v_sv, v_pto) then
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
  v_new_pto := leave_selection_private.pto_kept(v_pto);
  insert into leave_selection.reselections (department_id, shift_change_id, firefighter_id, sv, pto, sv_declined, sv_fewer, submitted_at, submitted_by)
  values (p_department, sc.id, v.firefighter_id, v_new_sv, v_new_pto, v_declined, v_fewer, v_at, leave_selection_private.actor_id());
  perform leave_selection_private.write_audit(p_department, 'reselection_submitted', 'firefighter', v.firefighter_id::text,
    jsonb_build_object('shift_change_id', sc.id, 'sv_choices', jsonb_array_length(v_new_sv), 'pto_days', jsonb_array_length(v_new_pto),
                       'sv_declined', v_declined, 'sv_taken', v_taken,
                       'for_someone_else', v.firefighter_id is distinct from leave_selection_private.my_firefighter_id(p_department)));
  return jsonb_build_object('ok', true, 'submittedAt', leave_selection_private.iso_ts(v_at));
end;
$$;

-- Everything the administration page shows (0004), with each award's part, the slots used per
-- half ("usedHalves") and what a released slot's day has open in each half.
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
    'usedSlots', coalesce((select jsonb_object_agg(to_char(a.day, 'YYYY-MM-DD'), greatest(a.am, a.pm))
                             from (select a.day, count(*) filter (where a.part in ('full', 'AM')) as am, count(*) filter (where a.part in ('full', 'PM')) as pm
                                     from leave_selection.awards a
                                    where a.department_id = p_department and a.period_start = st.period_start and a.period_end = st.period_end
                                      and a.status = 'awarded' and not a.over_cap group by a.day) a), '{}'),
    -- 0005: the same per half ("usedSlots" is what a full shift sees: the fuller half)
    'usedHalves', coalesce((select jsonb_object_agg(to_char(a.day, 'YYYY-MM-DD'), jsonb_build_object('am', a.am, 'pm', a.pm))
                             from (select a.day, count(*) filter (where a.part in ('full', 'AM')) as am, count(*) filter (where a.part in ('full', 'PM')) as pm
                                     from leave_selection.awards a
                                    where a.department_id = p_department and a.period_start = st.period_start and a.period_end = st.period_end
                                      and a.status = 'awarded' and not a.over_cap group by a.day) a), '{}'),
    'awards', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'firefighterId', a.firefighter_id, 'badge', coalesce(r.badge, ''),
                                 'name', coalesce(nullif(trim(coalesce(f.first_name, '') || ' ' || coalesce(f.last_name, '')), ''), 'Not on the roster'),
                                 'date', to_char(a.day, 'YYYY-MM-DD'), 'code', a.code, 'origin', a.source, 'choice', a.sv_choice,
                                 'battalion', a.battalion, 'overCap', a.over_cap, 'status', a.status, 'note', a.note, 'part', a.part,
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
                                 'date', to_char(a.day, 'YYYY-MM-DD'), 'code', a.code, 'part', a.part, 'note', a.note) order by a.day, a.id)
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
                                                                    'code', (select a.code from leave_selection.awards a where a.id = fl.award_id),
                                                                    'part', (select a.part from leave_selection.awards a where a.id = fl.award_id))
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
                                 'date', to_char(a.day, 'YYYY-MM-DD'), 'code', a.code, 'part', a.part, 'battalion', a.battalion,
                                 'releasedAt', leave_selection_private.iso_ts(a.status_at), 'reason', a.status_reason, 'shiftChangeId', a.shift_change_id,
                                 -- what is open that day now: for a full shift (the tighter half), and in each half
                                 'openSlots', leave_selection_private.open_on(p_department, a.day, 'full'),
                                 'openAM', leave_selection_private.open_on(p_department, a.day, 'AM'),
                                 'openPM', leave_selection_private.open_on(p_department, a.day, 'PM'))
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

-- V5/V6: the member's own leave (0004), with parts, and open days that have a slot open in
-- either half.
create or replace function leave_selection.my_leave(p_department uuid) returns jsonb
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
                                                'origin', a.source, 'choice', a.sv_choice, 'part', a.part) order by a.day)
                                              from leave_selection.awards a
                                             where a.department_id = p_department and a.period_start = st.period_start and a.period_end = st.period_end
                                               and a.firefighter_id = v_ff and a.status = 'awarded'), '[]') else '[]'::jsonb end,
    -- released or removed awards ("No longer yours"), less any day the member holds again (an
    -- award added back by hand, an open day, a later round): that day is only awarded leave
    'history', case when v_show then coalesce((select jsonb_agg(jsonb_build_object('date', to_char(a.day, 'YYYY-MM-DD'), 'code', a.code,
                                                'status', a.status, 'at', leave_selection_private.iso_ts(a.status_at), 'part', a.part) order by a.day)
                                              from leave_selection.awards a
                                             where a.department_id = p_department and a.period_start = st.period_start and a.period_end = st.period_end
                                               and a.firefighter_id = v_ff and a.status <> 'awarded'
                                               and not exists (select 1 from leave_selection.awards b
                                                                where b.department_id = a.department_id and b.period_start = a.period_start
                                                                  and b.period_end = a.period_end and b.firefighter_id = a.firefighter_id
                                                                  and b.day = a.day and b.status = 'awarded')), '[]') else '[]'::jsonb end,
    -- duty days after today with a slot open in either half (released slots included), where the
    -- member has no leave. 0005: "open" is for a full shift (the tighter half); "am" and "pm" per half.
    'openDays', case when v_show then coalesce((select jsonb_agg(jsonb_build_object('date', to_char(d.d, 'YYYY-MM-DD'), 'open', least(d.am, d.pm),
                                                                                    'am', d.am, 'pm', d.pm) order by d.d)
                     from (select g::date as d,
                                  leave_selection_private.open_on(p_department, g::date, 'AM') as am,
                                  leave_selection_private.open_on(p_department, g::date, 'PM') as pm
                             from generate_series(greatest(v_today + 1, st.period_start), st.period_end, interval '1 day') g
                            where leave_selection_private.battalion_on(p_department, v_ff, g::date) = leave_selection_private.batt_on(g::date)) d
                    where d.am > 0 or d.pm > 0
                      and not exists (select 1 from leave_selection.awards a
                                       where a.department_id = p_department and a.period_start = st.period_start and a.period_end = st.period_end
                                         and a.firefighter_id = v_ff and a.day = d.d and a.status = 'awarded')), '[]') else '[]'::jsonb end,
    -- what could not be awarded, less what has since been put right (member_outcomes): a
    -- day the member now holds is only ever shown as awarded leave
    'outcomes', case when v_show then jsonb_build_object(
                  'svReview', coalesce((select jsonb_agg(x ->> 'reason' order by o) from jsonb_array_elements(v_mine -> 'svReview') with ordinality x(x, o)), '[]'),
                  'denied', coalesce((select jsonb_agg(jsonb_build_object('date', x ->> 'date', 'code', x ->> 'code', 'part', coalesce(x ->> 'part', 'full'),
                                                                     'reason', x ->> 'reason') order by o)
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

-- ====================================================================== doors with one more (optional) argument

-- Block slots for the full shift (both halves) or only its AM or PM half (rules.js / store.js
-- blockDays): a half block keeps the other half's block as it was. p_part defaults to the full shift.
drop function leave_selection.block_days(uuid, text[], int, text);
create function leave_selection.block_days(p_department uuid, p_dates text[], p_slots int, p_note text, p_part text default 'full') returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_note text := left(btrim(coalesce(p_note, '')), 80);
  v_part text := coalesce(p_part, 'full');
begin
  perform leave_selection_private.require_admin(p_department, true);
  if p_slots is null or p_slots < 1 or p_slots > 5 or p_dates is null or cardinality(p_dates) = 0 or cardinality(p_dates) > 800
     or exists (select 1 from unnest(p_dates) d where leave_selection_private.iso_date(d) is null) then
    raise exception 'Enter a valid date and number of slots.' using errcode = '22023';
  end if;
  if v_part not in ('full', 'AM', 'PM') then
    raise exception 'Block the full shift, the AM half or the PM half.' using errcode = '22023';
  end if;
  insert into leave_selection.blocked_days as b (department_id, day, am, pm, slots, note)
  select p_department, leave_selection_private.iso_date(d),
         case when v_part = 'PM' then 0 else p_slots end, case when v_part = 'AM' then 0 else p_slots end, p_slots, v_note
    from (select distinct d from unnest(p_dates) d) x
  on conflict (department_id, day) do update set
    am = case when v_part = 'PM' then b.am else excluded.am end,
    pm = case when v_part = 'AM' then b.pm else excluded.pm end,
    slots = greatest(case when v_part = 'PM' then b.am else excluded.am end, case when v_part = 'AM' then b.pm else excluded.pm end),
    note = excluded.note;
  perform leave_selection_private.write_audit(p_department, 'days_blocked', 'blocked_days', null,
    jsonb_build_object('first', (select min(d) from unnest(p_dates) d), 'last', (select max(d) from unnest(p_dates) d),
                       'days', cardinality(p_dates), 'slots', p_slots, 'part', v_part, 'note', v_note));
  return true;
end;
$$;

-- V7: add one award by hand (0004), for the full shift or one half (SV: the full shift).
drop function leave_selection.add_award(uuid, uuid, text, text, text, boolean);
create function leave_selection.add_award(p_department uuid, p_firefighter uuid, p_day text, p_code text, p_note text, p_over_cap boolean,
                                          p_part text default 'full') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  st leave_selection.settings;
  v_day date := leave_selection_private.iso_date(btrim(coalesce(p_day, '')));
  v_note text := leave_selection_private.note_text(p_note);
  v_over boolean := coalesce(p_over_cap, false);
  v_part text := coalesce(p_part, 'full');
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
  if v_part not in ('full', 'AM', 'PM') then raise exception 'An award is for the full shift, the AM half or the PM half.' using errcode = '22023'; end if;
  if p_code = 'SV' and v_part <> 'full' then raise exception 'Seniority vacation is always the full shift.' using errcode = '22023'; end if;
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
  v_e := leave_selection_private.award_problem(p_department, p_firefighter, v_day, v_part, v_over, false);
  if v_e is not null then raise exception '%', v_e using errcode = '22023'; end if;
  if v_over and leave_selection_private.open_on(p_department, v_day, v_part) > 0 then
    raise exception '%', format('%s still has an open slot. Add the award without "Over the 5 allowed slots".', leave_selection_private.fmt(v_day)) using errcode = '22023';
  end if;
  insert into leave_selection.awards (department_id, period_start, period_end, firefighter_id, day, code, source, battalion, over_cap, note, part, created_by)
  values (p_department, st.period_start, st.period_end, p_firefighter, v_day, p_code, 'manual', leave_selection_private.batt_on(v_day), v_over, v_note, v_part,
          leave_selection_private.actor_id())
  returning id into v_id;
  perform leave_selection_private.write_audit(p_department, 'award_added', 'award', v_id::text,
    jsonb_build_object('firefighter', p_firefighter, 'day', v_day, 'code', p_code, 'part', v_part, 'over_cap', v_over, 'note', v_note));
  return jsonb_build_object('id', v_id, 'date', to_char(v_day, 'YYYY-MM-DD'), 'code', p_code, 'part', v_part, 'overCap', v_over);
end;
$$;

-- V6: an open day (0004), for the full shift or one half: first come, first served.
drop function leave_selection.request_open_day(uuid, text, text);
create function leave_selection.request_open_day(p_department uuid, p_day text, p_code text, p_part text default 'full') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_tier text := leave_selection_private.require_member(p_department);
  v_ff uuid := leave_selection_private.my_firefighter_id(p_department);
  st leave_selection.settings;
  v_day date := leave_selection_private.iso_date(btrim(coalesce(p_day, '')));
  v_part text := coalesce(p_part, 'full');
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
  if v_part not in ('full', 'AM', 'PM') then raise exception 'An open day is the full shift, the AM half or the PM half.' using errcode = '22023'; end if;
  if v_day is null then raise exception 'Enter a valid date.' using errcode = '22023'; end if;
  if v_day <= leave_selection_private.today_in(p_department) then
    raise exception '%', format('%s is not after today. Open days can be requested from tomorrow on.', leave_selection_private.fmt(v_day)) using errcode = '22023';
  end if;
  v_e := leave_selection_private.award_problem(p_department, v_ff, v_day, v_part, false, true);
  if v_e is not null then raise exception '%', v_e using errcode = '22023'; end if;
  insert into leave_selection.awards (department_id, period_start, period_end, firefighter_id, day, code, source, battalion, part, created_by)
  values (p_department, st.period_start, st.period_end, v_ff, v_day, p_code, 'open_day', leave_selection_private.batt_on(v_day), v_part,
          leave_selection_private.actor_id())
  returning id into v_id;
  perform leave_selection_private.write_audit(p_department, 'open_day_awarded', 'firefighter', v_ff::text,
    jsonb_build_object('award', v_id, 'day', v_day, 'code', p_code, 'part', v_part));
  return jsonb_build_object('ok', true, 'date', to_char(v_day, 'YYYY-MM-DD'), 'code', p_code, 'part', v_part);
end;
$$;

-- ====================================================================== grants

-- Close every function, then open exactly the doors a signed-in person calls (the same 26 as
-- 0004; three now take an optional part). Nothing in the private schema is granted.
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
  leave_selection.block_days(uuid, text[], int, text, text),
  leave_selection.unblock_day(uuid, text),
  leave_selection.save_results(uuid, jsonb),
  leave_selection.clear_selections(uuid),
  leave_selection.set_deadline(uuid, text, int),
  leave_selection.save_round(uuid, text, text[], jsonb, jsonb, jsonb),
  leave_selection.approve_release(uuid, uuid, text, text),
  leave_selection.dismiss_shift_change(uuid, uuid, text),
  leave_selection.add_award(uuid, uuid, text, text, text, boolean, text),
  leave_selection.remove_award(uuid, bigint, text),
  leave_selection.deadline_notice_recipients(uuid),
  leave_selection.record_deadline_notice(uuid, jsonb),
  leave_selection.my_leave(uuid),
  leave_selection.submit_reselection(uuid, text, jsonb, jsonb, boolean, boolean),
  leave_selection.request_open_day(uuid, text, text, text)
to authenticated;

-- ---------------------------------------------------------------------- post-conditions
do $post$
declare
  v_sibling oid := 'leave_selection_private.norm(text)'::regprocedure;   -- from 0001, untouched
  v_name text;
begin
  if exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
              where n.nspname in ('leave_selection', 'leave_selection_private') and c.relkind = 'r' and not c.relrowsecurity) then
    raise exception '0005: a Leave Selection table has no row security';
  end if;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname in ('leave_selection', 'leave_selection_private')
                and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c = 'search_path=""')) then
    raise exception '0005: a Leave Selection function has a search_path other than empty';
  end if;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname in ('leave_selection', 'leave_selection_private') and has_function_privilege('anon', p.oid, 'execute')) then
    raise exception '0005: anon can call a Leave Selection function';
  end if;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'leave_selection_private' and has_function_privilege('authenticated', p.oid, 'execute')) then
    raise exception '0005: a private function is callable by signed-in users';
  end if;
  if (select array_agg(p.proname::text order by p.proname) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'leave_selection' and has_function_privilege('authenticated', p.oid, 'execute'))
     is distinct from array['add_award', 'admin_state', 'approve_release', 'block_days', 'clear_selections', 'deadline_notice_recipients',
                            'dismiss_shift_change', 'info', 'load_member', 'lookup', 'me', 'my_departments', 'my_leave',
                            'record_deadline_notice', 'remove_award', 'request_open_day', 'results', 'save_results', 'save_round',
                            'second_factor_needed', 'set_deadline', 'set_period', 'set_setting', 'submit', 'submit_reselection', 'unblock_day'] then
    raise exception '0005: the functions signed-in users may call are not the reviewed list';
  end if;
  -- the doors replaced or created here: definer, 0001's owner, one function per name
  foreach v_name in array array['leave_selection.submit(uuid,text,jsonb,jsonb,boolean,boolean)', 'leave_selection.results(uuid,text)',
                                'leave_selection.admin_state(uuid)', 'leave_selection.save_results(uuid,jsonb)',
                                'leave_selection.save_round(uuid,text,text[],jsonb,jsonb,jsonb)', 'leave_selection.my_leave(uuid)',
                                'leave_selection.submit_reselection(uuid,text,jsonb,jsonb,boolean,boolean)',
                                'leave_selection.block_days(uuid,text[],int,text,text)', 'leave_selection.add_award(uuid,uuid,text,text,text,boolean,text)',
                                'leave_selection.request_open_day(uuid,text,text,text)'] loop
    if not exists (select 1 from pg_proc p where p.oid = v_name::regprocedure and p.prosecdef
                     and p.proowner = (select x.proowner from pg_proc x where x.oid = v_sibling)) then
      raise exception '0005: % must be a security definer function with 0001''s owner', v_name;
    end if;
  end loop;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname in ('leave_selection', 'leave_selection_private')
              group by n.nspname, p.proname having count(*) > 1) then
    raise exception '0005: a Leave Selection function has two versions';
  end if;
  -- the ledger keeps its history and its 5 a half
  if (select count(*) from pg_trigger t where t.tgrelid = 'leave_selection.awards'::regclass and not t.tgisinternal
        and t.tgname in ('awards_one_change', 'awards_never_deleted', 'awards_no_truncate', 'awards_five_a_day')) <> 4
     or not exists (select 1 from pg_trigger t where t.tgrelid = 'leave_selection.blocked_days'::regclass and t.tgname = 'blocked_days_leave_awarded') then
    raise exception '0005: the awards ledger is missing a guard';
  end if;
end $post$;

insert into leave_selection.schema_migrations (version) values ('0005_half_shifts');
