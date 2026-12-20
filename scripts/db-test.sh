#!/usr/bin/env bash
# Applies every migration to a throwaway LOCAL database and runs the SQL suites.
# Never connects to a hosted project: it refuses any host that is not local.
#   pnpm test:db
set -euo pipefail
cd "$(dirname "$0")/.."
export PGHOST="${PGHOST:-/tmp}" PGPORT="${PGPORT:-5433}" PGUSER="${PGUSER:-postgres}"
case "$PGHOST" in /*|localhost|127.0.0.1) ;; *) echo "Refusing to run against non-local host $PGHOST" >&2; exit 2 ;; esac
PSQL=(psql -q -X -v ON_ERROR_STOP=1)
# Sort and compare text exactly as the Station Insight database does (ICU, en-US). A
# server's own default can differ: CI's postgres image sorts "selections_cleared" before
# "selection_submitted"; Station Insight sorts it after.
LIKE_PRODUCTION="template template0 locale_provider icu icu_locale 'en-US' locale 'C.UTF-8'"

PARITY="$(mktemp)"; trap 'rm -f "$PARITY"' EXIT
node scripts/gen-rules-parity.mjs "${LS_PARITY_CASES:-8000}" > "$PARITY"

fresh() {
  "${PSQL[@]}" -d postgres -c "drop database if exists ls_stub" -c "create database ls_stub $LIKE_PRODUCTION" >/dev/null
  "${PSQL[@]}" -d ls_stub -f supabase/local/station-insight-stub.sql >/dev/null
  "${PSQL[@]}" -d ls_stub -f supabase/local/supabase-platform-stub.sql >/dev/null
  "${PSQL[@]}" -d ls_stub -f supabase/local/baytown-before.sql >/dev/null
  local m
  # each migration in one transaction, as in production: it applies whole or not at all
  for m in supabase/migrations/*.sql; do "${PSQL[@]}" --single-transaction -d ls_stub -f "$m" >/dev/null; done
}
for f in supabase/tests/*.sql; do
  fresh
  "${PSQL[@]}" -d ls_stub -v parity_file="$PARITY" -f "$f" 2>&1 | { grep -E "Σ|ERROR|FAILED|CONTEXT|psql:" || true; } | sed "s/^.*NOTICE:  /  /"
  [ "${PIPESTATUS[0]}" -eq 0 ] || { echo "✗ $(basename "$f") FAILED" >&2; exit 1; }
done
# Migrations are re-runnable on top of themselves only through the ledger; prove they apply twice to nothing new:
"${PSQL[@]}" -At -d ls_stub -c "select count(*) from leave_selection.schema_migrations" | grep -qx "$(ls supabase/migrations/*.sql | wc -l)" \
  || { echo "✗ every migration must add its row to leave_selection.schema_migrations" >&2; exit 1; }
echo "  Σ ledger: every migration recorded"

# 0002 refuses (and records nothing) where Baytown or its South Command is missing
"${PSQL[@]}" -d postgres -c "drop database if exists ls_stub" -c "create database ls_stub $LIKE_PRODUCTION" >/dev/null
"${PSQL[@]}" -d ls_stub -f supabase/local/station-insight-stub.sql >/dev/null
"${PSQL[@]}" --single-transaction -d ls_stub -f supabase/migrations/0001_foundation.sql >/dev/null
if "${PSQL[@]}" --single-transaction -d ls_stub -f supabase/migrations/0002_baytown.sql >/dev/null 2>&1; then
  echo "✗ 0002 must refuse to run without Baytown" >&2; exit 1
fi
[ "$("${PSQL[@]}" -At -d ls_stub -c "select count(*) from leave_selection.schema_migrations where version = '0002_baytown'")" = 0 ] \
  || { echo "✗ a refused 0002 must not be recorded" >&2; exit 1; }
echo "  Σ 0002: refuses without Baytown, records nothing"

# 0003 refuses (and changes and records nothing) until Station Insight's 0404 has added firefighters.rank_date
"${PSQL[@]}" -d postgres -c "drop database if exists ls_stub" -c "create database ls_stub $LIKE_PRODUCTION" >/dev/null
"${PSQL[@]}" -d ls_stub -f supabase/local/station-insight-stub.sql -c "alter table public.firefighters drop column rank_date" >/dev/null
"${PSQL[@]}" -d ls_stub -f supabase/local/baytown-before.sql >/dev/null
for m in supabase/migrations/0001_foundation.sql supabase/migrations/0002_baytown.sql; do "${PSQL[@]}" --single-transaction -d ls_stub -f "$m" >/dev/null; done
if "${PSQL[@]}" --single-transaction -d ls_stub -f supabase/migrations/0003_rank_date_from_roster.sql >/dev/null 2>&1; then
  echo "✗ 0003 must refuse to run before Station Insight's 0404 (no firefighters.rank_date)" >&2; exit 1
fi
[ "$("${PSQL[@]}" -At -d ls_stub -c "select count(*) from leave_selection.schema_migrations where version = '0003_rank_date_from_roster'")" = 0 ] \
  || { echo "✗ a refused 0003 must not be recorded" >&2; exit 1; }
[ "$("${PSQL[@]}" -At -d ls_stub -c "select prosrc like '%member_staffing_profiles%' from pg_proc where oid = 'leave_selection_private.roster(uuid)'::regprocedure")" = t ] \
  || { echo "✗ a refused 0003 must leave roster() as it was" >&2; exit 1; }
echo "  Σ 0003: refuses before Station Insight 0404 (no roster rank date), changes and records nothing"

# 0004 refuses (and changes and records nothing) where the department has no time zone to read the deadline in
"${PSQL[@]}" -d postgres -c "drop database if exists ls_stub" -c "create database ls_stub $LIKE_PRODUCTION" >/dev/null
"${PSQL[@]}" -d ls_stub -f supabase/local/station-insight-stub.sql -c "alter table public.departments drop column timezone" >/dev/null
"${PSQL[@]}" -d ls_stub -f supabase/local/baytown-before.sql >/dev/null
for m in supabase/migrations/000[123]_*.sql; do "${PSQL[@]}" --single-transaction -d ls_stub -f "$m" >/dev/null; done
if "${PSQL[@]}" --single-transaction -d ls_stub -f supabase/migrations/0004_awards_and_changes.sql >/dev/null 2>&1; then
  echo "✗ 0004 must refuse to run without departments.timezone" >&2; exit 1
fi
[ "$("${PSQL[@]}" -At -d ls_stub -c "select count(*) from leave_selection.schema_migrations where version = '0004_awards_and_changes'")" = 0 ] \
  || { echo "✗ a refused 0004 must not be recorded" >&2; exit 1; }
[ "$("${PSQL[@]}" -At -d ls_stub -c "select to_regclass('leave_selection.awards') is null and not exists (select 1 from pg_attribute where attrelid = 'leave_selection.settings'::regclass and attname = 'deadline')")" = t ] \
  || { echo "✗ a refused 0004 must leave the schema as it was" >&2; exit 1; }
echo "  Σ 0004: refuses without a department time zone, changes and records nothing"

# 0005 refuses (and changes and records nothing) before 0004
"${PSQL[@]}" -d postgres -c "drop database if exists ls_stub" -c "create database ls_stub $LIKE_PRODUCTION" >/dev/null
"${PSQL[@]}" -d ls_stub -f supabase/local/station-insight-stub.sql >/dev/null
"${PSQL[@]}" -d ls_stub -f supabase/local/baytown-before.sql >/dev/null
for m in supabase/migrations/000[123]_*.sql; do "${PSQL[@]}" --single-transaction -d ls_stub -f "$m" >/dev/null; done
if "${PSQL[@]}" --single-transaction -d ls_stub -f supabase/migrations/0005_half_shifts.sql >/dev/null 2>&1; then
  echo "✗ 0005 must refuse to run before 0004" >&2; exit 1
fi
[ "$("${PSQL[@]}" -At -d ls_stub -c "select count(*) from leave_selection.schema_migrations where version = '0005_half_shifts'")" = 0 ] \
  && [ "$("${PSQL[@]}" -At -d ls_stub -c "select count(*) from pg_attribute where attrelid = 'leave_selection.blocked_days'::regclass and attname in ('am', 'pm')")" = 0 ] \
  || { echo "✗ a refused 0005 must change and record nothing" >&2; exit 1; }
echo "  Σ 0005: refuses before 0004, changes and records nothing"

# 0006 refuses (and changes and records nothing) without pg_net, and before 0005
"${PSQL[@]}" -d postgres -c "drop database if exists ls_stub" -c "create database ls_stub $LIKE_PRODUCTION" >/dev/null
"${PSQL[@]}" -d ls_stub -f supabase/local/station-insight-stub.sql >/dev/null
"${PSQL[@]}" -d ls_stub -f supabase/local/supabase-platform-stub.sql -c "set client_min_messages = warning" -c "drop schema net cascade" >/dev/null
"${PSQL[@]}" -d ls_stub -f supabase/local/baytown-before.sql >/dev/null
for m in supabase/migrations/000[12345]_*.sql; do "${PSQL[@]}" --single-transaction -d ls_stub -f "$m" >/dev/null; done
if "${PSQL[@]}" --single-transaction -d ls_stub -f supabase/migrations/0006_sheet_mirror.sql >/dev/null 2>&1; then
  echo "✗ 0006 must refuse to run without pg_net" >&2; exit 1
fi
[ "$("${PSQL[@]}" -At -d ls_stub -c "select count(*) from leave_selection.schema_migrations where version = '0006_sheet_mirror'")" = 0 ] \
  && [ "$("${PSQL[@]}" -At -d ls_stub -c "select to_regclass('leave_selection_private.sheet_mirrors') is null and not exists (select 1 from pg_trigger where tgname = 'sheet_mirror_changed') and not exists (select 1 from cron.job)")" = t ] \
  || { echo "✗ a refused 0006 must change and record nothing" >&2; exit 1; }
"${PSQL[@]}" -d postgres -c "drop database if exists ls_stub" -c "create database ls_stub $LIKE_PRODUCTION" >/dev/null
"${PSQL[@]}" -d ls_stub -f supabase/local/station-insight-stub.sql >/dev/null
"${PSQL[@]}" -d ls_stub -f supabase/local/supabase-platform-stub.sql >/dev/null
"${PSQL[@]}" -d ls_stub -f supabase/local/baytown-before.sql >/dev/null
for m in supabase/migrations/000[1234]_*.sql; do "${PSQL[@]}" --single-transaction -d ls_stub -f "$m" >/dev/null; done
if "${PSQL[@]}" --single-transaction -d ls_stub -f supabase/migrations/0006_sheet_mirror.sql >/dev/null 2>&1; then
  echo "✗ 0006 must refuse to run before 0005" >&2; exit 1
fi
[ "$("${PSQL[@]}" -At -d ls_stub -c "select to_regclass('leave_selection_private.sheet_mirrors') is null and not exists (select 1 from cron.job)")" = t ] \
  || { echo "✗ a refused 0006 must change and record nothing" >&2; exit 1; }
echo "  Σ 0006: refuses without pg_net or before 0005, changes and records nothing"

# 0007 refuses (and changes and records nothing) before 0006
"${PSQL[@]}" -d postgres -c "drop database if exists ls_stub" -c "create database ls_stub $LIKE_PRODUCTION" >/dev/null
"${PSQL[@]}" -d ls_stub -f supabase/local/station-insight-stub.sql >/dev/null
"${PSQL[@]}" -d ls_stub -f supabase/local/supabase-platform-stub.sql >/dev/null
"${PSQL[@]}" -d ls_stub -f supabase/local/baytown-before.sql >/dev/null
for m in supabase/migrations/000[12345]_*.sql; do "${PSQL[@]}" --single-transaction -d ls_stub -f "$m" >/dev/null; done
if "${PSQL[@]}" --single-transaction -d ls_stub -f supabase/migrations/0007_sync_original_hourly.sql >/dev/null 2>&1; then
  echo "✗ 0007 must refuse to run before 0006" >&2; exit 1
fi
[ "$("${PSQL[@]}" -At -d ls_stub -c "select to_regclass('leave_selection_private.sync_original') is null and not exists (select 1 from cron.job) and not exists (select 1 from leave_selection.schema_migrations where version = '0007_sync_original_hourly')")" = t ] \
  || { echo "✗ a refused 0007 must change and record nothing" >&2; exit 1; }
echo "  Σ 0007: refuses before 0006, changes and records nothing"

# 0008 refuses (and changes and records nothing) before Station Insight's public.session_second_step_done()
"${PSQL[@]}" -d postgres -c "drop database if exists ls_stub" -c "create database ls_stub $LIKE_PRODUCTION" >/dev/null
"${PSQL[@]}" -d ls_stub -f supabase/local/station-insight-stub.sql -c "drop function public.session_second_step_done()" >/dev/null
"${PSQL[@]}" -d ls_stub -f supabase/local/supabase-platform-stub.sql >/dev/null
"${PSQL[@]}" -d ls_stub -f supabase/local/baytown-before.sql >/dev/null
for m in supabase/migrations/000[1234567]_*.sql; do "${PSQL[@]}" --single-transaction -d ls_stub -f "$m" >/dev/null; done
if "${PSQL[@]}" --single-transaction -d ls_stub -f supabase/migrations/0008_vouched_second_step.sql >/dev/null 2>&1; then
  echo "✗ 0008 must refuse to run before Station Insight's public.session_second_step_done()" >&2; exit 1
fi
[ "$("${PSQL[@]}" -At -d ls_stub -c "select count(*) from leave_selection.schema_migrations where version = '0008_vouched_second_step'")" = 0 ] \
  && [ "$("${PSQL[@]}" -At -d ls_stub -c "select prosrc like '%''aal''%' from pg_proc where oid = 'leave_selection.second_factor_needed()'::regprocedure")" = t ] \
  || { echo "✗ a refused 0008 must change and record nothing" >&2; exit 1; }
echo "  Σ 0008: refuses before Station Insight's session_second_step_done(), changes and records nothing"
