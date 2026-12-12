# Fixes after the Phase A and Phase B audits (round 3)

After the Phase A and B audits, every finding confirmed by a run or by the code had been fixed except three that were left on purpose (B-11, B-15, and the database half of B-8). This round took stock of what was still confirmed-but-unfixed, reproduced each one **before** changing anything, fixed it, and added a check that fails if the fix is undone.

| # | Bug (reproduced first) | Fix | Verified by |
|---|---|---|---|
| F-1 | **The donation page showed a permanent error after one failed background refresh.** The 10-second refresh wrote its failure into the same `err` that the form shows above the Donate button, and never cleared it. Reproduced: after one failed refresh, "Donation page unavailable" sat above the button and stayed after the connection recovered. A donor could abandon a page that was working | Two separate states: `loadErr` (page data, only shown while there is nothing to show) and `err` (a failed donation attempt). A failed refresh keeps the last data and says nothing; the next success clears it | Browser (real `DonatePage` and `api.js`, local server that succeeds, fails, recovers): 6 checks, incl. the submit error still appears with the server's own message |
| F-2 | **The expanded live player did not close on Escape** (the "Back to donating" button was the only way out). Reproduced: Escape left it expanded | Escape returns to the small player (only while expanded) | Browser: 6 checks incl. Escape does nothing when already small |
| F-3 | **The extension's tab strip had `role="tab"` but not the keyboard behaviour.** Reproduced: all 5 tabs were separate Tab stops, arrows did nothing, and selecting a tab redrew the popup and dropped focus | Roving tabindex, Left / Right (wrapping), Home, End move and select, focus stays on the strip after the redraw, tabs and panel linked with `aria-controls` / `aria-labelledby`, panel focusable so Tab can enter an Overview with no controls | Extension e2e in real Chromium (new step; 13 steps pass), plus `tests/extension-core.test.js` for the key logic |
| F-4 | **Database half of B-8:** `save_donation_link` range-checks with `x < lo or x > hi`, and a `NULL` element makes both comparisons NULL, so it passes and is stored | New migration `20261116090000_link_amounts_no_null.sql`: remove existing NULL elements, then add one `CHECK` constraint. Additive and declarative; **no function is redefined**. Rollback script included | `tests/migrations.test.js` (ordering, additive-only, rollback removes only the constraint) and 6 new assertions in the pgTAP suite (**not run**) |

**Honest notes**
- **My first F-1 check passed for the wrong reason.** The "submit error appears" check passed before the fix only because the leftover refresh error matched my pattern; the amount field was empty, so the form never submitted. It now picks an amount and requires the server's own message. Watching a check fail before trusting it is why this was caught.
- **F-4 has never run.** There is no Postgres here. The migration relies on `array_remove(arr, NULL)` removing NULL elements, which PostgreSQL documents (comparison uses `IS NOT DISTINCT FROM`). The first staging run of `npm run test:db` and `supabase db push` is the real test; the cleanup runs before the constraint on purpose, and the pgTAP file asserts both the table and the RPC reject `[200, null]`.
- Apply order: it is migration 10 and depends on nothing after migration 5 (it only touches `donation_links`).

**Numbers:** 499 unit and static tests (up from 494), 97 real-browser checks (up from 85), 13 extension end-to-end steps (up from 12), 659 database assertions written (up from 653, still never run). 10 reversions of these fixes, 10 caught.

**Still open, deliberately:** B-11 (does Paystack return its fee on a refund: check with a test-mode refund), B-15 (query cost at scale: needs Postgres and real data).

---

# Round 4: the Phase C audit (supporter messaging)

All 10 Phase C findings are fixed; the full table, what I got wrong along the way, and deploy notes are in **`docs/AUDIT_PHASE_C.md` section 6**. In short:

| # | Bug | Fix |
|---|---|---|
| C-1 | A refused send (closed, blocked, rejected) made the message vanish with no error | The message stays with the reason, Retry and Discard, on both sides |
| C-2 | A repeated claim locked the donor out for good | The browser chooses the session secret; the database recognises a repeat. **SQL (migration 11)** |
| C-3 | "Mark unread" undone at once | The open conversation is held unread until you leave it |
| C-4, C-8 | Supporters could see only the latest 50 messages; the "earlier" control never went away | "Load earlier messages" on the supporter page, anchored scrolling, control disappears when done |
| C-5 | Hidden tabs polled (15/min supporter, 36/min inbox) | No polling while hidden; refresh on return |
| C-6 | 30-day session fixed at the claim | Sliding expiry. **SQL (migration 11)** |
| C-7 | Inbox search could not find apostrophes | Both spellings searched and merged |
| C-9 | Refunded donors never saw the claim button | Shown for succeeded and refunded |
| C-10 | Browser-local times in the creator's thread | Nairobi time |

**Numbers:** 524 unit and static tests, 137 real-browser checks, 13 extension steps, 671 database assertions written (still never run). 21 reversions of these fixes, 21 caught.

**Never executed:** migration `20261117090000_supporter_session_fixes.sql` and its six new pgTAP assertions. See `docs/DEPLOYMENT.md` section 15 for the order (apply the migration, then deploy the function) and the checks to run.
