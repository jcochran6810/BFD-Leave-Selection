-- 0005: half shifts (Patrick's 358c3b2). Leave is the full shift or its AM or PM half; each
-- half holds 5; a full shift uses a slot in both; SV is always the full shift; an
-- administrator blocks the full shift or one half. Synthetic people only, signed in as the
-- Data API would sign them in (the shared fixture: supabase/tests/lib/v2-fixture.sql).
\set ON_ERROR_STOP 1
set client_min_messages = notice;

-- ---------------------------------------------------------------- fixtures (as the database owner)
\ir lib/v2-fixture.sql
-- a PTO day and an award with their part, as the site and rules.js assign() write them
create function lst.ptoh(b text, k int, c text, p text) returns jsonb language sql stable as $$
  select lst.pto(b, k, c) || jsonb_build_object('part', p) $$;
create function lst.ah(p_badge text, p_date text, p_code text, p_part text) returns jsonb language sql stable as $$
  select lst.a(p_badge, p_date, p_code) || jsonb_build_object('part', p_part) $$;
grant execute on all functions in schema lst to authenticated, anon;

-- Days: H1 = A tour 4 (AM half blocked, "Drill"), H2 = A tour 5 (2 PM slots blocked),
-- H3 = A tour 6 (3 slots, then 1 in the AM half), D = A tour 10 (the draw fills both
-- halves), E = A tour 12 (awards by hand fill the AM half).

-- ---------------------------------------------------------------- 1. blocking a half
select lst.as_user(1);
select lst.ok(leave_selection.set_period(:bay, make_date(lst.y(), 1, 1)::text, make_date(lst.y(), 12, 31)::text), 'period: the test year');
select lst.ok(leave_selection.block_days(:bay, array[lst.t('A', 4)], 5, 'Drill', 'AM'), 'H1: the AM half blocked');
select lst.ok(leave_selection.block_days(:bay, array[lst.t('A', 5)], 2, '', 'PM'), 'H2: two PM slots blocked');
select lst.ok(leave_selection.block_days(:bay, array[lst.t('A', 6)], 3, 'x') and leave_selection.block_days(:bay, array[lst.t('A', 6)], 1, 'y', 'AM'),
              'H3: three slots, then one in the AM half');
select lst.ok(leave_selection.admin_state(:bay) -> 'blocked' -> lst.t('A', 4) = '{"am": 5, "pm": 0, "note": "Drill"}'
              and leave_selection.admin_state(:bay) -> 'blocked' -> lst.t('A', 5) = '{"am": 0, "pm": 2, "note": ""}'
              and leave_selection.admin_state(:bay) -> 'blocked' -> lst.t('A', 6) = '{"am": 1, "pm": 3, "note": "y"}',
              'blocked days come to the page as {am, pm, note}; a half block keeps the other half');
select lst.as_owner();
select lst.ok((select slots from leave_selection.blocked_days where day = lst.tour('A', 6)) = 3
              and (select slots from leave_selection.blocked_days where day = lst.tour('A', 4)) = 5, 'slots is the larger half');
select lst.ok(lst.err(format($q$update leave_selection.blocked_days set slots = 1 where day = '%s'$q$, lst.t('A', 6))) like '%blocked_days_slots_is_larger_half%',
              'slots can never disagree with the halves');
select lst.as_user(1);
select lst.ok(lst.err(format($q$select leave_selection.block_days(lst.bay(), array['%s'], 1, '', 'am')$q$, lst.t('A', 7))) = 'Block the full shift, the AM half or the PM half.',
              'a block is for the full shift, the AM half or the PM half');
-- (a page reads in its own statement: a read in the same statement as a change does not see it)
select lst.ok(leave_selection.block_days(:bay, array[lst.t('A', 7)], 2, 'z'), 'the call from before half shifts (no part) ...');
select lst.ok(leave_selection.admin_state(:bay) -> 'blocked' -> lst.t('A', 7) = '{"am": 2, "pm": 2, "note": "z"}', '... blocks the full shift');
select lst.ok(leave_selection.unblock_day(:bay, lst.t('A', 7)), 'unblocked');
select lst.ok(not (leave_selection.admin_state(:bay) -> 'blocked' ? lst.t('A', 7)), 'unblocked: gone');
select lst.as_user(3);
select lst.ok(lst.err(format($q$select leave_selection.block_days(lst.bay(), array['%s'], 1, '', 'AM')$q$, lst.t('A', 7))) like 'Leave Selection administration is for%',
              'a member cannot block');

-- ---------------------------------------------------------------- 2. a member's selection, checked as rules.js checks it
select lst.as_user(2);
select lst.ok(leave_selection.submit(:bay, '2001', '[]', jsonb_build_array(lst.pto('A', 4)), true, false) -> 'errors' ->> 0
              = format('PTO: The AM half of %s is blocked (Drill), so a full shift can''t be taken; only the PM half is open.', lst.fmt(lst.t('A', 4))),
              'a full shift where the AM half is blocked: refused, and told the PM half is open');
select lst.ok(leave_selection.submit(:bay, '2001', '[]', jsonb_build_array(lst.ptoh('A', 4, 'V', 'AM')), true, false) -> 'errors' ->> 0
              = format('PTO: The AM half of %s is blocked: no leave is available then (Drill).', lst.fmt(lst.t('A', 4))), 'the blocked half itself: refused');
select lst.ok((leave_selection.submit(:bay, '2001', '[]', jsonb_build_array(lst.ptoh('A', 4, 'V', 'PM'), lst.ptoh('A', 8, 'H', 'AM')), true, false) ->> 'ok')::boolean,
              '2001 takes the open PM half of H1 and the AM half of A tour 8');
select lst.ok(leave_selection.submit(:bay, '2001', '[]', jsonb_build_array(lst.ptoh('A', 9, 'V', 'am')), true, false) -> 'errors' ->> 0
              = format('PTO on %s must be a full shift, AM half or PM half.', lst.t('A', 9)), 'a part is exactly full, AM or PM (as rules.js)');
select lst.ok(leave_selection.submit(:bay, '2001', '[]', jsonb_build_array(lst.pto('A', 9) || '{"part": 1}'), true, false) -> 'errors' ->> 0 = 'Malformed submission.',
              'a part that is not text: malformed');
select lst.ok(leave_selection.submit(:bay, '2001', '[]', jsonb_build_array(lst.ptoh('A', 9, 'V', 'AM'), lst.ptoh('A', 9, 'V', 'PM')), true, false) -> 'errors' ->> 0
              = format('PTO on %s was entered twice.', lst.fmt(lst.t('A', 9))), 'one day once: not its two halves as two days');
-- 2002..2005 ask for the full shift on D, 2006 the AM half, 2007 the PM half; 2008 a full shift with no part given
select lst.as_user(3);
select lst.ok((leave_selection.submit(:bay, '2002', '[]', jsonb_build_array(lst.ptoh('A', 10, 'V', 'full')), true, false) ->> 'ok')::boolean, '2002 submits');
select lst.as_user(4);
select lst.ok((leave_selection.submit(:bay, '2003', '[]', jsonb_build_array(lst.pto('A', 10)), true, false) ->> 'ok')::boolean, '2003 submits');
select lst.as_user(5);
select lst.ok((leave_selection.submit(:bay, '2004', '[]', jsonb_build_array(lst.pto('A', 10, 'H') || '{"part": null}'), true, false) ->> 'ok')::boolean, '2004 submits (part null: the full shift)');
select lst.as_user(6);
select lst.ok((leave_selection.submit(:bay, '2005', '[]', jsonb_build_array(lst.ptoh('A', 10, 'V', '')), true, false) ->> 'ok')::boolean, '2005 submits (part "": the full shift)');
select lst.as_user(7);
select lst.ok((leave_selection.submit(:bay, '2006', '[]', jsonb_build_array(lst.ptoh('A', 10, 'V', 'AM')), true, false) ->> 'ok')::boolean, '2006 submits');
select lst.as_user(8);
select lst.ok((leave_selection.submit(:bay, '2007', '[]', jsonb_build_array(lst.ptoh('A', 10, 'H', 'PM')), true, false) ->> 'ok')::boolean, '2007 submits');
select lst.as_user(1);
select lst.ok(leave_selection.admin_state(:bay) #> '{submissions,2001,pto}' = jsonb_build_array(
                jsonb_build_object('date', lst.t('A', 4), 'code', 'V', 'part', 'PM'), jsonb_build_object('date', lst.t('A', 8), 'code', 'H', 'part', 'AM'))
              and leave_selection.admin_state(:bay) #>> '{submissions,2003,pto,0,part}' = 'full'
              and leave_selection.admin_state(:bay) #>> '{submissions,2004,pto,0,part}' = 'full'
              and leave_selection.admin_state(:bay) #>> '{submissions,2005,pto,0,part}' = 'full', 'each PTO day is kept with its part; none given is the full shift');

-- ---------------------------------------------------------------- 3. the draw and posting: 5 in each half
select lst.ok(lst.err(format($q$select leave_selection.save_results(lst.bay(), '{"awards":[%s]}')$q$, lst.ah('2002', lst.t('A', 10), 'SV', 'AM')))
              = 'The results could not be read. Reload the page and run sort and assign again.', 'results: SV is always the full shift');
select lst.ok(lst.err(format($q$select leave_selection.save_results(lst.bay(), '{"awards":[%s]}')$q$, lst.ah('2002', lst.t('A', 10), 'V', 'half')))
              = 'The results could not be read. Reload the page and run sort and assign again.', 'results: a part is full, AM or PM');
-- a wrong draw (2007 given the AM half): six in the AM half of D
select lst.ok(leave_selection.save_results(:bay, jsonb_build_object(
  'awards', jsonb_build_array(lst.ah('2001', lst.t('A', 4), 'V', 'PM'), lst.ah('2001', lst.t('A', 8), 'H', 'AM'),
     lst.a('2002', lst.t('A', 10)), lst.a('2003', lst.t('A', 10)), lst.ah('2004', lst.t('A', 10), 'H', 'full'), lst.a('2005', lst.t('A', 10)),
     lst.ah('2006', lst.t('A', 10), 'V', 'AM'), lst.ah('2007', lst.t('A', 10), 'H', 'AM')),
  'svReview', '[]'::jsonb, 'ptoDenied', '[]'::jsonb)), 'a draw is saved');
select lst.ok(lst.err($q$select leave_selection.set_setting(lst.bay(), 'published', true)$q$)
              = format('The results put 6 members on leave in the AM half of %s, where 0 slot(s) are blocked: more than the 5 allowed. Run Sort and assign again before posting.', lst.fmt(lst.t('A', 10))),
              'posting counts each half: six in the AM half refused');
select lst.ok(leave_selection.block_days(:bay, array[lst.t('A', 10)], 1, ''), 'a slot of D blocked before posting');
select lst.ok(leave_selection.save_results(:bay, jsonb_build_object(
  'awards', jsonb_build_array(lst.ah('2001', lst.t('A', 4), 'V', 'PM'), lst.ah('2001', lst.t('A', 8), 'H', 'AM'),
     lst.a('2002', lst.t('A', 10)), lst.a('2003', lst.t('A', 10)), lst.ah('2004', lst.t('A', 10), 'H', 'full'), lst.a('2005', lst.t('A', 10)),
     lst.ah('2006', lst.t('A', 10), 'V', 'AM'), lst.ah('2007', lst.t('A', 10), 'H', 'PM')),
  'svReview', '[]'::jsonb, 'ptoDenied', '[]'::jsonb)), 'the right draw is saved');
select lst.ok(lst.err($q$select leave_selection.set_setting(lst.bay(), 'published', true)$q$)
              = format('The results put 5 members on leave on %s, where 1 slot(s) are blocked: more than the 5 allowed. Run Sort and assign again before posting.', lst.fmt(lst.t('A', 10))),
              'the same in both halves: the words from before half shifts');
select lst.ok(leave_selection.unblock_day(:bay, lst.t('A', 10)), 'D unblocked');
select lst.ok(leave_selection.set_setting(:bay, 'published', true), 'five in each half of D: posted, final');
select lst.as_owner();
select lst.ok((select count(*) from leave_selection.awards) = 8
              and (select array_agg(part order by part collate "C") from leave_selection.awards where day = lst.tour('A', 10)) = array['AM', 'PM', 'full', 'full', 'full', 'full']
              and (select part from leave_selection.awards where firefighter_id = lst.ff(2) and day = lst.tour('A', 8)) = 'AM', 'the ledger keeps each award''s part');
select lst.ok(lst.err(format($q$update leave_selection.awards set part = 'AM' where firefighter_id = lst.ff(3) and day = '%s'$q$, lst.t('A', 10))) like '%cannot be changed%',
              'a part is never changed afterwards');
select lst.ok(lst.err(format($q$insert into leave_selection.awards (department_id, period_start, period_end, firefighter_id, day, code, source, battalion, part)
                                values (lst.bay(), make_date(lst.y(), 1, 1), make_date(lst.y(), 12, 31), lst.ff(9), '%s', 'V', 'manual', 'A', 'PM')$q$, lst.t('A', 10)))
              = format('The PM half of %s would have 6 members on leave with 0 slot(s) blocked: more than the 5 allowed.', lst.fmt(lst.t('A', 10))),
              'the ledger itself refuses a sixth in a half (even for the owner)');
select lst.ok(lst.err(format($q$insert into leave_selection.awards (department_id, period_start, period_end, firefighter_id, day, code, source, battalion, part)
                                values (lst.bay(), make_date(lst.y(), 1, 1), make_date(lst.y(), 12, 31), lst.ff(9), '%s', 'SV', 'manual', 'A', 'AM')$q$, lst.t('A', 11)))
              like '%awards_sv_full_shift%', 'the ledger refuses half-shift SV');
select lst.as_user(1);
select lst.ok(leave_selection.block_days(:bay, array[lst.t('A', 8)], 1, '', 'AM'), 'A tour 8: one AM slot blocked beside the one AM award');
select lst.ok(leave_selection.admin_state(:bay) -> 'blocked' -> lst.t('A', 8) = '{"am": 1, "pm": 0, "note": ""}', 'A tour 8: blocked in the AM half only');
select lst.ok(lst.err(format($q$select leave_selection.block_days(lst.bay(), array['%s'], 1, '', 'PM')$q$, lst.t('A', 10)))
              = format('The PM half of %s already has 5 members on leave, so at most 0 slot(s) can be blocked in it. Remove an award first.', lst.fmt(lst.t('A', 10))),
              'blocking cannot squeeze out awarded leave in a half');
select lst.ok(lst.err(format($q$select leave_selection.block_days(lst.bay(), array['%s'], 1, '')$q$, lst.t('A', 10)))
              = format('%s already has 5 members on leave, so at most 0 slot(s) can be blocked that day. Remove an award first.', lst.fmt(lst.t('A', 10))),
              '... and the words from before half shifts when both halves are alike');
select lst.ok(leave_selection.admin_state(:bay) -> 'usedHalves' -> lst.t('A', 10) = '{"am": 5, "pm": 5}'
              and leave_selection.admin_state(:bay) -> 'usedHalves' -> lst.t('A', 4) = '{"am": 0, "pm": 1}'
              and (leave_selection.admin_state(:bay) #>> array['usedSlots', lst.t('A', 4)])::int = 1
              and (leave_selection.admin_state(:bay) #>> array['usedSlots', lst.t('A', 10)])::int = 5, 'admin page: leave in each half, and the fuller half for the day');
select lst.ok((select array_agg(x ->> 'part' order by x ->> 'date', x ->> 'part') from jsonb_array_elements(leave_selection.admin_state(:bay) #> '{results,awards}') x
                where x ->> 'badge' = '2001') = array['PM', 'AM']
              and (select count(*) from jsonb_array_elements(leave_selection.admin_state(:bay) -> 'awards') x where x ->> 'part' = 'full') = 4,
              'results and the ledger list come to the page with each part');
select lst.as_user(2);
select lst.ok(leave_selection.results(:bay, '2001') #>> '{awards,1,part}' = 'AM' or leave_selection.results(:bay, '2001') #>> '{awards,0,part}' = 'AM',
              'a member''s results carry the part (the original site shows V-AM)');

-- ---------------------------------------------------------------- 4. open days, half by half
select lst.as_user(9);   -- 2008: on A, nothing awarded
select lst.ok(not exists (select 1 from jsonb_array_elements(leave_selection.my_leave(:bay) -> 'openDays') x where x ->> 'date' = lst.t('A', 10)),
              'a day full in both halves is not listed');
select lst.ok((select x from jsonb_array_elements(leave_selection.my_leave(:bay) -> 'openDays') x where x ->> 'date' = lst.t('A', 4))
                = jsonb_build_object('date', lst.t('A', 4), 'open', 0, 'am', 0, 'pm', 4)
              and (select x from jsonb_array_elements(leave_selection.my_leave(:bay) -> 'openDays') x where x ->> 'date' = lst.t('A', 6))
                = jsonb_build_object('date', lst.t('A', 6), 'open', 2, 'am', 4, 'pm', 2),
              'a day with one half open is listed: open (full shift), am and pm');
select lst.ok(lst.err(format($q$select leave_selection.request_open_day(lst.bay(), '%s', 'V')$q$, lst.t('A', 4)))
              = format('The AM half of %s is blocked (Drill), so a full shift can''t be taken; only the PM half is open.', lst.fmt(lst.t('A', 4))),
              'a full shift where the AM half is blocked: refused');
select lst.ok(lst.err(format($q$select leave_selection.request_open_day(lst.bay(), '%s', 'V', 'am')$q$, lst.t('A', 4)))
              = 'An open day is the full shift, the AM half or the PM half.', 'a part is full, AM or PM');
select lst.ok(leave_selection.request_open_day(:bay, lst.t('A', 4), 'V', 'PM') = jsonb_build_object('ok', true, 'date', lst.t('A', 4), 'code', 'V', 'part', 'PM'),
              '2008 takes the PM half of H1');
select lst.ok(exists (select 1 from jsonb_array_elements(leave_selection.my_leave(:bay) -> 'awards') x where x ->> 'date' = lst.t('A', 4) and x ->> 'part' = 'PM'),
              'My leave shows it with its part');

-- ---------------------------------------------------------------- 5. awards by hand, half by half
select lst.as_user(1);
select lst.ok((select bool_and((leave_selection.add_award(:bay, lst.ff(n), lst.t('A', 12), 'V', '', false, 'AM') ->> 'part') = 'AM') from generate_series(3, 7) n),
              'E: five AM halves added by hand');
select lst.ok(lst.err(format($q$select leave_selection.add_award(lst.bay(), lst.ff(8), '%s', 'V', '', false, 'AM')$q$, lst.t('A', 12)))
              = format('The AM half of %s is full (5 on leave).', lst.fmt(lst.t('A', 12))), 'a sixth AM half: full');
select lst.ok(lst.err(format($q$select leave_selection.add_award(lst.bay(), lst.ff(8), '%s', 'V', '', false)$q$, lst.t('A', 12)))
              = format('The AM half of %s is full (5 on leave), so a full shift can''t be taken; only the PM half has a slot open.', lst.fmt(lst.t('A', 12))),
              'a full shift: the AM half is full, the PM half is open');
select lst.ok(lst.err(format($q$select leave_selection.add_award(lst.bay(), lst.ff(8), '%s', 'SV', '', false, 'PM')$q$, lst.t('A', 12)))
              = 'Seniority vacation is always the full shift.', 'SV by hand is the full shift');
select lst.ok(lst.err(format($q$select leave_selection.add_award(lst.bay(), lst.ff(8), '%s', 'V', '', false, 'half')$q$, lst.t('A', 12)))
              = 'An award is for the full shift, the AM half or the PM half.', 'a part is full, AM or PM');
select lst.ok(leave_selection.add_award(:bay, lst.ff(8), lst.t('A', 12), 'H', '', false, 'PM') ->> 'part' = 'PM', 'the PM half is open: added');
select lst.ok(leave_selection.add_award(:bay, lst.ff(9), lst.t('A', 13), 'V', '', false) ->> 'part' = 'full', 'no part given: the full shift');
select lst.as_user(10);   -- 2009
select lst.ok(lst.err(format($q$select leave_selection.request_open_day(lst.bay(), '%s', 'H')$q$, lst.t('A', 12)))
              = format('The AM half of %s is full (5 on leave), so a full shift can''t be taken; only the PM half has a slot open.', lst.fmt(lst.t('A', 12))),
              'open day: a full shift where the AM half is full');
select lst.ok((leave_selection.request_open_day(:bay, lst.t('A', 12), 'H', 'PM') ->> 'ok')::boolean, 'open day: 2009 takes a PM half');
select lst.ok((leave_selection.request_open_day(:bay, lst.t('A', 4), 'V', 'PM') ->> 'part') = 'PM', 'H1: 2009 takes a third PM half (2001 and 2008 hold two)');
select lst.as_user(1);
select lst.ok(leave_selection.admin_state(:bay) -> 'usedHalves' -> lst.t('A', 12) = '{"am": 5, "pm": 2}'
              and leave_selection.admin_state(:bay) -> 'usedHalves' -> lst.t('A', 4) = '{"am": 0, "pm": 3}', 'admin page: E and H1 by half');

-- removing a half opens that half only
select lst.ok(leave_selection.remove_award(:bay, (select (x ->> 'id')::bigint from jsonb_array_elements(leave_selection.admin_state(:bay) -> 'awards') x
                                                  where x ->> 'badge' = '2002' and x ->> 'date' = lst.t('A', 12)), 'Entered by mistake') is not null,
              'an AM half removed with a reason');
select lst.ok(leave_selection.admin_state(:bay) -> 'usedHalves' -> lst.t('A', 12) = '{"am": 4, "pm": 2}', 'the AM half has a slot again');

-- ---------------------------------------------------------------- 6. the open-slot round keeps each request's part
select lst.as_user(1);
select lst.ok(leave_selection.set_setting(:bay, 'locked', false), 'selections open for late requests');
select lst.as_user(11);   -- 2010 asks after posting: the PM half of E, the AM half of A tour 13
select lst.ok((leave_selection.submit(:bay, '2010', '[]', jsonb_build_array(lst.ptoh('A', 12, 'V', 'PM'), lst.ptoh('A', 13, 'H', 'AM')), true, false) ->> 'ok')::boolean,
              '2010 asks late, by half');
select lst.as_user(1);
select lst.ok(leave_selection.admin_state(:bay) #> '{pendingLate,0,submission,pto}' = jsonb_build_array(
                jsonb_build_object('date', lst.t('A', 12), 'code', 'V', 'part', 'PM'), jsonb_build_object('date', lst.t('A', 13), 'code', 'H', 'part', 'AM')),
              'the waiting request carries its parts to the round');
select lst.ok(lst.err(format($q$select leave_selection.save_round(lst.bay(), 'late', array['2010'], '[%s]', '[]', '[]')$q$, lst.ah('2010', lst.t('A', 12), 'V', 'AM')))
              = 'The round has a PTO day for badge 2010 that is not in that member''s request. Reload the page and run the round again.',
              'a round cannot change a request''s half');
select lst.ok(lst.err(format($q$select leave_selection.save_round(lst.bay(), 'late', array['2010'], '[%s]', '[]', '[]')$q$, lst.ah('2010', lst.t('A', 12), 'V', 'X')))
              = 'The round could not be read. Reload the page and run the round again.', 'a round''s part is full, AM or PM');
select lst.ok((leave_selection.save_round(:bay, 'late', array['2010'], jsonb_build_array(lst.ah('2010', lst.t('A', 12), 'V', 'PM')), '[]',
                 jsonb_build_array(jsonb_build_object('badge', '2010', 'date', lst.t('A', 13), 'code', 'H', 'part', 'AM', 'reason', 'Day full (5 on leave)'))) ->> 'roundId') is not null,
              'the round is saved');
select lst.as_owner();
select lst.ok((select part from leave_selection.awards where firefighter_id = lst.ff(11) and day = lst.tour('A', 12) and status = 'awarded') = 'PM'
              and (select denied -> 0 ->> 'part' from leave_selection.rounds order by id desc limit 1) = 'AM', 'the round''s award and denial keep their parts');

-- ---------------------------------------------------------------- 7. what did not change
select lst.as_owner();
select lst.ok((select count(*) from leave_selection.audit_logs where action = 'days_blocked' and detail ->> 'part' = 'AM') >= 2,
              'the audit log records the part of each block');
select lst.ok(not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                           where n.nspname = 'leave_selection' and p.proname in ('block_days', 'add_award', 'request_open_day')
                             and pg_get_function_identity_arguments(p.oid) not like '%p_part text%'),
              'the three changed doors each have one version, with the part');

do $$ begin raise notice 'Σ half shifts: AM/PM blocks keep the other half, selections checked as rules.js (part kept, none = full), posting and the ledger count 5 in each half (SV full only), open days and awards by hand by half, blocking cannot squeeze out a half — all pass'; end $$;
