# Studio Kairegi Donations

Standalone donation + stream-alert application for **Studio Kairegi** (single creator, single owner; not a multi-creator SaaS).
Vite + React 18 frontend on Cloudflare Pages · Supabase (Postgres, Edge Functions, Auth, RLS) · Paystack payments.

| Doc | What it is |
|---|---|
| [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) | Exact deploy steps (migrations, secrets, functions, owner, Paystack, Google, Cloudflare, domain) |
| [`docs/MANUAL_CONFIGURATION.md`](docs/MANUAL_CONFIGURATION.md) | Everything only you can configure (credentials, dashboards) |
| [`docs/CHANGES.md`](docs/CHANGES.md) | What changed vs. the audited ZIP, bugs fixed, security/database changes |
| [`docs/TEST_REPORT.md`](docs/TEST_REPORT.md) | Commands actually run, results, and what could NOT be tested (hardening phase) |
| [`docs/PHASE_A.md`](docs/PHASE_A.md) | Dashboard redesign foundation: what changed, verification, limits |
| [`docs/PHASE_B.md`](docs/PHASE_B.md) | Overview, Donations, Donation Links, Settings: changes, verification, limits |
| [`docs/PHASE_C.md`](docs/PHASE_C.md) | Supporter Messages: what was built, verification, what is NOT built (push notifications) |
| [`docs/PHASE_C2.md`](docs/PHASE_C2.md) | Browser push notifications: what was built, verification, what is NOT verified |
| [`docs/PHASE_D.md`](docs/PHASE_D.md) | Kair Chat, overlay status, YouTube diagnostics: what was built, verification, what is NOT verified |
| [`docs/PHASE_E.md`](docs/PHASE_E.md) | Chrome extension: design, security model, verification, what is NOT verified |
| [`docs/PHASE_F.md`](docs/PHASE_F.md) | Testing and hardening: database suite (721 pgTAP assertions, run on PostgreSQL 16, **not yet on a real Supabase project**), integration suite, static contract checks, QA / accessibility / CSP checklists |
| [`docs/FIXES_AFTER_AUDITS.md`](docs/FIXES_AFTER_AUDITS.md) | Round 3 fixes after the Phase A and B audits: donation-page error state, player Escape, extension tab keyboard, link-amount NULL constraint (migration 10), and round 4: Phase C supporter-messaging fixes (migration 11) |
| [`extension/README.md`](extension/README.md) | Building, loading and pairing the extension |
| [`docs/DESIGN_SUPPORTER_MESSAGES.md`](docs/DESIGN_SUPPORTER_MESSAGES.md) | Proposed database and authorization design for private messaging (awaiting approval) |

## Architecture
| Module | Where |
|---|---|
| Donation engine | `supabase/functions/donate`, `donation-confirm`, `paystack-webhook` |
| Owner dashboard | `src/Dashboard.jsx` (`/dashboard`) |
| Event outbox | `donation_events` (written atomically with the payment state change) |
| Overlay service | `supabase/functions/overlay-feed` + `src/OverlayPage.jsx` / `PanelPage.jsx` / `overlayEngine.js` |
| YouTube integration | `youtube`, `youtube-callback`, `youtube-poll` (read-only; Super Chats + Super Stickers only) |

Server logic is split so it can be tested without Deno: pure modules in `supabase/functions/_shared/` (`validate`, `settle`,
`handlers`, `poller`, `youtube`, `overlay`, ...) take their dependencies by injection; `lib.ts` and `store.ts` are the only
files that touch Deno/Supabase. Each `*/index.ts` just wires real dependencies into a handler.

Routes (Cloudflare Pages SPA fallback): `/`, `/thanks`, `/dashboard` and `/messages` (supporter chat), `/dashboard/<section>` (overview, donations, links, messages, kair-chat, live-gifting, overlays, youtube, settings), `/overlay/:token`, `/panel/:token`.

## Security model in one screen
- **One creator, enforced server-side.** The creator row is looked up by the `CREATOR_SLUG` secret (default `studiokairegi`); the browser sends no slug and a unique index allows only one `creators` row.
- **Payments:** amount/currency/creator are decided by the server. Success is recorded only after Paystack's verify API matches our stored reference, amount **and** currency, inside one locked DB transaction. Redirects/popups/webhook bodies are never proof.
- **Webhook:** HMAC-SHA512 over the raw body, constant-time compare, claim/complete/fail state machine (a failed attempt stays retryable; a DB error is never mistaken for a duplicate).
- **CORS:** only `APP_URL` (plus optional `ALLOWED_ORIGINS` for local dev). No wildcard. Foreign browser origins get 403.
- **Rate limits:** per IP, per (IP, email), per reference, per overlay token; failed token guesses counted separately so a legitimate overlay is never locked out. The limiter fails open (an outage cannot block donations).
- **Overlay:** only the SHA-256 of a 24-byte token is stored; the feed returns an explicit allow-list of fields (never email/reference/internal ids); every string is sanitized and length-capped and rendered as React text, never HTML.
- **Database:** default Supabase grants to `anon`/`authenticated` are revoked and re-granted minimally; refresh tokens, webhook records, OAuth state, rate limits are service-role-only; `overlay_token_hash` is not readable by any client; owner RPCs validate their input.
- **YouTube OAuth:** signed + expiring + one-time state, bound to the current owner; failed writes never report "connected".

## Local development
```
cp .env.example .env     # fill VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY (public values only)
npm install
npm run dev              # http://localhost:5173  (set ALLOWED_ORIGINS=http://localhost:5173 as a Supabase secret to call the hosted functions)
npm test                 # needs Node >= 22.12 (runs TypeScript tests natively; no extra dependencies)
npm run build            # runs the secret scanner, then vite build
```

## Using the overlay in OBS
Dashboard → **Generate new overlay link** → OBS Browser Source (800×300) → **Send test alert**. The link is shown once; regenerating it invalidates the old one. A second source at `/panel/<same token>` (400×600) shows the goal + supporters.

## Features (unchanged behaviour)
- **Tiered alerts:** normal = ding; "Big" (default from KES 1,000) = chime + confetti + longer; "Legendary" (from KES 5,000) = fanfare + fireworks + glowing card. Thresholds editable. YouTube alerts always use the normal tier.
- **Donor-chosen effects:** None / Confetti / Hearts / Fireworks. Fireworks unlock at a threshold (default KES 1,000) and fall back to confetti below it, decided server-side.
- **Goal + supporters panel**, LIVE badge and recent supporters on the public page.
- **Streamer controls:** Pause (alerts queue and play on resume), Skip current, Replay last.
- **Sounds** (synthesised, no files), optional **TTS** (browser speech engine; may be missing in OBS, test first), **moderation** (links removed, blocked words masked; no approve-before-show queue).
- **Kair Chat** (dashboard): a chat-style feed of paid messages with hide / replay and a message minimum (see `docs/PHASE_D.md`).
- **Stream player** on the donation page (`?stream=VIDEOID` or the monitored broadcast). Payment opens in Paystack's popup so the video keeps playing; the result is verified server-side.

## Payment pages: what the donor is told
The thank-you/confirmation UI never claims "you have not been charged". States: *confirming*, *pending* (Paystack hasn't confirmed; "Check again" button; safe to close), *succeeded*, *failed* (Paystack reports it did not go through; contact us if your account shows a charge), *abandoned*, *needs manual check*, *refunded*, *unknown*.

## Currency assumption (explicit)
All supported currencies (KES, NGN, GHS, ZAR, USD) use a minor unit of 1/100 and Paystack receives the amount in that unit (KES 500 → 50000). Other currencies are rejected rather than guessed. The currency must be enabled on your Paystack account.

## YouTube integration (read-only)
After you connect and press **Start monitoring**, the server polls your active broadcast's live chat and turns **Super Chat** and **Super Sticker** events into alerts (`source = youtube`). Ordinary chat, memberships etc. are never read into the database, and nothing is ever written to YouTube (`youtube.readonly` scope). YouTube amounts are kept out of the Paystack totals.

**Quota (verified against Google's documentation):** default 10,000 units/day, **reset at midnight Pacific Time**; `liveChatMessages.list` costs 5 units, `liveBroadcasts.list` costs 1; invalid requests cost at least 1. The poller counts per Pacific day, charges before each call, and switches monitoring off before exceeding `YOUTUBE_DAILY_QUOTA`. At the usual 5–10 s polling interval that is roughly 1,800–3,600 units per streaming hour, so the default quota covers about 3–5 hours a day; that is why monitoring is on-demand.

Behaviour: resumes from a stored page token; duplicate message ids are ignored; events that cannot be inserted are parked in `youtube_ingest_failures` and retried next cycle (the page token never advances past an event that was neither stored nor parked); permanent errors (revoked token, `liveChatEnded`, forbidden, quota) stop monitoring with a message, transient errors back off and stop after repeated failures; `offlineAt` in the response ends monitoring; one stream session per broadcast (DB-enforced).

## Not built
- StreamElements / Streamlabs integrations.
- Own email receipts, donor-facing refunds, an approve-before-show moderation queue.
- Column-level encryption of the YouTube refresh token (it is service-role-only; consider Supabase Vault if you want more).
