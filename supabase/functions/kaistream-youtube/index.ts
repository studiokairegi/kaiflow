// Owner-only dashboard control for the YouTube integration (verify_jwt = true in config.toml; the owner is re-checked here).
import { env, db } from '../_shared/kaistream/lib.ts';
import { createYtAdminStore } from '../_shared/kaistream/store.ts';
import { dailyQuotaFrom, exchangeCode, revokeToken, ytConfigFromEnv, ytGet } from '../_shared/kaistream/youtube.ts';
import { makeControlHandler } from '../_shared/kaistream/youtube-handlers.ts';

Deno.serve((req) => {
  let cfg;
  try { cfg = ytConfigFromEnv(env); } catch (e) { console.error((e as Error).message); return new Response(JSON.stringify({ error: 'YouTube integration is not configured' }), { status: 500, headers: { 'Content-Type': 'application/json' } }); }
  const sb = db();
  return makeControlHandler({
    env, cfg, store: createYtAdminStore(sb), quotaBudget: dailyQuotaFrom(Deno.env.get('YOUTUBE_DAILY_QUOTA')),
    google: { exchangeCode: (c) => exchangeCode(cfg, c), revoke: revokeToken, fetchChannel: async () => null }, // only revoke is used here
    async authenticate(jwt) { const { data, error } = await sb.auth.getUser(jwt); return error ? null : data.user?.id ?? null; },
    kickPoll() {
      const secret = env.get('CRON_SECRET');
      if (!secret) return; // the minute cron will pick it up
      const p = fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/kaistream-youtube-poll`, { method: 'POST', headers: { 'x-cron-secret': secret } }).catch(() => {});
      // @ts-ignore EdgeRuntime exists on Supabase Edge Functions
      if (typeof EdgeRuntime !== 'undefined') EdgeRuntime.waitUntil(p);
    },
  })(req);
});
