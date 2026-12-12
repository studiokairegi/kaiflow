# Finance V3, Phase 4 handoff: studio financial intelligence and money protection

Baseline: Phase 3 (`KairFlow_Finance_V3_Phase_3.zip`) plus this phase. Scope: `finance_v3.txt`, Phase 4 only. Nothing from Phase 5+ was started.

**Unlike Phase 3, all of this phase's SQL was executed on a real PostgreSQL 16** (disposable cluster, applied twice per migration). Phase 3's SQL, which had never run, was also run for the first time and is now proven (see section 5 and the Phase 3 defects below).

## 1. Phase summary

Built the studio money model on top of the Phase 2 ledger and the Phase 3 operations, entirely in the database:

- **Project financial management**: per-project budget/targets and a financial view (revenue, direct costs, committed costs, cash and accounting profit as separate blocks, funds set aside). Read from ledger lines (`coalesce(line.project_id, entry.project_id)`).
- **Animator obligations**: assignments (rate per unit), work items (submitted, approved, rejected, void), payment per work item, reversal, per-animator statements. Approval posts Dr 5000 Animator Cost / Cr 2100 Animator Payables with the project on both lines; payment posts Dr 2100 / Cr cash.
- **Protected production allocations**: logical set-asides per project. They never create ledger entries and never change a bank balance; they only reduce what is safe to spend. An expense on the project consumes its production allocation.
- **Reserves**: configurable; `logical` (a set-aside) or `account` (a designated bank account, removed from available cash so it is not subtracted twice). Movements are append-only.
- **Owner compensation**: salary, draw, personal withdrawal, contribution, reimbursement, owner-paid expense (creates Owner Payable). Can be scheduled, executed, cancelled, reversed. Classified automatically (salary = business expense; draw/contribution = equity; personal withdrawal = personal; reimbursement = settles Owner Payable). Requires `finance.owner_pay`, held by the master user only.
- **One authoritative safe-to-spend** (`finance_v3.safe_to_spend_parts`), used by every check and by the read RPC. `raw = available cash - deductions`, `safe = max(raw, 0)`.
  - Available cash: native ledger balance of active accounts under 1000 Cash and Bank, **excluding** Online Payments Clearing (1050), FX clearing (1060) and account-mode reserves.
  - Deductions: approved unpaid animator work, approved unpaid bills, owner payments scheduled within the horizon (default 30 days), remaining production/operations allocations, logical reserve balances.
  - Shown but never counted: unpaid client invoices, manual payments awaiting verification, money in clearing.
  - Per currency; currencies are never mixed. A base-currency estimate is display-only.
- **Server-side protection** (`finance_v3.enforce_protection`): four checks. `commitment_payment` (bill / animator payments; blocked only for insufficient cash), `spend` (expenses, owner pay; blocked above safe-to-spend plus releasable allocations), `reserve_contribution`, `reserve_withdrawal` (blocked below the reserve minimum). Modes: `block` (default) or `warn`; there is no `off`. An override is `{"reason": "10-500 chars"}`, needs `finance.override`, and is logged. Warned and overridden attempts go to `protection_events`; blocked attempts roll back and leave no row.
- **Payment integration**: verified payments (Paystack settlement, verified manual payment) increase available cash only after they reach a cash account; unverified ones and clearing money do not (tested).

## 2. Repository state

New files:
- `supabase/migrations/20270115090000_finance_v3_studio_core.sql`, `20270115091000_finance_v3_studio_ops.sql`
- `supabase/rollback/20270115090000_finance_v3_studio_core.rollback.sql`, `20270115091000_finance_v3_studio_ops.rollback.sql`
- `supabase/tests/finance_v3/phase4.test.sql`
- `src/finance-v3/api/phase4.js`, `api/phase4.test.mjs`, `contracts/phase4-parity.test.mjs`
- `docs/finance-v3/PHASE_4_HANDOFF.md`

Changed files:
- `src/finance-v3/contracts/index.js`: version `3.0.0-phase4.0`; added `PHASE4_RPCS` (33), `PHASE4_REDEFINED_RPCS`, `PROTECTION_CHECKS`, `CHECK_SPEND_KINDS`, `PROTECTION_MODES`, `OWNER_PAYMENT_TYPES`, `RESERVE_MODES`, `OVERRIDE_REASON`.
- `src/finance-v3/contracts/phase3-parity.test.mjs`: migration filter now stops before `20270115` (Phase 3 stays exactly six migrations).
- `supabase/tests/finance_v3/run.sh`: runs the Phase 4 suite, the Phase 4 rollbacks (newest first) in both rollback scenarios.
- `supabase/tests/finance_v3/concurrency.sh`: new Phase 4 section (see 5).
- `supabase/tests/finance_v3/phase3.test.sql`, `ledger.test.sql`, `security.test.sql`: fixes and expectations updated (see 6, "Phase 3 defects found").

Deleted files: none.

## 3. Database state

- **Migrations**: `20270115090000` (core) and `20270115091000` (ops). Both transactional, idempotent (each applied twice in `run.sh`), privilege footer re-run in each. Applied only to disposable test databases; **not applied to any real Supabase project.**
- **New tables (10, all RLS, SELECT for `finance.read` only, no client write grants, no deletes)**: `protection_settings`, `protection_events` (append-only), `project_finance`, `animator_assignments`, `animator_work_items`, `animator_payments`, `fund_allocations`, `reserves`, `reserve_movements` (append-only), `owner_payments`. Generated columns: work `outstanding` and `payment_status`, allocation `remaining`, owner payment `classification`.
- **Event kinds**: enabled `animator_obligation`, `animator_payment`, `owner_contribution`, `owner_draw`, `owner_salary`, `owner_reimbursement`; added `owner_paid_expense`.
- **New RPCs (33)**: see `PHASE4_RPCS`: protection (5), project finance (3), animators (9), allocations (3), reserves (4), owner pay (8), plus `fin3_owner_summary`.
- **Redefined Phase 3 RPCs (3)**, old signatures dropped (no unprotected overload): `fin3_pay_bill`, `fin3_record_expense`, `fin3_post_transfer`, each with a trailing `p_override jsonb default null`. `fin3_post_transfer` also fixes a replay defect (section 6).
- **Internal functions** (`finance_v3.*`, granted to nobody, pinned `search_path`): safe-to-spend and protection engine, allocation helpers, JSON builders, guard triggers.
- **RLS changes**: only for the ten new tables, as above. No existing policy changed.
- **Rollbacks**: refuse when data would be lost (`Rollback refused: ...`); core also refuses if Phase 4 ledger events exist and requires `set finance_v3.rollback_discard_settings = 'yes'` to discard protection settings; it restores the three original Phase 3 functions and switches the event kinds back. Tested both on an empty database and with ledger data present.

## 4. Integration state

**Resend**: no functions, templates or webhooks were created or modified in Phase 4. No new secrets. Tests: none specific (Phase 3 Resend tests still pass in `npm test`).

**Paystack**: no functions or webhooks were modified. Phase 4 consumes the effect of Phase 3 settlement: money lands in 1050 Online Payments Clearing and is **shown but not spendable** until moved to a cash account; verified manual payments raise cash by exactly their amount, unverified ones do not (both tested in `phase4.test.sql`). No new secrets. The Edge Functions were not run against real Paystack or Resend.

## 5. Testing

All commands run from the repository root. Real results:

| Test | Command | Result |
|---|---|---|
| Whole SQL suite incl. migrations twice, rollbacks | `PGHOST=/var/lib/pgt PGPORT=5433 PGUSER=postgres bash supabase/tests/finance_v3/run.sh` | `RESULT: ALL SUITES PASSED (1040 passed, 0 failed; rollback checks passed)`; 30 rollback checks passed |
| Ledger suite | (inside run.sh) | 190 passed, 0 failed |
| Security suite | (inside run.sh) | 578 passed, 0 failed |
| Phase 3 suite | (inside run.sh) | 98 passed, 0 failed |
| **Phase 4 suite** (`phase4.test.sql`) | (inside run.sh) | **151 passed, 0 failed** |
| Concurrency suite | (inside run.sh) | 23 passed, 0 failed. Phase 4 part: 8 parallel owner draws of 3000 against 10000: exactly 3 pass, 5 blocked, cash 1000 left; 6 parallel replays of one key: one payment, one entry |
| JS tests (whole repository) | `npm test` | 1493 tests, 1493 pass, 0 fail, 0 skipped |
| V2 baseline hashes | `sha256sum -c docs/finance-v3/v2-baseline.sha256` | all OK |

Skipped / not run: browser/E2E tests (`npm run test:e2e`, no UI in this phase); Deno Edge Function runtime; any real Paystack/Resend call; any test against a real Supabase project (the sandbox harness stubs `auth` and tenant tables). `npm run build` was not run in this session.

## 6. Known issues

Phase 4 limitations (decide or schedule):
1. Raw `fin3_post_journal` (accountant level, `finance.post`) is **not** protection-guarded. Guided spend paths are.
2. Refunds are not guarded by protection.
3. Voiding an expense does not give back a production allocation it consumed.
4. Project commitments use the bill's project only (no per-line project on bills).
5. FX base estimate in safe-to-spend uses the latest stored rate and is display-only.
6. Phase 3 `fin3_record_expense` still accepts JSON-number amounts inside its own `p_expense` fields (the client API forces strings).
7. Animator payment is per work item; there is no FIFO batch payment.
8. Lists paginate by limit/offset, not cursor.
9. Protection is serialized per organization with `lock_org` (proven by the concurrency test for owner payments; the same lock is used by every guarded path).
10. Check names `fin3_check_spend` accepts `spend`, `commitment_payment`, `reserve_contribution` only (`reserve_withdrawal` is enforced inside `fin3_move_reserve`).

Phase 3 defects found and fixed because Phase 3 SQL ran for the first time:
- `fin3_post_transfer` replay re-numbered and failed with V3021; now returns the original `{entry_id, transfer_no}` (fixed in the Phase 4 replacement function).
- Test-only bugs in `phase3.test.sql` (queried a table as `service_role`; an EUR to USD transfer reused one account) and `ledger.test.sql` (TRUNCATE is refused with `0A000`, not V3002). `security.test.sql` now expects the new RPC surface and uses `adjustment` as its "disabled kind".

## 7. Compatibility

- Existing KairFlow application: untouched; no existing source file outside `src/finance-v3`, `supabase/*finance_v3*` and `docs/finance-v3` changed in Phase 4.
- V2 intact: baseline hashes verified; no V2 table is read or written by the new migrations (checked by `phase4-parity.test.mjs`).
- Inbox, Intelligence Resend, existing Paystack: no code of theirs was touched; their JS tests are in the 1493 passing.
- Not verified here: a real deployment. Apply migrations to staging and run `run.sh` before production.

## 8. Next phase instructions (Phase 5: Finance V3 UI, Simple and Accountant modes)

1. Read `FINANCE_V3_MASTER_ARCHITECTURE.md`, this file, `docs/finance-v3/FINANCE_V3_PHASE_ROADMAP.md`, and `finance_v3.txt` Phase 5.
2. Build only on RPCs. Client wrappers: `src/finance-v3/api/phase3.js` and `phase4.js` (`createPhase4Api(rpc)` is a superset of the Phase 3 spend paths). Never compute safe-to-spend, balances or protection in the UI; show `fin3_safe_to_spend` output (it carries the breakdown to explain it) and call `fin3_check_spend` before a spend to preview a block.
3. Handle `V3007` (blocked): show the reason; offer an override form (reason 10-500 chars) only when the user holds `finance.override` (`fin3_*_permission` RPCs from Phase 2). Offer owner pay screens only to `finance.owner_pay`. Freelancers and clients never see Finance.
4. Money is always a decimal string. Replays are safe: generate one idempotency key per user action and reuse it on retry.
5. Not yet in the database for the UI: none required, but consider the limitations in section 6 (especially 1 to 3) when designing accountant-mode warnings.
6. Run `bash supabase/tests/finance_v3/run.sh` and `npm test` after each change; the parity tests will fail if the RPC surface and `contracts/index.js` drift apart.

## 9. Repository integrity

- Complete repository included in `KairFlow_Finance_V3_Phase_4.zip` (root folder `KairFlow_Finance_V3_Phase_4`); archive verified with `unzip -t`.
- Excluded: `node_modules`, `.git`, `.env*`, build output. No secrets added (the strings `sk_live`/`whsec_` appear only in pre-existing docs and in tests that assert they are absent).
- No unrelated module modified. Build (`npm run build`) status: **not run** in this session.
