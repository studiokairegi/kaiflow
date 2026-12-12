# Design: Supporter Messages ("Kair DM") — for approval, nothing is built yet

Status: **implemented in Phase C** (see `PHASE_C.md`); not deployed, and the SQL has not been executed against a database. It adapts the *portal chat* pattern from KairFlow
(hashed credentials, a single Edge Function boundary for people without accounts, idempotent posting, polling client)
to the donations database. KairFlow's staff chat, groups, attachments and multi-tenant model are deliberately left behind.

Decisions already given: text-only; a conversation is **open once a donation is verified as paid** (a later refund does not close it);
copy-and-adapt from KairFlow; KairFlow's web-push notification approach; same visual language.

## 1. Who can do what

| Actor | Identity | Access path |
|---|---|---|
| Creator (owner) | Supabase Auth user, linked by `creators.owner_user_id` | Direct table reads under RLS (`my_creator_id()`), writes only through owner RPCs |
| Supporter | **No account.** A random session secret held by their browser; only its SHA-256 is stored | Only through one Edge Function (`supporter-chat`) using the service role; **no table grants and no RLS surface for `anon`** |
| Anyone else | none | nothing |

## 2. Eligibility (server-side only)
A conversation can be opened only when the Edge Function finds a `donations` row with `status = 'succeeded'` (set exclusively by the
Paystack-verified settlement path) for that donation reference. The browser sends a reference; it is **not** treated as proof by itself:
the server re-reads the row. Pending, failed, abandoned and `needs_review` rows grant nothing. Refunded donations that were once
`succeeded` remain eligible (per your decision); the creator can still block a supporter.

## 3. Supporter access ("claim"), with an honest limitation
1. After a verified donation, `/thanks` offers **"Message the creator"**. The browser calls `supporter-chat` with the reference.
2. The server checks eligibility, then **consumes the reference once** (`conversation_claims.donation_id` is unique) and returns a new
   session secret. Re-using the same reference is refused.
3. The secret is stored in the supporter's browser and sent in the request **body** (never in a URL). Sessions last 30 days from last use (the expiry slides with activity) and are revocable. The browser chooses the secret, so repeating a claim whose answer was lost is safe: the database recognises "this exact secret already belongs to the supporter who claimed this donation", while any other secret for that donation is refused.

Limitation to accept or change: the donation reference travels in the Paystack redirect URL, so whoever has that URL *first* could claim.
References are 128-bit random and only the donor's browser sees them, so this is low risk, but it is a weaker proof than email.
**Stronger option (needs an email provider, decision pending):** emailing a claim link to the donation's email address, and allowing
recovery on other devices the same way. Both can coexist.

## 4. Schema (all additive; names are proposals)
- `supporters(id, creator_id → creators, email_normalized, display_name, blocked_at, created_at)` — `unique(creator_id, email_normalized)`.
- `conversations(id, creator_id, supporter_id unique, status 'open'|'closed', created_at, last_message_at, last_preview, creator_unread int, supporter_unread int)`.
- `messages(id bigint identity, conversation_id, sender 'creator'|'supporter', body text CHECK 1..2000, client_key text, created_at)` —
  `unique(conversation_id, client_key)` makes retries idempotent; index `(conversation_id, id desc)` for keyset pagination.
- `conversation_claims(donation_id PK → donations, supporter_id, claimed_at)` — one claim per paid donation.
- `supporter_sessions(token_hash PK, supporter_id, expires_at, revoked_at, last_used_at)`.
- `notification_events(id bigint identity, creator_id, kind, ref_id, dedupe_key unique, created_at)` and push subscription storage (KairFlow pattern).
- Later, if wanted: `message_reports`.

Unread counters are updated in the same transaction as the message insert. Messages never touch `donation_events`, so
**they cannot appear in the overlay feed or any public feed** (the overlay allow-list does not include them either).

## 5. Authorization
- All new tables: RLS **on**, creator `SELECT` policy via `my_creator_id()`, **no** insert/update/delete grants to clients. Under the hardened
  privilege model nothing is readable by `anon`.
- Creator writes only via owner RPCs that re-check `my_creator_id()`: reply, mark read/unread, close/reopen, block/unblock.
- Supporter reads/writes only via `supporter-chat`, which resolves the conversation **from the session**, never from a client-supplied id
  (so enumeration is impossible), and only returns that conversation's messages.
- Body: plain text, control/zero-width characters stripped (existing `cleanText`), max 2000 characters, rendered as text (KairFlow's safe `MessageBody` approach).
- Rate limits reuse `rate_limit_hit`: claims per IP, messages per supporter and per IP; failed-credential attempts counted separately; blocked supporters get a generic refusal.

## 6. Notifications
- New supporter message → `notification_events` row (dedupe key `msg:<id>`) → web push to the creator's subscribed browsers (KairFlow's VAPID pattern).
- Creator reply → shown the next time the supporter's page polls (every few seconds while open). Notifying a closed supporter page would need email or push
  permission from the supporter; that is future work.
- Chrome extension: reads the same events with a revocable device token; the event id is the notification id, plus a per-device read watermark, so the dashboard and
  extension do not double-notify. Works while Chrome is running, not when it is fully closed.

## 7. Operations
- **Pagination:** keyset by `id` (50 per page). **Ordering:** by `id`. **Retention:** kept until the creator deletes a thread; a configurable limit is proposed (default: none in v1).
- **Migration impact:** only creates new objects; existing donations, events and policies are untouched. **Depends on the hardening migration** (`my_creator_id`, `rate_limit_hit`) being deployed.
- **Rollback:** a paired `down` script drops the new tables, functions and indexes in reverse dependency order; no existing data is modified.
- **Tests required before shipping:** eligibility (paid/failed/pending/refunded), claim replay, cross-supporter isolation, rate limits, idempotent retry, creator-only RPCs, RLS as `anon` / non-owner / owner against a real Postgres.

## 8. Decisions taken in Phase C
Reference-only claim now (emailed claim links remain an option); up to 3 devices; no automatic retention in v1.
