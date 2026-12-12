import test from 'node:test';
import assert from 'node:assert/strict';
import { badgeText, conversationUrl, DEFAULT_SETTINGS, isDashboardUrl, isValidCode, mergeSettings, money, normaliseCode, planPoll, trimSeen } from '../../kaistream-extension/src/lib/core.js';

const APP = 'https://donations.studiokairegi.com';
const CONV = 'c0c0c0c0-0000-4000-8000-0000000000aa';
const ev = (id, over = {}) => ({ id, name: 'Alice', preview: 'hello', conversation_id: CONV, created_at: 't', ...over });
const don = (id, over = {}) => ({ id, name: 'Ann', amount_minor: 50000, currency: 'KES', paid_at: '2026-11-01T10:00:00Z', ...over });
const plan = (poll, state = {}, ctx = {}) => planPoll({ events: [], donations: [], cursor: 0, unread: 0, latest_paid_at: null, ...poll }, { seen: [], since: null, ...state }, { appUrl: APP, settings: {}, dashboardActive: false, ...ctx });

test('a new message becomes one notification that opens that conversation; the cursor is acknowledged', () => {
  const p = plan({ events: [ev(7)], cursor: 7, unread: 1 });
  assert.equal(p.notifications.length, 1); assert.equal(p.notifications[0].id, 'msg-7'); assert.equal(p.notifications[0].message, 'Alice: hello');
  assert.equal(p.notifications[0].url, `${APP}/?kaistream=messages&c=${CONV}`); assert.equal(p.ackId, 7); assert.equal(p.cursor, 7); assert.equal(p.badge, '1');
});
test('at-least-once delivery + client de-duplication: the same event is never announced twice', () => {
  const first = plan({ events: [ev(7)], cursor: 7 }); const again = plan({ events: [ev(7)], cursor: 7 }, { seen: first.seen });
  assert.equal(first.notifications.length, 1); assert.equal(again.notifications.length, 0);
});
test('no preview text -> a generic line (preview switched off on the server)', () => { assert.equal(plan({ events: [ev(1, { preview: '' })] }).notifications[0].message, 'Alice sent you a message'); });
test('a donation notifies with the (possibly anonymous) name and a formatted amount', () => {
  const p = plan({ donations: [don('d1'), don('d2', { name: 'Anonymous', amount_minor: 120000 })], latest_paid_at: '2026-11-01T11:00:00Z' });
  assert.deepEqual(p.notifications.map((n) => n.message), ['Ann donated ' + money(50000, 'KES'), 'Anonymous donated ' + money(120000, 'KES')]); assert.equal(p.since, '2026-11-01T11:00:00Z');
  assert.ok(p.notifications.every((n) => n.url === `${APP}/?kaistream=donations`));
});
test('an unknown / malformed conversation id never produces a deep link outside the messages page', () => {
  for (const bad of [null, undefined, '', '../../x', 'javascript:alert(1)', 'https://evil.example']) assert.equal(plan({ events: [ev(1, { conversation_id: bad })] }).notifications[0].url, `${APP}/?kaistream=messages`);
});
test('the dashboard being open and focused silences desktop alerts BUT still acknowledges (so nothing replays later)', () => {
  const p = plan({ events: [ev(3)], donations: [don('d1')], cursor: 3 }, {}, { dashboardActive: true });
  assert.equal(p.notifications.length, 0); assert.equal(p.ackId, 3); assert.ok(p.seen.includes('msg-3') && p.seen.includes('don-d1'));
});
test('settings: master switch, messages-only and donations-only are respected (and still acknowledged)', () => {
  const both = { events: [ev(1)], donations: [don('d1')], cursor: 1 };
  assert.equal(plan(both, {}, { settings: { desktop: false } }).notifications.length, 0);
  assert.deepEqual(plan(both, {}, { settings: { messages: false } }).notifications.map((n) => n.id), ['don-d1']);
  assert.deepEqual(plan(both, {}, { settings: { donations: false } }).notifications.map((n) => n.id), ['msg-1']);
  assert.equal(plan(both, {}, { settings: { desktop: false } }).ackId, 1);
});
test('ack only when there were events; the donation baseline only moves forward from what the server reports', () => {
  assert.equal(plan({ cursor: 5 }).ackId, 0);
  assert.equal(plan({ latest_paid_at: null }, { since: 'keep-me' }).since, 'keep-me');
});
test('the seen list is bounded so storage cannot grow forever', () => {
  const many = Array.from({ length: 400 }, (_, i) => `msg-${i}`); const p = plan({ events: [ev(999)] }, { seen: many });
  assert.equal(p.seen.length, 200); assert.equal(p.seen[p.seen.length - 1], 'msg-999'); assert.deepEqual(trimSeen([1, 2, 3], 2), [2, 3]);
});
test('badge text: empty at zero, capped at 99+, tolerant of junk', () => { assert.deepEqual([0, 1, 99, 100, -4, 'x', null].map(badgeText), ['', '1', '99', '99+', '', '', '']); });
test('pairing code input is forgiving but strictly validated (no look-alike characters)', () => {
  assert.equal(normaliseCode(' k7m2p-9xq4r '), 'K7M2P9XQ4R'); assert.ok(isValidCode('k7m2p-9xq4r'));
  for (const bad of ['', 'K7M2P9XQ4', 'K7M2P9XQ4RR', 'K7M2P9XQ4O', 'K7M2P9XQ4I', 'K7M2P9XQ40', 'K7M2P9XQ41', null]) assert.equal(isValidCode(bad), false, String(bad));
});
test('isDashboardUrl matches only the open Kaistream workspace (/?kaistream=...) on OUR origin', () => {
  assert.ok(isDashboardUrl(`${APP}/?kaistream=messages`, APP)); assert.ok(isDashboardUrl(`${APP}/?kaistream=overview&youtube=ok`, APP));
  for (const bad of [`${APP}/`, `${APP}/kaistream`, `${APP}/kaistream/thanks`, `${APP}/pay/x?kaistream=1`, 'https://evil.example/?kaistream=messages', 'https://donations.studiokairegi.com.evil.example/?kaistream=messages', 'not a url', '', undefined]) assert.equal(isDashboardUrl(bad, APP), false, String(bad));
});

test('settings merge keeps only known boolean flags', () => {
  assert.deepEqual(mergeSettings(null), DEFAULT_SETTINGS); assert.deepEqual(mergeSettings({ desktop: false, evil: true, messages: 'yes' }), { desktop: false, messages: true, donations: true });
});
test('conversationUrl tolerates a trailing slash on the app url', () => { assert.equal(conversationUrl(APP + '/', CONV), `${APP}/?kaistream=messages&c=${CONV}`); });

// Keyboard pattern for the popup's tab strip (WAI-ARIA tabs, horizontal).
test('nextTabIndex: arrows wrap, Home and End jump, anything else is not handled', async () => {
  const { nextTabIndex } = await import('../../kaistream-extension/src/lib/core.js');
  assert.equal(nextTabIndex('ArrowRight', 0, 5), 1); assert.equal(nextTabIndex('ArrowRight', 4, 5), 0, 'wraps to the first');
  assert.equal(nextTabIndex('ArrowLeft', 2, 5), 1); assert.equal(nextTabIndex('ArrowLeft', 0, 5), 4, 'wraps to the last');
  assert.equal(nextTabIndex('Home', 3, 5), 0); assert.equal(nextTabIndex('End', 1, 5), 4);
  for (const k of ['Enter', ' ', 'Tab', 'a', 'ArrowDown', 'ArrowUp', 'Escape']) assert.equal(nextTabIndex(k, 1, 5), null, k);
  for (const bad of [[NaN, 5], [-1, 5], [5, 5], [0, 0], [undefined, 5], [1.5, 5]]) assert.equal(nextTabIndex('ArrowRight', bad[0], bad[1]), null, JSON.stringify(bad));
});

// ---- Phase E audit fixes ----
import { ALARM_PERIOD_MINUTES, alarmNeedsCreating, blockedHelp, extensionOrigin, healthFor, logoutReachedServer, planPoll as planPollE, settleDelivery } from '../../kaistream-extension/src/lib/core.js';

test('E-3: the alarm is only created when it is missing or has the wrong period', () => {
  assert.equal(alarmNeedsCreating(undefined), true); assert.equal(alarmNeedsCreating(null), true);
  assert.equal(alarmNeedsCreating({ name: 'kd-poll', periodInMinutes: ALARM_PERIOD_MINUTES }), false);
  assert.equal(alarmNeedsCreating({ name: 'kd-poll', periodInMinutes: 1 }), true); assert.equal(alarmNeedsCreating({ name: 'kd-poll' }), true, 'a one-shot alarm is not the repeating one');
});
test('E-4: statuses map to a health value, and the help text names the exact origin to add', () => {
  assert.deepEqual([200, 401, 403, 0, 429, 500].map(healthFor), ['ok', 'revoked', 'blocked', 'offline', 'offline', 'offline']);
  assert.equal(extensionOrigin('abcdefghijklmnopabcdefghijklmnop'), 'chrome-extension://abcdefghijklmnopabcdefghijklmnop');
  assert.match(blockedHelp('abcdefghijklmnopabcdefghijklmnop'), /chrome-extension:\/\/abcdefghijklmnopabcdefghijklmnop.*EXTENSION_ORIGINS/);
});
test('E-8: a failed notification keeps its id unseen, holds the cursor and the baseline, and sends no acknowledgement', () => {
  const plan = planPollE({ events: [{ id: 7, name: 'A', preview: 'p', conversation_id: null }, { id: 8, name: 'B', preview: 'q', conversation_id: null }], cursor: 8, donations: [], latest_paid_at: '2026-11-24T06:00:00Z', unread: 2 }, { seen: [], since: '2026-11-24T05:00:00Z' }, { appUrl: 'https://x.test', settings: {}, dashboardActive: false });
  const ok = settleDelivery(plan, { cursor: 3, since: 'old' }, []);
  assert.deepEqual([ok.cursor, ok.ackId, ok.since], [8, 8, '2026-11-24T06:00:00Z']);
  const bad = settleDelivery(plan, { cursor: 3, since: 'old' }, ['msg-8']);
  assert.deepEqual(bad.seen.includes('msg-7'), true); assert.equal(bad.seen.includes('msg-8'), false);
  assert.deepEqual([bad.cursor, bad.ackId, bad.since], [3, 0, 'old']);
  assert.equal(settleDelivery(plan, {}, ['msg-7']).since, null, 'no previous baseline stays null');
});
test('E-9: only 200 and 401 mean the server knows the device is gone', () => {
  assert.deepEqual([200, 401, 0, 429, 500, 403].map(logoutReachedServer), [true, true, false, false, false, false]);
});
