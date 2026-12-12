# Deployment guide

Nothing in this repository deploys itself, and nothing here was run against a live Supabase project. Follow these steps
yourself, **in this order** (database → secrets → functions → third-party settings → frontend). Do a staging pass with
Paystack **test** keys first if you can.

Placeholders: `<ref>` = your Supabase project ref, `<uuid>` = the owner's auth user id.

## 0. Before you start
1. **Back up the database** (Dashboard → Database → Backups, or `supabase db dump -f backup.sql`).
2. Tools: Node ≥ 22.12, `npm`, the [Supabase CLI](https://supabase.com/docs/guides/cli), `openssl`.
3. On your machine, in the project folder:
   ```bash
   npm install            # generates package-lock.json: commit it
   npm test               # expect: all pass (see docs/PHASE_D.md for the count)
   npm run build          # secret scan + vite build
   npm audit              # expect 0 vulnerabilities; investigate anything reported (do NOT run `npm audit fix --force`)
   ```
   (`npm install`, `build` and `audit` could not be run in the sandbox that prepared this code: see `docs/TEST_REPORT.md`.)

## 1. Database migrations
The original three migrations are unchanged; one new forward migration (`20261110090000_hardening.sql`) is added.

1. **Pre-check** in the SQL editor: `select count(*) from public.creators;` must return **1**. (The migration adds a unique index that allows only one creator row and will fail loudly otherwise; that is intentional.)
2. **Read the migration** (it revokes default Supabase privileges from `anon`/`authenticated`, so it is worth reading once).
3. Apply:
   ```bash
   supabase login
   supabase link --project-ref <ref>
   supabase db push          # shows the pending migration list first; review it, then confirm
   ```
4. Verify (SQL editor):
   ```sql
   -- should return no rows: nothing in public may be readable/writable by anon
   select table_name, privilege_type from information_schema.role_table_grants
    where table_schema='public' and grantee='anon';
   -- authenticated may only SELECT (creators: limited columns; display_name/bio UPDATE)
   select table_name, privilege_type from information_schema.role_table_grants
    where table_schema='public' and grantee='authenticated' order by 1,2;
   -- the settlement RPCs must not be executable by authenticated/anon
   select p.proname, has_function_privilege('authenticated', p.oid, 'execute') as authed, has_function_privilege('anon', p.oid, 'execute') as anon
     from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' order by 1;
   ```
   Expected `authed = true` only for: `my_creator_id, rotate_overlay_token, send_test_alert, set_overlay_control, replay_last_alert, save_alert_style, save_goal`; `anon` = false for all.
5. Old deployed functions keep working during the rollout (the old RPCs still exist for the service role).

## 1b. Phase B migration (donation links, payment channel, dashboard numbers)
Apply **after** §1 (it depends on the hardening migration). It only adds objects; the rollback script `supabase/rollback/20261111090000_dashboard_phase_b.down.sql` removes them.
```bash
supabase db push        # shows 20261111090000_dashboard_phase_b.sql as pending; review it, then confirm
```
Verify in the SQL editor (as the postgres role):
```sql
-- new RPCs are executable by authenticated and NOT by anon
select p.proname, has_function_privilege('authenticated', p.oid, 'execute') authed, has_function_privilege('anon', p.oid, 'execute') anon
  from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname='public' and p.proname in ('save_donation_link','save_profile','dashboard_overview','dashboard_links','record_donation_channel');
-- expected: authed = true for all but record_donation_channel; anon = false for all
select count(*) from public.donation_links;                     -- 0
select count(*) filter (where link_id is not null or channel is not null) from public.donations;  -- 0: existing rows untouched
```
Then deploy the updated functions (`donate`, `donation-confirm`, `paystack-webhook`) **after** the migration, and test in Paystack **test mode**: pay on the default page, create a link in the dashboard, pay through `/l/<slug>`, and check `select status, channel, link_id from donations order by created_at desc limit 5;`.
After deploying, compare the Overview totals for a period with Paystack's own dashboard for the same period.

## 1c. Supporter Messages migration (Phase C)
Apply after §1 and §1b. It adds tables and functions only; rollback: `supabase/rollback/20261112090000_supporter_messages.down.sql` (deletes messaging data).
```bash
supabase db push        # review 20261112090000_supporter_messages.sql as pending, then confirm
supabase functions deploy supporter-chat
```
Verify in the SQL editor:
```sql
-- none of the six new tables may be readable/writable by anon or authenticated (expect 0 rows)
select grantee, table_name, privilege_type from information_schema.role_table_grants
 where table_schema='public' and grantee in ('anon','authenticated')
   and table_name in ('supporters','conversations','messages','conversation_claims','supporter_sessions','notification_events');
-- supporter functions: service role only; creator functions: authenticated only
select p.proname, has_function_privilege('anon', p.oid,'execute') anon, has_function_privilege('authenticated', p.oid,'execute') authed
  from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname='public' and (p.proname like 'supporter\_%' or p.proname like 'creator\_%' or p.proname='claim_conversation') order by 1;
-- expected: anon = false everywhere; authed = false for supporter_* and claim_conversation, true for creator_*
```
**Staging test (Paystack test mode):** (1) pay a test donation; (2) on the confirmation page press "Message the creator" and send a message at `/messages`; (3) in the dashboard, Supporter Messages should show it with an unread badge; reply; (4) the reply appears on the supporter's page within a few seconds; (5) a *pending/failed* donation must NOT show the button, and calling the function directly with its reference must return 403; (6) reuse the same reference in a private window: 409; (7) block the supporter: their page must stop working immediately; (8) check `select count(*) from notification_events;` equals the number of supporter messages (no duplicates, even after retrying a send).

## 1d. Browser push notifications (Phase C2)
Apply after §1c. Push does nothing until the VAPID keys are set, and nothing breaks while they are not.
1. **Generate the key pair yourself** (keep the private key out of the repo and out of chat): `npx web-push generate-vapid-keys`.
2. **Server secrets:** `supabase secrets set VAPID_PUBLIC_KEY='…' VAPID_PRIVATE_KEY='…' VAPID_SUBJECT='mailto:you@yourdomain.com'` (`CRON_SECRET` from §3 is reused).
3. **Cloudflare Pages:** add the build variable `VITE_VAPID_PUBLIC_KEY` = the same **public** key, then redeploy the frontend. Never put the private key in a `VITE_` variable (the build scanner will fail if it finds `VAPID_PRIVATE_KEY` in frontend code).
4. **Migration and functions:**
   ```bash
   supabase db push                               # review 20261113090000_push_notifications.sql, then confirm
   supabase functions deploy push-dispatch
supabase functions deploy extension-api
   supabase functions deploy supporter-chat       # redeploy: it now nudges push-dispatch after a new message
   ```
5. **Optional retry job** (pending events < 10 minutes old, up to 3 attempts), in the SQL editor:
   ```sql
   select cron.schedule('push-dispatch', '* * * * *', $$
     select net.http_post(url := 'https://<ref>.supabase.co/functions/v1/push-dispatch',
                          headers := jsonb_build_object('x-cron-secret', '<same CRON_SECRET>')) $$);
   ```
6. **Verify (SQL):**
   ```sql
   select count(*) from information_schema.role_table_grants where table_schema='public' and table_name='push_subscriptions' and grantee in ('anon','authenticated');  -- 0
   select p.proname, has_function_privilege('authenticated', p.oid,'execute') authed, has_function_privilege('anon', p.oid,'execute') anon
     from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname in ('save_push_subscription','delete_push_subscription','creator_push_status','save_notify_prefs','claim_push_events','finish_push_event','record_push_result') order by 1;
   -- expected: anon = false everywhere; authed = true only for the first four
   ```
7. **Staging test:** (1) Settings → Notifications → Enable on this device (allow the browser prompt); (2) with the dashboard tab in the background, send a message from a supporter page: a desktop alert appears and clicking it opens that conversation; (3) with the dashboard focused, send another: no desktop alert, but the sidebar badge and tab title update; (4) retry the same send: no extra alert; (5) turn "Show preview" off: the next alert shows only "<name> sent you a message"; (6) Disable: no further alerts; (7) check `select id, push_state, push_attempts from notification_events order by id desc limit 5;` (each message = one event, state `sent`), and `select count(*) from push_subscriptions;`. Call the function with a wrong secret: expect 403.

## 1e. Chrome extension (Phase E)
Apply after §1d. **This migration redefines seven existing owner functions** (the inbox and Overview ones) as thin wrappers around creator-id-scoped internals with identical bodies; it is covered by static equivalence tests, but it has never been executed, so test the dashboard right after applying it.
1. **Migration and function:**
   ```bash
   supabase db push                               # review 20261114090000_chrome_extension.sql, then confirm
   supabase functions deploy extension-api
   ```
2. **Regression check, immediately after the migration** (the dashboard must behave exactly as before): open Overview (figures load), Supporter Messages (list loads, open a conversation, send a reply), Donation Links (list loads). If any of these error, apply `supabase/rollback/20261114090000_chrome_extension.down.sql` and report it.
3. **Verify (SQL):**
   ```sql
   select count(*) from information_schema.role_table_grants where table_schema='public' and table_name in ('extension_devices','extension_pairings') and grantee in ('anon','authenticated');  -- 0
   select p.proname, has_function_privilege('anon', p.oid,'execute') anon, has_function_privilege('authenticated', p.oid,'execute') authed
     from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and (p.proname like 'ext\_%' or p.proname like '\_creator\_%' or p.proname like '\_dashboard\_%' or p.proname in ('create_extension_pairing','list_extension_devices','revoke_extension_device')) order by 1;
   -- expected: anon = false everywhere; authed = true ONLY for create_extension_pairing, list_extension_devices, revoke_extension_device
   ```
4. **Build and load the extension** (see `extension/README.md`):
   ```bash
   EXT_APP_URL=https://donations.studiokairegi.com EXT_API_URL=https://<ref>.supabase.co/functions/v1 npm run build:extension
   ```
   Chrome → `chrome://extensions` → Developer mode → Load unpacked → `extension/dist`. Copy the extension ID.
5. **Allow that extension on the server:** `supabase secrets set EXTENSION_ORIGINS=chrome-extension://<the id>` (the function refuses the extension until this is set).
6. **Pair:** dashboard → Settings → Chrome extension → Generate pairing code → type it into the extension popup within 10 minutes. The code works once.
7. **Staging test:** (a) overview numbers match the dashboard Overview for today / 7 days; (b) send a supporter message: within ~30 s a desktop notification appears and the badge shows the count; clicking it opens that conversation in the dashboard; (c) the same message does not alert twice; (d) with the dashboard as the focused tab, no desktop alert appears but the badge updates; (e) reply from the popup: it appears in the dashboard and on the supporter's page; (f) a Paystack test-mode payment produces one "New donation" alert; (g) in the dashboard revoke the device: the extension shows the pairing screen at its next refresh; (h) `select count(*) from extension_devices where revoked_at is null;` matches what you expect; (i) if you also enabled browser push, decide which one you want (do not run both).

## 1f. Kair Chat, overlay status and YouTube diagnostics (Phase D)
Apply after §1e. **This migration redefines two existing functions** (`replay_last_alert`, `save_alert_style`) and adds `donation_events.hidden_at` and `creators.overlay_last_event_at`.
1. **Order matters:** apply the migration FIRST, then deploy the functions. The new `overlay-feed` selects the new column (it errors if the migration is missing), and the old `overlay-feed` ignores hidden messages (so "Hide" would not work until the new one is live).
   ```bash
   supabase db push                               # review 20261115090000_kair_chat.sql, then confirm
   supabase functions deploy overlay-feed
   supabase functions deploy youtube              # the status response now includes diagnostics
   ```
2. **Regression check right after:** Stream Overlays → change and **save** the alert style (it must save), **Send test alert** (it must reach OBS), **Replay last**; open Kair Chat (it must load). If saving the style fails, apply `supabase/rollback/20261115090000_kair_chat.down.sql` and report it.
3. **Verify (SQL):**
   ```sql
   select p.proname, has_function_privilege('anon', p.oid,'execute') anon, has_function_privilege('authenticated', p.oid,'execute') authed
     from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname in ('kair_chat_feed','kair_chat_set_hidden','replay_event','overlay_status','touch_overlay_event') order by 1;
   -- expected: anon = false everywhere; authed = true except touch_overlay_event
   ```
4. **Staging test (real OBS):** (a) Overlay status shows the four states correctly: link generated, source connected, and "receiving events" only after a test alert; (b) make a paid test donation with a message: it appears in Kair Chat and on stream; (c) **Hide** it, then **Replay on stream**: the alert shows with the amount but **no message text and no read-aloud of it**; (d) **Show text on stream** and replay: the text returns; (e) set "Show donor messages from" above a donation's amount: its text is withheld on stream and Kair Chat says why; (f) a YouTube Super Chat is unaffected by the minimum; (g) YouTube → Diagnostics shows last check and quota.

## 2. Supabase Auth: owner account, no public sign-up
1. Dashboard → **Authentication → Sign In / Providers** (or *Settings*): turn **OFF "Allow new users to sign up"**. (`supabase/config.toml` sets this for the local stack only.)
2. Dashboard → **Authentication → URL Configuration**: Site URL `https://donations.studiokairegi.com`; add Redirect URL `https://donations.studiokairegi.com/dashboard`.
3. Dashboard → **Authentication → Users → Add user → Create new user**: the owner's email, tick *Auto Confirm User*. Copy the user's UUID.
4. Link the owner to the creator (SQL editor):
   ```sql
   update public.creators set owner_user_id = '<uuid>' where slug = 'studiokairegi';
   ```
5. Recommended: configure a custom SMTP provider (Authentication → SMTP) so sign-in emails are reliable; the built-in sender is rate-limited.

## 3. Edge Function secrets
Generate the two random secrets, then set everything (avoid pasting real values into shared terminals/history):
```bash
supabase secrets set \
  PAYSTACK_SECRET_KEY='sk_live_...' \
  APP_URL='https://donations.studiokairegi.com' \
  GOOGLE_CLIENT_ID='...' \
  GOOGLE_CLIENT_SECRET='...' \
  YOUTUBE_STATE_SECRET="$(openssl rand -hex 32)" \
  CRON_SECRET="$(openssl rand -hex 32)"
# optional:
#   CREATOR_SLUG (default studiokairegi) · YOUTUBE_DAILY_QUOTA (default 10000)
#   ALLOWED_ORIGINS=http://localhost:5173   <- local development ONLY; leave unset in production
supabase secrets list
```
`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are provided to functions automatically. **Never** put any of these in a `VITE_` variable. `APP_URL` must be the exact public origin (https, no path): it drives CORS and Paystack's callback URL, and functions refuse browsers from any other origin.

## 4. Deploy the Edge Functions
`supabase/config.toml` carries the `verify_jwt` settings, so no `--no-verify-jwt` flags are needed:
```bash
supabase functions deploy donate
supabase functions deploy donation-confirm
supabase functions deploy paystack-webhook
supabase functions deploy overlay-feed
supabase functions deploy youtube
supabase functions deploy youtube-callback
supabase functions deploy youtube-poll
supabase functions deploy extension-api
supabase functions deploy push-dispatch
supabase functions deploy supporter-chat
```
Expected access (`supporter-chat`, `push-dispatch` and `extension-api` are also `verify_jwt=false`, each with its own credential: session secret, `x-cron-secret`, device key): `donate`, `donation-confirm`, `paystack-webhook`, `overlay-feed`, `youtube-callback`, `youtube-poll` → `verify_jwt=false` (each authenticates itself); `youtube` → `verify_jwt=true`. Confirm in Dashboard → Edge Functions.

## 5. Paystack
1. Dashboard → **Settings → API Keys & Webhooks**. Set the **Webhook URL** (test and live are separate fields) to
   `https://<ref>.supabase.co/functions/v1/paystack-webhook`. No callback URL is needed (the app sends it per transaction).
2. Confirm your account can charge **KES** and your preferred channels (card, M-Pesa, …).
3. Test with **test keys** first: donate → pay with a Paystack test method → the thank-you page should show *Thank you*; check in SQL: `select status from donations order by created_at desc limit 5;` and `select event_key, processed_at, attempts from webhook_events order by received_at desc limit 5;`. Then repeat the webhook delivery from the Paystack dashboard (Transactions → the payment → resend webhook) and confirm the donation is **not** duplicated.
4. Switch `PAYSTACK_SECRET_KEY` to the live key and re-run `supabase secrets set`; the function picks it up on the next invocation.
5. Refund test (test mode): refund a test payment from Paystack; the donation should become `refunded` (full) or keep `succeeded` with `refunded_minor` increased (partial). The refund webhook field names used (`transaction_reference`, `refund_reference`, `amount`, `currency`) should be confirmed with this test.

## 6. Google OAuth (optional YouTube integration)
1. [Google Cloud Console](https://console.cloud.google.com/) → create/select a project → **APIs & Services → Library → enable "YouTube Data API v3"**.
2. **OAuth consent screen**: user type External; app name/support email; add scope `https://www.googleapis.com/auth/youtube.readonly`; add the owner's Google account under *Test users*.
   - While the app is in **Testing**, Google expires refresh tokens after about 7 days; for permanent use, **Publish** the app (a sensitive scope may show an "unverified app" warning until Google verification; check Google's current rules for your situation).
3. **Credentials → Create credentials → OAuth client ID → Web application**. Authorized redirect URI (exact, no trailing slash):
   `https://<ref>.supabase.co/functions/v1/youtube-callback`
4. Copy the client ID/secret into the secrets from step 3, and redeploy nothing (secrets apply at invocation).
5. Dashboard → YouTube → **Connect** → approve. You should return to `/dashboard?youtube=connected`. Any other result is explained on the page (`denied`, `error`, `no_refresh_token`, `no_channel`).
6. Quota: default 10,000 units/day, resets at midnight Pacific Time. Request an increase from Google if you stream longer than ~3–5 hours a day with monitoring on.

## 7. Schedule the poller (pg_cron + pg_net)
Enable the `pg_cron` and `pg_net` extensions (Database → Extensions), then in the SQL editor (use your real values):
```sql
select cron.schedule('youtube-poll', '* * * * *', $$
  select net.http_post(
    url := 'https://<ref>.supabase.co/functions/v1/youtube-poll',
    headers := jsonb_build_object('x-cron-secret', '<same CRON_SECRET>')
  ) $$);
```
The poller only does work while monitoring is switched on. Optional housekeeping (marks unpaid pending donations older than 48 h as `abandoned`; a late payment can still settle them):
```sql
select cron.schedule('expire-pending-donations', '17 * * * *', $$ select public.expire_pending_donations(48) $$);
```

## 8. Cloudflare Pages (frontend)
1. Cloudflare dashboard → **Workers & Pages → Create → Pages → Connect to Git** (or direct upload of the built `dist/`).
2. Build settings: **Framework preset** None/Vite · **Build command** `npm run build` · **Build output directory** `dist` · Root directory: the project root.
3. **Environment variables** (Production *and* Preview): `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` (public anon key), `NODE_VERSION=22`. Add nothing else; in particular no secrets.
4. Do **not** add a `404.html`: without one, Pages serves `index.html` for every path (SPA mode), which is what makes `/thanks`, `/dashboard`, `/overlay/<token>` and `/panel/<token>` work on refresh. `public/_redirects` is deliberately rule-free (a `/* /index.html 200` rule is rejected by Cloudflare as a loop). `public/_headers` adds security headers, `no-store` for overlay/panel/dashboard, and a CSP in **report-only** mode (see MANUAL_CONFIGURATION).
5. Deploy, then check the five routes load directly in a fresh tab.

## 9. Custom domain `donations.studiokairegi.com`
1. Pages project → **Custom domains → Set up a custom domain** → `donations.studiokairegi.com`.
2. If `studiokairegi.com` is on Cloudflare DNS, accept the proposed record (a proxied CNAME to `<project>.pages.dev`); otherwise create that CNAME at your DNS host.
3. Wait for the certificate to become Active. Confirm `APP_URL` (step 3), the Supabase Site/Redirect URLs (step 2) and nothing else still points at the `*.pages.dev` address.

## 10. Owner setup and OBS
1. Open `/dashboard`, sign in with the owner email (magic link). A non-owner account sees "Not authorised".
2. **Generate new overlay link** (shown once) → OBS Browser Source (800×300) → **Send test alert**. Optional second source `/panel/<token>`.
3. Connect YouTube if wanted, press **Start monitoring** when you go live.

## 11. Post-deploy smoke tests (all from a terminal; replace values)
```bash
F=https://<ref>.supabase.co/functions/v1
# foreign browser origin is refused (expect 403, no Access-Control-Allow-Origin)
curl -si -X POST $F/donate -H 'Origin: https://evil.example' -H 'Content-Type: application/json' -d '{}' | head -5
# webhook with a bad signature (expect 401)
curl -si -X POST $F/paystack-webhook -H 'x-paystack-signature: bad' -d '{}' | head -1
# supporter chat with a bad session (expect 401)
curl -si -X POST $F/supporter-chat -H 'Content-Type: application/json' -d "{\"action\":\"messages\",\"token\":\"$(printf 'a%.0s' {1..64})\"}" | head -1
# poller without the cron secret (expect 403)
curl -si -X POST $F/youtube-poll | head -1
# overlay feed with a bad token (expect 401)
curl -si "$F/overlay-feed?token=$(printf 'a%.0s' {1..48})" | head -1
```
and a logged-out browser console check that the Supabase REST API returns nothing private (should be permission errors, not data): `curl -s "https://<ref>.supabase.co/rest/v1/donations?select=*" -H "apikey: <anon>"`.

## 12. Rollback
Frontend: redeploy the previous Pages build. Functions: redeploy the previous source. Database: the new migration only adds objects/constraints and tightens privileges; to relax privileges temporarily, grant back the specific table/function to the specific role. Restore from the backup in step 0 only if data was damaged.

## 13. Test the staged system (Phase F)
Before trusting any of the above on production, run the Phase F suites; full detail and triage in `docs/PHASE_F.md`.
1. `npm test` (436 static tests; no database needed).
2. `supabase start` then `npm run test:db`: 12 pgTAP files, 721 assertions, each inside a rolled-back transaction. Executed in the Phase F audit on plain PostgreSQL 16 (0 failures); **not yet on a real Supabase project.** A failure is a product bug or a test bug: read PHASE_F.md section 3.3 first.
3. `supabase functions serve --env-file supabase/functions/.env.integration` and `npm run test:integration` (local stack only; it refuses any other URL).
4. After a fresh `supabase db reset`: `npm run rehearse:rollbacks`.
5. Then the manual checklists in PHASE_F.md sections 5 to 7 on the staging site.

## 14. Migration 10: donation link amounts (after the audits)
`supabase/migrations/20261116090000_link_amounts_no_null.sql` removes any NULL element from `donation_links.suggested_amounts` and adds a CHECK constraint so none can be stored again. Additive; no function is redefined; depends only on `donation_links` (migration 5). Rollback: `supabase/rollback/20261116090000_link_amounts_no_null.down.sql` (drops the constraint; the cleaned NULLs were invalid data and are not restored).
**Never executed by the author.** After applying:
```sql
select conname from pg_constraint where conname = 'donation_links_suggested_no_null_chk';          -- one row
select count(*) from public.donation_links
 where suggested_amounts is not null and cardinality(array_remove(suggested_amounts, null)) <> cardinality(suggested_amounts);   -- 0
```
Then run `npm run test:db`; `02_rls_isolation` and `05_owner_rpcs_dashboard` assert that both a direct update and `save_donation_link` reject `[200, null]`. Details: `docs/FIXES_AFTER_AUDITS.md`.

## 15. Migration 11: supporter sessions (after the audits)
`supabase/migrations/20261117090000_supporter_session_fixes.sql` redefines **two** functions with one small change each: `claim_conversation` (a repeat of the *same* claim is answered ok instead of "already_claimed") and `supporter_context` (the 30-day expiry slides with use). Every other line of both bodies is byte-identical to migration 6; `tests/migrations.test.js` re-derives both from it and compares. Signatures are unchanged, so privileges survive and no second overload appears. Rollback: `supabase/rollback/20261117090000_supporter_session_fixes.down.sql` restores both originals exactly.
**Never executed by the author.** Deploy order matters for the Edge Function: apply this migration **first**, then deploy `supporter-chat` (the new function sends a browser-chosen secret; against the old SQL a repeated claim would still answer "already_claimed", which is the old behaviour, so nothing breaks in between). After applying:
```sql
select pg_get_functiondef('public.claim_conversation(text,text,integer)'::regprocedure) like '%v_cid%';   -- true
select pg_get_functiondef('public.supporter_context(text)'::regprocedure) like '%greatest(expires_at%';     -- true
select count(*) from pg_proc where proname in ('claim_conversation','supporter_context');                   -- 2 (no extra overload)
```
Then `npm run test:db` (`06_supporter_messaging` asserts the repeat, the revoked and expired cases, and the sliding expiry) and `npm run test:integration` (the supporter scenario repeats a claim). Details: `docs/FIXES_AFTER_AUDITS.md`.

## 16. Migration 12: Phase D audit fixes (`20261118090000_phase_d_fixes.sql`)

Apply after migration 11. It replaces **four** functions with the same signatures (`kair_chat_feed`, `replay_event`, `replay_last_alert`, `save_alert_style`) and changes default function privileges. Grants are untouched (replacing a function keeps its ACL). Rollback: `supabase/rollback/20261118090000_phase_d_fixes.down.sql` restores the Phase D definitions byte for byte and the previous default privileges.

What changed, and how to check it on staging:

| Change | Check (as the owner) |
|---|---|
| The feed reports `refunded` and `refunded_minor` from `donations`. | `select jsonb_pretty(public.kair_chat_feed());` after refunding a test donation: that item has `"refunded": true`. |
| A fully refunded donation cannot be replayed; "Replay last" skips it. | `select public.replay_event(<id of the refunded donation's event>);` fails with *this donation was refunded, so it cannot be replayed*. |
| `save_alert_style` rejects Big above Legendary. | `select public.save_alert_style('{"tier2_min_minor":900000,"tier3_min_minor":10}');` fails. |
| Functions created later are no longer executable by PUBLIC. | `create function public.zz() returns int language sql as 'select 1'; select has_function_privilege('anon','public.zz()','execute');` is `false`; then `drop function public.zz();`. |

The dashboard changes (Kair Chat paging and hide state, hidden-tab polling, "OBS connected" wording, YouTube quota budget, "unknown" retry count) are frontend plus the `youtube` function: **deploy the `youtube` function** so the status response carries `quota_budget`. The dashboard shows 10,000 until it does.

## 17. Migration 13: Phase E audit fixes (`20261119090000_phase_e_fixes.sql`)

Apply after migration 12 and **deploy the `extension-api` function after it** (it now calls `_ext_list_conversations`; before the migration, conversation search in the extension would fail). It replaces `ext_poll` (same signature) and adds `_ext_list_conversations` (service role only). Rollback: `supabase/rollback/20261119090000_phase_e_fixes.down.sql` restores `ext_poll` exactly and drops the new function.

| Change | Check on staging |
|---|---|
| Events are delivered once more than 5 s old (no skipped alerts). | Send a supporter message: the extension alerts within about 35 s, not instantly. |
| Donation bursts are announced 20 at a time, oldest first. | After the poll, `select public.ext_poll('<token hash>', null, '<old timestamp>')`: `latest_paid_at` is the last announced donation. |
| Baseline compared at millisecond precision. | A donation is not announced twice. |
| The extension's search ignores emails. | Search an email fragment in the popup: no results. The dashboard's own search still finds it. |

Extension changes (rebuild with `npm run build:extension` and reload it in `chrome://extensions`): the polling alarm is created only when missing, a 403 explains how to fix `EXTENSION_ORIGINS`, a notification that fails is retried instead of acknowledged, "Disconnect" says when the server could not be told, the revoke badge stays until seen, and the popup wording matches the dashboard.


## 18. Migration 14: Phase F audit fix (`20261120090000_phase_f_fixes.sql`)

Apply after migration 13. It replaces **one** function, `settle_donation_success` (same signature, grants unchanged), adding one line: a donation in `needs_review` answers `mismatch` and is left untouched. Before, a later call with matching figures promoted it to succeeded and created its alert (shown by the new pgTAP file 12); only the TypeScript layer refused to make that call. Rollback: `supabase/rollback/20261120090000_phase_f_fixes.down.sql` restores the hardening body exactly.

Check on staging: park a test donation in review (pay a test donation, then send the webhook with a wrong amount), then replay the webhook with the right amount: the donation stays `needs_review` and no alert fires.

Also deploy all functions (they now set the trusted client-address header at start-up and add `X-Content-Type-Options: nosniff`) and read "Which header carries the real client address" in `MANUAL_CONFIGURATION.md`.
