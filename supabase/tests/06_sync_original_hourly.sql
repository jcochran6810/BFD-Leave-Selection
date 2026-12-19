-- 0007: every hour the database asks GitHub to run "Sync from the original". Nothing is sent
-- until a token is connected; the token stays in Vault; GitHub's answer is shown plainly.
-- (pg_net, Vault and pg_cron are stood in for locally: supabase/local/supabase-platform-stub.sql.)
\set ON_ERROR_STOP 1
set client_min_messages = notice;

\ir lib/v2-fixture.sql
-- made-up tokens, written in two pieces so the repository's secret scan does not take them for real ones
\set token '''github' '_pat_11AAAAAAA0TestTokenForLocalTestsOnly_abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRS'''
\set token2 '''github' '_pat_11BBBBBBB0SecondTokenForLocalTestsOnly_abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOP'''
create function lst.sent() returns int language sql stable as $$ select count(*)::int from net._requests $$;
create function lst.req() returns net._requests language sql stable as $$ select * from net._requests order by id desc limit 1 $$;
create type lst.sync_status as (connected boolean, last_asked text, github_answer int, ok boolean, what_to_do text);
create function lst.st() returns lst.sync_status language sql stable security definer set search_path = '' as $$
  select * from leave_selection_private.sync_original_status() $$;
-- GitHub's answer to the last request, as pg_net's worker records it
create function lst.github(p_status int, p_content text default '', p_timed_out boolean default false, p_error text default null) returns void
language sql security definer set search_path = '' as $$
  insert into net._http_response (id, status_code, content_type, content, timed_out, error_msg)
  values ((select o.request_id from leave_selection_private.sync_original o), p_status, 'application/json', p_content, p_timed_out, p_error) $$;
-- the hour passes: the job runs its command
create function lst.hour() returns bigint language plpgsql as $$
declare v bigint;
begin
  execute (select 'select (' || substr(command, 8) || ')' from cron.job where jobname = 'leave-selection-sync-original') into v;
  return v;
end $$;
grant execute on all functions in schema lst to authenticated, anon;

-- ---------------------------------------------------------------- 1. nothing is sent until connected
select lst.as_owner();
select lst.ok(exists (select 1 from cron.job where jobname = 'leave-selection-sync-original'
                         and schedule = '17 * * * *' and command = 'select leave_selection_private.sync_original_start()'),
              'the job runs every hour at 17 past');
select lst.ok(lst.hour() is null and lst.sent() = 0, 'no token: the hour passes and nothing is sent');
select lst.ok((s).connected is false and (s).what_to_do like 'Not connected%', 'status: not connected, and says how')
  from (select lst.st() as s) x(s);

-- ---------------------------------------------------------------- 2. only the project's SQL editor may connect or look
select lst.as_user(1);
select lst.ok(lst.err(format('select leave_selection_private.sync_original_connect(%L)', :token)) like 'permission denied%',
              'a signed-in administrator cannot connect');
select lst.ok(lst.err('select leave_selection_private.sync_original_start()') like 'permission denied%', 'nor start a run');
select lst.ok(lst.err('select * from leave_selection_private.sync_original_status()') like 'permission denied%', 'nor read the status');
select lst.ok(lst.err('select * from leave_selection_private.sync_original') like 'permission denied%', 'nor read the connection');
select lst.as_owner();

-- ---------------------------------------------------------------- 3. what counts as a token
select lst.ok(lst.err(format('select leave_selection_private.sync_original_connect(%L)', t)) like 'That is not a GitHub token%', 'refused: ' || coalesce(t, 'null'))
  from unnest(array['nope', '', null, 'ghp_tooShort', 'github_pat_short', 'github_pat_has spaces in it 0123456789abcdef',
                    'Bearer github' || '_pat_11AAAAAAA0TestTokenForLocalTestsOnly_abcdefghij']) t;
select lst.ok(not exists (select 1 from vault.secrets) and not exists (select 1 from leave_selection_private.sync_original) and lst.sent() = 0,
              'a refused token stores and sends nothing');

-- ---------------------------------------------------------------- 4. connect: the token goes to Vault, GitHub is asked at once
select lst.ok(leave_selection_private.sync_original_connect(' ' || :token || ' ') like 'Connected.%', 'connect (spaces around the token are fine)');
select lst.ok((select count(*) from vault.decrypted_secrets where name = 'leave_selection_github_sync' and decrypted_secret = :token) = 1,
              'the token is in Vault');
select lst.ok(strpos(to_jsonb(o)::text, 'github_pat_') = 0, 'and nowhere in the connection row') from leave_selection_private.sync_original o;
select lst.ok(lst.sent() = 1, 'GitHub is asked to run the workflow straight away');
select lst.ok((r).url = 'https://api.github.com/repos/jcochran6810/BFD-Leave-Selection/actions/workflows/sync-original.yml/dispatches'
              and (r).body = '{"ref": "main"}'::jsonb
              and (r).headers ->> 'Authorization' = 'Bearer ' || :token
              and (r).headers ->> 'Accept' = 'application/vnd.github+json'
              and (r).headers ->> 'X-GitHub-Api-Version' = '2022-11-28'
              and (r).headers ->> 'User-Agent' <> ''
              and (r).timeout_milliseconds = 30000,
              'the request is GitHub''s "run workflow" on main, with the token')
  from (select lst.req() as r) x(r);
select lst.ok((s).connected and (s).github_answer is null and (s).what_to_do like 'Asked GitHub just now%', 'status: asked, waiting for the answer')
  from (select lst.st() as s) x(s);

-- ---------------------------------------------------------------- 5. GitHub's answers, in plain words
select lst.github(204);
select lst.ok((s).ok and (s).github_answer = 204 and (s).what_to_do like 'Working%' and (s).last_asked <> '', 'started: working')
  from (select lst.st() as s) x(s);
select lst.hour() is not null as asked \gset
select lst.ok(:'asked'::boolean and lst.sent() = 2, 'the next hour asks again');
select lst.github(401, '{"message":"Bad credentials"}');
select lst.ok(not (s).ok and (s).what_to_do like 'GitHub refused the token%', '401: the token expired or was deleted')
  from (select lst.st() as s) x(s);
select lst.hour();
select lst.github(404, '{"message":"Not Found"}');
select lst.ok(not (s).ok and (s).what_to_do like 'The token cannot start%Actions: Read and write%', '404: the token lacks this repository or Actions')
  from (select lst.st() as s) x(s);
select lst.hour();
select lst.github(null, null, true, 'Timeout of 30000 ms reached');
select lst.ok(not (s).ok and (s).what_to_do like 'No answer from GitHub%', 'no answer: it is asked again next hour')
  from (select lst.st() as s) x(s);
select lst.hour();
select lst.github(422, '{"message":"Workflow does not have ''workflow_dispatch'' trigger"}');
select lst.ok(not (s).ok and (s).what_to_do like 'GitHub answered 422: %workflow_dispatch%', 'anything else: GitHub''s own words')
  from (select lst.st() as s) x(s);
update leave_selection_private.sync_original set sent_at = now() - interval '2 hours';
select lst.hour();
update leave_selection_private.sync_original set sent_at = now() - interval '10 minutes';
select lst.ok((s).what_to_do like 'No answer recorded%', 'no answer recorded after a while')
  from (select lst.st() as s) x(s);

-- ---------------------------------------------------------------- 6. a new token replaces the old one
select lst.ok(leave_selection_private.sync_original_connect(:token2) like 'Connected.%', 'connect again with a new token');
select lst.ok((select count(*) from vault.secrets where name = 'leave_selection_github_sync') = 1
              and (select decrypted_secret from vault.decrypted_secrets where name = 'leave_selection_github_sync') = :token2,
              'one secret, now the new token');
select lst.ok((r).headers ->> 'Authorization' = 'Bearer ' || :token2, 'the new token is used at once') from (select lst.req() as r) x(r);

-- ---------------------------------------------------------------- 7. the token gone from Vault
delete from vault.secrets where name = 'leave_selection_github_sync';
select lst.sent() as n \gset
select lst.ok(lst.hour() is null and lst.sent() = :n, 'without the token in Vault nothing is sent');
select lst.ok(not (s).ok and (s).what_to_do like 'The token is missing from Supabase Vault%', 'and the status says so')
  from (select lst.st() as s) x(s);

-- ---------------------------------------------------------------- 8. disconnect
select leave_selection_private.sync_original_connect(:token);
select lst.ok(leave_selection_private.sync_original_disconnect() like 'Disconnected%', 'disconnect');
select lst.ok(not exists (select 1 from vault.secrets) and not exists (select 1 from leave_selection_private.sync_original),
              'the token and the connection are gone');
select lst.sent() as n \gset
select lst.ok(lst.hour() is null and lst.sent() = :n, 'the hour passes and nothing is sent');
select lst.ok((s).connected is false, 'status: not connected') from (select lst.st() as s) x(s);

do $$ begin raise notice 'Σ hourly sync: token in Vault only, GitHub asked every hour at 17 past, answers in plain words — all pass'; end $$;
