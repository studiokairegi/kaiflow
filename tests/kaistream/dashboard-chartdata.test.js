import test from 'node:test';
import assert from 'node:assert/strict';
import { UNIT_FOR, bucketDaily } from '../../src/kaistream/dashboard/chartdata.js';
import { rangeFor } from '../../src/kaistream/dashboard/ranges.js';

// Phase B audit, B-5. NOW is 15 Nov 2026 in Nairobi.
const NOW = new Date('2026-11-15T09:00:00Z');
const d = (day, gross_minor, count = 1) => ({ day, gross_minor, count });
const total = (rows, k) => rows.reduce((a, r) => a + r[k], 0);

test('quiet days are filled with zero: a 30-day period always has 30 daily bars, in calendar order', () => {
  const { unit, rows } = bucketDaily([d('2026-11-03', 50000), d('2026-11-10', 20000, 2)], { from: rangeFor('30d', NOW).from, now: NOW });
  assert.equal(unit, 'day'); assert.equal(rows.length, 30);
  assert.equal(rows[0].key, '2026-10-17'); assert.equal(rows.at(-1).key, '2026-11-15');
  assert.deepEqual(rows.map((r) => r.key), [...rows.map((r) => r.key)].sort());
  assert.equal(rows.find((r) => r.key === '2026-11-05').gross_minor, 0, 'an empty day is an explicit zero');
  assert.equal(rows.find((r) => r.key === '2026-11-10').count, 2);
});
test('PROPERTY: bucketing never changes the totals, for every period and any data', () => {
  let seed = 7; const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  for (const preset of ['today', '7d', '30d', '90d', '6m', '12m', 'all']) for (let run = 0; run < 25; run++) {
    const from = rangeFor(preset, NOW).from; const daily = new Map();
    for (let i = 0; i < rnd(40); i++) { const back = rnd(preset === 'today' ? 1 : preset === '7d' ? 7 : preset === '30d' ? 30 : preset === '90d' ? 90 : preset === '6m' ? 180 : 365); const day = new Date(NOW.getTime() - back * 86400000).toISOString().slice(0, 10); daily.set(day, d(day, 100 * (rnd(900) + 1), rnd(4) + 1)); }
    const list = [...daily.values()], { rows } = bucketDaily(list, { from, now: NOW });
    assert.equal(total(rows, 'gross_minor'), total(list, 'gross_minor'), `${preset} gross`); assert.equal(total(rows, 'count'), total(list, 'count'), `${preset} count`);
    assert.equal(new Set(rows.map((r) => r.key)).size, rows.length, `${preset} unique buckets`);
  }
});
test('the bucket size follows the length of the period: day up to 62 days, week up to 200, then month', () => {
  assert.deepEqual([1, 7, 30, 62, 63, 90, 200, 201, 365].map(UNIT_FOR), ['day', 'day', 'day', 'day', 'week', 'week', 'week', 'month', 'month']);
  assert.equal(bucketDaily([], { from: rangeFor('90d', NOW).from, now: NOW }).unit, 'week');
  assert.equal(bucketDaily([], { from: rangeFor('12m', NOW).from, now: NOW }).unit, 'month');
});
test('weeks start on Monday and are labelled by their Monday; months by name', () => {
  const w = bucketDaily([d('2026-11-04', 1000)], { from: rangeFor('90d', NOW).from, now: NOW }).rows;
  assert.ok(w.every((r) => new Date(r.key + 'T00:00:00Z').getUTCDay() === 1), 'every week key is a Monday');
  const hit = w.find((r) => r.gross_minor === 1000); assert.equal(hit.key, '2026-11-02'); assert.equal(hit.title, 'Week of 2026-11-02'); assert.equal(hit.label, '2 Nov');
  const m = bucketDaily([d('2026-11-04', 1000)], { from: rangeFor('12m', NOW).from, now: NOW }).rows;
  assert.equal(m.at(-1).label, 'Nov 2026'); assert.equal(m.length, 13, 'Nov 2025 through Nov 2026');
});
test('"today" is one bar; "all time" starts at the first donation and ends today', () => {
  assert.equal(bucketDaily([d('2026-11-15', 500)], { from: rangeFor('today', NOW).from, now: NOW }).rows.length, 1);
  const all = bucketDaily([d('2026-11-01', 500), d('2026-11-12', 700)], { from: null, now: NOW });
  assert.equal(all.rows[0].key, '2026-11-01'); assert.equal(all.rows.at(-1).key, '2026-11-15'); assert.equal(all.rows.length, 15);
  assert.deepEqual(bucketDaily([], { from: null, now: NOW }).rows.map((r) => r.key), ['2026-11-15']);
});
test('data outside the expected window is never dropped (defensive)', () => {
  const { rows } = bucketDaily([d('2026-09-01', 900), d('2026-11-20', 400)], { from: rangeFor('7d', NOW).from, now: NOW });
  assert.equal(total(rows, 'gross_minor'), 1300);
});
test('duplicate day rows are summed, junk is tolerated', () => {
  const { rows } = bucketDaily([d('2026-11-14', 100), d('2026-11-14', 250, 2), { day: '2026-11-13', gross_minor: 'x', count: null }], { from: rangeFor('7d', NOW).from, now: NOW });
  assert.equal(rows.find((r) => r.key === '2026-11-14').gross_minor, 350); assert.equal(rows.find((r) => r.key === '2026-11-13').gross_minor, 0);
});
