-- 0002 — Baytown Fire Department: the one department Leave Selection serves,
-- and who administers it there (owner's instruction, 2026-12-12).
--
-- Data, not code: the department and the station are found by their Station
-- Insight sign-in code and name, never by a hard-coded id. Administrators come
-- from the department's own Station Insight roster, so a promotion or a transfer
-- made there changes who administers here on the next request:
--   * Battalion Chiefs, Division Chiefs, Assistant Chiefs and the Fire Chief —
--     at any station;
--   * Captains whose roster station is South Command (one per shift).
-- Station Insight department administrators also administer (0001).
--
-- This does NOT switch the module on. The owner does that in Station Insight
-- (Admin › Departments › Baytown › Modules › Leave Selection).

-- Fails (and changes nothing) unless exactly one department has the sign-in code
-- and it has exactly one station named South Command (review S1, N4).
do $$
declare
  v_dept uuid;
  v_south uuid;
begin
  begin
    select d.id into strict v_dept from public.departments d where lower(d.sign_in_code) = 'baytownfd';
  exception when no_data_found or too_many_rows then
    raise exception '0002: expected exactly one department with sign-in code baytownfd';
  end;
  begin
    select s.id into strict v_south from public.stations s
     where s.department_id = v_dept and lower(btrim(s.name)) = 'south command';
  exception when no_data_found or too_many_rows then
    raise exception '0002: expected exactly one Baytown station named South Command';
  end;

  insert into leave_selection.allowed_departments (department_id, note)
  values (v_dept, 'Baytown Fire Department — the only department Leave Selection serves (owner, 2026-12-12)')
  on conflict (department_id) do nothing;

  insert into leave_selection.admin_rules (department_id, rank_key, station_id, note) values
    (v_dept, 'battalionchief', null, 'Battalion Chiefs'),
    (v_dept, 'divisionchief', null, 'Division Chiefs'),
    (v_dept, 'assistantchief', null, 'Assistant Chiefs'),
    (v_dept, 'firechief', null, 'Fire Chief'),
    (v_dept, 'chief', null, 'Fire Chief (rank entered as "Chief")'),
    (v_dept, 'captain', v_south, 'South Command captains (one per shift)'),
    (v_dept, 'capt', v_south, 'South Command captains (rank entered as "Capt")')
  on conflict do nothing;

  insert into leave_selection.schema_migrations (version) values ('0002_baytown');
end $$;
