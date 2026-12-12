// Scheduled (pg_cron every minute) or kicked by the `youtube` function. verify_jwt = false; guarded by x-cron-secret.
// Only does work for a creator whose monitoring is ON, because every poll spends YouTube API quota.
import { safeEqual } from '../_shared/kaistream/crypto.ts';
import { env, db } from '../_shared/kaistream/lib.ts';
import { runPoll } from '../_shared/kaistream/poller.ts';
import { createPollerStore } from '../_shared/kaistream/store.ts';
import { dailyQuotaFrom, ytConfigFromEnv, refreshAccessToken, ytGet } from '../_shared/kaistream/youtube.ts';

Deno.serve(async (req) => {
  const secret = env.get('CRON_SECRET');
  if (!secret || !safeEqual(req.headers.get('x-cron-secret') ?? '', secret)) return new Response('forbidden', { status: 403 });
  let cfg;
  try { cfg = ytConfigFromEnv(env); } catch (e) { console.error((e as Error).message); return new Response('not configured', { status: 500 }); }
  const dailyQuota = dailyQuotaFrom(Deno.env.get('YOUTUBE_DAILY_QUOTA'));
  const results = await runPoll({
    store: createPollerStore(db()), owner: crypto.randomUUID(), dailyQuota, now: Date.now,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)), log: (...a) => console.error('[youtube-poll]', ...a),
    api: {
      accessToken: (refresh) => refreshAccessToken(cfg, refresh),
      liveBroadcasts: (t) => ytGet('liveBroadcasts', { part: 'snippet', broadcastStatus: 'active', maxResults: '1' }, t),
      liveChatMessages: (t, p) => ytGet('liveChat/messages', p, t),
    },
  });
  return new Response(JSON.stringify({ ok: true, results }), { headers: { 'Content-Type': 'application/json', 'X-Content-Type-Options': 'nosniff' } });
});
