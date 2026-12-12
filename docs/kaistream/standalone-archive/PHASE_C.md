# Phase C report: Supporter Messages ("Kair DM")

Nothing was deployed or applied. **One new migration**, `20261112090000_supporter_messages.sql` (additive; manual rollback in `supabase/rollback/`; it **deletes only messaging data** if rolled back).
It depends on the hardening migration (`my_creator_id`, `rate_limit_hit`, the deny-by-default privilege model). The payment, webhook, overlay and YouTube code is untouched.

## What was built
| Piece | Detail |
|---|---|
| **Eligibility** | Read from the donation row itself, server-side: `succeeded` (or `refunded`, which can only follow a success) opens messaging. `pending`, `failed`, `abandoned` and `needs_review` never do. The browser's reference is not proof; the function re-reads the donation. |
| **Supporter access** | No account. After the confirmation page shows a *verified* payment, "Message the creator" exchanges the donation reference for a 256-bit session secret that **the browser chooses** (kept per donation until the claim is answered, so repeating a claim is safe; a different secret for the same donation is refused). The server stores only its SHA-256; the secret lives in the supporter's browser and travels in the request body, never a URL. Max 3 devices (the oldest session is revoked when a 4th is added); **sliding 30-day sessions** (each use, at most every 5 minutes, moves the expiry out to 30 days from now); sign out revokes. *(Before the Phase C audit fixes the server made the secret and the expiry was fixed at the claim; see `docs/AUDIT_PHASE_C.md` section 6.)* |
| **Isolation** | Supporters have **no table access**. One public function (`supporter-chat`) resolves the conversation **from the session**, so there is no id to guess; extra `conversation_id` / `supporter_id` / `email` fields in a request are ignored (tested). Responses never contain an email or internal id. |
| **Creator inbox** | `/dashboard/messages`: conversation list (search, unread badges, last-message preview), thread, composer, verified donation summary and history for that supporter, mark unread, close/reopen, block/unblock (blocking ends their sessions at once). Deep link `?c=<conversation id>` (validated as a UUID) for the future extension. |
| **Supporter page** | `/messages`: text-only thread, composer, retry-safe outbox, polling with timeout/backoff, sign-out. Works on a phone. |
| **Safety** | Plain text only, rendered as text (a hostile `<img onerror>` message is shown literally). Control/bidi/zero-width characters stripped, line breaks kept, 2000-character cap, idempotent sends (retry never duplicates), rate limits per IP, per reference, per session; failed-credential attempts throttled separately. Messages never touch `donation_events`, so they cannot reach the overlay or any public feed. |
| **Notifications (this phase)** | Every supporter message writes one `notification_events` row (`dedupe_key = msg:<id>`, structurally once). The dashboard shows an unread-conversation badge in the sidebar and in the browser tab title. |

## Decisions applied
Reference-based claim now (emailed recovery later) · up to 3 devices · no automatic retention limit · conversation stays open after a refund · text only · abuse handling = block (a supporter can only message the creator, so "report" has no other recipient).

## NOT built yet (be aware)
- **Browser push notifications:** built afterwards in Phase C2 (see `PHASE_C2.md`). Supporters are not notified of replies when their page is closed.
- **Chrome extension** (Phase E) will read `notification_events` and open the `?c=` deep link.
- **Realtime:** polling is used (like KairFlow's portal chat): 5 s list, 3 s open thread for the creator; 4 s for supporters.
- **Email:** nothing sends email, so a supporter who clears their browser data loses access to that thread until they make another donation (a new claim joins the same conversation).
- No attachments, reactions, or read receipts shown to supporters.

## Verification (real results)
- `npm test`: **157 pass, 0 fail** (124 before + 33 new: 25 messaging-handler tests, 8 chat-logic tests).
- **Mutation checks:** I injected each of these defects and a test failed every time: a token issued for an ineligible payment; message text not sanitised; bad-token guessing not throttled; sends not rate-limited; idempotency key not validated; an internal id leaked in a response; foreign browser origins allowed. (One was first reported blank because the failing output contained the raw control character; re-run binary-safe and confirmed.)
- 10 messaging view states rendered with sample data (empty, error, blocked, closed, loading, outbox sending/failed, hostile text) plus real Chromium screenshots at desktop and phone sizes: `docs/screenshots/phase-c-*.png`. Confirmed the render check can fail.
- Two real bugs of mine were caught and fixed along the way: a doubled-backslash regex that would have stacked the unread count in the tab title ("(3) (2) …"), and utility CSS classes defined only in the dashboard stylesheet that the public chat page also needs.
- Strict type-check, syntax check of all 38 frontend files, bundle-resolution check, secret scan: pass.

## NOT verified
- **The SQL has never been executed** (no Postgres available). It was reviewed by hand. The tests use an in-memory model that mirrors its rules; they prove the handler's logic, **not the SQL** (eligibility, one-claim-per-donation, the 3-device cap, idempotency, unread counters, block behaviour, row-level isolation). Test these on a staging project before relying on them (DEPLOYMENT §1c).
- No real browser run of the claim → chat → reply flow, no real Supabase or Paystack, and no assistive-technology testing.
- The weaker proof in the claim flow remains: whoever first holds a paid donation's reference URL could claim it (128-bit random, normally only the donor's browser). Emailed claim links would be stronger and need an email provider.
- Real RLS behaviour: all six new tables have RLS on, no policies and no grants (deny by default); this was reasoned, not exercised as `anon` / another user / the owner against Postgres.
