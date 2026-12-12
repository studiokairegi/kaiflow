# Finance V3 — Phase 7 Final Handoff (final audit, migration rehearsal, hardening)

## 1. Status in one paragraph

Finance V3 passes every automated gate I could run, and the final audit found and fixed one real migration defect. It is **not yet proven for production**: the migration rehearsal used synthetic data, Paystack and Resend were faked, no performance test was run, and nothing ran on a real Supabase project. Section 5 lists what must happen on staging before cutover. `PHASE_7_CUTOVER_RUNBOOK.md` is the plan; `PHASE_7_AUDIT_REPORT.md` is the evidence.

## 2. What changed in Phase 7

| Change | Files |
|---|---|
| **Bug fix** — legacy invoice validation no longer aborts the whole run on ordinary bad data | `supabase/migrations/20270118090000_finance_v3_phase7_fixes.sql`, `supabase/rollback/20270118090000_finance_v3_phase7_fixes.rollback.sql` |
| Regression suite for it (22 assertions; verified to fail on the old schema) | `supabase/tests/finance_v3/phase7.test.sql` |
| End-to-end harness and 14 workflow/security tests (real Edge logic + real PostgreSQL; fake Paystack verify and Resend send) | `supabase/tests/finance_v3/e2e/harness.mjs`, `e2e/phase7.e2e.mjs` |
| Migration rehearsal with hard assertions (synthetic data) and its saved report | `supabase/tests/finance_v3/rehearsal/migration_rehearsal.mjs`, `docs/finance-v3/reports/migration_rehearsal_synthetic.json` |
| `run.sh` now runs the Phase 7 SQL suite, the E2E suite and the Phase 7 rollback | `supabase/tests/finance_v3/run.sh` |
| Known issue 6 closed: dashboard says so when V3 cannot load (not-set-up studios still fall back to V2 quietly) | `src/finance-v3/ui/useDashboardV3.js`, `src/App.jsx` (3 lines), tests in `dashboardTile.test.mjs` |
| Phase 7 guards (one migration, transactional, only replaces `legacy_validate`; harness wired into `run.sh`, not auto-discovered) | `src/finance-v3/guards/phase7-guards.test.mjs`; Phase 6 parity test scoped to Phase 6's migrations |
| Release gates repaired: 6 lint errors, ~400 V3 type errors (explicit prop defaults + JSDoc, no behaviour change), 1 `App.jsx` type error | `src/finance-v3/ui/**`, `api/phase5.js`, `migration/legacyInvoices.js`, `src/App.jsx` |
| Documents | `PHASE_7_AUDIT_REPORT.md`, `PHASE_7_CUTOVER_RUNBOOK.md`, `PHASE_7_USER_GUIDE.md`, this file |

No V2 file, V2 table, Paystack or Resend V2 code path was modified. The only application-code edits outside `src/finance-v3` are the three lines in `src/App.jsx` described above (a prop default, the declared `expenses` prop, and the failed-load notice).

## 3. Results (all on the delivered code)

| Gate | Result |
|---|---|
| `run.sh` (SQL suites, rollbacks, E2E) | 1521 passed, 0 failed; E2E 14/14 |
| Per suite | ledger 190 · security 686 · phase3 98 · phase4 151 · phase5 167 · phase6 184 · phase7 22 |
| `npm test` | 1602 / 1602, 0 skipped |
| Python tests | 1223 OK |
| `vitest` | 3 / 3 |
| `npm run build` | succeeds |
| Lint | 0 errors, 233 warnings (pre-existing) |
| `npm run typecheck` | passes; V3 files: 0 errors |
| V2 baseline hashes | verify |

## 4. How to run everything

```
# PostgreSQL 16 reachable; a role that can create databases
export PGUSER=postgres PGHOST=127.0.0.1 PGPASSWORD=...        # TCP + password (peer auth fails when run as root)
bash supabase/tests/finance_v3/run.sh                          # SQL suites + rollbacks + E2E (creates and drops disposable databases)
FIN3_KEEP_DB=1 bash supabase/tests/finance_v3/run.sh           # keep the databases afterwards
FIN3_E2E_DB=<prepared db> node --experimental-strip-types --test supabase/tests/finance_v3/e2e/phase7.e2e.mjs
FIN3_E2E_DB=<prepared db> node --experimental-strip-types supabase/tests/finance_v3/rehearsal/migration_rehearsal.mjs out.json
npm install && npm test && npx vitest run && npm run lint && npm run typecheck && npm run build
(cd intelligence-worker && python3 -m unittest discover -s tests -t .)
```

The E2E and rehearsal scripts use fresh studio tags and event ids on every run, so they can be repeated against the same database. Never point them at a production database.

## 5. Not verified — do these on staging before cutover

1. **Real V2 data**: the rehearsal used 272 synthetic records. Run the migration on a copy of real V2 data and reconcile to `0.00` per currency.
2. **Paystack sandbox**: real test-mode payment, duplicate delivery from the dashboard, refund, and Paystack's real retry behaviour.
3. **Resend**: real delivery of invoice and receipt emails, bounce handling, domain status, and that your Svix secret verifies.
4. **Real Supabase stack**: PostgREST with real JWTs, the real `auth` schema, Deno Edge runtime (tests ran the TypeScript under Node), pg_cron or your scheduler.
5. **Performance**: no load test was run (only the rehearsal's 1.7 s). Measure the profitability export, aging, trial balance and the first report on real volume.
6. **Security**: no third-party penetration test; verify secret rotation and that service-role keys are not exposed to the browser.
7. **People**: have the owner and one accountant walk through the user guide on staging.

## 6. Known issues (details in the audit report)

Open: 1 (unmatched Paystack events cannot raise an alert), 2 (shot/stage links unvalidated), 3, 4 (export tuning), 5, 7 (no per-user rate limits), 8 (20,000-row CSV), 9 (Emma finance tool tested with stubs). Closed in Phase 7: 6 and 10.

## 7. Decisions for you

- Whether known issues 1 and 7 must be closed before cutover. My judgment: 1 is low risk if the Paystack account is used only by KairFlow; 7 matters once many staff have Finance access. Both are your call.
- Cutover date and per-studio order (the runbook assumes a quiet period, not month end).

## 8. Process notes

- The earlier suite files still carry a stale comment saying they "were written without PostgreSQL and never executed". They have now been executed repeatedly on PostgreSQL 16.15; the comment is out of date but harmless.
- When run as root, `psql` peer authentication rejects the script; use TCP with a password as shown above.
