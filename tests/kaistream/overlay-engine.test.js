import test, { mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createOverlayEngine, DEFAULTS } from '../../src/kaistream/overlayEngine.js';
import { clean } from '../../src/kaistream/moderation.js';

const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const names = (shown) => shown.map((a) => (a ? a.name : null));
const ev = (id, over = {}) => ({ id, type: 'donation.succeeded', payload: { name: 'Ann', amount_minor: 10000, currency: 'KES', source: 'paystack', message: 'hi', ...over } });

function rig({ feeds, settings = {} } = {}) {
  mock.timers.enable({ apis: ['setTimeout'] });
  const shown = [], calls = { fetch: 0, stopSpeaking: 0, fx: 0, fxStopped: 0 }; let inflight = 0, maxInflight = 0, lastSignal = null, i = 0;
  const engine = createOverlayEngine({
    async fetchFeed(since, signal) {
      calls.fetch++; inflight++; maxInflight = Math.max(maxInflight, inflight); lastSignal = signal;
      try {
        const f = feeds[Math.min(i++, feeds.length - 1)];
        if (typeof f === 'function') return await f(since, signal);
        return { settings, events: [], ...f };
      } finally { inflight--; }
    },
    onAlert: (a) => shown.push(a), clean, getCanvas: () => ({}), burst: () => { calls.fx++; return () => calls.fxStopped++; },
    stopSpeaking: () => calls.stopSpeaking++, play: () => {}, speak: () => {},
  });
  return { engine, shown, calls, get maxInflight() { return maxInflight; }, get signal() { return lastSignal; }, active: () => shown.filter((a) => a).length - shown.filter((a) => a === null).length };
}
afterEach(() => mock.timers.reset());
const tick = async (ms) => { mock.timers.tick(ms); await flush(); };

test('alerts play one at a time, in order, with a gap between', async () => {
  const r = rig({ feeds: [{ events: [ev(1, { name: 'A' }), ev(2, { name: 'B' })] }, {}] });
  r.engine.start(); await flush();
  assert.deepEqual(names(r.shown), ['A']);
  await tick(7000); assert.deepEqual(names(r.shown), ['A', null]); // hidden, in the gap
  await tick(600); assert.deepEqual(names(r.shown), ['A', null, 'B']);
  assert.ok(r.active() <= 1); r.engine.stop();
});
test('duplicate event ids are never shown twice', async () => {
  const r = rig({ feeds: [{ events: [ev(1)] }, { events: [ev(1), ev(1)] }, { events: [ev(1)] }] });
  r.engine.start(); await flush(); await tick(2000); await tick(2000); await tick(20000);
  assert.equal(r.shown.filter((a) => a).length, 1); r.engine.stop();
});
test('REGRESSION: a Skip that arrives during the gap between alerts cannot make two alerts overlap', async () => {
  // duration 1.9s: A ends naturally at t=1900, gap runs to t=2500, and the poll at t=2000 carries a skip. The original
  // code ran finish() again here, whose second gap timer later reset its state while B was on screen (overlap).
  const s = { duration_ms: 1900, skip_nonce: 0 };
  const feeds = [{ settings: s, events: [ev(1, { name: 'A' }), ev(2, { name: 'B' }), ev(3, { name: 'C' })] }, { settings: { ...s, skip_nonce: 1 } }, { settings: { ...s, skip_nonce: 1 } }];
  const r = rig({ feeds }); r.engine.start(); await flush();
  assert.deepEqual(names(r.shown), ['A']);
  await tick(1900); assert.equal(r.engine._debug().phase, 'gap');
  await tick(100);                          // t=2000: the poll with skip_nonce=1 lands inside the gap
  assert.equal(r.engine._debug().phase, 'gap', 'skip during the gap is ignored');
  await tick(600);                          // gap over: B is now on screen
  await tick(600);                          // t=3200: past where the stray second gap timer would have fired
  let depth = 0, maxDepth = 0; for (const a of r.shown) { depth += a ? 1 : -1; maxDepth = Math.max(maxDepth, depth); }
  assert.ok(maxDepth <= 1, 'never two alerts visible at once');
  assert.deepEqual(names(r.shown).filter(Boolean), ['A', 'B'], 'C must not appear while B is still showing');
  r.engine.stop();
});
test('pause holds alerts in the queue; resume plays them (nothing lost)', async () => {
  const r = rig({ feeds: [{ events: [ev(1, { name: 'A' })], settings: { paused: true } }, { settings: { paused: true } }, { settings: { paused: false } }, {}] });
  r.engine.start(); await flush(); await tick(2000); assert.equal(r.shown.length, 0);
  await tick(2000); assert.deepEqual(names(r.shown), ['A']); r.engine.stop();
});
test('minimum amount filters paystack alerts but not tests or youtube', async () => {
  const r = rig({ feeds: [{ settings: { min_amount_minor: 50000 }, events: [ev(1, { name: 'small', amount_minor: 100 }), ev(2, { name: 'test', amount_minor: 1, test: true }), ev(3, { name: 'yt', source: 'youtube', display: '$1', amount_minor: undefined })] }, {}] });
  r.engine.start(); await flush(); await tick(7600); await tick(7600);
  assert.deepEqual(r.shown.filter(Boolean).map((a) => a.name), ['test', 'yt']); r.engine.stop();
});
test('requests never overlap, even when the server is slow', async () => {
  let n = 0; const slow = () => new Promise((res) => { const id = ++n; globalThis.setTimeout(() => res({ events: [] }), 5000); });
  const r = rig({ feeds: [slow] }); r.engine.start(); await flush();
  await tick(1000); await tick(1000); await tick(5000); await tick(10_000);
  assert.equal(r.maxInflight, 1); r.engine.stop();
});
test('a hung request is aborted after the timeout, then retried with backoff', async () => {
  const hang = (_s, signal) => new Promise((_, rej) => signal.addEventListener('abort', () => rej(new Error('aborted'))));
  const r = rig({ feeds: [hang, { events: [ev(1, { name: 'OK' })] }] });
  r.engine.start(); await flush(); await tick(8000); assert.equal(r.signal.aborted, true);
  await tick(4000); await tick(100); assert.equal(r.shown.filter(Boolean)[0]?.name, 'OK'); r.engine.stop();
});
test('network failures back off exponentially (capped) instead of hammering', async () => {
  const fail = () => { throw new Error('offline'); };
  const r = rig({ feeds: [fail] }); r.engine.start(); await flush();
  await tick(3999); assert.equal(r.calls.fetch, 1); await tick(1); assert.equal(r.calls.fetch, 2);   // after 1st failure: wait 4s
  await tick(7999); assert.equal(r.calls.fetch, 2); await tick(1); assert.equal(r.calls.fetch, 3);   // after 2nd failure: wait 8s
  await tick(500_000); assert.ok(r.calls.fetch < 3 + 20, 'capped at 30s between attempts');
  r.engine.stop();
});
test('401 (rotated/wrong token) stops polling for good', async () => {
  const bad = () => { const e = new Error('feed 401'); e.status = 401; throw e; };
  const r = rig({ feeds: [bad] }); r.engine.start(); await flush(); await tick(120_000);
  assert.equal(r.calls.fetch, 1); r.engine.stop();
});
test('stop() cancels everything: timers, in-flight request, effects, speech; nothing fires afterwards', async () => {
  const r = rig({ feeds: [{ events: [ev(1, { effect: 'hearts' })] }, {}] });
  r.engine.start(); await flush(); assert.equal(r.calls.fx, 1);
  r.engine.stop();
  assert.equal(r.calls.fxStopped, 1); assert.ok(r.calls.stopSpeaking >= 1);
  const f = r.calls.fetch, s = r.shown.length; await tick(100_000);
  assert.equal(r.calls.fetch, f, 'no polling after stop'); assert.equal(r.shown.length, s, 'no alert after stop');
});
test('queue is bounded so a long pause cannot grow memory without limit', async () => {
  const many = Array.from({ length: 20 }, (_, i) => ev(i + 1)); const feeds = [];
  for (let k = 0; k < 8; k++) feeds.push({ settings: { paused: true }, events: many.map((e) => ({ ...e, id: e.id + k * 20 })) });
  const r = rig({ feeds }); r.engine.start(); await flush(); for (let k = 0; k < 7; k++) await tick(2000);
  assert.ok(r.engine._debug().queue <= 100); r.engine.stop();
});

// ---- moderation ----
test('moderation: links removed, blocked words masked (regex-safe), length capped', () => {
  assert.equal(clean('see https://evil.com/x and www.bad.org now'), 'see [link removed] and [link removed] now');
  assert.equal(clean('you BADWORD', ['badword']), 'you •••••••');
  assert.doesNotThrow(() => clean('a(b', ['(', '.*', '[', 'a(b']));
  assert.equal(clean('x'.repeat(999)).length, 250);
  assert.equal(clean(null), '');
});
