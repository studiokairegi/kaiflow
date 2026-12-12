#!/usr/bin/env bash
# Finance V3 Phase 2: real concurrent sessions against a disposable PostgreSQL.
# Usage: concurrency.sh <database>      (connection settings come from the usual PG* environment variables)
# Proves: gapless unique entry numbers under parallel posting, single-entry idempotency under parallel replay,
# exactly-one reversal under parallel reversal attempts, one entry per provider reference under parallel delivery,
# and exactly-one posting of a draft under parallel posting attempts.
set -uo pipefail
DB="${1:?usage: concurrency.sh <database>}"
Q=(psql -X -q -At -v ON_ERROR_STOP=1 -d "$DB")
OUT="$(mktemp -d)"
trap 'rm -rf "$OUT"' EXIT

"${Q[@]}" -c "select fin3_t.make_org('conc')" >/dev/null
ORG="$("${Q[@]}" -c "select md5('fin3:conc:org')::uuid")"
M="$("${Q[@]}" -c "select fin3_t.uid('conc','master')")"
"${Q[@]}" <<SQL >/dev/null
select set_config('fin3_t.suite','concurrency',false);
select fin3_t.as_user('$M');
select public.fin3_init_organization('$ORG','KES');
SQL

# run_as_master <outfile-prefix> <sql>   (one session; records exit code)
run_as_master() {
  local tag="$1" sql="$2"
  { printf "select fin3_t.as_user('%s');\n%s\n" "$M" "$sql" | "${Q[@]}" >"$OUT/$tag.out" 2>"$OUT/$tag.err"; echo $? >"$OUT/$tag.rc"; } &
}
rec() { "${Q[@]}" -c "select fin3_t.record('concurrency', \$\$$1\$\$, ($2)::boolean, \$\$$3\$\$)" >/dev/null; }

# ---- 1. 24 parallel postings with distinct keys -------------------------------------------------------------------
N=24
for i in $(seq 1 $N); do
  run_as_master "post$i" "select public.fin3_post_journal('$ORG','c-$i',date '2026-11-15','parallel $i',null,fin3_t.simple_lines('$i.00','KES'));"
done
wait
FAILS=0; for i in $(seq 1 $N); do [ "$(cat "$OUT/post$i.rc")" = "0" ] || FAILS=$((FAILS+1)); done
rec "parallel posting: all $N sessions succeeded" "$FAILS = 0" "failed sessions: $FAILS"
S="$("${Q[@]}" -c "select count(*)||','||count(distinct entry_no)||','||min(entry_no)||','||max(entry_no) from finance_v3.journal_entries where organization_id='$ORG' and status='posted'")"
rec "parallel posting: $N entries with $N distinct numbers 1..$N (gapless)" "'$S' = '$N,$N,1,$N'" "got $S"
rec "parallel posting: the organization counter equals the number of entries" "(select last_entry_no from finance_v3.org_settings where organization_id='$ORG') = $N" ""
rec "parallel posting: every entry balances" "not exists (select 1 from finance_v3.journal_lines l where l.organization_id='$ORG' group by l.entry_id having sum(case when side='debit' then amount_base else -amount_base end) <> 0)" ""
rec "parallel posting: trial balance balanced" "(select (public.fin3_trial_balance('$ORG', date '2026-12-31')->>'balanced')::boolean from (select fin3_t.as_user('$M')) x)" ""

# ---- 2. 12 parallel identical requests (same key, same payload) ---------------------------------------------------
for i in $(seq 1 12); do
  run_as_master "same$i" "select public.fin3_post_journal('$ORG','same-key',date '2026-11-16','dup',null,fin3_t.simple_lines('777.00','KES'));"
done
wait
FAILS=0; for i in $(seq 1 12); do [ "$(cat "$OUT/same$i.rc")" = "0" ] || FAILS=$((FAILS+1)); done
IDS="$(cat "$OUT"/same*.out | grep -E '^[0-9a-f-]{36}$' | sort -u | wc -l | tr -d ' ')"
rec "parallel replay: all 12 identical requests succeeded" "$FAILS = 0" "failed sessions: $FAILS"
rec "parallel replay: all 12 returned the same single entry id" "$IDS = 1" "distinct ids: $IDS"
rec "parallel replay: exactly one entry and one event exist for the key" "(select count(*) from finance_v3.events where organization_id='$ORG' and idempotency_key='same-key') = 1 and (select count(*) from finance_v3.journal_entries where organization_id='$ORG' and memo='dup') = 1" ""
rec "parallel replay: numbering still gapless ($((N+1)) entries)" "(select max(entry_no) = count(*) and count(*) = $((N+1)) from finance_v3.journal_entries where organization_id='$ORG' and status='posted')" ""

# ---- 3. 8 parallel reversals of the same entry with different keys ------------------------------------------------
E1="$("${Q[@]}" -c "select id from finance_v3.journal_entries where organization_id='$ORG' and entry_no = 1")"
for i in $(seq 1 8); do
  run_as_master "rev$i" "select public.fin3_reverse_entry('$ORG','$E1','rev-key-$i','parallel reversal $i');"
done
wait
OK=0; ALREADY=0
for i in $(seq 1 8); do
  if [ "$(cat "$OUT/rev$i.rc")" = "0" ]; then OK=$((OK+1)); elif grep -q "already been reversed" "$OUT/rev$i.err"; then ALREADY=$((ALREADY+1)); fi
done
rec "parallel reversal: exactly one of 8 attempts succeeded" "$OK = 1" "succeeded: $OK"
rec "parallel reversal: the other 7 were refused with 'already reversed' (V3020)" "$ALREADY = 7" "refused: $ALREADY"
rec "parallel reversal: exactly one reversal entry exists" "(select count(*) from finance_v3.journal_entries where organization_id='$ORG' and reverses_entry_id='$E1') = 1" ""

# ---- 4. 8 parallel deliveries of the same provider reference under different keys ---------------------------------
for i in $(seq 1 8); do
  { printf "select finance_v3.post_event('%s','client_payment','delivery-%s',date '2026-11-17',fin3_t.simple_lines('321.00','KES','1050','1100'),'{\"provider\":\"paystack\",\"provider_ref\":\"ref_parallel\"}');\n" "$ORG" "$i" \
      | "${Q[@]}" >"$OUT/pr$i.out" 2>"$OUT/pr$i.err"; echo $? >"$OUT/pr$i.rc"; } &
done
wait
FAILS=0; for i in $(seq 1 8); do [ "$(cat "$OUT/pr$i.rc")" = "0" ] || FAILS=$((FAILS+1)); done
IDS="$(cat "$OUT"/pr*.out | grep -E '^[0-9a-f-]{36}$' | sort -u | wc -l | tr -d ' ')"
rec "parallel provider delivery: all 8 deliveries succeeded" "$FAILS = 0" "failed: $FAILS"
rec "parallel provider delivery: one provider reference produced exactly one entry" "$IDS = 1 and (select count(*) from finance_v3.events where organization_id='$ORG' and provider='paystack' and provider_ref='ref_parallel') = 1" "distinct ids: $IDS"

# ---- 5. 6 parallel attempts to post the same draft with different keys --------------------------------------------
D="$(printf "select fin3_t.as_user('%s');\nselect public.fin3_save_draft_entry('%s',null,date '2026-11-18','race draft',null,fin3_t.simple_lines('9.00','KES'));\n" "$M" "$ORG" | "${Q[@]}" | grep -E '^[0-9a-f-]{36}$' | head -1)"
for i in $(seq 1 6); do
  run_as_master "dr$i" "select public.fin3_post_draft_entry('$ORG','$D','draft-key-$i');"
done
wait
OK=0; STATE=0
for i in $(seq 1 6); do
  if [ "$(cat "$OUT/dr$i.rc")" = "0" ]; then OK=$((OK+1)); elif grep -q "already posted" "$OUT/dr$i.err"; then STATE=$((STATE+1)); fi
done
rec "parallel draft posting: exactly one of 6 attempts posted the draft" "$OK = 1" "posted: $OK"
rec "parallel draft posting: the others were refused as already posted (V3023)" "$STATE = 5" "refused: $STATE"
rec "parallel draft posting: the draft consumed exactly one entry number and numbering is still gapless" "(select max(entry_no) = count(*) from finance_v3.journal_entries where organization_id='$ORG' and status='posted') and (select last_entry_no from finance_v3.org_settings where organization_id='$ORG') = (select count(*) from finance_v3.journal_entries where organization_id='$ORG' and status='posted')" ""

# ---- 6. Phase 4: spending protection under parallel sessions -----------------------------------------------------
"${Q[@]}" -c "select fin3_t.make_org('conc4')" >/dev/null
ORG4="$("${Q[@]}" -c "select md5('fin3:conc4:org')::uuid")"
M4="$("${Q[@]}" -c "select fin3_t.uid('conc4','master')")"
"${Q[@]}" <<SQL >/dev/null
select fin3_t.as_user('$M4');
select public.fin3_init_organization('$ORG4','KES');
select public.fin3_post_journal('$ORG4','c4-fund',current_date,'Opening cash',null,
  jsonb_build_array(jsonb_build_object('account_code','1010','side','debit','amount','10000.00','currency','KES'),
                    jsonb_build_object('account_code','3100','side','credit','amount','10000.00','currency','KES')));
SQL
BANK4="$("${Q[@]}" -c "select id from finance_v3.accounts where organization_id='$ORG4' and code='1010'")"
run4() { local tag="$1" sql="$2"; { printf "select fin3_t.as_user('%s');\n%s\n" "$M4" "$sql" | "${Q[@]}" >"$OUT/$tag.out" 2>"$OUT/$tag.err"; echo $? >"$OUT/$tag.rc"; } & }

# 6a. 8 parallel owner draws of 3000 against 10000 safe-to-spend, distinct keys: at most three can pass
for i in $(seq 1 8); do
  run4 "od$i" "select public.fin3_record_owner_payment('$ORG4','od-key-$i','draw','3000.00','KES',current_date,'$BANK4','parallel draw $i');"
done
wait
OK=0; BLOCKED=0; OTHER=0
for i in $(seq 1 8); do
  if [ "$(cat "$OUT/od$i.rc")" = "0" ]; then OK=$((OK+1)); elif grep -q "V3007\|protect\|safe to spend\|safe-to-spend" "$OUT/od$i.err"; then BLOCKED=$((BLOCKED+1)); else OTHER=$((OTHER+1)); fi
done
rec "parallel protection: exactly three of eight 3000 draws passed against 10000" "$OK = 3" "passed: $OK"
rec "parallel protection: the other five were blocked by protection, none failed another way" "$BLOCKED = 5 and $OTHER = 0" "blocked: $BLOCKED other: $OTHER"
rec "parallel protection: cash never went below zero (1000 left)" "(select (public.fin3_safe_to_spend('$ORG4','KES') -> 'available_cash') from (select fin3_t.as_user('$M4')) x) = '\"1000.00\"'::jsonb" ""
rec "parallel protection: exactly three owner payments were recorded" "(select count(*) from finance_v3.owner_payments where organization_id='$ORG4') = 3" ""

# 6b. 6 parallel replays of one request with the same key: one payment, one entry
"${Q[@]}" -c "select fin3_t.as_user('$M4')" -c "select public.fin3_post_journal('$ORG4','c4-fund2',current_date,'Top up',null,jsonb_build_array(jsonb_build_object('account_code','1010','side','debit','amount','5000.00','currency','KES'),jsonb_build_object('account_code','3100','side','credit','amount','5000.00','currency','KES')))" >/dev/null
for i in $(seq 1 6); do
  run4 "rp$i" "select public.fin3_record_owner_payment('$ORG4','replay-key','salary','500.00','KES',current_date,'$BANK4','parallel replay');"
done
wait
FAILS=0; for i in $(seq 1 6); do [ "$(cat "$OUT/rp$i.rc")" = "0" ] || FAILS=$((FAILS+1)); done
rec "parallel owner-payment replay: all six identical requests succeeded" "$FAILS = 0" "failed: $FAILS"
rec "parallel owner-payment replay: one payment and one ledger entry exist" "(select count(*) from finance_v3.owner_payments where organization_id='$ORG4' and idempotency_key='replay-key') = 1 and (select count(*) from finance_v3.journal_entries e join finance_v3.owner_payments o on o.entry_id=e.id where o.organization_id='$ORG4' and o.idempotency_key='replay-key') = 1" ""

"${Q[@]}" -c "select fin3_t.finish('concurrency')"
