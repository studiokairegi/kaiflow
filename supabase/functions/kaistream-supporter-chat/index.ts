// Public (verify_jwt = false). Supporters have no accounts: they authenticate with a random session secret that
// is returned once after claiming a VERIFIED donation. See docs/DESIGN_SUPPORTER_MESSAGES.md.
import { makeSupporterChatHandler } from '../_shared/kaistream/supporter.ts';
import { db, env } from '../_shared/kaistream/lib.ts';
import { createSupporterStore } from '../_shared/kaistream/store.ts';

Deno.serve((req) => makeSupporterChatHandler({
  env, store: createSupporterStore(db()),
  onNewMessage() {
    // Best effort: a failure here never affects the supporter's reply. Pending events are also retried by an optional minute cron.
    const secret = env.get('CRON_SECRET');
    if (!secret) return;
    const p = fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/kaistream-push-dispatch`, { method: 'POST', headers: { 'x-cron-secret': secret } }).catch(() => {});
    // @ts-ignore EdgeRuntime exists on Supabase Edge Functions
    if (typeof EdgeRuntime !== 'undefined') EdgeRuntime.waitUntil(p);
  },
})(req));
