# Phase B report: Overview, Donations, Donation Links, Settings

Nothing was deployed or applied to any database. **One new migration**, `20261111090000_dashboard_phase_b.sql` (additive, with a manual rollback
script in `supabase/rollback/`). It **depends on the hardening migration** (`20261110090000`) being applied first. Existing migrations and the
settlement, webhook, refund and overlay code are unchanged; the donate and confirm paths changed only as described below.

## Decisions applied ("proceed with the best approach")
Conversation opens once paid and stays open (design only; no messaging code yet) · text-only · up to 3 devices per supporter · no automatic retention limit in v1 ·
reference-based claim now with emailed recovery later · KairFlow's chart library (recharts) and visual language · Kair Chat = donation messages + live chat view (not built yet).

## What changed
| Area | Change |
|---|---|
| **Overview** | Figures come from a new owner-only database function (`dashboard_overview`), not from summing 200 rows in the browser. Period presets (today … all time, in Africa/Nairobi time), gross / refunded / fees / net, count, average, unique and returning supporters, status counts, payment method breakdown, daily chart. |
| **Money definition** | Counts only **verified** payments: status `succeeded`, or `refunded` after having succeeded, by `paid_at`. Net = gross − refunded − fees. Failed, pending, abandoned and needs-review payments appear only in the status counts. |
| **Donations** | Server-side search (name, email, reference, message), status, period and payment-method filters, pagination (50 per page, "Load more"), per-row details (reference, fee, refund, link, Paystack id, review note). Search input is stripped of filter syntax. Still no way to mark a payment successful by hand. |
| **Payment method** | The Paystack `channel` is recorded after a verified success (best effort: a failure here can never affect settlement). Older donations show "Not recorded"; they are not backfilled. |
| **Donation Links** | New `donation_links` table, owner RPC `save_donation_link`, public page at `/l/<slug>`. A link only changes the suggested amounts, min/max and message box **inside the creator's own limits**; checkout, creator and currency are still decided by the server. Unknown, disabled or malformed links are 404, and a DB error fails closed. Links are disabled, never deleted; slugs never change. Per-link count and total. |
| **Settings** | Editable public display name and bio through a validated RPC (`save_profile`). This is how the creator-facing name becomes "Kairegi" without touching the slug, UUID or any URL. |
| **Dependency** | `recharts` (same as KairFlow). Unverified offline: run `npm install`. |

## Server changes in the payment path (kept small, all tested)
`donate` resolves the optional link and applies `effectiveConfig` (clamped to creator limits); `donation_links.link_id` is stored on the donation. `settleByReference` records the channel after a
successful settlement. `parseVerify` accepts only a short lowercase token as a channel. The settlement RPC, webhook state machine and refund logic are untouched.

## Verification (real results)
- `npm test`: **124 pass, 0 fail** (103 before this phase + 21 new). New tests cover links (404s, limits, clamping, message box, fail-closed), channel recording, date ranges (timezone and DST), search sanitising, link form conversion.
- **Mutation checks**: injecting each of these defects makes a test fail: a link widening the creator's limits; an unknown link silently falling back to the default page; a channel-recording failure breaking settlement; a link without a message box still storing a message.
- Render checks of 10 view states with sample data (loading, empty, error, populated, editing). Includes a hostile `<img onerror>` message, which stays inert text. The check was confirmed able to fail.
- Real Chromium screenshots of Overview, Donations (with detail row) and Links: `docs/screenshots/phase-b-*.png`. One layout bug (stat cards wrapping, a hole in the panel grid) was found from them and fixed.

## Not verified
- **The SQL was never executed** (no Postgres here): hand-reviewed only. Run the checks in DEPLOYMENT §1b on a staging project.
- **`recharts` is stubbed** in the render checks, so the real chart (axes, tooltip, colours, the "View data" table) is **unverified**; `vite build` and `npm install` also could not run.
- The donation page at `/l/<slug>` and the updated checkout flow were exercised only through the server handlers, not in a browser or against Paystack.
- Accessibility of the new filters/tables was designed (labels, `aria-live` counts, `aria-expanded` on details) but not tested with assistive technology.
- Dashboard figures were never compared against real data; compare them with Paystack's dashboard after deploying.

## Next (needs your approval)
Phase C: Supporter Messages, per `DESIGN_SUPPORTER_MESSAGES.md`. It needs: the second migration applied, an answer on emailed claim links, and a push-notification (VAPID) key pair you generate.
