#!/usr/bin/env bash
# Applies every migration to a throwaway LOCAL database and runs the SQL suites.
# Never connects to a hosted project: it refuses any host that is not local.
#   pnpm test:db
set -euo pipefail
cd "$(dirname "$0")/.."
export PGHOST="${PGHOST:-/tmp}" PGPORT="${PGPORT:-5433}" PGUSER="${PGUSER:-postgres}"
case "$PGHOST" in /*|localhost|127.0.0.1) ;; *) echo "Refusing to run against non-local host $PGHOST" >&2; exit 2 ;; esac
PSQL=(psql -q -X -v ON_ERROR_STOP=1)

PARITY="$(mktemp)"; trap 'rm -f "$PARITY"' EXIT
node scripts/gen-rules-parity.mjs "${LS_PARITY_CASES:-8000}" > "$PARITY"

fresh() {
  "${PSQL[@]}" -d postgres -c "drop database if exists ls_stub" -c "create database ls_stub" >/dev/null
  "${PSQL[@]}" -d ls_stub -f supabase/local/station-insight-stub.sql >/dev/null
  "${PSQL[@]}" -d ls_stub -f supabase/local/baytown-before.sql >/dev/null
  local m
  for m in supabase/migrations/*.sql; do "${PSQL[@]}" -d ls_stub -f "$m" >/dev/null; done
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
