# Phase F: Testing and hardening

Everything below is based on what was actually run. Where something was not run, it says so.

## 0. Read this first

**Phase F is built, but its main tests have not been executed, because they need things this build environment does not have.** The environment still has no Postgres, no Docker, no Deno and no network. So:

| | Status |
|---|---|
| 721 database assertions in 12 pgTAP files (`supabase/tests/database/`) | **Executed in the Phase F audit** on PostgreSQL 16 with a minimal Supabase stand-in (roles, `auth.uid()`): 0 failures. (When Phase F was delivered it said 671 in 9 files, never run; running it found two broken test files and one real gap.) Not yet run on a real Supabase project: see `docs/AUDIT_PHASE_F.md`. |
| Live integration suite for the Edge Functions (`scripts/integration/run.mjs`) | **Written. Syntax-checked only. Never executed.** Needs `supabase start` and `supabase functions serve`. |
| Rollback rehearsal (`scripts/rehearse-rollbacks.sh`) | **Written. Bash syntax-checked only. Never executed.** |
| Static checks that need no database (contract, guards, accessibility lint, CSP, mock Paystack) | **Run. 436 tests pass in total (291 before Phase F).** |
| Manual QA (extension, push, OBS, YouTube, mobile), screen-reader pass, `npm install` / `audit` / `vite build`, enforcing the CSP | **Not done.** These need you, your accounts and real devices. Checklists are in sections 5 to 7. |

So Phase F has not yet proven the system correct. What it has done: turned "needs a database" from a vague worry into a runnable command, proved cheaply what can be proved without one, and found nothing wrong in that static layer (section 8). **The first run of the database suite is the real event.** Expect some failures, and read section 3.3 before assuming they are product bugs.

## 1. What was delivered

| Item | Where | Run here? |
|---|---|---|
| Static model of the schema, rebuilt from the migrations (73 functions, 20 tables, EXECUTE grants replayed in order) | `scripts/lib/sqlmodel.mjs` | yes |
| **Contract test:** every `rpc()` call in `src/`, the Edge Functions and the integration runner names a real function, uses real argument names, supplies every required argument and is executable by the role that calls it; every selected or updated column exists; the dashboard reads only granted `creators` columns; every table has RLS | `tests/schema-contract.test.js` (79 tests) | yes |
| Privilege matrix test **generated from the model**, so running it proves model equals reality | `scripts/gen-privilege-test.mjs` → `supabase/tests/database/01_privileges.test.sql` | generated here, **SQL not run** |
| 8 hand-written pgTAP files | `supabase/tests/database/02` to `09` | **SQL not run** |
| Static guards for the SQL suite (plan counts, referenced functions and tables exist, every function and table is exercised, SECURITY DEFINER hygiene, file generated from current migrations) | `tests/db-tests.test.js` (50 tests) | yes |
| Mock Paystack and request builders | `scripts/integration/mock-paystack.mjs`, `requests.mjs` | yes, against the real client and real handlers |
| Live integration suite (14 scenarios) | `scripts/integration/run.mjs` | **no** |
| Guarded Paystack base-URL override (needed to test payments offline) | `supabase/functions/_shared/paystack.ts`, `lib.ts` | yes (`tests/paystack-base.test.ts`) |
| Accessibility lint | `scripts/a11y-lint.mjs`, `tests/a11y-lint.test.js` | yes |
| CSP guards | `tests/csp.test.js` | yes |
| Rollback rehearsal | `scripts/rehearse-rollbacks.sh` | **no** |

### Product code changed (everything else is tests, scripts and docs)

1. `supabase/functions/_shared/paystack.ts` and `lib.ts`: the Paystack client accepts an optional base URL from the `PAYSTACK_API_BASE` environment variable, **honoured only for `localhost`, `127.0.0.1` or `host.docker.internal` over plain http with a port**. Any other value (including a typo or a hostile value) silently falls back to `https://api.paystack.co`, so the secret key can never be sent to a third party. Verified by unit tests including 13 hostile values and a mutation check (removing the guard fails the test). With the variable unset, behaviour is identical to before.
2. `src/StreamPlayer.jsx`: the click-to-dismiss backdrop got `aria-hidden="true"` (it duplicates the "Back to donating" button, as the dashboard's drawer scrim already did). No behaviour change.
3. `package.json` (new scripts only) and `.gitignore` (`supabase/functions/.env.integration`).

No migration was changed in Phase F itself. (A later round added migration `20261116090000_link_amounts_no_null.sql`: see `docs/FIXES_AFTER_AUDITS.md`.)

## 2. How to run it (staging or local; never production)

```bash
npm install && npm test                         # 436 tests, no database needed (these pass today)
npm run check:a11y                              # static accessibility lint

supabase start                                  # local stack, applies all migrations
npm run test:db                                 # = supabase test db: 12 files, 721 assertions

cp supabase/functions/.env.integration.example supabase/functions/.env.integration
supabase functions serve --env-file supabase/functions/.env.integration     # second terminal
eval "$(supabase status -o env | sed 's/^/export /')"                       # prints ANON_KEY, SERVICE_ROLE_KEY, ...
ANON_KEY=$ANON_KEY SERVICE_ROLE_KEY=$SERVICE_ROLE_KEY npm run test:integration

npm run rehearse:rollbacks                      # after a fresh `supabase db reset`
```

`supabase test db` runs against the **local** stack. To test the real staging project's database, use the same SQL files through `psql` against a disposable copy; they are written inside `begin; … rollback;`, so they leave nothing behind, but run them on staging only, not production.

## 3. The database suite

### 3.1 What each file proves

| File | Assertions | Question it answers |
|---|---|---|
| `01_privileges` (generated) | 144 | For every one of the 73 functions: can `anon` / `authenticated` / `service_role` execute it, exactly as the migrations say? Do clients have any table privilege beyond the five owner reads? Exactly which `creators` columns can the browser read and write? Does RLS cover every table? **Do tables and functions created after the hardening migration stay closed to clients?** (the assumption the whole privilege model rests on) |
| `02_rls_isolation` | 79 | As anonymous, as a signed-in non-owner and as the owner: who can read, write or call what. The owner cannot read tokens, cannot mark a payment successful by hand, cannot read webhook events or refresh tokens. A second creator row is impossible. Table constraints reject bad money, status, channel, slug and duplicate data. |
| `03_payments_webhooks` | 81 | Settlement (success, wrong amount, wrong currency, duplicate, late success after failure, refunded), failure and review recording, partial / full / over-large refunds, expiry of old pending donations, channel recording, the webhook claim state machine (claimed, in progress, duplicate, released after failure, stale takeover) and the rate limiter. |
| `04_youtube_ingest_aggregates` | 45 | One-time, expiring OAuth state; idempotent ingest that accepts only Super Chats / Stickers; parked failures that are retried; one open stream session per broadcast; the poller lease; goal and top-donor totals. |
| `05_owner_rpcs_dashboard` | 80 | Every validation branch of alert style, goal, profile and donation links; pause/skip survives a style save; the 50-link cap; **hand-computed dashboard totals** (gross, fees, refunds, supporters, channels, time-zone day buckets, ranges); the overlay token is stored only as SHA-256 and rotating replaces it. |
| `06_supporter_messaging` | 95 | Claim eligibility (paid and refunded yes; pending, failed, abandoned, under review no); one claim per donation; 3-device cap; supporter isolation; idempotent sends; blocked, closed and invalid messages; messages never reach `donation_events`; the creator inbox, literal `%` and `_` in search; blocking revokes sessions immediately. |
| `07_push_extension` | 75 | Push subscription validation and cap; each event is handed out once, retried only after a stale claim, never more than 3 times, never sent late; extension pairing codes (one-time, expiring, capped), device cap, polling that is at-least-once, acknowledgement capped at real events, **no email address ever in a poll or status response**, immediate revocation. |
| `08_kair_chat_overlay` | 52 | Feed filtering and paging; hide is idempotent and only for paid messages; **a hidden message's text never returns through replay or "Replay last"**; the four overlay status states; the message threshold setting. |
| `09_regression_redefined` | 20 | The seven wrapped owner functions behave exactly like their creator-scoped internals; volatility unchanged; every SECURITY DEFINER function pins `search_path` and is owned by `postgres`; after `save_alert_style('{}')` on a fresh database the 17 settings and the original defaults are exactly as before. |

### 3.2 Why you can trust the files more than "never executed" suggests

- Each plan count is verified (`plan(N)` equals the real number of assertions).
- Every function and table named in a test exists in the migrations (verified).
- Every function and table is exercised by at least one test (verified; only the two pure helpers `_clamp_num` and `_bool_setting` are exercised only indirectly, through every `save_*` call).
- File 01 is generated, not written, and a test fails if it is out of date.
- Six deliberate breakages of these guards were all caught (final definer loses `pg_temp`; extra assertion without plan update; call to a non-existent function; a grant added without regenerating; a new function nobody tests; `set role` instead of `set local role`).
- During review I found and fixed **two mistakes of my own** that would have produced false failures: owner-role assertions that read tables the owner is correctly denied, and a placeholder left from a rewrite. That is the kind of error execution will find more of.

### 3.3 If a test fails: product bug or test bug?

The tests were written from reading the SQL, not from watching it run. For each failure, read the function in the migration and decide. The most likely test-side causes, in order:

1. `insert into auth.users (instance_id, id, aud, role, email)`: a newer Supabase Auth schema may require another NOT NULL column. Add it to the fixture block (appears in files 02 and 05 to 09).
2. pgTAP calls after `set local role authenticated`: the Supabase docs show this working; if the temp table `__tcache__` is not accessible, run the assertion as the migration role and only the call under test as the client role.
3. `01_privileges`, the function and table count assertions fail if the target database holds anything in `public` that the migrations do not define (for example objects from an extension or a Dashboard click). That is the test working as intended; decide whether the extra object is acceptable.
4. A PostgREST detail in the integration suite (void functions return 204 or 200; hidden functions return 404 instead of 403 or 401). The suite accepts the known variants.
5. Time: inside a transaction `now()` is constant, so the tests move timestamps by updating rows; any assertion that depends on a real elapsed second is a test bug.

**A failure in these is a likely product finding and should not be "fixed" in the test:** the "created after hardening are closed to clients" probe in file 01 (it means default privileges for the migration role are not what the model assumes), any dashboard total that differs from the hand-computed figure in file 05, any message appearing in `donation_events`, any email in a poll response, a hidden message's text returning.

## 4. Integration suite (Edge Function wiring)

Scenarios, in order, sharing state: donate GET and POST (profile has no secrets, origin allow-list, validation, a pending row and a Paystack call carrying the secret key, a Paystack outage gives 502 and a failed row); confirm (an abandoned payment is not settled, a verified one is, repeating is harmless, one overlay event); webhook (signature mandatory, one settlement, duplicate delivery, foreign references ignored, **amount mismatch parks the donation with no alert**, **a Paystack outage releases the claim and the retry then succeeds**, partial then full refund); owner session (dashboard works, owner cannot read webhook events or call settlement); overlay feed (token is the credential, no email, **hide then replay delivers the alert without its text**, panel view, heartbeat and delivery recorded); supporter chat (claim rules, one session per donation, idempotent send, round trip to the owner inbox and back, never on the overlay); extension API (pairing, foreign origin refused, at-least-once polling, no email, logout); cron and owner-only functions refuse callers without their credential; the rate limiter eventually answers 429.

Refuses to run against a non-local `SUPABASE_URL`. Paystack is replaced by `mock-paystack.mjs`, which can script a wrong amount, an abandoned payment or an HTTP 500. The mock was verified against the real Paystack client; the requests the runner builds were verified against the real handlers.

**Not verified:** that the Edge runtime inside Docker can reach `host.docker.internal:4010`. On Linux Docker this host name may not resolve; if it does not, set `PAYSTACK_API_BASE` to the host's docker bridge address (still honoured only if it is `localhost`, `127.0.0.1` or `host.docker.internal`, so use `host.docker.internal` with `--add-host` or run the mock on the Docker network and extend the allow-list in `resolvePaystackBase` deliberately).

**Still needs your real Paystack test account** (the mock cannot answer these): the real refund webhook field names (the handler accepts several spellings; confirm which one Paystack sends), real checkout in a browser, real signature on a real webhook.

## 5. Manual QA checklist (only you can do these)

Tick each against the staging site, with the browser console open.

**Payments (Paystack test mode)**
- [ ] Donate with a test card; you land on `/thanks`, it says succeeded, an overlay alert appears.
- [ ] Close the tab before returning from Paystack; the webhook alone settles it.
- [ ] Re-send the same webhook from the Paystack dashboard; nothing doubles.
- [ ] Refund in Paystack; the dashboard shows refunded. **Record the exact refund payload field names** and compare with `refundProcessed()` in `scripts/integration/requests.mjs`.
- [ ] Abandon a payment; after the expiry job it shows abandoned, never succeeded.
- [ ] Console: zero CSP report-only violations during all of the above (see section 7).

**Overlay and OBS**
- [ ] Browser source shows alerts, plays sound, TTS behaves (availability inside OBS varies).
- [ ] Hide a message in Kair Chat, then Replay: alert shows, text does not.
- [ ] Pause / Skip work; style save while paused keeps it paused.
- [ ] The four status states change as you generate the link, connect OBS, and receive an event.

**Chrome extension (desktop Chrome 120+)**
- [ ] Load unpacked, set `EXTENSION_ORIGINS` to its real id, pair with the dashboard code, receive a notification for a supporter message within about 30 s and for a donation.
- [ ] Notifications suppressed while the dashboard tab is focused; acknowledged ones do not repeat; revoke the device in the dashboard and the next poll signs it out.
- [ ] If you enable browser push as well, confirm you accept duplicate alerts (known).

**Push** (after generating VAPID keys): subscribe, send a supporter message, receive the push, click it and land on the dashboard; unsubscribe; previews off.

**YouTube**: connect OAuth, start a stream, send a real Super Chat; it appears once, no duplicate after the poller runs twice; the quota meter moves; disconnect and reconnect.

**Mobile**: donate page, `/l/<slug>`, `/thanks`, `/messages`, the dashboard drawer on a phone width, the extension is desktop-only.

## 6. Accessibility

**Automated, run here:** `scripts/a11y-lint.mjs` checks images without alt, clickable non-interactive elements, anchors used as buttons, positive tabindex, unlabeled inputs, icon-only buttons without a name, removed focus outlines, `<html lang>`, the viewport tag and pinch-zoom. Each rule is proven to fire on a bad sample and stay quiet on a good one. Result on the shipped front end: **0 findings** after the one fix in section 1 and after discarding the linter's own false positives (a "button without type" rule was dropped because it could not tell a form's submit button from a stray button).

**Added after the Phase A audit:** `npm run check:browser` runs 137 assertions in a real Chromium (Tab order, focus return, inert page behind the drawer, accessible names, rendered contrast, forced colours, overlay transparency, and the real `DashboardApp`, Overview, Donations and Links sections and public link page against a stubbed client or local server). See `docs/AUDIT_PHASE_A.md` and `docs/AUDIT_PHASE_B.md`, section 6 of each.

**Not done, needs a person:** a screen-reader pass (NVDA + Firefox or Chrome, VoiceOver on iOS) and a keyboard-only pass.

- [ ] Tab through `/`, `/l/<slug>`, `/thanks`, `/messages`, every dashboard section: focus order follows the visual order and the focus ring is visible everywhere.
- [ ] Donation form: each field is announced with its label; errors are announced (`role="alert"`) without moving focus away.
- [ ] Dashboard: the skip link works; the drawer closes with Escape and returns focus to its button; section changes move focus to the main area and the new heading is announced.
- [ ] Messages: new messages are announced politely; the unread badge has a text equivalent.
- [ ] Charts have a text summary (they have an `aria-label`; confirm it is useful read aloud).
- [ ] Contrast of muted text and the accent on both light and dark themes (a tool such as the browser's contrast checker; the lint cannot judge this).
- [ ] Zoom to 200% and 400%: nothing is cut off.
- Two gaps recorded earlier are now fixed and covered by checks: the extension tab strip's keyboard navigation and the live-stream player's Escape (see `docs/FIXES_AFTER_AUDITS.md`).

## 7. Production build and the CSP

**Build (never run here: no network):**
1. `npm install`, commit `package-lock.json` (there is none today).
2. `npm audit`. Vite 8 and plugin-react 6 were chosen from advisories found by search and are unverified.
3. `npm run build` (runs the secret scan, then `vite build`). Open the preview and check `/`, `/dashboard`, `/overlay/<token>` load.
4. Cloudflare Pages: Node 22, the three `VITE_` variables, no secret in any `VITE_` variable.

**CSP.** Shipped report-only. Static findings from this pass (`tests/csp.test.js`): no inline script, no `eval`, no inline event attributes; audio is WebAudio (no `media-src` needed); the only worker is the same-origin `sw.js`; every external host in the front end is covered by the policy or is navigation only (the `youtube.com` link). Things that need your attention before enforcing:
- **The policy has no `report-uri` / `report-to`.** Report-only currently collects nothing except what shows in a browser console, so "test a real payment, then enforce" means doing the section 5 payment checklist with the console open and reading it. If you want real data, add a reporting endpoint first.
- `connect-src` allows `https://*.supabase.co`. If the production Supabase URL is a custom domain, add it, or Supabase calls will fail the moment you enforce.
- `frame-ancestors 'none'` can be added when enforcing (`X-Frame-Options: DENY` already covers older browsers). Do not rely on it in a `<meta>` tag.
- To enforce: rename `Content-Security-Policy-Report-Only` to `Content-Security-Policy` in `public/_headers`, then update the last test in `tests/csp.test.js` in the same commit (it fails on purpose so that flipping is a deliberate edit). Keep a one-line rollback: rename it back and redeploy.

## 8. Findings log

**Nothing wrong was found by the static layer.** The contract test, the grant replay and the guards all passed on the first run against Phase D's code. That is a real but limited result: it shows names, argument lists, grants and column names line up. It says nothing about whether the SQL executes or behaves correctly. Do not read "0 findings" as "correct".

Observations worth knowing (none changed, none a confirmed bug):
1. **Email normalisation.** `claim_conversation` normalises with `lower(btrim(email))`; the donation-history match uses `lower(email)` without `btrim`. Unreachable today: the donate function's validator rejects whitespace in emails. Harmless; fix only if another input path is ever added.
2. **`settle_donation_success` can move `needs_review` to `succeeded`** if called directly with matching figures. The TypeScript layer never does (it returns early for `needs_review`), so a manual review decision cannot be undone by a late webhook. Decide whether the database should enforce this too.
3. **Rate limits count invalid attempts.** The donate limiter (10 per 10 minutes per address) is charged before the body is validated, so a donor who mistypes several times is throttled. It is a design choice; the integration suite resets the limiter between scenarios because of it.
4. **The hardening migration has no down script**, by design (recovery is the step-0 backup). The rehearsal script covers the other five and says so.
5. **`select *` on `creators` fails for the browser** (column grants only). The app already names its columns; a test now fails if it ever does not.
6. **CSP has no reporting endpoint** (section 7).

## 9. Test count progression

98, 103, 124, 157, 189, 271, 291, **436** (at the end of Phase F; 464, 494, 499 and **524** after the audit rounds). The 145 new tests this phase are all static (contract 79, SQL-suite guards 50, Paystack override 4, request builders and mock 4, accessibility lint 3, CSP 5). The 653 database assertions are separate and not counted here because they have not run.

Mutation checks this phase (each: break the code, confirm a test fails, restore): 8 on the contract test, 1 on the runner's argument check, 6 on the SQL-suite guards, 1 on the Paystack guard.

## 10. What remains

1. **Run it** (section 2). Triage failures with section 3.3. This is the single most valuable next step, and it needs about half an hour on a machine with Docker.
2. Section 5 manual QA with a real Paystack test account, real OBS, real Chrome and a real stream.
3. Section 6 screen-reader and keyboard pass.
4. Section 7: lockfile, audit, build; add CSP reporting; enforce.
5. Open decisions carried over: Live Gifting definition, emailed claim links, approve-before-show moderation, message retention, browser push vs extension (or both), Chrome Web Store publishing.

## 11. Recommended order

1. `supabase start`, `npm run test:db`. Fix test bugs, investigate product findings.
2. `npm run test:integration`.
3. `npm run rehearse:rollbacks`.
4. Apply migrations to the **staging** Supabase project (DEPLOYMENT.md), rerun `test:db` against a copy of it.
5. Section 5 checklist on staging; then section 6; then section 7; then production.
6. Still unconfirmed from earlier phases: which migrations are already live (the hardening migration was never confirmed deployed), and the KairFlow `sk_` strings (rotate if there is any chance they were real).
