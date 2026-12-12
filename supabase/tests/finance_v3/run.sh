#!/usr/bin/env bash
# Finance V3 Phase 2 SQL test runner. Builds DISPOSABLE databases, applies the real migrations, runs every suite.
#
#   PGUSER=postgres supabase/tests/finance_v3/run.sh           (needs a role that may CREATE/DROP DATABASE and CREATE ROLE)
#
# Environment: PG* variables select the server. FIN3_KEEP_DB=1 keeps the main test database for inspection.
# Never point this at a real project: it creates roles and drops databases named fin3_test_*.
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../../.." && pwd)"
SUFFIX="$$"
MAIN_DB="fin3_test_${SUFFIX}"
RB_DB="fin3_test_rb_${SUFFIX}"
FAILED=0
P=(psql -X -q -v ON_ERROR_STOP=1)

mapfile -t MIGRATIONS < <(ls "$REPO"/supabase/migrations/*finance_v3*.sql | sort)
mapfile -t ROLLBACKS  < <(ls "$REPO"/supabase/rollback/20270113*finance_v3*.rollback.sql | sort -r)      # Phase 2 only (indexes below)
mapfile -t ROLLBACKS_P7 < <(ls "$REPO"/supabase/rollback/20270118*finance_v3*.rollback.sql | sort -r)   # Phase 7, newest first
mapfile -t ROLLBACKS_P6 < <(ls "$REPO"/supabase/rollback/20270117*finance_v3*.rollback.sql | sort -r)   # Phase 6, newest first
mapfile -t ROLLBACKS_P5 < <(ls "$REPO"/supabase/rollback/20270116*finance_v3*.rollback.sql | sort -r)   # Phase 5, newest first
mapfile -t ROLLBACKS_P4 < <(ls "$REPO"/supabase/rollback/20270115*finance_v3*.rollback.sql | sort -r)   # Phase 4, newest first
mapfile -t ROLLBACKS_P3 < <(ls "$REPO"/supabase/rollback/20270114*finance_v3*.rollback.sql | sort -r)   # Phase 3, newest first

say()  { printf '%s\n' "$*"; }
fail() { say "FAIL: $*"; FAILED=1; }
pass() { say "PASS: $*"; }

newdb() {   # newdb <name>: stubs + real migrations (each applied twice to prove idempotency) + test helpers
  local db="$1" f
  "${P[@]}" -d postgres -c "drop database if exists \"$db\"" -c "create database \"$db\"" 2>&1 | grep -v NOTICE
  for f in "$REPO/supabase/tests/00_bootstrap_stubs.sql" "$HERE/harness/01_tenant_stubs.sql"; do
    "${P[@]}" -d "$db" -f "$f" 2>&1 | grep -v NOTICE
  done
  for f in "${MIGRATIONS[@]}"; do
    "${P[@]}" -d "$db" -f "$f" 2>&1 | grep -v NOTICE
    "${P[@]}" -d "$db" -f "$f" 2>&1 | grep -v NOTICE
  done
  "${P[@]}" -d "$db" -f "$HERE/harness/02_test_helpers.sql" 2>&1 | grep -v NOTICE
}

say "== applying migrations to a fresh database (each twice: idempotency check)"
newdb "$MAIN_DB"
for f in "${MIGRATIONS[@]}"; do say "   applied $(basename "$f")"; done

run_suite() {   # run_suite <file>
  local out rc
  out="$("${P[@]}" -d "$MAIN_DB" -f "$1" 2>&1)"; rc=$?
  printf '%s\n' "$out" | grep -E 'NOTICE:  (PASS|FAIL|SUMMARY)|ERROR' | sed -E 's/^psql:.*:[0-9]+: NOTICE:  //; s/^NOTICE:  //'
  [ $rc -eq 0 ] || fail "suite $(basename "$1") exited with status $rc"
}
say "== ledger suite";   run_suite "$HERE/ledger.test.sql"
say "== security suite"; run_suite "$HERE/security.test.sql"
say "== phase 3 suite"; run_suite "$HERE/phase3.test.sql"
say "== phase 4 suite"; run_suite "$HERE/phase4.test.sql"
say "== phase 5 suite"; run_suite "$HERE/phase5.test.sql"
say "== phase 6 suite"; run_suite "$HERE/phase6.test.sql"
say "== phase 7 suite"; run_suite "$HERE/phase7.test.sql"
say "== concurrency suite"
out="$(bash "$HERE/concurrency.sh" "$MAIN_DB" 2>&1)"; rc=$?
printf '%s\n' "$out" | grep -E 'NOTICE:  (PASS|FAIL|SUMMARY)|ERROR' | sed -E 's/^NOTICE:  //'
[ $rc -eq 0 ] || fail "concurrency suite exited with status $rc"

say "== end-to-end workflows (real Edge logic + real PostgreSQL; only Paystack verify and Resend send are fakes)"
out="$(FIN3_E2E_DB="$MAIN_DB" node --experimental-strip-types --test "$HERE/e2e/phase7.e2e.mjs" 2>&1)"; rc=$?
echo "$out" | grep -E "^(ok|not ok) " | sed 's/^ok /PASS: e2e /; s/^not ok /FAIL: e2e /'
[ $rc -eq 0 ] && pass "end-to-end workflow suite (14 tests)" || fail "end-to-end workflow suite failed: $(echo "$out" | grep -E '^not ok' | head -3)"

TOTALS="$("${P[@]}" -At -d "$MAIN_DB" -c "select count(*) filter (where passed) || ' passed, ' || count(*) filter (where not passed) || ' failed' from fin3_t.results")"
say "== totals across suites: $TOTALS"

# ----------------------------------------------------------------------------------------------------------------------
say "== rollback scripts"
newdb "$RB_DB"
U=$("${P[@]}" -At -d "$RB_DB" -c "select fin3_t.make_org('rb')::text")
M=$("${P[@]}" -At -d "$RB_DB" -c "select fin3_t.uid('rb','master')::text")
LEGACY_BEFORE=$("${P[@]}" -At -d "$RB_DB" -c "select (select count(*) from public.studio_organizations) || ',' || (select count(*) from public.studio_memberships) || ',' || (select count(*) from public.projects)")
"${P[@]}" -d "$RB_DB" -c "select fin3_t.as_user('$M')" -c "select public.fin3_init_organization('$U','KES')" >/dev/null 2>&1
rb() {  # rb <index in ROLLBACKS (0=newest)> [extra psql args...]
  local f="${ROLLBACKS[$1]}"; shift
  "${P[@]}" -d "$RB_DB" "$@" -f "$f" 2>&1
}
rb3() {  # Phase 3 rollbacks (newest first); they must succeed on a database with no Phase 3 data
  local f out
  for f in "${ROLLBACKS_P3[@]}"; do
    out=$("${P[@]}" -d "$RB_DB" -f "$f" 2>&1) && pass "phase 3 rollback $(basename "$f")" || fail "phase 3 rollback $(basename "$f"): $out"
  done
}
rb7() {  # Phase 7 rollback (legacy_validate fix; restores the previous body, no data touched)
  local f out
  for f in "${ROLLBACKS_P7[@]}"; do
    out=$("${P[@]}" -d "$RB_DB" -f "$f" 2>&1) && pass "phase 7 rollback $(basename "$f")" || fail "phase 7 rollback $(basename "$f"): $out"
  done
}
rb6() {  # Phase 6 rollbacks (reports, notifications, scheduler, Emma read); settings/links may be discarded
  local f out
  for f in "${ROLLBACKS_P6[@]}"; do
    out=$("${P[@]}" -d "$RB_DB" -c "set finance_v3.rollback_discard_settings = 'yes'" -f "$f" 2>&1) && pass "phase 6 rollback $(basename "$f")" || fail "phase 6 rollback $(basename "$f"): $out"
  done
}
rb5() {  # Phase 5 rollback (UI read services; preferences may be discarded)
  local f out
  for f in "${ROLLBACKS_P5[@]}"; do
    out=$("${P[@]}" -d "$RB_DB" -c "set finance_v3.rollback_discard_settings = 'yes'" -f "$f" 2>&1) && pass "phase 5 rollback $(basename "$f")" || fail "phase 5 rollback $(basename "$f"): $out"
  done
}
rb4() {  # Phase 4 rollbacks (newest first); allowed on a database with no Phase 4 data (settings may be discarded)
  local f out
  for f in "${ROLLBACKS_P4[@]}"; do
    out=$("${P[@]}" -d "$RB_DB" -c "set finance_v3.rollback_discard_settings = 'yes'" -f "$f" 2>&1) && pass "phase 4 rollback $(basename "$f")" || fail "phase 4 rollback $(basename "$f"): $out"
  done
}
rb7
rb6
rb5
rb4
rb3
# index 0 = 092000 (rpc), 1 = 091000 (engine), 2 = 090000 (core)
out=$(rb 1 2>&1); echo "$out" | grep -q "Roll back 20270113092000" && pass "engine rollback refuses while RPCs are installed" || fail "engine rollback should refuse before RPCs are removed: $out"
out=$(rb 0 2>&1) && pass "rpc rollback succeeds (data-safe)" || fail "rpc rollback: $out"
[ "$("${P[@]}" -At -d "$RB_DB" -c "select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'fin3\_%'")" = "0" ] && pass "no public.fin3_* function remains" || fail "fin3 functions remain"
out=$(rb 2 2>&1); echo "$out" | grep -q "Roll back 20270113092000 and 20270113091000 first" && pass "core rollback refuses while the engine is still installed" || fail "core rollback should refuse before the engine is removed: $out"
out=$(rb 1 2>&1) && pass "engine rollback succeeds when no entries exist" || fail "engine rollback: $out"
out=$(rb 2 2>&1); echo "$out" | grep -q "setup data" && pass "core rollback refuses to discard initialised setup data without explicit confirmation" || fail "core rollback should require confirmation: $out"
out=$(rb 2 -c "set finance_v3.rollback_discard_setup = 'yes'" 2>&1) && pass "core rollback succeeds with explicit confirmation" || fail "core rollback with confirmation: $out"
[ "$("${P[@]}" -At -d "$RB_DB" -c "select count(*) from pg_namespace where nspname='finance_v3'")" = "0" ] && pass "finance_v3 schema is gone" || fail "finance_v3 schema remains"
LEGACY_AFTER=$("${P[@]}" -At -d "$RB_DB" -c "select (select count(*) from public.studio_organizations) || ',' || (select count(*) from public.studio_memberships) || ',' || (select count(*) from public.projects)")
[ "$LEGACY_BEFORE" = "$LEGACY_AFTER" ] && pass "legacy tenant tables are untouched by rollback ($LEGACY_AFTER)" || fail "legacy tables changed: $LEGACY_BEFORE -> $LEGACY_AFTER"
for f in "${MIGRATIONS[@]}"; do "${P[@]}" -d "$RB_DB" -f "$f" 2>&1 | grep -v NOTICE; done
[ "$("${P[@]}" -At -d "$RB_DB" -c "select count(*) from finance_v3.accounts")" = "0" ] && pass "migrations re-apply cleanly after a full rollback" || fail "re-apply after rollback"

# rollback with ledger data present: protections must hold
"${P[@]}" -d "$RB_DB" -f "$HERE/harness/02_test_helpers.sql" >/dev/null 2>&1
"${P[@]}" -d "$RB_DB" -c "select fin3_t.as_user('$M')" -c "select public.fin3_init_organization('$U','KES')" -c "select public.fin3_post_journal('$U','rb-1',date '2026-11-15','x',null,fin3_t.simple_lines('10.00','KES'))" >/dev/null 2>&1
rb7
rb6
rb5
rb4
rb3
out=$(rb 0 2>&1) && pass "rpc rollback is allowed even with ledger data (functions only)" || fail "rpc rollback with data: $out"
out=$(rb 1 2>&1); echo "$out" | grep -q "Refusing to remove ledger protections" && pass "engine rollback REFUSES once entries are posted" || fail "engine rollback should refuse with posted entries: $out"
out=$(rb 2 -c "set finance_v3.rollback_discard_setup = 'yes'" 2>&1); echo "$out" | grep -q "Refusing to drop finance_v3: ledger data exists" && pass "core rollback REFUSES with ledger data even when confirmed" || fail "core rollback should refuse with ledger data: $out"
[ "$("${P[@]}" -At -d "$RB_DB" -c "select count(*) from finance_v3.journal_entries where status='posted'")" = "1" ] && pass "the posted entry survived every refused rollback" || fail "posted entry lost"

# ----------------------------------------------------------------------------------------------------------------------
if [ "${FIN3_KEEP_DB:-0}" != "1" ]; then
  "${P[@]}" -d postgres -c "drop database if exists \"$MAIN_DB\"" -c "drop database if exists \"$RB_DB\"" 2>&1 | grep -v NOTICE
else
  say "kept databases $MAIN_DB and $RB_DB"
fi
if [ $FAILED -ne 0 ] || echo "$TOTALS" | grep -qv ' 0 failed'; then say "RESULT: FAILED"; exit 1; fi
say "RESULT: ALL SUITES PASSED ($TOTALS; rollback checks passed)"
