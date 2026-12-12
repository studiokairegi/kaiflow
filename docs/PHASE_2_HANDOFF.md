# PHASE 2 HANDOFF - Core accounting engine and database foundation

Project: KairFlow Finance V3  |  Phase: 2 of 7  |  Previous: `PHASE_1_HANDOFF.md`  |  Next: Phase 3 (core financial operations, Resend, Paystack)
Reference for what was built: `docs/finance-v3/FINANCE_V3_PHASE2_ENGINE.md`.
Raw test output: `evidence/` in the handoff zip (and reproduced by `npm run test:finance-v3-sql`).

---------------------------------------------------------------------------------------------------

## 1. Phase summary

Built the new double-entry accounting engine **inside the database**, in a dedicated schema `finance_v3`, fully separate from Finance V2:

* **Chart of accounts**: 8 account types, code ranges 1xxx-8xxx, a seeded 45-account animation-studio default chart per organization, system accounts flagged by `system_key`, headings, optional single-currency accounts, activate/deactivate, no delete once used.
* **Double-entry engine**: financial events -> journal entries -> journal lines; draft and posted entries; posting, reversal, transaction references, accounting dates, project association, native currency per line, audit history.
* **Balancing enforced by the database** (deferred constraint triggers), per currency in native terms and in base currency. Raw SQL cannot commit an unbalanced posted entry.
* **Immutable posted entries** (V3002 for every role, including the table owner); corrections = reversal + new entry + audit. Drafts are editable by their author (or a finance admin) until posted.
* **Exact decimals**: `numeric(19,4)` money, `numeric(20,10)` rates, amounts accepted only as decimal **strings**, rounding in PostgreSQL (half away from zero, by the currency's ISO minor unit). No JavaScript arithmetic anywhere.
* **Multi-currency**: ISO 4217 list (157 currencies), append-only transaction-date FX rates with versions, missing rates flagged (never 1:1, never today's rate), reversals reuse the original base amounts.
* **Security**: RLS, tenant resolved server-side from `studio_memberships`, permission model (12 permissions; master user, Finance/Accounting department admins, explicit grants; freelancers/clients never), hardened `SECURITY DEFINER` RPCs, append-only audit log, idempotency keys, gapless entry numbers, period lock.
* **Financial event foundation for Resend/Paystack**: a provider-neutral event contract. A provider can never post arbitrary lines; only an internal Finance operation may call `finance_v3.post_event`, and only for provider-capable kinds, idempotent by key **and** by `(provider, provider_ref, kind)`.
* **Real PostgreSQL tests** (418 executed checks) incl. true concurrency and rollback scripts.

Out of scope and **not** done (by design, later phases): invoices, payments, bills, bank/cash operations, owner-pay, animators, allocations, import of V2 data, UI, reports beyond the trial balance, Resend/Paystack code.

---------------------------------------------------------------------------------------------------

## 2. Repository state

Structure (Finance V3 relevant; all other modules unchanged):
```
supabase/migrations/20270113090000_finance_v3_core_schema.sql      (new)
supabase/migrations/20270113091000_finance_v3_posting_engine.sql   (new)
supabase/migrations/20270113092000_finance_v3_rpc_surface.sql      (new)
supabase/rollback/<same three names>.rollback.sql                  (new)
supabase/tests/finance_v3/{run.sh, concurrency.sh, ledger.test.sql, security.test.sql, README.md, harness/}
src/finance-v3/contracts/{index.js (extended), contracts.test.mjs, phase2-parity.test.mjs (new)}
docs/finance-v3/{FINANCE_V3_PHASE2_ENGINE.md (new), PHASE_2_HANDOFF.md (new), ... Phase 1 docs}
.github/workflows/ci.yml (new job)   docs/CI.md   package.json (one script)
```

**Created (16)**: the 3 migrations; the 3 rollback scripts; `supabase/tests/finance_v3/{run.sh, concurrency.sh, ledger.test.sql, security.test.sql, harness/01_tenant_stubs.sql, harness/02_test_helpers.sql}`; `src/finance-v3/contracts/phase2-parity.test.mjs`; `docs/finance-v3/FINANCE_V3_PHASE2_ENGINE.md`; `docs/finance-v3/PHASE_2_HANDOFF.md` (+ identical copy `docs/PHASE_2_HANDOFF.md`).

**Modified (8)**
| File | Change | Why |
|---|---|---|
| `src/finance-v3/contracts/index.js` | version `3.0.0-phase2.0`; 5 new error codes V3020-V3024; Phase 2 constants (permissions, event kinds, RPC names, amount/rate patterns, system account keys, physical entry status); 3 idempotency kinds | Contract mirror of the database; parity-tested |
| `src/intelligence/v1-completion.test.mjs` | added `!n.includes("_finance_v3_")` to the allow-list of later unrelated migrations + comment | That legacy test asserts "no migration sorts after Intelligence" except an explicit allow-list; every earlier later migration was added the same way. **A guarded legacy artifact was edited; this is the only legacy file touched.** |
| `.github/workflows/ci.yml` | new job `finance-v3-sql` (PostgreSQL 16 service) added to the required `CI` gate | Phase 2 acceptance: tests run in a disposable DB. **Not yet executed on GitHub** |
| `docs/CI.md`, `package.json` (`test:finance-v3-sql`) | documentation / script | |
| `src/finance-v3/README.md`, `docs/finance-v3/FINANCE_V3_PHASE_ROADMAP.md`, `supabase/tests/finance_v3/README.md` | status and test docs | |

**Deleted:** none.
**Not changed:** every V2 file (`src/finance/`, `App.jsx`, `src/payments/`), all Edge Functions, all pre-existing migrations, the Resend/Intelligence/Paystack code, the V2 and integration baseline hashes.

---------------------------------------------------------------------------------------------------

## 3. Database state

**Migration execution status: applied ONLY to disposable PostgreSQL 16.15 databases created by the test runner (each migration applied twice to prove idempotency, and after a full rollback). NOT applied to any Supabase project, staging or production database.** Applying them is an owner action (see section 8).

New migrations (all `> 20270112100000`, all `begin/commit`, all idempotent):
1. `20270113090000_finance_v3_core_schema.sql` - schema, reference data, tables, authorization functions, RLS, privileges.
2. `20270113091000_finance_v3_posting_engine.sql` - helpers, guard triggers, deferred balance triggers, `post_event`, `finalize_entry`, `reverse_entry`.
3. `20270113092000_finance_v3_rpc_surface.sql` - the 19 public RPCs and JSON helpers.

New tables (schema `finance_v3`, 14): `schema_version`, `permissions`, `role_permissions`, `user_permission_grants`, `currencies` (157 rows), `event_kinds` (18 rows: 4 enabled), `org_settings`, `default_chart` (45 rows), `accounts`, `fx_rates`, `events`, `journal_entries`, `journal_lines`, `audit_log`.
New columns on existing tables: **none**. No legacy table is altered.

New RPCs (`public`, `authenticated` only, SECURITY DEFINER, `search_path = pg_catalog, finance_v3`):
`fin3_init_organization`, `fin3_get_org_settings`, `fin3_set_base_currency`, `fin3_set_period_lock`, `fin3_list_accounts`, `fin3_upsert_account`, `fin3_set_fx_rate`, `fin3_get_fx_rate`, `fin3_post_journal`, `fin3_reverse_entry`, `fin3_save_draft_entry`, `fin3_post_draft_entry`, `fin3_discard_draft_entry`, `fin3_get_entry`, `fin3_trial_balance`, `fin3_grant_permission`, `fin3_revoke_permission`, `fin3_list_permissions`, `fin3_my_permissions`.
Signatures and errors: `FINANCE_V3_PHASE2_ENGINE.md` section 6. Deviations from the Phase 1 roadmap contract: `fin3_reverse_entry` has an optional trailing `p_date`; 10 supporting RPCs were added; there is no `p_kind` argument anywhere (deliberate).

Internal functions (not executable by any client role): `post_event`, `reverse_entry`, `finalize_entry`, `normalize_lines`, `resolve_fx`, `authorize_event_kind`, `assert_entry_integrity`, trigger functions, helpers. Only `finance_v3.has_permission(uuid,text)` is executable by `authenticated` (RLS policies need it).

RLS: enabled on `org_settings, user_permission_grants, accounts, fx_rates, events, journal_entries, journal_lines, audit_log`. Only SELECT policies, all `to authenticated`, all filtered through `has_permission(organization_id, ...)`. No client role holds INSERT/UPDATE/DELETE/TRUNCATE; `anon`/`service_role` hold nothing. All verified by catalogue queries in `security.test.sql`.

Rollback (`supabase/rollback/`, run newest first): RPC rollback is data-safe; engine rollback **refuses once any entry/event exists**; core rollback **refuses if any ledger data exists** and requires `SET finance_v3.rollback_discard_setup = 'yes'` to discard setup data (settings/accounts/grants/audit). Verified.

---------------------------------------------------------------------------------------------------

## 4. Integration state

**Resend:** nothing created or modified (no functions, templates, webhook changes). Foundation only: permission keys `finance.send_email`, `finance.view_integrations` exist and are mapped; JS idempotency contracts unchanged; no email table was created. Tests: none specific to Resend (not in scope).

**Paystack:** nothing created or modified (no functions, webhooks, verification). Foundation only: event kinds `client_payment` and `refund_issued` are enabled and provider-capable; `finance_v3.post_event` accepts `provider`/`provider_ref` and guarantees one entry per `(organization, provider, provider_ref, kind)` including under concurrent delivery. Tests executed: the "events:" group in `security.test.sql` (21 checks) and "parallel provider delivery" in `concurrency.sh`. No secrets are required by anything in Phase 2.

Contract Phase 3 must follow: a verified provider payment is turned into an accounting event by an **internal Finance operation** (it checks amount/currency/environment, builds the lines from system accounts, calls `finance_v3.post_event` with `p_event_key` derived from the provider reference). The provider never supplies lines. `fin3_post_journal` cannot be used for provider events (no provider/kind arguments).

---------------------------------------------------------------------------------------------------

## 5. Testing (every number below was produced in this session; nothing is reported as passing that was not run)

Environment: PostgreSQL 16.15 (Ubuntu 24.04 apt, local, plain Postgres with Supabase `auth`/roles stubbed), Node v22.23.5.

| Test | Command | Result |
|---|---|---|
| Finance V3 SQL: ledger suite | `PGUSER=postgres bash supabase/tests/finance_v3/run.sh` | **190 passed, 0 failed** |
| Finance V3 SQL: security suite | (same run) | **197 passed, 0 failed** |
| Finance V3 SQL: concurrency suite (real parallel psql sessions) | (same run, `concurrency.sh`) | **17 passed, 0 failed** |
| Finance V3 SQL: rollback scripts + idempotent re-apply | (same run) | **14 checks passed, 0 failed** |
| Whole SQL pipeline | (same run) | `RESULT: ALL SUITES PASSED (404 passed, 0 failed; rollback checks passed)`; 418 `PASS` lines, 0 `FAIL` |
| Finance V3 JS contract/guard tests | `node --test src/finance-v3/contracts/*.test.mjs src/finance-v3/guards/*.test.mjs` | 42 pass, 0 fail (15 new parity tests; Phase 1 isolation guards pass unchanged against the new migrations) |
| Full repository test suite | `npm test` | **1404 pass, 0 fail, 0 skipped** |
| Lint (changed files only) | `node node_modules/eslint/bin/eslint.js src/finance-v3 src/intelligence/v1-completion.test.mjs` | 0 errors, 2 warnings (both pre-existing lines I did not write) |
| Type check | `npm run typecheck` | OK, no new errors (1761 baseline) |
| Component tests | `node node_modules/vitest/vitest.mjs run` | 3 pass |
| Production build | `npm run build` | built in 12.2 s, exit 0 |
| Mutation checks (do the tests catch removed protections?) | manual, see `evidence/mutation-checks.txt` | 7 of 7 sabotages detected (e.g. dropping the immutability trigger -> 9 failures; disabling RLS -> 7 failures) |

Coverage of the roadmap's "must-pass" list (all executed against real PostgreSQL): balanced post; unbalanced rejected (V3001) **including raw-SQL attempts that try to commit an unbalanced / line-less / base-unbalanced / unresolved posted entry**; duplicate key returns original; update/delete/insert/truncate of posted data rejected (V3002); reversal mirrors with original base amounts (even after a newer rate exists); multi-currency; missing rate -> `fx_status='missing'`, NULL base, excluded from base trial balance (counted) and present in the native trial balance; rounding table JPY 0dp / KES 2dp / KWD 3dp with tie values that distinguish half-away-from-zero from banker's; base-balance rounding residue; cross-organization read and write denied through RPC and RLS; anon and service_role denied; concurrent posting (24 parallel -> gapless 1..24), identical keys (12 parallel -> one entry), reversal race (8 -> exactly one), provider-reference race (8 -> one entry), draft-post race (6 -> one).

Notes on test scope (honest limits): see section 6, items 1-3.

Skipped: none. Not run (cannot be run in this environment): Playwright e2e (`npm run test:e2e`, needs browsers), Python worker tests, the new GitHub Actions job, anything against a real Supabase project.

---------------------------------------------------------------------------------------------------

## 6. Known issues and limitations

1. **Not tested on a real Supabase stack.** Tests ran on plain PostgreSQL 16 with `auth.uid()` (reads `request.jwt.claim.sub`), the `anon/authenticated/service_role` roles and the five legacy tenant tables **stubbed**. Unverified: calling the RPCs through PostgREST/supabase-js (named-argument mapping, JSON bodies), the real `auth.uid()`, Supabase's default privileges and `supabase_admin`-owned objects. The migrations revoke defaults explicitly, so risk is low, but run `supabase/tests/finance_v3/run.sh` and a smoke call against a **Supabase branch** before production.
2. The tenant stubs are copies; a parity test checks the columns used still exist in the real migrations, but the real tables were not loaded.
3. The new GitHub Actions job `finance-v3-sql` is untested on GitHub (it runs the same script that passed locally). It is part of the required `CI` check, so a failure there blocks merges.
4. **Missing FX cannot yet be resolved.** An entry posted with `fx_status='missing'` stays excluded from base totals. The audited "attach the real rate by creating an adjustment" operation (D-05) is Phase 3. There is no `adjustment` event kind yet (reserved, disabled); today a correction is reversal + a new manual journal.
5. `org_settings.fx_lookback_days` (default 0 = exact date) and `default_ui_mode`/`engine` have no RPC; changing them is a maintainer SQL update (lookback was tested that way).
6. Posting serializes per organization (one row lock on `org_settings`). Fine for studio scale (24 parallel posts tested); revisit only if one organization needs high write rates.
7. Reversal does not re-validate that the original accounts are still active (it must always be possible to undo). Draft posting **does** re-validate (fixed during this phase; tested).
8. `fin3_trial_balance` and `fin3_list_accounts` return full JSON documents with no pagination (hundreds of accounts is fine). Real reporting is Phase 6.
9. Cross-currency entries must balance per currency in native terms (decision D-P2-5). A transfer between a USD and a KES account therefore needs a clearing account per currency; Phase 3 must design transfers/FX gain-loss with that rule.
10. Project links are validated, not foreign-keyed (by design, D-07); a project deleted later leaves a dangling `project_id` on historical lines.
11. The roadmap's owner prerequisites were **not supplied** (see section 8). The engine does not depend on them, but Phase 3 does.
12. Local dev `node_modules` shipped in the uploaded archive lacked the Linux rollup binary, so `vitest`/`build` first failed in this sandbox for an unrelated platform reason; I installed it with `--no-save` (lockfile untouched) to run them.

---------------------------------------------------------------------------------------------------

## 7. Compatibility

* **Existing KairFlow application:** no application source file was changed; the full suite (1404 tests), type check, component tests and the production build all pass. Not exercised against a live backend here.
* **V2 intact:** no V2 file, table or function is read or written by V3; the Phase 1 isolation guard (V2 baseline SHA-256, no writes to protected tables, no imports of V2) passes against the new migrations.
* **Normal Inbox:** untouched (guarded by the integration baseline hashes; those tests pass).
* **Intelligence Resend:** untouched (same guard). The one edit to an Intelligence test file only widens an allow-list for later migrations; the Intelligence migrations and code are unchanged.
* **Existing Paystack:** untouched (Edge Functions and `src/payments/` hashes unchanged; guard passes).
* V3 data is entirely new (`finance_v3`); nothing reads it yet, so there is no behaviour change for users.

---------------------------------------------------------------------------------------------------

## 8. Next phase instructions (Phase 3 - core financial operations, Resend, Paystack)

**Owner actions first (blocking or strongly advised):**
1. Create a **Supabase branch/staging database**, apply the three migrations (`supabase db push`), run `supabase/tests/finance_v3/run.sh` against a disposable DB there, and do one smoke call of `fin3_init_organization` + `fin3_post_journal` through supabase-js as a real user. Report the result.
2. Still outstanding from Phase 1: results of audit read-only checks 5.1-5.3, confirmation of D-08 (legacy `invoices.amount_paid` as a cache), D-02 mapping completeness (`studio_data_owners` for every legacy owner), and a description of the actual V2 failure. Phase 3 (importer, invoices) needs them; Phase 2 did not.
3. Decide the base currency per studio (Phase 2 refuses to choose: `fin3_init_organization` requires it explicitly).
4. **Security notice:** the uploaded repository archive contained `.env` and `paystack-live.env.txt` (the latter holds a **live** Paystack secret key). They are excluded from both deliverables and were never printed. If that archive was shared outside your control, rotate the Paystack live key and any keys in `.env`.

**For the next Claude session:**
1. Read, in order: `PHASE_2_HANDOFF.md` (this), `FINANCE_V3_PHASE2_ENGINE.md`, `FINANCE_V3_MASTER_ARCHITECTURE.md`, `FINANCE_V3_PHASE_ROADMAP.md` (Phase 3), the Resend and Paystack integration specs, `FINANCE_V3_DATA_INVENTORY.md`.
2. Start a PostgreSQL 16 (`apt-get install postgresql postgresql-contrib; pg_ctlcluster 16 main start` - the server may need restarting between tool calls), run `PGUSER=postgres bash supabase/tests/finance_v3/run.sh` **first** (expect 404 passed + rollback checks) and `npm test` (expect 1404 pass).
3. New migrations: `supabase/migrations/<ts>_finance_v3_<topic>.sql` with `<ts> > 20270113092000`, schema-qualified names only (the isolation guard greps for unqualified table names), idempotent, with matching rollback scripts; end every migration with the revoke-then-grant loop used here for functions.
4. Post money **only** through `finance_v3.post_event` (or `reverse_entry`). To add a financial operation: add its event kind row / `update finance_v3.event_kinds set is_enabled = true` in your migration, build lines from system accounts by `system_key` (`accounts_receivable`, `payment_clearing`, `revenue_animation`, `bank_fees`, `fx_gain`, `fx_loss`, ...), derive the idempotency key with `buildIdempotencyKey`, never accept lines from a provider.
5. Remember: lines must balance **per currency**; foreign receipts into a base-currency account are an explicit transfer path (D-P2-5); amounts are decimal strings; new error codes start at **V3025** (declare in `contracts/ERROR_CODES`).
6. `phase2-parity.test.mjs` asserts the set of `public.fin3_*` RPCs equals `PHASE2_RPCS` and that exactly three finance_v3 migrations exist. Phase 3 must **extend** it (e.g. add `PHASE3_RPCS`, loosen the migration-count assertions) rather than delete it. `src/intelligence/v1-completion.test.mjs` already allows `_finance_v3_` migrations.
7. Do not implement Phase 4+ items (owner pay, allocations, animators' payables, UI). Deliver the full repository zip `KairFlow_Finance_V3_Phase_3.zip` and `PHASE_3_HANDOFF.md`, same format as this report.

---------------------------------------------------------------------------------------------------

## 9. Repository integrity

* **Complete repository is included** in `KairFlow_Finance_V3_Phase_2.zip` (source, migrations, rollbacks, tests, docs, configuration templates, `.env.example`, `.git`, handoff report). The archive was opened and verified after creation: integrity test passed, excluded files confirmed absent, required files confirmed present, and the Finance V3 JS tests plus the full SQL pipeline were re-run from a fresh extraction of the zip (results in `evidence/zip-verification.txt` of the handoff zip).
* **Excluded on purpose:** `.env`, `paystack-live.env.txt` (contains a live key), `node_modules/`, `dist/` (build output), temporary test output. Restore dependencies with `npm ci`.
* **Required files present:** the three migrations and rollbacks, the SQL tests and runner, contracts and parity test, this report, `FINANCE_V3_PHASE2_ENGINE.md`, all Phase 1 documents and baselines.
* **No unrelated module damaged:** `git diff` touches only the 8 modified files listed above (plus new files); all 1404 repository tests and the build pass.
* **No secrets added to source control:** the new files were scanned for key patterns (`sk_live_`, `sk_test_`, `re_...`, JWTs, service-role assignments): none. Tests use fixed fake UUIDs and `@example.test` addresses only.
* **Git state:** changes are in the working tree, **uncommitted** (I did not commit on your behalf). Review with `git status` / `git diff`, then commit.
* **Build status:** `npm run build` exit 0 (12.2 s) on Node v22.23.5.
