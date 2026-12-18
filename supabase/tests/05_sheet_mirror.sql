-- 0006: the live copy on a Google Sheet. Every save of what the sheet shows queues one signed
-- copy at commit (pg_net, stood in for locally: supabase/local/supabase-platform-stub.sql);
-- a save never fails because of the copy; the job confirms, retries with waits, and refreshes
-- daily. Synthetic people only (the shared fixture: supabase/tests/lib/v2-fixture.sql).
\set ON_ERROR_STOP 1
set client_min_messages = notice;

-- ---------------------------------------------------------------- fixtures (as the database owner)
\ir lib/v2-fixture.sql
\set url '''https://script.google.com/macros/s/AKfycbTestTestTestTestTestTest_-0123456789/exec'''
\set key '''0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'''
-- requests queued so far; the last copy's document; its signature checked with the key
create function lst.sent() returns int language sql stable as $$ select count(*)::int from net._requests $$;
create function lst.last() returns jsonb language sql stable as $$
  select (body ->> 'payload')::jsonb from net._requests order by id desc limit 1 $$;
create function lst.signed(p_key text) returns boolean language sql stable as $$
  select body ->> 'signature' = encode(extensions.hmac(body ->> 'payload', p_key, 'sha256'), 'hex')
    from net._requests order by id desc limit 1 $$;
create function lst.mirror() returns leave_selection_private.sheet_mirrors language sql stable security definer set search_path = '' as $$
  select * from leave_selection_private.sheet_mirrors where department_id = lst.bay() $$;
-- Google's answer to the last copy, as pg_net's worker records it
create function lst.answer(p_status int, p_content text, p_timed_out boolean default false, p_error text default null) returns void
language sql security definer set search_path = '' as $$
  insert into net._http_response (id, status_code, content_type, content, timed_out, error_msg)
  values ((select m.request_id from leave_selection_private.sheet_mirrors m where m.department_id = lst.bay()), p_status, 'application/json', p_content, p_timed_out, p_error) $$;
-- the clock moved on: the last copy was sent p minutes ago
create function lst.ago(p_minutes int) returns void language sql security definer set search_path = '' as $$
  update leave_selection_private.sheet_mirrors set sent_at = now() - make_interval(mins => p_minutes) where department_id = lst.bay() $$;
grant execute on all functions in schema lst to authenticated, anon;

-- ---------------------------------------------------------------- 1. nothing is sent until a sheet is connected
select lst.as_user(1);
select lst.ok(leave_selection.set_period(:bay, make_date(lst.y(), 1, 1)::text, make_date(lst.y(), 12, 31)::text), 'period: the test year');
select lst.ok(leave_selection.block_days(:bay, array[lst.t('A', 5)], 2, 'Training'), 'A tour 5: two slots blocked');
select lst.as_owner();
select lst.ok(lst.sent() = 0, 'no sheet connected: saves send nothing');
select lst.ok(exists (select 1 from cron.job where jobname = 'leave-selection-sheet-mirror'
                         and schedule = '* * * * *' and command = 'select leave_selection_private.sheet_retry()'), 'the job runs every minute');
select lst.ok((select count(*) from pg_trigger where tgname = 'sheet_mirror_changed' and tgdeferrable and tginitdeferred) = 8,
              'eight tables start a copy, each at commit');

-- ---------------------------------------------------------------- 2. who may connect, and what
select lst.as_user(1);
select lst.ok(lst.err(format($q$select leave_selection_private.sheet_mirror_connect(%L, %L)$q$, :url, :key)) like 'permission denied%',
              'a signed-in administrator cannot connect a sheet (the project''s SQL editor only)');
select lst.ok(lst.err($q$select * from leave_selection_private.sheet_mirrors$q$) like 'permission denied%', 'nor read the connection');
select lst.ok(lst.err(format($q$select leave_selection_private.sheet_snapshot(lst.bay(), 1)$q$)) like 'permission denied%', 'nor build a copy');
select lst.ok(lst.err($q$select leave_selection_private.sheet_retry()$q$) like 'permission denied%', 'nor run the job');
select lst.as_owner();
select lst.ok(lst.err(format($q$select leave_selection_private.sheet_mirror_connect('https://example.com/exec', %L, lst.bay())$q$, :key))
              like 'That is not an Apps Script web app address%', 'only an Apps Script web app address');
select lst.ok(lst.err(format($q$select leave_selection_private.sheet_mirror_connect('https://script.google.com/macros/s/AKfycbTestTestTestTestTestTest/dev', %L, lst.bay())$q$, :key))
              like 'That is not an Apps Script web app address%', 'the deployed address (/exec), not the test one');
select lst.ok(lst.err(format($q$select leave_selection_private.sheet_mirror_connect(%L, 'short', lst.bay())$q$, :url)) like 'That is not the sheet''s key%', 'only a 64-character key');
select lst.ok(lst.err(format($q$select leave_selection_private.sheet_mirror_connect(%L, %L)$q$, :url, :key)) = 'Leave Selection serves more than one department: name it (the third argument).',
              'with two departments, the department must be named');
select lst.ok(lst.err(format($q$select leave_selection_private.sheet_mirror_connect(%L, %L, gen_random_uuid())$q$, :url, :key)) = 'That department does not use Leave Selection.',
              'only a department Leave Selection serves');
select lst.ok(lst.sent() = 0 and not exists (select 1 from vault.secrets), 'a refused connection keeps and sends nothing');

-- ---------------------------------------------------------------- 3. connecting sends the first copy, signed
select lst.ok(leave_selection_private.sheet_mirror_connect(' ' || :url || ' ', upper(:key), :bay) like 'Connected.%', 'Baytown''s sheet connected');
select lst.ok((select decrypted_secret from vault.decrypted_secrets where name = 'leave_selection_sheet_' || lst.bay()) = :key,
              'the key is kept in Vault (lower case), not in the connection');
select lst.ok((lst.mirror()).web_app_url = :url and (lst.mirror()).secret_name = 'leave_selection_sheet_' || lst.bay(), 'the connection names the address and the Vault secret');
select lst.ok(lst.sent() = 1, 'the first copy is queued');
select lst.ok((select url = :url and headers ->> 'Content-Type' = 'application/json' and timeout_milliseconds = 30000 from net._requests), 'to the web app, as JSON');
select lst.ok(lst.signed(:key), 'signed with the key (HMAC-SHA256 of the document)');
select lst.ok(not lst.signed('f' || right(:key, 63)), 'a different key gives a different signature');
select lst.ok(lst.last() ->> 'department' = 'Baytown Fire Department' and lst.last() ->> 'timezone' = 'America/Chicago'
              and lst.last() -> 'period' = jsonb_build_object('start', make_date(lst.y(), 1, 1)::text, 'end', make_date(lst.y(), 12, 31)::text)
              and (lst.last() ->> 'posted')::boolean = false and lst.last() -> 'awards' = '[]' and lst.last() -> 'selections' = '[]'
              and lst.last() -> 'log' = '[]' and lst.last() ->> 'sortedAt' = '',
              'the first copy: the period, nothing selected or awarded yet');
select lst.ok(lst.last() -> 'blocked' -> lst.t('A', 5) = '{"am": 2, "pm": 2, "note": "Training"}', 'blocked days, by half');
select lst.ok(lst.last() -> 'members' is null and lst.last()::text not like '%hire%', 'no roster details beyond the names on leave (no hire dates)');
select lst.ok((lst.last() ->> 'version')::bigint = (lst.mirror()).sent_version and (lst.mirror()).sent_version > 1700000000000000,
              'each copy carries its version (microseconds: always increasing)');
select lst.ok(lst.last() ->> 'updated' ~ '^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d\d/\d\d/\d{4} \d{1,2}:\d\d (AM|PM)$', 'times as the sheet shows them, in Central time');

-- ---------------------------------------------------------------- 4. each save sends one copy, at commit
select lst.as_user(2);
select lst.ok((leave_selection.submit(:bay, '2001', jsonb_build_array(lst.sv('A', 20), lst.sv('A', 21), lst.sv('A', 22)),
                 jsonb_build_array(lst.pto('A', 4), lst.pto('A', 6) || '{"part":"PM"}'), false, false) ->> 'ok')::boolean, '2001 submits');
select lst.as_owner();
select lst.ok(lst.sent() = 2, 'a selection sends one copy');
select lst.ok((select x ->> 'badge' = '2001' and x ->> 'last' = 'Last02' and x ->> 'kind' = 'On time' and x -> 'sv' = jsonb_build_array(lst.sv('A', 20), lst.sv('A', 21), lst.sv('A', 22))
                      and x -> 'pto' -> 1 ->> 'part' = 'PM' and (x ->> 'svDeclined')::boolean = false and x ->> 'submittedAt' <> ''
                 from jsonb_array_elements(lst.last() -> 'selections') x), 'the copy shows the selection as it was saved, with its parts');
select lst.ok(lst.signed(:key) and (lst.last() ->> 'version')::bigint > (select (body ->> 'payload')::jsonb ->> 'version' from net._requests where id = 1)::bigint,
              'signed, and newer than the last copy');
select lst.as_user(3);
select lst.ok(leave_selection.submit(:bay, '2002', '[]', jsonb_build_array(lst.pto('A', 4) || '{"part":"half"}'), true, false) ->> 'ok' = 'false', 'a refused selection');
select lst.as_owner();
select lst.ok(lst.sent() = 2, 'a refused save sends nothing');
select lst.as_user(1);
select lst.ok(leave_selection.block_days(:bay, array[lst.t('A', 7), lst.t('A', 8), lst.t('A', 9)], 1, 'Drill', 'AM'), 'three days blocked in one save');
select lst.as_owner();
select lst.ok(lst.sent() = 3, 'one save of many rows sends one copy');
begin;
select lst.as_user(3);
select lst.ok((leave_selection.submit(:bay, '2002', '[]', jsonb_build_array(lst.pto('A', 4)), true, false) ->> 'ok')::boolean, '2002 submits');
select lst.as_user(1);
select lst.ok(leave_selection.unblock_day(:bay, lst.t('A', 9)), 'and a day is unblocked, in the same transaction');
select lst.as_owner();
select lst.ok(lst.sent() = 3, 'nothing is sent before the transaction commits');
commit;
select lst.ok(lst.sent() = 4 and jsonb_array_length(lst.last() -> 'selections') = 2 and lst.last() -> 'blocked' -> lst.t('A', 9) is null,
              'one copy for the transaction, showing all of it');
begin;
select lst.as_user(4);
select lst.ok((leave_selection.submit(:bay, '2003', '[]', jsonb_build_array(lst.pto('A', 4)), true, false) ->> 'ok')::boolean, '2003 submits');
rollback;
select lst.as_owner();
select lst.ok(lst.sent() = 4, 'a rolled-back save sends nothing');
-- a change in another department never reaches Baytown's sheet
select lst.as_user(20);
select lst.ok(leave_selection.set_period(:other, make_date(lst.y(), 1, 1)::text, make_date(lst.y(), 12, 31)::text), 'Elsewhere sets its period');
select lst.as_owner();
select lst.ok(lst.sent() = 4, 'Elsewhere has no sheet: nothing is sent');

-- ---------------------------------------------------------------- 5. the draft, then the posted results
select lst.as_user(1);
select lst.ok(leave_selection.save_results(:bay, jsonb_build_object(
  'awards', jsonb_build_array(lst.a('2001', lst.t('A', 20), 'SV', 1), lst.a('2001', lst.t2('A', 20), 'SV', 1),
                              lst.a('2001', lst.t('A', 4)), lst.a('2002', lst.t('A', 4))),
  'svReview', '[]'::jsonb,
  'ptoDenied', jsonb_build_array(jsonb_build_object('badge', '2001', 'date', lst.t('A', 6), 'code', 'V', 'part', 'PM', 'reason', 'PM half full')))), 'Sort and assign');
select lst.as_owner();
select lst.ok(lst.sent() = 5 and (lst.last() ->> 'posted')::boolean = false and lst.last() ->> 'sortedAt' <> '', 'Sort and assign sends a copy: a draft');
select lst.ok(jsonb_array_length(lst.last() -> 'awards') = 4
              and (select bool_and(x ->> 'origin' = 'draw' and x ->> 'battalion' = 'A' and x ->> 'part' = 'full') from jsonb_array_elements(lst.last() -> 'awards') x)
              and (select x ->> 'last' = 'Last02' and x ->> 'code' = 'SV' and x ->> 'choice' = '1' from jsonb_array_elements(lst.last() -> 'awards') x
                    where x ->> 'date' = lst.t('A', 20)),
              'the draft awards, with names, battalion of the day, part and SV choice');
select lst.ok(lst.last() -> 'notAwarded' -> 'ptoDenied' -> 0 = jsonb_build_object('badge', '2001', 'first', 'First2', 'last', 'Last02', 'date', lst.t('A', 6), 'code', 'V', 'part', 'PM', 'reason', 'PM half full')
              and lst.last() -> 'log' = '[]', 'what could not be awarded, with names; no log before posting');
select lst.as_user(1);
select lst.ok(leave_selection.set_setting(:bay, 'published', true), 'results posted');
select lst.as_owner();
select lst.ok(lst.sent() = 6 and (lst.last() ->> 'posted')::boolean and lst.last() ->> 'postedAt' <> '', 'posting sends one copy: posted');
select lst.ok(jsonb_array_length(lst.last() -> 'awards') = 4 and jsonb_array_length(lst.last() -> 'log') = 4
              and (select bool_and(x ->> 'what' = 'Awarded' and x ->> 'origin' = 'draw') from jsonb_array_elements(lst.last() -> 'log') x),
              'the ledger''s awards, and the log: each awarded');
select lst.as_user(1);
select lst.ok(leave_selection.add_award(:bay, lst.ff(4), lst.t('A', 6), 'H', 'Covering – Station 2 “ok” é ✓ 🚒', false, 'AM') ->> 'part' = 'AM', 'an award added by hand');
select lst.ok(leave_selection.remove_award(:bay, (select (x ->> 'id')::bigint from jsonb_array_elements(leave_selection.admin_state(:bay) -> 'awards') x
                                                    where x ->> 'badge' = '2002' and x ->> 'date' = lst.t('A', 4)), 'Asked to cancel') is not null, 'an award removed');
select lst.as_owner();
select lst.ok(lst.sent() = 8, 'each change sends a copy');
select lst.ok((select x ->> 'origin' = 'manual' and x ->> 'part' = 'AM' and x ->> 'code' = 'H' and x ->> 'note' = 'Covering – Station 2 “ok” é ✓ 🚒' and x ->> 'last' = 'Last04'
                 from jsonb_array_elements(lst.last() -> 'awards') x where x ->> 'date' = lst.t('A', 6))
              and not exists (select 1 from jsonb_array_elements(lst.last() -> 'awards') x where x ->> 'badge' = '2002'),
              'the added award is on the copy; the removed one is not');
select lst.ok((select body::text !~ '[^\x01-\x7e]' and strpos(body ->> 'payload', 'Covering \u2013 Station 2 \u201cok\u201d \u00e9 \u2713 \ud83d\ude92') > 0
                 from net._requests order by id desc limit 1) and lst.signed(:key),
              'the copy is sent as ASCII (other characters as \u escapes, read back the same), and signed as sent');
select lst.ok((lst.last() -> 'log' -> 0 ->> 'what') = 'Removed' and (lst.last() -> 'log' -> 0 ->> 'reason') = 'Asked to cancel'
              and (lst.last() -> 'log' -> 0 ->> 'by') = 'First1 Last01' and (lst.last() -> 'log' -> 0 ->> 'badge') = '2002'
              and jsonb_array_length(lst.last() -> 'log') = 6, 'the log: newest first, who removed it and why');

-- ---------------------------------------------------------------- 6. the job: confirm, retry with waits, refresh daily
select lst.ok((lst.mirror()).acked_version = 0, 'not confirmed yet');
select leave_selection_private.sheet_retry() as n \gset
select lst.ok(:n = 0 and lst.sent() = 8, 'no answer yet, and under 3 minutes: wait');
select lst.answer(200, format('{"ok":true,"version":%s}', (lst.mirror()).sent_version));
select leave_selection_private.sheet_retry() as n \gset
select lst.ok(:n = 0 and (lst.mirror()).acked_version = (lst.mirror()).sent_version
              and (lst.mirror()).acked_at is not null and (lst.mirror()).last_status = 200 and (lst.mirror()).last_error is null, 'Google''s answer {"ok":true} confirms it');
select leave_selection_private.sheet_retry() as n \gset
select lst.ok(:n = 0 and lst.sent() = 8, 'up to date: nothing to send');
select lst.ok((select up_to_date and failed_in_a_row = 0 from leave_selection_private.sheet_mirror_status()), 'the status says up to date');
-- a refusal by the script
select leave_selection_private.sheet_send(:bay);
select lst.answer(200, '{"ok":false,"error":"This copy is not signed with this sheet''s key."}');
select leave_selection_private.sheet_retry() as n \gset
select lst.ok(:n = 0 and (lst.mirror()).attempts = 1
              and (lst.mirror()).last_error = 'HTTP 200: This copy is not signed with this sheet''s key.' and (lst.mirror()).request_id is null,
              'a refusal is noted in the script''s words');
select leave_selection_private.sheet_retry() as n \gset
select lst.ok(:n = 0 and lst.sent() = 9, 'after a failure: wait (2 minutes after the first)');
select lst.ago(3);
select leave_selection_private.sheet_retry() as n \gset
select lst.ok(:n = 1 and lst.sent() = 10, 'then send again');
-- Google's own error page
select lst.answer(500, '<html><head><style>p{}</style><title>Error</title></head><body><p>Script function not found: doPost</p></body></html>');
select leave_selection_private.sheet_retry() as n \gset
select lst.ok(:n = 0 and (lst.mirror()).attempts = 2 and (lst.mirror()).last_status = 500
              and (lst.mirror()).last_error = 'HTTP 500: Error Script function not found: doPost', 'an error page is noted as text');
select lst.ago(3);
select leave_selection_private.sheet_retry() as n \gset
select lst.ok(:n = 0, 'the wait grows: 4 minutes after the second failure');
select lst.ago(5);
select leave_selection_private.sheet_retry() as n \gset
select lst.ok(:n = 1 and lst.sent() = 11, 'then send again');
-- no answer at all
select lst.ago(4);
select leave_selection_private.sheet_retry() as n \gset
select lst.ok(:n = 0 and (lst.mirror()).attempts = 3 and (lst.mirror()).last_error = 'No answer recorded for the last copy.',
              'no answer after 3 minutes is a failure');
select lst.ago(60);
select leave_selection_private.sheet_retry() as n \gset
select lst.ok(:n = 1, 'sent again after the wait');
select lst.answer(null, null, true, null);
select leave_selection_private.sheet_retry() as n \gset
select lst.ok(:n = 0 and (lst.mirror()).last_error = 'No answer from Google within 30 seconds.' and (lst.mirror()).attempts = 4, 'a time-out is a failure');
select lst.ok((select not up_to_date and failed_in_a_row = 4 and last_error like 'No answer%' from leave_selection_private.sheet_mirror_status()), 'the status says so');
select lst.ago(20);
select leave_selection_private.sheet_retry() as n \gset
select lst.ok(:n = 1, 'the wait never grows past 15 minutes');
select lst.answer(200, '{"ok":true}');
select leave_selection_private.sheet_retry() as n \gset
select lst.ok(:n = 0 and (lst.mirror()).attempts = 0 and (lst.mirror()).last_error is null, 'confirmed: the failures are cleared');
-- a save while the last copy is unconfirmed is sent at once; the job sends a save whose copy was not sent
select lst.as_user(1);
select lst.ok(leave_selection.block_days(:bay, array[lst.t('A', 11)], 1, ''), 'a day blocked');
select lst.as_owner();
select lst.ok(lst.sent() = 14, 'sent at once');
-- (a save whose copy was not sent: its time is after the last copy's)
update leave_selection_private.sheet_mirrors set sent_at = sent_at - interval '1 minute', changed_at = now();
select leave_selection_private.sheet_retry() as n \gset
select lst.ok(:n = 0, 'the last copy is not answered yet: the job waits for it');
select lst.answer(200, '{"ok":true}');
select leave_selection_private.sheet_retry() as n \gset
select lst.ok(:n = 0 and (lst.mirror()).acked_version = (lst.mirror()).sent_version, 'confirmed');
select leave_selection_private.sheet_retry() as n \gset
select lst.ok(:n = 1 and lst.sent() = 15, 'a save newer than the last copy is sent by the job');
select lst.answer(200, '{"ok":true}');
select leave_selection_private.sheet_retry() as n \gset
select lst.ok(:n = 0, 'confirmed');
select leave_selection_private.sheet_retry() as n \gset
select lst.ok(:n = 0, 'nothing newer: nothing to send');
-- the daily refresh
update leave_selection_private.sheet_mirrors set acked_at = now() - interval '25 hours';
select leave_selection_private.sheet_retry() as n \gset
select lst.ok(:n = 1 and lst.sent() = 16, 'once a day the whole copy is sent again');

-- ---------------------------------------------------------------- 7. a save never fails because of the sheet
select lst.as_user(1);
select lst.ok(leave_selection.set_setting(:bay, 'locked', false), 'selections reopened for late requests');
select lst.as_owner();
select lst.ok(lst.sent() = 17, 'reopening sends a copy');
delete from vault.secrets;
select lst.as_user(5);
select lst.ok((leave_selection.submit(:bay, '2004', '[]', jsonb_build_array(lst.pto('A', 11)), true, false) ->> 'ok')::boolean, 'the key is gone from Vault: the save still goes through');
select lst.as_owner();
select lst.ok(lst.sent() = 17 and (lst.mirror()).last_error like 'Not sent: The sheet''s key is missing from Supabase Vault%', 'nothing is sent, and why is noted');
-- pg_net fails
alter function net.http_post(text, jsonb, jsonb, jsonb, integer) rename to http_post_real;
create function net.http_post(url text, body jsonb default '{}', params jsonb default '{}', headers jsonb default '{}', timeout_milliseconds int default 5000)
returns bigint language plpgsql as $$ begin raise exception 'pg_net is down'; end $$;
select lst.ok(leave_selection_private.sheet_mirror_connect(:url, :key, :bay) like 'Connected, but the first copy could not be sent (pg_net is down).%',
              'connecting again while pg_net fails: connected, and it says the copy is not sent yet');
select lst.ok((select decrypted_secret from vault.decrypted_secrets where name = 'leave_selection_sheet_' || lst.bay()) = :key
              and (lst.mirror()).last_error = 'Not sent: pg_net is down', 'the key is kept again; the failure is noted');
select lst.as_user(6);
select lst.ok((leave_selection.submit(:bay, '2005', '[]', jsonb_build_array(lst.pto('A', 12)), true, false) ->> 'ok')::boolean, 'pg_net fails: the save still goes through');
select lst.as_owner();
select lst.ok(exists (select 1 from leave_selection.submissions where firefighter_id = lst.ff(6)) and lst.sent() = 17, 'the selection is saved; nothing is sent');
select leave_selection_private.sheet_retry() as n \gset
select lst.ok(:n = 0 and (lst.mirror()).attempts = 1 and (lst.mirror()).last_error = 'Not sent: pg_net is down',
              'the job cannot send either: noted, it waits');
drop function net.http_post(text, jsonb, jsonb, jsonb, integer);
alter function net.http_post_real(text, jsonb, jsonb, jsonb, integer) rename to http_post;
select leave_selection_private.sheet_retry() as n \gset
select lst.ok(:n = 0, 'pg_net is back: the job waits out the 2 minutes');
select lst.ago(3);
select leave_selection_private.sheet_retry() as n \gset
select lst.ok(:n = 1 and lst.sent() = 18 and lst.signed(:key)
              and exists (select 1 from jsonb_array_elements(lst.last() -> 'selections') x where x ->> 'badge' = '2005'),
              'then sends what was not sent: the sheet catches up');
select lst.answer(200, '{"ok":true}');
select leave_selection_private.sheet_retry() as n \gset
select lst.ok(:n = 0 and (lst.mirror()).attempts = 0 and (lst.mirror()).last_error is null, 'confirmed');

-- ---------------------------------------------------------------- 8. disconnecting
select lst.ok(leave_selection_private.sheet_mirror_disconnect(:bay) like 'Disconnected.%', 'disconnected');
select lst.as_user(1);
select lst.ok(leave_selection.block_days(:bay, array[lst.t('A', 13)], 1, ''), 'a day blocked');
select lst.as_owner();
select leave_selection_private.sheet_retry() as n \gset
select lst.ok(:n = 0 and lst.sent() = 18, 'nothing more is sent, by a save or the job');

do $$ begin raise notice 'Σ sheet mirror: connect, one signed copy per save at commit, never stops a save, confirm/retry/refresh — all pass'; end $$;
