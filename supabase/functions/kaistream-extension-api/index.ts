// Public (verify_jwt = false); authenticated by a revocable device token. Allowed browser origins: APP_URL plus EXTENSION_ORIGINS
// (comma-separated chrome-extension://<id> values). With EXTENSION_ORIGINS unset the extension is refused.
import { makeExtensionApiHandler } from '../_shared/kaistream/extension.ts';
import { db, env } from '../_shared/kaistream/lib.ts';
import { createExtensionStore } from '../_shared/kaistream/store.ts';

Deno.serve((req) => makeExtensionApiHandler({ env, store: createExtensionStore(db()) })(req));
