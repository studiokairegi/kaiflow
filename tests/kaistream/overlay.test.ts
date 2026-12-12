import test from 'node:test';
import assert from 'node:assert/strict';
import { baseCreator, env, fakeStore, jreq } from './helpers.ts';
import { makeOverlayFeedHandler } from '../../supabase/functions/_shared/kaistream/handlers.ts';
import { sha256Hex } from '../../supabase/functions/_shared/kaistream/crypto.ts';
import { publicEvent, publicSettings } from '../../supabase/functions/_shared/kaistream/overlay.ts';

const TOKEN = 'ab'.repeat(24);
const ORIGIN = { origin: 'https://donations.studiokairegi.com' };
async function setup(events: any[] = [], settings: any = {}) {
  const creator: any = baseCreator({ alert_settings: settings }); creator._hash = await sha256Hex(TOKEN);
  const f = fakeStore({ creator });
  f.events.push(...events);
  const h = makeOverlayFeedHandler({ env: env(), store: f.store });
  const get = (qs: string, ip = '3.3.3.3') => h(jreq(`https://x/overlay-feed?${qs}`, undefined, { ...ORIGIN, 'cf-connecting-ip': ip }));
  return { f, get };
}

test('overlay token: only the exact token (via its SHA-256) is accepted', async () => {
  const { get } = await setup();
  assert.equal((await get(`token=${TOKEN}`)).status, 200);
  for (const bad of ['', 'short', 'zz'.repeat(24), TOKEN.toUpperCase(), TOKEN + 'a', 'ab'.repeat(23) + 'ac'])
    assert.equal((await get(`token=${bad}`)).status, 401, bad);
});
test('overlay token: repeated bad guesses from one IP get rate limited; valid token from same IP still works', async () => {
  const { get } = await setup();
  let last = 0; for (let i = 0; i < 25; i++) last = (await get(`token=${'cd'.repeat(24)}`, '8.8.8.8')).status;
  assert.equal(last, 429);
  assert.equal((await get(`token=${TOKEN}`, '8.8.8.8')).status, 200);
});
test('overlay feed: events are allow-listed; no email / internal fields can leak', async () => {
  const { get } = await setup([{ id: 1, type: 'donation.succeeded', donation: 'd1', donor_email: 'secret@x.com', creator_id: 'c', payload: {
    name: 'Ann', amount_minor: 50000, currency: 'KES', message: 'hello', source: 'paystack', effect: 'hearts', donor_email: 'secret@x.com', reference: 'kd_x', paystack_tx_id: '9', internal: { a: 1 } } }]);
  const j = await (await get(`token=${TOKEN}`)).json();
  const text = JSON.stringify(j);
  assert.ok(!text.includes('secret@x.com') && !text.includes('kd_x') && !text.includes('internal') && !text.includes('paystack_tx_id') && !text.includes('overlay_token'));
  assert.deepEqual(Object.keys(j.events[0].payload).sort(), ['amount_minor', 'currency', 'effect', 'message', 'name', 'source']);
  assert.equal(j.cursor, 1);
});
test('overlay feed: hostile names/messages are neutralised as plain text and length-capped', () => {
  const e = publicEvent({ id: 5, type: 'donation.succeeded', payload: { name: '\u202Eevil\u0000' + 'N'.repeat(500), message: 'M'.repeat(900), amount_minor: 100, currency: 'KES', effect: 'rm -rf' } })!;
  const p: any = e.payload;
  assert.ok(!/[\u0000\u202E]/.test(p.name)); assert.ok(p.name.length <= 60); assert.ok(p.message.length <= 250); assert.equal(p.effect, 'none');
});
test('overlay feed: malformed events are dropped, cursor still advances past them', async () => {
  const { get } = await setup([{ id: 1, type: 'donation.succeeded', payload: { name: 'x', amount_minor: 'NaN', currency: 'KES' } },
    { id: 2, type: 'donation.succeeded', payload: { name: 'ok', amount_minor: 100, currency: 'KES' } }]);
  const j = await (await get('token=' + TOKEN)).json();
  assert.deepEqual(j.events.map((e: any) => e.id), [2]); assert.equal(j.cursor, 2);
});
test('overlay feed: unknown event types are never returned', () => {
  assert.equal(publicEvent({ id: 1, type: 'donation.refunded', payload: {} }), null);
  assert.equal(publicEvent({ id: 1, type: 'x', payload: {} }), null);
  assert.equal(publicEvent({ id: -1, type: 'alert.test', payload: {} }), null);
});
test('overlay feed: youtube events honour show_youtube and expose no raw micros', async () => {
  const yt = { id: 3, type: 'youtube.superchat', payload: { name: 'Bob', display: '$5.00', currency: 'USD', amount_micros: '5000000', message: 'hi', kind: 'super_chat', source: 'youtube' } };
  const on = await setup([yt], { show_youtube: true }); const a = await (await on.get('token=' + TOKEN)).json();
  assert.equal(a.events.length, 1); assert.ok(!('amount_micros' in a.events[0].payload));
  const off = await setup([yt], { show_youtube: false }); assert.equal((await (await off.get('token=' + TOKEN)).json()).events.length, 0);
});
test('settings: values are clamped/validated; accent cannot carry CSS; position is whitelisted', () => {
  const s = publicSettings({ accent: 'red;background:url(x)', position: '"><script>', duration_ms: 999999, volume: 9, blocked_words: ['ok', 5, 'x', '<b>bad</b>'], min_amount_minor: -5, secret: 'x' });
  assert.equal(s.accent, '#ff5a8a'); assert.equal(s.position, 'top-center'); assert.equal(s.duration_ms, 30000); assert.equal(s.volume, 1);
  assert.deepEqual(s.blocked_words, ['ok', '<b>bad</b>']); assert.equal(s.min_amount_minor, 0); assert.ok(!('secret' in s));
});
test('overlay feed: foreign origin refused; heartbeat failure does not break alerts', async () => {
  const { f, get } = await setup([{ id: 1, type: 'alert.test', payload: { name: 'T', amount_minor: 1, currency: 'KES', test: true } }]);
  f.store.touchOverlay = async () => { throw new Error('db down'); };
  assert.equal((await get('token=' + TOKEN)).status, 200);
  const h = makeOverlayFeedHandler({ env: env(), store: f.store });
  assert.equal((await h(jreq('https://x/o?token=' + TOKEN, undefined, { origin: 'https://evil.example' }))).status, 403);
});

// ---- Phase D: hidden messages, paid-message threshold, delivery status ----
const evt = (id: number, over: any = {}, row: any = {}) => ({ id, type: 'donation.succeeded', payload: { name: 'Ann', amount_minor: 50000, currency: 'KES', message: 'hello there', source: 'paystack', effect: 'none', ...over }, ...row });
async function setupD(events: any[], settings: any = {}, throwOn: any = {}) {
  const creator: any = baseCreator({ alert_settings: settings }); creator._hash = await sha256Hex(TOKEN);
  const f = fakeStore({ creator, throwOn }); f.events.push(...events);
  const h = makeOverlayFeedHandler({ env: env(), store: f.store }); let n = 0;
  const get = (qs = `token=${TOKEN}`) => h(jreq(`https://x/overlay-feed?${qs}`, undefined, { ...ORIGIN, 'cf-connecting-ip': '9.9.9.' + (++n % 200) }));
  return { f, get };
}
test('hidden: the message TEXT is withheld from the overlay feed, the alert and the amount are not; other events are unaffected', async () => {
  const { get } = await setupD([evt(1, { message: 'something rude' }, { hidden_at: '2026-11-01T00:00:00Z' }), evt(2, { name: 'Bob', message: 'nice stream' })]);
  const j = await (await get()).json(); const [a, b] = j.events;
  assert.equal(a.payload.message, null); assert.equal(a.payload.amount_minor, 50000); assert.equal(a.payload.name, 'Ann'); assert.equal(b.payload.message, 'nice stream');
  assert.ok(!JSON.stringify(j).includes('something rude'), 'the hidden text appears nowhere in the response');
});
test('hidden: applies to YouTube Super Chats too, and a null/absent hidden_at means visible', () => {
  const yt = { id: 3, type: 'youtube.superchat', payload: { name: 'Bob', display: '$5', currency: 'USD', message: 'rude yt', kind: 'super_chat', source: 'youtube' } };
  assert.equal((publicEvent({ ...yt, hidden_at: '2026-11-01T00:00:00Z' })!.payload as any).message, null); assert.equal((publicEvent({ ...yt, hidden_at: null })!.payload as any).message, 'rude yt'); assert.equal((publicEvent(yt)!.payload as any).message, 'rude yt');
});
test('threshold: donor messages below message_min_minor are withheld server-side; at/above are kept; 0 shows all', async () => {
  const events = [evt(1, { amount_minor: 9999, message: 'small' }), evt(2, { amount_minor: 10000, message: 'exact' }), evt(3, { amount_minor: 50000, message: 'big' })];
  const on = await (await (await setupD(events, { message_min_minor: 10000 })).get()).json();
  assert.deepEqual(on.events.map((e: any) => e.payload.message), [null, 'exact', 'big']); assert.deepEqual(on.events.map((e: any) => e.payload.amount_minor), [9999, 10000, 50000], 'amounts always shown');
  const off = await (await (await setupD(events, { message_min_minor: 0 })).get()).json(); assert.deepEqual(off.events.map((e: any) => e.payload.message), ['small', 'exact', 'big']);
});
test('threshold: YouTube messages, test alerts and replays are not affected', async () => {
  const events = [{ id: 1, type: 'youtube.superchat', payload: { name: 'Bob', display: '$1', currency: 'USD', message: 'yt msg', kind: 'super_chat', source: 'youtube' } },
    evt(2, { amount_minor: 100, message: 'test msg', test: true }, { type: 'alert.test' }), evt(3, { amount_minor: 100, message: 'replayed', replay: true, test: true }, { type: 'alert.test' })];
  const j = await (await (await setupD(events, { message_min_minor: 100000 })).get()).json(); assert.deepEqual(j.events.map((e: any) => e.payload.message), ['yt msg', 'test msg', 'replayed']);
});
test('threshold setting is clamped and defaults to 0 (show every message)', () => {
  assert.equal(publicSettings({}).message_min_minor, 0); assert.equal(publicSettings({ message_min_minor: -5 }).message_min_minor, 0); assert.equal(publicSettings({ message_min_minor: 1e12 }).message_min_minor, 1e9); assert.equal(publicSettings({ message_min_minor: 'x' }).message_min_minor, 0);
});
test('delivery status: marked when events are delivered, not when there are none or the token is bad; a failure is non-fatal', async () => {
  const some = await setupD([evt(1)]); assert.equal((await some.get()).status, 200); assert.ok(some.f.calls.includes('markEvent'));
  const none = await setupD([]); assert.equal((await none.get()).status, 200); assert.ok(!none.f.calls.includes('markEvent'));
  const bad = await setupD([evt(1)]); assert.equal((await bad.get('token=' + 'cd'.repeat(24))).status, 401); assert.ok(!bad.f.calls.includes('markEvent'));
  const broken = await setupD([evt(1)], {}, { markOverlayEvent: true }); const res = await broken.get(); assert.equal(res.status, 200); assert.equal((await res.json()).events.length, 1, 'alerts still delivered');
});
