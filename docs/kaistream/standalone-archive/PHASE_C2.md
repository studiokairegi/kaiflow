# Phase C2 report: browser push notifications

Nothing was deployed or applied. **One new migration**, `20261113090000_push_notifications.sql` (additive; manual rollback in `supabase/rollback/`).
It depends on the Phase C migration (`notification_events`). **Push stays inert until you set the VAPID keys**; until then the dashboard badge and tab title are the only notifications.

## What was built
| Piece | Detail |
|---|---|
| **Trigger** | After `supporter-chat` stores a genuinely **new** message it nudges the `push-dispatch` function (never for a retried duplicate, and a failure there can never affect the supporter's reply). No database trigger or pg_net is needed. An optional minute cron retries pending events. |
| **Dispatch** | `push-dispatch` (secret-guarded, constant-time) **claims** pending events (`FOR UPDATE SKIP LOCKED`, so concurrent runs cannot send the same event twice), sends a minimal Web Push to every subscribed browser, drops subscriptions the browser has unsubscribed (HTTP 404/410), retries failed events up to 3 times, and only handles events < 10 minutes old (old messages never trigger a late alert). Until VAPID keys exist it returns 503 **without claiming**, so nothing is lost. |
| **Privacy** | The payload holds only a title, the supporter's display name, an optional short preview, and a link to the conversation: **no email address and no other ids**. A **Show preview** preference (Settings) removes all message text from notifications. |
| **Service worker** | `public/sw.js`, adapted from KairFlow's. Shows the alert, **skips it when the dashboard is open, visible and focused** (the page is told instead, so the badge covers it: no duplicate), opens/focuses the right conversation on click. Only same-site `/dashboard…` URLs can ever be opened; malformed push data still yields a safe notification; it has **no fetch handler**, so it cannot touch payments or page requests. |
| **Settings → Notifications** | Enable/disable on this device, device count, push on/off, preview on/off, with honest states: not supported, not configured, blocked by the browser, off, on. A browser is never left subscribed if the server failed to save it. |
| **Public vs secret** | `VITE_VAPID_PUBLIC_KEY` ships to browsers by design. `VAPID_PRIVATE_KEY` is a server secret only; the build's secret scanner now fails the build if that name appears in frontend code. |

## Verification (real results)
- `npm test`: **189 pass, 0 fail** (157 before + 32 new: 17 dispatch/hook, 5 client helpers, 10 service worker).
- The service-worker tests execute the **real `public/sw.js`** in a sandbox with a fake browser environment.
- **Mutation checks**, each caught by the specific test meant for it: duplicate message re-alerting; previews shown though switched off; events claimed while push is unconfigured; secret not checked; an all-failed event marked sent; 410 not treated as "gone"; push-off preference ignored; email leaking into the payload; the SW always alerting even when the dashboard is focused; unsafe/foreign URLs accepted; no notification on bad payload; title/body/tag not truncated; a fetch handler added; click not closing the notification; click opening a foreign-origin window.
- Two of my own mutation runs were invalid at first (one pattern didn't match, one passed a literal `\n` and broke the syntax); I noticed, redid them properly, and only counted the valid ones. A service-worker test also exposed that `/dashboard/../x` was accepted (harmless, same-origin); it is now rejected.
- 7 states of the Notifications panel rendered and checked; screenshots in `docs/screenshots/phase-c2-*.png`. Strict type-check, syntax check of all 40 frontend files, bundle-resolution check, secret scan: pass.

## NOT verified
- **No real push was ever sent.** The `npm:web-push` call, VAPID authentication, and delivery through Google's/Mozilla's/Apple's push services are untested here (no network, no library). The call is the same shape as KairFlow's working sender (`TTL`, `urgency`, 404/410 handling) but that is not a test.
- **The SQL has not been executed** (`claim_push_events`, `finish_push_event`, preferences, subscription RPCs). The tests use an in-memory model of the claim/retry rules.
- The browser permission flow, the subscription save, how the notification looks, and click-through behaviour were not run in a real browser. Push support and behaviour differ by browser and platform; test on the ones you use.
- Chrome may show a generic "site updated in the background" notice if the service worker declines to show an alert while *no visible window* exists; the worker only skips when a focused, visible dashboard window exists, which is the case Chrome allows, but confirm this in practice.

## Known limits
Needs the browser to be running (it cannot reach a fully closed browser). If the VAPID keys are set late, messages older than 10 minutes are not alerted retroactively. An alert is skipped (by design) when you are looking at the dashboard. Supporters are not notified of replies (their page polls while open); that needs email or their own push permission.
