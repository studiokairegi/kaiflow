# Finance V3 database tests (Phase 2)

These tests run the **real migrations** on **disposable** PostgreSQL databases and prove the accounting rules, security policies and rollback scripts. They are not mocks.

```
PGUSER=postgres bash supabase/tests/finance_v3/run.sh        # or: npm run test:finance-v3-sql
FIN3_KEEP_DB=1 ...                                           # keep the databases for inspection
```
Needs `psql` and a role that can `CREATE DATABASE` and `CREATE ROLE` (the bootstrap creates `anon`, `authenticated`, `service_role` and a minimal `auth` schema, exactly like `supabase/tests/00_bootstrap_stubs.sql`). It only creates/drops databases named `fin3_test_*`. **Never point it at a real project.**

| File | What it proves |
|---|---|
| `run.sh` | Builds a fresh DB, applies every `*finance_v3*` migration **twice** (idempotency), runs the suites, then tests the rollback scripts on a second DB (order, refusal when data exists, legacy tables untouched, clean re-apply) |
| `ledger.test.sql` | init + chart, balanced/unbalanced posting, input validation, idempotency, gapless numbers, immutability incl. raw-SQL bypass attempts, reversal, FX versions/missing/lookback, rounding (JPY/KES/KWD), base-balance residue, base-currency lock, drafts, period lock, audit |
| `security.test.sql` | anon/service_role denied, tenant isolation (RPC and RLS), role/permission matrix, grant rules, catalogue checks (privileges, policies, function hardening, no provider surface), external provider-event contract |
| `concurrency.sh` | Real parallel `psql` sessions: 24 parallel postings -> gapless numbers; 12 identical requests -> one entry; 8 parallel reversals -> exactly one; 8 deliveries of one provider reference -> one entry; 6 parallel draft postings -> one |
| `harness/01_tenant_stubs.sql` | TEST-ONLY copies of the legacy tenant tables (parity-checked against the real migrations by `src/finance-v3/contracts/phase2-parity.test.mjs`) |
| `harness/02_test_helpers.sql` | TEST-ONLY assertion helpers and fixtures (`fin3_t.*`) |

Conventions: each assertion prints `PASS:`/`FAIL:`; a suite exits non-zero if any fails; users are impersonated with `set role authenticated` + `request.jwt.claim.sub` so RLS is exercised honestly (never as the table owner, except where a test deliberately acts as the owner to prove a trigger cannot be bypassed).

Limitation: this is plain PostgreSQL 16 with Supabase's `auth`/roles stubbed. It is **not** a full Supabase stack (no PostgREST/GoTrue); see the Phase 2 handoff for what that leaves unverified.
