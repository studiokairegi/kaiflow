import test from 'node:test';
import assert from 'node:assert/strict';
import { agoIso, formatMoney, overlaySteps, quotaFraction } from '../../src/kaistream/dashboard/format.js';
import { amountLabel, mergeFeed, notShownReason } from '../../src/kaistream/dashboard/kairchat-logic.js';

const NOW = Date.parse('2026-11-05T12:00:00Z');
test('agoIso: friendly relative times, null for missing or invalid dates', () => {
  assert.equal(agoIso('2026-11-05T11:59:55Z', NOW), 'just now'); assert.equal(agoIso('2026-11-05T11:59:01Z', NOW), '59 s ago'); assert.equal(agoIso('2026-11-05T11:59:00Z', NOW), '1 min ago', 'exactly 60 s rolls over to minutes'); assert.equal(agoIso('2026-11-05T11:30:00Z', NOW), '30 min ago');
  assert.equal(agoIso('2026-11-05T09:00:00Z', NOW), '3 h ago'); assert.equal(agoIso('2026-11-02T12:00:00Z', NOW), '3 d ago');
  for (const bad of [null, undefined, '', 'nope']) assert.equal(agoIso(bad, NOW), null);
  assert.equal(agoIso('2026-11-05T12:00:30Z', NOW), 'just now', 'a slightly-future clock never shows a negative time');
});
test('overlay steps keep the four states DISTINCT: each can be true while the next is not', () => {
  const idle = overlaySteps({ url_generated: false, last_seen: null, last_event_at: null }, NOW).map((s) => [s.id, s.kind]);
  assert.deepEqual(idle, [['saved', 'ok'], ['url', 'idle'], ['source', 'idle'], ['events', 'idle']]);
  const urlOnly = overlaySteps({ url_generated: true, last_seen: null, last_event_at: null }, NOW).map((s) => s.kind); assert.deepEqual(urlOnly, ['ok', 'ok', 'idle', 'idle']);
  const connectedNoEvents = overlaySteps({ url_generated: true, last_seen: '2026-11-05T11:59:50Z', last_event_at: null }, NOW); assert.deepEqual(connectedNoEvents.map((s) => s.kind), ['ok', 'ok', 'ok', 'idle']); assert.equal(connectedNoEvents[2].text, 'Connected now'); assert.equal(connectedNoEvents[3].text, 'No events delivered yet');
  const all = overlaySteps({ url_generated: true, last_seen: '2026-11-05T11:59:50Z', last_event_at: '2026-11-05T11:55:00Z' }, NOW); assert.deepEqual(all.map((s) => s.kind), ['ok', 'ok', 'ok', 'ok']); assert.equal(all[3].text, 'Last event 5 min ago');
  const stale = overlaySteps({ url_generated: true, last_seen: '2026-11-05T10:00:00Z', last_event_at: '2026-11-05T09:00:00Z' }, NOW); assert.equal(stale[2].kind, 'warn'); assert.equal(stale[2].text, 'Last seen 2 h ago');
  assert.equal(overlaySteps(null, NOW).length, 4, 'tolerates a missing status');
});
test('quotaFraction is clamped to 0..1 and tolerant of junk', () => { assert.deepEqual([0, 5000, 10000, 20000, -5, 'x', null, undefined].map((v) => quotaFraction(v)), [0, 0.5, 1, 1, 0, 0, 0, 0]); assert.equal(quotaFraction(50, 100), 0.5); });
test('formatMoney: whole units, KES default, graceful on a bad currency code', () => { assert.match(formatMoney(150000, 'KES'), /1,500/); assert.equal(formatMoney(NaN, 'KES').includes('NaN'), false); assert.match(formatMoney(100, 'ZZZZ'), /1/); });
test('amountLabel: donations show money, YouTube shows what the viewer paid in YouTube\'s own format', () => {
  assert.match(amountLabel({ source: 'paystack', amount_minor: 50000, currency: 'KES' }), /500/); assert.equal(amountLabel({ source: 'youtube', display: '$5.00' }), '$5.00'); assert.equal(amountLabel({ source: 'youtube' }), 'Super Chat');
});
test('notShownReason tells the creator WHY a message text is not on stream', () => {
  assert.equal(notShownReason({ hidden: true, source: 'paystack', amount_minor: 1 }, { message_min_minor: 0 }), 'Hidden from stream by you');
  assert.match(notShownReason({ source: 'paystack', amount_minor: 5000 }, { message_min_minor: 10000 }), /Below your message minimum/);
  assert.equal(notShownReason({ source: 'paystack', amount_minor: 10000 }, { message_min_minor: 10000 }), null);
  assert.equal(notShownReason({ source: 'youtube', amount_minor: undefined }, { message_min_minor: 10000 }), null, 'YouTube messages are not subject to the minimum');
  assert.equal(notShownReason({ source: 'paystack', amount_minor: 1 }, null), null); assert.equal(notShownReason({ source: 'paystack', amount_minor: 1 }, { message_min_minor: 0 }), null);
});
test('mergeFeed: unique by id, oldest first, respects the source filter, ignores junk, and polling never duplicates', () => {
  const a = { id: 1, source: 'paystack' }, b = { id: 2, source: 'youtube' }, c = { id: 3, source: 'paystack' };
  assert.deepEqual(mergeFeed([c, a], [b, a, null, { id: 'x' }, { id: 1.5 }]).map((x) => x.id), [1, 2, 3]);
  assert.deepEqual(mergeFeed([a, b], [c], 'paystack').map((x) => x.id), [1, 3]);
  let cur = []; for (let i = 0; i < 5; i++) cur = mergeFeed(cur, [a, b, c]); assert.equal(cur.length, 3);
  assert.equal(mergeFeed([{ id: 1, source: 'paystack', hidden: false }], [{ id: 1, source: 'paystack', hidden: true }])[0].hidden, true, 'a newer copy (e.g. hidden now) replaces the old one');
});
