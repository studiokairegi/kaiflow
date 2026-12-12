// Server-to-server (verify_jwt = false); guarded by x-cron-secret. Called by supporter-chat after a new message and, optionally,
// every minute by pg_cron to retry. Secrets: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT (mailto: or https: URL), CRON_SECRET.
import webpush from 'npm:web-push@3.6.7';
import { isGone, makePushDispatchHandler, type PushOutcome, type PushSub } from '../_shared/kaistream/push.ts';
import { db, env } from '../_shared/kaistream/lib.ts';
import { createPushStore } from '../_shared/kaistream/store.ts';

const pub = () => env.get('VAPID_PUBLIC_KEY') ?? '', priv = () => env.get('VAPID_PRIVATE_KEY') ?? '', subject = () => env.get('VAPID_SUBJECT') ?? '';

Deno.serve((req) => makePushDispatchHandler({
  secret: env.get('CRON_SECRET') ?? '',
  configured: () => !!(pub() && priv() && subject()),
  store: createPushStore(db()),
  async send(sub: PushSub, payloadJson: string): Promise<PushOutcome> {
    webpush.setVapidDetails(subject(), pub(), priv());
    try {
      await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payloadJson, { TTL: 3600, urgency: 'high' });
      return 'ok';
    } catch (err) { return isGone(Number((err as { statusCode?: number }).statusCode || 0)) ? 'gone' : 'error'; }
  },
})(req));
