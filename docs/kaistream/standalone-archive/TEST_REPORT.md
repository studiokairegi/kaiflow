# Test report

Environment: sandbox, Node v22.22.2, **no network access** (so no `npm install`, no registry, no Supabase, Paystack or Google).
Everything below was actually executed; results are copied from the real output. Nothing was tested against a live service.

## A. Commands run and results

| # | Command | Result |
|---|---|---|
| 1 | `npm test` ≡ `node --experimental-strip-types --no-warnings --test "tests/**/*.test.*"` | **98 tests, 98 pass, 0 fail, 0 skipped** |
| | `tests/validate.test.ts` | 10/10 |
| | `tests/payments.test.ts` | 31/31 |
| | `tests/overlay.test.ts` | 9/9 |
| | `tests/youtube.test.ts` | 36/36 |
| | `tests/overlay-engine.test.js` | 12/12 |
| 2 | `tsc --noEmit --strict` over all server modules in `_shared/` (except `lib.ts`, which needs Deno) | exit 0, no errors |
| 3 | `esbuild` syntax check of all 14 files in `src/` | no errors |
| 4 | `esbuild --bundle src/main.jsx` (React/Supabase external) to prove every local import resolves | OK (52,905 bytes). **This is not `vite build`.** |
| 5 | Static check that every named import in `supabase/functions/**` resolves to a real export | 0 problems |
| 6 | `node scripts/scan-secrets.mjs --package` | passed; scanner itself verified against planted secrets (Paystack key, Google secret, `service_role` JWT, `VITE_*SECRET` name, server-secret name in `src/`, `.env` in package mode → all detected; an *anon* JWT in a local `.env.local` → correctly allowed) |
| 7 | Web research of Google's quota/error docs, Cloudflare Pages SPA docs, Vite advisories | used to set quota costs, reset time, error classes, `_redirects`, versions |

### Mutation checks (do the tests fail when the code is wrong?)
Each defect was injected, the suite run, and the file restored (verified identical afterwards):

| Injected defect | Tests failing |
|---|---|
| Amount/currency mismatch reported as success | 2 |
| Webhook DB error treated as "duplicate" | 1 |
| Wildcard CORS | 1 |
| OAuth state never expires | 2 |
| Overlay feed leaks donor email | 1 |
| Creator slug trusted from query string | 1 |
| Creator slug trusted from request body | 2 |
| Overlay "skip" guard weakened (alerts overlap) | 1 |

(An early version of the slug test did **not** catch the query-string case; it was strengthened and re-verified. One real code bug was also found by the tests during development: poller storage failures were not counted toward the retry limit; fixed.)

## B. Coverage vs. the requested minimum

| Requested | Where | Notes |
|---|---|---|
| Donation amount validation | `validate.test.ts`, `payments.test.ts` | decimals, junk, bounds, currency, misconfig → 503 |
| Paystack reference verification | `payments.test.ts` | reference/amount/currency mismatch → `needs_review`; init-response parsing (host, https, reference, access code) |
| Duplicate webhook handling | `payments.test.ts` | duplicate, DB-error-is-not-duplicate, retry after failure, in-flight |
| Successful settlement | `payments.test.ts` | idempotent; one alert event; no second Paystack call |
| Failed settlement | `payments.test.ts` | RPC error → 503/500, never "succeeded"; failed/abandoned recorded; late payment still settles |
| Refund processing | `payments.test.ts` | full, partial, duplicate, wrong currency, never-succeeded donation, unknown ref |
| Overlay token validation | `overlay.test.ts` | exact token via SHA-256; malformed/uppercase/short rejected; bad-guess rate limit |
| Event payload sanitization | `overlay.test.ts` | allow-list (no email/reference/internal), control/bidi chars, length caps, clamped settings, malformed events dropped |
| YouTube OAuth state validation | `youtube.test.ts` | tamper, expiry, wrong secret, junk, replay, forged, wrong owner, DB failure, scope, no refresh token, no channel, disconnect/revoke |
| YouTube event deduplication | `youtube.test.ts` | re-fetched page; parked-then-recovered events |
| Poller pagination behaviour | `youtube.test.ts` | token order/resume, no advance when unsaved, stale-token reset, 401 refresh, backoff cap, permanent vs transient, ended/offline/quota, Pacific day, lease loss, one session per broadcast, only super events |
| Overlay renderer | `overlay-engine.test.js` | one at a time, no duplicates, gap/skip regression, pause, min amount, no overlapping requests, request timeout, backoff, 401 stop, full cleanup on stop, bounded queue; moderation filter |

## C. NOT tested (could not be, in this environment)

- **`npm install`, `vite build`, `npm audit`**: no network. The dependency upgrade (Vite 8 / plugin-react 6) and the claim that it clears the advisories are **unverified**; `package-lock.json` does not exist yet. Run them (DEPLOYMENT §0).
- **The SQL migration was never executed** (no Postgres available; no SQL parser either). It was reviewed by hand against the three existing migrations for signature/column/constraint compatibility (e.g. `save_alert_style`/`ingest_external_event` replace with identical signatures; `donations_status_check` is the default constraint name; `ON CONFLICT` targets match existing unique indexes). **RLS policies, column grants, and the privilege revocation were not exercised against a database.** Run the verification queries in DEPLOYMENT §1 and test sign-in, goal save, style save, test alert, token generation, a donation and a refund on a staging project first.
- The in-memory fake store in the tests mirrors the SQL RPC semantics; it proves the TypeScript control flow, **not** the SQL.
- **Edge Functions were not run under Deno.** The logic is tested under Node via dependency injection; `lib.ts` (Deno env + esm.sh import), `store.ts` (the supabase-js calls) and the seven `index.ts` wiring files are only type-/import-checked, not executed.
- **No live Paystack** call: initialize, verify, popup, webhook delivery, and the refund webhook payload field names (`transaction_reference`, `refund_reference`, `amount`, `currency`) are written to Paystack's documented shapes but unverified.
- **No live Google/YouTube**: OAuth consent, token exchange, revocation, `liveBroadcasts.list` behaviour for your broadcast type, real Super Chat events.
- **No browser/OBS test** of the React pages (render, Paystack popup, CSP). The CSP is shipped as *report-only* for this reason.
- **Cloudflare Pages SPA routing** was not run; it is configured per Cloudflare's documentation (no `404.html`, rule-free `_redirects`).
- **Per-IP rate limiting in your real network path** (which header carries the client IP) is unverified.
- No load/performance testing.
