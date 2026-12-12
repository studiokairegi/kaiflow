// Push dispatch logic. The only thing NOT in here is the actual web-push network call (injected as `send`), so every decision
// (what is sent, to whom, when a subscription is dropped, when an event is retried) is testable.
import { safeEqual } from './crypto.ts';
import { cleanText } from './validate.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface PushSub { id: string; endpoint: string; p256dh: string; auth: string }
export interface PushEvent { id: number; kind: string; payload: any; prefs: any; subscriptions: PushSub[] }
export type PushOutcome = 'ok' | 'gone' | 'error';
export interface PushStore {
  claim(limit: number): Promise<PushEvent[]>;                                   // throws on DB error
  finish(id: number, state: 'sent' | 'skipped' | 'failed'): Promise<void>;
  recordResult(subId: string, outcome: PushOutcome): Promise<void>;
}
export type PushSender = (sub: PushSub, payloadJson: string) => Promise<PushOutcome>;

// 404 / 410 from a push service mean the browser has unsubscribed: the subscription can never work again.
export const isGone = (status: number) => status === 404 || status === 410;

// The payload is deliberately small and contains NO email address and no internal ids beyond the conversation id used to open the thread.
// With previews switched off, nothing from the message text is included.
export function buildPayload(ev: { id: number; kind: string; payload: any }, prefs: any) {
  if (ev.kind !== 'supporter_message') return null;
  const p = ev.payload && typeof ev.payload === 'object' ? ev.payload : {};
  const name = cleanText(typeof p.name === 'string' ? p.name : '', 40) || 'A supporter';
  const showPreview = prefs?.preview !== false;
  const preview = showPreview ? cleanText(typeof p.preview === 'string' ? p.preview : '', 90) : '';
  const conv = typeof p.conversation_id === 'string' && UUID_RE.test(p.conversation_id) ? p.conversation_id : null;
  return {
    title: 'New message',
    body: preview ? `${name}: ${preview}` : `${name} sent you a message`,
    url: conv ? `/?kaistream=messages&c=${conv}` : '/?kaistream=messages',
    tag: conv ? `msg-${conv}` : 'msg',
    eventId: ev.id,
  };
}

export function makePushDispatchHandler(d: { secret: string; store: PushStore; send: PushSender; configured: () => boolean }) {
  return async (req: Request): Promise<Response> => {
    const res = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
    if (req.method !== 'POST') return res({ error: 'Method not allowed' }, 405);
    if (!d.secret || !safeEqual(req.headers.get('x-cron-secret') ?? '', d.secret)) return res({ error: 'forbidden' }, 403);
    // Not configured (no VAPID keys): do NOT claim events, so nothing is lost and they are sent once push is configured.
    if (!d.configured()) return res({ error: 'push_not_configured' }, 503);
    try {
      const events = await d.store.claim(20);
      const summary = { events: events.length, sent: 0, skipped: 0, retry: 0, dropped: 0 };
      for (const ev of events) {
        const payload = ev.prefs?.push === false ? null : buildPayload(ev, ev.prefs);
        const subs = Array.isArray(ev.subscriptions) ? ev.subscriptions : [];
        if (!payload || subs.length === 0) { await d.store.finish(ev.id, 'skipped'); summary.skipped++; continue; }
        const json = JSON.stringify(payload);
        // One bad browser must not stop the others, and a thrown error counts as a failed delivery (not a crash).
        const outcomes = await Promise.all(subs.map((s) => d.send(s, json).catch((): PushOutcome => 'error')));
        for (let i = 0; i < subs.length; i++) {
          await d.store.recordResult(subs[i].id, outcomes[i]).catch((e) => console.error('recordResult failed:', (e as Error).message));
          if (outcomes[i] === 'gone') summary.dropped++;
        }
        if (outcomes.includes('ok')) { await d.store.finish(ev.id, 'sent'); summary.sent++; }
        else { await d.store.finish(ev.id, outcomes.every((o) => o === 'gone') ? 'skipped' : 'failed'); summary.retry += outcomes.every((o) => o === 'gone') ? 0 : 1; }
      }
      return res({ ok: true, ...summary });
    } catch (e) {
      console.error('kaistream-push-dispatch error:', (e as Error).message);
      return res({ error: 'dispatch_failed' }, 500); // claimed events go stale after 2 minutes and are retried
    }
  };
}
