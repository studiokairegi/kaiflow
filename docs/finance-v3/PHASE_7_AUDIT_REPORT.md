# Finance V3 — Phase 7 Audit Report

Date of this audit: 27 November 2026. Scope: Finance V3 as delivered through Phase 6, plus the Phase 7 changes listed in the handoff.
Everything in this report is something that was **run in this phase** or is explicitly marked **not verified**. Where a claim rests on a test, the test is named.

## 0. How to read the evidence

| Evidence | What it proves | What it does not prove |
|---|---|---|
| SQL suites (`supabase/tests/finance_v3/*.test.sql`, run by `run.sh`) on a **real PostgreSQL 16.15** | Database behaviour: ledger, RLS-style access rules, RPC permissions, idempotency, rollbacks | Supabase-specific layers: PostgREST/JWT parsing, real `auth` schema, pg_cron. Roles are stubbed (`anon`, `authenticated`, `service_role`) |
| End-to-end suite (`e2e/phase7.e2e.mjs`): the **real** Edge TypeScript (webhook signature check, Paystack handler, email dispatcher, Resend webhook + Finance sink) against that PostgreSQL, with **fake** Paystack verify and **fake** Resend send | The Edge logic and the database work together, including failures and retries | Real Paystack/Resend behaviour; the Deno runtime (the TypeScript was executed under Node) |
| `npm test` (1602), Python (1223), `vitest` (3), build, lint, typecheck | Application, UI (Chromium, React 18.3.1), contracts, guards | Production data volumes |

Final results of this phase (all on the delivered code):

| Gate | Result |
|---|---|
| `run.sh` — all SQL suites + rollbacks + E2E | **1521 passed, 0 failed**; E2E 14/14 |
| Per suite | ledger 190 · security 686 · phase3 98 · phase4 151 · phase5 167 · phase6 184 · phase7 22 |
| `npm test` | **1602 / 1602**, 0 skipped |
| Python worker tests | 1223 OK |
| `vitest` | 3 / 3 |
| `npm run build` | succeeds |
| Lint | 0 errors (233 pre-existing warnings) |
| Typecheck ratchet | passes; Finance V3 files have 0 type errors |
| V2 baseline hashes | verify (`v2-baseline.sha256`) |

## 1. Defects found in this phase

| # | Defect | Severity | Found by | Status |
|---|---|---|---|---|
| D1 | `finance_v3.legacy_validate` crashed the **whole validation run** (`malformed array literal`) on ordinary bad data: missing client name or invoice number, amount not a decimal / zero / negative, too many decimals, bad dates, due before issue, paid larger than amount, unknown status, bad email. Cause: `v_err := v_err \|\| 'literal'` on a `text[]`. | High for migration: one bad legacy invoice would have blocked the entire import, and the only case the older test exercised (unsupported currency) happened to work. | Migration rehearsal | **Fixed** in migration `20270118090000_finance_v3_phase7_fixes.sql` (+ rollback). 22 regression assertions in `phase7.test.sql`; verified to **fail on the unfixed schema** and pass on the fixed one. |
| D2 | Dashboard bridge returned to V2 silently on any error, so a broken V3 studio looked like V2 (Phase 6 known issue 6). | Medium: wrong numbers presented without warning. | Phase 6 handoff | **Fixed**. A studio that is not set up still falls back to V2 quietly (intended); every other failure shows "Finance V3 could not be loaded. These are the older figures." 2 new tests. |
| D3 | `npm run lint` had 6 errors (missing `key` props) and `npm run typecheck` failed (about 400 Finance V3 type errors, plus 1 in `App.jsx`). The Phase 6 build had never been run. | Low (release gates), but `npm run verify` could not pass. | Baseline run | **Fixed**: 0 lint errors, 0 V3 type errors, ratchet passes, build succeeds. No behaviour change (explicit prop defaults and JSDoc types). |

No accounting, payment or email-delivery defect was found by the end-to-end suite. That is a result, not a guarantee: see sections 6 and 7 for what the tests could not reach.

## 2. Accounting audit

The accounting engine was audited through its existing test suites, re-run in full on real PostgreSQL, and through the new end-to-end flows, which check the ledger after every money movement.

| Area | Evidence (all passing) |
|---|---|
| Double-entry, balanced entries, exact `numeric` precision, immutable posted entries, reversals | `ledger.test.sql` (190 assertions); trial-balance assertions in later suites |
| Multi-currency / FX | Currency and FX assertions in phases 2–4 (rates, base-currency conversion, no mixed-currency totals) |
| Invoices, payments, receipts, refunds, credit notes | `phase3.test.sql` (98), E2E workflows 1, 2, 4, 5 and the Paystack refund case |
| Bills, bank, reconciliation | `phase4.test.sql` (151) |
| Studio operations: animator obligations, reserves, owner compensation, profitability, safe-to-spend | `phase5.test.sql` (167), `phase6.test.sql` (184) |
| Reports reconcile to the ledger | Phase 5/6 report assertions (P&L, balance sheet, trial balance, tax, cash flow, aging); export totals equal the report |
| **Ledger after payments** | E2E: after full payment, partial payments, 5× duplicate delivery, 6 concurrent deliveries and a refund event, journal **debits equal credits**, one posting per payment reference, invoice `outstanding` correct |
| Legacy migration | Rehearsal (section 5) |

## 3. Paystack audit

Verified (E2E against real PostgreSQL, fake Paystack verify):

| Requirement | Result |
|---|---|
| Signature checked on the raw body, HMAC-SHA512, constant-time; environment derived from which key matched | Code reviewed (`paystack_core.ts`, `paystack-webhook/index.ts`); invalid, tampered-body, wrong-key and missing signature all return 401 and record **nothing** |
| V3 routing happens only after the signature check | Code review + the 401 test |
| Amount and currency come from the **verified transaction**, never from the event body | Test: event claims 1 cent, verified amount is the invoice total → settled for the verified amount |
| Wrong amount / wrong currency | Go to `needs_review`; no payment, no posting, invoice stays issued |
| Failed and pending transactions | Never settle |
| Unknown reference | Acknowledged (200) and ignored; nothing recorded against any invoice |
| Duplicate delivery | 5 identical deliveries → 1 payment, 1 ledger posting, 1 receipt; a **re-signed event with a new event id for the same transaction** also settles once |
| Concurrent delivery | 6 simultaneous identical notifications → exactly one `recorded` |
| Verification timeout / Paystack unreachable | 500 (Paystack retries); event stored as `failed`; the retry settles **exactly once** and later duplicates are ignored |
| Refund events | Applied once; a repeated refund event is a duplicate; ledger stays balanced |
| Partial payments | Two intents on one invoice settle independently; one receipt per payment |

**Not verified:** real Paystack sandbox traffic (no keys or network in this environment); Paystack's real retry schedule; the Deno runtime. See the staging checklist in the cutover runbook.

## 4. Resend audit

| Requirement | Result |
|---|---|
| Svix signature verified before any database work | Tampered body → 401; stale timestamp (4000 s old) → 401; nothing changes |
| Repeated webhook | A repeated event id is not stored twice |
| Late/out-of-order events | A late `delivered` does not move a `bounced` message backwards |
| Bounce | Recorded; the message shows bounced |
| Invoice and receipt emails carry the PDF | Asserted on the payload handed to Resend |
| Resend failure (503) | Invoice stays valid and issued; **ledger totals unchanged**; the same message is retried (one message row, not two) |
| Ambiguous outcome (timeout) | Retried with the **same idempotency key** on every attempt, so a send that actually succeeded cannot be sent twice with a new key |
| Receipt email failure after payment | Payment and ledger untouched; receipt email retried and delivered; queueing the same receipt twice creates one message |
| Cross-studio isolation | Another studio cannot read this invoice's communications or retry its messages |
| Finance events do not disturb Inbox/Intelligence | `resend-webhook` hands only Finance-tagged events to the Finance sink; a Finance sink failure is logged and does not change how Inbox/Intelligence events are acknowledged; the reconcile pass repairs Finance afterwards (code review of `email_resend_logic.ts` + existing `financeSink.test.mjs`) |

**Not verified:** real Resend delivery, domain/DKIM status, real Svix secret format on your account, rate limits of your Resend plan.

## 5. Migration rehearsal (synthetic data)

`supabase/tests/finance_v3/rehearsal/migration_rehearsal.mjs`, saved report `docs/finance-v3/reports/migration_rehearsal_synthetic.json`.

**Important: this is synthetic data** generated with a fixed seed (272 records: open, partially paid, paid, draft, invalid, duplicate, extreme amounts, unicode client names, KES/USD/EUR). It proves the tooling, its error handling and its idempotence. It says **nothing** about the quality of your real V2 data. The real rehearsal is a required step in the cutover runbook.

| Check | Result |
|---|---|
| Validation | 244 valid · 7 invalid · 20 draft skipped · 1 duplicate (all as designed) |
| Reconciliation per currency (KES, USD, EUR) | Independent JS expectation = legacy total = imported total = ledger opening total; difference `0.00` |
| Ledger | Balanced after import |
| Idempotence | Importing the same run again, and staging the same invoices in a second run: ledger and receivable count unchanged; the 100 repeated records are reported as duplicates |
| Speed | whole run about 1.7 s |

The rehearsal fails (non-zero exit) if any assertion fails, so it can be re-run on staging data unchanged apart from the input.

## 6. Security audit

| Area | Evidence |
|---|---|
| Tenant isolation, role permissions, RPC grants, internal functions not executable by `anon`/`authenticated`/`service_role`/PUBLIC, pinned `search_path` | `security.test.sql`, **686 assertions** |
| Unauthorized users | E2E: staff, freelancer, client, outsider and suspended users cannot queue invoice email; a normal user cannot call service-only functions (42501); another studio cannot read or retry this studio's email |
| Webhooks | Signature failures (Paystack and Resend) reject before any database work |
| Secrets | `no secrets or env files were introduced under V3 paths` guard passes. The Phase 7 harness generates its fake Paystack key at run time rather than committing a key-shaped string |
| V2 isolation | V2 baseline hashes verify; V3 migrations create no V2-protected object and modify no V2 table (guard + suite assertions) |
| Public links | Only a SHA-256 hash (64 hex characters, enforced by a check constraint, unique) is stored; the plaintext token is returned once at creation; an unknown token is refused (phase 3 assertions) |

**Not verified:** behaviour through real PostgREST with real JWTs; Supabase RLS policies on the real `auth` schema; a third-party penetration test; secret rotation procedure on your project.

## 7. Performance audit — NOT performed

No load or volume test was run in this phase. The only measurement is the rehearsal (272 records in about 1.7 s) and the test-suite timings. Known candidates from earlier phases are still open and should be measured on a staging copy of real data before cutover:

- the project profitability export calls the per-project function repeatedly (known issue 4);
- browser CSV export is built from at most 20,000 rows (known issue 8);
- the first report on a studio with many years of journal lines.

## 8. Required Phase 7 tests — where each is covered

| Required test | Covered by |
|---|---|
| Resend: valid send, failed send, bounce, repeated webhook, cross-org isolation, retry | E2E workflows 1, 3, 5; "Resend: bounce, repeated delivery webhook, bad/old signature, cross-organization isolation"; ambiguous-timeout test |
| Paystack: valid, invalid signature, repeated, wrong amount, wrong currency, failed, pending, timeout/retry, concurrent, refund | The eight Paystack E2E tests in section 3 |
| Workflow 1 full payment | E2E "Workflow 1" |
| Workflow 2 partial payments | E2E "Workflow 2" |
| Workflow 3 Resend fails, retry | E2E "Workflow 3" |
| Workflow 4 duplicate webhook | E2E "Workflow 4" |
| Workflow 5 receipt email fails | E2E "Workflow 5" |
| Unauthorized access | E2E "Security: unauthorized users…" plus `security.test.sql` |
| Migration: rehearsal, reconciliation, idempotence | Section 5 |
| Migration defect regression | `phase7.test.sql` (22) |
| Rollbacks | `run.sh` applies every rollback, including Phase 7's, and checks core rollback refuses when ledger data exists |

Gaps against your Phase 7 list: no real-sandbox Paystack/Resend run, no performance/load audit, no real V2 data rehearsal, no penetration test, no run on the real Supabase stack. Each is carried into the cutover runbook as a staging step.

## 9. Known issues after Phase 7

| # | Issue | Status |
|---|---|---|
| 1 | Paystack events with no matching payment intent have no organization, so they cannot raise an alert. They are stored (`provider_events`) and acknowledged. | **Open**. Low risk if the Paystack account is used only by KairFlow; if other apps share it, expect such events. Review periodically (runbook). |
| 2 | Shots and stages are stored as plain identifiers in `record_links`, not validated against a shots table. | Open |
| 3 | "More reports" uses a generic renderer. | Open (cosmetic) |
| 4 | Project profitability export is not tuned for very large studios. | Open; measure on staging |
| 5 | Dashboard shows service strings; sparkline and month-over-month hidden under V3. | Open (cosmetic) |
| 6 | Dashboard bridge fell back to V2 silently. | **Closed in Phase 7** |
| 7 | No per-user rate limit on reminders, receipts, exports. | Open; consider before opening Finance to many staff |
| 8 | Browser CSV limited to 20,000 rows. | Open |
| 9 | Emma's finance tool tested with stubs, not a live worker. | Open |
| 10 | No Vite build / React 19 test runs. | **Closed**: build succeeds; UI tests ran on the project's React 18.3.1 |
