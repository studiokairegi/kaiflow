// Public. Called by the thank-you page / donate page. Verifies with Paystack server-side; the browser is never trusted.
import { makeConfirmHandler } from '../_shared/kaistream/handlers.ts';
import { creatorSlug, db, env, lazyPaystack } from '../_shared/kaistream/lib.ts';
import { createStore } from '../_shared/kaistream/store.ts';

Deno.serve((req) => makeConfirmHandler({ env, store: createStore(db()), slug: creatorSlug(), paystack: lazyPaystack() })(req));
