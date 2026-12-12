-- The database's submission check must say exactly what the original site's rules
-- say (public/js/rules.js), for every generated case. Run with
--   psql -v parity_file=<path from scripts/gen-rules-parity.mjs>
\set cases `cat :parity_file`
create temp table parity_cases as select :'cases'::jsonb as j;
do $$
declare
  c jsonb;
  v_got text[];
  v_want text[];
  v_n int := 0;
  v_choices int;
begin
  for c in select x from parity_cases, jsonb_array_elements(parity_cases.j) x loop
    v_n := v_n + 1;
    v_got := leave_selection_private.check_submission(c ->> 'battalion', (c ->> 'hire')::date, c -> 'sv', c -> 'pto',
      (c ->> 'start')::date, (c ->> 'end')::date, (c ->> 'declined')::boolean, c -> 'blocked', (c ->> 'fewer')::boolean);
    select coalesce(array_agg(e order by o), '{}') into v_want from jsonb_array_elements_text(c -> 'expected') with ordinality e(e, o);
    if v_got is distinct from v_want then
      raise exception 'parity case % differs: input % | rules.js % | database %', v_n, c - 'expected', v_want, v_got;
    end if;
    v_choices := leave_selection_private.sv_choices_required((c ->> 'hire')::date, (c ->> 'start')::date);
    if v_choices <> (c ->> 'nChoices')::int then
      raise exception 'parity case %: SV choices % vs rules.js %', v_n, v_choices, c ->> 'nChoices';
    end if;
  end loop;
  raise notice 'Σ rules parity: % generated submissions, database check identical to rules.js (messages and order)', v_n;
end $$;
