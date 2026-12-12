# Finance V3 - Phase 2 accounting engine (reference)

Status: implemented and tested against a disposable PostgreSQL 16 (see `PHASE_2_HANDOFF.md` for results).
Migrations: `20270113090000_finance_v3_core_schema.sql`, `20270113091000_finance_v3_posting_engine.sql`, `20270113092000_finance_v3_rpc_surface.sql`.
Rollbacks: `supabase/rollback/<same name>.rollback.sql` (apply newest first).
Design authority: `FINANCE_V3_MASTER_ARCHITECTURE.md`. This file describes what was actually built and the decisions taken where the architecture left room.

## 1. Isolation
* Everything lives in schema `finance_v3` (D-01). Clients may only call `public.fin3_*` RPCs (19 of them). `finance_v3` tables are RLS-protected and readable (SELECT only) by `authenticated`; no client role has INSERT/UPDATE/DELETE/TRUNCATE anywhere. `anon` and `service_role` hold nothing.
* Legacy tables are **read only**: `studio_organizations`, `studio_memberships`, `studio_departments`, `studio_department_memberships` (authorization), `studio_data_owners` + `projects` (validating that a project belongs to the organization). No V2 table (`invoices`, `expenses`, `bank_accounts`, ...) is read or written. Projects are validated, not foreign-keyed (no coupling, D-07).
* `src/finance-v3/guards/isolation.test.mjs` (Phase 1) still passes unchanged against the new migrations.

## 2. Tables (`finance_v3`)
| Table | Purpose | Notes |
|---|---|---|
| `schema_version` | One row per applied V3 migration | |
| `permissions`, `role_permissions` | The 12 Finance permissions and role defaults | `master_user` = all; `finance_department_admin` = 8 |
| `user_permission_grants` | Explicit grants per (organization, user, permission) | FK to `studio_memberships`, cascades on membership delete |
| `currencies` | ISO 4217 code, name, `minor_unit` 0-4 | 150+ currencies; minor unit drives rounding and accepted decimals |
| `event_kinds` | Kinds of financial event, required permission, `allows_provider`, `is_enabled` | 4 enabled in Phase 2, 14 reserved |
| `org_settings` | `base_currency`, `period_lock_date`, `engine` (v2/v3), `default_ui_mode`, `fx_lookback_days`, `last_entry_no` | One row per studio; row lock serializes posting |
| `default_chart` | Template of the 45-account animation-studio chart | Global reference, copied per organization by `fin3_init_organization` |
| `accounts` | Per-organization chart | 8 types, code ranges 1xxx-8xxx, `normal_balance` generated, `is_system`/`system_key`, `is_postable` headings, optional single `currency` |
| `fx_rates` | Append-only rate versions (base per 1 foreign unit) | `(org, from, to, date, version)` unique; newest version wins |
| `events` | One row per accepted financial event | unique `(org, idempotency_key)`; unique `(org, provider, provider_ref, kind)`; `request_hash` detects key reuse with different content |
| `journal_entries` | Draft or posted entry | physical status `draft`/`posted`; `entry_no` gapless, assigned only at posting; `reverses_entry_id` unique; `fx_status`, `base_currency` snapshot |
| `journal_lines` | Native amount + currency; derived `fx_rate`, `fx_rate_date`, `fx_source`, `amount_base`, `base_rounding_adjustment`, per-line `fx_status` | amounts `numeric(19,4)` strictly positive; side carries direction |
| `audit_log` | Append-only audit trail | actor, action, object, before/after, reason |

## 3. Database-enforced invariants
1. **Balance** - deferred constraint triggers re-check every posted entry at COMMIT: at least two lines, debits = credits **per currency** (native), debits = credits in **base** when every line has a base amount, no line without an FX resolution, FX status consistent with the base currency and with the header. Raw SQL cannot commit an unbalanced posted entry (tested).
2. **Immutability** - UPDATE/DELETE of a posted entry or any of its lines, INSERT of a line into a posted entry, TRUNCATE, and flipping status back raise `V3002`, for every role including the table owner.
3. **Append-only** - `events`, `fx_rates`, `audit_log` reject UPDATE/DELETE/TRUNCATE (`V3002`).
4. **Chart protection** - accounts with postings cannot change code/type/currency, become headings, or be deleted; system accounts cannot be deleted, retyped, recoded or deactivated; parent must share the type; no cycles (`V3009`).
5. **Entry counter** - `last_entry_no` can never decrease; `base_currency` cannot change once a real entry is posted (`V3024`).
6. **Single posting path** - `finance_v3.post_event` / `reverse_entry` / `finalize_entry` are executable by no client role.

## 4. Posting pipeline (`finance_v3.post_event`)
authorize the kind -> take the organization lock -> validate and normalize lines (decimal **strings** only; account exists in this organization, active, postable, currency-compatible; decimals <= currency minor unit; project belongs to the studio) -> idempotency lookup (by key, then by provider reference) -> insert event, draft entry, lines -> `finalize_entry`: period-lock check (`V3006`), per-currency balance check (`V3001`), FX resolution, base amounts, rounding residue, gapless `entry_no`, status `posted` -> audit row. All in one transaction.

### FX and rounding rules (decisions D-P2-1..4, see section 8)
* Base-currency lines: `fx_status='native'`, base = native.
* Foreign lines: the stored rate for the **accounting date** (newest version). `fx_lookback_days` (default 0 = exact date only) optionally allows the most recent earlier rate inside a window; the date actually used is stored on the line. No rate -> `fx_status='missing'`, `amount_base` NULL, entry still posts, flagged. **Never 1:1, never today's rate.** Entries with `fx_status='missing'` are excluded from the base trial balance and counted in `excluded_entries`.
* `amount_base = round(native * rate, minor_unit(base))` - PostgreSQL `numeric` rounding, **half away from zero** (not banker's). JPY 0dp, KES/USD 2dp, KWD 3dp are tested with tie values.
* Independent per-line rounding can leave a few minor units of difference between base debits and credits. That residue is added to the largest converted line on the lighter side and recorded in `base_rounding_adjustment` (visible, auditable). Residue larger than `lines x 0.5 x minor unit` is refused.
* Reversal copies the **original** base amounts and FX facts (never re-rated).

## 5. Authorization
`finance_v3.has_permission_for(user, org, permission)`: active membership required; freelancers/clients never; `master_user` all; explicit grants; `department_admin` who is `admin` of a department whose normalized name is `finance` or `accounting` gets the 8 default permissions. Only the Master User may grant/revoke `finance.admin`, `finance.override`, `finance.owner_pay`, `finance.refund`. Grants require an active non-freelancer/client member.

## 6. RPC reference (all `SECURITY DEFINER`, `search_path = pg_catalog, finance_v3`, `authenticated` only)
| RPC | Permission | Errors (besides V3005 not authorized, V3022 not set up) |
|---|---|---|
| `fin3_init_organization(p_org, p_base_currency)` | finance.admin | V3011 (no/unknown currency, different currency on re-init). Idempotent. |
| `fin3_get_org_settings(p_org)` | finance.read | |
| `fin3_set_base_currency(p_org, p_currency)` | finance.admin | V3024 once entries are posted |
| `fin3_set_period_lock(p_org, p_date, p_reason)` | finance.admin | V3011 (reason required) |
| `fin3_list_accounts(p_org, p_include_inactive default false)` | finance.read | |
| `fin3_upsert_account(p_org, p_account jsonb)` | finance.admin | V3009, V3011, 23514 (code outside type range) |
| `fin3_set_fx_rate(p_org, p_from, p_to, p_date, p_rate text, p_source)` | finance.post | V3008 (target must be base), V3011. Same value = no-op; changed value = new version |
| `fin3_get_fx_rate(p_org, p_from, p_date)` | finance.read | |
| `fin3_post_journal(p_org, p_key, p_date, p_memo, p_reference, p_lines jsonb, p_project default null) returns uuid` | finance.post | V3001, V3006, V3008, V3009, V3011, V3021 |
| `fin3_reverse_entry(p_org, p_entry, p_key, p_reason, p_date default null) returns uuid` | finance.approve | V3006, V3010, V3011, V3020, V3021, V3023 |
| `fin3_save_draft_entry(p_org, p_entry, p_date, p_memo, p_reference, p_lines, p_project default null) returns uuid` | finance.post (+ author or finance.admin to edit) | V3002 (posted), V3009, V3011 |
| `fin3_post_draft_entry(p_org, p_entry, p_key) returns uuid` | finance.post | V3001, V3006, V3021, V3023 |
| `fin3_discard_draft_entry(p_org, p_entry, p_reason)` | finance.post (+ author or finance.admin) | V3002 (posted) |
| `fin3_get_entry(p_org, p_entry) returns jsonb` | finance.read | V3010 |
| `fin3_trial_balance(p_org, p_as_of default today, p_currency default null) returns jsonb` | finance.read | V3011 |
| `fin3_grant_permission` / `fin3_revoke_permission(p_org, p_user, p_permission)` | finance.admin (master only for 4 powerful ones) | V3011 |
| `fin3_list_permissions(p_org)` / `fin3_my_permissions(p_org)` | finance.admin / any member | |

`p_lines` element: `{account_id | account_code, side, amount:"1234.50", currency:"KES", project_id?, memo?}` - unknown keys, JSON-number amounts, exponent notation, more decimals than the currency allows, zero and negative amounts are rejected.
Trial balance: basis `base` (null/base currency; `amount_base`; missing-FX entries excluded and counted) or `native` (another currency; exact; all posted entries).

## 7. Financial event contract for Phase 3 (Resend and Paystack)
* `finance_v3.post_event(p_org, p_kind, p_event_key, p_accounting_date, p_lines, p_meta)` is the only posting function. `p_meta` keys: `memo`, `reference`, `project_id`, `provider`, `provider_ref`. It is **not granted to any client role**. A Phase 3 Finance operation (a SECURITY DEFINER RPC or an Edge Function using a privileged DB role) verifies the payment first, then calls it.
* A provider can never choose arbitrary lines: provider-originated events need `provider` + `provider_ref`, a kind with `allows_provider` (`client_payment`, `refund_issued` today), and the *internal* operation builds the lines. A system context (no signed-in user) is refused for every other kind (`V3005`).
* Idempotency: same `(org, key)` + same content -> original entry; same key or same `(provider, provider_ref, kind)` + different content -> `V3021`; same provider reference under a different key -> original entry (no second entry, also under concurrency). A different kind may reuse a provider reference (payment then refund). Another studio is independent.
* Phase 3 enables further kinds with a migration (`update finance_v3.event_kinds set is_enabled = true ...`) together with its domain RPC; the JS mirror is `contracts/EVENT_KINDS` (parity-tested).
* Idempotency keys use `buildIdempotencyKey` (`fin3:<kind>:<parts>`); kinds `journal`, `journal:reverse`, `journal:draft` were added.

## 8. Decisions taken in Phase 2 (record any change in the next handoff)
| ID | Decision | Why |
|---|---|---|
| D-P2-1 | Lines are strictly positive; direction is `side`. Contract `MONEY.amountPattern` (signed) still applies elsewhere; `LINE_AMOUNT_PATTERN` is the stricter line rule. | Removes sign ambiguity from a double-entry line |
| D-P2-2 | Native amounts may not exceed the currency's minor-unit decimals (`KES 1.005` rejected). | Rounding happens exactly once, when deriving base |
| D-P2-3 | Physical entry status is `draft`/`posted`; `reversed` is derived from the reversal link (`fin3_get_entry.is_reversed`). | A posted entry is never edited, not even to mark it reversed |
| D-P2-4 | Missing FX posts and is flagged (not rejected); `V3003` is reserved for operations that *require* a rate. Rate lookup = exact date, optional per-organization lookback. | Roadmap: preserve, never guess; blocking posting would block bookkeeping |
| D-P2-5 | Cross-currency entries must balance per currency in native terms (a transfer uses a clearing account per currency; realized FX gain/loss lines are in base). | Keeps a single invariant that holds for every entry |
| D-P2-6 | Entry numbers are assigned at posting only (drafts have none). | Gapless numbering |
| D-P2-7 | Phase 2 does not gate posting on `org_settings.engine` (v2/v3). It is stored for Phase 3/7 payment re-pointing (D-09). | V3 ledger operates independently of V2 |
| D-P2-8 | `adjustment` is not a separate enabled kind; an adjusting entry is a new manual journal (optionally referencing the original in `reference`). The kind is reserved (Phase 3, D-05). | Minimum viable correction path = reversal + new entry |
| D-P2-9 | Rounding: PostgreSQL `numeric` half away from zero; residue goes to the largest converted line and is recorded. | Deterministic, auditable |

## 9. Running the tests
`PGUSER=postgres bash supabase/tests/finance_v3/run.sh` (or `npm run test:finance-v3-sql`). See `supabase/tests/finance_v3/README.md`.
