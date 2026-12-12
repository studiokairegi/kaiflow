# Audit: Phase B (Overview, Donations, Donation Links, Settings)

Audited against the code in `kairegi-donations-phase-f-audit-a-fixes.zip`, not against the Phase B report. Behaviour was checked by running the **real** `DashboardApp` and its Overview, Donations and Links sections in headless Chromium against a stub Supabase client that implements ordering, paging, counting and filtering (`docs/audit/phase-b/probe-b.mjs`, evidence zip). Numeric claims were checked by calling the real helper modules. **No product code was changed by this audit.**

## 1. Verdict

Phase B's design is sound where it matters most. Money is computed on the server from verified payments only, owner-only, in the creator's time zone. Link limits are clamped to the creator's own limits and fail closed. The search box cannot alter the query structure. Stale responses are discarded. Donor text is rendered as plain text.

It has **15 findings, none of them security or data-loss problems**. Six are Medium and worth fixing before you rely on the dashboard:

1. **The Overview's money figures can fail to add up on screen.** Figures are rounded to whole shillings, but Paystack fees are usually fractional. One KES 500 donation with a KES 7.50 fee reads *Gross 500, Fees 8, Net 493*. For a page you are meant to reconcile against Paystack, that is the most important finding.
2. **"Load more" on Donations shows a row twice when a donation arrives meanwhile**, which is exactly when you are live on stream (verified, with a React duplicate-key warning).
3. **Search cannot find names with an apostrophe**: "Ng'ang'a", "Wang'ombe" and "Kang'ethe" are searched as "Ng ang a", which can never match.
4. **The Overview's own 30-second timer ignores hidden tabs**, so the Phase A fix that reduced hidden-tab polling is mostly undone on the landing section (verified: +3 requests in 90 s while hidden).
5. **The "Donations over time" chart omits days with no donations**, so quiet days vanish and bars sit evenly spaced regardless of the calendar.
6. **Per-row "Details" buttons are all announced as "Details"**, so a screen-reader user cannot tell rows apart.

Two things in the Phase B report are *accurate but incomplete*: "search input is stripped of filter syntax" (true, and it strips too much, finding B-3) and "accessibility was designed but not tested" (now partly tested, finding B-6).

## 2. Findings

| ID | Severity | Finding | How verified |
|---|---|---|---|
| B-1 | **Medium** | Money shown in whole shillings: Gross / Fees / Net do not add up; cents hidden everywhere | Real browser (Overview) and real `formatMoney` |
| B-2 | **Medium** | "Load more" duplicates a row if a donation arrives between pages; duplicate React keys | Real browser, stub with live insert |
| B-3 | **Medium** | Search strips apostrophes, so common Kenyan names cannot be found | Real `sanitizeSearch`; real browser (filter string sent) |
| B-4 | **Medium** | Overview polls every 30 s in a hidden tab (Phase A fix incomplete) | Real browser with a fake clock |
| B-5 | **Medium** | Daily chart has no zero-filled days and no bucketing for long periods | SQL and `charts.jsx` code; chart not renderable offline |
| B-6 | **Medium** | Row buttons all named "Details"; no `scope` on `<th>`; Links "Edit" unnamed, focus not moved to the form | Real browser (names, `scope`); code (focus) |
| B-7 | Low | The link-address field cannot be typed with a hyphen (only pasted or auto-filled) | Real browser |
| B-8 | Low | Suggested amounts: `"abc"` is stored as `NULL`, `"200.5"` fails with a raw database error | Real helper (`[200,null]`); database cast error deduced, not run |
| B-9 | Low | The Donations list never refreshes while open | Code |
| B-10 | Low | Period semantics are mixed and only partly explained in the UI | SQL and code |
| B-11 | Low | Net assumes Paystack keeps its fee on a refunded payment | Unverified assumption |
| B-12 | Low | Lists show browser-local times while the Overview buckets by Nairobi days | Code |
| B-13 | Low | Sign-out does not clear in-memory dashboard data | Code (belongs to the Phase A shell) |
| B-14 | Low | Unknown or disabled link shows a bare "Not found" | Code |
| B-15 | Low | Aggregates rescan all verified donations on every call (no measurement possible) | SQL |

### B-1 Money rounding (Medium)

`formatMoney` (and `money` in `api.js`, a second copy of the same code) uses `maximumFractionDigits: 0`. Paystack fees are a percentage of the amount, so fees and refunds are usually fractional shillings. The Overview computes Net as gross − refunded − fees exactly, then rounds each number separately for display.

Measured in the real Overview with one KES 500 donation and a KES 7.50 fee (1.5% is my illustration, not Paystack's published rate; any percentage fee on a typical amount behaves this way):

```
Gross donations  Ksh 500
Paystack fees    Ksh 8      (exact 7.50)
Net              Ksh 493    (exact 492.50)       500 − 8 = 492, not 493
```
With three such donations: Gross 1,500, Fees 23 (exact 22.50), Net 1,478 (exact 1,477.50); 1,500 − 23 = 1,477. The Donations row details show the Paystack fee the same way, hiding the cents. Fix: show two decimals whenever a value has a fractional part (or always for Fees, Refunded and Net), from a single shared formatter.

### B-2 Pagination while donations arrive (Medium)

Donations pages with `range(offset, offset + 49)` ordered by `created_at`. If a donation is inserted after page 1 loads, every later row shifts down by one and page 2 starts with a row already shown. Measured: 50 rows, a 61st donation arrives, "Load more" → 61 rows with **"Donor 11" shown twice** and React's duplicate-key warning. The Overview refreshes itself, but Donations does not (B-9), so this happens on a normal live-stream session. Fix: keyset paging (`created_at < last_created_at`, tie-broken by id) or de-duplicate by id when appending; plus a refresh (B-9).

### B-3 Search and apostrophes (Medium)

`sanitizeSearch` replaces `, ( ) % * \ : " ' ` ;` with spaces. That protects the query structure (the existing test shows `ann,status.eq.failed` becoming `ann status.eq.failed`, which is a single `ilike` term and cannot add a condition; I did not run injection strings against a live PostgREST), but it also removes the apostrophe, which is not special in PostgREST filter syntax. Measured: `Ng'ang'a` → `Ng ang a`; the filter sent to the database was `donor_name.ilike.%Ng ang a%,…`. Names such as Ng'ang'a, Wang'ombe and Kang'ethe are common in Kenya and are stored intact (`cleanText` keeps apostrophes), so these supporters cannot be found. The existing test pins the stripping as intended behaviour. Fix: stop stripping `'` and update that test. (PostgREST's treatment of `'` is from its documented syntax, not run against a live server; confirm on staging.)

### B-4 Overview polling in a hidden tab (Medium)

`Overview` runs its own `setInterval(fetchIt, 30000)` with no visibility check. Measured with a fake clock: in a hidden tab, 90 seconds produced **+3 `dashboard_overview` calls** (the shell's unread call +6, as designed). Because Overview is the default section, the Phase A saving is mostly lost in practice. Fix: use `startPolling` here too, with no work in a hidden tab (the Overview need not update unseen), refreshing on return.

### B-5 Daily chart (Medium)

`dashboard_overview` builds `daily` with `group by day`, so **only days with donations are returned**; `charts.jsx` maps them one-to-one onto a category axis. A quiet month looks the same as a busy one, because bars are evenly spaced regardless of the gaps. For 6 months, 12 months or all time it is one bar per active day. Fix: zero-fill days (a `generate_series` in the function, or in the client) and bucket by week or month for long periods. Not rendered here: `recharts` is not installable offline, so the visual itself is unverified (code and data shape are what this finding rests on).

### B-6 Accessibility of the new tables and forms (Medium)

Measured in the real Donations table: the per-row buttons are named `["Details","Details","Details"]`; none of the six `<th>` has `scope`. In Links every card has an unnamed "Edit", and (code) pressing Edit scrolls to the form but leaves focus on the Edit button. Fix: `aria-label={`Details for ${name}, ${amount}`}`, `scope="col"`, `aria-label` on Edit, and focus the Name input after Edit.

### B-7 to B-15 (Low)

- **B-7** `slugify` strips a trailing hyphen on every keystroke, so typing `summer-drive` yields `summerdrive` (measured); pasting works, and typing the *name* auto-fills correctly, so most people never notice.
- **B-8** The form turns `"200, abc"` into `[200, null]`; the database check passes `NULL` (the range test compares `NULL` and never raises) and stores it. The public page filters it out (`publicSuggestedAmounts`), so donors are safe, but the owner is never told, and a link whose only entry is invalid shows no suggested chips and no fallback to the creator's. `"200.5"` should fail the `::integer` cast with a raw database message (deduced, not run). Fix: validate in the form, and reject non-integer or `NULL` elements in `save_donation_link`.
- **B-9** No polling or refresh button on Donations; the total and rows go stale while the Overview updates.
- **B-10** Money is by `paid_at`; Payment activity and the Donations list are by `created_at`; Donations shows all statuses by default, so "N records" is not the Overview's "Donations". A refund is attributed to the period of the **original payment**, not the refund date. "Returning" means "has ever donated more than once" and can change for a past period as new donations arrive. All of this is in the SQL comments; label it in the UI.
- **B-11** Net assumes Paystack keeps its fee on a refunded payment (a fully refunded donation shows Net = −fee). I could not confirm Paystack's policy offline; check with a test-mode refund.
- **B-12** `toLocaleString()` and `toLocaleDateString()` use the browser's time zone and locale; the Overview buckets by Africa/Nairobi.
- **B-13** After sign-out, `rows` and `creator` stay in memory (cross-user exposure needs a second account, which sign-ups-off prevents). Reset state on sign-out.
- **B-14** An unknown or disabled `/l/<slug>` shows only "Not found" in a bare card, with no way back to the default page.
- **B-15** `repeat_emails` scans every verified donation on each call and `ilike` search scans; fine now, but unmeasurable without Postgres, and the Overview calls it every 30 s.

## 3. What was claimed and what holds

| Phase B claim | Result |
|---|---|
| Figures from a server function, not a 200-row browser sum | **Holds** (RPC; not executed, see Phase F suite) |
| Money = verified payments only, by `paid_at`; net = gross − refunds − fees | **Holds as defined**; display rounding breaks the reading (B-1); fee-on-refund assumption unverified (B-11) |
| Time zone handling (Nairobi, DST) | **Holds** (unit tests; rendered in the real UI) |
| Search "stripped of filter syntax" | **True, over-strict** (B-3); injection attempt could not add a condition |
| Pagination 50 per page with "Load more" | **Works, but duplicates under live inserts** (B-2) |
| Per-row details | **Holds**; naming gap (B-6) |
| Link limits clamp to creator limits; unknown, disabled and malformed links are 404; fail closed | **Holds** (`effectiveConfig`, handler tests; `publicSuggestedAmounts` also drops invalid stored amounts) |
| Links disabled, never deleted; slugs fixed | **Holds** |
| Settings name and bio validated server-side | **Holds** (`save_profile`, length and control-character checks) |
| Stale responses ignored | **Holds** (request counters in Overview and Donations; verified by reading, not stressed) |
| Hostile message stays inert text | **Holds** (React text nodes; no `dangerouslySetInnerHTML`) |
| Chart has a "View data" table | **Present in code**; not rendered here |
| "Accessibility designed but not tested" | **Now partly tested**; findings B-6 |
| "Dashboard figures never compared against real data" | **Still true**; do this first on staging |
| `npm test`: 124 pass | **Superseded**: 464 pass today, and the 653 database assertions have still never run |

## 4. Not verified

- Any SQL (the Phase F suite is written but has never executed).
- The `recharts` chart (axes, tooltip, colours, long-period readability).
- Paystack's real fee and refund behaviour (B-1 and B-11 depend on it).
- PostgREST's handling of `'` in an `or` filter, and the `"200.5"` cast error.
- Performance at scale (B-15).
- Screen readers; Safari and Firefox.

## 5. Suggested fix order

| Order | Items | Effort | Why |
|---|---|---|---|
| 1 | B-1 (formatter, both copies) | ~10 lines plus a test | The Overview is for reconciliation; it must add up |
| 2 | B-2 and B-9 (keyset paging, refresh) | ~25 lines | Breaks during the exact use case (live streaming) |
| 3 | B-3, B-4 | ~10 lines | Search finds real names; Phase A fix actually holds |
| 4 | B-5 (zero-filled days, weekly or monthly buckets) | SQL plus a few lines | Honest time axis |
| 5 | B-6, B-7, B-8 | Small each | Accessibility and input validation |
| 6 | B-10 to B-15 | Labels and tiny changes | Clarity and hygiene |

After the fixes I would extend `scripts/browser-checks.mjs` with the Phase B probes in this audit (they already run in the same harness style), so each one becomes a permanent regression check. I can apply any of these on request.

## 6. Resolution (fixes applied after this audit)

Every finding that was confirmed by a run or by the code is fixed, except two that cannot be fixed responsibly (B-11, B-15, below). Static and unit checks run in `npm test` (**494 passing**, up from 464). The behaviours a unit test cannot see run in a real Chromium with `npm run check:browser` (**85 of 85 passing**, up from 46). I reverted each fix in a scratch copy and confirmed the browser checks fail: **14 reversions, 14 caught**.

| ID | Fix | Where | Verified by |
|---|---|---|---|
| B-1 | One shared formatter shows every value **exactly**: whole shillings without decimals, anything else with two. `api.js` `money()` now delegates to it (two copies could drift) | `format.js`, `api.js` | `tests/dashboard-money.test.js`, including a property over 2,000 random cases: displayed gross − refunded − fees always equals displayed net, to the cent; browser: Overview reads gross 700, fees 10.50, net 689.50 and adds up |
| B-2 | Donations pages by `created_at` (inclusive cursor, ties broken by id) and merges by id, instead of offset paging | `paging.js`, `Donations.jsx` | `tests/dashboard-paging.test.js` (reproduces the old duplicate, then proves the new approach never shows a row twice or misses one with arrivals between pages); browser: 60 distinct rows after a live insert, no React warning |
| B-3 | Any apostrophe (straight or curly) in a search becomes the single-character wildcard `_`, so "Ng'ang'a" finds both spellings; filter-structure characters are still removed | `ranges.js` | `tests/dashboard-ranges.test.js` (including an SQL `ILIKE`-equivalent match of both spellings); browser: filter sent is `%Ng_ang_a%`; `ann,status.eq.failed` still adds no filter |
| B-4 | The Overview uses the same visibility-aware polling as the shell: nothing in a hidden tab, refresh on return | `Overview.jsx` | Browser: 0 calls in 90 s hidden (was +3), unread count still kept current, refresh on return |
| B-5 | Chart periods are filled with zeros and grouped by day (up to 62 days), week (up to 200) or month. **Done in the client, not in SQL**, so no unexecuted database change was needed | `chartdata.js`, `charts.jsx`, `Overview.jsx` | `tests/dashboard-chartdata.test.js` (property: bucketing never changes totals, for every period); browser: 30 buckets, 28 explicit zeros, sums match the Overview, 12 months gives 12 to 13 monthly bars |
| B-6 | Row buttons are named "Details for <who>, <amount>" (and "Hide details for ..."); `scope="col"` on table headers (donations and chart data); Edit buttons named; **Edit moves focus into the form** | `Donations.jsx`, `charts.jsx`, `Links.jsx` | Browser: unique names, scope on every header, focus lands on the Name field |
| B-7 | A trailing hyphen survives while typing a link address and is removed when you leave the field or save | `linkform.js`, `Links.jsx` | `tests/linkform.test.js`; browser: typing `summer-drive` keeps it; `promo-` becomes `promo` on blur; typing the name still fills the address |
| B-8 | The form validates suggested amounts and limits **before** sending, in plain words ("Not understood: "abc""), checks against the link's own min and max as the database does, removes duplicates, and never sends `null` | `linkform.js`, `Links.jsx` | `tests/linkform.test.js`; browser: a bad entry shows the message and nothing is sent; a valid form sends `[200,500]` |
| B-9 | New donations appear on their own every 30 s while the tab is visible, with a "Refresh now" button; a hidden tab makes no donation queries and catches up on return | `Donations.jsx`, `polling.js` | Browser: appears within 30 s, 0 queries hidden, shows what arrived on return |
| B-10 | Labels say what each number is: "Refunds of payments made in this period", "returning (gave more than once, ever)", and "(every status, including unpaid attempts)" on the record count | `Overview.jsx`, `Donations.jsx` | Visible text; no behaviour change |
| B-12 | Lists use Nairobi time like the Overview, and say so | `format.js`, `Donations.jsx`, `Overview.jsx` | `tests/dashboard-money.test.js`; browser: with the browser set to Los Angeles, a row created at 00:00 UTC reads 03:00 on 1 Nov |
| B-13 | Signing out, or a different user signing in, clears donations, events, creator, settings and sign-in state from memory | `DashboardApp.jsx` | Browser: after sign-out no donor data on screen; a different user who signs in next sees only "Not authorised" |
| B-14 | A dead or disabled link says "This donation link is not available. It may have been turned off, or the address may be wrong." with a link to the main donation page. `getCreator` now carries the HTTP status | `api.js`, `DonatePage.jsx` | Browser, on the **real** `api.js` and `DonatePage` against a local server that answers 404 |

**Not fixed, on purpose:**
- **B-11** (net assumes Paystack keeps its fee on a refund). It is an unverified assumption, not a bug I can show. Check with a test-mode refund; if Paystack returns the fee, the formula in `dashboard_overview` needs one more term.
- **B-15** (aggregate cost at scale). It cannot be measured without Postgres; revisit when the Phase F suite has run and there is real data.
- **B-8, database side** *(since fixed by migration `20261116090000_link_amounts_no_null.sql`, see `docs/FIXES_AFTER_AUDITS.md`; never run)*. `save_donation_link` accepted a `NULL` array element if called directly. Donors are protected (`publicSuggestedAmounts` drops it) and the form no longer sends one, so the fix is a hardening of one SQL function. I did not change SQL that cannot be run here; it belongs in the first staging session, with a test in `05_owner_rpcs_dashboard`.

**Known limit, documented in the paging test:** if 50 or more donations share the exact same microsecond timestamp, the cursor cannot move past them (twelve sharing one is handled and tested). Real inserts cannot do this; a bulk import could.

**Visible changes, for a design decision:**
- Money shows cents when a value has them (Fees KES 7.50 instead of KES 8).
- Long periods in the chart are weekly or monthly bars.
- Donations has a "Refresh now" button and updates itself.
- The Donations page states that times are Nairobi time.
- The link form shows its error text sooner and more specifically.

**Harness notes:** `innerText` of a closed `<details>` is empty in Chromium (use `textContent`); once a link address is hand-edited the name stops overwriting it, by design, so autofill is tested on a fresh form.

**Still not verified:** the `recharts` chart itself (the browser checks use a stub; they verify the data and the accessible table, not the drawing), any SQL, Paystack's real fee and refund behaviour, PostgREST's treatment of `_` and of an apostrophe against a live server, screen readers, Safari and Firefox.
