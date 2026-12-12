import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { startPolling } from '../../src/kaistream/dashboard/polling.js';

// Phase A audit, A-11. A hidden tab must stop the heavy refresh but keep the unread count current: that count is the tab-title badge
// ("(2) Donations") the creator relies on while working in another tab.
function fakeDoc(hidden = false) {
  const l = new Map();
  return { hidden, addEventListener: (t, f) => l.set(t, f), removeEventListener: (t) => l.delete(t), fire: (t) => l.get(t)?.(), listeners: l };
}
const setup = (doc) => { mock.timers.enable({ apis: ['setInterval'] }); const calls = []; const stop = startPolling({ full: () => calls.push('full'), light: () => calls.push('light'), intervalMs: 15000, doc }); return { calls, stop }; };

test('a visible tab: one full refresh at start, then one every 15 s', () => {
  const doc = fakeDoc(false); const { calls, stop } = setup(doc);
  mock.timers.tick(45000); stop(); mock.timers.reset();
  assert.deepEqual(calls, ['full', 'full', 'full', 'full']);
});
test('a hidden tab: only the cheap unread refresh runs on the timer', () => {
  const doc = fakeDoc(true); const { calls, stop } = setup(doc);
  mock.timers.tick(45000); stop(); mock.timers.reset();
  assert.deepEqual(calls, ['full', 'light', 'light', 'light']);
});
test('hiding the tab mid-way switches to the cheap refresh; coming back refreshes everything at once', () => {
  const doc = fakeDoc(false); const { calls, stop } = setup(doc);
  mock.timers.tick(15000); doc.hidden = true; mock.timers.tick(30000);
  doc.hidden = false; doc.fire('visibilitychange'); stop(); mock.timers.reset();
  assert.deepEqual(calls, ['full', 'full', 'light', 'light', 'full']);
});
test('becoming hidden does not trigger a refresh by itself', () => {
  const doc = fakeDoc(false); const { calls, stop } = setup(doc);
  doc.hidden = true; doc.fire('visibilitychange'); stop(); mock.timers.reset();
  assert.deepEqual(calls, ['full']);
});
test('stopping clears the timer and the listener (no refresh after sign-out)', () => {
  const doc = fakeDoc(false); const { calls, stop } = setup(doc);
  stop(); mock.timers.tick(60000); mock.timers.reset();
  assert.deepEqual(calls, ['full']); assert.equal(doc.listeners.size, 0);
});
