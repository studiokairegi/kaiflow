// Public OAuth redirect target (verify_jwt = false). Trust comes from the signed, expiring, one-time `state`.
import { env, db } from '../_shared/kaistream/lib.ts';
import { createYtAdminStore } from '../_shared/kaistream/store.ts';
import { exchangeCode, revokeToken, ytConfigFromEnv, ytGet } from '../_shared/kaistream/youtube.ts';
import { makeCallbackHandler } from '../_shared/kaistream/youtube-handlers.ts';

Deno.serve((req) => {
  let cfg;
  try { cfg = ytConfigFromEnv(env); } catch (e) { console.error((e as Error).message); return new Response('YouTube integration is not configured', { status: 500 }); }
  return makeCallbackHandler({
    env, cfg, store: createYtAdminStore(db()),
    google: {
      exchangeCode: (code) => exchangeCode(cfg, code),
      revoke: revokeToken,
      async fetchChannel(token) {
        const r = await ytGet('channels', { part: 'snippet', mine: 'true' }, token);
        const title = r.ok ? r.body?.items?.[0]?.snippet?.title : null;
        return typeof title === 'string' && title ? { title } : null;
      },
    },
  })(req);
});
