# Phase 2 review fixes

Fixed in place in the three Phase 2 migrations (they had not been applied to any real database). Each fix has a regression test (`review R1..R8` in `supabase/tests/finance_v3/security.test.sql`).

| # | Problem | Fix |
|---|---|---|
| R1 | Idempotency hash ignored `provider` / `provider_ref`; same key + other reference silently returned the first entry | Both are part of the request hash; a mismatch raises V3021 |
| R2 | A retry of a successful post failed if an account was deactivated since | The hash covers the request as supplied, and the replay lookup runs before line validation |
| R3 | `payment_clearing` (1050) was base-currency only, so foreign provider payments could not post | 1050 is currency-unrestricted (default chart, existing unused accounts updated); the unbalanced-currency message now explains the per-currency rule. Bank/cash accounts stay base-only: a studio that holds USD needs its own USD account |
| R4 | amount x rate beyond 10^15 raised a raw numeric overflow | Clean V3011 before conversion |
| R5 | A draft entry blocked a base-currency change with a misleading error | Explicit V3024 message |
| R6 | `MONEY.amountPattern` allowed leading zeros | Tightened (still signed); parity tests now compare the JS patterns with the SQL regexes |
| R7 | ZWG, SVC, XCG missing | Added (157 currencies) |
| R8 | A delegated `finance.admin` could grant themselves other permissions | Only the Master User may grant to themselves (V3005) |

Results after the fixes: SQL pipeline 417 passed, 0 failed (rollback checks included); JS contract and guard tests 44 passed, 0 failed.
Not re-run: `npm test`, build, typecheck (no node_modules / network); nothing run on a real Supabase stack.
Phase 3 note: post foreign-currency provider payments to a per-currency clearing flow; entries must balance per currency.
