#!/usr/bin/env bash
# Kaistream SQL test runner. Builds DISPOSABLE databases, applies the real migrations once each, in order (they are NOT written to be re-runnable), and runs:
#   1. every pgTAP suite in this folder                       2. the ISOLATION proof: nothing outside schema kaistream changes
#   3. the rollback rehearsal: down newest-first, back up, pgTAP again
#
#   PGUSER=postgres supabase/tests/kaistream/run.sh           (needs a role that may CREATE/DROP DATABASE and CREATE ROLE; needs pgTAP installed)
#
# Never point this at a real project: it creates roles and drops databases named ks_test_*.
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../../.." && pwd)"
SUF="$$"; DB="ks_test_$SUF"; ISO="ks_test_iso_$SUF"; RB="ks_test_rb_$SUF"
FAILED=0
P=(psql -X -q -v ON_ERROR_STOP=1)
mapfile -t MIGRATIONS < <(ls "$REPO"/supabase/migrations/*_kaistream_*.sql | sort)
mapfile -t ROLLBACKS  < <(ls "$REPO"/supabase/rollback/*_kaistream_*.rollback.sql | sort -r)
say(){ printf '%s\n' "$*"; }; fail(){ say "FAIL: $*"; FAILED=1; }; pass(){ say "PASS: $*"; }

newdb() {   # newdb <name> [fake]: Supabase stubs (+ optional KairFlow stand-in) + the real migrations, each applied once
  local db="$1" f
  "${P[@]}" -d postgres -c "drop database if exists \"$db\"" -c "create database \"$db\"" 2>&1 | grep -v NOTICE
  "${P[@]}" -d "$db" -f "$HERE/harness/01_supabase_stubs.sql" 2>&1 | grep -v NOTICE
  "${P[@]}" -d postgres -c "alter database \"$db\" set search_path = public, extensions"
  [ "${2:-}" = fake ] && "${P[@]}" -d "$db" -f "$HERE/harness/02_fake_kairflow.sql" 2>&1 | grep -v NOTICE
  [ "${2:-}" = fake ] && return 0
  apply_all "$db" || fail "a migration failed while building $db"
}
apply_all() { local db="$1" f; for f in "${MIGRATIONS[@]}"; do "${P[@]}" -d "$db" -f "$f" 2>&1 | grep -v NOTICE; [ "${PIPESTATUS[0]}" = 0 ] || return 1; done; }

suite() {   # suite <db> <label>: every *.test.sql; any "not ok" or ERROR fails
  local db="$1" label="$2" t out ok nk er tot=0 bad=0
  for t in $(ls "$HERE"/*.test.sql | sort); do
    out=$(psql -X -tA -v ON_ERROR_STOP=0 -d "$db" -f "$t" 2>&1)
    # "# Looks like you planned N tests but ran M" / "failed N tests" are pgTAP's way of saying the plan and the run disagree: that is a failure too.
    ok=$(grep -c '^ok ' <<<"$out"); nk=$(grep -c -E '^not ok |^# Looks like' <<<"$out"); er=$(grep -c 'ERROR:' <<<"$out")
    tot=$((tot+ok)); bad=$((bad+nk+er))
    if [ "$nk$er" != "00" ]; then say "  $(basename "$t"): not ok $nk, errors $er"; grep -E '^not ok|^# Looks like|ERROR:' <<<"$out" | head -4 | sed 's/^/      /'; fi
  done
  [ "$bad" = 0 ] && pass "$label: $tot pgTAP assertions" || fail "$label: $bad problem(s) among $tot passing assertions"
}

say "== 1. pgTAP"; newdb "$DB"; suite "$DB" "pgTAP on the migrated schema"

say "== 2. isolation (nothing outside schema kaistream may change)"
newdb "$ISO" fake
psql -X -tA -d "$ISO" -f "$HERE/harness/03_snapshot.sql" > "/tmp/ks_iso_before_$SUF.txt" 2>&1
apply_all "$ISO" || fail "a migration failed on the KairFlow stand-in (a name collision would show here)"
psql -X -tA -d "$ISO" -f "$HERE/harness/03_snapshot.sql" > "/tmp/ks_iso_after_$SUF.txt" 2>&1
n=$(wc -l < "/tmp/ks_iso_before_$SUF.txt")
if [ "$n" -gt 100 ] && diff -q "/tmp/ks_iso_before_$SUF.txt" "/tmp/ks_iso_after_$SUF.txt" >/dev/null; then pass "isolation: $n ACL/default-ACL/policy/role lines outside kaistream are identical"
else fail "isolation: something outside schema kaistream changed (or the snapshot is empty)"; diff "/tmp/ks_iso_before_$SUF.txt" "/tmp/ks_iso_after_$SUF.txt" | head -12; fi
for c in REL FN SCHEMA DEFACL POLICY ROLEATTR; do grep -q "^$c " "/tmp/ks_iso_before_$SUF.txt" || fail "isolation snapshot is missing category $c (the check would be blind)"; done

say "== 3. rollback rehearsal"
newdb "$RB"
for d in "${ROLLBACKS[@]}"; do [ -f "$REPO/supabase/migrations/$(basename "${d%.rollback.sql}").sql" ] || fail "rollback without a migration: $(basename "$d")"; done
ok=1; for d in "${ROLLBACKS[@]}"; do "${P[@]}" -1 -d "$RB" -f "$d" 2>&1 | grep -v NOTICE; [ "${PIPESTATUS[0]}" = 0 ] || { fail "down: $(basename "$d")"; ok=0; break; }; done
[ "$ok" = 1 ] && psql -X -q -v ON_ERROR_STOP=1 -d "$RB" -c 'select count(*) from kaistream.donations' >/dev/null && pass "rolled back ${#ROLLBACKS[@]} migrations; kaistream.donations still answers"
for ((i=${#ROLLBACKS[@]}-1;i>=0;i--)); do m="$REPO/supabase/migrations/$(basename "${ROLLBACKS[i]%.rollback.sql}").sql"; "${P[@]}" -1 -d "$RB" -f "$m" 2>&1 | grep -v NOTICE; [ "${PIPESTATUS[0]}" = 0 ] || { fail "re-apply: $(basename "$m")"; break; }; done
suite "$RB" "pgTAP after rollback + re-apply"

for db in "$DB" "$ISO" "$RB"; do [ -n "${KS_KEEP_DB:-}" ] || "${P[@]}" -d postgres -c "drop database if exists \"$db\"" 2>/dev/null; done
rm -f /tmp/ks_iso_*_"$SUF".txt
[ "$FAILED" = 0 ] && say "ALL KAISTREAM SQL CHECKS PASSED" || { say "KAISTREAM SQL CHECKS FAILED"; exit 1; }
