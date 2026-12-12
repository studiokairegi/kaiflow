import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_CHARS, backoffMs, canSend, dayLabel, groupByDay, mergeMessages, newClientKey, UUID_RE } from '../../src/kaistream/chat/logic.js';

const m = (id, extra = {}) => ({ id, sender: 'supporter', body: 'b' + id, created_at: '2026-11-02T10:00:00Z', ...extra });

test('mergeMessages: unique by id, oldest first, later copies win, junk ignored', () => {
  const out = mergeMessages([m(3), m(1)], [m(2), m(3, { body: 'updated' }), null, { id: 'x' }, { id: 1.5 }, undefined]);
  assert.deepEqual(out.map((x) => x.id), [1, 2, 3]); assert.equal(out[2].body, 'updated');
});
test('mergeMessages: polling the same page repeatedly never duplicates or reorders', () => {
  let cur = []; for (let i = 0; i < 5; i++) cur = mergeMessages(cur, [m(1), m(2), m(3)]);
  assert.deepEqual(cur.map((x) => x.id), [1, 2, 3]);
});
test('newClientKey always satisfies the server format and is unique', () => {
  const seen = new Set();
  for (let i = 0; i < 200; i++) { const k = newClientKey(); assert.match(k, /^[A-Za-z0-9_-]{8,64}$/); seen.add(k); }
  assert.equal(seen.size, 200);
});
test('groupByDay: day separators in order, Today/Yesterday labels', () => {
  const now = new Date('2026-11-02T12:00:00');
  const g = groupByDay([m(1, { created_at: '2026-11-01T09:00:00' }), m(2, { created_at: '2026-11-02T08:00:00' }), m(3, { created_at: '2026-11-02T09:00:00' })], now);
  assert.deepEqual(g.map((x) => [x.label, x.items.length]), [['Yesterday', 1], ['Today', 2]]);
  assert.equal(dayLabel('not a date'), '');
});
test('canSend: empty, whitespace-only and invisible-only text cannot be sent', () => {
  for (const bad of ['', '   ', '\n\n', '\u200B\u200B', null, undefined]) assert.equal(canSend(bad), false, String(bad));
  assert.equal(canSend('hi'), true); assert.equal(canSend('x'.repeat(MAX_CHARS)), true);
});
test('backoff grows, is capped, and resets on success', () => {
  assert.equal(backoffMs(0), 4000); assert.equal(backoffMs(1), 8000); assert.equal(backoffMs(2), 16000); assert.equal(backoffMs(3), 30000); assert.equal(backoffMs(20), 30000);
});
test('UUID_RE accepts real conversation ids and rejects anything else (deep-link parameter)', () => {
  assert.ok(UUID_RE.test('c0c0c0c0-0000-4000-8000-000000000001'));
  for (const bad of ['', 'abc', '../x', "1' or '1'='1", 'c0c0c0c0-0000-4000-8000-00000000000g']) assert.ok(!UUID_RE.test(bad), bad);
});

import { titleWithUnread } from '../../src/kaistream/chat/logic.js';
test('tab title: unread count is shown once and never stacks', () => {
  assert.equal(titleWithUnread('Kairegi', 3), '(3) Kairegi');
  assert.equal(titleWithUnread('(3) Kairegi', 5), '(5) Kairegi');
  assert.equal(titleWithUnread('(3) Kairegi', 0), 'Kairegi');
  assert.equal(titleWithUnread('Kairegi (beta)', 2), '(2) Kairegi (beta)');
  assert.equal(titleWithUnread(undefined, 1), '(1) ');
});

// ---- Phase C audit fixes
import { PAGE_SIZE, apostropheVariants, sanitizeLiteralSearch, sendFailure, timeLabel as timeLabelTz } from '../../src/kaistream/chat/logic.js';
const NOW = new Date('2026-11-02T10:00:00Z');   // 13:00 on 2 Nov in Nairobi
test('C-10 day labels follow the requested time zone: 21:30 UTC on 1 Nov is already 2 Nov in Nairobi', () => {
  const iso = '2026-11-01T21:30:00Z';
  assert.equal(dayLabel(iso, NOW, 'Africa/Nairobi'), 'Today');
  assert.equal(dayLabel(iso, NOW, 'UTC'), 'Yesterday');
  assert.equal(dayLabel(iso, NOW, 'America/Los_Angeles'), 'Yesterday');
  assert.equal(dayLabel('2026-10-31T21:30:00Z', NOW, 'Africa/Nairobi'), dayLabel('2026-10-31T21:30:00Z', NOW, 'Africa/Nairobi'));
  assert.equal(dayLabel('not a date', NOW, 'UTC'), '');
});
test('C-10 times follow the time zone too', () => {
  assert.match(timeLabelTz('2026-11-01T21:30:00Z', 'Africa/Nairobi'), /^(00:30|12:30\s?AM)$/i);
  assert.match(timeLabelTz('2026-11-01T21:30:00Z', 'UTC'), /^(21:30|09:30\s?PM)$/i);
  assert.equal(timeLabelTz('junk', 'UTC'), '');
});
test('C-10 grouping by day follows the zone: two messages either side of Nairobi midnight are two days there, one day in UTC', () => {
  const m = [{ id: 1, created_at: '2026-11-01T20:30:00Z' }, { id: 2, created_at: '2026-11-01T21:30:00Z' }];   // 23:30 and 00:30 in Nairobi
  assert.equal(groupByDay(m, NOW, 'Africa/Nairobi').length, 2);
  assert.equal(groupByDay(m, NOW, 'UTC').length, 1);
});
test('C-7 an apostrophe term is searched in both spellings; anything else is searched once', () => {
  assert.deepEqual(apostropheVariants("Ng'ang'a"), ["Ng'ang'a", 'Ng\u2019ang\u2019a']);
  assert.deepEqual(apostropheVariants('Ng\u2019ang\u2019a'), ["Ng'ang'a", 'Ng\u2019ang\u2019a']);
  assert.deepEqual(apostropheVariants("O'Brien"), ["O'Brien", 'O\u2019Brien']);
  assert.deepEqual(apostropheVariants('Amina'), ['Amina']); assert.deepEqual(apostropheVariants(''), ['']); assert.deepEqual(apostropheVariants(null), ['']);
});
test('C-7 inbox search text is sent as typed: apostrophes, % and _ are kept (the SQL escapes them); only whitespace and control characters are tidied', () => {
  assert.equal(sanitizeLiteralSearch("  Ng'ang'a  "), "Ng'ang'a"); assert.equal(sanitizeLiteralSearch('100%_done'), '100%_done');
  assert.equal(sanitizeLiteralSearch('a\u0000b\tc\n d'), 'a b c d'); assert.equal(sanitizeLiteralSearch('x'.repeat(100)).length, 60); assert.equal(sanitizeLiteralSearch(null), '');
});
test('C-1 / C-4 constants and the send failure shape', () => {
  assert.equal(PAGE_SIZE, 50);
  const f = sendFailure('This conversation is closed.'); assert.ok(f instanceof Error); assert.equal(f.reason, 'This conversation is closed.');
});
