# Kairegi Creator: Chrome extension (Manifest V3)

A small companion to the web dashboard: **Overview** (today / last 7 days, recent donations), **Messages** (inbox + quick reply), **Links** (copy donation links), **Live** (OBS and YouTube status), **Settings**, plus desktop notifications for new supporter messages and verified donations. Complex work (settings, overlays, link editing) opens in the full dashboard.

## Security model
- The extension **never receives your Supabase login**. You generate a one-time **pairing code** in the dashboard (Settings → Chrome extension); the extension swaps it for a random 256-bit **device key**. The server stores only its SHA-256.
- The device key can only: read the inbox, conversation status and donation/link/status summaries, send replies, mark conversations read. It cannot change settings, payments, overlay links, YouTube credentials or other devices. Revoke it any time from the dashboard (or "Disconnect this device" in the popup).
- It is kept in `chrome.storage.local` (private to this extension; not encrypted by Chrome). That is why it is scoped and revocable rather than a full session.
- It never receives email addresses: names only. All text from the server is inserted as text nodes (no `innerHTML`, no `eval`, no remote code; strict CSP).
- Permissions: `alarms`, `notifications`, `storage`, and host access to **only** your app origin and your Supabase functions origin.

## Build
```bash
EXT_APP_URL=https://donations.studiokairegi.com \
EXT_API_URL=https://<project-ref>.supabase.co/functions/v1 \
npm run build:extension          # writes extension/dist/
```
Then Chrome → `chrome://extensions` → Developer mode → **Load unpacked** → `extension/dist`. Copy the extension **ID** and set it on the server: `supabase secrets set EXTENSION_ORIGINS=chrome-extension://<id>` (comma-separate several). Without it the server refuses the extension (fail closed). An unpacked extension's ID depends on its folder path; publishing to the Chrome Web Store (or adding a fixed `key` to the manifest) keeps it stable.

The build copies `src/tokens.css` and `src/chat/logic.js` from the web app, so the extension and dashboard share one design-token and chat-logic source.

## How notifications work (and their limits)
`chrome.alarms` wakes the service worker about every 30 seconds **while Chrome is running** (Chrome versions before 120 round the minimum to 1 minute). Each wake asks the server what is new after a server-side cursor. Delivery is **at least once**: the worker shows the notification first, then acknowledges; it also remembers what it already showed, so you never see the same alert twice. A new device starts from "now" and never replays history. While the dashboard is the focused tab, desktop alerts are suppressed (the badge still updates). **If you also enable browser push in the dashboard, use only one of the two** or you will see two alerts. Nothing can notify you when Chrome is fully closed.

## Tests
`npm test` runs the extension's unit tests (logic, build output, service worker against a mock of Chrome's APIs). `extension/test/e2e.mjs` loads the built extension into a real Chromium against a local server running the real API handler (needs Playwright; see the file header).

## If the extension says it cannot connect

If the server does not list this extension's origin in `EXTENSION_ORIGINS`, pairing fails and, once paired, the popup and a one-time notification say so, with the exact value to add. It looks like `chrome-extension://<id>`; the id is on `chrome://extensions`, and for an unpacked extension it depends on the folder path. Add it with `supabase secrets set EXTENSION_ORIGINS=<origin>[,<origin>...]`, then open the popup again. The extension requires Chrome 120 or newer (`minimum_chrome_version`), which the 30-second polling alarm needs.

Alerts can arrive up to about 35 seconds after a message: the server holds an event for 5 seconds before delivering it, and the extension polls every 30 seconds.
