# Phase F audit: findings, fixes and verification

Phase F delivered the test infrastructure (pgTAP suite, integration suite, rollback rehearsal, static contract checks) and documented that none of the database or integration parts had ever been run. This audit ran them.

## What was run for the first time

| Part | How | Result |
|---|---|---|
| 12 pgTAP files | PostgreSQL 16 plus a minimal Supabase stand-in | 721 assertions, 0 failures (after repairing the test files below) |
| Rollback rehearsal (`rehearse-rollbacks.sh`) | down every rollbackable migration, up again | passes; its final step needs the Supabase CLI, so the tests were run directly |
| Integration suite (`scripts/integration/run.mjs`, 14 scenarios) | the real Edge Function code under Deno 2.9, PostgREST 12.2.3, a small gateway and auth stand-in | 14 of 14 pass; function logs show no unexpected errors |
| `npm audit` | registry | 0 vulnerabilities (all and production-only) |
| Clean install | `npm ci`, `npm test`, `npm run build` in a fresh copy | passes, so the lockfile is sound |
| Privilege sweep | every public function (74) and table (20), as anon and as a signed-in non-owner, through real PostgREST | 0 unexpected |
| Malformed-input sweep | 360 requests (broken JSON, wrong types, 2 MB fields, NUL bytes, odd methods) to 9 functions | 0 server errors |

## Findings and fixes

| ID | Sev. | Finding | Fix | Proof |
|---|---|---|---|---|
| F-1 | Test suite | pgTAP files 02 and 09 aborted on SQL errors, so most assertions never ran. (Fixed earlier, with the Phase D round.) | Statements corrected. | 79 and 20 assertions run |
| F-2 | Medium | No CI: nothing ran the tests on a change. | `.github/workflows/ci.yml`: `node` job (install, tests, a11y, build, extension build, audit), `database` job (pgTAP and rollback rehearsal), `integration` job (marked non-blocking until it has passed on GitHub once). | YAML validated and a test pins it; **the workflow itself has not run** |
| F-3 | Medium | A donation parked for review could be promoted to succeeded, with its alert, by a later settle call whose figures matched. Only the TypeScript layer prevented it. | Migration `20261120090000`: the database refuses (`mismatch`) and leaves the row untouched. | pgTAP 12 (fails on the old function), static tests |
| F-4 | Medium | If the platform does not overwrite `x-real-ip` or `cf-connecting-ip`, a client can rotate them and dodge every per-address limit (reproduced: 0 of 16 refused). `donate` has no other limit. | `TRUSTED_IP_HEADER` names the one header to believe (`name` or `name:last`); missing means one shared bucket. Default behaviour is unchanged until you set it. | unit tests; stand-in run: 11 of 16 refused for every spoofed header |
| F-5 | Low | Integration scenario 12 expected a message to be announced at once, which the Phase E 5-second hold made false. It also did not cover the E-5 email-free search through the real wiring. | Scenario updated (checks the hold, ages the event, checks the search and the owner's search). | passes; fails if the extension store is pointed at the old function |
| F-6 | Low | Function responses lacked `X-Content-Type-Options: nosniff` (the site's own headers have it). | Added to every response builder. | tests; mutation-checked |
| F-7 | Low | Test counts and "never executed" statements in the docs were stale (671 and 653 assertions, nine files). | Updated, including `rehearse-rollbacks.sh` and `run.mjs` headers. | |
| F-8 | Low | The "last migration" tests pinned positions from the end, so every new migration broke four of them. | One ordered-tail test; a new migration needs one line. | |

## Checked and left as is

- The Paystack base-URL override guard (anchored, host-exact, no userinfo or backslash tricks).
- `recharts` 2.x is flagged deprecated by npm; it works and has no advisories. Plan an upgrade to 3.x separately.
- CSP stays report-only. It collects nothing until you add a reporting endpoint; the static review found no missing source for the hosts the code uses, but only a browser run can confirm it.
- The findings the Phase F report listed as decisions (rate limits counting invalid attempts, and so on) are unchanged.

## Not verified

- **A real Supabase project.** The stand-in has a minimal `auth.users`, no real GoTrue, no Kong, and the Edge runtime is plain Deno, so path handling, injected environment and client-address headers can differ. Run the staging checklist.
- **The CI workflow** has not run on GitHub.
- **Real browsers**: `check:browser`, the extension end-to-end test, CSP violations, real OBS and notifications. No Chromium could be downloaded here.
- Load behaviour, screen readers.
