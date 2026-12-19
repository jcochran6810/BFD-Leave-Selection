#!/usr/bin/env bash
# LOCAL ONLY. (Re)creates the throwaway database "ls_demo" for trying the site:
# the Station Insight stand-in tables, a made-up Baytown, every migration, and a made-up roster.
#   PGHOST=/tmp PGPORT=5433 bash scripts/local-demo-db.sh
set -euo pipefail
cd "$(dirname "$0")/.."
export PGHOST="${PGHOST:-/tmp}" PGPORT="${PGPORT:-5433}" PGUSER="${PGUSER:-postgres}"
case "$PGHOST" in /*|localhost|127.0.0.1) ;; *) echo "Refusing to run against non-local host $PGHOST" >&2; exit 2 ;; esac
PSQL=(psql -q -X -v ON_ERROR_STOP=1)
"${PSQL[@]}" -d postgres -c "drop database if exists ls_demo" -c "create database ls_demo template template0 locale_provider icu icu_locale 'en-US' locale 'C.UTF-8'" >/dev/null
for f in supabase/local/station-insight-stub.sql supabase/local/supabase-platform-stub.sql supabase/local/baytown-before.sql supabase/migrations/*.sql supabase/local/demo-seed.sql; do
  "${PSQL[@]}" -d ls_demo -f "$f" >/dev/null
done
echo "ls_demo ready: sign in with department code baytownfd, identifier bc-a or eng-1c (administrators) or ff-1 (member), password demo"
echo "pages: / (the original site), /admin/awards (Awards & changes), /my-leave (My leave)"
