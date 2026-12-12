import test from 'node:test';
import assert from 'node:assert/strict';
import { PRESETS, dayInTz, rangeFor, sanitizeSearch } from '../../src/kaistream/dashboard/ranges.js';

const NOW = new Date('2026-11-02T22:30:00Z'); // 01:30 on 3 Nov in Nairobi (UTC+3), 14:30 on 2 Nov in Los Angeles (UTC-8)
test('"today" starts at local midnight in the creator timezone, not UTC', () => {
  assert.equal(rangeFor('today', NOW, 'Africa/Nairobi').from, '2026-11-02T21:00:00.000Z');
  assert.equal(rangeFor('today', new Date('2026-11-02T10:00:00Z'), 'Africa/Nairobi').from, '2026-11-01T21:00:00.000Z');
});
test('DST zones are handled (Los Angeles is UTC-8 after 1 Nov 2026, UTC-7 before)', () => {
  assert.equal(rangeFor('today', NOW, 'America/Los_Angeles').from, '2026-11-02T08:00:00.000Z');
  assert.equal(rangeFor('today', new Date('2026-10-20T20:00:00Z'), 'America/Los_Angeles').from, '2026-10-20T07:00:00.000Z');
});
test('rolling day ranges include today (7d = today and the 6 days before)', () => {
  assert.equal(rangeFor('7d', NOW, 'Africa/Nairobi').from, '2026-10-27T21:00:00.000Z');
  assert.equal(rangeFor('30d', NOW, 'Africa/Nairobi').from, '2026-10-04T21:00:00.000Z'); // 3 Nov local minus 29 days = 5 Oct local midnight
  assert.equal(rangeFor('90d', NOW, 'Africa/Nairobi').from, '2026-08-05T21:00:00.000Z');
});
test('month ranges use calendar months and survive end-of-month overflow', () => {
  assert.equal(rangeFor('6m', NOW, 'Africa/Nairobi').from, '2026-05-02T21:00:00.000Z');
  assert.equal(rangeFor('12m', NOW, 'Africa/Nairobi').from, '2025-11-02T21:00:00.000Z');
  const aug31 = new Date('2026-08-31T12:00:00Z'); // six months back from 31 Aug is 31 Feb, which normalises forward
  assert.ok(!Number.isNaN(Date.parse(rangeFor('6m', aug31, 'Africa/Nairobi').from)));
});
test('all time and unknown presets are unbounded; the upper bound is always open', () => {
  assert.deepEqual(rangeFor('all', NOW), { from: null, to: null });
  assert.deepEqual(rangeFor('bogus', NOW), { from: null, to: null });
  for (const p of PRESETS) assert.equal(rangeFor(p.id, NOW).to, null);
});
test('search sanitising removes PostgREST filter syntax and caps length', () => {
  assert.equal(sanitizeSearch('ann,status.eq.failed'), 'ann status.eq.failed');
  assert.equal(sanitizeSearch('a)(or(b%*\\"`;'), 'a or b');
  assert.equal(sanitizeSearch('x'.repeat(200)).length, 60);
  assert.equal(sanitizeSearch(null), ''); assert.equal(sanitizeSearch(undefined), '');
});

// B-3: apostrophes are NOT filter syntax. Ng'ang'a, Wang'ombe, Kang'ethe must be findable, whichever apostrophe the donor's phone stored.
test('search keeps names with apostrophes searchable: every apostrophe becomes the single-character wildcard', () => {
  assert.equal(sanitizeSearch("Ng'ang'a"), 'Ng_ang_a');
  assert.equal(sanitizeSearch('Ng\u2019ang\u2019a'), 'Ng_ang_a');
  assert.equal(sanitizeSearch("O'Brien"), 'O_Brien');
  assert.equal(sanitizeSearch('a`b'), 'a b', 'a backtick is still stripped');
});
test('search still cannot add a filter: structure characters are removed even next to apostrophes', () => {
  const t = sanitizeSearch("x',status.eq.failed),(y");
  assert.ok(!/[,()]/.test(t), t);
});
test('the wildcard form really matches both spellings (SQL ILIKE semantics, checked with the equivalent regex)', () => {
  const like = (pattern, value) => new RegExp('^' + pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.') + '$', 'i').test(value);
  const pat = '%' + sanitizeSearch("Ng'ang'a") + '%';
  assert.ok(like(pat, "Peter Ng'ang'a")); assert.ok(like(pat, 'Peter Ng\u2019ang\u2019a')); assert.ok(!like(pat, 'Peter Nganga'));
});
test('dayInTz gives the calendar day in the requested zone', () => {
  assert.equal(dayInTz(new Date('2026-11-10T21:30:00Z'), 'UTC'), '2026-11-10');
  assert.equal(dayInTz(new Date('2026-11-10T21:30:00Z'), 'Africa/Nairobi'), '2026-11-11');
});
