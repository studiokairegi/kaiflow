# Phase E audit: findings, fixes and verification

Audited: the Chrome extension, `extension-api` and migration `20261114090000_chrome_extension.sql`.

| ID | Sev. | Finding | Fix | Proof |
|---|---|---|---|---|
| E-1 | Medium | A supporter message could be skipped for good when a lower event id committed after a higher one had been delivered and acknowledged (reproduced with two sessions). | Events are delivered only once more than 5 s old, so the cursor cannot pass an open transaction. | pgTAP 11 |
| E-2 | Medium | With more than 20 new donations the oldest 20 were announced and the baseline jumped to the newest, losing the rest (the report claimed the opposite). | A full batch moves the baseline only to the last donation announced. | pgTAP 11 |
| E-3 | Low–Med | `chrome.alarms.create` ran on every worker wake and replaces the alarm, restarting its schedule. | Create only if missing or wrong; always on install/update. | `extension-background` tests |
| E-4 | Low–Med | A wrong `EXTENSION_ORIGINS` made the extension fail silently (403 treated as offline). | Pairing, popup banner and a one-time notification show the exact origin to add. | background and popup tests |
| E-5 | Low–Med | The extension's search matched supporters' emails, so a device key could confirm an address. | The extension uses `_ext_list_conversations` (name and last message only, no email or supporter id). | pgTAP 11 |
| E-6 | Low | The baseline lost microseconds in the browser round trip, so the newest donation was returned on every poll. | Compared at millisecond precision. | pgTAP 11 |
| E-7 | Low | The popup said "Receiving" for a merely connected overlay, and that Kair Chat is not available. | Wording matches the dashboard. | popup test |
| E-8 | Low | A notification that failed to show was still acknowledged. | It is not acknowledged, the cursor stays, and it is retried. | background and core tests |
| E-9 | Low | "Disconnect" ignored a failed logout call. | It says so; a second press disconnects this browser anyway. | popup test |
| E-10 | Low | The revoke "!" badge vanished at the next 30 s tick. | It stays until the popup has shown the pairing screen. | background and popup tests |
| — | Low | No `minimum_chrome_version`. | `"120"`. | build test |

## Verification

- **PostgreSQL 16:** all 13 migrations apply on an empty database; all 11 pgTAP files pass; the new migration's rollback restores the previous state and re-applying is repeatable. The new tests fail against the pre-fix schema.
- **Node:** all tests pass, including a real-popup run in jsdom and eight mutation checks (each extension fix reverted in turn; the tests failed every time).

## Not verified

No real Chrome (the Chromium download was blocked here, so `extension/test/e2e.mjs` was updated and syntax-checked but not run), no OS notifications, no real Supabase or Deno, no screen reader. The alarm fix follows Chrome's documented `alarms.create` behaviour; its cadence in a real browser was not measured.
