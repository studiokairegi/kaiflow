# Phase D audit: findings, fixes and verification

Audited: Kair Chat, overlay status, YouTube diagnostics, as in `kairegi-donations-round4.zip`. Everything below was **run** unless it says otherwise.

| ID | Sev. | Finding | Fix | Proof |
|---|---|---|---|---|
| D-1 | Medium | "Load earlier messages" came back after every 5 s refresh. | `moreAfterRefresh` ignores the newest-page refresh once the creator has paged back. | `tests/kairchat-component.test.js` (real component, mutation-checked) |
| D-2 | Medium | Hiding an older message left the button on "Hide"; it could not be shown again. | The loaded list is updated immediately (`withHidden`). | same |
| D-3 | Medium | Header and Overview said "receiving" when OBS was only connected. | They say "connected"; the receiving step belongs to the status panel. | `tests/phase-d-ui-fixes.test.js` |
| D-4 | Low–Med | Kair Chat and overlay status polled in hidden tabs. | Both use `startPolling` (paused when hidden, refresh on return). | component test and static test |
| D-5 | Low | Quota meter fixed at 10,000. | `youtube` returns `quota_budget` (one shared parser with the poller). | `tests/youtube.test.ts` |
| D-6 | Low | An unreadable retry count showed 0; "last checked" was the last success. | `pending_failures` is `null` (shown "unknown"); the label says "Last successful check". | `tests/youtube.test.ts` |
| D-7 | Low | Refunded donations looked paid and could be replayed. | Feed reports refunds; full refund blocks replay (server and UI); "Replay last" skips it. | pgTAP 10, component test |
| D-8 | Low | Replay said "Replaying" even when nothing was replayed. | The UI reads the boolean. | component test, pgTAP 10 |
| D-9 | Low | Big above Legendary was accepted. | Database rejects it; dashboard checks first. | pgTAP 10 |
| T-1 | Test suite | pgTAP files 02 and 09 aborted on SQL errors, so most of their assertions never ran. | Corrected statements; both now run to the end. | 79/79 and 20/20 |
| T-2 | Real gap | Functions created later were executable by PUBLIC (test 143 failed). | Default privileges revoked from PUBLIC. | `01_privileges` 144/144 |

## Verification

- **PostgreSQL 16:** all 12 migrations apply on an empty database; all 10 pgTAP files pass (687 assertions, 0 failures); the project's rollback rehearsal (down all eight rollbackable migrations, re-apply, re-test) passes. The new migration's rollback restores the previous function definitions exactly.
- **Node:** 561 tests pass; `vite build` succeeds; a11y lint 0 findings; secret scan passes.
- **Mutation checks:** each of the six component fixes was reverted in turn and the new tests failed every time; the SQL tests fail against the pre-fix schema.

## Not verified

Run against a Postgres with a minimal Supabase stand-in (roles, `auth.uid()`), not a real Supabase project (PostgREST, real JWTs). Deno and the Edge Functions were not run. No real Chromium, OBS or screen reader. `npm audit` was not run. Scroll position after "Load earlier" was not tested.
