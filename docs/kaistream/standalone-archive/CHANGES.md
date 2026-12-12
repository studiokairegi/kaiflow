# Change report

Baseline: the ZIP you supplied (3 migrations, 7 Edge Functions, React frontend). Each defect below was confirmed by reading
the original source before changing it. Nothing was deployed and no migration was run against any database.

## 1. Files

**Unchanged (reviewed, no defect requiring a change):** the three existing migrations (history preserved), `src/effects.js`,
`src/moderation.js`, `src/sounds.js`, `src/tts.js`, `src/StreamPlayer.jsx`, `src/styles.css`, `index.html`. Notes: the stream
id reaching `StreamPlayer` is regex-validated (`^[\w-]{11}$`) both in the page and, now, on the server; moderation/TTS operate on
sanitized plain text; effects/sounds/TTS are all still wired through the new overlay engine.

**New**
| File | Purpose |
|---|---|
| `supabase/migrations/20261110090000_hardening.sql` | Forward migration (section 4 below) |
| `supabase/config.toml` | Explicit `verify_jwt` for all 7 functions; sign-ups off (local stack) |
| `supabase/functions/_shared/{validate,crypto,cors,http,types,overlay,paystack,settle,handlers,store,youtube-handlers,poller}.ts` | Testable server logic split out of `lib.ts` |
| `src/overlayEngine.js`, `src/ConfirmStatus.jsx` | Overlay queue/poll engine; shared payment-status UI + retry |
| `tests/*` (6 files, 98 tests) | See `TEST_REPORT.md` |
| `scripts/scan-secrets.mjs` | Secret/`VITE_`-misuse scanner, wired into `npm run build` |
| `public/_headers`, `.gitignore`, `.node-version` | Security headers + no-store; ignores; Node 22 |
| `docs/*`, `README.md` (rewritten) | Documentation |

**Modified:** `supabase/functions/{donate,donation-confirm,paystack-webhook,overlay-feed,youtube,youtube-callback,youtube-poll}/index.ts` (now thin wiring),
`_shared/lib.ts` (Deno bindings only), `_shared/youtube.ts`, `src/{api,main,DonatePage,ThanksPage,OverlayPage,PanelPage,Dashboard}.js[x]`,
`package.json`, `vite.config.js`, `.env.example`, `public/_redirects`.

## 2. Bugs fixed (all verified in the original code)

### Payments
1. **Wildcard CORS fallback**: `Allow-Origin` was `APP_URL ?? '*'`. Now an allow-list (`APP_URL` + optional `ALLOWED_ORIGINS`), echoed only on match, `Vary: Origin`, fail-closed when unset; foreign browser origins get 403; preflight refused for them.
2. **Browser chose the creator**: `slug` was read from the query/body. The server now always uses `CREATOR_SLUG` (default `studiokairegi`); the slug is ignored (tested), the frontend no longer sends it, and a unique index permits only one creator row.
3. **Float money maths**: `Math.round(Number(amount) * 100)`. Replaced by integer parsing of a strict decimal string (≤2 dp, ≤9 digits); `1.005`, `1e3`, `NaN`, negatives etc. are rejected, never rounded. Currency support is an explicit table (KES, NGN, GHS, ZAR, USD, all ×100); anything else is refused.
4. **Min/max/suggested relationship unchecked**: now validated (`min>0`, `max>=min`); chips outside the range are not offered; a misconfigured creator returns 503 instead of charging.
5. **Paystack init response trusted**: now requires `https` + `paystack.com` host, the same reference, and an access code; a failed/malformed init marks the pending donation `failed`.
6. **Settlement ignored RPC errors** and returned `succeeded` even if `apply_donation_success` failed. Now every DB/RPC call throws on error; confirm returns 503 `{status:'pending'}` and the webhook returns 500 (retry). A success is only reported when the database says so.
7. **Reference/amount/currency check was outside the transaction and not recorded.** The compare now also happens inside a row-locked RPC (`settle_donation_success`); mismatches set `needs_review` with a note instead of vanishing.
8. **Failed/abandoned were never stored**, and `abandoned` was reported as `failed`. They are now recorded (`record_donation_outcome`), distinguished in the UI, never overwrite succeeded/refunded/needs_review rows, and a later successful payment can still settle them.
9. **Webhook treated any insert error as "duplicate"** (`if (dup) return 'duplicate'`) which would silently drop an event during a DB problem. Now a claim/complete/fail state machine: duplicate → 200, DB error → 500 (retryable), concurrent in-flight → 503, failed processing releases the claim, stale claims (5 min) can be retaken.
10. **Webhook body was not authoritative-checked**: `charge.success` now always re-verifies with Paystack; a webhook claiming a different amount is ignored (tested).
11. **Refunds**: only apply to a donation that actually `succeeded`, in the same currency; partial refunds accumulate in `refunded_minor` and no longer mark the donation fully refunded; duplicate refund events are no-ops; a refund can no longer overwrite a pending/failed donation.
12. **Abuse protection**: pending-count-by-email limiting replaced by DB-backed fixed-window limits per IP (10/10 min), per (IP,email) (5/10 min), per reference and per IP on confirm, hashed keys, fail-open on limiter outage. Per-(IP,email) means an attacker cannot lock a victim's email out.
13. **Confirmation copy claimed "You have not been charged"** (original `ThanksPage`/`DonatePage`). Removed; new pending state, "Check again" button, safe wording for failed/abandoned/needs-review.

### YouTube
14. **OAuth state had no replay protection or account binding** (`{creator, expiry}` only). Now `{creator, user, nonce, expiry}`, signed; the nonce is stored server-side and consumed atomically exactly once; the callback also checks the creator's *current* owner is the user who started the flow.
15. **Callback reported `connected` without checking the DB write**, accepted a missing channel, and didn't check scope. Now: errors → `error` and the fresh grant is revoked; no refresh token → `no_refresh_token`; wrong scope / no channel → rejected + revoked; reconnecting revokes the previous token.
16. **Disconnect**: revokes at Google first; reports honestly (`revoked` true/false, `invalid_token` treated as already revoked); local credentials are removed either way; dashboard tells you when revocation could not be confirmed.
17. **Quota day used UTC**; YouTube resets at midnight **Pacific**. Fixed (`America/Los_Angeles` date). Costs verified against Google's docs (list 5, broadcasts 1, invalid ≥1); usage is charged before each call; monitoring stops before exceeding `YOUTUBE_DAILY_QUOTA`; API `quotaExceeded` also stops it.
18. **Stream sessions could duplicate** (unguarded insert before the state save). Now atomic open-or-reuse RPC + partial unique index (pre-existing duplicate open sessions are closed by the migration).
19. **Lease** now has an owner token: claims are atomic (RPC), every state write is guarded by `lease_owner` (a lost lease aborts the cycle), release only releases your own lease.
20. **Page-token handling**: the token only advances after the page's events were stored *or parked*; if neither is possible the same page is re-fetched (dedup makes this safe). Found and fixed *during testing*: storage failures were not being counted toward the failure limit.
21. **Failed event inserts were dropped**: now parked in `youtube_ingest_failures` and retried at the start of the next cycle (attempt-capped, resolved on success).
22. **Error handling was uniform**: now classified (ended / quota / auth / rate / bad-request / permanent / transient) per Google's documented reasons. Permanent errors stop monitoring with an owner-visible message; transient errors back off (5→30 s), give up after 5 in a row per cycle and after 10 failed cycles; 401 refreshes once; a stale page token is reset once. `offlineAt` also ends monitoring.
23. **Only Super Chats/Stickers** are extracted (`superEvent`), with sanitized fields; ordinary chat/memberships return null (tested). Nothing is ever written to YouTube.

### Overlay / renderer
24. **Skip during the 600 ms gap broke the queue** (`showing` stays true in the gap, so `finish()` ran twice and its second gap timer reset state while the next alert was on screen → two alerts overlapped). Replaced by an explicit `idle/showing/gap` phase machine; regression test fails if the guard is weakened (verified).
25. **Leaks/hangs**: untracked 600/700 ms timers, a feed `fetch` with no timeout (a hung request froze the overlay forever), no abort on unmount, panel poll timer not cleared. All timers/requests are now tracked and cancelled on stop; 8 s request timeout; exponential backoff; stop on 401; one request at a time; bounded `seen`/queue.
26. **Unsanitized feed**: the feed returned raw payloads and the whole settings blob. It now returns an allow-list (`overlay.ts`) with clamped/validated values; hostile names/messages are stripped of control/bidi/zero-width characters and capped; accent/position are validated (no CSS injection).

### Frontend / config
27. `api.js` crashed on missing env; now shows a clear message. Requests have timeouts. `Dashboard` ignored load errors, showed an empty dashboard to non-owners and always claimed "check your email"; now shows "Not authorised", surfaces errors, and never reveals whether an address is the owner's.
28. `public/_redirects` contained a rule Cloudflare rejects as a loop; replaced with an explanatory comment (Pages already serves `index.html` for all paths when there is no `404.html`).

## 3. Security improvements (summary)
Server-side creator + money authority · verified, locked, idempotent settlement · webhook claim state machine · no wildcard CORS · layered rate limiting · one-time OAuth state bound to the owner · overlay allow-list feed · validated owner RPCs · least-privilege grants (below) · security headers (`_headers`) · build-time secret scanner · no secrets in any `VITE_` variable.

## 4. Database changes (`20261110090000_hardening.sql`)
- **Single creator:** unique index on `((true))`; amount/currency/suggested constraints (`NOT VALID`: enforced for new rows without rescanning).
- **Statuses:** adds `abandoned`, `needs_review`; columns `refunded_minor`, `review_note`.
- **New tables (service-role only, RLS on, no policies, no grants):** `rate_limits`, `oauth_states`, `youtube_ingest_failures`. **`webhook_events`** gains `claimed_at/processed_at/attempts/last_error` (old rows backfilled as processed). **`youtube_state`** gains `lease_owner`, `failure_count`.
- **New RPCs (service role):** `settle_donation_success`, `record_donation_outcome`, `flag_donation_review`, `settle_donation_refund`, `claim/complete/fail_webhook_event`, `rate_limit_hit`, `issue/consume_oauth_state`, `record_ingest_failure`, `open_stream_session`, `claim_youtube_lease`, `expire_pending_donations`. **Replaced (same signature):** `ingest_external_event` (type validation), `save_alert_style` (whitelist + clamping). **New owner RPC:** `save_goal`.
- **Privileges (important):** Supabase grants broad default table/function privileges to `anon`/`authenticated`; RLS was the only barrier, and the original `apply_donation_success`/`apply_donation_refund` had `EXECUTE` revoked only from `public, anon`, so with Supabase's default privileges a signed-in user could likely have called them directly and forged a paid donation. The migration revokes all default table/sequence/function privileges from `anon`/`authenticated`, then grants back only: column-limited `SELECT` on `creators` (no `overlay_token_hash`, no `owner_user_id`), `UPDATE(display_name, bio)`, `SELECT` on `donations`, `donation_events`, `stream_sessions`, `integrations`, and `EXECUTE` on 7 owner RPCs that each re-check `my_creator_id()`.
- **RLS:** the broad `creators` UPDATE is narrowed by column grants; `stream_sessions` owner policy is now SELECT-only (it was `FOR ALL`).
- **Search paths:** `pg_temp` appended to every security-definer function.
- **Not verified by execution:** see `TEST_REPORT.md` (no Postgres was available).

## 5. Dependency changes
`vite ^5 → ^8.1.3`, `@vitejs/plugin-react → ^6.0.3` (Vite 8 no longer bundles esbuild; both address the advisories reported against the 5.x line per the search results I could reach). React 18.3.1 and `@supabase/supabase-js` unchanged; **no new dependencies**. `engines.node >= 22.12`. I could not run `npm install`/`npm audit`/`vite build` (sandbox has no network), so *"0 vulnerabilities" is not claimed*: run them (DEPLOYMENT §0). I did not add ESLint: it could not be installed/verified offline and adds dev-dependency surface.

## 6. Behaviour changes to be aware of
- `VITE_CREATOR_SLUG` is now ignored (still harmless if set). Amount min/max/suggested are changed by SQL, not the dashboard.
- The dashboard goal is saved through `save_goal` (validated); alert style through the stricter `save_alert_style` (unknown keys are dropped, values clamped: duration 3–30 s etc.).
- Thanks/Donate pages show the new status wording and a "Check again" button.
- Overlay/panel feed JSON no longer includes unknown fields (`amount_micros` is not exposed) and adds `cursor`.
