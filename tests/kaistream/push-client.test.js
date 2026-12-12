import test from 'node:test';
import assert from 'node:assert/strict';
import { isValidVapidKey, pushState, subscriptionPayload, urlBase64ToUint8Array } from '../../src/kaistream/pushLogic.js';

// A real-shaped VAPID public key: 65 bytes, first byte 0x04, URL-safe base64 without padding.
const bytes = new Uint8Array(65).map((_, i) => (i === 0 ? 4 : (i * 7) % 256));
const KEY = Buffer.from(bytes).toString('base64url');

test('urlBase64ToUint8Array round-trips a URL-safe key with and without padding', () => {
  assert.deepEqual([...urlBase64ToUint8Array(KEY)], [...bytes]);
  assert.deepEqual([...urlBase64ToUint8Array(KEY + '=')].length >= 65, true);
  assert.deepEqual([...urlBase64ToUint8Array('AQID')], [1, 2, 3]);
});
test('urlBase64ToUint8Array refuses junk instead of producing a bad key', () => {
  for (const bad of ['', null, undefined, 'not base64!', '<script>', 'a b']) assert.throws(() => urlBase64ToUint8Array(bad), /Invalid VAPID/, String(bad));
});
test('isValidVapidKey accepts only a 65-byte uncompressed P-256 key', () => {
  assert.equal(isValidVapidKey(KEY), true);
  assert.equal(isValidVapidKey(Buffer.from(new Uint8Array(33).fill(4)).toString('base64url')), false);
  assert.equal(isValidVapidKey(Buffer.from(new Uint8Array(65).fill(5)).toString('base64url')), false);
  assert.equal(isValidVapidKey(''), false); assert.equal(isValidVapidKey(undefined), false);
});
test('subscriptionPayload: accepts a real subscription, truncates the user agent, refuses unusable ones', () => {
  const good = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: 'p'.repeat(30), auth: 'a'.repeat(12) } };
  const p = subscriptionPayload({ toJSON: () => good }, 'x'.repeat(500));
  assert.equal(p.endpoint, good.endpoint); assert.equal(p.user_agent.length, 300);
  for (const bad of [null, {}, { endpoint: 'http://insecure.example/x', keys: good.keys }, { endpoint: good.endpoint }, { endpoint: good.endpoint, keys: { p256dh: 'x' } }, { endpoint: 5, keys: good.keys }])
    assert.equal(subscriptionPayload(bad), null);
});
test('pushState: the Settings panel shows the right state in priority order', () => {
  const base = { supported: true, configured: true, permission: 'default', thisDevice: false };
  assert.equal(pushState({ ...base, supported: false }), 'unsupported');
  assert.equal(pushState({ ...base, configured: false }), 'unconfigured');
  assert.equal(pushState({ ...base, permission: 'denied' }), 'blocked');
  assert.equal(pushState(base), 'off'); assert.equal(pushState({ ...base, thisDevice: true }), 'on');
});
