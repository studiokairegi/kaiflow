// Public endpoint (verify_jwt = false); the overlay token is the credential and only its SHA-256 is stored.
// Default: alert events.  ?view=panel: goal + top supporters + recent. Only explicitly allow-listed fields leave this function.
import { makeOverlayFeedHandler } from '../_shared/kaistream/handlers.ts';
import { db, env } from '../_shared/kaistream/lib.ts';
import { createStore } from '../_shared/kaistream/store.ts';

Deno.serve((req) => makeOverlayFeedHandler({ env, store: createStore(db()) })(req));
