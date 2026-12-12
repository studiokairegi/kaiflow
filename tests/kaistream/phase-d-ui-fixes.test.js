// Static guards for the Phase D audit fixes that live in dashboard screens. (The Kair Chat behaviour itself is tested by running the real
// component in tests/kairchat-component.test.js.)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (f) => fs.readFileSync(new URL(`../../src/kaistream/dashboard/${f}`, import.meta.url), 'utf8');
const O = read('sections/Overlays.jsx'), V = read('sections/Overview.jsx'), Y = read('sections/YouTube.jsx'), D = read('DashboardApp.jsx');

test('D-3: the header and Overview chips only claim "connected" (they cannot know events are arriving); the receiving step is the status panel\'s', () => {
  assert.match(O, /obsConnected \? 'OBS connected'/); assert.doesNotMatch(O, /OBS receiving/);
  assert.match(V, /obsConnected \? 'Connected'/); assert.doesNotMatch(V, /obsConnected \? 'Receiving'/);
});
test('D-4: the overlay status panel polls through startPolling (paused in hidden tabs), not a bare setInterval', () => {
  assert.match(O, /startPolling\(\{ full: load/); assert.doesNotMatch(O, /setInterval/);
});
test('D-4: Kair Chat polls through startPolling too', () => {
  const K = read('sections/KairChat.jsx'); assert.match(K, /startPolling\(\{ full: refresh/); assert.doesNotMatch(K, /setInterval/);
});
test('D-5: the YouTube quota meter uses the budget the server reports, with no hard-coded 10,000 in the text', () => {
  assert.match(Y, /yt\.quota_budget/); assert.doesNotMatch(Y, /\/ 10,000|of 10,000/);
});
test('D-6: an unreadable retry count shows "unknown", and the check time is labelled as the last SUCCESSFUL check', () => {
  assert.match(Y, /'unknown'/); assert.match(Y, /Last successful check/); assert.doesNotMatch(Y, /Last checked YouTube/);
  assert.doesNotMatch(Y, /pending_failures \?\? 0/, 'no fallback that turns a missing count into a reassuring 0');
});
test('D-9: the dashboard refuses Big > Legendary before the round trip, with the same rule as the database', () => {
  assert.match(D, /settings\.tier2_min_minor > settings\.tier3_min_minor/);
});
