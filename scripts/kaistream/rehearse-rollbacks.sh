#!/usr/bin/env bash
# Rehearses the five rollback scripts against a LOCAL database, the way you would use them in an emergency:
#   1. roll back newest -> oldest (a rollback must run while everything that depends on it is already gone),
#   2. check the database still answers (the hardening migration, which has no down script by design, stays in place),
#   3. re-apply the same migrations oldest -> newest,
#   4. run the whole database test suite on the result.
# The hardening migration (20261110090000) is NOT rehearsed: it tightens privileges and replaces functions, and is recovered from the
# step-0 backup (docs/DEPLOYMENT.md section 12). Never point DB_URL at production.
#   supabase start && supabase db reset
#   DB_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres scripts/rehearse-rollbacks.sh
# Executed in the Phase F audit against local PostgreSQL 16 (down every rollbackable migration, up again): see docs/AUDIT_PHASE_F.md. Not yet against a real Supabase.
set -euo pipefail
DB_URL="${DB_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
case "$DB_URL" in *127.0.0.1*|*localhost*) ;; *) echo "refusing: DB_URL is not local"; exit 2;; esac
cd "$(dirname "$0")/.."
run() { psql "$DB_URL" -v ON_ERROR_STOP=1 -q -1 -f "$1" >/dev/null; }

downs=( $(ls supabase/rollback/*.down.sql | sort) )
for d in "${downs[@]}"; do [ -f "supabase/migrations/$(basename "${d%.down.sql}").sql" ] || { echo "no migration for $d"; exit 1; }; done

echo "== rolling back, newest first"
for ((i=${#downs[@]}-1; i>=0; i--)); do echo "   down  $(basename "${downs[i]}")"; run "${downs[i]}"; done
psql "$DB_URL" -v ON_ERROR_STOP=1 -q -c "select count(*) from public.donations" >/dev/null
echo "   the database still answers after the full rollback"

echo "== re-applying, oldest first"
for d in "${downs[@]}"; do m="supabase/migrations/$(basename "${d%.down.sql}").sql"; echo "   up    $(basename "$m")"; run "$m"; done

echo "== running the database tests on the re-applied schema"
supabase test db
