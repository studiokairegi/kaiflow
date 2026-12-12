# Finance V3 — User Guide (Simple mode and Accountant mode)

Finance V3 has two views of the same books. Nothing you do in one is hidden from the other.

## Simple mode (owners and staff with Finance access)

- **Home**: what you are owed, what is overdue, what came in this month, what is safe to spend. If a line says Finance could not be loaded, tell your administrator; the figures shown elsewhere are the older ones.
- **Invoices**: create a draft, check the totals (they are exact to the cent), approve, then **Issue**. Issued invoices cannot be edited; to change one, void it or credit it, so the history stays honest.
- **Send**: "Send invoice" emails the client the invoice as a PDF with a payment link. If the email cannot be delivered it stays on the invoice and is retried; the invoice itself is never affected by an email problem. The invoice page shows every email and its status (sent, delivered, bounced).
- **Getting paid**: clients pay through the link (card or other Paystack methods). The payment is checked with Paystack before it is recorded, so a forged or wrong-amount notification cannot mark an invoice paid. A partial payment reduces the balance; the invoice is paid when the balance reaches zero. Each payment produces a receipt you can email.
- **Bank transfers / cash**: use "Record payment" and choose the method.
- **Expenses and bills**: record them with a category and, if relevant, a project.
- **Studio**: money owed to animators, the business reserve, and owner draws.

## Accountant mode

- **Ledger** and **Journal**: every posted entry, with debits equal to credits. Posted entries are never edited; corrections are reversals.
- **Statements**: trial balance, profit and loss, balance sheet, cash flow, tax. Each reconciles to the ledger.
- **Receivables / payables / aging**, **bank and reconciliation**, **FX**: foreign-currency amounts are shown in their own currency and never added to other currencies without a rate.
- **Reports**: more reports (invoice status, payment history, reconciliation, expenses, animator obligations, reserve, owner compensation, email delivery) with date ranges and CSV export. Browser CSV is limited to 20,000 rows; split larger exports by date.
- **Audit**: who did what and when.

## When something looks wrong

1. A payment you expected is missing: ask for the webhook events (`fin3_list_provider_events`); a `needs_review` entry means the amount or currency did not match the invoice and nothing was recorded.
2. A client says they did not get an email: open the invoice, check the email status. A bounce shows the address is wrong; fix the contact and resend.
3. A figure looks off: use the Ledger to trace it; every figure comes from posted entries.

Roles: only users with Finance permission can send emails, record payments or see ledgers; clients, freelancers and people from other studios cannot (this is tested).
