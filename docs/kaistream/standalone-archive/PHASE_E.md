# Phase E report: Chrome extension

Nothing was deployed or applied. **One new migration**, `20261114090000_chrome_extension.sql`, plus one new Edge Function (`extension-api`) and the extension itself (`extension/`).
Depends on the hardening, Phase B, Phase C and C2 migrations. Rollback: `supabase/rollback/20261114090000_chrome_extension.down.sql`.

## Design decisions (and why)
| Decision | Reason |
|---|---|
| **Pairing + scoped device key, not the Supabase session** | The extension stores a revocable 256-bit key (only its SHA-256 on the server) that can read the inbox/summaries and reply. A stolen key cannot change settings, payments, overlay links or YouTube credentials; you can revoke it from the dashboard. `chrome.storage.local` is not encrypted, so limiting what the key can do is the real protection. |
| **Pairing code** | 10 characters from a 32-letter alphabet without look-alikes (50 bits, generated with `gen_random_bytes`, unbiased), valid 10 minutes, single use, shown once, max 5 open codes; attempts throttled per IP. Max 5 active devices. |
| **One copy of the business logic** | The owner functions (inbox, thread, mark read, send, unread count, overview, links) became thin wrappers around internal functions that take the creator id; the extension (service role + device key) calls the same internals. Bodies are byte-identical to the originals; a static test proves it. |
| **No payment-path change for donation alerts** | Donation notifications are derived from verified donations newer than a client baseline, so the settlement code is untouched. |
| **At-least-once with client de-duplication** | The server cursor moves only on acknowledgement, and the service worker acknowledges **after** showing the notification. It also remembers what it showed, so no duplicates and no lost alerts. New devices start at "now". |
| **Least privilege everywhere** | Extension responses are allow-lists (display names only, never emails or internal ids); permissions are only `alarms`, `notifications`, `storage` + the two origins; strict CSP; no `innerHTML`/`eval`/remote code; the browser origin allow-list fails closed until you set `EXTENSION_ORIGINS`. |

## What the extension does
Popup with Overview (today / 7-day net totals, recent donations), Messages (search, inbox, thread, quick reply, mark read, open in dashboard), Links (copy), Live (OBS / YouTube status), Settings (notification toggles, disconnect); dashboard **Settings → Chrome extension** to generate codes and revoke devices; desktop notifications for new messages and verified donations; unread badge. Kair Chat and Live Gifting are still not available and are labelled so.

## Verification (real results)
- `npm test`: **271 pass, 0 fail** (189 before + 82 new: 23 extension-API, 14 notification logic, 13 service worker, 6 build/manifest, 26 migration static checks).
- **Real-browser end-to-end** (`extension/test/e2e.mjs`): the **built extension loaded into a real Chromium**, a local server running the **real extension-API handler** with an in-memory model. 12 steps pass: bad/valid/one-time pairing (server holds only the hash), overview, inbox with no email anywhere, search, thread with hostile text inert, quick reply stored once, links, live status, **background notification exactly once despite 3 polls** with the badge and server acknowledgement, silencing via settings (still acknowledged), revocation falling back to the pairing screen, re-pairing and disconnect. After **every** step it also asserts no `null`/`undefined`/`NaN` text and no horizontal overflow.
- **Real bugs found and fixed, mostly by that end-to-end run** (none caught by unit tests): a stray literal "null" under the reply box (`append(null)`); a vertical scrollbar stealing width and forcing a horizontal one; the "Settings" tab cut off at 380px; an inline `<span>` preview ignoring `overflow:hidden`. Earlier: my first generated SQL duplicated every parameter list (caught by reading the output, regenerated, and a structural check added).
- **Mutation checks (about 40)**, each reported with an explicit "not caught" flag. Gaps found and closed: pairing throttle never tested on valid codes; malformed conversation ids; a regex that matched `offset 400` as the device cap. Caught afterwards: foreign origins, any extension id, email/id leaks, preview shown while off, unthrottled pairing/guessing, unsanitised replies, privileged actions exposed, token stored unhashed, duplicate/ack/dashboard-focus/settings logic, notification failure swallowed, revoked key kept, any-URL click, SQL body drift, wrapper signature/volatility/default drift, internals exposed, missing search path, weak randomness, reusable codes, missing device cap/baseline, missing RLS, rollback not restoring originals.
- Strict type-check, syntax checks, bundle resolution, 50 render states, secret scan (which now also forbids server-secret names in `extension/`): pass.

## NOT verified
- **The SQL has never been executed**, and this migration **redefines seven working dashboard functions**. Static tests prove the bodies are unchanged, but not that the SQL parses and runs. Do the regression check in `DEPLOYMENT.md` §1e right after applying it, and keep the rollback script at hand.
- The e2e uses an **in-memory model**, not `store.ts` or Postgres, and a local server, not a deployed Edge Function or real Supabase. The Deno wiring (`extension-api/index.ts`) is only type-checked.
- Tested in headless Chromium in the sandbox, not in normal desktop Chrome: OS-level notification display, click-through from a real desktop notification, and behaviour with Chrome closed or the service worker asleep were not exercised. `chrome.alarms` at 30 s needs Chrome 120 or newer (older versions round to 1 minute).
- No Chrome Web Store publishing; the unpacked extension's ID depends on its folder path, so `EXTENSION_ORIGINS` must match what you load.
- Accessibility: roles, labels and live regions are in place, but the tab strip has no arrow-key navigation and nothing was tested with a screen reader. Only a 380px popup width was checked.

## Known limits
- **Duplicate alerts if you enable both** browser push and this extension: not prevented (documented in the popup and the dashboard).
- If more than 20 verified donations arrive between two polls (for example after a long offline period), they are announced 20 at a time, oldest first: the baseline moves only to the last donation announced, so the next poll delivers the rest. (An earlier version of this report said the newest 20 were announced; it actually announced the oldest 20 and dropped the others, fixed by `20261119090000_phase_e_fixes.sql`.)
- A supporter message is delivered once it is more than 5 seconds old, so the cursor can never move past a transaction that has not committed yet. Alerts can therefore be up to 5 s later than the 30 s polling alone.
- The token sits in `chrome.storage.local`; anyone with access to your unlocked browser profile can read it (revoke it from the dashboard if a device is lost).
- Quick reply is text-only, like the rest of messaging. Blocking, closing and settings stay in the dashboard.
