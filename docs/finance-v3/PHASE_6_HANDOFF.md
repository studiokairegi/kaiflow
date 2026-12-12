# Phase 6 Handoff: Reporting, Dashboard, Emma, Notifications, Application Integration

## 1. Phase summary

Delivered:
- **Reports** (database functions, `finance.read` unless noted): invoice status, payment history, payment reconciliation, expense breakdown, animator obligations, business reserve, owner compensation, email delivery (`finance.view_integrations`), books integrity. P&L, balance sheet, cash flow, trial balance, general ledger, AR/AP aging already existed (Phases 2/5) and are reused, not copied. Date filters on every dated report; currency argument where it applies.
- **Dashboard** `fin3_dashboard`: revenue, expenses, profit, outstanding and overdue invoices, received payments (last 30 days), animator obligations, business reserve, safe-to-spend, warnings, unread alerts. It reads the ledger and `fin3_overview`; nothing is added up in the browser. Tests assert it equals the Finance figures.
- **App dashboard integration**: with `VITE_FINANCE_V3_UI=true` and a ready studio, the main dashboard's Finance tile and its overdue alert use `fin3_dashboard`; any error or not-ready studio falls back to V2. The existing V2 privacy toggle hides these figures too. Loaded on demand, so builds without the flag load no V3 code.
- **Notifications**: internal alert rows (deduplicated per organization and key) for overdue and due-soon invoices, confirmed / failed / partial Paystack payments, refunds, animator obligations, upcoming bills, budget overruns, low reserves, unsafe withdrawals, reconciliation problems, email bounces and failures. Bell with unread count and a panel in both modes; mark one or all as read (per user).
- **Resend notifications**: delivered, bounced, failed, retried, reminder sent. Internal alerts and client emails are separate (`notifications` vs `email_messages`). Retries reuse the same message key, so no duplicate is created.
- **Paystack notifications**: verified, failed, pending too long, duplicate webhook, amount or currency mismatch, unassociated event (where an intent exists), refund confirmed, manual review. A mismatch goes to `needs_review` and an alert; it never silently updates a record.
- **Background processing** `fin3svc_run_scheduled` (service role only) plus Edge Function `finance-scheduler`: sweeps alerts, expires stuck emails, reconciles unsettled Paystack intents through the same handler as the webhook, sends reminders and backlog receipts only when the organization turned them on. Idempotent: running it twice creates nothing new.
- **Client reminders and automatic receipts default OFF.** Reminders are bounded (max count, repeat interval) and skip invalid recipients, prior bounces and pending-verification payments.
- **Exports** (CSV, built in the browser with formula neutralisation): invoices, payments, transactions, audit history (`finance.admin`), project profitability, email delivery (`finance.view_integrations`), expenses, profit and loss. Each is permission-checked, capped at 20,000 rows (flagged when cut), and recorded in the audit history. No secrets, tokens or card data are in any export.
- **Project integration**: `fin3_project_finance_detail` (expenses, animator work, links, per-shot/stage counts) and `fin3_set_record_link` (links an invoice, expense, bill or work item to a project, shot or stage). No project, client or shot entity is duplicated.
- **Emma** read-only: `fin3_emma_snapshot` and `intel_agent_finance_read` (tool `finance_insights`), wired into the intelligence worker. Emma cannot pay, invoice, email or edit.
- **UI**: bell and panel, Home "This month" card, Accountant tabs More reports / Exports / Alerts (settings, scheduler status, books health), project detail dialog.

Not in this phase: Phase 7 items (final audit, migration rehearsal, cutover).

## 2. Repository state

New files:
- `supabase/migrations/20270117090000_finance_v3_reporting_alerts.sql`, `20270117091000_finance_v3_emma_read.sql`
- `supabase/rollback/20270117090000_finance_v3_reporting_alerts.rollback.sql`, `20270117091000_finance_v3_emma_read.rollback.sql`
- `supabase/tests/finance_v3/phase6.test.sql`
- `supabase/functions/finance-scheduler/index.ts`, `supabase/functions/_shared/finance_v3_scheduler.ts`
- `src/finance-v3/api/phase6.js`, `phase6.test.mjs`; `src/finance-v3/reporting/csv.js`, `csv.test.mjs`; `src/finance-v3/contracts/phase6-parity.test.mjs`; `src/finance-v3/edge/schedulerV3.test.mjs`
- UI: `ui/shared/Notifications.jsx`, `ui/accountant/Reports.jsx`, `ui/useDashboardV3.js`, `ui/dashboardTile.js`, `ui/dashboardTile.test.mjs`
- `intelligence-worker/tests/test_finance_insights.py`
- `docs/finance-v3/PHASE_6_HANDOFF.md`

Changed files:
- `src/App.jsx`: Dashboard Finance tile reads the V3 bridge when the flag is on (dynamic import). Second reference to V3 in this file.
- `src/finance-v3/ui/`: `FinanceV3Entry.jsx` (uses the Phase 6 API), `simple/{SimpleMode,Home,Projects}.jsx`, `accountant/AccountantMode.jsx` (23 tabs), `__tests__/{entry.jsx,ui.test.mjs,fixtures.json}`
- `src/finance-v3/contracts/index.js` (Phase 6 constants, version bump)
- `intelligence-worker/kairflow_intel/chat.py` (finance read tool), `intelligence-worker/tests/test_proposals.py` (tool allowlist now includes `finance_insights`)
- `supabase/config.toml` (scheduler function entry) and its hash in `docs/finance-v3/integration-baseline.sha256`
- `supabase/tests/finance_v3/run.sh`, `harness/dump_ui_fixtures.sql`
- Guard tests updated deliberately: `guards/isolation.test.mjs` (two permitted V3 references in `App.jsx`, both lazy; one named exception for the Emma read function), `contracts/phase3-parity.test.mjs`, `phase5-parity.test.mjs`
- `.env.example` (`FINANCE_SCHEDULER_SECRET`), roadmap, `reporting/README.md`, `emma/README.md`

Deleted files: none. V2 files: unchanged apart from the `App.jsx` change above.

## 3. Database state

- Two migrations, transactional, each applied twice cleanly. New tables: `alert_settings`, `notifications`, `notification_reads`, `record_links`, `scheduler_config`, `scheduler_runs` (RLS; no client write path).
- Public RPCs (authenticated only): `fin3_dashboard`, `fin3_emma_snapshot`, `fin3_export_rows` (volatile: audits), `fin3_get_alert_settings`, `fin3_set_alert_settings`, `fin3_list_notifications`, `fin3_mark_notifications_read`, `fin3_notification_counts`, `fin3_project_finance_detail`, `fin3_report_{animator_obligations, email_delivery, expense_breakdown, integrity, invoice_status, owner_compensation, payment_history, payment_reconciliation, reserves}`, `fin3_scheduler_status`, `fin3_set_record_link`.
- Service-role only: `fin3svc_run_scheduled`, `fin3svc_list_unsettled_intents`. Agent: `intel_agent_finance_read` (authenticated; re-checks the requester).
- The alert sweep and Emma do not depend on the organization's engine value (they run for any organization with settings).
- Rollbacks exercised by `run.sh`.
- **To switch on background work**: deploy `finance-scheduler`, set `FINANCE_SCHEDULER_SECRET`, and insert one row in `finance_v3.scheduler_config` (`dispatch_url`, `scheduler_url`, secret). Without pg_cron, pg_net and that row nothing is scheduled and nothing errors.

## 4. Integration state

- Edge: `finance-scheduler` (new). Existing `finance-email-dispatch`, `finance-document`, `finance-public` unchanged.
- Paystack: the scheduler uses the same event handler as the webhook; only provider-verified facts change records.
- Emma: tool is read-only; its only database write is the existing tool-trace row.
- App: dashboard bridge described above; Finance workspace unchanged from Phase 5.
- Not exercised against live Supabase, Resend, Paystack or a running intelligence worker.

## 5. Testing

Executed in this session:
- `FIN3_KEEP_DB=1 bash supabase/tests/finance_v3/run.sh` (PostgreSQL 16): **ALL SUITES PASSED (1499 passed, 0 failed; rollback checks passed)**. `phase6.test.sql` has 184 assertions: report totals reconcile to the ledger, dashboard equals overview, each notification type and its deduplication, idempotent sweeps and scheduler runs, reminder bounds and skips, Paystack mismatch handling, exports (columns, caps, audit, permission denials, no secrets), record links, Emma function denials, privileges per role (staff, freelancer, client, outsider, other organization), rollbacks.
- `npm test`: **1596 tests, 1596 pass, 0 fail, 0 skipped**. Includes `ui.test.mjs` (40 tests in real Chromium, 4 new: Home card, bell and panel, reports/exports/alerts with a CSV download, read-only alert settings), `dashboardTile.test.mjs`, CSV tests, Phase 6 API and parity tests, scheduler tests.
- `intelligence-worker`: `python3 -m unittest discover -s tests -t .`: **1223 tests OK**.
- `App.jsx` parses (esbuild).
- Fixtures were regenerated from the real database.

Not executed: `npm run build` (vite) and `vitest` (not installable here), Playwright e2e, any live Supabase, Resend or Paystack call, real intelligence tables (the SQL suite stubs them), a browser other than Chromium, screen-reader testing. UI tests run on React 19; the repo targets 18.3.

## 6. Known issues

1. Paystack events with no matching payment intent have no organization, so they cannot raise an alert.
2. Shots and stages have no columns in the V2/V3 data; links to them are stored in `record_links` as plain identifiers and are not validated against a shots table.
3. "More reports" shows results with a generic renderer (figures plus tables); it has no custom layout or charts per report.
4. The project profitability export calls the per-project function repeatedly; it is correct but not tuned for very large studios.
5. The app dashboard converts nothing: it displays the service's strings; the sparkline and month-over-month pill are hidden when V3 is used.
6. The dashboard bridge returns to V2 silently on any error, so a broken V3 studio looks like V2.
7. Reminders, receipts and exports do not have a per-user rate limit.
8. Browser-side CSV is built from at most 20,000 rows; larger exports must be split by date.
9. Emma's finance tool is tested with stubbed intelligence tables and Python fakes, not a live worker.
10. Same Phase 5 limits still apply (no vite build, React 19 test runs, items in Phase 5 section 6).

## 7. Compatibility

- V2 Finance, Inbox, Intelligence CRM, existing Paystack and Resend code: untouched; their tests pass. V2 baseline hashes still verify; the integration baseline was updated for `supabase/config.toml` only.
- With the flag off, `App.jsx` behaves as before and loads no V3 code.
- `intelligence-worker`: the proposal allowlist test was updated to include the new read-only tool; no proposal or write path was added.

## 8. Next phase instructions (Phase 7: final audit, migration rehearsal, hardening, release)

1. Read this file, the roadmap and `finance_v3.txt` Phase 7.
2. Run `run.sh`, `npm test`, the Python tests, then `npm run build` and `vitest` where installable, and the UI tests on React 18.3.
3. On staging: deploy `finance-scheduler`, fill `scheduler_config`, run a real Paystack test payment, a bounce and a mismatch, and confirm alerts, no duplicate reminders, and that the dashboard matches Finance.
4. Close known issues 1, 2, 6 and 7 if required for release.
5. Regenerate fixtures after any RPC shape change (`FIN3_KEEP_DB=1 bash supabase/tests/finance_v3/run.sh`, then `psql -At -d <kept db> -f supabase/tests/finance_v3/harness/dump_ui_fixtures.sql > src/finance-v3/ui/__tests__/fixtures.json`).

## 9. Repository integrity

- Complete repository in `KairFlow_Finance_V3_Phase_6.zip` (root folder `KairFlow_Finance_V3_Phase_6`); archive verified with `unzip -t`.
- Excluded: `node_modules`, `.git`, `.env*` (except `.env.example`), build output. No secrets added.
- `npm run build` status: **not run**.
