import test from 'node:test';
import assert from 'node:assert/strict';
import { env, jreq } from './helpers.ts';
import { buildPayload, isGone, makePushDispatchHandler, type PushEvent, type PushOutcome, type PushSub } from '../../supabase/functions/_shared/kaistream/push.ts';
import { makeSupporterChatHandler } from '../../supabase/functions/_shared/kaistream/supporter.ts';

const CONV = 'c0c0c0c0-0000-4000-8000-0000000000aa';
const sub = (n: number): PushSub => ({ id: 'sub' + n, endpoint: `https://push.example/${n}`, p256dh: 'p'.repeat(30), auth: 'a'.repeat(12) });
const ev = (id: number, over: Partial<PushEvent> = {}): PushEvent => ({ id, kind: 'supporter_message', payload: { conversation_id: CONV, name: 'Alice', preview: 'Hello there' }, prefs: { push: true, preview: true }, subscriptions: [sub(1), sub(2)], ...over });

// In-memory model of claim/finish/recordResult (mirrors the SQL: an event is handed out once; failed -> pending until 3 attempts).
function rig(events: PushEvent[], send: (s: PushSub, j: string) => Promise<PushOutcome>, opts: { secret?: string; configured?: boolean; throwClaim?: boolean } = {}) {
  const state = new Map<number, string>(); const attempts = new Map<number, number>(); const results: [string, string][] = []; const sent: { sub: string; json: string }[] = []; let claims = 0;
  const store = {
    async claim() { claims++; if (opts.throwClaim) throw new Error('db down'); const out = events.filter((e) => (state.get(e.id) ?? 'pending') === 'pending' && (attempts.get(e.id) ?? 0) < 3 && !claimedNow.has(e.id)); out.forEach((e) => { claimedNow.add(e.id); attempts.set(e.id, (attempts.get(e.id) ?? 0) + 1); }); return out; },
    async finish(id: number, s: string) { claimedNow.delete(id); state.set(id, s === 'failed' && (attempts.get(id) ?? 0) < 3 ? 'pending' : s); },
    async recordResult(id: string, o: string) { results.push([id, o]); },
  };
  const claimedNow = new Set<number>();
  const h = makePushDispatchHandler({ secret: opts.secret ?? 's3cret', configured: () => opts.configured ?? true, store: store as any, send: async (s, j) => { sent.push({ sub: s.id, json: j }); return send(s, j); } });
  const call = (headers: Record<string, string> = { 'x-cron-secret': 's3cret' }, method = 'POST') => h(new Request('https://x/push', { method, headers }));
  return { h, call, state, attempts, results, sent, get claims() { return claims; } };
}
const ok = async () => 'ok' as PushOutcome;

test('payload: minimal, sanitised, deep-links to the conversation, no email or other ids', () => {
  const p = buildPayload({ id: 7, kind: 'supporter_message', payload: { conversation_id: CONV, name: 'Al\u202Eice\u0000', preview: 'Hi\n\nthere', email: 'secret@x.co', supporter_id: 's1' } }, { preview: true })!;
  assert.deepEqual(Object.keys(p).sort(), ['body', 'eventId', 'tag', 'title', 'url']);
  assert.equal(p.url, `/?kaistream=messages&c=${CONV}`); assert.equal(p.tag, `msg-${CONV}`); assert.ok(!JSON.stringify(p).includes('secret@x.co') && !/[\u202E\u0000]/.test(p.body));
});
test('payload: with previews OFF no message text is included at all', () => {
  const p = buildPayload({ id: 1, kind: 'supporter_message', payload: { conversation_id: CONV, name: 'Alice', preview: 'my private words' } }, { preview: false })!;
  assert.ok(!JSON.stringify(p).includes('private words')); assert.equal(p.body, 'Alice sent you a message');
});
test('payload: hostile or missing fields fall back safely (no open redirect, no oversized text)', () => {
  const p = buildPayload({ id: 1, kind: 'supporter_message', payload: { conversation_id: '../../evil', name: 'x'.repeat(500), preview: 'y'.repeat(500) } }, {})!;
  assert.equal(p.url, '/?kaistream=messages'); assert.ok(p.body.length < 150);
  assert.equal(buildPayload({ id: 1, kind: 'supporter_message', payload: null }, {})!.body, 'A supporter sent you a message');
  assert.equal(buildPayload({ id: 1, kind: 'something_else', payload: {} }, {}), null);
});
test('dispatch: a new message is sent to EVERY subscribed browser, then marked sent exactly once', async () => {
  const r = rig([ev(1)], ok); const res = await r.call();
  assert.equal(res.status, 200); assert.deepEqual(r.sent.map((x) => x.sub), ['sub1', 'sub2']); assert.equal(r.state.get(1), 'sent');
  await r.call(); assert.equal(r.sent.length, 2, 'a second dispatch run sends nothing more for the same event');
});
test('dispatch: concurrent runs cannot double-send (each event is claimed once)', async () => {
  const r = rig([ev(1), ev(2)], async () => { await new Promise((x) => setTimeout(x, 5)); return 'ok'; });
  await Promise.all([r.call(), r.call(), r.call()]);
  assert.equal(r.sent.length, 4, '2 events x 2 subscriptions, once');
});
test('dispatch: dead subscriptions (gone) are dropped; the others still receive it', async () => {
  const r = rig([ev(1)], async (s) => (s.id === 'sub1' ? 'gone' : 'ok')); await r.call();
  assert.deepEqual(r.results, [['sub1', 'gone'], ['sub2', 'ok']]); assert.equal(r.state.get(1), 'sent');
});
test('dispatch: one browser erroring (or throwing) never blocks the others', async () => {
  const r = rig([ev(1)], async (s) => { if (s.id === 'sub1') throw new Error('network'); return 'ok'; }); await r.call();
  assert.deepEqual(r.results, [['sub1', 'error'], ['sub2', 'ok']]); assert.equal(r.state.get(1), 'sent');
});
test('dispatch: if every delivery fails the event is retried, then given up after 3 attempts', async () => {
  const r = rig([ev(1)], async () => 'error');
  await r.call(); assert.equal(r.state.get(1), 'pending'); await r.call(); assert.equal(r.state.get(1), 'pending'); await r.call(); assert.equal(r.state.get(1), 'failed');
  const before = r.sent.length; await r.call(); assert.equal(r.sent.length, before, 'no 4th attempt');
});
test('dispatch: no subscriptions, push switched off, or an unknown kind -> skipped, nothing sent', async () => {
  const r = rig([ev(1, { subscriptions: [] }), ev(2, { prefs: { push: false } }), ev(3, { kind: 'other' })], ok); await r.call();
  assert.equal(r.sent.length, 0); assert.deepEqual([1, 2, 3].map((i) => r.state.get(i)), ['skipped', 'skipped', 'skipped']);
});
test('dispatch: previews switched off -> the pushed JSON contains no message text', async () => {
  const r = rig([ev(1, { prefs: { push: true, preview: false } })], ok); await r.call();
  assert.ok(r.sent.every((x) => !x.json.includes('Hello there')));
});
test('dispatch: requires the secret (constant-time), POST only, and does NOT claim events when push is not configured', async () => {
  const r = rig([ev(1)], ok);
  assert.equal((await r.call({})).status, 403); assert.equal((await r.call({ 'x-cron-secret': 'wrong' })).status, 403); assert.equal((await r.call(undefined, 'GET')).status, 405);
  assert.equal(r.claims, 0, 'unauthenticated callers never reach the database');
  const nc = rig([ev(1)], ok, { configured: false }); assert.equal((await nc.call()).status, 503); assert.equal(nc.claims, 0, 'events stay pending until push is configured');
  const empty = rig([ev(1)], ok, { secret: '' }); assert.equal((await empty.call({ 'x-cron-secret': '' })).status, 403, 'an unset secret never authenticates');
});
test('dispatch: a database error is a 500, and events are not marked sent', async () => {
  const r = rig([ev(1)], ok, { throwClaim: true }); assert.equal((await r.call()).status, 500); assert.equal(r.sent.length, 0);
});
test('isGone: only 404 and 410 mean the browser unsubscribed', () => { assert.ok(isGone(404) && isGone(410)); for (const s of [0, 200, 400, 401, 403, 429, 500, 503]) assert.ok(!isGone(s), String(s)); });

// ---- supporter-chat -> push hook ----
const ORIGIN = { origin: 'https://donations.studiokairegi.com' };
function chat(sendResult: any, hook: () => void) {
  const store: any = { async postMessage() { return sendResult; }, async rateLimit() { return true; }, async messages() { return { status: 'unauthorized' }; }, async claim() { return { status: 'not_found' }; }, async logout() {} };
  const h = makeSupporterChatHandler({ env: env(), store, onNewMessage: hook });
  return (n = 1) => h(jreq('https://x/chat', { action: 'send', token: 'a'.repeat(64), body: 'hi', client_key: 'key-' + String(n).padStart(8, '0') }, { ...ORIGIN, 'cf-connecting-ip': '1.2.3.' + n }));
}
test('hook: the push dispatcher is nudged for a NEW message only', async () => {
  let n = 0; const send = chat({ status: 'ok', id: 1, created_at: 'x', duplicate: false }, () => { n++; }); await send(); assert.equal(n, 1);
});
test('hook: a retried (duplicate) message never triggers a second alert', async () => {
  let n = 0; const send = chat({ status: 'ok', id: 1, created_at: 'x', duplicate: true }, () => { n++; }); assert.equal((await send()).status, 200); assert.equal(n, 0);
});
test('hook: refused or failed sends never trigger a push', async () => {
  for (const status of ['closed', 'blocked', 'invalid', 'unauthorized']) { let n = 0; await chat({ status }, () => { n++; })(); assert.equal(n, 0, status); }
});
test('hook: a failure inside the hook cannot affect the supporter\'s reply', async () => {
  const res = await chat({ status: 'ok', id: 9, created_at: 'x', duplicate: false }, () => { throw new Error('boom'); })();
  assert.equal(res.status, 200); assert.equal((await res.json()).id, 9);
});
