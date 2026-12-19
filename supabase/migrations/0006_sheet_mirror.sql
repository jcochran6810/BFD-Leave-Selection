-- 0006 — A live copy on a Google Sheet (owner decision, 2026-12-18).
--
-- In plain words:
--   * The database stays the only record. A Google Sheet gets a read-only copy of what Leave
--     Selection holds: members' selections as they are saved, the draft results after each
--     Sort and assign (marked DRAFT), the awarded leave once posted with every later change
--     (open days, open-slot rounds, awards added or removed by hand, shift-change releases),
--     blocked days, and a change log.
--   * When anything of that is saved, the copy is sent at the moment the save is committed,
--     from inside the database (pg_net). It never slows or stops the save: if the copy cannot
--     be built or sent, the save goes through and a job (pg_cron, every minute) sends it again
--     until Google confirms it. Each copy is the whole picture, so the sheet heals itself.
--   * Each copy is signed (HMAC-SHA256) with a key only the database (Supabase Vault) and the
--     sheet's script know; the script refuses anything else, and anything older than what it
--     already shows.
--   * Nothing is sent until an administrator of the Station Insight project connects a sheet
--     (integrations/google-sheet/SETUP.md): select leave_selection_private.sheet_mirror_connect(...).
--
-- ADDITIVE. One private table (sheet_mirrors), private functions, deferred triggers on the
-- Leave Selection tables (they only read and queue a request), and one pg_cron job. No door for
-- signed-in people is added or changed; nothing of Station Insight's is touched.

-- ---------------------------------------------------------------------- pre-conditions
do $pre$
begin
  if not exists (select 1 from leave_selection.schema_migrations where version = '0005_half_shifts') then
    raise exception '0006: apply 0005_half_shifts first; nothing was changed.';
  end if;
  if to_regprocedure('net.http_post(text, jsonb, jsonb, jsonb, integer)') is null then
    raise exception '0006: needs the pg_net extension (Supabase › Database › Extensions); nothing was changed.';
  end if;
  if to_regprocedure('cron.schedule(text, text, text)') is null then
    raise exception '0006: needs the pg_cron extension (Supabase › Database › Extensions); nothing was changed.';
  end if;
  if to_regclass('vault.decrypted_secrets') is null or to_regprocedure('vault.create_secret(text, text, text, uuid)') is null
     or to_regprocedure('vault.update_secret(uuid, text, text, text, uuid)') is null then
    raise exception '0006: needs Supabase Vault (the supabase_vault extension); nothing was changed.';
  end if;
  if to_regprocedure('extensions.hmac(text, text, text)') is null then
    raise exception '0006: needs pgcrypto in the extensions schema; nothing was changed.';
  end if;
end $pre$;

-- ====================================================================== the connection

-- One sheet per department. The key itself is in Vault (secret_name), never in this table.
create table leave_selection_private.sheet_mirrors (
  department_id uuid primary key references public.departments (id) on delete cascade,
  web_app_url text not null
    constraint sheet_mirrors_url check (web_app_url ~ '^https://script\.google\.com/(a/macros/[A-Za-z0-9.-]+/|macros/)s/[A-Za-z0-9_-]{20,200}/exec$'),
  secret_name text not null,
  enabled boolean not null default true,
  version bigint not null default 0,        -- the last copy built (microseconds since 1970: always increasing)
  changed_at timestamptz,                   -- the last save the sheet must show
  sent_version bigint not null default 0,
  sent_at timestamptz,
  request_id bigint,                        -- pg_net's id of the last request (its answer: net._http_response)
  acked_version bigint not null default 0,  -- the last copy Google confirmed
  acked_at timestamptz,
  attempts int not null default 0,          -- failed sends in a row (the job waits longer after each)
  last_status int,
  last_error text,
  connected_at timestamptz not null default now()
);
alter table leave_selection_private.sheet_mirrors enable row level security;
revoke all on leave_selection_private.sheet_mirrors from public, anon, authenticated;

-- ====================================================================== the copy

-- A time as the sheet shows it, in the department's time zone: "Fri 12/18/2026 10:42 PM".
create function leave_selection_private.sheet_time(p timestamptz, p_tz text) returns text
language sql stable set search_path = '' as $$
  select case when p is null then '' else to_char(p at time zone p_tz, 'Dy MM/DD/YYYY FMHH12:MI AM') end
$$;

-- Who did something, as the sheet names them: the roster name of the signed-in person.
create function leave_selection_private.sheet_who(p_department uuid, p_user uuid) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce((select nullif(btrim(coalesce(f.first_name, '') || ' ' || coalesce(f.last_name, '')), '')
                     from public.firefighters f
                    where f.department_id = p_department and f.profile_id = p_user
                    order by f.active desc nulls last limit 1),
                  case when p_user is null then '' else 'Station Insight user' end)
$$;

-- Everything the sheet shows, for one department, in one JSON document.
create function leave_selection_private.sheet_snapshot(p_department uuid, p_version bigint) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  st leave_selection.settings := leave_selection_private.settings_of(p_department);
  v_fin leave_selection.finalisations := leave_selection_private.final_of(p_department);
  v_tz text := leave_selection_private.dept_tz(p_department);
  v_late timestamptz := leave_selection_private.late_after(p_department);
  v_posted boolean;
  v_res jsonb;
begin
  v_posted := v_fin.finalized_at is not null;
  v_res := case when v_posted then leave_selection_private.ledger_results_json(p_department)
                when st.last_run is null then null else leave_selection_private.results_json(p_department) end;
  return jsonb_build_object(
    'version', p_version,
    'departmentId', p_department,
    'department', coalesce((select d.name from public.departments d where d.id = p_department), ''),
    'updated', leave_selection_private.sheet_time(now(), v_tz),
    'timezone', v_tz,
    'period', jsonb_build_object('start', to_char(st.period_start, 'YYYY-MM-DD'), 'end', to_char(st.period_end, 'YYYY-MM-DD')),
    'posted', v_posted,
    'postedAt', leave_selection_private.sheet_time(v_fin.finalized_at, v_tz),
    'published', coalesce(st.published, false),
    'sortedAt', leave_selection_private.sheet_time(st.last_run, v_tz),
    'deadline', coalesce(to_char(st.deadline, 'YYYY-MM-DD'), ''),
    'blocked', leave_selection_private.blocked_of(p_department),
    -- once posted: the ledger's live awards; before: the last Sort and assign (a draft)
    'awards', case
      when v_posted then coalesce((
        select jsonb_agg(jsonb_build_object(
                 'date', to_char(a.day, 'YYYY-MM-DD'), 'badge', coalesce(r.badge, ''),
                 'first', coalesce(f.first_name, ''), 'last', coalesce(f.last_name, 'Not on the roster'),
                 'rank', coalesce(r.rank, f.rank, ''), 'battalion', coalesce(a.battalion, ''),
                 'code', a.code, 'part', a.part, 'origin', a.source, 'choice', a.sv_choice,
                 'overCap', a.over_cap, 'note', coalesce(a.note, ''),
                 'at', leave_selection_private.sheet_time(a.created_at, v_tz))
               order by a.day, f.last_name collate "C", f.first_name collate "C", a.id)
          from leave_selection.awards a
          left join public.firefighters f on f.id = a.firefighter_id and f.department_id = a.department_id
          left join leave_selection_private.roster(p_department) r on r.firefighter_id = a.firefighter_id
         where a.department_id = p_department and a.period_start = st.period_start and a.period_end = st.period_end
           and a.status = 'awarded'), '[]')
      when v_res is null then '[]'
      else coalesce((
        select jsonb_agg(jsonb_build_object(
                 'date', x ->> 'date', 'badge', x ->> 'badge',
                 'first', coalesce(r.first_name, ''), 'last', coalesce(r.last_name, 'Not on the roster'),
                 'rank', coalesce(r.rank, ''), 'battalion', leave_selection_private.batt_on((x ->> 'date')::date),
                 'code', x ->> 'code', 'part', coalesce(x ->> 'part', 'full'), 'origin', 'draw',
                 'choice', x -> 'choice', 'overCap', false, 'note', '',
                 'at', leave_selection_private.sheet_time(st.last_run, v_tz))
               order by x ->> 'date', r.last_name collate "C", r.first_name collate "C", o)
          from jsonb_array_elements(v_res -> 'awards') with ordinality e(x, o)
          left join leave_selection_private.roster(p_department) r on r.badge = x ->> 'badge'), '[]')
      end,
    -- what could not be awarded (the draw's and each open-slot round's), with names
    'notAwarded', jsonb_build_object(
      'svReview', coalesce((select jsonb_agg(x || jsonb_build_object('first', coalesce(r.first_name, ''), 'last', coalesce(r.last_name, 'Not on the roster')) order by o)
                              from jsonb_array_elements(coalesce(v_res -> 'svReview', '[]')) with ordinality e(x, o)
                              left join leave_selection_private.roster(p_department) r on r.badge = x ->> 'badge'), '[]'),
      'ptoDenied', coalesce((select jsonb_agg(x || jsonb_build_object('first', coalesce(r.first_name, ''), 'last', coalesce(r.last_name, 'Not on the roster')) order by o)
                              from jsonb_array_elements(coalesce(v_res -> 'ptoDenied', '[]')) with ordinality e(x, o)
                              left join leave_selection_private.roster(p_department) r on r.badge = x ->> 'badge'), '[]')),
    -- every award, release and removal of this period, newest first (posted results only)
    'log', case when not v_posted then '[]' else coalesce((
        select jsonb_agg(jsonb_build_object('at', leave_selection_private.sheet_time(e.at, v_tz), 'what', e.what,
                                            'date', to_char(a.day, 'YYYY-MM-DD'), 'code', a.code, 'part', a.part,
                                            'badge', coalesce(r.badge, ''), 'first', coalesce(f.first_name, ''),
                                            'last', coalesce(f.last_name, 'Not on the roster'),
                                            'origin', a.source, 'choice', a.sv_choice, 'overCap', a.over_cap,
                                            'reason', e.reason, 'by', leave_selection_private.sheet_who(p_department, e.by))
               order by e.at desc, a.id desc, e.n desc)
          from leave_selection.awards a
          cross join lateral (values (1, a.created_at, 'Awarded', coalesce(a.note, ''), a.created_by),
                                     (2, a.status_at, case a.status when 'released' then 'Released (shift change)' else 'Removed' end,
                                         coalesce(a.status_reason, ''), a.status_by)) e(n, at, what, reason, by)
          left join public.firefighters f on f.id = a.firefighter_id and f.department_id = a.department_id
          left join leave_selection_private.roster(p_department) r on r.firefighter_id = a.firefighter_id
         where a.department_id = p_department and a.period_start = st.period_start and a.period_end = st.period_end
           and (e.n = 1 or a.status <> 'awarded')), '[]') end,
    -- what members asked for: the selection, and a new one after an approved shift change
    'selections', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'badge', r.badge, 'first', r.first_name, 'last', r.last_name, 'battalion', r.battalion, 'rank', r.rank,
                 'kind', s.kind, 'submittedAt', leave_selection_private.sheet_time(s.submitted_at, v_tz),
                 'svDeclined', s.sv_declined, 'svFewer', s.sv_fewer, 'sv', s.sv, 'pto', s.pto)
               order by r.last_name collate "C", r.first_name collate "C", s.n)
          from (select x.firefighter_id, x.sv, x.pto, x.sv_declined, x.sv_fewer, x.submitted_at, 1 as n,
                       case when v_late is not null and x.submitted_at >= v_late then 'After the deadline' else 'On time' end as kind
                  from leave_selection.submissions x where x.department_id = p_department
                union all
                (select distinct on (x.shift_change_id) x.firefighter_id, x.sv, x.pto, x.sv_declined, x.sv_fewer, x.submitted_at, 2,
                        'New selection after a shift change'
                   from leave_selection.reselections x
                   join leave_selection.shift_changes c on c.id = x.shift_change_id
                  where x.department_id = p_department and c.period_start = st.period_start and c.period_end = st.period_end
                  order by x.shift_change_id, x.submitted_at desc, x.id desc)) s
          join leave_selection_private.roster(p_department) r on r.firefighter_id = s.firefighter_id), '[]')
  );
end;
$$;

-- ====================================================================== sending

-- The copy as ASCII text: every other character written as a JSON \uXXXX escape (which reads
-- back as the same character). The signed bytes are then the same however Google decodes them.
create function leave_selection_private.sheet_ascii(p text) returns text
language plpgsql immutable set search_path = '' as $$
declare
  v text := p;
  ch text;
  cp int;
begin
  for ch in select distinct m[1] from regexp_matches(p, '([^\x01-\x7e])', 'g') m loop
    cp := ascii(ch);
    v := replace(v, ch, case when cp < 65536 then '\u' || lpad(to_hex(cp), 4, '0')
                             else '\u' || to_hex(55296 + ((cp - 65536) >> 10)) || '\u' || to_hex(56320 + ((cp - 65536) & 1023)) end);
  end loop;
  return v;
end;
$$;

-- Builds the copy, signs it and queues it for sending (pg_net sends it once this transaction
-- commits; a rolled-back save sends nothing). Returns pg_net's request id, or null when the
-- department has no sheet connected.
create function leave_selection_private.sheet_send(p_department uuid) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  m leave_selection_private.sheet_mirrors;
  v_key text;
  v_version bigint;
  v_payload text;
  v_request bigint;
begin
  select * into m from leave_selection_private.sheet_mirrors where department_id = p_department and enabled for update;
  if not found then return null; end if;
  select s.decrypted_secret into v_key from vault.decrypted_secrets s where s.name = m.secret_name;
  if v_key is null then
    raise exception 'The sheet''s key is missing from Supabase Vault (%). Connect the sheet again.', m.secret_name;
  end if;
  v_version := greatest(m.version + 1, (extract(epoch from clock_timestamp()) * 1000000)::bigint);
  v_payload := leave_selection_private.sheet_ascii(leave_selection_private.sheet_snapshot(p_department, v_version)::text);
  v_request := net.http_post(
    url := m.web_app_url,
    body := jsonb_build_object('payload', v_payload, 'signature', encode(extensions.hmac(v_payload, v_key, 'sha256'), 'hex')),
    params := '{}'::jsonb,
    headers := '{"Content-Type": "application/json"}'::jsonb,
    timeout_milliseconds := 30000);
  update leave_selection_private.sheet_mirrors
     set version = v_version, sent_version = v_version, sent_at = now(), request_id = v_request
   where department_id = p_department;
  return v_request;
end;
$$;

-- After a save, at commit: send the department's copy, once per transaction however many rows
-- changed. Never stops the save: a failure is noted and the job sends it again.
create function leave_selection_private.sheet_changed() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_dept uuid := case when tg_op = 'DELETE' then old.department_id else new.department_id end;
  v_mark text := coalesce(current_setting('leave_selection.sheet_sent', true), '');
  v_tx text := txid_current()::text;
begin
  if split_part(v_mark, ' ', 1) = v_tx and strpos(v_mark, v_dept::text) > 0 then return null; end if;
  if not exists (select 1 from leave_selection_private.sheet_mirrors where department_id = v_dept and enabled) then return null; end if;
  perform set_config('leave_selection.sheet_sent',
                     case when split_part(v_mark, ' ', 1) = v_tx then v_mark || ' ' || v_dept::text else v_tx || ' ' || v_dept::text end, true);
  begin
    update leave_selection_private.sheet_mirrors set changed_at = now() where department_id = v_dept;
  exception when others then
    null;   -- (the save goes through; the daily copy brings the sheet up to date)
  end;
  begin
    perform leave_selection_private.sheet_send(v_dept);
  exception when others then
    update leave_selection_private.sheet_mirrors set last_error = left('Not sent: ' || sqlerrm, 300) where department_id = v_dept;
  end;
  return null;
end;
$$;

-- Google's answer counts as confirmed only when the sheet's script answered {"ok":true,...}.
-- (An Apps Script web app answers with a redirect to its result; pg_net follows it.) A refusal
-- is {"ok":false,"error":"..."}; anything else (Google's sign-in or error pages) is a failure.
create function leave_selection_private.sheet_confirmed(p_status int, p_content text) returns boolean
language sql immutable set search_path = '' as $$
  select coalesce(p_status between 200 and 299 and p_content like '%"ok":true%', false)
$$;

-- Why a copy failed, in a line: the script's own words, else the page's text without its markup.
create function leave_selection_private.sheet_failure(p_status int, p_content text, p_error text, p_timed_out boolean) returns text
language plpgsql immutable set search_path = '' as $$
declare v text;
begin
  if nullif(p_error, '') is not null then return left(p_error, 300); end if;
  if p_timed_out then return 'No answer from Google within 30 seconds.'; end if;
  begin
    v := (p_content::jsonb) ->> 'error';
  exception when others then v := null;
  end;
  v := coalesce(nullif(btrim(v), ''),
                nullif(btrim(regexp_replace(regexp_replace(regexp_replace(coalesce(p_content, ''), '<(script|style)[^>]*>.*?</\1>', ' ', 'gi'),
                                                           '<[^>]*>', ' ', 'g'), '\s+', ' ', 'g')), ''));
  return left('HTTP ' || coalesce(p_status::text, '?') || coalesce(': ' || v, ''), 300);
end;
$$;

-- The job (every minute): confirm what Google answered; send again what is unconfirmed or
-- failed (waiting 1, 2, 4, 8, then 15 minutes after each failure), a save whose copy was not
-- sent, and once a day the whole copy (roster names, anything typed over on the sheet).
create function leave_selection_private.sheet_retry() returns int
language plpgsql security definer set search_path = '' as $$
declare
  m leave_selection_private.sheet_mirrors;
  r record;
  v_sent int := 0;
  v_wait interval;
begin
  for m in select * from leave_selection_private.sheet_mirrors where enabled order by department_id loop
    begin
      v_wait := least(interval '15 minutes', interval '1 minute' * power(2, least(m.attempts, 4)));
      if m.request_id is not null and m.acked_version < m.sent_version then
        select x.status_code, x.content, x.timed_out, x.error_msg into r from net._http_response x where x.id = m.request_id;
        if found and leave_selection_private.sheet_confirmed(r.status_code, r.content) then
          update leave_selection_private.sheet_mirrors
             set acked_version = m.sent_version, acked_at = now(), attempts = 0, last_status = r.status_code, last_error = null
           where department_id = m.department_id and sent_version = m.sent_version;
          continue;
        end if;
        if found then
          update leave_selection_private.sheet_mirrors
             set attempts = attempts + 1, last_status = r.status_code,
                 last_error = leave_selection_private.sheet_failure(r.status_code, r.content, r.error_msg, r.timed_out),
                 request_id = null
           where department_id = m.department_id and request_id = m.request_id;
          continue;   -- sent again by a later run, after the wait
        end if;
        -- no answer recorded yet: give it 3 minutes (pg_net keeps answers for hours)
        if m.sent_at < now() - interval '3 minutes' then
          update leave_selection_private.sheet_mirrors
             set attempts = attempts + 1, last_error = 'No answer recorded for the last copy.', request_id = null
           where department_id = m.department_id;
        end if;
        continue;
      end if;
      if (m.acked_version < m.sent_version or (m.changed_at is not null and (m.sent_at is null or m.changed_at > m.sent_at)))
         and (m.sent_at is null or m.attempts = 0 or m.sent_at < now() - v_wait) then
        perform leave_selection_private.sheet_send(m.department_id);
        v_sent := v_sent + 1;
      elsif m.acked_version = m.sent_version and (m.acked_at is null or m.acked_at < now() - interval '24 hours') then
        perform leave_selection_private.sheet_send(m.department_id);
        v_sent := v_sent + 1;
      end if;
    exception when others then
      update leave_selection_private.sheet_mirrors set attempts = attempts + 1, last_error = left('Not sent: ' || sqlerrm, 300)
       where department_id = m.department_id;
    end;
  end loop;
  return v_sent;
end;
$$;

-- ====================================================================== connecting a sheet (owner, SQL editor)

-- Run by an administrator of the Station Insight project in the Supabase SQL editor, with the
-- web app address and the key the sheet's "Leave Selection › Connect…" shows. Keeps the key in
-- Vault and sends the first copy. Running it again (a new key or address) replaces both.
-- p_department: Leave Selection's department; may be left out while Leave Selection serves one.
create function leave_selection_private.sheet_mirror_connect(p_web_app_url text, p_key text, p_department uuid default null) returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_dept uuid := p_department;
  v_name text;
  v_secret uuid;
  v_url text := btrim(coalesce(p_web_app_url, ''));
  v_key text := lower(btrim(coalesce(p_key, '')));
begin
  if v_dept is null then
    if (select count(*) from leave_selection.allowed_departments) <> 1 then
      raise exception 'Leave Selection serves more than one department: name it (the third argument).';
    end if;
    select a.department_id into v_dept from leave_selection.allowed_departments a;
  end if;
  if not exists (select 1 from leave_selection.allowed_departments a where a.department_id = v_dept) then
    raise exception 'That department does not use Leave Selection.';
  end if;
  if v_url !~ '^https://script\.google\.com/(a/macros/[A-Za-z0-9.-]+/|macros/)s/[A-Za-z0-9_-]{20,200}/exec$' then
    raise exception 'That is not an Apps Script web app address (https://script.google.com/macros/s/…/exec). Copy it from the sheet''s Leave Selection › Connect.';
  end if;
  if v_key !~ '^[0-9a-f]{64}$' then
    raise exception 'That is not the sheet''s key (64 letters and digits). Copy it from the sheet''s Leave Selection › Connect.';
  end if;
  v_name := 'leave_selection_sheet_' || v_dept::text;
  select s.id into v_secret from vault.decrypted_secrets s where s.name = v_name;
  if v_secret is null then
    perform vault.create_secret(v_key, v_name, 'Leave Selection: signs the live copy sent to the Google Sheet', null);
  else
    perform vault.update_secret(v_secret, v_key, null, null, null);
  end if;
  insert into leave_selection_private.sheet_mirrors (department_id, web_app_url, secret_name, changed_at)
  values (v_dept, v_url, v_name, now())
  on conflict (department_id) do update
    set web_app_url = excluded.web_app_url, secret_name = excluded.secret_name, enabled = true, changed_at = now(),
        acked_version = 0, attempts = 0, last_status = null, last_error = null, request_id = null, connected_at = now();
  begin
    perform leave_selection_private.sheet_send(v_dept);
  exception when others then
    update leave_selection_private.sheet_mirrors set last_error = left('Not sent: ' || sqlerrm, 300) where department_id = v_dept;
    return 'Connected, but the first copy could not be sent (' || sqlerrm || '). It is sent again within a few minutes: '
           || 'select * from leave_selection_private.sheet_mirror_status() shows how it is going.';
  end;
  return 'Connected. The first copy is on its way; the sheet fills within a minute (Leave Selection › Status in the sheet shows it).';
end;
$$;

-- Stop sending (the sheet keeps what it shows). Connect again to start.
create function leave_selection_private.sheet_mirror_disconnect(p_department uuid default null) returns text
language plpgsql security definer set search_path = '' as $$
begin
  update leave_selection_private.sheet_mirrors set enabled = false
   where p_department is null or department_id = p_department;
  return 'Disconnected. Nothing more is sent to the sheet.';
end;
$$;

-- How the copy is doing, for an administrator in the SQL editor.
create function leave_selection_private.sheet_mirror_status()
returns table (department text, enabled boolean, last_saved text, last_sent text, confirmed text, up_to_date boolean,
               failed_in_a_row int, last_answer int, last_error text)
language sql stable security definer set search_path = '' as $$
  select d.name, m.enabled,
         leave_selection_private.sheet_time(m.changed_at, leave_selection_private.dept_tz(m.department_id)),
         leave_selection_private.sheet_time(m.sent_at, leave_selection_private.dept_tz(m.department_id)),
         leave_selection_private.sheet_time(m.acked_at, leave_selection_private.dept_tz(m.department_id)),
         m.acked_version = m.sent_version and (m.changed_at is null or m.sent_at >= m.changed_at),
         m.attempts, m.last_status, m.last_error
    from leave_selection_private.sheet_mirrors m join public.departments d on d.id = m.department_id
$$;

revoke all on function leave_selection_private.sheet_time(timestamptz, text), leave_selection_private.sheet_who(uuid, uuid),
  leave_selection_private.sheet_snapshot(uuid, bigint), leave_selection_private.sheet_ascii(text), leave_selection_private.sheet_send(uuid), leave_selection_private.sheet_changed(),
  leave_selection_private.sheet_confirmed(int, text), leave_selection_private.sheet_failure(int, text, text, boolean),
  leave_selection_private.sheet_retry(),
  leave_selection_private.sheet_mirror_connect(text, text, uuid), leave_selection_private.sheet_mirror_disconnect(uuid),
  leave_selection_private.sheet_mirror_status()
from public, anon, authenticated;

-- ====================================================================== what starts a copy

-- Deferred: each fires at commit, after every change of the save is in, so one copy shows the
-- whole save. (blocked_days: the calendar's blocks; settings: the period and deadline; results:
-- each Sort and assign; finalisations, awards, rounds: posting and every change after it.)
create constraint trigger sheet_mirror_changed after insert or update or delete on leave_selection.submissions
  deferrable initially deferred for each row execute function leave_selection_private.sheet_changed();
create constraint trigger sheet_mirror_changed after insert or update or delete on leave_selection.reselections
  deferrable initially deferred for each row execute function leave_selection_private.sheet_changed();
create constraint trigger sheet_mirror_changed after insert or update or delete on leave_selection.results
  deferrable initially deferred for each row execute function leave_selection_private.sheet_changed();
create constraint trigger sheet_mirror_changed after insert or update on leave_selection.awards
  deferrable initially deferred for each row execute function leave_selection_private.sheet_changed();
create constraint trigger sheet_mirror_changed after insert or update or delete on leave_selection.blocked_days
  deferrable initially deferred for each row execute function leave_selection_private.sheet_changed();
create constraint trigger sheet_mirror_changed after insert or update on leave_selection.settings
  deferrable initially deferred for each row execute function leave_selection_private.sheet_changed();
create constraint trigger sheet_mirror_changed after insert on leave_selection.finalisations
  deferrable initially deferred for each row execute function leave_selection_private.sheet_changed();
create constraint trigger sheet_mirror_changed after insert on leave_selection.rounds
  deferrable initially deferred for each row execute function leave_selection_private.sheet_changed();

-- The job. (Re-running this file would replace it, not add a second.)
select cron.schedule('leave-selection-sheet-mirror', '* * * * *', 'select leave_selection_private.sheet_retry()');

-- ---------------------------------------------------------------------- post-conditions
do $post$
begin
  if exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
              where n.nspname in ('leave_selection', 'leave_selection_private') and c.relkind = 'r' and not c.relrowsecurity) then
    raise exception '0006: a Leave Selection table has no row security';
  end if;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname in ('leave_selection', 'leave_selection_private')
                and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c = 'search_path=""')) then
    raise exception '0006: a Leave Selection function has a search_path other than empty';
  end if;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname in ('leave_selection', 'leave_selection_private')
                and (has_function_privilege('anon', p.oid, 'execute')
                     or (n.nspname = 'leave_selection_private' and has_function_privilege('authenticated', p.oid, 'execute')))) then
    raise exception '0006: a Leave Selection function is callable by someone it should not be';
  end if;
  if (select array_agg(p.proname::text order by p.proname) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'leave_selection' and has_function_privilege('authenticated', p.oid, 'execute'))
     is distinct from array['add_award', 'admin_state', 'approve_release', 'block_days', 'clear_selections', 'deadline_notice_recipients',
                            'dismiss_shift_change', 'info', 'load_member', 'lookup', 'me', 'my_departments', 'my_leave',
                            'record_deadline_notice', 'remove_award', 'request_open_day', 'results', 'save_results', 'save_round',
                            'second_factor_needed', 'set_deadline', 'set_period', 'set_setting', 'submit', 'submit_reselection', 'unblock_day'] then
    raise exception '0006: the functions signed-in users may call are not the reviewed list';
  end if;
  if has_table_privilege('authenticated', 'leave_selection_private.sheet_mirrors', 'select')
     or has_table_privilege('anon', 'leave_selection_private.sheet_mirrors', 'select') then
    raise exception '0006: the sheet connection is readable by signed-in people';
  end if;
  if (select count(*) from pg_trigger t where t.tgname = 'sheet_mirror_changed') <> 8 then
    raise exception '0006: a table is missing its sheet trigger';
  end if;
  if not exists (select 1 from cron.job where jobname = 'leave-selection-sheet-mirror') then
    raise exception '0006: the sheet job is not scheduled';
  end if;
end $post$;

insert into leave_selection.schema_migrations (version) values ('0006_sheet_mirror');
