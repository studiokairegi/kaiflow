# Kaistream

Kaistream is KairFlow's donations and stream-alerts module: a public donation page, Paystack checkout, live alerts and a goal/supporters panel for OBS, supporter chat, a YouTube live-chat bridge, push notifications and a Chrome extension. It sits in the app next to Payments and is **administrators only**.

It started as a standalone app. The standalone docs are archived in `standalone-archive/` and are **superseded** by this file.

## How it fits into KairFlow

| Concern | Where it lives |
| --- | --- |
| Owner dashboard | A workspace tab in the app (`src/kaistream/dashboard/`). Shown only when `settings.isAdmin` and the account is a Master user. Section URL: `/?kaistream=<section>`. |
| Public pages | `/kaistream` (donate), `/kaistream/l/<slug>`, `/kaistream/thanks`, `/kaistream/messages`, and the OBS sources `/kaistream/overlay/<token>` and `/kaistream/panel/<token>`. A separate lazy chunk: donors never download the app. |
| Database | Its **own schema, `kaistream`** (15 migrations, `20270119*_kaistream_*`). It shares no table, function or grant with the rest of KairFlow. |
| Edge Functions | `kaistream-donate`, `-donation-confirm`, `-overlay-feed`, `-youtube`, `-youtube-callback`, `-youtube-poll`, `-supporter-chat`, `-extension-api`, `-push-dispatch`. Shared code: `supabase/functions/_shared/kaistream/`. |
| Paystack | The **same account and key ring as Payments** (`PAYSTACK_MODE`, `PAYSTACK_LIVE_SECRET_KEY`, `PAYSTACK_TEST_SECRET_KEY`). Paystack allows one webhook URL per account, so there is no Kaistream webhook: the existing `paystack-webhook` hands `kd_<32 hex>` references to Kaistream after it has verified the signature (the same pattern as Finance V3's `KRL3-*`). |
| Push | KairFlow's own `/sw.js`, VAPID keys and push client. Kaistream keeps only its own subscription table (`kaistream.push_subscriptions`). |
| Chrome extension | `kaistream-extension/`, built by `scripts/kaistream/build-extension.mjs`. |

## One-time setup

1. **Apply the migrations** (`supabase db push`). They only create and touch the `kaistream` schema.
2. **Expose the schema.** `supabase/config.toml` now lists `kaistream` under `[api] schemas` (with `public` and `graphql_public`), which covers local development and `supabase config push`. A **hosted** project keeps its own setting, so either run `supabase config push` or add it by hand: Project Settings → Data API → **Exposed schemas** → `kaistream` → save. Without this every Kaistream call fails with "Invalid schema"; the dashboard says so instead of showing a mystery error.
3. **Secrets** (Edge Function secrets). Anything marked *shared* already exists for KairFlow; Kaistream reads `KAISTREAM_<NAME>` first and falls back to `<NAME>`, so you can override any of them for Kaistream alone.

   | Secret | Notes |
   | --- | --- |
   | `PAYSTACK_MODE`, `PAYSTACK_LIVE_SECRET_KEY` (`PAYSTACK_TEST_SECRET_KEY`) | *shared.* **With `PAYSTACK_MODE=live`, Kaistream donations are real payments.** There is no separate test mode for Kaistream. |
   | `APP_URL` | *shared.* Must be the exact origin that serves `/kaistream` (CORS and the Paystack callback `${APP_URL}/kaistream/thanks`). Use `KAISTREAM_APP_URL` only if donations are served from another origin. |
   | `CREATOR_SLUG` | **new.** Which creator the public endpoints serve. Defaults to `studiokairegi`. |
   | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | *shared* (only for the YouTube bridge). Add `https://<project>.supabase.co/functions/v1/kaistream-youtube-callback` to the OAuth client's redirect URIs and enable the YouTube Data API in that Google project. |
   | `YOUTUBE_STATE_SECRET` | **new**, 32+ random characters (signs the OAuth state). |
   | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | *shared.* |
   | `CRON_SECRET` | *shared* or `KAISTREAM_CRON_SECRET`. Authenticates the scheduled `kaistream-youtube-poll` and `kaistream-push-dispatch` calls. |
   | `EXTENSION_ORIGINS`, `ALLOWED_ORIGINS`, `TRUSTED_IP_HEADER`, `YOUTUBE_DAILY_QUOTA` | optional. |

4. **Deploy the functions:** the nine `kaistream-*` functions and the updated `paystack-webhook`. `supabase/config.toml` already marks the public ones `verify_jwt = false`; `kaistream-youtube` keeps JWT verification.
5. **Link the owner.** Sign in to KairFlow as an administrator (Master user), open the **Kaistream** tab and press **Link Kaistream to my account**. This calls `kaistream.claim_owner()`, which only an administrator can run and which never takes over an existing owner. To hand Kaistream to someone else, clear the owner in SQL: `update kaistream.creators set owner_user_id = null;`.
6. **OBS:** Overlays → copy the overlay URL (`/kaistream/overlay/<token>`) into a Browser Source; the panel URL works the same way.

## Donation amounts: USD presets, charged in KES

The donor page offers **$2, $5, $10, $25 and Custom** (any amount of $1 or more). The charge is always in **KES**; this follows the Payments invoice flow:

1. The donor picks a USD amount. The page asks the server for a **quote** (`POST kaistream-donate?action=quote`) and shows *"You will be charged Ksh 647.50 ($5), 1 USD = 129.50 KES, rate of 5 Dec 2026, held until 07:47"*. Nothing is created yet.
2. The rate comes from the same provider the invoice checkout uses (open.er-api.com, USD base), validated the same way, and stored in `kaistream.fx_snapshots`. **The database does the arithmetic**: `round(USD cents x KES per USD)`, half away from zero.
3. A snapshot older than **36 hours** is "no reliable rate": the quote **fails closed** (HTTP 503, `fx_unavailable`), the page shows the message and the Donate button stays disabled. A price is never guessed.
4. A quote is held **15 minutes** and can be spent **once**. Pressing Donate sends only the `quote_id`; the server charges that quote's KES amount. The browser sends no KES, rate or currency, and anything it adds is ignored. An expired or used quote returns 409 and the page shows the new price to confirm again; nothing was charged.
5. The creator's KES minimum and maximum (and a link's own limits) apply to the converted KES amount, both when the quote is made and again when it is spent. Fireworks unlock by the KES charged.
6. The donation row records what the donor was shown (`usd_minor`, `fx_rate`, `fx_quote_id`) next to the KES charged; the dashboard's donation details show it. Goals, overlays, fees and refunds stay in KES.

Notes: a donation link's own "suggested amounts" no longer drive the page (presets are fixed in USD); its minimum/maximum still apply. `FX_PROVIDER_URL` exists only so the integration run can point the function at a local stand-in; leave it unset in production.

## Security model (what is enforced where)

* **Hiding the tab is never the control.** The database decides: every owner RPC and RLS policy requires `kaistream.creators.owner_user_id = auth.uid()`, which only an administrator can set, once.
* `anon` has no `USAGE` on schema `kaistream`. Public pages reach data only through Edge Functions (service role) that validate, rate-limit and verify with Paystack server-side; nothing in a webhook or browser payload is trusted for money.
* **Rule for every new Kaistream function:** end the migration with `revoke execute on function ... from public, anon, authenticated;` and then add only the narrow grant needed. The standalone app relied on a database-wide default-privilege change to enforce this automatically; KairFlow deliberately does not take that change (it would alter every future function in every schema). `supabase/tests/kaistream/01_privileges.test.sql` classifies every function and fails if one is unaccounted for.
* The isolation test proves the migrations change **nothing outside `kaistream`**: every ACL, default ACL, policy and role setting elsewhere is identical before and after.

## Tests

| Command | What it covers |
| --- | --- |
| `npm test` | Unit and static suites, including `tests/kaistream/` (server logic, extension, UI logic, SQL/contract consistency, integration wiring). |
| `npm run test:kaistream-sql` | Needs Postgres + pgTAP and a role that may create databases: the **769-assertion pgTAP suite** (a plan that disagrees with the run fails it), the **isolation proof**, and the **rollback rehearsal** (down newest-first, up again, pgTAP again). |
| `npm run typecheck`, `npm run lint`, `npm run build` | The normal gates; Kaistream adds no type-check baseline entries. |

`supabase/tests/kaistream/01_privileges.test.sql` is generated: edit `scripts/kaistream/gen-privilege-test.mjs` and run it, do not hand-edit.

**Checked at runtime, outside `npm test`** (they need extra tools):

* `DENO_BIN=deno node scripts/kaistream/donate-runtime-check.mjs` runs the **real** `kaistream-donate` against a mock database and mock FX provider: the USD presets are served, the first quote refreshes the rate once (and later quotes do not hit the provider again), every database call targets schema `kaistream`, the browser cannot influence the price, and a provider outage with no stored rate fails closed.
* `DENO_BIN=deno node scripts/kaistream/webhook-runtime-check.mjs` runs the **real** `paystack-webhook` under Deno against a mock PostgREST and asserts that a bad signature gets 401 with no database access, that `kd_*` charge and refund events are handed to Kaistream in schema `kaistream` without touching a Payments table, and that every other reference still takes the original Payments path.
* All ten Edge Function entry points pass `deno check` against the real `@supabase/supabase-js` types.
* The donor page, the OBS overlay/panel and the embedded dashboard were rendered in headless Chromium (desktop, mobile, light and dark) with a mocked backend. That is how two layout defects were found and fixed (opaque OBS background, host-page strip around the card); both now have regression tests.

**Not run:** `scripts/kaistream/integration/run.mjs` (needs Docker and the Supabase CLI; updated for namespaced functions, the `kaistream` schema and the shared key ring, but not executed after the move), `kaistream-extension/e2e/e2e.mjs` (needs a real browser with the extension loaded), and anything against a real Supabase project, a real Paystack account or real Google/YouTube credentials.

## Differences from the standalone app

* No `/dashboard` and no magic-link sign-in: KairFlow's session is used.
* Tables and functions are in schema `kaistream` instead of `public`; functions are prefixed `kaistream-`.
* One Paystack configuration (KairFlow's); one `paystack-webhook`.
* One service worker and one Supabase client for the whole app.
* All Kaistream CSS is scoped under `.ks-root`; the dashboard defaults to a dark theme to match KairFlow.
* The YouTube status code `no_refresh_token` is now `no_offline_access` (KairFlow's bundle guard forbids that string in browser code).
* The `claim_owner` function and `13_admin_owner.test.sql` are new.
* Donation amounts are chosen in USD and converted by the server (see above); the standalone app took a KES amount from the browser.

## Removing Kaistream

Roll back with the files in `supabase/rollback/*_kaistream_*.rollback.sql` (newest first). To remove it entirely, including its data, roll back and then `drop schema kaistream cascade;`. Nothing else in KairFlow depends on it, apart from the `kd_*` branch in `paystack-webhook/index.ts` and the `kaistream` entries in `studio/access.js`, `settings/schema.js` and `App.jsx`.
