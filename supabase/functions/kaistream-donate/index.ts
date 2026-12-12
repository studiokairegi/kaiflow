// Public. GET -> Studio Kairegi public profile (USD presets).  POST ?action=quote -> price a USD amount in KES (15-minute quote).
//         POST -> the donor confirmed a quote: create the pending donation from that quote and start Paystack checkout.
// config.toml: verify_jwt = false (donors are anonymous). Abuse control = origin check + rate limits + server-side validation.
import { providerFx, throttledFx } from '../_shared/kaistream/fx.ts';
import { makeDonateHandler } from '../_shared/kaistream/handlers.ts';
import { creatorSlug, db, env, lazyPaystack } from '../_shared/kaistream/lib.ts';
import { createStore } from '../_shared/kaistream/store.ts';

const fx = throttledFx(providerFx(fetch, env.get('FX_PROVIDER_URL') || undefined));   // one per instance, so the provider is asked at most every 10 minutes however many donors arrive

Deno.serve((req) => makeDonateHandler({ env, store: createStore(db()), slug: creatorSlug(), paystack: lazyPaystack(), fx })(req));
