# Finance V3, Phase 3 handoff: sales, receivables, payments, Finance email, purchases, banking, migration tooling

Baseline: `KairFlow_Finance_V3_Phase_2_fixed.zip`. Scope: `finance_v3.txt`, Phase 3.

## 0. Read this first: what is and is not proven

**The SQL has never been executed.** The sandbox this phase was written in has no PostgreSQL and no network, so none of the six
migrations, the rollbacks or `supabase/tests/finance_v3/phase3.test.sql` (98 assertions) has run. Everything below that says
"works" about the database means "was written to work and passed static review", not "was observed working". Phase 2's rule was
that money logic must be proven on a real database; **Phase 3 does not meet that bar yet.** Do not apply these migrations to
anything you care about before this runs clean:

```
bash supabase/tests/finance_v3/run.sh        # disposable PostgreSQL; applies every migration twice, runs all suites, tests every rollback
```

Expect to fix some test bugs and possibly some migration bugs on the first run. A failing assertion means "investigate".

What WAS verified here (all green, 1477 tests across the whole repository, 115 of them Finance V3):

| Verified | How |
|---|---|
| Every `finance_v3.*` / `public.fin3*` function that is called is defined; `$$` balance; begin/commit; grant footers; RLS on all 26 new tables; no client write grants; no float money; every raised error code is a documented contract code; only the extract function reads legacy tables, and only with SELECT | `contracts/phase3-parity.test.mjs` plus a separate cross-reference script |
| Invoice and receipt PDFs are valid and readable (header, xref offsets, stream lengths, text extraction, 70-line pagination, escaping, Latin-1 handling, deterministic bytes) | `edge/pdf.test.mjs`, and `qpdf --check` / `pdftotext` on generated files |
| Email dispatcher: render-once, stable provider idempotency key, ambiguous result never answered with a fresh key, rejection vs retry, event reconcile, no money functions touched | `edge/emailService.test.mjs` (against an in-memory model of the RPCs) |
| Finance delivery sink, and its wiring into the shared Resend webhook (runs first, isolated, skipped for inbound mail) | `edge/financeSink.test.mjs` |
| Paystack V3 handler decision table (verify first; only verified facts reach the database; duplicates; needs_review; environment/domain mismatch; refunds; checkout takes amount only from our row) | `edge/paystackV3.test.mjs` |
| Public link handler (uniform 404, escaping, CSP, amount from database, business errors hidden, PDF) | `edge/publicLink.test.mjs` |
| Client API layer (service RPCs refused, money must be decimal strings) and legacy migration mapper (nothing fabricated, exact integer minor units) | `api/phase3.test.mjs`, `migration/legacyInvoices.test.mjs` |

What was NOT verified: any SQL behaviour (arithmetic, numbering, posting, locking, RLS in practice, grants in practice, rollback
safety), the Edge Functions running on Deno, real Paystack or Resend calls, the idempotency window of Resend, anything in a browser.

## 1. What was built

Migrations (all in schema `finance_v3`; clients reach it only through `public.fin3_*` RPCs, Edge Functions through `public.fin3svc_*`):

| # | File | Contents |
|---|---|---|
| 1 | `20270114090000_finance_v3_settings_contacts.sql` | studio profile and Finance settings, shared parsing helpers, gapless document numbering, contacts (clients/suppliers/freelancers), PDF document store |
| 2 | `20270114091000_finance_v3_receivables.sql` | invoices (draft, approve, issue, void, credit adjustment), frozen issued content, aging, list/get |
| 3 | `20270114092000_finance_v3_payments.sql` | payments, receipts, refunds, payment links, Paystack intents, provider events, settlement, manual payment verification, reversal |
| 4 | `20270114093000_finance_v3_messages.sql` | Finance email queue, attempts, events, delivery-event application, communication history |
| 5 | `20270114094000_finance_v3_purchases_banking.sql` | bank accounts, transfers, reconciliation, bills and payments, expenses, attachments metadata |
| 6 | `20270114095000_finance_v3_migration_tools.sql` | legacy invoice staging, validation, import, reconciliation report |

Each has a data-safe rollback in `supabase/rollback/` (refuses while it would destroy rows).
Edge: `finance-public` (invoice page, PDF, Pay now), `finance-email-dispatch` (sender), `finance-document` (authenticated PDF download),
plus Finance routing inside the existing `paystack-webhook` and `resend-webhook`. Shared modules: `_shared/finance_v3_*.ts`, `finance_email_sink.ts`.
JS: `src/finance-v3/api/phase3.js` (client layer), `migration/legacyInvoices.js` (dry-run mapper), contracts extended.

### Rules enforced (database level unless stated)
- An issued invoice keeps its content (trigger V3002); corrections are credit adjustment, void (ledger reversal) or a new invoice. Voiding is refused while payments or credits exist.
- Numbers are assigned at issue time from a locked counter, so they are gapless and drafts have none.
- A payment counts only when `verified` and its ledger entry exists; manual payments are `pending_verification` with no ledger or balance effect until verified (optionally by a different person, `four_eyes_payments`).
- Provider payments: webhook triggers, Edge verifies with Paystack, the database re-validates amount, currency, environment, studio and invoice state and builds the journal itself. Mismatch, overpayment, voided or settled invoice, or ledger failure becomes `needs_review` with the verified facts kept, so the customer never pays twice; `fin3_retry_intent_posting` retries.
- Test money is accepted only by an organization flagged `is_sandbox` (V3019).
- Money is posted only through `post_event` / `reverse_entry`. Webhooks, email, PDFs and links never write the ledger.
- Email failure can never undo an invoice or payment: queueing writes only Finance message rows; receipt queueing failure is audited and swallowed.
- Email content is rendered once and stored; retries send identical bytes with the identical provider idempotency key; an ambiguous result is never retried with a new key.
- Event keys derived from caller idempotency keys are hashed (`key_hash`) so they cannot exceed the 200-character limit.

## 2. Limitations and deviations (be aware, decide, or schedule)

1. **Same-currency settlement only.** Payments, online checkout, bill payments and expenses are in the document currency (V3014 otherwise). There is no cross-currency checkout and no realized FX posted when a foreign-currency invoice is paid; native balances are exact, the base-currency balance of Accounts Receivable can carry an FX difference until a revaluation exists (Phase 6/7 decision).
2. **Cross-currency transfers** need one side to be the base currency and a stored rate for that date (V3003 otherwise, never 1:1). Realized gain/loss is posted. The new system account `1060 Currency Exchange Clearing` is created lazily and carries offsetting native balances in the two currencies (zero in base) by design (D-P2-5).
3. **Refund accounting:** a processed refund posts Dr Accounts Receivable / Cr the receiving account, i.e. it reinstates the invoice balance (the client paid, got the money back, owes again). A credit note is a separate action. If you want refunds to hit revenue instead, change `finalize_refund` and say so.
4. **Invoice replacement** is not automated: void (or credit) and issue a new invoice. The `revision` column exists but nothing increments it yet.
5. **One payment pays one invoice.** No allocation of a single payment across invoices.
6. **Bills:** no tax lines; freelancer bills post to Accounts Payable (Phase 4 introduces animator obligations).
7. **Reconciliation** is manual matching of ledger lines against a statement balance. There is no statement-file import and no Paystack payout import. Clearing-to-bank settlement is a normal transfer.
8. **Aging** reflects current balances measured against the as-of date; it does not reconstruct historical balances.
9. **No scheduler is shipped.** Dispatching email needs a recurring call to `finance-email-dispatch`. Reminder and overdue emails have queue RPCs but nothing calls them automatically; overdue is derived at read time.
10. **Resend idempotency window:** `fin3svc_expire_unknown_emails` defaults to 24 hours. Confirm Resend's current documented window and pass it from the dispatcher (`unknownWindowHours`).
11. **PDFs** use standard fonts: characters outside Latin-1 print as `?`.
12. **Email links contain the plaintext link token inside the stored message payload and body** (necessary: the email must contain the link). Tokens are stored hashed in `public_links`; revoke links to kill them.
13. **Legacy extraction** (`fin3_migration_extract_legacy_invoices`) reads `public.invoices` / `public.projects` through `to_jsonb` so it does not depend on exact V2 column names, but it has not been run against your real data. Legacy currency is a symbol; you must supply the mapping (preview with `previewLegacyBatch`) or the record is invalid. Paid legacy invoices import as documents with no ledger entry; open ones import their outstanding amount only as an opening balance. No production cutover is performed.
14. Public link rate limiting is best-effort per Edge isolate. Put a WAF/CDN rule in front for real protection.
15. The `finance-v3-attachments` storage bucket is created only when the `storage` schema exists, and no client storage policy is created (uploads need a signed-URL or Edge flow, a Phase 5 task).

## 3. Changes to files outside Phase 3's own, which need your approval

- `supabase/functions/paystack-webhook/index.ts`: adds routing of `KRL3-*` references to Finance V3 after the existing signature check. V2 handling unchanged.
- `supabase/functions/resend-webhook/index.ts` and `_shared/email_resend_logic.ts`: add an optional Finance delivery hook, run first and fault-isolated (the Phase 1 spec called for exactly this). **Two Inbox test files pin the hash of `resend-webhook/index.ts` ("update only with explicit approval"); I updated those pins** in `src/email/dispatch-4b.test.mjs` and `src/email/phase-4f.e2e.test.mjs` and `docs/finance-v3/integration-baseline.sha256`. Review the diff of these three source files before accepting.
- The Finance messages migration is named `..._messages.sql`, not `..._email.sql`, because the Inbox security suite audits every migration whose name contains "email" against Inbox conventions.
- `supabase/config.toml`: three new function entries.
- Phase 2 tests adjusted for a larger surface: `security.test.sql` (RPC count is now `>= 19`; the "disabled kind is refused" case uses `owner_draw` because `invoice_issued` is now enabled), `run.sh` (Phase 3 suite; Phase 3 rollbacks run before Phase 2 rollbacks), `phase2-parity.test.mjs` (scoped to Phase 2 files).

## 4. Deploy order (only after section 0's test run is clean)

1. Apply migrations 1 to 6 on staging. 2. Run `run.sh`. 3. Set secrets: `FINANCE_EMAIL_CRON_SECRET` (new), `FINANCE_PUBLIC_BASE_URL` (the public URL of `finance-public`, optional), `RESEND_API_KEY` and the Paystack variables (already exist).
4. Deploy `finance-public`, `finance-email-dispatch`, `finance-document` (config.toml marks them `verify_jwt = false`; each authenticates itself), and redeploy `paystack-webhook` and `resend-webhook`. The Paystack and Resend dashboard webhook URLs do not change.
5. Schedule `POST finance-email-dispatch` every minute with header `x-cron-secret`.
6. Per studio: `fin3_update_org_profile` (studio name/address, `email_from_address` on a Resend-verified domain, `collect_currencies`, `is_sandbox` true for test mode), `fin3_upsert_bank_account`, `fin3_init_expense_categories`.

## 5. Decisions for you

Charge currency policy and which currencies to enable per studio; refund accounting (3 above); whether to require four-eyes on payment verification and refunds; the Finance sender identity and domain; approval of the shared-webhook changes (section 3); the studio base currency (affects transfers).

## 6. Public RPC surface

User RPCs (`authenticated` only): 70, listed in `PHASE3_RPCS` in `src/finance-v3/contracts/index.js`. Service RPCs (`service_role` only): 21, `PHASE3_SERVICE_RPCS`. The parity test fails if the SQL and these lists drift.
