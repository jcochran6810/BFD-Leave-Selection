-- LOCAL ONLY. A synthetic "Baytown" (sign-in code baytownfd) with a South Command
-- station, present before the migrations run so 0002 has something to find.
insert into public.departments (id, name, slug, sign_in_code, subscription_status)
values ('11111111-1111-1111-1111-111111111111', 'Baytown Fire Department', 'baytown', 'baytownfd', 'active');
insert into public.stations (id, department_id, name) values
  ('51000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'South Command'),
  ('51000000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'Station 1'),
  ('51000000-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', 'Administration');
