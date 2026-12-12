import test from 'node:test';
import assert from 'node:assert/strict';
import { PAGE, isPartlyRefunded, isRefunded, moreAfterEarlier, moreAfterRefresh, replayOutcome, withHidden } from '../../src/kaistream/dashboard/kairchat-logic.js';

// D-1: the newest-page refresh is always a full page; it must not bring "Load earlier" back after the creator has paged back.
test('D-1: before paging back, a full newest page offers "load earlier"; a short one does not', () => {
  assert.equal(moreAfterRefresh({ prev: false, pagedBack: false, count: PAGE }), true);
  assert.equal(moreAfterRefresh({ prev: false, pagedBack: false, count: PAGE - 1 }), false);
  assert.equal(moreAfterRefresh({ prev: true, pagedBack: false, count: 3 }), false, 'messages were hidden/removed: the control goes away again');
});
test('D-1: after paging back, a full newest page never re-enables the control; the earlier page alone decides', () => {
  assert.equal(moreAfterRefresh({ prev: false, pagedBack: true, count: PAGE }), false);
  assert.equal(moreAfterRefresh({ prev: true, pagedBack: true, count: PAGE }), true);
  assert.equal(moreAfterEarlier(PAGE), true); assert.equal(moreAfterEarlier(10), false); assert.equal(moreAfterEarlier(0), false);
});
// D-2
test('D-2: withHidden changes only the one message and never mutates the list', () => {
  const list = [{ id: 1, hidden: false }, { id: 2, hidden: false }];
  const out = withHidden(list, 2, true);
  assert.deepEqual(out.map((x) => x.hidden), [false, true]); assert.equal(list[1].hidden, false);
  assert.deepEqual(withHidden(out, 2, false).map((x) => x.hidden), [false, false]);
  assert.deepEqual(withHidden(list, 99, true), list, 'an id that is not loaded changes nothing');
});
// D-7
test('D-7: only a FULL refund blocks replay; a partial refund is labelled but replayable; YouTube is never refunded', () => {
  assert.equal(isRefunded({ source: 'paystack', refunded: true }), true);
  assert.equal(isRefunded({ source: 'paystack', refunded: false, refunded_minor: 100 }), false);
  assert.equal(isPartlyRefunded({ source: 'paystack', refunded: false, refunded_minor: 100 }), true);
  assert.equal(isPartlyRefunded({ source: 'paystack', refunded: true, refunded_minor: 500 }), false);
  assert.equal(isPartlyRefunded({ source: 'paystack', refunded: false, refunded_minor: 0 }), false);
  assert.equal(isRefunded({ source: 'youtube', refunded: true }), false);
});
// D-8
test('D-8: replay reports failure when the database answered false, and success otherwise', () => {
  assert.equal(replayOutcome(false).ok, false); assert.match(replayOutcome(false).note, /could not be replayed/);
  assert.equal(replayOutcome(true).ok, true); assert.equal(replayOutcome(true).note, 'Replaying on stream.');
});
