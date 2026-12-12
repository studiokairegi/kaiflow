import test from 'node:test';
import assert from 'node:assert/strict';
import { PAGE, compareDesc, mergeRows, nextCursor } from '../../src/kaistream/dashboard/paging.js';

// Phase B audit, B-2 and B-9. A fake table that behaves like the database query the Donations section runs.
const row = (n) => ({ id: 'd' + String(n).padStart(4, '0'), created_at: new Date(Date.UTC(2026, 10, 1, 0, 0, n)).toISOString(), status: 'succeeded' });
const table = (n) => Array.from({ length: n }, (_, i) => row(i + 1));
// select * order created_at desc, id desc [where created_at <= cursor] limit PAGE
const query = (t, cursor) => t.filter((r) => cursor === null || r.created_at <= cursor).sort(compareDesc).slice(0, PAGE);
// the OLD behaviour: offset paging, for the comparison test
const offsetPage = (t, offset) => t.slice().sort(compareDesc).slice(offset, offset + PAGE);

test('compareDesc: newest first, ties broken by id, total order', () => {
  const a = row(5), b = row(6), c = { ...row(5), id: 'd9999' };
  assert.deepEqual([a, b, c].sort(compareDesc).map((r) => r.id), ['d0006', 'd9999', 'd0005']);
  assert.equal(compareDesc(a, { ...a }), 0);
});
test('compareDesc orders Postgres timestamps correctly even when the fraction length differs', () => {
  const t = (s) => ({ id: 'x', created_at: s });
  assert.ok(compareDesc(t('2026-11-14T10:00:00.5+00:00'), t('2026-11-14T10:00:00+00:00')) < 0, '.5 is newer than .0');
  assert.ok(compareDesc(t('2026-11-14T10:00:00.25+00:00'), t('2026-11-14T10:00:00.5+00:00')) > 0);
  assert.ok(compareDesc(t('2026-11-14T10:00:00.5+00:00'), t('2026-11-14T10:00:00.55+00:00')) > 0);
});
test('mergeRows: unique by id, incoming wins (a status change shows), sorted newest first', () => {
  const merged = mergeRows([row(1), row(2), row(3)], [{ ...row(2), status: 'refunded' }, row(4)]);
  assert.deepEqual(merged.map((r) => r.id), ['d0004', 'd0003', 'd0002', 'd0001']);
  assert.equal(merged.find((r) => r.id === 'd0002').status, 'refunded');
  assert.deepEqual(mergeRows(null, undefined), []);
});
test('nextCursor is the oldest row shown, null when nothing is shown', () => {
  assert.equal(nextCursor([]), null); assert.equal(nextCursor(null), null);
  assert.equal(nextCursor([row(9), row(8), row(7)]), row(7).created_at);
});

test('THE BUG: offset paging shows a row twice when a donation arrives between pages', () => {
  const t = table(60); let shown = offsetPage(t, 0);
  t.push(row(61));                                              // a donation arrives while the creator reads page 1
  shown = [...shown, ...offsetPage(t, shown.length)];
  const ids = shown.map((r) => r.id); assert.ok(ids.length > new Set(ids).size, 'the old approach produces duplicates');
});
test('THE FIX: cursor paging plus merge never shows a row twice, and never misses one, even with donations arriving between pages', () => {
  const t = table(137); let shown = mergeRows([], query(t, null));
  const arrive = [() => t.push(row(138)), () => { t.push(row(139)); t.push(row(140)); }, () => {}];
  for (let step = 0; ; step++) {
    arrive[step % arrive.length]();
    const before = shown.length; shown = mergeRows(shown, query(t, nextCursor(shown)));
    if (shown.length === before) break;
    assert.equal(new Set(shown.map((r) => r.id)).size, shown.length, 'no duplicate ids at step ' + step);
  }
  // everything that existed when paging began is present; the late arrivals are not required here (a refresh brings them)
  for (const r of table(137)) assert.ok(shown.some((s) => s.id === r.id), 'missing ' + r.id);
});
test('a refresh (first page merged into what is shown) brings in new rows at the top without losing the older pages', () => {
  const t = table(120); let shown = mergeRows([], query(t, null)); shown = mergeRows(shown, query(t, nextCursor(shown)));
  t.push(row(121), row(122)); shown = mergeRows(shown, query(t, null));
  assert.deepEqual(shown.slice(0, 2).map((r) => r.id), ['d0122', 'd0121']); assert.equal(shown.length, 101, '99 rows (the inclusive cursor re-reads one) plus the 2 new ones');
  assert.equal(new Set(shown.map((r) => r.id)).size, shown.length);
});
test('rows sharing one created_at across a page boundary are not skipped: the cursor is inclusive and the merge removes the repeats', () => {
  const t = table(80).map((r, i) => (i >= 40 && i < 52 ? { ...r, created_at: '2026-11-01T00:00:40.000Z' } : r)); // 12 donations in the same instant, straddling row 50
  let shown = mergeRows([], query(t, null));
  for (let i = 0; i < 6; i++) shown = mergeRows(shown, query(t, nextCursor(shown)));
  assert.equal(shown.length, 80, 'every row reached'); assert.equal(new Set(shown.map((r) => r.id)).size, 80);
});
