# Audit: Phase C (supporter messaging, "Kair DM")

Audited against the code in `kairegi-donations-round3.zip`, not against the Phase C report. Behaviour was checked by running the **real** supporter pages (`SupporterChatPage`, `MessageCreator`, `supporterApi.js`, `api.js`) against a local server that models the chat endpoint and can misbehave on request, and the **real** dashboard inbox against a stub client (`docs/audit/phase-c/probe-c.mjs`, evidence zip). **No product code was changed by this audit.**

## 1. Verdict

The design is careful where privacy matters. Supporters have no accounts, the server keeps only a hash of each session secret, the conversation is always resolved from that secret, message text is rendered as plain text nodes, sends carry an idempotency key, and the inbox only marks a thread read while the tab is visible. I found **no security or privacy bug** in what I read. (That isolation depends on SQL that has still never run; see the Phase F suite.)

I found **10 bugs, all behavioural**. Six are Medium, and they are about losing things:

1. **A message can vanish with no error and no way to retry.** If the conversation was just closed, the supporter is blocked, or the text is rejected, the message disappears and nothing tells them (verified).
2. **Opening messaging can lock a donor out permanently.** The claim is one-time per donation, and not safe to repeat: if the response is lost, or the browser retries the request itself, the donor gets "already opened on a device" and never receives the secret (verified).
3. **"Mark unread" never works on the open conversation.** It is undone within the same click, while the page says "Marked unread." (verified).
4. **Supporters can only ever see the latest 50 messages**, with no control to load earlier ones (verified).
5. **Open pages in hidden tabs keep polling:** a supporter page 15 requests a minute, and the creator's inbox with a conversation open 36 a minute (verified). Against a per-IP ceiling of 240 a minute, about 16 open supporter pages behind one shared IP use it all up.
6. **A session lasts a fixed 30 days from the claim, even for someone chatting daily** (read from the SQL). They are then cut off, and their donation's claim is already used.

## 2. Findings

| ID | Severity | Finding | How verified |
|---|---|---|---|
| C-1 | **Medium** | Failed sends that are not network errors (409 closed, 403 blocked, 400 rejected) lose the message silently | Real browser |
| C-2 | **Medium** | The claim is not idempotent; a repeated claim after a lost response locks the donor out | Real browser (connection reset) |
| C-3 | **Medium** | "Mark unread" is immediately undone while the note says it worked | Real browser |
| C-4 | **Medium** | Supporters cannot reach messages older than the latest 50 | Real browser |
| C-5 | **Medium** | Hidden tabs keep polling (supporter 15/min, creator 36/min); per-IP ceiling is low for shared mobile IPs | Real browser (counts); ceiling from the handler |
| C-6 | **Medium** | Session expiry is absolute, not sliding, although `last_used_at` is tracked | SQL reading (not run) |
| C-7 | Low | Inbox search cannot find names with an apostrophe (sends `Ng_ang_a`, SQL treats `_` literally) | Real browser (the argument sent) plus SQL reading |
| C-8 | Low | "Load earlier messages" shows at 50 messages and never goes away, though nothing earlier exists | Real browser |
| C-9 | Low | The confirmation page hides "Message the creator" for a refunded donation, though the server allows it | Code |
| C-10 | Low | Donation dates in the creator's thread use the browser's zone, unlike the Overview and Donations (B-12 class) | Code |

### C-1 Silent message loss (Medium)

`SupporterChatPage.send` returns normally on 400, 403 and 409 so the outbox thinks the message succeeded and drops it, then `onSent` triggers a refresh whose success **clears the error message**. Measured: the supporter types a message, the server answers 409, and afterwards the box is empty, there is **no pending bubble, no error, no Retry** (the error was gone before the next poll even ran). Only real network failures, 429 and server errors (5xx) get a Retry button. The most likely trigger is the creator closing the conversation while a supporter is typing (the composer only learns about it at the next 4-second poll).

The creator's reply box has the same pattern: for `blocked` or any non-`ok` status it shows an error but the text is already cleared and not recoverable.

Fix: treat any non-success as a failure that stays in the outbox with its text and a Retry (or, for "closed", keep the text in the box and explain); do not let the refresh clear a send error.

### C-2 Claim is not idempotent (Medium)

`claim` generates the secret on the server, returns it once, and answers 409 "already opened on a device" to any later claim for that donation. So anything that repeats the request after the server has acted ends in a permanent lockout:

- the response is lost on a mobile network;
- the browser retries a dropped connection by itself;
- the donor double-taps.

Reproduced: the server created the session and dropped the connection; the browser retried the POST itself, the donor saw "Messaging for this donation was already opened on a device", and **no token was ever stored**. Server log: 3 claim calls. The donor can only get in by making another donation (which rejoins the same conversation, so the thread is not lost, but they must pay again).

Fix (needs a SQL change to `claim_conversation`, so not done here): let the **browser** generate the secret and send it; the server stores its hash. A repeated claim with the same secret for the same donation is then recognised and answered `ok`, while a claim from a different browser is still refused.

### C-3 "Mark unread" is undone at once (Medium)

`loadDetail` marks any open, visible conversation with `unread > 0` as read. "Mark unread" sets `unread` and then calls `loadDetail`, which sees it and marks it read again. Measured calls after one click: `creator_mark_read(true)` then `creator_mark_read(false)`; the server flag ends at 0, no badge appears, and the page note says **"Marked unread."** The button cannot work on the conversation you are looking at.

Fix: skip the auto-mark after an explicit "mark unread" until the creator opens a different conversation (or leaves).

### C-4 Supporters see only the latest 50 messages (Medium)

The server supports `before` paging and the first poll returns the latest 50, but the supporter page has no control that uses it. Measured with 120 messages: 50 shown, oldest "message 71", no way to reach the rest. The creator's inbox does have "Load earlier messages".

### C-5 Polling in hidden tabs, and the per-IP ceiling (Medium)

Measured in a hidden tab over 60 seconds: supporter page **15** requests; creator inbox with a conversation open **12** list + **20** thread + **4** unread = **36**. Phase A and B added visibility-aware polling to the dashboard shell, Overview and Donations; the supporter page and the inbox were not covered.

The handler allows 240 requests a minute per IP (`supporter-ip`), so about **16** open supporter pages sharing one IP use the whole allowance, and the 429s then hit everyone behind that IP, including claims (8 per 10 minutes per IP) and sends. Mobile carriers often put many users behind one IP; whether that happens to your audience is **not verified** and depends on the carrier.

Fix: poll slowly or not at all in a hidden tab (refresh on return); consider a per-session instead of per-IP allowance for `messages`.

### C-6 Fixed 30-day session (Medium)

`supporter_sessions.expires_at` is set once at claim; `supporter_context` updates only `last_used_at` and never extends it. So a supporter chatting daily is signed out on day 30 ("This device is no longer signed in") and cannot get back in with that donation (its claim is spent, as in C-2); only a new donation rejoins the thread. The column to support sliding expiry already exists. Fix in SQL: extend `expires_at` when `last_used_at` is refreshed. Not run here.

### C-7 to C-10 (Low)

- **C-7** The inbox search uses the shared `sanitizeSearch`, which now turns an apostrophe into `_` (right for the Donations list's `ILIKE`, since B-3). The inbox SQL escapes `_` as a literal, so "Ng'ang'a" is sent as `Ng_ang_a` and matches names containing underscores. (Before B-3 it became "Ng ang a", which also failed.) Fix: a variant of `sanitizeSearch` that leaves apostrophes alone for RPC callers.
- **C-8** The "Load earlier messages" button appears at `>= 50` messages and stays after everything is loaded. Measured: with exactly 50 messages it is shown, and clicking changes nothing.
- **C-9** `ThanksPage` shows the claim button only for `status === 'succeeded'`; a refunded donor is eligible server-side but never sees it.
- **C-10** The thread's donation history uses `toLocaleDateString()` in the browser's zone, while the dashboard now uses Nairobi time.

## 3. What was claimed and what holds

| Phase C claim | Result |
|---|---|
| No supporter accounts; secret returned once, only its hash stored | **Holds** (handler and SQL), with the lockout cost in C-2 |
| Conversation always resolved from the secret, never a client id | **Holds** (handler never accepts an id) |
| Text only, rendered as text | **Holds** (`{m.body}` text node, no HTML path) |
| Sends are idempotent; Retry never stores twice | **Holds for network failures and 429**; other failures lose the message (C-1) |
| Polling can never duplicate or reorder messages | **Holds** (`mergeMessages` by id; unit-tested) |
| Reading marks a conversation read only while the tab is visible | **Holds**, and is why "Mark unread" breaks (C-3) |
| Up to 3 devices per supporter | **Holds** (SQL, tested in the unrun Phase F suite) |
| Backs off when the network is bad | **Holds** (`backoffMs`, capped at 30 s) |
| Creator can search, close, block, mark unread | **Mostly**: mark unread broken (C-3), apostrophe search (C-7) |
| "Messages never reach the overlay or public feeds" | **Holds** by design; asserted by the unrun SQL tests and the live-stack runner |
| "Accepted weakness: whoever first holds the reference link could claim it" | **Still true**; C-2 is a separate, more likely failure of the same exchange |

## 4. Not verified

- Any SQL (C-6 is read from it, not run).
- Whether donors in practice share IPs enough to hit C-5.
- Real push and the extension (those are Phases C2 and E).
- Screen readers; Safari and Firefox.
- A long real conversation across a day boundary (day separators use the browser's zone).

## 5. Suggested fix order

| Order | Items | Effort | Why |
|---|---|---|---|
| 1 | C-1 | ~25 lines | Silent loss of what a person wrote |
| 2 | C-3, C-4, C-8 | Small each | Features that visibly do not work |
| 3 | C-5 (client part: pause when hidden) | ~10 lines | Removes most background load; the IP allowance question needs a decision |
| 4 | C-2, C-6 | SQL plus client, needs staging | Lockouts; do these with the Phase F suite running |
| 5 | C-7, C-9, C-10 | Tiny | Polish |

C-1, C-3, C-4, C-5 (client side), C-7, C-8, C-9 and C-10 need no SQL, so they are safe to fix and prove right away. C-2 and C-6 change a database function and should wait for a staging run. I can start with the safe group on request.

## 6. Resolution (fixes applied after this audit)

All 10 findings are fixed. The two that needed SQL (C-2, C-6) are one new migration that **has never run** (no Postgres here); everything else is verified in a real browser. Numbers: **524 unit and static tests** (up from 499), **137 real-browser checks** (up from 97), **671 database assertions written** (up from 659, still not run). I reverted each fix and confirmed a check fails: **21 reversions, 21 caught** (15 in the browser, 6 on the handler and SQL).

| ID | Fix | Where | Verified by |
|---|---|---|---|
| C-1 | **Nothing is lost silently.** Any failed send (closed, blocked, rejected, rate limited, server error, no network) THROWS, so the message stays in the list with the server's reason, **Retry** (same idempotency key) and **Discard**. A refresh no longer clears the error. Same on the creator's reply box | `SupporterChatPage.jsx`, `useOutbox.js`, `Thread.jsx`, `Messages.jsx`, `logic.js` | Browser, both sides: kept with reason; survives the next refresh; Retry reuses the key and stores once; 400 kept; Discard removes |
| C-2 | **A claim can be repeated safely.** The browser chooses the 256-bit session secret and remembers it per donation until the claim is answered (kept after a network or server error, cleared after a refusal). The database recognises "this exact secret already belongs to the supporter who claimed this donation" and answers ok; a *different* secret for that donation, a revoked session, or an expired one is still refused. Pages that send no secret still get a server-made one; a malformed one is refused (400) | `chat/secret.js`, `supporterApi.js`, `MessageCreator.jsx`, `supporter.ts`, **migration 20261117** (`claim_conversation`) | `tests/chat-secret.test.js`; `tests/supporter.test.ts` (6 tests incl. the rate limit still applies); browser: server acts then answers 500, donor presses again, same secret, in; server acts then drops the connection; another device still refused; pgTAP: repeat, same conversation, no second session or claim, revoked and expired not revived |
| C-3 | **"Mark unread" sticks** while the conversation stays open; opening it again later reads it as usual | `Messages.jsx` | Browser: exactly one `mark_read(true)` call, flag stays, badge shows; reopening reads it |
| C-4 | **Supporters can reach older messages** with "Load earlier messages", and the reader's position does not jump (anchored against whichever element is scrolling) | `SupporterChatPage.jsx`, `Thread.jsx` | Browser: 120 messages, 50 then 100 then 120, oldest first, no repeats, position moved 0 to 3 px |
| C-5 | **Hidden tabs do not poll** (supporter page and creator inbox); returning refreshes at once | `SupporterChatPage.jsx`, `Messages.jsx` | Browser: 0 requests in 60 s hidden (was 15, and 12 + 20); one refresh on return; normal polling resumes |
| C-6 | **Sessions slide:** each use (at most every 5 minutes) moves the expiry out to 30 days from now; it is never shortened | **migration 20261117** (`supporter_context`) | `tests/migrations.test.js` (exact text); pgTAP (not run): near-end session extended, a use within 5 minutes writes nothing, a 90-day session is not shortened |
| C-7 | The inbox searches a name with an apostrophe in **both spellings** (straight and curly) and merges the results; the text is sent as typed (no wildcard characters, which that SQL escapes) | `chat/logic.js`, `Messages.jsx` | `tests/chat-logic.test.js`; browser: both spellings requested, one conversation shown once |
| C-8 | "Load earlier messages" disappears once nothing earlier exists (after one click at exactly 50) | `Thread.jsx`, both pages | Browser, both sides |
| C-9 | A refunded donation still offers "Message the creator" (the server allows it); a pending one does not | `ThanksPage.jsx` | Browser (real `ThanksPage`) |
| C-10 | Thread times, day separators, inbox times and the donation history use **Nairobi time**, like the rest of the dashboard (a supporter's own page still uses their own clock) | `chat/logic.js`, `Messages.jsx`, `Thread.jsx` | `tests/chat-logic.test.js`; browser: 21:30 UTC shows as 00:30 and 2 Nov with the browser in Los Angeles |

**What I got wrong on the way (and the checks that caught it)**
- My first scroll anchoring handled only a scrolling *list*; on the supporter page the whole *document* scrolls. The browser check showed the reader moving 5,574 px; fixed by anchoring whichever element really scrolls.
- My first claim scenario could not tell a kept secret from a lost one, because Chromium silently replays a dropped request with the same body. A reversion exposed it (not caught); a deterministic scenario (the server acts, then answers 500) now does.
- My first SQL equivalence test proved nothing *outside* the intended edit had changed but never pinned the edit itself: a reversion that dropped `conversation_id` from the answer survived. The edited blocks are now pinned as exact text.
- Two test slips (a back button hidden at desktop width, a duplicate import) were test bugs, not product bugs.

**The SQL, plainly.** `20261117090000_supporter_session_fixes.sql` changes three lines in two existing functions. A static test re-derives both functions from migration 6, undoes the three intended edits and demands a byte-identical match, pins the edits as exact text, and checks signatures, grants and the rollback. That is strong evidence the change is exactly what I describe; it is **not** evidence it runs. Apply it to staging first and run `npm run test:db`.

**Deploy order:** apply migration 20261117, then deploy `supporter-chat`. Pages already open keep working against the new SQL (they send no secret and get a server-made one).

**Still open, deliberately.** The per-IP allowance (240 requests a minute for `messages`, 8 claims per 10 minutes) is unchanged: hidden tabs no longer use it, but whether a shared mobile IP can still exhaust it is unverified and depends on your audience. Sliding expiry means a session lives as long as it is used; it is revocable by blocking the supporter.
