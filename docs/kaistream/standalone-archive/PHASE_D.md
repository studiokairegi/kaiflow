# Phase D report: Kair Chat, overlay status, YouTube diagnostics

Nothing was deployed or applied. **One new migration**, `20261115090000_kair_chat.sql` (rollback in `supabase/rollback/`, which restores the two redefined functions exactly).
Server code changed: `overlay-feed` (hidden messages + message minimum + delivery status) and the `youtube` status response. **Live Gifting is intentionally still "not available"**: this app has no gift types, payments or events, so there is nothing to build on until you define it.

## What was built
| Piece | Detail |
|---|---|
| **Kair Chat** (`/dashboard/kair-chat`) | A read-only, chat-style feed of **paid messages that already exist**: donation messages from verified payments, and YouTube Super Chats / Stickers. No new payment flow. Filters (All / Donations / YouTube, "only messages with text"), day separators, tier styling (Big / Legendary from your own thresholds), source badges, "load earlier", follows new messages only while you are at the bottom. A rules card summarises the current paid-message settings and links to Stream Overlays instead of duplicating them. |
| **Moderation: hide / unhide** | Hides a message's **text** from the stream. The payment, the alert and the amount remain (the money is real). Enforced **server-side** in `overlay-feed` and in replays, so a modified overlay page cannot reveal it. Reversible; nothing is deleted. Because the text is removed before it reaches the overlay, **read-aloud (TTS) also stays silent** for it. |
| **Replay on stream** | Replays one specific message (a hidden one is replayed without its text). The old "Replay last" no longer replays a hidden message's text either (it copied the payload verbatim before). |
| **Message minimum** | New validated setting (Stream Overlays → "Show donor messages from"): donor messages below it are withheld from the stream, server-side; the alert still shows. Not applied to YouTube messages, test alerts or replays. The feed tells you *why* a message is not on stream. |
| **Overlay status** | Four **distinct** states, as your brief required: alert style saved → overlay link generated → OBS browser source connected → actually receiving alert events. A connected source with no events is shown as exactly that. (Test alerts count as events.) |
| **YouTube diagnostics** | Last checked, consecutive failed checks, events waiting to be retried, and a quota meter against the 10,000-unit daily default (resets at midnight Pacific Time). |

## Verification (real results)
- `npm test`: **291 pass, 0 fail** (271 before + 20 new: overlay hidden/threshold/delivery, formatters and Kair Chat helpers, Kair Chat migration static checks, rollback checks).
- **Mutation checks** (all reported with an explicit "not caught" flag): hidden message still returned; threshold ignored, applied to YouTube, applied to test alerts, off-by-one, unclamped; delivery marked with no events; a delivery-mark failure breaking the feed; replays leaking a hidden message (both functions); `save_alert_style` drifting; moderation not scoped to the creator; uncapped feed; `overlay_status` leaking the token hash; a function exposed to authenticated; a definer function without a search path. **One gap found and closed**: a rollback that *dropped* a function it had just restored would not have been noticed; both rollback scripts are now checked.
- A static test proves `save_alert_style` is the hardening version plus **exactly one added line**, and that the rollbacks restore the originals exactly.
- 13 view states rendered with sample data (feed, empty, error, loading, no settings; the four overlay states; YouTube ok / trouble / off; Live Gifting), including a hostile message staying inert text and exactly one hidden item. The check was confirmed able to fail. Screenshots: `docs/screenshots/phase-d-*.png`.
- Strict type-check, syntax check of all frontend files, bundle check, secret scan: pass.

## NOT verified
- **The SQL has never been executed.** This migration **replaces two working functions** (`replay_last_alert`, `save_alert_style`); static tests show the bodies are unchanged except as intended, but not that they run. After applying: save the alert style, press "Send test alert" and "Replay last", and open Kair Chat (DEPLOYMENT §1f).
- The Kair Chat page, hide/replay actions and overlay behaviour were **not run in a browser against a database or in real OBS**: only rendered with sample data. The auto-scroll behaviour was not browser-tested.
- The YouTube diagnostics display data from a poller that has never run against live YouTube.
- Accessibility was designed (labels, `aria-pressed`, live region, meter label) but not tested with assistive technology.

## Limits to know
- **Hiding is reactive, not an approval queue.** If a message has already appeared on stream, hiding cannot recall it; there is still no "approve before showing".
- Hiding only affects the overlay and replays. The Donations page, your inbox and the database still show the text.
- The message minimum applies to donations only. Kair Chat shows paid events only, not ordinary YouTube chat.
- Deployment order matters: apply the migration, **then** deploy `overlay-feed` (it selects the new column), and do not rely on "Hide" until the new `overlay-feed` is live (the old one ignores it).
