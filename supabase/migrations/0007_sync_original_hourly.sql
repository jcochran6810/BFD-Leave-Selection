-- 0007 — Patrick's changes looked for every hour, on time (owner request, 2026-12-19).
--
-- In plain words:
--   * GitHub starts scheduled workflows late or skips them when it is busy: "Sync from the
--     original" is set to run every hour but ran every 4 to 7 hours (2026-12-18). The database's
--     own scheduler (pg_cron) runs on time: 0006's sheet job has run every minute without a miss.
--   * So every hour, at 17 minutes past, the database asks GitHub to run the workflow now
--     (the same as Actions › Sync from the original › Run workflow). GitHub's own hourly schedule
--     stays as a second way in; the workflow lets one run at a time, and a run that finds nothing
--     new ends in under a minute.
--   * Asking GitHub needs a token that can start this repository's workflows and nothing else
--     (a fine-grained token: this repository only, Actions: Read and write). It is kept in
--     Supabase Vault, never in a table. Nothing is sent until an administrator of the Station
--     Insight project runs, in the SQL editor:
--       select leave_selection_private.sync_original_connect('github_pat_…');
--     (docs/owner-setup-checklist.md, "Hourly sync"). Check it with
--       select * from leave_selection_private.sync_original_status();
--
-- ADDITIVE. One private table, private functions, one pg_cron job. No door for signed-in people
-- is added or changed; nothing of Station Insight's is touched.

-- ---------------------------------------------------------------------- pre-conditions
do $pre$
begin
  if not exists (select 1 from leave_selection.schema_migrations where version = '0006_sheet_mirror') then
    raise exception '0007: apply 0006_sheet_mirror first; nothing was changed.';
  end if;
  if to_regprocedure('net.http_post(text, jsonb, jsonb, jsonb, integer)') is null then
    raise exception '0007: needs the pg_net extension (Supabase › Database › Extensions); nothing was changed.';
  end if;
  if to_regprocedure('cron.schedule(text, text, text)') is null then
    raise exception '0007: needs the pg_cron extension (Supabase › Database › Extensions); nothing was changed.';
  end if;
  if to_regclass('vault.decrypted_secrets') is null or to_regprocedure('vault.create_secret(text, text, text, uuid)') is null
     or to_regprocedure('vault.update_secret(uuid, text, text, text, uuid)') is null then
    raise exception '0007: needs Supabase Vault (the supabase_vault extension); nothing was changed.';
  end if;
end $pre$;

-- ====================================================================== the connection

-- One row at most. The token itself is in Vault (secret_name), never in this table.
create table leave_selection_private.sync_original (
  id boolean primary key default true constraint sync_original_one_row check (id),
  secret_name text not null,
  connected_at timestamptz not null default now(),
  request_id bigint,       -- pg_net's id of the last request (GitHub's answer: net._http_response)
  sent_at timestamptz      -- when the database last asked GitHub to run the workflow
);
alter table leave_selection_private.sync_original enable row level security;
revoke all on leave_selection_private.sync_original from public, anon, authenticated;

-- The workflow GitHub is asked to run.
create function leave_selection_private.sync_original_url() returns text
language sql immutable set search_path = '' as $$
  select 'https://api.github.com/repos/jcochran6810/BFD-Leave-Selection/actions/workflows/sync-original.yml/dispatches'
$$;

-- Asks GitHub to run "Sync from the original" on main now. Without a token: does nothing.
-- Only queues the request (pg_net sends it after commit); GitHub's answer is read by the status.
create function leave_selection_private.sync_original_start() returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  v_row leave_selection_private.sync_original;
  v_token text;
  v_id bigint;
begin
  select * into v_row from leave_selection_private.sync_original for update;
  if not found then return null; end if;
  select s.decrypted_secret into v_token from vault.decrypted_secrets s where s.name = v_row.secret_name;
  if v_token is null then return null; end if;
  v_id := net.http_post(
    url := leave_selection_private.sync_original_url(),
    body := jsonb_build_object('ref', 'main'),
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || v_token,
      'Accept', 'application/vnd.github+json',
      'X-GitHub-Api-Version', '2022-11-28',
      'User-Agent', 'leave-selection-hourly-sync',
      'Content-Type', 'application/json'),
    timeout_milliseconds := 30000);
  update leave_selection_private.sync_original set request_id = v_id, sent_at = now();
  return v_id;
end $$;

-- What an administrator runs once (Supabase SQL editor): keeps the token in Vault and asks
-- GitHub for a first run straight away. Running it again with a new token replaces the old one.
create function leave_selection_private.sync_original_connect(p_token text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_name constant text := 'leave_selection_github_sync';
  v_token text := btrim(coalesce(p_token, ''));
  v_secret uuid;
begin
  if v_token !~ '^(github_pat_[A-Za-z0-9_]{20,255}|ghp_[A-Za-z0-9]{36})$' then
    raise exception 'That is not a GitHub token (it starts with github_pat_). Make one as docs/owner-setup-checklist.md says, then run this again.';
  end if;
  select s.id into v_secret from vault.decrypted_secrets s where s.name = v_name;
  if v_secret is null then
    perform vault.create_secret(v_token, v_name, 'Leave Selection: starts "Sync from the original" every hour (GitHub, Actions: Read and write on jcochran6810/BFD-Leave-Selection only)', null);
  else
    perform vault.update_secret(v_secret, v_token, null, null, null);
  end if;
  insert into leave_selection_private.sync_original (id, secret_name) values (true, v_name)
  on conflict (id) do update set secret_name = excluded.secret_name, connected_at = now(), request_id = null, sent_at = null;
  perform leave_selection_private.sync_original_start();
  return 'Connected. GitHub is asked to run "Sync from the original" now and then every hour at 17 past. '
      || 'In a minute, check: select * from leave_selection_private.sync_original_status();';
end $$;

-- Stops asking GitHub (its own schedule still runs) and forgets the token.
create function leave_selection_private.sync_original_disconnect() returns text
language plpgsql security definer set search_path = '' as $$
begin
  delete from vault.secrets s where s.name in (select o.secret_name from leave_selection_private.sync_original o);
  delete from leave_selection_private.sync_original;
  return 'Disconnected: the database no longer asks GitHub to run the sync, and the token is removed from Vault. '
      || 'GitHub''s own schedule still runs it when GitHub gets to it.';
end $$;

-- Is it working? GitHub answers 204 when it starts the run.
create function leave_selection_private.sync_original_status()
returns table (connected boolean, last_asked text, github_answer int, ok boolean, what_to_do text)
language plpgsql stable security definer set search_path = '' as $$
declare
  v_row leave_selection_private.sync_original;
  v_tz text := coalesce((select leave_selection_private.dept_tz(a.department_id)
                           from leave_selection.allowed_departments a order by a.added_at limit 1), 'UTC');
  v_status int;
  v_content text;
  v_timed_out boolean;
  v_error text;
  v_answered boolean := false;
begin
  select * into v_row from leave_selection_private.sync_original;
  if not found then
    return query select false, '', null::int, false,
      'Not connected: run select leave_selection_private.sync_original_connect(''github_pat_…''); with a token (docs/owner-setup-checklist.md, "Hourly sync").';
    return;
  end if;
  if not exists (select 1 from vault.decrypted_secrets s where s.name = v_row.secret_name) then
    return query select true, leave_selection_private.sheet_time(v_row.sent_at, v_tz), null::int, false,
      'The token is missing from Supabase Vault: run the connect line again with a token.';
    return;
  end if;
  if v_row.request_id is not null then
    select r.status_code, r.content, r.timed_out, r.error_msg into v_status, v_content, v_timed_out, v_error
      from net._http_response r where r.id = v_row.request_id;
    v_answered := found;
  end if;
  return query select true, leave_selection_private.sheet_time(v_row.sent_at, v_tz), v_status,
    coalesce(v_status between 200 and 299, false),
    case
      when v_row.sent_at is null then 'Waiting for the first hourly start (17 past the hour).'
      when not v_answered and v_row.sent_at > now() - interval '5 minutes' then 'Asked GitHub just now: check again in a minute.'
      when not v_answered then 'No answer recorded from GitHub. The next start is at 17 past the hour.'
      when v_status between 200 and 299 then 'Working: GitHub started the run (Actions › Sync from the original).'
      when coalesce(v_timed_out, false) or v_status is null then 'No answer from GitHub (' || coalesce(v_error, 'timed out') || '). It is asked again at 17 past the hour.'
      when v_status = 401 then 'GitHub refused the token: it has expired or was deleted. Make a new one and run the connect line again.'
      when v_status in (403, 404) then 'The token cannot start this repository''s workflows. It needs: Only select repositories › BFD-Leave-Selection, and Actions: Read and write.'
      else 'GitHub answered ' || v_status || ': ' || left(coalesce(v_content, ''), 200)
    end;
end $$;

revoke all on function
  leave_selection_private.sync_original_url(), leave_selection_private.sync_original_start(),
  leave_selection_private.sync_original_connect(text), leave_selection_private.sync_original_disconnect(),
  leave_selection_private.sync_original_status()
from public, anon, authenticated;

-- The job. (Re-running this file would replace it, not add a second.)
select cron.schedule('leave-selection-sync-original', '17 * * * *', 'select leave_selection_private.sync_original_start()');

-- ---------------------------------------------------------------------- post-conditions
do $post$
begin
  if exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
              where n.nspname in ('leave_selection', 'leave_selection_private') and c.relkind = 'r' and not c.relrowsecurity) then
    raise exception '0007: a Leave Selection table has no row security';
  end if;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname in ('leave_selection', 'leave_selection_private')
                and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c = 'search_path=""')) then
    raise exception '0007: a Leave Selection function has a search_path other than empty';
  end if;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname in ('leave_selection', 'leave_selection_private')
                and (has_function_privilege('anon', p.oid, 'execute')
                     or (n.nspname = 'leave_selection_private' and has_function_privilege('authenticated', p.oid, 'execute')))) then
    raise exception '0007: a Leave Selection function is callable by someone it should not be';
  end if;
  if (select array_agg(p.proname::text order by p.proname) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'leave_selection' and has_function_privilege('authenticated', p.oid, 'execute'))
     is distinct from array['add_award', 'admin_state', 'approve_release', 'block_days', 'clear_selections', 'deadline_notice_recipients',
                            'dismiss_shift_change', 'info', 'load_member', 'lookup', 'me', 'my_departments', 'my_leave',
                            'record_deadline_notice', 'remove_award', 'request_open_day', 'results', 'save_results', 'save_round',
                            'second_factor_needed', 'set_deadline', 'set_period', 'set_setting', 'submit', 'submit_reselection', 'unblock_day'] then
    raise exception '0007: the functions signed-in users may call are not the reviewed list';
  end if;
  if has_table_privilege('authenticated', 'leave_selection_private.sync_original', 'select')
     or has_table_privilege('anon', 'leave_selection_private.sync_original', 'select') then
    raise exception '0007: the sync connection is readable by signed-in people';
  end if;
  if not exists (select 1 from cron.job where jobname = 'leave-selection-sync-original') then
    raise exception '0007: the hourly sync job is not scheduled';
  end if;
end $post$;

insert into leave_selection.schema_migrations (version) values ('0007_sync_original_hourly');
