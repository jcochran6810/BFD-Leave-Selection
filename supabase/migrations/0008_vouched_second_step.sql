-- 0008 — One click from Station Insight: a session Station Insight vouched for has done its
-- authenticator step (owner, 2026-12-19/20; Station Insight docs/suite/STAY_SIGNED_IN.md, R2b).
--
-- In plain words:
--   * A person signed in to Station Insight opens Leave Selection from a Station Insight link and
--     lands here signed in, with no password and no code. Station Insight makes the session
--     (GET /api/session/handoff here redeems its one-time code) and, when the person had entered
--     their authenticator code in Station Insight, records that it vouches for the new session's
--     second step (public.second_step_vouchers, 90 days).
--   * The token of such a session still says aal1 (no code was typed into it). So the two places
--     that asked the token's `aal` themselves now ask Station Insight's
--     public.session_second_step_done() instead: true when the token is aal2, or when Station
--     Insight vouched for this session (by its session_id) and the voucher has not run out.
--   * Nothing else changes: a person who never set up an authenticator never needs a code; one who
--     did and arrives with a password alone still has to enter it.
--
-- Restated from their latest (and only) definitions, 0001_foundation.sql:
--   leave_selection_private.actor_id()       who the signed-in person is, or NULL
--   leave_selection.second_factor_needed()   must this session still enter its code
-- Same names, arguments, owner and privileges (create or replace keeps them).
--
-- Needs Station Insight's stay-signed-in migration first (public.session_second_step_done()).
-- Nothing of Station Insight's is created, changed or written here.

-- ---------------------------------------------------------------------- pre-conditions
do $pre$
begin
  if not exists (select 1 from leave_selection.schema_migrations where version = '0007_sync_original_hourly') then
    raise exception '0008: apply 0007_sync_original_hourly first; nothing was changed.';
  end if;
  if to_regprocedure('public.session_second_step_done()') is null then
    raise exception '0008: needs Station Insight''s public.session_second_step_done() (its stay-signed-in migration). Apply that first; nothing was changed.';
  end if;
  if (select p.prorettype from pg_proc p where p.oid = 'public.session_second_step_done()'::regprocedure) <> 'boolean'::regtype then
    raise exception '0008: public.session_second_step_done() must answer a boolean; nothing was changed.';
  end if;
  -- these functions run as their owner, who must be able to ask Station Insight's
  if not has_function_privilege(current_user, 'public.session_second_step_done()', 'execute') then
    raise exception '0008: % cannot call public.session_second_step_done(); nothing was changed.', current_user;
  end if;
end $pre$;

-- ====================================================================== identity

-- The signed-in person, or NULL. Anonymous sign-ins are never a person here, and neither is a
-- session of someone who set up an authenticator that has not done its second step (typed the
-- code, or vouched for by Station Insight).
create or replace function leave_selection_private.actor_id() returns uuid
language sql stable security definer set search_path = '' as $$
  select case
    when coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then null
    when coalesce(public.session_second_step_done(), false) then auth.uid()
    when leave_selection_private.has_second_factor() then null
    else auth.uid()
  end
$$;

-- For the screens: must this session still enter an authenticator code?
create or replace function leave_selection.second_factor_needed() returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null
     and not coalesce(public.session_second_step_done(), false)
     and leave_selection_private.has_second_factor()
$$;

-- ---------------------------------------------------------------------- post-conditions
do $post$
begin
  -- one place decides "did this session do its code": Station Insight's
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname in ('leave_selection', 'leave_selection_private') and p.prosrc ~ '''aal''') then
    raise exception '0008: a Leave Selection function still reads the token''s aal itself';
  end if;
  if not (select p.prosecdef from pg_proc p where p.oid = 'leave_selection_private.actor_id()'::regprocedure)
     or not (select p.prosecdef from pg_proc p where p.oid = 'leave_selection.second_factor_needed()'::regprocedure) then
    raise exception '0008: actor_id() and second_factor_needed() must stay security definer';
  end if;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname in ('leave_selection', 'leave_selection_private')
                and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c = 'search_path=""')) then
    raise exception '0008: a Leave Selection function has a search_path other than empty';
  end if;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname in ('leave_selection', 'leave_selection_private')
                and (has_function_privilege('anon', p.oid, 'execute')
                     or (n.nspname = 'leave_selection_private' and has_function_privilege('authenticated', p.oid, 'execute')))) then
    raise exception '0008: a Leave Selection function is callable by someone it should not be';
  end if;
  if (select array_agg(p.proname::text order by p.proname) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'leave_selection' and has_function_privilege('authenticated', p.oid, 'execute'))
     is distinct from array['add_award', 'admin_state', 'approve_release', 'block_days', 'clear_selections', 'deadline_notice_recipients',
                            'dismiss_shift_change', 'info', 'load_member', 'lookup', 'me', 'my_departments', 'my_leave',
                            'record_deadline_notice', 'remove_award', 'request_open_day', 'results', 'save_results', 'save_round',
                            'second_factor_needed', 'set_deadline', 'set_period', 'set_setting', 'submit', 'submit_reselection', 'unblock_day'] then
    raise exception '0008: the functions signed-in users may call are not the reviewed list';
  end if;
end $post$;

insert into leave_selection.schema_migrations (version) values ('0008_vouched_second_step');
