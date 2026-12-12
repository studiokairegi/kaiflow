# Phase A report: design foundation and dashboard shell

**No database changes. No payment, webhook, overlay-feed or YouTube backend code was touched** (`supabase/` is identical to the previous delivery).
Nothing was deployed.

## What changed
| Area | Change |
|---|---|
| Design tokens | `src/tokens.css`: KairFlow's palette, fonts, radii (dark default, light follows the OS, `data-theme` override). Light "ok/warn" are derived for contrast; all other values are KairFlow's own. |
| Generic styles | `src/styles.css` lines for page, form, button, table, card re-themed to tokens. **Overlay, panel and stream-player rules are untouched**; the OBS alert font is pinned to the previous system font so stream visuals do not change. Buttons on the accent colour now use dark text (white on sky blue fails contrast). |
| Public donation page | Inherits the new tokens through the shared styles (no markup change). **Not visually verified** (see below). |
| Dashboard | Split from one 233-line file into `src/dashboard/`: shell (sidebar + mobile drawer), nine sections with real URLs (`/dashboard/overview` … `/dashboard/settings`), shared UI pieces, and a pure navigation module. `src/Dashboard.jsx` now just re-exports it. |
| Existing features | Overlay controls, alert style, goal, YouTube and donations table moved intact (same RPC calls and handlers). Small additions: confirmation before generating a new overlay link (it invalidates the OBS source), copy buttons, status chips, a theme setting (stored in this browser only). |
| Honest placeholders | Supporter Messages, Kair Chat and Live Gifting say plainly that they are not built; no invented data. Donation Links shows the one real link and says custom links are not available yet. |
| Dependencies | `@fontsource-variable/inter` and `@fontsource-variable/space-grotesk` (self-hosted fonts, so the CSP needs no Google Fonts allowance). **Unverified offline: run `npm install`.** |
| Headers | `public/_headers`: `no-store` also for `/dashboard/*`. |

Bare `/dashboard` renders Overview **without rewriting the URL**, because the Supabase magic-link session arrives in the URL hash. The YouTube OAuth return (`/dashboard?youtube=…`) lands on the YouTube section.

## Verification (real results)
- `npm test`: **103 pass** (98 previous + 5 navigation tests).
- Render smoke test (not shipped): all 9 sections × empty/sample data = 18 views rendered with the real components via `react-dom/server`; checks title, exactly one `aria-current`, no `undefined`/`NaN`, and that message HTML is escaped. The harness was mutation-checked (it fails when a title is broken).
- Headless Chromium screenshots of the real components + real CSS at 1280px (dark and light) and 390px (with the drawer open): `docs/screenshots/`. One real bug found and fixed from them: the mobile drawer covered the menu button.
- `tsc --strict` on server modules, esbuild parse of all 28 frontend files, bundle-resolution check, secret scan: pass.

## Not verified
- **`vite build`, `npm install` of the new font packages, and a real browser run of the app** (no network). Screenshots use the fallback font because the font packages are not installed here, so they show layout and colour, not final typography.
- The public donation page and thank-you page were **not** re-rendered visually.
- Keyboard and screen-reader behaviour was designed (skip link, landmarks, `aria-current`, Escape closes the drawer, focus ring) but not tested with assistive technology.
- Data in the screenshots is sample data.

## Known limits carried forward to Phase B
Overview totals still use the latest 200 records (labelled as such). Server-side aggregation, date filters, search, payment method and real donation links need database work and are Phase B.
