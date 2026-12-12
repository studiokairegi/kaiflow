# Finance V3 — Cutover Runbook, Rollback and V2 Recovery

Read this top to bottom before touching production. Nothing in it has been executed against your real Supabase project, Paystack account, Resend account or V2 data: **every step below is a plan to be rehearsed on staging first.** The test evidence is in `PHASE_7_AUDIT_REPORT.md`.

Principle: V2 stays installed and untouched the whole time. V3 uses its own schema (`finance_v3`) and its own RPC names (`fin3_*`). Switching to V3 is a front-end flag plus data you choose to import; switching back is turning the flag off.

## 1. What is deployed

| Piece | Items |
|---|---|
| Database migrations (apply in this order; each is transactional and idempotent) | `20270113090000` core_schema · `…091000` posting_engine · `…092000` rpc_surface · `20270114090000` settings_contacts · `…091000` receivables · `…092000` payments · `…093000` messages · `…094000` purchases_banking · `…095000` migration_tools · `20270115090000` studio_core · `…091000` studio_ops · `20270116090000` ui_services · `20270117090000` reporting_alerts · `…091000` emma_read · **`20270118090000` phase7_fixes** |
| Edge functions (new) | `finance-document`, `finance-public`, `finance-email-dispatch`, `finance-scheduler` (all `verify_jwt = false` in `supabase/config.toml`; they authenticate by token or shared secret) |
| Edge functions (existing, extended; V2 behaviour unchanged) | `paystack-webhook` (routes `KRL3-` references to V3), `resend-webhook` (hands Finance-tagged events to the Finance sink) |
| Secrets used | `RESEND_API_KEY`, `FINANCE_PUBLIC_BASE_URL`, `FINANCE_EMAIL_CRON_SECRET`, `FINANCE_SCHEDULER_SECRET` (plus the existing Supabase and Paystack/Resend webhook secrets you already have) |
| Front end flag | `VITE_FINANCE_V3_UI=true` shows V3 Finance; unset/false loads **no V3 code** |
| Worker | `intelligence-worker` with one new read-only Emma finance tool |

## 2. Before anything: staging rehearsal (required)

Do all of section 3 on a **staging Supabase project** first, using a **copy of your real V2 data**, with Paystack in **test** mode and Resend sending to addresses you control. Do not skip this: the Phase 7 migration rehearsal used synthetic data only.

Staging checklist (tick each; save the evidence):

1. Apply the 15 migrations in order. Apply the last one twice (it must be safe to repeat).
2. Deploy the four new functions and the two extended ones. Set the four secrets.
3. Initialise a test studio, create a client, issue an invoice, open its payment link.
4. Pay it in Paystack **test** mode. Confirm: one payment, invoice paid, receipt created, one ledger entry, trial balance balanced.
5. Resend the same Paystack webhook from the Paystack dashboard. Confirm nothing changes.
6. Send the invoice email and the receipt email. Confirm delivery status updates from the Resend webhook. Confirm a deliberately bad Resend key produces a retry, not a changed invoice.
7. Confirm the Svix signing secret on your account verifies (send a test event from Resend).
8. Run the real migration (section 4) on the V2 copy and review the reconciliation report.
9. Time the slow things on the real volume: profitability export, aging, trial balance, the first report. Note anything over a few seconds.
10. Log in as each role (owner, staff, freelancer, client, a user from another studio) and confirm each sees only what it should.

## 3. Production deployment (no user-visible change)

1. **Back up**: take a point-in-time backup or a full dump of the production database. Record the time. Do not proceed without it.
2. Verify V2 integrity: `sha256sum -c docs/finance-v3/v2-baseline.sha256` (all OK).
3. Apply the 15 migrations in order. They create only `finance_v3` objects and `fin3_*` / `fin3svc_*` functions. Stop at the first error and use section 6.
4. Deploy functions and secrets. Add the scheduler/dispatch cron calls (see `PHASE_5_HANDOFF.md` section 4, Integration state, for how each function is called and which secret it expects).
5. Deploy the front end **with the flag off**. Confirm V2 Finance and the dashboard behave exactly as before.
6. Confirm Paystack/Resend webhooks for V2 still work (a V2 payment and a V2 email event are processed as before).

At this point production runs V2 with V3 installed but unused. This is a safe stopping point.

## 4. Migrating real invoices

Run per studio, in the order below; the tooling is idempotent and never modifies V2.

1. `fin3_init_organization` for the studio (base currency).
2. Map legacy currency symbols to ISO codes in your extract (symbols such as `KSh` or `$` are rejected on purpose).
3. `fin3_migration_start_run` with the cut-off date, then `fin3_migration_stage` in batches of at most 100.
4. `fin3_migration_validate`. Read every `invalid` record and its reason; fix the source or accept the exclusion. **A bad record no longer aborts the run (Phase 7 fix), so expect a list, not a crash.**
5. `fin3_migration_import`, then `fin3_migration_report`.
6. **Reconcile**: for every currency, legacy open total = imported total = ledger opening total, difference `0.00`. Compare with your own V2 aging report. Any difference: stop, do not enable V3 for that studio.
7. Running import again is safe (duplicates are skipped); do it if a run was interrupted.

The same rehearsal script run on staging data: `FIN3_E2E_DB=<db> node --experimental-strip-types supabase/tests/finance_v3/rehearsal/migration_rehearsal.mjs` (synthetic input; adapt the input to your extract).

## 5. Cutover (per studio)

Choose a quiet time, not near month end.

1. Announce a short freeze on creating V2 invoices and recording V2 payments.
2. Re-run steps 3–6 of section 4 with the latest data (the cut-off date = today). Reconcile again.
3. Set the front-end flag on for that studio's users (or for everyone, if only one studio exists).
4. Smoke test as the owner: dashboard Finance tile shows V3 figures (no "could not be loaded" warning), open an invoice, record a small payment, check the trial balance.
5. Point **new** Paystack links and invoice emails at V3 (they already use `KRL3-` references). Payments for V2 invoices keep going to V2.
6. Keep V2 read-only visible for at least one full month so anyone can check an old figure.

Watch for the first week:

- the dashboard Finance tile: a "could not be loaded" line means V3 is failing for that studio and V2 figures are being shown;
- webhook events with status `failed` or `needs_review` (`fin3_list_provider_events`), and unmatched references (known issue 1): review daily;
- `finance_v3.email_messages` stuck in a retrying state;
- the trial balance stays balanced; the Phase 6 reports reconcile to each other.

## 6. Rollback

Pick the lightest level that fixes the problem.

**Level 1 — turn V3 off (seconds, no data change).** Set `VITE_FINANCE_V3_UI` false and redeploy the front end. Users are back on V2. V3 data stays in `finance_v3` for later. Payments already made through V3 remain recorded in V3; if you need them in V2 you must enter them there manually. Do not leave customers paying V3 links while V3 is off.

**Level 2 — stop V3 side effects.** Disable the `finance-scheduler` and `finance-email-dispatch` cron calls so no reminders or emails go out. Leave the webhooks deployed: Paystack must still be able to deliver payments for links already issued.

**Level 3 — remove V3 (only if you must).** Run the rollback files in `supabase/rollback/` **newest first**, starting with `20270118090000_finance_v3_phase7_fixes.rollback.sql` and ending with the core rollback. The core rollback **refuses** while any ledger data exists, even with confirmation: this is deliberate, so books cannot be destroyed by accident. If you truly need to drop a studio's ledger, export it first, and treat that as a separate, reviewed operation. `run.sh` proves every rollback applies on a clean database and that the refusal works.

**Level 4 — restore the backup.** Only for corruption of non-V3 data. Everything after the backup time is lost; this is why section 3 step 1 is mandatory.

## 7. Recovering V2 if V3 misbehaves

V2 tables were never altered (baseline hashes verify, and the V3 guards forbid touching them), so Level 1 restores V2 completely. The only data to reconcile is anything created **in V3 after cutover**: list it with `fin3_list_payments` and the invoice list, and re-enter what V2 needs.

## 8. Go / no-go checklist for production cutover

- [ ] Staging rehearsal (section 2) completed, evidence saved
- [ ] Real V2 data rehearsal reconciled to 0.00 in every currency
- [ ] Paystack test-mode payment, duplicate and refund seen working on staging
- [ ] Resend invoice and receipt emails delivered, webhook verified on staging
- [ ] Timings on real volume acceptable (section 2 item 9)
- [ ] Backup taken and restore path known
- [ ] Owner has seen the freeze and rollback plan
- [ ] Known issues in the audit report accepted (especially 1 and 7)
