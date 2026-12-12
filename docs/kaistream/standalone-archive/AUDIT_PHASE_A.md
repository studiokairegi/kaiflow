# Audit: Phase A (design foundation and dashboard shell)

Audited against the code in `kairegi-donations-phase-f.zip`, not against the Phase A report. Where I could, I ran things in a real Chromium instead of reading the CSS. Every number below comes from a script in `docs/audit/phase-a/` (evidence zip), which can be re-run. **No product code was changed by this audit.**

## 1. Verdict

Phase A's structure is sound: tokens, nine routed sections, a pure navigation module, shared UI pieces, a working skip link, `aria-current`, in-app focus handling, reduced-motion support, a transparent overlay, and a sign-in form that does not reveal who owns the account. In dark theme every text colour passes WCAG AA.

It has **13 findings, none of them security or data problems**. The ones that matter most:

1. **Light theme fails WCAG AA on 10 text-colour pairs, including the donor-facing primary button (3.57:1) and every link (3.33:1).** The public donation page follows the donor's OS setting, so this hits the page that earns money. The Phase A report's claim that buttons "now use dark text" is true only for dark theme.
2. **On phones, the closed menu drawer leaves nine invisible links in the keyboard tab order.**
3. **Every donor downloads the whole dashboard.** 65.7 KB of the 96.9 KB (minified) of our own code is dashboard code, plus the recharts library, which I could not measure offline.
4. **If sign-in email fails to send, the owner is told it is on its way.** SMTP for sign-in emails is a listed manual setup step, so a failure on first setup is plausible.

One thing I suspected and **ruled out by measurement**: that the global `color-scheme` would make the OBS overlay opaque (section 4, A-9).

## 2. Findings

| ID | Severity | Finding | How verified |
|---|---|---|---|
| A-1 | **High** | Light theme: 10 text-contrast failures (primary button, links, muted text, placeholder, table headers, info chip, tier-3 amount) | Computed from tokens **and** measured on rendered elements; both agree |
| A-2 | Medium | Input and button borders are 1.1 to 1.8:1 in **both** themes (WCAG 1.4.11 asks 3:1) | Computed and rendered |
| A-3 | Medium | Closed mobile drawer: 9 invisible tab stops | Real Chromium, 390px wide |
| A-4 | Medium | Drawer focus: Escape strands focus in a hidden drawer; focus escapes behind an open one | Real Chromium |
| A-5 | Medium | `CopyField` input is announced as "Overlay link Copy Overlay link" | Real Chromium accessibility tree |
| A-6 | Medium | Sign-in swallows delivery errors; owner told "on its way" when it is not | Code reading (needs Supabase to run) |
| A-7 | Medium | Dashboard code (and recharts) bundled into the public donation page | esbuild metafile on our code; recharts not measurable |
| A-8 | Low | Theme flash for visitors whose chosen theme differs from their OS | Structure (CSS blocks paint, theme is set by a deferred script) |
| A-9 | Low | Overlay is fully opaque for the first paint, until React adds `body.overlay` | Measured: alpha 255 before, 0 after |
| A-10 | Low | One static page title for every dashboard section | Code (`document.title` is only touched for the unread count) |
| A-11 | Low | 15-second polling continues in background tabs | Code |
| A-12 | Low | No `noindex` on dashboard, overlay, panel, messages, thanks | `public/_headers` |
| A-13 | Low | Current-page marker in the sidebar is a box-shadow, which forced-colors mode removes | Shadow computed as `none` under forced colors; whether the faint tint still renders is not verified |

### A-1 Light-theme contrast (High)

Of 37 pairs checked per theme, dark theme has 3 failures, all borders (A-2). **Light theme has 13 failures: 10 text pairs (below) and the same 3 borders (A-2).** The same values come out when computed from the tokens and when measured on rendered elements.

| Pair (light theme) | Ratio | Needs |
|---|---|---|
| Primary button, white on `#1b8fd0` (also `.chip.on`, skip link) | **3.57** | 4.5 |
| Links (`a`) and `.dx-linkbtn`, accent on page / panel | **3.33 / 3.57** | 4.5 |
| Muted text on page / field / hover (secondary text, table headers, hints) | **4.27 / 4.04 / 3.89** | 4.5 |
| Placeholder text on field | **4.04** | 4.5 |
| Info chip, accent on its own 10% tint | **3.18** | 4.5 |
| Tier-3 amount in Kair Chat (`--kf-violet-b`, a dark-theme value left unchanged) | **3.45** | 4.5 |

Why it matters: the donation page's "Donate" button and links are exactly these elements, and `auto` follows the donor's OS, so every donor on a light phone sees them. The Phase A report said "all other values are KairFlow's own", which explains the cause: these are inherited KairFlow light values that were not validated, only ok/warn were.

The palette is shared with KairFlow on purpose, so I did not change it. **Candidate values that pass** (computed, not applied): `--kf-accent` light `#1b8fd0` → `#1673a7` (link 4.83, white-on-accent 5.18, chip 4.53); `--kf-muted` light `#6b7782` → `#616c76` (4.98 on page, 4.54 on hover); `--kf-violet-b` light → `#7c63d7` (4.54 on white). Decision for you: change both apps' light accent, or keep KairFlow's and override only here.

### A-2 Control boundaries (Medium)

Input border vs its fill is **1.18:1 (dark)** and **1.12:1 (light)**; button borders vs panel are **1.80 (dark)** and **1.56 (light)**. WCAG 2.1 SC 1.4.11 asks 3:1 for the visual information needed to identify a control. Inputs are findable by fill and position, so this is debatable for AA, but a low-vision user sees almost no box. Candidate: a separate control-border token, light `#878b91` (3.42 vs panel, 3.01 vs field), dark `#677276` (3.46 / 3.00).

### A-3 Closed drawer is still focusable (Medium)

At 390px wide the drawer is hidden only with `transform: translateX(-102%)`. Pressing Tab from the top of the page goes: skip link, menu button, then **nine links that are off-screen** (computed `visibility: visible`), then the page content. A keyboard user loses focus on nine invisible stops, every time. Applies to any window under 860px, including tablets and narrow desktop windows.

Fix (CSS only):
```css
@media (max-width: 860px) {
  .dx-side { visibility: hidden; transition: transform .18s ease, visibility 0s .18s; }
  .dx-side.open { visibility: visible; transition: transform .18s ease; }
}
```

### A-4 Drawer focus management (Medium)

Verified: opening the drawer keeps focus on the toggle (acceptable), but Tab then walks out of the open drawer into the page behind it after 10 stops; **pressing Escape closes it but leaves focus on a link inside the now-hidden drawer**, so focus is lost. Fix: on every close path (Escape, scrim, link) call `toggleRef.current.focus()`; while open, mark the main region and top bar `inert` (React 18 needs the attribute set through a ref).

### A-5 `CopyField` accessible name (Medium)

The label wraps the input, the Copy button and the status line, so the label's text includes the button's `aria-label`. A screen reader announces the field as **"Overlay link Copy Overlay link"**. Used for the overlay link, panel link and similar. Fix: render a real `<label htmlFor>` for the input only and move the button and status outside it.

### A-6 Sign-in hides delivery failures (Medium)

`signInWithOtp(...)` returns `{ error }` rather than throwing, and the code ignores it (the `.catch(() => {})` does not fire for API errors, which come back as a value), then always shows "a sign-in link is on its way". If SMTP is not configured (a listed manual step) or Supabase rate-limits, the owner waits for an email that was never sent. Non-enumeration is correct and worth keeping, but it does not require hiding transport failures:
```js
const { error } = await supabase.auth.signInWithOtp({ email, options: { emailRedirectTo: window.location.origin + '/dashboard', shouldCreateUser: false } });
if (error && (error.status === 429 || error.status >= 500)) setProblem('We could not send the link right now. Try again in a few minutes.');
else setSent(true);   // unknown address (a 4xx) still looks identical to success
```
Not executed here (needs Supabase).

### A-7 Dashboard in the public bundle (Medium)

`main.jsx` imports `Dashboard` statically, so there is one bundle for every route. Our own code, minified: **dashboard 65.7 KB (68%)**, donation and thanks pages 9.5 KB, chat 7.9 KB, overlay and panel 6.4 KB, other 7.4 KB. `recharts` (the largest dependency, used only by the dashboard) is pulled in too; `vite build` has never run, so its size is unmeasured. Donors, often on mobile data, download the owner's admin UI to see a 9.5 KB page. Fix: `React.lazy(() => import('./Dashboard.jsx'))` with `Suspense`, and the same for the overlay, panel and supporter-chat routes; the route is already decided before render, so this is a few lines.

### A-8 Theme flash (Low)
`applyTheme()` runs from the module script. The CSS in `<head>` blocks first paint but the script does not, so a visitor who chose Light on a dark OS (or the reverse) can see one frame of the wrong theme. Visitors on `auto` are unaffected (CSS media query). Fix: a one-line external `public/theme-init.js` loaded in `<head>` (allowed by the CSP, `script-src 'self'`).

### A-9 Overlay opaque until React mounts (Low) and the hypothesis that did not hold
Pixel alpha with a transparent base colour (what an embedded OBS source has): as shipped, with `body.overlay` present, **0 in dark and in light OS mode (fully transparent)**. So the worry that the global `color-scheme: dark/light` would make the canvas opaque **did not happen in this Chromium**. (OBS ships its own CEF build, which I could not test.) What is real: before React's effect adds `body.overlay`, the page is **alpha 255**, one opaque dark frame whenever OBS loads or refreshes the source. Fix: set the class synchronously in `main.jsx` before rendering and add `html.overlay, html.overlay body { background: transparent !important; }`. Measured with that CSS: 0.

### A-10 to A-13 (Low)
- **A-10** `index.html` has one static title ("Support Studio Kairegi"), the dashboard sets only the unread count, and the owner's display name is "Kairegi". Screen-reader and tab users cannot tell sections apart (WCAG 2.4.2). Set `document.title = "<Section> · <name>"` in the shell.
- **A-11** `load()` runs every 15 s (donations, events, creator, unread, and an Edge Function call for YouTube status) even in a hidden tab. The status action reads the database through `store.status` and I found no Google call in that path, so this is wasted requests rather than quota. Pause on `visibilitychange`.
- **A-12** Add `X-Robots-Tag: noindex` for `/dashboard/*`, `/overlay/*`, `/panel/*`, `/messages`, `/thanks` in `public/_headers`. Overlay and panel URLs contain a secret token.
- **A-13** `.dx-side a.on` marks the current page with `box-shadow`, which forced-colors mode sets to `none` (verified). `aria-current` still tells screen readers. Add `@media (forced-colors: active) { .dx-side a.on { outline: 2px solid Highlight; } }`.

## 3. What was claimed and what holds

| Phase A claim | Result |
|---|---|
| Dark default, light follows OS, `data-theme` override, storage guarded | **Holds** (`theme.js`, tokens) |
| Buttons on accent use dark text for contrast | **Partly false**: dark theme only. Light theme is 3.57:1 (A-1) |
| "Light ok/warn derived for contrast; all other values KairFlow's own" | **True, and the cause of A-1**: the inherited light values were not validated |
| Overlay, panel and stream-player rules untouched; OBS font pinned | **Holds**: rules intact, overlay transparent once mounted (A-9 for first paint) |
| Skip link, landmarks, `aria-current`, Escape closes drawer, focus ring | **Mostly holds**: skip link is the first Tab stop; one `aria-current`; global `:focus-visible` ring passes 3:1 on bg and panel in both themes; Escape closes. But see A-3, A-4 |
| In-app navigation moves focus to the main region | **Holds** (verified) |
| Reduced motion respected | **Holds** (drawer transition removed) |
| Bare `/dashboard` keeps the URL so the magic-link hash survives | **Holds** (`parseDashboardPath`) |
| Sign-in does not reveal who has an account; sign-ups disabled in code | **Holds** (`shouldCreateUser: false`, same message). Delivery errors are hidden too (A-6) |
| Self-hosted fonts, CSP needs no Google Fonts | **Plausible, unverified** (packages never installed; `font-src 'self'` is in the CSP) |
| Existing features moved intact | **Not verifiable** from this zip (the original source is not in it) |
| "Not verified: keyboard behaviour" | **Now partly verified** for the shell, with the results above. Screen readers still not tested |

## 4. Not verified

- OBS's own embedded browser (only Chromium 1243 was tested).
- Real screen readers (the Chromium accessibility tree was used, which is not the same as NVDA or VoiceOver).
- `vite build` output and the recharts size; Inter and Space Grotesk loading in a built app.
- Forced-colors rendering beyond computed styles; Safari and Firefox.
- A-6 against a real Supabase project.
- Whether the shell's behaviour changed from the pre-Phase-A dashboard (no baseline available).

## 5. Suggested fix order

| Order | Items | Effort | Why |
|---|---|---|---|
| 1 | A-1 (decision on palette), A-7 | A token edit plus ~10 lines | Hits every donor: legibility and page weight |
| 2 | A-6 | ~5 lines | Prevents a confusing lockout on first setup |
| 3 | A-3, A-4, A-5 | CSS plus ~20 lines | Keyboard and screen-reader correctness of the dashboard |
| 4 | A-2, A-9, A-8, A-10, A-12, A-13 | Small each | Polish and hygiene |
| 5 | A-11 | ~5 lines | Saves requests |

All of it is under a day of work. After A-1 to A-5 I would add a Playwright test that repeats the Tab-stop and name checks, since those regressions cannot be seen by any test in the project today (the static lint from Phase F cannot catch them).

I can apply any of these on request, starting with the ones that need no design decision (A-3 to A-13).

## 6. Resolution (fixes applied after this audit)

All 13 findings are fixed. Each fix has a regression check that **fails when the fix is reverted** (shown by mutation: 12 reversions, 12 caught). Static checks run in `npm test` (464 passing, up from 436). The behaviours a unit test cannot see run in a real Chromium with `npm run check:browser` (**46 of 46 passing**; needs `esbuild`, `playwright` and a Chromium build, which are not project dependencies).

| ID | Fix | Where | Verified by |
|---|---|---|---|
| A-1 | Light theme only: `--kf-accent` `#1b8fd0` to `#1673a7`, `--kf-muted` `#6b7782` to `#616c76`, `--kf-violet-b` to `#7c63d7`. **Dark theme untouched.** I took the "override only here" option, so KairFlow's own palette is unchanged | `src/tokens.css` | `tests/contrast.test.js` (all 36 pairs, both themes, plus a check that the two copies of the light block cannot drift); browser: rendered ratios 4.84, 5.00, 5.19, 4.73 |
| A-2 | New `--kf-control-border` (dark `#6a777c`, light `#848a90`) on input and button outlines. Values were adjusted from my audit's candidates after the test showed one sat at 2.998:1 | `tokens.css`, `styles.css` | Same test; browser: rendered border vs field 3.21 (dark), 3.08 (light) |
| A-3 | Closed drawer is `visibility: hidden` (flips after the slide-out), so it leaves the tab order and the accessibility tree | `dashboard.css` | Browser: 0 Tab stops inside the closed nav (was 9) |
| A-4 | Escape and scrim click return focus to the menu button; the page behind is `inert` while the drawer is open; widening the window closes it | `Shell.jsx` | Browser: 6 checks, including 16 Tab presses never reaching the page behind |
| A-5 | `<label htmlFor>` for the input only; button and status moved outside it | `ui.jsx` | Browser: input name is exactly "Overlay link" (was "Overlay link Copy Overlay link") |
| A-6 | Sign-in distinguishes "could not send" (429, 5xx, network) from everything else; an unknown address (4xx) still looks identical to success. Also disables the button while sending | `signin.js`, `DashboardApp.jsx` | `tests/signin.test.js`; browser: 5 scenarios on the real `DashboardApp` |
| A-7 | `Dashboard` and `SupporterChatPage` load on their own routes (`React.lazy`), with reload-once recovery if a chunk is missing after a deploy. Donation, thanks, overlay and panel stay in the main bundle on purpose | `main.jsx`, `lazyRoute.js`, `reloadOnce.js` | `tests/code-splitting.test.js`; esbuild split: **main entry 96.9 KB to 16.4 KB**, dashboard 64 KB in its own chunk |
| A-8 | `public/theme-init.js` applies the saved theme before first paint (external file; the CSP forbids inline scripts) | `index.html`, `public/theme-init.js` | `tests/theme-init.test.js`; browser: saved Light on a dark OS paints light first (and dark without the script) |
| A-9 | `overlay` class added to `<html>` synchronously before React; `html.overlay` is transparent | `main.jsx`, `styles.css` | Browser: pixel alpha 0 on first paint in dark and light OS modes (alpha 255 without the fix) |
| A-10 | Title is "(unread) Section · Name", updated on navigation; restored on unmount | `DashboardApp.jsx` | Browser: "(3) Overview · Kairegi", then "(3) Donations · Kairegi" |
| A-11 | **Refined, not as written in section 2:** a hidden tab still runs the one cheap unread call (it drives the title badge), and skips the other four; returning to the tab refreshes everything. Simply pausing would have broken the badge the creator relies on while in another tab | `polling.js` | `tests/polling.test.js`; browser: in a hidden tab, 2 ticks gave +2 unread calls and +0 donations / YouTube calls. The naive pause version fails this check |
| A-12 | `X-Robots-Tag: noindex, nofollow` on dashboard, overlay, panel, messages, thanks; a test fails if the donation page's global block ever gets it | `public/_headers` | `tests/headers.test.js` |
| A-13 | Outline marker under `forced-colors: active` | `dashboard.css` | Browser (forced colors emulated) |

**Visible changes, for a design decision:** in light theme, links and the primary button are a slightly deeper blue and muted text is slightly darker; in both themes the outlines of inputs and buttons are more visible. If you would rather keep KairFlow's exact light palette, edit `tokens.css` and relax the matching expectations in `tests/contrast.test.js`; the test exists so that choice is made deliberately.

**Harness limitations found and fixed on the way (not product bugs):** pages loaded with `setContent` have an opaque origin where `localStorage` throws, and `file://` pages cannot `pushState`, so the browser checks serve the harness over HTTP with an index.html fallback, like Cloudflare Pages.

**Still not verified:** OBS's own embedded browser, real screen readers, Safari and Firefox, the built app (`vite build` has never run), and the sign-in change against a live Supabase project (the stub returns the same shapes supabase-js documents, but it is a stub).
