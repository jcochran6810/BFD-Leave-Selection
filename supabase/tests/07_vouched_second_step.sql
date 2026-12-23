-- 0008: a session Station Insight vouched for has done its authenticator step (STAY_SIGNED_IN.md
-- R2b). One click from Station Insight makes a session whose token says aal1; when the person had
-- entered their code in Station Insight, Station Insight records a voucher for that session.
-- Leave Selection asks public.session_second_step_done() (a stand-in in
-- supabase/local/station-insight-stub.sql, with Station Insight's behaviour) instead of reading
-- `aal` itself. Synthetic people only, signed in as the Data API would sign them in.
\set ON_ERROR_STOP 1
set client_min_messages = notice;

-- ---------------------------------------------------------------- fixtures (as the database owner)
\ir lib/v2-fixture.sql
-- u3 (badge 2002) set up an authenticator in Station Insight; u4 (badge 2003) did not.
insert into auth.mfa_factors (user_id, status) values ('a0000000-0000-0000-0000-000000000003', 'verified');
-- A signed-in person with a session id, as Supabase Auth issues it (the token's session_id claim).
create function lst.as_session(p_user int, p_session uuid, p_aal text default 'aal1') returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', 'a0000000-0000-0000-0000-0000000000' || lpad(p_user::text, 2, '0'),
    'role', 'authenticated', 'aal', p_aal, 'session_id', p_session)::text, false);
  perform set_config('role', 'authenticated', false);
end $$;
grant execute on all functions in schema lst to authenticated;
grant usage on schema lst to authenticated;
\set s1 '''5e550000-0000-4000-8000-000000000001'''
\set s2 '''5e550000-0000-4000-8000-000000000002'''
\set s3 '''5e550000-0000-4000-8000-000000000003'''
-- Station Insight vouches for u3's one-click session s1 (90 days) and for u4's session s2.
insert into public.second_step_vouchers (session_id, user_id, product, expires_at) values
  (:s1, 'a0000000-0000-0000-0000-000000000003', 'leave_selection', now() + interval '90 days'),
  (:s2, 'a0000000-0000-0000-0000-000000000004', 'leave_selection', now() + interval '90 days');

-- ---------------------------------------------------------------- 1. no voucher: a password alone is still nobody
select lst.as_session(3, :s3);
select lst.ok(leave_selection.second_factor_needed(), 'aal1, no voucher: the code is needed');
select lst.ok(lst.err($q$select leave_selection.info('11111111-1111-1111-1111-111111111111')$q$) = 'Sign in again.', 'aal1, no voucher: nobody');
select lst.ok(not exists (select 1 from leave_selection.my_departments()), 'aal1, no voucher: no departments');

-- ---------------------------------------------------------------- 2. vouched aal1 session of an account with a factor: in
select lst.as_session(3, :s1);
select lst.ok(not leave_selection.second_factor_needed(), 'vouched: no code needed');
select lst.ok(leave_selection.info(lst.bay()) is not null, 'vouched: in');
select lst.ok((select count(*) from leave_selection.my_departments()) = 1, 'vouched: their department');
select lst.ok(leave_selection.me(lst.bay()) ->> 'badge' = '2002', 'vouched: the person is themself');
select lst.ok(leave_selection.lookup(lst.bay(), '2002') is not null, 'vouched: their own badge');
select lst.ok(lst.err($q$select leave_selection.lookup('11111111-1111-1111-1111-111111111111', '2003')$q$) like 'You can only%', 'vouched: still only their own badge');

-- ---------------------------------------------------------------- 3. a voucher counts only for its own session and person
select lst.as_session(3, :s2);
select lst.ok(leave_selection.second_factor_needed(), 'someone else''s vouched session id: the code is needed');
select lst.ok(lst.err($q$select leave_selection.info('11111111-1111-1111-1111-111111111111')$q$) = 'Sign in again.', 'someone else''s voucher: nobody');
select lst.as_owner();
select set_config('request.jwt.claims', json_build_object('sub', 'a0000000-0000-0000-0000-000000000003', 'role', 'authenticated', 'aal', 'aal1')::text, false);
set role authenticated;
select lst.ok(leave_selection.second_factor_needed(), 'no session id in the token: the code is needed');
select lst.as_session(3, :s1, 'aal2');
select lst.ok(not leave_selection.second_factor_needed() and leave_selection.info(lst.bay()) is not null, 'aal2 (code typed): in, as before');

-- ---------------------------------------------------------------- 4. a voucher that ran out: the code again
select lst.as_owner();
update public.second_step_vouchers set expires_at = now() - interval '1 second' where session_id = :s1;
select lst.as_session(3, :s1);
select lst.ok(leave_selection.second_factor_needed(), 'voucher ran out: the code is needed');
select lst.ok(lst.err($q$select leave_selection.info('11111111-1111-1111-1111-111111111111')$q$) = 'Sign in again.', 'voucher ran out: nobody');

-- ---------------------------------------------------------------- 5. no authenticator: never a code, vouched or not (unchanged)
select lst.as_session(4, :s3);
select lst.ok(not leave_selection.second_factor_needed() and leave_selection.info(lst.bay()) is not null, 'no authenticator, aal1, no voucher: in');
select lst.as_session(4, :s2);
select lst.ok(not leave_selection.second_factor_needed() and leave_selection.me(lst.bay()) ->> 'badge' = '2003', 'no authenticator, vouched: in');

-- ---------------------------------------------------------------- 6. signed-in people cannot vouch for themselves
select lst.as_session(3, :s3);
select lst.ok(lst.err($q$insert into public.second_step_vouchers (session_id, user_id, product, expires_at) values ('5e550000-0000-4000-8000-000000000003', 'a0000000-0000-0000-0000-000000000003', 'leave_selection', now() + interval '1 day')$q$) like 'permission denied%', 'a session cannot write its own voucher');
select lst.ok(leave_selection.second_factor_needed(), 'and is still asked for the code');
select lst.ok(lst.err('select leave_selection_private.actor_id()') like 'permission denied%', 'actor_id() is still private');

-- ---------------------------------------------------------------- 7. one place decides: nothing here reads aal itself
select lst.as_owner();
select lst.ok(not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                           where n.nspname in ('leave_selection', 'leave_selection_private') and p.prosrc ~ '''aal'''),
              'no Leave Selection function reads the token''s aal');
select lst.ok(has_function_privilege('authenticated', 'leave_selection.second_factor_needed()', 'execute')
              and not has_function_privilege('anon', 'leave_selection.second_factor_needed()', 'execute'),
              'second_factor_needed(): signed-in people only, as before');

reset role;
drop schema lst cascade;
do $$ begin raise notice 'Σ vouched second step: a Station Insight voucher stands for the code (its own session and person, until it runs out), a password alone still does not, no authenticator never needs one — all pass'; end $$;
