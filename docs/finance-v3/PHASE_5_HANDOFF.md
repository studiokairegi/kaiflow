# Phase 5 Handoff: Finance V3 UI (Simple Mode and Accountant Mode)

## 1. Phase summary

Delivered:
- **Persistent mode toggle** (Simple / Accountant), stored per user and organization in `finance_v3.ui_prefs` through `fin3_set_ui_prefs`. New users default to Simple. The toggle writes only that preference; a test proves no financial RPC is called when switching.
- **Simple Mode**: Home (money in bank, received in last 30 days, clients owe, owed to animators, other bills, business reserve, safe-to-spend, health warnings, recent payments, invoices, activity); "how is this worked out" explanation tracing safe-to-spend to cash accounts, reserves, animator work, bills, owner payments; the 12 quick actions (create invoice, send invoice, record client payment, add expense, record animator work, approve animator work, pay animator, pay supplier, move money, add to reserve, record owner payment, view project profit), each with plain-language explanation and confirmation; Invoices (list with filters, create/edit draft, approve, issue, cancel, record payment, confirm/reject manual payment, PDF download); Payments; Projects.
- **Invoice email interface**: preview, confirm recipient, edit subject and an added personal message, include or exclude the payment link, explicit confirmation, send, status, resend. Editing changes only `subject` and `message` carried with the email; it never changes the invoice (tests assert no invoice write is made).
- **Payment link UI**: create, copy, status of online attempts with provider references, regenerate (revokes the old link first).
- **Receipts and refunds UI**: list, PDF download, email or resend, refund status.
- **Invoice activity timeline**: money, email and invoice events in one list, tagged differently.
- **Email status in plain language** (queued, sending, sent, delivered, bounced, failed) with help text.
- **Accountant Mode**, 20 tabs: Overview, Sales, Purchases, Expenses, Banking, Chart of accounts, General ledger, Journal entries, Trial balance, Profit & loss, Balance sheet, Cash flow, Tax, Receivables, Payables, Reconciliation, Audit history, Settings, Payment records (provider references), Email delivery audit. Filters, account codes, debit and credit columns, journal references (JE-n), click-through from trial balance and statements to the general ledger.
- **Consistency**: Simple's safe-to-spend and the explanation and Accountant overview come from the same database function; a test asserts the figures are identical.
- **Backend additions needed by the UI** (one migration): 13 new RPCs and a UI-preference table; Phase 3's `fin3_queue_invoice_email` redefined (same signature) to accept an edited subject and message. This was a real gap: Phase 3 could neither preview nor edit an email.
- UI quality: responsive (tables become labelled cards on phones), loading, error with retry, and empty states, pagination, keyboard-accessible tabs and dialogs (focus trap, Escape, focus return), labelled controls, confirmation steps, no placeholder buttons.

Not in this phase (Phase 6): reporting dashboards, Emma, notifications, wider app integration (project, client and shot links), CSV exports.

## 2. Repository state

New files:
- `supabase/migrations/20270116090000_finance_v3_ui_services.sql`
- `supabase/rollback/20270116090000_finance_v3_ui_services.rollback.sql`
- `supabase/tests/finance_v3/phase5.test.sql`, `supabase/tests/finance_v3/harness/dump_ui_fixtures.sql`
- `src/finance-v3/api/phase5.js`, `api/phase5.test.mjs`
- `src/finance-v3/contracts/phase5-parity.test.mjs`
- `src/finance-v3/ui/`: `FinanceV3Module.jsx`, `FinanceV3Entry.jsx`; `shared/` (kit, parts, styles, format, errors, ModeSwitch, SafeToSpendExplainer, format.test.mjs); `simple/` (SimpleMode, Home, QuickActions, actions, Invoices, InvoiceDetail, InvoiceEditor, EmailComposer, PaymentLinkPanel, Receipts, Timeline, Payments, Projects); `accountant/` (AccountantMode, Books, Ledger, Statements, Audit, common); `__tests__/` (entry.jsx, ui.test.mjs, fixtures.json)
- `docs/finance-v3/PHASE_5_HANDOFF.md`

Changed files:
- `src/App.jsx`: one lazy import and a flag. When `VITE_FINANCE_V3_UI` is not exactly `"true"` (default) the V2 Finance screen renders exactly as before. **This is the first change to a file outside `src/finance-v3`, `supabase/*finance_v3*` and `docs/finance-v3`.**
- `.env.example`: commented example of the flag.
- `src/finance-v3/contracts/index.js`: version `3.0.0-phase5.0`; `PHASE5_RPCS` (13), `PHASE5_REDEFINED_RPCS`, `EMAIL_EDIT_LIMITS`, `UI_MODES`, `DEFAULT_UI_MODE`.
- `supabase/functions/_shared/finance_v3_email_templates.ts`: invoice email uses `custom_subject` and `custom_message` (escaped, length-limited, control characters removed); test added in `src/finance-v3/edge/emailTemplates.test.mjs`.
- `src/finance-v3/guards/isolation.test.mjs`: the "nothing outside V3 imports V3" guard now allows exactly one reference, in `App.jsx`, through the lazy flag-gated import.
- `src/finance-v3/contracts/phase4-parity.test.mjs`: migration filter stops before `20270116`.
- `supabase/tests/finance_v3/run.sh`: Phase 5 suite and Phase 5 rollback (newest first) in both rollback scenarios.
- `docs/finance-v3/FINANCE_V3_PHASE_ROADMAP.md`, `FINANCE_V3_MASTER_ARCHITECTURE.md`, and the three `ui/*/README.md`.

Deleted files: none.

## 3. Database state

- Migration `20270116090000_finance_v3_ui_services` (transactional; applies twice cleanly).
- Table `finance_v3.ui_prefs` (RLS, select-own, no client write path).
- New public RPCs (authenticated only; no anon, no service_role): `fin3_get_ui_prefs`, `fin3_set_ui_prefs`, `fin3_overview`, `fin3_explain_safe_to_spend`, `fin3_report_profit_loss`, `fin3_report_balance_sheet`, `fin3_report_cash_flow`, `fin3_report_general_ledger`, `fin3_report_tax_summary`, `fin3_list_entries`, `fin3_list_audit`, `fin3_list_receipts`, `fin3_preview_invoice_email`. All except `fin3_set_ui_prefs` are STABLE and read-only.
- Redefined: `fin3_queue_invoice_email` (same signature; options `subject` up to 150 chars on one line, `message` up to 2000 chars; replays still return the existing message).
- Reports use the base-currency amounts when the requested currency is the base currency, otherwise the native amounts; entries with no FX rate are excluded and counted, and the UI says so.
- Rollback: `supabase/rollback/20270116090000_finance_v3_ui_services.rollback.sql` refuses if preferences exist unless `set finance_v3.rollback_discard_settings='yes'`; restores the Phase 3 email-queue function. Exercised by `run.sh`.

## 4. Integration state

- Edge functions used as built in Phase 3: `finance-document` (PDF download; the UI maps `invoice` and `receipt` to `invoice_pdf` and `receipt_pdf`), `finance-public` (payment-link address), `finance-email-dispatch` (sends the queued email, now with the edited subject and message).
- No provider call is made from the browser. Payment confirmation still comes from the provider webhook and verification, never from the screen.
- The payment link secret is shown once when created; a lost link is replaced (the old one is revoked).
- Enable the UI: set `VITE_FINANCE_V3_UI=true` and rebuild. The organization is `activeStudioOrganizationId`. The studio needs Finance V3 initialised (Phase 2) for the screens to load.
- Not exercised against live Resend, Paystack or Supabase.

## 5. Testing

Executed in this session, with results:
- `bash supabase/tests/finance_v3/run.sh` on real PostgreSQL 16 (run after the email additions, before the final JS-only changes; no SQL changed afterward): **ALL SUITES PASSED (1243 passed, 0 failed; rollback checks passed)**. This includes `phase5.test.sql` (167 assertions: preferences, overview, explanation items summing to each deduction, warnings, statements reconciling to the trial balance, ledger, journal, audit, receipts, tax, access denial for staff, freelancer, client, suspended, outsider and Bmaster per RPC, email preview and edit, read-only checks).
- `npm test` (`node --test`): **1553 tests, 1553 pass, 0 fail, 0 skipped**. New in Phase 5: `phase5-parity.test.mjs`, `api/phase5.test.mjs`, `format.test.mjs`, the email-template test, the updated isolation guard, and `ui/__tests__/ui.test.mjs`.
- `ui.test.mjs`: 36 tests in real Chromium (Playwright) against the real bundled screens and the real client API, with a fake RPC replaying outputs recorded from the real database (`fixtures.json`). They cover: default mode, loading, error with retry and empty states; the mode toggle and a failed save; permission-based quick actions; the safe-to-spend explanation and cross-mode agreement; V3007 handling with and without `finance.override`; money validation and decimal-string requests; invoice detail and timeline; email composer (edit, limits, problems, failure); payment link create, copy, regenerate; receipts and PDF download calls; invoice creation; all 20 Accountant tabs; trial balance, ledger, journal, statements, audit pagination, email audit permission; reconciliation; phone (375px) and tablet (768px) without horizontal scroll; dialog focus trap, Escape and focus return; labelled controls; no placeholder buttons.

Not executed: `npm run build` (vite) and `vitest` (not installable here), the Playwright e2e suite, any run against a live Supabase, a real browser other than Chromium, screen-reader testing, colour-contrast measurement. The UI tests ran on React 19 (the only copy available); the repo targets React 18.3, and the code uses only APIs common to both, but it has not been run on 18.

## 6. Known issues

1. Writes made from the screens are verified at two separate layers (the SQL suites prove each RPC; the UI tests prove the screens send the right arguments to a fake). There is no test of screen plus live database together.
2. Not built in the UI (backend exists): manual journal posting, credit notes, refund creation, supplier bill create and approve, expense category management, bank account and reserve creation, animator assignment creation, settings editing, project finance setup. Quick actions cover the 12 the spec lists.
3. The email preview shows structured content (recipient, subject, message, amounts, attachment name, link status), not the exact rendered HTML; the final HTML is built at send time by the template.
4. Supplier bill tax is not split, so the Tax tab states that purchase tax is not tracked.
5. Simple Mode shows money in the base currency only (`fin3_overview` accepts another currency but the screen does not offer a switch). Accountant reports accept a currency code.
6. The PDF download and payment-link address functions in `FinanceV3Entry.jsx` are the only code not covered by a test (they need a live session).
7. The project profit cards fall back to a short id because the project-financials function does not return a project name.
8. Fixtures reflect one recorded dataset; shapes that appear only with other data (for example refunds, bounced emails) are exercised through overrides only where tested.

## 7. Compatibility

- V2 Finance: unchanged and the default. Its baseline hashes are verified by the existing guard (passing). With the flag on, V3 replaces the V2 screen for the Finance workspace; V2 data is not read or written by V3.
- No V2 table is touched by the new migration (checked by the parity and isolation tests). Nothing unverified was modified.
- Inbox, Intelligence, existing Paystack and Resend code: untouched; their JS tests pass.
- Phase 3 `fin3_queue_invoice_email` behaviour is unchanged when no options are passed.

## 8. Next phase instructions (Phase 6: reporting, dashboard, Emma, notifications, app integration)

1. Read this file, `FINANCE_V3_MASTER_ARCHITECTURE.md`, the roadmap, and `finance_v3.txt` Phase 6.
2. Reuse `fin3_overview`, `fin3_report_*` and `fin3_explain_safe_to_spend`: they are the reporting base. Phase 6 should add the dashboard, exports (CSV), Emma read-only snapshot, alerts and project, client and shot links on top, not duplicate the figures.
3. Close the gaps in section 6 (items 2 and 3 first) if the owner wants them in the UI.
4. Before enabling the flag in production: run `run.sh` and `npm test` on staging, run `npm run build`, test the flag against a staging Supabase with real roles, and run the UI tests on React 18.
5. Regenerate fixtures after any RPC shape change: run `FIN3_KEEP_DB=1 bash supabase/tests/finance_v3/run.sh`, then `psql -At -d <kept db> -f supabase/tests/finance_v3/harness/dump_ui_fixtures.sql > src/finance-v3/ui/__tests__/fixtures.json`.

## 9. Repository integrity

- Complete repository in `KairFlow_Finance_V3_Phase_5.zip` (root folder `KairFlow_Finance_V3_Phase_5`); archive verified with `unzip -t`.
- Excluded: `node_modules`, `.git`, `.env*` (except `.env.example`), build output. No secrets added; the recorded fixtures contain only generated test data.
- `npm run build` status: **not run**.
